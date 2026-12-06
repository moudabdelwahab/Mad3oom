-- ============================================================================
-- 20261206150000_employee_mailbox.sql — صناديق بريد الموظفين (backend فقط).
--
-- خمسة جداول جديدة في public، كلها RLS مفعّلة بلا سياسات (خدمة/دوال
-- SECURITY DEFINER فقط — لا وصول PostgREST مباشر)، وست دوال RPC مغلقة
-- على service_role (النداء من دوال Edge وحدها).
--
-- ملاحظتان عن الصياغة (تحقّق حي 2026-12-06):
--   • pgcrypto مثبّت حيًا (1.3) في المخطط extensions لا public، فكل نداء
--     crypt/gen_salt مؤهَّل extensions.* (نمط الترحيل 042)، وإلا فشل
--     الاستدعاء حيًا رغم نجاحه على قاعدة خدش (search_path = public).
--     سطر الامتداد بصيغة WITH SCHEMA extensions: لا-عملية حيًا (مثبّت
--     أصلًا)، ويثبّته في المخطط نفسه على قاعدة خدش.
--   • المنح مشروط بوجود الدور (نمط 170): service_role موجود حيًا، وغيابه
--     على قاعدة خدش كان سيُفشل الترحيل — السلوك الحي مطابق للمنح المباشر.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ── الجداول ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.employee_mailboxes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    display_name text,
    status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
    created_by uuid,
    created_at timestamptz DEFAULT now() NOT NULL,
    last_login_at timestamptz
);
CREATE INDEX IF NOT EXISTS employee_mailboxes_email_idx ON public.employee_mailboxes (email);

CREATE TABLE IF NOT EXISTS public.employee_mailbox_credentials (
    mailbox_id uuid PRIMARY KEY REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    password_hash text NOT NULL,
    updated_at timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.employee_mailbox_invites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    kind text NOT NULL DEFAULT 'initial' CHECK (kind IN ('initial', 'reset')),
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    revoked_at timestamptz,
    created_at timestamptz DEFAULT now() NOT NULL,
    created_by uuid
);
CREATE INDEX IF NOT EXISTS employee_mailbox_invites_token_hash_idx
    ON public.employee_mailbox_invites (token_hash);

CREATE TABLE IF NOT EXISTS public.employee_mailbox_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz DEFAULT now() NOT NULL,
    last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS employee_mailbox_sessions_token_hash_idx
    ON public.employee_mailbox_sessions (token_hash);

CREATE TABLE IF NOT EXISTS public.employee_mailbox_login_attempts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    attempted_at timestamptz DEFAULT now() NOT NULL,
    success boolean NOT NULL,
    ip_hash text
);
CREATE INDEX IF NOT EXISTS employee_mailbox_login_attempts_mailbox_idx
    ON public.employee_mailbox_login_attempts (mailbox_id, attempted_at DESC);

ALTER TABLE public.employee_mailboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_login_attempts ENABLE ROW LEVEL SECURITY;

-- ── مساعد: طول كلمة المرور بالبايت (bcrypt يقتطع بعد 72 بايتًا) ────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_password_ok(p_password text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT p_password IS NOT NULL AND octet_length(p_password) BETWEEN 8 AND 72;
$$;

-- لا منح لأي دور: تُستدعى من دوال DEFINER الأخرى فقط (نمط _owner_* في 147).

-- ── الدخول ─────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_login(
    p_email text, p_password text, p_token_hash text,
    p_expires_at timestamptz, p_ip_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox public.employee_mailboxes%ROWTYPE;
  v_hash text;
  v_failed integer;
  v_ok boolean := false;
BEGIN
  SELECT * INTO v_mailbox FROM public.employee_mailboxes WHERE email = lower(btrim(coalesce(p_email, '')));
  IF NOT FOUND THEN
    -- بريد مجهول: نفس شكل كلمة المرور الخاطئة، بلا صف محاولة (لا معرّف صندوق).
    RETURN jsonb_build_object('ok', false);
  END IF;

  -- القفل: 5 محاولات فاشلة في آخر 15 دقيقة — بلا صف محاولة جديد.
  SELECT count(*) INTO v_failed
    FROM public.employee_mailbox_login_attempts
   WHERE mailbox_id = v_mailbox.id AND success = false
     AND attempted_at > now() - interval '15 minutes';
  IF v_failed >= 5 THEN
    RETURN jsonb_build_object('ok', false, 'locked', true);
  END IF;

  -- تنظيف أفضل جهد: محاولات أقدم من يوم (لا تفشل الدخول إن تعذّر).
  BEGIN
    DELETE FROM public.employee_mailbox_login_attempts WHERE attempted_at < now() - interval '1 day';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  IF v_mailbox.status <> 'active' THEN
    INSERT INTO public.employee_mailbox_login_attempts (mailbox_id, success, ip_hash)
      VALUES (v_mailbox.id, false, p_ip_hash);
    RETURN jsonb_build_object('ok', false);
  END IF;

  SELECT password_hash INTO v_hash
    FROM public.employee_mailbox_credentials WHERE mailbox_id = v_mailbox.id;
  IF v_hash IS NOT NULL
     AND public.employee_mailbox_password_ok(p_password)
     AND extensions.crypt(p_password, v_hash) = v_hash THEN
    v_ok := true;
  END IF;

  INSERT INTO public.employee_mailbox_login_attempts (mailbox_id, success, ip_hash)
    VALUES (v_mailbox.id, v_ok, p_ip_hash);

  IF NOT v_ok THEN
    RETURN jsonb_build_object('ok', false);
  END IF;

  INSERT INTO public.employee_mailbox_sessions (mailbox_id, token_hash, expires_at)
    VALUES (v_mailbox.id, p_token_hash, p_expires_at);
  UPDATE public.employee_mailboxes SET last_login_at = now() WHERE id = v_mailbox.id;

  RETURN jsonb_build_object(
    'ok', true, 'mailbox_id', v_mailbox.id,
    'email', v_mailbox.email, 'display_name', v_mailbox.display_name);
END $$;

-- ── قبول الدعوة ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_accept_invite(
    p_token_hash text, p_password text,
    p_session_token_hash text, p_session_expires_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite public.employee_mailbox_invites%ROWTYPE;
  v_mailbox public.employee_mailboxes%ROWTYPE;
BEGIN
  SELECT * INTO v_invite
    FROM public.employee_mailbox_invites
   WHERE token_hash = p_token_hash
     AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_expired');
  END IF;

  SELECT * INTO v_mailbox FROM public.employee_mailboxes WHERE id = v_invite.mailbox_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_expired');
  END IF;
  IF v_mailbox.status = 'disabled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'disabled');
  END IF;
  IF v_invite.kind = 'reset' AND v_mailbox.status <> 'active' THEN
    -- دعوة إعادة تعيين لصندوق لم يُفعَّل بعد: لا تُفعَّل من هذا المسار.
    RETURN jsonb_build_object('ok', false, 'error', 'not_active');
  END IF;
  IF NOT public.employee_mailbox_password_ok(p_password) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'weak_password');
  END IF;

  INSERT INTO public.employee_mailbox_credentials (mailbox_id, password_hash, updated_at)
    VALUES (v_mailbox.id, extensions.crypt(p_password, extensions.gen_salt('bf')), now())
    ON CONFLICT (mailbox_id) DO UPDATE
      SET password_hash = EXCLUDED.password_hash, updated_at = now();

  UPDATE public.employee_mailbox_invites SET used_at = now() WHERE id = v_invite.id;

  IF v_invite.kind = 'initial' THEN
    UPDATE public.employee_mailboxes SET status = 'active' WHERE id = v_mailbox.id;
  END IF;

  INSERT INTO public.employee_mailbox_sessions (mailbox_id, token_hash, expires_at)
    VALUES (v_mailbox.id, p_session_token_hash, p_session_expires_at);

  -- قبول الدعوة (وخاصة reset) يُبطل كل الجلسات السابقة؛ الجلسة الجديدة وحدها تبقى.
  DELETE FROM public.employee_mailbox_sessions
   WHERE mailbox_id = v_mailbox.id AND token_hash <> p_session_token_hash;

  UPDATE public.employee_mailboxes SET last_login_at = now() WHERE id = v_mailbox.id;

  RETURN jsonb_build_object(
    'ok', true, 'mailbox_id', v_mailbox.id,
    'email', v_mailbox.email, 'display_name', v_mailbox.display_name);
END $$;

-- ── معلومات الدعوة (بلا استهلاك) ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_invite_info(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite public.employee_mailbox_invites%ROWTYPE;
  v_mailbox public.employee_mailboxes%ROWTYPE;
BEGIN
  SELECT * INTO v_invite
    FROM public.employee_mailbox_invites
   WHERE token_hash = p_token_hash
     AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  SELECT * INTO v_mailbox FROM public.employee_mailboxes WHERE id = v_invite.mailbox_id;
  IF NOT FOUND OR v_mailbox.status = 'disabled' THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  RETURN jsonb_build_object(
    'valid', true, 'email', v_mailbox.email,
    'display_name', v_mailbox.display_name,
    'kind', v_invite.kind, 'expires_at', v_invite.expires_at);
END $$;

-- ── التحقق من الجلسة ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_validate_session(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.employee_mailbox_sessions%ROWTYPE;
  v_mailbox public.employee_mailboxes%ROWTYPE;
BEGIN
  SELECT * INTO v_session
    FROM public.employee_mailbox_sessions
   WHERE token_hash = p_token_hash AND expires_at > now();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  SELECT * INTO v_mailbox FROM public.employee_mailboxes WHERE id = v_session.mailbox_id;
  IF NOT FOUND OR v_mailbox.status <> 'active' THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  UPDATE public.employee_mailbox_sessions SET last_used_at = now() WHERE id = v_session.id;

  RETURN jsonb_build_object(
    'valid', true, 'mailbox_id', v_mailbox.id,
    'email', v_mailbox.email, 'display_name', v_mailbox.display_name);
END $$;

-- ── تغيير كلمة المرور ───────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_change_password(
    p_token_hash text, p_current_password text, p_new_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.employee_mailbox_sessions%ROWTYPE;
  v_mailbox public.employee_mailboxes%ROWTYPE;
  v_hash text;
BEGIN
  SELECT * INTO v_session
    FROM public.employee_mailbox_sessions
   WHERE token_hash = p_token_hash AND expires_at > now();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;

  SELECT * INTO v_mailbox FROM public.employee_mailboxes WHERE id = v_session.mailbox_id;
  IF NOT FOUND OR v_mailbox.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;

  SELECT password_hash INTO v_hash
    FROM public.employee_mailbox_credentials WHERE mailbox_id = v_mailbox.id;
  IF v_hash IS NULL OR extensions.crypt(p_current_password, v_hash) <> v_hash THEN
    RETURN jsonb_build_object('ok', false, 'error', 'wrong_current_password');
  END IF;
  IF NOT public.employee_mailbox_password_ok(p_new_password) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'weak_password');
  END IF;
  IF extensions.crypt(p_new_password, v_hash) = v_hash THEN
    RETURN jsonb_build_object('ok', false, 'error', 'same_password');
  END IF;

  UPDATE public.employee_mailbox_credentials
     SET password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
         updated_at = now()
   WHERE mailbox_id = v_mailbox.id;

  -- إلغاء كل الجلسات الأخرى؛ الحالية تبقى.
  DELETE FROM public.employee_mailbox_sessions
   WHERE mailbox_id = v_mailbox.id AND token_hash <> p_token_hash;

  RETURN jsonb_build_object('ok', true);
END $$;

-- ── إلغاء جلسة ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_revoke_session(p_token_hash text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.employee_mailbox_sessions WHERE token_hash = p_token_hash;
$$;

-- ── المنح: دوال Edge وحدها (service_role) — بلا PostgREST مباشر ────────────

REVOKE ALL ON FUNCTION public.employee_mailbox_login(text, text, text, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_accept_invite(text, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_invite_info(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_validate_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_change_password(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_revoke_session(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_login(text, text, text, timestamptz, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_accept_invite(text, text, text, timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_invite_info(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_validate_session(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_change_password(text, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_revoke_session(text) TO service_role;
  END IF;
END $$;

COMMENT ON TABLE public.employee_mailboxes IS
  '20261206150000: صناديق بريد موظفي mad3oom.com — RLS بلا سياسات (service_role / SECURITY DEFINER فقط).';
COMMENT ON FUNCTION public.employee_mailbox_login(text, text, text, timestamptz, text) IS
  '20261206150000: دخول موظف — قفل بعد 5 فشل في 15 دقيقة؛ بريد مجهول = نفس شكل كلمة خاطئة.';
COMMENT ON FUNCTION public.employee_mailbox_accept_invite(text, text, text, timestamptz) IS
  '20261206150000: قبول دعوة (initial تفعّل الصندوق، reset لا) + إنشاء جلسة.';
COMMENT ON FUNCTION public.employee_mailbox_invite_info(text) IS
  '20261206150000: معلومات دعوة بلا استهلاك.';
COMMENT ON FUNCTION public.employee_mailbox_validate_session(text) IS
  '20261206150000: تحقق جلسة موظف + تحديث last_used_at.';
COMMENT ON FUNCTION public.employee_mailbox_change_password(text, text, text) IS
  '20261206150000: تغيير كلمة مرور + إلغاء الجلسات الأخرى.';
COMMENT ON FUNCTION public.employee_mailbox_revoke_session(text) IS
  '20261206150000: إلغاء جلسة موظف (تسجيل خروج).';
