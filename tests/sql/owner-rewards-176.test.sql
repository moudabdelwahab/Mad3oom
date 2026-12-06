-- ============================================================================
-- اختبار تنفيذي لـ migrations/176_owner_rewards_management.sql.
--
-- يثبّت الخصائص التي طُلبت صراحةً، كل واحدة تفشل إن انكسرت:
--
--   ① غير المالك يُرفض بـ 42501 في الدوال الثلاث.
--   ② `owner_rewards_overview()`: محافظتان + مجاميع صحيحة (عدد المحافظ،
--      مجموع النقاط، عدد Pro، عدد صفوف السجل)، وحدّ غير صالح 22023.
--   ③ `owner_grant_reward()`: الحراس — مستخدم NULL 22023، مبلغ صفر/NULL
--      22023، سبب فارغ 22023، مبلغ فوق الحد 22023، مستخدم غائب P0002،
--      الذات 42501، محفظة مجمّدة تُرفض بلا أي كتابة.
--   ④ منح ناجح (+50): الرصيد الكلي والمتاح والمستوى وprofiles.points
--      تتحدث معًا، وصف سجل واحد بالمبلغ والرصيد بعده والسبب والمنفّذ،
--      وصف reward_activity_logs('owner_grant') واحد — ولا كتابة بلا سجل.
--   ⑤ منح لمستخدم بلا محفظة: تُنشأ المحفظة مبذورةً من profiles.points
--      (لا من صفر — النقاط التي ضبطها owner_set_user_points بلا صف
--      محفظة لا تُمحى)، ثم يُضاف المنح فوقها.
--   ⑥ خصم ناجح (−20) يحدّث الرصيد والسجل؛ وخصم فوق الرصيد المتاح 22023
--      بلا أي تغيير رصيد ولا صف سجل جديد.
--   ⑦ عبور عتبة Pro: منح يرفع الرصيد فوق 1000 يضبط المستوى
--      'محترف (Pro)' وis_pro وpro_badge_earned_at؛ ومنح لاحق لا يغيّر
--      وقت الشارة.
--   ⑧ `owner_rewards_ledger()`: الكل ثم الفلترة بمستخدم واحد، ورفض غير
--      المالك 42501، وحدّ غير صالح 22023.
--   ⑨ RLS على rewards_ledger مفعّلة مع سياسة select_own، والجدول بلا
--      منح INSERT/UPDATE/DELETE لأي دور.
--   ⑩ التراجع يسقط الدوال الثلاث والجدول؛ وإعادة تطبيق 176 تنجح،
--      والمنح يعمل بعدها.
--
-- النمط منسوخ من owner-no-redirect-147.test.sql: دور authenticated
-- حقيقي + ادعاء JWT عبر request.jwt.claim.sub، لأن postgres يتجاوز RLS.
-- المتعاونون يُبذَرون بنسخ دنيا تحاكي توقيعاتها الحيّة: owner_capability
-- عبر test.is_owner، و_owner_require() يرفع 42501 بلا قدرة owner_only،
-- وcalc_membership_level() منسوخة حرفيًا من تعريفها الحي (العتبات
-- 1001/301/101). ومحفِّز النقاط 008 غير مثبَّت هنا: سلوكه (يسمح لغير
-- الذات مع علم التجاوز) طبقة ثانية، ورفض الذات يُختبر على مستوى الـRPC.
--
-- لم تُنفَّذ محليًا إن غاب Postgres (run-sql-tests.sh يتخطاها بصوت عالٍ) —
-- تُنفَّذ في CI.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

CREATE SCHEMA IF NOT EXISTS auth;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid; $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
GRANT USAGE ON SCHEMA auth, public TO authenticated, anon;

-- ── بذور الجداول (الأعمدة التي يقرؤها الترحيل وحدها) ────────────────────
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, email text, full_name text, role text DEFAULT 'user',
  points integer DEFAULT 0,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
-- user_id فريد بقيد UNIQUE (لا PRIMARY KEY) كما هو حيًا — الترحيل 176
-- يشترط contype = 'u' لـ ON CONFLICT.
CREATE TABLE public.user_wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE, total_points integer DEFAULT 0,
  available_points integer DEFAULT 0, pending_points integer DEFAULT 0,
  membership_level text DEFAULT 'عضو جديد', is_pro boolean DEFAULT false,
  pro_badge_earned_at timestamptz, is_frozen boolean DEFAULT false,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.reward_activity_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid,
  activity_type text NOT NULL, details jsonb,
  created_at timestamptz DEFAULT now());

-- ── بذور الدوال التي يعتمد عليها الترحيل (نسخ دنيا) ─────────────────────
CREATE OR REPLACE FUNCTION public.owner_capability(p_cap text) RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT current_setting('test.is_owner', true) = '1'; $$;
CREATE OR REPLACE FUNCTION public._owner_require() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
begin
  if not coalesce(public.owner_capability('owner_only'), false) then
    raise exception 'لوحة المالك في سياق «مالك المنصة» فقط' using errcode = '42501';
  end if;
end $$;
-- منسوخة حرفيًا من التعريف الحي (العتبات 1001/301/101).
CREATE OR REPLACE FUNCTION public.calc_membership_level(p_points integer) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
    SELECT CASE
        WHEN p_points >= 1001 THEN 'محترف (Pro)'
        WHEN p_points >= 301 THEN 'خبير'
        WHEN p_points >= 101 THEN 'عضو نشط'
        ELSE 'عضو جديد'
    END;
$$;

\i migrations/176_owner_rewards_management.sql

-- ── بذور البيانات ───────────────────────────────────────────────────────
DO $$
DECLARE
  v_owner uuid := '11111111-1111-4111-8111-111111111111';
  v_admin uuid := '22222222-2222-4222-8222-222222222222';
  v_user1 uuid := '55555555-5555-4555-8555-555555555555';
  v_user2 uuid := '66666666-6666-4666-8666-666666666666';
  v_user3 uuid := '77777777-7777-4777-8777-777777777777';
BEGIN
  INSERT INTO public.profiles (id, full_name, email, role, points) VALUES
    (v_owner, 'مالك المنصة',     'owner@mad3oom.com', 'platform_owner', 0),
    (v_admin, 'إداري الوحدة',    'admin@mad3oom.com', 'admin',          0),
    (v_user1, 'عميل أول',        'user1@example.com', 'user',         120),
    (v_user2, 'عميل بلا محفظة',  'user2@example.com', 'user',          50),
    (v_user3, 'عميل مجمّد',      'user3@example.com', 'user',          80);
  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'owner@mad3oom.com'), (v_admin, 'admin@mad3oom.com'),
    (v_user1, 'user1@example.com'), (v_user2, 'user2@example.com'),
    (v_user3, 'user3@example.com');
  INSERT INTO public.user_wallets (user_id, total_points, available_points, pending_points, membership_level, is_pro, is_frozen) VALUES
    (v_user1, 120, 100, 20, 'عضو نشط', false, false),
    (v_user3, 80, 80, 0, 'عضو جديد', false, true);
END $$;

-- ① غير المالك يُرفض بـ 42501 في الدوال الثلاث.
DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
  PERFORM set_config('test.is_owner', '0', true);
  BEGIN PERFORM public.owner_rewards_overview(); RAISE EXCEPTION 'FAIL ①: overview not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '42501' THEN RAISE EXCEPTION 'FAIL ①: overview wrong code %: expected 42501', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_grant_reward('55555555-5555-4555-8555-555555555555', 10, 'اختبار'); RAISE EXCEPTION 'FAIL ①: grant not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '42501' THEN RAISE EXCEPTION 'FAIL ①: grant wrong code %: expected 42501', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_rewards_ledger(); RAISE EXCEPTION 'FAIL ①: ledger not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '42501' THEN RAISE EXCEPTION 'FAIL ①: ledger wrong code %: expected 42501', SQLSTATE; END IF; END;
  RAISE NOTICE 'PASS ① غير المالك يُرفض بـ 42501 في الدوال الثلاث';
END $$;

-- ② owner_rewards_overview: محافظتان + مجاميع صحيحة + حد غير صالح.
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_rewards_overview();
  IF jsonb_array_length(r -> 'wallets') <> 2 THEN RAISE EXCEPTION 'FAIL ②: wallets expected 2, got %', r; END IF;
  IF (r -> 'wallets' -> 0 ->> 'user_email') <> 'user1@example.com' THEN RAISE EXCEPTION 'FAIL ②: first wallet should be user1 (120 pts): %', r; END IF;
  IF (r -> 'wallets' -> 0 ->> 'total_points') <> '120' THEN RAISE EXCEPTION 'FAIL ②: user1 total wrong: %', r; END IF;
  IF (r -> 'wallets' -> 0 ->> 'user_name') <> 'عميل أول' THEN RAISE EXCEPTION 'FAIL ②: user1 name wrong: %', r; END IF;
  IF (r -> 'totals' ->> 'wallets') <> '2' THEN RAISE EXCEPTION 'FAIL ②: totals.wallets expected 2: %', r -> 'totals'; END IF;
  IF (r -> 'totals' ->> 'total_points') <> '200' THEN RAISE EXCEPTION 'FAIL ②: totals.total_points expected 200: %', r -> 'totals'; END IF;
  IF (r -> 'totals' ->> 'pro_wallets') <> '0' THEN RAISE EXCEPTION 'FAIL ②: totals.pro_wallets expected 0: %', r -> 'totals'; END IF;
  IF (r -> 'totals' ->> 'ledger_entries') <> '0' THEN RAISE EXCEPTION 'FAIL ②: totals.ledger_entries expected 0: %', r -> 'totals'; END IF;
  BEGIN PERFORM public.owner_rewards_overview(0); RAISE EXCEPTION 'FAIL ②: limit 0 not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ②: limit 0 wrong code %: expected 22023', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_rewards_overview(201); RAISE EXCEPTION 'FAIL ②: limit 201 not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ②: limit 201 wrong code %: expected 22023', SQLSTATE; END IF; END;
  RAISE NOTICE 'PASS ② نظرة المحافظ: محافظتان مرتبة + مجاميع صحيحة + حراس الحد';
END $$;

-- ③ حراس المنح: NULL/صفر/سبب فارغ/فوق الحد/غائب/ذات/مجمّدة.
DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  BEGIN PERFORM public.owner_grant_reward(null, 10, 'اختبار'); RAISE EXCEPTION 'FAIL ③: null user not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ③: null user wrong code %: expected 22023', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_grant_reward('55555555-5555-4555-8555-555555555555', 0, 'اختبار'); RAISE EXCEPTION 'FAIL ③: zero amount not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ③: zero amount wrong code %: expected 22023', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_grant_reward('55555555-5555-4555-8555-555555555555', null, 'اختبار'); RAISE EXCEPTION 'FAIL ③: null amount not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ③: null amount wrong code %: expected 22023', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_grant_reward('55555555-5555-4555-8555-555555555555', 10, '   '); RAISE EXCEPTION 'FAIL ③: blank reason not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ③: blank reason wrong code %: expected 22023', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_grant_reward('55555555-5555-4555-8555-555555555555', 100001, 'اختبار'); RAISE EXCEPTION 'FAIL ③: over-cap amount not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ③: over-cap wrong code %: expected 22023', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_grant_reward('55555555-5555-4555-8555-555555555599', 10, 'اختبار'); RAISE EXCEPTION 'FAIL ③: missing user not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> 'P0002' THEN RAISE EXCEPTION 'FAIL ③: missing user wrong code %: expected P0002', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_grant_reward('11111111-1111-4111-8111-111111111111', 10, 'اختبار'); RAISE EXCEPTION 'FAIL ③: self grant not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '42501' THEN RAISE EXCEPTION 'FAIL ③: self wrong code %: expected 42501', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_grant_reward('77777777-7777-4777-8777-777777777777', 10, 'اختبار'); RAISE EXCEPTION 'FAIL ③: frozen wallet grant not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> 'P0001' THEN RAISE EXCEPTION 'FAIL ③: frozen wrong code %: expected P0001', SQLSTATE; END IF; END;
  IF (SELECT count(*) FROM public.rewards_ledger) <> 0 THEN RAISE EXCEPTION 'FAIL ③: guards wrote ledger rows'; END IF;
  IF (SELECT total_points FROM public.user_wallets WHERE user_id = '77777777-7777-4777-8777-777777777777') <> 80 THEN RAISE EXCEPTION 'FAIL ③: frozen wallet balance changed'; END IF;
  RAISE NOTICE 'PASS ③ حراس المنح: كل الرفوض برموزها، وبلا أي كتابة';
END $$;

-- ④ منح ناجح (+50): الرصيد + المستوى + profiles.points + صف سجل + صف نشاط.
DO $$
DECLARE r jsonb; v_n int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_grant_reward('55555555-5555-4555-8555-555555555555', 50, 'تعويض عن تأخر');
  IF (r ->> 'total_points') <> '170' THEN RAISE EXCEPTION 'FAIL ④: total expected 170: %', r; END IF;
  IF (r ->> 'available_points') <> '150' THEN RAISE EXCEPTION 'FAIL ④: available expected 150: %', r; END IF;
  IF (r ->> 'membership_level') <> 'عضو نشط' THEN RAISE EXCEPTION 'FAIL ④: level expected عضو نشط: %', r; END IF;
  IF (r ->> 'is_pro') <> 'false' THEN RAISE EXCEPTION 'FAIL ④: is_pro expected false: %', r; END IF;
  IF (r ->> 'ledger_id') IS NULL THEN RAISE EXCEPTION 'FAIL ④: ledger_id missing: %', r; END IF;
  IF (SELECT total_points FROM public.user_wallets WHERE user_id = '55555555-5555-4555-8555-555555555555') <> 170 THEN RAISE EXCEPTION 'FAIL ④: wallet total not 170'; END IF;
  IF (SELECT points FROM public.profiles WHERE id = '55555555-5555-4555-8555-555555555555') <> 170 THEN RAISE EXCEPTION 'FAIL ④: profiles.points not 170'; END IF;
  SELECT count(*) INTO v_n FROM public.rewards_ledger
    WHERE user_id = '55555555-5555-4555-8555-555555555555' AND amount = 50 AND balance_after = 170
      AND reason = 'تعويض عن تأخر' AND actor_id = '11111111-1111-4111-8111-111111111111';
  IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL ④: expected exactly 1 ledger row, got %', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.reward_activity_logs
    WHERE user_id = '55555555-5555-4555-8555-555555555555' AND activity_type = 'owner_grant'
      AND (details ->> 'amount') = '50';
  IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL ④: expected exactly 1 owner_grant activity row, got %', v_n; END IF;
  RAISE NOTICE 'PASS ④ منح +50: رصيد ومستوى وملف وسجل ونشاط — كلها معًا';
END $$;

-- ⑤ منح لمستخدم بلا محفظة: تُبذَر من profiles.points (50) لا من صفر.
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_grant_reward('66666666-6666-4666-8666-666666666666', 30, 'منحة ترحيب');
  IF (r ->> 'total_points') <> '80' THEN RAISE EXCEPTION 'FAIL ⑤: total expected 80 (50 seeded + 30): %', r; END IF;
  IF (r ->> 'membership_level') <> 'عضو جديد' THEN RAISE EXCEPTION 'FAIL ⑤: level expected عضو جديد: %', r; END IF;
  IF (SELECT points FROM public.profiles WHERE id = '66666666-6666-4666-8666-666666666666') <> 80 THEN RAISE EXCEPTION 'FAIL ⑤: profiles.points not 80'; END IF;
  IF (SELECT count(*) FROM public.rewards_ledger WHERE user_id = '66666666-6666-4666-8666-666666666666' AND amount = 30 AND balance_after = 80) <> 1 THEN RAISE EXCEPTION 'FAIL ⑤: ledger row missing for wallet-less user'; END IF;
  RAISE NOTICE 'PASS ⑤ مستخدم بلا محفظة: بذر من نقاط الملف (50) + المنح (30) = 80';
END $$;

-- ⑥ خصم ناجح (−20)؛ وخصم فوق الرصيد 22023 بلا تغيير ولا سجل.
DO $$
DECLARE r jsonb; v_before int; v_ledger int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_grant_reward('55555555-5555-4555-8555-555555555555', -20, 'تصحيح رصيد');
  IF (r ->> 'total_points') <> '150' THEN RAISE EXCEPTION 'FAIL ⑥: total expected 150: %', r; END IF;
  IF (r ->> 'available_points') <> '130' THEN RAISE EXCEPTION 'FAIL ⑥: available expected 130: %', r; END IF;
  SELECT total_points INTO v_before FROM public.user_wallets WHERE user_id = '55555555-5555-4555-8555-555555555555';
  SELECT count(*) INTO v_ledger FROM public.rewards_ledger WHERE user_id = '55555555-5555-4555-8555-555555555555';
  BEGIN PERFORM public.owner_grant_reward('55555555-5555-4555-8555-555555555555', -1000, 'خصم مبالغ فيه'); RAISE EXCEPTION 'FAIL ⑥: overdraw not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ⑥: overdraw wrong code %: expected 22023', SQLSTATE; END IF; END;
  IF (SELECT total_points FROM public.user_wallets WHERE user_id = '55555555-5555-4555-8555-555555555555') <> v_before THEN RAISE EXCEPTION 'FAIL ⑥: balance changed after rejected overdraw'; END IF;
  IF (SELECT count(*) FROM public.rewards_ledger WHERE user_id = '55555555-5555-4555-8555-555555555555') <> v_ledger THEN RAISE EXCEPTION 'FAIL ⑥: ledger grew after rejected overdraw'; END IF;
  RAISE NOTICE 'PASS ⑥ خصم −20 ناجح؛ وخصم فوق الرصيد مرفوض بلا أي أثر';
END $$;

-- ⑦ عبور عتبة Pro: +900 ترفع 150 إلى 1050 — مستوى وشارة ووقت شارة.
DO $$
DECLARE r jsonb; v_badge timestamptz;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_grant_reward('55555555-5555-4555-8555-555555555555', 900, 'مكافأة إنجاز');
  IF (r ->> 'total_points') <> '1050' THEN RAISE EXCEPTION 'FAIL ⑦: total expected 1050: %', r; END IF;
  IF (r ->> 'membership_level') <> 'محترف (Pro)' THEN RAISE EXCEPTION 'FAIL ⑦: level expected محترف (Pro): %', r; END IF;
  IF (r ->> 'is_pro') <> 'true' THEN RAISE EXCEPTION 'FAIL ⑦: is_pro expected true: %', r; END IF;
  SELECT pro_badge_earned_at INTO v_badge FROM public.user_wallets WHERE user_id = '55555555-5555-4555-8555-555555555555';
  IF v_badge IS NULL THEN RAISE EXCEPTION 'FAIL ⑦: pro_badge_earned_at not set on crossing'; END IF;
  r := public.owner_grant_reward('55555555-5555-4555-8555-555555555555', 10, 'منحة صغيرة');
  IF (SELECT pro_badge_earned_at FROM public.user_wallets WHERE user_id = '55555555-5555-4555-8555-555555555555') <> v_badge THEN RAISE EXCEPTION 'FAIL ⑦: badge time changed on later grant'; END IF;
  RAISE NOTICE 'PASS ⑦ عبور Pro: مستوى وشارة ووقت شارة ثابت بعدها';
END $$;

-- ⑧ owner_rewards_ledger: الكل ثم الفلترة بمستخدم، ورفض غير المالك، وحراس الحد.
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_rewards_ledger();
  -- ④ و⑤ و⑥ و⑦: 5 صفوف ناجحة (50، 30، −20، 900، 10).
  IF jsonb_array_length(r) <> 5 THEN RAISE EXCEPTION 'FAIL ⑧: ledger expected 5 rows, got %', r; END IF;
  IF (r -> 0 ->> 'amount') <> '10' THEN RAISE EXCEPTION 'FAIL ⑧: newest first expected 10: %', r; END IF;
  IF (r -> 0 ->> 'actor_name') <> 'مالك المنصة' THEN RAISE EXCEPTION 'FAIL ⑧: actor_name wrong: %', r; END IF;
  IF (r -> 0 ->> 'user_name') <> 'عميل أول' THEN RAISE EXCEPTION 'FAIL ⑧: user_name wrong: %', r; END IF;
  r := public.owner_rewards_ledger('66666666-6666-4666-8666-666666666666');
  IF jsonb_array_length(r) <> 1 THEN RAISE EXCEPTION 'FAIL ⑧: filtered ledger expected 1 row, got %', r; END IF;
  IF (r -> 0 ->> 'amount') <> '30' THEN RAISE EXCEPTION 'FAIL ⑧: filtered row amount wrong: %', r; END IF;
  BEGIN PERFORM public.owner_rewards_ledger(null, 0); RAISE EXCEPTION 'FAIL ⑧: limit 0 not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ⑧: limit 0 wrong code %: expected 22023', SQLSTATE; END IF; END;
  PERFORM set_config('test.is_owner', '0', true);
  BEGIN PERFORM public.owner_rewards_ledger(); RAISE EXCEPTION 'FAIL ⑧: non-owner ledger not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '42501' THEN RAISE EXCEPTION 'FAIL ⑧: non-owner wrong code %: expected 42501', SQLSTATE; END IF; END;
  RAISE NOTICE 'PASS ⑧ قراءة السجل: الكل (5) ثم مستخدم واحد، ورفض غير المالك';
END $$;

-- ⑨ RLS مفعّلة مع سياسة select_own، وبلا منح كتابة مباشرة.
DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE relname = 'rewards_ledger' AND relnamespace = 'public'::regnamespace) THEN
    RAISE EXCEPTION 'FAIL ⑨: RLS not enabled on rewards_ledger';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.rewards_ledger'::regclass AND polname = 'rewards_ledger_select_own') THEN
    RAISE EXCEPTION 'FAIL ⑨: select_own policy missing';
  END IF;
  IF has_table_privilege('authenticated', 'public.rewards_ledger', 'INSERT')
     OR has_table_privilege('authenticated', 'public.rewards_ledger', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.rewards_ledger', 'DELETE') THEN
    RAISE EXCEPTION 'FAIL ⑨: authenticated has direct write on rewards_ledger';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.rewards_ledger', 'SELECT') THEN
    RAISE EXCEPTION 'FAIL ⑨: authenticated lacks SELECT for the own-rows policy';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.owner_grant_reward(uuid,integer,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.owner_grant_reward(uuid,integer,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL ⑨: grant function grants wrong';
  END IF;
  RAISE NOTICE 'PASS ⑨ RLS + سياسة القراءة الخاصة + بلا كتابة مباشرة';
END $$;

-- ⑩ التراجع يسقط الدوال الثلاث والجدول؛ وإعادة التطبيق تنجح والمنح يعمل.
\i migrations/_rollback/176_owner_rewards_management.down.sql

DO $$
BEGIN
  IF to_regprocedure('public.owner_rewards_overview(integer,integer)') IS NOT NULL
     OR to_regprocedure('public.owner_grant_reward(uuid,integer,text)') IS NOT NULL
     OR to_regprocedure('public.owner_rewards_ledger(uuid,integer,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL ⑩: functions survived rollback';
  END IF;
  IF to_regclass('public.rewards_ledger') IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL ⑩: table survived rollback';
  END IF;
  RAISE NOTICE 'PASS ⑩ (أ) التراجع أسقط الدوال الثلاث والجدول';
END $$;

\i migrations/176_owner_rewards_management.sql

DO $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_rewards_overview();
  IF jsonb_array_length(r -> 'wallets') <> 3 THEN RAISE EXCEPTION 'FAIL ⑩: after re-apply wallets expected 3, got %', r; END IF;
  IF (r -> 'totals' ->> 'ledger_entries') <> '0' THEN RAISE EXCEPTION 'FAIL ⑩: after re-apply ledger should be empty: %', r -> 'totals'; END IF;
  r := public.owner_grant_reward('55555555-5555-4555-8555-555555555555', 5, 'بعد إعادة التطبيق');
  IF (r ->> 'total_points') <> '1065' THEN RAISE EXCEPTION 'FAIL ⑩: grant after re-apply expected 1065: %', r; END IF;
  RAISE NOTICE 'PASS ⑩ (ب) إعادة التطبيق تنجح والمنح يعمل بعدها';
END $$;

SELECT 'ALL 176 PASS' AS result;
