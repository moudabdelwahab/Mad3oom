-- ============================================================================
-- hybrid-phase1-seed-participants.sql — بذر صفوف مشاركين قبل تطبيق 168.
-- ============================================================================
-- الغرض: إثبات أن إضافة CHECK الدور في 168 تنجح مع صفوف قائمة — كما هي
-- الحال حيًا (participant ‏×5‏ + coordinator ‏×2‏ — تحقق حي 2026-12-03).
-- تُزرع هنا جلسة محلية بصف coordinator (المنسّق — agent_key='orchestrator'
-- كما يكتبه الـ runtime في handlers.js:804/:889) وصف participant، ثم
-- تطبَّق 168 فوقهما. اختبارا T168-U14/U15 يثبتان بقاءهما بدورَيهما.
--
-- ملف اختبار محلي فقط (tests/ — ليست هجرة ولا تُطبَّق حيًا أبدًا).
-- الترتيب في tests/hybrid-phase1-local-db.sh: بعد migration-167 وقبل
-- migration-168. لا أسرار ولا JWTs — uuids محلية ثابتة.
-- ============================================================================
\set ON_ERROR_STOP on

insert into public.ai_collaboration_sessions (id, owner_id, title)
values ('c0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'seed-pre-168');

-- صف المنسّق كما يكتبه الـ runtime حيًا: agent_id NULL + agent_key
-- 'orchestrator' + role 'coordinator' + status 'active'.
insert into public.ai_session_participants (session_id, agent_id, agent_key, role, status)
values ('c0000000-0000-0000-0000-000000000002', null, 'orchestrator', 'coordinator', 'active');

-- صف مشارك عادي كما يكتبه الـ runtime حيًا.
insert into public.ai_session_participants (session_id, agent_id, agent_key, role, status)
values ('c0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'hermes-agent', 'participant', 'active');

\echo 'SEED-PARTICIPANTS-OK'
