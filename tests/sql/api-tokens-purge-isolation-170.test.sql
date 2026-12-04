-- ============================================================================
-- اختبار تنفيذي لـ migrations/170_api_tokens_expired_purge.sql
--
-- ما يثبته:
--   • PURGE: المنتهية تُحذف نهائيًا (مرة واحدة في الترحيل + دالة الحذف)،
--     والحية — بلا انتهاء أو معطّلة أو موقوفة — تبقى؛ وسجلات استخدام
--     المحذوفة تُحذف معها (FK ‏ON DELETE CASCADE).
--   • PAGE: فلتر قائمة الصفحة نفسه (expires_at IS NULL OR expires_at > now())
--     يخفي مفتاحًا منتهيًا حتى قبل جولة الحذف التالية.
--   • RLS: كل حساب يقرأ صفوفه وحده (SELECT)؛ ولا يحدّث/يحذف صف حساب
--     آخر (UPDATE/DELETE = صفر صفوف)؛ والمالك (admin) يرى الكل ويحدّث الكل.
--   • DEFINITIONS: السياسات الست موجودة بأسمائها وأوامرها وشروطها
--     (الصيغة المخزنة في pg_policies، لا نص المصدر).
--   • GRANTS: دالة الحذف مغلقة على anon/authenticated.
--   • CRON: مهمة 'api-token-expiry-purge' مسجّلة يوميًا 03:07 — فقط حيث
--     pg_cron محمّل (shared_preload_libraries)؛ وإلا يُتخطى بإشعار.
--   • RE-APPLY: إعادة تطبيق الترحيل آمنة (لا سياسات مكررة ولا مهام مكررة).
--
-- القيم 'k_test'/'h_test' عناصر نائبة في بيئة اختبار، ليست أسرارًا حقيقية.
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
  id uuid PRIMARY KEY, email text, full_name text, username text,
  role text DEFAULT 'user', super_user_id uuid,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
  name text NOT NULL, description text, api_key text NOT NULL,
  secret_hash text NOT NULL, secret_last_four text NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  last_used_at timestamp with time zone, revoked_at timestamp with time zone,
  scopes jsonb DEFAULT '["tickets:read"]'::jsonb NOT NULL,
  usage_count integer DEFAULT 0 NOT NULL, last_used_ip text,
  created_by_role text, expires_at timestamp with time zone,
  credential_type text DEFAULT 'api_key_secret'::text NOT NULL,
  bearer_token_hash text, bearer_last_four text, credential_group_id uuid
);
CREATE TABLE public.api_token_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_id uuid NOT NULL REFERENCES public.api_tokens(id) ON DELETE CASCADE,
  user_id uuid NOT NULL, endpoint text, method text, status_code integer,
  ip_address text, created_at timestamptz DEFAULT now() NOT NULL
);

-- ── الدوال التي يعتمد عليها الترحيل (نسخ الإنتاج: is_admin من 036،
--    is_owner_or_super_of بصيغة 095: صاحب الصف وحده) ─────────────────────
CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles
                  WHERE id = auth.uid()
                    AND (role = 'admin' OR email IN ('support@mad3oom.online','info@mad3oom.online'))); $$;

CREATE OR REPLACE FUNCTION public.is_owner_or_super_of(target_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT target_id IS NOT NULL AND auth.uid() = target_id; $$;

GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;

-- ── البذور ───────────────────────────────────────────────────────────────
INSERT INTO auth.users (id, email) VALUES
  ('44444444-4444-4444-8444-444444444444','d@admin.test'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a@co.test'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b@co.test');

INSERT INTO public.profiles (id, email, full_name, role) VALUES
  ('44444444-4444-4444-8444-444444444444','d@admin.test','مدير المنصة','admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a@co.test','حساب أ','user'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b@co.test','حساب ب','user');

-- منتهيان (أحدهما ما زال is_active=true — الحالة الحية: 12 من 150)،
-- وحيّ بانتهاء مستقبلي، وحيّ بلا انتهاء، وحيّ معطّل، وحيّ موقوف.
INSERT INTO public.api_tokens
  (id, user_id, name, api_key, secret_hash, secret_last_four, is_active, expires_at, revoked_at) VALUES
  ('e0000001-0001-4001-8001-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','مفتاح أ المنتهي','k_test_a_exp','h_test_a_exp','0001', true,  now() - interval '1 day',  NULL),
  ('e0000002-0002-4002-8002-000000000002','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','مفتاح أ الحي','k_test_a_live','h_test_a_live','0002', true,  now() + interval '30 days', NULL),
  ('e0000003-0003-4003-8003-000000000003','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','مفتاح أ بلا انتهاء','k_test_a_never','h_test_a_never','0003', true,  NULL, NULL),
  ('e0000004-0004-4004-8004-000000000004','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','مفتاح ب المنتهي','k_test_b_exp','h_test_b_exp','0004', true,  now() - interval '1 hour', NULL),
  ('e0000005-0005-4005-8005-000000000005','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','مفتاح ب المعطّل','k_test_b_off','h_test_b_off','0005', false, now() + interval '30 days', NULL),
  ('e0000006-0006-4006-8006-000000000006','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','مفتاح ب الموقوف','k_test_b_rev','h_test_b_rev','0006', true,  now() + interval '30 days', now() - interval '1 day');

INSERT INTO public.api_token_usage_logs (token_id, user_id, endpoint, method, status_code) VALUES
  ('e0000001-0001-4001-8001-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','/v1/tickets','GET',200),
  ('e0000001-0001-4001-8001-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','/v1/tickets','GET',200),
  ('e0000002-0002-4002-8002-000000000002','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','/v1/tickets','GET',200);

-- pg_cron يُنشأ فقط حيث هو محمّل (المشغّل المرقّع)؛ بلا ذلك يتخطى الترحيل
-- الجدولة والتحقق يفحصها (نمط 089)، والاختبار يتخطى تأكيد المهمة بإشعار.
DO $$
BEGIN
  IF 'pg_cron' = ANY(string_to_array(current_setting('shared_preload_libraries', true), ',')) THEN
    EXECUTE 'CREATE EXTENSION IF NOT EXISTS pg_cron';
    RAISE NOTICE 'pg_cron extension enabled for this run';
  ELSE
    RAISE NOTICE 'SKIP cron setup: pg_cron not preloaded in this cluster';
  END IF;
END $$;

-- ============================================================================
\i migrations/170_api_tokens_expired_purge.sql
-- ============================================================================

-- ── PURGE-170-1: حذف الترحيل لمرة واحدة ──────────────────────────────────
DO $$
DECLARE v_expired integer; v_total integer; v_logs_gone integer; v_logs_kept integer;
BEGIN
  SELECT count(*) INTO v_expired FROM public.api_tokens WHERE expires_at IS NOT NULL AND expires_at <= now();
  IF v_expired <> 0 THEN RAISE EXCEPTION 'PURGE-170-1: بقي % مفتاح منتهٍ بعد الترحيل', v_expired; END IF;
  SELECT count(*) INTO v_total FROM public.api_tokens;
  IF v_total <> 4 THEN RAISE EXCEPTION 'PURGE-170-1: بقي % مفاتيح، والمتوقع 4 (الحية فقط)', v_total; END IF;
  SELECT count(*) INTO v_logs_gone FROM public.api_token_usage_logs WHERE token_id = 'e0000001-0001-4001-8001-000000000001';
  IF v_logs_gone <> 0 THEN RAISE EXCEPTION 'PURGE-170-1: سجلات المفتاح المحذوف لم تُحذف معه'; END IF;
  SELECT count(*) INTO v_logs_kept FROM public.api_token_usage_logs WHERE token_id = 'e0000002-0002-4002-8002-000000000002';
  IF v_logs_kept <> 1 THEN RAISE EXCEPTION 'PURGE-170-1: سجل المفتاح الحي فُقد'; END IF;
  RAISE NOTICE 'PASS PURGE-170-1: المنتهيان حُذفا نهائيًا (والسجلات معهما) والحية الأربعة باقية';
END $$;

-- ── PURGE-170-2: دالة الحذف — خاملة بلا منتهٍ، وتحذف المنتهي الجديد ───────
DO $$
DECLARE v_n integer;
BEGIN
  v_n := public.purge_expired_api_tokens();
  IF v_n <> 0 THEN RAISE EXCEPTION 'PURGE-170-2: الدالة حذفت % بلا منتهٍ', v_n; END IF;
  INSERT INTO public.api_tokens
    (id, user_id, name, api_key, secret_hash, secret_last_four, is_active, expires_at)
    VALUES ('e0000007-0007-4007-8007-000000000007','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            'مفتاح ب المنتهي الجديد','k_test_b_exp2','h_test_b_exp2','0007', true, now() - interval '5 minutes');
  v_n := public.purge_expired_api_tokens();
  IF v_n <> 1 THEN RAISE EXCEPTION 'PURGE-170-2: الدالة حذفت % والمتوقع 1', v_n; END IF;
  IF EXISTS (SELECT 1 FROM public.api_tokens WHERE id = 'e0000007-0007-4007-8007-000000000007') THEN
    RAISE EXCEPTION 'PURGE-170-2: المنتهي الجديد ما زال في الجدول';
  END IF;
  RAISE NOTICE 'PASS PURGE-170-2: الدالة خاملة بلا منتهٍ وتحذف المنتهي الجديد وتعيد عدده';
END $$;

-- ── PAGE-170-3: فلتر قائمة الصفحة يخفي المنتهي قبل جولة الحذف ─────────────
DO $$
DECLARE v_n integer;
BEGIN
  INSERT INTO public.api_tokens
    (id, user_id, name, api_key, secret_hash, secret_last_four, is_active, expires_at)
    VALUES ('e0000008-0008-4008-8008-000000000008','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'مفتاح أ المنتهي قبل الحذف','k_test_a_exp2','h_test_a_exp2','0008', true, now() - interval '5 minutes');
  -- نفس شرط .or('expires_at.is.null,expires_at.gt.…') في loadTokens()
  SELECT count(*) INTO v_n FROM public.api_tokens
   WHERE id = 'e0000008-0008-4008-8008-000000000008'
     AND (expires_at IS NULL OR expires_at > now());
  IF v_n <> 0 THEN RAISE EXCEPTION 'PAGE-170-3: فلتر القائمة أظهر مفتاحًا منتهيًا'; END IF;
  -- ثم الحذف يزيله من الجدول نفسه
  IF public.purge_expired_api_tokens() <> 1 THEN RAISE EXCEPTION 'PAGE-170-3: الحذف لم يزل المنتهي'; END IF;
  RAISE NOTICE 'PASS PAGE-170-3: فلتر القائمة يخفي المنتهي حتى قبل جولة الحذف';
END $$;

-- ── RLS-170-4: قراءة — كل حساب يرى صفوفه وحده؛ المالك يرى الكل ───────────
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.api_tokens;
  IF v_n <> 2 THEN RAISE EXCEPTION 'RLS-170-4a: حساب أ رأى % صفوف والمتوقع 2', v_n; END IF;
  RAISE NOTICE 'PASS RLS-170-4a: حساب أ يرى صفيه وحدهما';
END $$;
RESET ROLE;

SET request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.api_tokens;
  IF v_n <> 2 THEN RAISE EXCEPTION 'RLS-170-4b: حساب ب رأى % صفوف والمتوقع 2', v_n; END IF;
  RAISE NOTICE 'PASS RLS-170-4b: حساب ب يرى صفيه وحدهما';
END $$;
RESET ROLE;

SET request.jwt.claim.sub = '44444444-4444-4444-8444-444444444444';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.api_tokens;
  IF v_n <> 4 THEN RAISE EXCEPTION 'RLS-170-4c: المالك رأى % صفوف والمتوقع 4', v_n; END IF;
  RAISE NOTICE 'PASS RLS-170-4c: المالك (admin) يرى مفاتيح كل الحسابات';
END $$;
RESET ROLE;

-- ── RLS-170-5: كتابة — حساب لا يحدّث/يحذف صف حساب آخر ────────────────────
SET request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  UPDATE public.api_tokens SET is_active = false WHERE id = 'e0000002-0002-4002-8002-000000000002';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN RAISE EXCEPTION 'RLS-170-5a: حساب ب حدّث صف حساب أ (% صفوف)', v_n; END IF;
  DELETE FROM public.api_tokens WHERE id = 'e0000002-0002-4002-8002-000000000002';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN RAISE EXCEPTION 'RLS-170-5b: حساب ب حذف صف حساب أ (% صفوف)', v_n; END IF;
  RAISE NOTICE 'PASS RLS-170-5ab: حساب ب لا يحدّث ولا يحذف صف حساب أ (صفر صفوف)';
END $$;
RESET ROLE;

SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  UPDATE public.api_tokens SET is_active = false WHERE id = 'e0000002-0002-4002-8002-000000000002';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'RLS-170-5c: حساب أ لم يحدّث صفه (% صفوف)', v_n; END IF;
  UPDATE public.api_tokens SET is_active = true WHERE id = 'e0000002-0002-4002-8002-000000000002';
  RAISE NOTICE 'PASS RLS-170-5c: حساب أ يحدّث صفه (وأعاده كما كان)';
END $$;
RESET ROLE;

SET request.jwt.claim.sub = '44444444-4444-4444-8444-444444444444';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  UPDATE public.api_tokens SET is_active = false WHERE id = 'e0000005-0005-4005-8005-000000000005';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'RLS-170-5d: المالك لم يحدّث صف حساب ب (% صفوف)', v_n; END IF;
  UPDATE public.api_tokens SET is_active = false WHERE id = 'e0000005-0005-4005-8005-000000000005';
  RAISE NOTICE 'PASS RLS-170-5d: المالك يحدّث صف أي حساب (إشراف محفوظ)';
END $$;
RESET ROLE;

-- ── RLS-170-6: تعريفات السياسات الست (الصيغة المخزنة في pg_policies) ──────
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'api_tokens';
  IF v_n <> 6 THEN RAISE EXCEPTION 'RLS-170-6: % سياسات على api_tokens والمتوقع 6', v_n; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Admin can view all api tokens'
                  AND cmd = 'SELECT' AND permissive = 'PERMISSIVE'
                  AND qual LIKE '%is_admin()%' AND qual LIKE '%is_owner_or_super_of(user_id)%') THEN
    RAISE EXCEPTION 'RLS-170-6: تعريف Admin can view all api tokens لا يطابق الحي'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Admin can update any api token'
                  AND cmd = 'UPDATE'
                  AND qual LIKE '%is_admin()%' AND qual LIKE '%is_owner_or_super_of(user_id)%'
                  AND with_check LIKE '%is_admin()%' AND with_check LIKE '%is_owner_or_super_of(user_id)%') THEN
    RAISE EXCEPTION 'RLS-170-6: تعريف Admin can update any api token لا يطابق الحي'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Admin can delete any api token'
                  AND cmd = 'DELETE' AND qual LIKE '%is_admin()%' AND qual LIKE '%is_owner_or_super_of(user_id)%') THEN
    RAISE EXCEPTION 'RLS-170-6: تعريف Admin can delete any api token لا يطابق الحي'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can view their own api tokens'
                  AND cmd = 'SELECT' AND qual LIKE '%auth.uid() = user_id%') THEN
    RAISE EXCEPTION 'RLS-170-6: تعريف Users can view their own api tokens لا يطابق الحي'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can toggle active state of their own tokens'
                  AND cmd = 'UPDATE' AND qual LIKE '%auth.uid() = user_id%' AND with_check LIKE '%auth.uid() = user_id%') THEN
    RAISE EXCEPTION 'RLS-170-6: تعريف Users can toggle active state of their own tokens لا يطابق الحي'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users can delete their own api tokens'
                  AND cmd = 'DELETE' AND qual LIKE '%auth.uid() = user_id%') THEN
    RAISE EXCEPTION 'RLS-170-6: تعريف Users can delete their own api tokens لا يطابق الحي'; END IF;
  RAISE NOTICE 'PASS RLS-170-6: السياسات الست بأسمائها وأوامرها وشروطها المخزنة';
END $$;

-- ── RLS-170-7: دالة الحذف مغلقة على anon/authenticated ────────────────────
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.purge_expired_api_tokens()', 'EXECUTE') THEN
    RAISE EXCEPTION 'RLS-170-7: anon ينفّذ دالة الحذف';
  END IF;
  IF has_function_privilege('authenticated', 'public.purge_expired_api_tokens()', 'EXECUTE') THEN
    RAISE EXCEPTION 'RLS-170-7: authenticated ينفّذ دالة الحذف';
  END IF;
  RAISE NOTICE 'PASS RLS-170-7: دالة الحذف مغلقة على anon/authenticated';
END $$;

-- ── CRON-170-8: المهمة اليومية — فقط حيث pg_cron موجود ───────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF NOT EXISTS (SELECT 1 FROM cron.job
                    WHERE jobname = 'api-token-expiry-purge'
                      AND schedule = '7 3 * * *' AND active) THEN
      RAISE EXCEPTION 'CRON-170-8: مهمة api-token-expiry-purge غير مسجّلة أو غير فعّالة';
    END IF;
    RAISE NOTICE 'PASS CRON-170-8: مهمة الحذف اليومي مسجّلة 03:07 وفعّالة';
  ELSE
    RAISE NOTICE 'SKIP CRON-170-8: pg_cron غير موجود في هذه القاعدة (يُفحص حيًا عند التطبيق)';
  END IF;
END $$;

-- ── REAPPLY-170-9: إعادة تطبيق الترحيل آمنة ───────────────────────────────
\i migrations/170_api_tokens_expired_purge.sql
DO $$
DECLARE v_policies integer; v_jobs integer;
BEGIN
  SELECT count(*) INTO v_policies FROM pg_policies WHERE schemaname = 'public' AND tablename = 'api_tokens';
  IF v_policies <> 6 THEN RAISE EXCEPTION 'REAPPLY-170-9: بعد إعادة التطبيق % سياسات والمتوقع 6', v_policies; END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    SELECT count(*) INTO v_jobs FROM cron.job WHERE jobname = 'api-token-expiry-purge';
    IF v_jobs <> 1 THEN RAISE EXCEPTION 'REAPPLY-170-9: بعد إعادة التطبيق % مهام والمتوقع 1', v_jobs; END IF;
  END IF;
  RAISE NOTICE 'PASS REAPPLY-170-9: إعادة تطبيق الترحيل آمنة (لا تكرار سياسات ولا مهام)';
END $$;

RESET ROLE;
SET request.jwt.claim.sub = '';

SELECT 'ALL API TOKENS PURGE-ISOLATION-170 TESTS PASSED';
