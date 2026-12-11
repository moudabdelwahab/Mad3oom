-- 180_central_governance_read_enrichment.sql
-- Mad3oom Central Access & Governance — read-shape enrichment for the Owner
-- governance pages (2026-12-11 delegation-create fix).
-- Additive only, signatures and guards unchanged:
--   central_catalog          operations now carry label_ar + is_destructive
--   central_delegations_list rows now carry grantee/delegator/approver email
--   central_approval_queue   rows now carry requester_email
--   central_audit_list       rows now carry actor_email
-- No data, plan_features, subscription or enforcement change.

begin;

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
                      'label_ar', o.label_ar, 'is_destructive', o.is_destructive,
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
        'grantee_email', (select p.email from public.profiles p where p.id = d.grantee_id),
        'delegator_email', (select p.email from public.profiles p where p.id = d.delegator_id),
        'approver_email', (select p.email from public.profiles p where p.id = d.approver_user_id),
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
        'requester_email', (select p.email from public.profiles p where p.id = r.requester_id),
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
    select jsonb_agg(row_data order by at desc) from (
      select a.at,
             to_jsonb(a) || jsonb_build_object(
               'actor_email', (select p.email from public.profiles p where p.id = a.actor_id)
             ) as row_data
        from public.central_audit_log a
       where (p_product is null or a.product_id = p_product)
         and (p_event_type is null or a.event_type = p_event_type)
         and (p_actor_id is null or a.actor_id = p_actor_id)
         and (p_decision is null or a.decision = p_decision)
       order by a.at desc
       limit greatest(1, least(coalesce(p_limit, 100), 500))
       offset greatest(0, coalesce(p_offset, 0))) s), '[]'::jsonb);
end $$;
revoke all on function public.central_audit_list(text,text,uuid,text,int,int) from public, anon;
grant execute on function public.central_audit_list(text,text,uuid,text,int,int) to authenticated;

commit;
