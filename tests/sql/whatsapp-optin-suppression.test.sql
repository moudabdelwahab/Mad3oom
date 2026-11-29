-- ============================================================================
-- اختبار تنفيذي لـ 20261129093000: موافقة واتساب (opt-in) وقائمة الكبح.
--
-- يثبّت الخصائص التي جاء الترحيل ليغلقها (م-1 وم-2 في تدقيق سياسات ميتا
-- 2026-11-29)، كل واحدة تفشل إن انكسرت:
--
--   ① التطبيع: صيغ مختلفة للرقم نفسه (+20، 0، 20) تتحول إلى أرقام فقط.
--   ② الكبح: صف كبح واحد يجعل is_whatsapp_suppressed صادقاً عبر كل صيغ
--      الرقم نفسه (مطابقة آخر 9 أرقام)، وكاذباً لرقم آخر ولمالك آخر.
--   ③ تكرار الكبح النشط لنفس (المالك، آخر 9 أرقام) مرفوض بالقيد الوحيد
--      الجزئي — حتى بصيغة مختلفة للرقم نفسه.
--   ④ إعادة الاشتراك (status='resubscribed') توقف الكبح وتسمح بكبح
--      جديد للرقم نفسه؛ والصف القديم يبقى سجلاً لا يُحذف.
--   ⑤ CHECK يرفض رقماً فيه غير الأرقام (كـ '+') عند الإدراج المباشر.
--   ⑥ الموافقة: has_consent صادق للفئة الموافَق عليها فقط؛ وصف 'all'
--      يغطي marketing وutility؛ وتكرار (مالك، آخر 9، فئة) مرفوض.
--   ⑦ RLS: المالك يرى صفوفه فقط، والغريب يرى صفر صفوف في الجدولين.
--   ⑧ إعادة تطبيق الترحيل آمنة (idempotent).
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

\i migrations/20261129093000_whatsapp_optin_suppression.sql

-- ── ① التطبيع ────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF public.normalize_whatsapp_phone('+20 100 123 4567') <> '201001234567' THEN
    RAISE EXCEPTION 'FAIL 1: تطبيع +20 100 123 4567 لم يعطِ 201001234567';
  END IF;
  IF public.normalize_whatsapp_phone('0100-123-4567') <> '01001234567' THEN
    RAISE EXCEPTION 'FAIL 1: تطبيع 0100-123-4567 لم يعطِ 01001234567';
  END IF;
  IF public.normalize_whatsapp_phone(NULL) <> '' THEN
    RAISE EXCEPTION 'FAIL 1: تطبيع NULL لم يعطِ سلسلة فارغة';
  END IF;
  RAISE NOTICE 'PASS 1: التطبيع يجرّد + والمسافات والشرطات إلى أرقام فقط';
END $$;

-- ── ② الكبح عبر صيغ مختلفة + عزل المالك ─────────────────────────────────
INSERT INTO public.whatsapp_suppression_list (user_id, phone_number, source, reason)
VALUES ('00000000-0000-0000-0000-0000000000a1', '201001234567', 'webhook', 'STOP');

DO $$
BEGIN
  IF NOT public.is_whatsapp_suppressed('00000000-0000-0000-0000-0000000000a1', '+201001234567') THEN
    RAISE EXCEPTION 'FAIL 2: الكبح لم يُطابَق بصيغة +20';
  END IF;
  IF NOT public.is_whatsapp_suppressed('00000000-0000-0000-0000-0000000000a1', '01001234567') THEN
    RAISE EXCEPTION 'FAIL 2: الكبح لم يُطابَق بصيغة 0 (آخر 9 أرقام)';
  END IF;
  IF NOT public.is_whatsapp_suppressed('00000000-0000-0000-0000-0000000000a1', '201001234567') THEN
    RAISE EXCEPTION 'FAIL 2: الكبح لم يُطابَق بالصيغة المخزَّنة نفسها';
  END IF;
  IF public.is_whatsapp_suppressed('00000000-0000-0000-0000-0000000000a1', '201001234568') THEN
    RAISE EXCEPTION 'FAIL 2: رقم آخر (آخر رقم مختلف) ظهر مكبوحاً خطأً';
  END IF;
  IF public.is_whatsapp_suppressed('00000000-0000-0000-0000-0000000000a2', '201001234567') THEN
    RAISE EXCEPTION 'FAIL 2: مالك آخر رأى كبح مالك غيره';
  END IF;
  RAISE NOTICE 'PASS 2: الكبح يُطابَق بآخر 9 أرقام عبر كل الصيغ، ومعزول per مالك';
END $$;

-- ── ③ تكرار الكبح النشط مرفوض (حتى بصيغة مختلفة) ────────────────────────
DO $$
BEGIN
  BEGIN
    INSERT INTO public.whatsapp_suppression_list (user_id, phone_number, source)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '01001234567', 'webhook');
    RAISE EXCEPTION 'FAIL 3: تكرار الكبح النشط قُبل بدل رفضه';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'PASS 3: تكرار الكبح النشط مرفوض بالقيد الوحيد الجزئي';
  END;
END $$;

-- ── ④ إعادة الاشتراك توقف الكبح وتسمح بكبح جديد ─────────────────────────
UPDATE public.whatsapp_suppression_list
   SET status = 'resubscribed', resubscribed_at = now()
 WHERE user_id = '00000000-0000-0000-0000-0000000000a1'
   AND phone_number = '201001234567';

DO $$
DECLARE v_count int;
BEGIN
  IF public.is_whatsapp_suppressed('00000000-0000-0000-0000-0000000000a1', '201001234567') THEN
    RAISE EXCEPTION 'FAIL 4: الرقم ما زال مكبوحاً بعد إعادة الاشتراك';
  END IF;
  INSERT INTO public.whatsapp_suppression_list (user_id, phone_number, source, reason)
  VALUES ('00000000-0000-0000-0000-0000000000a1', '01001234567', 'webhook', 'STOP again');
  IF NOT public.is_whatsapp_suppressed('00000000-0000-0000-0000-0000000000a1', '+201001234567') THEN
    RAISE EXCEPTION 'FAIL 4: الكبح الجديد بعد إعادة الاشتراك لم يُفعَّل';
  END IF;
  SELECT count(*) INTO v_count FROM public.whatsapp_suppression_list
   WHERE user_id = '00000000-0000-0000-0000-0000000000a1'
     AND right(phone_number, 9) = '001234567';
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'FAIL 4: صف إعادة الاشتراك القديم لم يبقَ سجلاً (العدد % لا 2)', v_count;
  END IF;
  RAISE NOTICE 'PASS 4: إعادة الاشتراك توقف الكبح وتسمح بكبح جديد، والقديم يبقى سجلاً';
END $$;

-- ── ⑤ CHECK يرفض غير الأرقام ────────────────────────────────────────────
DO $$
BEGIN
  BEGIN
    INSERT INTO public.whatsapp_suppression_list (user_id, phone_number, source)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '+201001234569', 'webhook');
    RAISE EXCEPTION 'FAIL 5: رقم فيه + قُبل بدل رفضه بـ CHECK';
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'PASS 5: CHECK يرفض phone_number فيه غير الأرقام';
  END;
  BEGIN
    INSERT INTO public.whatsapp_contact_consents (user_id, phone_number, category, source)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '0100 123 4570', 'marketing', 'csv-import');
    RAISE EXCEPTION 'FAIL 5: موافقة برقم فيه مسافة قُبلت بدل رفضها';
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'PASS 5B: CHECK يرفض phone_number فيه مسافة في جدول الموافقات';
  END;
END $$;

-- ── ⑥ الموافقة: فئة محددة، وall تغطي الكل، وتكرار مرفوض ─────────────────
INSERT INTO public.whatsapp_contact_consents (user_id, phone_number, category, source)
VALUES ('00000000-0000-0000-0000-0000000000a1', '201001234567', 'marketing', 'web-form');
INSERT INTO public.whatsapp_contact_consents (user_id, phone_number, category, source)
VALUES ('00000000-0000-0000-0000-0000000000a1', '201001234568', 'all', 'web-form');

DO $$
BEGIN
  IF NOT public.whatsapp_contact_has_consent('00000000-0000-0000-0000-0000000000a1', '01001234567', 'marketing') THEN
    RAISE EXCEPTION 'FAIL 6: موافقة marketing لم تُطابَق بصيغة 0';
  END IF;
  IF public.whatsapp_contact_has_consent('00000000-0000-0000-0000-0000000000a1', '01001234567', 'utility') THEN
    RAISE EXCEPTION 'FAIL 6: موافقة marketing غطّت utility خطأً';
  END IF;
  IF NOT public.whatsapp_contact_has_consent('00000000-0000-0000-0000-0000000000a1', '+201001234568', 'marketing') THEN
    RAISE EXCEPTION 'FAIL 6: موافقة all لم تغطِّ marketing';
  END IF;
  IF NOT public.whatsapp_contact_has_consent('00000000-0000-0000-0000-0000000000a1', '01001234568', 'utility') THEN
    RAISE EXCEPTION 'FAIL 6: موافقة all لم تغطِّ utility';
  END IF;
  IF public.whatsapp_contact_has_consent('00000000-0000-0000-0000-0000000000a2', '201001234567', 'marketing') THEN
    RAISE EXCEPTION 'FAIL 6: مالك آخر رأى موافقة مالك غيره';
  END IF;
  BEGIN
    INSERT INTO public.whatsapp_contact_consents (user_id, phone_number, category, source)
    VALUES ('00000000-0000-0000-0000-0000000000a1', '01001234567', 'marketing', 'web-form');
    RAISE EXCEPTION 'FAIL 6: تكرار موافقة (مالك، آخر 9، فئة) قُبل بدل رفضه';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  RAISE NOTICE 'PASS 6: الموافقة فئوية، وall تغطي الكل، والتكرار مرفوض';
END $$;

-- ── ⑦ RLS: المالك يرى صفوفه، الغريب يرى صفراً ───────────────────────────
INSERT INTO public.whatsapp_suppression_list (user_id, phone_number, source)
VALUES ('00000000-0000-0000-0000-0000000000a2', '201009998877', 'webhook');
INSERT INTO public.whatsapp_contact_consents (user_id, phone_number, category, source)
VALUES ('00000000-0000-0000-0000-0000000000a2', '201009998877', 'marketing', 'web-form');

GRANT SELECT ON public.whatsapp_suppression_list, public.whatsapp_contact_consents TO authenticated;

DO $$
DECLARE v_sup int; v_con int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_sup FROM public.whatsapp_suppression_list;
  SELECT count(*) INTO v_con FROM public.whatsapp_contact_consents;
  RESET ROLE;
  -- المالك a1: صفا كبح (resubscribed + suppressed) وصفا موافقة (marketing + all).
  IF v_sup <> 2 OR v_con <> 2 THEN
    RAISE EXCEPTION 'FAIL 7: المالك رأى كبح % وموافقة % لا 2 و2', v_sup, v_con;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_sup FROM public.whatsapp_suppression_list;
  SELECT count(*) INTO v_con FROM public.whatsapp_contact_consents;
  RESET ROLE;
  IF v_sup <> 0 OR v_con <> 0 THEN
    RAISE EXCEPTION 'FAIL 7: الغريب رأى كبح % وموافقة % لا 0 و0', v_sup, v_con;
  END IF;
  RAISE NOTICE 'PASS 7: RLS — المالك يرى صفوفه فقط، والغريب يرى صفراً في الجدولين';
END $$;

-- ── ⑧ إعادة تطبيق الترحيل آمنة ──────────────────────────────────────────
\i migrations/20261129093000_whatsapp_optin_suppression.sql

DO $$
BEGIN
  IF NOT public.is_whatsapp_suppressed('00000000-0000-0000-0000-0000000000a1', '201001234567') THEN
    RAISE EXCEPTION 'FAIL 8: الكبح انكسر بعد إعادة تطبيق الترحيل';
  END IF;
  RAISE NOTICE 'PASS 8: إعادة تطبيق الترحيل آمنة والكبح سليم بعدها';
END $$;

\echo 'ALL WHATSAPP OPTIN SUPPRESSION TESTS PASSED'
