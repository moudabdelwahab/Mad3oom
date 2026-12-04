-- ============================================================================
-- 170_api_tokens_expired_purge.sql
--   مفاتيح API المنتهية: حذف نهائي + عزل كل حساب (توثيق لا تغيير سلوك).
--
-- لماذا
--   • صفحة المالك (owner/integrations.html) كانت تعرض المفاتيح المنتهية
--     بعلامة «منتهٍ»؛ المطلوب ألا تظهر أصلًا وأن تُحذف نهائيًا.
--   • العزل بين مفاتيح الحسابات قائم حيًا أصلًا (RLS)، لكن سياساته الست
--     غير موجودة في أي ملف ترحيل (انحراف): موجودة حيًا وفي
--     tests/fixtures/prod-shape/60_triggers_rls_policies.sql فقط.
--     هذا الترحيل يوثّقها كما هي حيًا — بلا أي تغيير دلالي.
--
-- ما يضيفه
--   • توثيق سياسات RLS الست على public.api_tokens (إنشاء فقط إن غابت،
--     بنفس الأسماء ونفس USING/WITH CHECK كما هي حيًا):
--       Admin can view/update/delete any api token
--         ← is_admin() OR is_owner_or_super_of(user_id)
--       Users can view/delete their own api tokens +
--       Users can toggle active state of their own tokens
--         ← auth.uid() = user_id
--     وبعد الترحيل 095 صارت is_owner_or_super_of(x) = (auth.uid() = x)،
--     فالقاعدة الفعلية: is_admin() OR auth.uid() = user_id.
--     إشراف المالك على كل الحسابات محفوظ (is_admin).
--   • purge_expired_api_tokens(): تحذف المنتهية (expires_at <= now())
--     نهائيًا وتعيد عدد المحذوفات. SECURITY DEFINER، مغلقة على الجميع
--     عدا postgres؛ pg_cron فقط يناديها. سجلات الاستخدام المرتبطة تُحذف
--     معها (FK ‏ON DELETE CASCADE على api_token_usage_logs.token_id).
--   • مهمة pg_cron 'api-token-expiry-purge' يوميًا 03:07.
--   • حذف لمرة واحدة للمنتهية الموجودة (متوقع ~150 صفًا بتاريخ 2026-12-04؛
--     يُعاد العد وقت التطبيق — كلها مرفوضة أصلًا بـ 401 عند التحقق،
--     فالحذف لا يغيّر أي سلوك حي).
--
-- ما لا يفعله
--   • لا يغيّر أي سياسة RLS دلاليًا؛ ولا يمس integration_api_keys؛
--     ولا يمس مسار التحقق (verifyApiToken يرفض المنتهي بـ 401 أصلًا).
--   • لا يسجّل نفسه في schema_migrations — التسجيل وقت التطبيق الحي فقط.
--
-- التراجع: _rollback/170_api_tokens_expired_purge.down.sql — يحذف المهمة
-- والدالة فقط؛ السياسات تبقى (كانت حيّة قبل الترحيل)، والحذف لمرة واحدة
-- لا رجعة فيه (صفوف محذوفة).
-- ============================================================================

DO $$
BEGIN
  IF to_regclass('public.api_tokens') IS NULL THEN
    RAISE EXCEPTION '170: يتطلب جدول public.api_tokens';
  END IF;
  IF to_regprocedure('public.is_admin()') IS NULL THEN
    RAISE EXCEPTION '170: يتطلب public.is_admin()';
  END IF;
  IF to_regprocedure('public.is_owner_or_super_of(uuid)') IS NULL THEN
    RAISE EXCEPTION '170: يتطلب public.is_owner_or_super_of(uuid)';
  END IF;
END $$;

-- ── 1) توثيق سياسات RLS الست (كما هي حيًا، إنشاء فقط إن غابت) ─────────────
ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'api_tokens'
                    AND policyname = 'Admin can view all api tokens') THEN
    CREATE POLICY "Admin can view all api tokens" ON public.api_tokens
      AS PERMISSIVE FOR SELECT TO public
      USING ((is_admin() OR is_owner_or_super_of(user_id)));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'api_tokens'
                    AND policyname = 'Admin can update any api token') THEN
    CREATE POLICY "Admin can update any api token" ON public.api_tokens
      AS PERMISSIVE FOR UPDATE TO public
      USING ((is_admin() OR is_owner_or_super_of(user_id)))
      WITH CHECK ((is_admin() OR is_owner_or_super_of(user_id)));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'api_tokens'
                    AND policyname = 'Admin can delete any api token') THEN
    CREATE POLICY "Admin can delete any api token" ON public.api_tokens
      AS PERMISSIVE FOR DELETE TO public
      USING ((is_admin() OR is_owner_or_super_of(user_id)));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'api_tokens'
                    AND policyname = 'Users can view their own api tokens') THEN
    CREATE POLICY "Users can view their own api tokens" ON public.api_tokens
      AS PERMISSIVE FOR SELECT TO public
      USING ((auth.uid() = user_id));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'api_tokens'
                    AND policyname = 'Users can toggle active state of their own tokens') THEN
    CREATE POLICY "Users can toggle active state of their own tokens" ON public.api_tokens
      AS PERMISSIVE FOR UPDATE TO public
      USING ((auth.uid() = user_id))
      WITH CHECK ((auth.uid() = user_id));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'api_tokens'
                    AND policyname = 'Users can delete their own api tokens') THEN
    CREATE POLICY "Users can delete their own api tokens" ON public.api_tokens
      AS PERMISSIVE FOR DELETE TO public
      USING ((auth.uid() = user_id));
  END IF;
END $$;

-- ── 2) دالة الحذف النهائي للمنتهية ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.purge_expired_api_tokens()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_n integer := 0;
BEGIN
  DELETE FROM public.api_tokens
   WHERE expires_at IS NOT NULL AND expires_at <= now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

REVOKE ALL ON FUNCTION public.purge_expired_api_tokens() FROM public, anon, authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL ON FUNCTION public.purge_expired_api_tokens() FROM service_role;
  END IF;
END $$;

COMMENT ON FUNCTION public.purge_expired_api_tokens() IS
  '170: يحذف مفاتيح api_tokens المنتهية نهائيًا ويعيد عدد المحذوفات (pg_cron فقط).';

-- ── 3) الجدولة اليومية (نمط 089: تُجدول حيث يوجد pg_cron، أي في الإنتاج) ──
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'api-token-expiry-purge';
    PERFORM cron.schedule('api-token-expiry-purge', '7 3 * * *', 'select public.purge_expired_api_tokens()');
  END IF;
END $$;

-- ── 4) حذف لمرة واحدة للمنتهية الموجودة ───────────────────────────────────
DO $$
DECLARE
  v_n integer := 0;
BEGIN
  DELETE FROM public.api_tokens
   WHERE expires_at IS NOT NULL AND expires_at <= now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '170: حذف لمرة واحدة % مفتاحًا منتهيًا من api_tokens', v_n;
END $$;

-- ── 5) التحقق ────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_missing text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.api_tokens'::regclass) THEN
    RAISE EXCEPTION '170: RLS غير مفعّل على api_tokens';
  END IF;
  SELECT string_agg(p, ', ') INTO v_missing FROM (VALUES
    ('Admin can delete any api token'), ('Admin can update any api token'),
    ('Admin can view all api tokens'), ('Users can delete their own api tokens'),
    ('Users can toggle active state of their own tokens'), ('Users can view their own api tokens')
  ) AS want(p)
  WHERE NOT EXISTS (SELECT 1 FROM pg_policies
                     WHERE schemaname = 'public' AND tablename = 'api_tokens'
                       AND policyname = want.p);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION '170: سياسات مفقودة على api_tokens: %', v_missing;
  END IF;
  IF to_regprocedure('public.purge_expired_api_tokens()') IS NULL THEN
    RAISE EXCEPTION '170: دالة الحذف غير موجودة';
  END IF;
  IF has_function_privilege('anon', 'public.purge_expired_api_tokens()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.purge_expired_api_tokens()', 'EXECUTE') THEN
    RAISE EXCEPTION '170: دالة الحذف مكشوفة لغير postgres';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF NOT EXISTS (SELECT 1 FROM cron.job
                    WHERE jobname = 'api-token-expiry-purge'
                      AND schedule = '7 3 * * *' AND active) THEN
      RAISE EXCEPTION '170: مهمة الحذف اليومي غير مسجّلة';
    END IF;
  END IF;
  RAISE NOTICE '170: عزل مفاتيح api_tokens موثّق (6 سياسات) + حذف المنتهي مجدول يوميًا 03:07';
END $$;
