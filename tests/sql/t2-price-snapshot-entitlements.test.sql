-- ============================================================================
-- T2-2 price_snapshot + entitlements — Postgres معزول، بيانات اصطناعية فقط.
-- مخطط أدنى يحاكي الجداول/الدوال التي تلمسها migration
-- 20261224010000، وصفوف تاريخية تُزرع قبلها كما في الإنتاج.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
SET client_min_messages = warning;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('test.uid', true), '')::uuid $$;
create or replace function public.is_admin() returns boolean language sql stable as $$
  select coalesce(nullif(current_setting('test.admin', true), '')::boolean, false) $$;
create or replace function public.is_platform_staff() returns boolean language sql stable as $$ select true $$;
create or replace function public._feature_on(text) returns boolean language sql stable as $$ select false $$;
create or replace function public.current_company_id() returns uuid language sql stable as $$
  select nullif(current_setting('test.company', true), '')::uuid $$;
create or replace function public._ticket_private_to_company(uuid) returns boolean language sql stable as $$ select false $$;

create table public.subscription_plans (
  id uuid primary key default gen_random_uuid(), key text unique not null,
  name text not null, name_ar text, is_active boolean not null default true,
  sort_order int not null default 100, requires_company boolean not null default false,
  price_monthly numeric(14,2), price_yearly numeric(14,2),
  currency text not null default 'USD', audience text not null default 'company',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.plan_features (
  plan_id uuid not null references public.subscription_plans(id),
  feature_key text not null, enabled boolean not null default true,
  limits jsonb not null default '{}'::jsonb, primary key (plan_id, feature_key));
create table public.whatsapp_subscriptions (
  id uuid primary key default gen_random_uuid(), user_id uuid not null,
  ticket_id uuid, company_id uuid, plan text not null default 'whatsapp',
  status text default 'active', billing_cycle text,
  start_date timestamptz default now(), end_date timestamptz not null,
  duration_days int, is_renewal boolean not null default false,
  previous_end_date timestamptz, payment_method text, payment_reference text,
  upgraded_from_subscription_id uuid references public.whatsapp_subscriptions(id),
  downgraded_from_subscription_id uuid references public.whatsapp_subscriptions(id),
  upgrade_amount numeric(14,2), price_snapshot jsonb,
  paused_at timestamptz, refund_gift_granted_for_start timestamptz,
  reviewed_by uuid, reviewed_at timestamptz,
  created_at timestamptz default now(), updated_at timestamptz default now());
create table public.companies (
  id uuid primary key default gen_random_uuid(), user_id uuid,
  company_name text, commercial_registration_number text, tax_id text,
  address text, city text, status text default 'active',
  created_at timestamptz default now());
create table public.company_feature_overrides (
  id uuid primary key default gen_random_uuid(), company_id uuid,
  feature_key text, status text default 'active', expires_at timestamptz);
create table public.profiles (
  id uuid primary key, full_name text, username text, email text, phone text, role text,
  created_at timestamptz default now());
create table public.tickets (id uuid primary key default gen_random_uuid(),
  ticket_number text, user_id uuid, scope text default 'mad3oom_support',
  status text default 'open', last_updated_by uuid, last_updated_at timestamptz);
create table public.notifications (id uuid primary key default gen_random_uuid(),
  user_id uuid, title text, message text, type text, link text);
create table public.pi_settings (
  id boolean primary key default true check (id),
  payments_enabled boolean not null default false);
insert into public.pi_settings (id, payments_enabled) values (true, true);
create table public.pi_payments (
  id uuid primary key default gen_random_uuid(), pi_payment_id text unique not null,
  user_id uuid not null, plan_id uuid references public.subscription_plans(id),
  billing_cycle text, amount numeric(18,7) not null default 1, network text not null default 'testnet',
  status text not null default 'approved', txid text,
  approved_at timestamptz, completed_at timestamptz,
  subscription_id uuid, ticket_id uuid, settled_at timestamptz, settle_error text,
  created_at timestamptz not null default now());
create or replace function public.recompute_user_access(uuid) returns void
language sql as $$ select null::void $$;
create or replace function public.subscription_purchase_check(text, boolean, uuid)
returns jsonb language sql stable as $$ select '{"allowed":true}'::jsonb $$;
-- مرآة اصطناعية لـsubmit_subscription_request (069): تذكرة + طلب pending
-- بهوية العميل من claim، بنفس وسيلة الدفع الممررة — لاختبار pi_settle.
create or replace function public.submit_subscription_request(
  p_plan text, p_billing_cycle text, p_title text, p_desc text,
  p_is_renewal boolean default false, p_payment_method text default null,
  p_payment_reference text default null)
returns jsonb language plpgsql as $$
declare v_uid uuid := nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
        v_ticket uuid; v_sub uuid;
begin
  insert into public.tickets (user_id, status) values (v_uid, 'open') returning id into v_ticket;
  insert into public.whatsapp_subscriptions
    (user_id, ticket_id, plan, status, billing_cycle, start_date, end_date,
     duration_days, is_renewal, payment_method, payment_reference)
  values (v_uid, v_ticket, p_plan, 'pending', p_billing_cycle, now(),
          now() + case when p_billing_cycle='yearly' then interval '365 days' else interval '30 days' end,
          case when p_billing_cycle='yearly' then 365 else 30 end,
          coalesce(p_is_renewal,false), p_payment_method, p_payment_reference)
  returning id into v_sub;
  return jsonb_build_object('subscription_id', v_sub, 'ticket', jsonb_build_object('id', v_ticket));
end $$;
create table public.ticket_attachments (id uuid primary key default gen_random_uuid(),
  mime_type text);
create table public.accounting_invoices (
  id uuid primary key default gen_random_uuid(), ticket_id uuid,
  subscription_id uuid, user_id uuid, plan text, billing_cycle text,
  invoice_number text, issue_date date, due_date date, status text,
  subtotal numeric, tax_amount numeric, total numeric, currency text,
  public_token text, reply_id uuid, attachment_id uuid,
  created_at timestamptz default now());
create table public.advanced_settings (key text primary key, value jsonb);

create or replace function public.plan_feature_keys(p_plan_key text)
returns text[] language sql stable security definer set search_path to 'public' as $$
  select coalesce(array_agg(pf.feature_key order by pf.feature_key), '{}'::text[])
    from public.subscription_plans sp
    join public.plan_features pf on pf.plan_id = sp.id and pf.enabled = true
   where sp.key = p_plan_key $$;

create schema if not exists t;
create or replace function t.ok(p_cond boolean, p_name text) returns void
language plpgsql as $$ begin
  if p_cond is not true then raise exception 'FAIL %', p_name; end if;
end $$;
create or replace function t.fails(p_sql text, p_hint text, p_name text) returns void
language plpgsql as $$
declare v_hint text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v_hint := nullif(v_hint, '');
    if v_hint is distinct from p_hint then
      raise exception 'FAIL % (hint=% expected %)', p_name, v_hint, p_hint;
    end if;
    return;
  end;
  raise exception 'FAIL % (succeeded, expected %)', p_name, p_hint;
end $$;
create or replace function t.u(p text) returns uuid language sql immutable as $$
  select ('a0000000-0000-4000-8000-0000000000' || p)::uuid $$;

-- خطط بالأسعار القديمة كما قبل T2
insert into public.subscription_plans (key, name, name_ar, is_active, price_monthly, price_yearly, currency) values
  ('support','Advanced','الخطة المتقدمة',true,999,9999,'EGP'),
  ('ultimate','Ultimate','الخطة الفائقة',true,1999,19999,'EGP'),
  ('whatsapp','WhatsApp','واتساب',true,1299,12999,'EGP'),
  ('bundle','Bundle','الباقة الشاملة',true,2099,22999,'EGP'),
  ('store','Store','المتجر',false,null,null,'EGP');
insert into public.plan_features (plan_id, feature_key)
select sp.id, f.k from public.subscription_plans sp
cross join lateral (select unnest(case sp.key
  when 'support' then array['support_tickets','subdomain']
  when 'ultimate' then array['support_tickets','subdomain','unlimited_tickets','whatsapp_sender','shopify_integration','integrations_hub']
  when 'whatsapp' then array['whatsapp_sender']
  when 'bundle' then array['whatsapp_sender','unlimited_tickets']
  when 'store' then array['shopify_integration'] end) as k) f;

-- صفوف تاريخية قبل الـmigration
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days) values
  (t.u('01'),t.u('a1'),'whatsapp','active','monthly',now()-interval '10 days',now()+interval '20 days',30),
  (t.u('02'),t.u('a2'),'bundle','active','monthly',now()-interval '5 days',now()+interval '25 days',30),
  (t.u('03'),t.u('a3'),'support','active','monthly',now()-interval '15 days',now()+interval '15 days',30),
  (t.u('05'),t.u('a5'),'whatsapp','pending','monthly',now(),now()+interval '30 days',30);
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,price_snapshot) values
  (t.u('04'),t.u('a4'),'ultimate','active','monthly',now()-interval '10 days',now()+interval '20 days',30,
   '{"amount":1999,"currency":"EGP","billing_cycle":"monthly"}'::jsonb),
  (t.u('06'),t.u('a6'),'support','pending','monthly',now(),now()+interval '30 days',30,
   '{"amount":999,"currency":"EGP","billing_cycle":"monthly"}'::jsonb);
insert into public.companies (id,user_id,company_name) values (t.u('c1'),t.u('a1'),'شركة اصطناعية');
update public.whatsapp_subscriptions set company_id = t.u('c1') where id = t.u('01');
-- دفعات Pi قبل الإغلاق: مكتملة غير مسوّاة، ومعتمدة لم تكتمل بعد
insert into public.profiles (id, full_name, email, role) values (t.u('f0'),'مالك اصطناعي','owner@test','platform_owner');
insert into public.pi_payments (pi_payment_id, user_id, plan_id, billing_cycle, status, txid, approved_at, completed_at)
select 'pay-old-completed', t.u('b8'), id, 'monthly', 'completed', 'tx-old',
       now()-interval '2 days', now()-interval '2 days'
  from public.subscription_plans where key='support';
insert into public.pi_payments (pi_payment_id, user_id, plan_id, billing_cycle, status, approved_at)
select 'pay-old-approved', t.u('e1'), id, 'monthly', 'approved', now()-interval '2 days'
  from public.subscription_plans where key='ultimate';

\i migrations/20261224010000_t2_price_snapshot_entitlements.sql
\i migrations/20261224010000_t2_price_snapshot_entitlements.sql

-- ① الأسعار المعتمدة وإغلاق البيع في الجدول
do $$ begin
  perform t.ok((select price_monthly from subscription_plans where key='support')=1599
           and (select price_yearly from subscription_plans where key='support')=15990
           and (select price_monthly from subscription_plans where key='ultimate')=2599
           and (select price_yearly from subscription_plans where key='ultimate')=25990
           and (select bool_and(currency='EGP') from subscription_plans where key in ('support','ultimate')),
    '① أسعار معتمدة EGP');
  perform t.ok((select bool_and(is_sellable and is_active) from subscription_plans where key in ('support','ultimate'))
           and (select bool_and(not is_sellable and not is_active) from subscription_plans where key in ('whatsapp','bundle','store')),
    '① sellable للمتقدمة/الفائقة فقط');
  perform t.ok((select price_monthly from subscription_plans where key='whatsapp')=1299,
    '① سعر واتساب التاريخي باقٍ للـfallback المُعلَّم');
  raise notice 'PASS ① الأسعار المعتمدة وإغلاق البيع في الجدول';
end $$;
select t.fails($q$update subscription_plans set price_monthly=999 where key='support'$q$,
  null, '① قيد السعر المعتمد يرفض 999');
select t.fails($q$update subscription_plans set is_sellable=true where key='whatsapp'$q$,
  null, '① قيد sellable يرفض فتح واتساب');

-- ② شراء/تجديد: snapshot خادمي بمفاتيح موحدة
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,payment_method)
values (t.u('11'),t.u('b1'),'support','pending','monthly',now(),now()+interval '30 days',30,'bank_transfer');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,payment_method)
values (t.u('12'),t.u('b2'),'ultimate','pending','yearly',now(),now()+interval '365 days',365,'cash_wallet');
do $$ declare s jsonb;
begin
  select price_snapshot into s from whatsapp_subscriptions where id=t.u('11');
  perform t.ok(s->>'plan'='support' and (s->>'amount')::numeric=1599 and s->>'currency'='EGP'
           and s->>'period'='monthly' and s->>'source'='purchase'
           and (s->>'list_price')::numeric=1599 and s->>'captured_at' is not null,
    '② snapshot شراء بمفاتيح موحدة');
  perform t.ok((select (price_snapshot->>'amount')::numeric from whatsapp_subscriptions where id=t.u('12'))=25990,
    '② snapshot فائقة سنوي 25990');
  raise notice 'PASS ② snapshot الشراء خادميًا';
end $$;
update public.whatsapp_subscriptions set status='active' where id=t.u('11');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,is_renewal,previous_end_date,payment_method)
values (t.u('13'),t.u('b1'),'support','pending','monthly',now()+interval '30 days',now()+interval '60 days',30,true,now()+interval '30 days','bank_transfer');
do $$ begin
  perform t.ok((select price_snapshot->>'source' from whatsapp_subscriptions where id=t.u('13'))='renewal'
           and (select (price_snapshot->>'amount')::numeric from whatsapp_subscriptions where id=t.u('13'))=1599
           and (select (price_snapshot->>'amount')::numeric from whatsapp_subscriptions where id=t.u('11'))=1599,
    '② تجديد بسعر معتمد دون مساس الفترة الجارية');
  raise notice 'PASS ② التجديد وgrandfathering الفترة الجارية';
end $$;

-- ③ سعر قديم مرفوض في كل صوره
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,price_snapshot)
  values (t.u('b3'),'support','pending','monthly',now()+interval '30 days','{"amount":999}'::jsonb)$q$,
  'old_price_rejected','③ مبلغ 999 مرفوض');
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,price_snapshot)
  values (t.u('b3'),'ultimate','pending','monthly',now()+interval '30 days','{"to_price":1999}'::jsonb)$q$,
  'old_price_rejected','③ to_price قديم مرفوض');
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,price_snapshot)
  values (t.u('b3'),'support','pending','monthly',now()+interval '30 days','{"amount":1599,"currency":"USD"}'::jsonb)$q$,
  'old_price_rejected','③ عملة غير EGP مرفوضة');
do $$ begin raise notice 'PASS ③ الأسعار القديمة مرفوضة خادميًا'; end $$;

-- ④ إغلاق whatsapp/bundle/store/pi للجدد
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date)
  values (t.u('b4'),'whatsapp','pending','monthly',now()+interval '30 days')$q$,
  'plan_not_sellable','④ شراء واتساب جديد مرفوض');
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,is_renewal)
  values (t.u('a1'),'whatsapp','pending','monthly',now()+interval '30 days',true)$q$,
  'plan_not_sellable','④ تجديد واتساب كبيع جديد مرفوض');
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date)
  values (t.u('b4'),'bundle','active','monthly',now()+interval '30 days')$q$,
  'plan_not_sellable','④ شاملة جديدة مرفوضة');
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,price_snapshot)
  values (t.u('b4'),'store','active','monthly',now()+interval '30 days','{"exception":true,"amount":0}'::jsonb)$q$,
  'plan_not_sellable','④ منح متجر جديد مرفوض');
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,payment_method)
  values (t.u('b4'),'support','pending','monthly',now()+interval '30 days','gateway')$q$,
  'pi_not_available','④ gateway/Pi مرفوض');
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,payment_method)
  values (t.u('b4'),'support','pending','monthly',now()+interval '30 days','pi')$q$,
  'pi_not_available','④ pi مرفوض');
do $$ begin raise notice 'PASS ④ إغلاق whatsapp/bundle/store/pi للجدد'; end $$;

-- ⑤ الحق القائم يعمل حتى نهاية المدة، والجديد بلا مزايا مغلقة
do $$ begin
  perform t.ok('whatsapp_sender' = any(public.owned_feature_keys(t.u('a1'))), '⑤ واتساب قائم يعمل');
  perform t.ok('whatsapp_sender' = any(public.owned_feature_keys(t.u('a2'))), '⑤ شاملة قائمة تعمل');
  perform t.ok('whatsapp_sender' = any(public.owned_feature_keys(t.u('a4'))), '⑤ فائقة قائمة تحتفظ بواتساب');
  raise notice 'PASS ⑤ استحقاق قائم محفوظ حتى نهاية المدة';
end $$;
select set_config('test.company', t.u('c1')::text, false);
do $$ begin
  perform t.ok(public.company_has_feature('whatsapp_sender'), '⑤ company_has_feature للقائم');
end $$;
select set_config('test.company', '', false);
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,payment_method)
values (t.u('14'),t.u('b5'),'ultimate','active','monthly',now(),now()+interval '30 days',30,'bank_transfer');
do $$ begin
  perform t.ok(not ('whatsapp_sender' = any(public.owned_feature_keys(t.u('b5'))))
           and not ('shopify_integration' = any(public.owned_feature_keys(t.u('b5'))))
           and 'unlimited_tickets' = any(public.owned_feature_keys(t.u('b5'))),
    '⑤ فائقة جديدة بلا تفعيل واتساب/متجر');
  raise notice 'PASS ⑤ لا تفعيل واتساب/متجر لعميل جديد';
end $$;

-- ⑥ ترقية/خفض من snapshot
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,upgraded_from_subscription_id,payment_method)
values (t.u('15'),t.u('a3'),'ultimate','pending','monthly',now()-interval '15 days',now()+interval '15 days',30,t.u('03'),'bank_transfer');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,upgraded_from_subscription_id,payment_method)
values (t.u('16'),t.u('b1'),'ultimate','pending','monthly',now(),now()+interval '30 days',30,t.u('11'),'bank_transfer');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,downgraded_from_subscription_id,is_renewal)
values (t.u('17'),t.u('b5'),'support','pending','monthly',now()+interval '30 days',now()+interval '60 days',30,t.u('14'),true);
do $$ declare s jsonb;
begin
  select price_snapshot into s from whatsapp_subscriptions where id=t.u('15');
  perform t.ok(s->>'source'='upgrade' and (s->>'from_historical_missing')::boolean
           and s->'paid_total' = 'null'::jsonb
           and (s->>'amount')::numeric between 490 and 510,
    '⑥ ترقية من تاريخي: فرق fallback مُعلَّم بلا paid_total مخترع');
  select price_snapshot into s from whatsapp_subscriptions where id=t.u('16');
  perform t.ok((s->>'amount')::numeric between 990 and 1010
           and (s->>'paid_total')::numeric between 2589 and 2609
           and (select upgrade_amount from whatsapp_subscriptions where id=t.u('16'))=(s->>'amount')::numeric,
    '⑥ ترقية من snapshot: فرق وpaid_total خادميان');
  select price_snapshot into s from whatsapp_subscriptions where id=t.u('17');
  perform t.ok(s->>'source'='downgrade' and (s->>'amount')::numeric=0
           and (s->>'next_renewal_price')::numeric=1599,
    '⑥ خفض بلا مبلغ وسعر تجديد معتمد');
  raise notice 'PASS ⑥ snapshot الترقية والخفض';
end $$;
select set_config('test.uid', t.u('a3')::text, false);
do $$ declare q jsonb;
begin
  q := public.subscription_upgrade_quote('ultimate');
  perform t.ok((q->>'eligible')::boolean and (q->'current'->>'historical_missing')::boolean
           and (q->>'amount_due')::numeric between 490 and 510 and q->>'currency'='EGP',
    '⑥ عرض ترقية من snapshot/fallback مُعلَّم');
  perform t.ok(public.subscription_upgrade_quote('whatsapp')->>'code'='plan_not_sellable',
    '⑥ عرض ترقية لواتساب مغلق');
  perform t.ok(public.subscription_downgrade_quote('bundle')->>'code'='plan_not_sellable',
    '⑥ عرض خفض لشاملة مغلق');
end $$;
select set_config('test.uid', '', false);

-- ⑦ تجربة ومنح
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,price_snapshot)
values (t.u('18'),t.u('b6'),'ultimate','active',null,now(),now()+interval '3 days',3,
  '{"trial":true,"trial_days":3,"amount":0,"currency":"EGP","plan_price_monthly":2599,"plan_price_yearly":25990}'::jsonb);
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,duration_days,payment_method,price_snapshot)
values (t.u('19'),t.u('b7'),'support','active','monthly',now(),now()+interval '30 days',30,'owner_exception',
  '{"exception":true,"amount":0,"currency":"EGP"}'::jsonb);
do $$ begin
  perform t.ok((select price_snapshot->>'source' from whatsapp_subscriptions where id=t.u('18'))='trial'
           and (select (price_snapshot->>'amount')::numeric from whatsapp_subscriptions where id=t.u('18'))=0
           and (select price_snapshot->>'period' from whatsapp_subscriptions where id=t.u('18'))='trial'
           and not ('whatsapp_sender' = any(public.owned_feature_keys(t.u('b6')))),
    '⑦ تجربة فائقة بلا مبلغ وبلا واتساب');
  perform t.ok((select price_snapshot->>'source' from whatsapp_subscriptions where id=t.u('19'))='grant'
           and (select (price_snapshot->>'paid_total')::numeric from whatsapp_subscriptions where id=t.u('19'))=0,
    '⑦ منح بلا مبلغ');
  raise notice 'PASS ⑦ snapshot التجربة والمنح';
end $$;

-- ⑧ عدم قابلية التعديل وحراس التفعيل
select t.fails($q$update whatsapp_subscriptions
  set price_snapshot = price_snapshot || '{"amount":1}'::jsonb where id=t.u('11')$q$,
  'price_snapshot_immutable','⑧ تعديل amount مرفوض');
select t.fails($q$update whatsapp_subscriptions set price_snapshot=null where id=t.u('11')$q$,
  'price_snapshot_immutable','⑧ حذف snapshot مرفوض');
select t.fails($q$update whatsapp_subscriptions
  set price_snapshot='{"amount":999}'::jsonb where id=t.u('03')$q$,
  'historical_snapshot_invented','⑧ اختراع snapshot تاريخي مرفوض');
select t.fails($q$update whatsapp_subscriptions set plan='whatsapp' where id=t.u('11')$q$,
  'plan_change_forbidden','⑧ تغيير باقة قائم مرفوض');
select t.fails($q$update whatsapp_subscriptions set billing_cycle='yearly' where id=t.u('11')$q$,
  'billing_cycle_change_forbidden','⑧ تغيير دورة قائم مرفوض');
select t.fails($q$update whatsapp_subscriptions set status='active' where id=t.u('05')$q$,
  'plan_not_sellable','⑧ تفعيل طلب واتساب معلّق مرفوض');
select t.fails($q$update whatsapp_subscriptions set status='active' where id=t.u('06')$q$,
  'old_price_rejected','⑧ تفعيل طلب بسعر قديم مرفوض');
update public.whatsapp_subscriptions
   set price_snapshot = price_snapshot || '{"paused_at":"2026-12-23T00:00:00Z"}'::jsonb
 where id=t.u('11');
update public.whatsapp_subscriptions set status='paused' where id=t.u('01');
update public.whatsapp_subscriptions
   set status='active', end_date=end_date+interval '30 seconds' where id=t.u('01');
do $$ begin
  perform t.ok((select status from whatsapp_subscriptions where id=t.u('01'))='active',
    '⑧ استئناف واتساب قائم بتعويض إيقاف محدود مسموح');
  raise notice 'PASS ⑧ ثبات snapshot وحراس التفعيل';
end $$;
select t.fails($q$update whatsapp_subscriptions
  set end_date=end_date+interval '30 days' where id=t.u('02')$q$,
  'plan_not_sellable','⑧ تمديد شاملة قائمة كفترة جديدة مرفوض');

-- ⑨ القرّاء: تاريخي مُعلَّم، استرداد، سعر باقتك، فاتورة
do $$ declare i jsonb; r public.whatsapp_subscriptions;
begin
  select * into r from whatsapp_subscriptions where id=t.u('03');
  i := public.subscription_price_snapshot_info(r);
  perform t.ok((i->>'historical_missing')::boolean and i->'amount'='null'::jsonb
           and (i->>'fallback_amount')::numeric=1599 and (i->>'fallback')::boolean,
    '⑨ تاريخي NULL مُعلَّم لا مخترع');
  perform t.ok(public._refund_amount_paid(r)=1599, '⑨ استرداد تاريخي fallback مُعلَّم');
  select * into r from whatsapp_subscriptions where id=t.u('04');
  perform t.ok(public._refund_amount_paid(r)=1999, '⑨ استرداد grandfathered بسعره المدفوع');
  select * into r from whatsapp_subscriptions where id=t.u('18');
  perform t.ok(public._refund_amount_paid(r)=0, '⑨ استرداد تجربة صفر بلا اختراع');
  select * into r from whatsapp_subscriptions where id=t.u('16');
  perform t.ok(public._refund_amount_paid(r) between 2589 and 2609, '⑨ استرداد ترقية بـpaid_total');
  raise notice 'PASS ⑨ قارئ الاسترداد والتاريخي';
end $$;
select set_config('test.uid', t.u('b5')::text, false);
do $$ declare i jsonb;
begin
  i := public.my_subscription_price_snapshot();
  perform t.ok((i->>'amount')::numeric=2599 and i->>'currency'='EGP'
           and not (i->>'historical_missing')::boolean, '⑨ سعر باقتك من snapshot');
end $$;
select set_config('test.uid', '', false);
insert into public.tickets (id,ticket_number,user_id) values (t.u('d1'),'T-1',t.u('b5')),(t.u('d2'),'T-2',t.u('a3'));
insert into public.profiles (id,full_name,email) values (t.u('b5'),'اصطناعي','b5@test'),(t.u('a3'),'اصطناعي','a3@test');
insert into public.accounting_invoices (ticket_id,subscription_id,user_id,plan,billing_cycle,invoice_number,subtotal,total,currency,public_token)
values (t.u('d1'),t.u('14'),t.u('b5'),'ultimate','monthly','INV-1',2599,2599,'EGP','tok1'),
       (t.u('d2'),t.u('03'),t.u('a3'),'support','monthly','INV-2',999,999,'EGP','tok2');
do $$ declare d jsonb;
begin
  d := public.ticket_invoice_document(t.u('d1'));
  perform t.ok((d->'items'->0->>'unit_price')::numeric=2599
           and not (d->>'historical_missing')::boolean, '⑨ فاتورة من snapshot');
  d := public.ticket_invoice_document(t.u('d2'));
  perform t.ok((d->>'historical_missing')::boolean
           and (d->'price_snapshot'->>'fallback_amount')::numeric=1599,
    '⑨ فاتورة تاريخية مُعلَّمة');
  raise notice 'PASS ⑨ بيانات الفاتورة من snapshot';
end $$;

-- ⑩ D1: قارئات مركزية/مالك تحترم الاستبعاد، والقائم محفوظ
insert into public.companies (id,user_id,company_name) values
  (t.u('c2'),t.u('a4'),'شركة فائقة قائمة'), (t.u('c3'),t.u('b5'),'شركة فائقة جديدة');
do $$ begin
  perform t.ok(not ('whatsapp_sender' = any(public.central_owned_feature_keys(t.u('b5'))))
           and not ('shopify_integration' = any(public.central_owned_feature_keys(t.u('b5'))))
           and 'unlimited_tickets' = any(public.central_owned_feature_keys(t.u('b5'))),
    '⑩ D1 central_owned: فائقة جديدة بلا واتساب/متجر');
  perform t.ok('whatsapp_sender' = any(public.central_owned_feature_keys(t.u('a4')))
           and 'whatsapp_sender' = any(public.central_owned_feature_keys(t.u('a1'))),
    '⑩ D1 central_owned: حق قائم محفوظ');
  perform t.ok(not public.central_company_has_feature(t.u('c3'), 'whatsapp_sender')
           and not public.central_company_has_feature(t.u('c3'), 'shopify_integration')
           and public.central_company_has_feature(t.u('c3'), 'unlimited_tickets'),
    '⑩ D1 central_company: فائقة جديدة بلا واتساب/متجر');
  perform t.ok(public.central_company_has_feature(t.u('c2'), 'whatsapp_sender')
           and public.central_company_has_feature(t.u('c1'), 'whatsapp_sender'),
    '⑩ D1 central_company: حق قائم محفوظ');
  perform t.ok(not public._owner_company_has_feature(t.u('c3'), 'whatsapp_sender')
           and not public._owner_company_has_feature(t.u('c3'), 'integrations_hub')
           and public._owner_company_has_feature(t.u('c3'), 'unlimited_tickets'),
    '⑩ D1 _owner: فائقة جديدة بلا واتساب/متجر');
  perform t.ok(public._owner_company_has_feature(t.u('c2'), 'whatsapp_sender')
           and public._owner_company_has_feature(t.u('c1'), 'whatsapp_sender'),
    '⑩ D1 _owner: حق قائم محفوظ');
  raise notice 'PASS ⑩ D1 القارئات المركزية والمالك';
end $$;

-- ⑪ D2: تسوية Pi قبل الإغلاق تعمل، وبيع Pi جديد وgateway مرفوضان
do $$ declare r jsonb;
begin
  perform t.ok((select pi_closed_at is not null from pi_settings where id=true),
    '⑪ D2 ختم إغلاق Pi موجود');
  r := public.pi_settle_payment('pay-old-completed');
  perform t.ok(r->>'status'='settled'
           and (select status='active' and payment_method='pi'
                       and (price_snapshot->>'amount')::numeric=1599
                  from whatsapp_subscriptions where id=(r->>'subscription_id')::uuid),
    '⑪ D2 دفعة مكتملة قبل الإغلاق تُسوّى وتُفعَّل بـpi');
  perform t.ok(public.pi_settle_payment('pay-old-completed')->>'status'='already_settled',
    '⑪ D2 التسوية idempotent');
  raise notice 'PASS ⑪ D2 تسوية مكتملة قبل الإغلاق';
end $$;
update public.pi_payments set status='completed', completed_at=now(), txid='tx-late'
 where pi_payment_id='pay-old-approved';
do $$ declare r jsonb;
begin
  r := public.pi_settle_payment('pay-old-approved');
  perform t.ok(r->>'status'='settled'
           and not ('whatsapp_sender' = any(public.owned_feature_keys(t.u('e1')))),
    '⑪ D2 معتمدة قبل الإغلاق واكتملت بعده تُسوّى بلا واتساب للفائقة الجديدة');
  raise notice 'PASS ⑪ D2 اعتماد قبل الإغلاق يكتمل بعده';
end $$;
insert into public.pi_payments (pi_payment_id, user_id, plan_id, billing_cycle, status, txid, approved_at, completed_at)
select 'pay-new-sale', t.u('e2'), id, 'monthly', 'completed', 'tx-new', now(), now()
  from public.subscription_plans where key='support';
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,payment_method,payment_reference)
  values (t.u('e2'),'support','pending','monthly',now()+interval '30 days','pi','Pi Network · payment pay-new-sale · txid tx-new')$q$,
  'pi_not_available','⑪ D2 بيع Pi جديد باعتماد بعد الإغلاق مرفوض');
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date,payment_method,payment_reference)
  values (t.u('b8'),'support','pending','monthly',now()+interval '30 days','pi','Pi Network · payment pay-old-completed · txid tx-old')$q$,
  'pi_not_available','⑪ D2 دفعة مسوّاة لا تُستخدم ثانية');
select set_config('test.uid', t.u('e3')::text, false);
select t.fails($q$select public.request_subscription_purchase('support','monthly',null,false,'gateway','ref')$q$,
  null,'⑪ D2 gateway خارج قيم RPC الشراء');
select t.fails($q$select public.request_subscription_purchase('support','monthly',null,false,'pi','ref')$q$,
  'pi_not_available','⑪ D2 pi بلا إثبات تسوية مرفوضة في المحفّز');
do $$ declare r jsonb;
begin
  r := public.request_subscription_purchase('support','monthly',null,false,'bank_transfer','ref-e3');
  perform t.ok(r->>'status'='pending', '⑪ D2 شراء تحويل عادي يعمل');
end $$;
select set_config('test.uid', '', false);
do $$ begin raise notice 'PASS ⑪ D2 بيع Pi جديد وgateway مغلقان'; end $$;

-- ⑫ D4: أبواب المحفّز — قلب expired وتمديد active
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,payment_method)
values (t.u('21'),t.u('e4'),'support','expired','monthly',now(),now()+interval '30 days','gateway');
select t.fails($q$update whatsapp_subscriptions set status='active' where id=t.u('21')$q$,
  'pi_not_available','⑫ D4 expired بـgateway لا يُقلب active');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,payment_method,price_snapshot)
values (t.u('22'),t.u('e4'),'ultimate','expired','monthly',now(),now()+interval '30 days','bank_transfer',
        '{"amount":1999,"currency":"EGP","billing_cycle":"monthly"}'::jsonb);
select t.fails($q$update whatsapp_subscriptions set status='active' where id=t.u('22')$q$,
  'old_price_rejected','⑫ D4 expired بسعر قديم لا يُقلب active');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date)
values (t.u('23'),t.u('e4'),'whatsapp','expired','monthly',now(),now()+interval '30 days');
select t.fails($q$update whatsapp_subscriptions set status='active' where id=t.u('23')$q$,
  'plan_not_sellable','⑫ D4 expired واتساب لا يُقلب active');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,payment_method)
values (t.u('24'),t.u('e4'),'support','expired','monthly',now(),now()+interval '30 days','bank_transfer');
select t.fails($q$update whatsapp_subscriptions set status='active' where id=t.u('24')$q$,
  'historical_snapshot_missing','⑫ D4 expired بلا snapshot لا يُقلب active');
select t.fails($q$update whatsapp_subscriptions set status='paused', paused_at=now()-interval '30 days' where id=t.u('24')$q$,
  'pause_forbidden','⑫ D4 expired لا يمر عبر paused');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,payment_method,price_snapshot)
values (t.u('25'),t.u('e4'),'support','cancelled','monthly',now(),now()+interval '30 days','bank_transfer',
        '{"amount":1599,"list_price":1599,"source":"purchase","currency":"EGP"}'::jsonb);
update public.whatsapp_subscriptions set status='active' where id=t.u('25');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,payment_method)
values (t.u('26'),t.u('e4'),'support','rejected','monthly',now(),now()+interval '30 days','bank_transfer');
select t.fails($q$update whatsapp_subscriptions set status='active' where id=t.u('26')$q$,
  'reactivation_forbidden','⑫ D4 rejected لا يُعاد تفعيله');
select t.fails($q$update whatsapp_subscriptions set status='active', end_date=end_date+interval '30 days' where id=t.u('24')$q$,
  'reactivation_forbidden','⑫ D4 قلب expired مع تمديد مرفوض');
do $$ begin
  perform t.ok((select status from whatsapp_subscriptions where id=t.u('25'))='active',
    '⑫ D4 cancelled بسعر معتمد وsnapshot يُفعَّل بنفس end_date');
  raise notice 'PASS ⑫ D4 فحوص التفعيل من أي حالة سابقة';
end $$;
select t.fails($q$update whatsapp_subscriptions set end_date=end_date+interval '30 days' where id=t.u('11')$q$,
  'end_date_extension_forbidden','⑫ D4 تمديد active قابل للبيع بلا صف جديد مرفوض');
insert into public.whatsapp_subscriptions (id,user_id,plan,status,billing_cycle,start_date,end_date,payment_method)
values (t.u('30'),t.u('e5'),'support','active','monthly',now(),now()+interval '30 days','bank_transfer');
select t.fails($q$update whatsapp_subscriptions set status='expired', end_date=end_date+interval '30 days' where id=t.u('30')$q$,
  'end_date_extension_forbidden','⑫ D4 تمديد مقنّع مع تغيير الحالة مرفوض');
update public.whatsapp_subscriptions set status='paused' where id=t.u('30');
select t.fails($q$update whatsapp_subscriptions set paused_at=now()-interval '30 days' where id=t.u('30')$q$,
  'pause_forbidden','⑫ D4 تزوير paused_at أثناء الإيقاف مرفوض');
select t.fails($q$update whatsapp_subscriptions set status='active', paused_at=null, end_date=end_date+interval '30 days' where id=t.u('30')$q$,
  'end_date_extension_forbidden','⑫ D4 استئناف بتمديد فوق التعويض مرفوض');
update public.whatsapp_subscriptions
   set status='active', paused_at=null, end_date=end_date+interval '30 seconds' where id=t.u('30');
do $$ begin
  perform t.ok((select status from whatsapp_subscriptions where id=t.u('30'))='active',
    '⑫ D4 استئناف بتعويض مدة الإيقاف يعمل');
  raise notice 'PASS ⑫ D4 تمديد active/paused محروس';
end $$;
update public.whatsapp_subscriptions set status='active' where id=t.u('12');
update public.whatsapp_subscriptions
   set end_date=end_date+interval '14 days', refund_gift_granted_for_start=start_date
 where id=t.u('12');
select t.fails($q$update whatsapp_subscriptions
  set end_date=end_date+interval '14 days', refund_gift_granted_for_start=start_date where id=t.u('12')$q$,
  'end_date_extension_forbidden','⑫ D4 هدية 142 ثانية لنفس المدة مرفوضة');
do $$ begin raise notice 'PASS ⑫ D4 هدية 142 مرة واحدة محدودة'; end $$;

-- ⑬ تراجع ثم إعادة تطبيق
\i migrations/_rollback/20261224010000_t2_price_snapshot_entitlements_rollback.sql
do $$ begin
  perform t.ok((select price_monthly from subscription_plans where key='support')=999
           and not exists (select 1 from information_schema.columns
                            where table_name='subscription_plans' and column_name='is_sellable')
           and not exists (select 1 from pg_trigger where tgname='trg_t2_price_snapshot')
           and not exists (select 1 from information_schema.columns
                            where table_name='pi_settings' and column_name='pi_closed_at')
           and to_regprocedure('public.central_owned_feature_keys(uuid)') is not null
           and position('gateway' in pg_get_functiondef('public.pi_settle_payment(text)'::regprocedure)) > 0,
    '⑬ تراجع يعيد الأسعار القديمة ويزيل المحفّز وختم Pi ويستعيد gateway');
  raise notice 'PASS ⑬ التراجع';
end $$;
insert into public.whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date)
values (t.u('b9'),'whatsapp','pending','monthly',now()+interval '30 days');
delete from public.whatsapp_subscriptions where user_id=t.u('b9');
\i migrations/20261224010000_t2_price_snapshot_entitlements.sql
do $$ begin
  perform t.ok((select price_monthly from subscription_plans where key='ultimate')=2599,
    '⑬ إعادة تطبيق تعيد السعر المعتمد');
  raise notice 'PASS ⑬ إعادة التطبيق بعد التراجع';
end $$;
select t.fails($q$insert into whatsapp_subscriptions (user_id,plan,status,billing_cycle,end_date)
  values (t.u('b9'),'whatsapp','pending','monthly',now()+interval '30 days')$q$,
  'plan_not_sellable','⑬ الإغلاق عاد بعد إعادة التطبيق');

select 'ALL PASS t2-price-snapshot-entitlements';
