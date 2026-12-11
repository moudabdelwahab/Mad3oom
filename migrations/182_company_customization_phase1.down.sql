-- ============================================================================
-- 182_company_customization_phase1.down.sql — تراجع المرحلة 1.
-- يرفض التدمير بعد الاستعمال: أي إصدار/مسودة/إسناد/تجاوز/سجل تدقيق يوقف
-- التراجع (تاريخ الهوية والحوكمة لا يُدمَّر بتراجع؛ عطّل المنتج بدلًا من
-- ذلك). على تثبيت نظيف غير مستعمل: يستعيد central_authorize_internal
-- الأصلية من 177 حرفيًا أولًا (فكّ اعتماد فرع الشركة)، ثم يحذف RPCs
-- والجداول وبذرة الحوكمة (منتج/عمليات/سياسات/ربط/مفاتيح كتالوج غير
-- مرجعية). سجل central_audit_log لا يُمسّ أبدًا.
-- شغّل هذا قبل 181 down.
-- ============================================================================

begin;

do $$
declare
  v_versions int; v_drafts int; v_assignments int;
  v_overrides int; v_audit int; v_events int;
begin
  if to_regclass('public.company_customization_versions') is null then
    raise notice '182 down: جداول التخصيص غائبة، لا شيء للتراجع';
    return;
  end if;
  select count(*) into v_versions from public.company_customization_versions;
  select count(*) into v_drafts from public.company_customization_drafts;
  select count(*) into v_assignments from public.customization_role_assignments;
  select count(*) into v_overrides from public.customization_user_operation_overrides;
  select count(*) into v_audit from public.company_customization_audit;
  select count(*) into v_events from public.customization_role_events;
  if v_versions > 0 or v_drafts > 0 or v_assignments > 0
     or v_overrides > 0 or v_audit > 0 or v_events > 0 then
    raise exception '182 down REFUSED: النظام مستعمل (إصدارات %، مسودات %، '
      'إسنادات %، تجاوزات %، تدقيق %، أحداث أدوار %). تاريخ الهوية لا '
      'يُدمَّر بتراجع؛ عطّل منتج customization بدلًا من ذلك.',
      v_versions, v_drafts, v_assignments, v_overrides, v_audit, v_events
      using errcode = '42501';
  end if;
end $$;

-- 1) استعادة central_authorize_internal الأصلية (177) حرفيًا قبل أي حذف،
--    حتى لا تعتمد دالة الحوكمة على جداول/دوال ستُحذف.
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

-- 2) حذف RPCs العقد والإضافية.
drop function if exists public.customization_public_branding(text);
drop function if exists public.customization_platform_kill_switch(uuid, boolean, text);
drop function if exists public.customization_settings_update(uuid, boolean, boolean);
drop function if exists public.customization_audit_list(uuid, integer);
drop function if exists public.customization_roles_revoke(uuid, text);
drop function if exists public.customization_roles_assign(uuid, uuid, text, timestamptz);
drop function if exists public.customization_rollback_execute(uuid, text);
drop function if exists public.customization_rollback_decide(uuid, text, text);
drop function if exists public.customization_rollback_request(uuid, uuid, text);
drop function if exists public.customization_publish_complete(uuid, jsonb);
drop function if exists public.customization_publish(uuid, uuid, text, boolean);
drop function if exists public.customization_review_decide(uuid, text, text);
drop function if exists public.customization_review_submit(uuid);
drop function if exists public.customization_draft_delete(uuid);
drop function if exists public.customization_draft_save(uuid, jsonb, integer);
drop function if exists public.customization_get_state(uuid);

-- 3) حذف الجداول (السياسات والمحفزات تسقط معها).
drop table if exists public.customization_role_events cascade;
drop table if exists public.customization_user_operation_overrides cascade;
drop table if exists public.customization_role_operations cascade;
drop table if exists public.customization_role_assignments cascade;
drop table if exists public.company_customization_preview_tokens cascade;
drop table if exists public.company_customization_audit cascade;
drop table if exists public.company_customization_version_assets cascade;
drop table if exists public.company_customization_assets cascade;
drop table if exists public.company_customization_drafts cascade;
drop table if exists public.company_customization_approval_requests cascade;
drop table if exists public.company_customization_publish_steps cascade;
-- state قبل العمليات/الإصدارات: مفاتيحها المركّبة تشير إليها.
drop table if exists public.company_customization_state cascade;
drop table if exists public.company_customization_publish_operations cascade;
drop table if exists public.company_customization_rollback_operations cascade;
drop table if exists public.company_customization_versions cascade;

-- 4) حذف الدوال المساعدة والحرّاس.
drop function if exists public._customization_grant_guard();
drop function if exists public._customization_assignment_guard();
drop function if exists public._customization_append_only_guard();
drop function if exists public._customization_approval_self_guard();
drop function if exists public._customization_version_immutable();
drop function if exists public._customization_touch_updated_at();
drop function if exists public._customization_validate_content(uuid, jsonb, boolean);
drop function if exists public._customization_contrast_vs_white(text);
drop function if exists public._customization_expire_pending(uuid);
drop function if exists public._customization_audit(uuid,uuid,text,text,text,uuid,uuid,text,text,text,jsonb);
drop function if exists public._customization_lock_state(uuid);
drop function if exists public._customization_require(uuid, text, text, text);
drop function if exists public._customization_company_role_grant(uuid, uuid, uuid);
drop function if exists public._customization_my_operations(uuid, uuid);
drop function if exists public._customization_is_company_owner(uuid, uuid);
drop function if exists public._customization_is_member(uuid, uuid);

-- 5) حذف بذرة الحوكمة: ربط وسياسات وعمليات ومنتج، ثم مفاتيح كتالوج
--    التخصيص إن لم يعد أي شيء يشير إليها.
delete from public.central_entitlement_bindings b
 using public.central_operations o
 where b.operation_id = o.id and o.product_id = 'customization';
delete from public.central_approval_policies
 where product_id = 'customization';
delete from public.central_operations
 where product_id = 'customization';
delete from public.central_products
 where product_id = 'customization';
delete from public.permission_catalog pc
 where pc.key like 'customization.%'
   and pc.enforced_on = 'central:authorize_product_access'
   and not exists (select 1 from public.central_operations o
                    where o.permission_key = pc.key);

commit;
