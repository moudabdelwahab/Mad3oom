-- ============================================================================
-- اختبار تنفيذي لـ migrations/20261207030000_employee_mailbox_upgrade.sql
--
-- ما يثبته (تنفيذي ضد القاعدة، لا نص المصدر وحده):
--   • TABLES: الجداول الخمسة عشر بأعمدتها وقيودها (UNIQUE لكل صندوق،
--     CHECK لنوع القاعدة ولون التصنيف ومفتاح المسودة)، وRLS مفعّلة
--     بلا أي سياسة.
--   • ACL: anon/authenticated بلا EXECUTE على الدوال الـ52، وservice_role
--     ينفّذها؛ والمساعدات الداخلية (جلسة/عنوان/تطبيع/مفتاح/تسمية/
--     مشغّل/شروط قواعد) بلا منح إطلاقًا حتى لـ service_role — تُستدعى
--     من دوال DEFINER فقط. (يُتحقَّق أيضًا من pg_proc.proacl مباشرةً.)
--   • TEMPLATES/SETTINGS/SCHEDULED: قوالب (حد 20) + إعدادات (توقيع
--     ومتابعة وعرض وتنبيهات وOOO) + جدولة إرسال (حالات pending/sent).
--   • SNOOZE/TRASH/PIN/NOTE: غفوة واستثناء وعودة + سلة واستعادة وحذف
--     نهائي لصف التسميات وحده + تثبيت أولًا في الوارد + ملاحظة خاصة.
--   • NEEDS_REPLY/FOLLOW_UPS: علم يحتاج رد + مسحه عند الرد في المحادثة
--     + مرشحو المتابعة المحسوبون (آخر رسالة صادر وعمرها >= N يوم).
--   • BLOCKLIST/VIP/ADVANCED-RULES: حظر قبل القواعد + مميزون (نجمة) +
--     قواعد متقدمة (شروط AND وأفعال) والأقدم يفوز.
--   • TICKET: تحويل لتذكرة (مالكها created_by الصندوق، scope
--     mad3oom_support) + تكرار يعيد التذكرة نفسها.
--   • TOTP/SESSIONS: تحقق كلمة المرور بلا جلسة + تحدٍّ 5 دقائق استعمال
--     واحد + إلغاء جلسة بالمعرّف وإلغاء الكل.
--   • STATS: استلام/ردود اليوم بتوقيت القاهرة + متوسط زمن الرد.
--   • PHISHING/SAVED-SEARCHES: بلاغ تصيّد (علم+سبام+صف) + بحث محفوظ.
--   • OOO: علم الرد خارج المكتب عند الوصول + إزالة التكرار 7 أيام.
--   • CATEGORIES: CRUD + الاسم الفريد لكل صندوق + حد 20 + عزل الصناديق.
--   • RULES: CRUD + مطابقة مرسل دقيق ونطاق لاحق + تعبئة رجعية عند
--     الإنشاء (جملة واحدة) + الأقدم يفوز.
--   • LABELS: upsert + عزل (تسمية صندوق لا تراها جلسة آخر) + رفض
--     تصنيف صندوق آخر.
--   • TRIGGER: تطبيق تلقائي عند إدراج وارد (مرسل/نطاق/الأقدم يفوز)،
--     وبلا تطبيق على صادر أو عنوان مجهول، وبلا كسر للإدراج.
--   • BULK: نطاق الملكية في كل فعل، وmark_read للوارد المملوك وحده.
--   • LIST: محادثات (صف لكل thread) + مجلدات (الوارد يستثني السبام
--     والأرشيف)، بحث (موضوع/مرسل/نص؛ html_body لا يُبحَث)، فلاتر
--     (غير مقروء/مميز/مرفق/مرسل/تاريخ/ردود جديدة)، ترتيب، ترقيم.
--   • COUNTS: عدّادات كل مجلد وتصنيف — السبام والأرشيف مستثنيان
--     من الوارد.
--   • ARCHIVE: علم الأرشيف + استثناء من الوارد والعدّادات + استعادة.
--   • THREADS: تطبيع الموضوع + تجميع (موضوع فارغ بلا تجميع، وتغيّر
--     الموضوع محادثة جديدة) + علامة «رد جديد» وقاعدتها واختفاؤها
--     بالفتح + فتح المحادثة يعلّم واردها كمقروء.
--   • DRAFTS: حفظ/قراءة/حذف/قائمة بنطاق الصندوق، ومفتاح رد لغير
--     المملوك مرفوض.
--   • REAPPLY: إعادة تطبيق الترحيل آمنة والمشغّل والبيانات باقية.
--
-- mailbox_emails غير موجود في ترحيل الأساس (جدول استقبال Resend سابق)؛
-- هنا نسخة مصغّرة بأعمدته الـ14 الحية نفسها. وtickets نسخة مصغّرة
-- بالأعمدة المطلوبة وCHECKs الحية نفسها (بلا FKs إلى auth.users/
-- profiles — لا وجود لهما في قاعدة الخدش).
-- كلمات المرور/الرموز هنا قيم اختبار في قاعدة خدش فقط.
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

CREATE TABLE public.mailbox_emails (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    direction text NOT NULL,
    from_email text NOT NULL,
    to_email text NOT NULL,
    subject text,
    html_body text,
    text_body text,
    status text NOT NULL DEFAULT 'received',
    provider_message_id text,
    attachments jsonb DEFAULT '[]'::jsonb,
    related_user_id uuid,
    is_read boolean NOT NULL DEFAULT false,
    error_message text,
    created_at timestamptz DEFAULT now() NOT NULL
);

-- نسخة خدش من tickets (الأعمدة المطلوبة وCHECKs كما هي حيًا؛ بلا FKs).
CREATE SEQUENCE IF NOT EXISTS ticket_number_seq;
CREATE TABLE public.tickets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    status text DEFAULT 'open' CHECK (status IN ('open','in-progress','resolved','confirmed','rejected','closed')),
    priority text DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
    ticket_type text NOT NULL DEFAULT 'problem' CHECK (ticket_type IN ('problem','inquiry')),
    ticket_number bigint DEFAULT nextval('ticket_number_seq'),
    contact_info text,
    company_id uuid,
    scope text NOT NULL CHECK (scope IN ('company','mad3oom_support')),
    source text,
    source_ref text,
    created_at timestamptz DEFAULT now()
);
ALTER TABLE public.tickets ADD CONSTRAINT tickets_scope_company_iff
  CHECK ((scope = 'company') = (company_id IS NOT NULL));

-- ============================================================================
\i migrations/20261207030000_employee_mailbox_upgrade.sql
-- ============================================================================

-- ── البذور ─────────────────────────────────────────────────────────────────
INSERT INTO public.employee_mailboxes (id, email, display_name, status) VALUES
  ('a0000001-0001-4001-8001-000000000001','ahmed@mad3oom.com','أحمد','active'),
  ('a0000002-0002-4002-8002-000000000002','mohamed@mad3oom.com','محمد','active');
UPDATE public.employee_mailboxes SET created_by = 'b0000001-0001-4001-8001-000000000001'
  WHERE id = 'a0000001-0001-4001-8001-000000000001';
INSERT INTO public.employee_mailbox_sessions (mailbox_id, token_hash, expires_at) VALUES
  ('a0000001-0001-4001-8001-000000000001','sess-a-1', now() + interval '7 days'),
  ('a0000002-0002-4002-8002-000000000002','sess-m-1', now() + interval '7 days');

INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, html_body, status, is_read, attachments, created_at) VALUES
  ('c0000001-0001-4001-8001-000000000001','inbound','client@x.test','ahmed@mad3oom.com','مشكلة فاتورة','أريد استرداد المبلغ',NULL,'received',false,'[{"id":"att-1","filename":"a.pdf"}]','2026-12-06 10:00:00+00'),
  ('c0000002-0002-4002-8002-000000000002','inbound','client@y.test','ahmed@mad3oom.com','سؤال عن الخطة','ما سعر الباقة؟',NULL,'received',true,'[]','2026-12-06 09:00:00+00'),
  ('c0000003-0003-4003-8003-000000000003','inbound','boss@company.test','ahmed@mad3oom.com','تقرير شهري','أرسل التقرير',NULL,'received',false,'[]','2026-12-05 08:00:00+00'),
  ('c0000004-0004-4004-8004-000000000004','inbound','client@x.test','ahmed@mad3oom.com','متابعة','هل تم حل المشكلة؟',NULL,'received',false,'[]','2026-12-06 11:00:00+00'),
  ('c0000005-0005-4005-8005-000000000005','inbound','spammer@junk.test','ahmed@mad3oom.com','عرض خاص','اشتر الآن',NULL,'received',false,'[]','2026-12-06 12:00:00+00'),
  ('c0000006-0006-4006-8006-000000000006','inbound','client@x.test','mohamed@mad3oom.com','لمحمد','مرحبًا محمد',NULL,'received',false,'[]','2026-12-06 11:00:00+00'),
  ('c0000007-0007-4007-8007-000000000007','outbound','ahmed@mad3oom.com','client@x.test','رد: مشكلة فاتورة','تم الحل',NULL,'sent',true,'[]','2026-12-06 08:00:00+00'),
  ('c0000008-0008-4008-8008-000000000008','outbound','mohamed@mad3oom.com','client@x.test','رد محمد','أهلًا',NULL,'sent',true,'[]','2026-12-06 07:00:00+00');

-- ── UPG-1: الجداول + RLS بلا سياسات + المنح (proacl مباشرةً) ─────────────
DO $$
DECLARE
  v_n integer;
  v_sig text;
  v_c text;
  v_sigs text[] := ARRAY[
    'public.employee_mailbox_list_categories(text)',
    'public.employee_mailbox_create_category(text, text, text)',
    'public.employee_mailbox_rename_category(text, uuid, text)',
    'public.employee_mailbox_delete_category(text, uuid)',
    'public.employee_mailbox_list_rules(text)',
    'public.employee_mailbox_create_rule(text, text, text, uuid, jsonb, jsonb)',
    'public.employee_mailbox_delete_rule(text, uuid)',
    'public.employee_mailbox_set_label(text, uuid, boolean, boolean, boolean, uuid, boolean, boolean, timestamptz, boolean, boolean, boolean, text, boolean, boolean)',
    'public.employee_mailbox_bulk_label(text, uuid[], text, uuid, timestamptz)',
    'public.employee_mailbox_list_emails(text, text, uuid, text, boolean, boolean, boolean, text, date, date, text, integer, integer, boolean, boolean)',
    'public.employee_mailbox_counts(text)',
    'public.employee_mailbox_get_thread(text, uuid)',
    'public.employee_mailbox_save_draft(text, text, text, text, text)',
    'public.employee_mailbox_get_draft(text, text)',
    'public.employee_mailbox_delete_draft(text, text)',
    'public.employee_mailbox_list_drafts(text)',
    'public.employee_mailbox_list_templates(text)',
    'public.employee_mailbox_create_template(text, text, text)',
    'public.employee_mailbox_update_template(text, uuid, text, text)',
    'public.employee_mailbox_delete_template(text, uuid)',
    'public.employee_mailbox_get_settings(text)',
    'public.employee_mailbox_set_settings(text, text, integer, text, text, text, boolean, boolean, boolean, text, text, boolean, boolean, boolean, text, timestamptz, timestamptz)',
    'public.employee_mailbox_schedule_send(text, text, jsonb, jsonb, text, text, text, timestamptz)',
    'public.employee_mailbox_list_scheduled(text)',
    'public.employee_mailbox_cancel_scheduled(text, uuid)',
    'public.employee_mailbox_suggest_recipients(text, text)',
    'public.employee_mailbox_clear_needs_reply(text, text, text)',
    'public.employee_mailbox_list_mailbox_addresses(text)',
    'public.employee_mailbox_convert_to_ticket(text, uuid)',
    'public.employee_mailbox_get_follow_ups(text)',
    'public.employee_mailbox_purge_trash()',
    'public.employee_mailbox_list_blocklist(text)',
    'public.employee_mailbox_add_blocklist(text, text)',
    'public.employee_mailbox_remove_blocklist(text, uuid)',
    'public.employee_mailbox_list_vip_senders(text)',
    'public.employee_mailbox_add_vip_sender(text, text)',
    'public.employee_mailbox_remove_vip_sender(text, uuid)',
    'public.employee_mailbox_report_phishing(text, uuid)',
    'public.employee_mailbox_totp_setup(text, text)',
    'public.employee_mailbox_totp_secret(text)',
    'public.employee_mailbox_totp_enable(text)',
    'public.employee_mailbox_totp_disable(text)',
    'public.employee_mailbox_verify_password(text, text, text)',
    'public.employee_mailbox_totp_challenge_create(uuid, text)',
    'public.employee_mailbox_totp_challenge_verify(text)',
    'public.employee_mailbox_issue_session(uuid, text, timestamptz, text)',
    'public.employee_mailbox_list_sessions(text)',
    'public.employee_mailbox_revoke_session_by_id(text, uuid)',
    'public.employee_mailbox_revoke_all_sessions(text)',
    'public.employee_mailbox_list_saved_searches(text)',
    'public.employee_mailbox_create_saved_search(text, text, jsonb)',
    'public.employee_mailbox_delete_saved_search(text, uuid)'];
  v_acl text;
BEGIN
  IF (SELECT count(*) FROM information_schema.tables
       WHERE table_schema='public' AND table_name IN ('employee_mailbox_categories','employee_mailbox_rules','employee_mailbox_labels',
        'employee_mailbox_drafts','employee_mailbox_templates','employee_mailbox_settings',
        'employee_mailbox_scheduled','employee_mailbox_blocklist','employee_mailbox_vip_senders',
        'employee_mailbox_ooo_sent','employee_mailbox_totp','employee_mailbox_totp_challenges',
        'employee_mailbox_phishing_reports','employee_mailbox_saved_searches','employee_mailbox_read_receipts')) <> 15 THEN
    RAISE EXCEPTION 'UPG-1: الجداول الخمسة عشر غير موجودة كلها';
  END IF;
  SELECT count(*) INTO v_n FROM pg_class WHERE relnamespace='public'::regnamespace
    AND relname IN ('employee_mailbox_categories','employee_mailbox_rules','employee_mailbox_labels',
        'employee_mailbox_drafts','employee_mailbox_templates','employee_mailbox_settings',
        'employee_mailbox_scheduled','employee_mailbox_blocklist','employee_mailbox_vip_senders',
        'employee_mailbox_ooo_sent','employee_mailbox_totp','employee_mailbox_totp_challenges',
        'employee_mailbox_phishing_reports','employee_mailbox_saved_searches','employee_mailbox_read_receipts')
    AND relrowsecurity;
  IF v_n <> 15 THEN RAISE EXCEPTION 'UPG-1: RLS غير مفعّلة على الجداول الخمسة عشر (% من 15)', v_n; END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname='public'
    AND tablename IN ('employee_mailbox_categories','employee_mailbox_rules','employee_mailbox_labels',
        'employee_mailbox_drafts','employee_mailbox_templates','employee_mailbox_settings',
        'employee_mailbox_scheduled','employee_mailbox_blocklist','employee_mailbox_vip_senders',
        'employee_mailbox_ooo_sent','employee_mailbox_totp','employee_mailbox_totp_challenges',
        'employee_mailbox_phishing_reports','employee_mailbox_saved_searches','employee_mailbox_read_receipts');
  IF v_n <> 0 THEN RAISE EXCEPTION 'UPG-1: % سياسة على جداول الترقية والمتوقع صفر', v_n; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='employee_mailbox_drafts_unique') THEN
    RAISE EXCEPTION 'UPG-1: قيد المسودة الفريد مفقود';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='employee_mailbox_categories_name_unique') THEN
    RAISE EXCEPTION 'UPG-1: قيد اسم التصنيف الفريد مفقود';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='employee_mailbox_rules_unique') THEN
    RAISE EXCEPTION 'UPG-1: قيد القاعدة الفريد مفقود';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='employee_mailbox_labels_unique') THEN
    RAISE EXCEPTION 'UPG-1: قيد التسمية الفريد مفقود';
  END IF;
  FOR v_c IN SELECT unnest(ARRAY['employee_mailbox_templates_title_unique',
      'employee_mailbox_blocklist_unique', 'employee_mailbox_vip_senders_unique',
      'employee_mailbox_ooo_sent_unique', 'employee_mailbox_phishing_reports_unique',
      'employee_mailbox_saved_searches_name_unique', 'employee_mailbox_read_receipts_unique']) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = v_c) THEN
      RAISE EXCEPTION 'UPG-1: قيد فريد مفقود: %', v_c;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='employee_mailbox_apply_sender_rules_tg') THEN
    RAISE EXCEPTION 'UPG-1: مشغّل قواعد المرسل مفقود';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname='employee_mailbox_apply_sender_rules' AND prosecdef) THEN
    RAISE EXCEPTION 'UPG-1: دالة المشغّل ليست SECURITY DEFINER';
  END IF;
  -- المنح لكل دالة RPC: anon/authenticated محظوران، service_role منفّذ،
  -- وproacl لا تحمل إلا service_role.
  FOREACH v_sig IN ARRAY v_sigs LOOP
    IF has_function_privilege('anon', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'UPG-1: anon ينفّذ %', v_sig;
    END IF;
    IF has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'UPG-1: authenticated ينفّذ %', v_sig;
    END IF;
    IF NOT has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'UPG-1: service_role لا ينفّذ %', v_sig;
    END IF;
    SELECT proacl::text INTO v_acl FROM pg_proc WHERE oid = v_sig::regprocedure;
    IF v_acl IS NULL OR v_acl !~ 'service_role=X' OR v_acl ~ 'PUBLIC' THEN
      RAISE EXCEPTION 'UPG-1: proacl لـ % ليست service_role وحده: %', v_sig, v_acl;
    END IF;
  END LOOP;
  -- المساعدات الداخلية: بلا منح إطلاقًا حتى لـ service_role.
  FOR v_sig IN
    SELECT unnest(ARRAY[
      'public.employee_mailbox_session_mailbox(text)',
      'public.employee_mailbox_sender_address(text)',
      'public.employee_mailbox_normalize_subject(text)',
      'public.employee_mailbox_thread_key(uuid, text, text, text, text)',
      'public.employee_mailbox_rule_condition_matches(text, text, text, text, text, boolean)',
      'public.employee_mailbox_rule_conditions_match(jsonb, text, text, boolean)',
      'public.employee_mailbox_upsert_label(uuid, uuid, boolean, boolean, boolean, uuid, text, boolean, timestamptz, boolean, boolean, boolean, text, boolean, boolean, boolean, uuid, boolean)',
      'public.employee_mailbox_apply_sender_rules()'])
  LOOP
    IF has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'UPG-1: مساعد داخلي قابل للنداء المباشر: %', v_sig;
    END IF;
    IF has_function_privilege('anon', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'UPG-1: مساعد داخلي قابل للنداء من anon: %', v_sig;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS UPG-1: الجداول الخمسة عشر + RLS بلا سياسات + 52 RPC مغلقة على service_role (proacl) + المساعدات بلا منح';
END $$;

-- ── UPG-2: التصنيفات — CRUD + فرادة + حد 20 + عزل ───────────────────────
DO $$
DECLARE
  v_r jsonb; v_cat_work uuid; v_cat_support uuid; v_cat_moh uuid; i integer;
BEGIN
  v_r := public.employee_mailbox_create_category('sess-a-1', 'عمل', '#3b82f6');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-2: إنشاء تصنيف فشل: %', v_r; END IF;
  v_cat_work := (v_r->'category'->>'id')::uuid;
  v_r := public.employee_mailbox_create_category('sess-a-1', 'دعم', '#28a745');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-2: إنشاء تصنيف ثانٍ فشل: %', v_r; END IF;
  v_cat_support := (v_r->'category'->>'id')::uuid;
  -- الاسم نفسه لصندوق آخر مسموح (الفرادة لكل صندوق)
  v_r := public.employee_mailbox_create_category('sess-m-1', 'عمل', '#dc3545');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-2: نفس الاسم لصندوق آخر رُفض: %', v_r; END IF;
  v_cat_moh := (v_r->'category'->>'id')::uuid;
  -- مكرر لنفس الصندوق، ولو بفراغات حول الاسم
  v_r := public.employee_mailbox_create_category('sess-a-1', '  عمل  ', '#3b82f6');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'already_exists' THEN
    RAISE EXCEPTION 'UPG-2: اسم مكرر لم يرد already_exists: %', v_r;
  END IF;
  v_r := public.employee_mailbox_create_category('sess-a-1', '   ', '#3b82f6');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_name' THEN
    RAISE EXCEPTION 'UPG-2: اسم فارغ لم يرد invalid_name: %', v_r;
  END IF;
  v_r := public.employee_mailbox_create_category('sess-a-1', 'لون سيئ', 'red');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_color' THEN
    RAISE EXCEPTION 'UPG-2: لون غير hex لم يرد invalid_color: %', v_r;
  END IF;
  v_r := public.employee_mailbox_create_category('sess-nope', 'x', '#3b82f6');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_session' THEN
    RAISE EXCEPTION 'UPG-2: جلسة غير صالحة لم ترد invalid_session: %', v_r;
  END IF;
  -- إعادة تسمية: نجاح، ومكرر مرفوض، وتصنيف الآخر غير موجود عندي
  v_r := public.employee_mailbox_rename_category('sess-a-1', v_cat_support, 'دعم فني');
  IF NOT (v_r->>'ok')::boolean OR v_r->'category'->>'name' <> 'دعم فني' THEN
    RAISE EXCEPTION 'UPG-2: إعادة التسمية فشلت: %', v_r;
  END IF;
  v_r := public.employee_mailbox_rename_category('sess-a-1', v_cat_support, 'عمل');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'already_exists' THEN
    RAISE EXCEPTION 'UPG-2: إعادة تسمية لمكرر لم ترد already_exists: %', v_r;
  END IF;
  v_r := public.employee_mailbox_rename_category('sess-a-1', v_cat_moh, 'x');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-2: إعادة تسمية تصنيف آخر لم ترد not_found: %', v_r;
  END IF;
  -- حد 20: أحمد عنده تصنيفان؛ نملأ حتى 20 ثم الواحد والعشرون مرفوض
  FOR i IN 1..18 LOOP
    v_r := public.employee_mailbox_create_category('sess-a-1', 'cat-' || i, '#3b82f6');
    IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-2: ملء الحد فشل عند %: %', i, v_r; END IF;
  END LOOP;
  v_r := public.employee_mailbox_create_category('sess-a-1', 'cat-21', '#3b82f6');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'category_limit' THEN
    RAISE EXCEPTION 'UPG-2: التصنيف 21 لم يرد category_limit: %', v_r;
  END IF;
  -- محمد ما زال تحت الحد (عنده واحد)
  v_r := public.employee_mailbox_create_category('sess-m-1', 'cat-m-2', '#3b82f6');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-2: حد أحمد أثّر في محمد: %', v_r; END IF;
  -- تنظيف الحشو ليبقى لأحمد تصنيفان فقط لبقية الكتل
  DELETE FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name LIKE 'cat-%';
  -- حذف تصنيف محمد الآخر مرفوض عند أحمد، ومقبول عند صاحبه
  v_r := public.employee_mailbox_delete_category('sess-a-1', v_cat_moh);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-2: حذف تصنيف آخر لم يرد not_found: %', v_r;
  END IF;
  v_r := public.employee_mailbox_delete_category('sess-m-1', (SELECT id FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002' AND name = 'cat-m-2'));
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-2: حذف تصنيف صاحبه فشل: %', v_r; END IF;
  -- قائمة أحمد: تصنيفان فقط، بأسمائهما بعد إعادة التسمية
  v_r := public.employee_mailbox_list_categories('sess-a-1');
  IF jsonb_array_length(v_r->'categories') <> 2 THEN
    RAISE EXCEPTION 'UPG-2: قائمة التصنيفات % والمتوقع 2: %', jsonb_array_length(v_r->'categories'), v_r;
  END IF;
  IF NOT (v_r->'categories' @> '[{"name":"عمل"}]'::jsonb AND v_r->'categories' @> '[{"name":"دعم فني"}]'::jsonb) THEN
    RAISE EXCEPTION 'UPG-2: أسماء التصنيفات لا تطابق: %', v_r;
  END IF;
  RAISE NOTICE 'PASS UPG-2: تصنيفات — CRUD + فرادة لكل صندوق + حد 20 + عزل الصناديق';
END $$;

-- ── UPG-3: القواعد — CRUD + مطابقة + تعبئة رجعية ────────────────────────
DO $$
DECLARE
  v_r jsonb; v_work uuid; v_support uuid; v_rule_sender uuid; v_rule_domain uuid;
BEGIN
  SELECT id INTO v_work FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'عمل';
  SELECT id INTO v_support FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'دعم فني';
  -- قاعدة مرسل: تعبئة رجعية للوارد المطابق بلا تصنيف (رسالتان من x.test)
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'sender', 'CLIENT@X.TEST', v_work);
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'backfilled')::integer <> 2 THEN
    RAISE EXCEPTION 'UPG-3: قاعدة مرسل — التعبئة % والمتوقع 2: %', v_r->>'backfilled', v_r;
  END IF;
  v_rule_sender := (v_r->'rule'->>'id')::uuid;
  IF v_r->'rule'->>'match_value' <> 'client@x.test' THEN
    RAISE EXCEPTION 'UPG-3: قيمة المطابقة لم تُصغَّر: %', v_r;
  END IF;
  -- قاعدة نطاق: تعبئة رسالة y.test الواحدة
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'domain', 'Y.TEST', v_support);
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'backfilled')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-3: قاعدة نطاق — التعبئة % والمتوقع 1: %', v_r->>'backfilled', v_r;
  END IF;
  v_rule_domain := (v_r->'rule'->>'id')::uuid;
  -- قاعدة نطاق ثالثة: تقرير company.test
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'domain', 'company.test', v_work);
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'backfilled')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-3: قاعدة company.test — التعبئة % والمتوقع 1: %', v_r->>'backfilled', v_r;
  END IF;
  -- مكررة، ونوع سيئ، وقيم سيئة، وتصنيف صندوق آخر
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'sender', 'client@x.test', v_work);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'already_exists' THEN
    RAISE EXCEPTION 'UPG-3: قاعدة مكررة لم ترد already_exists: %', v_r;
  END IF;
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'weird', 'x.test', v_work);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_match_type' THEN
    RAISE EXCEPTION 'UPG-3: نوع قاعدة سيئ لم يرد invalid_match_type: %', v_r;
  END IF;
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'sender', 'not-an-email', v_work);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_match_value' THEN
    RAISE EXCEPTION 'UPG-3: مرسل سيئ لم يرد invalid_match_value: %', v_r;
  END IF;
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'domain', 'a@b.test', v_work);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_match_value' THEN
    RAISE EXCEPTION 'UPG-3: نطاق فيه @ لم يرد invalid_match_value: %', v_r;
  END IF;
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'sender', 'x@z.test',
    (SELECT id FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002' AND name = 'عمل'));
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_category' THEN
    RAISE EXCEPTION 'UPG-3: تصنيف صندوق آخر لم يرد invalid_category: %', v_r;
  END IF;
  -- التعبئة لم تمسّ رسائل محمد (لمحمد من x.test بلا تصنيف بعد)
  IF EXISTS (SELECT 1 FROM public.employee_mailbox_labels l
              JOIN public.employee_mailboxes m ON m.id = l.mailbox_id
             WHERE m.email = 'mohamed@mad3oom.com') THEN
    RAISE EXCEPTION 'UPG-3: تعبئة أحمد لامست رسائل محمد';
  END IF;
  -- قائمة القواعد: ثلاث، بأسماء التصنيفات
  v_r := public.employee_mailbox_list_rules('sess-a-1');
  IF jsonb_array_length(v_r->'rules') <> 3 THEN
    RAISE EXCEPTION 'UPG-3: قائمة القواعد % والمتوقع 3: %', jsonb_array_length(v_r->'rules'), v_r;
  END IF;
  -- حذف قاعدة الآخر مرفوض؛ حذف قاعدتي يقبل (نعيد إنشاء المرسل بعدها؟ لا —
  -- نحذف قاعدة النطاق company.test فقط ونُبقي المرسل وy.test للمشغّل)
  v_r := public.employee_mailbox_delete_rule('sess-m-1', v_rule_sender);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-3: حذف قاعدة آخر لم يرد not_found: %', v_r;
  END IF;
  v_r := public.employee_mailbox_delete_rule('sess-a-1',
    (SELECT id FROM public.employee_mailbox_rules WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND match_value = 'company.test'));
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-3: حذف قاعدة فشل: %', v_r; END IF;
  RAISE NOTICE 'PASS UPG-3: قواعد — CRUD + مطابقة مرسل/نطاق + تعبئة رجعية + عزل الصناديق';
END $$;

-- ── UPG-4: التسميات — upsert + عزل + تصنيف صندوق آخر مرفوض ──────────────
DO $$
DECLARE
  v_r jsonb; v_work uuid; v_support uuid; v_cat_moh uuid;
BEGIN
  SELECT id INTO v_work FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'عمل';
  SELECT id INTO v_support FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'دعم فني';
  SELECT id INTO v_cat_moh FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002' AND name = 'عمل';
  -- سبام لرسالة أحمد
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000005-0005-4005-8005-000000000005', true, NULL, NULL, NULL, false);
  IF NOT (v_r->>'ok')::boolean OR NOT (v_r->'label'->>'is_spam')::boolean THEN
    RAISE EXCEPTION 'UPG-4: تعليم سبام فشل: %', v_r;
  END IF;
  -- نجمة + غير هام على رسالتين
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000001-0001-4001-8001-000000000001', NULL, true, NULL, NULL, false);
  IF NOT (v_r->>'ok')::boolean OR NOT (v_r->'label'->>'is_starred')::boolean THEN
    RAISE EXCEPTION 'UPG-4: تعليم نجمة فشل: %', v_r;
  END IF;
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000003-0003-4003-8003-000000000003', NULL, NULL, true, NULL, false);
  IF NOT (v_r->>'ok')::boolean OR NOT (v_r->'label'->>'is_low_priority')::boolean THEN
    RAISE EXCEPTION 'UPG-4: تعليم غير هام فشل: %', v_r;
  END IF;
  -- نقل رسالة لتصنيف آخر (كانت «دعم فني» من التعبئة)
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000002-0002-4002-8002-000000000002', NULL, NULL, NULL, v_work, false);
  IF NOT (v_r->>'ok')::boolean OR (v_r->'label'->>'category_id')::uuid <> v_work THEN
    RAISE EXCEPTION 'UPG-4: نقل لتصنيف فشل: %', v_r;
  END IF;
  -- مسح التصنيف ثم إعادته (لتبقى حالة UPG-7 كما خُطط لها)
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000002-0002-4002-8002-000000000002', NULL, NULL, NULL, NULL, true);
  IF NOT (v_r->>'ok')::boolean OR (v_r->'label'->>'category_id') IS NOT NULL THEN
    RAISE EXCEPTION 'UPG-4: مسح التصنيف فشل: %', v_r;
  END IF;
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000002-0002-4002-8002-000000000002', NULL, NULL, NULL, v_work, false);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-4: إعادة التصنيف فشلت: %', v_r; END IF;
  -- رسالة محمد عند أحمد غير موجودة؛ وتصنيف محمد مرفوض؛ وبلا تغييرات مرفوض
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000006-0006-4006-8006-000000000006', true, NULL, NULL, NULL, false);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-4: تسمية رسالة آخر لم ترد not_found: %', v_r;
  END IF;
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000001-0001-4001-8001-000000000001', NULL, NULL, NULL, v_cat_moh, false);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_category' THEN
    RAISE EXCEPTION 'UPG-4: تصنيف صندوق آخر لم يرد invalid_category: %', v_r;
  END IF;
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000001-0001-4001-8001-000000000001', NULL, NULL, NULL, NULL, false);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'no_changes' THEN
    RAISE EXCEPTION 'UPG-4: بلا تغييرات لم يرد no_changes: %', v_r;
  END IF;
  -- إلغاء السبام يعيد الرسالة للوارد
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000005-0005-4005-8005-000000000005', false, NULL, NULL, NULL, false);
  IF NOT (v_r->>'ok')::boolean OR (v_r->'label'->>'is_spam')::boolean THEN
    RAISE EXCEPTION 'UPG-4: إلغاء السبام فشل: %', v_r;
  END IF;
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000005-0005-4005-8005-000000000005', true, NULL, NULL, NULL, false);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-4: إعادة السبام فشلت: %', v_r; END IF;
  RAISE NOTICE 'PASS UPG-4: تسميات — سبام/نجمة/غير هام/نقل/مسح + عزل الصناديق';
END $$;

-- ── UPG-5: المشغّل — تطبيق تلقائي عند الوصول، وبلا كسر ───────────────────
DO $$
DECLARE
  v_work uuid; v_support uuid; v_cat uuid; v_r jsonb;
BEGIN
  SELECT id INTO v_work FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'عمل';
  SELECT id INTO v_support FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'دعم فني';
  -- قاعدة مرسل أحدث من قاعدة نطاق y.test: الأقدم (النطاق) يفوز
  v_r := public.employee_mailbox_create_rule('sess-a-1', 'sender', 'vip@y.test', v_work);
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'backfilled')::integer <> 0 THEN
    RAISE EXCEPTION 'UPG-5: قاعدة vip — التعبئة % والمتوقع 0: %', v_r->>'backfilled', v_r;
  END IF;
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000011-0011-4011-8011-000000000011','inbound','client@x.test','ahmed@mad3oom.com','وارد جديد من x','نص','received',false,'2026-12-06 13:00:00+00'),
    ('c0000012-0012-4012-8012-000000000012','inbound','new@y.test','ahmed@mad3oom.com','وارد جديد من y','نص','received',false,'2026-12-06 13:30:00+00'),
    ('c0000013-0013-4013-8013-000000000013','inbound','someone@company.test','ahmed@mad3oom.com','وارد company','نص','received',false,'2026-12-06 14:00:00+00'),
    ('c0000014-0014-4014-8014-000000000014','inbound','vip@y.test','ahmed@mad3oom.com','وارد vip','نص','received',false,'2026-12-06 14:30:00+00'),
    ('c0000015-0015-4015-8015-000000000015','outbound','ahmed@mad3oom.com','client@x.test','صادر جديد','نص','sent',true,'2026-12-06 15:00:00+00'),
    ('c0000016-0016-4016-8016-000000000016','inbound','stranger@z.test','unknown@mad3oom.com','لعنوان مجهول','نص','received',false,'2026-12-06 15:30:00+00');
  SELECT category_id INTO v_cat FROM public.employee_mailbox_labels
   WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000011-0011-4011-8011-000000000011';
  IF v_cat <> v_work THEN RAISE EXCEPTION 'UPG-5: وارد x.test لم يُصنَّف «عمل» (%).', v_cat; END IF;
  SELECT category_id INTO v_cat FROM public.employee_mailbox_labels
   WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000012-0012-4012-8012-000000000012';
  IF v_cat <> v_support THEN RAISE EXCEPTION 'UPG-5: وارد y.test لم يُصنَّف «دعم فني» (%).', v_cat; END IF;
  -- company.test: قاعدتها حُذفت في UPG-3 → بلا تصنيف (يثبت أن الحذف يوقف التطبيق)
  IF EXISTS (SELECT 1 FROM public.employee_mailbox_labels
              WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000013-0013-4013-8013-000000000013') THEN
    RAISE EXCEPTION 'UPG-5: وارد company.test صُنِّف رغم حذف قاعدته';
  END IF;
  -- vip@y.test: الأقدم (نطاق y.test) يفوز على قاعدة المرسل الأحدث
  SELECT category_id INTO v_cat FROM public.employee_mailbox_labels
   WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000014-0014-4014-8014-000000000014';
  IF v_cat <> v_support THEN RAISE EXCEPTION 'UPG-5: الأقدم لم يفز لـ vip@y.test (%).', v_cat; END IF;
  -- صادر وعنوان مجهول: بلا تسمية، والإدراج نفسه نجح
  IF EXISTS (SELECT 1 FROM public.employee_mailbox_labels WHERE message_id IN
      ('c0000015-0015-4015-8015-000000000015','c0000016-0016-4016-8016-000000000016')) THEN
    RAISE EXCEPTION 'UPG-5: صادر أو عنوان مجهول نال تسمية';
  END IF;
  IF (SELECT count(*) FROM public.mailbox_emails WHERE id IN
      ('c0000015-0015-4015-8015-000000000015','c0000016-0016-4016-8016-000000000016')) <> 2 THEN
    RAISE EXCEPTION 'UPG-5: إدراج الصادر/المجهول فشل';
  END IF;
  RAISE NOTICE 'PASS UPG-5: المشغّل — تطبيق تلقائي (مرسل/نطاق/الأقدم يفوز)، وبلا تطبيق على صادر أو مجهول';
END $$;

-- ── UPG-6: الجماعي — نطاق الملكية في كل فعل ──────────────────────────────
DO $$
DECLARE
  v_r jsonb; v_work uuid; v_cat_moh uuid; v_ids uuid[];
BEGIN
  SELECT id INTO v_work FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'عمل';
  SELECT id INTO v_cat_moh FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002' AND name = 'عمل';
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000021-0021-4021-8021-000000000021','inbound','bulk@z.test','ahmed@mad3oom.com','جماعي 1','نص','received',false,'2026-12-06 16:00:00+00'),
    ('c0000022-0022-4022-8022-000000000022','inbound','bulk@w.test','ahmed@mad3oom.com','جماعي 2','نص','received',false,'2026-12-06 16:30:00+00'),
    ('c0000023-0023-4023-8023-000000000023','inbound','bulk@z.test','mohamed@mad3oom.com','جماعي محمد','نص','received',false,'2026-12-06 16:00:00+00');
  -- سبام جماعي: رسالة محمد تُتجاهَل
  v_r := public.employee_mailbox_bulk_label('sess-a-1',
    ARRAY['c0000021-0021-4021-8021-000000000021','c0000023-0023-4023-8023-000000000023']::uuid[], 'spam');
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'updated')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-6: سبام جماعي — updated % والمتوقع 1: %', v_r->>'updated', v_r;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employee_mailbox_labels
                  WHERE message_id = 'c0000021-0021-4021-8021-000000000021' AND is_spam) THEN
    RAISE EXCEPTION 'UPG-6: رسالة أحمد لم تُعلَّم سبام';
  END IF;
  IF EXISTS (SELECT 1 FROM public.employee_mailbox_labels
              WHERE message_id = 'c0000023-0023-4023-8023-000000000023') THEN
    RAISE EXCEPTION 'UPG-6: رسالة محمد نالت تسمية من جلسة أحمد';
  END IF;
  -- تعليم مقروء جماعي: الوارد المملوك وحده (محمد والصادر مستثنيان)
  v_r := public.employee_mailbox_bulk_label('sess-a-1',
    ARRAY['c0000021-0021-4021-8021-000000000021','c0000022-0022-4022-8022-000000000022',
          'c0000023-0023-4023-8023-000000000023','c0000015-0015-4015-8015-000000000015']::uuid[], 'mark_read');
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'updated')::integer <> 2 THEN
    RAISE EXCEPTION 'UPG-6: mark_read — updated % والمتوقع 2: %', v_r->>'updated', v_r;
  END IF;
  IF (SELECT is_read FROM public.mailbox_emails WHERE id = 'c0000023-0023-4023-8023-000000000023') THEN
    RAISE EXCEPTION 'UPG-6: رسالة محمد عُلِّمت مقروءة';
  END IF;
  -- نجمة ونقل جماعي، وتصنيف آخر مرفوض
  v_r := public.employee_mailbox_bulk_label('sess-a-1',
    ARRAY['c0000022-0022-4022-8022-000000000022']::uuid[], 'star');
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'updated')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-6: نجمة جماعية فشلت: %', v_r;
  END IF;
  v_r := public.employee_mailbox_bulk_label('sess-a-1',
    ARRAY['c0000022-0022-4022-8022-000000000022']::uuid[], 'move_to_category', v_cat_moh);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_category' THEN
    RAISE EXCEPTION 'UPG-6: نقل لتصنيف آخر لم يرد invalid_category: %', v_r;
  END IF;
  v_r := public.employee_mailbox_bulk_label('sess-a-1',
    ARRAY['c0000022-0022-4022-8022-000000000022']::uuid[], 'move_to_category', v_work);
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'updated')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-6: نقل جماعي فشل: %', v_r;
  END IF;
  -- أفعال سيئة وقائمة فارغة وكثيرة
  v_r := public.employee_mailbox_bulk_label('sess-a-1',
    ARRAY['c0000022-0022-4022-8022-000000000022']::uuid[], 'explode');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_action' THEN
    RAISE EXCEPTION 'UPG-6: فعل سيئ لم يرد invalid_action: %', v_r;
  END IF;
  v_r := public.employee_mailbox_bulk_label('sess-a-1', ARRAY[]::uuid[], 'spam');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'empty_list' THEN
    RAISE EXCEPTION 'UPG-6: قائمة فارغة لم ترد empty_list: %', v_r;
  END IF;
  SELECT array_agg(gen_random_uuid()) INTO v_ids FROM generate_series(1, 101);
  v_r := public.employee_mailbox_bulk_label('sess-a-1', v_ids, 'spam');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'too_many' THEN
    RAISE EXCEPTION 'UPG-6: 101 رسالة لم ترد too_many: %', v_r;
  END IF;
  RAISE NOTICE 'PASS UPG-6: جماعي — سبام/قراءة/نجمة/نقل بنطاق الملكية، وأخطاء الفعل والقائمة';
END $$;

-- ── UPG-7: القائمة — محادثات + مجلدات + بحث + فلاتر + ترتيب + ترقيم ──
DO $$
DECLARE
  v_r jsonb; v_work uuid; v_support uuid; v_cat_moh uuid; v_first uuid;
  v_page1 text[]; v_page2 text[];
BEGIN
  SELECT id INTO v_work FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'عمل';
  SELECT id INTO v_support FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'دعم فني';
  SELECT id INTO v_cat_moh FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002' AND name = 'عمل';
  -- رسالة نصها في html_body وحده (لا يُبحَث)
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, html_body, status, is_read, created_at) VALUES
    ('c0000031-0031-4031-8031-000000000031','inbound','html@z.test','ahmed@mad3oom.com','رسالة html','نص عادي','<p>كلمة-سرية-في-html</p>','received',false,'2026-12-06 17:00:00+00');
  -- الوارد: 10 محادثات (يستثني سبام m-in-5 وm-b1)؛ والسبام: 2؛ والأرشيف: 0 بعد
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox');
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'total')::integer <> 10 THEN
    RAISE EXCEPTION 'UPG-7: وارد — total % والمتوقع 10 محادثات: %', v_r->>'total', v_r;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'threads') t WHERE (t->'latest'->>'is_spam')::boolean) THEN
    RAISE EXCEPTION 'UPG-7: الوارد يحوي سبام';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'threads') t WHERE (t->'latest'->>'is_archived')::boolean) THEN
    RAISE EXCEPTION 'UPG-7: الوارد يحوي مؤرشفًا';
  END IF;
  -- كل صف محادثة: أحدث رسالة + عدد + غير مقروء + رد جديد
  IF NOT (v_r->'threads' @> '[{"count":1}]'::jsonb) THEN
    RAISE EXCEPTION 'UPG-7: صفوف المحادثات بلا حقل count';
  END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'spam');
  IF (v_r->>'total')::integer <> 2 THEN RAISE EXCEPTION 'UPG-7: سبام — total % والمتوقع 2', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'starred');
  IF (v_r->>'total')::integer <> 2 THEN RAISE EXCEPTION 'UPG-7: مميز — total % والمتوقع 2', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'low_priority');
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-7: غير هام — total % والمتوقع 1', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'sent');
  IF (v_r->>'total')::integer <> 2 THEN RAISE EXCEPTION 'UPG-7: صادر — total % والمتوقع 2', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'archive');
  IF (v_r->>'total')::integer <> 0 THEN RAISE EXCEPTION 'UPG-7: أرشيف — total % والمتوقع 0', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'category', v_work);
  IF (v_r->>'total')::integer <> 6 THEN RAISE EXCEPTION 'UPG-7: تصنيف عمل — total % والمتوقع 6', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'category', v_support);
  IF (v_r->>'total')::integer <> 2 THEN RAISE EXCEPTION 'UPG-7: تصنيف دعم — total % والمتوقع 2', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'category', v_cat_moh);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_category' THEN
    RAISE EXCEPTION 'UPG-7: مجلد تصنيف آخر لم يرد invalid_category: %', v_r;
  END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'bogus');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_folder' THEN
    RAISE EXCEPTION 'UPG-7: مجلد سيئ لم يرد invalid_folder: %', v_r;
  END IF;
  -- البحث: موضوع، ونص، ومرسل؛ وhtml_body لا يُبحَث
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, 'فاتورة');
  IF (v_r->>'total')::integer <> 1 OR v_r->'threads'->0->'latest'->>'id' <> 'c0000001-0001-4001-8001-000000000001' THEN
    RAISE EXCEPTION 'UPG-7: بحث موضوع فاتورة — total %', v_r->>'total';
  END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, 'استرداد');
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-7: بحث نص استرداد — total %', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, 'client@x.test');
  IF (v_r->>'total')::integer <> 3 THEN RAISE EXCEPTION 'UPG-7: بحث مرسل — total % والمتوقع 3', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, 'كلمة-سرية-في-html');
  IF (v_r->>'total')::integer <> 0 THEN RAISE EXCEPTION 'UPG-7: بحث وجد نصًا في html_body وحده (%).', v_r->>'total'; END IF;
  -- بحث بحرف نمط % لا يتحول إلى نمط (لا يطابق الكل)
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, '%');
  IF (v_r->>'total')::integer <> 0 THEN RAISE EXCEPTION 'UPG-7: بحث %% طابق % رسالة', v_r->>'total'; END IF;
  -- الفلاتر
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, true);
  IF (v_r->>'total')::integer <> 8 THEN RAISE EXCEPTION 'UPG-7: غير مقروء — total % والمتوقع 8', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, true);
  IF (v_r->>'total')::integer <> 2 THEN RAISE EXCEPTION 'UPG-7: مميز فقط — total % والمتوقع 2', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, true);
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-7: بمرفق — total % والمتوقع 1', v_r->>'total'; END IF;
  -- «y.test» نص جزئي فيطابق company.test أيضًا (compan-y.test): 5
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, 'y.test');
  IF (v_r->>'total')::integer <> 5 THEN RAISE EXCEPTION 'UPG-7: مرسل y.test — total % والمتوقع 5', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, 'new@y.test');
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-7: مرسل new@y.test — total % والمتوقع 1', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, '2026-12-06', '2026-12-06');
  IF (v_r->>'total')::integer <> 9 THEN RAISE EXCEPTION 'UPG-7: تاريخ 12-06 — total % والمتوقع 9', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, '2026-12-05', '2026-12-05');
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-7: تاريخ 12-05 — total % والمتوقع 1', v_r->>'total'; END IF;
  -- فلتر الردود الجديدة: محادثة «مشكلة فاتورة» وحدها (فيها صادر وأحدثها وارد غير مقروء)
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 30, 0, true);
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-7: ردود جديدة — total % والمتوقع 1', v_r->>'total'; END IF;
  IF NOT (v_r->'threads'->0->>'has_new_reply')::boolean THEN
    RAISE EXCEPTION 'UPG-7: محادثة الفاتورة بلا علامة رد جديد';
  END IF;
  IF (v_r->'threads'->0->'latest'->>'id') <> 'c0000001-0001-4001-8001-000000000001' THEN
    RAISE EXCEPTION 'UPG-7: فلتر الردود الجديدة أعاد محادثة غير الفاتورة';
  END IF;
  -- الترتيب الأقدم أولًا يبدأ بتقرير 12-05؛ والترقيم صفحتان بلا تداخل (بمفتاح المحادثة)
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'oldest', 30, 0);
  v_first := (v_r->'threads'->0->'latest'->>'id')::uuid;
  IF v_first <> 'c0000003-0003-4003-8003-000000000003' THEN
    RAISE EXCEPTION 'UPG-7: الأقدم أولًا يبدأ بـ % لا بتقرير 12-05', v_first;
  END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 3, 0);
  SELECT array_agg(t->>'thread_key') INTO v_page1 FROM jsonb_array_elements(v_r->'threads') t;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 3, 3);
  SELECT array_agg(t->>'thread_key') INTO v_page2 FROM jsonb_array_elements(v_r->'threads') t;
  IF array_length(v_page1, 1) <> 3 OR array_length(v_page2, 1) <> 3 THEN
    RAISE EXCEPTION 'UPG-7: الترقيم لم يرد 3+3';
  END IF;
  IF v_page1 && v_page2 THEN RAISE EXCEPTION 'UPG-7: صفحتان متداخلتان'; END IF;
  -- جلسة غير صالحة
  v_r := public.employee_mailbox_list_emails('sess-nope', 'inbox');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_session' THEN
    RAISE EXCEPTION 'UPG-7: جلسة غير صالحة لم ترد invalid_session: %', v_r;
  END IF;
  RAISE NOTICE 'PASS UPG-7: قائمة محادثات — مجلدات + بحث (بلا html_body) + فلاتر + ردود جديدة + ترتيب + ترقيم';
END $$;

-- ── UPG-8: العدّادات — لكل مجلد وتصنيف، والسبام خارج الوارد ──────────────
DO $$
DECLARE
  v_r jsonb; v_work uuid; v_support uuid; v_cat jsonb;
BEGIN
  SELECT id INTO v_work FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'عمل';
  SELECT id INTO v_support FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'دعم فني';
  v_r := public.employee_mailbox_counts('sess-a-1');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-8: العدّادات فشلت: %', v_r; END IF;
  IF (v_r->>'unread')::integer <> 8 THEN RAISE EXCEPTION 'UPG-8: unread % والمتوقع 8', v_r->>'unread'; END IF;
  IF (v_r->>'inbox_total')::integer <> 10 THEN RAISE EXCEPTION 'UPG-8: inbox_total % والمتوقع 10', v_r->>'inbox_total'; END IF;
  IF (v_r->>'sent_total')::integer <> 2 THEN RAISE EXCEPTION 'UPG-8: sent_total % والمتوقع 2', v_r->>'sent_total'; END IF;
  IF (v_r->>'spam_total')::integer <> 2 OR (v_r->>'spam_unread')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-8: سبام %/% والمتوقع 2/1 (الثانية عُلِّمت مقروءة جماعيًا)', v_r->>'spam_total', v_r->>'spam_unread';
  END IF;
  IF (v_r->>'starred_total')::integer <> 2 OR (v_r->>'starred_unread')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-8: مميز %/% والمتوقع 2/1 (الثانية عُلِّمت مقروءة جماعيًا)', v_r->>'starred_total', v_r->>'starred_unread';
  END IF;
  IF (v_r->>'low_priority_total')::integer <> 1 OR (v_r->>'low_priority_unread')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-8: غير هام %/% والمتوقع 1/1', v_r->>'low_priority_total', v_r->>'low_priority_unread';
  END IF;
  IF (v_r->>'archive_total')::integer <> 0 OR (v_r->>'archive_unread')::integer <> 0 THEN
    RAISE EXCEPTION 'UPG-8: أرشيف %/% والمتوقع 0/0', v_r->>'archive_total', v_r->>'archive_unread';
  END IF;
  SELECT c INTO v_cat FROM jsonb_array_elements(v_r->'categories') c WHERE (c->>'id')::uuid = v_work;
  IF v_cat IS NULL OR (v_cat->>'total')::integer <> 6 OR (v_cat->>'unread')::integer <> 4 THEN
    RAISE EXCEPTION 'UPG-8: تصنيف عمل %/% والمتوقع 6/4: %', v_cat->>'total', v_cat->>'unread', v_cat;
  END IF;
  SELECT c INTO v_cat FROM jsonb_array_elements(v_r->'categories') c WHERE (c->>'id')::uuid = v_support;
  IF v_cat IS NULL OR (v_cat->>'total')::integer <> 2 OR (v_cat->>'unread')::integer <> 2 THEN
    RAISE EXCEPTION 'UPG-8: تصنيف دعم %/% والمتوقع 2/2: %', v_cat->>'total', v_cat->>'unread', v_cat;
  END IF;
  -- محمد: عدّاداته وحده، وبلا تصنيفات ظاهرة لأحمد
  v_r := public.employee_mailbox_counts('sess-m-1');
  IF (v_r->>'unread')::integer <> 2 OR (v_r->>'inbox_total')::integer <> 2
     OR (v_r->>'sent_total')::integer <> 1 OR (v_r->>'spam_total')::integer <> 0 THEN
    RAISE EXCEPTION 'UPG-8: عدّادات محمد لا تطابق: %', v_r;
  END IF;
  IF jsonb_array_length(v_r->'categories') <> 1 THEN
    RAISE EXCEPTION 'UPG-8: تصنيفات محمد % والمتوقع 1', jsonb_array_length(v_r->'categories');
  END IF;
  v_r := public.employee_mailbox_counts('sess-nope');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_session' THEN
    RAISE EXCEPTION 'UPG-8: عدّادات بجلسة غير صالحة لم ترد invalid_session: %', v_r;
  END IF;
  RAISE NOTICE 'PASS UPG-8: عدّادات — كل مجلد وتصنيف، والسبام مستثنًى من الوارد';
END $$;

-- ── UPG-9: الأرشيف — علم + استثناء من الوارد والعدّادات + استعادة ────────
DO $$
DECLARE
  v_r jsonb;
BEGIN
  -- أرشفة رسالة وارد غير مقروءة (m-in-4) ورسالة صادر: تختفيان من الوارد/الصادر
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000004-0004-4004-8004-000000000004',
    NULL, NULL, NULL, NULL, false, true);
  IF NOT (v_r->>'ok')::boolean OR NOT (v_r->'label'->>'is_archived')::boolean THEN
    RAISE EXCEPTION 'UPG-9: أرشفة رسالة فشلت: %', v_r;
  END IF;
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000007-0007-4007-8007-000000000007',
    NULL, NULL, NULL, NULL, false, true);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-9: أرشفة صادر فشلت: %', v_r; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox');
  IF (v_r->>'total')::integer <> 9 THEN RAISE EXCEPTION 'UPG-9: وارد بعد الأرشفة % والمتوقع 9', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'sent');
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-9: صادر بعد الأرشفة % والمتوقع 1', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'archive');
  IF (v_r->>'total')::integer <> 2 THEN RAISE EXCEPTION 'UPG-9: أرشيف % والمتوقع 2', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_counts('sess-a-1');
  IF (v_r->>'unread')::integer <> 7 THEN RAISE EXCEPTION 'UPG-9: unread بعد الأرشفة % والمتوقع 7', v_r->>'unread'; END IF;
  IF (v_r->>'inbox_total')::integer <> 9 THEN RAISE EXCEPTION 'UPG-9: inbox_total بعد الأرشفة % والمتوقع 9', v_r->>'inbox_total'; END IF;
  IF (v_r->>'archive_total')::integer <> 2 OR (v_r->>'archive_unread')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-9: أرشيف عدّادات %/% والمتوقع 2/1', v_r->>'archive_total', v_r->>'archive_unread';
  END IF;
  -- أرشفة جماعية: رسالة محمد تُتجاهَل
  v_r := public.employee_mailbox_bulk_label('sess-a-1',
    ARRAY['c0000011-0011-4011-8011-000000000011','c0000006-0006-4006-8006-000000000006']::uuid[], 'archive');
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'updated')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-9: أرشفة جماعية — updated % والمتوقع 1: %', v_r->>'updated', v_r;
  END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'archive');
  IF (v_r->>'total')::integer <> 3 THEN RAISE EXCEPTION 'UPG-9: أرشيف بعد الجماعي % والمتوقع 3', v_r->>'total'; END IF;
  -- أرشفة رسالة محمد عند أحمد مرفوضة (not_found)، واستعادة جماعية تعيد الكل
  v_r := public.employee_mailbox_set_label('sess-a-1', 'c0000006-0006-4006-8006-000000000006',
    NULL, NULL, NULL, NULL, false, true);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-9: أرشفة رسالة آخر لم ترد not_found: %', v_r;
  END IF;
  v_r := public.employee_mailbox_bulk_label('sess-a-1',
    ARRAY['c0000004-0004-4004-8004-000000000004','c0000007-0007-4007-8007-000000000007',
          'c0000011-0011-4011-8011-000000000011']::uuid[], 'unarchive');
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'updated')::integer <> 3 THEN
    RAISE EXCEPTION 'UPG-9: استعادة جماعية — updated % والمتوقع 3: %', v_r->>'updated', v_r;
  END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox');
  IF (v_r->>'total')::integer <> 10 THEN RAISE EXCEPTION 'UPG-9: وارد بعد الاستعادة % والمتوقع 10', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'archive');
  IF (v_r->>'total')::integer <> 0 THEN RAISE EXCEPTION 'UPG-9: أرشيف بعد الاستعادة % والمتوقع 0', v_r->>'total'; END IF;
  RAISE NOTICE 'PASS UPG-9: أرشيف — علم + استثناء من الوارد والصادر والعدّادات + استعادة جماعية';
END $$;

-- ── UPG-10: المحادثات — تطبيع + تجميع + رد جديد + فتح يعلّم كمقروء ───────
DO $$
DECLARE
  v_r jsonb; v_t jsonb;
BEGIN
  -- التطبيع: بادئات الرد/التحويل بأي حالة، وفراغات مضاعفة، وتصغير
  IF public.employee_mailbox_normalize_subject('Re:  مشكلة   فاتورة ') <> 'مشكلة فاتورة' THEN
    RAISE EXCEPTION 'UPG-10: تطبيع Re: فشل: %', public.employee_mailbox_normalize_subject('Re:  مشكلة   فاتورة ');
  END IF;
  IF public.employee_mailbox_normalize_subject('رد: مشكلة فاتورة') <> 'مشكلة فاتورة' THEN
    RAISE EXCEPTION 'UPG-10: تطبيع رد: فشل';
  END IF;
  IF public.employee_mailbox_normalize_subject('RE: FW: رد: إعادة توجيه: سؤال') <> 'سؤال' THEN
    RAISE EXCEPTION 'UPG-10: تطبيع بادئات متكررة فشل: %', public.employee_mailbox_normalize_subject('RE: FW: رد: إعادة توجيه: سؤال');
  END IF;
  IF public.employee_mailbox_normalize_subject(NULL) <> '' OR public.employee_mailbox_normalize_subject('   ') <> '' THEN
    RAISE EXCEPTION 'UPG-10: تطبيع فارغ لم يرد سلسلة فارغة';
  END IF;
  IF public.employee_mailbox_normalize_subject('مشكلة فاتورة') <> 'مشكلة فاتورة' THEN
    RAISE EXCEPTION 'UPG-10: تطبيع بلا بادئة غيّر الموضوع';
  END IF;
  -- فتح محادثة الفاتورة: رسالتان زمنيًا (الصادر 08:00 ثم الوارد 10:00)
  v_r := public.employee_mailbox_get_thread('sess-a-1', 'c0000001-0001-4001-8001-000000000001');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-10: فتح المحادثة فشل: %', v_r; END IF;
  IF jsonb_array_length(v_r->'messages') <> 2 THEN
    RAISE EXCEPTION 'UPG-10: محادثة الفاتورة % رسائل والمتوقع 2', jsonb_array_length(v_r->'messages');
  END IF;
  IF v_r->'messages'->0->>'id' <> 'c0000007-0007-4007-8007-000000000007'
     OR v_r->'messages'->1->>'id' <> 'c0000001-0001-4001-8001-000000000001' THEN
    RAISE EXCEPTION 'UPG-10: ترتيب المحادثة ليس زمنيًا';
  END IF;
  IF v_r->>'other_party' <> 'client@x.test' THEN
    RAISE EXCEPTION 'UPG-10: الطرف الآخر % والمتوقع client@x.test', v_r->>'other_party';
  END IF;
  -- الفتح علّم الوارد كمقروء: علامة الرد الجديد اختفت
  IF (SELECT is_read FROM public.mailbox_emails WHERE id = 'c0000001-0001-4001-8001-000000000001') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'UPG-10: فتح المحادثة لم يعلّم واردها كمقروء';
  END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 30, 0, true);
  IF (v_r->>'total')::integer <> 0 THEN
    RAISE EXCEPTION 'UPG-10: فلتر الردود الجديدة ما زال يعيد % بعد القراءة', v_r->>'total';
  END IF;
  -- محادثة محمد عند أحمد غير موجودة
  v_r := public.employee_mailbox_get_thread('sess-a-1', 'c0000006-0006-4006-8006-000000000006');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-10: محادثة رسالة آخر لم ترد not_found: %', v_r;
  END IF;
  -- موضوع فارغ: رسالتان من المرسل نفسه تقفان وحدها (محادثتان لا واحدة)
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000041-0041-4041-8041-000000000041','inbound','quiet@z.test','ahmed@mad3oom.com',NULL,'بلا موضوع 1','received',false,'2026-12-06 18:00:00+00'),
    ('c0000042-0042-4042-8042-000000000042','inbound','quiet@z.test','ahmed@mad3oom.com','','بلا موضوع 2','received',false,'2026-12-06 18:30:00+00');
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, 'بلا موضوع');
  IF (v_r->>'total')::integer <> 2 THEN
    RAISE EXCEPTION 'UPG-10: موضوع فارغ — total % والمتوقع 2 (بلا تجميع)', v_r->>'total';
  END IF;
  IF (v_r->'threads'->0->>'count')::integer <> 1 OR (v_r->'threads'->1->>'count')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-10: رسالتا الموضوع الفارغ تجمّعتا';
  END IF;
  -- تغيّر الموضوع وسط المحادثة: محادثة جديدة (مقبول وموثَّق)
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000043-0043-4043-8043-000000000043','inbound','client@x.test','ahmed@mad3oom.com','مشكلة فاتورة - تحديث','تغيّر الموضوع','received',false,'2026-12-06 19:00:00+00');
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, 'فاتورة');
  IF (v_r->>'total')::integer <> 2 THEN
    RAISE EXCEPTION 'UPG-10: بحث فاتورة بعد تغيّر الموضوع — total % والمتوقع 2', v_r->>'total';
  END IF;
  -- رد جديد يعود: وارد جديد في محادثة الفاتورة بعد قراءتها
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000044-0044-4044-8044-000000000044','inbound','client@x.test','ahmed@mad3oom.com','Re: مشكلة فاتورة','رد جديد بعد القراءة','received',false,'2026-12-06 20:00:00+00');
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 30, 0, true);
  IF (v_r->>'total')::integer <> 1 THEN
    RAISE EXCEPTION 'UPG-10: رد جديد بعد القراءة — total % والمتوقع 1', v_r->>'total';
  END IF;
  v_r := public.employee_mailbox_get_thread('sess-a-1', 'c0000044-0044-4044-8044-000000000044');
  IF jsonb_array_length(v_r->'messages') <> 3 THEN
    RAISE EXCEPTION 'UPG-10: محادثة الفاتورة بعد الرد الجديد % والمتوقع 3', jsonb_array_length(v_r->'messages');
  END IF;
  RAISE NOTICE 'PASS UPG-10: محادثات — تطبيع + تجميع + موضوع فارغ بلا تجميع + تغيّر الموضوع محادثة جديدة + رد جديد يختفي بالفتح ويعود برد لاحق';
END $$;

-- ── UPG-11: المسودات — حفظ/قراءة/حذف/قائمة بنطاق الصندوق ─────────────────
DO $$
DECLARE
  v_r jsonb;
BEGIN
  -- حفظ ثم قراءة ثم تحديث (upsert) ثم قائمة
  v_r := public.employee_mailbox_save_draft('sess-a-1', 'new', 'client@x.test', 'موضوع', 'نص أول');
  IF NOT (v_r->>'ok')::boolean OR v_r->'draft'->>'body' <> 'نص أول' THEN
    RAISE EXCEPTION 'UPG-11: حفظ مسودة فشل: %', v_r;
  END IF;
  v_r := public.employee_mailbox_save_draft('sess-a-1', 'new', 'client@x.test', 'موضوع', 'نص محدَّث');
  IF NOT (v_r->>'ok')::boolean OR v_r->'draft'->>'body' <> 'نص محدَّث' THEN
    RAISE EXCEPTION 'UPG-11: تحديث المسودة فشل: %', v_r;
  END IF;
  v_r := public.employee_mailbox_get_draft('sess-a-1', 'new');
  IF NOT (v_r->>'ok')::boolean OR v_r->'draft'->>'to_email' <> 'client@x.test' THEN
    RAISE EXCEPTION 'UPG-11: قراءة المسودة فشلت: %', v_r;
  END IF;
  -- مسودة رد على رسالة مملوكة، ومسودة رد على رسالة محمد مرفوضة
  v_r := public.employee_mailbox_save_draft('sess-a-1', 'reply:c0000001-0001-4001-8001-000000000001', 'client@x.test', 'رد: مشكلة فاتورة', 'ردي');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-11: مسودة رد فشلت: %', v_r; END IF;
  v_r := public.employee_mailbox_save_draft('sess-a-1', 'reply:c0000006-0006-4006-8006-000000000006', 'client@x.test', 'x', 'y');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_draft_key' THEN
    RAISE EXCEPTION 'UPG-11: مسودة رد على رسالة آخر لم ترد invalid_draft_key: %', v_r;
  END IF;
  v_r := public.employee_mailbox_save_draft('sess-a-1', 'random-key', 'a@b.test', 'x', 'y');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_draft_key' THEN
    RAISE EXCEPTION 'UPG-11: مفتاح مسودة عشوائي لم يرد invalid_draft_key: %', v_r;
  END IF;
  -- عزل: محمد لا يرى مسودات أحمد ولا يحذفها
  v_r := public.employee_mailbox_get_draft('sess-m-1', 'new');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-11: محمد قرأ مسودة أحمد: %', v_r;
  END IF;
  v_r := public.employee_mailbox_list_drafts('sess-m-1');
  IF jsonb_array_length(v_r->'drafts') <> 0 THEN
    RAISE EXCEPTION 'UPG-11: قائمة مسودات محمد تحوي مسودات أحمد';
  END IF;
  v_r := public.employee_mailbox_list_drafts('sess-a-1');
  IF jsonb_array_length(v_r->'drafts') <> 2 THEN
    RAISE EXCEPTION 'UPG-11: قائمة مسودات أحمد % والمتوقع 2', jsonb_array_length(v_r->'drafts');
  END IF;
  v_r := public.employee_mailbox_delete_draft('sess-m-1', 'new');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-11: محمد حذف مسودة أحمد: %', v_r;
  END IF;
  v_r := public.employee_mailbox_delete_draft('sess-a-1', 'new');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-11: حذف المسودة فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_get_draft('sess-a-1', 'new');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN
    RAISE EXCEPTION 'UPG-11: مسودة محذوفة ما زالت تُقرأ: %', v_r;
  END IF;
  v_r := public.employee_mailbox_save_draft('sess-nope', 'new', 'a@b.test', 'x', 'y');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_session' THEN
    RAISE EXCEPTION 'UPG-11: مسودة بجلسة غير صالحة لم ترد invalid_session: %', v_r;
  END IF;
  RAISE NOTICE 'PASS UPG-11: مسودات — حفظ/تحديث/قراءة/حذف/قائمة بنطاق الصندوق، ومفتاح رد غير مملوك مرفوض';
END $$;

-- ── UPG-12: إعادة تطبيق الترحيل آمنة والمشغّل والبيانات باقية ────────────
-- ── UPG-9: إعادة تطبيق الترحيل آمنة والمشغّل والبيانات باقية ─────────────
\i migrations/20261207030000_employee_mailbox_upgrade.sql
DO $$
DECLARE
  v_n integer; v_cat uuid;
BEGIN
  SELECT count(*) INTO v_n FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001';
  IF v_n <> 2 THEN RAISE EXCEPTION 'UPG-12: التصنيفات % بعد إعادة التطبيق والمتوقع 2', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_rules WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001';
  IF v_n <> 3 THEN RAISE EXCEPTION 'UPG-12: القواعد % بعد إعادة التطبيق والمتوقع 3', v_n; END IF;
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000091-0091-4091-8091-000000000091','inbound','client@x.test','ahmed@mad3oom.com','بعد إعادة التطبيق','نص','received',false,'2026-12-06 18:00:00+00');
  SELECT category_id INTO v_cat FROM public.employee_mailbox_labels
   WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000091-0091-4091-8091-000000000091';
  IF v_cat IS NULL THEN RAISE EXCEPTION 'UPG-12: المشغّل توقف بعد إعادة التطبيق'; END IF;
  IF NOT (public.employee_mailbox_validate_session('sess-a-1')->>'valid')::boolean THEN
    RAISE EXCEPTION 'UPG-12: جلسة قائمة فُقدت بعد إعادة التطبيق';
  END IF;
  RAISE NOTICE 'PASS UPG-12: إعادة تطبيق الترحيل آمنة — المشغّل والبيانات والجلسات باقية';
END $$;


-- ── UPG-13: القوالب — CRUD + حد 20 + عزل ─────────────────────────────────
DO $$
DECLARE
  v_r jsonb; v_t uuid; i integer; v_n integer;
BEGIN
  v_r := public.employee_mailbox_create_template('sess-a-1', 'شكر', 'شكرًا لتواصلك {{name}}');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-13: إنشاء قالب فشل: %', v_r; END IF;
  v_t := (v_r->'template'->>'id')::uuid;
  v_r := public.employee_mailbox_create_template('sess-a-1', 'شكر', 'مكرر');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'already_exists' THEN RAISE EXCEPTION 'UPG-13: عنوان مكرر لم يُرفض: %', v_r; END IF;
  v_r := public.employee_mailbox_update_template('sess-m-1', v_t, 'x', 'y');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN RAISE EXCEPTION 'UPG-13: تعديل قالب صندوق آخر لم يُرفض: %', v_r; END IF;
  v_r := public.employee_mailbox_update_template('sess-a-1', v_t, 'شكر محدّث', 'أهلًا {{name}}');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-13: تحديث قالب فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_list_templates('sess-m-1');
  IF jsonb_array_length(v_r->'templates') <> 0 THEN RAISE EXCEPTION 'UPG-13: قالب أحمد ظاهر لمحمد'; END IF;
  FOR i IN 2..20 LOOP
    v_r := public.employee_mailbox_create_template('sess-a-1', 'قالب ' || i, 'نص ' || i);
    IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-13: قالب % فشل: %', i, v_r; END IF;
  END LOOP;
  v_r := public.employee_mailbox_create_template('sess-a-1', 'قالب 21', 'زائد');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'template_limit' THEN RAISE EXCEPTION 'UPG-13: حد 20 لم يُفرَض: %', v_r; END IF;
  v_r := public.employee_mailbox_delete_template('sess-a-1', v_t);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-13: حذف قالب فشل: %', v_r; END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_templates WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001';
  IF v_n <> 19 THEN RAISE EXCEPTION 'UPG-13: القوالب % بعد الحذف والمتوقع 19', v_n; END IF;
  RAISE NOTICE 'PASS UPG-13: قوالب — CRUD + فرادة العنوان + حد 20 + عزل الصناديق';
END $$;

-- ── UPG-14: الإعدادات — توقيع ومتابعة وعرض وتنبيهات ───────────────────
DO $$
DECLARE
  v_r jsonb;
BEGIN
  v_r := public.employee_mailbox_get_settings('sess-a-1');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-14: قراءة إعدادات فشلت: %', v_r; END IF;
  IF (v_r->'settings'->>'follow_up_days')::integer <> 3 THEN RAISE EXCEPTION 'UPG-14: المتابعة الافتراضية ليست 3'; END IF;
  IF v_r->'settings'->>'theme' <> 'light' THEN RAISE EXCEPTION 'UPG-14: السمة الافتراضية ليست light'; END IF;
  IF v_r->'settings'->>'language' <> 'ar' THEN RAISE EXCEPTION 'UPG-14: اللغة الافتراضية ليست ar'; END IF;
  v_r := public.employee_mailbox_set_settings('sess-a-1', p_signature := 'مع أطيب التحيات، أحمد', p_follow_up_days := 5, p_theme := 'dark', p_font_size := 'large');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-14: حفظ إعدادات فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_get_settings('sess-a-1');
  IF v_r->'settings'->>'signature' <> 'مع أطيب التحيات، أحمد' THEN RAISE EXCEPTION 'UPG-14: التوقيع لم يُحفَظ'; END IF;
  IF (v_r->'settings'->>'follow_up_days')::integer <> 5 THEN RAISE EXCEPTION 'UPG-14: المتابعة لم تُحفَظ'; END IF;
  v_r := public.employee_mailbox_set_settings('sess-a-1', p_follow_up_days := 0);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_follow_up_days' THEN RAISE EXCEPTION 'UPG-14: متابعة 0 لم تُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_set_settings('sess-a-1', p_theme := 'pink');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_theme' THEN RAISE EXCEPTION 'UPG-14: سمة خاطئة لم تُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_set_settings('sess-m-1', p_signature := 'محمد');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-14: إعدادات محمد فشلت: %', v_r; END IF;
  v_r := public.employee_mailbox_get_settings('sess-a-1');
  IF v_r->'settings'->>'signature' <> 'مع أطيب التحيات، أحمد' THEN RAISE EXCEPTION 'UPG-14: إعدادات محمد لوّثت أحمد'; END IF;
  -- إعادة الحالة الافتراضية للكتل اللاحقة.
  PERFORM public.employee_mailbox_set_settings('sess-a-1', p_signature := NULL, p_follow_up_days := 3, p_theme := 'light', p_font_size := 'medium');
  RAISE NOTICE 'PASS UPG-14: إعدادات — افتراضيات + حفظ + تحقق + عزل';
END $$;

-- ── UPG-15: الجدولة — حالات pending/cancelled + عزل ─────────────────────
DO $$
DECLARE
  v_r jsonb; v_s uuid; v_n integer;
BEGIN
  v_r := public.employee_mailbox_schedule_send('sess-a-1', 'sched@x.test', NULL, NULL, 'لاحقًا', '<p>نص</p>', 'نص', now() + interval '1 hour');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-15: جدولة فشلت: %', v_r; END IF;
  v_s := (v_r->'scheduled'->>'id')::uuid;
  IF (v_r->'scheduled'->>'status') <> 'pending' THEN RAISE EXCEPTION 'UPG-15: الحالة ليست pending'; END IF;
  v_r := public.employee_mailbox_schedule_send('sess-a-1', 'sched@x.test', NULL, NULL, 'ماضٍ', 'نص', 'نص', now() - interval '1 hour');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_send_at' THEN RAISE EXCEPTION 'UPG-15: موعد ماضٍ لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_schedule_send('sess-a-1', 'not-an-email', NULL, NULL, 'x', 'نص', 'نص', now() + interval '1 hour');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_to_email' THEN RAISE EXCEPTION 'UPG-15: بريد خاطئ لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_list_scheduled('sess-m-1');
  IF jsonb_array_length(v_r->'scheduled') <> 0 THEN RAISE EXCEPTION 'UPG-15: جدولة أحمد ظاهرة لمحمد'; END IF;
  v_r := public.employee_mailbox_cancel_scheduled('sess-m-1', v_s);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN RAISE EXCEPTION 'UPG-15: إلغاء جدولة صندوق آخر لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_cancel_scheduled('sess-a-1', v_s);
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'status') <> 'cancelled' THEN RAISE EXCEPTION 'UPG-15: إلغاء فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_cancel_scheduled('sess-a-1', v_s);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_pending' THEN RAISE EXCEPTION 'UPG-15: إلغاء مكرر لم يُرفَض: %', v_r; END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_scheduled WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND status = 'pending';
  IF v_n <> 0 THEN RAISE EXCEPTION 'UPG-15: جدولة معلّقة باقية %', v_n; END IF;
  RAISE NOTICE 'PASS UPG-15: جدولة — إنشاء + تحقق + إلغاء + عزل (الإرسال نفسه للموزّع)';
END $$;

-- ── UPG-16: الغفوة + يحتاج رد ────────────────────────────────────────────
DO $$
DECLARE
  v_r jsonb; v_inbox integer; v_snoozed integer;
BEGIN
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  v_inbox := (v_r->>'total')::integer;
  v_r := public.employee_mailbox_set_label('sess-a-1'::text, 'c0000003-0003-4003-8003-000000000003'::uuid, p_snoozed_until := now() + interval '2 hours');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-16: غفوة فشلت: %', v_r; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  IF (v_r->>'total')::integer <> v_inbox - 1 THEN RAISE EXCEPTION 'UPG-16: المغفى لم يغادر الوارد'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'snoozed', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-16: مجلد الغفوة % والمتوقع 1', v_r->>'total'; END IF;
  -- موعد ماضٍ = مستحق فيعود للوارد.
  PERFORM public.employee_mailbox_set_label('sess-a-1'::text, 'c0000003-0003-4003-8003-000000000003'::uuid, p_snoozed_until := now() - interval '1 hour');
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  IF (v_r->>'total')::integer <> v_inbox THEN RAISE EXCEPTION 'UPG-16: المستحق لم يعد للوارد'; END IF;
  PERFORM public.employee_mailbox_set_label('sess-a-1'::text, 'c0000003-0003-4003-8003-000000000003'::uuid, p_clear_snooze := true);
  v_r := public.employee_mailbox_set_label('sess-a-1'::text, 'c0000001-0001-4001-8001-000000000001'::uuid, p_needs_reply := true);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-16: علم يحتاج رد فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'needs_reply', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-16: مجلد يحتاج رد % والمتوقع 1', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_clear_needs_reply('sess-a-1', 'مشكلة فاتورة', 'client@x.test');
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'cleared')::integer <> 1 THEN RAISE EXCEPTION 'UPG-16: مسح يحتاج رد فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'needs_reply', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  IF (v_r->>'total')::integer <> 0 THEN RAISE EXCEPTION 'UPG-16: يحتاج رد لم يُمسَح'; END IF;
  RAISE NOTICE 'PASS UPG-16: غفوة — استثناء من الوارد وعودة عند الاستحقاق + يحتاج رد ومسحه عند الرد';
END $$;

-- ── UPG-17: السلة + التثبيت + الملاحظة ───────────────────────────────────
DO $$
DECLARE
  v_r jsonb; v_n integer; v_first uuid;
BEGIN
  -- ملاحظة خاصة: يراها أحمد وحده.
  v_r := public.employee_mailbox_set_label('sess-a-1'::text, 'c0000002-0002-4002-8002-000000000002'::uuid, p_internal_note := 'عميل مهم — تابع غدًا');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-17: ملاحظة فشلت: %', v_r; END IF;
  v_r := public.employee_mailbox_get_thread('sess-a-1', 'c0000002-0002-4002-8002-000000000002');
  IF (v_r->'messages'->0->>'internal_note') <> 'عميل مهم — تابع غدًا' THEN RAISE EXCEPTION 'UPG-17: الملاحظة لم تظهر في المحادثة'; END IF;
  v_r := public.employee_mailbox_get_thread('sess-m-1', 'c0000002-0002-4002-8002-000000000002');
  IF (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-17: محمد فتح محادثة أحمد'; END IF;
  -- تثبيت: يصعد أول الوارد رغم قدمه.
  v_r := public.employee_mailbox_set_label('sess-a-1'::text, 'c0000002-0002-4002-8002-000000000002'::uuid, p_is_pinned := true);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-17: تثبيت فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 1, 0, false, false);
  v_first := ((v_r->'threads'->0->'latest'->>'id'))::uuid;
  IF v_first <> 'c0000002-0002-4002-8002-000000000002' THEN RAISE EXCEPTION 'UPG-17: المثبّت ليس أول الوارد: %', v_first; END IF;
  PERFORM public.employee_mailbox_set_label('sess-a-1'::text, 'c0000002-0002-4002-8002-000000000002'::uuid, p_is_pinned := false);
  -- سلة: نقل واستعادة وحذف نهائي لصف التسميات وحده.
  v_r := public.employee_mailbox_set_label('sess-a-1'::text, 'c0000004-0004-4004-8004-000000000004'::uuid, p_is_trashed := true);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-17: نقل للسلة فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'trash', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  IF (v_r->>'total')::integer <> 1 THEN RAISE EXCEPTION 'UPG-17: السلة % والمتوقع 1', v_r->>'total'; END IF;
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'inbox', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'threads') t WHERE (t->'latest'->>'id') = 'c0000004-0004-4004-8004-000000000004') THEN
    RAISE EXCEPTION 'UPG-17: المهمل ما زال في الوارد';
  END IF;
  PERFORM public.employee_mailbox_set_label('sess-a-1'::text, 'c0000004-0004-4004-8004-000000000004'::uuid, p_is_trashed := false);
  v_r := public.employee_mailbox_list_emails('sess-a-1', 'trash', NULL, NULL, false, false, false, NULL, NULL, NULL, 'newest', 100, 0, false, false);
  IF (v_r->>'total')::integer <> 0 THEN RAISE EXCEPTION 'UPG-17: الاستعادة من السلة فشلت'; END IF;
  PERFORM public.employee_mailbox_set_label('sess-a-1'::text, 'c0000004-0004-4004-8004-000000000004'::uuid, p_is_trashed := true);
  v_r := public.employee_mailbox_bulk_label('sess-a-1', ARRAY['c0000004-0004-4004-8004-000000000004'::uuid], 'delete_forever', NULL);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-17: حذف نهائي فشل: %', v_r; END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000004-0004-4004-8004-000000000004';
  IF v_n <> 0 THEN RAISE EXCEPTION 'UPG-17: صف التسميات باقٍ بعد الحذف النهائي'; END IF;
  SELECT count(*) INTO v_n FROM public.mailbox_emails WHERE id = 'c0000004-0004-4004-8004-000000000004';
  IF v_n <> 1 THEN RAISE EXCEPTION 'UPG-17: الصف المشترك في mailbox_emails حُذف — ممنوع'; END IF;
  RAISE NOTICE 'PASS UPG-17: سلة — نقل/استعادة/حذف نهائي لصف التسميات وحده + تثبيت أولًا + ملاحظة خاصة';
END $$;

-- ── UPG-18: متابعة + إحصاءات (القاهرة) ───────────────────────────────────
DO $$
DECLARE
  v_r jsonb; v_before jsonb; v_after jsonb; v_n integer;
BEGIN
  -- زوج مردود عليه: وارد قبل 90 دقيقة وصادر بعده بـ60 دقيقة (متوسط 60).
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000061-0061-4061-8061-000000000061','inbound','avg@x.test','ahmed@mad3oom.com','سؤال متوسط','نص','received',true, now() - interval '90 minutes'),
    ('c0000062-0062-4062-8062-000000000062','outbound','ahmed@mad3oom.com','avg@x.test','Re: سؤال متوسط','نص','sent',true, now() - interval '30 minutes');
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000050-0050-4050-8050-000000000050','outbound','ahmed@mad3oom.com','followup@x.test','عرض متابعة','ننتظر ردك','sent',true, now() - interval '5 days'),
    ('c0000051-0051-4051-8051-000000000051','outbound','ahmed@mad3oom.com','recent@x.test','عرض حديث','أهلًا','sent',true, now() - interval '1 day');
  v_r := public.employee_mailbox_get_follow_ups('sess-a-1');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-18: متابعة فشلت: %', v_r; END IF;
  IF jsonb_array_length(v_r->'follow_ups') <> 1 THEN RAISE EXCEPTION 'UPG-18: مرشحو المتابعة % والمتوقع 1', jsonb_array_length(v_r->'follow_ups'); END IF;
  IF (v_r->'follow_ups'->0->>'other_party') <> 'followup@x.test' THEN RAISE EXCEPTION 'UPG-18: مرشح المتابعة خطأ: %', v_r->'follow_ups'->0; END IF;
  IF (v_r->'follow_ups'->0->>'days_waiting')::integer <> 5 THEN RAISE EXCEPTION 'UPG-18: أيام الانتظار % والمتوقع 5', v_r->'follow_ups'->0->>'days_waiting'; END IF;
  PERFORM public.employee_mailbox_set_settings('sess-a-1', p_follow_up_days := 10);
  v_r := public.employee_mailbox_get_follow_ups('sess-a-1');
  IF jsonb_array_length(v_r->'follow_ups') <> 0 THEN RAISE EXCEPTION 'UPG-18: حد 10 أيام لم يخفِ المرشح'; END IF;
  PERFORM public.employee_mailbox_set_settings('sess-a-1', p_follow_up_days := 3);
  -- إحصاءات اليوم: فرق قبل/بعد إدراج وارد وصادر الآن.
  v_r := public.employee_mailbox_counts('sess-a-1');
  v_before := v_r;
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000052-0052-4052-8052-000000000052','inbound','stats@x.test','ahmed@mad3oom.com','إحصاء اليوم','نص','received',false, now()),
    ('c0000053-0053-4053-8053-000000000053','outbound','ahmed@mad3oom.com','stats@x.test','رد إحصاء','نص','sent',true, now());
  v_r := public.employee_mailbox_counts('sess-a-1');
  v_after := v_r;
  IF (v_after->>'received_today')::integer <> (v_before->>'received_today')::integer + 1 THEN RAISE EXCEPTION 'UPG-18: استلام اليوم % بعد %', v_after->>'received_today', v_before->>'received_today'; END IF;
  IF (v_after->>'replied_today')::integer <> (v_before->>'replied_today')::integer + 1 THEN RAISE EXCEPTION 'UPG-18: ردود اليوم % بعد %', v_after->>'replied_today', v_before->>'replied_today'; END IF;
  IF (v_after->>'avg_reply_minutes')::numeric <> 60 THEN RAISE EXCEPTION 'UPG-18: متوسط زمن الرد % والمتوقع 60', v_after->>'avg_reply_minutes'; END IF;
  RAISE NOTICE 'PASS UPG-18: متابعة — مرشح 5 أيام وحده + حد N يخفيه + إحصاءات اليوم (القاهرة) + متوسط رد 60 دقيقة';
END $$;

-- ── UPG-19: حظر + مميزون + قواعد متقدمة ──────────────────────────────────
DO $$
DECLARE
  v_r jsonb; v_cat uuid; v_lab record;
BEGIN
  SELECT id INTO v_cat FROM public.employee_mailbox_categories WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND name = 'عمل';
  -- الحظر أولًا: يتغلّب على قاعدة مرسل client@x.test → عمل.
  v_r := public.employee_mailbox_add_blocklist('sess-a-1', 'CLIENT@X.TEST');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-19: حظر فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_add_blocklist('sess-a-1', 'client@x.test');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'already_exists' THEN RAISE EXCEPTION 'UPG-19: حظر مكرر لم يُرفَض: %', v_r; END IF;
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000054-0054-4054-8054-000000000054','inbound','client@x.test','ahmed@mad3oom.com','عرض محظور','نص','received',false, now());
  SELECT * INTO v_lab FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000054-0054-4054-8054-000000000054';
  IF v_lab IS NULL OR NOT v_lab.is_spam OR v_lab.category_id IS NOT NULL THEN RAISE EXCEPTION 'UPG-19: الحظر لم يتغلّب على القاعدة (سبام % تصنيف %)', v_lab.is_spam, v_lab.category_id; END IF;
  -- عزل الحظر: محمد لا يتأثر.
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000055-0055-4055-8055-000000000055','inbound','client@x.test','mohamed@mad3oom.com','لمحمد','نص','received',false, now());
  SELECT * INTO v_lab FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000002-0002-4002-8002-000000000002' AND message_id = 'c0000055-0055-4055-8055-000000000055';
  IF v_lab IS NOT NULL AND v_lab.is_spam THEN RAISE EXCEPTION 'UPG-19: حظر أحمد سبّب سبامًا لمحمد'; END IF;
  PERFORM public.employee_mailbox_remove_blocklist('sess-a-1', (SELECT id FROM public.employee_mailbox_blocklist WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND sender = 'client@x.test'));
  -- مميزون: نجمة عند الوصول.
  v_r := public.employee_mailbox_add_vip_sender('sess-a-1', 'boss@company.test');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-19: VIP فشل: %', v_r; END IF;
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000056-0056-4056-8056-000000000056','inbound','boss@company.test','ahmed@mad3oom.com','تقرير VIP','نص','received',false, now());
  SELECT * INTO v_lab FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000056-0056-4056-8056-000000000056';
  IF v_lab IS NULL OR NOT v_lab.is_starred THEN RAISE EXCEPTION 'UPG-19: VIP لم يُنجَّم'; END IF;
  -- قاعدة متقدمة: موضوع يحوي «فاتورة» ومرفق موجود → عمل + نجمة.
  v_r := public.employee_mailbox_create_rule('sess-a-1', NULL, NULL, NULL,
    '[{"field":"subject","op":"contains","value":"فاتورة"},{"field":"has_attachment","op":"equals","value":"true"}]'::jsonb,
    jsonb_build_object('category_id', v_cat, 'mark_important', true));
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-19: قاعدة متقدمة فشلت: %', v_r; END IF;
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, attachments, created_at) VALUES
    ('c0000057-0057-4057-8057-000000000057','inbound','adv@z.test','ahmed@mad3oom.com','فاتورة جديدة','نص','received',false,'[{"id":"a1","filename":"f.pdf"}]', now()),
    ('c0000058-0058-4058-8058-000000000058','inbound','adv@z.test','ahmed@mad3oom.com','فاتورة بلا مرفق','نص','received',false,'[]', now());
  SELECT * INTO v_lab FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000057-0057-4057-8057-000000000057';
  IF v_lab IS NULL OR v_lab.category_id <> v_cat OR NOT v_lab.is_starred THEN RAISE EXCEPTION 'UPG-19: القاعدة المتقدمة لم تُطبَّق (تصنيف % نجمة %)', v_lab.category_id, v_lab.is_starred; END IF;
  SELECT * INTO v_lab FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000058-0058-4058-8058-000000000058';
  IF v_lab IS NOT NULL AND (v_lab.category_id IS NOT NULL OR v_lab.is_starred) THEN RAISE EXCEPTION 'UPG-19: قاعدة AND طُبّقت رغم شرط ناقص'; END IF;
  -- قاعدة متقدمة خاطئة تُرفَض.
  v_r := public.employee_mailbox_create_rule('sess-a-1', NULL, NULL, NULL,
    '[{"field":"bogus","op":"contains","value":"x"}]'::jsonb, '{}'::jsonb);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_condition' THEN RAISE EXCEPTION 'UPG-19: شرط خاطئ لم يُرفَض: %', v_r; END IF;
  RAISE NOTICE 'PASS UPG-19: حظر يتغلّب على القواعد + عزله + VIP نجمة + قواعد متقدمة AND + رفض الشرط الخاطئ';
END $$;

-- ── UPG-20: تحويل لتذكرة — ربط + تكرار + مالك ───────────────────────────
DO $$
DECLARE
  v_r jsonb; v_tid uuid; v_n integer;
BEGIN
  v_r := public.employee_mailbox_convert_to_ticket('sess-a-1', 'c0000001-0001-4001-8001-000000000001');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-20: تحويل فشل: %', v_r; END IF;
  v_tid := (v_r->>'ticket_id')::uuid;
  SELECT count(*) INTO v_n FROM public.tickets WHERE id = v_tid AND scope = 'mad3oom_support'
    AND source = 'employee_mailbox' AND source_ref = 'c0000001-0001-4001-8001-000000000001'
    AND contact_info = 'client@x.test' AND user_id = 'b0000001-0001-4001-8001-000000000001'
    AND title = 'مشكلة فاتورة';
  IF v_n <> 1 THEN RAISE EXCEPTION 'UPG-20: صف التذكرة ببياناته خطأ'; END IF;
  v_r := public.employee_mailbox_convert_to_ticket('sess-a-1', 'c0000001-0001-4001-8001-000000000001');
  IF NOT (v_r->>'ok')::boolean OR NOT (v_r->>'already')::boolean OR (v_r->>'ticket_id')::uuid <> v_tid THEN
    RAISE EXCEPTION 'UPG-20: التحويل المكرر لم يعِد التذكرة نفسها: %', v_r;
  END IF;
  SELECT count(*) INTO v_n FROM public.tickets WHERE source_ref = 'c0000001-0001-4001-8001-000000000001';
  IF v_n <> 1 THEN RAISE EXCEPTION 'UPG-20: تحويل مكرر أنشأ تذكرة ثانية'; END IF;
  -- محمد بلا created_by → لا مالك للتذكرة.
  v_r := public.employee_mailbox_convert_to_ticket('sess-m-1', 'c0000006-0006-4006-8006-000000000006');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'no_ticket_owner' THEN RAISE EXCEPTION 'UPG-20: تحويل بلا مالك لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_convert_to_ticket('sess-a-1', 'c0000999-0999-4099-8099-000000000099');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN RAISE EXCEPTION 'UPG-20: رسالة غائبة لم تُرفَض: %', v_r; END IF;
  RAISE NOTICE 'PASS UPG-20: تحويل لتذكرة — مالكها created_by + scope mad3oom_support + تكرار يعيد نفسها + بلا مالك مرفوض';
END $$;

-- ── UPG-21: تصيّد + بحث محفوظ ────────────────────────────────────────────
DO $$
DECLARE
  v_r jsonb; v_s uuid; v_lab record; v_n integer;
BEGIN
  v_r := public.employee_mailbox_report_phishing('sess-a-1', 'c0000005-0005-4005-8005-000000000005');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-21: بلاغ تصيّد فشل: %', v_r; END IF;
  SELECT * INTO v_lab FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000005-0005-4005-8005-000000000005';
  IF v_lab IS NULL OR NOT v_lab.is_phishing_reported OR NOT v_lab.is_spam THEN RAISE EXCEPTION 'UPG-21: البلاغ لم يعلّم سبامًا وتصيّدًا'; END IF;
  v_r := public.employee_mailbox_report_phishing('sess-a-1', 'c0000005-0005-4005-8005-000000000005');
  IF NOT (v_r->>'ok')::boolean OR NOT (v_r->>'already')::boolean THEN RAISE EXCEPTION 'UPG-21: بلاغ مكرر لم يعِد already: %', v_r; END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_phishing_reports WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000005-0005-4005-8005-000000000005';
  IF v_n <> 1 THEN RAISE EXCEPTION 'UPG-21: بلاغ مكرر أنشأ صفًا ثانيًا'; END IF;
  v_r := public.employee_mailbox_report_phishing('sess-m-1', 'c0000005-0005-4005-8005-000000000005');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN RAISE EXCEPTION 'UPG-21: بلاغ محمد على رسالة أحمد لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_create_saved_search('sess-a-1', 'فواتير', '{"q":"فاتورة","folder":"inbox"}'::jsonb);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-21: بحث محفوظ فشل: %', v_r; END IF;
  v_s := (v_r->'saved_search'->>'id')::uuid;
  v_r := public.employee_mailbox_create_saved_search('sess-a-1', 'فواتير', '{"q":"x"}'::jsonb);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'already_exists' THEN RAISE EXCEPTION 'UPG-21: بحث مكرر لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_list_saved_searches('sess-m-1');
  IF jsonb_array_length(v_r->'saved_searches') <> 0 THEN RAISE EXCEPTION 'UPG-21: بحث أحمد ظاهر لمحمد'; END IF;
  v_r := public.employee_mailbox_delete_saved_search('sess-a-1', v_s);
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-21: حذف بحث فشل: %', v_r; END IF;
  RAISE NOTICE 'PASS UPG-21: تصيّد — علم+سبام+صف + تكرار مرفوض + عزل + بحث محفوظ CRUD وعزل';
END $$;

-- ── UPG-22: خارج المكتب — علم عند الوصول، ولا رد لنفسك ─────────────────
DO $$
DECLARE
  v_lab record;
BEGIN
  PERFORM public.employee_mailbox_set_settings('sess-a-1', p_ooo_enabled := true, p_ooo_message := 'خارج المكتب — أعود قريبًا', p_ooo_start := now() - interval '1 hour', p_ooo_end := now() + interval '1 hour');
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000059-0059-4059-8059-000000000059','inbound','ooo@x.test','ahmed@mad3oom.com','سؤال أثناء الغياب','نص','received',false, now());
  SELECT * INTO v_lab FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000059-0059-4059-8059-000000000059';
  IF v_lab IS NULL OR NOT v_lab.ooo_pending THEN RAISE EXCEPTION 'UPG-22: رسالة الغياب لم تُعلَّم ooo_pending'; END IF;
  INSERT INTO public.mailbox_emails (id, direction, from_email, to_email, subject, text_body, status, is_read, created_at) VALUES
    ('c0000060-0060-4060-8060-000000000060','inbound','ahmed@mad3oom.com','ahmed@mad3oom.com','لنفسي','نص','received',false, now());
  SELECT * INTO v_lab FROM public.employee_mailbox_labels WHERE mailbox_id = 'a0000001-0001-4001-8001-000000000001' AND message_id = 'c0000060-0060-4060-8060-000000000060';
  IF v_lab IS NOT NULL AND v_lab.ooo_pending THEN RAISE EXCEPTION 'UPG-22: رسالة من نفسك عُلّمت OOO'; END IF;
  PERFORM public.employee_mailbox_set_settings('sess-a-1', p_ooo_enabled := false);
  RAISE NOTICE 'PASS UPG-22: خارج المكتب — علم ooo_pending عند الوصول + لا رد لنفسك';
END $$;

-- ── UPG-23: TOTP — تحقق كلمة المرور بلا جلسة + تحدٍّ ─────────────────────
DO $$
DECLARE
  v_r jsonb; v_mid uuid; i integer;
BEGIN
  INSERT INTO public.employee_mailbox_credentials (mailbox_id, password_hash) VALUES
    ('a0000001-0001-4001-8001-000000000001', extensions.crypt('TestPass123', extensions.gen_salt('bf')));
  v_r := public.employee_mailbox_verify_password('ahmed@mad3oom.com', 'WrongPass', NULL);
  IF (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-23: كلمة خاطئة قُبلت'; END IF;
  v_r := public.employee_mailbox_verify_password('ghost@mad3oom.com', 'x', NULL);
  IF (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-23: بريد غائب قُبل'; END IF;
  v_r := public.employee_mailbox_verify_password('ahmed@mad3oom.com', 'TestPass123', NULL);
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'totp_enabled')::boolean THEN RAISE EXCEPTION 'UPG-23: كلمة صحيحة فشلت أو TOTP مفعّل قبل الإعداد: %', v_r; END IF;
  v_mid := (v_r->>'mailbox_id')::uuid;
  v_r := public.employee_mailbox_totp_setup('sess-a-1', 'JBSWY3DPEHPK3PXP');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-23: إعداد TOTP فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_totp_setup('sess-a-1', 'bad secret!');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_secret' THEN RAISE EXCEPTION 'UPG-23: سر خاطئ لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_totp_secret('sess-a-1');
  IF NOT (v_r->>'ok')::boolean OR v_r->>'secret' <> 'JBSWY3DPEHPK3PXP' OR (v_r->>'enabled')::boolean THEN RAISE EXCEPTION 'UPG-23: قراءة السر خطأ: %', v_r; END IF;
  v_r := public.employee_mailbox_totp_secret('sess-m-1');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_setup' THEN RAISE EXCEPTION 'UPG-23: سر محمد غير الموجود لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_totp_enable('sess-a-1');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-23: تفعيل TOTP فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_verify_password('ahmed@mad3oom.com', 'TestPass123', NULL);
  IF NOT (v_r->>'totp_enabled')::boolean THEN RAISE EXCEPTION 'UPG-23: totp_enabled لم يظهر بعد التفعيل'; END IF;
  -- تحدٍّ: استعمال واحد + 5 دقائق.
  v_r := public.employee_mailbox_totp_challenge_create(v_mid, 'challenge-hash-1');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-23: إنشاء تحدٍّ فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_totp_challenge_verify('challenge-hash-1');
  IF NOT (v_r->>'ok')::boolean OR v_r->>'secret' <> 'JBSWY3DPEHPK3PXP' THEN RAISE EXCEPTION 'UPG-23: تحقق التحدي فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_totp_challenge_verify('challenge-hash-1');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_challenge' THEN RAISE EXCEPTION 'UPG-23: تحدٍّ مستعمل قُبل: %', v_r; END IF;
  PERFORM public.employee_mailbox_totp_challenge_create(v_mid, 'challenge-hash-2');
  UPDATE public.employee_mailbox_totp_challenges SET expires_at = now() - interval '1 minute' WHERE token_hash = 'challenge-hash-2';
  v_r := public.employee_mailbox_totp_challenge_verify('challenge-hash-2');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_challenge' THEN RAISE EXCEPTION 'UPG-23: تحدٍّ منتهٍ قُبل: %', v_r; END IF;
  -- قفل: 5 محاولات فاشلة لمحمد خلال 15 دقيقة.
  FOR i IN 1..5 LOOP
    PERFORM public.employee_mailbox_verify_password('mohamed@mad3oom.com', 'Wrong', NULL);
  END LOOP;
  v_r := public.employee_mailbox_verify_password('mohamed@mad3oom.com', 'Wrong', NULL);
  IF (v_r->>'ok')::boolean OR NOT (v_r->>'locked')::boolean THEN RAISE EXCEPTION 'UPG-23: قفل 5/15 دقيقة لم يعمل: %', v_r; END IF;
  -- إصدار جلسة بعد تحقق: صف جلسة جديد + last_login_at.
  v_r := public.employee_mailbox_issue_session(v_mid, 'sess-a-2', now() + interval '7 days', NULL);
  IF NOT (v_r->>'ok')::boolean OR v_r->>'email' <> 'ahmed@mad3oom.com' THEN RAISE EXCEPTION 'UPG-23: إصدار جلسة فشل: %', v_r; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employee_mailbox_sessions WHERE token_hash = 'sess-a-2') THEN
    RAISE EXCEPTION 'UPG-23: صف الجلسة المصدرة غائب';
  END IF;
  v_r := public.employee_mailbox_issue_session('c0000001-0001-4001-8001-000000000001', 'x', now() + interval '7 days', NULL);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN RAISE EXCEPTION 'UPG-23: إصدار لصندوق غائب لم يُرفَض: %', v_r; END IF;
  RAISE NOTICE 'PASS UPG-23: TOTP — تحقق كلمة مرور بلا جلسة + سر + تفعيل + تحدٍّ استعمال واحد ومنتهٍ + قفل 5/15 + إصدار جلسة';
END $$;

-- ── UPG-24: الجلسات — قائمة وإلغاء بالمعرّف وإلغاء الكل ─────────────────
DO $$
DECLARE
  v_r jsonb; v_n integer; v_moh uuid;
BEGIN
  v_r := public.employee_mailbox_list_sessions('sess-a-1');
  IF NOT (v_r->>'ok')::boolean OR jsonb_array_length(v_r->'sessions') < 1 THEN RAISE EXCEPTION 'UPG-24: قائمة جلسات أحمد خطأ: %', v_r; END IF;
  SELECT count(*) INTO v_n FROM jsonb_array_elements(v_r->'sessions') s WHERE (s->>'is_current')::boolean;
  IF v_n <> 1 THEN RAISE EXCEPTION 'UPG-24: الجلسة الحالية غير معلّمة بدقة (% من %)', v_n, jsonb_array_length(v_r->'sessions'); END IF;
  SELECT id INTO v_moh FROM public.employee_mailbox_sessions WHERE token_hash = 'sess-m-1';
  v_r := public.employee_mailbox_revoke_session_by_id('sess-a-1', v_moh);
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'not_found' THEN RAISE EXCEPTION 'UPG-24: إلغاء جلسة صندوق آخر لم يُرفَض: %', v_r; END IF;
  v_r := public.employee_mailbox_revoke_all_sessions('sess-m-1');
  IF NOT (v_r->>'ok')::boolean OR (v_r->>'revoked')::integer <> 1 THEN RAISE EXCEPTION 'UPG-24: إلغاء الكل فشل: %', v_r; END IF;
  v_r := public.employee_mailbox_list_sessions('sess-m-1');
  IF (v_r->>'ok')::boolean OR v_r->>'error' <> 'invalid_session' THEN RAISE EXCEPTION 'UPG-24: جلسة ملغاة ما زالت صالحة: %', v_r; END IF;
  v_r := public.employee_mailbox_list_sessions('sess-a-1');
  IF NOT (v_r->>'ok')::boolean THEN RAISE EXCEPTION 'UPG-24: إلغاء الكل لمحمد ألغى جلسة أحمد'; END IF;
  -- إعادة جلسة محمد ليبقى وضع البذور متسقًا.
  INSERT INTO public.employee_mailbox_sessions (mailbox_id, token_hash, expires_at) VALUES
    ('a0000002-0002-4002-8002-000000000002','sess-m-1', now() + interval '7 days');
  RAISE NOTICE 'PASS UPG-24: جلسات — قائمة + حالية معلّمة + إلغاء بالمعرّف بعزل + إلغاء الكل';
END $$;

RESET ROLE;
SET request.jwt.claim.sub = '';

SELECT 'ALL EMPLOYEE MAILBOX UPGRADE TESTS PASSED';
