-- 167_agent_hub_phase3_governance.sql — Agent Hub Phase 3 (Stage 6: الحوكمة)
-- ----------------------------------------------------------------------------
-- الغرض: حوكمة المركز — الذاكرة المشتركة الكاملة (أنواع + مستويات وصول +
-- انتهاء + منح كتابة/حذف/مشاركة)، الموافقات البشرية المربوطة بالحمولة
-- (حمولة + بصمة + معتمِد مطلوب + سبب قرار + انتهاء + حالات منتهية/ملغاة)،
-- سجل الأدوات، وحدود الميزانية/الاستخدام.
--
-- *** مسودة فقط — لم تُطبَّق حيًا. تُطبَّق فقط بأمر صريح من المالك، وبعدها
--     تُسجَّل يدويًا في supabase_migrations.schema_migrations ككل هجرة. ***
-- *** الدالة hub-agent-runtime المنشورة قبل تطبيق هذه الهجرة تُرجع 400
--     صريحًا «تتطلب تطبيق الهجرة 167» للإجراءات المعتمدة على أعمدة/جداول
--     جديدة — بلا فشل صامت. إجراءات memory_list/memory_search/get_usage
--     تعمل جزئيًا قبلها (أعمدة 164 فقط + بذرة أدوات ثابتة). ***
--
-- الاعتماديات: 164 (جداول Hub الـ12) — يجب أن تكون مطبَّقة. 165 و166
-- مستقلتان (لا تعتمد عليهما هذه الهجرة ولا تعتمدان عليها).
--
-- قرارات موثَّقة (لا تُبنى بلا مفتاح):
--   1. بلا تضمينات (embeddings): pgvector غير مثبَّت حيًا — الامتداد
--      متاح (0.8.0) لكن installed_version فارغ؛ pg_trgm غير مثبَّت أيضًا؛
--      ولا نموذج تضمين أو مفتاح مهيأ. البحث نصي (كلمة مفتاحية) فقط.
--      أي إضافة لاحقة لعمود vector تتطلب تثبيت الامتداد + نموذج تضمين
--      + قرار منفصل — ليست في هذه الهجرة عمدًا.
--   2. التكلفة من ai_usage_events فقط (إعادة استخدام — 12 صفًا حيًا)،
--      وأسعارها من external_integration_models الموثَّقة؛ بلا سعر تُرجَع
--      التكلفة null مع وسم «غير متاحة» — لا تُختلَق ولا تُقدَّر.
--   3. سجل الأدوات يبدأ بإجراءات الخادم الموجودة فعلًا فقط، وكلها
--      model_invocable=false: قائمة السماح الافتراضية للنماذج فارغة.
--
-- التغييرات:
--   1. ai_shared_memory: memory_type (agent/task/conversation/workspace/
--      knowledge)، task_id، session_id، access_level
--      (private/agent_only/task_shared/workspace_shared/owner_shared)،
--      expires_at، metadata jsonb.
--   2. ai_memory_permissions: can_write، can_delete، can_share،
--      expires_at، granted_by.
--   3. ai_approval_requests: payload jsonb، payload_hash، explanation،
--      required_approver، requested_by، decision_reason، expires_at،
--      وتوسيع CHECK للحالات (pending/approved/rejected/expired/cancelled).
--   4. ai_tasks: action_kind (للبوابة: الأنواع المحمية تتطلب موافقة).
--   5. ai_hub_tools (جديد): سجل الأدوات + بذرة إجراءات الخادم السبعة.
--   6. ai_hub_budgets (جديد): حدود الميزانية حسب النطاق والفترة.
--
-- الأمان: RLS مفعّل على الجدولين الجديدين؛ سياسة owner-or-admin مطابقة
-- لنمط 164 (owner_id = auth.uid() OR is_admin()) للميزانيات، وis_admin()
-- فقط لسجل الأدوات (مستوى إداري للمنصة مثل ai_agent_connections).
-- لا أسرار في أي عمود جديد — مفاتيح المزوّدين تبقى في
-- external_integrations فقط. المنح لا تمنح وصولًا عبر RLS لأحد غير المالك:
-- وصول الوكيل يُنفَّذ في hub-agent-runtime (service_role + فحص صريح)،
-- لا بسياسة قراءة للممنوح — نفس حدود 164 الموثَّقة.
--
-- التراجع (rollback): انظر أسفل الملف — حذف الجدولين/الأعمدة، واستعادة
-- CHECK القديم للموافقات (يتطلب عدم وجود صفوف بالحالات الجديدة).
-- ----------------------------------------------------------------------------

-- ── 1) أعمدة الذاكرة المشتركة ──────────────────────────────────────────────
alter table public.ai_shared_memory
    add column if not exists memory_type text not null default 'knowledge'
        check (memory_type in ('agent', 'task', 'conversation', 'workspace', 'knowledge')),
    add column if not exists task_id uuid references public.ai_tasks(id) on delete set null,
    add column if not exists session_id uuid references public.ai_collaboration_sessions(id) on delete set null,
    add column if not exists access_level text not null default 'private'
        check (access_level in ('private', 'agent_only', 'task_shared', 'workspace_shared', 'owner_shared')),
    add column if not exists expires_at timestamptz,
    add column if not exists metadata jsonb not null default '{}'::jsonb;

create index if not exists idx_hub_memory_type
    on public.ai_shared_memory (owner_id, memory_type);
create index if not exists idx_hub_memory_expires
    on public.ai_shared_memory (expires_at)
    where expires_at is not null;

-- ── 2) أعمدة منح الذاكرة ──────────────────────────────────────────────────
alter table public.ai_memory_permissions
    add column if not exists can_write boolean not null default false,
    add column if not exists can_delete boolean not null default false,
    add column if not exists can_share boolean not null default false,
    add column if not exists expires_at timestamptz,
    add column if not exists granted_by uuid;

create index if not exists idx_hub_memory_perms_expires
    on public.ai_memory_permissions (expires_at)
    where expires_at is not null;

-- ── 3) أعمدة الموافقات + توسيع حالاتها ─────────────────────────────────────
alter table public.ai_approval_requests
    add column if not exists payload jsonb not null default '{}'::jsonb,
    add column if not exists payload_hash text,
    add column if not exists explanation text,
    add column if not exists required_approver uuid,
    add column if not exists requested_by uuid,
    add column if not exists decision_reason text,
    add column if not exists expires_at timestamptz;

do $$
begin
    if exists (select 1 from pg_constraint where conname = 'ai_approval_requests_status_check') then
        alter table public.ai_approval_requests drop constraint ai_approval_requests_status_check;
    end if;
    alter table public.ai_approval_requests add constraint ai_approval_requests_status_check check (status in (
        'pending', 'approved', 'rejected', 'expired', 'cancelled'
    ));
end $$;

create index if not exists idx_hub_approvals_expires
    on public.ai_approval_requests (status, expires_at)
    where status = 'pending';

-- ── 4) نوع الإجراء على المهام (بوابة الموافقة) ─────────────────────────────
alter table public.ai_tasks
    add column if not exists action_kind text not null default 'other'
        check (action_kind in ('prod_code', 'db_change', 'external_message', 'financial', 'destructive', 'permission_change', 'other'));

-- ── 5) سجل الأدوات ────────────────────────────────────────────────────────
create table if not exists public.ai_hub_tools (
    id uuid primary key default gen_random_uuid(),
    name text not null unique,
    description text not null,
    input_schema jsonb not null default '{}'::jsonb,
    required_permissions text[] not null default '{}',
    risk_level text not null default 'low'
        check (risk_level in ('low', 'medium', 'high')),
    execution_timeout_ms integer not null default 10000 check (execution_timeout_ms > 0),
    approval_required boolean not null default false,
    enabled boolean not null default true,
    model_invocable boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.ai_hub_tools enable row level security;
do $$
begin
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_hub_tools' and policyname = 'Hub admins manage tools') then
        create policy "Hub admins manage tools" on public.ai_hub_tools
            for all to public using (is_admin())
            with check (is_admin());
    end if;
end $$;

-- البذرة: إجراءات الخادم الموجودة فعلًا فقط — وكلها model_invocable=false
-- (قائمة السماح الافتراضية للنماذج فارغة).
insert into public.ai_hub_tools
    (name, description, input_schema, required_permissions, risk_level, execution_timeout_ms, approval_required, enabled, model_invocable)
values
    ('hub.task_create', 'إنشاء مهمة في hub-agent-runtime', '{"type":"object","required":["title"]}'::jsonb, ARRAY['task.create'], 'low', 10000, false, true, false),
    ('hub.execute', 'تنفيذ مهمة عبر مزوّد LLM', '{"type":"object","required":["task_id","prompt"]}'::jsonb, ARRAY['task.execute'], 'medium', 120000, false, true, false),
    ('hub.run_strategy', 'تنفيذ استراتيجية تنسيق (direct/sequential/parallel/coordinator/review)', '{"type":"object","required":["task_id"]}'::jsonb, ARRAY['task.execute'], 'medium', 120000, false, true, false),
    ('hub.send_message', 'إرسال رسالة A2A بين الوكلاء', '{"type":"object","required":["session_id","recipient_agent_key","payload"]}'::jsonb, ARRAY['a2a.send'], 'low', 10000, false, true, false),
    ('hub.memory_read', 'قراءة عنصر ذاكرة مشتركة (بأذونات صريحة فقط)', '{"type":"object","required":["memory_id"]}'::jsonb, ARRAY['memory.read'], 'low', 10000, false, true, false),
    ('hub.memory_write', 'كتابة/تعديل عنصر ذاكرة مشتركة', '{"type":"object","required":["memory_id"]}'::jsonb, ARRAY['memory.write'], 'medium', 10000, false, true, false),
    ('hub.approval_request', 'طلب موافقة بشرية على فعل محمي', '{"type":"object","required":["action_kind","proposed_action"]}'::jsonb, ARRAY['approval.request'], 'low', 10000, false, true, false)
on conflict (name) do nothing;

-- ── 6) حدود الميزانية ─────────────────────────────────────────────────────
create table if not exists public.ai_hub_budgets (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null,
    scope_type text not null check (scope_type in ('owner', 'agent', 'task', 'provider')),
    scope_id text,
    period text not null default 'monthly' check (period in ('daily', 'monthly', 'per_task')),
    max_tokens integer check (max_tokens is null or max_tokens >= 0),
    max_cost numeric(16, 8) check (max_cost is null or max_cost >= 0),
    max_requests integer check (max_requests is null or max_requests >= 0),
    max_delegations integer check (max_delegations is null or max_delegations >= 0),
    max_concurrent_tasks integer check (max_concurrent_tasks is null or max_concurrent_tasks >= 0),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (owner_id, scope_type, scope_id, period)
);

create index if not exists idx_hub_budgets_owner
    on public.ai_hub_budgets (owner_id, scope_type);

alter table public.ai_hub_budgets enable row level security;
do $$
begin
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_hub_budgets' and policyname = 'Hub owners manage budgets') then
        create policy "Hub owners manage budgets" on public.ai_hub_budgets
            for all to public using (auth.uid() = owner_id or is_admin())
            with check (auth.uid() = owner_id or is_admin());
    end if;
end $$;

-- ── التحقق بعد التطبيق (استعلامات قراءة فقط) ───────────────────────────────
-- select column_name from information_schema.columns where table_name = 'ai_shared_memory' and column_name in ('memory_type','task_id','session_id','access_level','expires_at','metadata');
-- select column_name from information_schema.columns where table_name = 'ai_memory_permissions' and column_name in ('can_write','can_delete','can_share','expires_at','granted_by');
-- select column_name from information_schema.columns where table_name = 'ai_approval_requests' and column_name in ('payload','payload_hash','explanation','required_approver','requested_by','decision_reason','expires_at');
-- select count(*) from public.ai_hub_tools;                                  -- 7
-- select count(*) from public.ai_hub_budgets;                                 -- 0
-- select tablename, rowsecurity from pg_tables where tablename in ('ai_hub_tools','ai_hub_budgets');
-- select policyname from pg_policies where tablename in ('ai_hub_tools','ai_hub_budgets');
-- insert into public.ai_approval_requests (owner_id, action_kind, proposed_action, status) values (auth.uid(), 'other', 'probe', 'expired'); -- يجب أن ينجح (ثم احذف الصف)
-- insert into public.ai_shared_memory (owner_id, title, category, content, access_level) values (auth.uid(), 'probe', 'kb', 'x', 'bogus'); -- يجب أن يفشل (CHECK)

-- ── التراجع (rollback — يدوي، بترتيب عكسي) ─────────────────────────────────
-- ملاحظة: استعادة CHECK القديم للموافقات تفشل إن وُجدت صفوف بالحالات
-- الجديدة (expired/cancelled) — انقلها/احذفها أولًا بقرار صريح.
-- drop table if exists public.ai_hub_budgets;
-- drop table if exists public.ai_hub_tools;
-- alter table public.ai_tasks drop column if exists action_kind;
-- alter table public.ai_approval_requests drop constraint if exists ai_approval_requests_status_check;
-- alter table public.ai_approval_requests add constraint ai_approval_requests_status_check check (status in ('pending','approved','rejected'));
-- alter table public.ai_approval_requests drop column if exists expires_at, drop column if exists decision_reason, drop column if exists requested_by, drop column if exists required_approver, drop column if exists explanation, drop column if exists payload_hash, drop column if exists payload;
-- drop index if exists idx_hub_memory_perms_expires;
-- alter table public.ai_memory_permissions drop column if exists granted_by, drop column if exists expires_at, drop column if exists can_share, drop column if exists can_delete, drop column if exists can_write;
-- drop index if exists idx_hub_memory_expires;
-- drop index if exists idx_hub_memory_type;
-- alter table public.ai_shared_memory drop column if exists metadata, drop column if exists expires_at, drop column if exists access_level, drop column if exists session_id, drop column if exists task_id, drop column if exists memory_type;
