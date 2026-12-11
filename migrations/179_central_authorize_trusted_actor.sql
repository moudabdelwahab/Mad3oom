-- 179_central_authorize_trusted_actor.sql
-- Mad3oom Central Access & Governance — coordinator fix-up after 177/178.
-- 1) Trusted-actor mode: API-token Edge paths (send-whatsapp, mcp) have no
--    user JWT; the Edge helper resolves the token owner server-side and calls
--    central_authorize with the service-role key + context.actor_user_id.
--    Honoured ONLY when auth.role()='service_role'; a user JWT can never
--    spoof actor_user_id (auth.uid() wins, context actor ignored).
-- 2) Context alias: Edge helper sends scope_channel_id; 177 reads
--    subject_channel_id. Normalise in the wrapper.
-- 3) central_users_search for the Owner governance wizard (owner/governance
--    grant holders only, masked minimal fields).
-- 4) Renewal duration cap (V2 §10.1.4): renewed window may not exceed the
--    original delegation duration; longer = new grant decision.

begin;

create or replace function public.central_authorize(
  p_product text, p_action text, p_context jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_actor uuid := auth.uid();
begin
  if v_ctx ? 'scope_channel_id' and not (v_ctx ? 'subject_channel_id') then
    v_ctx := v_ctx || jsonb_build_object('subject_channel_id', v_ctx -> 'scope_channel_id');
  end if;
  if v_actor is null and coalesce(auth.role(), '') = 'service_role' then
    v_actor := public.central_uuid_or_null(v_ctx ->> 'actor_user_id');
  end if;
  v_ctx := v_ctx - 'actor_user_id' - 'actor_kind';
  return public.central_authorize_internal(v_actor, p_product, p_action, v_ctx, false, null);
end $$;
revoke all on function public.central_authorize(text,text,jsonb) from public, anon;
grant execute on function public.central_authorize(text,text,jsonb) to authenticated, service_role;

create or replace function public.central_users_search(p_q text)
returns jsonb
language plpgsql security definer set search_path to 'public' stable as $$
declare
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
begin
  perform public.central_read_guard();
  if v_q is null or length(v_q) < 2 then
    return jsonb_build_object('users', '[]'::jsonb);
  end if;
  return jsonb_build_object('users', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id, 'email', p.email, 'role', p.role,
             'full_name', p.full_name) order by p.email)
      from (select id, email, role, full_name from public.profiles
             where email ilike '%' || v_q || '%'
                or coalesce(full_name, '') ilike '%' || v_q || '%'
                or id::text = v_q
             order by email limit 20) p), '[]'::jsonb));
end $$;
revoke all on function public.central_users_search(text) from public, anon;
grant execute on function public.central_users_search(text) to authenticated;

-- Renewal duration cap: wrap by replacing the function with 177 body + cap.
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
  if not coalesce(p_is_permanent, false) and d.ends_at is not null
     and p_new_ends_at is not null
     and (p_new_ends_at - now()) > (d.ends_at - d.starts_at) then
    raise exception 'renewal duration cannot exceed the original delegation duration; create a new grant instead'
      using errcode = '42501';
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

commit;
