-- ============================================================================
-- اختبار تنفيذي لـ migrations/174_admin_platform_stats.sql
--
-- ما يثبته:
--   • ADMIN-174-1: الأدمن العادي (role='admin' بلا elevated_admin) يأخذ
--     عبر admin_platform_stats() العدّادات الحقيقية الكاملة.
--   • ADMIN-174-2: أرقام الـRPC مطابقة للعدّ المباشر بامتياز المالك
--     (نفس الأرقام من مصدرين مستقلين).
--   • DENY-174-3: مستخدم عادي (authenticated بلا admin) يُرفض بـ 42501.
--   • DENY-174-4: بلا جلسة (anon بلا JWT) يُرفض بـ 42501.
--   • TEAM-174-5: ‏admin_team_chat_replies(p_since)‎ تعيد ردود الدعم فقط
--     (is_admin_reply) منذ p_since، بصفوف (sender_id, created_at)؛
--     وp_since=NULL تعيد الكل؛ وغير الإدارة يُرفض بـ 42501.
--   • GRANTS-174-6: الدالتان ممنوحتان لـ authenticated ومغلقتان على anon.
--   • REAPPLY-174-7: إعادة تطبيق الترحيل آمنة (create or replace + منح مكررة).
--
-- is_admin() هنا بنسخة 040 حرفيًا (role='admin' OR owner_capability('admin'))،
-- مع owner_capability مثبَّتة بـ false لأن الاختبار يثبت بوابة الأدمن لا فرع المالك.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid; $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.role', true),''); $$;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon;

-- ── الجداول التي يمسّها الترحيل (تعريف الإنتاج من 10_tables.sql) ──────────
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, email text, full_name text,
  role text DEFAULT 'user', ban_status text DEFAULT 'none',
  two_factor_enabled boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.trusted_devices (
  id uuid DEFAULT gen_random_uuid() NOT NULL, user_id uuid,
  device_name text NOT NULL, device_fingerprint text,
  last_login timestamptz DEFAULT now(), created_at timestamptz DEFAULT now(),
  trusted_until timestamptz
);
CREATE TABLE public.chat_sessions (
  id uuid DEFAULT gen_random_uuid() NOT NULL, user_id uuid,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.chat_messages (
  id uuid DEFAULT gen_random_uuid() NOT NULL, session_id uuid, sender_id uuid,
  message_text text NOT NULL, is_bot_reply boolean DEFAULT false,
  created_at timestamptz DEFAULT now(), is_admin_reply boolean DEFAULT false
);

-- ── الدوال التي يعتمد عليها الترحيل (نسخ الإنتاج: is_admin من 040) ─────────
CREATE OR REPLACE FUNCTION public.owner_capability(p_capability text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT false; $$;

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
      OR public.owner_capability('admin'); $$;

GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;

-- ── البذور: أدمن + عادي + دعم + محظور + مفعّل 2FA ────────────────────────
INSERT INTO auth.users (id, email) VALUES
  ('44444444-4444-4444-8444-444444444444','admin@test.test'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a@test.test'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b@test.test'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','c@test.test'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','d@test.test');

INSERT INTO public.profiles (id, email, full_name, role, ban_status, two_factor_enabled) VALUES
  ('44444444-4444-4444-8444-444444444444','admin@test.test','أدمن','admin','none',false),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a@test.test','مستخدم أ','user','none',false),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b@test.test','دعم ب','support','none',false),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','c@test.test','محظور ج','user','banned',false),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','d@test.test','مستخدم د','user','none',true);

-- 4 أجهزة موزعة على 3 حسابات (الأدمن منها واحد فقط — قراءة RLS المباشرة كانت ستعيد 1)
INSERT INTO public.trusted_devices (user_id, device_name) VALUES
  ('44444444-4444-4444-8444-444444444444','admin-phone'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a-laptop'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a-phone'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b-laptop');

-- 3 جلسات (للأدمن واحدة فقط)
INSERT INTO public.chat_sessions (id, user_id) VALUES
  ('11111111-1111-4111-8111-111111111111','44444444-4444-4444-8444-444444444444'),
  ('22222222-2222-4222-8222-222222222222','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('33333333-3333-4333-8333-333333333333','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

-- 6 رسائل: 2 رد بوت + 3 رد دعم (واحد قديم 10 أيام) + 1 رسالة مستخدم عادية
INSERT INTO public.chat_messages (session_id, sender_id, message_text, is_bot_reply, is_admin_reply, created_at) VALUES
  ('22222222-2222-4222-8222-222222222222','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','سؤال','false','false', now() - interval '3 days'),
  ('22222222-2222-4222-8222-222222222222',NULL,'رد آلي','true','false', now() - interval '3 days'),
  ('22222222-2222-4222-8222-222222222222',NULL,'رد آلي 2','true','false', now() - interval '2 days'),
  ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','رد دعم قديم','false','true', now() - interval '10 days'),
  ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','رد دعم حديث','false','true', now() - interval '2 hours'),
  ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444','رد أدمن','false','true', now() - interval '5 minutes');

-- ============================================================================
\i migrations/174_admin_platform_stats.sql
-- ============================================================================

-- ── ADMIN-174-1 + ADMIN-174-2: الأدمن يأخذ الأرقام الحقيقية، مطابقة للعدّ المباشر ──
SET ROLE authenticated;
SET request.jwt.claim.sub = '44444444-4444-4444-8444-444444444444';
DO $$
DECLARE v_rpc jsonb; v_direct jsonb;
BEGIN
  v_rpc := public.admin_platform_stats();
  SELECT jsonb_build_object(
    'trusted_devices', (SELECT count(*)::int FROM public.trusted_devices),
    'chat_sessions', (SELECT count(*)::int FROM public.chat_sessions),
    'chat_messages', (SELECT count(*)::int FROM public.chat_messages),
    'bot_replies', (SELECT count(*)::int FROM public.chat_messages WHERE is_bot_reply = true)
  ) INTO v_direct;
  IF v_rpc <> jsonb_build_object('trusted_devices', 4, 'chat_sessions', 3, 'chat_messages', 6, 'bot_replies', 2) THEN
    RAISE EXCEPTION 'ADMIN-174-1: RPC أعاد % والمتوقع {4,3,6,2}', v_rpc;
  END IF;
  IF v_rpc <> v_direct THEN
    RAISE EXCEPTION 'ADMIN-174-2: RPC % ≠ العدّ المباشر %', v_rpc, v_direct;
  END IF;
  RAISE NOTICE 'PASS ADMIN-174-1/2: الأدمن يأخذ {4,3,6,2} مطابقة للعدّ المباشر بامتياز المالك';
END $$;

-- ── TEAM-174-5: ردود الدعم منذ p_since، ثم الكل مع NULL ───────────────────
DO $$
DECLARE v_n integer; v_all integer; v_bot integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.admin_team_chat_replies(now() - interval '1 day');
  IF v_n <> 2 THEN RAISE EXCEPTION 'TEAM-174-5: منذ يوم % والمتوقع 2 (ردّا الدعم الحديثان)', v_n; END IF;
  SELECT count(*) INTO v_all FROM public.admin_team_chat_replies(NULL);
  IF v_all <> 3 THEN RAISE EXCEPTION 'TEAM-174-5: بلا حد % والمتوقع 3', v_all; END IF;
  SELECT count(*) INTO v_bot FROM public.admin_team_chat_replies(NULL) WHERE sender_id IS NULL;
  IF v_bot <> 0 THEN RAISE EXCEPTION 'TEAM-174-5: ردود البوت (sender NULL) تسرّبت إلى ردود الدعم'; END IF;
  RAISE NOTICE 'PASS TEAM-174-5: منذ يوم 2، والكل 3، وبلا ردود بوت';
END $$;
RESET ROLE;

-- ── DENY-174-3: مستخدم عادي يُرفض بـ 42501 ───────────────────────────────
SET ROLE authenticated;
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DO $$
BEGIN
  PERFORM public.admin_platform_stats();
  RAISE EXCEPTION 'DENY-174-3: مستخدم عادي نفّذ admin_platform_stats';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'PASS DENY-174-3a: مستخدم عادي يُرفض من admin_platform_stats بـ 42501';
END $$;
DO $$
BEGIN
  PERFORM public.admin_team_chat_replies(NULL);
  RAISE EXCEPTION 'DENY-174-3: مستخدم عادي نفّذ admin_team_chat_replies';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'PASS DENY-174-3b: مستخدم عادي يُرفض من admin_team_chat_replies بـ 42501';
END $$;
RESET ROLE;

-- ── DENY-174-4: بلا جلسة (anon بلا JWT) يُرفض بـ 42501 ───────────────────
SET ROLE anon;
SET request.jwt.claim.sub = '';
DO $$
BEGIN
  PERFORM public.admin_platform_stats();
  RAISE EXCEPTION 'DENY-174-4: anon نفّذ admin_platform_stats';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'PASS DENY-174-4a: anon بلا جلسة يُرفض من admin_platform_stats بـ 42501';
END $$;
DO $$
BEGIN
  PERFORM public.admin_team_chat_replies(NULL);
  RAISE EXCEPTION 'DENY-174-4: anon نفّذ admin_team_chat_replies';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'PASS DENY-174-4b: anon بلا جلسة يُرفض من admin_team_chat_replies بـ 42501';
END $$;
RESET ROLE;
SET request.jwt.claim.sub = '';

-- ── GRANTS-174-6: المنح ───────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.admin_platform_stats()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.admin_team_chat_replies(timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'GRANTS-174-6: authenticated لا ينفّذ إحدى الدالتين';
  END IF;
  IF has_function_privilege('anon', 'public.admin_platform_stats()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.admin_team_chat_replies(timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'GRANTS-174-6: anon ينفّذ إحدى الدالتين';
  END IF;
  RAISE NOTICE 'PASS GRANTS-174-6: authenticated ينفّذ، anon مغلق';
END $$;

-- ── REAPPLY-174-7: إعادة تطبيق الترحيل آمنة ──────────────────────────────
\i migrations/174_admin_platform_stats.sql
SET ROLE authenticated;
SET request.jwt.claim.sub = '44444444-4444-4444-8444-444444444444';
DO $$
DECLARE v_rpc jsonb;
BEGIN
  v_rpc := public.admin_platform_stats();
  IF v_rpc <> jsonb_build_object('trusted_devices', 4, 'chat_sessions', 3, 'chat_messages', 6, 'bot_replies', 2) THEN
    RAISE EXCEPTION 'REAPPLY-174-7: بعد إعادة التطبيق RPC أعاد %', v_rpc;
  END IF;
  RAISE NOTICE 'PASS REAPPLY-174-7: إعادة تطبيق الترحيل آمنة والأرقام ثابتة';
END $$;

RESET ROLE;
SET request.jwt.claim.sub = '';

SELECT 'ALL ADMIN PLATFORM STATS-174 TESTS PASSED';
