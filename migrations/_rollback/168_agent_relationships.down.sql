-- 168_agent_relationships.down.sql — تراجع الهجرة 168 (§12)
-- ----------------------------------------------------------------------------
-- يحذف الكيانات الجديدة فقط — لا يمس صفوفًا قائمة قبل الهجرة.
-- الشروط المسبقة (§12): بلا صفوف علاقات نشطة تعتمد عليها إجراءات منشورة
-- (الكود يُعطَّل أولًا)؛ وبلا منح/تفويضات/عمال (تعتمد على 169–171 —
-- تُتراجع أولًا). ترتيب التراجع عكس التطبيق: 172 → 171 → 170 → 169 → 168.
-- التراجع نفسه يحتاج أمرًا صريحًا مستقلًا من محمود + تسجيل في سجل الهجرات.
-- ----------------------------------------------------------------------------

drop trigger if exists trg_end_orphaned_relationship on public.ai_agent_relationships;
drop function if exists public.end_orphaned_relationship();
drop trigger if exists trg_prevent_agent_cycle on public.ai_agent_relationships;
drop function if exists public.prevent_agent_cycle();
drop table if exists public.ai_agent_team_settings;
drop table if exists public.ai_agent_relationships;
alter table public.ai_session_participants
    drop constraint if exists ai_session_participants_role_check;

-- التحقق بعد التراجع (§12): الجدولان غير موجودين؛ وrole بلا CHECK.
-- select count(*) from information_schema.tables where table_name in ('ai_agent_relationships','ai_agent_team_settings'); -- 0
-- select count(*) from pg_constraint where conrelid = 'public.ai_session_participants'::regclass and conname = 'ai_session_participants_role_check'; -- 0
-- select count(*) from pg_proc where proname = 'prevent_agent_cycle'; -- 0
