-- ============================================================================
-- اختبار تنفيذي لـ 20261129100000: كلمات التوقف/البدء المخصصة لكل رقم.
--
-- يثبّت الخصائص التي جاء الترحيل ليغلقها، كل واحدة تفشل إن انكسرت:
--
--   ① الإدراج: صف صحيح يُقرأ؛ kind خارج ('opt_out','opt_in') مرفوض؛
--      كلمة فارغة أو أطول من 100 حرف أو بمسافات طرفية مرفوضة.
--   ② الوحدانية: تكرار (مالك، رقم، نوع، كلمة) مرفوض؛ الكلمة نفسها
--      لنوع آخر أو رقم آخر أو مالك آخر مسموحة.
--   ③ RLS: المالك يرى صفوفه فقط، والغريب يرى صفر صفوف.
--   ④ الفهارس: الوحيد + (phone_number_id, kind) موجودان.
--   ⑤ إعادة تطبيق الترحيل آمنة (idempotent).
--
-- يحمّل ملف الترحيل نفسه، لا نسخاً منسوخة من أجسامه.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid; $$;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
GRANT USAGE ON SCHEMA auth, public, extensions TO authenticated, anon, service_role;

\i migrations/20261129100000_whatsapp_opt_keywords.sql

-- ── ① الإدراج والقيود ───────────────────────────────────────────────────
INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
VALUES ('00000000-0000-0000-0000-0000000000a1', '1238938925967944', 'opt_out', 'اوقف الاشتراك');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_opt_keywords
                  WHERE user_id = '00000000-0000-0000-0000-0000000000a1'
                    AND phone_number_id = '1238938925967944'
                    AND kind = 'opt_out' AND keyword = 'اوقف الاشتراك') THEN
    RAISE EXCEPTION 'FAIL 1: صف الكلمة المخصصة لم يُدرَج';
  END IF;
  BEGIN
    INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '1238938925967944', 'other', 'كلمة');
    RAISE EXCEPTION 'FAIL 1: kind خارج opt_out/opt_in قُبِل';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '1238938925967944', 'opt_out', '');
    RAISE EXCEPTION 'FAIL 1: كلمة فارغة قُبِلت';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '1238938925967944', 'opt_out', repeat('ا', 101));
    RAISE EXCEPTION 'FAIL 1: كلمة أطول من 100 حرف قُبِلت';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '1238938925967944', 'opt_out', ' كلمة ');
    RAISE EXCEPTION 'FAIL 1: كلمة بمسافات طرفية قُبِلت';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'PASS 1: الإدراج صحيح وقيود kind والطول والمسافات الطرفية مرفوضة';
END $$;

-- ── ② الوحدانية ─────────────────────────────────────────────────────────
DO $$
BEGIN
  BEGIN
    INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '1238938925967944', 'opt_out', 'اوقف الاشتراك');
    RAISE EXCEPTION 'FAIL 2: تكرار الكلمة نفسها للنوع نفسه قُبِل';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
  VALUES ('00000000-0000-0000-0000-0000000000a1', '1238938925967944', 'opt_in', 'اوقف الاشتراك');
  INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
  VALUES ('00000000-0000-0000-0000-0000000000a1', '726350930561188', 'opt_out', 'اوقف الاشتراك');
  INSERT INTO public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword)
  VALUES ('00000000-0000-0000-0000-0000000000a2', '1238938925967944', 'opt_out', 'اوقف الاشتراك');
  RAISE NOTICE 'PASS 2: الوحدانية على (مالك، رقم، نوع، كلمة) — ونفس الكلمة لنوع/رقم/مالك آخر مسموحة';
END $$;

-- ── ③ RLS: المالك يرى صفوفه، الغريب يرى صفراً ───────────────────────────
GRANT SELECT ON public.whatsapp_opt_keywords TO authenticated;

DO $$
DECLARE v_own int; v_other int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_own FROM public.whatsapp_opt_keywords;
  RESET ROLE;
  -- المالك a1: صف §1 + صفا §2 (opt_in على الرقم الأول + opt_out على الرقم الثاني) = 3.
  IF v_own <> 3 THEN
    RAISE EXCEPTION 'FAIL 3: المالك رأى % لا 3', v_own;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_other FROM public.whatsapp_opt_keywords;
  RESET ROLE;
  IF v_other <> 0 THEN
    RAISE EXCEPTION 'FAIL 3: الغريب رأى % لا 0', v_other;
  END IF;
  RAISE NOTICE 'PASS 3: RLS — المالك يرى صفوفه فقط، والغريب يرى صفراً';
END $$;

-- ── ④ الفهارس موجودة ────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'whatsapp_opt_keywords'
                    and indexname = 'whatsapp_opt_keywords_unique') THEN
    RAISE EXCEPTION 'FAIL 4: الفهرس الوحيد غائب';
  END IF;
  IF NOT EXISTS (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'whatsapp_opt_keywords'
                    and indexname = 'whatsapp_opt_keywords_phone_kind_idx') THEN
    RAISE EXCEPTION 'FAIL 4: فهرس (phone_number_id, kind) غائب';
  END IF;
  RAISE NOTICE 'PASS 4: الفهرسان موجودان';
END $$;

-- ── ⑤ إعادة تطبيق الترحيل آمنة ──────────────────────────────────────────
\i migrations/20261129100000_whatsapp_opt_keywords.sql

DO $$
BEGIN
  IF (SELECT count(*) FROM public.whatsapp_opt_keywords) <> 4 THEN
    RAISE EXCEPTION 'FAIL 5: إعادة التطبيق غيّرت عدد الصفوف';
  END IF;
  RAISE NOTICE 'PASS 5: إعادة تطبيق الترحيل آمنة — الصفوف كما هي';
END $$;

SELECT 'ALL OPT-KEYWORD TESTS PASSED' AS result;
