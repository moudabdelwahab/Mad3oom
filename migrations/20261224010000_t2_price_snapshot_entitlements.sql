-- ============================================================================
-- 20261224010000_t2_price_snapshot_entitlements.sql — T2-2 (إطلاق مختصر)
--   أسعار معتمدة وحيدة المصدر + price_snapshot خادمي غير قابل للتعديل +
--   إغلاق بيع/تفعيل whatsapp/bundle/store/pi للجدد مع حفظ الحقوق القائمة.
--
-- قرارات المالك (2026-12-22): المتقدمة support ‏1,599/15,990 ج.م، الفائقة
-- ultimate ‏2,599/25,990 ج.م. الأسعار القديمة لا تُقبل في أي مسار شراء
-- خادميًا. لا بيع ولا تفعيل جديد لواتساب/الشاملة/المتجر/Pi؛ الاشتراكات
-- القائمة وحقوقها محفوظة حتى نهاية فترتها المدفوعة، بلا إلغاء ولا ترحيل
-- صامت ولا فروق رجعية. الصفوف التاريخية بلا snapshot تُعلَّم ولا تُخترع
-- مبالغها.
--
-- الآلية: محفّز واحد BEFORE INSERT/UPDATE على whatsapp_subscriptions يطال
-- كل كاتب (RPC شراء/تجديد/ترقية/خفض، تجربة، منح، إدارة، MCP/بوت عبر
-- القاعدة، تسوية Pi) — فلا باب جانبي يتخطاه. مفاتيح snapshot الموحدة:
-- plan, amount, currency='EGP', period, captured_at, source
-- (purchase|renewal|upgrade|downgrade|trial|grant), list_price,
-- paid_total (حيث يُشتق بلا اختراع), excluded_feature_keys.
-- amount = المحصَّل عن هذا الصف (ترقية: الفرق النسبي؛ خفض/تجربة/منح: 0).
--
-- مزايا واتساب/المتجر داخل الفائقة (141/162): الصفوف الجديدة تحمل
-- excluded_feature_keys فلا تمنحها owned_feature_keys/company_has_feature،
-- والصفوف القائمة (بلا العلامة) تحتفظ بها حتى نهاية مدتها. plan_features
-- نفسها لا تُمسّ حتى لا يُقطع حق قائم.
--
-- إصلاحات مراجعة T2 المستقلة (D1–D4، قبل أي تطبيق إنتاجي):
--   D1 قارئات الحوكمة المركزية والمالك (177/147) تحترم
--      excluded_feature_keys كالقارئات الرئيسية.
--   D2 تسلسل الخطة §2: قيمة payment_method='pi' مستقلة أولًا، ثم إعادة
--      توجيه pi_settle_payment إليها، ثم رفض gateway. دفعة Pi اعتُمدت قبل
--      لحظة الإغلاق (pi_settings.pi_closed_at) تُسوّى حتى لو اكتملت بعدها؛
--      بيع Pi جديد (اعتماد بعد الإغلاق أو بلا دفعة) مرفوض في المحفّز.
--   D4 أي انتقال إلى active (من pending/expired/cancelled/…) يخضع لفحوص
--      التفعيل نفسها، وتمديد end_date لصف active/paused مرفوض إلا تعويض
--      إيقاف بمقدار مدة الإيقاف الفعلية (وهدية 142 السنوية المحدودة).
--
-- قابل لإعادة التشغيل. التراجع: migrations/_rollback/
--   20261224010000_t2_price_snapshot_entitlements_rollback.sql
-- ============================================================================

begin;

-- ── 0) فحوص قبلية مُجهضة ────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.subscription_plans') is null
     or to_regclass('public.whatsapp_subscriptions') is null
     or to_regclass('public.plan_features') is null
     or to_regclass('public.pi_payments') is null
     or to_regclass('public.pi_settings') is null then
    raise exception 'T2-2 يتطلب subscription_plans وwhatsapp_subscriptions وplan_features وpi_payments وpi_settings (115/116)';
  end if;
  if (select count(distinct key) from public.subscription_plans
       where key in ('support', 'ultimate')) <> 2 then
    raise exception 'T2-2 يتطلب صفي support وultimate في subscription_plans';
  end if;
  if exists (
    select 1 from (values ('price_snapshot'), ('upgraded_from_subscription_id'),
                          ('downgraded_from_subscription_id'), ('is_renewal'),
                          ('previous_end_date'), ('payment_method'),
                          ('upgrade_amount'), ('billing_cycle'), ('company_id'),
                          ('paused_at'), ('refund_gift_granted_for_start')) as c(col)
     where not exists (select 1 from information_schema.columns
                        where table_schema = 'public'
                          and table_name = 'whatsapp_subscriptions'
                          and column_name = c.col)) then
    raise exception 'T2-2 يتطلب أعمدة الاشتراكات من 019/111/136';
  end if;
end $$;

-- ── 1) مصدر الأسعار الوحيد: القيم المعتمدة + علم قابلية البيع ──────────────
alter table public.subscription_plans
  add column if not exists is_sellable boolean not null default true;
comment on column public.subscription_plans.is_sellable is
  'T2-2: هل تُباع الباقة لعملاء جدد؟ support/ultimate فقط عند الإطلاق المختصر. '
  'false لا يمسّ اشتراكًا قائمًا ولا مزاياه حتى نهاية مدته.';

update public.subscription_plans
   set price_monthly = 1599, price_yearly = 15990, currency = 'EGP',
       is_active = true, is_sellable = true, updated_at = now()
 where key = 'support';
update public.subscription_plans
   set price_monthly = 2599, price_yearly = 25990, currency = 'EGP',
       is_active = true, is_sellable = true, updated_at = now()
 where key = 'ultimate';
-- المغلقة للبيع الجديد: الصفوف والأسعار التاريخية باقية (fallback مُعلَّم
-- للاسترداد التاريخي)، والاشتراكات القائمة لا تُمسّ. store بلا سعرين (162).
update public.subscription_plans
   set is_active = false, is_sellable = false, updated_at = now()
 where key in ('whatsapp', 'bundle', 'store');

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'subscription_plans_sellable_only_approved'
                    and conrelid = 'public.subscription_plans'::regclass) then
    alter table public.subscription_plans
      add constraint subscription_plans_sellable_only_approved
      check (not is_sellable or key in ('support', 'ultimate'));
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'subscription_plans_approved_prices'
                    and conrelid = 'public.subscription_plans'::regclass) then
    alter table public.subscription_plans
      add constraint subscription_plans_approved_prices
      check ((key = 'support'  and price_monthly = 1599 and price_yearly = 15990 and currency = 'EGP')
          or (key = 'ultimate' and price_monthly = 2599 and price_yearly = 25990 and currency = 'EGP')
          or key not in ('support', 'ultimate'));
  end if;
end $$;

-- ── 2) مساعدات القراءة ──────────────────────────────────────────────────────
-- plan_price كما في 019 حرفيًا (مصدر السعر الحالي) — تُعاد كتابتها هنا حتى
-- تكون قارئات T2 مكتفية ذاتيًا.
create or replace function public.plan_price(p_plan_key text, p_billing_cycle text)
returns numeric
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case when p_billing_cycle = 'yearly' then sp.price_yearly else sp.price_monthly end
    from public.subscription_plans sp
   where sp.key = p_plan_key;
$function$;
revoke all on function public.plan_price(text, text) from public, anon;
grant execute on function public.plan_price(text, text) to authenticated;

create or replace function public._t2_closed_feature_keys()
returns text[]
language sql
immutable
as $function$
  select array['whatsapp_sender', 'whatsapp_autoreply', 'whatsapp_campaigns',
               'whatsapp_wallet', 'integrations_hub', 'shopify_integration',
               'store_support', 'shopify_management'];
$function$;
revoke all on function public._t2_closed_feature_keys() from public, anon, authenticated;

-- ── 2ب) D2: تسلسل Pi (الخطة §2) — قيمة pi مستقلة، إعادة توجيه التسوية،
-- ثم رفض gateway في المحفّز أدناه. لحظة الإغلاق تُختم مرة واحدة؛ إعادة
-- تشغيل الـmigration لا تمدّها، فلا يتحول بيع جديد إلى «قائم».
alter table public.pi_settings
  add column if not exists pi_closed_at timestamptz;
comment on column public.pi_settings.pi_closed_at is
  'T2/D2: لحظة إغلاق بيع Pi للجدد. دفعة اعتُمدت قبلها تُسوّى؛ اعتماد بعدها بيع جديد مرفوض.';
update public.pi_settings
   set pi_closed_at = coalesce(pi_closed_at, now())
 where id = true;

-- قيمة 'pi' المستقلة في RPC الشراء (111 حرفيًا عدا قائمة وسائل الدفع:
-- gateway خرجت وpi دخلت). قبول القيمة هنا لا يفتح بيعًا: المحفّز يرفض pi
-- بلا إثبات تسوية لدفعة معتمدة قبل الإغلاق (انظر _t2_pi_settlement_allowed).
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
     and p_payment_method not in ('bank_transfer', 'cash_wallet', 'instapay', 'pi') then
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

-- إعادة توجيه تسوية Pi (116 حرفيًا عدا 'gateway' ← 'pi').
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
    v_renewal, 'pi', v_ref);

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

-- إثبات تسوية Pi مشروعة: دفعة مكتملة غير مسوّاة، اعتُمدت قبل الإغلاق
-- (اكتمالها بعد الإغلاق لا يلغي حقًا بدأ قبله)، لنفس المستخدم والباقة
-- والدورة، ومرجع الصف يحمل رقم الدفعة كما يكتبه pi_settle_payment.
-- بيع جديد لا يملك اعتمادًا قبل الإغلاق لأن approve مغلقة في Edge،
-- ولو وُجد صف pi_payments باعتماد لاحق رفضه هذا الشرط.
create or replace function public._t2_pi_settlement_allowed(p_sub public.whatsapp_subscriptions)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if p_sub.payment_method is distinct from 'pi' then
    return false;
  end if;
  return exists (
    select 1
      from public.pi_payments pp
      join public.subscription_plans sp on sp.id = pp.plan_id
      cross join public.pi_settings ps
     where ps.id = true
       and ps.pi_closed_at is not null
       and pp.status = 'completed'
       and pp.settled_at is null
       and coalesce(pp.approved_at, pp.created_at) <= ps.pi_closed_at
       and pp.user_id = p_sub.user_id
       and sp.key = p_sub.plan
       and pp.billing_cycle = p_sub.billing_cycle
       and p_sub.payment_reference is not null
       and position(pp.pi_payment_id in p_sub.payment_reference) > 0);
end;
$function$;
revoke all on function public._t2_pi_settlement_allowed(public.whatsapp_subscriptions)
  from public, anon, authenticated;

-- قارئ snapshot الموحد: التاريخي بلا مبلغ يُعلَّم historical_missing=true
-- وfallback_amount هو سعر القائمة الحالي مُعلَّمًا كـfallback — لا يُقدَّم
-- أبدًا كمبلغ مدفوع.
create or replace function public.subscription_price_snapshot_info(p_sub public.whatsapp_subscriptions)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_snap    jsonb := p_sub.price_snapshot;
  v_amount  numeric;
  v_source  text;
  v_missing boolean;
begin
  v_amount := coalesce(nullif(v_snap->>'amount', '')::numeric,
                       nullif(v_snap->>'price', '')::numeric,
                       nullif(v_snap->>'amount_due', '')::numeric);
  v_source := coalesce(nullif(v_snap->>'source', ''),
                       case when coalesce((v_snap->>'trial')::boolean, false) then 'trial'
                            when coalesce((v_snap->>'exception')::boolean, false) then 'grant'
                            when p_sub.upgraded_from_subscription_id is not null then 'upgrade'
                            when p_sub.downgraded_from_subscription_id is not null then 'downgrade'
                            when coalesce(p_sub.is_renewal, false) then 'renewal'
                            else 'purchase' end);
  v_missing := v_snap is null or v_amount is null;
  return jsonb_build_object(
    'subscription_id',    p_sub.id,
    'plan',               coalesce(nullif(v_snap->>'plan', ''), p_sub.plan),
    'amount',             v_amount,
    'paid_total',         nullif(v_snap->>'paid_total', '')::numeric,
    'list_price',         coalesce(nullif(v_snap->>'list_price', '')::numeric,
                                   nullif(v_snap->>'to_price', '')::numeric),
    'currency',           coalesce(nullif(v_snap->>'currency', ''), 'EGP'),
    'period',             coalesce(nullif(v_snap->>'period', ''),
                                   nullif(v_snap->>'billing_cycle', ''),
                                   p_sub.billing_cycle),
    'captured_at',        coalesce(nullif(v_snap->>'captured_at', ''),
                                   nullif(v_snap->>'quoted_at', '')),
    'source',             v_source,
    'historical_missing', v_missing,
    'fallback',           v_missing,
    'fallback_amount',    case when v_missing
                               then public.plan_price(p_sub.plan, p_sub.billing_cycle) end,
    'fallback_currency',  case when v_missing then 'EGP' end);
end;
$function$;
revoke all on function public.subscription_price_snapshot_info(public.whatsapp_subscriptions)
  from public, anon, authenticated;

-- «سعر باقتك» للعميل الحالي: من snapshot اشتراكه الفعّال (أو المعلّق)،
-- والتاريخي مُعلَّم. الواجهة تعرض هذا لا سعر القائمة الحالي.
create or replace function public.my_subscription_price_snapshot()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_sub public.whatsapp_subscriptions%rowtype;
begin
  if v_uid is null then
    raise exception 'يجب تسجيل الدخول أولًا' using errcode = '42501';
  end if;
  select * into v_sub
    from public.whatsapp_subscriptions s
   where s.user_id = v_uid
     and ((s.status = 'active' and s.start_date <= now() and s.end_date > now())
          or s.status = 'pending')
   order by (s.status = 'active') desc, s.end_date desc
   limit 1;
  if v_sub.id is null then
    return jsonb_build_object('has_subscription', false);
  end if;
  return public.subscription_price_snapshot_info(v_sub)
         || jsonb_build_object('has_subscription', true,
                               'status', v_sub.status,
                               'start_date', v_sub.start_date,
                               'end_date', v_sub.end_date);
end;
$function$;
revoke all on function public.my_subscription_price_snapshot() from public, anon;
grant execute on function public.my_subscription_price_snapshot() to authenticated;

-- مبلغ الفاتورة من snapshot (قارئ بيانات الفاتورة): التاريخي fallback مُعلَّم.
create or replace function public.subscription_invoice_price(p_subscription_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_sub public.whatsapp_subscriptions%rowtype;
begin
  select * into v_sub from public.whatsapp_subscriptions where id = p_subscription_id;
  if v_sub.id is null then
    raise exception 'الاشتراك غير موجود' using errcode = 'P0002';
  end if;
  if auth.uid() is not null and v_sub.user_id is distinct from auth.uid()
     and not public.is_admin() then
    raise exception 'لا يمكنك قراءة سعر اشتراك حساب آخر' using errcode = '42501';
  end if;
  return public.subscription_price_snapshot_info(v_sub);
end;
$function$;
revoke all on function public.subscription_invoice_price(uuid) from public, anon;
grant execute on function public.subscription_invoice_price(uuid) to authenticated;

-- ── 3) المحفّز المركزي: كتابة snapshot + إغلاق البيع/التفعيل الجديد ────────
create or replace function public._t2_enforce_price_snapshot()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_plan        public.subscription_plans%rowtype;
  v_snap        jsonb;
  v_source      text;
  v_list        numeric;
  v_amount      numeric;
  v_paid_total  numeric;
  v_src         public.whatsapp_subscriptions%rowtype;
  v_src_snap    jsonb;
  v_from_price  numeric;
  v_src_paid    numeric;
  v_remaining   int;
  v_cycle_days  int;
  v_key         text;
  v_approved    numeric;
begin
  -- ══ UPDATE: ثبات snapshot + لا تفعيل جديد للمغلق + لا تغيير باقة/دورة ══
  if tg_op = 'UPDATE' then
    if old.price_snapshot is null and new.price_snapshot is not null then
      raise exception 'لا يُخترع price_snapshot لصف تاريخي — أنشئ طلبًا جديدًا بالسعر المعتمد'
        using errcode = '42501', hint = 'historical_snapshot_invented';
    end if;
    if old.price_snapshot is not null then
      if new.price_snapshot is null then
        raise exception 'price_snapshot غير قابل للحذف' using errcode = '42501',
          hint = 'price_snapshot_immutable';
      end if;
      -- مفاتيح السعر ثابتة؛ مفاتيح إدارة غير سعرية (paused_at إلخ) مسموحة.
      foreach v_key in array array['plan','amount','currency','period','billing_cycle',
          'captured_at','source','list_price','paid_total','amount_due','to_price',
          'from_plan','from_price','next_renewal_price','plan_price_monthly',
          'plan_price_yearly','trial','exception','excluded_feature_keys'] loop
        if (old.price_snapshot -> v_key) is distinct from (new.price_snapshot -> v_key) then
          raise exception 'price_snapshot غير قابل للتعديل (%)', v_key
            using errcode = '42501', hint = 'price_snapshot_immutable';
        end if;
      end loop;
    end if;

    if new.plan is distinct from old.plan then
      raise exception 'تغيير باقة اشتراك قائم ممنوع — أنشئ صف اشتراك جديدًا'
        using errcode = '42501', hint = 'plan_change_forbidden';
    end if;
    if new.billing_cycle is distinct from old.billing_cycle then
      raise exception 'تغيير دورة فوترة اشتراك قائم ممنوع — أنشئ صف اشتراك جديدًا'
        using errcode = '42501', hint = 'billing_cycle_change_forbidden';
    end if;
    if new.payment_method is distinct from old.payment_method
       and new.payment_method in ('pi', 'gateway') then
      raise exception 'الدفع عبر Pi غير متاح حاليًا' using errcode = '42501',
        hint = 'pi_not_available';
    end if;

    -- D4: الإيقاف من فعّال فقط، وختم paused_at خادميًا حتى لا يُزوَّر
    -- تعويض الاستئناف. صف منتهٍ/معلّق لا يمرّ عبر paused إلى active.
    if new.status = 'paused' and old.status not in ('active', 'paused') then
      raise exception 'الإيقاف من اشتراك فعّال فقط' using errcode = '42501',
        hint = 'pause_forbidden';
    end if;
    if old.status = 'active' and new.status = 'paused' then
      new.paused_at := now();
    end if;
    if old.status = 'paused' and new.status = 'paused'
       and new.paused_at is distinct from old.paused_at then
      raise exception 'وقت الإيقاف غير قابل للتعديل أثناء الإيقاف'
        using errcode = '42501', hint = 'pause_forbidden';
    end if;

    -- إحياء مرفوض/مستبدَل ممنوع دائمًا.
    if new.status = 'active' and old.status in ('rejected', 'superseded') then
      raise exception 'لا يُعاد تفعيل اشتراك مرفوض أو مستبدَل — أنشئ طلبًا جديدًا'
        using errcode = '42501', hint = 'reactivation_forbidden';
    end if;

    -- D4: أي انتقال إلى active من غير active/paused (pending/expired/
    -- cancelled/أي حالة أخرى) تفعيلٌ يخضع للفحوص نفسها مهما كانت الحالة
    -- السابقة — إدراج expired ثم قلبه بنفس end_date لا يتخطى شيئًا.
    -- paused→active استئناف حق قائم، لا تفعيل جديد.
    if new.status = 'active' and old.status not in ('active', 'paused') then
      if old.status <> 'pending' and new.end_date > old.end_date then
        raise exception 'إعادة التفعيل تكون بطلب جديد بالسعر المعتمد'
          using errcode = '42501', hint = 'reactivation_forbidden';
      end if;
      select * into v_plan from public.subscription_plans where key = new.plan;
      if v_plan.id is null or not coalesce(v_plan.is_sellable, false) then
        raise exception 'هذه الباقة غير متاحة للبيع أو التفعيل للعملاء الجدد حاليًا'
          using errcode = '42501', hint = 'plan_not_sellable';
      end if;
      if new.payment_method = 'gateway'
         or (new.payment_method = 'pi'
             and not public._t2_pi_settlement_allowed(new)) then
        raise exception 'الدفع عبر Pi غير متاح حاليًا' using errcode = '42501',
          hint = 'pi_not_available';
      end if;
      if new.price_snapshot is null then
        raise exception 'طلب تاريخي بلا price_snapshot لا يُفعَّل — أنشئ طلبًا جديدًا بالسعر المعتمد'
          using errcode = '42501', hint = 'historical_snapshot_missing';
      end if;
      v_approved := case when new.billing_cycle = 'yearly'
                         then v_plan.price_yearly else v_plan.price_monthly end;
      if coalesce(nullif(new.price_snapshot->>'list_price', '')::numeric,
                  nullif(new.price_snapshot->>'to_price', '')::numeric) is not null
         and coalesce(nullif(new.price_snapshot->>'list_price', '')::numeric,
                      nullif(new.price_snapshot->>'to_price', '')::numeric) <> v_approved then
        raise exception 'سعر هذا الطلب غير معتمد — أنشئ طلبًا جديدًا بالسعر الحالي'
          using errcode = '42501', hint = 'old_price_rejected';
      end if;
      if coalesce(new.price_snapshot->>'source', 'purchase') in ('purchase', 'renewal')
         and nullif(new.price_snapshot->>'amount', '')::numeric is distinct from v_approved then
        raise exception 'سعر هذا الطلب غير معتمد — أنشئ طلبًا جديدًا بالسعر الحالي'
          using errcode = '42501', hint = 'old_price_rejected';
      end if;
    end if;

    -- D4: تمديد end_date لصف active/paused = فترة جديدة بلا snapshot
    -- جديد، مرفوض لأي باقة (قابلة للبيع أو مغلقة). الاستثناءان الموثقان
    -- فقط: تعويض استئناف بمقدار مدة الإيقاف الفعلية، وهدية 142 السنوية
    -- (14 يومًا مرة واحدة لكل مدة، بعلامتها في نفس التحديث).
    if new.end_date > old.end_date and old.status in ('active', 'paused') then
      if not (
        (old.status = 'paused' and new.status = 'active'
         and old.paused_at is not null
         and new.end_date <= old.end_date + (now() - old.paused_at)
                             + interval '1 minute')
        or
        (old.status = 'active' and new.status = 'active'
         and old.billing_cycle = 'yearly'
         and new.start_date is not distinct from old.start_date
         and new.end_date <= old.end_date + interval '14 days'
         and old.refund_gift_granted_for_start is distinct from old.start_date
         and new.refund_gift_granted_for_start is not distinct from old.start_date)
      ) then
        if new.plan in ('whatsapp', 'bundle', 'store') then
          raise exception 'هذه الباقة غير متاحة للبيع أو التفعيل للعملاء الجدد حاليًا'
            using errcode = '42501', hint = 'plan_not_sellable';
        end if;
        raise exception 'تمديد اشتراك قائم يكون بطلب جديد وسعر معتمد — لا يُمدَّد الصف نفسه'
          using errcode = '42501', hint = 'end_date_extension_forbidden';
      end if;
    end if;
    return new;
  end if;

  -- ══ INSERT ══
  -- صفوف نهائية (تاريخ/استيراد) ليست بيعًا؛ إحياؤها محروس في UPDATE أعلاه.
  if new.status in ('rejected', 'expired', 'superseded') then
    return new;
  end if;

  select * into v_plan from public.subscription_plans where key = new.plan;
  if v_plan.id is null or not coalesce(v_plan.is_sellable, false) then
    raise exception 'هذه الباقة غير متاحة للبيع أو التفعيل للعملاء الجدد حاليًا'
      using errcode = '42501', hint = 'plan_not_sellable';
  end if;
  -- D2: gateway مرفوضة دائمًا؛ pi مرفوضة إلا تسوية دفعة اعتُمدت قبل
  -- الإغلاق واكتملت ولم تُسوَّ بعد (إثبات في _t2_pi_settlement_allowed).
  if new.payment_method = 'gateway'
     or (new.payment_method = 'pi'
         and not public._t2_pi_settlement_allowed(new)) then
    raise exception 'الدفع عبر Pi غير متاح حاليًا' using errcode = '42501',
      hint = 'pi_not_available';
  end if;
  if new.status = 'paused' then
    new.paused_at := now();
  end if;

  v_snap := coalesce(new.price_snapshot, '{}'::jsonb);
  v_source := case
    when coalesce((v_snap->>'trial')::boolean, false) then 'trial'
    when coalesce((v_snap->>'exception')::boolean, false)
         or new.payment_method = 'owner_exception' then 'grant'
    when new.upgraded_from_subscription_id is not null then 'upgrade'
    when new.downgraded_from_subscription_id is not null then 'downgrade'
    when coalesce(new.is_renewal, false) then 'renewal'
    else 'purchase' end;

  if v_source not in ('trial') and new.billing_cycle not in ('monthly', 'yearly') then
    raise exception 'دورة فوترة غير صالحة' using errcode = '22023';
  end if;
  v_list := case when new.billing_cycle = 'yearly'
                 then v_plan.price_yearly else v_plan.price_monthly end;
  if v_list is null then
    raise exception 'لا سعر معتمدًا لهذه الباقة' using errcode = '22023',
      hint = 'price_missing';
  end if;

  -- أي سعر قائمة مُدّعى يخالف المعتمد (سعر قديم) يُرفض صراحة.
  if nullif(v_snap->>'currency', '') is not null
     and nullif(v_snap->>'currency', '') <> 'EGP' then
    raise exception 'العملة المعتمدة هي الجنيه المصري فقط' using errcode = '42501',
      hint = 'old_price_rejected';
  end if;
  if (nullif(v_snap->>'list_price', '')::numeric is not null
        and nullif(v_snap->>'list_price', '')::numeric <> v_list)
     or (nullif(v_snap->>'to_price', '')::numeric is not null
        and nullif(v_snap->>'to_price', '')::numeric <> v_list)
     or (nullif(v_snap->>'plan_price_monthly', '')::numeric is not null
        and nullif(v_snap->>'plan_price_monthly', '')::numeric <> v_plan.price_monthly)
     or (nullif(v_snap->>'plan_price_yearly', '')::numeric is not null
        and nullif(v_snap->>'plan_price_yearly', '')::numeric <> v_plan.price_yearly) then
    raise exception 'سعر غير معتمد — الأسعار الحالية هي المعتمدة فقط'
      using errcode = '42501', hint = 'old_price_rejected';
  end if;

  if v_source in ('purchase', 'renewal') then
    if coalesce(nullif(v_snap->>'amount', '')::numeric,
                nullif(v_snap->>'price', '')::numeric) is not null
       and coalesce(nullif(v_snap->>'amount', '')::numeric,
                    nullif(v_snap->>'price', '')::numeric) <> v_list then
      raise exception 'سعر غير معتمد — الأسعار الحالية هي المعتمدة فقط'
        using errcode = '42501', hint = 'old_price_rejected';
    end if;
    v_amount := v_list;
    v_paid_total := v_list;
  elsif v_source in ('trial', 'grant') then
    if coalesce(nullif(v_snap->>'amount', '')::numeric, 0) <> 0 then
      raise exception 'التجربة والمنح بلا مبلغ محصَّل' using errcode = '42501',
        hint = 'old_price_rejected';
    end if;
    v_amount := 0;
    v_paid_total := 0;
  else
    -- ترقية/خفض: المصدر وسعره المدفوع من snapshot المصدر، والتاريخي
    -- fallback بسعر قائمته الحالي مُعلَّمًا — لا اختراع.
    select * into v_src from public.whatsapp_subscriptions
     where id = coalesce(new.upgraded_from_subscription_id,
                         new.downgraded_from_subscription_id);
    if v_src.id is null then
      raise exception 'الاشتراك المصدر غير موجود' using errcode = 'P0002';
    end if;
    v_src_snap := v_src.price_snapshot;
    v_from_price := coalesce(nullif(v_src_snap->>'list_price', '')::numeric,
                             nullif(v_src_snap->>'to_price', '')::numeric,
                             case when coalesce(v_src_snap->>'source', '') in ('purchase', 'renewal')
                                  then nullif(v_src_snap->>'amount', '')::numeric end,
                             public.plan_price(v_src.plan, coalesce(new.billing_cycle, v_src.billing_cycle)));
    v_src_paid := coalesce(nullif(v_src_snap->>'paid_total', '')::numeric,
                           case when coalesce(v_src_snap->>'source', '') in ('trial', 'grant')
                                then 0
                                when coalesce(v_src_snap->>'source', '') in ('purchase', 'renewal')
                                then nullif(v_src_snap->>'amount', '')::numeric
                                else nullif(v_src_snap->>'list_price', '')::numeric end);
    v_remaining := greatest(0, ceil(extract(epoch from (v_src.end_date - now())) / 86400))::int;
    v_cycle_days := greatest(1, round(extract(epoch from (v_src.end_date - v_src.start_date)) / 86400))::int;
    if v_source = 'upgrade' then
      if v_from_price is null or v_list <= v_from_price then
        raise exception 'هذه ليست ترقية إلى باقة أغلى' using errcode = '42501',
          hint = 'not_an_upgrade';
      end if;
      v_amount := round((v_list - v_from_price) * v_remaining::numeric / v_cycle_days, 2);
      new.upgrade_amount := v_amount;
      v_paid_total := case when v_src_paid is null then null
                           else v_src_paid + v_amount end;
    else
      v_amount := 0;
      v_paid_total := null;
    end if;
    v_snap := v_snap || jsonb_build_object(
      'from_plan', v_src.plan,
      'from_price', v_from_price,
      'from_historical_missing', v_src_snap is null,
      'remaining_days', v_remaining,
      'cycle_days', v_cycle_days,
      'price_difference', v_list - coalesce(v_from_price, v_list),
      'amount_due', v_amount,
      'next_renewal_price', v_list);
  end if;

  new.price_snapshot := v_snap || jsonb_build_object(
    'plan', new.plan,
    'amount', v_amount,
    'paid_total', v_paid_total,
    'list_price', v_list,
    'to_price', v_list,
    'plan_price_monthly', v_plan.price_monthly,
    'plan_price_yearly', v_plan.price_yearly,
    'currency', 'EGP',
    'period', coalesce(new.billing_cycle, 'trial'),
    'billing_cycle', new.billing_cycle,
    'captured_at', now(),
    'source', v_source,
    'historical_missing', false,
    'excluded_feature_keys', to_jsonb(public._t2_closed_feature_keys()));
  return new;
end;
$function$;
revoke all on function public._t2_enforce_price_snapshot() from public, anon, authenticated;

drop trigger if exists trg_t2_price_snapshot on public.whatsapp_subscriptions;
create trigger trg_t2_price_snapshot
  before insert or update on public.whatsapp_subscriptions
  for each row execute function public._t2_enforce_price_snapshot();

-- ── 4) الاستحقاق: القائم محفوظ، والجديد بلا مزايا مغلقة ────────────────────
-- owned_feature_keys كما في 024 + استبعاد مفاتيح الصف الجديد المغلقة.
create or replace function public.owned_feature_keys(p_user_id uuid default auth.uid())
returns text[]
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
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
       and not (coalesce(s.price_snapshot->'excluded_feature_keys', '[]'::jsonb)
                ? pf.feature_key)
  );
end;
$function$;
revoke all on function public.owned_feature_keys(uuid) from public, anon;
grant execute on function public.owned_feature_keys(uuid) to authenticated;

-- company_has_feature كما في 143 + الاستبعاد نفسه (التجاوزات الصريحة
-- company_feature_overrides باقية كما هي — منح مالك صريح لا بيع جديد).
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
       and pf.feature_key = p_feature_key
       and not (coalesce(s.price_snapshot->'excluded_feature_keys', '[]'::jsonb)
                ? pf.feature_key))
  or exists (
    select 1
      from public.company_feature_overrides o
     where o.company_id = public.current_company_id()
       and o.feature_key = p_feature_key
       and o.status = 'active'
       and (o.expires_at is null or o.expires_at > now())));
$function$;

-- D1: قارئات الحوكمة المركزية (177) والمالك (147) كانت تجمع plan_features
-- بلا شرط الاستبعاد، فتمنح فائقة جديدة واتساب/متجر عبرها. نفس أجسام
-- 177/147 حرفيًا + شرط excluded_feature_keys في مسار الباقة فقط؛
-- التجاوزات الصريحة company_feature_overrides باقية كما هي.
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
     and s.end_date > now()
     and not (coalesce(s.price_snapshot->'excluded_feature_keys', '[]'::jsonb)
              ? pf.feature_key);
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
               and pf.feature_key = p_feature_key
               and not (coalesce(s.price_snapshot->'excluded_feature_keys', '[]'::jsonb)
                        ? pf.feature_key))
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
       and pf.feature_key = p_feature_key
       and not (coalesce(s.price_snapshot->'excluded_feature_keys', '[]'::jsonb)
                ? pf.feature_key))
  or exists (
    select 1
      from public.company_feature_overrides o
     where o.company_id = p_company
       and o.feature_key = p_feature_key
       and (o.expires_at is null or o.expires_at > now()));
$$;
revoke all on function public._owner_company_has_feature(uuid, text) from public, anon, authenticated;

-- ── 5) قرّاء الاسترداد وفرق الترقية/الخفض من snapshot ──────────────────────
create or replace function public._refund_amount_paid(p_sub public.whatsapp_subscriptions)
returns numeric
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_info jsonb := public.subscription_price_snapshot_info(p_sub);
begin
  -- تجربة/منح/خفض لم يُحصَّل عنه مبلغ لهذه الفترة: لا fallback مخترع.
  if v_info->>'source' in ('trial', 'grant', 'downgrade') then
    return coalesce((v_info->>'paid_total')::numeric, 0);
  end if;
  return coalesce((v_info->>'paid_total')::numeric,
                  nullif((v_info->>'amount')::numeric, 0),
                  (v_info->>'fallback_amount')::numeric);
end;
$function$;
revoke all on function public._refund_amount_paid(public.whatsapp_subscriptions)
  from public, anon, authenticated;

-- عرض الترقية (019): الهدف القابل للبيع فقط، وسعر الحالي من snapshot
-- (grandfathering: الفرق على ما دفعه فعلًا)، والتاريخي fallback مُعلَّم.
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
  v_info       jsonb;
  v_owned      text[];
  v_offered    text[];
  v_added      text[];
  v_old_price  numeric;
  v_new_price  numeric;
  v_remaining  int;
  v_cycle      int;
  v_amount     numeric;
begin
  if v_uid is null then
    return jsonb_build_object('eligible', false, 'code', 'not_authenticated');
  end if;
  if not exists (select 1 from public.subscription_plans
                  where key = p_plan and is_active and is_sellable) then
    return jsonb_build_object('eligible', false, 'code', 'plan_not_sellable');
  end if;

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
  select coalesce(array_agg(f), '{}'::text[]) into v_offered
    from unnest(public.plan_feature_keys(p_plan)) f
   where not (f = any(public._t2_closed_feature_keys()));
  select coalesce(array_agg(f), '{}'::text[]) into v_added
    from unnest(v_offered) f where not (f = any(v_owned));
  if array_length(v_added, 1) is null then
    return jsonb_build_object('eligible', false, 'code', 'redundant');
  end if;

  v_info := public.subscription_price_snapshot_info(v_cur);
  v_old_price := coalesce((v_info->>'list_price')::numeric,
                          case when v_info->>'source' in ('purchase', 'renewal')
                               then (v_info->>'amount')::numeric end,
                          (v_info->>'fallback_amount')::numeric);
  v_new_price := public.plan_price(p_plan, v_cur.billing_cycle);
  if v_old_price is null or v_new_price is null then
    return jsonb_build_object('eligible', false, 'code', 'price_missing');
  end if;
  if v_new_price <= v_old_price then
    return jsonb_build_object('eligible', false, 'code', 'not_an_upgrade');
  end if;

  v_remaining := greatest(0, ceil (extract(epoch from (v_cur.end_date - now())) / 86400))::int;
  v_cycle     := greatest(1, round(extract(epoch from (v_cur.end_date - v_cur.start_date)) / 86400))::int;
  v_amount    := round((v_new_price - v_old_price) * v_remaining::numeric / v_cycle, 2);

  return jsonb_build_object(
    'eligible', true,
    'code', 'upgrade',
    'currency', 'EGP',
    'current', jsonb_build_object(
      'subscription_id', v_cur.id,
      'plan',            v_cur.plan,
      'plan_name_ar',    (select coalesce(name_ar, name, v_cur.plan) from public.subscription_plans where key = v_cur.plan),
      'billing_cycle',   v_cur.billing_cycle,
      'start_date',      v_cur.start_date,
      'end_date',        v_cur.end_date,
      'price',           v_old_price,
      'historical_missing', (v_info->>'historical_missing')::boolean,
      'fallback',        (v_info->>'fallback')::boolean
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

-- عرض الخفض (136) بنفس قواعد snapshot والإغلاق.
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
  v_info       jsonb;
  v_owned      text[];
  v_offered    text[];
  v_removed    text[];
  v_old_price  numeric;
  v_new_price  numeric;
  v_remaining  int;
  v_cycle      int;
begin
  if v_uid is null then
    return jsonb_build_object('eligible', false, 'code', 'not_authenticated');
  end if;
  if not exists (select 1 from public.subscription_plans
                  where key = p_plan and is_active and is_sellable) then
    return jsonb_build_object('eligible', false, 'code', 'plan_not_sellable');
  end if;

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

  v_info := public.subscription_price_snapshot_info(v_cur);
  v_old_price := coalesce((v_info->>'list_price')::numeric,
                          case when v_info->>'source' in ('purchase', 'renewal')
                               then (v_info->>'amount')::numeric end,
                          (v_info->>'fallback_amount')::numeric);
  v_new_price := public.plan_price(p_plan, v_cur.billing_cycle);
  if v_old_price is null or v_new_price is null then
    return jsonb_build_object('eligible', false, 'code', 'price_missing');
  end if;
  if v_new_price >= v_old_price then
    return jsonb_build_object('eligible', false, 'code', 'not_a_downgrade');
  end if;

  v_owned   := public.owned_feature_keys(v_uid);
  select coalesce(array_agg(f), '{}'::text[]) into v_offered
    from unnest(public.plan_feature_keys(p_plan)) f
   where not (f = any(public._t2_closed_feature_keys()));
  select coalesce(array_agg(f), '{}'::text[]) into v_removed
    from unnest(v_owned) f where not (f = any(v_offered));

  v_remaining := greatest(0, ceil (extract(epoch from (v_cur.end_date - now())) / 86400))::int;
  v_cycle     := greatest(1, round(extract(epoch from (v_cur.end_date - v_cur.start_date)) / 86400))::int;

  return jsonb_build_object(
    'eligible', true,
    'code', 'downgrade',
    'currency', 'EGP',
    'current', jsonb_build_object(
      'subscription_id', v_cur.id,
      'plan',            v_cur.plan,
      'plan_name_ar',    (select coalesce(name_ar, name, v_cur.plan) from public.subscription_plans where key = v_cur.plan),
      'billing_cycle',   v_cur.billing_cycle,
      'start_date',      v_cur.start_date,
      'end_date',        v_cur.end_date,
      'price',           v_old_price,
      'historical_missing', (v_info->>'historical_missing')::boolean,
      'fallback',        (v_info->>'fallback')::boolean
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

-- ── 6) بيانات الفاتورة من snapshot (111 + حقول snapshot) ───────────────────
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
  v_snap_info  jsonb;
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
  -- T2-2: مبلغ الفاتورة من price_snapshot الاشتراك، والتاريخي fallback مُعلَّم
  v_snap_info := case when v_sub.id is null then null
                      else public.subscription_price_snapshot_info(v_sub) end;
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
      'unit_price',   coalesce((v_snap_info->>'amount')::numeric, v_inv.subtotal),
      'line_total',   coalesce((v_snap_info->>'amount')::numeric, v_inv.subtotal))),
    'price_snapshot', v_snap_info,
    'historical_missing', coalesce((v_snap_info->>'historical_missing')::boolean, true)
  );
end;
$function$;

-- ── 7) تحقق ذاتي ────────────────────────────────────────────────────────────
do $$
begin
  if (select price_monthly from public.subscription_plans where key = 'support') <> 1599
     or (select price_yearly from public.subscription_plans where key = 'support') <> 15990
     or (select price_monthly from public.subscription_plans where key = 'ultimate') <> 2599
     or (select price_yearly from public.subscription_plans where key = 'ultimate') <> 25990 then
    raise exception 'T2-2: الأسعار المعتمدة غير مطبقة';
  end if;
  if exists (select 1 from public.subscription_plans
              where key in ('whatsapp', 'bundle', 'store')
                and (is_sellable or is_active)) then
    raise exception 'T2-2: باقة مغلقة ما زالت قابلة للبيع';
  end if;
  if not exists (select 1 from pg_trigger
                  where tgname = 'trg_t2_price_snapshot'
                    and tgrelid = 'public.whatsapp_subscriptions'::regclass
                    and not tgisinternal) then
    raise exception 'T2-2: محفّز snapshot غائب';
  end if;
  if not exists (select 1 from public.pi_settings
                  where id = true and pi_closed_at is not null) then
    raise exception 'T2/D2: ختم إغلاق Pi غائب';
  end if;
  if position('''gateway''' in pg_get_functiondef(
       'public.pi_settle_payment(text)'::regprocedure)) <> 0 then
    raise exception 'T2/D2: pi_settle_payment ما زالت تستخدم gateway';
  end if;
end $$;

commit;
