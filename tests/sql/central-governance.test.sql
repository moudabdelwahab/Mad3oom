-- ============================================================================
-- central-governance.test.sql — worker E test suite for migration 177
-- (Mad3oom Central Access & Governance, REPORT-V2).
--
-- Self-contained: stubs the live objects 177 depends on, includes the
-- migration, seeds synthetic actors, then runs named assertions.
-- Every test prints `PASS <name>`; the first failure raises
-- `FAIL <name>: <detail>` and aborts (ON_ERROR_STOP).
--
-- Run against a THROWAWAY local Postgres (never production):
--   psql -v ON_ERROR_STOP=1 \
--        -v migration=/path/to/177_central_access_governance.sql \
--        -d central_test -f central-governance.test.sql
-- Without -v migration, the placeholder path below is used (coordinator
-- adjusts). Local Postgres was absent on the VM at authoring time
-- (W6 §1.3); CI (tests.yml) is the no-skip gate. This file was authored
-- against the generated 177 (01_head + 02_functions + 03_tail) RPC
-- signatures as of 2026-12-11: central_authorize(jsonb),
-- central_delegation_create(named scope args), _suspend/_resume/_revoke,
-- _renew, central_approval_request_create, central_approval_decide,
-- central_execution_token_claim, central_consume_execution_token.
-- NOTE for coordinator: the owner UI calls these with different argument
-- NAMES (p_grantee/p_scope/p_id/p_request) than 177 defines
-- (p_grantee_id/p_scope_*/p_delegation_id/p_request_id) — PostgREST named
-- calls will fail until one side is aligned. Tests use 177's names.
-- NOTE: renew_no_widening tests operation-widening (rejected by 177);
-- V2 §10.1.4 also caps renewal duration at the original length, which
-- 177 does not enforce — flagged to coordinator, not asserted here.
--
-- Harness notes:
--   * Actor switching = set_config('test.uid', ...) read by auth.uid().
--   * step_up_fresh() reads GUC test.step_up ('on'/'off').
--   * A few states (expired window, expired approval) are set by direct
--     UPDATE as the harness superuser — that tests authorize()/consume()
--     window logic, which is the enforcement point (V2 §10.1.3), not the
--     sweeper. Everything else goes through the public RPCs.
-- ============================================================================

\set ON_ERROR_STOP on
\if :{?migration}
\else
  \set migration 'REPLACE_WITH_177_MIGRATION_PATH.sql'
\endif

-- ── 1) Stubs for live objects ───────────────────────────────────────────────
create schema if not exists auth;
create schema if not exists extensions;
create schema if not exists cron;
create schema if not exists net;
create schema if not exists t;  -- test harness

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('test.uid', true), '')::uuid
$$;
create or replace function auth.role() returns text
language sql stable as $$
  select case when auth.uid() is null then 'anon' else 'authenticated' end
$$;

create table if not exists public.profiles (
  id uuid primary key,
  email text,
  role text not null default 'user',
  user_type text default 'individual',
  super_user_id uuid,
  custom_role_id uuid,
  ban_status text,
  two_factor_enabled boolean default false,
  whatsapp_enabled boolean default false,
  aqar_enabled boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.platform_authority (
  user_id uuid primary key references public.profiles(id),
  level text not null,
  granted_at timestamptz default now(),
  note text
);

-- Minimal permission_catalog (121 shape; 177 widens the key regex + seeds).
create table if not exists public.permission_catalog (
  key text primary key check (key ~ '^[a-z_]+\.[a-z_]+$'),
  category text,
  label_ar text,
  description_ar text,
  enforced_on text,
  default_allowed boolean not null default true,
  owner_step_up_default boolean not null default false,
  sort_order int not null default 0
);
insert into public.permission_catalog
  (key, category, label_ar, enforced_on, default_allowed, owner_step_up_default, sort_order)
values
  ('settings.manage','platform','x','RLS',true,true,10),
  ('status_page.manage','platform','x','RLS',true,true,20),
  ('knowledge_base.manage','content','x','RLS',true,false,30),
  ('blog.manage','content','x','RLS',true,false,40),
  ('tickets.reply','support','x','RLS',true,false,50),
  ('tickets.update','support','x','RLS',true,false,60),
  ('tickets.delete','support','x','RLS',true,true,70),
  ('users.ban','users','x','trigger',true,true,80),
  ('users.change_role','users','x','trigger',true,true,90)
on conflict (key) do nothing;

create table if not exists public.role_permission_rules (
  role text, permission text, allowed boolean, require_step_up boolean,
  updated_at timestamptz, updated_by uuid
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid, title text, message text, type text default 'info',
  is_read boolean default false, link text, reference_id uuid,
  category text, action text, action_target text, action_label text,
  created_at timestamptz default now()
);

-- Entitlement source tables read by 177's central_* mirrors.
create table if not exists public.subscription_plans (
  id uuid primary key default gen_random_uuid(), key text unique not null,
  is_active boolean default true
);
create table if not exists public.plan_features (
  plan_id uuid references public.subscription_plans(id),
  feature_key text, enabled boolean default false
);
create table if not exists public.whatsapp_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid, company_id uuid, plan text, status text default 'active',
  start_date timestamptz default now() - interval '1 day',
  end_date timestamptz default now() + interval '30 days'
);
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid, status text default 'active'
);
create table if not exists public.company_feature_overrides (
  company_id uuid, feature_key text, status text default 'active',
  expires_at timestamptz
);
create table if not exists public.customer_sie_access (
  user_id uuid, enabled boolean default false,
  messages_used int default 0, message_quota int, expires_at timestamptz
);
create table if not exists public.advanced_settings (
  key text primary key, value jsonb
);

-- pg_cron / pg_net stubs (record, never execute).
create table if not exists cron.job (
  jobid bigint generated always as identity primary key,
  jobname text, schedule text, command text, active boolean default true
);
create or replace function cron.schedule(p_name text, p_schedule text, p_command text)
returns bigint language sql as $$
  insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command)
  returning jobid
$$;
create or replace function cron.unschedule(p_name text)
returns boolean language sql as $$
  delete from cron.job where jobname = p_name returning true
$$;
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb,
  params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb,
  timeout_milliseconds int default 5000)
returns bigint language sql as $$ select 1::bigint $$;

-- Identity / gate stubs (live signatures per 177 prerequisites).
create or replace function public.is_platform_owner() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.platform_authority a
                 join public.profiles p on p.id = a.user_id
                 where a.user_id = auth.uid() and a.level = 'owner'
                   and p.role = 'platform_owner')
$$;
create or replace function public.is_platform_staff() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.profiles
                 where id = auth.uid()
                   and role in ('admin','support','platform_owner'))
$$;
create or replace function public.account_is_active() returns boolean
language sql stable as $$
  select auth.uid() is not null
     and coalesce(current_setting('test.account_active', true), 'on') <> 'off'
$$;
create or replace function public.is_banned(p_user_id uuid) returns boolean
language sql stable as $$
  select coalesce(current_setting('test.banned_uid', true), '') = p_user_id::text
$$;
create or replace function public.step_up_fresh() returns boolean
language sql stable as $$
  select coalesce(current_setting('test.step_up', true), 'off') = 'on'
$$;
create or replace function public.owned_feature_keys(p_user_id uuid)
returns text[] language sql stable security definer set search_path to 'public' as $$
  select coalesce(array_agg(distinct pf.feature_key), '{}'::text[])
  from public.whatsapp_subscriptions s
  join public.subscription_plans sp on sp.key = s.plan
  join public.plan_features pf on pf.plan_id = sp.id and pf.enabled
  where s.user_id = p_user_id and s.status = 'active'
    and s.start_date <= now() and s.end_date > now()
$$;
create or replace function public.company_has_feature(p_feature_key text)
returns boolean language sql stable as $$ select false $$;
create or replace function public._feature_on(p_key text) returns boolean
language sql stable as $$
  select coalesce(current_setting('test.flag.' || p_key, true), 'off') = 'on'
$$;

-- ── 2) The migration under test ─────────────────────────────────────────────
\echo Including migration: :migration
\i :migration

-- ── 3) Harness ──────────────────────────────────────────────────────────────
-- Fixed synthetic actors.
--   owner    11111111-…   staff (admin) 22222222-…
--   staff2   33333333-…   customer      44444444-… (entitled)
--   customer2 55555555-…  (NOT entitled)  company cccccccc-…
insert into public.profiles (id, email, role) values
  ('11111111-1111-1111-1111-111111111111','owner@test.invalid','platform_owner'),
  ('22222222-2222-2222-2222-222222222222','staff@test.invalid','admin'),
  ('33333333-3333-3333-3333-333333333333','staff2@test.invalid','admin'),
  ('44444444-4444-4444-4444-444444444444','cust@test.invalid','user'),
  ('55555555-5555-5555-5555-555555555555','cust2@test.invalid','user')
on conflict (id) do nothing;
insert into public.platform_authority (user_id, level)
values ('11111111-1111-1111-1111-111111111111','owner')
on conflict (user_id) do nothing;

-- Entitlement: customer 4444… has whatsapp_sender via an active bundle sub;
-- customer2 5555… has no subscription at all.
insert into public.subscription_plans (id, key)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bundle')
on conflict (key) do nothing;
insert into public.plan_features (plan_id, feature_key, enabled)
values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','whatsapp_sender',true);
insert into public.whatsapp_subscriptions (user_id, plan, status)
values ('44444444-4444-4444-4444-444444444444','bundle','active');
insert into public.companies (id, user_id)
values ('cccccccc-cccc-cccc-cccc-cccccccccccc',
        '44444444-4444-4444-4444-444444444444')
on conflict (id) do nothing;

create or replace function t.actor(p_uid uuid) returns void
language sql as $$ select set_config('test.uid', coalesce(p_uid::text,''), false) $$;
create or replace function t.step_up(p_on boolean) returns void
language sql as $$ select set_config('test.step_up', case when p_on then 'on' else 'off' end, false) $$;

create or replace function t.pass(p_name text) returns void
language plpgsql as $$ begin raise notice 'PASS %', p_name; end $$;

-- Assert central_authorize decision (+ optionally reason_code).
create or replace function t.expect_authz(
  p_name text, p_actor uuid, p_product text, p_action text,
  p_context jsonb, p_decision text, p_reason text default null)
returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform t.actor(p_actor);
  v := public.central_authorize(p_product, p_action, coalesce(p_context,'{}'::jsonb));
  if v ->> 'decision' is distinct from p_decision then
    raise exception 'FAIL %: expected decision %, got %', p_name, p_decision, v;
  end if;
  if p_reason is not null and v ->> 'reason_code' is distinct from p_reason then
    raise exception 'FAIL %: expected reason %, got %', p_name, p_reason, v;
  end if;
  if p_decision = 'allow' and not coalesce((v ->> 'allowed')::boolean, false) then
    raise exception 'FAIL %: decision allow but allowed=false: %', p_name, v;
  end if;
  if p_decision in ('deny','approval_required')
     and coalesce((v ->> 'allowed')::boolean, false) then
    raise exception 'FAIL %: decision % but allowed=true: %', p_name, p_decision, v;
  end if;
  perform t.pass(p_name);
  return v;
end $$;

-- Assert a statement raises (any error). Statement runs as p_actor.
create or replace function t.expect_error(p_name text, p_actor uuid, p_sql text)
returns void language plpgsql as $$
begin
  perform t.actor(p_actor);
  begin
    execute p_sql;
  exception when others then
    perform t.pass(p_name);
    return;
  end;
  raise exception 'FAIL %: expected error, statement succeeded: %', p_name, p_sql;
end $$;

-- Create a delegation via the public RPC; return its uuid.
-- Return-shape tolerant: uuid, jsonb {id|delegation_id}, or text.
create or replace function t.create_delegation(
  p_actor uuid, p_grantee uuid, p_product text, p_operations text[],
  p_ends_at timestamptz default now() + interval '7 days',
  p_scope jsonb default '{}'::jsonb,
  p_approval_mode text default null,
  p_is_permanent boolean default false,
  p_approver uuid default null)
returns uuid language plpgsql as $$
declare v_text text; v_id uuid;
begin
  perform t.actor(p_actor);
  select public.central_delegation_create(
           p_grantee_id => p_grantee, p_product => p_product,
           p_operation_keys => p_operations, p_starts_at => now(),
           p_ends_at => p_ends_at, p_is_permanent => p_is_permanent,
           p_scope_company_id => nullif(p_scope ->> 'company_id','')::uuid,
           p_scope_channel_id => nullif(p_scope ->> 'channel_id',''),
           p_scope_landlord_id => nullif(p_scope ->> 'landlord_id','')::uuid,
           p_scope_connection_id => nullif(p_scope ->> 'connection_id',''),
           p_reason => 'test delegation',
           p_approver_user_id => p_approver,
           p_approval_mode => p_approval_mode)::text
    into v_text;
  v_id := (regexp_match(v_text,
    '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'))[1]::uuid;
  if v_id is null then
    -- fall back to the newest matching row
    select id into v_id from public.central_delegations
     where grantee_id = p_grantee and product_id = p_product
     order by created_at desc limit 1;
  end if;
  if v_id is null then
    raise exception 'FAIL create_delegation: no id from RPC return %', v_text;
  end if;
  return v_id;
end $$;

-- Actor constants as functions (readable assertions).
create or replace function t.owner() returns uuid language sql immutable as
  $$ select '11111111-1111-1111-1111-111111111111'::uuid $$;
create or replace function t.staff() returns uuid language sql immutable as
  $$ select '22222222-2222-2222-2222-222222222222'::uuid $$;
create or replace function t.staff2() returns uuid language sql immutable as
  $$ select '33333333-3333-3333-3333-333333333333'::uuid $$;
create or replace function t.cust() returns uuid language sql immutable as
  $$ select '44444444-4444-4444-4444-444444444444'::uuid $$;
create or replace function t.cust2() returns uuid language sql immutable as
  $$ select '55555555-5555-5555-5555-555555555555'::uuid $$;

select t.step_up(false);

-- ── 4) Authorize basics ─────────────────────────────────────────────────────
select t.expect_authz('owner_allow', t.owner(), 'platform',
  'platform.users.view_basic',
  jsonb_build_object('subject_user_id', t.cust()), 'allow', 'owner');

select t.expect_authz('staff_no_grant_deny_cross_subject', t.staff(),
  'platform', 'platform.users.view_basic',
  jsonb_build_object('subject_user_id', t.cust()), 'deny');

select t.expect_authz('self_subject_allow', t.staff(), 'platform',
  'platform.users.view_basic',
  jsonb_build_object('subject_user_id', t.staff()), 'allow', 'self_subject');

select t.expect_authz('anonymous_deny', null, 'platform',
  'platform.users.view_basic',
  jsonb_build_object('subject_user_id', t.cust()), 'deny', 'identity_invalid');

-- Direct grant (no entitlement binding on platform ops).
do $$
declare v_id uuid;
begin
  v_id := t.create_delegation(t.owner(), t.staff(), 'platform',
            array['platform.users.view_basic']);
  perform set_config('test.del_direct', v_id::text, false);
end $$;
select t.expect_authz('grant_direct_allow', t.staff(), 'platform',
  'platform.users.view_basic',
  jsonb_build_object('subject_user_id', t.cust()), 'allow');

-- Scope mismatch: delegation pinned to channel chan-1, context says chan-2.
do $$
declare v_id uuid;
begin
  v_id := t.create_delegation(t.owner(), t.staff(), 'whatsapp',
            array['whatsapp.channel.view'],
            p_scope := jsonb_build_object('channel_id','chan-1'));
  perform set_config('test.del_scope', v_id::text, false);
end $$;
select t.expect_authz('scope_match_allow', t.staff(), 'whatsapp',
  'whatsapp.channel.view',
  jsonb_build_object('subject_channel_id','chan-1',
                     'subject_user_id', t.cust()), 'allow');
select t.expect_authz('scope_mismatch_deny', t.staff(), 'whatsapp',
  'whatsapp.channel.view',
  jsonb_build_object('subject_channel_id','chan-2',
                     'subject_user_id', t.cust()), 'deny');

-- Entitlement: whatsapp.reply_individual needs subject whatsapp_sender.
do $$ begin
  perform t.create_delegation(t.owner(), t.staff(), 'whatsapp',
            array['whatsapp.reply_individual']);
end $$;
select t.expect_authz('entitlement_allow_entitled_subject', t.staff(),
  'whatsapp', 'whatsapp.reply_individual',
  jsonb_build_object('subject_user_id', t.cust()), 'allow');
select t.expect_authz('entitlement_deny_unentitled_subject', t.staff(),
  'whatsapp', 'whatsapp.reply_individual',
  jsonb_build_object('subject_user_id', t.cust2()), 'deny',
  'entitlement_denied');

-- Approval-required decision (high op, entitled subject, live grant).
do $$ begin
  perform t.create_delegation(t.owner(), t.staff(), 'whatsapp',
            array['whatsapp.send_template']);
end $$;
select t.expect_authz('approval_required_decision', t.staff(), 'whatsapp',
  'whatsapp.send_template',
  jsonb_build_object('subject_user_id', t.cust()), 'approval_required');

-- Most-restrictive wins: direct + approval_required delegations overlap.
do $$ begin
  perform t.create_delegation(t.owner(), t.staff2(), 'platform',
            array['platform.tickets.reply']);
  perform t.create_delegation(t.owner(), t.staff2(), 'platform',
            array['platform.tickets.reply'],
            p_approval_mode := 'approval_required');
end $$;
select t.expect_authz('most_restrictive_wins', t.staff2(), 'platform',
  'platform.tickets.reply',
  jsonb_build_object('subject_user_id', t.cust()), 'approval_required');

-- Monitor mode: hr seeds monitor; would-be deny is allowed + audited.
select t.expect_authz('monitor_mode_allow_with_decision', t.staff2(), 'hr',
  'hr.employees.view_basic',
  jsonb_build_object('subject_user_id', t.cust(),
    'subject_company_id','cccccccc-cccc-cccc-cccc-cccccccccccc'),
  'monitor_deny');
do $$ begin
  if not exists (select 1 from public.central_audit_log
                  where decision = 'monitor_deny' and actor_id = t.staff2()) then
    raise exception 'FAIL monitor_mode_audited: no monitor_deny audit row';
  end if;
  perform t.pass('monitor_mode_audited');
end $$;

-- ── 5) Delegation lifecycle denies ──────────────────────────────────────────
-- Expired (window moved into the past by harness; authorize recomputes).
do $$
declare v_id uuid;
begin
  v_id := t.create_delegation(t.owner(), t.staff2(), 'platform',
            array['platform.kb.manage']);
  update public.central_delegations
     set starts_at = now() - interval '2 days',
         ends_at = now() - interval '1 day', status = 'expired'
   where id = v_id;
end $$;
select t.expect_authz('expired_grant_deny', t.staff2(), 'platform',
  'platform.kb.manage',
  jsonb_build_object('subject_user_id', t.cust()), 'deny');

-- Suspended via RPC, then resumed.
do $$
declare v_id uuid;
begin
  v_id := t.create_delegation(t.owner(), t.staff2(), 'platform',
            array['platform.blog.manage']);
  perform set_config('test.del_suspend', v_id::text, false);
  perform t.actor(t.owner());
  perform public.central_delegation_suspend(v_id, 'test suspend');
end $$;
select t.expect_authz('suspended_grant_deny', t.staff2(), 'platform',
  'platform.blog.manage',
  jsonb_build_object('subject_user_id', t.cust()), 'deny');
do $$ begin
  perform t.actor(t.owner());
  perform public.central_delegation_resume(
    current_setting('test.del_suspend')::uuid, 'test resume');
end $$;
select t.expect_authz('resumed_grant_allow', t.staff2(), 'platform',
  'platform.blog.manage',
  jsonb_build_object('subject_user_id', t.cust()), 'allow');

-- Revoked via RPC: immediate deny on next call (D-8).
do $$
declare v_id uuid;
begin
  v_id := t.create_delegation(t.owner(), t.staff2(), 'platform',
            array['platform.status.manage']);
  perform t.actor(t.owner());
  perform public.central_delegation_revoke(v_id, 'test revoke');
end $$;
select t.expect_authz('revoked_grant_deny', t.staff2(), 'platform',
  'platform.status.manage',
  jsonb_build_object('subject_user_id', t.cust()), 'deny');

-- ── 6) Grant-creation guards ────────────────────────────────────────────────
select t.expect_error('self_grant_reject', t.owner(),
  format($q$select public.central_delegation_create(p_grantee_id => %L::uuid, p_product => 'platform', p_operation_keys => array['platform.users.view_basic'], p_ends_at => now() + interval '7 days', p_reason => 'self grant')$q$, t.owner()));

select t.expect_error('grant_to_owner_reject', t.staff(),
  format($q$select public.central_delegation_create(p_grantee_id => %L::uuid, p_product => 'platform', p_operation_keys => array['platform.users.view_basic'], p_ends_at => now() + interval '7 days', p_reason => 'grant to owner')$q$, t.owner()));

select t.expect_error('non_owner_delegator_reject', t.staff(),
  format($q$select public.central_delegation_create(p_grantee_id => %L::uuid, p_product => 'platform', p_operation_keys => array['platform.users.view_basic'], p_ends_at => now() + interval '7 days', p_reason => 'staff delegating')$q$, t.staff2()));

select t.expect_error('permanent_non_owner_reject', t.staff(),
  format($q$select public.central_delegation_create(p_grantee_id => %L::uuid, p_product => 'platform', p_operation_keys => array['platform.users.view_basic'], p_is_permanent => true, p_reason => 'permanent by staff')$q$, t.staff2()));

-- Permanent by owner WITHOUT fresh step-up must reject; with it, succeed.
select t.step_up(false);
select t.expect_error('permanent_owner_without_step_up_reject', t.owner(),
  format($q$select public.central_delegation_create(p_grantee_id => %L::uuid, p_product => 'platform', p_operation_keys => array['platform.users.view_sensitive'], p_is_permanent => true, p_reason => 'permanent no stepup')$q$, t.staff()));
select t.step_up(true);
do $$ begin
  perform t.create_delegation(t.owner(), t.staff(), 'platform',
            array['platform.users.view_sensitive'],
            p_ends_at := null, p_is_permanent := true);
  perform t.pass('permanent_owner_with_step_up_allow');
end $$;
select t.step_up(false);

-- Forbidden operation: cannot be granted (RPC), cannot be inserted
-- directly (trigger), and authorize hard-denies even the owner.
select t.expect_error('forbidden_grant_attempt_reject', t.owner(),
  format($q$select public.central_delegation_create(p_grantee_id => %L::uuid, p_product => 'aqar', p_operation_keys => array['aqar.credentials.manage'], p_ends_at => now() + interval '7 days', p_reason => 'forbidden attempt')$q$, t.staff()));
select t.expect_authz('forbidden_deny_even_owner', t.owner(), 'aqar',
  'aqar.credentials.manage',
  jsonb_build_object('subject_user_id', t.cust()), 'deny', 'forbidden');
select t.expect_authz('forbidden_deny_staff', t.staff(), 'ihub',
  'ihub.credentials.view_unmasked',
  jsonb_build_object('subject_user_id', t.cust()), 'deny', 'forbidden');

-- Disabled (unproven) operation: W-08 bulk campaign.
select t.expect_error('disabled_op_grant_reject', t.owner(),
  format($q$select public.central_delegation_create(p_grantee_id => %L::uuid, p_product => 'whatsapp', p_operation_keys => array['whatsapp.send_bulk_campaign'], p_ends_at => now() + interval '7 days', p_reason => 'disabled attempt')$q$, t.staff()));
select t.expect_authz('disabled_op_deny_even_owner', t.owner(), 'whatsapp',
  'whatsapp.send_bulk_campaign',
  jsonb_build_object('subject_user_id', t.cust()), 'deny',
  'operation_disabled');

-- Suspended product (agent_hub, D-5): no grants, hard deny.
select t.expect_error('suspended_product_grant_reject', t.owner(),
  format($q$select public.central_delegation_create(p_grantee_id => %L::uuid, p_product => 'agent_hub', p_operation_keys => array['hub.gateway.impersonate'], p_ends_at => now() + interval '7 days', p_reason => 'hub attempt')$q$, t.staff()));

-- ── 7) Renew: may narrow/extend within policy, never widen ─────────────────
do $$
declare v_id uuid; v_new uuid;
begin
  v_id := t.create_delegation(t.owner(), t.staff(), 'platform',
            array['platform.tickets.update'],
            p_ends_at := now() + interval '2 days');
  perform set_config('test.del_renew', v_id::text, false);
  perform t.actor(t.owner());
  -- Widening: adding an operation the original grant does not hold must
  -- reject through the renew RPC (V2 §10.1.4: renew may only narrow).
  begin
    perform public.central_delegation_renew(
      v_id, now() + interval '3 days', 'widening renew',
      array['platform.tickets.update','platform.users.view_basic']);
    raise exception 'FAIL renew_no_widening: widening renew succeeded';
  exception when others then
    if sqlerrm like 'FAIL renew_no_widening%' then raise; end if;
    perform t.pass('renew_no_widening');
  end;
  -- Legit renewal inside the original duration succeeds and links back.
  perform t.actor(t.owner());
  perform public.central_delegation_renew(
    v_id, now() + interval '3 days', 'legit renew');
  select id into v_new from public.central_delegations
   where renewed_from_delegation_id = v_id
   order by created_at desc limit 1;
  if v_new is null then
    raise exception 'FAIL renew_creates_linked_delegation: no successor row';
  end if;
  perform t.pass('renew_creates_linked_delegation');
end $$;

-- ── 8) Approval flow + single-use execution token (V2 §5) ───────────────────
do $$
declare
  v_del uuid; v_req uuid; v jsonb; v_token text;
  v_payload jsonb := jsonb_build_object('template','hello','to','customer');
begin
  v_del := t.create_delegation(t.owner(), t.staff(), 'whatsapp',
             array['whatsapp.send_template']);
  perform set_config('test.del_approval', v_del::text, false);

  -- Create request as the grantee (approver defaults to owner).
  perform t.actor(t.staff());
  v := public.central_approval_request_create(
         v_del, 'whatsapp.send_template', v_payload, 'send hello template',
         t.cust());
  v_req := (v ->> 'request_id')::uuid;
  if v_req is null or v ->> 'status' <> 'pending' then
    raise exception 'FAIL approval_create: %', v;
  end if;
  perform t.pass('approval_create');
  perform set_config('test.req_main', v_req::text, false);

  -- Self-approval is forbidden even though requester holds the grant.
  perform t.actor(t.staff());
  begin
    perform public.central_approval_decide(v_req, 'approved', 'self ok');
    raise exception 'FAIL self_approval_deny: self-approval succeeded';
  exception when others then
    if sqlerrm like 'FAIL self_approval_deny%' then raise; end if;
    perform t.pass('self_approval_deny');
  end;

  -- Owner approves; token row is issued (plaintext not yet generated).
  perform t.actor(t.owner());
  v := public.central_approval_decide(v_req, 'approved', 'approved by owner');
  if v ->> 'status' <> 'approved' or v ->> 'execution_token_id' is null then
    raise exception 'FAIL approval_decide_approve: %', v;
  end if;
  perform t.pass('approval_decide_approve');

  -- Requester claims the token once; second claim rejects.
  perform t.actor(t.staff());
  v := public.central_execution_token_claim(v_req);
  v_token := v ->> 'execution_token';
  if v_token is null or length(v_token) < 32 then
    raise exception 'FAIL token_claim: no token returned: %', v;
  end if;
  perform t.pass('token_claim');
  perform set_config('test.token_main', v_token, false);
  begin
    perform public.central_execution_token_claim(v_req);
    raise exception 'FAIL token_claim_twice_deny: second claim succeeded';
  exception when others then
    if sqlerrm like 'FAIL token_claim_twice_deny%' then raise; end if;
    perform t.pass('token_claim_twice_deny');
  end;

  -- Plaintext is never stored: only its SHA-256 hash.
  if exists (select 1 from public.central_execution_tokens
              where request_id = v_req and token_hash = v_token) then
    raise exception 'FAIL token_plaintext_not_stored: plaintext in token_hash';
  end if;
  perform t.pass('token_plaintext_not_stored');

  -- Payload mismatch denies and does NOT consume the token.
  perform t.actor(t.staff());
  v := public.central_consume_execution_token(
         v_token, jsonb_build_object('template','tampered','to','customer'),
         jsonb_build_object('subject_user_id', t.cust()));
  if coalesce((v ->> 'allowed')::boolean, true)
     or v ->> 'reason_code' <> 'payload_hash_mismatch' then
    raise exception 'FAIL payload_mismatch_deny: %', v;
  end if;
  perform t.pass('payload_mismatch_deny');

  -- Correct payload consumes exactly once.
  v := public.central_consume_execution_token(
         v_token, v_payload,
         jsonb_build_object('subject_user_id', t.cust()));
  if not coalesce((v ->> 'allowed')::boolean, false) then
    raise exception 'FAIL token_consume_once: %', v;
  end if;
  perform t.pass('token_consume_once');

  -- Replay denies as token_reused.
  v := public.central_consume_execution_token(
         v_token, v_payload,
         jsonb_build_object('subject_user_id', t.cust()));
  if coalesce((v ->> 'allowed')::boolean, true)
     or v ->> 'reason_code' <> 'token_reused' then
    raise exception 'FAIL token_reuse_deny: %', v;
  end if;
  perform t.pass('token_reuse_deny');
end $$;

-- Expired approval: decide after TTL rejects (72h, D-7; harness moves clock).
do $$
declare v_del uuid; v_req uuid; v jsonb;
begin
  v_del := current_setting('test.del_approval')::uuid;
  perform t.actor(t.staff());
  v := public.central_approval_request_create(
         v_del, 'whatsapp.send_template',
         jsonb_build_object('template','late'), 'will expire', t.cust());
  v_req := (v ->> 'request_id')::uuid;
  update public.central_approval_requests
     set expires_at = now() - interval '1 minute' where id = v_req;
  perform t.actor(t.owner());
  begin
    perform public.central_approval_decide(v_req, 'approved', 'too late');
    raise exception 'FAIL expired_approval_deny: expired request approved';
  exception when others then
    if sqlerrm like 'FAIL expired_approval_deny%' then raise; end if;
    perform t.pass('expired_approval_deny');
  end;
end $$;

-- Consume after revoke: revoking the delegation kills the issued token.
do $$
declare v_del uuid; v_req uuid; v jsonb; v_token text;
  v_payload jsonb := jsonb_build_object('template','revoke-me');
begin
  v_del := t.create_delegation(t.owner(), t.staff(), 'whatsapp',
             array['whatsapp.send_template']);
  perform t.actor(t.staff());
  v := public.central_approval_request_create(
         v_del, 'whatsapp.send_template', v_payload, 'revoke flow', t.cust());
  v_req := (v ->> 'request_id')::uuid;
  perform t.actor(t.owner());
  perform public.central_approval_decide(v_req, 'approved', 'ok');
  perform t.actor(t.staff());
  v := public.central_execution_token_claim(v_req);
  v_token := v ->> 'execution_token';
  perform t.actor(t.owner());
  perform public.central_delegation_revoke(v_del, 'revoke before execute');
  perform t.actor(t.staff());
  v := public.central_consume_execution_token(
         v_token, v_payload,
         jsonb_build_object('subject_user_id', t.cust()));
  if coalesce((v ->> 'allowed')::boolean, true) then
    raise exception 'FAIL consume_after_revoke_deny: consumed after revoke: %', v;
  end if;
  perform t.pass('consume_after_revoke_deny');
end $$;

-- ── 9) Audit: append-only + redaction (D-12) ────────────────────────────────
select t.expect_error('audit_update_reject', t.owner(),
  $q$update public.central_audit_log set reason_code = 'tampered'
      where id = (select id from public.central_audit_log limit 1)$q$);
select t.expect_error('audit_delete_reject', t.owner(),
  $q$delete from public.central_audit_log
      where id = (select id from public.central_audit_log limit 1)$q$);

do $$
declare v_id uuid; v_ctx jsonb;
begin
  v_id := public.central_audit_write(
    'operation.executed', 'whatsapp', 'whatsapp.send_template',
    t.staff(), t.cust(), null, null, null, null, null, null, null,
    'allow', null, null, null,
    jsonb_build_object('token','SECRET-TOKEN-VALUE',
                       'api_key','SECRET-KEY-VALUE',
                       'nested', jsonb_build_object('password','SECRET-PW'),
                       'note','visible'),
    false, 'operational');
  select context into v_ctx from public.central_audit_log where id = v_id;
  if v_ctx::text like '%SECRET-%' then
    raise exception 'FAIL audit_redaction: secret value stored: %', v_ctx;
  end if;
  if v_ctx ->> 'token' <> '[redacted]'
     or v_ctx -> 'nested' ->> 'password' <> '[redacted]'
     or v_ctx ->> 'note' <> 'visible' then
    raise exception 'FAIL audit_redaction: unexpected context: %', v_ctx;
  end if;
  perform t.pass('audit_redaction');
end $$;

-- Every authorize decision above must have left an audit row.
do $$ begin
  if (select count(*) from public.central_audit_log) < 20 then
    raise exception 'FAIL audit_rows_present: only % audit rows',
      (select count(*) from public.central_audit_log);
  end if;
  perform t.pass('audit_rows_present');
end $$;

\echo ALL CENTRAL GOVERNANCE TESTS PASSED
