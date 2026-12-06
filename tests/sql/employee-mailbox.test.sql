-- ============================================================================
-- اختبار تنفيذي لـ migrations/20261206150000_employee_mailbox.sql
--
-- ما يثبته (تنفيذي ضد القاعدة، لا نص المصدر وحده):
--   • TABLES: الجداول الخمس بأعمدتها وقيودها، وRLS مفعّلة بلا أي سياسة
--     (فلا وصول PostgREST مباشر)، والمنح: anon/authenticated بلا EXECUTE
--     على الدوال الست، وservice_role ينفّذها.
--   • RLS: authenticated — حتى مع منح SELECT/INSERT — يرى صفر صفوف،
--     وإدراجه يُرفَض بانتهاك RLS (42501).
--   • FLOW: دعوة initial ← معلوماتها ← قبولها يفعّل الصندوق وينشئ بيانات
--     دخول وجلسة، والدعوة تُستهلَك (معلومات/قبول ثانٍ مرفوضان).
--   • EXPIRED/REVOKED: منتهية ومبطلة مرفوضتان (معلومات وقبول).
--   • LOGIN: كلمة خاطئة وبريد مجهول — الرد نفسه {"ok":false}، والمجهول
--     بلا صف محاولة؛ ونجاح الدخول يحدّث last_login_at.
--   • LOCKOUT: 5 فشل في 15 دقيقة ← السادسة (حتى بكلمة صحيحة) locked،
--     وبلا صف محاولة جديد؛ وخروج المحاولات من النافذة يعيد الدخول.
--   • CLEANUP: محاولة أقدم من يوم تُحذف عند الدخول.
--   • CHANGE: أخطاء (جلسة غير صالحة/حالية خاطئة/نفس الحالية/ضعيفة)،
--     ونجاحه يبطل القديمة ويُبقي الجديدة ويلغي الجلسات الأخرى ويُبقي
--     الحالية.
--   • ISOLATION: جلسة كل صندوق تعيد بريده وحده.
--   • DISABLED: معطَّل لا جلسة صالحة ولا دخول ولا قبول دعوة.
--   • RESET: دعوة reset لصندوق فعّال تنجح وتُبقي الحالة active، وتُبطل
--     جلسات ما قبلها (جلسة القبول الجديدة وحدها تبقى).
--   • REVOKE: إلغاء جلسة يحذفها وحدها.
--   • REAPPLY: إعادة تطبيق الترحيل آمنة ويبقى الدخول يعمل.
--
-- كلمات المرور هنا ('Secret123' وأخواتها) قيم اختبار في قاعدة خدش فقط.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;

-- ============================================================================
\i migrations/20261206150000_employee_mailbox.sql
-- ============================================================================

-- ── MB-1: الجداول + RLS بلا سياسات + المنح ─────────────────────────────────
DO $$
DECLARE v_n integer;
BEGIN
  IF (SELECT count(*) FROM information_schema.tables
       WHERE table_schema='public' AND table_name IN
       ('employee_mailboxes','employee_mailbox_credentials','employee_mailbox_invites',
        'employee_mailbox_sessions','employee_mailbox_login_attempts')) <> 5 THEN
    RAISE EXCEPTION 'MB-1: الجداول الخمس غير موجودة كلها';
  END IF;
  SELECT count(*) INTO v_n FROM pg_class WHERE relnamespace='public'::regnamespace
    AND relname IN ('employee_mailboxes','employee_mailbox_credentials','employee_mailbox_invites',
                    'employee_mailbox_sessions','employee_mailbox_login_attempts')
    AND relrowsecurity;
  IF v_n <> 5 THEN RAISE EXCEPTION 'MB-1: RLS غير مفعّلة على كل الجداول الخمس (% من 5)', v_n; END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname='public' AND tablename LIKE 'employee_mailbox%';
  IF v_n <> 0 THEN RAISE EXCEPTION 'MB-1: % سياسة على جداول الصناديق والمتوقع صفر', v_n; END IF;
  -- قيود الحالة والنوع
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='employee_mailboxes_status_check') THEN
    RAISE EXCEPTION 'MB-1: قيد حالة الصندوق مفقود';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='employee_mailbox_invites_kind_check') THEN
    RAISE EXCEPTION 'MB-1: قيد نوع الدعوة مفقود';
  END IF;
  -- المنح: anon/authenticated بلا EXECUTE، وservice_role ينفّذ
  IF has_function_privilege('anon', 'public.employee_mailbox_login(text,text,text,timestamptz,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MB-1: anon ينفّذ employee_mailbox_login';
  END IF;
  IF has_function_privilege('authenticated', 'public.employee_mailbox_accept_invite(text,text,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MB-1: authenticated ينفّذ employee_mailbox_accept_invite';
  END IF;
  IF has_function_privilege('authenticated', 'public.employee_mailbox_validate_session(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MB-1: authenticated ينفّذ employee_mailbox_validate_session';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.employee_mailbox_login(text,text,text,timestamptz,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MB-1: service_role لا ينفّذ employee_mailbox_login';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.employee_mailbox_change_password(text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MB-1: service_role لا ينفّذ employee_mailbox_change_password';
  END IF;
  RAISE NOTICE 'PASS MB-1: الجداول الخمس + RLS بلا سياسات + المنح (anon/authenticated محظوران، service_role منفّذ)';
END $$;

-- ── MB-2: RLS — authenticated يرى صفرًا ويُرفَض إدراجه ────────────────────
GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_mailboxes,
  public.employee_mailbox_credentials, public.employee_mailbox_invites,
  public.employee_mailbox_sessions, public.employee_mailbox_login_attempts TO authenticated;

SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.employee_mailboxes;
  IF v_n <> 0 THEN RAISE EXCEPTION 'MB-2: authenticated رأى % صفوف والمتوقع صفر', v_n; END IF;
  BEGIN
    INSERT INTO public.employee_mailboxes (email) VALUES ('intruder@mad3oom.com');
    RAISE EXCEPTION 'MB-2: إدراج authenticated نجح رغم غياب السياسات';
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> '42501' THEN
      RAISE EXCEPTION 'MB-2: الإدراج رُفض بـ % لا بانتهاك RLS 42501', SQLSTATE;
    END IF;
  END;
  RAISE NOTICE 'PASS MB-2: authenticated يرى صفر صفوف وإدراجه مرفوض 42501';
END $$;
RESET ROLE;

-- ── البذور ─────────────────────────────────────────────────────────────────
INSERT INTO public.employee_mailboxes (id, email, display_name, status) VALUES
  ('a0000001-0001-4001-8001-000000000001','ahmed@mad3oom.com','أحمد','invited'),
  ('a0000002-0002-4002-8002-000000000002','mohamed@mad3oom.com','محمد','active'),
  ('a0000003-0003-4003-8003-000000000003','sara@mad3oom.com','سارة','active');

INSERT INTO public.employee_mailbox_credentials (mailbox_id, password_hash) VALUES
  ('a0000002-0002-4002-8002-000000000002', extensions.crypt('Secret123', extensions.gen_salt('bf'))),
  ('a0000003-0003-4003-8003-000000000003', extensions.crypt('Secret123', extensions.gen_salt('bf')));

INSERT INTO public.employee_mailbox_invites (id, mailbox_id, token_hash, kind, expires_at) VALUES
  ('b0000001-0001-4001-8001-000000000001','a0000001-0001-4001-8001-000000000001','tok-ahmed-initial','initial', now() + interval '48 hours'),
  ('b0000002-0002-4002-8002-000000000002','a0000002-0002-4002-8002-000000000002','tok-expired','initial', now() - interval '1 hour'),
  ('b0000003-0003-4003-8003-000000000003','a0000002-0002-4002-8002-000000000002','tok-revoked','reset', now() + interval '48 hours'),
  ('b0000004-0004-4004-8004-000000000004','a0000002-0002-4002-8002-000000000002','tok-reset','reset', now() + interval '48 hours'),
  ('b0000005-0005-4005-8005-000000000005','a0000003-0003-4003-8003-000000000003','tok-disabled','reset', now() + interval '48 hours');
UPDATE public.employee_mailbox_invites SET revoked_at = now() WHERE token_hash = 'tok-revoked';

-- ── MB-3: معلومات دعوة + قبول initial يفعّل وينشئ جلسة + استهلاك ─────────
DO $$
DECLARE v_info jsonb; v_acc jsonb; v_sess jsonb; v_status text; v_n integer;
BEGIN
  v_info := public.employee_mailbox_invite_info('tok-ahmed-initial');
  IF NOT (v_info->>'valid')::boolean OR v_info->>'email' <> 'ahmed@mad3oom.com'
     OR v_info->>'kind' <> 'initial' OR v_info->>'display_name' <> 'أحمد' THEN
    RAISE EXCEPTION 'MB-3: معلومات الدعوة لا تطابق: %', v_info;
  END IF;
  v_acc := public.employee_mailbox_accept_invite('tok-ahmed-initial', 'Secret123',
             'sess-a-1', now() + interval '7 days');
  IF NOT (v_acc->>'ok')::boolean OR v_acc->>'email' <> 'ahmed@mad3oom.com' THEN
    RAISE EXCEPTION 'MB-3: قبول الدعوة فشل: %', v_acc;
  END IF;
  SELECT status INTO v_status FROM public.employee_mailboxes WHERE id = 'a0000001-0001-4001-8001-000000000001';
  IF v_status <> 'active' THEN RAISE EXCEPTION 'MB-3: الصندوق لم يُفعَّل بعد القبول (%).', v_status; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employee_mailbox_credentials WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001') THEN
    RAISE EXCEPTION 'MB-3: بيانات الدخول لم تُنشأ';
  END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_sessions WHERE token_hash = 'sess-a-1';
  IF v_n <> 1 THEN RAISE EXCEPTION 'MB-3: جلسة القبول لم تُنشأ'; END IF;
  v_info := public.employee_mailbox_invite_info('tok-ahmed-initial');
  IF (v_info->>'valid')::boolean THEN RAISE EXCEPTION 'MB-3: دعوة مستعملة ما زالت صالحة في info'; END IF;
  v_acc := public.employee_mailbox_accept_invite('tok-ahmed-initial', 'Secret123',
             'sess-a-2', now() + interval '7 days');
  IF (v_acc->>'ok')::boolean OR v_acc->>'error' <> 'invalid_or_expired' THEN
    RAISE EXCEPTION 'MB-3: قبول ثانٍ للدعوة نفسها لم يُرفَض: %', v_acc;
  END IF;
  v_sess := public.employee_mailbox_validate_session('sess-a-1');
  IF NOT (v_sess->>'valid')::boolean OR v_sess->>'email' <> 'ahmed@mad3oom.com' THEN
    RAISE EXCEPTION 'MB-3: جلسة القبول غير صالحة: %', v_sess;
  END IF;
  RAISE NOTICE 'PASS MB-3: دعوة initial ← قبول يفعّل وينشئ بيانات دخول وجلسة، والمستعملة تُرفَض بعدها';
END $$;

-- ── MB-4: منتهية ومبطلة مرفوضتان ───────────────────────────────────────────
DO $$
DECLARE v_info jsonb; v_acc jsonb;
BEGIN
  IF (public.employee_mailbox_invite_info('tok-expired')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-4: دعوة منتهية صالحة في info';
  END IF;
  v_acc := public.employee_mailbox_accept_invite('tok-expired', 'Secret123', 'sess-x-1', now() + interval '7 days');
  IF (v_acc->>'ok')::boolean OR v_acc->>'error' <> 'invalid_or_expired' THEN
    RAISE EXCEPTION 'MB-4: قبول منتهية لم يُرفَض: %', v_acc;
  END IF;
  IF (public.employee_mailbox_invite_info('tok-revoked')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-4: دعوة مبطلة صالحة في info';
  END IF;
  v_acc := public.employee_mailbox_accept_invite('tok-revoked', 'Secret123', 'sess-x-2', now() + interval '7 days');
  IF (v_acc->>'ok')::boolean OR v_acc->>'error' <> 'invalid_or_expired' THEN
    RAISE EXCEPTION 'MB-4: قبول مبطلة لم يُرفَض: %', v_acc;
  END IF;
  RAISE NOTICE 'PASS MB-4: المنتهية والمبطلة مرفوضتان (معلومات وقبول)';
END $$;

-- ── MB-5: دخول — خاطئة ومجهول بنفس الشكل، ونجاح يحدّث last_login_at ───────
DO $$
DECLARE v_r jsonb; v_before integer; v_after integer; v_login timestamptz;
BEGIN
  SELECT count(*) INTO v_before FROM public.employee_mailbox_login_attempts
   WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001';
  v_r := public.employee_mailbox_login('ahmed@mad3oom.com', 'WrongPass1', 'sess-a-9', now() + interval '7 days', 'iphash-1');
  IF (v_r->>'ok')::boolean OR v_r ? 'locked' THEN RAISE EXCEPTION 'MB-5: كلمة خاطئة لم ترد ok=false وحده: %', v_r; END IF;
  SELECT count(*) INTO v_after FROM public.employee_mailbox_login_attempts
   WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND success = false;
  IF v_after <> v_before + 1 THEN RAISE EXCEPTION 'MB-5: محاولة فاشلة لم تُسجَّل'; END IF;
  SELECT count(*) INTO v_before FROM public.employee_mailbox_login_attempts;
  v_r := public.employee_mailbox_login('ghost@mad3oom.com', 'WrongPass1', 'sess-a-9', now() + interval '7 days', 'iphash-1');
  IF v_r <> jsonb_build_object('ok', false) THEN
    RAISE EXCEPTION 'MB-5: بريد مجهول لم يرد {"ok":false} حرفيًا: %', v_r;
  END IF;
  SELECT count(*) INTO v_after FROM public.employee_mailbox_login_attempts;
  IF v_after <> v_before THEN RAISE EXCEPTION 'MB-5: بريد مجهول أدخل صف محاولة'; END IF;
  v_r := public.employee_mailbox_login('  AHMED@MAD3OOM.COM ', 'Secret123', 'sess-a-3', now() + interval '7 days', 'iphash-1');
  IF NOT (v_r->>'ok')::boolean OR v_r->>'email' <> 'ahmed@mad3oom.com' THEN
    RAISE EXCEPTION 'MB-5: دخول صحيح فشل (البريد يُصفَّى ويُصغَّر): %', v_r;
  END IF;
  SELECT last_login_at INTO v_login FROM public.employee_mailboxes WHERE id = 'a0000001-0001-4001-8001-000000000001';
  IF v_login IS NULL THEN RAISE EXCEPTION 'MB-5: last_login_at لم يُحدَّث عند الدخول'; END IF;
  RAISE NOTICE 'PASS MB-5: خاطئة/مجهول بنفس الشكل (بلا صف للمجهول)، ونجاح الدخول يحدّث last_login_at';
END $$;

-- ── MB-6: القفل — 5 فشل ثم locked بلا صف جديد، وخروج النافذة يعيد الدخول ──
DO $$
DECLARE v_r jsonb; v_n integer; i integer;
BEGIN
  FOR i IN 1..5 LOOP
    v_r := public.employee_mailbox_login('mohamed@mad3oom.com', 'WrongPass1', 'sess-m-x', now() + interval '7 days', 'iphash-2');
    IF (v_r->>'ok')::boolean OR v_r ? 'locked' THEN
      RAISE EXCEPTION 'MB-6: الفشل رقم % لم يرد ok=false وحده: %', i, v_r;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_login_attempts
   WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002' AND success = false;
  IF v_n <> 5 THEN RAISE EXCEPTION 'MB-6: % محاولات فاشلة والمتوقع 5', v_n; END IF;
  -- السادسة بكلمة صحيحة: مقفلة
  v_r := public.employee_mailbox_login('mohamed@mad3oom.com', 'Secret123', 'sess-m-x', now() + interval '7 days', 'iphash-2');
  IF (v_r->>'ok')::boolean OR NOT (v_r->>'locked')::boolean THEN
    RAISE EXCEPTION 'MB-6: السادسة لم ترد locked: %', v_r;
  END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_login_attempts
   WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002';
  IF v_n <> 5 THEN RAISE EXCEPTION 'MB-6: نداء القفل أدخل صف محاولة (% صفوف)', v_n; END IF;
  -- إخراج المحاولات من نافذة 15 دقيقة يعيد الدخول
  UPDATE public.employee_mailbox_login_attempts SET attempted_at = now() - interval '16 minutes'
   WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002';
  v_r := public.employee_mailbox_login('mohamed@mad3oom.com', 'Secret123', 'sess-m-1', now() + interval '7 days', 'iphash-2');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'MB-6: بعد خروج النافذة ما زال مقفلًا: %', v_r; END IF;
  RAISE NOTICE 'PASS MB-6: 5 فشل ← السادسة locked بلا صف جديد، وخروج النافذة يعيد الدخول';
END $$;

-- ── MB-7: محاولة أقدم من يوم تُحذف عند الدخول ─────────────────────────────
DO $$
DECLARE v_n integer;
BEGIN
  INSERT INTO public.employee_mailbox_login_attempts (mailbox_id, attempted_at, success, ip_hash)
    VALUES ('a0000002-0002-4002-8002-000000000002', now() - interval '2 days', false, 'old');
  IF public.employee_mailbox_login('mohamed@mad3oom.com', 'Secret123', 'sess-m-2', now() + interval '7 days', 'iphash-2')->>'ok' <> 'true' THEN
    RAISE EXCEPTION 'MB-7: الدخول فشل رغم وجود المحاولة القديمة';
  END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_login_attempts
   WHERE attempted_at < now() - interval '1 day';
  IF v_n <> 0 THEN RAISE EXCEPTION 'MB-7: بقيت % محاولات أقدم من يوم', v_n; END IF;
  RAISE NOTICE 'PASS MB-7: محاولة أقدم من يوم تُحذف عند الدخول';
END $$;

-- ── MB-8: تغيير كلمة المرور — الأخطاء ثم النجاح ───────────────────────────
DO $$
DECLARE v_r jsonb; v_n integer;
BEGIN
  v_r := public.employee_mailbox_change_password('sess-nope', 'Secret123', 'NewPass456');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_session' THEN
    RAISE EXCEPTION 'MB-8: جلسة غير صالحة لم ترد invalid_session: %', v_r;
  END IF;
  v_r := public.employee_mailbox_change_password('sess-m-1', 'WrongPass1', 'NewPass456');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'wrong_current_password' THEN
    RAISE EXCEPTION 'MB-8: حالية خاطئة لم ترد wrong_current_password: %', v_r;
  END IF;
  v_r := public.employee_mailbox_change_password('sess-m-1', 'Secret123', 'Secret123');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'same_password' THEN
    RAISE EXCEPTION 'MB-8: نفس الحالية لم ترد same_password: %', v_r;
  END IF;
  v_r := public.employee_mailbox_change_password('sess-m-1', 'Secret123', 'short');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'weak_password' THEN
    RAISE EXCEPTION 'MB-8: ضعيفة لم ترد weak_password: %', v_r;
  END IF;
  v_r := public.employee_mailbox_change_password('sess-m-1', 'Secret123', 'NewPass456');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'MB-8: تغيير صحيح فشل: %', v_r; END IF;
  -- الجلسة الأخرى أُلغيت، والحالية باقية
  IF (public.employee_mailbox_validate_session('sess-m-2')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-8: جلسة أخرى بقيت صالحة بعد تغيير كلمة المرور';
  END IF;
  IF NOT (public.employee_mailbox_validate_session('sess-m-1')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-8: الجلسة الحالية أُلغيت مع الأخريات';
  END IF;
  -- القديمة ماتت والجديدة تعمل
  IF (public.employee_mailbox_login('mohamed@mad3oom.com', 'Secret123', 'sess-m-3', now() + interval '7 days', 'iphash-2')->>'ok')::boolean THEN
    RAISE EXCEPTION 'MB-8: كلمة المرور القديمة ما زالت تدخل';
  END IF;
  IF NOT (public.employee_mailbox_login('mohamed@mad3oom.com', 'NewPass456', 'sess-m-3', now() + interval '7 days', 'iphash-2')->>'ok')::boolean THEN
    RAISE EXCEPTION 'MB-8: كلمة المرور الجديدة لا تدخل';
  END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_sessions WHERE token_hash = 'sess-m-3';
  IF v_n <> 1 THEN RAISE EXCEPTION 'MB-8: جلسة الدخول بالجديدة لم تُنشأ'; END IF;
  RAISE NOTICE 'PASS MB-8: تغيير كلمة المرور — الأخطاء الأربع، ثم نجاح يبطل القديمة ويلغي الجلسات الأخرى';
END $$;

-- ── MB-9: عزل الجلسات — كل جلسة تعيد بريد صاحبها وحده ────────────────────
DO $$
DECLARE v_a jsonb; v_m jsonb;
BEGIN
  v_a := public.employee_mailbox_validate_session('sess-a-1');
  v_m := public.employee_mailbox_validate_session('sess-m-1');
  IF v_a->>'email' <> 'ahmed@mad3oom.com' OR v_m->>'email' <> 'mohamed@mad3oom.com' THEN
    RAISE EXCEPTION 'MB-9: جلسة تعيد بريدًا غير بريد صاحبها: % / %', v_a, v_m;
  END IF;
  IF v_a->>'mailbox_id' = v_m->>'mailbox_id' THEN
    RAISE EXCEPTION 'MB-9: جلستا صندوقين تعيدان المعرف نفسه';
  END IF;
  IF (public.employee_mailbox_validate_session('sess-nope')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-9: جلسة غير موجودة صالحة';
  END IF;
  -- منتهية غير صالحة
  INSERT INTO public.employee_mailbox_sessions (mailbox_id, token_hash, expires_at)
    VALUES ('a0000001-0001-4001-8001-000000000001', 'sess-old', now() - interval '1 hour');
  IF (public.employee_mailbox_validate_session('sess-old')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-9: جلسة منتهية صالحة';
  END IF;
  RAISE NOTICE 'PASS MB-9: جلسة كل صندوق تعيد بريده وحده؛ والمجهولة والمنتهية غير صالحتين';
END $$;

-- ── MB-10: معطَّل — لا جلسة ولا دخول ولا قبول ─────────────────────────────
DO $$
DECLARE v_r jsonb;
BEGIN
  v_r := public.employee_mailbox_login('sara@mad3oom.com', 'Secret123', 'sess-s-1', now() + interval '7 days', 'iphash-3');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'MB-10: دخول سارة قبل التعطيل فشل: %', v_r; END IF;
  IF NOT (public.employee_mailbox_validate_session('sess-s-1')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-10: جلسة سارة قبل التعطيل غير صالحة';
  END IF;
  UPDATE public.employee_mailboxes SET status = 'disabled' WHERE email = 'sara@mad3oom.com';
  IF (public.employee_mailbox_validate_session('sess-s-1')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-10: جلسة صندوق معطَّل ما زالت صالحة';
  END IF;
  v_r := public.employee_mailbox_login('sara@mad3oom.com', 'Secret123', 'sess-s-2', now() + interval '7 days', 'iphash-3');
  IF (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'MB-10: دخول صندوق معطَّل نجح: %', v_r; END IF;
  IF (public.employee_mailbox_invite_info('tok-disabled')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-10: دعوة صندوق معطَّل صالحة في info';
  END IF;
  v_r := public.employee_mailbox_accept_invite('tok-disabled', 'Secret123', 'sess-s-3', now() + interval '7 days');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'disabled' THEN
    RAISE EXCEPTION 'MB-10: قبول دعوة معطَّل لم يرد disabled: %', v_r;
  END IF;
  RAISE NOTICE 'PASS MB-10: معطَّل — لا جلسة صالحة ولا دخول ولا قبول دعوة';
END $$;

-- ── MB-11: دعوة reset لصندوق فعّال تنجح وتُبقي الحالة ─────────────────────
DO $$
DECLARE v_info jsonb; v_acc jsonb; v_status text;
BEGIN
  v_info := public.employee_mailbox_invite_info('tok-reset');
  IF NOT (v_info->>'valid')::boolean OR v_info->>'kind' <> 'reset' THEN
    RAISE EXCEPTION 'MB-11: معلومات دعوة reset لا تطابق: %', v_info;
  END IF;
  v_acc := public.employee_mailbox_accept_invite('tok-reset', 'ResetPass1', 'sess-m-4', now() + interval '7 days');
  IF NOT (v_acc->>'ok')::boolean THEN RAISE EXCEPTION 'MB-11: قبول reset فشل: %', v_acc; END IF;
  SELECT status INTO v_status FROM public.employee_mailboxes WHERE id = 'a0000002-0002-4002-8002-000000000002';
  IF v_status <> 'active' THEN RAISE EXCEPTION 'MB-11: reset غيّر الحالة إلى %', v_status; END IF;
  -- قبول reset يُبطل جلسات ما قبلها؛ جلسة القبول الجديدة وحدها تبقى.
  IF (public.employee_mailbox_validate_session('sess-m-1')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-11: جلسة قديمة بقيت صالحة بعد قبول reset';
  END IF;
  IF (public.employee_mailbox_validate_session('sess-m-3')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-11: جلسة قديمة بقيت صالحة بعد قبول reset';
  END IF;
  IF NOT (public.employee_mailbox_validate_session('sess-m-4')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-11: جلسة القبول الجديدة غير صالحة';
  END IF;
  IF NOT (public.employee_mailbox_login('mohamed@mad3oom.com', 'ResetPass1', 'sess-m-5', now() + interval '7 days', 'iphash-2')->>'ok')::boolean THEN
    RAISE EXCEPTION 'MB-11: كلمة مرور reset لا تدخل';
  END IF;
  RAISE NOTICE 'PASS MB-11: دعوة reset لصندوق فعّال تنجح وتُبقي الحالة active وتُبطل الجلسات السابقة';
END $$;

-- ── MB-12: إلغاء جلسة يحذفها وحدها ────────────────────────────────────────
DO $$
BEGIN
  PERFORM public.employee_mailbox_revoke_session('sess-m-5');
  IF (public.employee_mailbox_validate_session('sess-m-5')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-12: جلسة ملغاة ما زالت صالحة';
  END IF;
  IF NOT (public.employee_mailbox_validate_session('sess-m-4')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-12: إلغاء جلسة ألغى جلسة أخرى معها';
  END IF;
  PERFORM public.employee_mailbox_revoke_session('sess-nope');
  RAISE NOTICE 'PASS MB-12: إلغاء جلسة يحذفها وحدها (وإلغاء غير موجودة آمن)';
END $$;

-- ── MB-13: إعادة تطبيق الترحيل آمنة ويبقى الدخول يعمل ────────────────────
\i migrations/20261206150000_employee_mailbox.sql
DO $$
BEGIN
  IF NOT (public.employee_mailbox_login('mohamed@mad3oom.com', 'ResetPass1', 'sess-m-6', now() + interval '7 days', 'iphash-2')->>'ok')::boolean THEN
    RAISE EXCEPTION 'MB-13: الدخول فشل بعد إعادة تطبيق الترحيل';
  END IF;
  IF NOT (public.employee_mailbox_validate_session('sess-m-4')->>'valid')::boolean THEN
    RAISE EXCEPTION 'MB-13: جلسة قائمة فُقدت بعد إعادة التطبيق';
  END IF;
  RAISE NOTICE 'PASS MB-13: إعادة تطبيق الترحيل آمنة والدخول والجلسات باقية';
END $$;

RESET ROLE;
SET request.jwt.claim.sub = '';

SELECT 'ALL EMPLOYEE MAILBOX TESTS PASSED';
