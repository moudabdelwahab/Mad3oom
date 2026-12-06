-- تراجع 174_admin_platform_stats.sql: يسقط الدالتين اللتين أنشأتهما 174.
--
-- لا سياسات ولا جداول ولا أعمدة في 174، فلا شيء آخر يُستعاد — وسياسات
-- trusted_devices وchat_sessions وchat_messages تبقى كما هي (لم تمسّها
-- 174 أصلًا). بعد التراجع تعود لوحتا الإحصاءات وأداء الفريق إلى القراءة
-- المباشرة المقصوصة بـ RLS (عدّادات ناقصة للأدمن العادي) — للطوارئ فقط،
-- ويُعاد تطبيق 174 فور زوال سبب التراجع.
drop function if exists public.admin_team_chat_replies(timestamptz);
drop function if exists public.admin_platform_stats();
