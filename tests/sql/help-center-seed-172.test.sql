-- ============================================================================
-- اختبار تنفيذي لـ migrations/172_help_center_seed.sql
--
-- ما يثبته:
--   • SEED-172-1: المقالات الثمانية موجودة بعناوينها وتصنيفاتها حرفيًا،
--     كلها منشورة غير داخلية، بعدّاد قراءة 0، وpublished_at مضبوط
--     بمحفّز 013 لا بالإدخال.
--   • SEED-172-2: search_help_articles (013) يجد البذرة: «تحويل» يعيد
--     مقالي الدفع (عنوان التحويل البنكي أولًا بالصلة)، و«تذكرة» يعيد
--     مقالات التذاكر الأربع، والبحث الفارغ يعيد الثمانية للعميل.
--   • SEED-172-3: RLS — عميل عادي يرى الثمانية المنشورة ولا يرى مسودّة؛
--     وموظف (admin) يرى المسودّة أيضًا.
--   • SEED-172-4: التراجع يحذف الثمانية وحدها ويُبقي مقالًا سابقًا
--     غير بذرة.
--   • SEED-172-5: إعادة تطبيق 172 آمنة — الثمانية تعود بلا تكرار.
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

-- profiles بالحد الأدنى الذي تحتاجه سياسات 013 (id + role).
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, email text, full_name text, role text DEFAULT 'user'
);
GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;

INSERT INTO auth.users (id, email) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a@client.test'),
  ('44444444-4444-4444-8444-444444444444','d@admin.test');
INSERT INTO public.profiles (id, email, full_name, role) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a@client.test','عميل تجريبي','user'),
  ('44444444-4444-4444-8444-444444444444','d@admin.test','مدير المنصة','admin');

-- suggested_questions بالحد الأدنى: 013 يضيف سياسات عليها فقط، فالجدول
-- نفسه يجب أن يوجد قبلها (في الإنتاج أُنشئ قبل 013).
CREATE TABLE public.suggested_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question text, answer text, is_active boolean DEFAULT true
);

-- ============================================================================
\i migrations/013_help_center.sql
-- ============================================================================

-- المنح بعد إنشاء جداول 013 (GRANT ON ALL TABLES يغطي الموجود وقتها فقط).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;

-- مقال سابق غير بذرة: التراجع يجب أن يُبقيه، وإعادة التطبيق ألا تمسّه.
INSERT INTO public.knowledge_base (id, title, category, excerpt, content, status, is_internal)
VALUES ('b1720000-0000-4000-8000-000000000000','مقال قديم قبل البذرة','المشاكل الشائعة',
        'مقال موجود من قبل','محتوى قديم.','published', false);

-- مسودّة اختبار: العميل لا يراها، والموظف يراها.
INSERT INTO public.knowledge_base (id, title, category, excerpt, content, status, is_internal)
VALUES ('b1720000-0000-4000-8000-000000000001','مسودّة اختبار (ليست بذرة)','التذاكر والدعم',
        'مسودّة','محتوى مسودّة.','draft', false);

-- ============================================================================
\i migrations/172_help_center_seed.sql
-- ============================================================================

-- ── SEED-172-1: الثمانية بعناوينها وتصنيفاتها، منشورة غير داخلية ──────────
DO $$
DECLARE
  v_titles text[];
  v_cats text[];
BEGIN
  SELECT array_agg(title ORDER BY id), array_agg(category ORDER BY id)
    INTO v_titles, v_cats
    FROM public.knowledge_base WHERE id::text LIKE 'a172000%';
  IF v_titles <> ARRAY[
    'بعد تسجيل الدخول هوصل لأنهي لوحة؟',
    'إزاي أفتح تذكرة دعم جديدة؟',
    'إزاي أتابع تذكرتي وأعرف إن فريق الدعم رد؟',
    'ما هي باقات مدعوم وأسعارها؟',
    'إيه طرق الدفع المتاحة؟',
    'إزاي أدفع بالتحويل البنكي؟',
    'إيه التجربة المجانية 3 أيام؟',
    'إزاي أتواصل مع فريق الدعم؟'] THEN
    RAISE EXCEPTION 'SEED-172-1: عناوين البذرة لا تطابق المتوقع: %', v_titles;
  END IF;
  IF v_cats <> ARRAY[
    'الحساب وإدارة المستخدم',
    'التذاكر والدعم',
    'التذاكر والدعم',
    'الاشتراكات والباقات',
    'الفوترة والمدفوعات',
    'الفوترة والمدفوعات',
    'الاشتراكات والباقات',
    'التذاكر والدعم'] THEN
    RAISE EXCEPTION 'SEED-172-1: تصنيفات البذرة لا تطابق المتوقع: %', v_cats;
  END IF;
  IF EXISTS (SELECT 1 FROM public.knowledge_base
              WHERE id::text LIKE 'a172000%'
                AND (status <> 'published' OR is_internal IS TRUE
                     OR view_count <> 0 OR published_at IS NULL
                     OR content IS NULL OR btrim(content) = ''
                     OR excerpt IS NULL OR btrim(excerpt) = '')) THEN
    RAISE EXCEPTION 'SEED-172-1: مقال بذرة ليس منشورًا/غير داخلي/بعدّاد 0/بلا published_at/بلا محتوى';
  END IF;
  -- محتوى الأسعار: السعران المعتمدان حاضران حرفيًا في مقال الباقات،
  -- والمتجر مدمج في الفائقة بلا سعر مستقل (لا 500/5000).
  IF NOT EXISTS (SELECT 1 FROM public.knowledge_base
                  WHERE id = 'a1720004-0004-4004-8004-000000000004'
                    AND content LIKE '%مدمجة في الخطة الفائقة (1,999 ج.م شهريًا / 19,999 ج.م سنويًا)%'
                    AND content LIKE '%999 ج.م شهريًا%') THEN
    RAISE EXCEPTION 'SEED-172-1: مقال الباقات يفتقد سعرًا معتمدًا (999) أو دمج المتجر في الفائقة';
  END IF;
  IF EXISTS (SELECT 1 FROM public.knowledge_base
              WHERE id = 'a1720004-0004-4004-8004-000000000004'
                AND content LIKE '%500 ج.م شهريًا / 5,000 ج.م سنويًا%') THEN
    RAISE EXCEPTION 'SEED-172-1: مقال الباقات ما زال يعرض سعر المتجر المنفصل 500/5000';
  END IF;
  -- محتوى الدفع: إثبات التحويل ومهلة الساعة حاضران.
  IF NOT EXISTS (SELECT 1 FROM public.knowledge_base
                  WHERE id = 'a1720006-0006-4006-8006-000000000006'
                    AND content LIKE '%إثبات تحويل%'
                    AND content LIKE '%ساعة واحدة%') THEN
    RAISE EXCEPTION 'SEED-172-1: مقال التحويل البنكي يفتقد إثبات التحويل أو مهلة الساعة';
  END IF;
  -- محتوى التواصل: البريد المعتمد حاضر.
  IF NOT EXISTS (SELECT 1 FROM public.knowledge_base
                  WHERE id = 'a1720008-0008-4008-8008-000000000008'
                    AND content LIKE '%support@mad3oom.com%') THEN
    RAISE EXCEPTION 'SEED-172-1: مقال التواصل يفتقد support@mad3oom.com';
  END IF;
  RAISE NOTICE 'PASS SEED-172-1: الثمانية بعناوينها وتصنيفاتها، منشورة غير داخلية، وpublished_at مضبوط';
END $$;

-- ── SEED-172-2: البحث يجد البذرة ويرتّب بالصلة (كعميل: RLS سارية) ─────────
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE v_n integer; v_first text; v_top3 text[];
BEGIN
  SELECT count(*) INTO v_n FROM public.search_help_articles('تحويل');
  IF v_n <> 2 THEN RAISE EXCEPTION 'SEED-172-2: بحث «تحويل» أعاد % والمتوقع 2', v_n; END IF;
  SELECT title INTO v_first FROM public.search_help_articles('تحويل') LIMIT 1;
  IF v_first <> 'إزاي أدفع بالتحويل البنكي؟' THEN
    RAISE EXCEPTION 'SEED-172-2: بحث «تحويل» لم يضع مقال التحويل البنكي أولًا: %', v_first;
  END IF;
  SELECT count(*) INTO v_n FROM public.search_help_articles('تذكرة');
  -- 6 لا 4: «تذكرة» تظهر أيضًا في متن مقالي الباقات والدفع («20 تذكرة
  -- دعم شهريًا»، «تذكرة الطلب»)، فالبحث الحقيقي يعيدها — وهذا سلوك
  -- الدالة نفسها لا خطأ في البذرة.
  IF v_n <> 6 THEN RAISE EXCEPTION 'SEED-172-2: بحث «تذكرة» أعاد % والمتوقع 6', v_n; END IF;
  SELECT array_agg(title) INTO v_top3 FROM (
    SELECT title FROM public.search_help_articles('تذكرة')
     WHERE relevance = 3 ORDER BY title) s;
  -- مطابقة العنوان وحدها هي مقال فتح التذكرة؛ مقال المتابعة يطابق
  -- بالمقتطف («سجل التذكرة») فصِلته 2 لا 3.
  IF v_top3 <> ARRAY['إزاي أفتح تذكرة دعم جديدة؟'] THEN
    RAISE EXCEPTION 'SEED-172-2: مطابقة العنوان في بحث «تذكرة» ليست مقال فتح التذكرة: %', v_top3;
  END IF;
  SELECT count(*) INTO v_n FROM public.search_help_articles(null);
  -- 8 بذرة + المقال القديم المنشور = 9؛ المسودّة محجوبة بـ RLS.
  IF v_n <> 9 THEN RAISE EXCEPTION 'SEED-172-2: البحث الفارغ أعاد % والمتوقع 9 (البذرة + المقال القديم)', v_n; END IF;
  RAISE NOTICE 'PASS SEED-172-2: البحث يجد البذرة ويرتّب بالصلة، والفارغ يعيد التسعة المنشورة';
END $$;
RESET ROLE;

-- ── SEED-172-3: RLS — العميل يرى الثمانية ولا يرى المسودّة؛ الموظف يراها ─
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.knowledge_base;
  -- 8 بذرة + المقال القديم المنشور = 9؛ المسودّة محجوبة.
  IF v_n <> 9 THEN RAISE EXCEPTION 'SEED-172-3a: العميل رأى % صفوف والمتوقع 9', v_n; END IF;
  RAISE NOTICE 'PASS SEED-172-3a: العميل يرى الثمانية المنشورة ولا يرى المسودّة';
END $$;
RESET ROLE;

SET request.jwt.claim.sub = '44444444-4444-4444-8444-444444444444';
SET ROLE authenticated;
DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.knowledge_base;
  IF v_n <> 10 THEN RAISE EXCEPTION 'SEED-172-3b: الموظف رأى % صفوف والمتوقع 10', v_n; END IF;
  RAISE NOTICE 'PASS SEED-172-3b: الموظف يرى المسودّة أيضًا';
END $$;
RESET ROLE;

-- ── SEED-172-4: التراجع يحذف الثمانية وحدها ويُبقي المقال السابق ─────────
\i migrations/_rollback/172_help_center_seed.down.sql

DO $$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.knowledge_base WHERE id::text LIKE 'a172000%';
  IF v_n <> 0 THEN RAISE EXCEPTION 'SEED-172-4: التراجع أبقى % مقالات بذرة', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.knowledge_base;
  IF v_n <> 2 THEN RAISE EXCEPTION 'SEED-172-4: التراجع مسّ غير البذرة — بقي % والمتوقع 2', v_n; END IF;
  RAISE NOTICE 'PASS SEED-172-4: التراجع حذف الثمانية وحدها وأبقى المقال السابق والمسودّة';
END $$;

-- ── SEED-172-5: إعادة تطبيق 172 آمنة — الثمانية تعود بلا تكرار ───────────
\i migrations/172_help_center_seed.sql

DO $$
DECLARE v_n integer; v_total integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.knowledge_base WHERE id::text LIKE 'a172000%';
  IF v_n <> 8 THEN RAISE EXCEPTION 'SEED-172-5: إعادة التطبيق أعادت % والمتوقع 8', v_n; END IF;
  SELECT count(*) INTO v_total FROM public.knowledge_base;
  IF v_total <> 10 THEN RAISE EXCEPTION 'SEED-172-5: الإجمالي % والمتوقع 10 بعد إعادة التطبيق', v_total; END IF;
  RAISE NOTICE 'PASS SEED-172-5: إعادة تطبيق 172 آمنة — الثمانية تعود بلا تكرار';
END $$;

DO $$ BEGIN
  RAISE NOTICE 'ALL help-center-seed-172 tests passed';
END $$;
