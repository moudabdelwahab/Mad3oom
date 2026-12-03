/**
 * agent-hub-phase2-runtime.test.mjs — اختبارات Agent Runtime + A2A +
 * التنسيق + المتانة (Phase 2، Stages 2 و3 و5-core).
 *
 * 1) runtime-core.js خالص: آلة الحالات، تحقق A2A، مخططات الاستراتيجيات
 *    الخمس، تصنيف إعادة المحاولة، التراجع، فلتر الذاكرة.
 * 2) handlers.js ضد قاعدة بيانات وهمية في الذاكرة + مزوّد وهمي (بلا شبكة،
 *    بلا مفاتيح): تنفيذ، عدم تكرار، فشل/رسالة ميتة، A2A (بما فيه رفض
 *    الانتحال)، الاستراتيجيات الخمس، الموزّع، العزل بين مالكين.
 * 3) الدوال الخالصة الجديدة في agent-hub.js (ربط الواجهة).
 * 4) فحوصات سلكية ثابتة: index.ts + الهجرة 166.
 *
 * بلا أي نداء حي: المزوّد الوهمي يرجع ردًا ثابتًا ويعدّ النداءات؛ كل
 * الأسرار هنا وهمية. التنفيذ الحي غير مُثبَت (لا مفتاح مزوّد موجود).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as core from '../supabase/functions/hub-agent-runtime/runtime-core.js';
import { handleHubRuntime, HUB_RUNTIME_ACTIONS } from '../supabase/functions/hub-agent-runtime/handlers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ── قاعدة بيانات وهمية (أدنى واجهة عميل Supabase التي يستخدمها handlers) ── */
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
                // إدراج عارٍ (مثل audit) بلا .select().single(): يُنفَّذ هنا.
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

/* ── مزوّد وهمي: يعدّ النداءات، ويفشل حسب السلوك المطلوب ── */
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
        random: () => 0.5, // jitter حتمي: 2500ms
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

function seedSession(db, overrides = {}) {
    const session = {
        id: crypto.randomUUID(), owner_id: 'owner-a', title: 'جلسة تجريبية',
        objective: null, mode: 'direct', status: 'open', summary: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        ...overrides,
    };
    (db.tables.ai_collaboration_sessions ||= []).push(session);
    return session;
}

function seedParticipant(db, sessionId, agentKey, agentId = null, role = 'participant') {
    const row = { id: crypto.randomUUID(), session_id: sessionId, agent_id: agentId, agent_key: agentKey, role, status: 'active', created_at: new Date().toISOString() };
    (db.tables.ai_session_participants ||= []).push(row);
    return row;
}

function seedAssignment(db, taskId, agentKey, agentId = null, role = 'assignee') {
    const row = { id: crypto.randomUUID(), task_id: taskId, agent_id: agentId, agent_key: agentKey, role, created_at: new Date().toISOString() };
    (db.tables.ai_task_assignments ||= []).push(row);
    return row;
}

function table(db, name) { return db.tables[name] || []; }

/* ── استخراج دوال خالصة من agent-hub.js (نفس أسلوب agent-hub-phase2) ── */
function balancedArgs(src, openIdx) {
    let depth = 0; let inStr = null; let esc = false;
    for (let i = openIdx; i < src.length; i++) {
        const c = src[i];
        if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
        if (c === "'" || c === '"' || c === '`') { inStr = c; continue; }
        if (c === '(' || c === '{' || c === '[') depth++;
        if (c === ')' || c === '}' || c === ']') { depth--; if (depth === 0) return i; }
    }
    throw new Error('لم يُعثَر على قوس إغلاق مطابق');
}
function extractFunction(src, name) {
    const start = src.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `الدالة ${name} غير موجودة`);
    // قوسا المعاملات أولًا (الدوال ذات معاملات مفككة تبدأ بـ `({` — القوس
    // الأول ليس قوس الجسم)، ثم أول `{` بعد إغلاق المعاملات هو جسم الدالة.
    const paren = src.indexOf('(', start);
    const brace = src.indexOf('{', balancedArgs(src, paren) + 1);
    return src.slice(start, balancedArgs(src, brace) + 1);
}
function evalFns(src, names) {
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    return new Function(`${body}\nreturn { ${names.join(', ')} };`)();
}

/* ═══════════ (1) آلة الحالات ═══════════ */

test('(1) الحالات: الانتقالات القانونية تمر، وغير القانونية تُرفَض', () => {
    assert.equal(core.isLegalTransition('pending', 'queued'), true);
    assert.equal(core.isLegalTransition('queued', 'running'), true);
    assert.equal(core.isLegalTransition('running', 'waiting_for_agent'), true);
    assert.equal(core.isLegalTransition('running', 'waiting_for_approval'), true);
    assert.equal(core.isLegalTransition('running', 'completed'), true);
    assert.equal(core.isLegalTransition('waiting_for_approval', 'completed'), true);
    assert.equal(core.isLegalTransition('failed', 'dead_letter'), true);
    // غير قانونية:
    assert.equal(core.isLegalTransition('pending', 'running'), false); // بلا queued
    assert.equal(core.isLegalTransition('pending', 'completed'), false);
    assert.equal(core.isLegalTransition('completed', 'pending'), false);
    assert.equal(core.isLegalTransition('cancelled', 'running'), false);
    assert.equal(core.isLegalTransition('failed', 'pending'), false); // عبر retry_task فقط
    assert.equal(core.isLegalTransition('dead_letter', 'pending'), false);
    assert.equal(core.isLegalTransition('completed', 'failed'), false);
    assert.equal(core.isLegalTransition('bogus', 'pending'), false);
    assert.equal(core.isLegalTransition('pending', 'bogus'), false);
    assert.throws(() => core.assertLegalTransition('pending', 'completed'), /غير قانوني/);
    const err = (() => { try { core.assertLegalTransition('completed', 'running'); } catch (e) { return e; } return null; })();
    assert.equal(err.code, 'illegal_transition');
    assert.equal(err.status, 400);
});

test('(1) الحالات القديمة (164) تُطبَّع ولا تُكتب', () => {
    assert.equal(core.normalizeTaskStatus('assigned'), 'queued');
    assert.equal(core.normalizeTaskStatus('waiting'), 'waiting_for_agent');
    assert.equal(core.normalizeTaskStatus('review'), 'waiting_for_approval');
    assert.equal(core.normalizeTaskStatus('approval'), 'waiting_for_approval');
    assert.equal(core.normalizeTaskStatus('queued'), 'queued');
    assert.equal(core.normalizeTaskStatus('bogus'), null);
    assert.equal(core.isLegalTransition('assigned', 'running'), true); // تُقرأ كـ queued
    assert.equal(core.isTerminalTaskStatus('completed'), true);
    assert.equal(core.isTerminalTaskStatus('dead_letter'), true);
    assert.equal(core.isTerminalTaskStatus('running'), false);
});

/* ═══════════ (2) تحقق مغلف A2A ═══════════ */

test('(2) A2A: مغلف صالح يمر، وكل عيب يُرفَض برسالة', () => {
    const good = {
        session_id: 'sess-1', message_type: 'agent.message',
        sender_agent_key: 'chatgpt', recipient_agent_key: 'claude',
        payload: { text: 'مرحبًا' }, correlation_id: 'corr-1',
    };
    assert.deepEqual(core.validateA2AEnvelope(good), []);
    for (const t of core.A2A_MESSAGE_TYPES) {
        // التفويض وأنواع task.* تتطلب task_id — يُضاف في الحلقة.
        assert.deepEqual(core.validateA2AEnvelope({ ...good, task_id: 'task-1', message_type: t }), [], `النوع ${t} يجب أن يمر`);
    }
    assert.equal(core.validateA2AEnvelope(null).length, 1);
    assert.ok(core.validateA2AEnvelope({ ...good, message_type: 'bogus' }).join().includes('غير معروف'));
    assert.ok(core.validateA2AEnvelope({ ...good, session_id: '' }).join().includes('session_id'));
    assert.ok(core.validateA2AEnvelope({ ...good, sender_agent_key: undefined }).join().includes('المرسِل'));
    assert.ok(core.validateA2AEnvelope({ ...good, recipient_agent_key: undefined }).join().includes('المستلم'));
    assert.ok(core.validateA2AEnvelope({ ...good, sender_agent_key: 'claude', recipient_agent_key: 'claude' }).join().includes('نفسهما'));
    assert.ok(core.validateA2AEnvelope({ ...good, payload: 'text' }).join().includes('كائن JSON'));
    assert.ok(core.validateA2AEnvelope({ ...good, payload: { text: 'x'.repeat(40000) } }).join().includes('يتجاوز الحد'));
    assert.ok(core.validateA2AEnvelope({ ...good, message_type: 'agent.delegation', task_id: undefined }).join().includes('يتطلب task_id'));
    assert.equal(core.a2aContentFromPayload({ text: 'نص قصير' }), 'نص قصير');
    assert.equal(core.a2aContentFromPayload({ summary: 'ملخص' }), 'ملخص');
    assert.ok(core.a2aContentFromPayload({ text: 'y'.repeat(5000) }).length <= core.MAX_CONTENT_CHARS);
});

/* ═══════════ (3) مخططات الاستراتيجيات ═══════════ */

test('(3) الاستراتيجيات الخمس: مخطط صالح لكل منها + رفض المخالف', () => {
    const a = (k, role) => ({ agent_key: k, role });
    let p = core.planStrategy('direct', [a('chatgpt')]);
    assert.equal(p.ok, true); assert.equal(p.maxProviderCalls, 1); assert.equal(p.steps.length, 1);
    assert.equal(core.planStrategy('direct', [a('chatgpt'), a('claude')]).ok, false);
    p = core.planStrategy('sequential', [a('chatgpt'), a('claude'), a('muse')]);
    assert.equal(p.ok, true); assert.equal(p.maxProviderCalls, 3); assert.equal(p.steps[1].receivesPriorOutput, true);
    assert.equal(core.planStrategy('sequential', [a('chatgpt')]).ok, false);
    p = core.planStrategy('parallel', [a('chatgpt'), a('claude')]);
    assert.equal(p.ok, true); assert.equal(p.steps[0].kind, 'execute-parallel');
    p = core.planStrategy('coordinator', [a('chatgpt', 'coordinator'), a('claude'), a('muse')]);
    assert.equal(p.ok, true); assert.equal(p.steps[0].kind, 'coordinate'); assert.equal(p.maxProviderCalls, 3);
    assert.equal(core.planStrategy('coordinator', [a('chatgpt'), a('claude')]).ok, false); // الأول ليس منسّقًا
    assert.equal(core.planStrategy('coordinator', [a('chatgpt', 'coordinator')]).ok, false);
    p = core.planStrategy('review', [a('chatgpt'), a('claude')]);
    assert.equal(p.ok, true); assert.equal(p.endsIn, 'waiting_for_approval'); assert.equal(p.steps[2].kind, 'await-approval');
    assert.equal(core.planStrategy('review', [a('chatgpt')]).ok, false);
    assert.equal(core.planStrategy('review', [a('chatgpt'), a('claude'), a('muse')]).ok, false);
    assert.equal(core.planStrategy('bogus', [a('chatgpt')]).ok, false);
    assert.equal(core.planStrategy('direct', []).ok, false);
    const six = [1, 2, 3, 4, 5, 6].map((i) => a(`agent${i}`));
    assert.equal(core.planStrategy('parallel', six).ok, false); // فوق حد 5 وكلاء
    assert.equal(core.planStrategy('direct', [{ }]).ok, false); // بلا معرّف وكيل
});

/* ═══════════ (4) إعادة المحاولة + التراجع + الذاكرة ═══════════ */

test('(4) تصنيف إعادة المحاولة مطابق لـ providers.ts — وunknown ليس قابلًا', () => {
    for (const c of ['rate_limit', 'timeout', 'provider_down', 'network']) assert.equal(core.isRetryableFailure(c), true, c);
    for (const c of ['invalid_credentials', 'permissions', 'unsupported_model', 'quota', 'unknown']) assert.equal(core.isRetryableFailure(c), false, c);
    // التراجع: 30s ثم يتضاعف حتى 10 دقائق + jitter حتمي.
    assert.equal(core.computeBackoffMs(1, () => 0), 30000);
    assert.equal(core.computeBackoffMs(2, () => 0), 60000);
    assert.equal(core.computeBackoffMs(3, () => 0), 120000);
    assert.equal(core.computeBackoffMs(9, () => 0), 600000); // الحد
    assert.equal(core.computeBackoffMs(1, () => 0.5), 32500);
    assert.equal(core.computeBackoffMs(1, () => 1), 35000);
});

test('(4) فلتر الذاكرة deny-by-default: بلا منح صريح لا شيء', () => {
    const items = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }];
    const perms = [
        { memory_id: 'm1', agent_key: 'chatgpt', can_read: true },
        { memory_id: 'm2', agent_key: 'claude', can_read: true },
        { memory_id: 'm3', agent_key: 'chatgpt', can_read: false },
    ];
    let r = core.filterPermittedMemory(items, perms, null, 'chatgpt');
    assert.deepEqual(r.allowed.map((m) => m.id), ['m1']);
    assert.equal(r.denied, 2);
    r = core.filterPermittedMemory(items, [], null, 'chatgpt');
    assert.deepEqual(r.allowed, []);
    assert.equal(r.denied, 3);
    r = core.filterPermittedMemory(items, [{ memory_id: 'm2', agent_id: 'agent-uuid', can_read: true }], 'agent-uuid', null);
    assert.deepEqual(r.allowed.map((m) => m.id), ['m2']);
});

test('(4) حدود التنفيذ: clamp + رفض الأدوات + رفض المدخل الفارغ', () => {
    assert.deepEqual(core.clampExecuteOptions({}), { max_tokens: 1024, temperature: 0.7, timeout_ms: 60000 });
    assert.deepEqual(core.clampExecuteOptions({ max_tokens: 99999, temperature: 9, timeout_ms: 999999 }),
        { max_tokens: 4096, temperature: 2, timeout_ms: 120000 });
    assert.deepEqual(core.validatePromptInput({}), ['prompt أو messages مطلوب — لا تنفيذ بلا مدخل.']);
    assert.deepEqual(core.validatePromptInput({ prompt: 'نفذ' }), []);
    assert.ok(core.validatePromptInput({ prompt: 'x'.repeat(9000) }).join().includes('يتجاوز الحد'));
    assert.ok(core.validatePromptInput({ prompt: 'نفذ', tools: [{ type: 'function' }] }).join().includes('غير مفعَّل'));
    assert.deepEqual(core.validatePromptInput({ prompt: 'نفذ', tools: [] }), []);
    assert.deepEqual(core.validatePromptInput({ messages: [{ role: 'user', content: 'hi' }] }), []);
    assert.ok(core.validatePromptInput({ messages: [{ role: 'bad', content: 'hi' }] }).length > 0);
});

/* ═══════════ (5) إنشاء المهام + التنفيذ + عدم التكرار ═══════════ */

test('(5) create_task: ينشئ مهمة + إسنادات، ومفتاح مكرر يعيد نفس المهمة', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const r1 = await call(deps, { action: 'create_task', title: 'مهمة 1', description: 'نفذ', strategy: 'direct', agents: [{ agent_key: 'chatgpt' }], idempotency_key: 'task-k1' });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.deduped, false);
    assert.equal(r1.json.task.status, 'pending');
    assert.equal(r1.json.task.owner_id, 'owner-a');
    assert.equal(table(db, 'ai_task_assignments').length, 1);
    assert.equal(table(db, 'ai_agent_activity').some((a) => a.action === 'task.created'), true);
    const r2 = await call(deps, { action: 'create_task', title: 'مهمة 1 مكررة', agents: [], idempotency_key: 'task-k1' });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.deduped, true);
    assert.equal(r2.json.task.id, r1.json.task.id);
    assert.equal(table(db, 'ai_tasks').length, 1);
    // أخطاء: بلا عنوان، استراتيجية مجهولة، أكثر من 5 وكلاء.
    assert.equal((await call(deps, { action: 'create_task', title: '  ' })).status, 400);
    assert.equal((await call(deps, { action: 'create_task', title: 'x', strategy: 'bogus' })).status, 400);
    const six = [1, 2, 3, 4, 5, 6].map((i) => ({ agent_key: `a${i}` }));
    assert.equal((await call(deps, { action: 'create_task', title: 'x', agents: six })).status, 400);
});

test('(5) create_session: جلسة + مشاركون (المنسّق دائمًا)', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const r = await call(deps, { action: 'create_session', title: 'جلسة 1', agents: [{ agent_key: 'chatgpt' }, { agent_key: 'claude' }] });
    assert.equal(r.status, 200);
    assert.equal(r.json.session.status, 'open');
    const parts = table(db, 'ai_session_participants');
    assert.equal(parts.length, 3);
    assert.ok(parts.some((p) => p.agent_key === 'orchestrator' && p.role === 'coordinator'));
    assert.equal((await call(deps, { action: 'create_session', title: '' })).status, 400);
});

test('(5) execute: نجاح كامل — مهمة completed + تنفيذ موثّق + استخدام', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'لخّص هذا', idempotency_key: 'exec-k1' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, 'completed');
    assert.match(r.json.reply, /رد وهمي من openai/);
    assert.equal(r.json.usage.total_tokens, 15);
    assert.equal(r.json.deduped, false);
    assert.equal(deps._provider.calls.length, 1);
    assert.equal(deps._provider.calls[0].provider, 'openai');
    const execs = table(db, 'ai_task_executions');
    assert.equal(execs.length, 1);
    assert.equal(execs[0].status, 'completed');
    assert.equal(execs[0].input_tokens, 10);
    assert.equal(execs[0].output_tokens, 5);
    assert.equal(execs[0].idempotency_key, 'exec-k1');
    const finalTask = table(db, 'ai_tasks')[0];
    assert.equal(finalTask.status, 'completed');
    assert.equal(finalTask.attempts, 1);
    assert.match(finalTask.output, /رد وهمي/);
    assert.equal(table(db, 'ai_agent_activity').some((a) => a.action === 'task.executed'), true);
});

test('(5) execute: مفتاح عدم تكرار مكرر → نفس النتيجة بلا نداء مزوّد ثانٍ', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    const r1 = await call(deps, { action: 'execute', task_id: task.id, prompt: 'لخّص', idempotency_key: 'dup-1' });
    assert.equal(r1.status, 200);
    // المهمة مكتملة الآن — أعدها إلى pending لمحاكاة إعادة تسليم مكررة لنفس المفتاح.
    table(db, 'ai_tasks')[0].status = 'pending';
    const r2 = await call(deps, { action: 'execute', task_id: task.id, prompt: 'لخّص', idempotency_key: 'dup-1' });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.deduped, true);
    assert.equal(r2.json.execution_id, r1.json.execution_id);
    assert.equal(r2.json.reply, r1.json.reply);
    assert.equal(deps._provider.calls.length, 1); // نداء واحد فقط رغم طلبين
    assert.equal(table(db, 'ai_task_executions').length, 1);
});

test('(5) execute: تنفيذ جارٍ بنفس المفتاح → 409، والذاكرة المسموحة فقط تُحمَّل', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    // تنفيذ جارٍ مسبقًا بنفس المفتاح.
    (db.tables.ai_task_executions ||= []).push({
        id: crypto.randomUUID(), task_id: task.id, owner_id: 'owner-a', idempotency_key: 'run-1',
        agent_key: 'chatgpt', provider: 'openai', status: 'running',
        created_at: new Date().toISOString(),
    });
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'x', idempotency_key: 'run-1' });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /جارٍ/);
    assert.equal(deps._provider.calls.length, 0);

    // الذاكرة: عنصر ممنوح يُحمَّل، وغير الممنوح لا يظهر في نداء المزوّد.
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2);
    const task2 = seedTask(db2);
    seedAssignment(db2, task2.id, 'chatgpt');
    (db2.tables.ai_shared_memory ||= []).push(
        { id: 'mem-1', owner_id: 'owner-a', title: 'هوية بصرية', content: 'الأزرق #0077CC' },
        { id: 'mem-2', owner_id: 'owner-a', title: 'سرّي', content: 'يجب ألا يظهر' },
    );
    (db2.tables.ai_memory_permissions ||= []).push(
        { id: crypto.randomUUID(), memory_id: 'mem-1', agent_key: 'chatgpt', can_read: true },
    );
    const r2 = await call(deps2, { action: 'execute', task_id: task2.id, prompt: 'نفذ', memory_ids: ['mem-1', 'mem-2'] });
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.json.memory_loaded, ['mem-1']);
    assert.equal(r2.json.memory_denied, 1);
    const sent = deps2._provider.calls[0].messages;
    const sysText = sent.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    assert.match(sysText, /هوية بصرية/);
    assert.doesNotMatch(sysText, /يجب ألا يظهر/);
});

test('(5) execute: بلا وكيل/تكامل → 400 صريح؛ المنسّق وحده لا ينفذ', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const noAgent = seedTask(db);
    assert.equal((await call(deps, { action: 'execute', task_id: noAgent.id, prompt: 'x' })).status, 400);
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2);
    const t2 = seedTask(db2);
    seedAssignment(db2, t2.id, 'orchestrator');
    const r2 = await call(deps2, { action: 'execute', task_id: t2.id, prompt: 'x' });
    assert.equal(r2.status, 400);
    assert.match(r2.json.error, /المنسّق/);
    const db3 = makeFakeDb();
    const deps3 = makeDeps(db3, { provider: makeFakeProvider() });
    deps3.resolveIntegration = async () => null; // بلا تكامل فعّال
    const t3 = seedTask(db3);
    seedAssignment(db3, t3.id, 'chatgpt');
    const r3 = await call(deps3, { action: 'execute', task_id: t3.id, prompt: 'x' });
    assert.equal(r3.status, 400);
    assert.match(r3.json.error, /لا يوجد تكامل فعّال/);
    // مهمة منتهية لا تُنفَّذ.
    const db4 = makeFakeDb();
    const t4 = seedTask(db4, { status: 'completed' });
    seedAssignment(db4, t4.id, 'chatgpt');
    assert.equal((await call(makeDeps(db4), { action: 'execute', task_id: t4.id, prompt: 'x' })).status, 400);
});

/* ═══════════ (6) الفشل والمتانة ═══════════ */

test('(6) فشل قابل لإعادة المحاولة → pending + تراجع؛ غير قابل → failed فورًا', async () => {
    // rate_limit → pending مع next_attempt_at بعد ~32.5 ثانية.
    const db = makeFakeDb();
    const deps = makeDeps(db, { provider: makeFakeProvider('rate_limit') });
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'x' });
    assert.equal(r.status, 502);
    assert.equal(r.json.failure_code, 'rate_limit');
    assert.equal(r.json.retryable, true);
    const t = table(db, 'ai_tasks')[0];
    assert.equal(t.status, 'pending');
    assert.equal(t.attempts, 1);
    assert.equal(Date.parse(t.next_attempt_at) - deps._now(), 32500);
    assert.equal(table(db, 'ai_task_executions')[0].status, 'failed');

    // invalid_credentials → failed فورًا، بلا تراجع.
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2, { provider: makeFakeProvider('invalid_credentials') });
    const task2 = seedTask(db2);
    seedAssignment(db2, task2.id, 'chatgpt');
    const r2 = await call(deps2, { action: 'execute', task_id: task2.id, prompt: 'x' });
    assert.equal(r2.status, 502);
    assert.equal(r2.json.failure_code, 'invalid_credentials');
    assert.equal(r2.json.retryable, false);
    assert.equal(table(db2, 'ai_tasks')[0].status, 'failed');
    assert.equal(table(db2, 'ai_tasks')[0].attempts, 1);
    assert.equal(table(db2, 'ai_tasks')[0].next_attempt_at, null);
});

test('(6) استنفاد المحاولات → dead_letter؛ والمهلة timeout قابلة لإعادة المحاولة', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db, { provider: makeFakeProvider('rate_limit') });
    const task = seedTask(db, { attempts: 2, max_attempts: 3 });
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'x' });
    assert.equal(r.status, 502);
    const t = table(db, 'ai_tasks')[0];
    assert.equal(t.status, 'dead_letter');
    assert.equal(t.attempts, 3);
    assert.match(t.dead_letter_reason, /استُنفدت المحاولات/);

    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2, { provider: makeFakeProvider('timeout') });
    const task2 = seedTask(db2);
    seedAssignment(db2, task2.id, 'chatgpt');
    const r2 = await call(deps2, { action: 'execute', task_id: task2.id, prompt: 'x' });
    assert.equal(r2.json.failure_code, 'timeout');
    assert.equal(r2.json.retryable, true);
    assert.equal(table(db2, 'ai_tasks')[0].status, 'pending');
});

test('(6) انتقال غير قانوني → 400 + حدث تدقيق؛ failed→pending مرفوض (استخدم retry)', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db);
    const r = await call(deps, { action: 'update_task_status', task_id: task.id, to: 'completed' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /غير قانوني/);
    assert.equal(table(db, 'ai_agent_activity').some((a) => a.action === 'task.illegal_transition'), true);
    assert.equal(table(db, 'ai_tasks')[0].status, 'pending'); // بلا تغيير
    const ok = await call(deps, { action: 'update_task_status', task_id: task.id, to: 'queued' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.task.status, 'queued');
    const failed = seedTask(db, { status: 'failed' });
    const r2 = await call(deps, { action: 'update_task_status', task_id: failed.id, to: 'pending' });
    assert.equal(r2.status, 400);
    assert.match(r2.json.error, /retry_task/);
});

test('(6) cancel: pending→cancelled + تنفيذات جارية تُلغى؛ retry: failed→pending بمفتاح جديد', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db, { status: 'running', claimed_at: new Date().toISOString() });
    (db.tables.ai_task_executions ||= []).push({
        id: crypto.randomUUID(), task_id: task.id, owner_id: 'owner-a', status: 'running',
        created_at: new Date().toISOString(),
    });
    const r = await call(deps, { action: 'cancel_task', task_id: task.id });
    assert.equal(r.status, 200);
    assert.equal(r.json.task.status, 'cancelled');
    assert.equal(table(db, 'ai_task_executions')[0].status, 'cancelled');
    assert.equal((await call(deps, { action: 'cancel_task', task_id: task.id })).status, 400); // منتهية

    const failed = seedTask(db, { status: 'failed', attempts: 1, error_code: 'quota', error_message: 'نفد الرصيد' });
    const r2 = await call(deps, { action: 'retry_task', task_id: failed.id });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.task.status, 'pending');
    assert.equal(r2.json.next_idempotency_key, `retry:${failed.id}:attempt:2`);
    assert.equal(r2.json.task.error_code, null);
    assert.equal(table(db, 'ai_agent_activity').some((a) => a.action === 'task.manual_retry'), true);
    const pending = seedTask(db);
    assert.equal((await call(deps, { action: 'retry_task', task_id: pending.id })).status, 400);
});

/* ═══════════ (7) A2A ═══════════ */

function seedA2AWorld(db) {
    const session = seedSession(db);
    seedParticipant(db, session.id, 'orchestrator', null, 'coordinator');
    seedParticipant(db, session.id, 'chatgpt');
    seedParticipant(db, session.id, 'claude');
    const task = seedTask(db, { session_id: session.id });
    seedAssignment(db, task.id, 'chatgpt');
    seedAssignment(db, task.id, 'claude', null, 'collaborator');
    return { session, task };
}

test('(7) A2A: إرسال صالح بمغلف كامل + عدم تكرار بنفس correlation_id', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const { session, task } = seedA2AWorld(db);
    const body = {
        action: 'send_message', session_id: session.id, task_id: task.id,
        sender_agent_key: 'chatgpt', recipient_agent_key: 'claude',
        message_type: 'agent.message', payload: { text: 'راجع هذا' }, correlation_id: 'corr-9',
    };
    const r1 = await call(deps, body);
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    assert.equal(r1.json.deduped, false);
    const env = r1.json.message;
    assert.equal(env.conversation_id, session.id);
    assert.equal(env.task_id, task.id);
    assert.equal(env.sender_agent_key, 'chatgpt');
    assert.equal(env.recipient_agent_key, 'claude');
    assert.equal(env.message_type, 'agent.message');
    assert.equal(env.correlation_id, 'corr-9');
    assert.equal(env.status, 'sent');
    assert.ok(env.message_id);
    assert.equal(table(db, 'ai_messages').length, 1);
    const r2 = await call(deps, body);
    assert.equal(r2.status, 200);
    assert.equal(r2.json.deduped, true);
    assert.equal(r2.json.message.message_id, env.message_id);
    assert.equal(table(db, 'ai_messages').length, 1); // رسالة واحدة رغم طلبين
    // القراءة: list_messages تعيد المغلفات بالترتيب.
    const list = await call(deps, { action: 'list_messages', session_id: session.id });
    assert.equal(list.status, 200);
    assert.equal(list.json.messages.length, 1);
    assert.equal(list.json.messages[0].message_type, 'agent.message');
});

test('(7) A2A: انتحال الهوية مرفوض 403 + حدث تدقيق؛ والمستلم غير المشارك مرفوض', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const { session, task } = seedA2AWorld(db);
    const base = {
        action: 'send_message', session_id: session.id, task_id: task.id,
        message_type: 'agent.message', payload: { text: 'أنا كلود' },
    };
    const r = await call(deps, { ...base, sender_agent_key: 'intruder', recipient_agent_key: 'claude' });
    assert.equal(r.status, 403);
    assert.match(r.json.error, /ليس مشاركًا/);
    assert.equal(table(db, 'ai_agent_activity').some((a) => a.action === 'a2a.impersonation_rejected'), true);
    assert.equal(table(db, 'ai_messages').length, 0);
    const r2 = await call(deps, { ...base, sender_agent_key: 'chatgpt', recipient_agent_key: 'ghost' });
    assert.equal(r2.status, 400);
    assert.match(r2.json.error, /المستلم/);
    // المرسِل المُسند للمهمة (ولو لم يكن مشاركًا في الجلسة) يُقبل.
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2);
    const s2 = seedSession(db2);
    seedParticipant(db2, s2.id, 'orchestrator', null, 'coordinator');
    const t2 = seedTask(db2, { session_id: s2.id });
    seedAssignment(db2, t2.id, 'muse');
    seedParticipant(db2, s2.id, 'muse');
    const r3 = await call(deps2, {
        action: 'send_message', session_id: s2.id, task_id: t2.id,
        sender_agent_key: 'muse', recipient_agent_key: 'orchestrator',
        message_type: 'task.started', payload: { text: 'بدأت' },
    });
    assert.equal(r3.status, 200);
});

test('(7) A2A: عمق التفويض 3 — الرابع يُرفَض؛ وأنواع task.* كلها تمر', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const { session, task } = seedA2AWorld(db);
    for (let i = 1; i <= 3; i++) {
        const r = await call(deps, {
            action: 'send_message', session_id: session.id, task_id: task.id,
            sender_agent_key: 'chatgpt', recipient_agent_key: 'claude',
            message_type: 'agent.delegation', payload: { text: `فوّض ${i}` }, correlation_id: `del-${i}`,
        });
        assert.equal(r.status, 200, `التفويض ${i} يجب أن يمر: ${JSON.stringify(r.json)}`);
    }
    assert.equal(table(db, 'ai_tasks')[0].delegation_depth, 3);
    const r4 = await call(deps, {
        action: 'send_message', session_id: session.id, task_id: task.id,
        sender_agent_key: 'chatgpt', recipient_agent_key: 'claude',
        message_type: 'agent.delegation', payload: { text: 'فوّض 4' },
    });
    assert.equal(r4.status, 400);
    assert.match(r4.json.error, /عمق التفويض/);
    for (const t of ['task.request', 'task.accepted', 'task.started', 'task.completed', 'task.failed', 'agent.result']) {
        const r = await call(deps, {
            action: 'send_message', session_id: session.id, task_id: task.id,
            sender_agent_key: 'chatgpt', recipient_agent_key: 'claude',
            message_type: t, payload: { text: t },
        });
        assert.equal(r.status, 200, `النوع ${t} يجب أن يمر`);
    }
});

/* ═══════════ (8) الاستراتيجيات الخمس مع مزوّد وهمي ═══════════ */

test('(8) مباشرة: نداء واحد ويكتمل؛ ومتسلسلة: كل خطوة ترى نتائج السابقة', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db, { strategy: 'direct' });
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, { action: 'run_strategy', task_id: task.id, prompt: 'نفذ' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, 'completed');
    assert.equal(r.json.steps.length, 1);
    assert.equal(r.json.steps[0].ok, true);
    assert.equal(deps._provider.calls.length, 1);
    assert.equal(table(db, 'ai_task_executions').length, 1);

    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2);
    const task2 = seedTask(db2, { strategy: 'sequential' });
    seedAssignment(db2, task2.id, 'chatgpt');
    seedAssignment(db2, task2.id, 'claude', null, 'collaborator');
    seedAssignment(db2, task2.id, 'muse', null, 'collaborator');
    const r2 = await call(deps2, {
        action: 'run_strategy', task_id: task2.id, prompt: 'نفذ على مراحل',
        agents: [{ agent_key: 'chatgpt' }, { agent_key: 'claude' }, { agent_key: 'muse' }],
    });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    assert.equal(r2.json.status, 'completed');
    assert.equal(r2.json.steps.length, 3);
    assert.equal(deps2._provider.calls.length, 3);
    const third = deps2._provider.calls[2].messages.map((m) => m.content).join('\n');
    assert.match(third, /نتائج الخطوات السابقة/);
    assert.match(third, /رد وهمي/); // ناتج الخطوة الأولى في سياق الثالثة
    // كل خطوة تنفيذ موثّق:
    assert.equal(table(db2, 'ai_task_executions').length, 3);
    // مهمة بلا وكلاء للاستراتيجية تُرفَض.
    const db3 = makeFakeDb();
    assert.equal((await call(makeDeps(db3), { action: 'run_strategy', task_id: seedTask(db3).id, prompt: 'x' })).status, 400);
});

test('(8) متوازية: الكل ينجح → completed؛ وفشل أحدهم (غير قابل) → failed', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db, { strategy: 'parallel' });
    seedAssignment(db, task.id, 'chatgpt');
    seedAssignment(db, task.id, 'claude', null, 'collaborator');
    const r = await call(deps, {
        action: 'run_strategy', task_id: task.id, prompt: 'نفذ بالتوازي',
        agents: [{ agent_key: 'chatgpt' }, { agent_key: 'claude' }],
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.status, 'completed');
    assert.equal(r.json.steps.length, 2);
    assert.equal(deps._provider.calls.length, 2);
    assert.equal(table(db, 'ai_task_executions').length, 2);

    // فشل جزئي: claude يفشل بخطأ غير قابل لإعادة المحاولة (مزوّده 'claude' حسب HUB_PROVIDER_AGENTS).
    const behavior = (params) => (params.provider === 'claude' ? 'invalid_credentials' : 'ok');
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2, { provider: makeFakeProvider(behavior) });
    const task2 = seedTask(db2, { strategy: 'parallel' });
    seedAssignment(db2, task2.id, 'chatgpt');
    seedAssignment(db2, task2.id, 'claude', null, 'collaborator');
    const r2 = await call(deps2, {
        action: 'run_strategy', task_id: task2.id, prompt: 'نفذ بالتوازي',
        agents: [{ agent_key: 'chatgpt' }, { agent_key: 'claude' }],
    });
    assert.equal(r2.status, 502, JSON.stringify(r2.json));
    assert.equal(r2.json.status, 'failed');
    assert.equal(r2.json.failure_code, 'invalid_credentials'); // كود الفشل في أعلى الرد
    assert.equal(r2.json.steps[0].ok, true);
    assert.equal(r2.json.steps[1].ok, false);
    assert.equal(table(db2, 'ai_tasks')[0].status, 'failed');
});

test('(8) منسّق: orchestrator يخطط محليًا بلا نداء مزوّد؛ ومراجعة تنتهي بانتظار موافقة', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db, { strategy: 'coordinator' });
    seedAssignment(db, task.id, 'orchestrator', null, 'coordinator');
    seedAssignment(db, task.id, 'chatgpt');
    const r = await call(deps, {
        action: 'run_strategy', task_id: task.id, prompt: 'نفذ بمخطط',
        agents: [{ agent_key: 'orchestrator', role: 'coordinator' }, { agent_key: 'chatgpt' }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, 'completed');
    assert.equal(r.json.steps.length, 2);
    assert.equal(r.json.steps[0].kind, 'coordinate');
    assert.equal(r.json.steps[0].skipped, true); // المنسّق المحلي بلا مزوّد — موثّق كتخطٍّ
    assert.equal(deps._provider.calls.length, 1); // المنفّذ فقط
    assert.equal(table(db, 'ai_tasks')[0].delegation_depth, 1);

    // مراجعة: عامل ثم مراجع، تنتهي waiting_for_approval + صف موافقة.
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2);
    const task2 = seedTask(db2, { strategy: 'review' });
    seedAssignment(db2, task2.id, 'chatgpt');
    seedAssignment(db2, task2.id, 'claude', null, 'reviewer');
    const r2 = await call(deps2, {
        action: 'run_strategy', task_id: task2.id, prompt: 'نفذ ثم راجع',
        agents: [{ agent_key: 'chatgpt' }, { agent_key: 'claude' }],
    });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    assert.equal(r2.json.status, 'waiting_for_approval');
    // خطوتان منفذتان (عامل + مراجع)؛ خطوة انتظار الموافقة ضمنية في الرد.
    assert.equal(r2.json.steps.length, 2);
    assert.equal(r2.json.steps[0].kind, 'execute');
    assert.equal(r2.json.steps[1].kind, 'review');
    assert.ok(r2.json.approval_id);
    assert.equal(deps2._provider.calls.length, 2);
    assert.equal(table(db2, 'ai_tasks')[0].status, 'waiting_for_approval');
    const approvals = table(db2, 'ai_approval_requests');
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].status, 'pending');
    assert.equal(approvals[0].action_kind, 'other');
    // الجدول 164 بلا عمود summary — الوصف في proposed_action.
    assert.match(approvals[0].proposed_action, /مراجعة/);
    // الموافقة تكمل المهمة، والرفض يفشلها.
    const decideOk = await call(deps2, { action: 'decide_approval', approval_id: approvals[0].id, decision: 'approved', note: 'تمام' });
    assert.equal(decideOk.status, 200);
    assert.equal(table(db2, 'ai_tasks')[0].status, 'completed');
    assert.equal((await call(deps2, { action: 'decide_approval', approval_id: approvals[0].id, decision: 'approved' })).status, 400); // سبق حسمها

    const db3 = makeFakeDb();
    const deps3 = makeDeps(db3);
    const task3 = seedTask(db3, { status: 'waiting_for_approval' });
    (db3.tables.ai_approval_requests ||= []).push({
        id: crypto.randomUUID(), owner_id: 'owner-a', task_id: task3.id, action_kind: 'other', proposed_action: 'مراجعة',
        status: 'pending', payload: { task_id: task3.id, strategy: 'review' },
        created_at: new Date().toISOString(),
    });
    // Phase 3: الرفض يتطلب decision_reason (سبب القرار) — يُمرَّر هنا.
    const decideNo = await call(deps3, { action: 'decide_approval', approval_id: table(db3, 'ai_approval_requests')[0].id, decision: 'rejected', decision_reason: 'الناتج غير مقبول.' });
    assert.equal(decideNo.status, 200);
    assert.equal(table(db3, 'ai_tasks')[0].status, 'failed');
});

/* ═══════════ (9) الموزّع (dispatch_claim) ═══════════ */

test('(9) dispatch_claim: مرفوض بلا سرّ الجدولة؛ ويطالب بواحدة وينفذها', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db, { isScheduler: false });
    assert.equal((await call(deps, { action: 'dispatch_claim' })).status, 403);
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2, { isScheduler: true });
    const task = seedTask(db2);
    seedAssignment(db2, task.id, 'chatgpt');
    const r = await call(deps2, { action: 'dispatch_claim' });
    assert.equal(r.status, 200);
    assert.equal(r.json.claimed, true);
    assert.equal(r.json.task_id, task.id);
    assert.equal(r.json.status, 'completed');
    assert.equal(deps2._provider.calls.length, 1);
    const t = table(db2, 'ai_tasks')[0];
    assert.equal(t.claimed_by, 'hub-dispatcher');
    assert.ok(t.claimed_at);
    assert.equal((await call(deps2, { action: 'dispatch_claim' })).json.claimed, false); // لا مهام معلقة
});

test('(9) الموزّع: تنفيذ قديم (11 دقيقة) يُعاد إلى الطابور ثم يُطالب به؛ والمنتهية المحاولات تذهب للرسالة الميتة', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db, { isScheduler: true });
    const now = deps._now();
    const stale = seedTask(db, {
        status: 'running',
        claimed_at: new Date(now - 11 * 60 * 1000).toISOString(),
        started_at: new Date(now - 11 * 60 * 1000).toISOString(),
        attempts: 0,
    });
    seedAssignment(db, stale.id, 'chatgpt');
    const r = await call(deps, { action: 'dispatch_claim' });
    assert.equal(r.status, 200);
    // أُعيدت إلى الطابور مع تراجع (~32.5 ثانية) — لا تُطالب في نفس الجولة.
    assert.equal(r.json.claimed, false);
    assert.equal(r.json.swept.length, 1);
    assert.equal(r.json.swept[0].outcome, 'requeued');
    assert.equal(table(db, 'ai_tasks')[0].status, 'pending');
    assert.ok(Date.parse(table(db, 'ai_tasks')[0].next_attempt_at) > deps._now());
    // بعد انتهاء التراجع تُطالب وتُنفَّذ.
    deps._advance(40000);
    const rClaim = await call(deps, { action: 'dispatch_claim' });
    assert.equal(rClaim.status, 200);
    assert.equal(rClaim.json.claimed, true);
    assert.equal(rClaim.json.task_id, stale.id);
    assert.equal(table(db, 'ai_tasks')[0].status, 'completed');

    // قديمة ومستنفدة المحاولات → dead_letter، بلا مطالبة.
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2, { isScheduler: true });
    const now2 = deps2._now();
    const stale2 = seedTask(db2, {
        status: 'running',
        claimed_at: new Date(now2 - 11 * 60 * 1000).toISOString(),
        attempts: 2, max_attempts: 3,
    });
    seedAssignment(db2, stale2.id, 'chatgpt');
    const r2 = await call(deps2, { action: 'dispatch_claim' });
    assert.equal(r2.json.claimed, false);
    assert.equal(r2.json.swept[0].outcome, 'dead_letter');
    assert.equal(table(db2, 'ai_tasks')[0].status, 'dead_letter');
    assert.match(table(db2, 'ai_tasks')[0].dead_letter_reason, /عالق|استُنفدت/);

    // بلا وكيل قابل للتنفيذ: يُتخطى ويعود pending بلا قفل.
    const db3 = makeFakeDb();
    const deps3 = makeDeps(db3, { isScheduler: true });
    seedTask(db3);
    const r3 = await call(deps3, { action: 'dispatch_claim' });
    assert.equal(r3.json.claimed, false);
    assert.equal(r3.json.skipped.length, 1); // skipped مصفوفة {task_id, reason}
    assert.match(r3.json.skipped[0].reason, /لا وكيل/);
    assert.equal(table(db3, 'ai_tasks')[0].status, 'pending');
    assert.equal(table(db3, 'ai_tasks')[0].claimed_by, null);
});

/* ═══════════ (10) عزل المالكين والصلاحيات ═══════════ */

test('(10) مالك لا يستطيع تنفيذ/قراءة مهام مالك آخر؛ وبلا مصادقة 401', async () => {
    const db = makeFakeDb();
    const depsA = makeDeps(db, { caller: OWNER_A });
    const task = seedTask(db);
    seedAssignment(db, task.id, 'chatgpt');
    assert.equal((await call(makeDeps(db, { caller: OWNER_B }), { action: 'get_task', task_id: task.id })).status, 404);
    assert.equal((await call(makeDeps(db, { caller: OWNER_B }), { action: 'execute', task_id: task.id, prompt: 'x' })).status, 404);
    const listB = await call(makeDeps(db, { caller: OWNER_B }), { action: 'list_tasks' });
    assert.equal(listB.json.tasks.length, 0);
    const listA = await call(depsA, { action: 'list_tasks' });
    assert.equal(listA.json.tasks.length, 1);
    assert.equal(listA.json.tasks[0].status, 'pending');
    // المشرف يرى الكل.
    const listAdmin = await call(makeDeps(db, { caller: ADMIN }), { action: 'list_tasks' });
    assert.equal(listAdmin.json.tasks.length, 1);
    // بلا مصادقة:
    assert.equal((await call(makeDeps(db, { caller: null }), { action: 'list_tasks' })).status, 401);
    assert.equal((await call(makeDeps(db, { caller: null }), { action: 'create_task', title: 'x' })).status, 401);
    // إجراء مجهول + مهمة مجهولة:
    assert.equal((await call(depsA, { action: 'teleport' })).status, 400);
    assert.equal((await call(depsA, { action: 'get_task', task_id: crypto.randomUUID() })).status, 404);
    // list_executions لمهمة الغير → 404.
    assert.equal((await call(makeDeps(db, { caller: OWNER_B }), { action: 'list_executions', task_id: task.id })).status, 404);
    const execs = await call(depsA, { action: 'list_executions', task_id: task.id });
    assert.equal(execs.status, 200);
    assert.equal(execs.json.executions.length, 0);
});

test('(10) list_approvals: المالك يرى موافقاته فقط، والمشرف يرى الكل', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    (db.tables.ai_approval_requests ||= []).push(
        { id: crypto.randomUUID(), owner_id: 'owner-a', action_kind: 'other', proposed_action: 'أ', status: 'pending', created_at: new Date().toISOString() },
        { id: crypto.randomUUID(), owner_id: 'owner-b', action_kind: 'other', proposed_action: 'ب', status: 'pending', created_at: new Date().toISOString() },
    );
    const mine = await call(deps, { action: 'list_approvals' });
    assert.equal(mine.json.approvals.length, 1);
    assert.equal(mine.json.approvals[0].proposed_action, 'أ');
    const all = await call(makeDeps(db, { caller: ADMIN }), { action: 'list_approvals' });
    assert.equal(all.json.approvals.length, 2);
});

/* ═══════════ (11) الدوال الخالصة في الواجهة ═══════════ */

test('(11) واجهة agent-hub.js: بناء طلبات hub-agent-runtime + تسميات الحالات', () => {
    const src = read('assets/js/owner/pages/agent-hub.js');
    const fns = evalFns(src, [
        'buildRuntimeBody', 'readRuntimeResult', 'runtimeTaskStatusLabel',
        'buildCreateServerTaskBody', 'buildA2AMessageBody', 'runtimeExecutionSummary',
    ]);
    const task = { id: '11111111-1111-1111-1111-111111111111', title: 'مهمة خادم' };
    // isServerTaskId أُزيلت: لا مهام محلية بعد — كل المهام مهام خادم (ai_tasks)،
    // ولا معرّفات عرضية TASK-… في الملف كله.
    assert.doesNotMatch(src, /function isServerTaskId/);
    assert.doesNotMatch(src, /TASK-101/);
    assert.match(src, /const SERVER_TASK_STATUSES = \['pending', 'queued', 'running', 'waiting_for_agent', 'waiting_for_approval', 'completed', 'failed', 'cancelled', 'dead_letter'\];/);
    // buildRuntimeBody يحذف undefined فقط.
    assert.deepEqual(fns.buildRuntimeBody('get_task', { task_id: task.id, extra: undefined }),
        { action: 'get_task', task_id: task.id });
    // readRuntimeResult(data): يقرأ بيانات الرد المفسَّرة فقط.
    assert.deepEqual(fns.readRuntimeResult({ task_id: task.id }), { ok: true, message: '', error: null });
    assert.deepEqual(fns.readRuntimeResult({ error: 'جارٍ التنفيذ' }), { ok: false, message: 'جارٍ التنفيذ', error: 'جارٍ التنفيذ' });
    assert.deepEqual(fns.readRuntimeResult('not json'), { ok: false, message: 'رد غير متوقع من الخادم.', error: 'رد غير متوقع من الخادم.' });
    assert.deepEqual(fns.readRuntimeResult({ message: 'تم التنفيذ' }), { ok: true, message: 'تم التنفيذ', error: null });
    // التسميات تشمل الحالات الجديدة ولا تعود فارغة.
    for (const s of ['pending', 'queued', 'running', 'waiting_for_agent', 'waiting_for_approval', 'completed', 'failed', 'cancelled', 'dead_letter']) {
        assert.ok(fns.runtimeTaskStatusLabel(s).length > 0, s);
    }
    assert.match(fns.runtimeTaskStatusLabel('dead_letter'), /ميتة/);
    assert.equal(fns.runtimeTaskStatusLabel('review'), 'قيد المراجعة');
    assert.equal(fns.runtimeTaskStatusLabel('approval'), 'بانتظار الموافقة');
    // بناء إنشاء مهمة خادم: المنسّق أولًا عند coordinator، والمراجع ثانيًا عند review.
    const b = fns.buildCreateServerTaskBody({ title: 'ت', strategy: 'review', agentKeys: ['chatgpt', 'claude'], priority: 'high' });
    assert.equal(b.strategy, 'review');
    assert.equal(b.agents[0].agent_key, 'chatgpt');
    assert.equal(b.agents[0].role, 'assignee');
    assert.equal(b.agents[1].role, 'reviewer');
    assert.equal(b.priority, 'high');
    const bc = fns.buildCreateServerTaskBody({ title: 'ت', strategy: 'coordinator', agentKeys: ['orchestrator', 'chatgpt'], sessionTitle: 'جلسة عمل' });
    assert.equal(bc.agents[0].role, 'coordinator');
    assert.equal(bc.agents[1].role, 'assignee');
    assert.equal(bc.session_title, 'جلسة عمل');
    // بناء رسالة A2A: المرسِل المنسّق + correlation_id بادئته ui-.
    const m = fns.buildA2AMessageBody({ sessionId: 's1', taskId: 't1', recipientKey: 'claude', text: 'راجع' });
    assert.equal(m.sender_agent_key, 'orchestrator');
    assert.equal(m.recipient_agent_key, 'claude');
    assert.equal(m.message_type, 'agent.message');
    assert.equal(m.payload.text, 'راجع');
    assert.match(m.correlation_id, /^ui-/);
    // ملخص تنفيذ: كائن حقول معقّم، بلا نصوص خام.
    assert.deepEqual(fns.runtimeExecutionSummary({ status: 'completed', provider: 'openai', model: 'gpt-4o-mini', input_tokens: 10, output_tokens: 5, latency_ms: 120 }),
        { status: 'completed', provider: 'openai', model: 'gpt-4o-mini', tokens: '10+5', latency: '120ms', error: '' });
    assert.deepEqual(fns.runtimeExecutionSummary({ status: 'failed', error_message: 'timeout' }),
        { status: 'failed', provider: '—', model: '—', tokens: '0+0', latency: '—', error: 'timeout' });
    assert.deepEqual(fns.runtimeExecutionSummary(null), { status: '—', provider: '—', model: '—', tokens: '—', latency: '—', error: '' });
});

/* ═══════════ (12) فحوصات سلكية ثابتة ═══════════ */

test('(12) index.ts: بلا eval، وبوابة الجدولة موجودة، ومصادقة JWT مطلوبة', () => {
    const src = read('supabase/functions/hub-agent-runtime/index.ts');
    assert.doesNotMatch(src, /eval\s*\(/);
    assert.doesNotMatch(src, /new Function\s*\(/);
    assert.ok(src.includes('HUB_SCHEDULER_SECRET'), 'سرّ الجدولة مذكور');
    assert.ok(src.includes('x-scheduler-secret'), 'ترويسة سرّ الجدولة');
    assert.ok(src.includes('401'), 'رفض بلا مصادقة');
    assert.ok(src.includes('verify_jwt') || src.includes('verify-jwt'), 'verify_jwt مذكور');
    assert.ok(src.includes('dispatch_claim'), 'نقطة المطالبة موجودة');
    assert.ok(src.includes('hub-agent-runtime'), 'اسم الدالة');
    assert.ok(src.includes('ai-gateway'), 'إعادة استخدام بوابة المزوّدين');
    assert.ok(src.includes('logUsage'), 'تسجيل الاستخدام');
});

test('(12) handlers.js: بلا تنفيذ كود مولّد، والمطالبة ذرّية، والأسرار لا تُلتقط', () => {
    const src = read('supabase/functions/hub-agent-runtime/handlers.js');
    assert.doesNotMatch(src, /eval\s*\(/);
    assert.doesNotMatch(src, /new Function\s*\(/);
    assert.doesNotMatch(src, /credentials_encrypted/, 'لا يلتقط الأسرار');
    assert.ok(src.includes('claimed_by') && src.includes('hub-dispatcher'), 'المطالبة تُسجَّل باسم الموزّع');
    assert.ok(src.includes('ai_task_executions'), 'تنفيذات موثّقة في جدول');
    assert.ok(src.includes('next_attempt_at'), 'التراجع محفوظ');
    assert.ok(src.includes('dead_letter'), 'حالة الرسالة الميتة موجودة');
    assert.ok(src.includes('MAX_DELEGATION_DEPTH'), 'حد التفويض');
    assert.ok(src.includes('MAX_AGENTS_PER_TASK'), 'حد الوكلاء لكل مهمة');
    assert.ok(src.includes('ai_memory_permissions'), 'فلتر الذاكرة');
    assert.ok(src.includes('a2a.impersonation_rejected'), 'تدقيق رفض الانتحال');
    // كل الإجراءات الخمسة عشر (Phase 2) + عشرون إجراء حوكمة (Phase 3)
    // + إجراء مراقبة واحد (Phase 3 — Stage 7: list_activity) معلنة.
    const expected = ['create_task', 'list_tasks', 'get_task', 'update_task_status', 'execute', 'run_strategy',
        'cancel_task', 'retry_task', 'list_executions', 'send_message', 'list_messages', 'list_approvals',
        'decide_approval', 'dispatch_claim', 'create_session',
        'memory_create', 'memory_list', 'memory_get', 'memory_update', 'memory_delete',
        'memory_search', 'memory_grant', 'memory_revoke', 'memory_list_permissions',
        'memory_check_access', 'memory_expire',
        'request_approval', 'cancel_approval', 'expire_approvals',
        'list_tools', 'check_tool',
        'get_usage', 'set_budget', 'list_budgets', 'delete_budget', 'list_integrations',
        'list_activity', 'hermes_status', 'mimo_status', 'rename_agent'];
    for (const a of expected) assert.ok(HUB_RUNTIME_ACTIONS.includes(a), `الإجراء ${a} مفقود`);
    assert.equal(HUB_RUNTIME_ACTIONS.length, 40);
});

test('(12) الهجرة 166: تنفيذات + مفاتيح عدم تكرار + RLS + وظيفة جدولة معلّقة', () => {
    const sql = read('migrations/166_agent_hub_runtime_orchestration.sql');
    assert.ok(sql.includes('ai_task_executions'), 'جدول التنفيذات');
    assert.ok(sql.includes('ai_task_idempotency') || sql.includes('idempotency_key'), 'مفاتيح عدم التكرار');
    assert.ok(sql.includes('enable row level security'), 'RLS مفعّلة');
    assert.ok(sql.includes('Hub owners manage executions'), 'سياسة مالكين للتنفيذات');
    assert.ok(sql.includes('idx_hub_executions_idempotency'), 'فهرس عدم تكرار فريد');
    assert.ok(sql.includes('cron.schedule'), 'تعريف pg_cron موجود');
    assert.ok(/--\s*select\s+cron\.schedule/.test(sql), 'تعريف pg_cron معلّق (لم يُطبَّق)');
    assert.ok(/rollback/i.test(sql), 'قسم تراجع');
    assert.ok(sql.includes('dead_letter'), 'حالة الرسالة الميتة');
    assert.ok(sql.includes('waiting_for_agent'), 'الحالات الجديدة');
    assert.ok(sql.includes('message_type') && sql.includes('agent.delegation'), 'أنواع A2A');
    assert.ok(sql.includes('HUB_SCHEDULER_SECRET'), 'السرّ مذكور');
});
