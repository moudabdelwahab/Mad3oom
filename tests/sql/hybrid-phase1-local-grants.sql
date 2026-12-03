-- ============================================================================
-- hybrid-phase1-local-grants.sql — منح محلية للاختبار فقط (ليست هجرة).
-- ============================================================================
-- تُطبَّق بعد هجرات 164–169 وقبل ملفات الاختبار، حتى تكون الامتيازات
-- (لا RLS) هي التي تسمح بالوصول، وتكون RLS وحدها هي الحاكم:
--   - authenticated / anon: كل العمليات على كل جداول public (RLS تقرر).
--   - service_role: BYPASSRLS — كما في Supabase (يتجاوز RLS بالتصميم
--     داخل Edge Functions فقط).
-- ============================================================================
\set ON_ERROR_STOP on

alter role service_role with bypassrls;
grant select, insert, update, delete on all tables in schema public to authenticated, anon, service_role;
grant usage, select on all sequences in schema public to authenticated, anon, service_role;
grant usage on schema auth, public to authenticated, anon, service_role;

\echo 'LOCAL-GRANTS-OK'
