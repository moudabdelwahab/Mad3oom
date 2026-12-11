-- 178_central_phase3_hooks.down.sql — rollback for 178 (coordinator only).
-- Restores the exact live bodies read 2026-12-11, drops Phase-3 triggers/
-- helpers, returns flipped products to monitor. Audit rows already written
-- to central_audit_log are NOT deleted (append-only, D-12).
begin;
update public.central_products set enforcement_mode = 'monitor', updated_at = now()
 where product_id in ('hr','store','ihub','mcp','sie','mailbox','emp','aqar');
drop trigger if exists trg_central_guard_store_subscription on public.whatsapp_subscriptions;
drop trigger if exists trg_central_guard_store_request on public.company_account_requests;
drop trigger if exists trg_central_guard_hr_override on public.company_feature_overrides;
drop trigger if exists trg_central_guard_ihub_connection on public.ihub_connections;
drop trigger if exists trg_central_guard_sie_access on public.customer_sie_access;
drop trigger if exists trg_central_guard_emp_role on emp_ops.employees;
drop function if exists public.central_guard_store_subscription();
drop function if exists public.central_guard_store_request();
drop function if exists public.central_guard_hr_override();
drop function if exists public.central_guard_ihub_connection();
drop function if exists public.central_guard_sie_access();
drop function if exists public.central_guard_emp_role();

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
  v_result := public.admin_review_company_account_request(p_request, p_decision, v_reason);
  perform public.log_privileged('store.request_decided', null,
    jsonb_build_object('request_id', p_request, 'company_name', v_req.company_name),
    jsonb_build_object('request_id', p_request, 'decision', p_decision,
                       'company_id', v_result->>'company_id', 'reason', left(v_reason, 300)));
  return v_result || jsonb_build_object('decision', p_decision);
end $function$;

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
  r := public._ihub_my_connection(p_connection, v_company);
  if r.min_view_role = p_role then
    return jsonb_build_object('changed', false, 'connection', public._ihub_connection_json(r));
  end if;
  update public.ihub_connections set min_view_role = p_role where id = r.id returning * into r;
  perform public._ihub_audit(v_company, r.id, 'user', 'connection.view_role',
                                    jsonb_build_object('role', p_role));
  return jsonb_build_object('changed', true, 'connection', public._ihub_connection_json(r));
end $function$;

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
  delete from public.sie_admin_grants where user_id = p_user_id;
  get diagnostics v_deleted = row_count;
  if v_deleted > 0 then
    insert into public.sie_authority_audit (actor_id, action, target_user_id)
    values (auth.uid(), 'revoke', p_user_id);
  end if;
  return v_deleted > 0;
end;
$function$;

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
  v_old := v_row.role;
  update emp_ops.employees set role = p_role where id = p_employee_id returning * into v_row;
  perform emp_ops.audit(v_actor, 'employee.role_change', 'employee', v_row.id::text, v_row.full_name,
                        jsonb_build_object('from', v_old, 'to', p_role));
  return jsonb_build_object('id', v_row.id, 'role', v_row.role, 'message', 'تم تغيير الدور بنجاح.');
end $function$;
drop function if exists public.central_store_authorize(text,uuid,uuid,uuid);
drop function if exists public.central_require(text,text,jsonb);
commit;
