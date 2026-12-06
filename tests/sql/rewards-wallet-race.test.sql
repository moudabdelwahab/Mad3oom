-- ============================================================================
-- محفظة المكافآت — 175_rewards_wallet_get_or_create على نسخة مطابقة لشكل الإنتاج
--
--   ① قبل 175: الدالة غير موجودة
--   ② أول نداء ينشئ محفظة صفرية؛ النداء الثاني يعيد الصف نفسه بلا صف جديد
--      وبلا تصفير للأرصدة القائمة
--   ③ نداءان متزامنان فعلًا (جلستا dblink تنطلقان معًا بعد نوم واحد) لنفس
--      المستخدم ⇒ صف واحد، ونفس المعرّف في الردّين، وبلا 23505 وبلا 406
--   ④ العزل: مستخدم لا ينشئ محفظة غيره، والمحظور وanon وبلا مستخدم ⇒ 42501
--   ⑤ إعادة التطبيق والتراجع وإعادة التطبيق
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned

\i tests/fixtures/prod-shape/load.sql
SET search_path = public, extensions;

DROP SCHEMA IF EXISTS t CASCADE;
CREATE SCHEMA t;
GRANT USAGE ON SCHEMA t TO authenticated, service_role, anon;

-- ── أدوات (نفس relay-core.test.sql) ─────────────────────────────────────────
CREATE FUNCTION t.act(p uuid) RETURNS void LANGUAGE sql AS $$
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), false),
         set_config('request.jwt.claim.role', case when p is null then '' else 'authenticated' end, false),
         set_config('request.jwt.claims', case when p is null then ''
                      else jsonb_build_object('sub', p, 'role', 'authenticated')::text end, false); $$;
CREATE FUNCTION t.call(p uuid, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
declare v jsonb;
begin
  perform t.act(p);
  execute 'set local role authenticated';
  execute 'select to_jsonb((' || p_sql || '))' into v;
  execute 'reset role';
  return v;
end $$;
CREATE FUNCTION t.err(p uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
begin
  perform t.call(p, p_sql);
  return 'ok';
exception when others then
  return sqlstate;
end $$;
CREATE FUNCTION t.err_anon(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
begin
  perform t.act(null);
  execute 'set local role anon';
  execute p_sql;
  execute 'reset role';
  return 'ok';
exception when others then
  return sqlstate;
end $$;
CREATE FUNCTION t.ok(p_cond boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
begin
  if p_cond is distinct from true then raise exception 'FAIL %', p_label; end if;
end $$;
-- نداء المحفظة كمستخدم p
CREATE FUNCTION t.w(p uuid) RETURNS jsonb LANGUAGE sql AS $$
  select t.call(p, format('select public.get_or_create_user_wallet(%L::uuid)', p)) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA t TO authenticated, service_role, anon;

-- ── الفاعلون ──────────────────────────────────────────────────────────────
--  S1 دعم · AD أدمن · C1/C2 عميلان · BN دعم محظور
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-0000000000a5', 's1@t.io'),
  ('00000000-0000-4000-8000-0000000000ad', 'ad@t.io'),
  ('00000000-0000-4000-8000-0000000000c1', 'c1@t.io'),
  ('00000000-0000-4000-8000-0000000000c2', 'c2@t.io'),
  ('00000000-0000-4000-8000-0000000000b0', 'bn@t.io');
INSERT INTO public.profiles (id, email, full_name, role, phone, created_at) VALUES
  ('00000000-0000-4000-8000-0000000000a5', 's1@t.io', 'دعم 1', 'support', '01000000061', '2026-09-01'),
  ('00000000-0000-4000-8000-0000000000ad', 'ad@t.io', 'أدمن', 'admin', '01000000063', '2026-09-01'),
  ('00000000-0000-4000-8000-0000000000c1', 'c1@t.io', 'عميل 1', 'user', '01000000064', '2026-09-01'),
  ('00000000-0000-4000-8000-0000000000c2', 'c2@t.io', 'عميل 2', 'user', '01000000065', '2026-09-01'),
  ('00000000-0000-4000-8000-0000000000b0', 'bn@t.io', 'دعم محظور', 'support', '01000000066', '2026-09-01');
UPDATE public.profiles SET ban_status = 'banned' WHERE id = '00000000-0000-4000-8000-0000000000b0';

-- ── ① قبل 175 ───────────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM t.ok(to_regprocedure('public.get_or_create_user_wallet(uuid)') IS NULL, '0: موجود قبل الترحيلة');
  PERFORM t.ok(t.err('00000000-0000-4000-8000-0000000000c1',
               'select public.get_or_create_user_wallet(''00000000-0000-4000-8000-0000000000c1''::uuid)') = '42883',
               '0: النداء قبل 175 «دالة غير موجودة»');
  RAISE NOTICE 'PASS 0: قبل 175 الدالة غير موجودة (42883)';
END $$;

\i migrations/175_rewards_wallet_get_or_create.sql
SET search_path = public, extensions;

-- ── ② إنشاء ثم إعادة قراءة — نفس الصف، بلا تصفير ───────────────────────────
DO $$
DECLARE w1 jsonb; w2 jsonb;
BEGIN
  w1 := t.w('00000000-0000-4000-8000-0000000000c1');
  PERFORM t.ok((w1 ->> 'total_points')::int = 0 AND (w1 ->> 'available_points')::int = 0
               AND (w1 ->> 'pending_points')::int = 0 AND w1 ->> 'membership_level' = 'عضو جديد'
               AND NOT (w1 ->> 'is_pro')::boolean AND (w1 ->> 'pro_badge_earned_at') IS NULL
               AND (w1 ->> 'user_id') = '00000000-0000-4000-8000-0000000000c1', '1a: محفظة صفرية ' || w1::text);
  PERFORM t.ok((SELECT count(*) FROM public.user_wallets
                 WHERE user_id = '00000000-0000-4000-8000-0000000000c1') = 1, '1b: صف واحد');
  w2 := t.w('00000000-0000-4000-8000-0000000000c1');
  PERFORM t.ok(w2 ->> 'id' = w1 ->> 'id', '1c: النداء الثاني يعيد الصف نفسه');
  PERFORM t.ok((SELECT count(*) FROM public.user_wallets
                 WHERE user_id = '00000000-0000-4000-8000-0000000000c1') = 1, '1d: ما زال صفًا واحدًا');
  -- رصيد قائم لا يُصفَّر: ON CONFLICT DO NOTHING لا يمسّ الصف الموجود
  UPDATE public.user_wallets SET total_points = 250, available_points = 200, pending_points = 50
   WHERE user_id = '00000000-0000-4000-8000-0000000000c1';
  w2 := t.w('00000000-0000-4000-8000-0000000000c1');
  PERFORM t.ok((w2 ->> 'total_points')::int = 250 AND (w2 ->> 'available_points')::int = 200
               AND (w2 ->> 'pending_points')::int = 50, '1e: الأرصدة القائمة محفوظة');
  RAISE NOTICE 'PASS 1: أول نداء ينشئ محفظة صفرية؛ الثاني يعيد الصف نفسه ولا يصفّر رصيدًا قائمًا';
END $$;

-- ── ③ نداءان متزامنان فعلًا لنفس المستخدم ──────────────────────────────────
-- جلستا dblink تنامان 0.3 ثانية معًا ثم تستدعيان الدالة في اللحظة نفسها،
-- فيتسابق الإدراجان على UNIQUE(user_id) — كما في نافذتي عميل حقيقيتين.
CREATE EXTENSION IF NOT EXISTS dblink;
DO $$
DECLARE
  v_conn text := format('host=%s dbname=%s user=postgres',
                        split_part(current_setting('unix_socket_directories'), ',', 1),
                        current_database());
  v_q text := format('select (select t.w(%L::uuid) from (select pg_sleep(0.3)) s)',
                     '00000000-0000-4000-8000-0000000000c2');
  r1 jsonb; r2 jsonb;
BEGIN
  PERFORM dblink_connect('w1', v_conn);
  PERFORM dblink_connect('w2', v_conn);
  PERFORM dblink_send_query('w1', v_q);
  PERFORM dblink_send_query('w2', v_q);
  SELECT r INTO r1 FROM dblink_get_result('w1') AS t(r jsonb);
  SELECT r INTO r2 FROM dblink_get_result('w2') AS t(r jsonb);
  PERFORM dblink_disconnect('w1');
  PERFORM dblink_disconnect('w2');
  PERFORM t.ok(r1 IS NOT NULL AND r2 IS NOT NULL, '2a: الردّان وصلا ' || coalesce(r1::text, 'null') || ' / ' || coalesce(r2::text, 'null'));
  PERFORM t.ok(r1 ->> 'id' = r2 ->> 'id', '2b: الردّان على الصف نفسه');
  PERFORM t.ok((SELECT count(*) FROM public.user_wallets
                 WHERE user_id = '00000000-0000-4000-8000-0000000000c2') = 1, '2c: صف واحد فقط');
  PERFORM t.ok((r1 ->> 'total_points')::int = 0, '2d: المحفظة المتزامنة صفرية');
  RAISE NOTICE 'PASS 2: نداءان متزامنان لنفس المستخدم ⇒ صف واحد، ونفس المعرّف، وبلا 23505/406';
END $$;

-- ── ④ العزل والأدوار المرفوضة ─────────────────────────────────────────────
DO $$
BEGIN
  PERFORM t.ok(t.err('00000000-0000-4000-8000-0000000000c1',
               'select public.get_or_create_user_wallet(''00000000-0000-4000-8000-0000000000c2''::uuid)') = '42501',
               '3a عميل يطلب محفظة غيره');
  PERFORM t.ok(t.err('00000000-0000-4000-8000-0000000000b0',
               'select public.get_or_create_user_wallet(''00000000-0000-4000-8000-0000000000b0''::uuid)') = '42501',
               '3b محظور');
  PERFORM t.ok(t.err(NULL,
               'select public.get_or_create_user_wallet(''00000000-0000-4000-8000-0000000000c1''::uuid)') = '42501',
               '3c بلا مستخدم');
  PERFORM t.ok(t.err_anon(
               'select 1 from public.get_or_create_user_wallet(''00000000-0000-4000-8000-0000000000c1''::uuid)') = '42501',
               '3d anon');
  PERFORM t.ok(t.err('00000000-0000-4000-8000-0000000000c1',
               'select public.get_or_create_user_wallet(null::uuid)') = '22023', '3e null');
  PERFORM t.ok((SELECT count(*) FROM public.user_wallets) = 2, '3f: لم يُكتب شيء للمرفوضين');
  PERFORM t.ok(NOT EXISTS (SELECT 1 FROM public.user_wallets
                            WHERE user_id = '00000000-0000-4000-8000-0000000000b0'), '3g: بلا محفظة للمحظور');
  RAISE NOTICE 'PASS 3: محفظة الغير والمحظور وبلا مستخدم وanon ⇒ 42501، وnull ⇒ 22023، ولم يُكتب لهم شيء';
END $$;

-- ── إعادة التشغيل ─────────────────────────────────────────────────────────
\i migrations/175_rewards_wallet_get_or_create.sql
DO $$
BEGIN
  PERFORM t.ok((t.w('00000000-0000-4000-8000-0000000000c1') ->> 'total_points')::int = 250
               AND (SELECT count(*) FROM public.user_wallets) = 2, '4: البيانات بعد إعادة التشغيل');
  RAISE NOTICE 'PASS 4: 175 قابلة لإعادة التشغيل بلا فقد';
END $$;

-- ── ⑤ التراجع وإعادة التطبيق ──────────────────────────────────────────────
\i migrations/_rollback/175_rewards_wallet_get_or_create.down.sql
DO $$
BEGIN
  PERFORM t.ok(to_regprocedure('public.get_or_create_user_wallet(uuid)') IS NULL, '5a');
  PERFORM t.ok(t.err('00000000-0000-4000-8000-0000000000c1',
               'select public.get_or_create_user_wallet(''00000000-0000-4000-8000-0000000000c1''::uuid)') = '42883',
               '5b');
  PERFORM t.ok((SELECT count(*) FROM public.user_wallets) = 2, '5c: المحافظ القائمة باقية بعد التراجع');
  RAISE NOTICE 'PASS 5: التراجع يسقط الدالة وحدها، والنداء يرجع 42883، والمحافظ باقية';
END $$;
\i migrations/175_rewards_wallet_get_or_create.sql
DO $$
DECLARE w jsonb;
BEGIN
  w := t.w('00000000-0000-4000-8000-0000000000c2');
  PERFORM t.ok((w ->> 'total_points')::int = 0, '6');
  PERFORM t.act(NULL);
  RAISE NOTICE 'PASS 6: إعادة التطبيق بعد التراجع تنجح والنداء يعمل';
END $$;

\echo 'ALL rewards-wallet-race tests passed'
