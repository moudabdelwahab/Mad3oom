-- ============================================================================
-- تراجع 20261225180000_t2_dashboard_entitlement_exclusion — يعيد أجسام
-- 136 (get_my_company_dashboard) و119 (owner_store_integrations +
-- owner_entitlement_diagnostics) حرفيًا كما كانت قبل B1.
-- تحذير: يعيد تسريب عرض امتيازات واتساب/متجر لمشترك ultimate جديد في
-- لوحة الشركة. اضطراري فقط وبموافقة مالك مستقلة؛ لا يُطبَّق تلقائيًا.
-- ============================================================================

begin;

create or replace function public.get_my_company_dashboard()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_company_id uuid; v_company public.companies%rowtype;
  v_active_plans text[]; v_subs jsonb; v_features jsonb;
  v_viewer text;
  v_suspended boolean;
begin
  if auth.uid() is null then return null; end if;
  -- 095: الفريق فقط. company_staff_role() = admin | supervisor | agent | null.
  v_viewer := public.company_staff_role();
  if v_viewer is null then return null; end if;
  v_company_id := public.current_company_id();
  if v_company_id is null then return null; end if;
  select * into v_company from public.companies where id = v_company_id;

  select coalesce(array_agg(distinct s.plan), '{}'::text[]) into v_active_plans
    from public.whatsapp_subscriptions s
   where (s.company_id = v_company_id or s.user_id = v_company.user_id)
     and s.status = 'active' and s.start_date <= now() and s.end_date > now();

  select coalesce(jsonb_agg(jsonb_build_object(
      'feature_key', f.feature_key,
      'name_ar', coalesce(ff.name_ar, ff.name, f.feature_key),
      'description', coalesce(ff.description, ''),
      'limits', f.limits, 'granted_by', f.plan_keys
    ) order by f.feature_key), '[]'::jsonb) into v_features
    from (
      select pf.feature_key, jsonb_agg(distinct sp.key) as plan_keys, (array_agg(pf.limits))[1] as limits
        from public.subscription_plans sp
        join public.plan_features pf on pf.plan_id = sp.id and pf.enabled = true
       where sp.key = any(v_active_plans) group by pf.feature_key
    ) f
    left join public.feature_flags ff on ff.key = f.feature_key;

  -- 108: نفس تعريف company_has_feature (021: لا تعريفان للاستحقاق في النظام). مع company_suspension_enforced
  -- لا تعرض لوحة شركة موقوفة امتيازات ترفضها دوال الامتيازات نفسها.
  v_suspended := public._feature_on('company_suspension_enforced') and v_company.status = 'suspended';
  if v_suspended then
    v_features := '[]'::jsonb;
  end if;

  if v_viewer <> 'admin' then
    return jsonb_build_object(
      'viewer_role', v_viewer,
      'company', jsonb_build_object('id', v_company.id, 'name', v_company.company_name, 'is_owner', false),
      'registration', null,
      'subscriptions', '[]'::jsonb,
      'entitlements', (select coalesce(jsonb_agg(e - 'granted_by' - 'limits'), '[]'::jsonb)
                         from jsonb_array_elements(v_features) e),
      'access', jsonb_build_object('active_plans', '[]'::jsonb,
        'has_active_subscription', (array_length(v_active_plans, 1) is not null), 'suspended', v_suspended));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'plan', s.plan,
      'plan_name_ar', coalesce(sp.name_ar, sp.name, s.plan),
      'status', s.status, 'billing_cycle', s.billing_cycle,
      'start_date', s.start_date, 'end_date', s.end_date,
      'is_active', (s.status = 'active' and s.start_date <= now() and s.end_date > now()),
      'days_remaining', greatest(0, ceil(extract(epoch from (s.end_date - now())) / 86400))::int,
      'cancel_at_period_end', coalesce(s.cancel_at_period_end, false)
    ) order by s.end_date desc), '[]'::jsonb) into v_subs
    from public.whatsapp_subscriptions s
    left join public.subscription_plans sp on sp.key = s.plan
   where (s.company_id = v_company_id or s.user_id = v_company.user_id);

  return jsonb_build_object(
    'viewer_role', v_viewer,
    'company', jsonb_build_object(
      'id', v_company.id, 'name', v_company.company_name,
      'cr_number', v_company.commercial_registration_number,
      'cr_expiry', v_company.commercial_registration_expiry,
      'email', v_company.company_email, 'phone', v_company.company_phone,
      'address', v_company.address, 'city', v_company.city, 'country', v_company.country,
      'website', v_company.website, 'industry', v_company.industry, 'tax_id', v_company.tax_id,
      'created_at', v_company.created_at, 'is_owner', (v_company.user_id = auth.uid())),
    'registration', jsonb_build_object(
      'expiry_date', v_company.commercial_registration_expiry,
      'is_expired', (v_company.commercial_registration_expiry is not null
                      and v_company.commercial_registration_expiry < current_date),
      'days_to_expiry', case when v_company.commercial_registration_expiry is null then null
                             else (v_company.commercial_registration_expiry - current_date) end),
    'subscriptions', v_subs, 'entitlements', v_features,
    'access', jsonb_build_object('active_plans', to_jsonb(v_active_plans),
      'has_active_subscription', (array_length(v_active_plans, 1) is not null), 'suspended', v_suspended));
end;
$$;

revoke all on function public.get_my_company_dashboard() from public, anon;
grant execute on function public.get_my_company_dashboard() to authenticated;

create or replace function public.owner_store_integrations()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  perform public._owner_require();
  return jsonb_build_object(
    'provider', (select jsonb_build_object('enabled', p.enabled, 'release_stage', p.release_stage,
                                           'capabilities', p.capabilities)
                   from public.ihub_providers p where p.key = 'shopify'),
    'required_scopes', '["read_customers","read_orders","read_products"]'::jsonb,
    'connections', (select coalesce(jsonb_agg(jsonb_build_object(
        'connection_id', c.id, 'company_id', c.company_id, 'company_name', co.company_name,
        'company_status', co.status, 'status', c.status, 'shop', c.external_account_id, 'shop_name', c.account_label,
        'granted_scopes', to_jsonb(c.granted_scopes),
        'missing_scopes', (select coalesce(jsonb_agg(s), '[]'::jsonb) from unnest(array['read_customers', 'read_orders', 'read_products']) s
                            where c.status <> 'pending' and not (s = any (coalesce(c.granted_scopes, '{}')))),
        'has_credentials', exists (select 1 from public.ihub_credentials k where k.connection_id = c.id),
        'token_expires_at', (select k.token_expires_at from public.ihub_credentials k where k.connection_id = c.id),
        'last_success_at', c.last_success_at, 'last_error_code', c.last_error_code, 'last_error_at', c.last_error_at,
        'last_sync_at', c.last_sync_at, 'last_sync_status', c.last_sync_status, 'last_sync_error_code', c.last_sync_error_code,
        'events_7d', (select coalesce(jsonb_object_agg(e.status, e.n), '{}'::jsonb) from (
                        select e.status, count(*) n from public.ihub_webhook_events e
                         where e.connection_id = c.id and e.received_at > now() - interval '7 days' group by e.status) e),
        'sync_failures_7d', (select count(*) from public.ihub_sync_jobs j where j.connection_id = c.id
                               and j.status in ('failed', 'dead') and j.created_at > now() - interval '7 days'),
        'compliance_pending', (select count(*) from public.ihub_compliance_requests q
                                where q.connection_id = c.id and q.status = 'received'),
        'entitled', exists (select 1 from public.whatsapp_subscriptions s
                              join public.subscription_plans sp on sp.key = s.plan
                              join public.plan_features pf on pf.plan_id = sp.id and pf.enabled
                             where (s.company_id = c.company_id or s.user_id = co.user_id) and s.status = 'active'
                               and s.start_date <= now() and s.end_date > now() and pf.feature_key = 'shopify_integration')
                    or exists (select 1 from public.company_feature_overrides o where o.company_id = c.company_id
                                 and o.feature_key = 'shopify_integration' and (o.expires_at is null or o.expires_at > now())),
        'created_at', c.created_at) order by c.created_at desc), '[]'::jsonb)
        from public.ihub_connections c join public.companies co on co.id = c.company_id
       where c.provider = 'shopify' and c.status <> 'disconnected'),
    'compliance_unmatched_30d', (select count(*) from public.ihub_compliance_requests q
                                  where q.status = 'not_applicable' and q.received_at > now() - interval '30 days'));
end $$;

create or replace function public.owner_entitlement_diagnostics()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  perform public._owner_require();
  return jsonb_build_object(
    'store_plan', (select jsonb_build_object('key', sp.key, 'is_active', sp.is_active, 'price_monthly', sp.price_monthly,
                                             'price_yearly', sp.price_yearly, 'currency', sp.currency,
                                             'features', (select coalesce(jsonb_agg(pf.feature_key order by pf.feature_key), '[]'::jsonb)
                                                            from public.plan_features pf where pf.plan_id = sp.id and pf.enabled),
                                             'ticket_quota_defined', exists (select 1 from public.plan_ticket_quotas q where q.plan_key = sp.key))
                     from public.subscription_plans sp where sp.key = 'store'),
    'live_connection_without_entitlement', (select coalesce(jsonb_agg(jsonb_build_object('company_id', co.id, 'company_name', co.company_name,
                                                'connection_status', c.status)), '[]'::jsonb)
        from public.ihub_connections c join public.companies co on co.id = c.company_id
       where c.provider = 'shopify' and c.status in ('active', 'error')
         and not exists (select 1 from public.whatsapp_subscriptions s
                           join public.subscription_plans sp on sp.key = s.plan
                           join public.plan_features pf on pf.plan_id = sp.id and pf.enabled
                          where (s.company_id = co.id or s.user_id = co.user_id) and s.status = 'active'
                            and s.start_date <= now() and s.end_date > now() and pf.feature_key = 'shopify_integration')
         and not exists (select 1 from public.company_feature_overrides o where o.company_id = co.id
                           and o.feature_key = 'shopify_integration' and (o.expires_at is null or o.expires_at > now()))),
    'stores_without_subscription', (select count(*) from public.companies co where co.account_kind = 'ecommerce_store'
         and not exists (select 1 from public.whatsapp_subscriptions s where (s.company_id = co.id or s.user_id = co.user_id)
                           and s.status = 'active' and s.end_date > now())),
    'store_plan_on_non_store', (select count(*) from public.whatsapp_subscriptions s
                                  join public.subscription_plans sp on sp.key = s.plan and sp.audience = 'ecommerce_store'
                                 where s.status in ('active', 'pending')
                                   and not exists (select 1 from public.companies co where co.user_id = s.user_id
                                                     and co.account_kind = 'ecommerce_store')),
    'pending_store_requests', (select count(*) from public.company_account_requests r
                                where r.account_kind = 'ecommerce_store' and r.status = 'pending'));
end $$;

revoke all on function public.owner_store_integrations() from public, anon;
grant execute on function public.owner_store_integrations() to authenticated;
revoke all on function public.owner_entitlement_diagnostics() from public, anon;
grant execute on function public.owner_entitlement_diagnostics() to authenticated;

commit;
