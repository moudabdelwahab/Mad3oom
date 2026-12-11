-- ============================================================================
-- 177_central_access_governance.down.sql — rollback for 177.
-- REFUSES to run once the system has been used: any non-draft delegation, any
-- approval request/token, or audit rows beyond seed-time noise. Governance
-- history is never destroyed by a rollback; in that case disable enforcement
-- (central_set_enforcement -> monitor) and keep the tables instead.
-- On a clean/unused install it drops central_* objects, deletes only the
-- catalog keys 177 inserted (enforced_on='central:authorize_product_access'
-- and no role_permission_rules reference), and restores the original
-- permission_catalog key regex when every remaining key satisfies it.
-- ============================================================================

begin;

do $$
declare
  v_delegations int; v_requests int; v_audit int;
begin
  if to_regclass('public.central_delegations') is null then
    raise notice '177 down: central tables absent, nothing to roll back';
    return;
  end if;
  select count(*) into v_delegations from public.central_delegations
   where status <> 'draft';
  select count(*) into v_requests from public.central_approval_requests;
  select count(*) into v_audit from public.central_audit_log;
  if v_delegations > 0 or v_requests > 0 then
    raise exception '177 down REFUSED: % non-draft delegations, % approval requests exist. '
      'Governance history must not be destroyed; set products to monitor instead.',
      v_delegations, v_requests using errcode = '42501';
  end if;
  if v_audit > 0 then
    raise exception '177 down REFUSED: % central audit rows exist (append-only, D-12). '
      'Archive/export them under owner decision before any rollback.', v_audit
      using errcode = '42501';
  end if;
end $$;

-- Unschedule cron jobs if present.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job
     where jobname in ('central-governance-sweep', 'central-audit-archive-sweep');
  end if;
exception when others then
  raise notice '177 down: cron unschedule skipped: %', sqlerrm;
end $$;

-- Drop functions (public RPCs + internal helpers).
drop function if exists public.central_my_access();
drop function if exists public.central_user_access(uuid);
drop function if exists public.central_audit_list(text,text,uuid,text,int,int);
drop function if exists public.central_approval_queue(int);
drop function if exists public.central_delegations_list(text,text,uuid,int,int);
drop function if exists public.central_catalog();
drop function if exists public.central_governance_overview();
drop function if exists public.central_read_guard();
drop function if exists public.central_approval_policy_set(text,text,text,boolean,int,uuid,text);
drop function if exists public.central_set_enforcement(text,text,text);
drop function if exists public.central_audit_archive_sweep(int);
drop function if exists public.central_sweep();
drop function if exists public.central_sweep_guard();
drop function if exists public.central_execution_report(uuid,boolean,text);
drop function if exists public.central_consume_execution_token(text,jsonb,jsonb);
drop function if exists public.central_execution_token_claim(uuid);
drop function if exists public.central_approval_request_cancel(uuid,text);
drop function if exists public.central_approval_decide(uuid,text,text);
drop function if exists public.central_approval_request_create(uuid,text,jsonb,text,uuid,uuid,text,uuid,text,text,text);
drop function if exists public.central_delegation_renew(uuid,timestamptz,text,text[],boolean);
drop function if exists public.central_grant_revoke(uuid,text,text);
drop function if exists public.central_delegation_revoke(uuid,text);
drop function if exists public.central_delegation_resume(uuid,text);
drop function if exists public.central_delegation_suspend(uuid,text);
drop function if exists public.central_delegation_guard(uuid);
drop function if exists public.central_delegation_create(uuid,text,text[],timestamptz,timestamptz,boolean,uuid,text,uuid,text,text,text,text,uuid,uuid,boolean,smallint,text,uuid,text);
drop function if exists public.central_uuid_or_null(text);
drop function if exists public.authorize_product_access(text,text,jsonb);
drop function if exists public.central_authorize(text,text,jsonb);
drop function if exists public.central_authorize_internal(uuid,text,text,jsonb,boolean,uuid);
drop function if exists public.central_can_govern(uuid);
drop function if exists public.central_has_governance_grant(uuid,text);
drop function if exists public.central_delegation_live(uuid);
drop function if exists public.central_policy_resolve(uuid);
drop function if exists public.central_notify(uuid,text,text,text,uuid);
drop function if exists public.central_retention_class(text,text,text);
drop function if exists public.central_audit_write(text,text,text,uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,boolean,text);
drop function if exists public.central_entitlement_check(uuid,uuid,uuid,uuid);
drop function if exists public.central_sie_entitled(uuid);
drop function if exists public.central_subject_company(uuid);
drop function if exists public.central_company_has_feature(uuid,text);
drop function if exists public.central_owned_feature_keys(uuid);
drop function if exists public.central_actor_tier(uuid);
drop function if exists public.central_owner_user_id();
drop function if exists public.central_is_owner_user(uuid);
drop function if exists public.central_delegation_scope(uuid);
drop function if exists public.central_scope_hash(jsonb);
drop function if exists public.central_build_scope(text,text[],uuid,text,uuid,text,text,text,timestamptz,timestamptz);
drop function if exists public.central_redact_jsonb(jsonb);
drop function if exists public.central_bound_payload_hash(text,text,uuid,uuid,text,uuid,text,text,jsonb);
drop function if exists public.central_payload_hash(jsonb);
drop function if exists public.central_sha256(text);
drop function if exists public.central_canonical_json(jsonb);
drop function if exists public.central_validate_grant();
drop function if exists public.central_immutable_guard();
drop function if exists public.central_touch_updated_at();

-- Drop tables (FK order; cascade only within central_*).
drop table if exists public.central_audit_archive;
drop table if exists public.central_audit_log;
drop table if exists public.central_revocations;
drop table if exists public.central_execution_tokens;
drop table if exists public.central_approvals;
drop table if exists public.central_approval_requests;
drop table if exists public.central_grants;
drop table if exists public.central_delegations;
drop table if exists public.central_approval_policies;
drop table if exists public.central_entitlement_bindings;
drop table if exists public.central_operations;
drop table if exists public.central_products;

-- Delete only catalog keys inserted by 177, and only when nothing references
-- them (role_permission_rules). The original 9 keys are untouched.
delete from public.permission_catalog c
 where c.enforced_on = 'central:authorize_product_access'
   and not exists (select 1 from public.role_permission_rules r where r.permission = c.key);

-- Restore the original (121) key regex if every remaining key satisfies it.
do $$
begin
  if exists (select 1 from public.permission_catalog
              where key !~ '^[a-z_]+\.[a-z_]+$') then
    raise notice '177 down: remaining catalog keys need the widened regex; keeping it';
    return;
  end if;
  alter table public.permission_catalog
    drop constraint if exists permission_catalog_key_format_177;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.permission_catalog'::regclass
                    and conname = 'permission_catalog_key_check') then
    alter table public.permission_catalog
      add constraint permission_catalog_key_check
      check (key ~ '^[a-z_]+\.[a-z_]+$');
  end if;
end $$;

commit;
