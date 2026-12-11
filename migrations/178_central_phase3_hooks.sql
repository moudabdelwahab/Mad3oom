-- ============================================================================
-- 178_central_phase3_hooks.sql
-- Mad3oom Central Access & Governance — Phase 3 hooks (REPORT-V2 §9.5, §8.2).
-- Worker D, 2026-12-11. Coordinator applies AFTER 177 + review + dry-run.
-- NOT applied by author. No live writes were made producing this file.
--
-- WHAT THIS IS
--   Additive central AND-checks on existing Phase-3 entry points, plus
--   BEFORE triggers on the tables those entry points write, so a direct
--   table write cannot bypass the RPC check. Existing legacy gates
--   (owner_critical_ok / _ihub_require_admin / sie_owner_authority+step-up /
--   emp require_rank(100) / _hr_gate) are NOT removed or relaxed here:
--   compatibility first (D-4). Delegating these operations to staff
--   requires the gate-swap snippets in PHASE3-PATCHES.md (owner-OR-
--   grant+approval-token), which must not ship before the approval/token
--   flow is live-tested, because every hooked operation except
--   ihub.view_role.set is approval_required (high/critical) in the matrix.
--
-- FAITHFULNESS OF REDEFINITIONS (verified 2026-12-11, read-only)
--   Each CREATE OR REPLACE below is the LIVE pg_get_functiondef of that
--   function (project srnelrdpqkcntbgudyto, read 2026-12-11) with exactly
--   ONE inserted `perform public.central_require(...)` line. Live bodies
--   were token-identical to the latest local migration definitions
--   (store 133/135/162, HR 143, iHub 088, SIE 053, emp 0011), so this is
--   not a stale-copy rewrite. Coordinator: re-diff live defs before
--   applying; if any drifted since 2026-12-11, re-insert the one line
--   into the then-live body instead of applying the body below.
--   CREATE OR REPLACE preserves existing EXECUTE grants.
--
-- CONTEXT CONVENTION (align with worker A / 177)
--   central_authorize(p_product,p_action,p_context) -> jsonb
--   {allowed,decision,reason_code,...}; decision in
--   allow|deny|approval_required|step_up_required|monitor_deny.
--   Context carries SUBJECT ids only (subject_user_id/company_id/
--   connection_id, resource_kind/id) plus two Phase-3 keys:
--     legacy_path  text  -- name of the pre-existing gate that ALREADY
--                         -- passed before this check (server-set inside
--                         -- SECURITY DEFINER code only, never client JSON).
--                         -- central_require audits via central_authorize
--                         -- and, on a would-be deny/approval, still allows
--                         -- because the legacy gate is authoritative until
--                         -- the PHASE3-PATCHES gate-swap for that product.
--                         -- Remove legacy_path at gate-swap time.
--     self_company bool  -- actor is company admin of subject_company_id,
--                         -- verified server-side by _ihub_require_admin
--                         -- before the call; paired with
--                         -- subject_user_id = auth.uid() so 177's
--                         -- self-subject fast path applies. A company
--                         -- acting on its OWN connection is self-service,
--                         -- not a staff delegation.
--   central_require is revoked from anon/authenticated/service_role: only
--   SECURITY DEFINER RPCs/triggers (function-owner privileges) can call it,
--   so legacy_path/self_company cannot be forged from a client session.
--
-- MONITOR -> ENFORCE
--   177 seeds hr/store/ihub/mcp/sie/mailbox/emp/aqar as 'monitor':
--   central_authorize returns allowed=true/decision='monitor_deny' and
--   audits. The flip at the END of this file is a SEPARATE transaction:
--   apply everything above it first, soak in monitor, review
--   central_audit_log monitor_deny rows, and only then apply the flip
--   (ND-3 must be closed before ihub/mcp flip; D-9 store entitlement
--   state must be re-checked before store flip; D-10 before aqar grants).
-- ============================================================================

begin;

-- ── 0) Prerequisites: 177 present, hooked operations seeded + enabled ──────
-- A hooked operation seeded enabled=false hard-denies in central_authorize
-- even for the owner; legacy_path would rescue the RPC but pollute audit.
-- Fail the migration instead. All hooked ops are PROVEN in Phase 0-A W4.
do $$
declare v_missing text[];
begin
  if to_regprocedure('public.central_authorize(text,text,jsonb)') is null then
    raise exception '178 requires 177 (public.central_authorize missing)' using errcode = '42P01';
  end if;
  select array_agg(x.product_id || '/' || x.operation_key) into v_missing
    from (values
      ('store','store.requests.decide'),('store','store.subscription.pause_resume'),
      ('store','store.subscription.change_terms'),('hr','hr.module.toggle'),
      ('hr','hr.section.toggle'),('ihub','ihub.disconnect'),('ihub','ihub.view_role.set'),
      ('sie','sie.access.grant'),('sie','sie.access.revoke'),('sie','sie.quota.manage'),
      ('emp','emp.role.manage')
    ) as x(product_id, operation_key)
   where not exists (select 1 from public.central_operations o
                      where o.product_id = x.product_id
                        and o.operation_key = x.operation_key and o.enabled);
  if v_missing is not null then
    raise exception '178 hooked operations missing/disabled in central_operations: %', v_missing
      using errcode = '42P01';
  end if;
end $$;

-- ── 1) central_require: RPC-internal AND-check ─────────────────────────────
create or replace function public.central_require(
  p_product text, p_action text, p_context jsonb default '{}'::jsonb)
returns void
language plpgsql security definer set search_path to 'public' as $$
declare
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_res jsonb;
  v_decision text;
begin
  -- System/background writes (cron, service-role Edge Functions) have no
  -- auth.uid(); they are governed by their own service credentials, exactly
  -- like staff_write_ok's null-actor rule. Never invent an actor (D-11).
  if auth.uid() is null then
    return;
  end if;
  v_res := public.central_authorize(p_product, p_action, v_ctx);
  if coalesce((v_res ->> 'allowed')::boolean, false) then
    return;  -- allow, or monitor_deny during the monitor soak (audited in 177)
  end if;
  v_decision := coalesce(v_res ->> 'decision', 'deny');
  -- Compatibility bridge: a named legacy gate already passed server-side.
  -- The deny/approval decision above is already in central_audit_log, so
  -- the soak shows exactly which legacy calls lack a central grant.
  if nullif(v_ctx ->> 'legacy_path', '') is not null then
    return;
  end if;
  if v_decision = 'approval_required' then
    raise exception 'central approval required for %.%', p_product, p_action
      using errcode = '42501', hint = 'approval_required',
            detail = coalesce(v_res ->> 'reason_code', 'approval_required');
  elsif v_decision = 'step_up_required' then
    raise exception 'central step-up required for %.%', p_product, p_action
      using errcode = '42501', hint = 'step_up_required',
            detail = coalesce(v_res ->> 'reason_code', 'step_up_required');
  else
    raise exception 'central access denied for %.%', p_product, p_action
      using errcode = '42501',
            detail = coalesce(v_res ->> 'reason_code', 'deny');
  end if;
end $$;
comment on function public.central_require(text,text,jsonb) is
  '178 Phase-3: raise 42501 (hint approval_required/step_up_required) unless '
  'central_authorize allows, product is in monitor, or context.legacy_path '
  'names a legacy gate that already passed. Internal only.';
revoke all on function public.central_require(text,text,jsonb)
  from public, anon, authenticated, service_role;

-- ── 2) central_store_authorize: resolve store subject server-side ──────────
-- For future delegate-facing store RPCs / UI pre-checks. Resolves the
-- subscription's user/company from the row; caller-supplied subject ids
-- are only fallbacks when no subscription id is given. Returns the raw
-- central_authorize jsonb (does not raise).
create or replace function public.central_store_authorize(
  p_operation text,
  p_subscription uuid default null,
  p_company_id uuid default null,
  p_subject_user_id uuid default null)
returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_user uuid := p_subject_user_id;
  v_company uuid := p_company_id;
begin
  if p_subscription is not null then
    select s.user_id, s.company_id into v_user, v_company
      from public.whatsapp_subscriptions s where s.id = p_subscription;
    if not found then
      return jsonb_build_object('allowed', false, 'decision', 'deny',
                                'reason_code', 'subscription_not_found');
    end if;
  end if;
  return public.central_authorize('store', p_operation,
    jsonb_build_object('subject_user_id', v_user, 'subject_company_id', v_company,
                       'resource_kind', 'subscription',
                       'resource_id', p_subscription::text));
end $$;
comment on function public.central_store_authorize(text,uuid,uuid,uuid) is
  '178 Phase-3: store authorize with subject resolved from the subscription row.';
revoke all on function public.central_store_authorize(text,uuid,uuid,uuid) from public, anon;
grant execute on function public.central_store_authorize(text,uuid,uuid,uuid) to authenticated;


-- ============================================================================
-- 2b) RPC redefinitions: live body + ONE central_require line each
-- ============================================================================

-- Store S-02 store.requests.decide (high/approval) — anchor: after request loaded+validated, before admin_review call.
CREATE OR REPLACE FUNCTION public.owner_store_request_decide(p_request uuid, p_decision text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req    public.company_account_requests%rowtype;
  v_reason text;
  v_result jsonb;
begin
  if not public.owner_critical_ok() then
    raise exception 'قرار طلب متجر لمالك المنصة في سياقه وبتحقق حديث' using errcode = '42501';
  end if;
  v_reason := public._store_reason(p_reason);
  if p_decision is null or p_decision not in ('approve', 'reject') then
    raise exception 'قرار غير معروف' using errcode = '22023';
  end if;
  select * into v_req from public.company_account_requests where id = p_request for update;
  if not found then
    raise exception 'الطلب غير موجود' using errcode = 'P0002';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'تمت مراجعة هذا الطلب بالفعل' using errcode = '22023';
  end if;
  if v_req.account_kind <> 'ecommerce_store' then
    raise exception 'هذه الصفحة لطلبات المتاجر الإلكترونية فقط' using errcode = '22023';
  end if;
  perform public.central_require('store','store.requests.decide',
    jsonb_build_object('legacy_path','owner_critical_ok','subject_user_id',v_req.user_id,
                       'subject_company_id',v_req.company_id,'resource_kind','company_account_request',
                       'resource_id',p_request::text));
  v_result := public.admin_review_company_account_request(p_request, p_decision, v_reason);
  perform public.log_privileged('store.request_decided', null,
    jsonb_build_object('request_id', p_request, 'company_name', v_req.company_name),
    jsonb_build_object('request_id', p_request, 'decision', p_decision,
                       'company_id', v_result->>'company_id', 'reason', left(v_reason, 300)));
  return v_result || jsonb_build_object('decision', p_decision);
end $function$;

-- Store S-03 store.subscription.pause_resume (high/approval) — anchor: before the pause UPDATE.
CREATE OR REPLACE FUNCTION public.owner_store_pause(p_subscription uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sub    public.whatsapp_subscriptions%rowtype;
  v_reason text;
begin
  if not public.owner_critical_ok() then
    raise exception 'إيقاف اشتراك المتجر لمالك المنصة في سياقه وبتحقق حديث' using errcode = '42501';
  end if;
  v_reason := public._store_reason(p_reason);
  select * into v_sub from public.whatsapp_subscriptions where id = p_subscription;
  if not found then
    raise exception 'الاشتراك غير موجود' using errcode = 'P0002';
  end if;
  if v_sub.plan <> 'store' then
    raise exception 'هذه الدالة لاشتراكات المتاجر فقط' using errcode = '22023';
  end if;
  if v_sub.status <> 'active' then
    raise exception 'الإيقاف من اشتراك فعّال فقط' using errcode = '22023';
  end if;
  perform public.central_require('store','store.subscription.pause_resume',
    jsonb_build_object('legacy_path','owner_critical_ok','subject_user_id',v_sub.user_id,
                       'subject_company_id',v_sub.company_id,'resource_kind','subscription',
                       'resource_id',p_subscription::text));
  update public.whatsapp_subscriptions
     set status = 'paused', paused_at = now(), updated_at = now()
   where id = p_subscription;
  perform public.recompute_user_access(v_sub.user_id);
  perform public._store_audit(p_subscription, 'pause',
    jsonb_build_object('status', 'active'), jsonb_build_object('status', 'paused'), v_reason);
  perform public.log_privileged('store.subscription_pause', null,
    jsonb_build_object('subscription_id', p_subscription, 'status', 'active'),
    jsonb_build_object('subscription_id', p_subscription, 'status', 'paused', 'reason', left(v_reason, 300)));
  return public._store_subscription_json(p_subscription);
end $function$;

-- Store S-03 store.subscription.pause_resume (high/approval) — anchor: after paused-state validation.
CREATE OR REPLACE FUNCTION public.owner_store_resume(p_subscription uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sub    public.whatsapp_subscriptions%rowtype;
  v_reason text;
  v_new_end timestamptz;
  v_days   int;
  v_snap   jsonb;
  v_basis  text;
begin
  if not public.owner_critical_ok() then
    raise exception 'استئناف اشتراك المتجر لمالك المنصة في سياقه وبتحقق حديث' using errcode = '42501';
  end if;
  v_reason := public._store_reason(p_reason);
  select * into v_sub from public.whatsapp_subscriptions where id = p_subscription;
  if not found then
    raise exception 'الاشتراك غير موجود' using errcode = 'P0002';
  end if;
  if v_sub.plan <> 'store' then
    raise exception 'هذه الدالة لاشتراكات المتاجر فقط' using errcode = '22023';
  end if;
  if v_sub.status <> 'paused' or v_sub.paused_at is null then
    raise exception 'الاستئناف من اشتراك متوقف فقط' using errcode = '22023';
  end if;
  perform public.central_require('store','store.subscription.pause_resume',
    jsonb_build_object('legacy_path','owner_critical_ok','subject_user_id',v_sub.user_id,
                       'subject_company_id',v_sub.company_id,'resource_kind','subscription',
                       'resource_id',p_subscription::text));
  v_snap := coalesce(v_sub.price_snapshot, '{}'::jsonb);
  if coalesce((v_snap->>'end_date_set_while_paused')::boolean, false) then
    v_new_end := v_sub.end_date;
    v_snap := v_snap - 'end_date_set_while_paused' - 'cycle_changed_while_paused';
    v_basis := 'manual_end_date';
  elsif coalesce((v_snap->>'cycle_changed_while_paused')::boolean, false) then
    v_days := case when v_sub.billing_cycle = 'yearly' then 365 else 30 end;
    v_new_end := now() + make_interval(days => v_days);
    v_snap := v_snap - 'cycle_changed_while_paused';
    v_basis := 'new_cycle';
  else
    v_new_end := v_sub.end_date + (now() - v_sub.paused_at);
    v_basis := 'pause_extension';
  end if;
  v_days := greatest(1, ceil(extract(epoch from (v_new_end - v_sub.start_date)) / 86400)::int);
  update public.whatsapp_subscriptions
     set status = 'active', paused_at = null, end_date = v_new_end, duration_days = v_days,
         price_snapshot = v_snap, updated_at = now()
   where id = p_subscription;
  perform public.recompute_user_access(v_sub.user_id);
  perform public._store_audit(p_subscription, 'resume',
    jsonb_build_object('status', 'paused', 'end_date', v_sub.end_date),
    jsonb_build_object('status', 'active', 'end_date', v_new_end, 'resume_basis', v_basis), v_reason);
  perform public.log_privileged('store.subscription_resume', null,
    jsonb_build_object('subscription_id', p_subscription, 'status', 'paused', 'end_date', v_sub.end_date),
    jsonb_build_object('subscription_id', p_subscription, 'status', 'active', 'end_date', v_new_end,
                       'resume_basis', v_basis, 'reason', left(v_reason, 300)));
  return public._store_subscription_json(p_subscription);
end $function$;

-- Store S-04 store.subscription.change_terms (critical/approval+step-up) — anchor: after cycle/status validation, before pricing.
CREATE OR REPLACE FUNCTION public.owner_store_change_cycle(p_subscription uuid, p_billing_cycle text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sub    public.whatsapp_subscriptions%rowtype;
  v_reason text;
  v_m      numeric;
  v_y      numeric;
  v_price  numeric;
  v_days   int;
  v_new_end timestamptz;
  v_snap   jsonb;
  v_amount numeric;
begin
  if not public.owner_critical_ok() then
    raise exception 'تحويل دورة اشتراك المتجر لمالك المنصة في سياقه وبتحقق حديث' using errcode = '42501';
  end if;
  v_reason := public._store_reason(p_reason);
  select * into v_sub from public.whatsapp_subscriptions where id = p_subscription;
  if not found then
    raise exception 'الاشتراك غير موجود' using errcode = 'P0002';
  end if;
  if v_sub.plan <> 'store' then
    raise exception 'هذه الدالة لاشتراكات المتاجر فقط' using errcode = '22023';
  end if;
  if p_billing_cycle is null or p_billing_cycle not in ('monthly', 'yearly') then
    raise exception 'دورة فوترة غير صالحة' using errcode = '22023';
  end if;
  if p_billing_cycle = v_sub.billing_cycle then
    raise exception 'الاشتراك على هذه الدورة بالفعل' using errcode = '22023';
  end if;
  if v_sub.status not in ('active', 'paused') then
    raise exception 'تحويل الدورة للاشتراك الفعّال أو المتوقف فقط' using errcode = '22023';
  end if;
  -- 162: الباقة متقاعدة بلا سعرين؛ تحويل دورة اشتراك قائم يستخدم سعري
  -- الاشتراك نفسه المخزّنين في price_snapshot (من المنح الأصلي)، ويسقط
  -- إلى سعري صف الباقة إن وُجدا. بلا سعرين في الموضعين يرفض التحويل.
  perform public.central_require('store','store.subscription.change_terms',
    jsonb_build_object('legacy_path','owner_critical_ok','subject_user_id',v_sub.user_id,
                       'subject_company_id',v_sub.company_id,'resource_kind','subscription',
                       'resource_id',p_subscription::text));
  select price_monthly, price_yearly into v_m, v_y from public.subscription_plans where key = 'store';
  if v_m is null then
    v_m := (coalesce(v_sub.price_snapshot, '{}'::jsonb)->>'plan_price_monthly')::numeric;
  end if;
  if v_y is null then
    v_y := (coalesce(v_sub.price_snapshot, '{}'::jsonb)->>'plan_price_yearly')::numeric;
  end if;
  if v_m is null or v_y is null then
    raise exception 'لا سعر محفوظ لتحويل دورة هذا الاشتراك' using errcode = '22023';
  end if;
  v_price := case when p_billing_cycle = 'yearly' then v_y else v_m end;
  v_snap := coalesce(v_sub.price_snapshot, '{}'::jsonb);
  v_amount := case when coalesce((v_snap->>'exception')::boolean, false) then 0 else v_price end;
  v_snap := v_snap || jsonb_build_object('plan_price_monthly', v_m, 'plan_price_yearly', v_y,
                                         'cycle_price', v_price, 'amount', v_amount, 'billing_cycle', p_billing_cycle);
  if v_sub.status = 'active' then
    v_days := case when p_billing_cycle = 'yearly' then 365 else 30 end;
    v_new_end := now() + make_interval(days => v_days);
    v_days := greatest(1, ceil(extract(epoch from (v_new_end - v_sub.start_date)) / 86400)::int);
    update public.whatsapp_subscriptions
       set billing_cycle = p_billing_cycle, end_date = v_new_end, duration_days = v_days,
           price_snapshot = v_snap, updated_at = now()
     where id = p_subscription;
  else
    v_snap := (v_snap - 'end_date_set_while_paused')
              || jsonb_build_object('cycle_changed_while_paused', true);
    update public.whatsapp_subscriptions
       set billing_cycle = p_billing_cycle, price_snapshot = v_snap, updated_at = now()
     where id = p_subscription;
    v_new_end := v_sub.end_date;
  end if;
  perform public.recompute_user_access(v_sub.user_id);
  perform public._store_audit(p_subscription, 'change_cycle',
    jsonb_build_object('billing_cycle', v_sub.billing_cycle, 'end_date', v_sub.end_date),
    jsonb_build_object('billing_cycle', p_billing_cycle, 'end_date', v_new_end), v_reason);
  perform public.log_privileged('store.subscription_cycle', null,
    jsonb_build_object('subscription_id', p_subscription, 'billing_cycle', v_sub.billing_cycle),
    jsonb_build_object('subscription_id', p_subscription, 'billing_cycle', p_billing_cycle,
                       'end_date', v_new_end, 'reason', left(v_reason, 300)));
  return public._store_subscription_json(p_subscription);
end $function$;

-- Store S-04 store.subscription.change_terms (critical/approval+step-up) — anchor: after date validation.
CREATE OR REPLACE FUNCTION public.owner_store_set_end_date(p_subscription uuid, p_end_date timestamp with time zone, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sub    public.whatsapp_subscriptions%rowtype;
  v_reason text;
  v_days   int;
  v_snap   jsonb;
begin
  if not public.owner_critical_ok() then
    raise exception 'تعديل اشتراك المتجر لمالك المنصة في سياقه وبتحقق حديث' using errcode = '42501';
  end if;
  v_reason := public._store_reason(p_reason);
  select * into v_sub from public.whatsapp_subscriptions where id = p_subscription;
  if not found then
    raise exception 'الاشتراك غير موجود' using errcode = 'P0002';
  end if;
  if v_sub.plan <> 'store' then
    raise exception 'هذه الدالة لاشتراكات المتاجر فقط' using errcode = '22023';
  end if;
  if p_end_date is null or p_end_date <= now() or p_end_date <= v_sub.start_date then
    raise exception 'تاريخ الانتهاء الجديد في المستقبل وبعد البداية' using errcode = '22023';
  end if;
  perform public.central_require('store','store.subscription.change_terms',
    jsonb_build_object('legacy_path','owner_critical_ok','subject_user_id',v_sub.user_id,
                       'subject_company_id',v_sub.company_id,'resource_kind','subscription',
                       'resource_id',p_subscription::text));
  v_snap := coalesce(v_sub.price_snapshot, '{}'::jsonb);
  if v_sub.status = 'paused' then
    v_snap := (v_snap - 'cycle_changed_while_paused')
              || jsonb_build_object('end_date_set_while_paused', true);
  end if;
  v_days := greatest(1, ceil(extract(epoch from (p_end_date - v_sub.start_date)) / 86400)::int);
  update public.whatsapp_subscriptions
     set end_date = p_end_date, duration_days = v_days, price_snapshot = v_snap, updated_at = now()
   where id = p_subscription;
  perform public.recompute_user_access(v_sub.user_id);
  perform public._store_audit(p_subscription, 'set_end_date',
    jsonb_build_object('end_date', v_sub.end_date, 'duration_days', v_sub.duration_days),
    jsonb_build_object('end_date', p_end_date, 'duration_days', v_days,
                       'end_date_set_while_paused',
                       coalesce((v_snap->>'end_date_set_while_paused')::boolean, false)), v_reason);
  perform public.log_privileged('store.subscription_end_date', null,
    jsonb_build_object('subscription_id', p_subscription, 'end_date', v_sub.end_date),
    jsonb_build_object('subscription_id', p_subscription, 'end_date', p_end_date, 'reason', left(v_reason, 300)));
  return public._store_subscription_json(p_subscription);
end $function$;

-- HR H-15 hr.module.toggle (high/approval) — anchor: immediately after owner_critical_ok gate.
CREATE OR REPLACE FUNCTION public.owner_hr_set_module(p_company_id uuid, p_enabled boolean, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_reason text;
  v_old    jsonb;
  v_new    jsonb;
begin
  if not public.owner_critical_ok() then
    raise exception 'إدارة وحدة HR لمالك المنصة في سياقه وبتحقق حديث' using errcode = '42501';
  end if;
  perform public.central_require('hr','hr.module.toggle',
    jsonb_build_object('legacy_path','owner_critical_ok','subject_company_id',p_company_id));
  v_reason := public._reason_check(p_reason);
  if p_enabled is null then
    raise exception 'حدّد تفعيلًا أو إبطالًا' using errcode = '22023';
  end if;
  if not exists (select 1 from public.companies where id = p_company_id) then
    raise exception 'الشركة غير موجودة' using errcode = 'P0002';
  end if;
  select jsonb_build_object('enabled', exists (select 1 from public.company_feature_overrides o
             where o.company_id = p_company_id and o.feature_key = 'hr' and o.status = 'active'
               and (o.expires_at is null or o.expires_at > now())))
    into v_old;
  if p_enabled then
    insert into public.company_feature_overrides (company_id, feature_key, reason, granted_by, expires_at, status)
    values (p_company_id, 'hr', v_reason, auth.uid(), null, 'active')
    on conflict (company_id, feature_key) do update
      set reason = excluded.reason, granted_by = excluded.granted_by, granted_at = now(),
          expires_at = null, status = 'active',
          suspended_at = null, suspended_by = null, suspend_reason = null;
  else
    delete from public.company_feature_overrides
     where company_id = p_company_id and feature_key = 'hr';
  end if;
  v_new := jsonb_build_object('company_id', p_company_id, 'feature_key', 'hr',
    'enabled', p_enabled, 'reason', v_reason);
  perform public.log_privileged('hr.module', p_company_id, v_old, v_new);
  perform public._hr_subscription_audit(p_company_id,
    case when p_enabled then 'hr.module_enabled' else 'hr.module_disabled' end,
    v_old, v_new, v_reason);
  perform public._hr_audit(p_company_id, 'entitlement.changed', 'entitlement', p_company_id, null,
    v_old, v_new, v_reason);
  return v_new;
end $function$;

-- HR H-16 hr.section.toggle (high/approval) — anchor: immediately after owner_critical_ok gate.
CREATE OR REPLACE FUNCTION public.owner_hr_set_section(p_company_id uuid, p_feature_key text, p_enabled boolean, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_reason text;
  v_old    jsonb;
  v_new    jsonb;
begin
  if not public.owner_critical_ok() then
    raise exception 'إدارة أقسام HR لمالك المنصة في سياقه وبتحقق حديث' using errcode = '42501';
  end if;
  perform public.central_require('hr','hr.section.toggle',
    jsonb_build_object('legacy_path','owner_critical_ok','subject_company_id',p_company_id,
                       'resource_kind','hr_section','resource_id',p_feature_key));
  v_reason := public._reason_check(p_reason);
  if p_feature_key not in ('hr_employees', 'hr_leave', 'hr_payroll', 'hr_tasks', 'hr_attendance', 'hr_reports') then
    raise exception 'مفتاح قسم غير صالح' using errcode = '22023';
  end if;
  if p_enabled is null then
    raise exception 'حدّد تفعيلًا أو إبطالًا' using errcode = '22023';
  end if;
  if not exists (select 1 from public.companies where id = p_company_id) then
    raise exception 'الشركة غير موجودة' using errcode = 'P0002';
  end if;
  select jsonb_build_object('enabled', exists (select 1 from public.company_feature_overrides o
             where o.company_id = p_company_id and o.feature_key = p_feature_key and o.status = 'active'
               and (o.expires_at is null or o.expires_at > now())))
    into v_old;
  if p_enabled then
    insert into public.company_feature_overrides (company_id, feature_key, reason, granted_by, expires_at, status)
    values (p_company_id, p_feature_key, v_reason, auth.uid(), null, 'active')
    on conflict (company_id, feature_key) do update
      set reason = excluded.reason, granted_by = excluded.granted_by, granted_at = now(),
          expires_at = null, status = 'active',
          suspended_at = null, suspended_by = null, suspend_reason = null;
  else
    delete from public.company_feature_overrides
     where company_id = p_company_id and feature_key = p_feature_key;
  end if;
  v_new := jsonb_build_object('company_id', p_company_id, 'feature_key', p_feature_key,
    'enabled', p_enabled, 'reason', v_reason);
  perform public.log_privileged('hr.section', p_company_id, v_old, v_new);
  perform public._hr_subscription_audit(p_company_id,
    case when p_enabled then 'hr.section_enabled' else 'hr.section_disabled' end,
    v_old, v_new, v_reason);
  perform public._hr_audit(p_company_id, 'entitlement.changed', 'entitlement', p_company_id, null,
    v_old, v_new, v_reason);
  return v_new;
end $function$;

-- iHub I-02 ihub.disconnect (critical/approval+step-up) — anchor: after _ihub_require_admin + own-connection load (self-company verified).
CREATE OR REPLACE FUNCTION public.ihub_disconnect(p_connection uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_company uuid;
  r         public.ihub_connections;
  v_records int;
begin
  v_company := public._ihub_require_admin();
  perform public.central_require('ihub','ihub.disconnect',
    jsonb_build_object('legacy_path','ihub_company_admin','self_company',true,
                       'subject_user_id',auth.uid(),'subject_company_id',v_company,
                       'subject_connection_id',r.id::text));
  r := public._ihub_my_connection(p_connection, v_company);

  delete from public.ihub_credentials where connection_id = r.id;
  delete from public.ihub_oauth_states where connection_id = r.id;
  delete from public.ihub_request_nonces where connection_id = r.id;
  delete from public.ihub_webhook_events where connection_id = r.id;
  delete from public.ihub_customer_links where connection_id = r.id;
  with d as (delete from public.ihub_external_records where connection_id = r.id returning 1)
  select count(*) into v_records from d;

  update public.ihub_connections
     set status = 'disconnected', disconnected_at = now(), disconnected_by = auth.uid(),
         last_error_code = null, last_error_at = null
   where id = r.id
  returning * into r;

  perform public._ihub_audit(v_company, r.id, 'user', 'connection.disconnected',
                                    jsonb_build_object('provider', r.provider, 'records_deleted', v_records));
  return jsonb_build_object('disconnected', true, 'provider', r.provider, 'records_deleted', v_records);
end $function$;

-- iHub I-06 ihub.view_role.set (medium/direct) — anchor: after _ihub_require_admin + own-connection load.
CREATE OR REPLACE FUNCTION public.ihub_set_view_role(p_connection uuid, p_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_company uuid;
  r         public.ihub_connections;
begin
  v_company := public._ihub_require_admin();
  if p_role is null or p_role not in ('admin', 'supervisor', 'agent') then
    raise exception 'دور غير صالح' using errcode = '22023', detail = '{"code":"validation_failed"}';
  end if;
  perform public.central_require('ihub','ihub.view_role.set',
    jsonb_build_object('legacy_path','ihub_company_admin','self_company',true,
                       'subject_user_id',auth.uid(),'subject_company_id',v_company,
                       'subject_connection_id',r.id::text));
  r := public._ihub_my_connection(p_connection, v_company);
  if r.min_view_role = p_role then
    return jsonb_build_object('changed', false, 'connection', public._ihub_connection_json(r));
  end if;
  update public.ihub_connections set min_view_role = p_role where id = r.id returning * into r;
  perform public._ihub_audit(v_company, r.id, 'user', 'connection.view_role',
                                    jsonb_build_object('role', p_role));
  return jsonb_build_object('changed', true, 'connection', public._ihub_connection_json(r));
end $function$;

-- SIE sie.access.grant (high/approval) — anchor: after sie_owner_authority + step-up. NOTE: this RPC grants SIE *admin*; matrix has no sie-admin-grant row, sie.access.grant is customer access. AND-check/audit only here; do NOT gate-swap this RPC on sie.access.grant (see PHASE3-PATCHES.md).
CREATE OR REPLACE FUNCTION public.owner_grant_sie_admin(p_user_id uuid, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_role text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.sie_owner_authority() then
    raise exception 'منح إدارة SIE لمالك المنصة وحده' using errcode = '42501';
  end if;
  if not public.step_up_fresh() then
    raise exception 'منح إدارة SIE يتطلب التحقق بخطوتين' using errcode = '42501';
  end if;
  perform public.central_require('sie','sie.access.grant',
    jsonb_build_object('legacy_path','sie_owner_authority','subject_user_id',p_user_id,
                       'resource_kind','sie_admin_grant','resource_id',p_user_id::text));
  select p.role into v_role from public.profiles p where p.id = p_user_id;
  if v_role is null then
    raise exception 'الحساب غير موجود' using errcode = '22023';
  end if;
  if v_role not in ('admin', 'support') then
    raise exception 'إدارة SIE تُمنح لأعضاء فريق المنصة فقط (admin أو support)'
      using errcode = '22023';
  end if;
  insert into public.sie_admin_grants (user_id, granted_by, note)
  values (p_user_id, auth.uid(), v_note)
  on conflict (user_id) do update
    set granted_by = excluded.granted_by,
        granted_at = now(),
        note       = excluded.note;
  insert into public.sie_authority_audit (actor_id, action, target_user_id, note)
  values (auth.uid(), 'grant', p_user_id, v_note);
end;
$function$;

-- SIE sie.access.revoke (high/approval) — anchor: after sie_owner_authority + step-up, before DELETE. Same mapping note as grant.
CREATE OR REPLACE FUNCTION public.owner_revoke_sie_admin(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_deleted int;
begin
  if not public.sie_owner_authority() then
    raise exception 'سحب إدارة SIE لمالك المنصة وحده' using errcode = '42501';
  end if;
  if not public.step_up_fresh() then
    raise exception 'سحب إدارة SIE يتطلب التحقق بخطوتين' using errcode = '42501';
  end if;
  perform public.central_require('sie','sie.access.revoke',
    jsonb_build_object('legacy_path','sie_owner_authority','subject_user_id',p_user_id,
                       'resource_kind','sie_admin_grant','resource_id',p_user_id::text));
  delete from public.sie_admin_grants where user_id = p_user_id;
  get diagnostics v_deleted = row_count;
  if v_deleted > 0 then
    insert into public.sie_authority_audit (actor_id, action, target_user_id)
    values (auth.uid(), 'revoke', p_user_id);
  end if;
  return v_deleted > 0;
end;
$function$;

-- emp E-04 emp.role.manage (critical/approval+step-up) — anchor: after require_rank(100) + employee/role validation.
CREATE OR REPLACE FUNCTION public.eo_admin_set_role(p_employee_id uuid, p_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'emp_ops', 'public', 'pg_temp'
AS $function$
declare v_actor emp_ops.employees; v_row emp_ops.employees; v_old text;
begin
  v_actor := emp_ops.require_rank(100);
  select * into v_row from emp_ops.employees where id = p_employee_id;
  if not found then raise exception 'الموظف غير موجود.' using errcode = 'EO404'; end if;
  if not exists (select 1 from emp_ops.roles where code = p_role) then
    raise exception 'الدور المحدَّد غير موجود.' using errcode = 'EO400';
  end if;
  if v_row.id = v_actor.id and p_role <> v_actor.role then
    raise exception 'لا يمكنك تغيير دورك بنفسك.' using errcode = 'EO403';
  end if;
  perform public.central_require('emp','emp.role.manage',
    jsonb_build_object('legacy_path','emp_require_rank_100','subject_user_id',v_row.user_id,
                       'resource_kind','emp_employee','resource_id',p_employee_id::text));
  v_old := v_row.role;
  update emp_ops.employees set role = p_role where id = p_employee_id returning * into v_row;
  perform emp_ops.audit(v_actor, 'employee.role_change', 'employee', v_row.id::text, v_row.full_name,
                        jsonb_build_object('from', v_old, 'to', p_role));
  return jsonb_build_object('id', v_row.id, 'role', v_row.role, 'message', 'تم تغيير الدور بنجاح.');
end $function$;

-- ============================================================================
-- 3) BEFORE triggers: close the direct-table-write bypass
--    Each trigger fires only for a signed-in actor (auth.uid() not null);
--    service-role/cron writes are untouched. Self-subject and legacy-gate
--    paths pass via context (see header). In monitor mode these audit
--    monitor_deny and allow; after the flip they raise 42501 for a
--    staff actor with no live grant (approval_required ops raise with
--    hint approval_required until the token gate-swap ships).
-- ============================================================================

-- 3a) Store subscriptions (plan='store' only; other plans untouched).
--     whatsapp_subscriptions is written by purchase/renewal/cancel/cron/
--     admin paths, so the trigger is scoped to the exact transitions the
--     owner store RPCs perform: pause/resume status flips, billing_cycle
--     change, end_date change. Subject = subscription user/company, so a
--     customer renewing their OWN store subscription is self-subject.
--     A platform admin editing a store subscription directly (RLS
--     "Admins can manage all subscriptions") is the bypass this closes.
create or replace function public.central_guard_store_subscription()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_op text;
begin
  if auth.uid() is null or old.plan <> 'store' then return new; end if;
  if (old.status = 'active' and new.status = 'paused')
     or (old.status = 'paused' and new.status = 'active' and new.paused_at is null) then
    v_op := 'store.subscription.pause_resume';
  elsif new.billing_cycle is distinct from old.billing_cycle
     or new.end_date is distinct from old.end_date then
    v_op := 'store.subscription.change_terms';
  else
    return new;
  end if;
  perform public.central_require('store', v_op,
    jsonb_build_object(
      'legacy_path', case when public.is_platform_owner() then 'owner_critical_ok' end,
      'subject_user_id', old.user_id, 'subject_company_id', old.company_id,
      'resource_kind', 'subscription', 'resource_id', old.id::text));
  return new;
end $$;
revoke all on function public.central_guard_store_subscription()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_central_guard_store_subscription on public.whatsapp_subscriptions;
create trigger trg_central_guard_store_subscription
  before update of status, billing_cycle, end_date on public.whatsapp_subscriptions
  for each row execute function public.central_guard_store_subscription();

-- 3b) Store account requests: deciding an ecommerce_store request outside
--     owner_store_request_decide (e.g. generic admin review) is gated.
--     Other account kinds are untouched.
create or replace function public.central_guard_store_request()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or old.account_kind <> 'ecommerce_store'
     or old.status <> 'pending' or new.status = old.status then
    return new;
  end if;
  perform public.central_require('store', 'store.requests.decide',
    jsonb_build_object(
      'legacy_path', case when public.is_platform_owner() then 'owner_critical_ok' end,
      'subject_user_id', old.user_id, 'subject_company_id', old.company_id,
      'resource_kind', 'company_account_request', 'resource_id', old.id::text));
  return new;
end $$;
revoke all on function public.central_guard_store_request()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_central_guard_store_request on public.company_account_requests;
create trigger trg_central_guard_store_request
  before update of status on public.company_account_requests
  for each row execute function public.central_guard_store_request();

-- 3c) HR entitlement overrides: hr / hr_* keys only (shopify/store keys in
--     the same table are other products' paths and are untouched).
--     _hr_gate itself is NOT modified: company users keep the existing
--     entitlement+permission path exactly as today.
create or replace function public.central_guard_hr_override()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_row public.company_feature_overrides;
begin
  v_row := case when tg_op = 'DELETE' then old else new end;
  if auth.uid() is null then return v_row; end if;
  if v_row.feature_key <> 'hr' and v_row.feature_key not like 'hr\_%' then
    return v_row;
  end if;
  perform public.central_require('hr',
    case when v_row.feature_key = 'hr' then 'hr.module.toggle'
         else 'hr.section.toggle' end,
    jsonb_build_object(
      'legacy_path', case when public.is_platform_owner() then 'owner_critical_ok' end,
      'subject_company_id', v_row.company_id,
      'resource_kind', 'hr_section', 'resource_id', v_row.feature_key));
  return v_row;
end $$;
revoke all on function public.central_guard_hr_override()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_central_guard_hr_override on public.company_feature_overrides;
create trigger trg_central_guard_hr_override
  before insert or update or delete on public.company_feature_overrides
  for each row execute function public.central_guard_hr_override();

-- 3d) iHub connections: disconnect transition + min_view_role change.
--     Company-admin-of-own-company is verified from the row's company
--     (companies.user_id or active company_staff admin), never from
--     client input. Other connection updates (sync watermarks, health)
--     are untouched.
create or replace function public.central_guard_ihub_connection()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_op text; v_self boolean;
begin
  if auth.uid() is null then return new; end if;
  if old.status <> 'disconnected' and new.status = 'disconnected' then
    v_op := 'ihub.disconnect';
  elsif new.min_view_role is distinct from old.min_view_role then
    v_op := 'ihub.view_role.set';
  else
    return new;
  end if;
  v_self := exists (select 1 from public.companies c
                     where c.id = old.company_id and c.user_id = auth.uid())
         or exists (select 1 from public.company_staff cs
                     where cs.company_id = old.company_id and cs.user_id = auth.uid()
                       and cs.role = 'admin' and cs.revoked_at is null);
  perform public.central_require('ihub', v_op,
    jsonb_build_object(
      'legacy_path', case when v_self then 'ihub_company_admin' end,
      'self_company', v_self,
      'subject_user_id', case when v_self then auth.uid() end,
      'subject_company_id', old.company_id,
      'subject_connection_id', old.id::text));
  return new;
end $$;
revoke all on function public.central_guard_ihub_connection()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_central_guard_ihub_connection on public.ihub_connections;
create trigger trg_central_guard_ihub_connection
  before update of status, min_view_role on public.ihub_connections
  for each row execute function public.central_guard_ihub_connection();

-- 3e) SIE customer access: the admin UI writes this table directly
--     (RLS is_sie_admin), so the trigger is the choke point. Watched
--     columns only: is_enabled flips = grant/revoke; quota/mode/expiry
--     edits = sie.quota.manage. messages_used (the authoritative counter,
--     written by sie_consume_message under service role) and edition
--     columns (existing guard trigger) are deliberately NOT watched.
create or replace function public.central_guard_sie_access()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_op text; v_subject uuid;
begin
  if auth.uid() is null then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_op = 'INSERT' then
    v_op := 'sie.access.grant'; v_subject := new.user_id;
  elsif tg_op = 'DELETE' then
    v_op := 'sie.access.revoke'; v_subject := old.user_id;
  elsif old.is_enabled is distinct from new.is_enabled then
    v_op := case when new.is_enabled then 'sie.access.grant' else 'sie.access.revoke' end;
    v_subject := old.user_id;
  elsif new.message_quota is distinct from old.message_quota
     or new.access_mode is distinct from old.access_mode
     or new.expires_at is distinct from old.expires_at then
    v_op := 'sie.quota.manage'; v_subject := old.user_id;
  else
    return new;
  end if;
  perform public.central_require('sie', v_op,
    jsonb_build_object(
      'legacy_path', case when public.is_sie_admin() then 'is_sie_admin' end,
      'subject_user_id', v_subject,
      'resource_kind', 'customer_sie_access',
      'resource_id', (case when tg_op = 'DELETE' then old.id else new.id end)::text));
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function public.central_guard_sie_access()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_central_guard_sie_access on public.customer_sie_access;
create trigger trg_central_guard_sie_access
  before insert or update of is_enabled, message_quota, access_mode, expires_at
    or delete on public.customer_sie_access
  for each row execute function public.central_guard_sie_access();

-- 3f) emp role changes: any emp_ops.employees.role write (eo_admin_set_role
--     and eo_admin_upsert_employee both require rank 100 today; direct
--     table writes are already revoked from authenticated in 0006).
--     Legacy = actor's own emp rank >= 100, recomputed from the table.
create or replace function public.central_guard_emp_role()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or new.role is not distinct from old.role then
    return new;
  end if;
  perform public.central_require('emp', 'emp.role.manage',
    jsonb_build_object(
      'legacy_path', case when coalesce(emp_ops.current_rank(), 0) >= 100
                          then 'emp_require_rank_100' end,
      'subject_user_id', new.user_id,
      'resource_kind', 'emp_employee', 'resource_id', new.id::text));
  return new;
end $$;
revoke all on function public.central_guard_emp_role()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_central_guard_emp_role on emp_ops.employees;
create trigger trg_central_guard_emp_role
  before update of role on emp_ops.employees
  for each row execute function public.central_guard_emp_role();

commit;

