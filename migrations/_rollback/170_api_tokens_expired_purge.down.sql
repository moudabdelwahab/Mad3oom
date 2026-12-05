-- 170_api_tokens_expired_purge.down.sql — تراجع الهجرة 170
-- ----------------------------------------------------------------------------
-- يحذف ما أضافته 170 فقط: مهمة pg_cron + دالة الحذف.
-- السياسات الست تبقى (كانت حيّة قبل الترحيل؛ 170 وثّقتها فقط).
-- الحذف لمرة واحدة للمنتهية لا رجعة فيه (صفوف محذوفة نهائيًا).
-- التراجع نفسه يحتاج أمرًا صريحًا مستقلًا من محمود + تسجيل في سجل الهجرات.
-- ----------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'api-token-expiry-purge';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.purge_expired_api_tokens();

-- التحقق بعد التراجع: المهمة والدالة غير موجودتين؛ السياسات الست باقية.
-- select count(*) from cron.job where jobname = 'api-token-expiry-purge'; -- 0
-- select count(*) from pg_proc where proname = 'purge_expired_api_tokens'; -- 0
-- select count(*) from pg_policies where tablename = 'api_tokens'; -- 6
