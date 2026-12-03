-- 168_agent_relationships.sql — Hybrid Sub-Agents Phase 1: العلاقات وإعدادات الفريق
-- ----------------------------------------------------------------------------
-- الغرض: مصدر الحقيقة الوحيد للأبوة (قرار 5) + إعدادات الفريق لكل أب (إصلاح F1).
--
-- الاعتماديات: ai_agents قائم (134 + 148)؛ auth.users قائم؛ is_admin() قائم
-- (027/040). بلا اعتماد على 165/166/167 — لكن التطبيق يكون بعدها بالترتيب
-- الرقمي (168 بعد 167).
--
-- المحتوى (التصميم النهائي HYBRID_SUB_AGENTS_DESIGN_FINAL.md):
--   1. ai_agent_relationships — مصدر الحقيقة الوحيد للأبوة؛ بلا عمود مرآة
--      على ai_agents (قرار 5 — لا parent_agent_id ولا owner_agent_id على
--      ai_agents، ولا نسخة في ai_agents.settings).
--   2. ai_agent_team_settings — سقف الأبناء + منح الإنشاء المباشر + حد العمال
--      (إصلاح F1: السقف صفةٌ للأب لا لصف علاقة واحدة؛ وإغلاق D11: حد العمال
--      المتزامنين 5 افتراضيًا).
--   3. prevent_agent_cycle() + trigger قبل INSERT/UPDATE — منع الدائرة
--      المباشرة (CHECK) وغير المباشرة (CTE تكراري + أقفال صفوف، §2.4).
--      + قفل استشاري واحد يسرّع كل كتّاب العلاقات (إصلاح مانع التزامن
--      2026-12-03: سلسلة فارغة = لا صفوف تُقفل — انظر §2.4-2).
--   3ب. end_orphaned_relationship() + trigger — دلالات حذف FK (مانع 1):
--      parent/child قابلان لـ NULL عمدًا (ON DELETE SET NULL)؛ وحذف وكيل
--      يُنهي علاقاته (status='ended' + ended_reason 'parent_deleted' /
--      'child_deleted') عبر trigger — التاريخ محفوظ لا محذوف، والصف اليتيم
--      المنتهي لا يحجب أبًا جديدًا (الفهرس الجزئي active فقط).
--   4. الفهرس الفريد الجزئي لأب نشط واحد (قرار أ).
--   5. CHECK الدور على ai_session_participants.role ‏(participant/child/invitee/coordinator)‏
--      (§2.3 — القيم الحية participant ‏×5‏ + coordinator ‏×2‏، بلا NULL —
--      تحقق حي 2026-12-03؛ فإضافة القيد آمنة بهذه القائمة الأربع. coordinator
--      هو دور المنسّق: الـ runtime يكتبه عند كل إنشاء جلسة (handlers.js
--      يُدرج agent_key='orchestrator' بدور coordinator؛ وruntime-core
--      يشترطه لاستراتيجية coordinator) — فحذفه من القائمة كان سيرفض
--      صفين حيّين ويكسر إنشاء الجلسات. child/invitee قيمتان محجوزتان
--      للتصميم بلا كاتب بعد — لا كاتب حي يكتب غير participant/coordinator).
--   6. RLS: SELECT للمالك البشري أو الإداري فقط (§5)؛ بلا سياسة كتابة
--      للمستخدم — الكتابة service_role فقط عبر runtime (Phase 2).
--
-- قرارات معتمدة تُطبَّق هنا أو تُوثَّق (راجع مذكرة المطابقة):
--   - D1 (تسمية slug مسمّاة تحت الأب hermes-agent--researcher): اتفاق تسمية
--     لمرحلة الإنشاء (Phase 2) — لا عمود في هذه الهجرة؛ والـ slug هوية لا
--     مؤشر أبوة (الأبوة تُقرأ من هذا الجدول وحده).
--   - D2 (النقل بـ is_admin() فقط): تعريف فقط — لا نقل يُنفَّذ هنا، ولا
--     إجراء نقل في هذه الهجرة.
--   - D3 (Emergency Stop): دلالات تصميمية فقط (§8.4) — لا إجراء هنا.
--   - D4 (كنس التطهير داخل كنس الموزّع job 22): تصميم فقط — بلا وظيفة
--     cron جديدة هنا.
--   - D7 (قائمة سماح type ‏['hermes','muse','sub_agent']‏): تحقق خادم
--     (server-side) في Phase 2 — بلا CHECK على ai_agents.type هنا (قرار 15).
--   - D9: السجلات الكنسية 165/166/167 ‏(082000/082100/082200)‏ موثَّقة فقط؛
--     وحذف المكرر ‏(081655/081712/081733)‏ يحتاج أمرًا منفصلًا — لم يُحذف هنا.
--   - D10: احتفاظ ai_agent_activity ‏180 يومًا — سياسة حذف (وثيقة مستقلة)؛
--     بلا تطهير هنا.
--   - D12: انتهاء المنح الافتراضي ‏created_at + 90 يومًا — يُطبَّق في 169
--     كقيمة افتراضية للعمود، ويضعه إجراء المنح صراحةً في Phase 2.
--
-- ما لا تتضمنه هذه الهجرة عمدًا (§19.2): لا تعديل على ai_agents (أعمدة/
-- سياسات)؛ لا 170+؛ لا Edge Functions؛ لا cron؛ لا حذف سجلات مكررة.
--
-- التراجع: migrations/_rollback/168_agent_relationships.down.sql (§12).
-- التطبيق الحي: بأمر صريح منفصل من محمود + تسجيل فوري في
-- supabase_migrations.schema_migrations بإصدار timestamp جديد غير متصادم
-- (لا يُخترع هنا — يُحدَّد وقت التطبيق الحي) — راجع §11.2.
-- ----------------------------------------------------------------------------

-- ── 1) جدول العلاقات — مصدر الحقيقة الوحيد للأبوة ──────────────────────────
-- parent/child قابلان لـ NULL عمدًا (بلا NOT NULL): FK بـ ON DELETE SET NULL
-- يحتاج NULL عند حذف وكيل — وإلا فشل الحذف بانتهاك NOT NULL (مثبت تنفيذًا
-- 2026-12-03 قبل الإصلاح). والإدراج بطرف NULL مرفوض بـ trigger أدناه
-- (end_orphaned_relationship) — فالـ NULL لا يأتي إلا من فعل FK عند الحذف.
create table if not exists public.ai_agent_relationships (
    id uuid primary key default gen_random_uuid(),
    parent_agent_id uuid references public.ai_agents(id) on delete set null,
    child_agent_id uuid references public.ai_agents(id) on delete set null,
    relationship_type text not null default 'independent'
        check (relationship_type in ('independent')),
    status text not null default 'active'
        check (status in ('active', 'paused', 'suspended', 'ended')),
    owner_id uuid not null references auth.users(id) on delete cascade,
    created_by uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    ended_at timestamptz,
    ended_reason text,
    unique (parent_agent_id, child_agent_id),
    check (parent_agent_id <> child_agent_id)
);

comment on table public.ai_agent_relationships is
    'مصدر الحقيقة الوحيد للأبوة (قرار 5). بلا عمود مرآة على ai_agents. '
    'العامل (ai_workers) ليس صف ai_agents فلا يدخل هذا الجدول أبدًا (F3) — '
    'أبوة العامل عمود parent_agent_id في ai_workers وحده. '
    'إنهاء العلاقة وإعادة التعيين يحفظان التاريخ (صفوف ended لا حذف). '
    'حذف وكيل يُصفّر طرفه (FK SET NULL) ويُنهي الصف عبر trigger '
    'end_orphaned_relationship (ended_reason parent_deleted/child_deleted).';

-- أب نشط واحد لكل ابن (قرار أ): فهرس فريد جزئي — يرفض أبًا نشطًا ثانيًا
-- على مستوى قاعدة البيانات. إعادة التعيين = إنهاء الصف النشط
-- (status='ended' + ended_at + ended_reason='re_parented') ثم إدراج صف
-- جديد، داخل معاملة واحدة.
create unique index if not exists idx_rel_one_active_parent
    on public.ai_agent_relationships (child_agent_id)
    where status = 'active';
create index if not exists idx_rel_parent_status
    on public.ai_agent_relationships (parent_agent_id, status);
create index if not exists idx_rel_owner_status
    on public.ai_agent_relationships (owner_id, status);

-- ── 2) دالة منع الدوائر + trigger (§2.4) ───────────────────────────────────
-- تقرأ سلسلة الأسلاف بـ CTE تكراري صاعد من الأب المقترح عبر صفوف
-- status='active' فقط؛ تأخذ قفلًا استشاريًا واحدًا يسرّع كل كتّاب العلاقات
-- (يغلق سباق إدراجين متزامنين — حتى مع سلسلة فارغة) + أقفال FOR UPDATE
-- على صفوف العلاقات في السلسلة؛ وترفض إن كان الطفل المقترح
-- سلفًا للأب المقترح. حد السلسلة 50 مستوى كحد أمان داخلي (أي سلسلة أعمق
-- تُرفض كدائرة محتملة — قيد تصميمي موثَّق لا قرار معماري).
create or replace function public.prevent_agent_cycle()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
    v_depth integer;
    v_is_ancestor boolean;
begin
    -- الصفوف غير النشطة لا تصنع دائرة: الإنهاء/الإيقاف لا يُفحص.
    if new.status <> 'active' then
        return new;
    end if;

    -- 0) تسلسل كتّاب العلاقات — قفل استشاري واحد على مستوى الجدول
    --    (transaction-scoped: يُحرَّر عند COMMIT/ROLLBACK تلقائيًا، بلا
    --    حالة دائمة وبلا خطر تسرب). بدونه: سلسلة أسلاف فارغة = لا صفوف
    --    تُقفل، فينجح إدراجان متزامنان (A→B و B→A) معًا ويعتمدان دائرة
    --    (مثبت تنفيذًا بجلستين منفصلتين 2026-12-03 قبل الإصلاح).
    --    لماذا قفل واحد لا قفل الزوج على ai_agents؟ قفل الزوج يمنع سباق
    --    الحافتين المتجاورتين فقط؛ أما دائرة من 4 حواف (A→B، B→C، C→D،
    --    D→A) فيمكن لحافتيها غير المتجاورتين أن تُدرجا معًا بلا وكيل
    --    مشترك. القفل الواحد يسرّع كل كتّاب العلاقات — والتكلفة ~صفر
    --    (الكتابة نادرة وبموافقة مالك) — فيغلق السباق العام لا حالة
    --    الحافتين فقط. المفتاح (168، 1) = الهجرة 168، حارس الدائرة.
    perform pg_advisory_xact_lock(168, 1);

    -- 1) سلسلة الأسلاف من الأب المقترح (صفوف active فقط، باستثناء الصف
    --    نفسه عند UPDATE حتى لا يُحسب رابطه القديم دائرةً وهمية).
    -- 2) قفل صفوف العلاقات في السلسلة قبل إعادة الفحص.
    -- 3) إعادة حساب السلسلة بعد القفل، ثم الحكم.
    perform 1
    from (
        with recursive ancestors(node_id, rel_id, depth) as (
            select new.parent_agent_id, null::uuid, 0
            union all
            select r.parent_agent_id, r.id, a.depth + 1
            from ancestors a
            join public.ai_agent_relationships r
              on r.child_agent_id = a.node_id
             and r.status = 'active'
             and r.id <> new.id
            where a.depth < 50
        )
        select node_id, rel_id from ancestors where rel_id is not null
    ) chain
    join public.ai_agent_relationships r on r.id = chain.rel_id
    for update of r;

    with recursive ancestors(node_id, depth) as (
        select new.parent_agent_id, 0
        union all
        select r.parent_agent_id, a.depth + 1
        from ancestors a
        join public.ai_agent_relationships r
          on r.child_agent_id = a.node_id
         and r.status = 'active'
         and r.id <> new.id
        where a.depth < 50
    )
    select
        exists (select 1 from ancestors where node_id = new.child_agent_id),
        max(depth)
      into v_is_ancestor, v_depth
      from ancestors;

    if v_is_ancestor then
        raise exception 'دائرة أبوة مرفوضة: الوكيل % سلفٌ للوكيل % — لا يمكن أن يكون ابنه',
            new.child_agent_id, new.parent_agent_id
            using errcode = 'check_violation';
    end if;

    if v_depth >= 50 then
        raise exception 'سلسلة الأبوة تجاوزت 50 مستوى — تُرفض كدائرة محتملة'
            using errcode = 'check_violation';
    end if;

    return new;
end;
$$;

comment on function public.prevent_agent_cycle() is
    'منع الدائرة غير المباشرة في ai_agent_relationships (§2.4): قفل استشاري '
    'واحد يسرّع كتّاب العلاقات (168، 1) + CTE تكراري على صفوف active + '
    'أقفال FOR UPDATE + حد سلسلة 50 مستوى.';

drop trigger if exists trg_prevent_agent_cycle on public.ai_agent_relationships;
create trigger trg_prevent_agent_cycle
    before insert or update of parent_agent_id, child_agent_id, status
    on public.ai_agent_relationships
    for each row execute function public.prevent_agent_cycle();

-- ── 2ب) دالة إنهاء العلاقة اليتيمة + trigger (دلالات حذف FK — مانع 1) ─────
-- عند حذف وكيل: فعل FK يصفّر طرفه (SET NULL) فيُنهي هذا الـ trigger الصف
-- في نفس البيان (status='ended' + ended_at + ended_reason صريح) — فالصف
-- اليتيم المنتهي: (أ) تاريخ محفوظ لا محذوف؛ (ب) لا يحجب أبًا جديدًا للابن
-- الباقي (الفهرس الجزئي active فقط)؛ (ج) لا يدخل فحص الدائرة (active فقط).
-- والإدراج بطرف NULL مرفوض: العلاقة تُنشأ بين وكيلين قائمين دائمًا.
-- ترتيب التنفيذ الأبجدي ('trg_end_...' قبل 'trg_prevent_...') يجعل هذا
-- الـ trigger يعمل أولًا، فيرى prevent_agent_cycle الصف منتهيًا فيتخطاه.
-- وإن عُكس الترتيب لسبب ما: فحص الدائرة مع أب NULL لا يجد سلسلة فيمرّ
-- أيضًا — فلا مسار يرفض تصفير FK.
create or replace function public.end_orphaned_relationship()
returns trigger
language plpgsql
as $$
begin
    if tg_op = 'INSERT' then
        if new.parent_agent_id is null or new.child_agent_id is null then
            raise exception 'علاقة بلا طرف مرفوضة: parent_agent_id و child_agent_id إلزاميان عند الإنشاء'
                using errcode = 'check_violation';
        end if;
        return new;
    end if;
    -- UPDATE: تصفير طرف (فعل FK عند حذف وكيل) يُنهي الصف — إلا إن كان
    -- منتهيًا أصلًا (فيُحفَظ سبب الإنهاء الأصلي وتاريخه بلا كتابة فوقهما).
    if (new.parent_agent_id is null or new.child_agent_id is null)
        and old.status <> 'ended' then
        new.status := 'ended';
        new.ended_at := now();
        new.ended_reason := case when new.parent_agent_id is null
            then 'parent_deleted' else 'child_deleted' end;
    end if;
    return new;
end;
$$;

comment on function public.end_orphaned_relationship() is
    'إنهاء علاقة يتيمة عند حذف وكيل (§2.4-3): FK SET NULL يُنهي الصف '
    '(ended + ended_reason parent_deleted/child_deleted)؛ والإدراج بطرف '
    'NULL مرفوض.';

drop trigger if exists trg_end_orphaned_relationship on public.ai_agent_relationships;
create trigger trg_end_orphaned_relationship
    before insert or update of parent_agent_id, child_agent_id
    on public.ai_agent_relationships
    for each row execute function public.end_orphaned_relationship();

-- ── 3) جدول إعدادات الفريق لكل أب (إصلاح F1 + إغلاق D11) ───────────────────
-- السقف صفةٌ للأب لا لصف علاقة واحدة. max_children NULL = الافتراضي 3
-- (قرار 1؛ النطاق 1–10 يضبطه المالك البشري وحده).
-- direct_create_allowed: منح الإنشاء المباشر لأب موثوق (قرار 2؛ الافتراضي:
-- الإنشاء عبر موافقة المالك).
-- max_concurrent_workers: حد العمال المتزامنين للأب — 5 افتراضيًا (D11).
create table if not exists public.ai_agent_team_settings (
    parent_agent_id uuid primary key references public.ai_agents(id) on delete cascade,
    owner_id uuid not null references auth.users(id) on delete cascade,
    max_children integer check (max_children is null or max_children between 1 and 10),
    direct_create_allowed boolean not null default false,
    max_concurrent_workers integer not null default 5 check (max_concurrent_workers between 1 and 10),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

comment on table public.ai_agent_team_settings is
    'إعدادات الفريق لكل أب (F1): سقف الأبناء (NULL = الافتراضي 3، قرار 1) + '
    'منح الإنشاء المباشر (قرار 2) + حد العمال المتزامنين 5 (D11).';
comment on column public.ai_agent_team_settings.max_children is
    'NULL = الافتراضي 3 أبناء لكل أب (قرار 1)؛ القيمة المضبوطة 1–10.';

create index if not exists idx_team_settings_owner
    on public.ai_agent_team_settings (owner_id);

-- ── 4) CHECK الدور على ai_session_participants.role (§2.3) ─────────────────
-- القيم الحية participant ‏×5‏ + coordinator ‏×2‏ (بلا NULL — تحقق حي
-- 2026-12-03 أثناء المعاينة المحلية). coordinator دور المنسّق: الـ runtime
-- يكتبه عند كل إنشاء جلسة (handlers.js:804/:889 — agent_key='orchestrator'
-- بدور coordinator؛ وruntime-core.js:216 يشترطه لاستراتيجية coordinator)،
-- فالقائمة الأربع هي الحد الأدنى الآمن. الدور child يميّز الفرعي المشارك
-- في الجلسة عن participant العادي (بلا كاتب بعد — Phase 2+)؛ وinvitee قيمة
-- محجوزة لمشارك مدعو لم ينضم بعد (بلا كاتب بعد — متميزة عن status='invited').
do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'ai_session_participants_role_check') then
        alter table public.ai_session_participants
            add constraint ai_session_participants_role_check
            check (role in ('participant', 'child', 'invitee', 'coordinator'));
    end if;
end $$;

-- ── 5) RLS (§5) — قراءة للمالك/الإداري فقط؛ بلا سياسة كتابة للمستخدم ────────
-- الكتابة المباشرة من المستخدم ممنوعة: كل كتابة تتم عبر service_role داخل
-- Edge Functions فقط (Phase 2). بلا سياسة INSERT/UPDATE/DELETE للمستخدم
-- تُرفض الكتابة المباشرة تلقائيًا. لا سياسة لـ anon إطلاقًا.
alter table public.ai_agent_relationships enable row level security;
alter table public.ai_agent_team_settings enable row level security;

do $$
begin
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_agent_relationships' and policyname = 'Hub owners read relationships') then
        create policy "Hub owners read relationships" on public.ai_agent_relationships
            for select to public using (auth.uid() = owner_id or is_admin());
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_agent_team_settings' and policyname = 'Hub owners read team settings') then
        create policy "Hub owners read team settings" on public.ai_agent_team_settings
            for select to public using (auth.uid() = owner_id or is_admin());
    end if;
end $$;

-- ── التحقق بعد التطبيق (استعلامات قراءة فقط) ───────────────────────────────
-- select tablename, rowsecurity from pg_tables where tablename in ('ai_agent_relationships','ai_agent_team_settings');
-- select policyname, cmd from pg_policies where tablename in ('ai_agent_relationships','ai_agent_team_settings');
-- select indexname from pg_indexes where tablename = 'ai_agent_relationships' and indexname like 'idx_rel_%';
-- select conname from pg_constraint where conrelid = 'public.ai_agent_relationships'::regclass;
-- select tgname from pg_trigger where tgrelid = 'public.ai_agent_relationships'::regclass and not tgisinternal;
-- select conname from pg_constraint where conrelid = 'public.ai_session_participants'::regclass and conname = 'ai_session_participants_role_check';
-- -- يجب أن يفشل (CHECK الذاتية): insert بعلاقة وكيل أبًا لنفسه.
-- -- يجب أن يفشل (الفهرس الجزئي): أب نشط ثانٍ لنفس الابن.
-- -- يجب أن يفشل (end_orphaned_relationship): insert بطرف NULL.
-- -- يجب أن ينجح: حذف وكيل له علاقة يُنهي الصف (parent_deleted/child_deleted).
