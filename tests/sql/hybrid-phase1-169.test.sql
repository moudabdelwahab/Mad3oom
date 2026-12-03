-- ============================================================================
-- hybrid-phase1-169.test.sql — اختبارات الهجرة 169 (صلاحيات الوكلاء الـ12)
-- ============================================================================
-- المستويات (§13.2 — ما ينطبق على 169 في Phase 1): وحدة (CHECK الـ12 /
-- UNIQUE / الفهرس الجزئي F2 / انتهاء F12 / FKs — طبقة قاعدة البيانات
-- لمنع المنح الذاتي §5.3) + RLS A/B (§5).
--
-- ما لا يُختبر هنا (ليس في Phase 1): إجراء grant_agent_permission نفسه
-- (Phase 2 — طبقتا الإجراء والتفويض من §5.3)، وفحص الانتهاء الحي في كل
-- قرار (runtime Phase 2 — هنا يُثبَّت مسند الحيوية SQL فقط)، ومنح بنطاق
-- فريق آخر → 403 (authorizeGrant — Phase 2؛ والقيد على مستوى قاعدة
-- البيانات موثَّق كحدّ في T169-P13 أدناه).
--
-- التشغيل المحلي فقط (بعد 168 + grants — راجع tests/hybrid-phase1-local-db.sh).
-- بلا JWTs وبلا أسرار. كل كتلة DO ترفع استثناءً عند الفشل.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

-- ── T169-P1: الصلاحيات الـ12 حرفيًا (§4) تُقبل كلها ─────────────────────────
do $$
declare
  perms text[] := array[
    'agent.create_child','agent.read_child','agent.update_child',
    'agent.pause_child','agent.delete_child','agent.delegate',
    'agent.receive_delegation','agent.communicate',
    'agent.access_memory','agent.access_conversations',
    'agent.use_tools','agent.manage_budget'];
  p text;
begin
  foreach p in array perms loop
    insert into public.ai_agent_permissions
      (agent_id, scope_agent_id, permission, owner_id, granted_by)
    values ('a0000000-0000-0000-0000-000000000004', null, p,
            '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  end loop;
  if (select count(*) from public.ai_agent_permissions
       where agent_id = 'a0000000-0000-0000-0000-000000000004') <> 12 then
    raise exception 'T169-P1: expected 12 permission rows';
  end if;
end $$;
\echo 'T169-P1 PASS: all 12 permissions accepted verbatim'

-- ── T169-P2: صلاحية خارج الـ12 مرفوضة (CHECK) ─────────────────────────────
do $$
begin
  insert into public.ai_agent_permissions
    (agent_id, permission, owner_id, granted_by)
  values ('a0000000-0000-0000-0000-000000000004', 'agent.fly_to_moon',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T169-P2: 13th permission insert succeeded';
exception when check_violation then null; end $$;
\echo 'T169-P2 PASS: permission outside the 12 rejected by CHECK'

-- ── T169-P3: منح مكرر (وكيل، نطاق، صلاحية) مرفوض (UNIQUE) ─────────────────
insert into public.ai_agent_permissions
  (agent_id, scope_agent_id, permission, owner_id, granted_by)
values ('a0000000-0000-0000-0000-000000000006', 'a0000000-0000-0000-0000-000000000005', 'agent.delegate',
        '22222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222');
do $$
begin
  insert into public.ai_agent_permissions
    (agent_id, scope_agent_id, permission, owner_id, granted_by)
  values ('a0000000-0000-0000-0000-000000000006', 'a0000000-0000-0000-0000-000000000005', 'agent.delegate',
          '22222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222');
  raise exception 'T169-P3: duplicate grant insert succeeded';
exception when unique_violation then null; end $$;
\echo 'T169-P3 PASS: duplicate (agent, scope, permission) rejected by UNIQUE'

-- ── T169-P4: منحان بلا نطاق لنفس (وكيل، صلاحية) مرفوض (الفهرس الجزئي F2) ───
-- (P1 زرع already agent.delegate بلا نطاق لـ researcher — الثاني يجب أن يفشل،
-- رغم أن UNIQUE العادي يمرّر NULLs كمتمايزة.)
do $$
begin
  insert into public.ai_agent_permissions
    (agent_id, scope_agent_id, permission, owner_id, granted_by)
  values ('a0000000-0000-0000-0000-000000000004', null, 'agent.delegate',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T169-P4: second unscoped grant insert succeeded';
exception when unique_violation then null; end $$;
\echo 'T169-P4 PASS: second unscoped grant rejected by partial unique index (F2)'

-- ── T169-P5: النطاقان المختلفان صفان منفصلان مسموحان ───────────────────────
insert into public.ai_agent_permissions
  (agent_id, scope_agent_id, permission, owner_id, granted_by)
values ('a0000000-0000-0000-0000-000000000006', 'a0000000-0000-0000-0000-000000000004', 'agent.read_child',
        '22222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222'),
       ('a0000000-0000-0000-0000-000000000006', 'a0000000-0000-0000-0000-000000000005', 'agent.read_child',
        '22222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222');
\echo 'T169-P5 PASS: same permission with two different scopes allowed as separate rows'

-- ── T169-P6: الانتهاء الافتراضي = created_at + 90 يومًا (F12/D12) ──────────
insert into public.ai_agent_permissions
  (agent_id, scope_agent_id, permission, owner_id, granted_by)
values ('a0000000-0000-0000-0000-000000000005', null, 'agent.communicate',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
do $$
declare r record;
begin
  select * into r from public.ai_agent_permissions
    where agent_id = 'a0000000-0000-0000-0000-000000000005' and permission = 'agent.communicate';
  if r.expires_at is null then raise exception 'T169-P6: expires_at default must not be null'; end if;
  if r.expires_at <> r.created_at + interval '90 days' then
    raise exception 'T169-P6: expires_at must equal created_at + 90 days, got % vs %', r.expires_at, r.created_at;
  end if;
end $$;
\echo 'T169-P6 PASS: default expiry is created_at + 90 days (F12)'

-- ── T169-P7: تاريخ انتهاء صريح يُحترم ──────────────────────────────────────
insert into public.ai_agent_permissions
  (agent_id, scope_agent_id, permission, owner_id, granted_by, expires_at)
values ('a0000000-0000-0000-0000-000000000005', null, 'agent.delegate',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111',
        now() + interval '30 days');
do $$
declare v timestamptz;
begin
  select expires_at into v from public.ai_agent_permissions
    where agent_id = 'a0000000-0000-0000-0000-000000000005' and permission = 'agent.delegate';
  if v is null or v < now() + interval '29 days' or v > now() + interval '31 days' then
    raise exception 'T169-P7: explicit expires_at not respected, got %', v;
  end if;
end $$;
\echo 'T169-P7 PASS: explicit expires_at respected'

-- ── T169-P8: المنح الذاتي مستحيل على مستوى قاعدة البيانات (§5.3 طبقة 2) ────
-- granted_by بقيمة uuid وكيل (ليست في auth.users) → FK violation.
do $$
begin
  insert into public.ai_agent_permissions
    (agent_id, permission, owner_id, granted_by)
  values ('a0000000-0000-0000-0000-000000000005', 'agent.create_child',
          '11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000004');
  raise exception 'T169-P8: grant with agent uuid as granted_by succeeded';
exception when foreign_key_violation then null; end $$;
do $$
begin
  insert into public.ai_agent_permissions
    (agent_id, permission, owner_id, granted_by)
  values ('a0000000-0000-0000-0000-000000000005', 'agent.update_child',
          'a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111');
  raise exception 'T169-P8: grant with agent uuid as owner_id succeeded';
exception when foreign_key_violation then null; end $$;
\echo 'T169-P8 PASS: granted_by/owner_id must be human auth.users rows (FK)'

-- ── T169-P9: FKs على agent_id / scope_agent_id ─────────────────────────────
do $$
begin
  insert into public.ai_agent_permissions
    (agent_id, permission, owner_id, granted_by)
  values ('a0000000-0000-0000-0000-000000000099', 'agent.delegate',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T169-P9: grant for unknown agent succeeded';
exception when foreign_key_violation then null; end $$;
do $$
begin
  insert into public.ai_agent_permissions
    (agent_id, scope_agent_id, permission, owner_id, granted_by)
  values ('a0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000099', 'agent.read_child',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T169-P9: grant with unknown scope agent succeeded';
exception when foreign_key_violation then null; end $$;
\echo 'T169-P9 PASS: agent_id/scope_agent_id must be real ai_agents rows (FK)'

-- ── T169-P10: حذف وكيل يحذف منحه (ON DELETE CASCADE) ───────────────────────
insert into public.ai_agents (id, slug, name, type, status)
values ('a0000000-0000-0000-0000-000000000007', 'temp-agent', 'Temp', 'sub_agent', 'stopped');
insert into public.ai_agent_permissions
  (agent_id, permission, owner_id, granted_by)
values ('a0000000-0000-0000-0000-000000000007', 'agent.delegate',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
delete from public.ai_agents where id = 'a0000000-0000-0000-0000-000000000007';
do $$
declare v integer;
begin
  select count(*) into v from public.ai_agent_permissions
    where agent_id = 'a0000000-0000-0000-0000-000000000007';
  if v <> 0 then raise exception 'T169-P10: grants survived agent delete (% left)', v; end if;
end $$;
\echo 'T169-P10 PASS: deleting an agent cascades its grants'

-- ── T169-P11: مسند حيوية المنح — المنتهي = بلا صلاحية (قاعدة Phase 2) ──────
insert into public.ai_agent_permissions
  (agent_id, scope_agent_id, permission, owner_id, granted_by, expires_at)
values ('a0000000-0000-0000-0000-000000000005', null, 'agent.read_child',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111',
        now() - interval '1 day');
do $$
declare v_live boolean; v_dead boolean;
begin
  select (expires_at is null or expires_at > now()) into v_live
    from public.ai_agent_permissions
    where agent_id = 'a0000000-0000-0000-0000-000000000005' and permission = 'agent.delegate';
  select (expires_at is null or expires_at > now()) into v_dead
    from public.ai_agent_permissions
    where agent_id = 'a0000000-0000-0000-0000-000000000005' and permission = 'agent.read_child';
  if v_live is not true then raise exception 'T169-P11: live grant predicate must be true'; end if;
  if v_dead is not false then raise exception 'T169-P11: expired grant predicate must be false'; end if;
end $$;
\echo 'T169-P11 PASS: liveness predicate (expires_at > now()) distinguishes live/expired grants'

-- ── T169-P12: RLS مفعّلة + سياسة SELECT للمالك/الإداري فقط (§5) ────────────
do $$
declare v_rls boolean; v_pol integer;
begin
  select rowsecurity into v_rls from pg_tables
    where schemaname = 'public' and tablename = 'ai_agent_permissions';
  select count(*) into v_pol from pg_policies
    where schemaname = 'public' and tablename = 'ai_agent_permissions'
      and policyname = 'Hub owners read permissions' and cmd = 'SELECT';
  if v_rls is not true then raise exception 'T169-P12: RLS not enabled'; end if;
  if v_pol <> 1 then raise exception 'T169-P12: SELECT policy missing (% found)', v_pol; end if;
end $$;
\echo 'T169-P12 PASS: RLS enabled with owner-or-admin SELECT policy only'

-- ── T169-P13 (موثَّق كحدّ): نطاق فريق آخر يُقبل تخزينًا — الرفض runtime ─────
-- قاعدة البيانات لا تعرف «فريق» المنح — فحص authorizeGrant (Phase 2، §5.3
-- طبقة 3) هو الذي يرفض منح بنطاق فريق آخر بـ 403. هنا يُثبَّت أن الصف
-- يُخزَّن (بلا ادعاء حماية)، وأن الفحص الحي يقع على عاتق Phase 2.
insert into public.ai_agent_permissions
  (agent_id, scope_agent_id, permission, owner_id, granted_by)
values ('a0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000006', 'agent.communicate',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
delete from public.ai_agent_permissions
  where agent_id = 'a0000000-0000-0000-0000-000000000004'
    and scope_agent_id = 'a0000000-0000-0000-0000-000000000006'
    and permission = 'agent.communicate';
\echo 'T169-P13 NOTE: cross-team scope storable at DB level; refusal is Phase 2 runtime (authorizeGrant)'

-- ── RLS A/B (§5): العدّاد المتوقع — A ‏15، B ‏3، admin ‏18 ─────────────────
-- A: ‏12 (P1) + ‏1 (P6) + ‏1 (P7) + ‏1 (P11)‏؛ B: ‏1 (P3) + ‏2 (P5)‏.
begin;
set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare v integer;
begin
  select count(*) into v from public.ai_agent_permissions;
  if v <> 15 then raise exception 'T169-R1: A must see 15 grants, got %', v; end if;
end $$;
rollback;
\echo 'T169-R1 PASS: owner A sees only own grants (15)'
begin;
set local role authenticated;
set local request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$
declare v integer;
begin
  select count(*) into v from public.ai_agent_permissions;
  if v <> 3 then raise exception 'T169-R2: B must see 3 grants, got %', v; end if;
end $$;
rollback;
\echo 'T169-R2 PASS: owner B sees only own grants (3) — cross-team denial'
begin;
set local role authenticated;
set local request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
do $$
declare v integer;
begin
  select count(*) into v from public.ai_agent_permissions;
  if v <> 18 then raise exception 'T169-R3: admin must see 18 grants, got %', v; end if;
end $$;
rollback;
\echo 'T169-R3 PASS: admin sees all grants (18)'
begin;
set local role anon;
do $$
declare v integer;
begin
  select count(*) into v from public.ai_agent_permissions;
  if v <> 0 then raise exception 'T169-R4: anon must see 0 grants, got %', v; end if;
end $$;
rollback;
\echo 'T169-R4 PASS: anon sees 0 grants'
begin;
set local role authenticated;
set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
begin
  insert into public.ai_agent_permissions
    (agent_id, permission, owner_id, granted_by)
  values ('a0000000-0000-0000-0000-000000000006', 'agent.manage_budget',
          '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
  raise exception 'T169-R5: direct INSERT by user succeeded';
exception when insufficient_privilege then null; end $$;
do $$
declare v_n integer;
begin
  -- DELETE بلا سياسة يؤثر في صفر صفوف (لا يرفع خطأً) — راجع ملاحظة 168/R5.
  delete from public.ai_agent_permissions where permission = 'agent.delegate';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T169-R5: direct DELETE by user affected % rows', v_n; end if;
end $$;
rollback;
\echo 'T169-R5 PASS: direct user writes rejected (service_role only)'
begin;
set local role authenticated;
set local request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
do $$
declare v_n integer;
begin
  -- UPDATE بلا سياسة يؤثر في صفر صفوف (لا يرفع خطأً) — راجع ملاحظة 168/R5.
  update public.ai_agent_permissions set expires_at = now() + interval '365 days'
    where permission = 'agent.delegate';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'T169-R6: direct UPDATE by admin affected % rows', v_n; end if;
end $$;
rollback;
\echo 'T169-R6 PASS: admin has no direct write either (service_role only)'
begin;
set local role service_role;
insert into public.ai_agent_permissions
  (agent_id, permission, owner_id, granted_by)
values ('a0000000-0000-0000-0000-000000000005', 'agent.manage_budget',
        '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111');
rollback;
\echo 'T169-R7 PASS: service_role writes (BYPASSRLS, as in Supabase)'

\echo 'HYBRID-169-ALL-PASS'
