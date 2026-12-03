/**
 * agent-hub-phase3-observability.test.mjs — قابلية المراقبة (Phase 3، Stage 7).
 *
 * 1) list_activity: قراءة سجل التدقيق بعزل مالكين + فلاتر + 401 بلا هوية.
 * 2) اكتمال التدقيق: نجاح/رسالة ميتة/رفض ذاكرة/مطالبة الموزّع — بلا تكرار
 *    وبلا محتوى مطالبات أو ذاكرة أو أسرار في أي تفاصيل تدقيق.
 * 3) نظافة الأخطاء: 500 عامة بلا نص خام؛ سجل index.ts المنظم بلا أسرار.
 * 4) توصيل الواجهة: نشاط حي + أحداث أمان + قائمة إعادة محاولة + صحة
 *    مزوّدين + سجل تنفيذ + تأكيد قبل الإلغاء/حذف الحد.
 *
 * وهميات حتمية فقط — بلا شبكة وبلا مفاتيح. التنفيذ الحي غير مُثبَت.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHubRuntime, HUB_RUNTIME_ACTIONS } from '../supabase/functions/hub-agent-runtime/handlers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ── قاعدة بيانات وهمية (نفس أدنى واجهة عميل Supabase) ── */
const UNIQUE_KEYS = {
    ai_tasks: [(r) => (r.idempotency_key ? ["owner_id", "idempotency_key"] : null)],
    ai_task_executions: [(r) => (r.idempotency_key ? ["task_id", "idempotency_key"] : null)],
    ai_messages: [(r) => (r.task_id && r.correlation_id ? ["task_id", "correlation_id", "message_type"] : null)],
    ai_session_participants: [
        (r) => (r.agent_id ? ["session_id", "agent_id"] : null),
        (r) => (r.agent_key ? ["session_id", "agent_key"] : null),
    ],
};

class FakeQuery {
    constructor(db, table) {
        this.db = db; this.table = table;
        this.filters = []; this.orders = []; this.limitN = null;
        this.op = null; this.patch = null; this.insertRows = null; this.cols = '*';
    }
    select(cols) { if (!this.op) this.op = 'select'; if (cols) this.cols = cols; return this; }
    insert(rows) { this.op = 'insert'; this.insertRows = Array.isArray(rows) ? rows : [rows]; return this; }
    update(patch) { this.op = 'update'; this.patch = patch; return this; }
    eq(c, v) { this.filters.push([c, v]); return this; }
    order(c, { ascending } = {}) { this.orders.push([c, ascending !== false]); return this; }
    limit(n) { this.limitN = n; return this; }
    rows() { return this.db.tables[this.table] || (this.db.tables[this.table] = []); }
    matches(row) { return this.filters.every(([c, v]) => row[c] === v); }
    runSelect() {
        let rows = this.rows().filter((r) => this.matches(r));
        for (const [c, asc] of this.orders) {
            rows = rows.slice().sort((a, b) => String(a[c] ?? '').localeCompare(String(b[c] ?? '')) * (asc ? 1 : -1));
        }
        if (this.limitN != null) rows = rows.slice(0, this.limitN);
        return rows;
    }
    doInsert() {
        const out = [];
        for (const r of this.insertRows) {
            for (const keyFn of (UNIQUE_KEYS[this.table] || [])) {
                const keys = keyFn(r);
                if (!keys) continue;
                const clash = this.rows().some((row) => keys.every((k) => row[k] === r[k]));
                if (clash) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
            }
            const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...r };
            this.rows().push(row);
            out.push(row);
        }
        return { data: out, error: null };
    }
    async maybeSingle() {
        if (this.op === 'insert') { const r = this.doInsert(); return { data: r.data?.[0] ?? null, error: r.error }; }
        const rows = this.runSelect();
        return { data: rows[0] || null, error: null };
    }
    async single() {
        if (this.op === 'insert') {
            const r = this.doInsert();
            if (r.error) return { data: null, error: r.error };
            return { data: r.data[0], error: null };
        }
        const rows = this.runSelect();
        if (!rows.length) return { data: null, error: { message: 'No rows found', code: 'PGRST116' } };
        return { data: rows[0], error: null };
    }
    then(resolve, reject) {
        try {
            if (this.op === 'insert') {
                const r = this.doInsert();
                resolve({ data: r.data, error: r.error });
            } else if (this.op === 'update') {
                const rows = this.rows().filter((r) => this.matches(r));
                for (const r of rows) Object.assign(r, this.patch);
                resolve({ data: rows, error: null });
            } else {
                resolve({ data: this.runSelect(), error: null });
            }
        } catch (e) { reject(e); }
    }
}

function makeFakeDb() {
    const db = { tables: {} };
    db.from = (table) => new FakeQuery(db, table);
    return db;
}

function makeFakeProvider(behavior = 'ok') {
    const calls = [];
    const executeProvider = async (params) => {
        calls.push(params);
        const b = typeof behavior === 'function' ? behavior(params, calls.length) : behavior;
        if (b === 'rate_limit') { const e = new Error('تجاوزت حدّ المعدّل'); e.code = 'rate_limit'; e.retryable = true; throw e; }
        if (b === 'invalid_credentials') { const e = new Error('المفتاح مرفوض'); e.code = 'invalid_credentials'; e.retryable = false; throw e; }
        if (b === 'timeout') { const e = new Error('انتهت المهلة'); e.code = 'timeout'; e.retryable = true; throw e; }
        return {
            text: `رد وهمي من ${params.provider} للمهمة`,
            input_tokens: 10, output_tokens: 5, total_tokens: 15,
            cost: 0.0001, latency_ms: 120, finish_reason: 'stop',
            model: params.model || 'gpt-4o-mini', provider: params.provider, integration_id: params.integrationId,
        };
    };
    return { calls, executeProvider };
}

const OWNER_A = { userId: 'owner-a', isAdmin: false };
const OWNER_B = { userId: 'owner-b', isAdmin: false };
const ADMIN = { userId: 'admin-1', isAdmin: true };

function makeDeps(db, { caller = OWNER_A, isScheduler = false, provider = makeFakeProvider() } = {}) {
    let now = Date.parse('2026-12-03T10:00:00.000Z');
    return {
        adminClient: db,
        caller,
        isScheduler,
        nowMs: () => now,
        random: () => 0.5,
        newId: () => crypto.randomUUID(),
        resolveIntegration: async (p) => (p === 'nope' ? null : { id: `int-${p}`, provider: p }),
        executeProvider: provider.executeProvider,
        _provider: provider,
        _advance: (ms) => { now += ms; },
        _now: () => now,
    };
}

async function call(deps, body) {
    return await handleHubRuntime(deps, body);
}

function seedTask(db, overrides = {}) {
    const task = {
        id: crypto.randomUUID(), owner_id: 'owner-a', session_id: null,
        title: 'مهمة تجريبية', description: 'نفذ المطلوب', priority: 'medium',
        status: 'pending', strategy: 'direct', idempotency_key: null,
        delegation_depth: 0, max_agents: 5, max_attempts: 3, attempts: 0,
        claimed_at: null, claimed_by: null, started_at: null, finished_at: null,
        next_attempt_at: null, error_code: null, error_message: null,
        dead_letter_reason: null, cancel_requested_at: null, last_execution_id: null,
        output: null, deadline: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        ...overrides,
    };
    (db.tables.ai_tasks ||= []).push(task);
    return task;
}

function seedAssignment(db, taskId, agentKey, agentId = null, role = 'assignee') {
    const row = { id: crypto.randomUUID(), task_id: taskId, agent_id: agentId, agent_key: agentKey, role, created_at: new Date().toISOString() };
    (db.tables.ai_task_assignments ||= []).push(row);
    return row;
}

function seedAudit(db, ownerId, action, details = {}) {
    const row = { id: crypto.randomUUID(), owner_id: ownerId, session_id: null, agent_id: null, agent_key: 'chatgpt', action, details, created_at: new Date().toISOString() };
    (db.tables.ai_agent_activity ||= []).push(row);
    return row;
}

const table = (db, name) => db.tables[name] || [];

/* ═══════════════ (أ) list_activity ═══════════════ */

test('(أ) list_activity: عزل مالكين — A يرى صفوفه فقط، B لا يرى صفوف A، الإداري يرى الكل', async () => {
    const db = makeFakeDb();
    seedAudit(db, 'owner-a', 'task.created', { task_id: 't-a1' });
    seedAudit(db, 'owner-a', 'task.executed', { task_id: 't-a1' });
    seedAudit(db, 'owner-b', 'task.created', { task_id: 't-b1' });
    const asA = await call(makeDeps(db, { caller: OWNER_A }), { action: 'list_activity' });
    assert.equal(asA.status, 200, JSON.stringify(asA.json));
    assert.equal(asA.json.activity.length, 2);
    assert.ok(asA.json.activity.every((r) => r.details.task_id === 't-a1'));
    const asB = await call(makeDeps(db, { caller: OWNER_B }), { action: 'list_activity' });
    assert.equal(asB.json.activity.length, 1);
    assert.equal(asB.json.activity[0].details.task_id, 't-b1');
    const asAdmin = await call(makeDeps(db, { caller: ADMIN }), { action: 'list_activity' });
    assert.equal(asAdmin.json.activity.length, 3);
    assert.equal(asAdmin.json.total, 3);
});

test('(أ) list_activity: فلاتر (بادئة action، task_id، agent_key) + سقف الحد 100', async () => {
    const db = makeFakeDb();
    seedAudit(db, 'owner-a', 'task.created', { task_id: 't-1' });
    seedAudit(db, 'owner-a', 'a2a.impersonation_rejected', { task_id: 't-1' });
    seedAudit(db, 'owner-a', 'memory.created', { task_id: 't-2' });
    const byPrefix = await call(makeDeps(db), { action: 'list_activity', activity_action: 'task.' });
    assert.equal(byPrefix.json.activity.length, 1);
    assert.equal(byPrefix.json.activity[0].action, 'task.created');
    const byTask = await call(makeDeps(db), { action: 'list_activity', task_id: 't-1' });
    assert.equal(byTask.json.activity.length, 2);
    const byAgent = await call(makeDeps(db), { action: 'list_activity', agent_key: 'claude' });
    assert.equal(byAgent.json.activity.length, 0);
    const capped = await call(makeDeps(db), { action: 'list_activity', limit: 500 });
    assert.equal(capped.json.activity.length, 3); // 3 صفوف فقط — السقف 100 لا يخترع صفوفًا
    const asAdmin = await call(makeDeps(db, { caller: ADMIN }), { action: 'list_activity', owner_id: 'owner-a' });
    assert.equal(asAdmin.json.activity.length, 3);
});

test('(أ) list_activity: بلا هوية → 401، وإجراء مسجل في الموجّه (الإجمالي 40)', async () => {
    const db = makeFakeDb();
    seedAudit(db, 'owner-a', 'task.created', {});
    const r = await call(makeDeps(db, { caller: null }), { action: 'list_activity' });
    assert.equal(r.status, 401);
    assert.ok(HUB_RUNTIME_ACTIONS.includes('list_activity'));
    assert.equal(HUB_RUNTIME_ACTIONS.length, 40);
});

/* ═══════════════ (ب) اكتمال التدقيق ═══════════════ */

test('(ب) execute ناجح: task.executed مرة واحدة بالضبط (بلا تكرار)، وبلا task.execution_failed', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'لخّص هذا', idempotency_key: 'obs-ok-1' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const acts = table(db, 'ai_agent_activity');
    assert.equal(acts.filter((a) => a.action === 'task.executed').length, 1, 'نجاح واحد فقط — كان مكررًا قبل التوحيد في applyStepOutcome');
    assert.equal(acts.filter((a) => a.action === 'task.execution_failed').length, 0);
});

test('(ب) execute فاشل (مفتاح مرفوض): task.execution_failed مرة واحدة بالضبط، والمهمة failed', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db, { provider: makeFakeProvider('invalid_credentials') });
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'x', idempotency_key: 'obs-fail-1' });
    assert.equal(r.status, 502, JSON.stringify(r.json));
    assert.equal(r.json.failure_code, 'invalid_credentials');
    const acts = table(db, 'ai_agent_activity');
    assert.equal(acts.filter((a) => a.action === 'task.execution_failed').length, 1, 'فشل واحد فقط — كان مكررًا (executeStep + handleExecute)');
    assert.equal(table(db, 'ai_tasks')[0].status, 'failed');
});

test('(ب) استنفاد المحاولات: dead_letter + حدث task.dead_letter بمحاولات وكود فشل', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db, { provider: makeFakeProvider('timeout') });
    const task = seedTask(db, { max_attempts: 1 });
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'x', idempotency_key: 'obs-dl-1' });
    assert.equal(r.status, 502, JSON.stringify(r.json));
    const finalTask = table(db, 'ai_tasks')[0];
    assert.equal(finalTask.status, 'dead_letter');
    assert.match(finalTask.dead_letter_reason || '', /استُنفدت المحاولات/);
    const dl = table(db, 'ai_agent_activity').filter((a) => a.action === 'task.dead_letter');
    assert.equal(dl.length, 1);
    assert.equal(dl[0].details.attempts, 1);
    assert.equal(dl[0].details.failure_code, 'timeout');
});

test('(ب) رفض ذاكرة: memory.access_denied مجمَّع (عدد فقط) — بلا محتوى ذاكرة في أي تفاصيل تدقيق', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    (db.tables.ai_shared_memory ||= []).push(
        { id: 'mem-own', owner_id: 'owner-a', title: 'خاص', content: 'MEMORY-SECRET-OWN-XYZ' },
        { id: 'mem-other', owner_id: 'owner-b', title: 'مالك آخر', content: 'MEMORY-SECRET-OTHER-XYZ' },
    );
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'PROMPT-SECRET-XYZ', memory_ids: ['mem-own', 'mem-other'], idempotency_key: 'obs-mem-1' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.memory_denied, 2);
    const denied = table(db, 'ai_agent_activity').filter((a) => a.action === 'memory.access_denied');
    assert.equal(denied.length, 1);
    assert.equal(denied[0].details.denied, 2);
    assert.equal(denied[0].details.loaded, 0);
    // لا محتوى حساس في أي صف تدقيق: لا نص المطالبة ولا نص أي عنصر ذاكرة.
    const blob = JSON.stringify(table(db, 'ai_agent_activity'));
    assert.equal(blob.includes('PROMPT-SECRET-XYZ'), false);
    assert.equal(blob.includes('MEMORY-SECRET-OWN-XYZ'), false);
    assert.equal(blob.includes('MEMORY-SECRET-OTHER-XYZ'), false);
    // ولا في سجل التنفيذات المخزن (input_text هو المطالبة نفسها — سجل
    // التنفيذات ملك للمالك، لكن التدقيق العام لا يحملها).
    assert.equal(JSON.stringify(table(db, 'ai_task_executions')).includes('PROMPT-SECRET-XYZ'), true, 'سجل التنفيذ يحمل المطالبة — ملك المالك فقط عبر RLS، لا التدقيق');
});

test('(ب) dispatch_claim: مطالبة ناجحة → dispatcher.claimed؛ بلا وكيل → dispatcher.skipped', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db, { isScheduler: true });
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, { action: 'dispatch_claim' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.claimed, true);
    const claimed = table(db, 'ai_agent_activity').filter((a) => a.action === 'dispatcher.claimed');
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].details.task_id, task.id);
    assert.equal(claimed[0].details.status, 'completed');

    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2, { isScheduler: true });
    seedTask(db2); // بلا إسناد وبلا وكيل
    const r2 = await call(deps2, { action: 'dispatch_claim' });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    assert.equal(r2.json.claimed, false);
    const skipped = table(db2, 'ai_agent_activity').filter((a) => a.action === 'dispatcher.skipped');
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0].details.reason, 'no_agent_or_integration');
});

test('(ب) كنس العالق: stale_swept يحمل outcome — dead_letter عند استنفاد المحاولات', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db, { isScheduler: true });
    // عالق منذ 09:00 (الآن 10:00، الحد 10 دقائق) + محاولة واحدة مسموحة.
    seedTask(db, { status: 'running', claimed_at: '2026-12-03T09:00:00.000Z', max_attempts: 1, attempts: 0 });
    const r = await call(deps, { action: 'dispatch_claim' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(table(db, 'ai_tasks')[0].status, 'dead_letter');
    const swept = table(db, 'ai_agent_activity').filter((a) => a.action === 'dispatcher.stale_swept');
    assert.equal(swept.length, 1);
    assert.equal(swept[0].details.outcome, 'dead_letter');
});

/* ═══════════════ (ج) نظافة الأخطاء والسجل المنظم ═══════════════ */

test('(ج) 500 عامة: خطأ قاعدة بيانات خام بلا تسريب نصه إلى العميل', async () => {
    // رسالة خام تحوي قيمة حساسة — بلا عبارة «does not exist» حتى لا
    // تُصنَّف خطأ مخطط مفقود (400) بل خطأ غير متوقع (500) فعلًا.
    const brokenDb = { from: () => { throw new Error('permission denied — secret column api_key value sk-test-1234'); } };
    const deps = makeDeps(makeFakeDb());
    deps.adminClient = brokenDb;
    const r = await call(deps, { action: 'list_tasks' });
    assert.equal(r.status, 500);
    assert.equal(r.json.error, 'حدث خطأ غير متوقع — راجع سجلات الخادم.');
    assert.equal(r.json.error.includes('api_key'), false);
    assert.equal(r.json.error.includes('relation'), false);
});

test('(ج) index.ts: سجل منظم JSON (request_id/action/status/latency) + فشل مزوّد في ai_integration_logs + 500 عامة', () => {
    const src = read('supabase/functions/hub-agent-runtime/index.ts');
    assert.ok(src.includes('x-request-id'), 'معرّف ارتباط من الترويسة أو مولَّد');
    assert.ok(src.includes('request_id: requestId'), 'المعرّف في السجل والرد');
    assert.ok(src.includes('"level": "info"') || src.includes('level: "info"'), 'سطر معلومات JSON لكل طلب');
    assert.ok(src.includes('latency_ms'), 'زمن الاستجابة في السجل');
    assert.ok(src.includes('provider_call_failed'), 'فشل المزوّد يُكتب في ai_integration_logs');
    assert.ok(src.includes('ai_integration_logs'), 'جدول سجلات التكامل مستخدم أخيرًا');
    assert.ok(src.includes('حدث خطأ غير متوقع — راجع سجلات الخادم.'), '500 عامة بلا نص خام');
    assert.equal(src.includes('"حدث خطأ غير متوقع: " + (err as Error).message'), false, 'لا إعادة لنص الخطأ الخام في 500');
    // السجل المنظم لا يحمل أسرارًا ولا مطالبات: سطر logLine يحوي حقولًا
    // معرّفة فقط (action/status/latency/task_id).
    const logBlock = src.slice(src.indexOf('const logLine'), src.indexOf('const done'));
    assert.equal(/prompt|api_key|secret|content|password/i.test(logBlock), false, 'لا حقول حساسة في سطر السجل');
});

test('(ج) handlers.js: لا نص خطأ خام في 500، ولا أسرار في أي تفاصيل تدقيق', () => {
    const src = read('supabase/functions/hub-agent-runtime/handlers.js');
    assert.equal(src.includes('"حدث خطأ غير متوقع: " + (error?.message'), false, '500 بلا نص خام');
    assert.ok(src.includes('"حدث خطأ غير متوقع — راجع سجلات الخادم."'), '500 عامة موحدة');
    assert.ok(src.includes('task.dead_letter'), 'حدث الرسالة الميتة موجود');
    assert.ok(src.includes('memory.access_denied'), 'حدث رفض الذاكرة موجود');
    assert.ok(src.includes('dispatcher.claimed'), 'حدث مطالبة الموزّع موجود');
    assert.ok(src.includes('dispatcher.skipped'), 'حدث تخطي الموزّع موجود');
});

/* ═══════════════ (د) توصيل الواجهة ═══════════════ */

test('(د) الواجهة: نشاط حي + أحداث أمان + قائمة إعادة محاولة + صحة مزوّدين + سجل تنفيذ', () => {
    const js = read('assets/js/owner/pages/agent-hub.js');
    const html = read('owner/agent-hub.html');
    // النشاط الحي عبر list_activity في #activityTable نفسها (بلا حاوية منفصلة).
    assert.ok(js.includes('list_activity'), 'النشاط يُقرأ من list_activity');
    assert.ok(js.includes('loadServerActivity'), 'محمّل نشاط الخادم موجود');
    assert.ok(html.includes('id="activityTable"'), 'حاوية نشاط الخادم في HTML');
    assert.ok(html.includes('id="securityEventList"'), 'حاوية أحداث الأمان في HTML');
    // قائمة إعادة المحاولة من مهام الخادم (failed/dead_letter) بزر retry_task.
    assert.ok(html.includes('id="retryQueueList"'), 'حاوية قائمة إعادة المحاولة في HTML');
    assert.ok(js.includes('renderRetryQueue'), 'راسم قائمة إعادة المحاولة موجود');
    assert.ok(js.includes('"retry_task"'), 'زر إعادة المحاولة ينادي retry_task');
    // صحة المزوّدين من get_usage الحقيقي (طلبات/أخطاء لكل مزوّد).
    assert.ok(html.includes('id="providerHealthBlock"'), 'حاوية صحة المزوّدين في HTML');
    assert.ok(js.includes('renderProviderHealth'), 'راسم صحة المزوّدين موجود');
    // سجل التنفيذ لكل مهمة عبر list_executions من قسم النشاط.
    assert.ok(html.includes('id="executionHistoryTask"'), 'منتقي مهمة سجل التنفيذ في HTML');
    assert.ok(html.includes('id="executionHistoryList"'), 'حاوية سجل التنفيذ في HTML');
    assert.ok(js.includes('list_executions'), 'سجل التنفيذ يُقرأ من list_executions');
    // النشاط لم يعد بذرة: لا SEED_ACTIVITY في العرض.
    assert.equal(js.includes('SEED_ACTIVITY'), false, 'بذرة النشاط الساكنة أُزيلت من العرض');
});

test('(د) الواجهة: تأكيد قبل الإلغاء وحذف الحد — بلا تنفيذ فوري لحساس', () => {
    const js = read('assets/js/owner/pages/agent-hub.js');
    assert.ok(js.includes('confirmCancelTask') || js.includes('تأكيد إلغاء المهمة'), 'تأكيد قبل cancel_task');
    assert.ok(js.includes('confirmDeleteBudget') || js.includes('تأكيد حذف حد الميزانية'), 'تأكيد قبل delete_budget');
    // لا fetch إلى نقطة نهاية مخترعة: كل fetch عبر HUB_RUNTIME_URL أو
    // مسارات Supabase المعروفة فقط.
    assert.equal(/fetch\(\s*`https?:\/\//.test(js), false, 'لا fetch برابط مطلق مخترع');
    assert.equal(/fetch\(\s*['"]https?:\/\//.test(js), false, 'لا fetch برابط مطلق مخترع (نص)');
});
