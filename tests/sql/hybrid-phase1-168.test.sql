-- ============================================================================
-- hybrid-phase1-168.test.sql — اختبارات الهجرة 168 (علاقات + إعدادات فريق)
-- ============================================================================
-- المستويات (§13.1): وحدة (CHECK/UNIQUE/trigger — كمالك قاعدة) + تكامل
-- (إدراج/إنهاء/إعادة تعيين مع حفظ التاريخ) + RLS A/B (§5: مالك/إداري/
-- مجهول/عبر-فريق/كتابة مباشرة مرفوضة).
--
-- التشغيل المحلي فقط (قاعدة throwaway — راجع tests/hybrid-phase1-local-db.sh):
--   psql $PGURL -v ON_ERROR_STOP=1 -f tests/sql/hybrid-phase1-local-base.sql
--   psql $PGURL -v ON_ERROR_STOP=1 -f migrations/164_agent_hub.sql
--   psql $PGURL -v ON_ERROR_STOP=1 -f migrations/165_agent_hub_meta_provider.sql
--   psql $PGURL -v ON_ERROR_STOP=1 -f migrations/166_agent_hub_runtime_orchestration.sql
--   psql $PGURL -v ON_ERROR_STOP=1 -f migrations/167_agent_hub_phase3_governance.sql
--   psql $PGURL -v ON_ERROR_STOP=1 -f tests/sql/hybrid-phase1-seed-participants.sql
--   psql $PGURL -v ON_ERROR_STOP=1 -f migrations/168_agent_relationships.sql
--   psql $PGURL -v ON_ERROR_STOP=1 -f tests/sql/hybrid-phase1-local-grants.sql
--   psql $PGURL -v ON_ERROR_STOP=1 -f tests/sql/hybrid-phase1-168.test.sql
--
-- بلا JWTs وبلا أسرار: الهويات uuids محلية + SET LOCAL request.jwt.claim.sub.
-- كل كتلة DO ترفع استثناءً عند الفشل؛ وأي فشل يوقف الملف (ON_ERROR_STOP).
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

-- هويات الاختبار المحلية (من hybrid-phase1-local-base.sql):
--   A     = 11111111-1111-1111-1111-111111111111 (عادي)
--   B     = 22222222-2222-2222-2222-222222222222 (عادي)
--   ADMIN = 33333333-3333-3333-3333-333333333333 (إداري)
-- وكلاء الاختبار: hermes-agent a...001، muse a...002، muse-assistant a...003،
-- researcher a...004، writer a...005، analyst a...006.

-- ── T168-U1: بلا عمود مرآة على ai_agents (قرار 5 — §2.3 «ما لا يتغير») ──────
do $$
declare v integer;
begin
  select count(*) into v from information_schema.columns
    where table_schema = 'public' and table_name = 'ai_agents'
      and column_name in ('parent_agent_id', 'owner_agent_id');
  if v <> 0 then raise exception 'T168-U1: ai_agents carries a mirror column (% found)', v; end if;
end $$;
\echo 'T168-U1 PASS: no mirror column on ai_agents'

-- ── T168-U2: بلا CHECK على ai_agents.type (قرار 15 / D7 — تحقق خادم فقط) ───
do $$
declare v integer;
begin
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agents'::regclass
      and pg_get_constraintdef(oid) ilike '%type%';
  if v <> 0 then raise exception 'T168-U2: ai_agents.type has a DB CHECK (% found)', v; end if;
end $$;
\echo 'T168-U2 PASS: ai_agents.type has no DB CHECK (server-side allowlist only)'

-- ── T168-U3: منع الأبوة الذاتية المباشرة (CHECK) ───────────────────────────
do $$
begin
  insert into public.ai_agent_relationships
    (parent_agent_id, child_agent_id, owner_id, created_by)
  values ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T168-U3: self-parent insert succeeded';
exception when check_violation then
  -- متوقع.
end $$;
\echo 'T168-U3 PASS: self-parent rejected by CHECK'

-- ── T168-U4: relationship_type غير independent مرفوض (F3 — العامل خارج الجدول)
do $$
begin
  insert into public.ai_agent_relationships
    (parent_agent_id, child_agent_id, relationship_type, owner_id, created_by)
  values ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000004', 'worker',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T168-U4: relationship_type=worker insert succeeded';
exception when check_violation then
  -- متوقع.
end $$;
\echo 'T168-U4 PASS: relationship_type worker rejected (F3)'

-- ── T168-U5: حالة خارج المجموعة مرفوضة ────────────────────────────────────
do $$
begin
  insert into public.ai_agent_relationships
    (parent_agent_id, child_agent_id, status, owner_id, created_by)
  values ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000004', 'bogus',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T168-U5: bogus status insert succeeded';
exception when check_violation then
  -- متوقع.
end $$;
\echo 'T168-U5 PASS: bogus status rejected by CHECK'

-- ── T168-U6: إدراج علاقة نشطة صالحة + أبوين نشطين مرفوض (الفهرس الجزئي) ───
insert into public.ai_agent_relationships
  (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000004',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
do $$
begin
  insert into public.ai_agent_relationships
    (parent_agent_id, child_agent_id, owner_id, created_by)
  values ('a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000004',
          '22222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222');
  raise exception 'T168-U6: second active parent insert succeeded';
exception when unique_violation then
  -- متوقع.
end $$;
\echo 'T168-U6 PASS: second active parent rejected by partial unique index'

-- ── T168-U7: دائرة مباشرة A→B ثم B→A مرفوضة (trigger) ─────────────────────
do $$
begin
  insert into public.ai_agent_relationships
    (parent_agent_id, child_agent_id, owner_id, created_by)
  values ('a0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000001',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T168-U7: direct cycle insert succeeded';
exception when check_violation then
  -- متوقع (رسالة prevent_agent_cycle العربية).
end $$;
\echo 'T168-U7 PASS: direct cycle A->B->A rejected by trigger'

-- ── T168-U8: دائرة غير مباشرة A→B→C→A مرفوضة (trigger) ────────────────────
insert into public.ai_agent_relationships
  (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000005',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
do $$
begin
  insert into public.ai_agent_relationships
    (parent_agent_id, child_agent_id, owner_id, created_by)
  values ('a0000000-0000-0000-0000-000000000005', 'a0000000-0000-0000-0000-000000000001',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T168-U8: indirect cycle insert succeeded';
exception when check_violation then
  -- متوقع.
end $$;
\echo 'T168-U8 PASS: indirect cycle A->B->C->A rejected by trigger'

-- ── T168-U9: صف غير نشط لا يصنع دائرة ولا يمنع أبًا نشطًا ──────────────────
-- إنهاء B→C (writer) ثم إدراج C→A يصبح مسموحًا (السلسلة النشطة انقطعت).
update public.ai_agent_relationships
  set status = 'ended', ended_at = now(), ended_reason = 'owner_revoked'
  where parent_agent_id = 'a0000000-0000-0000-0000-000000000004'
    and child_agent_id = 'a0000000-0000-0000-0000-000000000005'
    and status = 'active';
insert into public.ai_agent_relationships
  (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000005', 'a0000000-0000-0000-0000-000000000001',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
-- وأب نشط جديد للابن writer مسموح بعد إنهاء سابقه (الفهرس الجزئي active فقط).
insert into public.ai_agent_relationships
  (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000005',
        '22222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222');
\echo 'T168-U9 PASS: ended rows neither block a new active parent nor form a cycle'

-- ── T168-U10: إعادة التعيين تحفظ التاريخ (صف ended + صف جديد) ─────────────
-- (في معاملة واحدة: إنهاء نشط researcher ثم إدراج أب جديد له.)
begin;
update public.ai_agent_relationships
  set status = 'ended', ended_at = now(), ended_reason = 're_parented'
  where parent_agent_id = 'a0000000-0000-0000-0000-000000000001'
    and child_agent_id = 'a0000000-0000-0000-0000-000000000004'
    and status = 'active';
insert into public.ai_agent_relationships
  (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000004',
        '22222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222');
commit;
do $$
declare v_ended integer; v_active integer;
begin
  select count(*) into v_ended from public.ai_agent_relationships
    where child_agent_id = 'a0000000-0000-0000-0000-000000000004' and status = 'ended'
      and ended_reason = 're_parented' and ended_at is not null;
  select count(*) into v_active from public.ai_agent_relationships
    where child_agent_id = 'a0000000-0000-0000-0000-000000000004' and status = 'active';
  if v_ended <> 1 then raise exception 'T168-U10: expected 1 ended history row, got %', v_ended; end if;
  if v_active <> 1 then raise exception 'T168-U10: expected 1 active row after re-parent, got %', v_active; end if;
end $$;
\echo 'T168-U10 PASS: re-parent preserves history (ended row + new active row)'

-- ── T168-U11: owner_id يجب أن يكون مستخدمًا بشريًا (FK إلى auth.users) ─────
do $$
begin
  insert into public.ai_agent_relationships
    (parent_agent_id, child_agent_id, owner_id, created_by)
  values ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000006',
          'a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111');
  raise exception 'T168-U11: owner_id as agent uuid insert succeeded';
exception when foreign_key_violation then
  -- متوقع: قيمة وكيل لا تطابق صف auth.users (§5.3 الطبقة الثانية).
end $$;
\echo 'T168-U11 PASS: owner_id must be a human auth.users row (FK)'

-- ── T168-U12: إعدادات الفريق — الافتراضات والحدود (قرار 1 + D11) ───────────
insert into public.ai_agent_team_settings (parent_agent_id, owner_id)
values ('a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111');
do $$
declare r record;
begin
  select * into r from public.ai_agent_team_settings
    where parent_agent_id = 'a0000000-0000-0000-0000-000000000001';
  if r.max_children is not null then raise exception 'T168-U12: max_children default must be NULL (=3), got %', r.max_children; end if;
  if r.direct_create_allowed is not false then raise exception 'T168-U12: direct_create_allowed default must be false'; end if;
  if r.max_concurrent_workers <> 5 then raise exception 'T168-U12: max_concurrent_workers default must be 5, got %', r.max_concurrent_workers; end if;
end $$;
do $$
begin
  insert into public.ai_agent_team_settings (parent_agent_id, owner_id, max_children)
  values ('a0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 0);
  raise exception 'T168-U12: max_children=0 insert succeeded';
exception when check_violation then null; end $$;
do $$
begin
  insert into public.ai_agent_team_settings (parent_agent_id, owner_id, max_children)
  values ('a0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 11);
  raise exception 'T168-U12: max_children=11 insert succeeded';
exception when check_violation then null; end $$;
do $$
begin
  insert into public.ai_agent_team_settings (parent_agent_id, owner_id, max_concurrent_workers)
  values ('a0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 0);
  raise exception 'T168-U12: max_concurrent_workers=0 insert succeeded';
exception when check_violation then null; end $$;
do $$
begin
  insert into public.ai_agent_team_settings (parent_agent_id, owner_id, max_concurrent_workers)
  values ('a0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 11);
  raise exception 'T168-U12: max_concurrent_workers=11 insert succeeded';
exception when check_violation then null; end $$;
insert into public.ai_agent_team_settings (parent_agent_id, owner_id, max_children, direct_create_allowed)
values ('a0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 10, true);
do $$
begin
  insert into public.ai_agent_team_settings (parent_agent_id, owner_id)
  values ('a0000000-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222');
  raise exception 'T168-U12: duplicate team_settings PK insert succeeded';
exception when unique_violation then null; end $$;
\echo 'T168-U12 PASS: team_settings defaults (NULL/3, false, 5) and bounds (1-10)'

-- ── T168-U13: CHECK الدور على ai_session_participants.role (§2.3) ──────────
-- الأدوار الأربعة مقبولة (participant/child/invitee/coordinator)؛ والقيم
-- خارجها مرفوضة. coordinator دور المنسّق الحي (runtime يكتبه عند كل إنشاء
-- جلسة) — غيابه من القائمة كان سيرفض صفين حيّين (اكتشاف المعاينة 2026-12-03).
insert into public.ai_collaboration_sessions (id, owner_id, title)
values ('c0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 't');
insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
values ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000004', 'hermes-agent--researcher', 'child');
insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
values ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000005', 'hermes-agent--writer', 'invitee');
insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
values ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'hermes-agent', 'participant');
insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
values ('c0000000-0000-0000-0000-000000000001', null, 'orchestrator', 'coordinator');
do $$
begin
  insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
  values ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000006', 'muse--analyst', 'bogus');
  raise exception 'T168-U13: bogus participant role insert succeeded';
exception when check_violation then null; end $$;
\echo 'T168-U13 PASS: participant role CHECK (participant/child/invitee/coordinator)'

-- ── T168-U14: الصفان المزروعان قبل 168 محفوظان بدورَيهما بعد تطبيقها ───────
-- (الجلسة c...002 زُرعت في hybrid-phase1-seed-participants.sql قبل 168:
-- coordinator بدور coordinator + participant بدور participant — كما حيًا.)
do $$
declare v_coord text; v_part text; v_status text;
begin
  select role into v_coord from public.ai_session_participants
    where session_id = 'c0000000-0000-0000-0000-000000000002' and agent_key = 'orchestrator';
  select role into v_part from public.ai_session_participants
    where session_id = 'c0000000-0000-0000-0000-000000000002' and agent_key = 'hermes-agent';
  select status into v_status from public.ai_session_participants
    where session_id = 'c0000000-0000-0000-0000-000000000002' and agent_key = 'orchestrator';
  if v_coord is distinct from 'coordinator' then raise exception 'T168-U14: seeded coordinator row lost its role (got %)', v_coord; end if;
  if v_part is distinct from 'participant' then raise exception 'T168-U14: seeded participant row lost its role (got %)', v_part; end if;
  if v_status is distinct from 'active' then raise exception 'T168-U14: seeded coordinator row lost its status (got %)', v_status; end if;
end $$;
\echo 'T168-U14 PASS: pre-168 seeded rows kept their roles (coordinator + participant)'

-- ── T168-U15: قيم غير مسموح بها مرفوضة إدراجًا وتحديثًا ────────────────────
-- 'reviewer'/'assignee'/'collaborator' أدوار إسناد مهام (ai_task_assignments)
-- وليست أدوار مشاركين — فالقيد يرفضها هنا؛ و'admin'/'' مرفوضتان كذلك.
do $$
begin
  insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
  values ('c0000000-0000-0000-0000-000000000001', null, 'k-reviewer', 'reviewer');
  raise exception 'T168-U15: role=reviewer insert succeeded';
exception when check_violation then null; end $$;
do $$
begin
  insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
  values ('c0000000-0000-0000-0000-000000000001', null, 'k-assignee', 'assignee');
  raise exception 'T168-U15: role=assignee insert succeeded';
exception when check_violation then null; end $$;
do $$
begin
  insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
  values ('c0000000-0000-0000-0000-000000000001', null, 'k-collab', 'collaborator');
  raise exception 'T168-U15: role=collaborator insert succeeded';
exception when check_violation then null; end $$;
do $$
begin
  insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
  values ('c0000000-0000-0000-0000-000000000001', null, 'k-admin', 'admin');
  raise exception 'T168-U15: role=admin insert succeeded';
exception when check_violation then null; end $$;
do $$
begin
  insert into public.ai_session_participants (session_id, agent_id, agent_key, role)
  values ('c0000000-0000-0000-0000-000000000001', null, 'k-empty', '');
  raise exception 'T168-U15: empty role insert succeeded';
exception when check_violation then null; end $$;
do $$
begin
  update public.ai_session_participants set role = 'reviewer'
    where session_id = 'c0000000-0000-0000-0000-000000000001' and agent_key = 'hermes-agent';
  raise exception 'T168-U15: update to role=reviewer succeeded';
exception when check_violation then null; end $$;
\echo 'T168-U15 PASS: disallowed roles rejected on INSERT and UPDATE (reviewer/assignee/collaborator/admin/empty)'

-- ── RLS A/B (§5): بذر صفوف عبر-فريق للقراءة ───────────────────────────────
-- researcher الآن أبوه muse (B)؛ وwriter أبوه muse (B)؛ وhermes→analyst (A) جديد.
insert into public.ai_agent_relationships
  (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000006',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');

-- ── T168-R1: المالك A يرى صفوفه فقط (علاقات + إعدادات) ────────────────────
begin;
set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare v_rel integer; v_set integer;
begin
  select count(*) into v_rel from public.ai_agent_relationships;
  select count(*) into v_set from public.ai_agent_team_settings;
  if v_rel <> 4 then raise exception 'T168-R1: A must see 4 relationships (2 ended history + 2 active), got %', v_rel; end if;
  if v_set <> 1 then raise exception 'T168-R1: A must see 1 team_settings row, got %', v_set; end if;
end $$;
rollback;
\echo 'T168-R1 PASS: owner A sees only own rows'

-- ── T168-R2: المالك B يرى صفوفه فقط ───────────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$
declare v_rel integer; v_set integer;
begin
  select count(*) into v_rel from public.ai_agent_relationships;
  select count(*) into v_set from public.ai_agent_team_settings;
  if v_rel <> 2 then raise exception 'T168-R2: B must see 2 relationships, got %', v_rel; end if;
  if v_set <> 1 then raise exception 'T168-R2: B must see 1 team_settings row, got %', v_set; end if;
end $$;
rollback;
\echo 'T168-R2 PASS: owner B sees only own rows (cross-team denial)'

-- ── T168-R3: الإداري يرى الكل ─────────────────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
do $$
declare v_rel integer; v_set integer;
begin
  select count(*) into v_rel from public.ai_agent_relationships;
  select count(*) into v_set from public.ai_agent_team_settings;
  if v_rel <> 6 then raise exception 'T168-R3: admin must see 6 relationships, got %', v_rel; end if;
  if v_set <> 2 then raise exception 'T168-R3: admin must see 2 team_settings rows, got %', v_set; end if;
end $$;
rollback;
\echo 'T168-R3 PASS: admin sees all rows'

-- ── T168-R4: المجهول (anon بلا JWT) يرى صفر صفوف ──────────────────────────
begin;
set local role anon;
do $$
declare v_rel integer; v_set integer;
begin
  select count(*) into v_rel from public.ai_agent_relationships;
  select count(*) into v_set from public.ai_agent_team_settings;
  if v_rel <> 0 then raise exception 'T168-R4: anon must see 0 relationships, got %', v_rel; end if;
  if v_set <> 0 then raise exception 'T168-R4: anon must see 0 team_settings rows, got %', v_set; end if;
end $$;
rollback;
\echo 'T168-R4 PASS: anon sees 0 rows'

-- ── T168-R5: الكتابة المباشرة من المستخدم مرفوضة (بلا سياسة كتابة — §5) ────
begin;
set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
begin
  insert into public.ai_agent_relationships
    (parent_agent_id, child_agent_id, owner_id, created_by)
  values ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T168-R5: direct INSERT by user succeeded';
exception when insufficient_privilege then null; end $$;
-- ملاحظة Postgres: UPDATE/DELETE بلا سياسة لا يرفعان خطأً بل يؤثران في
-- صفر صفوف (بخلاف INSERT الذي يرفع 42501) — فيُثبَّت هنا عدد الصفوف.
do $$
declare v_n integer;
begin
  update public.ai_agent_team_settings set max_children = 7
    where parent_agent_id = 'a0000000-0000-0000-0000-000000000001';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T168-R5: direct UPDATE by user affected % rows', v_n; end if;
  if exists (select 1 from public.ai_agent_team_settings
      where parent_agent_id = 'a0000000-0000-0000-0000-000000000001' and max_children = 7) then
    raise exception 'T168-R5: direct UPDATE by user changed data';
  end if;
end $$;
do $$
declare v_n integer;
begin
  delete from public.ai_agent_relationships
    where child_agent_id = 'a0000000-0000-0000-0000-000000000006';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T168-R5: direct DELETE by user affected % rows', v_n; end if;
end $$;
rollback;
\echo 'T168-R5 PASS: direct user writes rejected (service_role only)'

-- ── T168-R6: الإداري أيضًا بلا كتابة مباشرة (الكتابة service_role فقط) ─────
begin;
set local role authenticated;
set local request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
do $$
begin
  insert into public.ai_agent_team_settings (parent_agent_id, owner_id)
  values ('a0000000-0000-0000-0000-000000000003', '33333333-3333-3333-3333-333333333333');
  raise exception 'T168-R6: direct INSERT by admin succeeded';
exception when insufficient_privilege then null; end $$;
do $$
declare v_n integer;
begin
  -- UPDATE بلا سياسة يؤثر في صفر صفوف (لا يرفع خطأً) — راجع ملاحظة R5.
  update public.ai_agent_team_settings set max_children = 9
    where parent_agent_id = 'a0000000-0000-0000-0000-000000000001';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T168-R6: direct UPDATE by admin affected % rows', v_n; end if;
end $$;
rollback;
\echo 'T168-R6 PASS: admin has no direct write either (service_role only)'

-- ── T168-R7: service_role يكتب (يتجاوز RLS بالتصميم — BYPASSRLS محليًا) ───
begin;
set local role service_role;
insert into public.ai_agent_relationships
  (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
rollback;
\echo 'T168-R7 PASS: service_role writes (BYPASSRLS, as in Supabase)'

-- ── T168-U16: nullability عمود ai_session_participants.role (§0.2) ─────────
-- العمود NOT NULL من 164 (ليس من 168) — وهذا مستقل عن nullable أعمدة FK
-- في المانع 1. إدراج NULL مرفوض 23502؛ وتحديث صف قائم إلى NULL مرفوض
-- والصف يبقى coordinator؛ وحذف الدور عند الإدراج يعطي participant.
do $$
begin
  insert into public.ai_session_participants (session_id, agent_id, agent_key, role, status)
  values ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000006', 'null-role', NULL, 'active');
  raise exception 'T168-U16: NULL role insert succeeded';
exception when not_null_violation then null; end $$;
do $$
begin
  update public.ai_session_participants set role = NULL
    where session_id = 'c0000000-0000-0000-0000-000000000002' and agent_key = 'orchestrator';
  raise exception 'T168-U16: update to NULL role succeeded';
exception when not_null_violation then null; end $$;
do $$
declare v text;
begin
  select role into v from public.ai_session_participants
    where session_id = 'c0000000-0000-0000-0000-000000000002' and agent_key = 'orchestrator';
  if v is distinct from 'coordinator' then raise exception 'T168-U16: seeded coordinator row lost its role (got %)', v; end if;
end $$;
insert into public.ai_session_participants (session_id, agent_id, agent_key, status)
values ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000006', 'default-role', 'active');
do $$
declare v text;
begin
  select role into v from public.ai_session_participants
    where session_id = 'c0000000-0000-0000-0000-000000000001' and agent_key = 'default-role';
  if v is distinct from 'participant' then raise exception 'T168-U16: omitted role must default to participant, got %', v; end if;
end $$;
\echo 'T168-U16 PASS: role NOT NULL (23502 on INSERT/UPDATE to NULL; default participant)'

-- ── T168-U17: حذف Parent مرفوض مع علاقة — والإنهاء لا يرفع الحجب (قرار (ب)) ─
-- البديل (ب): NOT NULL + ON DELETE RESTRICT. RESTRICT يفحص وجود صف يشير إلى
-- الوكيل لا حالته — فالإنهاء الصريح وحده لا يرفع الحجب (مثبت تنفيذًا
-- 2026-12-03 بسكربت مستقل قبل كتابة هذا الاختبار: حذف بعد الإنهاء → 23503
-- مجددًا). والطريق الوحيد لحذف الوكيل هو حذف صفوف علاقاته أولًا — وهذا
-- يمحو التاريخ (ثمن (ب) الموثق في HYBRID_FK_REWRITE_B_REPORT.md).
insert into public.ai_agents (id, slug, name, type, status)
values ('a0000000-0000-0000-0000-000000000007', 'del-parent', 'Del Parent', 'sub_agent', 'stopped'),
       ('a0000000-0000-0000-0000-000000000008', 'del-child', 'Del Child', 'sub_agent', 'stopped');
insert into public.ai_agent_relationships (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000007', 'a0000000-0000-0000-0000-000000000008',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
-- 1) حذف الأب مع علاقة نشطة → 23503.
do $$
begin
  delete from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000007';
  raise exception 'T168-U17: parent delete with active relationship succeeded';
exception when foreign_key_violation then null; end $$;
-- 2) الوكيلان والصف بقوا سليمة بكلا المعرفين.
do $$
declare r record;
begin
  select * into r from public.ai_agent_relationships
    where child_agent_id = 'a0000000-0000-0000-0000-000000000008';
  if r.id is null then raise exception 'T168-U17: relationship row vanished after refused delete'; end if;
  if r.parent_agent_id is distinct from 'a0000000-0000-0000-0000-000000000007' then raise exception 'T168-U17: parent_agent_id changed'; end if;
  if r.child_agent_id is distinct from 'a0000000-0000-0000-0000-000000000008' then raise exception 'T168-U17: child_agent_id changed'; end if;
  if r.status is distinct from 'active' then raise exception 'T168-U17: row must still be active, got %', r.status; end if;
end $$;
-- 3) إنهاء صريح للعلاقة.
update public.ai_agent_relationships
  set status = 'ended', ended_at = now(), ended_reason = 'agent_deleted'
  where parent_agent_id = 'a0000000-0000-0000-0000-000000000007'
    and child_agent_id = 'a0000000-0000-0000-0000-000000000008'
    and status = 'active';
-- 4) حذف الأب بعد الإنهاء → ما زال 23503 (الإنهاء لا يرفع حجب RESTRICT).
do $$
begin
  delete from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000007';
  raise exception 'T168-U17: parent delete after ending succeeded (RESTRICT must still block)';
exception when foreign_key_violation then null; end $$;
-- 5) الصف بقي بكلا المعرفين منتهيًا.
do $$
declare r record;
begin
  select * into r from public.ai_agent_relationships
    where child_agent_id = 'a0000000-0000-0000-0000-000000000008';
  if r.id is null then raise exception 'T168-U17: relationship row vanished after refused delete'; end if;
  if r.parent_agent_id is distinct from 'a0000000-0000-0000-0000-000000000007' then raise exception 'T168-U17: parent_agent_id changed'; end if;
  if r.child_agent_id is distinct from 'a0000000-0000-0000-0000-000000000008' then raise exception 'T168-U17: child_agent_id changed'; end if;
  if r.status is distinct from 'ended' then raise exception 'T168-U17: row must be ended, got %', r.status; end if;
  if r.ended_reason is distinct from 'agent_deleted' then raise exception 'T168-U17: ended_reason must be agent_deleted, got %', r.ended_reason; end if;
  if r.ended_at is null then raise exception 'T168-U17: ended_at must be set'; end if;
end $$;
-- 6) الطريق الوحيد لحذف الأب: حذف صف العلاقة أولًا (وهذا يمحو التاريخ).
delete from public.ai_agent_relationships
  where parent_agent_id = 'a0000000-0000-0000-0000-000000000007'
    and child_agent_id = 'a0000000-0000-0000-0000-000000000008';
delete from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000007';
do $$
begin
  if exists (select 1 from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000007') then
    raise exception 'T168-U17: parent agent still exists after row deletion';
  end if;
  if not exists (select 1 from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000008') then
    raise exception 'T168-U17: child agent vanished';
  end if;
end $$;
-- 7) الطفل الباقي يستطيع أبًا جديدًا فورًا.
insert into public.ai_agent_relationships (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000008',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
\echo 'T168-U17 PASS: parent delete refused (23503) with active row AND after ending — only row deletion unblocks (history erased) + child re-parents'

-- ── T168-U18: حذف Child مرفوض مع علاقة — والإنهاء لا يرفع الحجب (قرار (ب)) ──
-- نفس نمط U17 للابن: الرفض 23503 مع علاقة نشطة، ثم الرفض مجددًا بعد الإنهاء
-- الصريح، والصف يبقى بكلا المعرفين منتهيًا؛ والطريق الوحيد لحذف الابن هو
-- حذف صف العلاقة أولًا (يمحو التاريخ)؛ ثم الأب الباقي يأخذ ابنًا جديدًا.
insert into public.ai_agents (id, slug, name, type, status)
values ('a0000000-0000-0000-0000-000000000009', 'del-parent-2', 'Del Parent 2', 'sub_agent', 'stopped'),
       ('a0000000-0000-0000-0000-000000000010', 'del-child-2', 'Del Child 2', 'sub_agent', 'stopped'),
       ('a0000000-0000-0000-0000-000000000011', 'del-child-3', 'Del Child 3', 'sub_agent', 'stopped');
insert into public.ai_agent_relationships (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000009', 'a0000000-0000-0000-0000-000000000010',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
-- 1) حذف الابن مع علاقة نشطة → 23503.
do $$
begin
  delete from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000010';
  raise exception 'T168-U18: child delete with active relationship succeeded';
exception when foreign_key_violation then null; end $$;
-- 2) الوكيلان والصف بقوا بكلا المعرفين.
do $$
declare r record;
begin
  select * into r from public.ai_agent_relationships
    where parent_agent_id = 'a0000000-0000-0000-0000-000000000009';
  if r.id is null then raise exception 'T168-U18: relationship row vanished after refused delete'; end if;
  if r.parent_agent_id is distinct from 'a0000000-0000-0000-0000-000000000009' then raise exception 'T168-U18: parent_agent_id changed'; end if;
  if r.child_agent_id is distinct from 'a0000000-0000-0000-0000-000000000010' then raise exception 'T168-U18: child_agent_id changed'; end if;
  if r.status is distinct from 'active' then raise exception 'T168-U18: row must still be active, got %', r.status; end if;
end $$;
-- 3) إنهاء صريح للعلاقة.
update public.ai_agent_relationships
  set status = 'ended', ended_at = now(), ended_reason = 'agent_deleted'
  where parent_agent_id = 'a0000000-0000-0000-0000-000000000009'
    and child_agent_id = 'a0000000-0000-0000-0000-000000000010'
    and status = 'active';
-- 4) حذف الابن بعد الإنهاء → ما زال 23503 (الإنهاء لا يرفع حجب RESTRICT).
do $$
begin
  delete from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000010';
  raise exception 'T168-U18: child delete after ending succeeded (RESTRICT must still block)';
exception when foreign_key_violation then null; end $$;
-- 5) الصف بقي بكلا المعرفين منتهيًا.
do $$
declare r record;
begin
  select * into r from public.ai_agent_relationships
    where parent_agent_id = 'a0000000-0000-0000-0000-000000000009';
  if r.id is null then raise exception 'T168-U18: relationship row vanished after refused delete'; end if;
  if r.parent_agent_id is distinct from 'a0000000-0000-0000-0000-000000000009' then raise exception 'T168-U18: parent_agent_id changed'; end if;
  if r.child_agent_id is distinct from 'a0000000-0000-0000-0000-000000000010' then raise exception 'T168-U18: child_agent_id changed'; end if;
  if r.status is distinct from 'ended' then raise exception 'T168-U18: row must be ended, got %', r.status; end if;
  if r.ended_reason is distinct from 'agent_deleted' then raise exception 'T168-U18: ended_reason must be agent_deleted, got %', r.ended_reason; end if;
  if r.ended_at is null then raise exception 'T168-U18: ended_at must be set'; end if;
end $$;
-- 6) الطريق الوحيد لحذف الابن: حذف صف العلاقة أولًا (يمحو التاريخ).
delete from public.ai_agent_relationships
  where parent_agent_id = 'a0000000-0000-0000-0000-000000000009'
    and child_agent_id = 'a0000000-0000-0000-0000-000000000010';
delete from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000010';
do $$
begin
  if exists (select 1 from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000010') then
    raise exception 'T168-U18: child agent still exists after row deletion';
  end if;
  if not exists (select 1 from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000009') then
    raise exception 'T168-U18: parent agent vanished';
  end if;
end $$;
-- 7) الأب الباقي يستطيع ابنًا جديدًا.
insert into public.ai_agent_relationships (parent_agent_id, child_agent_id, owner_id, created_by)
values ('a0000000-0000-0000-0000-000000000009', 'a0000000-0000-0000-0000-000000000011',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
\echo 'T168-U18 PASS: child delete refused (23503) with active row AND after ending — only row deletion unblocks (history erased) + parent takes a new child'

\echo 'HYBRID-168-ALL-PASS'
