-- ============================================================================
-- اختبار تنفيذي لـ 20261129110000: إصلاح 42804 في قائمة أعضاء مشروع الواتساب.
--
-- الخطأ: list_whatsapp_project_members (من 010000) تعلن email text لكن
-- RETURN QUERY تختار u.email من auth.users وهو character varying(255)
-- حياً (GoTrue) — ففحص RETURN QUERY يرفع 42804 عند كل استدعاء، حتى
-- بصفر أعضاء، فيعرض قسم «فريق مشروع الواتساب» الخطأ بدل القائمة.
-- الإصلاح: u.email::text (سطر واحد).
--
-- يثبّت الخصائص التالية، كل واحدة تفشل إن انكسرت:
--
--   ⓪ الشكل القديم (نسخة حرفية من 010000) يفشل فعلاً بـ 42804 — يثبت
--      أن الاختبار يرى الخطأ أصلاً (لا اختبار أعمى).
--   ① بعد الترحيل: المالك يستدعي القائمة بصفر أعضاء فتنجح وترجع صفر صفوف
--      (الحالة الحية بالضبط: صفر صفوف، ومع ذلك كان الخطأ يظهر).
--   ② بعد إضافة عضو: الاستدعاء ينجح ويرجع صفاً واحداً بالبريد الصحيح
--      والصلاحيات الصحيحة، ونوع عمود email هو text فعلاً.
--   ③ غير المالك ما زال يُرفض برسالة الصلاحية العربية — البوابة سليمة.
--   ④ إعادة تطبيق الترحيل آمنة (idempotent) والقائمة سليمة بعدها.
--   ⑤ التعريف المخزَّن يحمل الصبّ u.email::text (حارس ضد إعادة تطبيق
--      تعريف 010000 القديم فوق الإصلاح).
--
-- ⚠ عمود auth.users.email هنا character varying(255) عمداً — نوع GoTrue
-- الحي. لو كان text لاختفى الخطأ من الاختبار نفسه (الصبّ يصير تحصيل
-- حاصل)، ولفشل الفحص ⓪ في إثبات وجود الخطأ أصلاً.
--
-- يحمّل ملف الترحيل نفسه، لا نسخاً منسوخة من جسمه.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid; $$;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email character varying(255));

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
GRANT USAGE ON SCHEMA auth, public, extensions TO authenticated, anon, service_role;

-- ── الحد الأدنى من شروط 010000 المسبقة (جداول + دالة المالك) ─────────────
CREATE TABLE IF NOT EXISTS public.integrations (
  id uuid PRIMARY KEY,
  user_id uuid,
  provider text,
  phone text,
  metadata jsonb
);

CREATE TABLE IF NOT EXISTS public.whatsapp_project_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL REFERENCES public.integrations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  permissions text[] NOT NULL DEFAULT '{}'::text[],
  added_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_project_members_one_row_per_user_test
    UNIQUE (integration_id, user_id)
);

-- نسخة حرفية من is_whatsapp_project_owner في 010000.
CREATE OR REPLACE FUNCTION public.is_whatsapp_project_owner(p_integration_id uuid)
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.integrations
        WHERE id = p_integration_id
          AND user_id = auth.uid()
    );
$$;

-- ── البذرة: مالك + عضوان محتملان + مشروع واتساب ─────────────────────────
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.com'),
  ('00000000-0000-0000-0000-0000000000a2', 'member@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.integrations (id, user_id, provider, phone, metadata) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'whatsapp', '+201001234567', '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- ── ⓪ الشكل القديم (نسخة حرفية من 010000: u.email بلا صبّ) يفشل بـ 42804
CREATE OR REPLACE FUNCTION public.list_whatsapp_project_members(p_integration_id uuid)
    RETURNS TABLE (
        user_id     uuid,
        email       text,
        permissions text[],
        added_by    uuid,
        created_at  timestamptz
    )
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = public
AS $$
begin
    if not public.is_whatsapp_project_owner(p_integration_id) then
        raise exception 'ليس لديك صلاحية عرض أعضاء هذا المشروع';
    end if;

    return query
        select
            m.user_id,
            u.email,
            m.permissions,
            m.added_by,
            m.created_at
        from public.whatsapp_project_members m
        join auth.users u on u.id = m.user_id
        where m.integration_id = p_integration_id
        order by m.created_at;
end;
$$;

DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  BEGIN
    PERFORM * FROM public.list_whatsapp_project_members('00000000-0000-0000-0000-0000000000b1');
    RAISE EXCEPTION 'FAIL 0: الشكل القديم نجح بدل أن يفشل بـ 42804 — الاختبار لا يرى الخطأ';
  EXCEPTION WHEN datatype_mismatch THEN
    RAISE NOTICE 'PASS 0: الشكل القديم (u.email بلا صبّ) يفشل بـ 42804 كما في الإنتاج';
  END;
END $$;

-- ── تطبيق ترحيل الإصلاح ──────────────────────────────────────────────────
\i migrations/20261129110000_whatsapp_project_members_email_text.sql

-- ── ① المالك يستدعي القائمة بصفر أعضاء: تنجح وترجع صفر صفوف ─────────────
DO $$
DECLARE v_count int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  SELECT count(*) INTO v_count
    FROM public.list_whatsapp_project_members('00000000-0000-0000-0000-0000000000b1');
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL 1: القائمة بصفر أعضاء رجعت % لا 0', v_count;
  END IF;
  RAISE NOTICE 'PASS 1: المالك يستدعي القائمة بصفر أعضاء فتنجح وترجع صفر صفوف (الحالة الحية)';
END $$;

-- ── ② بعد إضافة عضو: صف واحد بالبريد والصلاحيات، وعمود email من نوع text ─
INSERT INTO public.whatsapp_project_members (integration_id, user_id, permissions, added_by)
VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a2',
        ARRAY['conversations.view', 'conversations.reply'], '00000000-0000-0000-0000-0000000000a1')
ON CONFLICT (integration_id, user_id) DO NOTHING;

DO $$
DECLARE
  v_count int;
  v_email text;
  v_email_type text;
  v_permissions text[];
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  SELECT count(*) INTO v_count
    FROM public.list_whatsapp_project_members('00000000-0000-0000-0000-0000000000b1');
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL 2: القائمة بعد إضافة عضو رجعت % لا 1', v_count;
  END IF;
  SELECT email, permissions INTO v_email, v_permissions
    FROM public.list_whatsapp_project_members('00000000-0000-0000-0000-0000000000b1');
  IF v_email <> 'member@example.com' THEN
    RAISE EXCEPTION 'FAIL 2: البريد المرجع % لا member@example.com', v_email;
  END IF;
  IF v_permissions <> ARRAY['conversations.view', 'conversations.reply']::text[] THEN
    RAISE EXCEPTION 'FAIL 2: الصلاحيات المرجعة % لا [view, reply]', v_permissions;
  END IF;
  SELECT pg_typeof(email)::text INTO v_email_type
    FROM public.list_whatsapp_project_members('00000000-0000-0000-0000-0000000000b1')
   LIMIT 1;
  IF v_email_type <> 'text' THEN
    RAISE EXCEPTION 'FAIL 2: نوع عمود email المرجع % لا text', v_email_type;
  END IF;
  RAISE NOTICE 'PASS 2: عضو واحد بالبريد والصلاحيات الصحيحين، وعمود email من نوع text';
END $$;

-- ── ③ غير المالك يُرفض برسالة الصلاحية العربية ───────────────────────────
DO $$
DECLARE v_denied boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true);
  BEGIN
    PERFORM * FROM public.list_whatsapp_project_members('00000000-0000-0000-0000-0000000000b1');
  EXCEPTION WHEN raise_exception THEN
    v_denied := true;
    IF SQLERRM NOT LIKE '%ليس لديك صلاحية عرض أعضاء هذا المشروع%' THEN
      RAISE EXCEPTION 'FAIL 3: رسالة رفض غير متوقعة: %', SQLERRM;
    END IF;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'FAIL 3: غير المالك استدعى القائمة بلا رفض';
  END IF;
  RAISE NOTICE 'PASS 3: غير المالك يُرفض برسالة الصلاحية العربية — البوابة سليمة بعد الإصلاح';
END $$;

-- ── ④ إعادة تطبيق الترحيل آمنة والقائمة سليمة بعدها ─────────────────────
\i migrations/20261129110000_whatsapp_project_members_email_text.sql

DO $$
DECLARE v_count int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  SELECT count(*) INTO v_count
    FROM public.list_whatsapp_project_members('00000000-0000-0000-0000-0000000000b1');
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL 4: القائمة بعد إعادة تطبيق الترحيل رجعت % لا 1', v_count;
  END IF;
  RAISE NOTICE 'PASS 4: إعادة تطبيق الترحيل آمنة والقائمة سليمة بعدها';
END $$;

-- ── ⑤ التعريف المخزَّن يحمل الصبّ (حارس ضد إعادة تطبيق تعريف 010000) ────
DO $$
BEGIN
  IF pg_get_functiondef('public.list_whatsapp_project_members(uuid)'::regprocedure)
     NOT LIKE '%u.email::text%' THEN
    RAISE EXCEPTION 'FAIL 5: التعريف المخزَّن بلا صبّ u.email::text';
  END IF;
  RAISE NOTICE 'PASS 5: التعريف المخزَّن يحمل u.email::text';
END $$;

\echo 'ALL WHATSAPP PROJECT MEMBERS 42804 TESTS PASSED'
