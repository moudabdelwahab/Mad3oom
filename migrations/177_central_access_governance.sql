-- ============================================================================
-- 177_central_access_governance.sql
-- Mad3oom Central Access & Governance — Phase 0-B foundation (DB layer only).
-- Spec: REPORT-V2 §2 (data model), §4 (scope/authorize), §5 (approval/token),
--       §6 (no-downgrade), §10 (lifecycle/audit/notifications).
-- Authorized by Mahmoud 2026-12-11. Coordinator applies after review + dry-run.
--
-- HARD CONSTRAINTS honoured here:
--   * No plan_features / subscription data is read for writing or modified.
--     Entitlement is evaluated read-only against live sources at call time.
--   * Agent Hub is seeded but product status='suspended' (D-5): no delegation
--     can be created on it and authorize() hard-denies it.
--   * Unproven operations (Phase 0-A W4) are seeded enabled=false; grant
--     creation rejects them and authorize() hard-denies them.
--   * Actor identity is ALWAYS auth.uid() (D-11). No RPC accepts a caller id.
--   * Writes happen only through SECURITY DEFINER RPCs. Direct INSERT/UPDATE/
--     DELETE on central_* is revoked from anon/authenticated (and, for the
--     audit log, from service_role too).
--   * Execution-token plaintext is never stored; only its SHA-256 hash, bound
--     at claim time by the requester (see central_execution_token_claim).
--
-- Context contract for central_authorize(p_product, p_action, p_context):
--   p_context may carry SUBJECT identifiers only (never actor identity):
--     subject_user_id uuid, subject_company_id uuid, subject_channel_id text,
--     subject_landlord_id uuid, subject_connection_id text,
--     resource_kind text, resource_id text, payload_hash text (optional,
--     used to surface an existing pending approval request).
--   Entitlement bindings need their subject: whatsapp/mcp.whatsapp.send/sie
--   need subject_user_id; hr/store/ihub need subject_company_id (or a
--   subject_user_id whose company can be derived server-side); aqar needs
--   subject_landlord_id. Missing subject = entitlement_denied (fail-closed).
--
-- Enforcement modes (central_products.enforcement_mode):
--   platform + whatsapp seed as 'enforce'; every other product seeds as
--   'monitor' until its Phase-3 wiring flips it via central_set_enforcement.
--   In monitor mode a would-be deny returns allowed=true with
--   decision='monitor_deny' and is audited — EXCEPT identity failure,
--   forbidden operations, suspended/no-auth-model products, unknown
--   operations and disabled (unproven) operations, which always deny.
--   Owner and self-subject fast paths preserve compatibility in enforce mode;
--   staff acting cross-subject without a delegation are denied (the point).
--
-- Idempotent-ish for dry-run safety: CREATE TABLE IF NOT EXISTS, seed INSERTs
-- ON CONFLICT DO NOTHING / WHERE NOT EXISTS, CREATE OR REPLACE functions.
-- Rollback: 177_central_access_governance.down.sql (refuses once used).
-- ============================================================================

begin;

-- ── 0) Prerequisites ────────────────────────────────────────────────────────
do $$
declare
  v_missing text[] := '{}';
  v_fn text;
begin
  if to_regclass('public.profiles') is null then v_missing := v_missing || 'table public.profiles'; end if;
  if to_regclass('public.permission_catalog') is null then v_missing := v_missing || 'table public.permission_catalog (migration 121)'; end if;
  if to_regclass('public.platform_authority') is null then v_missing := v_missing || 'table public.platform_authority (migration 038)'; end if;
  foreach v_fn in array array[
    'public.is_platform_owner()', 'public.is_platform_staff()',
    'public.account_is_active()', 'public.is_banned(uuid)',
    'public.step_up_fresh()', 'public.owned_feature_keys(uuid)',
    'public.company_has_feature(text)', 'public._feature_on(text)'
  ] loop
    if to_regprocedure(v_fn) is null then v_missing := v_missing || ('function ' || v_fn); end if;
  end loop;
  if array_length(v_missing, 1) is not null then
    raise exception '177 prerequisites missing: %', array_to_string(v_missing, ', ')
      using errcode = '42P01';
  end if;
end $$;

-- pgcrypto lives in schema extensions on live (mailbox migration 20261206150000).
do $$
begin
  begin
    create extension if not exists pgcrypto with schema extensions;
  exception when others then
    -- Already installed in another schema, or insufficient privilege in a
    -- dry-run replica: the digest/gen_random_bytes calls below resolve via
    -- the extensions schema on live; surface a notice, do not abort here.
    raise notice '177: pgcrypto create-extension skipped: %', sqlerrm;
  end;
end $$;

-- ── 1) permission_catalog: widen key regex to multi-segment + colon scopes ──
-- Existing check (121): key ~ '^[a-z_]+\.[a-z_]+$' — rejects
-- platform.users.view_basic and MCP scopes like tickets:read.
do $$
declare
  r record;
begin
  for r in
    select con.conname
      from pg_constraint con
     where con.conrelid = 'public.permission_catalog'::regclass
       and con.contype = 'c'
       and pg_get_constraintdef(con.oid) like '%~%'
       and con.conname <> 'permission_catalog_key_format_177'
  loop
    execute format('alter table public.permission_catalog drop constraint %I', r.conname);
  end loop;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.permission_catalog'::regclass
                    and conname = 'permission_catalog_key_format_177') then
    alter table public.permission_catalog
      add constraint permission_catalog_key_format_177
      check (key ~ '^[a-z][a-z0-9_]*([.:][a-z0-9_]+)+$');
  end if;
end $$;

comment on table public.permission_catalog is
  'Closed catalog of enforced actions. 121 seeded 9 keys; 177 adds one key per '
  'central operation (default_allowed=false, enforced_on=central:authorize_product_access) '
  'without overwriting the original 9. Keys are added by migration, never from UI.';

-- ── 2) Tables ───────────────────────────────────────────────────────────────

create table if not exists public.central_products (
  product_id       text primary key check (product_id ~ '^[a-z][a-z0-9_]*$'),
  name             text not null,
  name_ar          text,
  description      text,
  status           text not null default 'active'
                     check (status in ('active','beta','deprecated','suspended','no_own_auth_model')),
  enforcement_mode text not null default 'monitor'
                     check (enforcement_mode in ('monitor','enforce')),
  check_point      text,
  entitlement_source text,
  owner_user_id    uuid references public.profiles(id) on delete set null,
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
comment on table public.central_products is
  '177: product registry (13 rows). agent_hub suspended (D-5, no grants); '
  'hermes no_own_auth_model. enforcement_mode flips monitor->enforce per phase.';

create table if not exists public.central_operations (
  id                   uuid primary key default gen_random_uuid(),
  code                 text not null unique,
  product_id           text not null references public.central_products(product_id) on delete cascade,
  operation_key        text not null,
  permission_key       text not null references public.permission_catalog(key),
  label_ar             text,
  sensitivity          text not null default 'medium'
                         check (sensitivity in ('low','medium','high','critical','forbidden')),
  default_approval     text not null default 'direct'
                         check (default_approval in ('direct','approval_required','forbidden')),
  mandatory            boolean not null default false,
  requires_step_up     boolean not null default false,
  requires_entitlement boolean not null default false,
  is_destructive       boolean not null default false,
  enabled              boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (product_id, operation_key),
  check ((default_approval = 'forbidden') = (sensitivity = 'forbidden'))
);
comment on table public.central_operations is
  '177: one row per matrix operation (178). enabled=false = unproven in Phase 0-A; '
  'not grantable, authorize hard-denies. forbidden ops carry a catalog key too but '
  'can never be granted/approved (D-2).';
create index if not exists central_operations_product_idx on public.central_operations (product_id, sensitivity);
create index if not exists central_operations_permission_idx on public.central_operations (permission_key);

create table if not exists public.central_entitlement_bindings (
  id                 uuid primary key default gen_random_uuid(),
  operation_id       uuid not null references public.central_operations(id) on delete cascade,
  entitlement_key    text not null,
  entitlement_source text not null
                       check (entitlement_source in ('plan_features','platform_switch','company_override','sie_access','aqar_app_access','none')),
  subject_kind       text not null check (subject_kind in ('customer','company','landlord','none')),
  evaluation         text not null,
  required           boolean not null default true,
  binding_group      smallint not null default 0,
  notes              text,
  created_at         timestamptz not null default now(),
  unique (operation_id, entitlement_key, binding_group)
);
comment on table public.central_entitlement_bindings is
  '177: per-operation entitlement key (D-1). Same binding_group = OR alternatives; '
  'different groups = AND. No FK to plan_features by design; evaluated live, read-only. '
  'Store/ihub keys carry the D-9 NOT LIVE note for bundle.';
create index if not exists central_entitlement_bindings_key_idx on public.central_entitlement_bindings (entitlement_key);

create table if not exists public.central_approval_policies (
  id               uuid primary key default gen_random_uuid(),
  product_id       text not null references public.central_products(product_id) on delete cascade,
  operation_id     uuid references public.central_operations(id) on delete cascade,
  sensitivity_min  text check (sensitivity_min is null or sensitivity_min in ('low','medium','high','critical')),
  decision         text not null default 'direct'
                     check (decision in ('direct','approval_required','forbidden')),
  approver_user_id uuid references public.profiles(id) on delete set null,
  approvers        uuid[],
  min_approvals    smallint not null default 1 check (min_approvals >= 1),
  requires_step_up boolean not null default false,
  ttl_hours        smallint not null default 72 check (ttl_hours > 0 and ttl_hours <= 168),
  is_active        boolean not null default true,
  version          integer not null default 1,
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
comment on table public.central_approval_policies is
  '177: versioned approval policy. Resolution: operation policy -> product policy -> '
  'operation default_approval. Mandatory floors cannot be relaxed by policy (D-2/§6); '
  'central_approval_policy_set enforces no-downgrade.';
create unique index if not exists central_approval_policies_active_op_uidx
  on public.central_approval_policies (product_id, operation_id) where is_active and operation_id is not null;
create unique index if not exists central_approval_policies_active_product_uidx
  on public.central_approval_policies (product_id) where is_active and operation_id is null;
create index if not exists central_approval_policies_product_idx
  on public.central_approval_policies (product_id, is_active);

create table if not exists public.central_delegations (
  id                          uuid primary key default gen_random_uuid(),
  delegator_id                uuid not null references public.profiles(id),
  grantee_id                  uuid not null references public.profiles(id),
  product_id                  text not null references public.central_products(product_id),
  scope_company_id            uuid,
  scope_channel_id            text,
  scope_landlord_id           uuid,
  scope_connection_id         text,
  scope_resource_kind         text,
  scope_resource_id           text,
  scope_jsonb                 jsonb not null default '{}'::jsonb,
  scope_hash                  text not null,
  approval_policy_id          uuid references public.central_approval_policies(id) on delete set null,
  approval_mode               text check (approval_mode is null or approval_mode in ('direct','approval_required')),
  approver_user_id            uuid references public.profiles(id) on delete set null,
  alternate_approver_user_id  uuid references public.profiles(id) on delete set null,
  can_redelegate              boolean not null default false,
  max_redelegation_depth      smallint not null default 0 check (max_redelegation_depth >= 0),
  parent_delegation_id        uuid references public.central_delegations(id) on delete set null,
  redelegation_depth          smallint not null default 0 check (redelegation_depth >= 0),
  starts_at                   timestamptz not null default now(),
  ends_at                     timestamptz,
  is_permanent                boolean not null default false,
  status                      text not null default 'scheduled'
                                check (status in ('draft','scheduled','active','suspended','expired','revoked','renewed')),
  reason                      text not null check (char_length(btrim(reason)) >= 3),
  step_up_session_id          uuid,
  suspended_at                timestamptz,
  suspended_by                uuid references public.profiles(id) on delete set null,
  suspend_reason              text,
  revoked_at                  timestamptz,
  revoked_by                  uuid references public.profiles(id) on delete set null,
  revoke_reason               text,
  renewed_from_delegation_id  uuid references public.central_delegations(id) on delete set null,
  expiry_alert_7d_at          timestamptz,
  expiry_alert_24h_at         timestamptz,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  check (grantee_id <> delegator_id),
  check (ends_at is null or ends_at > starts_at),
  check (is_permanent = false or ends_at is null),
  check (is_permanent = true or ends_at is not null or status = 'draft'),
  check ((scope_resource_kind is null) = (scope_resource_id is null)),
  check (approver_user_id is null or approver_user_id <> grantee_id),
  check (alternate_approver_user_id is null or alternate_approver_user_id <> grantee_id)
);
comment on table public.central_delegations is
  '177: delegation header, one product per delegation. scope_jsonb/scope_hash are '
  'server-generated (central_build_scope), never client JSON. Stored status is a cache; '
  'authorize recomputes window+revocation at call time. approval_mode may only tighten.';
create index if not exists central_delegations_grantee_idx on public.central_delegations (grantee_id, product_id, status);
create index if not exists central_delegations_product_idx on public.central_delegations (product_id, status);
create index if not exists central_delegations_ends_idx on public.central_delegations (ends_at) where status in ('scheduled','active');
create index if not exists central_delegations_delegator_idx on public.central_delegations (delegator_id);
create index if not exists central_delegations_parent_idx on public.central_delegations (parent_delegation_id);
create index if not exists central_delegations_scope_hash_idx on public.central_delegations (scope_hash);
create index if not exists central_delegations_scope_gin on public.central_delegations using gin (scope_jsonb);

create table if not exists public.central_grants (
  id            uuid primary key default gen_random_uuid(),
  delegation_id uuid not null references public.central_delegations(id) on delete cascade,
  operation_id  uuid not null references public.central_operations(id),
  granted_at    timestamptz not null default now(),
  revoked_at    timestamptz,
  revoked_by    uuid references public.profiles(id) on delete set null,
  revoke_reason text,
  unique (delegation_id, operation_id)
);
comment on table public.central_grants is
  '177: operation lines of a delegation. Trigger enforces same-product, enabled, '
  'non-forbidden operations (defense in depth behind the create RPC).';
create index if not exists central_grants_operation_idx on public.central_grants (operation_id, delegation_id);

create table if not exists public.central_approval_requests (
  id                  uuid primary key default gen_random_uuid(),
  delegation_id       uuid not null references public.central_delegations(id),
  requester_id        uuid not null references public.profiles(id),
  product_id          text not null references public.central_products(product_id),
  operation_id        uuid not null references public.central_operations(id),
  operation_key       text not null,
  subject_user_id     uuid,
  subject_company_id  uuid,
  subject_channel_id  text,
  subject_landlord_id uuid,
  subject_connection_id text,
  payload             jsonb not null,
  payload_hash        text not null,
  scope_jsonb         jsonb not null default '{}'::jsonb,
  scope_hash          text not null,
  policy_id           uuid references public.central_approval_policies(id) on delete set null,
  policy_version      integer,
  reason              text not null check (char_length(btrim(reason)) >= 3),
  approver_user_id    uuid not null references public.profiles(id),
  alternate_approver_user_id uuid references public.profiles(id) on delete set null,
  status              text not null default 'requested'
                        check (status in ('requested','pending','approved','denied','expired','executed','failed','cancelled')),
  expires_at          timestamptz not null,
  alert_24h_sent_at   timestamptz,
  decided_by          uuid references public.profiles(id) on delete set null,
  decided_at          timestamptz,
  decision_note       text,
  execution_token_id  uuid,
  executed_at         timestamptz,
  execution_status    text check (execution_status is null or execution_status in ('success','failed')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (requester_id <> approver_user_id),
  check (alternate_approver_user_id is null or alternate_approver_user_id <> requester_id)
);
comment on table public.central_approval_requests is
  '177: approval request bound to delegation+operation+subjects+payload_hash+scope_hash. '
  '72h TTL (D-7), no auto-approval, no auto-extension, no silent rerouting.';
create index if not exists central_approval_requests_approver_idx on public.central_approval_requests (approver_user_id, status);
create index if not exists central_approval_requests_requester_idx on public.central_approval_requests (requester_id, created_at desc);
create index if not exists central_approval_requests_delegation_idx on public.central_approval_requests (delegation_id, status);
create index if not exists central_approval_requests_expires_idx on public.central_approval_requests (expires_at) where status = 'pending';
create index if not exists central_approval_requests_payload_hash_idx on public.central_approval_requests (payload_hash);

create table if not exists public.central_approvals (
  id                 uuid primary key default gen_random_uuid(),
  request_id         uuid not null references public.central_approval_requests(id),
  decided_by         uuid not null references public.profiles(id),
  decision           text not null check (decision in ('approved','denied')),
  note               text,
  step_up_session_id uuid,
  decided_at         timestamptz not null default now(),
  check (decision <> 'denied' or (note is not null and char_length(btrim(note)) >= 3))
);
comment on table public.central_approvals is
  '177: append-only decision records. UPDATE/DELETE rejected by trigger for every role.';
create index if not exists central_approvals_request_idx on public.central_approvals (request_id, decided_at desc);

create table if not exists public.central_execution_tokens (
  id                  uuid primary key default gen_random_uuid(),
  request_id          uuid not null unique references public.central_approval_requests(id),
  token_hash          text unique,
  product_id          text not null references public.central_products(product_id),
  operation_id        uuid not null references public.central_operations(id),
  operation_key       text not null,
  actor_id            uuid not null references public.profiles(id),
  subject_user_id     uuid,
  subject_company_id  uuid,
  subject_channel_id  text,
  subject_landlord_id uuid,
  subject_connection_id text,
  payload_hash        text not null,
  scope_hash          text not null,
  status              text not null default 'issued'
                        check (status in ('issued','consumed','expired','revoked','failed')),
  expires_at          timestamptz not null,
  issued_at           timestamptz not null default now(),
  claimed_at          timestamptz,
  consumed_at         timestamptz,
  consumed_by         uuid references public.profiles(id) on delete set null,
  mismatch_count      smallint not null default 0 check (mismatch_count >= 0),
  execution_id        uuid,
  execution_error     text
);
comment on table public.central_execution_tokens is
  '177: single-use execution binding (V2 §5). token_hash is NULL until the requester '
  'claims the token (central_execution_token_claim generates the plaintext, stores only '
  'its SHA-256, returns it once). The approver never sees the token.';
create index if not exists central_execution_tokens_actor_idx on public.central_execution_tokens (actor_id, status);
create index if not exists central_execution_tokens_expires_idx on public.central_execution_tokens (expires_at) where status = 'issued';

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.central_approval_requests'::regclass
                    and conname = 'central_approval_requests_execution_token_fk') then
    alter table public.central_approval_requests
      add constraint central_approval_requests_execution_token_fk
      foreign key (execution_token_id) references public.central_execution_tokens(id) on delete set null;
  end if;
end $$;

create table if not exists public.central_revocations (
  id                          uuid primary key default gen_random_uuid(),
  target_type                 text not null check (target_type in ('delegation','grant','execution_token','approval_request')),
  target_id                   uuid not null,
  revoked_by                  uuid not null references public.profiles(id),
  revoked_at                  timestamptz not null default now(),
  reason                      text not null check (char_length(btrim(reason)) >= 3),
  cascade_from_delegation_id  uuid references public.central_delegations(id) on delete set null
);
comment on table public.central_revocations is
  '177: explicit revocation events; authorize consults this table (indexed), not only '
  'stored status. Revocation rejects new invocations immediately (D-8).';
create index if not exists central_revocations_target_idx on public.central_revocations (target_type, target_id, revoked_at desc);
create index if not exists central_revocations_at_idx on public.central_revocations (revoked_at desc);

create table if not exists public.central_audit_log (
  id                 uuid primary key default gen_random_uuid(),
  at                 timestamptz not null default now(),
  event_type         text not null,
  product_id         text,
  operation_key      text,
  action_key         text,
  actor_id           uuid references public.profiles(id) on delete set null,
  actor_tier         text check (actor_tier is null or actor_tier in ('owner','admin','support','staff','system')),
  subject_user_id    uuid,
  subject_company_id uuid,
  subject_channel_id text,
  target_user_id     uuid,
  delegation_id      uuid references public.central_delegations(id) on delete set null,
  grant_id           uuid,
  request_id         uuid references public.central_approval_requests(id) on delete set null,
  execution_token_id uuid references public.central_execution_tokens(id) on delete set null,
  execution_id       uuid,
  decision           text check (decision is null or decision in ('allow','deny','approval_required','monitor_allow','monitor_deny')),
  reason_code        text,
  old_value          jsonb,
  new_value          jsonb,
  context            jsonb,
  source             text not null default 'rpc',
  step_up            boolean not null default false,
  retention_class    text not null default 'operational'
                       check (retention_class in ('governance','financial','sensitive','operational','ephemeral'))
);
comment on table public.central_audit_log is
  '177: append-only central audit (D-12). Writer redacts secret-shaped keys. '
  'grant_id is kept as an alias column for the delegation id (V2 §2.2). '
  'Retention: governance never deleted; financial 7y; sensitive 3y; operational 2y; ephemeral 1y.';
create index if not exists central_audit_log_at_idx on public.central_audit_log (at desc);
create index if not exists central_audit_log_actor_idx on public.central_audit_log (actor_id, at desc);
create index if not exists central_audit_log_target_idx on public.central_audit_log (target_user_id, at desc);
create index if not exists central_audit_log_product_idx on public.central_audit_log (product_id, at desc);
create index if not exists central_audit_log_event_idx on public.central_audit_log (event_type, at desc);
create index if not exists central_audit_log_delegation_idx on public.central_audit_log (delegation_id, at desc);
create index if not exists central_audit_log_request_idx on public.central_audit_log (request_id, at desc);
create index if not exists central_audit_log_token_idx on public.central_audit_log (execution_token_id, at desc);
create index if not exists central_audit_log_retention_idx on public.central_audit_log (retention_class, at);

create table if not exists public.central_audit_archive (
  id              uuid primary key default gen_random_uuid(),
  batch_id        uuid not null,
  original_id     uuid not null,
  retention_class text not null,
  row_data        jsonb not null,
  row_hash        text not null,
  prev_batch_hash text,
  batch_hash      text not null,
  archived_at     timestamptz not null default now(),
  unique (original_id)
);
comment on table public.central_audit_archive is
  '177: hash-chained archive batches for retention archiving. Hot rows are deleted only '
  'after the archive insert verifies in the same transaction (central_audit_archive_sweep).';
create index if not exists central_audit_archive_batch_idx on public.central_audit_archive (batch_id, archived_at desc);

-- ── 3) Generic triggers ─────────────────────────────────────────────────────

create or replace function public.central_touch_updated_at()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.central_touch_updated_at() from public, anon, authenticated, service_role;

do $$
declare t text;
begin
  foreach t in array array['central_products','central_operations','central_approval_policies',
                           'central_delegations','central_approval_requests'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.central_touch_updated_at()',
                   t || '_touch', t);
  end loop;
end $$;

create or replace function public.central_immutable_guard()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  -- The single sanctioned exception: central_audit_archive_sweep deletes hot
  -- audit rows past retention AFTER archiving them in the same transaction.
  -- It sets this transaction-local flag inside a SECURITY DEFINER function;
  -- no application role holds DELETE on the table, so the flag alone grants
  -- nothing to a session.
  if tg_table_name = 'central_audit_log'
     and tg_op = 'DELETE'
     and coalesce(current_setting('central.archive_sweep', true), '') = 'on' then
    return old;
  end if;
  raise exception '% is append-only (% rejected)', tg_table_name, tg_op using errcode = '42501';
end $$;
revoke all on function public.central_immutable_guard() from public, anon, authenticated, service_role;

drop trigger if exists central_audit_log_immutable on public.central_audit_log;
create trigger central_audit_log_immutable
  before update or delete on public.central_audit_log
  for each row execute function public.central_immutable_guard();

drop trigger if exists central_approvals_immutable on public.central_approvals;
create trigger central_approvals_immutable
  before update or delete on public.central_approvals
  for each row execute function public.central_immutable_guard();

create or replace function public.central_validate_grant()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_product text;
  v_op public.central_operations;
begin
  select product_id into v_product from public.central_delegations where id = new.delegation_id;
  if v_product is null then
    raise exception 'grant delegation not found' using errcode = '23503';
  end if;
  select * into v_op from public.central_operations where id = new.operation_id;
  if v_op.id is null then
    raise exception 'grant operation not found' using errcode = '23503';
  end if;
  if v_op.product_id <> v_product then
    raise exception 'operation % does not belong to product %', v_op.operation_key, v_product
      using errcode = '42501';
  end if;
  if v_op.default_approval = 'forbidden' then
    raise exception 'forbidden operation % can never be granted', v_op.operation_key
      using errcode = '42501';
  end if;
  if not v_op.enabled then
    raise exception 'operation % is disabled (unproven) and not grantable', v_op.operation_key
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.central_validate_grant() from public, anon, authenticated, service_role;

drop trigger if exists central_grants_validate on public.central_grants;
create trigger central_grants_validate
  before insert or update of delegation_id, operation_id on public.central_grants
  for each row execute function public.central_validate_grant();

-- ── 4) Seeds (generated from work/matrix-seed.json by generate_177.py) ─────

insert into public.central_products (product_id, name, name_ar, status, enforcement_mode, check_point, entitlement_source) values
  ('platform', 'Mad3oom Platform', 'المنصة الرئيسية', 'active', 'enforce', 'central_authorize', null),
  ('whatsapp', 'WhatsApp Business', 'واتساب للأعمال', 'active', 'enforce', 'central_authorize', 'owned_feature_keys'),
  ('aqar', 'Aqar / Muajjir', 'عقار / مؤجّر', 'active', 'monitor', 'aqar-admin-proxy + central_authorize', 'app_access'),
  ('hr', 'HR System', 'نظام الموارد البشرية', 'active', 'monitor', '_hr_gate + central_authorize', '_hr_entitled'),
  ('store', 'Store Management', 'إدارة المتاجر', 'active', 'monitor', 'central_authorize', 'company_has_feature'),
  ('ihub', 'Integrations Hub', 'مركز التكاملات', 'active', 'monitor', 'ihub_authorize + central_authorize', 'company_has_feature'),
  ('mcp', 'MCP', 'MCP', 'active', 'monitor', 'requireScope + central_authorize', 'owned_feature_keys'),
  ('agent_hub', 'Agent Hub', 'مركز الوكلاء', 'suspended', 'monitor', 'central_authorize (suspended, D-5)', null),
  ('sie', 'SIE', 'المحرك الذكي SIE', 'active', 'monitor', 'central_authorize', 'customer_sie_access'),
  ('mailbox', 'Employee Mailbox', 'بريد الموظفين', 'active', 'monitor', 'central_authorize', null),
  ('governance', 'Central Governance', 'الحوكمة المركزية', 'active', 'enforce', 'central_authorize', null),
  ('emp', 'emp-mad3oom (attendance)', 'الحضور والموظفين', 'active', 'monitor', 'central_authorize', null),
  ('hermes', 'Hermes Agent', 'Hermes', 'no_own_auth_model', 'monitor', null, null)
on conflict (product_id) do nothing;

-- Catalog keys for all matrix operations (default_allowed=false).
insert into public.permission_catalog (key, category, label_ar, description_ar, enforced_on, default_allowed,  owner_step_up_default, sort_order) values
  ('aqar.access.grant_revoke', 'aqar', 'aqar.access.grant_revoke', 'Central operation permission (A-20); granted only via central delegations.', 'central:authorize_product_access', false, true, 1000),
  ('aqar.admin.panel.read', 'aqar', 'aqar.admin.panel.read', 'Central operation permission (A-19); granted only via central delegations.', 'central:authorize_product_access', false, true, 1010),
  ('aqar.apartments.create_edit', 'aqar', 'aqar.apartments.create_edit', 'Central operation permission (A-05); granted only via central delegations.', 'central:authorize_product_access', false, false, 1020),
  ('aqar.apartments.delete', 'aqar', 'aqar.apartments.delete', 'Central operation permission (A-06); granted only via central delegations.', 'central:authorize_product_access', false, true, 1030),
  ('aqar.audit.read_cross_owner', 'aqar', 'aqar.audit.read_cross_owner', 'Central operation permission (A-24); granted only via central delegations.', 'central:authorize_product_access', false, false, 1040),
  ('aqar.audit.read_own', 'aqar', 'aqar.audit.read_own', 'Central operation permission (A-23); granted only via central delegations.', 'central:authorize_product_access', false, false, 1050),
  ('aqar.automation.rules.toggle', 'aqar', 'aqar.automation.rules.toggle', 'Central operation permission (A-10); granted only via central delegations.', 'central:authorize_product_access', false, false, 1060),
  ('aqar.automation.templates.edit', 'aqar', 'aqar.automation.templates.edit', 'Central operation permission (A-11); granted only via central delegations.', 'central:authorize_product_access', false, false, 1070),
  ('aqar.credentials.manage', 'aqar', 'aqar.credentials.manage', 'Central operation permission (A-21); granted only via central delegations.', 'central:authorize_product_access', false, false, 1080),
  ('aqar.payments.confirm', 'aqar', 'aqar.payments.confirm', 'Central operation permission (A-03); granted only via central delegations.', 'central:authorize_product_access', false, true, 1090),
  ('aqar.payments.reject', 'aqar', 'aqar.payments.reject', 'Central operation permission (A-04); granted only via central delegations.', 'central:authorize_product_access', false, false, 1100),
  ('aqar.payments.view_basic', 'aqar', 'aqar.payments.view_basic', 'Central operation permission (A-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 1110),
  ('aqar.payments.view_sensitive', 'aqar', 'aqar.payments.view_sensitive', 'Central operation permission (A-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 1120),
  ('aqar.profile.edit', 'aqar', 'aqar.profile.edit', 'Central operation permission (A-18); granted only via central delegations.', 'central:authorize_product_access', false, false, 1130),
  ('aqar.push.manage', 'aqar', 'aqar.push.manage', 'Central operation permission (A-22); granted only via central delegations.', 'central:authorize_product_access', false, false, 1140),
  ('aqar.reports.export_basic', 'aqar', 'aqar.reports.export_basic', 'Central operation permission (A-16); granted only via central delegations.', 'central:authorize_product_access', false, false, 1150),
  ('aqar.reports.export_sensitive', 'aqar', 'aqar.reports.export_sensitive', 'Central operation permission (A-17); granted only via central delegations.', 'central:authorize_product_access', false, false, 1160),
  ('aqar.tenants.manage', 'aqar', 'aqar.tenants.manage', 'Central operation permission (A-09); granted only via central delegations.', 'central:authorize_product_access', false, true, 1170),
  ('aqar.tenants.view_basic', 'aqar', 'aqar.tenants.view_basic', 'Central operation permission (A-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 1180),
  ('aqar.tenants.view_sensitive', 'aqar', 'aqar.tenants.view_sensitive', 'Central operation permission (A-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 1190),
  ('aqar.tickets.create', 'aqar', 'aqar.tickets.create', 'Central operation permission (A-15); granted only via central delegations.', 'central:authorize_product_access', false, false, 1200),
  ('aqar.whatsapp.inbox.read', 'aqar', 'aqar.whatsapp.inbox.read', 'Central operation permission (A-13); granted only via central delegations.', 'central:authorize_product_access', false, false, 1210),
  ('aqar.whatsapp.link.create', 'aqar', 'aqar.whatsapp.link.create', 'Central operation permission (A-14); granted only via central delegations.', 'central:authorize_product_access', false, false, 1220),
  ('aqar.whatsapp.send_alert', 'aqar', 'aqar.whatsapp.send_alert', 'Central operation permission (A-12); granted only via central delegations.', 'central:authorize_product_access', false, false, 1230),
  ('blog.manage', 'platform', 'blog.manage', 'Central operation permission (P-14); granted only via central delegations.', 'central:authorize_product_access', false, false, 1240),
  ('conversations.reply', 'whatsapp', 'conversations.reply', 'Central operation permission (W-06); granted only via central delegations.', 'central:authorize_product_access', false, false, 1250),
  ('conversations.view', 'whatsapp', 'conversations.view', 'Central operation permission (W-04); granted only via central delegations.', 'central:authorize_product_access', false, false, 1260),
  ('emp.attendance.manage', 'emp', 'emp.attendance.manage', 'Central operation permission (E-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 1270),
  ('emp.attendance.view', 'emp', 'emp.attendance.view', 'Central operation permission (E-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 1280),
  ('emp.employees.manage', 'emp', 'emp.employees.manage', 'Central operation permission (E-03); granted only via central delegations.', 'central:authorize_product_access', false, false, 1290),
  ('emp.reports.view', 'emp', 'emp.reports.view', 'Central operation permission (E-05); granted only via central delegations.', 'central:authorize_product_access', false, false, 1300),
  ('emp.role.manage', 'emp', 'emp.role.manage', 'Central operation permission (E-04); granted only via central delegations.', 'central:authorize_product_access', false, true, 1310),
  ('governance.grants.manage', 'platform', 'governance.grants.manage', 'Central operation permission (P-19); granted only via central delegations.', 'central:authorize_product_access', false, true, 1320),
  ('hr.attendance.manage', 'hr', 'hr.attendance.manage', 'Central operation permission (H-12); granted only via central delegations.', 'central:authorize_product_access', false, false, 1330),
  ('hr.attendance.view', 'hr', 'hr.attendance.view', 'Central operation permission (H-11); granted only via central delegations.', 'central:authorize_product_access', false, false, 1340),
  ('hr.audit.view', 'hr', 'hr.audit.view', 'Central operation permission (H-14); granted only via central delegations.', 'central:authorize_product_access', false, false, 1350),
  ('hr.employee.link', 'hr', 'hr.employee.link', 'Central operation permission (H-17); granted only via central delegations.', 'central:authorize_product_access', false, false, 1360),
  ('hr.employees.manage', 'hr', 'hr.employees.manage', 'Central operation permission (H-03); granted only via central delegations.', 'central:authorize_product_access', false, false, 1370),
  ('hr.employees.view', 'hr', 'hr.employees.view', 'Central operation permission (H-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 1380),
  ('hr.employees.view_sensitive', 'hr', 'hr.employees.view_sensitive', 'Central operation permission (H-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 1390),
  ('hr.leave.manage', 'hr', 'hr.leave.manage', 'Central operation permission (H-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 1400),
  ('hr.leave.view', 'hr', 'hr.leave.view', 'Central operation permission (H-06); granted only via central delegations.', 'central:authorize_product_access', false, false, 1410),
  ('hr.leave.view_sensitive', 'hr', 'hr.leave.view_sensitive', 'Central operation permission (H-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 1420),
  ('hr.module.toggle', 'hr', 'hr.module.toggle', 'Central operation permission (H-15); granted only via central delegations.', 'central:authorize_product_access', false, false, 1430),
  ('hr.payroll.manage', 'hr', 'hr.payroll.manage', 'Central operation permission (H-05); granted only via central delegations.', 'central:authorize_product_access', false, true, 1440),
  ('hr.payroll.view', 'hr', 'hr.payroll.view', 'Central operation permission (H-04); granted only via central delegations.', 'central:authorize_product_access', false, true, 1450),
  ('hr.platform.switch', 'hr', 'hr.platform.switch', 'Central operation permission (H-18); granted only via central delegations.', 'central:authorize_product_access', false, true, 1460),
  ('hr.reports.view', 'hr', 'hr.reports.view', 'Central operation permission (H-13); granted only via central delegations.', 'central:authorize_product_access', false, false, 1470),
  ('hr.section.toggle', 'hr', 'hr.section.toggle', 'Central operation permission (H-16); granted only via central delegations.', 'central:authorize_product_access', false, false, 1480),
  ('hr.tasks.manage', 'hr', 'hr.tasks.manage', 'Central operation permission (H-10); granted only via central delegations.', 'central:authorize_product_access', false, false, 1490),
  ('hr.tasks.view', 'hr', 'hr.tasks.view', 'Central operation permission (H-09); granted only via central delegations.', 'central:authorize_product_access', false, false, 1500),
  ('hub.agent.create', 'agent_hub', 'hub.agent.create', 'Central operation permission (HUB-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 1510),
  ('hub.agent.delete', 'agent_hub', 'hub.agent.delete', 'Central operation permission (HUB-03); granted only via central delegations.', 'central:authorize_product_access', false, true, 1520),
  ('hub.agent.key.manage', 'agent_hub', 'hub.agent.key.manage', 'Central operation permission (HUB-05); granted only via central delegations.', 'central:authorize_product_access', false, true, 1530),
  ('hub.agent.start_stop', 'agent_hub', 'hub.agent.start_stop', 'Central operation permission (HUB-04); granted only via central delegations.', 'central:authorize_product_access', false, false, 1540),
  ('hub.agent.view', 'agent_hub', 'hub.agent.view', 'Central operation permission (HUB-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 1550),
  ('hub.approval.grant', 'agent_hub', 'hub.approval.grant', 'Central operation permission (HUB-12); granted only via central delegations.', 'central:authorize_product_access', false, false, 1560),
  ('hub.budget.configure', 'agent_hub', 'hub.budget.configure', 'Central operation permission (HUB-13); granted only via central delegations.', 'central:authorize_product_access', false, false, 1570),
  ('hub.gateway.admin', 'agent_hub', 'hub.gateway.admin', 'Central operation permission (HUB-15); granted only via central delegations.', 'central:authorize_product_access', false, true, 1580),
  ('hub.gateway.impersonate', 'agent_hub', 'hub.gateway.impersonate', 'Central operation permission (HUB-24); granted only via central delegations.', 'central:authorize_product_access', false, false, 1590),
  ('hub.memory.share', 'agent_hub', 'hub.memory.share', 'Central operation permission (HUB-11); granted only via central delegations.', 'central:authorize_product_access', false, false, 1600),
  ('hub.memory.view', 'agent_hub', 'hub.memory.view', 'Central operation permission (HUB-10); granted only via central delegations.', 'central:authorize_product_access', false, false, 1610),
  ('hub.session.view', 'agent_hub', 'hub.session.view', 'Central operation permission (HUB-23); granted only via central delegations.', 'central:authorize_product_access', false, false, 1620),
  ('hub.task.assign', 'agent_hub', 'hub.task.assign', 'Central operation permission (HUB-09); granted only via central delegations.', 'central:authorize_product_access', false, false, 1630),
  ('hub.task.create', 'agent_hub', 'hub.task.create', 'Central operation permission (HUB-06); granted only via central delegations.', 'central:authorize_product_access', false, false, 1640),
  ('hub.task.execute', 'agent_hub', 'hub.task.execute', 'Central operation permission (HUB-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 1650),
  ('hub.task.view', 'agent_hub', 'hub.task.view', 'Central operation permission (HUB-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 1660),
  ('hub.tool.allowlist.manage', 'agent_hub', 'hub.tool.allowlist.manage', 'Central operation permission (HUB-14); granted only via central delegations.', 'central:authorize_product_access', false, true, 1670),
  ('hub.workflow.action.aqar_proxy_call', 'agent_hub', 'hub.workflow.action.aqar_proxy_call', 'Central operation permission (HUB-22); granted only via central delegations.', 'central:authorize_product_access', false, true, 1680),
  ('hub.workflow.action.create_ticket', 'agent_hub', 'hub.workflow.action.create_ticket', 'Central operation permission (HUB-19); granted only via central delegations.', 'central:authorize_product_access', false, true, 1690),
  ('hub.workflow.action.mcp_tool_call', 'agent_hub', 'hub.workflow.action.mcp_tool_call', 'Central operation permission (HUB-21); granted only via central delegations.', 'central:authorize_product_access', false, true, 1700),
  ('hub.workflow.action.send_whatsapp', 'agent_hub', 'hub.workflow.action.send_whatsapp', 'Central operation permission (HUB-20); granted only via central delegations.', 'central:authorize_product_access', false, true, 1710),
  ('hub.workflow.create', 'agent_hub', 'hub.workflow.create', 'Central operation permission (HUB-16); granted only via central delegations.', 'central:authorize_product_access', false, false, 1720),
  ('hub.workflow.delete', 'agent_hub', 'hub.workflow.delete', 'Central operation permission (HUB-18); granted only via central delegations.', 'central:authorize_product_access', false, false, 1730),
  ('hub.workflow.run', 'agent_hub', 'hub.workflow.run', 'Central operation permission (HUB-17); granted only via central delegations.', 'central:authorize_product_access', false, false, 1740),
  ('ihub.connect', 'ihub', 'ihub.connect', 'Central operation permission (I-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 1750),
  ('ihub.credentials.view', 'ihub', 'ihub.credentials.view', 'Central operation permission (I-11); granted only via central delegations.', 'central:authorize_product_access', false, false, 1760),
  ('ihub.credentials.view_unmasked', 'ihub', 'ihub.credentials.view_unmasked', 'Central operation permission (I-13); granted only via central delegations.', 'central:authorize_product_access', false, false, 1770),
  ('ihub.disconnect', 'ihub', 'ihub.disconnect', 'Central operation permission (I-02); granted only via central delegations.', 'central:authorize_product_access', false, true, 1780),
  ('ihub.entitlement.grant', 'ihub', 'ihub.entitlement.grant', 'Central operation permission (I-14); granted only via central delegations.', 'central:authorize_product_access', false, true, 1790),
  ('ihub.oauth.manage', 'ihub', 'ihub.oauth.manage', 'Central operation permission (I-04); granted only via central delegations.', 'central:authorize_product_access', false, false, 1800),
  ('ihub.records.link', 'ihub', 'ihub.records.link', 'Central operation permission (I-09); granted only via central delegations.', 'central:authorize_product_access', false, false, 1810),
  ('ihub.records.lookup_basic', 'ihub', 'ihub.records.lookup_basic', 'Central operation permission (I-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 1820),
  ('ihub.records.lookup_sensitive', 'ihub', 'ihub.records.lookup_sensitive', 'Central operation permission (I-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 1830),
  ('ihub.rotate_secret', 'ihub', 'ihub.rotate_secret', 'Central operation permission (I-03); granted only via central delegations.', 'central:authorize_product_access', false, true, 1840),
  ('ihub.shopify.admin', 'ihub', 'ihub.shopify.admin', 'Central operation permission (I-10); granted only via central delegations.', 'central:authorize_product_access', false, false, 1850),
  ('ihub.test', 'ihub', 'ihub.test', 'Central operation permission (I-05); granted only via central delegations.', 'central:authorize_product_access', false, false, 1860),
  ('ihub.view_role.set', 'ihub', 'ihub.view_role.set', 'Central operation permission (I-06); granted only via central delegations.', 'central:authorize_product_access', false, false, 1870),
  ('ihub.webhooks.manage', 'ihub', 'ihub.webhooks.manage', 'Central operation permission (I-12); granted only via central delegations.', 'central:authorize_product_access', false, false, 1880),
  ('knowledge_base.manage', 'platform', 'knowledge_base.manage', 'Central operation permission (P-13); granted only via central delegations.', 'central:authorize_product_access', false, false, 1890),
  ('mailbox.admin.manage', 'mailbox', 'mailbox.admin.manage', 'Central operation permission (MB-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 1900),
  ('mailbox.inbox.read_sensitive', 'mailbox', 'mailbox.inbox.read_sensitive', 'Central operation permission (MB-03); granted only via central delegations.', 'central:authorize_product_access', false, false, 1910),
  ('mailbox.inbox.view_basic', 'mailbox', 'mailbox.inbox.view_basic', 'Central operation permission (MB-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 1920),
  ('mailbox.invite.create', 'mailbox', 'mailbox.invite.create', 'Central operation permission (MB-05); granted only via central delegations.', 'central:authorize_product_access', false, false, 1930),
  ('mailbox.password.reset', 'mailbox', 'mailbox.password.reset', 'Central operation permission (MB-06); granted only via central delegations.', 'central:authorize_product_access', false, false, 1940),
  ('mailbox.scheduled.send', 'mailbox', 'mailbox.scheduled.send', 'Central operation permission (MB-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 1950),
  ('mailbox.send', 'mailbox', 'mailbox.send', 'Central operation permission (MB-04); granted only via central delegations.', 'central:authorize_product_access', false, false, 1960),
  ('mcp.customer.view', 'mcp', 'mcp.customer.view', 'Central operation permission (M-06); granted only via central delegations.', 'central:authorize_product_access', false, false, 1970),
  ('mcp.dashboard.view', 'mcp', 'mcp.dashboard.view', 'Central operation permission (M-16); granted only via central delegations.', 'central:authorize_product_access', false, false, 1980),
  ('mcp.notification.manage', 'mcp', 'mcp.notification.manage', 'Central operation permission (M-15); granted only via central delegations.', 'central:authorize_product_access', false, false, 1990),
  ('mcp.notification.send', 'mcp', 'mcp.notification.send', 'Central operation permission (M-14); granted only via central delegations.', 'central:authorize_product_access', false, false, 2000),
  ('mcp.notification.view', 'mcp', 'mcp.notification.view', 'Central operation permission (M-13); granted only via central delegations.', 'central:authorize_product_access', false, false, 2010),
  ('mcp.plan.view', 'mcp', 'mcp.plan.view', 'Central operation permission (M-12); granted only via central delegations.', 'central:authorize_product_access', false, false, 2020),
  ('mcp.subscription.cancel', 'mcp', 'mcp.subscription.cancel', 'Central operation permission (M-11); granted only via central delegations.', 'central:authorize_product_access', false, true, 2030),
  ('mcp.subscription.create', 'mcp', 'mcp.subscription.create', 'Central operation permission (M-09); granted only via central delegations.', 'central:authorize_product_access', false, false, 2040),
  ('mcp.subscription.renew', 'mcp', 'mcp.subscription.renew', 'Central operation permission (M-10); granted only via central delegations.', 'central:authorize_product_access', false, true, 2050),
  ('mcp.subscription.view', 'mcp', 'mcp.subscription.view', 'Central operation permission (M-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 2060),
  ('mcp.ticket.close', 'mcp', 'mcp.ticket.close', 'Central operation permission (M-05); granted only via central delegations.', 'central:authorize_product_access', false, false, 2070),
  ('mcp.ticket.create', 'mcp', 'mcp.ticket.create', 'Central operation permission (M-03); granted only via central delegations.', 'central:authorize_product_access', false, false, 2080),
  ('mcp.ticket.update', 'mcp', 'mcp.ticket.update', 'Central operation permission (M-04); granted only via central delegations.', 'central:authorize_product_access', false, false, 2090),
  ('mcp.ticket.view_basic', 'mcp', 'mcp.ticket.view_basic', 'Central operation permission (M-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 2100),
  ('mcp.ticket.view_sensitive', 'mcp', 'mcp.ticket.view_sensitive', 'Central operation permission (M-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 2110),
  ('mcp.token.issue', 'mcp', 'mcp.token.issue', 'Central operation permission (M-17); granted only via central delegations.', 'central:authorize_product_access', false, true, 2120),
  ('mcp.token.revoke', 'mcp', 'mcp.token.revoke', 'Central operation permission (M-18); granted only via central delegations.', 'central:authorize_product_access', false, true, 2130),
  ('mcp.tool.disable', 'mcp', 'mcp.tool.disable', 'Central operation permission (M-19); granted only via central delegations.', 'central:authorize_product_access', false, false, 2140),
  ('mcp.whatsapp.send', 'mcp', 'mcp.whatsapp.send', 'Central operation permission (M-07); granted only via central delegations.', 'central:authorize_product_access', false, true, 2150),
  ('platform.accounts.transfer', 'platform', 'platform.accounts.transfer', 'Central operation permission (P-17); granted only via central delegations.', 'central:authorize_product_access', false, true, 2160),
  ('platform.governance.approvals.decide', 'platform', 'platform.governance.approvals.decide', 'Central operation permission (P-21); granted only via central delegations.', 'central:authorize_product_access', false, true, 2170),
  ('platform.governance.grants.view', 'platform', 'platform.governance.grants.view', 'Central operation permission (P-20); granted only via central delegations.', 'central:authorize_product_access', false, false, 2180),
  ('platform.passcodes.manage', 'platform', 'platform.passcodes.manage', 'Central operation permission (P-18); granted only via central delegations.', 'central:authorize_product_access', false, false, 2190),
  ('platform.refunds.manage', 'platform', 'platform.refunds.manage', 'Central operation permission (P-16); granted only via central delegations.', 'central:authorize_product_access', false, true, 2200),
  ('platform.security.manage', 'platform', 'platform.security.manage', 'Central operation permission (P-11); granted only via central delegations.', 'central:authorize_product_access', false, true, 2210),
  ('platform.subscriptions.manage', 'platform', 'platform.subscriptions.manage', 'Central operation permission (P-15); granted only via central delegations.', 'central:authorize_product_access', false, true, 2220),
  ('platform.tickets.view_sensitive', 'platform', 'platform.tickets.view_sensitive', 'Central operation permission (P-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 2230),
  ('platform.users.delete', 'platform', 'platform.users.delete', 'Central operation permission (P-05); granted only via central delegations.', 'central:authorize_product_access', false, true, 2240),
  ('platform.users.view_basic', 'platform', 'platform.users.view_basic', 'Central operation permission (P-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 2250),
  ('platform.users.view_sensitive', 'platform', 'platform.users.view_sensitive', 'Central operation permission (P-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 2260),
  ('reports.view', 'whatsapp', 'reports.view', 'Central operation permission (W-15); granted only via central delegations.', 'central:authorize_product_access', false, false, 2270),
  ('settings.manage', 'platform', 'settings.manage', 'Central operation permission (P-10); granted only via central delegations.', 'central:authorize_product_access', false, false, 2280),
  ('sie.access.grant', 'sie', 'sie.access.grant', 'Central operation permission (SIE-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 2290),
  ('sie.access.revoke', 'sie', 'sie.access.revoke', 'Central operation permission (SIE-03); granted only via central delegations.', 'central:authorize_product_access', false, false, 2300),
  ('sie.audit.view', 'sie', 'sie.audit.view', 'Central operation permission (SIE-10); granted only via central delegations.', 'central:authorize_product_access', false, false, 2310),
  ('sie.channel.link', 'sie', 'sie.channel.link', 'Central operation permission (SIE-11); granted only via central delegations.', 'central:authorize_product_access', false, false, 2320),
  ('sie.edition.assign', 'sie', 'sie.edition.assign', 'Central operation permission (SIE-06); granted only via central delegations.', 'central:authorize_product_access', false, true, 2330),
  ('sie.quota.manage', 'sie', 'sie.quota.manage', 'Central operation permission (SIE-05); granted only via central delegations.', 'central:authorize_product_access', false, false, 2340),
  ('sie.quota.view', 'sie', 'sie.quota.view', 'Central operation permission (SIE-04); granted only via central delegations.', 'central:authorize_product_access', false, false, 2350),
  ('sie.scenario.edit_deploy', 'sie', 'sie.scenario.edit_deploy', 'Central operation permission (SIE-09); granted only via central delegations.', 'central:authorize_product_access', false, false, 2360),
  ('sie.scenario.view', 'sie', 'sie.scenario.view', 'Central operation permission (SIE-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 2370),
  ('sie.self_downgrade', 'sie', 'sie.self_downgrade', 'Central operation permission (SIE-12); granted only via central delegations.', 'central:authorize_product_access', false, false, 2380),
  ('sie.settings.manage', 'sie', 'sie.settings.manage', 'Central operation permission (SIE-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 2390),
  ('sie.use', 'sie', 'sie.use', 'Central operation permission (SIE-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 2400),
  ('status_page.manage', 'platform', 'status_page.manage', 'Central operation permission (P-12); granted only via central delegations.', 'central:authorize_product_access', false, false, 2410),
  ('store.alerts.view', 'store', 'store.alerts.view', 'Central operation permission (S-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 2420),
  ('store.audit.view', 'store', 'store.audit.view', 'Central operation permission (S-09); granted only via central delegations.', 'central:authorize_product_access', false, false, 2430),
  ('store.entitlement.grant', 'store', 'store.entitlement.grant', 'Central operation permission (S-10); granted only via central delegations.', 'central:authorize_product_access', false, true, 2440),
  ('store.events.view', 'store', 'store.events.view', 'Central operation permission (S-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 2450),
  ('store.ihub.sync', 'store', 'store.ihub.sync', 'Central operation permission (S-06); granted only via central delegations.', 'central:authorize_product_access', false, false, 2460),
  ('store.integrations.manage', 'store', 'store.integrations.manage', 'Central operation permission (S-05); granted only via central delegations.', 'central:authorize_product_access', false, false, 2470),
  ('store.requests.decide', 'store', 'store.requests.decide', 'Central operation permission (S-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 2480),
  ('store.requests.view', 'store', 'store.requests.view', 'Central operation permission (S-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 2490),
  ('store.subscription.change_terms', 'store', 'store.subscription.change_terms', 'Central operation permission (S-04); granted only via central delegations.', 'central:authorize_product_access', false, true, 2500),
  ('store.subscription.pause_resume', 'store', 'store.subscription.pause_resume', 'Central operation permission (S-03); granted only via central delegations.', 'central:authorize_product_access', false, false, 2510),
  ('templates.manage', 'whatsapp', 'templates.manage', 'Central operation permission (W-11); granted only via central delegations.', 'central:authorize_product_access', false, false, 2520),
  ('tickets.delete', 'platform', 'tickets.delete', 'Central operation permission (P-09); granted only via central delegations.', 'central:authorize_product_access', false, false, 2530),
  ('tickets.reply', 'platform', 'tickets.reply', 'Central operation permission (P-06); granted only via central delegations.', 'central:authorize_product_access', false, false, 2540),
  ('tickets.update', 'platform', 'tickets.update', 'Central operation permission (P-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 2550),
  ('users.ban', 'platform', 'users.ban', 'Central operation permission (P-04); granted only via central delegations.', 'central:authorize_product_access', false, true, 2560),
  ('users.change_role', 'platform', 'users.change_role', 'Central operation permission (P-03); granted only via central delegations.', 'central:authorize_product_access', false, true, 2570),
  ('whatsapp.api_key.manage', 'whatsapp', 'whatsapp.api_key.manage', 'Central operation permission (W-23); granted only via central delegations.', 'central:authorize_product_access', false, true, 2580),
  ('whatsapp.autoreply.manage', 'whatsapp', 'whatsapp.autoreply.manage', 'Central operation permission (W-13); granted only via central delegations.', 'central:authorize_product_access', false, false, 2590),
  ('whatsapp.billing.manage', 'whatsapp', 'whatsapp.billing.manage', 'Central operation permission (W-19); granted only via central delegations.', 'central:authorize_product_access', false, true, 2600),
  ('whatsapp.billing.view', 'whatsapp', 'whatsapp.billing.view', 'Central operation permission (W-18); granted only via central delegations.', 'central:authorize_product_access', false, false, 2610),
  ('whatsapp.channel.configure', 'whatsapp', 'whatsapp.channel.configure', 'Central operation permission (W-22); granted only via central delegations.', 'central:authorize_product_access', false, false, 2620),
  ('whatsapp.channel.connect', 'whatsapp', 'whatsapp.channel.connect', 'Central operation permission (W-02); granted only via central delegations.', 'central:authorize_product_access', false, false, 2630),
  ('whatsapp.channel.delete', 'whatsapp', 'whatsapp.channel.delete', 'Central operation permission (W-03); granted only via central delegations.', 'central:authorize_product_access', false, true, 2640),
  ('whatsapp.channel.view', 'whatsapp', 'whatsapp.channel.view', 'Central operation permission (W-01); granted only via central delegations.', 'central:authorize_product_access', false, false, 2650),
  ('whatsapp.flow.manage', 'whatsapp', 'whatsapp.flow.manage', 'Central operation permission (W-14); granted only via central delegations.', 'central:authorize_product_access', false, false, 2660),
  ('whatsapp.inbox.read_sensitive', 'whatsapp', 'whatsapp.inbox.read_sensitive', 'Central operation permission (W-05); granted only via central delegations.', 'central:authorize_product_access', false, false, 2670),
  ('whatsapp.otp.sender.manage', 'whatsapp', 'whatsapp.otp.sender.manage', 'Central operation permission (W-24); granted only via central delegations.', 'central:authorize_product_access', false, true, 2680),
  ('whatsapp.report.export', 'whatsapp', 'whatsapp.report.export', 'Central operation permission (W-17); granted only via central delegations.', 'central:authorize_product_access', false, false, 2690),
  ('whatsapp.schedule_send', 'whatsapp', 'whatsapp.schedule_send', 'Central operation permission (W-09); granted only via central delegations.', 'central:authorize_product_access', false, false, 2700),
  ('whatsapp.send_bulk_campaign', 'whatsapp', 'whatsapp.send_bulk_campaign', 'Central operation permission (W-08); granted only via central delegations.', 'central:authorize_product_access', false, false, 2710),
  ('whatsapp.send_template', 'whatsapp', 'whatsapp.send_template', 'Central operation permission (W-07); granted only via central delegations.', 'central:authorize_product_access', false, false, 2720),
  ('whatsapp.team.manage', 'whatsapp', 'whatsapp.team.manage', 'Central operation permission (W-21); granted only via central delegations.', 'central:authorize_product_access', false, false, 2730),
  ('whatsapp.template.delete', 'whatsapp', 'whatsapp.template.delete', 'Central operation permission (W-12); granted only via central delegations.', 'central:authorize_product_access', false, false, 2740),
  ('whatsapp.template.view', 'whatsapp', 'whatsapp.template.view', 'Central operation permission (W-10); granted only via central delegations.', 'central:authorize_product_access', false, false, 2750),
  ('whatsapp.webhook.manage', 'whatsapp', 'whatsapp.webhook.manage', 'Central operation permission (W-20); granted only via central delegations.', 'central:authorize_product_access', false, false, 2760)
on conflict (key) do nothing;

-- 178 operations. enabled=false for the Phase 0-A unproven list.
insert into public.central_operations (code, product_id, operation_key, permission_key, sensitivity, default_approval,  mandatory, requires_step_up, requires_entitlement, enabled) values
  ('P-01', 'platform', 'platform.users.view_basic', 'platform.users.view_basic', 'low', 'direct', false, false, false, true),
  ('P-02', 'platform', 'platform.users.view_sensitive', 'platform.users.view_sensitive', 'high', 'direct', true, false, false, true),
  ('P-03', 'platform', 'platform.users.role.change', 'users.change_role', 'critical', 'approval_required', true, true, false, true),
  ('P-04', 'platform', 'platform.users.ban', 'users.ban', 'critical', 'approval_required', true, true, false, true),
  ('P-05', 'platform', 'platform.users.delete', 'platform.users.delete', 'critical', 'approval_required', true, true, false, true),
  ('P-06', 'platform', 'platform.tickets.reply', 'tickets.reply', 'medium', 'direct', false, false, false, true),
  ('P-07', 'platform', 'platform.tickets.update', 'tickets.update', 'medium', 'direct', false, false, false, true),
  ('P-08', 'platform', 'platform.tickets.view_sensitive', 'platform.tickets.view_sensitive', 'high', 'direct', true, false, false, true),
  ('P-09', 'platform', 'platform.tickets.delete', 'tickets.delete', 'high', 'approval_required', true, false, false, true),
  ('P-10', 'platform', 'platform.settings.configure', 'settings.manage', 'high', 'approval_required', true, false, false, true),
  ('P-11', 'platform', 'platform.security.manage', 'platform.security.manage', 'critical', 'approval_required', true, true, false, true),
  ('P-12', 'platform', 'platform.status.manage', 'status_page.manage', 'medium', 'direct', false, false, false, true),
  ('P-13', 'platform', 'platform.kb.manage', 'knowledge_base.manage', 'medium', 'direct', false, false, false, true),
  ('P-14', 'platform', 'platform.blog.manage', 'blog.manage', 'medium', 'direct', false, false, false, true),
  ('P-15', 'platform', 'platform.subscriptions.manage', 'platform.subscriptions.manage', 'critical', 'approval_required', true, true, false, true),
  ('P-16', 'platform', 'platform.refunds.manage', 'platform.refunds.manage', 'critical', 'approval_required', true, true, false, true),
  ('P-17', 'platform', 'platform.accounts.transfer', 'platform.accounts.transfer', 'critical', 'approval_required', true, true, false, true),
  ('P-18', 'platform', 'platform.passcodes.manage', 'platform.passcodes.manage', 'high', 'approval_required', true, false, false, true),
  ('P-19', 'platform', 'platform.governance.grants.manage', 'governance.grants.manage', 'critical', 'approval_required', true, true, false, true),
  ('P-20', 'platform', 'platform.governance.grants.view', 'platform.governance.grants.view', 'medium', 'direct', false, false, false, true),
  ('P-21', 'platform', 'platform.governance.approvals.decide', 'platform.governance.approvals.decide', 'critical', 'approval_required', true, true, false, true),
  ('W-01', 'whatsapp', 'whatsapp.channel.view', 'whatsapp.channel.view', 'low', 'direct', false, false, true, true),
  ('W-02', 'whatsapp', 'whatsapp.channel.connect', 'whatsapp.channel.connect', 'high', 'approval_required', true, false, true, true),
  ('W-03', 'whatsapp', 'whatsapp.channel.delete', 'whatsapp.channel.delete', 'critical', 'approval_required', true, true, true, true),
  ('W-04', 'whatsapp', 'whatsapp.inbox.view_basic', 'conversations.view', 'low', 'direct', false, false, true, true),
  ('W-05', 'whatsapp', 'whatsapp.inbox.read_sensitive', 'whatsapp.inbox.read_sensitive', 'high', 'direct', true, false, true, true),
  ('W-06', 'whatsapp', 'whatsapp.reply_individual', 'conversations.reply', 'medium', 'direct', false, false, true, true),
  ('W-07', 'whatsapp', 'whatsapp.send_template', 'whatsapp.send_template', 'high', 'approval_required', true, false, true, true),
  ('W-08', 'whatsapp', 'whatsapp.send_bulk_campaign', 'whatsapp.send_bulk_campaign', 'high', 'approval_required', true, false, true, false),
  ('W-09', 'whatsapp', 'whatsapp.schedule_send', 'whatsapp.schedule_send', 'medium', 'direct', false, false, true, true),
  ('W-10', 'whatsapp', 'whatsapp.template.view', 'whatsapp.template.view', 'low', 'direct', false, false, true, true),
  ('W-11', 'whatsapp', 'whatsapp.template.create_edit', 'templates.manage', 'medium', 'direct', false, false, true, true),
  ('W-12', 'whatsapp', 'whatsapp.template.delete', 'whatsapp.template.delete', 'high', 'approval_required', true, false, true, true),
  ('W-13', 'whatsapp', 'whatsapp.autoreply.manage', 'whatsapp.autoreply.manage', 'medium', 'direct', false, false, true, true),
  ('W-14', 'whatsapp', 'whatsapp.flow.manage', 'whatsapp.flow.manage', 'high', 'approval_required', true, false, true, true),
  ('W-15', 'whatsapp', 'whatsapp.campaign.view', 'reports.view', 'low', 'direct', false, false, true, true),
  ('W-16', 'whatsapp', 'whatsapp.report.view', 'reports.view', 'low', 'direct', false, false, true, true),
  ('W-17', 'whatsapp', 'whatsapp.report.export', 'whatsapp.report.export', 'high', 'direct', true, false, true, true),
  ('W-18', 'whatsapp', 'whatsapp.billing.view', 'whatsapp.billing.view', 'medium', 'direct', false, false, true, true),
  ('W-19', 'whatsapp', 'whatsapp.billing.manage', 'whatsapp.billing.manage', 'critical', 'approval_required', true, true, true, true),
  ('W-20', 'whatsapp', 'whatsapp.webhook.manage', 'whatsapp.webhook.manage', 'high', 'approval_required', true, false, true, true),
  ('W-21', 'whatsapp', 'whatsapp.team.manage', 'whatsapp.team.manage', 'high', 'approval_required', true, false, true, true),
  ('W-22', 'whatsapp', 'whatsapp.channel.configure', 'whatsapp.channel.configure', 'high', 'approval_required', true, false, true, true),
  ('W-23', 'whatsapp', 'whatsapp.api_key.manage', 'whatsapp.api_key.manage', 'critical', 'approval_required', true, true, true, true),
  ('W-24', 'whatsapp', 'whatsapp.otp.sender.manage', 'whatsapp.otp.sender.manage', 'critical', 'approval_required', true, true, true, true),
  ('A-01', 'aqar', 'aqar.payments.view_basic', 'aqar.payments.view_basic', 'medium', 'direct', false, false, true, true),
  ('A-02', 'aqar', 'aqar.payments.view_sensitive', 'aqar.payments.view_sensitive', 'high', 'direct', true, false, true, true),
  ('A-03', 'aqar', 'aqar.payments.confirm', 'aqar.payments.confirm', 'critical', 'approval_required', true, true, true, true),
  ('A-04', 'aqar', 'aqar.payments.reject', 'aqar.payments.reject', 'high', 'approval_required', true, false, true, true),
  ('A-05', 'aqar', 'aqar.apartments.create_edit', 'aqar.apartments.create_edit', 'high', 'approval_required', true, false, true, true),
  ('A-06', 'aqar', 'aqar.apartments.delete', 'aqar.apartments.delete', 'critical', 'approval_required', true, true, true, true),
  ('A-07', 'aqar', 'aqar.tenants.view_basic', 'aqar.tenants.view_basic', 'medium', 'direct', false, false, true, true),
  ('A-08', 'aqar', 'aqar.tenants.view_sensitive', 'aqar.tenants.view_sensitive', 'high', 'direct', true, false, true, true),
  ('A-09', 'aqar', 'aqar.tenants.manage', 'aqar.tenants.manage', 'critical', 'approval_required', true, true, true, true),
  ('A-10', 'aqar', 'aqar.automation.rules.toggle', 'aqar.automation.rules.toggle', 'high', 'approval_required', true, false, true, true),
  ('A-11', 'aqar', 'aqar.automation.templates.edit', 'aqar.automation.templates.edit', 'medium', 'direct', false, false, true, true),
  ('A-12', 'aqar', 'aqar.whatsapp.send_alert', 'aqar.whatsapp.send_alert', 'high', 'approval_required', true, false, true, true),
  ('A-13', 'aqar', 'aqar.whatsapp.inbox.read', 'aqar.whatsapp.inbox.read', 'high', 'direct', true, false, true, true),
  ('A-14', 'aqar', 'aqar.whatsapp.link.create', 'aqar.whatsapp.link.create', 'high', 'approval_required', true, false, true, true),
  ('A-15', 'aqar', 'aqar.tickets.create', 'aqar.tickets.create', 'low', 'direct', false, false, false, true),
  ('A-16', 'aqar', 'aqar.reports.export_basic', 'aqar.reports.export_basic', 'medium', 'direct', false, false, true, true),
  ('A-17', 'aqar', 'aqar.reports.export_sensitive', 'aqar.reports.export_sensitive', 'high', 'direct', true, false, true, true),
  ('A-18', 'aqar', 'aqar.profile.edit', 'aqar.profile.edit', 'low', 'direct', false, false, false, true),
  ('A-19', 'aqar', 'aqar.admin.panel.read', 'aqar.admin.panel.read', 'critical', 'approval_required', true, true, true, true),
  ('A-20', 'aqar', 'aqar.access.grant_revoke', 'aqar.access.grant_revoke', 'critical', 'approval_required', true, true, false, true),
  ('A-21', 'aqar', 'aqar.credentials.manage', 'aqar.credentials.manage', 'forbidden', 'forbidden', false, false, false, true),
  ('A-22', 'aqar', 'aqar.push.manage', 'aqar.push.manage', 'medium', 'direct', false, false, true, true),
  ('A-23', 'aqar', 'aqar.audit.read_own', 'aqar.audit.read_own', 'medium', 'direct', false, false, false, true),
  ('A-24', 'aqar', 'aqar.audit.read_cross_owner', 'aqar.audit.read_cross_owner', 'high', 'direct', true, false, true, true),
  ('H-01', 'hr', 'hr.employees.view_basic', 'hr.employees.view', 'medium', 'direct', false, false, true, true),
  ('H-02', 'hr', 'hr.employees.view_sensitive', 'hr.employees.view_sensitive', 'high', 'direct', true, false, true, true),
  ('H-03', 'hr', 'hr.employees.manage', 'hr.employees.manage', 'high', 'approval_required', true, false, true, true),
  ('H-04', 'hr', 'hr.payroll.view', 'hr.payroll.view', 'critical', 'direct', true, false, true, false),
  ('H-05', 'hr', 'hr.payroll.manage', 'hr.payroll.manage', 'critical', 'approval_required', true, true, true, false),
  ('H-06', 'hr', 'hr.leave.view_basic', 'hr.leave.view', 'medium', 'direct', false, false, true, true),
  ('H-07', 'hr', 'hr.leave.view_sensitive', 'hr.leave.view_sensitive', 'high', 'direct', true, false, true, true),
  ('H-08', 'hr', 'hr.leave.manage', 'hr.leave.manage', 'high', 'approval_required', true, false, true, true),
  ('H-09', 'hr', 'hr.tasks.view', 'hr.tasks.view', 'low', 'direct', false, false, true, false),
  ('H-10', 'hr', 'hr.tasks.manage', 'hr.tasks.manage', 'medium', 'direct', false, false, true, false),
  ('H-11', 'hr', 'hr.attendance.view', 'hr.attendance.view', 'medium', 'direct', false, false, true, true),
  ('H-12', 'hr', 'hr.attendance.manage', 'hr.attendance.manage', 'high', 'approval_required', true, false, true, true),
  ('H-13', 'hr', 'hr.reports.view', 'hr.reports.view', 'medium', 'direct', false, false, true, true),
  ('H-14', 'hr', 'hr.audit.view', 'hr.audit.view', 'medium', 'direct', false, false, true, false),
  ('H-15', 'hr', 'hr.module.toggle', 'hr.module.toggle', 'high', 'approval_required', true, false, false, true),
  ('H-16', 'hr', 'hr.section.toggle', 'hr.section.toggle', 'high', 'approval_required', true, false, false, true),
  ('H-17', 'hr', 'hr.employee.link', 'hr.employee.link', 'high', 'approval_required', true, false, true, true),
  ('H-18', 'hr', 'hr.platform.switch', 'hr.platform.switch', 'critical', 'approval_required', true, true, false, false),
  ('S-01', 'store', 'store.requests.view', 'store.requests.view', 'low', 'direct', false, false, false, true),
  ('S-02', 'store', 'store.requests.decide', 'store.requests.decide', 'high', 'approval_required', true, false, true, true),
  ('S-03', 'store', 'store.subscription.pause_resume', 'store.subscription.pause_resume', 'high', 'approval_required', true, false, true, true),
  ('S-04', 'store', 'store.subscription.change_terms', 'store.subscription.change_terms', 'critical', 'approval_required', true, true, true, true),
  ('S-05', 'store', 'store.integrations.manage', 'store.integrations.manage', 'high', 'approval_required', true, false, true, true),
  ('S-06', 'store', 'store.ihub.sync', 'store.ihub.sync', 'medium', 'direct', false, false, true, true),
  ('S-07', 'store', 'store.events.view', 'store.events.view', 'low', 'direct', false, false, false, true),
  ('S-08', 'store', 'store.alerts.view', 'store.alerts.view', 'low', 'direct', false, false, false, true),
  ('S-09', 'store', 'store.audit.view', 'store.audit.view', 'medium', 'direct', false, false, false, true),
  ('S-10', 'store', 'store.entitlement.grant', 'store.entitlement.grant', 'critical', 'approval_required', true, true, false, false),
  ('I-01', 'ihub', 'ihub.connect', 'ihub.connect', 'high', 'approval_required', true, false, true, true),
  ('I-02', 'ihub', 'ihub.disconnect', 'ihub.disconnect', 'critical', 'approval_required', true, true, true, true),
  ('I-03', 'ihub', 'ihub.rotate_secret', 'ihub.rotate_secret', 'critical', 'approval_required', true, true, true, true),
  ('I-04', 'ihub', 'ihub.oauth.manage', 'ihub.oauth.manage', 'high', 'approval_required', true, false, true, true),
  ('I-05', 'ihub', 'ihub.test', 'ihub.test', 'medium', 'direct', false, false, true, true),
  ('I-06', 'ihub', 'ihub.view_role.set', 'ihub.view_role.set', 'medium', 'direct', false, false, true, true),
  ('I-07', 'ihub', 'ihub.records.lookup_basic', 'ihub.records.lookup_basic', 'medium', 'direct', false, false, true, true),
  ('I-08', 'ihub', 'ihub.records.lookup_sensitive', 'ihub.records.lookup_sensitive', 'high', 'direct', true, false, true, true),
  ('I-09', 'ihub', 'ihub.records.link', 'ihub.records.link', 'medium', 'direct', false, false, true, true),
  ('I-10', 'ihub', 'ihub.shopify.admin', 'ihub.shopify.admin', 'medium', 'direct', false, false, true, true),
  ('I-11', 'ihub', 'ihub.credentials.view', 'ihub.credentials.view', 'low', 'direct', false, false, true, true),
  ('I-12', 'ihub', 'ihub.webhooks.manage', 'ihub.webhooks.manage', 'medium', 'direct', false, false, true, false),
  ('I-13', 'ihub', 'ihub.credentials.view_unmasked', 'ihub.credentials.view_unmasked', 'forbidden', 'forbidden', false, false, false, true),
  ('I-14', 'ihub', 'ihub.entitlement.grant', 'ihub.entitlement.grant', 'critical', 'approval_required', true, true, false, false),
  ('M-01', 'mcp', 'mcp.ticket.view_basic', 'mcp.ticket.view_basic', 'medium', 'direct', false, false, false, true),
  ('M-02', 'mcp', 'mcp.ticket.view_sensitive', 'mcp.ticket.view_sensitive', 'high', 'direct', true, false, false, true),
  ('M-03', 'mcp', 'mcp.ticket.create', 'mcp.ticket.create', 'medium', 'direct', false, false, false, true),
  ('M-04', 'mcp', 'mcp.ticket.update', 'mcp.ticket.update', 'medium', 'direct', false, false, false, true),
  ('M-05', 'mcp', 'mcp.ticket.close', 'mcp.ticket.close', 'high', 'approval_required', true, false, false, true),
  ('M-06', 'mcp', 'mcp.customer.view', 'mcp.customer.view', 'high', 'direct', true, false, false, true),
  ('M-07', 'mcp', 'mcp.whatsapp.send', 'mcp.whatsapp.send', 'critical', 'approval_required', true, true, true, true),
  ('M-08', 'mcp', 'mcp.subscription.view', 'mcp.subscription.view', 'medium', 'direct', false, false, false, true),
  ('M-09', 'mcp', 'mcp.subscription.create', 'mcp.subscription.create', 'high', 'approval_required', true, false, false, true),
  ('M-10', 'mcp', 'mcp.subscription.renew', 'mcp.subscription.renew', 'critical', 'approval_required', true, true, false, true),
  ('M-11', 'mcp', 'mcp.subscription.cancel', 'mcp.subscription.cancel', 'critical', 'approval_required', true, true, false, true),
  ('M-12', 'mcp', 'mcp.plan.view', 'mcp.plan.view', 'low', 'direct', false, false, false, true),
  ('M-13', 'mcp', 'mcp.notification.view', 'mcp.notification.view', 'low', 'direct', false, false, false, true),
  ('M-14', 'mcp', 'mcp.notification.send', 'mcp.notification.send', 'high', 'approval_required', true, false, false, true),
  ('M-15', 'mcp', 'mcp.notification.manage', 'mcp.notification.manage', 'medium', 'direct', false, false, false, true),
  ('M-16', 'mcp', 'mcp.dashboard.view', 'mcp.dashboard.view', 'low', 'direct', false, false, false, true),
  ('M-17', 'mcp', 'mcp.token.issue', 'mcp.token.issue', 'critical', 'approval_required', true, true, false, true),
  ('M-18', 'mcp', 'mcp.token.revoke', 'mcp.token.revoke', 'critical', 'approval_required', true, true, false, false),
  ('M-19', 'mcp', 'mcp.tool.disable', 'mcp.tool.disable', 'high', 'approval_required', true, false, false, true),
  ('HUB-01', 'agent_hub', 'hub.agent.view', 'hub.agent.view', 'low', 'direct', false, false, false, true),
  ('HUB-02', 'agent_hub', 'hub.agent.create', 'hub.agent.create', 'high', 'approval_required', true, false, false, true),
  ('HUB-03', 'agent_hub', 'hub.agent.delete', 'hub.agent.delete', 'critical', 'approval_required', true, true, false, true),
  ('HUB-04', 'agent_hub', 'hub.agent.start_stop', 'hub.agent.start_stop', 'high', 'approval_required', true, false, false, true),
  ('HUB-05', 'agent_hub', 'hub.agent.key.manage', 'hub.agent.key.manage', 'critical', 'approval_required', true, true, false, true),
  ('HUB-06', 'agent_hub', 'hub.task.create', 'hub.task.create', 'medium', 'direct', false, false, false, true),
  ('HUB-07', 'agent_hub', 'hub.task.view', 'hub.task.view', 'low', 'direct', false, false, false, true),
  ('HUB-08', 'agent_hub', 'hub.task.execute', 'hub.task.execute', 'high', 'approval_required', true, false, false, true),
  ('HUB-09', 'agent_hub', 'hub.task.assign', 'hub.task.assign', 'medium', 'direct', false, false, false, true),
  ('HUB-10', 'agent_hub', 'hub.memory.view', 'hub.memory.view', 'medium', 'direct', false, false, false, true),
  ('HUB-11', 'agent_hub', 'hub.memory.share', 'hub.memory.share', 'high', 'approval_required', true, false, false, true),
  ('HUB-12', 'agent_hub', 'hub.approval.grant', 'hub.approval.grant', 'high', 'approval_required', true, false, false, true),
  ('HUB-13', 'agent_hub', 'hub.budget.configure', 'hub.budget.configure', 'high', 'approval_required', true, false, false, true),
  ('HUB-14', 'agent_hub', 'hub.tool.allowlist.manage', 'hub.tool.allowlist.manage', 'critical', 'approval_required', true, true, false, true),
  ('HUB-15', 'agent_hub', 'hub.gateway.admin', 'hub.gateway.admin', 'critical', 'approval_required', true, true, false, true),
  ('HUB-16', 'agent_hub', 'hub.workflow.create', 'hub.workflow.create', 'high', 'approval_required', true, false, false, true),
  ('HUB-17', 'agent_hub', 'hub.workflow.run', 'hub.workflow.run', 'high', 'approval_required', true, false, false, true),
  ('HUB-18', 'agent_hub', 'hub.workflow.delete', 'hub.workflow.delete', 'high', 'approval_required', true, false, false, true),
  ('HUB-19', 'agent_hub', 'hub.workflow.action.create_ticket', 'hub.workflow.action.create_ticket', 'critical', 'approval_required', true, true, false, true),
  ('HUB-20', 'agent_hub', 'hub.workflow.action.send_whatsapp', 'hub.workflow.action.send_whatsapp', 'critical', 'approval_required', true, true, false, true),
  ('HUB-21', 'agent_hub', 'hub.workflow.action.mcp_tool_call', 'hub.workflow.action.mcp_tool_call', 'critical', 'approval_required', true, true, false, true),
  ('HUB-22', 'agent_hub', 'hub.workflow.action.aqar_proxy_call', 'hub.workflow.action.aqar_proxy_call', 'critical', 'approval_required', true, true, false, true),
  ('HUB-23', 'agent_hub', 'hub.session.view', 'hub.session.view', 'low', 'direct', false, false, false, true),
  ('HUB-24', 'agent_hub', 'hub.gateway.impersonate', 'hub.gateway.impersonate', 'forbidden', 'forbidden', false, false, false, true),
  ('SIE-01', 'sie', 'sie.use', 'sie.use', 'medium', 'direct', false, false, true, true),
  ('SIE-02', 'sie', 'sie.access.grant', 'sie.access.grant', 'high', 'approval_required', true, false, false, true),
  ('SIE-03', 'sie', 'sie.access.revoke', 'sie.access.revoke', 'high', 'approval_required', true, false, false, true),
  ('SIE-04', 'sie', 'sie.quota.view', 'sie.quota.view', 'low', 'direct', false, false, false, true),
  ('SIE-05', 'sie', 'sie.quota.manage', 'sie.quota.manage', 'high', 'approval_required', true, false, true, true),
  ('SIE-06', 'sie', 'sie.edition.assign', 'sie.edition.assign', 'critical', 'approval_required', true, true, false, true),
  ('SIE-07', 'sie', 'sie.settings.manage', 'sie.settings.manage', 'high', 'approval_required', true, false, false, false),
  ('SIE-08', 'sie', 'sie.scenario.view', 'sie.scenario.view', 'low', 'direct', false, false, false, false),
  ('SIE-09', 'sie', 'sie.scenario.edit_deploy', 'sie.scenario.edit_deploy', 'forbidden', 'forbidden', false, false, false, true),
  ('SIE-10', 'sie', 'sie.audit.view', 'sie.audit.view', 'medium', 'direct', false, false, false, false),
  ('SIE-11', 'sie', 'sie.channel.link', 'sie.channel.link', 'high', 'approval_required', true, false, false, false),
  ('SIE-12', 'sie', 'sie.self_downgrade', 'sie.self_downgrade', 'low', 'direct', false, false, false, false),
  ('MB-01', 'mailbox', 'mailbox.admin.manage', 'mailbox.admin.manage', 'high', 'approval_required', true, false, false, true),
  ('MB-02', 'mailbox', 'mailbox.inbox.view_basic', 'mailbox.inbox.view_basic', 'low', 'direct', false, false, false, true),
  ('MB-03', 'mailbox', 'mailbox.inbox.read_sensitive', 'mailbox.inbox.read_sensitive', 'high', 'direct', true, false, false, true),
  ('MB-04', 'mailbox', 'mailbox.send', 'mailbox.send', 'medium', 'direct', false, false, false, true),
  ('MB-05', 'mailbox', 'mailbox.invite.create', 'mailbox.invite.create', 'high', 'approval_required', true, false, false, true),
  ('MB-06', 'mailbox', 'mailbox.password.reset', 'mailbox.password.reset', 'high', 'approval_required', true, false, false, true),
  ('MB-07', 'mailbox', 'mailbox.scheduled.send', 'mailbox.scheduled.send', 'medium', 'direct', false, false, false, false),
  ('E-01', 'emp', 'emp.attendance.view', 'emp.attendance.view', 'medium', 'direct', false, false, false, true),
  ('E-02', 'emp', 'emp.attendance.manage', 'emp.attendance.manage', 'high', 'approval_required', true, false, false, true),
  ('E-03', 'emp', 'emp.employees.manage', 'emp.employees.manage', 'high', 'approval_required', true, false, false, true),
  ('E-04', 'emp', 'emp.role.manage', 'emp.role.manage', 'critical', 'approval_required', true, true, false, true),
  ('E-05', 'emp', 'emp.reports.view', 'emp.reports.view', 'medium', 'direct', false, false, false, true)
on conflict (product_id, operation_key) do nothing;

-- Entitlement bindings (V2 §2.4). Groups AND together; rows in a group are OR.
insert into public.central_entitlement_bindings (operation_id, entitlement_key, entitlement_source, subject_kind, evaluation,  binding_group, notes)
select o.id, v.entitlement_key, v.entitlement_source, v.subject_kind, v.evaluation, v.binding_group, v.notes
from (values
  ('whatsapp.channel.view', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.channel.connect', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.channel.delete', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.inbox.view_basic', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.inbox.read_sensitive', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.reply_individual', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.send_template', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.send_bulk_campaign', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.schedule_send', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.template.view', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.template.create_edit', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.template.delete', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.autoreply.manage', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.flow.manage', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.campaign.view', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.report.view', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.report.export', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.billing.view', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.billing.manage', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.webhook.manage', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.team.manage', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.channel.configure', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.api_key.manage', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('whatsapp.otp.sender.manage', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('aqar.payments.view_basic', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.payments.view_sensitive', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.payments.confirm', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.payments.reject', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.apartments.create_edit', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.apartments.delete', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.tenants.view_basic', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.tenants.view_sensitive', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.tenants.manage', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.automation.rules.toggle', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.automation.templates.edit', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.whatsapp.send_alert', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.whatsapp.send_alert', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 1, null),
  ('aqar.whatsapp.inbox.read', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.whatsapp.link.create', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.reports.export_basic', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.reports.export_sensitive', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.admin.panel.read', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.push.manage', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('aqar.audit.read_cross_owner', 'aqar_access', 'aqar_app_access', 'landlord', 'aqar.ensure_setup', 0, 'Cross-project (Aqar Supabase): evaluated by aqar proxy in Phase 3; in-DB evaluation fail-closes until then (product seeds monitor).'),
  ('hr.employees.view_basic', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.employees.view_basic', 'hr_employees', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.employees.view_basic', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.employees.view_sensitive', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.employees.view_sensitive', 'hr_employees', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.employees.view_sensitive', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.employees.manage', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.employees.manage', 'hr_employees', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.employees.manage', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.payroll.view', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.payroll.view', 'hr_payroll', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.payroll.view', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.payroll.manage', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.payroll.manage', 'hr_payroll', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.payroll.manage', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.leave.view_basic', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.leave.view_basic', 'hr_leave', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.leave.view_basic', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.leave.view_sensitive', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.leave.view_sensitive', 'hr_leave', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.leave.view_sensitive', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.leave.manage', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.leave.manage', 'hr_leave', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.leave.manage', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.tasks.view', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.tasks.view', 'hr_tasks', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.tasks.view', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.tasks.manage', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.tasks.manage', 'hr_tasks', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.tasks.manage', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.attendance.view', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.attendance.view', 'hr_attendance', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.attendance.view', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.attendance.manage', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.attendance.manage', 'hr_attendance', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.attendance.manage', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.reports.view', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.reports.view', 'hr_reports', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.reports.view', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.audit.view', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.audit.view', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('hr.employee.link', 'hr', 'plan_features', 'company', '_hr_entitled', 0, null),
  ('hr.employee.link', 'hr_employees', 'plan_features', 'company', '_hr_entitled', 1, null),
  ('hr.employee.link', 'hr_module_enabled', 'platform_switch', 'none', '_feature_on', 2, null),
  ('store.requests.decide', 'store_support', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('store.subscription.pause_resume', 'store_support', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('store.subscription.change_terms', 'store_support', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('store.integrations.manage', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('store.integrations.manage', 'shopify_integration', 'plan_features', 'company', 'company_has_feature', 1, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('store.ihub.sync', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.connect', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.disconnect', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.rotate_secret', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.oauth.manage', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.test', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.view_role.set', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.records.lookup_basic', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.records.lookup_sensitive', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.records.link', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.shopify.admin', 'shopify_integration', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.credentials.view', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('ihub.webhooks.manage', 'integrations_hub', 'plan_features', 'company', 'company_has_feature', 0, 'D-9: NOT LIVE for bundle until separate commercial change + entitlement testing'),
  ('mcp.whatsapp.send', 'whatsapp_sender', 'plan_features', 'customer', 'owned_feature_keys', 0, null),
  ('sie.use', 'sie_access', 'sie_access', 'customer', 'sie_my_entitlement', 0, 'customer_sie_access row: enabled, unexpired, messages_used < message_quota'),
  ('sie.quota.manage', 'sie_access', 'sie_access', 'customer', 'sie_my_entitlement', 0, 'customer_sie_access row: enabled, unexpired, messages_used < message_quota')
) as v(operation_key, entitlement_key, entitlement_source, subject_kind, evaluation, binding_group, notes)
join public.central_operations o on o.operation_key = v.operation_key
where not exists (select 1 from public.central_entitlement_bindings b
                   where b.operation_id = o.id
                     and b.entitlement_key = v.entitlement_key
                     and b.binding_group = v.binding_group);

-- Approval policies mirroring matrix defaults (version 1, TTL 72h per D-7).
insert into public.central_approval_policies (product_id, operation_id, decision, requires_step_up, ttl_hours, version)
select o.product_id, o.id, o.default_approval, (o.requires_step_up or o.sensitivity = 'critical'), 72, 1
from public.central_operations o
where not exists (select 1 from public.central_approval_policies p
                   where p.operation_id = o.id and p.is_active);

-- ── 5) Canonicalisation, hashing, redaction ─────────────────────────────────

create or replace function public.central_canonical_json(p_value jsonb)
returns text
language plpgsql immutable set search_path to 'public' as $$
declare
  v_type text := jsonb_typeof(p_value);
  v_out text;
begin
  if p_value is null or v_type = 'null' then
    return 'null';
  elsif v_type = 'object' then
    select '{' || coalesce(string_agg(
             to_jsonb(e.key)::text || ':' || public.central_canonical_json(e.value),
             ',' order by e.key), '') || '}'
      into v_out
      from jsonb_each(p_value) e;
    return v_out;
  elsif v_type = 'array' then
    -- Array order is significant in payloads (V2 §5.2): preserved as-is.
    select '[' || coalesce(string_agg(public.central_canonical_json(e.value), ','
                                      order by e.ord), '') || ']'
      into v_out
      from jsonb_array_elements(p_value) with ordinality as e(value, ord);
    return v_out;
  else
    -- Scalars: jsonb text form is already normalised (numbers, booleans,
    -- quoted strings). UUIDs arrive as strings; callers lowercase them.
    return p_value::text;
  end if;
end $$;
comment on function public.central_canonical_json(jsonb) is
  '177: recursive key-sorted canonical JSON (V2 §4.1/§5.2). Arrays keep order.';

create or replace function public.central_sha256(p_text text)
returns text
language sql immutable set search_path to 'public' as $$
  select encode(extensions.digest(coalesce(p_text, ''), 'sha256'), 'hex');
$$;

create or replace function public.central_payload_hash(p_payload jsonb)
returns text
language sql immutable set search_path to 'public' as $$
  select public.central_sha256(public.central_canonical_json(coalesce(p_payload, 'null'::jsonb)));
$$;
comment on function public.central_payload_hash(jsonb) is
  '177: SHA-256 of canonical JSON. Approval payload hashes additionally bind '
  'product/operation/subjects/scope (see central_bound_payload_hash).';

-- Bound payload hash (V2 §5.2): approval for subject A cannot replay for B.
create or replace function public.central_bound_payload_hash(
  p_product text, p_operation_key text,
  p_subject_user_id uuid, p_subject_company_id uuid, p_subject_channel_id text,
  p_subject_landlord_id uuid, p_subject_connection_id text,
  p_scope_hash text, p_payload jsonb)
returns text
language sql immutable set search_path to 'public' as $$
  select public.central_payload_hash(jsonb_build_object(
    'product_id', p_product,
    'operation_key', p_operation_key,
    'subject_user_id', lower(coalesce(p_subject_user_id::text, '')),
    'subject_company_id', lower(coalesce(p_subject_company_id::text, '')),
    'subject_channel_id', coalesce(p_subject_channel_id, ''),
    'subject_landlord_id', lower(coalesce(p_subject_landlord_id::text, '')),
    'subject_connection_id', coalesce(p_subject_connection_id, ''),
    'scope_hash', coalesce(p_scope_hash, ''),
    'payload', coalesce(p_payload, 'null'::jsonb)));
$$;
revoke all on function public.central_bound_payload_hash(text,text,uuid,uuid,text,uuid,text,text,jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.central_redact_jsonb(p_value jsonb)
returns jsonb
language plpgsql immutable set search_path to 'public' as $$
declare
  v_type text := jsonb_typeof(p_value);
  v_out jsonb;
begin
  if p_value is null then
    return null;
  elsif v_type = 'object' then
    select coalesce(jsonb_object_agg(
             e.key,
             case when e.key ~* '(password|passwd|secret|token|otp|pin|authorization|api[_-]?key|credential|private[_-]?key|session)'
                  then '"[redacted]"'::jsonb
                  else public.central_redact_jsonb(e.value) end), '{}'::jsonb)
      into v_out
      from jsonb_each(p_value) e;
    return v_out;
  elsif v_type = 'array' then
    select coalesce(jsonb_agg(public.central_redact_jsonb(e.value) order by e.ord), '[]'::jsonb)
      into v_out
      from jsonb_array_elements(p_value) with ordinality as e(value, ord);
    return v_out;
  else
    return p_value;
  end if;
end $$;
revoke all on function public.central_redact_jsonb(jsonb) from public, anon, authenticated, service_role;

-- Server-generated canonical scope (V2 §4.1/§4.2). Client JSON is never trusted;
-- operations are derived from central_grants so scope and grants cannot diverge.
create or replace function public.central_build_scope(
  p_product text, p_operation_keys text[],
  p_scope_company_id uuid, p_scope_channel_id text, p_scope_landlord_id uuid,
  p_scope_connection_id text, p_scope_resource_kind text, p_scope_resource_id text,
  p_starts_at timestamptz, p_ends_at timestamptz)
returns jsonb
language plpgsql immutable set search_path to 'public' as $$
declare
  v_scope jsonb;
begin
  v_scope := jsonb_build_object(
    'product_id', p_product,
    'operations', coalesce((select jsonb_agg(k order by k)
                              from unnest(coalesce(p_operation_keys, '{}'::text[])) k), '[]'::jsonb),
    'valid_from', to_char(p_starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'valid_to', case when p_ends_at is null then null
                     else to_char(p_ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end);
  if p_scope_company_id is not null then
    v_scope := v_scope || jsonb_build_object('company_id', lower(p_scope_company_id::text));
  end if;
  if p_scope_channel_id is not null then
    v_scope := v_scope || jsonb_build_object('channel_id', p_scope_channel_id);
  end if;
  if p_scope_landlord_id is not null then
    v_scope := v_scope || jsonb_build_object('landlord_id', lower(p_scope_landlord_id::text));
  end if;
  if p_scope_connection_id is not null then
    v_scope := v_scope || jsonb_build_object('connection_id', p_scope_connection_id);
  end if;
  if p_scope_resource_kind is not null then
    v_scope := v_scope || jsonb_build_object('resource',
      jsonb_build_object('kind', p_scope_resource_kind, 'id', p_scope_resource_id));
  end if;
  return v_scope;
end $$;

create or replace function public.central_scope_hash(p_scope jsonb)
returns text language sql immutable set search_path to 'public' as $$
  select public.central_payload_hash(coalesce(p_scope, '{}'::jsonb));
$$;

-- Recompute a delegation's scope from its row + grants (tamper check, §4.5 step 5).
create or replace function public.central_delegation_scope(p_delegation_id uuid)
returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare
  d public.central_delegations;
  v_ops text[];
begin
  select * into d from public.central_delegations where id = p_delegation_id;
  if d.id is null then return null; end if;
  select coalesce(array_agg(o.operation_key order by o.operation_key), '{}')
    into v_ops
    from public.central_grants g
    join public.central_operations o on o.id = g.operation_id
   where g.delegation_id = d.id and g.revoked_at is null;
  return public.central_build_scope(d.product_id, v_ops, d.scope_company_id,
    d.scope_channel_id, d.scope_landlord_id, d.scope_connection_id,
    d.scope_resource_kind, d.scope_resource_id, d.starts_at, d.ends_at);
end $$;
revoke all on function public.central_delegation_scope(uuid) from public, anon, authenticated, service_role;

-- ── 6) Internal identity / entitlement helpers ──────────────────────────────

create or replace function public.central_is_owner_user(p_user_id uuid)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select p_user_id is not null and exists (
    select 1 from public.platform_authority a
    join public.profiles p on p.id = a.user_id
   where a.user_id = p_user_id and a.level = 'owner' and p.role = 'platform_owner');
$$;
revoke all on function public.central_is_owner_user(uuid) from public, anon, authenticated, service_role;

create or replace function public.central_owner_user_id()
returns uuid
language sql stable security definer set search_path to 'public' as $$
  select a.user_id from public.platform_authority a
  join public.profiles p on p.id = a.user_id
 where a.level = 'owner' and p.role = 'platform_owner'
 limit 1;
$$;
revoke all on function public.central_owner_user_id() from public, anon, authenticated, service_role;

create or replace function public.central_actor_tier(p_actor uuid)
returns text
language plpgsql stable security definer set search_path to 'public' as $$
declare v_role text;
begin
  if p_actor is null then return 'system'; end if;
  if public.central_is_owner_user(p_actor) then return 'owner'; end if;
  select role into v_role from public.profiles where id = p_actor;
  if v_role = 'admin' then return 'admin'; end if;
  if v_role = 'support' then return 'support'; end if;
  return 'staff';
end $$;
revoke all on function public.central_actor_tier(uuid) from public, anon, authenticated, service_role;

-- Read-only mirror of owned_feature_keys(subject) WITHOUT its caller guard
-- (024 raises when a non-admin asks about another user; a staff grantee acting
-- for a customer is exactly that case). Same tables/conditions, no writes.
create or replace function public.central_owned_feature_keys(p_user_id uuid)
returns text[]
language sql stable security definer set search_path to 'public' as $$
  select coalesce(array_agg(distinct pf.feature_key), '{}'::text[])
    from public.whatsapp_subscriptions s
    join public.subscription_plans sp on sp.key = s.plan
    join public.plan_features pf on pf.plan_id = sp.id and pf.enabled = true
   where s.user_id = p_user_id
     and s.status = 'active'
     and s.start_date <= now()
     and s.end_date > now();
$$;
revoke all on function public.central_owned_feature_keys(uuid) from public, anon, authenticated, service_role;

-- Read-only mirror of company_has_feature(key) (143) for an explicit company:
-- the live function only evaluates current_company_id() of the caller.
-- Suspension switch + plan path + company overrides, identical conditions.
create or replace function public.central_company_has_feature(p_company_id uuid, p_feature_key text)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select p_company_id is not null and not (
           public._feature_on('company_suspension_enforced')
           and exists (select 1 from public.companies c
                        where c.id = p_company_id and c.status = 'suspended'))
  and (
    exists (select 1
              from public.companies c
              join public.whatsapp_subscriptions s on (s.company_id = c.id or s.user_id = c.user_id)
              join public.subscription_plans sp on sp.key = s.plan
              join public.plan_features pf on pf.plan_id = sp.id and pf.enabled = true
             where c.id = p_company_id
               and s.status = 'active'
               and s.start_date <= now()
               and s.end_date > now()
               and pf.feature_key = p_feature_key)
    or exists (select 1 from public.company_feature_overrides o
                where o.company_id = p_company_id
                  and o.feature_key = p_feature_key
                  and o.status = 'active'
                  and (o.expires_at is null or o.expires_at > now())));
$$;
revoke all on function public.central_company_has_feature(uuid, text) from public, anon, authenticated, service_role;

-- Company of a subject user, server-derived (mirror of company_of query, 127,
-- without its caller guard; internal use only, result never returned to client
-- except as an entitlement yes/no).
create or replace function public.central_subject_company(p_user_id uuid)
returns uuid
language sql stable security definer set search_path to 'public' as $$
  select c.id from public.companies c
   where c.user_id = p_user_id
      or c.user_id = (select p.super_user_id from public.profiles p where p.id = p_user_id)
   order by (c.user_id = p_user_id) desc
   limit 1;
$$;
revoke all on function public.central_subject_company(uuid) from public, anon, authenticated, service_role;

-- SIE entitlement against customer_sie_access. Table shape is not in the local
-- migration copies (SIE-owned), so probe columns dynamically and fail closed
-- on anything unexpected. Authoritative counter: messages_used (never bypassed).
create or replace function public.central_sie_entitled(p_user_id uuid)
returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_cols text[];
  v_user_col text; v_enabled_col text; v_expires_col text;
  v_sql text; v_ok boolean;
begin
  if p_user_id is null or to_regclass('public.customer_sie_access') is null then
    return false;
  end if;
  select array_agg(column_name) into v_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'customer_sie_access';
  v_user_col := case when 'user_id' = any(v_cols) then 'user_id'
                     when 'customer_id' = any(v_cols) then 'customer_id' end;
  v_enabled_col := case when 'enabled' = any(v_cols) then 'enabled'
                        when 'is_enabled' = any(v_cols) then 'is_enabled'
                        when 'is_active' = any(v_cols) then 'is_active' end;
  v_expires_col := case when 'expires_at' = any(v_cols) then 'expires_at'
                        when 'end_date' = any(v_cols) then 'end_date' end;
  if v_user_col is null or not ('messages_used' = any(v_cols)) then
    return false;
  end if;
  v_sql := format('select exists (select 1 from public.customer_sie_access a where a.%I = $1', v_user_col);
  if v_enabled_col is not null then
    v_sql := v_sql || format(' and coalesce(a.%I, false)', v_enabled_col);
  end if;
  if v_expires_col is not null then
    v_sql := v_sql || format(' and (a.%I is null or a.%I > now())', v_expires_col, v_expires_col);
  end if;
  if 'message_quota' = any(v_cols) then
    v_sql := v_sql || ' and (a.message_quota is null or a.messages_used < a.message_quota)';
  end if;
  v_sql := v_sql || ')';
  execute v_sql into v_ok using p_user_id;
  return coalesce(v_ok, false);
exception when others then
  return false;  -- fail closed; shape verified live in Phase 0-A follow-up
end $$;
revoke all on function public.central_sie_entitled(uuid) from public, anon, authenticated, service_role;

-- Evaluate all entitlement bindings of an operation against the SUBJECT.
-- Returns jsonb {ok, reason_code, failed_key}. Groups AND; rows in a group OR.
create or replace function public.central_entitlement_check(
  p_operation_id uuid, p_subject_user_id uuid, p_subject_company_id uuid,
  p_subject_landlord_id uuid)
returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_group record;
  v_binding record;
  v_company uuid := p_subject_company_id;
  v_group_ok boolean;
  v_row_ok boolean;
  v_any boolean := false;
begin
  if v_company is null and p_subject_user_id is not null then
    v_company := public.central_subject_company(p_subject_user_id);
  end if;
  for v_group in
    select distinct binding_group from public.central_entitlement_bindings
     where operation_id = p_operation_id and required
     order by binding_group
  loop
    v_any := true;
    v_group_ok := false;
    for v_binding in
      select * from public.central_entitlement_bindings
       where operation_id = p_operation_id and required
         and binding_group = v_group.binding_group
    loop
      v_row_ok := case v_binding.entitlement_source
        when 'platform_switch' then public._feature_on(v_binding.entitlement_key)
        when 'sie_access' then public.central_sie_entitled(p_subject_user_id)
        when 'aqar_app_access' then false  -- cross-project; aqar proxy evaluates in Phase 3 (monitor until then)
        when 'plan_features' then
          case v_binding.subject_kind
            when 'customer' then p_subject_user_id is not null
              and v_binding.entitlement_key = any(public.central_owned_feature_keys(p_subject_user_id))
            when 'company' then v_company is not null
              and public.central_company_has_feature(v_company, v_binding.entitlement_key)
            else false end
        when 'company_override' then v_company is not null
          and public.central_company_has_feature(v_company, v_binding.entitlement_key)
        else false end;
      if v_row_ok then v_group_ok := true; exit; end if;
    end loop;
    if not v_group_ok then
      return jsonb_build_object('ok', false, 'reason_code', 'entitlement_denied',
        'binding_group', v_group.binding_group,
        'failed_keys', (select jsonb_agg(entitlement_key)
                          from public.central_entitlement_bindings
                         where operation_id = p_operation_id and required
                           and binding_group = v_group.binding_group));
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'reason_code', null, 'has_bindings', v_any);
end $$;
revoke all on function public.central_entitlement_check(uuid,uuid,uuid,uuid)
  from public, anon, authenticated, service_role;

-- ── 7) Audit writer + notifications (internal) ──────────────────────────────

create or replace function public.central_audit_write(
  p_event_type text, p_product_id text, p_operation_key text,
  p_actor_id uuid, p_subject_user_id uuid, p_subject_company_id uuid,
  p_subject_channel_id text, p_target_user_id uuid, p_delegation_id uuid,
  p_request_id uuid, p_execution_token_id uuid, p_execution_id uuid,
  p_decision text, p_reason_code text, p_old_value jsonb, p_new_value jsonb,
  p_context jsonb, p_step_up boolean, p_retention_class text)
returns uuid
language plpgsql security definer set search_path to 'public' as $$
declare v_id uuid;
begin
  insert into public.central_audit_log (
    event_type, product_id, operation_key, action_key, actor_id, actor_tier,
    subject_user_id, subject_company_id, subject_channel_id, target_user_id,
    delegation_id, grant_id, request_id, execution_token_id, execution_id,
    decision, reason_code, old_value, new_value, context, source, step_up,
    retention_class)
  values (
    p_event_type, p_product_id, p_operation_key, p_operation_key, p_actor_id,
    public.central_actor_tier(p_actor_id),
    p_subject_user_id, p_subject_company_id, p_subject_channel_id, p_target_user_id,
    p_delegation_id, p_delegation_id, p_request_id, p_execution_token_id, p_execution_id,
    p_decision, p_reason_code,
    public.central_redact_jsonb(p_old_value), public.central_redact_jsonb(p_new_value),
    public.central_redact_jsonb(p_context), 'rpc', coalesce(p_step_up, false),
    coalesce(p_retention_class, 'operational'))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.central_audit_write(text,text,text,uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,boolean,text)
  from public, anon, authenticated, service_role;

create or replace function public.central_retention_class(p_product text, p_operation_key text, p_event_type text)
returns text
language sql immutable set search_path to 'public' as $$
  select case
    when p_event_type like 'grant.%' or p_event_type like 'delegation.%'
      or p_event_type like 'approval.%' or p_event_type like 'policy.%'
      or p_event_type like 'governance.%' or p_product = 'governance'
      or coalesce(p_operation_key, '') like '%governance%'
      then 'governance'
    when coalesce(p_operation_key, '') ~ '(refund|subscription|billing|payment|wallet|quota)'
      then 'financial'
    when coalesce(p_operation_key, '') ~ '(sensitive|payroll|credentials|export)'
      then 'sensitive'
    else 'operational' end;
$$;
revoke all on function public.central_retention_class(text,text,text) from public, anon, authenticated, service_role;

-- In-dashboard notification (public.notifications: user_id,title,message,type,
-- link,category,reference_id — migrations 011/014/068). Best-effort: a
-- notification failure must never roll back a governance decision, but the
-- decision itself is always audited before this is called.
create or replace function public.central_notify(
  p_user_id uuid, p_title text, p_message text, p_link text, p_reference_id uuid)
returns void
language plpgsql security definer set search_path to 'public' as $$
begin
  if p_user_id is null then return; end if;
  begin
    insert into public.notifications (user_id, title, message, type, link, category, reference_id)
    values (p_user_id, p_title, p_message, 'warning', p_link, 'security', p_reference_id);
  exception when others then
    raise notice 'central_notify failed for %: %', p_user_id, sqlerrm;
  end;
end $$;
revoke all on function public.central_notify(uuid,text,text,text,uuid) from public, anon, authenticated, service_role;

-- ── 8) Policy resolution + delegation liveness ──────────────────────────────

create or replace function public.central_policy_resolve(p_operation_id uuid)
returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_op public.central_operations;
  v_pol public.central_approval_policies;
  v_decision text;
  v_rank int;
begin
  select * into v_op from public.central_operations where id = p_operation_id;
  if v_op.id is null then return null; end if;
  select * into v_pol from public.central_approval_policies
   where operation_id = v_op.id and is_active
   order by version desc limit 1;
  if v_pol.id is null then
    select * into v_pol from public.central_approval_policies
     where product_id = v_op.product_id and operation_id is null and is_active
       and (sensitivity_min is null or
            (case v_op.sensitivity when 'low' then 1 when 'medium' then 2
                  when 'high' then 3 when 'critical' then 4 else 5 end)
            >= (case sensitivity_min when 'low' then 1 when 'medium' then 2
                  when 'high' then 3 when 'critical' then 4 else 5 end))
     order by version desc limit 1;
  end if;
  v_decision := coalesce(v_pol.decision, v_op.default_approval);
  -- No-downgrade floor (D-2/§6): mandatory approval/forbidden can never be
  -- relaxed by a policy row, even one inserted outside the policy RPC.
  if v_op.default_approval = 'forbidden' then
    v_decision := 'forbidden';
  elsif v_op.mandatory and v_op.default_approval = 'approval_required'
        and v_decision = 'direct' then
    v_decision := 'approval_required';
  end if;
  v_rank := case v_decision when 'forbidden' then 3 when 'approval_required' then 2 else 1 end;
  return jsonb_build_object(
    'decision', v_decision, 'rank', v_rank,
    'policy_id', v_pol.id, 'policy_version', v_pol.version,
    'approver_user_id', v_pol.approver_user_id,
    'requires_step_up', coalesce(v_pol.requires_step_up, false)
                        or v_op.requires_step_up or v_op.sensitivity = 'critical',
    'ttl_hours', coalesce(v_pol.ttl_hours, 72));
end $$;
revoke all on function public.central_policy_resolve(uuid) from public, anon, authenticated, service_role;

-- Live = window contains now, status not terminal/suspended/draft, no
-- revocation event for the delegation. Stored status is only a cache (§4.5).
create or replace function public.central_delegation_live(p_delegation_id uuid)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from public.central_delegations d
     where d.id = p_delegation_id
       and d.status in ('scheduled','active')
       and d.starts_at <= now()
       and (d.ends_at is null or d.ends_at > now())
       and not exists (select 1 from public.central_revocations r
                        where r.target_type = 'delegation' and r.target_id = d.id
                          and r.revoked_at <= now()));
$$;
revoke all on function public.central_delegation_live(uuid) from public, anon, authenticated, service_role;

-- Does the actor hold a live governance grant? (Permission Administrator
-- check, D-3: implemented, but nobody holds one until the owner grants it;
-- governance.grants.manage itself is never redelegatable — enforced in create.)
create or replace function public.central_has_governance_grant(p_actor uuid, p_operation_key text)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1
      from public.central_delegations d
      join public.central_grants g on g.delegation_id = d.id and g.revoked_at is null
      join public.central_operations o on o.id = g.operation_id
     where d.grantee_id = p_actor
       and o.operation_key = p_operation_key
       and public.central_delegation_live(d.id)
       and not exists (select 1 from public.central_revocations r
                        where r.target_type = 'grant' and r.target_id = g.id
                          and r.revoked_at <= now()));
$$;
revoke all on function public.central_has_governance_grant(uuid, text) from public, anon, authenticated, service_role;

create or replace function public.central_can_govern(p_actor uuid)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select public.central_is_owner_user(p_actor)
      or public.central_has_governance_grant(p_actor, 'platform.governance.grants.view')
      or public.central_has_governance_grant(p_actor, 'platform.governance.grants.manage');
$$;
revoke all on function public.central_can_govern(uuid) from public, anon, authenticated, service_role;

-- ── 9) Authorize (V2 §4.5, fail-closed, every decision audited) ─────────────
-- Internal form takes an explicit actor so token consumption can re-run the
-- full sequence for the token's bound actor; the public RPC always passes
-- auth.uid(). p_via_token=true means a valid single-use token already carries
-- the approval (and the approver's step-up), so approval_required/step-up do
-- not re-block execution; every other check still runs live.
create or replace function public.central_authorize_internal(
  p_actor uuid, p_product text, p_action text, p_context jsonb,
  p_via_token boolean default false, p_token_delegation_id uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_subject_user uuid := public.central_uuid_or_null(v_ctx ->> 'subject_user_id');
  v_subject_company uuid := public.central_uuid_or_null(v_ctx ->> 'subject_company_id');
  v_subject_channel text := nullif(v_ctx ->> 'subject_channel_id', '');
  v_subject_landlord uuid := public.central_uuid_or_null(v_ctx ->> 'subject_landlord_id');
  v_subject_connection text := nullif(v_ctx ->> 'subject_connection_id', '');
  v_resource_kind text := nullif(v_ctx ->> 'resource_kind', '');
  v_resource_id text := nullif(v_ctx ->> 'resource_id', '');
  v_product public.central_products;
  v_op public.central_operations;
  v_policy jsonb;
  v_ent jsonb;
  v_decision text; v_reason text; v_allowed boolean := false;
  v_delegation_id uuid; v_approval_required boolean := false;
  v_step_up_required boolean := false; v_hard boolean := false;
  v_match record; v_best_rank int := -1; v_any_delegation boolean := false;
  v_scope_ok boolean; v_existing_request uuid;
begin
  -- Step 1: identity (JWT only; body.user_id is never identity, D-11).
  if p_actor is null then
    v_decision := 'deny'; v_reason := 'identity_invalid'; v_hard := true;
  elsif coalesce(public.is_banned(p_actor), false) then
    v_decision := 'deny'; v_reason := 'account_banned'; v_hard := true;
  elsif p_actor = auth.uid() and not coalesce(public.account_is_active(), false) then
    -- account_is_active() evaluates the caller; for token re-checks the actor
    -- IS the caller, so this branch covers both paths.
    v_decision := 'deny'; v_reason := 'identity_invalid'; v_hard := true;
  end if;

  if v_decision is null then
    select * into v_product from public.central_products where product_id = p_product;
    select * into v_op from public.central_operations
     where product_id = p_product and operation_key = p_action;
    if v_product.product_id is null or v_op.id is null then
      v_decision := 'deny'; v_reason := 'operation_not_found'; v_hard := true;
    elsif v_product.status in ('suspended', 'no_own_auth_model', 'deprecated') then
      v_decision := 'deny'; v_reason := 'product_suspended'; v_hard := true;
    elsif v_op.default_approval = 'forbidden' then
      v_decision := 'deny'; v_reason := 'forbidden'; v_hard := true;
    elsif not v_op.enabled then
      v_decision := 'deny'; v_reason := 'operation_disabled'; v_hard := true;
    end if;
  end if;

  -- Step 2: owner fast path (no delegation rows). Critical ops still need a
  -- fresh step-up; forbidden/disabled/suspended already denied above.
  if v_decision is null and public.central_is_owner_user(p_actor) then
    v_policy := public.central_policy_resolve(v_op.id);
    if coalesce((v_policy ->> 'requires_step_up')::boolean, false)
       and v_op.sensitivity = 'critical'
       and not coalesce(public.step_up_fresh(), false) then
      v_decision := 'step_up_required'; v_reason := 'step_up_required';
      v_step_up_required := true;
    else
      v_decision := 'allow'; v_reason := 'owner'; v_allowed := true;
    end if;
  end if;

  -- Self-subject fast path: acting on your own account is governed by the
  -- existing product gates (RLS, entitlement, account gate); central
  -- delegations govern acting for OTHERS. Documented compatibility rule.
  if v_decision is null and v_subject_user is not null and v_subject_user = p_actor then
    v_decision := 'allow'; v_reason := 'self_subject'; v_allowed := true;
  end if;

  if v_decision is null then
    v_policy := public.central_policy_resolve(v_op.id);
    if (v_policy ->> 'decision') = 'forbidden' then
      v_decision := 'deny'; v_reason := 'forbidden'; v_hard := true;
    end if;
  end if;

  -- Steps 3-5: live delegations + revocations + scope, most-restrictive wins.
  if v_decision is null then
    for v_match in
      select d.id as delegation_id, d.approval_mode, d.ends_at, g.id as grant_id
        from public.central_delegations d
        join public.central_grants g on g.delegation_id = d.id and g.revoked_at is null
       where d.grantee_id = p_actor
         and d.product_id = p_product
         and g.operation_id = v_op.id
         and (p_token_delegation_id is null or d.id = p_token_delegation_id)
         and public.central_delegation_live(d.id)
         and not exists (select 1 from public.central_revocations r
                          where r.target_type = 'grant' and r.target_id = g.id
                            and r.revoked_at <= now())
       order by d.ends_at nulls last, d.created_at
    loop
      -- Scope match: every pinned scope dimension must equal the context
      -- subject; a pinned dimension with no context value mismatches.
      select (d.scope_company_id is null or d.scope_company_id = v_subject_company)
         and (d.scope_channel_id is null or d.scope_channel_id = v_subject_channel)
         and (d.scope_landlord_id is null or d.scope_landlord_id = v_subject_landlord)
         and (d.scope_connection_id is null or d.scope_connection_id = v_subject_connection)
         and (d.scope_resource_kind is null
              or (d.scope_resource_kind = v_resource_kind and d.scope_resource_id = v_resource_id))
         and public.central_scope_hash(public.central_delegation_scope(d.id)) = d.scope_hash
        into v_scope_ok
        from public.central_delegations d where d.id = v_match.delegation_id;
      if not coalesce(v_scope_ok, false) then
        continue;
      end if;
      v_any_delegation := true;
      declare
        v_rank int := (v_policy ->> 'rank')::int;
      begin
        if v_match.approval_mode = 'approval_required' then
          v_rank := greatest(v_rank, 2);  -- delegation may only tighten (§6)
        end if;
        if v_rank > v_best_rank then
          v_best_rank := v_rank;
          v_delegation_id := v_match.delegation_id;
        end if;
      end;
    end loop;

    if not v_any_delegation then
      v_decision := 'deny';
      -- Distinguish revoked/suspended from never-granted for the audit trail.
      if exists (select 1 from public.central_delegations d
                  join public.central_grants g on g.delegation_id = d.id
                 where d.grantee_id = p_actor and d.product_id = p_product
                   and g.operation_id = v_op.id
                   and (d.status in ('suspended','revoked') or g.revoked_at is not null
                        or exists (select 1 from public.central_revocations r
                                    where r.revoked_at <= now()
                                      and ((r.target_type = 'delegation' and r.target_id = d.id)
                                        or (r.target_type = 'grant' and r.target_id = g.id))))) then
        v_reason := 'revoked';
      else
        v_reason := 'grant_not_found';
      end if;
    end if;
  end if;

  -- Step 6: entitlement of the SUBJECT (grant never creates entitlement).
  if v_decision is null then
    v_ent := public.central_entitlement_check(v_op.id, v_subject_user,
                                              v_subject_company, v_subject_landlord);
    if not coalesce((v_ent ->> 'ok')::boolean, false) then
      v_decision := 'deny'; v_reason := 'entitlement_denied';
    end if;
  end if;

  -- Steps 7-8: approval policy + step-up.
  if v_decision is null then
    v_approval_required := v_best_rank >= 2;
    v_step_up_required := coalesce((v_policy ->> 'requires_step_up')::boolean, false);
    if v_approval_required and not p_via_token then
      v_decision := 'approval_required'; v_reason := 'approval_required';
      select r.id into v_existing_request
        from public.central_approval_requests r
       where r.delegation_id = v_delegation_id and r.operation_id = v_op.id
         and r.status = 'pending' and r.expires_at > now()
         and (nullif(v_ctx ->> 'payload_hash', '') is null
              or r.payload_hash = v_ctx ->> 'payload_hash')
       order by r.created_at desc limit 1;
    elsif not v_approval_required and v_step_up_required
          and not coalesce(public.step_up_fresh(), false) then
      -- NOTE: step_up_fresh() (053) only ever returns true for the platform
      -- owner, so a non-owner critical DIRECT operation cannot pass today.
      -- That is the existing step-up model, surfaced honestly, not bypassed.
      v_decision := 'step_up_required'; v_reason := 'step_up_required';
    else
      v_decision := 'allow'; v_reason := 'granted'; v_allowed := true;
    end if;
  end if;

  -- Monitor mode: would-be denies/approval/step-up become allowed+audited,
  -- except hard denies (identity, forbidden, suspended, unknown, disabled).
  if v_product.enforcement_mode = 'monitor' and not v_hard and not v_allowed then
    perform public.central_audit_write(
      'access.monitor', p_product, p_action, p_actor, v_subject_user,
      v_subject_company, v_subject_channel, null, v_delegation_id, v_existing_request,
      null, null, 'monitor_deny', v_reason, null, null,
      jsonb_build_object('would_decide', v_decision, 'context_keys',
                         (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(v_ctx) k)),
      false, 'ephemeral');
    return jsonb_build_object(
      'allowed', true, 'decision', 'monitor_deny', 'reason_code', v_reason,
      'delegation_id', v_delegation_id, 'approval_required', v_approval_required,
      'step_up_required', v_step_up_required, 'approval_request_id', v_existing_request,
      'enforcement_mode', 'monitor');
  end if;

  -- Step 9: audit every decision. If this insert fails the whole call fails
  -- (fail-closed) — there is deliberately no exception handler here.
  perform public.central_audit_write(
    case when v_allowed then 'operation.authorized'
         when v_decision = 'approval_required' then 'approval.required'
         else 'access.denied' end,
    p_product, p_action, p_actor, v_subject_user, v_subject_company,
    v_subject_channel, null, v_delegation_id, v_existing_request, null, null,
    case when v_allowed then 'allow'
         when v_decision = 'approval_required' then 'approval_required'
         else 'deny' end,
    v_reason, null, null,
    jsonb_build_object('via_token', p_via_token, 'context_keys',
                       (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(v_ctx) k)),
    coalesce(public.step_up_fresh(), false),
    public.central_retention_class(p_product, p_action, 'access'));

  return jsonb_build_object(
    'allowed', v_allowed, 'decision', v_decision, 'reason_code', v_reason,
    'delegation_id', v_delegation_id, 'approval_required', v_approval_required,
    'step_up_required', v_step_up_required, 'approval_request_id', v_existing_request,
    'enforcement_mode', coalesce(v_product.enforcement_mode, 'enforce'));
end $$;
revoke all on function public.central_authorize_internal(uuid,text,text,jsonb,boolean,uuid)
  from public, anon, authenticated, service_role;

create or replace function public.central_authorize(
  p_product text, p_action text, p_context jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  return public.central_authorize_internal(auth.uid(), p_product, p_action,
                                           coalesce(p_context, '{}'::jsonb), false, null);
end $$;
comment on function public.central_authorize(text,text,jsonb) is
  '177: single source of truth for product access (V2 §4.5). Actor = auth.uid() only. '
  'Returns {allowed,decision,reason_code,delegation_id,approval_required,step_up_required,'
  'approval_request_id,enforcement_mode}. Every decision is audited; audit failure denies.';
revoke all on function public.central_authorize(text,text,jsonb) from public, anon;
grant execute on function public.central_authorize(text,text,jsonb) to authenticated;

-- V1-compatible alias name used by edge helpers in the design (§4.4).
create or replace function public.authorize_product_access(
  p_product text, p_action text, p_context jsonb default '{}'::jsonb)
returns jsonb
language sql security definer set search_path to 'public' as $$
  select public.central_authorize(p_product, p_action, p_context);
$$;
revoke all on function public.authorize_product_access(text,text,jsonb) from public, anon;
grant execute on function public.authorize_product_access(text,text,jsonb) to authenticated;

create or replace function public.central_uuid_or_null(p_text text)
returns uuid language plpgsql immutable set search_path to 'public' as $$
begin
  return nullif(btrim(coalesce(p_text, '')), '')::uuid;
exception when others then
  return null;
end $$;
revoke all on function public.central_uuid_or_null(text) from public, anon, authenticated, service_role;

-- ── 10) Delegation lifecycle RPCs ───────────────────────────────────────────

create or replace function public.central_delegation_create(
  p_grantee_id uuid, p_product text, p_operation_keys text[],
  p_starts_at timestamptz default now(), p_ends_at timestamptz default null,
  p_is_permanent boolean default false,
  p_scope_company_id uuid default null, p_scope_channel_id text default null,
  p_scope_landlord_id uuid default null, p_scope_connection_id text default null,
  p_scope_resource_kind text default null, p_scope_resource_id text default null,
  p_reason text default null, p_approver_user_id uuid default null,
  p_alternate_approver_user_id uuid default null,
  p_can_redelegate boolean default false, p_max_redelegation_depth smallint default 0,
  p_approval_mode text default null, p_parent_delegation_id uuid default null,
  p_status text default 'scheduled')
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := auth.uid();
  v_is_owner boolean;
  v_product public.central_products;
  v_op record;
  v_ops text[] := coalesce(p_operation_keys, '{}');
  v_approver uuid;
  v_parent public.central_delegations;
  v_id uuid;
  v_scope jsonb;
  v_status text;
  v_has_critical boolean := false;
begin
  if v_actor is null or coalesce(public.is_banned(v_actor), false)
     or not coalesce(public.account_is_active(), false) then
    raise exception 'identity_invalid' using errcode = '42501';
  end if;
  v_is_owner := public.central_is_owner_user(v_actor);
  -- D-3: owner-only initially. A non-owner delegator must hold a live
  -- governance.grants.manage grant (none exists until the owner creates one)
  -- AND redelegate from a parent delegation that allows it.
  if not v_is_owner
     and not public.central_has_governance_grant(v_actor, 'platform.governance.grants.manage') then
    raise exception 'only the platform owner can create delegations (no Permission Administrator appointed, D-3)'
      using errcode = '42501';
  end if;
  if p_grantee_id is null or p_grantee_id = v_actor then
    raise exception 'self-grant is forbidden' using errcode = '42501';
  end if;
  if public.central_is_owner_user(p_grantee_id) then
    raise exception 'the platform owner never receives delegations' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_grantee_id) then
    raise exception 'grantee not found' using errcode = 'P0002';
  end if;
  select * into v_product from public.central_products where product_id = p_product;
  if v_product.product_id is null then
    raise exception 'unknown product %', p_product using errcode = 'P0002';
  end if;
  if v_product.status in ('suspended', 'no_own_auth_model', 'deprecated') then
    raise exception 'product % is %: no delegations (Agent Hub stays paused, D-5)',
      p_product, v_product.status using errcode = '42501';
  end if;
  if array_length(v_ops, 1) is null then
    raise exception 'at least one operation is required (no all-operations bundle)'
      using errcode = '22023';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  if p_approval_mode is not null and p_approval_mode not in ('direct','approval_required') then
    raise exception 'approval_mode may only be direct or approval_required' using errcode = '22023';
  end if;
  if coalesce(p_is_permanent, false) then
    if not v_is_owner then
      raise exception 'permanent delegations are owner-only' using errcode = '42501';
    end if;
    if not coalesce(public.step_up_fresh(), false) then
      raise exception 'permanent delegation requires fresh step-up' using errcode = '42501',
        hint = 'step_up_required';
    end if;
    p_ends_at := null;
  elsif p_ends_at is null then
    raise exception 'ends_at is required unless is_permanent' using errcode = '22023';
  end if;
  if p_ends_at is not null and p_ends_at <= coalesce(p_starts_at, now()) then
    raise exception 'ends_at must be after starts_at' using errcode = '22023';
  end if;

  -- Validate every operation: exists, belongs to product, enabled, not forbidden.
  for v_op in select * from unnest(v_ops) as k(operation_key) loop
    declare v_row public.central_operations;
    begin
      select * into v_row from public.central_operations
       where product_id = p_product and operation_key = v_op.operation_key;
      if v_row.id is null then
        raise exception 'operation % does not belong to product %', v_op.operation_key, p_product
          using errcode = '42501';
      end if;
      if v_row.default_approval = 'forbidden' then
        raise exception 'forbidden operation % can never be granted', v_op.operation_key
          using errcode = '42501';
      end if;
      if not v_row.enabled then
        raise exception 'operation % is disabled (unproven) and not grantable', v_op.operation_key
          using errcode = '42501';
      end if;
      if v_row.sensitivity = 'critical' then v_has_critical := true; end if;
      if not v_is_owner and v_row.operation_key like '%governance.grants.manage' then
        raise exception 'governance.grants.manage is never redelegatable' using errcode = '42501';
      end if;
    end;
  end loop;
  if v_has_critical and v_is_owner and not coalesce(public.step_up_fresh(), false) then
    raise exception 'granting critical operations requires fresh step-up' using errcode = '42501',
      hint = 'step_up_required';
  end if;
  if v_has_critical and not v_is_owner then
    raise exception 'non-owner delegators cannot grant critical operations' using errcode = '42501';
  end if;

  -- Redelegation narrowing (V2 §4.3): operations, window, scope, policy.
  if p_parent_delegation_id is not null or not v_is_owner then
    if p_parent_delegation_id is null then
      raise exception 'non-owner delegation requires a parent delegation' using errcode = '42501';
    end if;
    select * into v_parent from public.central_delegations where id = p_parent_delegation_id;
    if v_parent.id is null or v_parent.grantee_id <> v_actor
       or v_parent.product_id <> p_product then
      raise exception 'parent delegation does not belong to the delegator for this product'
        using errcode = '42501';
    end if;
    if not v_parent.can_redelegate
       or v_parent.redelegation_depth >= v_parent.max_redelegation_depth then
      raise exception 'parent delegation does not allow redelegation' using errcode = '42501';
    end if;
    if not public.central_delegation_live(v_parent.id) then
      raise exception 'parent delegation is not live' using errcode = '42501';
    end if;
    if exists (select 1 from unnest(v_ops) k
                where not exists (select 1 from public.central_grants g
                                   join public.central_operations o on o.id = g.operation_id
                                  where g.delegation_id = v_parent.id and g.revoked_at is null
                                    and o.operation_key = k)) then
      raise exception 'child operations must be a subset of parent operations' using errcode = '42501';
    end if;
    if coalesce(p_starts_at, now()) < v_parent.starts_at
       or (v_parent.ends_at is not null
           and (p_ends_at is null or p_ends_at > v_parent.ends_at)) then
      raise exception 'child window must fit inside parent window' using errcode = '42501';
    end if;
    if (v_parent.scope_company_id is not null and p_scope_company_id is distinct from v_parent.scope_company_id)
       or (v_parent.scope_channel_id is not null and p_scope_channel_id is distinct from v_parent.scope_channel_id)
       or (v_parent.scope_landlord_id is not null and p_scope_landlord_id is distinct from v_parent.scope_landlord_id)
       or (v_parent.scope_connection_id is not null and p_scope_connection_id is distinct from v_parent.scope_connection_id)
       or (v_parent.scope_resource_kind is not null
           and (p_scope_resource_kind is distinct from v_parent.scope_resource_kind
                or p_scope_resource_id is distinct from v_parent.scope_resource_id)) then
      raise exception 'child scope must equal or narrow parent scope (never widen or drop a pin)'
        using errcode = '42501';
    end if;
    if v_parent.approval_mode = 'approval_required'
       and coalesce(p_approval_mode, 'direct') = 'direct' then
      raise exception 'child approval policy cannot be weaker than parent (no-downgrade)'
        using errcode = '42501';
    end if;
  end if;

  v_approver := coalesce(p_approver_user_id, public.central_owner_user_id());
  if v_approver is null then
    raise exception 'no approver resolvable (platform owner not found)' using errcode = 'P0002';
  end if;
  if v_approver = p_grantee_id or p_alternate_approver_user_id = p_grantee_id then
    raise exception 'approver/alternate cannot be the grantee (no self-approval)' using errcode = '42501';
  end if;

  v_status := case when coalesce(p_status, 'scheduled') = 'draft' then 'draft'
                   when coalesce(p_starts_at, now()) <= now() then 'active'
                   else 'scheduled' end;
  v_scope := public.central_build_scope(p_product, v_ops, p_scope_company_id,
    p_scope_channel_id, p_scope_landlord_id, p_scope_connection_id,
    p_scope_resource_kind, p_scope_resource_id, coalesce(p_starts_at, now()), p_ends_at);

  insert into public.central_delegations (
    delegator_id, grantee_id, product_id, scope_company_id, scope_channel_id,
    scope_landlord_id, scope_connection_id, scope_resource_kind, scope_resource_id,
    scope_jsonb, scope_hash, approval_mode, approver_user_id,
    alternate_approver_user_id, can_redelegate, max_redelegation_depth,
    parent_delegation_id, redelegation_depth, starts_at, ends_at, is_permanent,
    status, reason)
  values (
    v_actor, p_grantee_id, p_product, p_scope_company_id, p_scope_channel_id,
    p_scope_landlord_id, p_scope_connection_id, p_scope_resource_kind, p_scope_resource_id,
    v_scope, public.central_scope_hash(v_scope), p_approval_mode, v_approver,
    p_alternate_approver_user_id, coalesce(p_can_redelegate, false),
    coalesce(p_max_redelegation_depth, 0), p_parent_delegation_id,
    coalesce(v_parent.redelegation_depth, -1) + 1,
    coalesce(p_starts_at, now()), p_ends_at, coalesce(p_is_permanent, false),
    v_status, btrim(p_reason))
  returning id into v_id;

  insert into public.central_grants (delegation_id, operation_id)
  select v_id, o.id from public.central_operations o
   where o.product_id = p_product and o.operation_key = any(v_ops);

  perform public.central_audit_write('grant.created', p_product, null, v_actor,
    null, p_scope_company_id, p_scope_channel_id, p_grantee_id, v_id, null, null, null,
    'allow', null, null,
    jsonb_build_object('operations', to_jsonb(v_ops), 'status', v_status,
                       'is_permanent', coalesce(p_is_permanent, false),
                       'ends_at', p_ends_at, 'scope_hash', public.central_scope_hash(v_scope)),
    jsonb_build_object('reason', btrim(p_reason)),
    coalesce(public.step_up_fresh(), false), 'governance');
  perform public.central_notify(p_grantee_id, 'صلاحية جديدة',
    'تم منحك صلاحية على منتج ' || p_product || '. راجع تفاصيل التفويض ومدته.',
    '/owner/governance.html', v_id);

  return jsonb_build_object('delegation_id', v_id, 'status', v_status,
                            'scope_hash', public.central_scope_hash(v_scope));
end $$;
revoke all on function public.central_delegation_create(uuid,text,text[],timestamptz,timestamptz,boolean,uuid,text,uuid,text,text,text,text,uuid,uuid,boolean,smallint,text,uuid,text)
  from public, anon;
grant execute on function public.central_delegation_create(uuid,text,text[],timestamptz,timestamptz,boolean,uuid,text,uuid,text,text,text,text,uuid,uuid,boolean,smallint,text,uuid,text)
  to authenticated;

create or replace function public.central_delegation_guard(p_delegation_id uuid)
returns public.central_delegations
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := auth.uid();
  d public.central_delegations;
begin
  if v_actor is null then raise exception 'identity_invalid' using errcode = '42501'; end if;
  select * into d from public.central_delegations where id = p_delegation_id for update;
  if d.id is null then raise exception 'delegation not found' using errcode = 'P0002'; end if;
  if not (public.central_is_owner_user(v_actor) or d.delegator_id = v_actor
          or public.central_has_governance_grant(v_actor, 'platform.governance.grants.manage')) then
    raise exception 'only the owner, the delegator, or a governance holder can manage this delegation'
      using errcode = '42501';
  end if;
  return d;
end $$;
revoke all on function public.central_delegation_guard(uuid) from public, anon, authenticated, service_role;

create or replace function public.central_delegation_suspend(p_delegation_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare d public.central_delegations;
begin
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  d := public.central_delegation_guard(p_delegation_id);
  if d.status not in ('scheduled','active') then
    raise exception 'only scheduled/active delegations can be suspended (current: %)', d.status
      using errcode = '42501';
  end if;
  update public.central_delegations
     set status = 'suspended', suspended_at = now(), suspended_by = auth.uid(),
         suspend_reason = btrim(p_reason)
   where id = d.id;
  perform public.central_audit_write('delegation.suspended', d.product_id, null, auth.uid(),
    null, d.scope_company_id, d.scope_channel_id, d.grantee_id, d.id, null, null, null,
    'deny', 'suspended', jsonb_build_object('status', d.status),
    jsonb_build_object('status', 'suspended'), jsonb_build_object('reason', btrim(p_reason)),
    false, 'governance');
  perform public.central_notify(d.grantee_id, 'تعليق صلاحية',
    'تم تعليق تفويضك على منتج ' || d.product_id || '.', '/owner/governance.html', d.id);
  return jsonb_build_object('delegation_id', d.id, 'status', 'suspended');
end $$;
revoke all on function public.central_delegation_suspend(uuid,text) from public, anon;
grant execute on function public.central_delegation_suspend(uuid,text) to authenticated;

create or replace function public.central_delegation_resume(p_delegation_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare d public.central_delegations; v_status text;
begin
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  d := public.central_delegation_guard(p_delegation_id);
  if d.status <> 'suspended' then
    raise exception 'only suspended delegations can resume (current: %)', d.status using errcode = '42501';
  end if;
  if d.ends_at is not null and d.ends_at <= now() then
    update public.central_delegations set status = 'expired' where id = d.id;
    raise exception 'delegation window already ended; suspension never extends it' using errcode = '42501';
  end if;
  v_status := case when d.starts_at <= now() then 'active' else 'scheduled' end;
  update public.central_delegations
     set status = v_status, suspended_at = null, suspended_by = null, suspend_reason = null
   where id = d.id;
  perform public.central_audit_write('delegation.resumed', d.product_id, null, auth.uid(),
    null, d.scope_company_id, d.scope_channel_id, d.grantee_id, d.id, null, null, null,
    'allow', null, jsonb_build_object('status', 'suspended'),
    jsonb_build_object('status', v_status), jsonb_build_object('reason', btrim(p_reason)),
    false, 'governance');
  return jsonb_build_object('delegation_id', d.id, 'status', v_status);
end $$;
revoke all on function public.central_delegation_resume(uuid,text) from public, anon;
grant execute on function public.central_delegation_resume(uuid,text) to authenticated;

create or replace function public.central_delegation_revoke(p_delegation_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  d public.central_delegations;
  v_cancelled int := 0; v_tokens int := 0;
begin
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  d := public.central_delegation_guard(p_delegation_id);
  if d.status = 'revoked' then
    return jsonb_build_object('delegation_id', d.id, 'status', 'revoked', 'already', true);
  end if;
  insert into public.central_revocations (target_type, target_id, revoked_by, reason)
  values ('delegation', d.id, auth.uid(), btrim(p_reason));
  update public.central_delegations
     set status = 'revoked', revoked_at = now(), revoked_by = auth.uid(),
         revoke_reason = btrim(p_reason)
   where id = d.id;
  -- D-8: cancel unstarted work; already-accepted external ops are not claimed
  -- reversible — issued tokens are revoked, pending requests cancelled.
  update public.central_approval_requests
     set status = 'cancelled'
   where delegation_id = d.id and status in ('requested','pending');
  get diagnostics v_cancelled = row_count;
  insert into public.central_revocations (target_type, target_id, revoked_by, reason,
                                          cascade_from_delegation_id)
  select 'execution_token', t.id, auth.uid(), btrim(p_reason), d.id
    from public.central_execution_tokens t
    join public.central_approval_requests r on r.id = t.request_id
   where r.delegation_id = d.id and t.status = 'issued';
  update public.central_execution_tokens t
     set status = 'revoked'
    from public.central_approval_requests r
   where r.id = t.request_id and r.delegation_id = d.id and t.status = 'issued';
  get diagnostics v_tokens = row_count;
  perform public.central_audit_write('delegation.revoked', d.product_id, null, auth.uid(),
    null, d.scope_company_id, d.scope_channel_id, d.grantee_id, d.id, null, null, null,
    'deny', 'revoked', jsonb_build_object('status', d.status),
    jsonb_build_object('status', 'revoked', 'requests_cancelled', v_cancelled,
                       'tokens_revoked', v_tokens),
    jsonb_build_object('reason', btrim(p_reason)), false, 'governance');
  perform public.central_notify(d.grantee_id, 'سحب صلاحية',
    'تم سحب تفويضك على منتج ' || d.product_id || ' فورًا.', '/owner/governance.html', d.id);
  return jsonb_build_object('delegation_id', d.id, 'status', 'revoked',
                            'requests_cancelled', v_cancelled, 'tokens_revoked', v_tokens);
end $$;
revoke all on function public.central_delegation_revoke(uuid,text) from public, anon;
grant execute on function public.central_delegation_revoke(uuid,text) to authenticated;

create or replace function public.central_grant_revoke(
  p_delegation_id uuid, p_operation_key text, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare d public.central_delegations; v_grant uuid; v_scope jsonb;
begin
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  d := public.central_delegation_guard(p_delegation_id);
  update public.central_grants g
     set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = btrim(p_reason)
    from public.central_operations o
   where g.delegation_id = d.id and g.operation_id = o.id
     and o.operation_key = p_operation_key and g.revoked_at is null
  returning g.id into v_grant;
  if v_grant is null then
    raise exception 'live grant for % not found on this delegation', p_operation_key using errcode = 'P0002';
  end if;
  insert into public.central_revocations (target_type, target_id, revoked_by, reason,
                                          cascade_from_delegation_id)
  values ('grant', v_grant, auth.uid(), btrim(p_reason), d.id);
  -- Scope is derived from live grants: re-canonicalise after narrowing.
  v_scope := public.central_delegation_scope(d.id);
  update public.central_delegations
     set scope_jsonb = v_scope, scope_hash = public.central_scope_hash(v_scope)
   where id = d.id;
  perform public.central_audit_write('grant.revoked', d.product_id, p_operation_key, auth.uid(),
    null, d.scope_company_id, d.scope_channel_id, d.grantee_id, d.id, null, null, null,
    'deny', 'revoked', null, jsonb_build_object('operation_key', p_operation_key),
    jsonb_build_object('reason', btrim(p_reason)), false, 'governance');
  return jsonb_build_object('delegation_id', d.id, 'operation_key', p_operation_key, 'revoked', true);
end $$;
revoke all on function public.central_grant_revoke(uuid,text,text) from public, anon;
grant execute on function public.central_grant_revoke(uuid,text,text) to authenticated;

-- Renewal = a NEW delegation row (old becomes 'renewed' if not yet expired);
-- operations may only stay the same or narrow, scope is copied verbatim.
create or replace function public.central_delegation_renew(
  p_delegation_id uuid, p_new_ends_at timestamptz, p_reason text,
  p_operation_keys text[] default null, p_is_permanent boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  d public.central_delegations;
  v_ops text[];
  v_result jsonb;
  v_new_id uuid;
begin
  d := public.central_delegation_guard(p_delegation_id);
  if d.status in ('revoked','draft','suspended') then
    raise exception 'a % delegation cannot be renewed (resume a suspended delegation first)', d.status using errcode = '42501';
  end if;
  select coalesce(array_agg(o.operation_key order by o.operation_key), '{}')
    into v_ops
    from public.central_grants g join public.central_operations o on o.id = g.operation_id
   where g.delegation_id = d.id and g.revoked_at is null;
  if p_operation_keys is not null then
    if exists (select 1 from unnest(p_operation_keys) k where k <> all(v_ops)) then
      raise exception 'renewal cannot widen operations' using errcode = '42501';
    end if;
    v_ops := p_operation_keys;
  end if;
  if not coalesce(p_is_permanent, false)
     and d.ends_at is not null and p_new_ends_at <= d.ends_at and d.status <> 'expired' then
    raise exception 'renewal end must extend beyond the current end' using errcode = '22023';
  end if;
  v_result := public.central_delegation_create(
    d.grantee_id, d.product_id, v_ops, now(), p_new_ends_at, coalesce(p_is_permanent, false),
    d.scope_company_id, d.scope_channel_id, d.scope_landlord_id, d.scope_connection_id,
    d.scope_resource_kind, d.scope_resource_id, p_reason, d.approver_user_id,
    d.alternate_approver_user_id, d.can_redelegate, d.max_redelegation_depth,
    d.approval_mode, null, 'scheduled');
  v_new_id := (v_result ->> 'delegation_id')::uuid;
  update public.central_delegations set renewed_from_delegation_id = d.id where id = v_new_id;
  if d.status in ('scheduled','active','suspended') and (d.ends_at is null or d.ends_at > now()) then
    update public.central_delegations set status = 'renewed' where id = d.id;
  end if;
  perform public.central_audit_write('delegation.renewed', d.product_id, null, auth.uid(),
    null, d.scope_company_id, d.scope_channel_id, d.grantee_id, v_new_id, null, null, null,
    'allow', null, jsonb_build_object('from_delegation_id', d.id),
    jsonb_build_object('to_delegation_id', v_new_id, 'ends_at', p_new_ends_at),
    jsonb_build_object('reason', p_reason), false, 'governance');
  return jsonb_build_object('delegation_id', v_new_id, 'renewed_from', d.id,
                            'status', v_result ->> 'status');
end $$;
revoke all on function public.central_delegation_renew(uuid,timestamptz,text,text[],boolean) from public, anon;
grant execute on function public.central_delegation_renew(uuid,timestamptz,text,text[],boolean) to authenticated;

-- ── 11) Approval + execution-token RPCs (V2 §5, §10.2) ──────────────────────

create or replace function public.central_approval_request_create(
  p_delegation_id uuid, p_operation_key text, p_payload jsonb, p_reason text,
  p_subject_user_id uuid default null, p_subject_company_id uuid default null,
  p_subject_channel_id text default null, p_subject_landlord_id uuid default null,
  p_subject_connection_id text default null,
  p_resource_kind text default null, p_resource_id text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := auth.uid();
  d public.central_delegations;
  v_op public.central_operations;
  v_policy jsonb;
  v_auth jsonb;
  v_approver uuid;
  v_scope jsonb;
  v_hash text;
  v_id uuid;
  v_expires timestamptz;
begin
  if v_actor is null then raise exception 'identity_invalid' using errcode = '42501'; end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  if p_payload is null then
    raise exception 'payload is required (approver must see exactly what will execute)'
      using errcode = '22023';
  end if;
  select * into d from public.central_delegations where id = p_delegation_id;
  if d.id is null or d.grantee_id <> v_actor then
    raise exception 'delegation not found for this requester' using errcode = '42501';
  end if;
  select * into v_op from public.central_operations
   where product_id = d.product_id and operation_key = p_operation_key;
  if v_op.id is null then
    raise exception 'operation % does not belong to product %', p_operation_key, d.product_id
      using errcode = '42501';
  end if;
  -- Full §4.5 sequence: grant live, scope, entitlement, policy. Approval must
  -- actually be required; direct ops execute without a request, denied ops
  -- never reach an approver. (Monitor-mode products: authorize returns
  -- monitor_deny with approval_required flag — requests still work so the
  -- approval flow can be exercised before enforcement flips.)
  v_auth := public.central_authorize_internal(v_actor, d.product_id, p_operation_key,
    jsonb_build_object('subject_user_id', p_subject_user_id,
                       'subject_company_id', p_subject_company_id,
                       'subject_channel_id', p_subject_channel_id,
                       'subject_landlord_id', p_subject_landlord_id,
                       'subject_connection_id', p_subject_connection_id,
                       'resource_kind', p_resource_kind, 'resource_id', p_resource_id),
    false, d.id);
  if not coalesce((v_auth ->> 'approval_required')::boolean, false)
     or (v_auth ->> 'decision') not in ('approval_required', 'monitor_deny') then
    raise exception 'approval is not required or not grantable for this operation (decision=%, reason=%)',
      v_auth ->> 'decision', v_auth ->> 'reason_code' using errcode = '42501';
  end if;
  v_policy := public.central_policy_resolve(v_op.id);
  v_approver := coalesce(d.approver_user_id,
                         nullif(v_policy ->> 'approver_user_id', '')::uuid,
                         public.central_owner_user_id());
  if v_approver is null or v_approver = v_actor then
    raise exception 'no approver distinct from the requester (no self-approval)' using errcode = '42501';
  end if;
  v_scope := public.central_delegation_scope(d.id);
  v_hash := public.central_bound_payload_hash(d.product_id, p_operation_key,
    p_subject_user_id, p_subject_company_id, p_subject_channel_id,
    p_subject_landlord_id, p_subject_connection_id,
    public.central_scope_hash(v_scope), p_payload);
  v_expires := now() + make_interval(hours => coalesce((v_policy ->> 'ttl_hours')::int, 72));

  insert into public.central_approval_requests (
    delegation_id, requester_id, product_id, operation_id, operation_key,
    subject_user_id, subject_company_id, subject_channel_id, subject_landlord_id,
    subject_connection_id, payload, payload_hash, scope_jsonb, scope_hash,
    policy_id, policy_version, reason, approver_user_id,
    alternate_approver_user_id, status, expires_at)
  values (
    d.id, v_actor, d.product_id, v_op.id, p_operation_key,
    p_subject_user_id, p_subject_company_id, p_subject_channel_id, p_subject_landlord_id,
    p_subject_connection_id, p_payload, v_hash, v_scope, public.central_scope_hash(v_scope),
    nullif(v_policy ->> 'policy_id', '')::uuid, (v_policy ->> 'policy_version')::int,
    btrim(p_reason), v_approver, d.alternate_approver_user_id, 'requested', v_expires)
  returning id into v_id;
  update public.central_approval_requests set status = 'pending' where id = v_id;

  perform public.central_audit_write('approval.requested', d.product_id, p_operation_key,
    v_actor, p_subject_user_id, p_subject_company_id, p_subject_channel_id, v_approver,
    d.id, v_id, null, null, 'approval_required', null, null,
    jsonb_build_object('payload_hash', v_hash, 'expires_at', v_expires),
    jsonb_build_object('reason', btrim(p_reason)), false, 'governance');
  perform public.central_notify(v_approver, 'طلب موافقة',
    'طلب تنفيذ عملية ' || p_operation_key || ' بانتظار قرارك (ينتهي خلال 72 ساعة).',
    '/owner/governance-approvals.html', v_id);
  return jsonb_build_object('request_id', v_id, 'status', 'pending',
                            'payload_hash', v_hash, 'expires_at', v_expires,
                            'approver_user_id', v_approver);
end $$;
revoke all on function public.central_approval_request_create(uuid,text,jsonb,text,uuid,uuid,text,uuid,text,text,text)
  from public, anon;
grant execute on function public.central_approval_request_create(uuid,text,jsonb,text,uuid,uuid,text,uuid,text,text,text)
  to authenticated;

create or replace function public.central_approval_decide(
  p_request_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := auth.uid();
  r public.central_approval_requests;
  v_op public.central_operations;
  v_policy jsonb;
  v_token_id uuid;
begin
  if v_actor is null then raise exception 'identity_invalid' using errcode = '42501'; end if;
  if p_decision not in ('approved','denied') then
    raise exception 'decision must be approved or denied' using errcode = '22023';
  end if;
  if p_decision = 'denied' and (p_note is null or char_length(btrim(p_note)) < 3) then
    raise exception 'a note is required when denying' using errcode = '22023';
  end if;
  select * into r from public.central_approval_requests where id = p_request_id for update;
  if r.id is null then raise exception 'approval request not found' using errcode = 'P0002'; end if;
  if v_actor = r.requester_id then
    raise exception 'self-approval is forbidden' using errcode = '42501';
  end if;
  if v_actor not in (r.approver_user_id, coalesce(r.alternate_approver_user_id, r.approver_user_id))
     and not public.central_is_owner_user(v_actor) then
    raise exception 'only the approver, the named alternate, or the owner can decide'
      using errcode = '42501';
  end if;
  if r.status <> 'pending' then
    raise exception 'request is % and cannot be decided', r.status using errcode = '42501';
  end if;
  if r.expires_at <= now() then
    update public.central_approval_requests set status = 'expired' where id = r.id;
    perform public.central_audit_write('approval.expired', r.product_id, r.operation_key,
      v_actor, r.subject_user_id, r.subject_company_id, r.subject_channel_id,
      r.requester_id, r.delegation_id, r.id, null, null, 'deny', 'request_expired',
      null, null, null, false, 'governance');
    raise exception 'request expired (72h TTL, no auto-extension, D-7)' using errcode = '42501';
  end if;
  if not public.central_delegation_live(r.delegation_id) then
    update public.central_approval_requests set status = 'cancelled' where id = r.id;
    raise exception 'delegation is no longer live; request cancelled' using errcode = '42501';
  end if;
  select * into v_op from public.central_operations where id = r.operation_id;
  v_policy := public.central_policy_resolve(r.operation_id);
  if p_decision = 'approved'
     and (v_op.sensitivity = 'critical'
          or coalesce((v_policy ->> 'requires_step_up')::boolean, false))
     and not coalesce(public.step_up_fresh(), false) then
    -- step_up_fresh() is owner-only today (053): a non-owner alternate cannot
    -- approve critical operations until a non-owner step-up exists.
    raise exception 'approving this operation requires fresh step-up' using errcode = '42501',
      hint = 'step_up_required';
  end if;

  insert into public.central_approvals (request_id, decided_by, decision, note)
  values (r.id, v_actor, p_decision, nullif(btrim(coalesce(p_note, '')), ''));
  update public.central_approval_requests
     set status = p_decision, decided_by = v_actor, decided_at = now(),
         decision_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = r.id;

  if p_decision = 'approved' then
    -- Token row now; plaintext is generated only when the REQUESTER claims it
    -- (hash bound then, returned once, approver never sees it).
    insert into public.central_execution_tokens (
      request_id, product_id, operation_id, operation_key, actor_id,
      subject_user_id, subject_company_id, subject_channel_id, subject_landlord_id,
      subject_connection_id, payload_hash, scope_hash, status, expires_at)
    values (
      r.id, r.product_id, r.operation_id, r.operation_key, r.requester_id,
      r.subject_user_id, r.subject_company_id, r.subject_channel_id, r.subject_landlord_id,
      r.subject_connection_id, r.payload_hash, r.scope_hash, 'issued', r.expires_at)
    returning id into v_token_id;
    update public.central_approval_requests set execution_token_id = v_token_id where id = r.id;
  end if;

  perform public.central_audit_write(
    case when p_decision = 'approved' then 'approval.approved' else 'approval.denied' end,
    r.product_id, r.operation_key, v_actor, r.subject_user_id, r.subject_company_id,
    r.subject_channel_id, r.requester_id, r.delegation_id, r.id, v_token_id, null,
    case when p_decision = 'approved' then 'allow' else 'deny' end,
    case when p_decision = 'approved' then null else 'approval_denied' end,
    null, jsonb_build_object('decision', p_decision),
    jsonb_build_object('note', p_note), coalesce(public.step_up_fresh(), false), 'governance');
  perform public.central_notify(r.requester_id,
    case when p_decision = 'approved' then 'تمت الموافقة' else 'تم الرفض' end,
    'طلب عملية ' || r.operation_key || ' أصبح: ' || p_decision || '.',
    '/owner/governance-approvals.html', r.id);
  return jsonb_build_object('request_id', r.id, 'status', p_decision,
                            'execution_token_id', v_token_id);
end $$;
revoke all on function public.central_approval_decide(uuid,text,text) from public, anon;
grant execute on function public.central_approval_decide(uuid,text,text) to authenticated;

create or replace function public.central_approval_request_cancel(p_request_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r public.central_approval_requests;
begin
  select * into r from public.central_approval_requests where id = p_request_id for update;
  if r.id is null then raise exception 'approval request not found' using errcode = 'P0002'; end if;
  if auth.uid() <> r.requester_id and not public.central_is_owner_user(auth.uid()) then
    raise exception 'only the requester or the owner can cancel' using errcode = '42501';
  end if;
  if r.status not in ('requested','pending') then
    raise exception 'request is % and cannot be cancelled', r.status using errcode = '42501';
  end if;
  update public.central_approval_requests set status = 'cancelled' where id = r.id;
  insert into public.central_revocations (target_type, target_id, revoked_by, reason)
  values ('approval_request', r.id, auth.uid(), coalesce(nullif(btrim(coalesce(p_reason,'')),''), 'cancelled by requester'));
  perform public.central_audit_write('approval.cancelled', r.product_id, r.operation_key,
    auth.uid(), r.subject_user_id, r.subject_company_id, r.subject_channel_id,
    r.approver_user_id, r.delegation_id, r.id, null, null, 'deny', 'cancelled',
    null, null, jsonb_build_object('reason', p_reason), false, 'governance');
  return jsonb_build_object('request_id', r.id, 'status', 'cancelled');
end $$;
revoke all on function public.central_approval_request_cancel(uuid,text) from public, anon;
grant execute on function public.central_approval_request_cancel(uuid,text) to authenticated;

-- Claim: requester-only, once. Generates the 256-bit plaintext, stores only
-- its hash, returns the plaintext in this single response.
create or replace function public.central_execution_token_claim(p_request_id uuid)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  r public.central_approval_requests;
  t public.central_execution_tokens;
  v_token text;
begin
  select * into r from public.central_approval_requests where id = p_request_id for update;
  if r.id is null then raise exception 'approval request not found' using errcode = 'P0002'; end if;
  if auth.uid() is null or auth.uid() <> r.requester_id then
    raise exception 'only the requester can claim the execution token' using errcode = '42501';
  end if;
  if r.status <> 'approved' then
    raise exception 'request is %; no token to claim', r.status using errcode = '42501';
  end if;
  select * into t from public.central_execution_tokens where request_id = r.id for update;
  if t.id is null or t.status <> 'issued' then
    raise exception 'execution token is not issuable' using errcode = '42501';
  end if;
  if t.claimed_at is not null then
    raise exception 'execution token was already claimed (plaintext is returned once only)'
      using errcode = '42501';
  end if;
  if t.expires_at <= now() then
    update public.central_execution_tokens set status = 'expired' where id = t.id;
    update public.central_approval_requests set status = 'expired' where id = r.id;
    raise exception 'execution token expired' using errcode = '42501';
  end if;
  if not public.central_delegation_live(r.delegation_id) then
    raise exception 'delegation is no longer live' using errcode = '42501';
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  update public.central_execution_tokens
     set token_hash = public.central_sha256(v_token), claimed_at = now()
   where id = t.id;
  perform public.central_audit_write('approval.token_claimed', r.product_id, r.operation_key,
    auth.uid(), r.subject_user_id, r.subject_company_id, r.subject_channel_id, null,
    r.delegation_id, r.id, t.id, null, 'allow', null, null, null, null, false, 'governance');
  return jsonb_build_object('request_id', r.id, 'execution_token', v_token,
                            'expires_at', t.expires_at);
end $$;
revoke all on function public.central_execution_token_claim(uuid) from public, anon;
grant execute on function public.central_execution_token_claim(uuid) to authenticated;

-- Consume: atomic single-use. Re-runs the full authorize sequence against
-- CURRENT delegation state, verifies the bound payload hash, then marks
-- token consumed + request executed. The caller executes the product
-- operation immediately after (same transaction when the product path is an
-- RPC) and reports failure via central_execution_report, which flips the
-- request to failed with no automatic retry (new approval required).
create or replace function public.central_consume_execution_token(
  p_token text, p_payload jsonb, p_context jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := auth.uid();
  t public.central_execution_tokens;
  r public.central_approval_requests;
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_hash text;
  v_auth jsonb;
  v_execution_id uuid := gen_random_uuid();
begin
  if v_actor is null or coalesce(p_token, '') = '' then
    raise exception 'identity_invalid' using errcode = '42501';
  end if;
  select * into t from public.central_execution_tokens
   where token_hash = public.central_sha256(p_token) for update;
  if t.id is null then
    perform public.central_audit_write('operation.denied', null, null, v_actor,
      null, null, null, null, null, null, null, null, 'deny', 'token_not_found',
      null, null, null, false, 'governance');
    return jsonb_build_object('allowed', false, 'decision', 'deny', 'reason_code', 'token_not_found');
  end if;
  select * into r from public.central_approval_requests where id = t.request_id for update;
  if t.actor_id <> v_actor then
    perform public.central_audit_write('operation.denied', t.product_id, t.operation_key,
      v_actor, t.subject_user_id, t.subject_company_id, t.subject_channel_id, t.actor_id,
      r.delegation_id, r.id, t.id, null, 'deny', 'token_actor_mismatch',
      null, null, null, false, 'governance');
    return jsonb_build_object('allowed', false, 'decision', 'deny', 'reason_code', 'token_actor_mismatch');
  end if;
  if t.status <> 'issued' then
    perform public.central_audit_write('operation.denied', t.product_id, t.operation_key,
      v_actor, t.subject_user_id, t.subject_company_id, t.subject_channel_id, null,
      r.delegation_id, r.id, t.id, null, 'deny',
      case when t.status = 'consumed' then 'token_reused' else 'token_' || t.status end,
      null, null, null, false, 'governance');
    return jsonb_build_object('allowed', false, 'decision', 'deny',
      'reason_code', case when t.status = 'consumed' then 'token_reused' else 'token_' || t.status end);
  end if;
  if t.expires_at <= now() then
    update public.central_execution_tokens set status = 'expired' where id = t.id;
    update public.central_approval_requests set status = 'expired' where id = r.id;
    perform public.central_audit_write('operation.denied', t.product_id, t.operation_key,
      v_actor, t.subject_user_id, t.subject_company_id, t.subject_channel_id, null,
      r.delegation_id, r.id, t.id, null, 'deny', 'token_expired',
      null, null, null, false, 'governance');
    return jsonb_build_object('allowed', false, 'decision', 'deny', 'reason_code', 'token_expired');
  end if;
  -- Context subjects, when supplied, must match the bound subjects.
  if (nullif(v_ctx ->> 'subject_user_id','') is not null
        and public.central_uuid_or_null(v_ctx ->> 'subject_user_id') is distinct from t.subject_user_id)
     or (nullif(v_ctx ->> 'subject_company_id','') is not null
        and public.central_uuid_or_null(v_ctx ->> 'subject_company_id') is distinct from t.subject_company_id)
     or (nullif(v_ctx ->> 'subject_channel_id','') is not null
        and (v_ctx ->> 'subject_channel_id') is distinct from t.subject_channel_id)
     or (nullif(v_ctx ->> 'subject_landlord_id','') is not null
        and public.central_uuid_or_null(v_ctx ->> 'subject_landlord_id') is distinct from t.subject_landlord_id) then
    perform public.central_audit_write('operation.denied', t.product_id, t.operation_key,
      v_actor, t.subject_user_id, t.subject_company_id, t.subject_channel_id, null,
      r.delegation_id, r.id, t.id, null, 'deny', 'scope_mismatch',
      null, null, null, false, 'governance');
    return jsonb_build_object('allowed', false, 'decision', 'deny', 'reason_code', 'scope_mismatch');
  end if;
  v_hash := public.central_bound_payload_hash(t.product_id, t.operation_key,
    t.subject_user_id, t.subject_company_id, t.subject_channel_id,
    t.subject_landlord_id, t.subject_connection_id, t.scope_hash, p_payload);
  if v_hash <> t.payload_hash then
    update public.central_execution_tokens
       set mismatch_count = mismatch_count + 1,
           status = case when mismatch_count + 1 >= 3 then 'revoked' else status end
     where id = t.id
    returning * into t;
    if t.status = 'revoked' then
      update public.central_approval_requests
         set status = 'failed', execution_status = 'failed', executed_at = now()
       where id = r.id;
      insert into public.central_revocations (target_type, target_id, revoked_by, reason,
                                              cascade_from_delegation_id)
      values ('execution_token', t.id, v_actor, '3 payload hash mismatches', r.delegation_id);
    end if;
    perform public.central_audit_write('operation.denied', t.product_id, t.operation_key,
      v_actor, t.subject_user_id, t.subject_company_id, t.subject_channel_id, null,
      r.delegation_id, r.id, t.id, null, 'deny', 'payload_hash_mismatch',
      null, jsonb_build_object('mismatch_count', t.mismatch_count), null, false, 'governance');
    return jsonb_build_object('allowed', false, 'decision', 'deny',
                              'reason_code', 'payload_hash_mismatch',
                              'mismatch_count', t.mismatch_count);
  end if;
  -- Re-run §4.5 against current state (revocation/narrowing after approval
  -- invalidates the token). via_token satisfies approval + approver step-up.
  v_auth := public.central_authorize_internal(v_actor, t.product_id, t.operation_key,
    jsonb_build_object('subject_user_id', t.subject_user_id,
                       'subject_company_id', t.subject_company_id,
                       'subject_channel_id', t.subject_channel_id,
                       'subject_landlord_id', t.subject_landlord_id,
                       'subject_connection_id', t.subject_connection_id,
                       'resource_kind', nullif(v_ctx ->> 'resource_kind',''),
                       'resource_id', nullif(v_ctx ->> 'resource_id','')),
    true, r.delegation_id);
  if not coalesce((v_auth ->> 'allowed')::boolean, false)
     and (v_auth ->> 'decision') <> 'monitor_deny' then
    update public.central_execution_tokens set status = 'revoked' where id = t.id;
    update public.central_approval_requests
       set status = 'failed', execution_status = 'failed', executed_at = now()
     where id = r.id;
    perform public.central_audit_write('operation.denied', t.product_id, t.operation_key,
      v_actor, t.subject_user_id, t.subject_company_id, t.subject_channel_id, null,
      r.delegation_id, r.id, t.id, null, 'deny', v_auth ->> 'reason_code',
      null, null, null, false, 'governance');
    return jsonb_build_object('allowed', false, 'decision', 'deny',
                              'reason_code', v_auth ->> 'reason_code');
  end if;
  update public.central_execution_tokens
     set status = 'consumed', consumed_at = now(), consumed_by = v_actor,
         execution_id = v_execution_id
   where id = t.id;
  update public.central_approval_requests
     set status = 'executed', executed_at = now(), execution_status = 'success'
   where id = r.id;
  perform public.central_audit_write('operation.executed', t.product_id, t.operation_key,
    v_actor, t.subject_user_id, t.subject_company_id, t.subject_channel_id, null,
    r.delegation_id, r.id, t.id, v_execution_id, 'allow', null,
    null, jsonb_build_object('payload_hash', t.payload_hash), null, false,
    public.central_retention_class(t.product_id, t.operation_key, 'operation.executed'));
  return jsonb_build_object('allowed', true, 'decision', 'allow', 'reason_code', 'token_consumed',
                            'request_id', r.id, 'execution_id', v_execution_id,
                            'delegation_id', r.delegation_id);
end $$;
revoke all on function public.central_consume_execution_token(text,jsonb,jsonb) from public, anon;
grant execute on function public.central_consume_execution_token(text,jsonb,jsonb) to authenticated;

create or replace function public.central_execution_report(
  p_request_id uuid, p_success boolean, p_error text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r public.central_approval_requests; t public.central_execution_tokens;
begin
  select * into r from public.central_approval_requests where id = p_request_id for update;
  if r.id is null then raise exception 'approval request not found' using errcode = 'P0002'; end if;
  if auth.uid() <> r.requester_id and not public.central_is_owner_user(auth.uid()) then
    raise exception 'only the executor or the owner can report execution' using errcode = '42501';
  end if;
  if r.status <> 'executed' then
    raise exception 'request is %; execution report applies after token consumption', r.status
      using errcode = '42501';
  end if;
  if coalesce(p_success, false) then
    return jsonb_build_object('request_id', r.id, 'status', 'executed');
  end if;
  select * into t from public.central_execution_tokens where request_id = r.id for update;
  update public.central_execution_tokens
     set status = 'failed', execution_error = left(coalesce(p_error, 'product operation failed'), 500)
   where id = t.id;
  update public.central_approval_requests
     set status = 'failed', execution_status = 'failed'
   where id = r.id;
  perform public.central_audit_write('operation.failed', r.product_id, r.operation_key,
    auth.uid(), r.subject_user_id, r.subject_company_id, r.subject_channel_id, null,
    r.delegation_id, r.id, t.id, t.execution_id, 'deny', 'execution_failed',
    null, null, jsonb_build_object('error', left(coalesce(p_error, ''), 500)), false,
    public.central_retention_class(r.product_id, r.operation_key, 'operation.failed'));
  return jsonb_build_object('request_id', r.id, 'status', 'failed');
end $$;
revoke all on function public.central_execution_report(uuid,boolean,text) from public, anon;
grant execute on function public.central_execution_report(uuid,boolean,text) to authenticated;

-- ── 12) Sweep, retention archive, enforcement + policy administration ───────

create or replace function public.central_sweep_guard()
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  -- Owner session, service_role, or pg_cron (no JWT) may sweep. A regular
  -- authenticated user may not.
  if auth.uid() is not null
     and not public.central_is_owner_user(auth.uid())
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'central sweep is owner/system only' using errcode = '42501';
  end if;
end $$;
revoke all on function public.central_sweep_guard() from public, anon, authenticated, service_role;

create or replace function public.central_sweep()
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_req_expired int := 0; v_tok_expired int := 0; v_alerts int := 0;
  v_activated int := 0; v_del_expired int := 0; v_warn int := 0;
  r record;
begin
  perform public.central_sweep_guard();

  -- Approval requests: 24h-remaining alert (approver + named alternate, D-7),
  -- then hard expiry at 72h. No auto-approval, no extension, no rerouting.
  for r in select * from public.central_approval_requests
            where status = 'pending' and alert_24h_sent_at is null
              and expires_at > now() and expires_at <= now() + interval '24 hours'
  loop
    update public.central_approval_requests set alert_24h_sent_at = now() where id = r.id;
    perform public.central_notify(r.approver_user_id, 'طلب موافقة يقترب من الانتهاء',
      'طلب عملية ' || r.operation_key || ' ينتهي خلال أقل من 24 ساعة.',
      '/owner/governance-approvals.html', r.id);
    if r.alternate_approver_user_id is not null then
      perform public.central_notify(r.alternate_approver_user_id, 'طلب موافقة يقترب من الانتهاء',
        'طلب عملية ' || r.operation_key || ' ينتهي خلال أقل من 24 ساعة (أنت الموافق البديل).',
        '/owner/governance-approvals.html', r.id);
    end if;
    v_alerts := v_alerts + 1;
  end loop;

  for r in select * from public.central_approval_requests
            where status in ('requested','pending') and expires_at <= now()
  loop
    update public.central_approval_requests set status = 'expired' where id = r.id;
    perform public.central_audit_write('approval.expired', r.product_id, r.operation_key,
      null, r.subject_user_id, r.subject_company_id, r.subject_channel_id, r.requester_id,
      r.delegation_id, r.id, null, null, 'deny', 'request_expired', null, null, null,
      false, 'governance');
    perform public.central_notify(r.requester_id, 'انتهى طلب الموافقة',
      'طلب عملية ' || r.operation_key || ' انتهى دون قرار. أنشئ طلبًا جديدًا عند الحاجة.',
      '/owner/governance-approvals.html', r.id);
    v_req_expired := v_req_expired + 1;
  end loop;

  for r in select t.*, rq.requester_id, rq.delegation_id
             from public.central_execution_tokens t
             join public.central_approval_requests rq on rq.id = t.request_id
            where t.status = 'issued' and t.expires_at <= now()
  loop
    update public.central_execution_tokens set status = 'expired' where id = r.id;
    update public.central_approval_requests set status = 'expired'
     where id = r.request_id and status = 'approved';
    perform public.central_audit_write('approval.token_expired', r.product_id, r.operation_key,
      null, r.subject_user_id, r.subject_company_id, r.subject_channel_id, r.requester_id,
      r.delegation_id, r.request_id, r.id, null, 'deny', 'token_expired', null, null, null,
      false, 'governance');
    v_tok_expired := v_tok_expired + 1;
  end loop;

  -- Delegations: scheduled activation, expiry, 7d/24h warnings.
  update public.central_delegations set status = 'active'
   where status = 'scheduled' and starts_at <= now()
     and (ends_at is null or ends_at > now());
  get diagnostics v_activated = row_count;

  for r in select * from public.central_delegations
            where status in ('scheduled','active','suspended')
              and ends_at is not null and ends_at <= now()
  loop
    update public.central_delegations set status = 'expired' where id = r.id;
    perform public.central_audit_write('delegation.expired', r.product_id, null, null,
      null, r.scope_company_id, r.scope_channel_id, r.grantee_id, r.id, null, null, null,
      'deny', 'grant_expired', jsonb_build_object('status', r.status),
      jsonb_build_object('status', 'expired'), null, false, 'governance');
    perform public.central_notify(r.grantee_id, 'انتهت صلاحية',
      'انتهى تفويضك على منتج ' || r.product_id || '.', '/owner/governance.html', r.id);
    perform public.central_notify(r.delegator_id, 'انتهى تفويض',
      'انتهى تفويض على منتج ' || r.product_id || ' (راجع قبل التجديد).',
      '/owner/governance.html', r.id);
    v_del_expired := v_del_expired + 1;
  end loop;

  for r in select * from public.central_delegations
            where status in ('scheduled','active') and ends_at is not null
              and ends_at > now() and ends_at <= now() + interval '7 days'
              and expiry_alert_7d_at is null
  loop
    update public.central_delegations set expiry_alert_7d_at = now() where id = r.id;
    perform public.central_notify(r.grantee_id, 'صلاحية تقترب من الانتهاء',
      'تفويضك على منتج ' || r.product_id || ' ينتهي خلال 7 أيام.',
      '/owner/governance.html', r.id);
    perform public.central_notify(r.delegator_id, 'تفويض يقترب من الانتهاء',
      'تفويض على منتج ' || r.product_id || ' ينتهي خلال 7 أيام (مراجعة قبل أي تجديد).',
      '/owner/governance.html', r.id);
    v_warn := v_warn + 1;
  end loop;

  for r in select * from public.central_delegations
            where status in ('scheduled','active') and ends_at is not null
              and ends_at > now() and ends_at <= now() + interval '24 hours'
              and expiry_alert_24h_at is null
  loop
    update public.central_delegations set expiry_alert_24h_at = now() where id = r.id;
    perform public.central_notify(r.grantee_id, 'صلاحية تنتهي غدًا',
      'تفويضك على منتج ' || r.product_id || ' ينتهي خلال 24 ساعة.',
      '/owner/governance.html', r.id);
    v_warn := v_warn + 1;
  end loop;

  return jsonb_build_object('requests_expired', v_req_expired,
    'tokens_expired', v_tok_expired, 'approval_alerts_24h', v_alerts,
    'delegations_activated', v_activated, 'delegations_expired', v_del_expired,
    'expiry_warnings', v_warn);
end $$;
revoke all on function public.central_sweep() from public, anon;
grant execute on function public.central_sweep() to authenticated, service_role;

-- Retention archiving (D-12): governance never deleted; financial 7y,
-- sensitive 3y, operational 2y, ephemeral 1y. Hash-chained batches; hot rows
-- deleted only after archive rows verify in the same transaction.
create or replace function public.central_audit_archive_sweep(p_limit int default 1000)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_class record;
  v_batch uuid;
  v_prev text;
  v_batch_hash text;
  v_count int;
  v_total int := 0;
  v_batches jsonb := '[]'::jsonb;
begin
  perform public.central_sweep_guard();
  for v_class in
    select * from (values ('financial', interval '7 years'),
                          ('sensitive', interval '3 years'),
                          ('operational', interval '2 years'),
                          ('ephemeral', interval '1 year')) as c(retention_class, age)
  loop
    v_batch := gen_random_uuid();
    select batch_hash into v_prev from public.central_audit_archive
     order by archived_at desc limit 1;
    with candidates as (
      select a.* from public.central_audit_log a
       where a.retention_class = v_class.retention_class
         and a.at < now() - v_class.age
       order by a.at
       limit greatest(1, least(coalesce(p_limit, 1000), 10000))
    ), hashed as (
      select c.id, to_jsonb(c) as row_data,
             public.central_payload_hash(to_jsonb(c)) as row_hash
        from candidates c
    )
    select public.central_sha256(coalesce(v_prev, '') || '|' || v_class.retention_class
             || '|' || coalesce(string_agg(row_hash, '|' order by row_hash), '')),
           count(*)
      into v_batch_hash, v_count
      from hashed;
    if coalesce(v_count, 0) = 0 then
      continue;
    end if;
    insert into public.central_audit_archive
      (batch_id, original_id, retention_class, row_data, row_hash, prev_batch_hash, batch_hash)
    select v_batch, a.id, a.retention_class, to_jsonb(a),
           public.central_payload_hash(to_jsonb(a)), v_prev, v_batch_hash
      from public.central_audit_log a
     where a.retention_class = v_class.retention_class
       and a.at < now() - v_class.age
       and a.id in (select id from public.central_audit_log
                     where retention_class = v_class.retention_class
                       and at < now() - v_class.age
                     order by at limit greatest(1, least(coalesce(p_limit, 1000), 10000)))
    on conflict (original_id) do nothing;
    get diagnostics v_count = row_count;
    if v_count > 0 then
      perform set_config('central.archive_sweep', 'on', true);
      delete from public.central_audit_log a
       using public.central_audit_archive ar
       where ar.batch_id = v_batch and ar.original_id = a.id;
      perform set_config('central.archive_sweep', 'off', true);
      v_total := v_total + v_count;
      v_batches := v_batches || jsonb_build_object(
        'batch_id', v_batch, 'retention_class', v_class.retention_class,
        'rows', v_count, 'batch_hash', v_batch_hash, 'prev_batch_hash', v_prev);
    end if;
  end loop;
  if v_total > 0 then
    perform public.central_audit_write('governance.audit_archived', 'governance', null,
      auth.uid(), null, null, null, null, null, null, null, null, 'allow', null,
      null, jsonb_build_object('rows_archived', v_total, 'batches', v_batches),
      null, false, 'governance');
  end if;
  return jsonb_build_object('rows_archived', v_total, 'batches', v_batches);
end $$;
revoke all on function public.central_audit_archive_sweep(int) from public, anon;
grant execute on function public.central_audit_archive_sweep(int) to authenticated, service_role;

create or replace function public.central_set_enforcement(
  p_product text, p_mode text, p_reason text)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare v_old text; v_status text;
begin
  if not public.central_is_owner_user(auth.uid()) then
    raise exception 'enforcement mode is owner-only' using errcode = '42501';
  end if;
  if not coalesce(public.step_up_fresh(), false) then
    raise exception 'changing enforcement mode requires fresh step-up' using errcode = '42501',
      hint = 'step_up_required';
  end if;
  if p_mode not in ('monitor','enforce') then
    raise exception 'mode must be monitor or enforce' using errcode = '22023';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  select enforcement_mode, status into v_old, v_status
    from public.central_products where product_id = p_product for update;
  if v_old is null then raise exception 'unknown product %', p_product using errcode = 'P0002'; end if;
  if v_status in ('suspended','no_own_auth_model') and p_mode = 'enforce' then
    raise exception 'product % is % and cannot be enforced', p_product, v_status using errcode = '42501';
  end if;
  update public.central_products set enforcement_mode = p_mode where product_id = p_product;
  perform public.central_audit_write('governance.enforcement_changed', p_product, null,
    auth.uid(), null, null, null, null, null, null, null, null, 'allow', null,
    jsonb_build_object('enforcement_mode', v_old),
    jsonb_build_object('enforcement_mode', p_mode),
    jsonb_build_object('reason', btrim(p_reason)), true, 'governance');
  return jsonb_build_object('product_id', p_product, 'enforcement_mode', p_mode, 'previous', v_old);
end $$;
revoke all on function public.central_set_enforcement(text,text,text) from public, anon;
grant execute on function public.central_set_enforcement(text,text,text) to authenticated;

-- Policy administration with no-downgrade (D-2/§6): only the owner may relax,
-- with step-up and an explicit per-operation decision; tightening is allowed
-- for owner or governance holder. Forbidden/mandatory floors are absolute.
create or replace function public.central_approval_policy_set(
  p_product text, p_operation_key text, p_decision text,
  p_requires_step_up boolean default null, p_ttl_hours int default null,
  p_approver_user_id uuid default null, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := auth.uid();
  v_op public.central_operations;
  v_current jsonb;
  v_new_rank int; v_cur_rank int;
  v_version int;
  v_id uuid;
begin
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'reason is required' using errcode = '22023';
  end if;
  if p_decision not in ('direct','approval_required','forbidden') then
    raise exception 'invalid decision' using errcode = '22023';
  end if;
  select * into v_op from public.central_operations
   where product_id = p_product and operation_key = p_operation_key;
  if v_op.id is null then raise exception 'operation not found' using errcode = 'P0002'; end if;
  if v_op.default_approval = 'forbidden' and p_decision <> 'forbidden' then
    raise exception 'forbidden operations can never be relaxed (D-2)' using errcode = '42501';
  end if;
  if v_op.mandatory and v_op.default_approval = 'approval_required' and p_decision = 'direct' then
    raise exception 'mandatory approval cannot be downgraded to direct (D-2/§6)' using errcode = '42501';
  end if;
  if v_op.sensitivity = 'critical' and p_requires_step_up is false then
    raise exception 'step-up cannot be dropped for critical operations (D-2/§6)' using errcode = '42501';
  end if;
  v_current := public.central_policy_resolve(v_op.id);
  v_cur_rank := (v_current ->> 'rank')::int;
  v_new_rank := case p_decision when 'forbidden' then 3 when 'approval_required' then 2 else 1 end;
  if v_new_rank < v_cur_rank then
    -- Relaxation: owner only, fresh step-up, audited as an explicit decision.
    if not public.central_is_owner_user(v_actor) then
      perform public.central_audit_write('access.denied', p_product, p_operation_key, v_actor,
        null, null, null, null, null, null, null, null, 'deny', 'policy_downgrade_attempt',
        v_current, jsonb_build_object('decision', p_decision),
        jsonb_build_object('reason', p_reason), false, 'governance');
      perform public.central_notify(public.central_owner_user_id(),
        'محاولة تخفيف سياسة', 'محاولة تخفيف سياسة عملية ' || p_operation_key || ' رُفضت وسُجّلت.',
        '/owner/governance.html', null);
      raise exception 'only the owner may relax a mandatory policy (D-2/§6)' using errcode = '42501';
    end if;
    if not coalesce(public.step_up_fresh(), false) then
      raise exception 'relaxing a policy requires fresh step-up' using errcode = '42501',
        hint = 'step_up_required';
    end if;
  elsif not (public.central_is_owner_user(v_actor)
             or public.central_has_governance_grant(v_actor, 'platform.governance.grants.manage')) then
    raise exception 'policy changes require the owner or a governance holder' using errcode = '42501';
  end if;

  select coalesce(max(version), 0) + 1 into v_version
    from public.central_approval_policies where operation_id = v_op.id;
  update public.central_approval_policies set is_active = false
   where operation_id = v_op.id and is_active;
  insert into public.central_approval_policies (
    product_id, operation_id, decision, approver_user_id, requires_step_up,
    ttl_hours, is_active, version, created_by)
  values (
    p_product, v_op.id, p_decision, p_approver_user_id,
    coalesce(p_requires_step_up, (v_current ->> 'requires_step_up')::boolean),
    coalesce(p_ttl_hours, (v_current ->> 'ttl_hours')::int, 72),
    true, v_version, v_actor)
  returning id into v_id;
  perform public.central_audit_write('policy.changed', p_product, p_operation_key, v_actor,
    null, null, null, null, null, null, null, null, 'allow', null, v_current,
    jsonb_build_object('decision', p_decision, 'version', v_version),
    jsonb_build_object('reason', btrim(p_reason)),
    coalesce(public.step_up_fresh(), false), 'governance');
  return jsonb_build_object('policy_id', v_id, 'version', v_version, 'decision', p_decision);
end $$;
revoke all on function public.central_approval_policy_set(text,text,text,boolean,int,uuid,text) from public, anon;
grant execute on function public.central_approval_policy_set(text,text,text,boolean,int,uuid,text) to authenticated;

-- ── 13) Owner / governance read RPCs (UI) ───────────────────────────────────
-- All require owner or a live governance.grants.view/manage delegation,
-- except central_my_access() which returns only the caller's own delegations.

create or replace function public.central_read_guard()
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or not public.central_can_govern(auth.uid()) then
    raise exception 'governance read requires the owner or a governance.grants.view delegation'
      using errcode = '42501';
  end if;
end $$;
revoke all on function public.central_read_guard() from public, anon, authenticated, service_role;

create or replace function public.central_governance_overview()
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.central_read_guard();
  return jsonb_build_object(
    'products', (select coalesce(jsonb_agg(to_jsonb(p) order by p.product_id), '[]'::jsonb)
                   from public.central_products p),
    'operations_total', (select count(*) from public.central_operations),
    'operations_enabled', (select count(*) from public.central_operations where enabled),
    'operations_disabled', (select count(*) from public.central_operations where not enabled),
    'operations_forbidden', (select count(*) from public.central_operations
                              where default_approval = 'forbidden'),
    'delegations_by_status', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb)
                                from (select status, count(*) n from public.central_delegations
                                       group by status) s),
    'pending_approvals', (select count(*) from public.central_approval_requests
                           where status = 'pending' and expires_at > now()),
    'audit_rows', (select count(*) from public.central_audit_log),
    'generated_at', now());
end $$;
revoke all on function public.central_governance_overview() from public, anon;
grant execute on function public.central_governance_overview() to authenticated;

create or replace function public.central_catalog()
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.central_read_guard();
  return jsonb_build_object(
    'products', (select coalesce(jsonb_agg(to_jsonb(p) order by p.product_id), '[]'::jsonb)
                   from public.central_products p),
    'operations', (select coalesce(jsonb_agg(jsonb_build_object(
                      'id', o.id, 'code', o.code, 'product_id', o.product_id,
                      'operation_key', o.operation_key, 'permission_key', o.permission_key,
                      'sensitivity', o.sensitivity, 'default_approval', o.default_approval,
                      'mandatory', o.mandatory, 'requires_step_up', o.requires_step_up,
                      'requires_entitlement', o.requires_entitlement, 'enabled', o.enabled,
                      'policy', public.central_policy_resolve(o.id),
                      'entitlement_bindings', coalesce((
                        select jsonb_agg(to_jsonb(b) order by b.binding_group, b.entitlement_key)
                          from public.central_entitlement_bindings b
                         where b.operation_id = o.id), '[]'::jsonb))
                      order by o.product_id, o.code), '[]'::jsonb)
                     from public.central_operations o));
end $$;
revoke all on function public.central_catalog() from public, anon;
grant execute on function public.central_catalog() to authenticated;

create or replace function public.central_delegations_list(
  p_product text default null, p_status text default null,
  p_grantee_id uuid default null, p_limit int default 100, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.central_read_guard();
  return coalesce((
    select jsonb_agg(row_data order by created_at desc) from (
      select d.created_at, jsonb_build_object(
        'id', d.id, 'delegator_id', d.delegator_id, 'grantee_id', d.grantee_id,
        'product_id', d.product_id, 'status', d.status,
        'live', public.central_delegation_live(d.id),
        'starts_at', d.starts_at, 'ends_at', d.ends_at, 'is_permanent', d.is_permanent,
        'scope_jsonb', d.scope_jsonb, 'scope_hash', d.scope_hash,
        'approval_mode', d.approval_mode, 'approver_user_id', d.approver_user_id,
        'alternate_approver_user_id', d.alternate_approver_user_id,
        'can_redelegate', d.can_redelegate, 'reason', d.reason,
        'renewed_from_delegation_id', d.renewed_from_delegation_id,
        'operations', coalesce((select jsonb_agg(o.operation_key order by o.operation_key)
                                  from public.central_grants g
                                  join public.central_operations o on o.id = g.operation_id
                                 where g.delegation_id = d.id and g.revoked_at is null), '[]'::jsonb),
        'created_at', d.created_at, 'updated_at', d.updated_at) as row_data
        from public.central_delegations d
       where (p_product is null or d.product_id = p_product)
         and (p_status is null or d.status = p_status)
         and (p_grantee_id is null or d.grantee_id = p_grantee_id)
       order by d.created_at desc
       limit greatest(1, least(coalesce(p_limit, 100), 500))
       offset greatest(0, coalesce(p_offset, 0))) s), '[]'::jsonb);
end $$;
revoke all on function public.central_delegations_list(text,text,uuid,int,int) from public, anon;
grant execute on function public.central_delegations_list(text,text,uuid,int,int) to authenticated;

create or replace function public.central_approval_queue(p_limit int default 100)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_actor uuid := auth.uid();
begin
  if v_actor is null then raise exception 'identity_invalid' using errcode = '42501'; end if;
  -- Approvers see their own queue; owner/governance holders see all pending.
  return coalesce((
    select jsonb_agg(row_data order by expires_at) from (
      select r.expires_at, jsonb_build_object(
        'id', r.id, 'delegation_id', r.delegation_id, 'requester_id', r.requester_id,
        'product_id', r.product_id, 'operation_key', r.operation_key,
        'subject_user_id', r.subject_user_id, 'subject_company_id', r.subject_company_id,
        'subject_channel_id', r.subject_channel_id, 'subject_landlord_id', r.subject_landlord_id,
        'payload', r.payload, 'payload_hash', r.payload_hash, 'scope_jsonb', r.scope_jsonb,
        'reason', r.reason, 'approver_user_id', r.approver_user_id,
        'alternate_approver_user_id', r.alternate_approver_user_id,
        'status', r.status, 'expires_at', r.expires_at, 'created_at', r.created_at,
        'seconds_remaining', greatest(0, extract(epoch from (r.expires_at - now()))::bigint)) as row_data
        from public.central_approval_requests r
       where r.status = 'pending' and r.expires_at > now()
         and (public.central_can_govern(v_actor)
              or v_actor in (r.approver_user_id,
                             coalesce(r.alternate_approver_user_id, r.approver_user_id)))
       order by r.expires_at
       limit greatest(1, least(coalesce(p_limit, 100), 500))) s), '[]'::jsonb);
end $$;
revoke all on function public.central_approval_queue(int) from public, anon;
grant execute on function public.central_approval_queue(int) to authenticated;

create or replace function public.central_audit_list(
  p_product text default null, p_event_type text default null,
  p_actor_id uuid default null, p_decision text default null,
  p_limit int default 100, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.central_read_guard();
  return coalesce((
    select jsonb_agg(to_jsonb(a) order by a.at desc) from (
      select * from public.central_audit_log
       where (p_product is null or product_id = p_product)
         and (p_event_type is null or event_type = p_event_type)
         and (p_actor_id is null or actor_id = p_actor_id)
         and (p_decision is null or decision = p_decision)
       order by at desc
       limit greatest(1, least(coalesce(p_limit, 100), 500))
       offset greatest(0, coalesce(p_offset, 0))) a), '[]'::jsonb);
end $$;
revoke all on function public.central_audit_list(text,text,uuid,text,int,int) from public, anon;
grant execute on function public.central_audit_list(text,text,uuid,text,int,int) to authenticated;

create or replace function public.central_user_access(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.central_read_guard();
  return jsonb_build_object(
    'user_id', p_user_id,
    'is_platform_owner', public.central_is_owner_user(p_user_id),
    'delegations', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'product_id', d.product_id, 'status', d.status,
               'live', public.central_delegation_live(d.id),
               'starts_at', d.starts_at, 'ends_at', d.ends_at,
               'is_permanent', d.is_permanent, 'scope_jsonb', d.scope_jsonb,
               'operations', coalesce((select jsonb_agg(o.operation_key order by o.operation_key)
                                         from public.central_grants g
                                         join public.central_operations o on o.id = g.operation_id
                                        where g.delegation_id = d.id and g.revoked_at is null),
                                      '[]'::jsonb))
             order by d.created_at desc)
        from public.central_delegations d where d.grantee_id = p_user_id), '[]'::jsonb),
    'pending_requests', (select count(*) from public.central_approval_requests
                          where requester_id = p_user_id and status = 'pending'));
end $$;
revoke all on function public.central_user_access(uuid) from public, anon;
grant execute on function public.central_user_access(uuid) to authenticated;

create or replace function public.central_my_access()
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then raise exception 'identity_invalid' using errcode = '42501'; end if;
  return jsonb_build_object(
    'user_id', auth.uid(),
    'is_platform_owner', public.central_is_owner_user(auth.uid()),
    'delegations', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'product_id', d.product_id, 'status', d.status,
               'live', public.central_delegation_live(d.id),
               'starts_at', d.starts_at, 'ends_at', d.ends_at,
               'is_permanent', d.is_permanent, 'scope_jsonb', d.scope_jsonb,
               'operations', coalesce((select jsonb_agg(o.operation_key order by o.operation_key)
                                         from public.central_grants g
                                         join public.central_operations o on o.id = g.operation_id
                                        where g.delegation_id = d.id and g.revoked_at is null),
                                      '[]'::jsonb))
             order by d.created_at desc)
        from public.central_delegations d where d.grantee_id = auth.uid()), '[]'::jsonb));
end $$;
revoke all on function public.central_my_access() from public, anon;
grant execute on function public.central_my_access() to authenticated;

-- ── 14) RLS + privileges ────────────────────────────────────────────────────
-- Reads: owner everywhere; grantee/delegator/approver/requester see their own
-- rows; catalog tables readable by platform staff. Writes: NO direct writes
-- for anon/authenticated on any central_* table (SECURITY DEFINER RPCs only).
-- Audit log: update/delete revoked from public/anon/authenticated/service_role.

do $$
declare t text;
begin
  foreach t in array array[
    'central_products','central_operations','central_entitlement_bindings',
    'central_approval_policies','central_delegations','central_grants',
    'central_approval_requests','central_approvals','central_execution_tokens',
    'central_revocations','central_audit_log','central_audit_archive'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
  end loop;
end $$;

revoke insert, update, delete on table public.central_audit_log
  from public, anon, authenticated, service_role;
revoke insert, update, delete on table public.central_audit_archive
  from public, anon, authenticated, service_role;
revoke insert, update, delete on table public.central_approvals
  from public, anon, authenticated, service_role;

drop policy if exists central_products_read on public.central_products;
create policy central_products_read on public.central_products
  for select to authenticated
  using (public.is_platform_owner() or public.is_platform_staff());

drop policy if exists central_operations_read on public.central_operations;
create policy central_operations_read on public.central_operations
  for select to authenticated
  using (public.is_platform_owner() or public.is_platform_staff());

drop policy if exists central_entitlement_bindings_read on public.central_entitlement_bindings;
create policy central_entitlement_bindings_read on public.central_entitlement_bindings
  for select to authenticated
  using (public.is_platform_owner() or public.is_platform_staff());

drop policy if exists central_approval_policies_read on public.central_approval_policies;
create policy central_approval_policies_read on public.central_approval_policies
  for select to authenticated
  using (public.is_platform_owner() or public.is_platform_staff());

drop policy if exists central_delegations_read on public.central_delegations;
create policy central_delegations_read on public.central_delegations
  for select to authenticated
  using (public.is_platform_owner()
         or grantee_id = auth.uid() or delegator_id = auth.uid()
         or approver_user_id = auth.uid() or alternate_approver_user_id = auth.uid());

drop policy if exists central_grants_read on public.central_grants;
create policy central_grants_read on public.central_grants
  for select to authenticated
  using (public.is_platform_owner()
         or exists (select 1 from public.central_delegations d
                     where d.id = delegation_id
                       and (d.grantee_id = auth.uid() or d.delegator_id = auth.uid()
                            or d.approver_user_id = auth.uid())));

drop policy if exists central_approval_requests_read on public.central_approval_requests;
create policy central_approval_requests_read on public.central_approval_requests
  for select to authenticated
  using (public.is_platform_owner()
         or requester_id = auth.uid() or approver_user_id = auth.uid()
         or alternate_approver_user_id = auth.uid());

drop policy if exists central_approvals_read on public.central_approvals;
create policy central_approvals_read on public.central_approvals
  for select to authenticated
  using (public.is_platform_owner()
         or decided_by = auth.uid()
         or exists (select 1 from public.central_approval_requests r
                     where r.id = request_id
                       and (r.requester_id = auth.uid() or r.approver_user_id = auth.uid())));

drop policy if exists central_execution_tokens_read on public.central_execution_tokens;
create policy central_execution_tokens_read on public.central_execution_tokens
  for select to authenticated
  using (public.is_platform_owner() or actor_id = auth.uid());

drop policy if exists central_revocations_read on public.central_revocations;
create policy central_revocations_read on public.central_revocations
  for select to authenticated
  using (public.is_platform_owner() or revoked_by = auth.uid());

drop policy if exists central_audit_log_read on public.central_audit_log;
create policy central_audit_log_read on public.central_audit_log
  for select to authenticated
  using (public.is_platform_owner());

drop policy if exists central_audit_archive_read on public.central_audit_archive;
create policy central_audit_archive_read on public.central_audit_archive
  for select to authenticated
  using (public.is_platform_owner());

-- Public helper functions callable by authenticated sessions (pure / read-only).
revoke all on function public.central_canonical_json(jsonb) from public, anon;
grant execute on function public.central_canonical_json(jsonb) to authenticated;
revoke all on function public.central_payload_hash(jsonb) from public, anon;
grant execute on function public.central_payload_hash(jsonb) to authenticated;
revoke all on function public.central_sha256(text) from public, anon;
grant execute on function public.central_sha256(text) to authenticated;
revoke all on function public.central_build_scope(text,text[],uuid,text,uuid,text,text,text,timestamptz,timestamptz)
  from public, anon;
grant execute on function public.central_build_scope(text,text[],uuid,text,uuid,text,text,text,timestamptz,timestamptz)
  to authenticated;
revoke all on function public.central_scope_hash(jsonb) from public, anon;
grant execute on function public.central_scope_hash(jsonb) to authenticated;

-- ── 15) pg_cron sweeps (guarded; pattern follows 058/073/170) ───────────────
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if not exists (select 1 from cron.job where jobname = 'central-governance-sweep') then
      perform cron.schedule('central-governance-sweep', '13 * * * *',
                            'select public.central_sweep()');
    end if;
    if not exists (select 1 from cron.job where jobname = 'central-audit-archive-sweep') then
      perform cron.schedule('central-audit-archive-sweep', '47 3 * * *',
                            'select public.central_audit_archive_sweep(1000)');
    end if;
  else
    raise notice '177: pg_cron not installed; schedule central_sweep() externally';
  end if;
exception when others then
  raise notice '177: pg_cron scheduling skipped: %', sqlerrm;
end $$;

-- ── 16) Self-check ──────────────────────────────────────────────────────────
do $$
declare
  v_products int; v_ops int; v_forbidden int; v_disabled int;
  v_missing_catalog int; v_unbound int; v_rls_off int; v_hub_status text;
  v_hermes_status text; v_policies int;
begin
  select count(*) into v_products from public.central_products;
  if v_products < 11 then
    raise exception '177 self-check: expected >=11 products, found %', v_products;
  end if;
  select count(*) into v_ops from public.central_operations;
  if v_ops <> 178 then
    raise exception '177 self-check: expected 178 operations, found %', v_ops;
  end if;
  select count(*) into v_forbidden from public.central_operations
   where default_approval = 'forbidden';
  if v_forbidden <> 4 then
    raise exception '177 self-check: expected 4 forbidden operations, found %', v_forbidden;
  end if;
  select count(*) into v_disabled from public.central_operations where not enabled;
  if v_disabled <> 17 then
    raise exception '177 self-check: expected 17 disabled (unproven) operations, found %', v_disabled;
  end if;
  select count(*) into v_missing_catalog
    from public.central_operations o
   where not exists (select 1 from public.permission_catalog c where c.key = o.permission_key);
  if v_missing_catalog <> 0 then
    raise exception '177 self-check: % operations missing a catalog key', v_missing_catalog;
  end if;
  select count(*) into v_unbound
    from public.central_operations o
   where o.requires_entitlement
     and not exists (select 1 from public.central_entitlement_bindings b
                      where b.operation_id = o.id);
  if v_unbound <> 0 then
    raise exception '177 self-check: % entitlement-required operations have no binding', v_unbound;
  end if;
  select status into v_hub_status from public.central_products where product_id = 'agent_hub';
  if v_hub_status <> 'suspended' then
    raise exception '177 self-check: agent_hub must stay suspended (D-5), found %', v_hub_status;
  end if;
  select status into v_hermes_status from public.central_products where product_id = 'hermes';
  if v_hermes_status <> 'no_own_auth_model' then
    raise exception '177 self-check: hermes must be no_own_auth_model, found %', v_hermes_status;
  end if;
  select count(*) into v_policies from public.central_approval_policies where is_active;
  if v_policies < 178 then
    raise exception '177 self-check: expected >=178 active approval policies, found %', v_policies;
  end if;
  select count(*) into v_rls_off
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname like 'central\_%'
     and c.relkind = 'r' and not c.relrowsecurity;
  if v_rls_off <> 0 then
    raise exception '177 self-check: % central tables without RLS', v_rls_off;
  end if;
  raise notice '177 self-check OK: products=%, operations=%, forbidden=%, disabled=%, policies=%',
    v_products, v_ops, v_forbidden, v_disabled, v_policies;
end $$;

commit;
