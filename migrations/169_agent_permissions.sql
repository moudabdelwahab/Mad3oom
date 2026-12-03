-- 169_agent_permissions.sql — Hybrid Sub-Agents Phase 1: صلاحيات الوكلاء الـ12
-- ----------------------------------------------------------------------------
-- الغرض: جدول مستقل للصلاحيات (قرار 8) — صف لكل منح، لا jsonb بديلًا عنه.
--
-- الاعتماديات: 168 (التحقق من النطاق يحتاج العلاقات — §11.1)؛ ai_agents
-- قائم؛ auth.users قائم؛ is_admin() قائم.
--
-- المحتوى (التصميم النهائي HYBRID_SUB_AGENTS_DESIGN_FINAL.md):
--   1. ai_agent_permissions — الصلاحيات الـ12 حرفيًا (§4):
--      agent.create_child، agent.read_child، agent.update_child،
--      agent.pause_child، agent.delete_child، agent.delegate،
--      agent.receive_delegation، agent.communicate، agent.access_memory،
--      agent.access_conversations، agent.use_tools، agent.manage_budget.
--   2. UNIQUE (agent_id, scope_agent_id, permission) + الفهرس الفريد
--      الجزئي ‏WHERE scope_agent_id IS NULL‏ (إصلاح F2: قيم NULL متمايزة
--      في UNIQUE في PostgreSQL، فالـ UNIQUE وحده لا يمنع صفين بلا نطاق
--      لنفس (وكيل، صلاحية)).
--   3. RLS: SELECT للمالك البشري أو الإداري فقط (§5)؛ بلا سياسة كتابة
--      للمستخدم — الكتابة service_role فقط عبر runtime (Phase 2).
--      الممنوح لا يقرأ صف الإذن نفسه مباشرة (نمط ai_memory_permissions) —
--      القراءة عبر runtime بعد فحص.
--
-- قرارات معتمدة تُطبَّق هنا:
--   - المنح بشري فقط (§5.3 — ثلاث طبقات): granted_by بـ FK إلى auth.users
--     (قيمة وكيل لا تطابق صف auth.users فتُرفض بـ FK violation — الطبقة
--     الثانية في قاعدة البيانات)؛ وطبقتا الإجراء والتفويض في Phase 2
--     (grant_agent_permission يرفض هوية وكيل → 403).
--   - لا وراثة: منح لابن لا يمنح الأب شيئًا والعكس — كل صلاحية صف مستقل.
--   - D12 / F12 — انتهاء افتراضي للمنح: expires_at افتراضيًا
--     created_at + 90 يومًا (now() + interval '90 days' عند الإدراج —
--     وcreated_at افتراضيًا now() في المعاملة نفسها، فالقيمتان متطابقتان
--     عمليًا). المانح يستطيع تحديد تاريخ آخر صراحةً؛ والمنح بلا انتهاء
--     لا يحدث أبدًا عبر المسار الافتراضي. إجراء المنح في Phase 2 يضع
--     القيمة صراحةً أيضًا (created_at + 90 يومًا) — القيمة الافتراضية هنا
--     شبكة أمان على مستوى قاعدة البيانات.
--   - D7 (قائمة سماح type): تحقق خادم في Phase 2 — بلا CHECK على
--     ai_agents.type هنا (قرار 15).
--   - D8: تنفيذ الأدوات الفعلي خارج نطاق هذا المشروع — صلاحية
--     agent.use_tools استشارية فقط في هذا النظام (فحص سياسة check_tool)؛
--     ولا محرك تنفيذ أدوات هنا.
--
-- ما لا تتضمنه هذه الهجرة عمدًا (§19.2): لا إجراء منح/إلغاء (Phase 2)؛
-- لا تعديل على ai_agents؛ لا 170+؛ لا Edge Functions؛ لا cron.
--
-- التراجع: migrations/_rollback/169_agent_permissions.down.sql (§12).
-- التطبيق الحي: بأمر صريح منفصل من محمود + تسجيل فوري في
-- supabase_migrations.schema_migrations بإصدار timestamp جديد غير متصادم
-- — راجع §11.2.
-- ----------------------------------------------------------------------------

create table if not exists public.ai_agent_permissions (
    id uuid primary key default gen_random_uuid(),
    agent_id uuid not null references public.ai_agents(id) on delete cascade,
    scope_agent_id uuid references public.ai_agents(id) on delete cascade,
    permission text not null check (permission in (
        'agent.create_child', 'agent.read_child', 'agent.update_child',
        'agent.pause_child', 'agent.delete_child', 'agent.delegate',
        'agent.receive_delegation', 'agent.communicate',
        'agent.access_memory', 'agent.access_conversations',
        'agent.use_tools', 'agent.manage_budget'
    )),
    owner_id uuid not null references auth.users(id) on delete cascade,
    granted_by uuid not null references auth.users(id) on delete cascade,
    expires_at timestamptz default (now() + interval '90 days'),
    created_at timestamptz not null default now(),
    unique (agent_id, scope_agent_id, permission)
);

comment on table public.ai_agent_permissions is
    'الصلاحيات الـ12 (قرار 8): صف لكل منح — لا jsonb بديلًا عنه. '
    'المنح بشري فقط: granted_by بـ FK إلى auth.users (§5.3). '
    'لا وراثة في أي اتجاه؛ وكل منح بلا scope_agent_id مقيَّد بفريق المالك. '
    'انتهاء افتراضي created_at + 90 يومًا (F12/D12).';
comment on column public.ai_agent_permissions.scope_agent_id is
    'النطاق — الوكيل المُمارَس عليه؛ NULL = كل فريق المالك (لا يتجاوز فريقًا آخر أبدًا).';
comment on column public.ai_agent_permissions.expires_at is
    'افتراضيًا created_at + 90 يومًا (F12). إجراء المنح في Phase 2 يضع القيمة صراحةً أيضًا.';
comment on column public.ai_agent_permissions.granted_by is
    'بشري فقط (§5.3): FK إلى auth.users — قيمة وكيل تُرفض بـ FK violation.';

-- إصلاح الاتساق F2: UNIQUE وحده لا يمنع صفين بلا نطاق لنفس (وكيل، صلاحية)
-- لأن NULL متمايزة في PostgreSQL — الفهرس الفريد الجزئي يغلقها.
create unique index if not exists idx_perm_one_unscoped
    on public.ai_agent_permissions (agent_id, permission)
    where scope_agent_id is null;
create index if not exists idx_perm_agent_permission
    on public.ai_agent_permissions (agent_id, permission);
create index if not exists idx_perm_scope_permission
    on public.ai_agent_permissions (scope_agent_id, permission);

-- ── RLS (§5) — قراءة للمالك/الإداري فقط؛ بلا سياسة كتابة للمستخدم ──────────
alter table public.ai_agent_permissions enable row level security;

do $$
begin
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_agent_permissions' and policyname = 'Hub owners read permissions') then
        create policy "Hub owners read permissions" on public.ai_agent_permissions
            for select to public using (auth.uid() = owner_id or is_admin());
    end if;
end $$;

-- ── التحقق بعد التطبيق (استعلامات قراءة فقط) ───────────────────────────────
-- select tablename, rowsecurity from pg_tables where tablename = 'ai_agent_permissions';
-- select policyname, cmd from pg_policies where tablename = 'ai_agent_permissions';
-- select indexname from pg_indexes where tablename = 'ai_agent_permissions';
-- -- يجب أن ينجح: منح بلا expires_at يأخذ created_at + 90 يومًا.
-- -- يجب أن يفشل (CHECK): permission خارج الـ12.
-- -- يجب أن يفشل (الفهرس الجزئي): منحان بلا نطاق لنفس (وكيل، صلاحية).
-- -- يجب أن يفشل (FK): granted_by بقيمة uuid ليست في auth.users.
