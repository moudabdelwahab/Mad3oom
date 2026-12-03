-- 164_agent_hub.sql — Agent Hub: جداول التعاون بين الوكلاء (§15 من brief المركز).
--
-- الأصل: مسودة 163_agent_hub.sql. أُعيد ترقيمها إلى 164 لأن 163 مشغول:
-- ملف migrations/163_aqar_flow_template_buttons.sql موجود على main ‏(b4d4bc4)‏
-- ومسجّل حياً في supabase_migrations.schema_migrations ‏(version 20261129164006)‏.
-- لا يوجد أي سجل 164 حياً، ولا يوجد ملف 164_* في الريبو — الرقم حر (تحقق حي 2026-12-03).
--
-- إصلاحان عن المسودة قبل التطبيق الحي:
--  1. ترتيب FK: كانت ai_messages تُنشأ قبل ai_tasks مع أنها ترجع إلى
--     public.ai_tasks(id) — كان الـ CREATE سيفشل. الترتيب الآن:
--     sessions ← tasks ← messages، و assignments بعد tasks، و approvals بعد
--     sessions + tasks.
--  2. سياسات RLS لكل الجداول الـ 12: المسودة كانت تفعّل RLS على الكل لكن
--     بسياسات لأربع جداول فقط — الثمانية الباقية كانت ستبقى deny-all.
--     النمط موحّد مع ai_sessions الحي (تحقق 2026-12-03):
--     ‏(owner_id = auth.uid()) OR is_admin()‏ حيث is_admin() =
--     ‏profiles.role='admin' OR owner_capability('admin')‏.
--     الجداول التابعة تتحقق عبر EXISTS على السجل الأب، بنفس نمط
--     ai_session_messages الحي (EXISTS على ai_sessions).
--     connections/capabilities بلا owner_id — سياستها is_admin() فقط،
--     مطابقة لسياسة ai_agents الحي «Admins can manage ai_agents»، لأن
--     إعداد الوكيل مستوى إداري للمنصة، لا ملكية مستأجر.
--     activity: owner_id أو مالك الجلسة الأب (owner_id فيها nullable).
--     integration_logs: owner_id أو إداري (صفوف owner_id ‏NULL‏ للإداري فقط).
--
-- حدود:
--  - ai_agents موجود أصلاً (134 + 148) — لا يُعاد إنشاؤه هنا.
--  - ai_sessions / ai_session_messages موجودة أصلاً (002 + 132) لشات Muse؛
--    ai_messages هنا خاص بجلسات المركز فقط.
--  - لا أسرار هنا أبداً: مفاتيح المزوّدين تبقى في external_integrations
--    (credentials_encrypted) — لا عمود سر في هذه الجداول.
--  - عزل المستأجر: كل سجل تعاون يملكه owner_id؛ لا سياسة قراءة عامة.
--    ai_memory_permissions هي البوابة الوحيدة لوصول وكيل إلى عنصر ذاكرة.

create table if not exists public.ai_collaboration_sessions (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null,
    title text not null,
    objective text,
    mode text not null default 'direct'
        check (mode in ('direct','parallel','debate','sequential','autonomous')),
    status text not null default 'open'
        check (status in ('open','running','paused','closed')),
    summary text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create table if not exists public.ai_tasks (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null,
    session_id uuid references public.ai_collaboration_sessions(id) on delete set null,
    title text not null,
    description text,
    priority text not null default 'medium' check (priority in ('low','medium','high')),
    status text not null default 'pending'
        check (status in ('pending','assigned','running','waiting','review','approval','completed','failed')),
    output text,
    review_status text,
    deadline timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create table if not exists public.ai_messages (
    id uuid primary key default gen_random_uuid(),
    session_id uuid not null references public.ai_collaboration_sessions(id) on delete cascade,
    sender_kind text not null check (sender_kind in ('human','agent','orchestrator','system')),
    sender_agent_id uuid references public.ai_agents(id) on delete set null,
    sender_agent_key text,
    message_type text not null default 'normal'
        check (message_type in ('normal','assignment','completion','code','review','conflict','approval','system')),
    task_id uuid references public.ai_tasks(id) on delete set null,
    content text not null,
    created_at timestamptz not null default now()
);
create table if not exists public.ai_session_participants (
    id uuid primary key default gen_random_uuid(),
    session_id uuid not null references public.ai_collaboration_sessions(id) on delete cascade,
    agent_id uuid references public.ai_agents(id) on delete set null,
    agent_key text,
    role text not null default 'participant',
    status text not null default 'invited'
        check (status in ('invited','active','left')),
    created_at timestamptz not null default now(),
    unique (session_id, agent_id),
    unique (session_id, agent_key)
);
create table if not exists public.ai_agent_connections (
    id uuid primary key default gen_random_uuid(),
    agent_id uuid not null references public.ai_agents(id) on delete cascade,
    provider text not null,
    connection_type text not null
        check (connection_type in ('api','cli','mcp','internal','browser')),
    endpoint text,
    status text not null default 'not_configured'
        check (status in ('not_configured','pending','connected','auth_required','error','unavailable')),
    last_error text,
    last_checked_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (agent_id, provider)
);
create table if not exists public.ai_agent_capabilities (
    id uuid primary key default gen_random_uuid(),
    agent_id uuid not null references public.ai_agents(id) on delete cascade,
    capability text not null,
    source text not null default 'manual'
        check (source in ('discovered','heuristic','manual')),
    created_at timestamptz not null default now(),
    unique (agent_id, capability)
);
create table if not exists public.ai_task_assignments (
    id uuid primary key default gen_random_uuid(),
    task_id uuid not null references public.ai_tasks(id) on delete cascade,
    agent_id uuid references public.ai_agents(id) on delete set null,
    agent_key text,
    role text not null default 'assignee' check (role in ('assignee','collaborator','reviewer')),
    created_at timestamptz not null default now()
);
create table if not exists public.ai_shared_memory (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null,
    title text not null,
    category text not null
        check (category in ('project','conversation','docs','prefs','decisions','history','kb')),
    content text not null,
    source text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create table if not exists public.ai_memory_permissions (
    id uuid primary key default gen_random_uuid(),
    memory_id uuid not null references public.ai_shared_memory(id) on delete cascade,
    agent_id uuid references public.ai_agents(id) on delete cascade,
    agent_key text,
    can_read boolean not null default true,
    created_at timestamptz not null default now(),
    unique (memory_id, agent_id),
    unique (memory_id, agent_key)
);
create table if not exists public.ai_approval_requests (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null,
    session_id uuid references public.ai_collaboration_sessions(id) on delete set null,
    task_id uuid references public.ai_tasks(id) on delete set null,
    requesting_agent_id uuid references public.ai_agents(id) on delete set null,
    requesting_agent_key text,
    action_kind text not null
        check (action_kind in ('prod_code','db_change','external_message','financial','destructive','permission_change','other')),
    proposed_action text not null,
    risk text not null default 'medium' check (risk in ('low','medium','high')),
    status text not null default 'pending'
        check (status in ('pending','approved','rejected')),
    decided_by uuid,
    decided_at timestamptz,
    created_at timestamptz not null default now()
);
create table if not exists public.ai_agent_activity (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid,
    session_id uuid references public.ai_collaboration_sessions(id) on delete set null,
    agent_id uuid references public.ai_agents(id) on delete set null,
    agent_key text,
    action text not null,
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);
create table if not exists public.ai_integration_logs (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid,
    provider text not null,
    event text not null,
    success boolean,
    detail text,
    created_at timestamptz not null default now()
);

create index if not exists idx_hub_messages_session on public.ai_messages (session_id, created_at);
create index if not exists idx_hub_tasks_owner on public.ai_tasks (owner_id, status);
create index if not exists idx_hub_approvals_owner on public.ai_approval_requests (owner_id, status);
create index if not exists idx_hub_memory_owner on public.ai_shared_memory (owner_id, category);
create index if not exists idx_hub_activity_session on public.ai_agent_activity (session_id, created_at);
create index if not exists idx_hub_participants_session on public.ai_session_participants (session_id);
create index if not exists idx_hub_assignments_task on public.ai_task_assignments (task_id);
create index if not exists idx_hub_memory_perms_memory on public.ai_memory_permissions (memory_id);
create index if not exists idx_hub_connections_agent on public.ai_agent_connections (agent_id);
create index if not exists idx_hub_capabilities_agent on public.ai_agent_capabilities (agent_id);

alter table public.ai_collaboration_sessions enable row level security;
alter table public.ai_session_participants enable row level security;
alter table public.ai_messages enable row level security;
alter table public.ai_agent_connections enable row level security;
alter table public.ai_agent_capabilities enable row level security;
alter table public.ai_tasks enable row level security;
alter table public.ai_task_assignments enable row level security;
alter table public.ai_shared_memory enable row level security;
alter table public.ai_memory_permissions enable row level security;
alter table public.ai_approval_requests enable row level security;
alter table public.ai_agent_activity enable row level security;
alter table public.ai_integration_logs enable row level security;

-- نمط ai_sessions الحي: المالك أو الإداري ‏(owner_id = auth.uid()) OR is_admin()‏.
-- الجداول التابعة عبر EXISTS على السجل الأب، بنمط ai_session_messages الحي.
do $$
begin
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_collaboration_sessions' and policyname='Hub owners manage sessions') then
        create policy "Hub owners manage sessions" on public.ai_collaboration_sessions
            for all to public using (auth.uid() = owner_id or is_admin())
            with check (auth.uid() = owner_id or is_admin());
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_tasks' and policyname='Hub owners manage tasks') then
        create policy "Hub owners manage tasks" on public.ai_tasks
            for all to public using (auth.uid() = owner_id or is_admin())
            with check (auth.uid() = owner_id or is_admin());
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_shared_memory' and policyname='Hub owners manage memory') then
        create policy "Hub owners manage memory" on public.ai_shared_memory
            for all to public using (auth.uid() = owner_id or is_admin())
            with check (auth.uid() = owner_id or is_admin());
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_approval_requests' and policyname='Hub owners manage approvals') then
        create policy "Hub owners manage approvals" on public.ai_approval_requests
            for all to public using (auth.uid() = owner_id or is_admin())
            with check (auth.uid() = owner_id or is_admin());
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_session_participants' and policyname='Hub owners manage participants') then
        create policy "Hub owners manage participants" on public.ai_session_participants
            for all to public using (exists (select 1 from public.ai_collaboration_sessions s where s.id = ai_session_participants.session_id and (s.owner_id = auth.uid() or is_admin())))
            with check (exists (select 1 from public.ai_collaboration_sessions s where s.id = ai_session_participants.session_id and (s.owner_id = auth.uid() or is_admin())));
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_messages' and policyname='Hub owners manage messages') then
        create policy "Hub owners manage messages" on public.ai_messages
            for all to public using (exists (select 1 from public.ai_collaboration_sessions s where s.id = ai_messages.session_id and (s.owner_id = auth.uid() or is_admin())))
            with check (exists (select 1 from public.ai_collaboration_sessions s where s.id = ai_messages.session_id and (s.owner_id = auth.uid() or is_admin())));
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_task_assignments' and policyname='Hub owners manage assignments') then
        create policy "Hub owners manage assignments" on public.ai_task_assignments
            for all to public using (exists (select 1 from public.ai_tasks t where t.id = ai_task_assignments.task_id and (t.owner_id = auth.uid() or is_admin())))
            with check (exists (select 1 from public.ai_tasks t where t.id = ai_task_assignments.task_id and (t.owner_id = auth.uid() or is_admin())));
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_memory_permissions' and policyname='Hub owners manage memory permissions') then
        create policy "Hub owners manage memory permissions" on public.ai_memory_permissions
            for all to public using (exists (select 1 from public.ai_shared_memory m where m.id = ai_memory_permissions.memory_id and (m.owner_id = auth.uid() or is_admin())))
            with check (exists (select 1 from public.ai_shared_memory m where m.id = ai_memory_permissions.memory_id and (m.owner_id = auth.uid() or is_admin())));
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_agent_connections' and policyname='Hub admins manage connections') then
        create policy "Hub admins manage connections" on public.ai_agent_connections
            for all to public using (is_admin())
            with check (is_admin());
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_agent_capabilities' and policyname='Hub admins manage capabilities') then
        create policy "Hub admins manage capabilities" on public.ai_agent_capabilities
            for all to public using (is_admin())
            with check (is_admin());
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_agent_activity' and policyname='Hub owners manage activity') then
        create policy "Hub owners manage activity" on public.ai_agent_activity
            for all to public using (auth.uid() = owner_id or is_admin() or exists (select 1 from public.ai_collaboration_sessions s where s.id = ai_agent_activity.session_id and (s.owner_id = auth.uid() or is_admin())))
            with check (auth.uid() = owner_id or is_admin() or exists (select 1 from public.ai_collaboration_sessions s where s.id = ai_agent_activity.session_id and (s.owner_id = auth.uid() or is_admin())));
    end if;
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_integration_logs' and policyname='Hub owners manage integration logs') then
        create policy "Hub owners manage integration logs" on public.ai_integration_logs
            for all to public using (auth.uid() = owner_id or is_admin())
            with check (auth.uid() = owner_id or is_admin());
    end if;
end $$;
