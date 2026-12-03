/**
 * agent-hub-hermes-link.test.mjs — اختبارات ربط Muse ↔ Hermes داخل Agent Hub.
 *
 * 1) hermes-adapter.js خالص: افتراضيات النموذج + المسارات + تصنيف الأخطاء
 *    (اتفاق مع classifyProviderError) + تطبيع استجابة OpenAI + فك تشفير
 *    AES-GCM (جولة كاملة بمفتاح وهمي) + تنفيذ عبر fetch وهمي (نجاح وفشل).
 * 2) handlers.js ضد قاعدة بيانات وهمية: التماس (Hermes يُنفَّذ، المنسّق
 *    يُرفَض، المزوّدون كما هم) + hermes_status + A2A تفويض muse→hermes-agent
 *    + استراتيجية sequential [muse, hermes-agent].
 * 3) دوال الواجهة الخالصة الجديدة: hermesCardStatus + agentTypeRow +
 *    buildCreateServerTaskBody مع hermes-agent.
 * 4) فحوصات سلكية ثابتة: الحقن في index.ts + عدم تسريب المفتاح.
 *
 * بلا أي نداء حي وبلا مفتاح حقيقي: كل الأسرار هنا وهمية، وfetch وهمي.
 * التنفيذ الحي غير مُثبَت (يتطلب أمرًا صريحًا لاختبار محادثة حية —
 * التكلفة على OpenRouter)؛ الهجرات 164/165/166/167 مطبَّقة حيًا.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as adapter from '../supabase/functions/hub-agent-runtime/hermes-adapter.js';
import { handleHubRuntime, HUB_RUNTIME_ACTIONS } from '../supabase/functions/hub-agent-runtime/handlers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const FAKE_ENV_KEY = 'test-env-key-hermes-link-only';
const FAKE_API_KEY = 'sk-fake-hermes-key-12345';

/* ── قاعدة بيانات وهمية (نفس أدنى واجهة عميل Supabase في اختبار runtime) ── */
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

function makeFakeHermes(behavior = 'ok') {
    const calls = [];
    const executeHermes = async (params) => {
        calls.push(params);
        const b = typeof behavior === 'function' ? behavior(params, calls.length) : behavior;
        if (b === 'invalid_credentials') { const e = new Error('المفتاح مرفوض'); e.code = 'invalid_credentials'; e.retryable = false; throw e; }
        if (b === 'timeout') { const e = new Error('انتهت المهلة'); e.code = 'timeout'; e.retryable = true; throw e; }
        return {
            text: 'رد Hermes الوهمي للمهمة',
            input_tokens: 12, output_tokens: 6, total_tokens: 18,
            cost: null, latency_ms: 200, finish_reason: 'stop',
            model: 'hermes-agent', provider: 'hermes',
        };
    };
    return { calls, executeHermes };
}

const OWNER_A = { userId: 'owner-a', isAdmin: false };
const OWNER_B = { userId: 'owner-b', isAdmin: false };
const ADMIN = { userId: 'admin-1', isAdmin: true };

function makeDeps(db, { caller = OWNER_A, isScheduler = false, provider = makeFakeProvider(), hermes = makeFakeHermes(), fetchImpl = undefined } = {}) {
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
        executeHermes: hermes.executeHermes,
        fetchImpl,
        _provider: provider,
        _hermes: hermes,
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

/** يشفر مفتاحًا وهميًا بنفس مخطط agent-manager (SHA-256 ← AES-GCM، IV أولًا) — لاختبار جولة فك التشفير. */
async function encryptFakeKey(plain, envKey) {
    const keyMaterial = await crypto.webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(envKey));
    const key = await crypto.webcrypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, ["encrypt"]);
    const iv = crypto.webcrypto.getRandomValues(new Uint8Array(12));
    const cipherBuf = await crypto.webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
    const combined = new Uint8Array(iv.length + cipherBuf.byteLength);
    combined.set(iv, 0);
    combined.set(new Uint8Array(cipherBuf), iv.length);
    return Buffer.from(combined).toString("base64");
}

async function seedHermesAgent(db, overrides = {}) {
    const row = {
        id: crypto.randomUUID(), slug: 'hermes-agent', type: 'hermes', name: 'Hermes Agent',
        status: 'running', enabled: true,
        endpoint: 'https://p01--hermes-agent--myj7pmxktb75.code.run',
        health_endpoint: 'https://p01--hermes-agent--myj7pmxktb75.code.run/health',
        api_key_encrypted: await encryptFakeKey(FAKE_API_KEY, FAKE_ENV_KEY),
        settings: {}, version: '0.23.4',
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        ...overrides,
    };
    (db.tables.ai_agents ||= []).push(row);
    return row;
}

/** fetch وهمي: يلتقط الطلب ويعيد استجابة OpenAI ثابتة (أو سلوكًا حسب الحالة). */
function makeFakeFetch({ status = 200, body = null, onRequest = null } = {}) {
    const calls = [];
    const fetchImpl = async (url, opts) => {
        calls.push({ url, opts });
        if (onRequest) onRequest({ url, opts });
        const payload = body ?? {
            id: 'chatcmpl-fake', object: 'chat.completion', model: 'hermes-agent',
            choices: [{ index: 0, message: { role: 'assistant', content: 'رد Hermes الحي الوهمي' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
        };
        return {
            ok: status >= 200 && status < 300,
            status,
            text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
        };
    };
    return { calls, fetchImpl };
}

/* ── استخراج دوال خالصة من agent-hub.js (نفس أسلوب اختبار runtime) ── */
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
    const paren = src.indexOf('(', start);
    const brace = src.indexOf('{', balancedArgs(src, paren) + 1);
    return src.slice(start, balancedArgs(src, brace) + 1);
}
function evalFns(src, names) {
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    return new Function(`${body}\nreturn { ${names.join(', ')} };`)();
}

/* ═══════════ (1) المحوّل: دوال خالصة ═══════════ */

test('(1) افتراضيات النموذج: بلا model/provider ← hermes-agent؛ والمرسَل يمر بلا مساس', () => {
    assert.deepEqual(adapter.applyHermesModelDefaults({}), { model: 'hermes-agent' });
    assert.deepEqual(adapter.applyHermesModelDefaults({ model: '', provider: '' }), { model: 'hermes-agent' });
    assert.deepEqual(adapter.applyHermesModelDefaults({ model: 'hermes-agent' }), { model: 'hermes-agent' });
    assert.deepEqual(adapter.applyHermesModelDefaults({ model: 'custom-model', provider: 'x' }), { model: 'custom-model', provider: 'x' });
    assert.deepEqual(adapter.applyHermesModelDefaults({ provider: 'only-provider' }), { provider: 'only-provider' });
    const input = { messages: [{ role: 'user', content: 'hi' }] };
    const out = adapter.applyHermesModelDefaults(input);
    assert.equal(out.model, 'hermes-agent');
    assert.deepEqual(input, { messages: [{ role: 'user', content: 'hi' }] }); // الدخل لا يُعدَّل
});

test('(1) المسارات: base بلا / أخيرة + تجاوز chat_completions_path من settings', () => {
    assert.equal(adapter.hermesBase({ endpoint: 'https://example.run///' }), 'https://example.run');
    assert.equal(adapter.hermesBase({}), '');
    assert.equal(adapter.hermesChatPath({}), '/v1/chat/completions');
    assert.equal(adapter.hermesChatPath({ settings: { chat_completions_path: 'v1/custom' } }), '/v1/custom');
    assert.equal(adapter.hermesChatPath({ settings: { chat_completions_path: '/v1/chat/completions' } }), '/v1/chat/completions');
});

test('(1) تصنيف الأخطاء يطابق classifyProviderError — وunknown ليس قابلًا لإعادة المحاولة', () => {
    const c = adapter.classifyHermesError;
    assert.equal(c(401, 'Unauthorized'), 'invalid_credentials');
    assert.equal(c(403, 'Forbidden'), 'permissions'); // نص الرسالة قبل الرقم — كما في classifyProviderError تمامًا
    assert.equal(c(429, 'Too many requests'), 'rate_limit');
    assert.equal(c(429, 'insufficient_quota: You have no credits remaining'), 'quota');
    assert.equal(c(402, 'Payment Required'), 'quota');
    assert.equal(c(404, 'model not found'), 'unsupported_model');
    assert.equal(c(500, 'Internal Server Error'), 'provider_down');
    assert.equal(c(503, 'Service Unavailable'), 'provider_down');
    assert.equal(c(null, 'timeout while waiting'), 'timeout');
    assert.equal(c(null, 'fetch failed: ECONNREFUSED'), 'network');
    assert.equal(c(null, 'something odd'), 'unknown');
    assert.equal(c(400, 'bad request'), 'unknown');
    for (const code of ['rate_limit', 'timeout', 'provider_down', 'network']) {
        assert.ok(adapter.RETRYABLE_HERMES_FAILURE_CODES.has(code), code);
    }
    for (const code of ['quota', 'invalid_credentials', 'permissions', 'unsupported_model', 'unknown']) {
        assert.ok(!adapter.RETRYABLE_HERMES_FAILURE_CODES.has(code), code);
    }
});

test('(1) تطبيع الاستجابة: نص + توكنات + نموذج؛ والمشوَّهة تُرفَض', () => {
    const ok = adapter.normalizeHermesResponse({
        model: 'hermes-agent',
        choices: [{ message: { role: 'assistant', content: 'أهلًا' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
    }, null);
    assert.deepEqual(ok, { text: 'أهلًا', model: 'hermes-agent', input_tokens: 12, output_tokens: 6, total_tokens: 18, finish_reason: 'stop' });
    const parts = adapter.normalizeHermesResponse({
        choices: [{ message: { content: [{ type: 'text', text: 'أ' }, { type: 'text', text: 'ب' }] }, finish_reason: 'length' }],
        usage: {},
    }, 'fallback-model');
    assert.equal(parts.text, 'أب');
    assert.equal(parts.model, 'fallback-model');
    assert.equal(parts.total_tokens, 0);
    assert.throws(() => adapter.normalizeHermesResponse({}, null), /بلا choices/);
    assert.throws(() => adapter.normalizeHermesResponse({ choices: [{ message: {} }] }, null), /بلا محتوى/);
    assert.throws(() => adapter.normalizeHermesResponse({ choices: [] }, null), /بلا choices/);
});

test('(1) فك التشفير: جولة كاملة بمفتاح وهمي؛ والتالف/المفقود ← invalid_credentials', async () => {
    const enc = await encryptFakeKey(FAKE_API_KEY, FAKE_ENV_KEY);
    assert.equal(await adapter.decryptHermesKey(enc, FAKE_ENV_KEY), FAKE_API_KEY);
    await assert.rejects(() => adapter.decryptHermesKey(enc, 'wrong-env-key'), (e) => e.code === 'invalid_credentials');
    await assert.rejects(() => adapter.decryptHermesKey('!!!not-base64!!!', FAKE_ENV_KEY), (e) => e.code === 'invalid_credentials');
    await assert.rejects(() => adapter.decryptHermesKey(null, FAKE_ENV_KEY), (e) => e.code === 'invalid_credentials');
    await assert.rejects(() => adapter.decryptHermesKey(enc, ''), (e) => e.code === 'invalid_credentials');
});

/* ═══════════ (2) المحوّل: تنفيذ عبر fetch وهمي ═══════════ */

test('(2) executeHermes: نجاح كامل — URL + Bearer بالمفتاح المفكوك + body افتراضي + شكل النتيجة', async () => {
    const db = makeFakeDb();
    const row = await seedHermesAgent(db);
    const fake = makeFakeFetch();
    const result = await adapter.executeHermes({
        adminClient: db, envKey: FAKE_ENV_KEY,
        agent: { agent_id: row.id, agent_key: 'hermes-agent', row },
        model: null,
        messages: [{ role: 'user', content: 'مرحبًا' }],
        maxTokens: 512, temperature: 0.7, timeoutMs: 5000,
        fetchImpl: fake.fetchImpl,
    });
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].url, 'https://p01--hermes-agent--myj7pmxktb75.code.run/v1/chat/completions');
    assert.equal(fake.calls[0].opts.method, 'POST');
    assert.equal(fake.calls[0].opts.headers.Authorization, `Bearer ${FAKE_API_KEY}`);
    const sent = JSON.parse(fake.calls[0].opts.body);
    assert.equal(sent.model, 'hermes-agent');
    assert.equal(sent.stream, false);
    assert.deepEqual(sent.messages, [{ role: 'user', content: 'مرحبًا' }]);
    assert.equal(sent.max_tokens, 512);
    assert.deepEqual(result, {
        text: 'رد Hermes الحي الوهمي', model: 'hermes-agent',
        input_tokens: 12, output_tokens: 6, total_tokens: 18,
        cost: null, latency_ms: result.latency_ms, finish_reason: 'stop', provider: 'hermes',
    });
    assert.equal(typeof result.latency_ms, 'number');
    assert.ok(result.latency_ms >= 0);
});

test('(2) executeHermes: model صريح يمر؛ ومسار مخصص من settings يُحترَم', async () => {
    const db = makeFakeDb();
    const row = await seedHermesAgent(db, { settings: { chat_completions_path: '/v1/custom-chat' } });
    const fake = makeFakeFetch();
    await adapter.executeHermes({
        adminClient: db, envKey: FAKE_ENV_KEY,
        agent: { agent_key: 'hermes-agent', row },
        model: 'hermes-4-405b', messages: [{ role: 'user', content: 'x' }],
        maxTokens: 100, temperature: 0.5, timeoutMs: 5000, fetchImpl: fake.fetchImpl,
    });
    assert.equal(fake.calls[0].url, 'https://p01--hermes-agent--myj7pmxktb75.code.run/v1/custom-chat');
    assert.equal(JSON.parse(fake.calls[0].opts.body).model, 'hermes-4-405b');
});

test('(2) executeHermes: صف مفقود / بلا endpoint / بلا مفتاح — أخطاء صريحة بلا نداء', async () => {
    const db = makeFakeDb();
    const fake = makeFakeFetch();
    await assert.rejects(() => adapter.executeHermes({
        adminClient: db, envKey: FAKE_ENV_KEY, agent: { agent_key: 'hermes-agent' },
        messages: [{ role: 'user', content: 'x' }], fetchImpl: fake.fetchImpl,
    }), (e) => e.code === 'unknown' && /غير مسجّل/.test(e.message));
    assert.equal(fake.calls.length, 0);
    const db2 = makeFakeDb();
    await seedHermesAgent(db2, { endpoint: '' });
    await assert.rejects(() => adapter.executeHermes({
        adminClient: db2, envKey: FAKE_ENV_KEY, agent: { agent_key: 'hermes-agent' },
        messages: [{ role: 'user', content: 'x' }], fetchImpl: fake.fetchImpl,
    }), (e) => e.code === 'unknown' && /بلا endpoint/.test(e.message));
    const db3 = makeFakeDb();
    await seedHermesAgent(db3, { api_key_encrypted: null });
    await assert.rejects(() => adapter.executeHermes({
        adminClient: db3, envKey: FAKE_ENV_KEY, agent: { agent_key: 'hermes-agent' },
        messages: [{ role: 'user', content: 'x' }], fetchImpl: fake.fetchImpl,
    }), (e) => e.code === 'invalid_credentials');
});

test('(2) executeHermes: فشل HTTP مصنَّف — 401/429/5xx + مهلة + شبكة + JSON مشوَّه', async () => {
    const db = makeFakeDb();
    const row = await seedHermesAgent(db);
    const base = {
        adminClient: db, envKey: FAKE_ENV_KEY,
        agent: { agent_id: row.id, agent_key: 'hermes-agent', row },
        messages: [{ role: 'user', content: 'x' }], maxTokens: 100, temperature: 0.7, timeoutMs: 5000,
    };
    const f401 = makeFakeFetch({ status: 401, body: JSON.stringify({ error: { message: 'Incorrect API key' } }) });
    await assert.rejects(() => adapter.executeHermes({ ...base, fetchImpl: f401.fetchImpl }),
        (e) => e.code === 'invalid_credentials' && e.retryable === false);
    const f429q = makeFakeFetch({ status: 429, body: 'insufficient_quota: no credits' });
    await assert.rejects(() => adapter.executeHermes({ ...base, fetchImpl: f429q.fetchImpl }),
        (e) => e.code === 'quota' && e.retryable === false);
    const f429r = makeFakeFetch({ status: 429, body: 'Too many requests' });
    await assert.rejects(() => adapter.executeHermes({ ...base, fetchImpl: f429r.fetchImpl }),
        (e) => e.code === 'rate_limit' && e.retryable === true);
    const f500 = makeFakeFetch({ status: 500, body: 'Internal Server Error' });
    await assert.rejects(() => adapter.executeHermes({ ...base, fetchImpl: f500.fetchImpl }),
        (e) => e.code === 'provider_down' && e.retryable === true);
    const fBad = makeFakeFetch({ status: 200, body: 'not-json{{{ ' });
    await assert.rejects(() => adapter.executeHermes({ ...base, fetchImpl: fBad.fetchImpl }),
        (e) => e.code === 'unknown' && /ليس JSON/.test(e.message));
    const fEmpty = makeFakeFetch({ status: 200, body: JSON.stringify({ choices: [] }) });
    await assert.rejects(() => adapter.executeHermes({ ...base, fetchImpl: fEmpty.fetchImpl }),
        (e) => e.code === 'unknown');
    await assert.rejects(() => adapter.executeHermes({
        ...base,
        fetchImpl: async () => { throw new TypeError('fetch failed: ECONNREFUSED'); },
    }), (e) => e.code === 'network' && e.retryable === true);
    // مهلة: fetch معلَّق يُجهَض عند timeoutMs.
    await assert.rejects(() => adapter.executeHermes({
        ...base, timeoutMs: 30,
        fetchImpl: (_u, o) => new Promise((_res, rej) => o.signal.addEventListener('abort', () => {
            const e = new Error('aborted'); e.name = 'AbortError'; rej(e);
        })),
    }), (e) => e.code === 'timeout' && e.retryable === true);
});

test('(2) checkHermesHealth: ناجح/فاشل/بلا endpoint — لا يرمي أبدًا وبلا مصادقة', async () => {
    const row = { endpoint: 'https://p01--hermes-agent--myj7pmxktb75.code.run', health_endpoint: 'https://p01--hermes-agent--myj7pmxktb75.code.run/health' };
    const okFetch = makeFakeFetch({ status: 200, body: JSON.stringify({ status: 'ok', platform: 'hermes-agent', version: '0.23.4' }) });
    const ok = await adapter.checkHermesHealth({ agentRow: row, fetchImpl: okFetch.fetchImpl });
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 'ok');
    assert.equal(ok.version, '0.23.4');
    assert.equal(okFetch.calls[0].opts.headers, undefined);
    assert.equal(okFetch.calls[0].opts.method, 'GET');
    const downFetch = makeFakeFetch({ status: 503, body: 'down' });
    const down = await adapter.checkHermesHealth({ agentRow: row, fetchImpl: downFetch.fetchImpl });
    assert.equal(down.ok, false);
    assert.match(down.error, /503/);
    const noEndpoint = await adapter.checkHermesHealth({ agentRow: {}, fetchImpl: okFetch.fetchImpl });
    assert.equal(noEndpoint.ok, false);
    const throws = await adapter.checkHermesHealth({ agentRow: row, fetchImpl: async () => { throw new Error('boom'); } });
    assert.equal(throws.ok, false);
});

/* ═══════════ (3) التماس: execute يوجّه Hermes إلى executeHermes ═══════════ */

test('(3) execute بوكيل hermes-agent: ينفَّذ عبر Hermes — مهمة completed + تنفيذ provider hermes + cost null', async () => {
    const db = makeFakeDb();
    const row = await seedHermesAgent(db);
    const deps = makeDeps(db);
    const task = seedTask(db);
    seedAssignment(db, task.id, 'hermes-agent', row.id);
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'لخّص هذا', idempotency_key: 'hermes-exec-1' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, 'completed');
    assert.equal(r.json.reply, 'رد Hermes الوهمي للمهمة');
    assert.equal(r.json.provider, 'hermes');
    assert.equal(deps._hermes.calls.length, 1, 'نداء Hermes مرة واحدة');
    assert.equal(deps._provider.calls.length, 0, 'بلا نداء مزوّد');
    assert.equal(deps._hermes.calls[0].agent.agent_key, 'hermes-agent');
    const execs = table(db, 'ai_task_executions');
    assert.equal(execs.length, 1);
    assert.equal(execs[0].provider, 'hermes');
    assert.equal(execs[0].agent_key, 'hermes-agent');
    assert.equal(execs[0].status, 'completed');
    assert.equal(execs[0].cost, null);
    assert.equal(execs[0].total_tokens, 18);
    assert.equal(execs[0].integration_id, null);
    const done = table(db, 'ai_tasks')[0];
    assert.equal(done.status, 'completed');
});

test('(3) التماس: المنسّق وحده ما زال مرفوضًا؛ ووكيل المزوّد ما زال عبر executeProvider', async () => {
    const db = makeFakeDb();
    const deps = makeDeps(db);
    const task = seedTask(db);
    seedAssignment(db, task.id, 'orchestrator');
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'خطط' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /المنسّق/);
    const db2 = makeFakeDb();
    const deps2 = makeDeps(db2);
    const task2 = seedTask(db2);
    seedAssignment(db2, task2.id, 'chatgpt');
    const r2 = await call(deps2, { action: 'execute', task_id: task2.id, prompt: 'لخّص', idempotency_key: 'prov-1' });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    assert.equal(r2.json.provider, 'openai');
    assert.equal(deps2._provider.calls.length, 1);
    assert.equal(deps2._hermes.calls.length, 0);
});

test('(3) فشل Hermes غير قابل لإعادة المحاولة → failed فورًا بلا تراجع؛ وبلا منفّذ Hermes → 400 صريح', async () => {
    const db = makeFakeDb();
    await seedHermesAgent(db);
    const deps = makeDeps(db, { hermes: makeFakeHermes('invalid_credentials') });
    const task = seedTask(db);
    seedAssignment(db, task.id, 'hermes-agent');
    const r = await call(deps, { action: 'execute', task_id: task.id, prompt: 'x', idempotency_key: 'hermes-fail-1' });
    assert.equal(r.status, 502);
    assert.equal(r.json.failure_code, 'invalid_credentials');
    assert.equal(r.json.retryable, false);
    assert.equal(table(db, 'ai_tasks')[0].status, 'failed');
    // بلا حقن executeHermes: رفض صريح بدل TypeError صامت.
    const db2 = makeFakeDb();
    await seedHermesAgent(db2);
    const deps2 = makeDeps(db2);
    delete deps2.executeHermes;
    const task2 = seedTask(db2);
    seedAssignment(db2, task2.id, 'hermes-agent');
    const r2 = await call(deps2, { action: 'execute', task_id: task2.id, prompt: 'x', idempotency_key: 'hermes-nostub-1' });
    assert.equal(r2.status, 502);
    assert.match(r2.json.error, /منفّذ Hermes غير مهيأ/);
});

/* ═══════════ (4) A2A: تفويض muse → hermes-agent ═══════════ */

test('(4) A2A: تفويض muse→hermes-agent يُخزَّن بمغلف كامل + عمق +1؛ والمكرر بنفس correlation_id لا يتكرر', async () => {
    const db = makeFakeDb();
    const row = await seedHermesAgent(db);
    const deps = makeDeps(db);
    const session = seedSession(db);
    seedParticipant(db, session.id, 'muse');
    seedParticipant(db, session.id, 'hermes-agent', row.id);
    const task = seedTask(db, { session_id: session.id });
    seedAssignment(db, task.id, 'muse');
    seedAssignment(db, task.id, 'hermes-agent', row.id);
    const body = {
        action: 'send_message', session_id: session.id, task_id: task.id,
        sender_agent_key: 'muse', recipient_agent_key: 'hermes-agent',
        message_type: 'agent.delegation', payload: { text: 'نفّذ التحليل' },
        correlation_id: 'hop-1',
    };
    const r = await call(deps, body);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.deduped, false);
    assert.equal(r.json.message.sender_agent_key, 'muse');
    assert.equal(r.json.message.recipient_agent_key, 'hermes-agent');
    assert.equal(r.json.message.message_type, 'agent.delegation');
    assert.equal(r.json.message.task_id, task.id);
    assert.equal(table(db, 'ai_tasks')[0].delegation_depth, 1);
    const r2 = await call(deps, body);
    assert.equal(r2.status, 200);
    assert.equal(r2.json.deduped, true);
    assert.equal(table(db, 'ai_messages').length, 1);
});

test('(4) A2A: انتحال المرسِل مرفوض 403 + حدث تدقيق؛ والعمق الرابع يُرفَض', async () => {
    const db = makeFakeDb();
    const row = await seedHermesAgent(db);
    const deps = makeDeps(db);
    const session = seedSession(db);
    seedParticipant(db, session.id, 'muse');
    seedParticipant(db, session.id, 'hermes-agent', row.id);
    const task = seedTask(db, { session_id: session.id });
    seedAssignment(db, task.id, 'muse');
    const bad = await call(deps, {
        action: 'send_message', session_id: session.id, task_id: task.id,
        sender_agent_key: 'claude', recipient_agent_key: 'hermes-agent',
        message_type: 'agent.message', payload: { text: 'أنا كلود' }, correlation_id: 'spoof-1',
    });
    assert.equal(bad.status, 403);
    assert.equal(table(db, 'ai_agent_activity').filter((a) => a.action === 'a2a.impersonation_rejected').length, 1);
    // العمق 3: ثلاث تفويضات تمر، والرابعة تُرفَض.
    for (let i = 1; i <= 3; i++) {
        const r = await call(deps, {
            action: 'send_message', session_id: session.id, task_id: task.id,
            sender_agent_key: 'muse', recipient_agent_key: 'hermes-agent',
            message_type: 'agent.delegation', payload: { text: `تفويض ${i}` }, correlation_id: `depth-${i}`,
        });
        assert.equal(r.status, 200, `التفويض ${i} يجب أن يمر: ${JSON.stringify(r.json)}`);
    }
    const fourth = await call(deps, {
        action: 'send_message', session_id: session.id, task_id: task.id,
        sender_agent_key: 'muse', recipient_agent_key: 'hermes-agent',
        message_type: 'agent.delegation', payload: { text: 'تفويض 4' }, correlation_id: 'depth-4',
    });
    assert.equal(fourth.status, 400);
    assert.match(fourth.json.error, /عمق التفويض/);
});

/* ═══════════ (5) استراتيجية sequential [muse, hermes-agent] ═══════════ */

test('(5) sequential [muse, hermes-agent]: كل خطوة ترى ناتج السابقة؛ وسجلان (meta + hermes)', async () => {
    const db = makeFakeDb();
    await seedHermesAgent(db);
    const deps = makeDeps(db);
    const task = seedTask(db, { strategy: 'sequential' });
    const r = await call(deps, {
        action: 'run_strategy', task_id: task.id, strategy: 'sequential',
        agents: [{ agent_key: 'muse' }, { agent_key: 'hermes-agent' }],
        prompt: 'حلّل ثم نفّذ',
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.strategy, 'sequential');
    assert.equal(r.json.status, 'completed');
    assert.equal(r.json.steps.length, 2);
    assert.equal(r.json.steps[0].agent, 'muse');
    assert.equal(r.json.steps[1].agent, 'hermes-agent');
    assert.equal(deps._provider.calls.length, 1);
    assert.equal(deps._hermes.calls.length, 1);
    // الخطوة الثانية (Hermes) رأت ناتج الأولى في رسائلها.
    const hermesMessages = deps._hermes.calls[0].messages;
    assert.ok(hermesMessages.some((m) => String(m.content || '').includes('رد وهمي من meta')),
        'Hermes يجب أن يرى ناتج Muse: ' + JSON.stringify(hermesMessages));
    const execs = table(db, 'ai_task_executions');
    assert.equal(execs.length, 2);
    assert.deepEqual(execs.map((e) => e.provider).sort(), ['hermes', 'meta']);
    assert.equal(execs.find((e) => e.provider === 'hermes').cost, null);
    assert.match(r.json.reply, /رد Hermes الوهمي/);
});

/* ═══════════ (6) hermes_status ═══════════ */

test('(6) hermes_status: صف + صحة سليمة — متاح + has_key منطقي + بلا أي أثر للمفتاح في الرد', async () => {
    const db = makeFakeDb();
    await seedHermesAgent(db);
    const healthFetch = makeFakeFetch({ status: 200, body: JSON.stringify({ status: 'ok', platform: 'hermes-agent', version: '0.23.4' }) });
    const deps = makeDeps(db, { fetchImpl: healthFetch.fetchImpl });
    const r = await call(deps, { action: 'hermes_status' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.available, true);
    assert.equal(r.json.agent.slug, 'hermes-agent');
    assert.equal(r.json.agent.has_key, true);
    assert.equal(r.json.agent.status, 'running');
    assert.equal(r.json.health.ok, true);
    assert.equal(r.json.health.version, '0.23.4');
    assert.equal(healthFetch.calls.length, 1);
    assert.equal(healthFetch.calls[0].url, 'https://p01--hermes-agent--myj7pmxktb75.code.run/health');
    assert.ok(!JSON.stringify(r.json).includes(FAKE_API_KEY), 'الرد يجب ألا يحوي المفتاح');
    assert.ok(!JSON.stringify(r.json).includes('api_key_encrypted'), 'الرد يجب ألا يحوي الحقل المشفر');
});

test('(6) hermes_status: صحة فاشلة → ok:false مع 200؛ وصف مفقود → available:false؛ وبلا مصادقة → 401', async () => {
    const db = makeFakeDb();
    await seedHermesAgent(db);
    const downFetch = makeFakeFetch({ status: 503, body: 'down' });
    const r = await call(makeDeps(db, { fetchImpl: downFetch.fetchImpl }), { action: 'hermes_status' });
    assert.equal(r.status, 200);
    assert.equal(r.json.available, true);
    assert.equal(r.json.health.ok, false);
    const db2 = makeFakeDb();
    const r2 = await call(makeDeps(db2), { action: 'hermes_status' });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.available, false);
    assert.equal(r2.json.agent, null);
    const r3 = await call(makeDeps(db, { caller: null }), { action: 'hermes_status' });
    assert.equal(r3.status, 401);
});

/* ═══════════ (7) الواجهة ═══════════ */

test('(7) hermesCardStatus: الحالات الأربع — غير مسجّل/بلا مفتاح/متاح/تعذّر الوصول', () => {
    const fns = evalFns(read('assets/js/owner/pages/agent-hub.js'), ['hermesCardStatus']);
    assert.deepEqual(fns.hermesCardStatus(null), { status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'وكيل Hermes غير مسجّل في ai_agents — سجّله من صفحة الوكلاء أولاً.' });
    assert.deepEqual(fns.hermesCardStatus({ available: false }), { status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'وكيل Hermes غير مسجّل في ai_agents — سجّله من صفحة الوكلاء أولاً.' });
    assert.equal(fns.hermesCardStatus({ available: true, agent: { has_key: false } }).statusLabel, 'بلا مفتاح');
    const ok = fns.hermesCardStatus({ available: true, agent: { has_key: true }, health: { ok: true } });
    assert.equal(ok.statusLabel, 'متاح');
    assert.equal(ok.statusTone, 'status-tone-success');
    assert.match(ok.note, /التنفيذ من الـ Hub عبر hub-agent-runtime/);
    assert.doesNotMatch(ok.note, /166/);
    const down = fns.hermesCardStatus({ available: true, agent: { has_key: true }, health: { ok: false } });
    assert.equal(down.statusLabel, 'تعذّر الوصول');
    assert.equal(down.statusTone, 'status-tone-warning');
});

test('(7) displayAgent: تراكب بلا تعديل للصف المُعيَّن — Hermes فقط عند وجود حالة حية', () => {
    const src = read('assets/js/owner/pages/agent-hub.js');
    // لا إسناد statusLabel في الملف كله — قاعدة اختبار announce (5) تبقى سليمة.
    assert.doesNotMatch(src, /statusLabel\s*=/);
    const fns = extractFunction(src, 'hermesCardStatus') + '\n' + extractFunction(src, 'mimoCardStatus') + '\n' + extractFunction(src, 'integrationIsLive') + '\n' + extractFunction(src, 'hasHubServerPointer') + '\n' + extractFunction(src, 'displayAgent');
    // displayAgent يقرأ الحالة من متغيرات الوحدة: hermesStatus / mimoStatus /
    // serverIntegrations / drafts — تُمرَّر هنا كوسائط.
    const mk = (hermesStatus, mimoStatus = null, serverIntegrations = [], drafts = {}) => new Function('hermesStatus', 'mimoStatus', 'serverIntegrations', 'drafts', `${fns}\nreturn displayAgent;`)(hermesStatus, mimoStatus, serverIntegrations, drafts);
    const hermesRow = { id: 'hermes-agent', slug: 'hermes-agent', name: 'Hermes Agent', status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'صف معيَّن', lastActivity: '—', activity: 'غير متصل' };
    const otherRow = { id: 'muse', slug: 'muse', name: 'Muse', status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'صف معيَّن', lastActivity: '—', activity: 'غير متصل' };
    // بلا حالة حية: نفس الكائن نفسه (بلا نسخ وبلا تعديل).
    assert.equal(mk(null)(hermesRow), hermesRow);
    // وكيل غير Hermes بلا تكامل حي: نفس الكائن حتى مع حالة Hermes حية.
    const live = { available: true, agent: { has_key: true }, health: { ok: true } };
    assert.equal(mk(live)(otherRow), otherRow);
    // Hermes مع حالة حية: نسخة جديدة بالحالة الحية، والصف بلا أي تعديل.
    const shown = mk(live)(hermesRow);
    assert.notEqual(shown, hermesRow);
    assert.equal(shown.statusLabel, 'متاح');
    assert.equal(shown.status, 'local');
    assert.equal(shown.statusTone, 'status-tone-success');
    assert.match(shown.note, /التنفيذ من الـ Hub عبر hub-agent-runtime/);
    assert.doesNotMatch(shown.note, /166/);
    assert.equal(shown.lastActivity, 'يعمل الآن');
    assert.deepEqual(hermesRow, { id: 'hermes-agent', slug: 'hermes-agent', name: 'Hermes Agent', status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'صف معيَّن', lastActivity: '—', activity: 'غير متصل' });
    // تبدّل المستخدم يصفّر التراكب (في applyOwnerIsolation).
    assert.ok(src.includes('hermesStatus = null; // تراكب حالة Hermes الحية يُصفَّر مع تبدّل المستخدم'));
});

test('(7) الواجهة: بطاقة Hermes من صف ai_agents + agentTypeRow + إنشاء مهمة بـ hermes-agent', () => {
    const src = read('assets/js/owner/pages/agent-hub.js');
    // بطاقة Hermes تأتي من mapRealAgent على صف ai_agents — لا مصفوفة AGENTS ثابتة.
    assert.ok(src.includes("'hermes-agent':"), 'معرّف Hermes في افتراضيات الوكلاء الحقيقيين');
    assert.ok(src.includes('hub-agent-icon--hermes'), 'أيقونة Hermes');
    assert.ok(src.includes('loadHermesStatus'), 'تحميل حالة Hermes عند التهيئة');
    assert.ok(src.includes('hermes_status'), 'إجراء hermes_status يُنادى');
    // خيارات مهمة الخادم ديناميكية من الوكلاء الحقيقيين + المزوّدين الحيّين —
    // لا قائمة خوادم مثبّتة.
    assert.ok(src.includes('serverTaskAgentOptions()'), 'خيارات الوكلاء في نموذج مهمة الخادم ديناميكية');
    assert.doesNotMatch(src, /\["chatgpt", "muse", "claude", "hermes-agent"\]/);
    const fns = evalFns(src, ['agentTypeRow', 'buildCreateServerTaskBody']);
    assert.deepEqual(fns.agentTypeRow({ id: 'hermes-agent' }), { type: 'api', typeLabel: 'API', endpoint: '— يتطلب إعداد تكامل', health: 'غير متصل' });
    assert.deepEqual(fns.agentTypeRow({ id: 'orchestrator' }), { type: 'internal', typeLabel: 'داخلي', endpoint: 'محلي — داخل مدعوم', health: 'سليم (محلي)' });
    const b = fns.buildCreateServerTaskBody({ title: 'ت', strategy: 'direct', agentKeys: ['hermes-agent'], priority: 'medium' });
    assert.equal(b.agents[0].agent_key, 'hermes-agent');
    assert.equal(b.agents[0].role, 'assignee');
    const css = read('assets/css/owner-agent-hub.css');
    assert.ok(css.includes('.hub-agent-icon--hermes'), 'كلاس أيقونة Hermes في CSS');
});

/* ═══════════ (8) فحوصات سلكية ثابتة ═══════════ */

test('(8) index.ts: يحقن executeHermes في المسارين + يستورد المحوّل + يسجل استخدام Hermes', () => {
    const src = read('supabase/functions/hub-agent-runtime/index.ts');
    assert.ok(src.includes('hermes-adapter.js'), 'استيراد المحوّل');
    assert.ok(src.includes('executeHermesReal'), 'تغليف التنفيذ الحقيقي');
    assert.ok(src.includes('AI_AGENTS_ENC_KEY'), 'مفتاح فك تشفير Hermes من البيئة');
    assert.ok(src.includes('provider: "hermes"'), 'تسجيل استخدام provider hermes');
    assert.equal((src.match(/executeHermes:/g) || []).length, 2, 'حقن executeHermes في مساري dispatch_claim والمستخدم');
    assert.doesNotMatch(src, /api_key_encrypted[^_]/, 'لا يُعاد المفتاح المشفر');
    assert.ok(src.includes('logIntegrationFailure'), 'فشل Hermes يُسجَّل');
});

test('(8) handlers.js: التماس + hermes_status في الموجّه والإجراءات (الإجمالي 40)', () => {
    const src = read('supabase/functions/hub-agent-runtime/handlers.js');
    assert.ok(src.includes('hermes_status'), 'الإجراء hermes_status موجود');
    assert.ok(src.includes('mimo_status'), 'الإجراء mimo_status موجود');
    assert.ok(src.includes('deps.executeHermes'), 'التماس ينادي executeHermes');
    assert.ok(src.includes('provider: HERMES_PROVIDER'), 'التماس يعيد provider hermes');
    assert.ok(src.includes('handleHermesStatus'), 'معالج hermes_status موجود');
    assert.ok(src.includes('handleMimoStatus'), 'معالج mimo_status موجود');
    assert.ok(HUB_RUNTIME_ACTIONS.includes('hermes_status'), 'hermes_status معلن في HUB_RUNTIME_ACTIONS');
    assert.ok(HUB_RUNTIME_ACTIONS.includes('mimo_status'), 'mimo_status معلن في HUB_RUNTIME_ACTIONS');
    assert.ok(HUB_RUNTIME_ACTIONS.includes('list_integrations'), 'list_integrations معلن في HUB_RUNTIME_ACTIONS');
    assert.ok(src.includes('handleListIntegrations'), 'معالج list_integrations موجود');
    assert.ok(HUB_RUNTIME_ACTIONS.includes('rename_agent'), 'rename_agent معلن في HUB_RUNTIME_ACTIONS');
    assert.equal(HUB_RUNTIME_ACTIONS.length, 40);
    assert.doesNotMatch(src, /وكيل Hermes يُنفَّذ عبر agent-manager\/chat/, 'رسالة الرفض القديمة أُزيلت');
});

test('(8) المحوّل: بلا تسريب مفتاح — لا console ولا إرجاع للمفتاح', () => {
    const src = read('supabase/functions/hub-agent-runtime/hermes-adapter.js');
    assert.doesNotMatch(src, /console\.(log|error|warn)/, 'المحوّل لا يسجّل شيئًا قد يحوي المفتاح');
    assert.doesNotMatch(src, /return\s*\{[^}]*apiKey/, 'نتيجة المحوّل لا تحوي المفتاح');
    assert.ok(src.includes('Authorization'), 'المفتاح يُرسَل في الترويسة فقط');
    assert.ok(src.includes('AI_AGENTS_ENC_KEY'), 'مخطط فك التشفير موثَّق المصدر');
    assert.ok(src.includes('applyHermesModelDefaults'), 'افتراضيات النموذج موثَّقة المصدر');
    assert.ok(src.includes('classifyProviderError'), 'مصنّف الأخطاء موثَّق المصدر');
});
