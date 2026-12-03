-- 165_agent_hub_meta_provider.sql — Agent Hub Phase 2 (Stage 1)
-- ----------------------------------------------------------------------------
-- صف كتالوج واحد: مزوّد Meta Model API (موديلات Muse) في ai_provider_catalog.
--
-- لماذا صف بيانات لا كود: ai-gateway يتجه للمزوّدين من الكتالوج حصرًا —
-- إضافة مزوّد = صف، بلا إعادة نشر للدالة. محوّل Meta نفسه متوافق مع OpenAI
-- (نفس بروتوكول openai في protocols.ts) وبرابط https://api.meta.ai/v1،
-- والموديل الافتراضي muse-spark-1.3 (المعاينة muse-wonder-1.0 والموديل
-- الاقتصادي muse-ember-1.0 يُكتشَفان عبر /models بعد أول اختبار اتصال).
--
-- الأسعار الرسمية (Standard، لكل مليون توكن — dev.meta.ai، 2026-12-03):
--   Spark ‏$1.25 دخل / $4.25 خرج؛ Wonder ‏$4 / $20؛ Ember ‏$0.10 / $0.50.
-- لا تُستخدم موديلات Contributor (-contributor) لبيانات العملاء.
--
-- ملاحظتان صريحتان:
--   1. هذا الملف لم يُطبَّق حيًا. يُطبَّق فقط بأمر صريح من المالك، وبعده
--      يُسجَّل في supabase_migrations.schema_migrations ككل هجرة.
--   2. وجود الصف لا يعني اتصالًا حيًا: لا مفتاح Meta موجود أصلًا، والوصول
--      من مصر غير مؤكَّد حتى محاولة إنشاء مفتاح فعلية من dev.meta.ai.
--   3. منتج «Muse» كوكيل شخصي (muse.ai / تطبيق Meta AI) بلا واجهة عامة —
--      لا صف له هنا عمدًا؛ التعريف unsupported يعيش في providers.ts فقط.
--
-- آمن لإعادة التشغيل: ON CONFLICT (id) DO NOTHING.
-- ----------------------------------------------------------------------------

INSERT INTO public.ai_provider_catalog
    (id, label, label_ar, kind, protocols, default_endpoints, auth_methods, credential_fields, models_discovery,
     requires_base_url, allows_base_url, docs_url, icon, accent, is_builtin, sort_order, description_ar, default_model)
VALUES
    ('meta', 'Meta Model API (Muse models)', 'Meta Model API (موديلات Muse)', 'ai_provider',
     ARRAY['openai'],
     '{"openai":"https://api.meta.ai/v1"}'::jsonb,
     ARRAY['api_key'],
     '[{"key":"api_key","label":"API Key","label_ar":"مفتاح API","type":"password","placeholder":"MODEL_API_KEY","required":true}]'::jsonb,
     '{"supported":true,"protocol":"openai","path":"/models"}'::jsonb,
     false, true, 'https://dev.meta.ai/docs', 'meta', '#0081fb', true, 25,
     'موديلات Muse (Spark / Wonder / Ember) عبر Meta Model API الرسمية بواجهة متوافقة مع OpenAI. منتج «Muse» كوكيل شخصي بلا واجهة عامة.',
     'muse-spark-1.3')
ON CONFLICT (id) DO NOTHING;
