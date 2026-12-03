-- ============================================================================
-- hybrid-phase1-local-base.sql — قاعدة محلية للاختبار فقط (ليست هجرة).
-- ============================================================================
-- الغرض: تهيئة قاعدة Postgres محلية فارغة (throwaway) بالحد الأدنى من
-- الكائنات القائمة التي تعتمد عليها هجرات 164–167، حتى تُطبَّق ملفات
-- الهجرات الحقيقية نفسها (بلا نسخ) ثم 168/169، وتُختبر عليها.
--
-- *** ليست هجرة ولا تُطبَّق حيًا أبدًا ولا تُنسخ إلى migrations/. ***
-- *** لا أسرار ولا JWTs هنا: الهويات مستخدمون محليون (auth.users صفوف
--     محلية) + أدوار Postgres محلية؛ وتُمرَّر الهوية للاختبار عبر
--     SET LOCAL request.jwt.claim.sub (نمط tests/sql القائم). ***
--
-- ما يُبنى هنا (مصدر كلٍّ بجانبه):
--   - auth.users (صفوف اختبار محلية فقط).
--   - public.profiles (id, role) — الحد الأدنى الذي تقرأه is_admin().
--   - public.owner_capability(text) — بديل محلي يُرجع false دائمًا
--     (لا صفوف سلطة مالك محليًا؛ وفرع profiles.role='admin' في is_admin
--     هو المُختبَر — موثَّق كقيد للاختبار المحلي، لا كحقيقة إنتاج).
--   - auth.uid() — نفس بديل tests/sql القائم (request.jwt.claim.sub).
--   - public.is_admin() — نص 040_context_aware_authority.sql حرفيًا.
--   - public.ai_agents — نص 134 حرفيًا (بلا أي عمود أبوة — قرار 5).
--   - public.ai_provider_catalog — نص 002 + عمود default_model من 003.
--   - أدوار authenticated / anon + مستخدمو اختبار (A عادي، B عادي،
--     admin إداري) في auth.users + profiles.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

create schema if not exists auth;
create schema if not exists extensions;

create table if not exists auth.users (id uuid primary key, email text);

create table if not exists public.profiles (
    id uuid primary key,
    role text not null default 'user'
);

-- auth.uid() المحلي — نمط tests/sql القائم.
create or replace function auth.uid() returns uuid
language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;

-- بديل محلي: بلا صفوف سلطة مالك — يُرجع false دائمًا.
create or replace function public.owner_capability(p_capability text)
returns boolean language sql stable as $$ select false; $$;

-- is_admin() — نص 040 حرفيًا.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
      or public.owner_capability('admin');
$$;

-- ai_agents — نص 134 حرفيًا (بلا عمود أبوة — قرار 5)، مع إضافة وحيدة:
-- PRIMARY KEY على id — لا يعرّفها أي ملف في هذا الـ worktree، لكنها
-- موجودة حيًا بالضرورة (كل FKs في 164 تشير إلى ai_agents(id) وقد طُبِّقت
-- حيًا بنجاح؛ وبلا PK يرفض Postgres إنشاءها). فجوة توثيق قائمة في ملفات
-- الريبو، لا تغيير تُدخله 168/169.
create table if not exists public.ai_agents (id uuid primary key DEFAULT gen_random_uuid() NOT NULL, name text NOT NULL, slug text NOT NULL, description text, type text DEFAULT 'custom'::text NOT NULL, version text, status text DEFAULT 'stopped'::text NOT NULL, enabled boolean DEFAULT true NOT NULL, auto_start boolean DEFAULT false NOT NULL, auto_restart boolean DEFAULT false NOT NULL, connection_type text DEFAULT 'http'::text NOT NULL, protocol text, host text, port integer, endpoint text, health_endpoint text, api_key_encrypted text, api_key_last4 text, timeout_ms integer DEFAULT 10000 NOT NULL, retry_count integer DEFAULT 3 NOT NULL, retry_delay_ms integer DEFAULT 2000 NOT NULL, executable text, working_directory text, command_start text, command_stop text, command_restart text, health_check_interval integer DEFAULT 30 NOT NULL, last_heartbeat timestamp with time zone, last_error text, resources jsonb DEFAULT '[]'::jsonb NOT NULL, permissions jsonb DEFAULT '[]'::jsonb NOT NULL, environment_variables jsonb DEFAULT '[]'::jsonb NOT NULL, settings jsonb DEFAULT '{}'::jsonb NOT NULL, metadata jsonb DEFAULT '{}'::jsonb NOT NULL, created_by uuid, created_at timestamp with time zone DEFAULT now() NOT NULL, updated_at timestamp with time zone DEFAULT now() NOT NULL);

-- ai_provider_catalog — نص 002 + default_model من 003.
create table if not exists public.ai_provider_catalog (
    id text primary key,
    label text not null,
    label_ar text,
    description_ar text,
    kind text not null default 'ai_provider'
        check (kind in ('ai_provider', 'ai_gateway', 'messaging', 'webhook', 'custom')),
    protocols text[] not null default '{}',
    default_endpoints jsonb not null default '{}'::jsonb,
    endpoint_paths jsonb not null default '{}'::jsonb,
    auth_methods text[] not null default array['api_key']::text[],
    credential_fields jsonb not null default '[]'::jsonb,
    models_discovery jsonb not null default '{}'::jsonb,
    default_headers jsonb not null default '{}'::jsonb,
    requires_base_url boolean not null default false,
    allows_base_url boolean not null default true,
    docs_url text,
    icon text,
    accent text,
    is_builtin boolean not null default false,
    is_enabled boolean not null default true,
    sort_order integer not null default 100,
    default_model text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- ── أدوار PostgREST المحلية + مستخدمو الاختبار (محليون فقط) ───────────────
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
grant usage on schema auth, public, extensions to authenticated, anon, service_role;
grant execute on function auth.uid() to authenticated, anon, service_role;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.owner_capability(text) to authenticated;

-- مستخدمو الاختبار المحليون (uuids ثابتة داخل قاعدة الاختبار فقط):
--   A = 11111111-1111-1111-1111-111111111111 (عادي)
--   B = 22222222-2222-2222-2222-222222222222 (عادي)
--   ADMIN = 33333333-3333-3333-3333-333333333333 (إداري عبر profiles.role)
insert into auth.users (id, email) values
    ('11111111-1111-1111-1111-111111111111', 'test-a@local.test'),
    ('22222222-2222-2222-2222-222222222222', 'test-b@local.test'),
    ('33333333-3333-3333-3333-333333333333', 'test-admin@local.test')
on conflict (id) do nothing;
insert into public.profiles (id, role) values
    ('11111111-1111-1111-1111-111111111111', 'user'),
    ('22222222-2222-2222-2222-222222222222', 'user'),
    ('33333333-3333-3333-3333-333333333333', 'admin')
on conflict (id) do nothing;

-- وكلاء اختبار (الثلاثة الحيون: hermes/muse — قيم D7 الحية):
-- ملاحظة: لا عمود owner_id على ai_agents (قرار 9) — الملكية في العلاقات.
-- ai_agents في 134 بلا PRIMARY KEY/UNIQUE على id — فالإدراج بحارس
-- WHERE NOT EXISTS لا ON CONFLICT.
insert into public.ai_agents (id, slug, name, type, status)
select * from (values
    ('a0000000-0000-0000-0000-000000000001'::uuid, 'hermes-agent', 'Hermes Agent', 'hermes', 'running'),
    ('a0000000-0000-0000-0000-000000000002'::uuid, 'muse', 'Muse', 'muse', 'stopped'),
    ('a0000000-0000-0000-0000-000000000003'::uuid, 'muse-assistant', 'Muse Assistant', 'muse', 'stopped'),
    ('a0000000-0000-0000-0000-000000000004'::uuid, 'hermes-agent--researcher', 'Researcher', 'sub_agent', 'stopped'),
    ('a0000000-0000-0000-0000-000000000005'::uuid, 'hermes-agent--writer', 'Writer', 'sub_agent', 'stopped'),
    ('a0000000-0000-0000-0000-000000000006'::uuid, 'muse--analyst', 'Analyst', 'sub_agent', 'stopped')
) v (id, slug, name, type, status)
where not exists (select 1 from public.ai_agents a where a.id = v.id);

\echo 'LOCAL-BASE-OK'
