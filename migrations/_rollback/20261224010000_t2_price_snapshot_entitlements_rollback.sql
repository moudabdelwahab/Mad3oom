-- ============================================================================
-- تراجع 20261224010000_t2_price_snapshot_entitlements — طوارئ فقط.
-- يعيد الأسعار القديمة (999/9,999 و1,999/19,999) ويعيد فتح whatsapp/bundle
-- ويزيل محفّز snapshot وقارئات T2. صفوف price_snapshot المكتوبة تبقى كما
-- هي (بيانات تاريخية لا تُحذف). لا يُشغَّل إلا بقرار مالك صريح لأنه ينقض
-- قرارات الأسعار والإغلاق. يستعيد أيضًا قارئات 177/147 ومسار Pi بـgateway (D1/D2).
-- ============================================================================
begin;

drop trigger if exists trg_t2_price_snapshot on public.whatsapp_subscriptions;
drop function if exists public._t2_enforce_price_snapshot();
drop function if exists public.my_subscription_price_snapshot();
drop function if exists public.subscription_invoice_price(uuid);

-- استعادة القارئات الأصلية (024/143/019/136/142/111 حرفيًا)
create or replace function public.owned_feature_keys(p_user_id uuid default auth.uid())
returns text[]
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  -- auth.uid() فارغ = مفتاح خدمة أو وظيفة خلفية. غير ذلك: نفسك أو الإدارة.
  -- الإدارة مستثناة لأن admin_list_subscriptions تفرّع هذه الدالة على user_id
  -- لكل صف؛ بدون الاستثناء تظهر شاشة اشتراكات الإدارة فارغة تمامًا.
  if auth.uid() is not null
     and p_user_id is distinct from auth.uid()
     and not public.is_admin() then
    raise exception 'لا يمكنك قراءة امتيازات حساب آخر' using errcode = '42501';
  end if;

  return (
    select coalesce(array_agg(distinct pf.feature_key), '{}'::text[])
      from public.whatsapp_subscriptions s
      join public.subscription_plans sp on sp.key = s.plan
      join public.plan_features pf on pf.plan_id = sp.id and pf.enabled = true
     where s.user_id = p_user_id
       and s.status = 'active'
       and s.start_date <= now()
       and s.end_date   >  now()
  );
end;
$$;
revoke all on function public.owned_feature_keys(uuid) from public, anon;
grant execute on function public.owned_feature_keys(uuid) to authenticated;

create or replace function public.company_has_feature(p_feature_key text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select not (public._feature_on('company_suspension_enforced')
              and exists (select 1 from public.companies c where c.id = public.current_company_id() and c.status = 'suspended'))
  and (
  exists (
    select 1
      from public.companies c
      join public.whatsapp_subscriptions s on (s.company_id = c.id or s.user_id = c.user_id)
      join public.subscription_plans sp on sp.key = s.plan
      join public.plan_features pf on pf.plan_id = sp.id and pf.enabled = true
     where c.id = public.current_company_id()
       and s.status = 'active'
       and s.start_date <= now()
       and s.end_date   >  now()
       and pf.feature_key = p_feature_key)
  or exists (
    select 1
      from public.company_feature_overrides o
     where o.company_id = public.current_company_id()
       and o.feature_key = p_feature_key
       and o.status = 'active'
       and (o.expires_at is null or o.expires_at > now())));
$function$;

create or replace function public.subscription_upgrade_quote(p_plan text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid        uuid := auth.uid();
  v_cur        public.whatsapp_subscriptions%rowtype;
  v_owned      text[];
  v_offered    text[];
  v_added      text[];
  v_old_price  numeric;
  v_new_price  numeric;
  v_remaining  int;
  v_cycle      int;
  v_amount     numeric;
  v_currency   text;
begin
  if v_uid is null then
    return jsonb_build_object('eligible', false, 'code', 'not_authenticated');
  end if;

  if not exists (select 1 from public.subscription_plans where key = p_plan and is_active) then
    return jsonb_build_object('eligible', false, 'code', 'unknown_plan');
  end if;

  -- الاشتراك الجاري فعلًا الآن (لا تجديد مستقبلي ولا منتهٍ)
  select * into v_cur
    from public.whatsapp_subscriptions s
   where s.user_id = v_uid
     and s.status = 'active'
     and s.start_date <= now()
     and s.end_date   >  now()
   order by s.end_date desc
   limit 1;

  if v_cur.id is null then
    return jsonb_build_object('eligible', false, 'code', 'no_active_subscription');
  end if;

  if v_cur.plan = p_plan then
    return jsonb_build_object('eligible', false, 'code', 'duplicate_plan');
  end if;

  v_owned   := public.owned_feature_keys(v_uid);
  v_offered := public.plan_feature_keys(p_plan);
  select coalesce(array_agg(f), '{}'::text[]) into v_added
    from unnest(v_offered) f where not (f = any(v_owned));

  if array_length(v_added, 1) is null then
    return jsonb_build_object('eligible', false, 'code', 'redundant');
  end if;

  v_old_price := public.plan_price(v_cur.plan, v_cur.billing_cycle);
  v_new_price := public.plan_price(p_plan,     v_cur.billing_cycle);

  if v_old_price is null or v_new_price is null then
    return jsonb_build_object('eligible', false, 'code', 'price_missing');
  end if;

  -- ترقية = الباقة الجديدة أغلى. غير ذلك تخفيض، وله مسار مختلف خارج النطاق.
  if v_new_price <= v_old_price then
    return jsonb_build_object('eligible', false, 'code', 'not_an_upgrade');
  end if;

  -- بالتواريخ الفعلية للاشتراك، لا بافتراض 30/365
  v_remaining := greatest(0, ceil (extract(epoch from (v_cur.end_date - now()))            / 86400))::int;
  v_cycle     := greatest(1, round(extract(epoch from (v_cur.end_date - v_cur.start_date)) / 86400))::int;
  v_amount    := round((v_new_price - v_old_price) * v_remaining::numeric / v_cycle, 2);

  select currency into v_currency from public.subscription_plans where key = p_plan;

  return jsonb_build_object(
    'eligible', true,
    'code', 'upgrade',
    'currency', coalesce(v_currency, 'USD'),
    'current', jsonb_build_object(
      'subscription_id', v_cur.id,
      'plan',            v_cur.plan,
      'plan_name_ar',    (select coalesce(name_ar, name, v_cur.plan) from public.subscription_plans where key = v_cur.plan),
      'billing_cycle',   v_cur.billing_cycle,
      'start_date',      v_cur.start_date,
      'end_date',        v_cur.end_date,
      'price',           v_old_price
    ),
    'target', jsonb_build_object(
      'plan',         p_plan,
      'plan_name_ar', (select coalesce(name_ar, name, p_plan) from public.subscription_plans where key = p_plan),
      'price',        v_new_price
    ),
    'remaining_days',      v_remaining,
    'cycle_days',          v_cycle,
    'price_difference',    v_new_price - v_old_price,
    'amount_due',          v_amount,
    'next_renewal_price',  v_new_price,
    'added_features',      to_jsonb(v_added)
  );
end;
$function$;
revoke all on function public.subscription_upgrade_quote(text) from public, anon;
grant execute on function public.subscription_upgrade_quote(text) to authenticated;

create or replace function public.subscription_downgrade_quote(p_plan text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid        uuid := auth.uid();
  v_cur        public.whatsapp_subscriptions%rowtype;
  v_owned      text[];
  v_offered    text[];
  v_removed    text[];
  v_old_price  numeric;
  v_new_price  numeric;
  v_remaining  int;
  v_cycle      int;
  v_currency   text;
begin
  if v_uid is null then
    return jsonb_build_object('eligible', false, 'code', 'not_authenticated');
  end if;

  if not exists (select 1 from public.subscription_plans where key = p_plan and is_active) then
    return jsonb_build_object('eligible', false, 'code', 'unknown_plan');
  end if;

  -- الاشتراك الجاري فعلًا الآن (لا تجديد مستقبلي ولا منتهٍ) — نفس اختيار
  -- عرض الترقية حرفيًا.
  select * into v_cur
    from public.whatsapp_subscriptions s
   where s.user_id = v_uid
     and s.status = 'active'
     and s.start_date <= now()
     and s.end_date   >  now()
   order by s.end_date desc
   limit 1;

  if v_cur.id is null then
    return jsonb_build_object('eligible', false, 'code', 'no_active_subscription');
  end if;

  if v_cur.plan = p_plan then
    return jsonb_build_object('eligible', false, 'code', 'duplicate_plan');
  end if;

  v_old_price := public.plan_price(v_cur.plan, v_cur.billing_cycle);
  v_new_price := public.plan_price(p_plan,     v_cur.billing_cycle);

  if v_old_price is null or v_new_price is null then
    return jsonb_build_object('eligible', false, 'code', 'price_missing');
  end if;

  -- تخفيض = الباقة الجديدة أرخص في دورة الفوترة نفسها. غير ذلك ترقية أو
  -- سعر مماثل، ولكلٍّ مساره.
  if v_new_price >= v_old_price then
    return jsonb_build_object('eligible', false, 'code', 'not_a_downgrade');
  end if;

  v_owned   := public.owned_feature_keys(v_uid);
  v_offered := public.plan_feature_keys(p_plan);
  select coalesce(array_agg(f), '{}'::text[]) into v_removed
    from unnest(v_owned) f where not (f = any(v_offered));

  v_remaining := greatest(0, ceil (extract(epoch from (v_cur.end_date - now()))            / 86400))::int;
  v_cycle     := greatest(1, round(extract(epoch from (v_cur.end_date - v_cur.start_date)) / 86400))::int;

  select currency into v_currency from public.subscription_plans where key = p_plan;

  return jsonb_build_object(
    'eligible', true,
    'code', 'downgrade',
    'currency', coalesce(v_currency, 'USD'),
    'current', jsonb_build_object(
      'subscription_id', v_cur.id,
      'plan',            v_cur.plan,
      'plan_name_ar',    (select coalesce(name_ar, name, v_cur.plan) from public.subscription_plans where key = v_cur.plan),
      'billing_cycle',   v_cur.billing_cycle,
      'start_date',      v_cur.start_date,
      'end_date',        v_cur.end_date,
      'price',           v_old_price
    ),
    'target', jsonb_build_object(
      'plan',         p_plan,
      'plan_name_ar', (select coalesce(name_ar, name, p_plan) from public.subscription_plans where key = p_plan),
      'price',        v_new_price
    ),
    'remaining_days',      v_remaining,
    'cycle_days',          v_cycle,
    'price_difference',    v_new_price - v_old_price,
    'amount_due',          0,
    'effective_date',      v_cur.end_date,
    'next_renewal_price',  v_new_price,
    'removed_features',    to_jsonb(v_removed)
  );
end;
$function$;
revoke all on function public.subscription_downgrade_quote(text) from public, anon;
grant execute on function public.subscription_downgrade_quote(text) to authenticated;

create or replace function public._refund_amount_paid(p_sub public.whatsapp_subscriptions)
returns numeric
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    nullif((p_sub.price_snapshot->>'amount')::numeric, 0),
    nullif((p_sub.price_snapshot->>'price')::numeric, 0),
    public.plan_price(p_sub.plan, p_sub.billing_cycle))
$$;

CREATE OR REPLACE FUNCTION public.ticket_invoice_document(p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inv        public.accounting_invoices;
  v_ticket     public.tickets;
  v_sub        public.whatsapp_subscriptions;
  v_prof       public.profiles;
  v_company    public.companies;
  v_plan       text;
  v_cycle      text;
  v_plan_label text;
  v_base_url   text;
  v_desc       text;
begin
  if not public.is_platform_staff() then
    raise exception 'بيانات الفاتورة متاحة لطاقم المنصة فقط' using errcode = '42501';
  end if;
  -- 111: مع العزل تذكرة الشركة «بلا فاتورة» لطاقم المنصة (نفس رد الغياب، فلا كاشف)
  if public._ticket_private_to_company(p_ticket_id) then
    raise exception 'لا توجد فاتورة لهذه التذكرة في النظام المحاسبي بعد' using errcode = 'P0002';
  end if;

  select * into v_inv from public.accounting_invoices
   where ticket_id = p_ticket_id
   order by created_at desc
   limit 1;
  if not found then
    raise exception 'لا توجد فاتورة لهذه التذكرة في النظام المحاسبي بعد' using errcode = 'P0002';
  end if;

  select * into v_ticket from public.tickets where id = p_ticket_id;

  -- الاشتراك: المسجّل مع الفاتورة، وإلا المرتبط بالتذكرة
  select * into v_sub from public.whatsapp_subscriptions where id = v_inv.subscription_id;
  if not found then
    select * into v_sub from public.whatsapp_subscriptions
     where ticket_id = p_ticket_id
     order by created_at desc
     limit 1;
  end if;

  v_plan  := coalesce(v_inv.plan, v_sub.plan);
  v_cycle := coalesce(v_inv.billing_cycle, v_sub.billing_cycle);
  v_plan_label := coalesce(
    (select coalesce(sp.name_ar, sp.name) from public.subscription_plans sp where sp.key = v_plan),
    v_plan);
  v_desc := case
    when v_plan_label is null then 'اشتراك منصة مدعوم'
    else 'اشتراك ' || v_plan_label
         || case v_cycle when 'yearly' then ' — سنوي' when 'monthly' then ' — شهري' else '' end
  end;

  select * into v_prof from public.profiles where id = coalesce(v_inv.user_id, v_ticket.user_id);

  -- الشركة: المربوطة بالاشتراك، وإلا شركة يملكها العميل
  select * into v_company from public.companies where id = v_sub.company_id;
  if not found then
    select * into v_company from public.companies where user_id = v_prof.id order by created_at limit 1;
  end if;

  v_base_url := coalesce(
    (select value->>'public_invoice_base_url' from public.advanced_settings where key = 'accounting_integration'),
    'https://mad3oom.com/invoice.html');

  return jsonb_build_object(
    'invoice_number', v_inv.invoice_number,
    'issue_date',     v_inv.issue_date,
    'due_date',       v_inv.due_date,
    'status',         v_inv.status,
    'subtotal',       v_inv.subtotal,
    'tax_amount',     v_inv.tax_amount,
    'total',          v_inv.total,
    'currency',       v_inv.currency,
    'public_url',     v_base_url || '?t=' || v_inv.public_token,
    'ticket_number',  v_ticket.ticket_number,
    'customer', jsonb_build_object(
      'name',    coalesce(nullif(v_prof.full_name, ''), v_prof.username, v_prof.email),
      'email',   v_prof.email,
      'phone',   v_prof.phone,
      'company', case when v_company.id is null then null else jsonb_build_object(
                   'name',                v_company.company_name,
                   'commercial_register', v_company.commercial_registration_number,
                   'tax_id',              v_company.tax_id,
                   'address',             nullif(concat_ws('، ', v_company.address, v_company.city), ''))
                 end),
    'items', jsonb_build_array(jsonb_build_object(
      'description',  v_desc,
      'period_start', v_sub.start_date::date,
      'period_end',   v_sub.end_date::date,
      'quantity',     1,
      'unit_price',   v_inv.subtotal,
      'line_total',   v_inv.subtotal))
  );
end;
$function$;

-- استعادة قارئات 177/147 الأصلية (بلا شرط استبعاد) — D1 تراجعًا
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

create or replace function public._owner_company_has_feature(p_company uuid, p_feature_key text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
      from public.companies c
      join public.whatsapp_subscriptions s on (s.company_id = c.id or s.user_id = c.user_id)
      join public.subscription_plans sp on sp.key = s.plan
      join public.plan_features pf on pf.plan_id = sp.id and pf.enabled = true
     where c.id = p_company
       and s.status = 'active'
       and s.start_date <= now()
       and s.end_date   >  now()
       and pf.feature_key = p_feature_key)
  or exists (
    select 1
      from public.company_feature_overrides o
     where o.company_id = p_company
       and o.feature_key = p_feature_key
       and (o.expires_at is null or o.expires_at > now()));
$$;
revoke all on function public._owner_company_has_feature(uuid, text) from public, anon, authenticated;

-- استعادة D2: RPC الشراء (111 بـgateway) وتسوية Pi (116 بـgateway)،
-- وحذف إثبات التسوية وختم الإغلاق. إعادة التطبيق بعدها تختم إغلاقًا جديدًا.
CREATE OR REPLACE FUNCTION public.request_subscription_purchase(p_plan text, p_billing_cycle text, p_ticket_id uuid DEFAULT NULL::uuid, p_is_renewal boolean DEFAULT false, p_payment_method text DEFAULT NULL::text, p_payment_reference text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid        uuid := auth.uid();
  v_check      jsonb;
  v_days       int;
  v_prev_end   timestamptz := null;
  v_start      timestamptz := now();
  v_row        public.whatsapp_subscriptions%rowtype;
begin
  if v_uid is null then
    raise exception 'يجب تسجيل الدخول أولًا' using errcode = '42501';
  end if;

  if p_plan is null or not exists (
       select 1 from public.subscription_plans where key = p_plan and is_active) then
    raise exception 'باقة غير معروفة أو غير مفعّلة' using errcode = '22023';
  end if;

  if p_billing_cycle is null or p_billing_cycle not in ('monthly', 'yearly') then
    raise exception 'دورة فوترة غير صالحة' using errcode = '22023';
  end if;

  if p_payment_method is not null
     and p_payment_method not in ('bank_transfer', 'cash_wallet', 'instapay', 'gateway') then
    raise exception 'وسيلة دفع غير صالحة' using errcode = '22023';
  end if;

  -- التذكرة لا تُقبل إلا إذا كانت تخص المنادي، وهي تذكرة لفريق مدعوم (111: الفوترة الشخصية لمدعوم، السؤال 10).
  if p_ticket_id is not null and not exists (
       select 1 from public.tickets where id = p_ticket_id and user_id = v_uid and scope = 'mad3oom_support') then
    raise exception 'التذكرة غير موجودة أو لا تخص حسابك' using errcode = '42501';
  end if;

  -- طلب معلّق لنفس الباقة
  if exists (
       select 1 from public.whatsapp_subscriptions
        where user_id = v_uid and plan = p_plan and status = 'pending') then
    raise exception 'لديك بالفعل طلب في هذه الباقة قيد المراجعة. انتظر رد فريق الدعم قبل إرسال طلب جديد.'
      using errcode = '42501';
  end if;

  v_check := public.subscription_purchase_check(p_plan, p_is_renewal, v_uid);
  if not (v_check->>'allowed')::boolean then
    raise exception '%', v_check->>'reason' using errcode = '42501';
  end if;

  v_days := case when p_billing_cycle = 'yearly' then 365 else 30 end;

  if p_is_renewal then
    select max(end_date) into v_prev_end
      from public.whatsapp_subscriptions
     where user_id = v_uid and plan = p_plan
       and status = 'active' and end_date > now();
  end if;

  insert into public.whatsapp_subscriptions (
    user_id, ticket_id, plan, billing_cycle,
    start_date, end_date, status, is_renewal,
    duration_days, previous_end_date, payment_method, payment_reference
  ) values (
    v_uid, p_ticket_id, p_plan, p_billing_cycle,
    v_start, v_start + make_interval(days => v_days), 'pending', coalesce(p_is_renewal, false),
    v_days, v_prev_end, p_payment_method,
    nullif(btrim(coalesce(p_payment_reference, '')), '')
  )
  returning * into v_row;

  return jsonb_build_object(
    'subscription_id', v_row.id,
    'status',          v_row.status,
    'plan',            v_row.plan,
    'billing_cycle',   v_row.billing_cycle,
    'is_renewal',      v_row.is_renewal,
    'previous_end_date', v_row.previous_end_date
  );
end;
$function$;
revoke all on function public.request_subscription_purchase(text, text, uuid, boolean, text, text)
  from public, anon;
grant execute on function public.request_subscription_purchase(text, text, uuid, boolean, text, text)
  to authenticated;

create or replace function public.pi_settle_payment(p_pi_payment_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pay        public.pi_payments%rowtype;
  v_plan_key   text;
  v_plan_label text;
  v_renewal    boolean;
  v_cycle_lbl  text;
  v_result     jsonb;
  v_sub_id     uuid;
  v_ticket_id  uuid;
  v_sub        public.whatsapp_subscriptions%rowtype;
  v_start      timestamptz;
  v_end        timestamptz;
  v_owner      uuid;
  v_ref        text;
begin
  select * into v_pay from public.pi_payments
   where pi_payment_id = p_pi_payment_id for update;
  if not found then
    raise exception 'دفعة Pi غير موجودة: %', p_pi_payment_id;
  end if;
  if v_pay.status <> 'completed' then
    raise exception 'لا تُسوّى إلا الدفعة المكتملة (الحالة: %)', v_pay.status;
  end if;
  if v_pay.settled_at is not null then
    return jsonb_build_object('status', 'already_settled',
      'subscription_id', v_pay.subscription_id, 'ticket_id', v_pay.ticket_id);
  end if;

  select key, coalesce(name_ar, name) into v_plan_key, v_plan_label
    from public.subscription_plans where id = v_pay.plan_id;
  if v_plan_key is null then
    raise exception 'الخطة المرتبطة بالدفعة غير موجودة';
  end if;

  v_renewal := exists (
    select 1 from public.whatsapp_subscriptions
     where user_id = v_pay.user_id and plan = v_plan_key
       and status = 'active' and end_date > now());
  v_cycle_lbl := case when v_pay.billing_cycle = 'yearly' then 'سنوي' else 'شهري' end;
  v_ref := format('Pi Network · %s π · payment %s · txid %s',
                  trim(to_char(v_pay.amount, 'FM999999990.9999999')), v_pay.pi_payment_id, v_pay.txid);

  -- ── 1) الطلب بهوية العميل: نفس مسار المتصفح حرفيًا ──────────────────
  perform set_config('request.jwt.claim.sub', v_pay.user_id::text, true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_pay.user_id, 'role', 'authenticated')::text, true);

  v_result := public.submit_subscription_request(
    v_plan_key, v_pay.billing_cycle,
    format('%s - %s (%s)', case when v_renewal then 'طلب تجديد اشتراك' else 'طلب اشتراك' end, v_plan_label, v_cycle_lbl),
    format(E'%s\n\nالخطة: %s\nنوع الفترة: %s\nوسيلة الدفع: Pi Network\nالمبلغ: %s π\nرقم الدفعة: %s\nالمعاملة (txid): %s\n\nدفعة مؤكَّدة على البلوكتشين — فُعِّل الاشتراك تلقائيًا.',
           case when v_renewal then 'طلب تجديد اشتراك' else 'طلب اشتراك جديد' end,
           v_plan_label, v_cycle_lbl,
           trim(to_char(v_pay.amount, 'FM999999990.9999999')), v_pay.pi_payment_id, v_pay.txid),
    v_renewal, 'gateway', v_ref);

  -- لا هوية بعد هذه النقطة: التأكيد عمل الخادم لا العميل
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);

  v_sub_id    := (v_result->>'subscription_id')::uuid;
  v_ticket_id := (v_result->'ticket'->>'id')::uuid;

  -- ── 2) التفعيل: نفس خطوات confirmPurchaseTicket ────────────────────────
  select * into v_sub from public.whatsapp_subscriptions where id = v_sub_id for update;
  v_start := now();
  if v_sub.is_renewal and v_sub.previous_end_date is not null and v_sub.previous_end_date > now() then
    v_start := v_sub.previous_end_date;
  end if;
  v_end := v_start + case when v_sub.billing_cycle = 'yearly' then interval '1 year' else interval '1 month' end;

  update public.whatsapp_subscriptions
     set status = 'active', start_date = v_start, end_date = v_end,
         reviewed_at = now(), updated_at = now()
   where id = v_sub_id and status = 'pending';

  perform public.recompute_user_access(v_pay.user_id);

  select id into v_owner from public.profiles where role = 'platform_owner' order by created_at limit 1;

  perform set_config('app.bypass_ticket_restrictions', 'on', true);
  update public.tickets
     set status = 'confirmed', last_updated_by = v_owner, last_updated_at = now()
   where id = v_ticket_id;
  perform set_config('app.bypass_ticket_restrictions', 'off', true);

  insert into public.notifications (user_id, title, message, type, link)
  values (v_pay.user_id, '✓ تم تفعيل اشتراكك',
          format('تم استلام دفعتك بـPi وتفعيل اشتراكك في خطة "%s" (%s). ينتهي في: %s.',
                 v_plan_label, v_cycle_lbl, to_char(v_end at time zone 'Africa/Cairo', 'YYYY-MM-DD')),
          'success', '/customer-subscriptions.html');

  update public.pi_payments
     set subscription_id = v_sub_id, ticket_id = v_ticket_id,
         settled_at = now(), settle_error = null
   where id = v_pay.id;

  return jsonb_build_object('status', 'settled', 'subscription_id', v_sub_id,
    'ticket_id', v_ticket_id, 'end_date', v_end);
end $$;
revoke all on function public.pi_settle_payment(text) from public, anon, authenticated;
grant execute on function public.pi_settle_payment(text) to service_role;

drop function if exists public._t2_pi_settlement_allowed(public.whatsapp_subscriptions);
alter table public.pi_settings drop column if exists pi_closed_at;

drop function if exists public.subscription_price_snapshot_info(public.whatsapp_subscriptions);
drop function if exists public._t2_closed_feature_keys();

alter table public.subscription_plans
  drop constraint if exists subscription_plans_approved_prices;
alter table public.subscription_plans
  drop constraint if exists subscription_plans_sellable_only_approved;

update public.subscription_plans
   set price_monthly = 999, price_yearly = 9999, currency = 'EGP',
       is_active = true, updated_at = now()
 where key = 'support';
update public.subscription_plans
   set price_monthly = 1999, price_yearly = 19999, currency = 'EGP',
       is_active = true, updated_at = now()
 where key = 'ultimate';
update public.subscription_plans
   set is_active = true, updated_at = now()
 where key in ('whatsapp', 'bundle');
update public.subscription_plans
   set is_active = false, price_monthly = null, price_yearly = null, updated_at = now()
 where key = 'store';

alter table public.subscription_plans drop column if exists is_sellable;

commit;
