/**
 * agent-hub-rls-runtime.test.mjs — اختبار RLS التنفيذي لجداول مركز الوكلاء
 * (Phase 3، Stage 7 — تدقيق RLS التشغيلي).
 *
 * مستويات التحقق (بصراحة، لا يُخلَط بعضها ببعض):
 *   (1) فحص تعريف ثابت (يعمل دائمًا، بلا شبكة): نصوص الهجرات 164/166/167
 *       تحوي الجداول + RLS + السياسات المتوقعة بالأسماء والأنماط.
 *   (2) فحص تنفيذي بلا هوية (يتطلب HUB_RLS_LIVE=1 + شبكة): probes حقيقية
 *       بمفتاح anon العام (publishable key — يُقرأ من supabase-config.js
 *       في المستودع، لا يُكتب هنا) ضد PostgREST والـ Edge Function.
 *       يثبت أن المجهول يُرفَض — لا يثبت عزل مالك عن مالك.
 *   (3) فحص تنفيذي بهويتين (يتطلب HUB_TEST_USER_A_JWT +
 *       HUB_TEST_USER_B_JWT): مالك A مقابل مالك B عبر PostgREST مباشرة
 *       (تجاوز الواجهة) — الصفوف تُنشأ وتُقرأ وتُعدَّل وتُحذف كـ A/B.
 *       بدون هاتين الهويتين تُتخطى هذه الاختبارات برسالة تحدد المطلوب
 *       بدقة (انظر PENDING_REQUEST أدناه) — لا تُنشأ هويات إنتاج هنا.
 *
 * ما هو مطلوب لتشغيل (3) — طلب معلّق للمنسق الرئيسي (لا يُنفَّذ هنا):
 *   PENDING_REQUEST:
 *   - حسابا اختبار في Supabase Auth على مشروع srnelrdpqkcntbgudyto
 *     (لا حسابات إنتاج حقيقية): مستخدم A ومستخدم B، عاديان (غير إداريين،
 *     بلا دور admin ولا owner_capability('admin'))، بكلمتي مرور اختبار.
 *   - لماذا: إثبات أن A لا يقرأ/يعدّل/يحذف بيانات B عبر PostgREST مباشرة
 *     يتطلب رمزي JWT لمستخدمين حقيقيين مختلفين — لا بديل عنه (المحاكاة
 *     بـ service_role تتجاوز RLS وتخفي المشكلة؛ وهذا ممنوع هنا).
 *   - كيف يُسلَّم: رمزا JWT (access_token) لمستخدم الاختبار A وB عبر
 *     متغيري البيئة HUB_TEST_USER_A_JWT وHUB_TEST_USER_B_JWT عند التشغيل
 *     فقط — بلا كتابة في ملفات وبلا إرسال في محادثة.
 *   - التنظيف: الاختبار يحذف كل صف ينشئه (A يحذف صفوفه في النهاية)؛
 *     وإن فشل التنظيف تُحذف الصفوف يدويًا من ai_tasks/ai_shared_memory/
 *     ai_collaboration_sessions/ai_approval_requests حيث owner_id = A.
 *   - البديل إن تعذّر: يبقى التحقق عند المستوى (2) + فحص التعريف (1)
 *     ويُسجَّل (3) كـ «لم يُنفَّذ — بانتظار هويتي اختبار».
 *
 * حدود النطاق (موثقة، لا تُتجاهل بصمت):
 * - لا مسار تخزين (Storage) خاص بالمركز: الهجرات 164/166/167 بلا أي
 *   إشارة إلى storage — لا bucket يُختبَر (يُثبَت بفحص ثابت أدناه).
 * - لا RPC خاص بالمركز: الواجهة الخادمية هي hub-agent-runtime (Edge
 *   Function)؛ is_admin/owner_capability دالتا تفويض فقط — يُختبَر
 *   نداؤهما كمجهول (401) وكمستخدم عادي (يعمل) في (2)/(3).
 * - لا جدول ai_task_idempotency إطلاقًا: عدم التكرار فهارس فريدة فقط
 *   (ai_tasks + ai_task_executions) — تصحيح لسجل سابق ذكر الجدول.
 * - جداول 166/167 غير مطبَّقة حيًا بعد: فحوصاتها الحية تتوقع 404
 *   (الجدول غائب) حتى تُطبَّق الهجرات — وهذا نفسه دليل على عدم التطبيق.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ── (1) فحص تعريف ثابت ── */

const HUB_TABLES_164 = [
    'ai_collaboration_sessions', 'ai_tasks', 'ai_messages', 'ai_session_participants',
    'ai_agent_connections', 'ai_agent_capabilities', 'ai_task_assignments',
    'ai_shared_memory', 'ai_memory_permissions', 'ai_approval_requests',
    'ai_agent_activity', 'ai_integration_logs',
];
const PARENT_TABLES = ['ai_collaboration_sessions', 'ai_tasks', 'ai_shared_memory', 'ai_approval_requests'];
const CHILD_TABLES = ['ai_session_participants', 'ai_messages', 'ai_task_assignments', 'ai_memory_permissions'];
const ADMIN_ONLY_TABLES = ['ai_agent_connections', 'ai_agent_capabilities'];

test('(1) الهجرة 164: الجداول الـ12 + RLS مفعّلة + سياسة FOR ALL واحدة لكل جدول', () => {
    const sql = read('migrations/164_agent_hub.sql');
    for (const t of HUB_TABLES_164) {
        assert.ok(sql.includes(`create table if not exists public.${t}`), `جدول ${t} مفقود من 164`);
        assert.ok(sql.includes(`alter table public.${t} enable row level security`), `RLS غير مفعّلة على ${t}`);
    }
    for (const t of PARENT_TABLES) {
        assert.match(sql, new RegExp(`create policy "Hub owners manage (sessions|tasks|memory|approvals)" on public\\.${t}`), `سياسة مالكين مفقودة على ${t}`);
    }
    for (const t of CHILD_TABLES) {
        assert.ok(sql.includes(`on public.${t}`), `سياسة تابعة مفقودة على ${t}`);
        assert.ok(sql.includes('exists (select 1 from public.'), `سياسة ${t} ليست عبر EXISTS على الأب`);
    }
    for (const t of ADMIN_ONLY_TABLES) {
        assert.match(sql, new RegExp(`create policy "Hub admins manage (connections|capabilities)" on public\\.${t}`), `سياسة إدارية مفقودة على ${t}`);
    }
    // النمط الموحد: مالك أو إداري — بلا استثناء مفتوح.
    assert.ok(sql.includes('(auth.uid() = owner_id or is_admin())'), 'نمط المالك-أو-الإداري مفقود');
    assert.ok(sql.includes('using (is_admin())'), 'نمط الإداري-فقط مفقود');
    // بلا أعمدة أسرار في أي جدول من الـ12 (تُفحص التعريفات بعد حذف
    // التعليقات — سطر 31 يذكر credentials_encrypted في تعليق فقط).
    const noComments = sql.replace(/--[^\n]*/g, '');
    assert.equal(/api_key|password|secret|credentials_encrypted|token/i.test(noComments), false, 'عمود سر في 164؟');
});

test('(1) الهجرة 166: تنفيذات + RLS + سياسة مالكين؛ ولا جدول ai_task_idempotency', () => {
    const sql = read('migrations/166_agent_hub_runtime_orchestration.sql');
    assert.ok(sql.includes('create table if not exists public.ai_task_executions'), 'جدول التنفيذات مفقود');
    assert.ok(sql.includes('alter table public.ai_task_executions enable row level security'), 'RLS التنفيذات مفقودة');
    assert.ok(sql.includes('"Hub owners manage executions"'), 'سياسة التنفيذات مفقودة');
    assert.equal(sql.includes('create table if not exists public.ai_task_idempotency'), false, 'لا جدول ai_task_idempotency — عدم التكرار فهارس فريدة فقط');
    assert.ok(sql.includes('idx_hub_executions_idempotency'), 'فهرس عدم تكرار التنفيذات مفقود');
    assert.ok(sql.includes('idx_hub_tasks_idempotency'), 'فهرس عدم تكرار المهام مفقود');
});

test('(1) الهجرة 167: أدوات (إداري فقط) + ميزانيات (مالك أو إداري) + RLS', () => {
    const sql = read('migrations/167_agent_hub_phase3_governance.sql');
    assert.ok(sql.includes('create table if not exists public.ai_hub_tools'), 'جدول الأدوات مفقود');
    assert.ok(sql.includes('alter table public.ai_hub_tools enable row level security'), 'RLS الأدوات مفقودة');
    assert.ok(sql.includes('"Hub admins manage tools"'), 'سياسة الأدوات الإدارية مفقودة');
    assert.ok(sql.includes('create table if not exists public.ai_hub_budgets'), 'جدول الميزانيات مفقود');
    assert.ok(sql.includes('alter table public.ai_hub_budgets enable row level security'), 'RLS الميزانيات مفقودة');
    assert.ok(sql.includes('"Hub owners manage budgets"'), 'سياسة الميزانيات مفقودة');
});

test('(1) لا مسار تخزين خاص بالمركز، ولا مفتاح خدمة في هذا الملف', () => {
    for (const f of ['migrations/164_agent_hub.sql', 'migrations/166_agent_hub_runtime_orchestration.sql', 'migrations/167_agent_hub_phase3_governance.sql']) {
        assert.equal(/storage\./.test(read(f)), false, `${f} يشير إلى Storage؟`);
    }
    // لا مفتاح خدمة (service role) أبدًا: استخدامه يتجاوز RLS ويخفي
    // المشكلة. يُفحَص أن متغيرات البيئة المقروءة هي المسموحة فقط
    // (بوابة حية + رمزا اختبار) — بلا أي متغير مفتاح خدمة.
    const self = read('tests/agent-hub-rls-runtime.test.mjs');
    const envNames = [...self.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]);
    const allowed = new Set(['HUB_RLS_LIVE', 'HUB_TEST_USER_A_JWT', 'HUB_TEST_USER_B_JWT']);
    assert.ok(envNames.length > 0, 'لا متغيرات بيئة في الملف؟');
    for (const name of envNames) assert.ok(allowed.has(name), `متغير بيئة غير مسموح في ملف اختبار RLS: ${name}`);
});

/* ── (2)+(3) فحوصات تنفيذية حية (مبوَّبة بالبيئة) ── */

const LIVE = process.env.HUB_RLS_LIVE === '1';
const JWT_A = process.env.HUB_TEST_USER_A_JWT || '';
const JWT_B = process.env.HUB_TEST_USER_B_JWT || '';

function publicConfig() {
    const src = read('supabase-config.js');
    const url = src.match(/url:\s*"([^"]+)"/)?.[1] || '';
    const anonKey = src.match(/anonKey:\s*"([^"]+)"/)?.[1] || '';
    return { url, anonKey };
}

function subOf(jwt) {
    try {
        const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
        return payload.sub || '';
    } catch { return ''; }
}

async function rest({ url, anonKey }, table, { jwt = null, method = 'GET', body = null, query = 'select=id&limit=5' } = {}) {
    const headers = { apikey: anonKey, 'Content-Type': 'application/json' };
    if (jwt) headers.Authorization = `Bearer ${jwt}`;
    const res = await fetch(`${url}/rest/v1/${table}?${query}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
}

test('(2) مجهول عبر PostgREST: الجداول الـ12 تُرفَض 401 (بلا قراءة وبلا كتابة)', async (t) => {
    if (!LIVE) { t.skip('يتطلب HUB_RLS_LIVE=1 + شبكة — فحص بلا هوية غير منفَّذ في هذا التشغيل'); return; }
    const cfg = publicConfig();
    assert.ok(cfg.url && cfg.anonKey, 'إعداد Supabase العام مفقود من supabase-config.js');
    for (const tableName of HUB_TABLES_164) {
        const r = await rest(cfg, tableName);
        assert.equal(r.status, 401, `${tableName}: المتوقع 401 للمجهول، جاء ${r.status} — ${JSON.stringify(r.data)?.slice(0, 120)}`);
        assert.equal(r.data?.code, '42501', `${tableName}: كود الرفض المتوقع 42501 (is_admin بلا EXECUTE للمجهول)`);
    }
    // كتابة كمجهول تُرفَض أيضًا.
    const w = await rest(cfg, 'ai_tasks', {
        method: 'POST', query: '',
        body: { owner_id: '00000000-0000-0000-0000-000000000000', title: 'probe', status: 'pending' },
    });
    assert.equal(w.status, 401, `كتابة مجهولة: المتوقع 401، جاء ${w.status}`);
    // دالة التفويض نفسها مرفوضة للمجهول.
    const rpc = await rest(cfg, 'rpc/is_admin', { method: 'POST', query: '', body: {} });
    assert.equal(rpc.status, 401, `rpc/is_admin كمجهول: المتوقع 401، جاء ${rpc.status}`);
});

test('(2) جداول 166/167 غير مطبَّقة: PostgREST يرد 404 (الجدول غائب) — دليل عدم التطبيق', async (t) => {
    if (!LIVE) { t.skip('يتطلب HUB_RLS_LIVE=1 + شبكة'); return; }
    const cfg = publicConfig();
    for (const tableName of ['ai_task_executions', 'ai_hub_tools', 'ai_hub_budgets']) {
        const r = await rest(cfg, tableName);
        assert.equal(r.status, 404, `${tableName}: المتوقع 404 قبل تطبيق الهجرة، جاء ${r.status}`);
        assert.equal(r.data?.code, 'PGRST205', `${tableName}: كود غياب الجدول المتوقع PGRST205`);
    }
});

test('(2) hub-agent-runtime بلا JWT يرد 401 (بوابة الدالة نفسها)', async (t) => {
    if (!LIVE) { t.skip('يتطلب HUB_RLS_LIVE=1 + شبكة'); return; }
    const cfg = publicConfig();
    const res = await fetch(`${cfg.url}/functions/v1/hub-agent-runtime`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list_tasks' }),
    });
    assert.equal(res.status, 401, `المتوقع 401 بلا JWT، جاء ${res.status}`);
});

test('(3) مالك A مقابل مالك B عبر PostgREST مباشرة: عزل قراءة/كتابة/حذف', async (t) => {
    if (!JWT_A || !JWT_B) {
        t.skip('يتطلب HUB_TEST_USER_A_JWT + HUB_TEST_USER_B_JWT — انظر PENDING_REQUEST في رأس الملف: حسابا اختبار A/B عاديان (غير إداريين) على مشروع srnelrdpqkcntbgudyto');
        return;
    }
    const cfg = publicConfig();
    const uidA = subOf(JWT_A);
    const uidB = subOf(JWT_B);
    assert.ok(uidA && uidB && uidA !== uidB, 'رمزا JWT يجب أن يكونا لمستخدمين مختلفين');
    const created = []; // {table, id} للحذف في النهاية
    try {
        // A ينشئ صفًا في كل جدول مالك مباشرة (تجاوز الواجهة).
        const task = await rest(cfg, 'ai_tasks', {
            jwt: JWT_A, method: 'POST', query: 'select=id',
            body: { owner_id: uidA, title: 'RLS probe A', status: 'pending' },
        });
        assert.equal(task.status, 201, `إنشاء A لمهمة: المتوقع 201، جاء ${task.status} — ${JSON.stringify(task.data)?.slice(0, 200)}`);
        const taskId = task.data?.[0]?.id || task.data?.id;
        assert.ok(taskId, 'معرّف المهمة المنشأة مفقود');
        created.push({ table: 'ai_tasks', id: taskId });
        const mem = await rest(cfg, 'ai_shared_memory', {
            jwt: JWT_A, method: 'POST', query: 'select=id',
            body: { owner_id: uidA, title: 'RLS probe A', content: 'probe', memory_type: 'knowledge', category: 'general', access_level: 'private' },
        });
        assert.equal(mem.status, 201, `إنشاء A لذاكرة: المتوقع 201، جاء ${mem.status}`);
        const memId = mem.data?.[0]?.id || mem.data?.id;
        if (memId) created.push({ table: 'ai_shared_memory', id: memId });

        // B لا يرى صفوف A إطلاقًا (قراءة مباشرة).
        const bSeesTasks = await rest(cfg, 'ai_tasks', { jwt: JWT_B, query: 'select=id' });
        assert.equal(bSeesTasks.status, 200, `قراءة B للمهام: المتوقع 200، جاء ${bSeesTasks.status}`);
        assert.equal((bSeesTasks.data || []).some((r) => r.id === taskId), false, 'B رأى مهمة A — تسرب عزل!');
        const bSeesMem = await rest(cfg, 'ai_shared_memory', { jwt: JWT_B, query: 'select=id' });
        assert.equal((bSeesMem.data || []).some((r) => r.id === memId), false, 'B رأى ذاكرة A — تسرب عزل!');

        // B لا يعدّل ولا يحذف صفوف A (أي 401/403/404 = رفض؛ 200/204 = فشل).
        const bPatch = await rest(cfg, 'ai_tasks', {
            jwt: JWT_B, method: 'PATCH', query: `id=eq.${taskId}`,
            body: { title: 'RLS probe B takeover' },
        });
        assert.ok(bPatch.status === 401 || bPatch.status === 403 || bPatch.status === 404, `تعديل B لمهمة A: المتوقع رفض، جاء ${bPatch.status}`);
        const bDel = await rest(cfg, 'ai_tasks', { jwt: JWT_B, method: 'DELETE', query: `id=eq.${taskId}` });
        assert.ok(bDel.status === 401 || bDel.status === 403 || bDel.status === 404, `حذف B لمهمة A: المتوقع رفض، جاء ${bDel.status}`);

        // A ما زال يرى صفه سليمًا بعد محاولات B.
        const aSees = await rest(cfg, 'ai_tasks', { jwt: JWT_A, query: `select=id,title&id=eq.${taskId}` });
        assert.equal((aSees.data || []).length, 1, 'صف A اختفى بعد محاولات B');
        assert.equal(aSees.data[0].title, 'RLS probe A', 'عنوان صف A تغيّر — تعديل B نجح!');

        // الجداول الإدارية فقط: حتى A العادي لا ينشئ فيها.
        const conn = await rest(cfg, 'ai_agent_connections', {
            jwt: JWT_A, method: 'POST', query: 'select=id',
            body: { agent_id: '00000000-0000-0000-0000-000000000000', provider: 'openai' },
        });
        assert.ok(conn.status === 401 || conn.status === 403, `إنشاء A في جدول إداري: المتوقع رفض، جاء ${conn.status}`);
    } finally {
        // تنظيف: A يحذف صفوفه (بترتيب عكسي).
        for (const row of created.reverse()) {
            await rest(cfg, row.table, { jwt: JWT_A, method: 'DELETE', query: `id=eq.${row.id}` });
        }
    }
});
