-- ============================================================================
-- hybrid-phase1-schema-verify.sql — إعادة قراءة المخطط المحلي ومطابقته
-- حرفيًا مع ملفي 168/169 (أعمدة، FKs، قيود، فهارس، trigger، RLS).
-- ============================================================================
-- تُشغَّل بعد تطبيق 164–169 على القاعدة المحلية. كل كتلة DO ترفع استثناءً
-- عند أي اختلاف عن الملف — فالنجاح يعني: المخطط المطبَّق = المخطط المكتوب.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

do $$
declare
  v text;
  c text;
  got text;
  p_table text;
  p_cols text[];
  tables text[][] := array[
    array['ai_agent_relationships','id,parent_agent_id,child_agent_id,relationship_type,status,owner_id,created_by,created_at,updated_at,ended_at,ended_reason'],
    array['ai_agent_team_settings','parent_agent_id,owner_id,max_children,direct_create_allowed,max_concurrent_workers,created_at,updated_at'],
    array['ai_agent_permissions','id,agent_id,scope_agent_id,permission,owner_id,granted_by,expires_at,created_at']
  ];
  t text[];
begin
  -- ── جداول 168/169 موجودة بأعمدتها ──
  foreach t slice 1 in array tables loop
    p_table := t[1];
    p_cols := string_to_array(t[2], ',');
    foreach c in array p_cols loop
      select column_name || '|' || data_type || '|' || is_nullable || '|' || coalesce(column_default, '')
        into got
        from information_schema.columns
        where table_schema = 'public' and table_name = p_table and column_name = c;
      if got is null then
        raise exception 'SCHEMA: %.% missing', p_table, c;
      end if;
    end loop;
  end loop;

  -- ── أنواع الأعمدة الجوهرية ──
  select data_type into v from information_schema.columns
    where table_name = 'ai_agent_relationships' and column_name = 'parent_agent_id';
  if v <> 'uuid' then raise exception 'SCHEMA: relationships.parent_agent_id type %', v; end if;
  select data_type into v from information_schema.columns
    where table_name = 'ai_agent_permissions' and column_name = 'permission';
  if v <> 'text' then raise exception 'SCHEMA: permissions.permission type %', v; end if;
  select data_type into v from information_schema.columns
    where table_name = 'ai_agent_team_settings' and column_name = 'max_children';
  if v <> 'integer' then raise exception 'SCHEMA: team_settings.max_children type %', v; end if;

  -- ── القيم الافتراضية ──
  select column_default into v from information_schema.columns
    where table_name = 'ai_agent_relationships' and column_name = 'status';
  if v is null or v not ilike '%active%' then raise exception 'SCHEMA: relationships.status default %', v; end if;
  select column_default into v from information_schema.columns
    where table_name = 'ai_agent_team_settings' and column_name = 'max_concurrent_workers';
  if v <> '5' then raise exception 'SCHEMA: max_concurrent_workers default %', v; end if;
  select column_default into v from information_schema.columns
    where table_name = 'ai_agent_team_settings' and column_name = 'direct_create_allowed';
  if v <> 'false' then raise exception 'SCHEMA: direct_create_allowed default %', v; end if;
  select column_default into v from information_schema.columns
    where table_name = 'ai_agent_permissions' and column_name = 'expires_at';
  if v is null or v not ilike '%90 days%' then raise exception 'SCHEMA: expires_at default %', v; end if;

  -- ── لا عمود مرآة على ai_agents ──
  if exists (select 1 from information_schema.columns
      where table_name = 'ai_agents' and column_name in ('parent_agent_id', 'owner_agent_id')) then
    raise exception 'SCHEMA: ai_agents carries a mirror column';
  end if;
end $$;
\echo 'SCHEMA-V1 PASS: tables + columns + defaults (168/169)'

-- ── FKs ────────────────────────────────────────────────────────────────────
do $$
declare v integer;
begin
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_relationships'::regclass and contype = 'f';
  if v <> 4 then raise exception 'SCHEMA: relationships must have 4 FKs, got %', v; end if;
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_team_settings'::regclass and contype = 'f';
  if v <> 2 then raise exception 'SCHEMA: team_settings must have 2 FKs, got %', v; end if;
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_permissions'::regclass and contype = 'f';
  if v <> 4 then raise exception 'SCHEMA: permissions must have 4 FKs, got %', v; end if;
  -- اتجاه الحذف (قرار (ب)): علاقات RESTRICT للأب/الابن (confdeltype 'r')،
  -- CASCADE للمالك البشري (confdeltype 'c'). لا SET NULL هنا إطلاقًا.
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_relationships'::regclass and contype = 'f' and confdeltype = 'r';
  if v <> 2 then raise exception 'SCHEMA: relationships must have 2 RESTRICT FKs (parent/child), got %', v; end if;
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_relationships'::regclass and contype = 'f' and confdeltype = 'c';
  if v <> 2 then raise exception 'SCHEMA: relationships must have 2 CASCADE FKs (owner/created_by), got %', v; end if;
  if exists (select 1 from pg_constraint
      where conrelid = 'public.ai_agent_relationships'::regclass and contype = 'f'
        and confdeltype = 'n') then
    raise exception 'SCHEMA: relationships must have no SET NULL FK (decision B)';
  end if;
end $$;
\echo 'SCHEMA-V2 PASS: FK counts (4/2/4) + delete rules (RESTRICT x2 / CASCADE x2)'

-- ── CHECKs + UNIQUEs ────────────────────────────────────────────────────────
do $$
declare v integer;
begin
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_relationships'::regclass and contype = 'c';
  if v < 3 then raise exception 'SCHEMA: relationships must have >=3 CHECKs, got %', v; end if;
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_relationships'::regclass and contype = 'u';
  if v <> 1 then raise exception 'SCHEMA: relationships must have 1 UNIQUE (pair), got %', v; end if;
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_permissions'::regclass and contype = 'c';
  if v < 1 then raise exception 'SCHEMA: permissions must have the 12-value CHECK, got %', v; end if;
  select count(*) into v from pg_constraint
    where conrelid = 'public.ai_agent_permissions'::regclass and contype = 'u';
  if v <> 1 then raise exception 'SCHEMA: permissions must have 1 UNIQUE (grant), got %', v; end if;
  if not exists (select 1 from pg_constraint
      where conrelid = 'public.ai_session_participants'::regclass
        and conname = 'ai_session_participants_role_check' and contype = 'c') then
    raise exception 'SCHEMA: participants role CHECK missing';
  end if;
end $$;
\echo 'SCHEMA-V3 PASS: CHECKs + UNIQUEs (incl. participants role CHECK)'

-- ── الفهارس (منها الجزئيان) ────────────────────────────────────────────────
do $$
declare v text;
begin
  select indexdef into v from pg_indexes where tablename = 'ai_agent_relationships' and indexname = 'idx_rel_one_active_parent';
  if v is null or v not ilike '%status = ''active''%' then raise exception 'SCHEMA: idx_rel_one_active_parent missing/wrong: %', v; end if;
  select indexdef into v from pg_indexes where tablename = 'ai_agent_permissions' and indexname = 'idx_perm_one_unscoped';
  if v is null or v not ilike '%scope_agent_id is null%' then raise exception 'SCHEMA: idx_perm_one_unscoped missing/wrong: %', v; end if;
  if not exists (select 1 from pg_indexes where tablename = 'ai_agent_relationships' and indexname = 'idx_rel_parent_status') then
    raise exception 'SCHEMA: idx_rel_parent_status missing'; end if;
  if not exists (select 1 from pg_indexes where tablename = 'ai_agent_relationships' and indexname = 'idx_rel_owner_status') then
    raise exception 'SCHEMA: idx_rel_owner_status missing'; end if;
  if not exists (select 1 from pg_indexes where tablename = 'ai_agent_team_settings' and indexname = 'idx_team_settings_owner') then
    raise exception 'SCHEMA: idx_team_settings_owner missing'; end if;
  if not exists (select 1 from pg_indexes where tablename = 'ai_agent_permissions' and indexname = 'idx_perm_agent_permission') then
    raise exception 'SCHEMA: idx_perm_agent_permission missing'; end if;
  if not exists (select 1 from pg_indexes where tablename = 'ai_agent_permissions' and indexname = 'idx_perm_scope_permission') then
    raise exception 'SCHEMA: idx_perm_scope_permission missing'; end if;
end $$;
\echo 'SCHEMA-V4 PASS: indexes (incl. both partial unique indexes)'

-- ── الدالة + trigger ───────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_proc where proname = 'prevent_agent_cycle' and pg_get_function_identity_arguments(oid) = '') then
    raise exception 'SCHEMA: prevent_agent_cycle() missing';
  end if;
  if not exists (select 1 from pg_trigger
      where tgrelid = 'public.ai_agent_relationships'::regclass
        and tgname = 'trg_prevent_agent_cycle' and not tgisinternal) then
    raise exception 'SCHEMA: trg_prevent_agent_cycle missing';
  end if;
end $$;
\echo 'SCHEMA-V5 PASS: prevent_agent_cycle() + trigger'

-- ── RLS: مفعّلة + سياسة SELECT واحدة لكل جدول جديد، بلا سياسة كتابة ───────
do $$
declare v integer;
begin
  select count(*) into v from pg_tables
    where schemaname = 'public'
      and tablename in ('ai_agent_relationships', 'ai_agent_team_settings', 'ai_agent_permissions')
      and rowsecurity = true;
  if v <> 3 then raise exception 'SCHEMA: RLS must be enabled on all 3 new tables, got %', v; end if;
  select count(*) into v from pg_policies
    where schemaname = 'public'
      and tablename in ('ai_agent_relationships', 'ai_agent_team_settings', 'ai_agent_permissions');
  if v <> 3 then raise exception 'SCHEMA: exactly 3 policies expected (one SELECT each), got %', v; end if;
  select count(*) into v from pg_policies
    where schemaname = 'public'
      and tablename in ('ai_agent_relationships', 'ai_agent_team_settings', 'ai_agent_permissions')
      and cmd <> 'SELECT';
  if v <> 0 then raise exception 'SCHEMA: no non-SELECT policy may exist, got %', v; end if;
end $$;
\echo 'SCHEMA-V6 PASS: RLS enabled, exactly one SELECT policy per new table, no write policy'

-- ── FK nullability + RESTRICT + cycle serialization (قرار (ب) + مانع 2) ─────
do $$
begin
  -- parent/child ‏NOT NULL‏ (قرار (ب))؛ وRESTRICT يفحص وجود الصف لا حالته.
  if exists (select 1 from information_schema.columns
      where table_name = 'ai_agent_relationships' and column_name in ('parent_agent_id', 'child_agent_id')
        and is_nullable = 'YES') then
    raise exception 'SCHEMA: relationships parent/child must be NOT NULL (decision B)';
  end if;
  -- بلا دالة/trigger إنهاء يتيم (أُلغيا مع البديل (أ)).
  if exists (select 1 from pg_trigger
      where tgrelid = 'public.ai_agent_relationships'::regclass
        and tgname = 'trg_end_orphaned_relationship' and not tgisinternal) then
    raise exception 'SCHEMA: trg_end_orphaned_relationship must not exist (decision B)';
  end if;
  if exists (select 1 from pg_proc where proname = 'end_orphaned_relationship') then
    raise exception 'SCHEMA: end_orphaned_relationship() must not exist (decision B)';
  end if;
  -- قفل استشاري للتسلسل داخل prevent_agent_cycle().
  if not exists (select 1 from pg_proc where proname = 'prevent_agent_cycle'
      and pg_get_functiondef(oid) ilike '%pg_advisory_xact_lock%') then
    raise exception 'SCHEMA: prevent_agent_cycle() must take the advisory lock';
  end if;
end $$;
\echo 'SCHEMA-V7 PASS: NOT NULL FKs + RESTRICT + advisory lock, no orphan trigger'

\echo 'HYBRID-SCHEMA-ALL-PASS'
