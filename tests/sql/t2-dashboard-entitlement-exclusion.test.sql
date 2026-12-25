-- ============================================================================
-- B1: get_my_company_dashboard + تشخيصا مالك 119 يحترمان
-- excluded_feature_keys — Postgres معزول، بيانات اصطناعية فقط.
-- مخطط أدنى يحاكي الجداول/الدوال التي تلمسها الدوال الثلاث.
-- التشغيل من جذر الـsnapshot:
--   psql -v ON_ERROR_STOP=1 -f tests/sql/t2-dashboard-entitlement-exclusion.test.sql
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
SET client_min_messages = warning;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('test.uid', true), '')::uuid $$;
create or replace function public.company_staff_role() returns text language sql stable as $$
  select nullif(current_setting('test.role', true), '') $$;
create or replace function public.current_company_id() returns uuid language sql stable as $$
  select nullif(current_setting('test.company', true), '')::uuid $$;
create or replace function public._feature_on(text) returns boolean language sql stable as $$ select false $$;
create or replace function public._owner_require() returns void language sql stable as $$ select null::void $$;

create schema if not exists t;
create or replace function t.ok(p_cond boolean, p_name text) returns void
language plpgsql as $$ begin
  if p_cond is not true then raise exception 'FAIL: %', p_name; end if;
  raise notice 'ok - %', p_name;
end $$;
create or replace function t.u(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-' || lpad(p, 12, '0'))::uuid $$;
-- مفاتيح امتيازات اللوحة مرتبة، وgranted_by لمفتاح بعينه
create or replace function t.keys(p_dash jsonb) returns text[] language sql immutable as $$
  select coalesce(array_agg(e->>'feature_key' order by e->>'feature_key'), '{}'::text[])
    from jsonb_array_elements(coalesce(p_dash->'entitlements', '[]'::jsonb)) e $$;
create or replace function t.granted(p_dash jsonb, p_key text) returns jsonb language sql immutable as $$
  select e->'granted_by' from jsonb_array_elements(coalesce(p_dash->'entitlements', '[]'::jsonb)) e
   where e->>'feature_key' = p_key $$;
create or replace function t.as_company(p_company text, p_role text) returns jsonb
language plpgsql as $$ begin
  perform set_config('test.uid', t.u('f' || p_company)::text, false);
  perform set_config('test.role', p_role, false);
  perform set_config('test.company', t.u('c' || p_company)::text, false);
  return public.get_my_company_dashboard();
end $$;

create table public.companies (
  id uuid primary key, user_id uuid, company_name text,
  commercial_registration_number text, commercial_registration_expiry date,
  company_email text, company_phone text, address text, city text,
  country text, website text, industry text, tax_id text,
  status text default 'active', account_kind text default 'company',
  created_at timestamptz default now());
create table public.subscription_plans (
  id uuid primary key, key text unique not null, name text, name_ar text,
  is_active boolean default true, price_monthly numeric, price_yearly numeric,
  currency text default 'EGP', audience text default 'company');
create table public.plan_features (
  plan_id uuid not null references public.subscription_plans(id),
  feature_key text not null, enabled boolean not null default true,
  limits jsonb not null default '{}'::jsonb, primary key (plan_id, feature_key));
create table public.feature_flags (
  key text primary key, name text, name_ar text, description text);
create table public.whatsapp_subscriptions (
  id uuid primary key default gen_random_uuid(), user_id uuid not null,
  company_id uuid, plan text not null, status text default 'active',
  billing_cycle text default 'monthly', start_date timestamptz default now(),
  end_date timestamptz not null, cancel_at_period_end boolean default false,
  price_snapshot jsonb);
create table public.company_feature_overrides (
  company_id uuid, feature_key text, status text default 'active',
  expires_at timestamptz);
create table public.ihub_providers (
  key text primary key, enabled boolean, release_stage text, capabilities jsonb);
create table public.ihub_connections (
  id uuid primary key default gen_random_uuid(), company_id uuid,
  provider text, status text, external_account_id text, account_label text,
  granted_scopes text[] default '{}', last_sync_status text,
  last_error_code text, last_sync_at timestamptz, last_error_at timestamptz,
  last_success_at timestamptz, last_sync_error_code text,
  created_at timestamptz default now());
create table public.ihub_credentials (connection_id uuid, token_expires_at timestamptz);
create table public.ihub_webhook_events (
  connection_id uuid, status text, received_at timestamptz default now());
create table public.ihub_sync_jobs (
  connection_id uuid, status text, created_at timestamptz default now());
create table public.ihub_compliance_requests (
  connection_id uuid, provider text, status text,
  received_at timestamptz default now());
create table public.plan_ticket_quotas (plan_key text primary key);
create table public.company_account_requests (account_kind text, status text);

-- الباقات: ultimate تحمل المفاتيح المغلقة الثمانية مفعّلة (كما حيًا قبل T2)
-- + مفاتيح دعم مشروعة؛ bundle قائمة تحمل واتساب/متجر.
insert into public.subscription_plans (id, key, name, name_ar) values
  (t.u('91'), 'ultimate', 'Ultimate', 'الفائقة'),
  (t.u('92'), 'bundle', 'Bundle', 'الشاملة'),
  (t.u('93'), 'store', 'Store', 'المتاجر');
insert into public.plan_features (plan_id, feature_key)
select t.u('91'), k from unnest(array[
  'support_tickets','api_tokens',
  'whatsapp_sender','whatsapp_autoreply','whatsapp_campaigns','whatsapp_wallet',
  'integrations_hub','shopify_integration','store_support','shopify_management']) k;
insert into public.plan_features (plan_id, feature_key)
select t.u('92'), k from unnest(array['support_tickets','whatsapp_sender','store_support','shopify_integration']) k;

-- الشركات: a=فائقة جديدة مستبعدة، b=شاملة قائمة بلا snapshot،
-- c=فائقة قائمة بلا snapshot، d=فائقة جديدة + شاملة قائمة، e=شاملة منتهية
insert into public.companies (id, user_id, company_name) values
  (t.u('ca'), t.u('fa'), 'A'), (t.u('cb'), t.u('fb'), 'B'),
  (t.u('cc'), t.u('fc'), 'C'), (t.u('cd'), t.u('fd'), 'D'),
  (t.u('ce'), t.u('fe'), 'E');

-- snapshot الفائقة الجديدة كما يختمه T2 (المفاتيح المغلقة الثمانية)
-- (قيمة حرفية هنا حتى لا يعتمد الاختبار على ترتيب تطبيق T2)
insert into public.whatsapp_subscriptions (user_id, company_id, plan, end_date, price_snapshot) values
  (t.u('fa'), t.u('ca'), 'ultimate', now() + interval '30 days',
   '{"excluded_feature_keys":["whatsapp_sender","whatsapp_autoreply","whatsapp_campaigns","whatsapp_wallet","integrations_hub","shopify_integration","store_support","shopify_management"]}'::jsonb),
  (t.u('fb'), t.u('cb'), 'bundle',   now() + interval '30 days', null),
  (t.u('fc'), t.u('cc'), 'ultimate', now() + interval '30 days', null),
  (t.u('fd'), t.u('cd'), 'ultimate', now() + interval '30 days',
   '{"excluded_feature_keys":["whatsapp_sender","whatsapp_autoreply","whatsapp_campaigns","whatsapp_wallet","integrations_hub","shopify_integration","store_support","shopify_management"]}'::jsonb),
  (t.u('fd'), t.u('cd'), 'bundle',   now() + interval '30 days', null);
insert into public.whatsapp_subscriptions (user_id, company_id, plan, status, start_date, end_date) values
  (t.u('fe'), t.u('ce'), 'bundle', 'active', now() - interval '60 days', now() - interval '1 day');

insert into public.ihub_providers values ('shopify', true, 'ga', '{}'::jsonb);
insert into public.ihub_connections (company_id, provider, status) values
  (t.u('ca'), 'shopify', 'active'), (t.u('cb'), 'shopify', 'active');

-- التطبيق مرتين (idempotent)
\i migrations/20261225180000_t2_dashboard_entitlement_exclusion.sql
\i migrations/20261225180000_t2_dashboard_entitlement_exclusion.sql

do $$ declare d jsonb; o jsonb; begin
  -- ① فائقة جديدة: لا مفاتيح مغلقة، المشروع باقٍ وممنوح من ultimate
  d := t.as_company('a', 'admin');
  perform t.ok(t.keys(d) = array['api_tokens','support_tickets'],
    '① ultimate جديد: الامتيازات api_tokens+support_tickets فقط، بلا واتساب/متجر/تكاملات');
  perform t.ok(t.granted(d, 'support_tickets') = '["ultimate"]'::jsonb,
    '① granted_by يسمّي ultimate للمفتاح المشروع');
  -- فرع غير الأدمن (viewer) بنفس الاستبعاد وبلا granted_by
  d := t.as_company('a', 'agent');
  perform t.ok(t.keys(d) = array['api_tokens','support_tickets']
    and t.granted(d, 'support_tickets') is null,
    '① viewer غير أدمن: نفس الاستبعاد وبلا granted_by/limits');

  -- ② شاملة قائمة بلا snapshot: واتساب/متجر محفوظة
  d := t.as_company('b', 'admin');
  perform t.ok(t.keys(d) @> array['whatsapp_sender','store_support','shopify_integration']
    and t.granted(d, 'whatsapp_sender') = '["bundle"]'::jsonb,
    '② bundle قائم بلا استبعاد: واتساب/متجر ظاهرة وممنوحة من bundle');

  -- ③ فائقة قائمة بلا snapshot (grandfathered): محفوظة كاملة
  d := t.as_company('c', 'admin');
  perform t.ok(t.keys(d) @> array['whatsapp_sender','integrations_hub','store_support'],
    '③ ultimate قائم بلا snapshot: حقوقه محفوظة لنهاية فترته');

  -- ④ مختلطة: الواتساب من الشاملة القائمة فقط، لا من الفائقة الجديدة
  d := t.as_company('d', 'admin');
  perform t.ok(t.granted(d, 'whatsapp_sender') = '["bundle"]'::jsonb
    and t.granted(d, 'support_tickets') @> '["bundle","ultimate"]'::jsonb
    and not (t.keys(d) @> array['integrations_hub']),
    '④ فائقة جديدة+شاملة قائمة: واتساب ممنوحة من bundle وحدها، وintegrations_hub غائبة');

  -- ⑤ منتهية لا تمنح شيئًا
  d := t.as_company('e', 'admin');
  perform t.ok(t.keys(d) = '{}'::text[], '⑤ اشتراك منتهٍ: بلا امتيازات');

  -- ⑥ تشخيصا المالك: entitled للفائقة الجديدة false وللشاملة القائمة true
  o := public.owner_store_integrations();
  perform t.ok(exists (select 1 from jsonb_array_elements(o->'connections') c
                        where c->>'company_id' = t.u('ca')::text
                          and (c->>'entitled')::boolean = false),
    '⑥ owner_store_integrations: فائقة جديدة غير مستحقة shopify');
  perform t.ok(exists (select 1 from jsonb_array_elements(o->'connections') c
                        where c->>'company_id' = t.u('cb')::text
                          and (c->>'entitled')::boolean = true),
    '⑥ owner_store_integrations: شاملة قائمة مستحقة shopify');
  o := public.owner_entitlement_diagnostics();
  perform t.ok(exists (select 1 from jsonb_array_elements(o->'live_connection_without_entitlement') c
                        where c->>'company_id' = t.u('ca')::text)
    and not exists (select 1 from jsonb_array_elements(o->'live_connection_without_entitlement') c
                        where c->>'company_id' = t.u('cb')::text),
    '⑥ diagnostics: ربط الفائقة الجديدة يُعلَّم بلا استحقاق، والشاملة لا');
end $$;

-- ⑦ التراجع يعيد أجسام 136/119 (ومعها التسريب — إثبات أمانة التراجع)،
-- ثم إعادة التطبيق تغلق من جديد.
\i migrations/_rollback/20261225180000_t2_dashboard_entitlement_exclusion_rollback.sql
do $$ declare d jsonb; o jsonb; begin
  d := t.as_company('a', 'admin');
  perform t.ok(t.keys(d) @> array['whatsapp_sender','integrations_hub','store_support'],
    '⑦ بعد التراجع: جسم 136 القديم عاد (التسريب ظاهر — التراجع أمين)');
  o := public.owner_store_integrations();
  perform t.ok(exists (select 1 from jsonb_array_elements(o->'connections') c
                        where c->>'company_id' = t.u('ca')::text
                          and (c->>'entitled')::boolean = true),
    '⑦ بعد التراجع: entitled القديم عاد true');
end $$;
\i migrations/20261225180000_t2_dashboard_entitlement_exclusion.sql
do $$ declare d jsonb; begin
  d := t.as_company('a', 'admin');
  perform t.ok(t.keys(d) = array['api_tokens','support_tickets'],
    '⑦ إعادة التطبيق بعد التراجع: الاستبعاد عاد');
  d := t.as_company('b', 'admin');
  perform t.ok(t.keys(d) @> array['whatsapp_sender'],
    '⑦ إعادة التطبيق: الشاملة القائمة ما زالت محفوظة');
end $$;

select 'ALL PASS t2-dashboard-entitlement-exclusion';
