-- 166_agent_hub_runtime_orchestration.sql — Agent Hub Phase 2 (Stages 2, 3, 5-core)
-- ----------------------------------------------------------------------------
-- الغرض: مخطط التشغيل الدائم لـ hub-agent-runtime — حالات التنسيق الكاملة،
-- سجل التنفيذات، عدم التكرار، مغلف A2A، والموزّع الدائم.
--
-- *** مسودة فقط — لم تُطبَّق حيًا. تُطبَّق فقط بأمر صريح من المالك، وبعدها
--     تُسجَّل يدويًا في supabase_migrations.schema_migrations ككل هجرة. ***
-- *** الدالة hub-agent-runtime المنشورة قبل تطبيق هذه الهجرة تُرجع 400
--     صريحًا «تتطلب تطبيق الهجرة 166» للإجراءات المعتمدة عليها — بلا فشل
--     صامت وبلا تدهور خفي لضمانات المتانة. ***
--
-- الاعتماديات: 164 (جداول Hub الـ12) — يجب أن تكون مطبَّقة. 165 غير مطلوبة.
--
-- التغييرات:
--   1. ai_tasks.status: توسيع CHECK — الحالات القانونية الجديدة
--      (queued, waiting_for_agent, waiting_for_approval, cancelled,
--      dead_letter) + إبقاء حالات 164 القديمة (assigned, waiting, review,
--      approval) صالحة للقراءة حتى لا يكسر أي صف موجود.
--   2. ai_tasks: أعمدة التشغيل (مفتاح عدم تكرار، استراتيجية، عمق تفويض،
--      محاولات، مطالبة، أخطاء، رسالة ميتة، إلغاء، آخر تنفيذ).
--   3. ai_task_executions (جديد): سجل تنفيذ واحد لكل محاولة مزوّد — لماذا
--      جدول جديد بدل ai_tasks + ai_agent_activity؟ ai_tasks صف واحد لكل
--      مهمة (لا يمثل محاولات متعددة)، وai_agent_activity تدقيق عام
--      (action/details jsonb) بلا أعمدة منظمة للاستخدام/التكلفة/زمن
--      الاستجابة/رمز الفشل. التنفيذات تحتاج صفًا منظّمًا لكل محاولة مع
--      مفتاح عدم تكرار فريد.
--   4. ai_messages.message_type: توسيع CHECK بأنواع A2A الثمانية +
--      أعمدة المغلف (المستلم، correlation_id، payload، status).
--   5. فهارس عدم التكرار: (owner_id, idempotency_key) على المهام،
--      (task_id, idempotency_key) على التنفيذات،
--      (task_id, correlation_id, message_type) جزئي على الرسائل.
--   6. الموزّع الدائم (pg_cron job 21-style): التعريف في §6 أدناه
--      *** معلَّق (commented) عمدًا *** — لا يُنشأ بتطبيق هذه الهجرة.
--      يُفعَّل بخطوة صريحة منفصلة بعد نشر hub-agent-runtime + ضبط
--      HUB_SCHEDULER_SECRET (انظر التعليق هناك).
--
-- الأمان: RLS مفعّل على الجدول الجديد؛ سياسة owner-or-admin مطابقة لنمط
-- 164 (owner_id = auth.uid() OR is_admin()). لا أسرار في أي عمود جديد —
-- مفاتيح المزوّدين تبقى في external_integrations فقط.
--
-- التراجع (rollback): انظر أسفل الملف — حذف الجدول/الأعمدة/الفهارس،
-- واستعادة CHECK القديم (يتطلب عدم وجود صفوف بالحالات الجديدة).
-- ----------------------------------------------------------------------------

-- ── 1) توسيع CHECK لحالات ai_tasks ──────────────────────────────────────────
-- أسماء القيود مولّدة تلقائيًا من 164 (ai_tasks_status_check) — نتحقق من
-- وجودها قبل الإسقاط حتى لا يفشل التطبيق إن كان الاسم مختلفًا.
do $$
begin
    if exists (select 1 from pg_constraint where conname = 'ai_tasks_status_check') then
        alter table public.ai_tasks drop constraint ai_tasks_status_check;
    end if;
    alter table public.ai_tasks add constraint ai_tasks_status_check check (status in (
        'pending', 'queued', 'assigned', 'running',
        'waiting', 'waiting_for_agent', 'waiting_for_approval',
        'review', 'approval',
        'completed', 'failed', 'cancelled', 'dead_letter'
    ));
end $$;

-- ── 2) أعمدة التشغيل على ai_tasks ───────────────────────────────────────────
alter table public.ai_tasks
    add column if not exists idempotency_key text,
    add column if not exists strategy text not null default 'direct'
        check (strategy in ('direct', 'sequential', 'parallel', 'coordinator', 'review')),
    add column if not exists delegation_depth integer not null default 0 check (delegation_depth >= 0),
    add column if not exists max_agents integer not null default 5 check (max_agents between 1 and 5),
    add column if not exists max_attempts integer not null default 3 check (max_attempts between 1 and 5),
    add column if not exists attempts integer not null default 0 check (attempts >= 0),
    add column if not exists claimed_at timestamptz,
    add column if not exists claimed_by text,
    add column if not exists started_at timestamptz,
    add column if not exists finished_at timestamptz,
    add column if not exists next_attempt_at timestamptz,
    add column if not exists error_code text,
    add column if not exists error_message text,
    add column if not exists dead_letter_reason text,
    add column if not exists cancel_requested_at timestamptz,
    add column if not exists last_execution_id uuid;

-- عدم تكرار إنشاء المهمة: نفس المفتاح لنفس المالك → نفس المهمة.
create unique index if not exists idx_hub_tasks_idempotency
    on public.ai_tasks (owner_id, idempotency_key)
    where idempotency_key is not null;
create index if not exists idx_hub_tasks_claimable
    on public.ai_tasks (status, created_at)
    where status = 'pending';
create index if not exists idx_hub_tasks_stale
    on public.ai_tasks (status, claimed_at)
    where status = 'running';

-- ── 3) جدول سجل التنفيذات ──────────────────────────────────────────────────
create table if not exists public.ai_task_executions (
    id uuid primary key default gen_random_uuid(),
    task_id uuid not null references public.ai_tasks(id) on delete cascade,
    owner_id uuid not null,
    idempotency_key text,
    agent_id uuid references public.ai_agents(id) on delete set null,
    agent_key text,
    provider text,
    model text,
    integration_id uuid,
    status text not null default 'running'
        check (status in ('pending', 'running', 'completed', 'failed', 'cancelled', 'timeout')),
    input_text text,
    output_text text,
    input_tokens integer not null default 0 check (input_tokens >= 0),
    output_tokens integer not null default 0 check (output_tokens >= 0),
    total_tokens integer not null default 0 check (total_tokens >= 0),
    cost numeric(16, 8),
    latency_ms integer,
    error_code text,
    error_message text,
    retryable boolean not null default false,
    started_at timestamptz not null default now(),
    finished_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create unique index if not exists idx_hub_executions_idempotency
    on public.ai_task_executions (task_id, idempotency_key)
    where idempotency_key is not null;
create index if not exists idx_hub_executions_task
    on public.ai_task_executions (task_id, created_at desc);
create index if not exists idx_hub_executions_owner
    on public.ai_task_executions (owner_id, created_at desc);

alter table public.ai_task_executions enable row level security;
do $$
begin
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_task_executions' and policyname = 'Hub owners manage executions') then
        create policy "Hub owners manage executions" on public.ai_task_executions
            for all to public using (auth.uid() = owner_id or is_admin())
            with check (auth.uid() = owner_id or is_admin());
    end if;
end $$;

-- ── 4) مغلف A2A على ai_messages ────────────────────────────────────────────
do $$
begin
    if exists (select 1 from pg_constraint where conname = 'ai_messages_message_type_check') then
        alter table public.ai_messages drop constraint ai_messages_message_type_check;
    end if;
    alter table public.ai_messages add constraint ai_messages_message_type_check check (message_type in (
        'normal', 'assignment', 'completion', 'code', 'review', 'conflict', 'approval', 'system',
        'task.request', 'task.accepted', 'task.started', 'task.completed', 'task.failed',
        'agent.message', 'agent.result', 'agent.delegation'
    ));
end $$;

alter table public.ai_messages
    add column if not exists recipient_agent_id uuid references public.ai_agents(id) on delete set null,
    add column if not exists recipient_agent_key text,
    add column if not exists correlation_id text,
    add column if not exists payload jsonb not null default '{}'::jsonb,
    add column if not exists status text not null default 'sent'
        check (status in ('sent', 'delivered', 'failed'));

-- عدم تكرار تسليم A2A: نفس (task, correlation_id, type) → رسالة واحدة.
create unique index if not exists idx_hub_messages_a2a_dedup
    on public.ai_messages (task_id, correlation_id, message_type)
    where correlation_id is not null and task_id is not null;
create index if not exists idx_hub_messages_task
    on public.ai_messages (task_id, created_at);

-- ── 5) ربط last_execution_id بعد إنشاء الجدول (تجنبًا لتبعية دائرية) ───────
do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'ai_tasks_last_execution_fk') then
        alter table public.ai_tasks
            add constraint ai_tasks_last_execution_fk
            foreign key (last_execution_id) references public.ai_task_executions(id) on delete set null;
    end if;
end $$;

-- ── 6) الموزّع الدائم — تعريف pg_cron (معلَّق عمدًا، لا يُنفَّذ هنا) ─────────
-- النمط: نفس job 21 (whatsapp-scheduled-dispatch) — net.http_post كل دقيقة
-- إلى Edge Function مع سرّ مجدول في الترويسة. لا تُفعَّل هذه الكتلة إلا بعد:
--   (أ) نشر hub-agent-runtime حيًا (verify_jwt=false، تحقق داخل الكود)،
--   (ب) توليد سرّ عشوائي قوي وضبطه كـ HUB_SCHEDULER_SECRET في أسرار
--       Edge Functions (manage_secrets.py)،
--   (ج) استبدال <HUB_SCHEDULER_SECRET> أدناه بالسرّ نفسه،
--   (د) أمر صريح من المالك بإنشاء الوظيفة.
-- ملاحظة أمنية (من جرد الخلفية): سرّ المجدول يظهر كنص صريح داخل
-- cron.job.command لأي قارئ قاعدة — نفس قيد job 21 القائم؛ لا بديل
-- متاح في pg_cron اليوم.
--
-- select cron.schedule(
--     'hub-dispatcher-claim',           -- اسم الوظيفة
--     '* * * * *',                      -- كل دقيقة (نمط job 21)
--     $$
--     select net.http_post(
--         url := 'https://srnelrdpqkcntbgudyto.supabase.co/functions/v1/hub-agent-runtime',
--         headers := '{"Content-Type": "application/json", "apikey": "<SUPABASE_ANON_KEY>", "x-scheduler-secret": "<HUB_SCHEDULER_SECRET>"}'::jsonb,
--         body := '{"action": "dispatch_claim"}'::jsonb
--     )
--     $$
-- );
--
-- إلغاء الوظيفة (عند الحاجة): select cron.unschedule('hub-dispatcher-claim');

-- ── التحقق بعد التطبيق (استعلامات قراءة فقط) ───────────────────────────────
-- select count(*) from public.ai_task_executions;                       -- 0 صفوف
-- select conname from pg_constraint where conrelid = 'public.ai_tasks'::regclass and conname like '%status%';
-- select policyname from pg_policies where tablename = 'ai_task_executions';
-- select indexname from pg_indexes where tablename in ('ai_tasks','ai_task_executions','ai_messages') and indexname like 'idx_hub_%';
-- insert into public.ai_tasks (owner_id, title, status) values (auth.uid(), 'probe', 'queued'); -- يجب أن ينجح (ثم احذف الصف)
-- insert into public.ai_tasks (owner_id, title, status) values (auth.uid(), 'probe', 'bogus');  -- يجب أن يفشل (CHECK)

-- ── التراجع (rollback — يدوي، بترتيب عكسي) ─────────────────────────────────
-- ملاحظة: استعادة CHECK القديم تفشل إن وُجدت صفوف بالحالات الجديدة
-- (queued/waiting_for_agent/waiting_for_approval/cancelled/dead_letter)
-- أو برسائل A2A — انقلها/احذفها أولًا بقرار صريح.
-- alter table public.ai_tasks drop constraint if exists ai_tasks_last_execution_fk;
-- drop index if exists idx_hub_messages_a2a_dedup;
-- drop index if exists idx_hub_messages_task;
-- alter table public.ai_messages drop column if exists status, drop column if exists payload, drop column if exists correlation_id, drop column if exists recipient_agent_key, drop column if exists recipient_agent_id;
-- alter table public.ai_messages drop constraint if exists ai_messages_message_type_check;
-- alter table public.ai_messages add constraint ai_messages_message_type_check check (message_type in ('normal','assignment','completion','code','review','conflict','approval','system'));
-- drop table if exists public.ai_task_executions;
-- drop index if exists idx_hub_tasks_stale;
-- drop index if exists idx_hub_tasks_claimable;
-- drop index if exists idx_hub_tasks_idempotency;
-- alter table public.ai_tasks drop column if exists last_execution_id, drop column if exists cancel_requested_at, drop column if exists dead_letter_reason, drop column if exists error_message, drop column if exists error_code, drop column if exists next_attempt_at, drop column if exists finished_at, drop column if exists started_at, drop column if exists claimed_by, drop column if exists claimed_at, drop column if exists attempts, drop column if exists max_attempts, drop column if exists max_agents, drop column if exists delegation_depth, drop column if exists strategy, drop column if exists idempotency_key;
-- alter table public.ai_tasks drop constraint if exists ai_tasks_status_check;
-- alter table public.ai_tasks add constraint ai_tasks_status_check check (status in ('pending','assigned','running','waiting','review','approval','completed','failed'));
