-- اختبار تنفيذي لـ migrations/173_admin_trusted_devices_read_delete.sql
--
-- ما يثبته:
--   • ADMIN-SELECT: الأدمن (رتبة admin) يقرأ جهاز عميل آخر — كان صفر صفوف قبل 173.
--   • ADMIN-DELETE: الأدمن يحذف جهاز عميل آخر.
--   • NON-ADMIN: حساب عادي لا يرى جهاز حساب آخر (SELECT = صفر)، ولا يحذفه
--     (DELETE = صفر صفوف — هكذا يظهر رفض RLS: بلا صفوف مطابقة، لا 42501؛
--     و42501 لا تظهر إلا حين يفتقد الدور صلاحية الجدول نفسها).
--   • OWN-ROW: وصول صاحب الصف نفسه (قراءة + حذف) كما كان قبل 173.
--   • DEFINITIONS: السياستان الجديدتان موجودتان بشرط is_platform_staff()
--     (الصيغة المخزنة في pg_policies)، والسياسات الذاتية الأربع باقية حرفيًا.
--   • RE-APPLY: إعادة تطبيق الترحيل آمنة (لا سياسات مكررة).
--   • ROLLBACK: ملف التراجع يسقط السياستين الجديدتين ويبقي الأربع الأصلية.
--
-- النمط كما في باقي tests/sql/*.test.sql: ننمذج ما يعتمد عليه الترحيل —
-- auth.uid() كما يعرّفه Supabase، و is_platform_staff() بصيغة 040
-- (رتبة admin/support في profiles — بلا سياق المالك هنا، فسياق المالك
-- يُختبر حيًا لا في هذا النموذج).
\set ON_ERROR_STOP on
\pset tuples_only on

CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid; $$;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
END $$;

-- ── الجداول التي يمسّها الترحيل (تعريف الإنتاج من 134) ──────────────────
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY, email text, full_name text, username text,
  role text DEFAULT 'user', super_user_id uuid,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.trusted_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid,
  device_name text NOT NULL, device_fingerprint text,
  last_login timestamp with time zone DEFAULT now(),
  created_at timestamp with time zone DEFAULT now(),
  trusted_until timestamp with time zone
);

-- ── السياسات الذاتية الأربع كما هي حيًا (بلا استثناء إداري) ─────────────
ALTER TABLE public.trusted_devices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own trusted devices" ON public.trusted_devices;
CREATE POLICY "Users can view own trusted devices" ON public.trusted_devices
  AS PERMISSIVE FOR SELECT TO public USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert own trusted devices" ON public.trusted_devices;
CREATE POLICY "Users can insert own trusted devices" ON public.trusted_devices
  AS PERMISSIVE FOR INSERT TO public WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update own trusted devices" ON public.trusted_devices;
CREATE POLICY "Users can update own trusted devices" ON public.trusted_devices
  AS PERMISSIVE FOR UPDATE TO public USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete own trusted devices" ON public.trusted_devices;
CREATE POLICY "Users can delete own trusted devices" ON public.trusted_devices
  AS PERMISSIVE FOR DELETE TO public USING (auth.uid() = user_id);

-- ── is_platform_staff بصيغة 040 (بلا owner_capability: سياق المالك حيًا) ─
CREATE OR REPLACE FUNCTION public.is_platform_staff() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = auth.uid() AND p.role IN ('admin', 'support'));
$$;

GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;

-- ── البذور ───────────────────────────────────────────────────────────────
INSERT INTO auth.users (id, email) VALUES
  ('44444444-4444-4444-8444-444444444444', 'admin@test.local'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@test.local'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@test.local')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, email, full_name, role) VALUES
  ('44444444-4444-4444-8444-444444444444', 'admin@test.local', 'أدمن', 'admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a@test.local', 'حساب أ', 'user'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b@test.local', 'حساب ب', 'user')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.trusted_devices (id, user_id, device_name) VALUES
  ('d0000001-0001-4001-8001-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'جهاز أ'),
  ('d0000002-0002-4002-8002-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'جهاز ب')
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
\echo '--- applying migrations/173 (first run) ---'
\i migrations/173_admin_trusted_devices_read_delete.sql
\echo '--- applying migrations/173 (second run: idempotency) ---'
\i migrations/173_admin_trusted_devices_read_delete.sql
-- ============================================================================

-- ── 173-1: الأدمن يقرأ جهاز عميل آخر ─────────────────────────────────────
SET request.jwt.claim.sub = '44444444-4444-4444-8444-444444444444';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.trusted_devices;
  IF v_n <> 2 THEN RAISE EXCEPTION '173-1: الأدمن رأى % جهازًا والمتوقع 2', v_n; END IF;
  RAISE NOTICE 'PASS 173-1: الأدمن يقرأ جهازي العميلين (كان صفرًا قبل 173)';
END $$;
RESET ROLE;

-- ── 173-2: حساب عادي لا يرى جهاز حساب آخر، ويرى جهازه وحده ─────────────
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE v_n integer; v_own integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.trusted_devices;
  IF v_n <> 1 THEN RAISE EXCEPTION '173-2a: حساب أ رأى % أجهزة والمتوقع 1 (جهازه)', v_n; END IF;
  SELECT count(*) INTO v_own FROM public.trusted_devices
   WHERE user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  IF v_own <> 1 THEN RAISE EXCEPTION '173-2b: حساب أ لم يرَ جهازه'; END IF;
  RAISE NOTICE 'PASS 173-2: حساب أ يرى جهازه وحده لا جهاز ب';
END $$;
RESET ROLE;

-- ── 173-3: حساب عادي لا يحذف جهاز حساب آخر (صفر صفوف) ──────────────────
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  DELETE FROM public.trusted_devices
   WHERE id = 'd0000002-0002-4002-8002-000000000002';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN RAISE EXCEPTION '173-3a: حساب أ حذف % صفوف من جهاز ب والمتوقع 0', v_n; END IF;
  RAISE NOTICE 'PASS 173-3a: حساب أ لم يحذف جهاز ب (صفر صفوف)';
END $$;
RESET ROLE;
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.trusted_devices
   WHERE id = 'd0000002-0002-4002-8002-000000000002';
  IF v_n <> 1 THEN RAISE EXCEPTION '173-3b: جهاز ب اختفى بعد محاولة حذف حساب أ'; END IF;
  RAISE NOTICE 'PASS 173-3b: جهاز ب باقٍ بعد محاولة الحذف';
END $$;

-- ── 173-4: الأدمن يحذف جهاز عميل آخر ────────────────────────────────────
SET request.jwt.claim.sub = '44444444-4444-4444-8444-444444444444';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  DELETE FROM public.trusted_devices
   WHERE id = 'd0000002-0002-4002-8002-000000000002';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION '173-4: الأدمن حذف % صفوف من جهاز ب والمتوقع 1', v_n; END IF;
  RAISE NOTICE 'PASS 173-4: الأدمن حذف جهاز ب';
END $$;
RESET ROLE;

-- ── 173-5: صاحب الصف يحذف جهازه كما كان ─────────────────────────────────
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  DELETE FROM public.trusted_devices
   WHERE id = 'd0000001-0001-4001-8001-000000000001';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION '173-5: حساب أ حذف % صفوف من جهازه والمتوقع 1', v_n; END IF;
  RAISE NOTICE 'PASS 173-5: صاحب الصف يحذف جهازه كما كان';
END $$;
RESET ROLE;

-- ── 173-6: تعريفات السياسات (الصيغة المخزنة) + الأربع الأصلية باقية ────
DO $$
DECLARE v_sel text; v_del text; v_own integer; v_total integer;
BEGIN
  SELECT qual INTO v_sel FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'trusted_devices'
     AND policyname = 'trusted_devices_admin_select' AND cmd = 'SELECT';
  IF v_sel IS NULL OR position('is_platform_staff' IN v_sel) = 0 THEN
    RAISE EXCEPTION '173-6a: سياسة القراءة الإدارية غائبة أو بلا is_platform_staff: %', v_sel;
  END IF;
  SELECT qual INTO v_del FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'trusted_devices'
     AND policyname = 'trusted_devices_admin_delete' AND cmd = 'DELETE';
  IF v_del IS NULL OR position('is_platform_staff' IN v_del) = 0 THEN
    RAISE EXCEPTION '173-6b: سياسة الحذف الإدارية غائبة أو بلا is_platform_staff: %', v_del;
  END IF;
  SELECT count(*) INTO v_own FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'trusted_devices'
     AND policyname IN ('Users can view own trusted devices',
                        'Users can insert own trusted devices',
                        'Users can update own trusted devices',
                        'Users can delete own trusted devices');
  IF v_own <> 4 THEN RAISE EXCEPTION '173-6c: السياسات الذاتية الأربع لم تعد أربعًا (% بعد التطبيق)', v_own; END IF;
  SELECT count(*) INTO v_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'trusted_devices';
  IF v_total <> 6 THEN RAISE EXCEPTION '173-6d: سياسات trusted_devices % والمتوقع 6 (4 ذاتية + 2 إدارية)', v_total; END IF;
  RAISE NOTICE 'PASS 173-6: السياستان الإداريتان بشرط is_platform_staff، والأربع الذاتية باقية (المجموع 6)';
END $$;

-- ── 173-7: التراجع يسقط السياستين الجديدتين ويبقي الأربع ────────────────
\i migrations/_rollback/173_admin_trusted_devices_read_delete.down.sql
DO $$
DECLARE v_new integer; v_own integer;
BEGIN
  SELECT count(*) INTO v_new FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'trusted_devices'
     AND policyname IN ('trusted_devices_admin_select', 'trusted_devices_admin_delete');
  IF v_new <> 0 THEN RAISE EXCEPTION '173-7a: بقيت % سياسة إدارية بعد التراجع', v_new; END IF;
  SELECT count(*) INTO v_own FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'trusted_devices'
     AND policyname IN ('Users can view own trusted devices',
                        'Users can insert own trusted devices',
                        'Users can update own trusted devices',
                        'Users can delete own trusted devices');
  IF v_own <> 4 THEN RAISE EXCEPTION '173-7b: السياسات الذاتية الأربع لم تعد أربعًا (% بعد التراجع)', v_own; END IF;
  RAISE NOTICE 'PASS 173-7: التراجع أسقط السياستين الجديدتين وأبقى الأربع الذاتية';
END $$;
