/**
 * agent-hub-mimo-link.test.mjs — ربط ميمو بصندوق محادثة Agent Hub + حلقة ميمو ↔ Hermes.
 *
 * النمط: نفس نمط agent-hub-chat-live.test.mjs — الدوال الحقيقية المستخرَجة
 * من agent-hub.js نفسه (استخراج نصي + new Function؛ أي تغيير في التوقيع
 * يُفشل الاستخراج بصوت عالٍ بدل اختبار نسخة قديمة بصمت)، مع مرآة ثوابت
 * الوحدة في PRELUDE (قيمها مثبَّتة بفحص سلكي ضد المصدر نفسه أدناه).
 *
 * 1) parseMimoDirective: سياج واحد/بلا سياج/سياجان (الأول فقط)/سياج فارغ/
 *    نص قبل السياج وبعده/سياج بلا إغلاق.
 * 2) buildMimoRelayText: نجاح/فشل بالنص الحرفي والبادئتين الدقيقتين.
 * 3) buildMimoTaskBody / buildHermesDelegateTaskBody: الوكلاء والاستراتيجية
 *    ومفاتيح عدم التكرار.
 * 4) mimoAvailability + mimoCardStatus + chatTargetAvailability لميمو +
 *    تراكب displayAgent + تسميات handleMimoEvent + loadMimoHistory.
 * 5) findOrCreateMimoSession / findOrCreateMimoCollabSession: ذاكرة + إيجاد
 *    + إنشاء + فشل.
 * 6) runMimoLoop بـ sb وruntime وهميين: نجاح كامل (تسلسل النداءات
 *    والأحداث)، دور ثانٍ، فشل Hermes (الخطأ حرفيًا)، حد الجولات، إعادة
 *    استطلاع لنفس الرد (بلا إعادة تنفيذ)، مهلة الاستطلاع (بلا رد مزيّف)،
 *    فشل جلسة التعاون (تنفيذ بلا أظرف + ملاحظة صادقة)، بلا مالك.
 * 7) runChatSend فرع mimo: تحديث مرة واحدة عند mimo-unknown، وبلا نداء
 *    عند mimo-unavailable.
 * 8) mimo_status في الـ runtime (نمط phase2-runtime الوهمي): مفعّل →
 *    متاح؛ غير مفعّل/بلا صف → غير متاح؛ بلا JWT → 401.
 * 9) فحوص سلكية: بطاقة mimo، خيار المؤلّف، جملة المؤلّف، ربط sendComposer،
 *    التهيئة، ثوابت الوحدة.
 *
 * بلا أي نداء حي وبلا مفتاح حقيقي: كل الأسرار هنا وهمية، وfetch وهمي.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHubRuntime, HUB_RUNTIME_ACTIONS } from '../supabase/functions/hub-agent-runtime/handlers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pageJs = () => read('assets/js/owner/pages/agent-hub.js');
const pageHtml = () => read('owner/agent-hub.html');

/* ── استخراج الدوال الحقيقية من المصدر (نمط chat-live) ── */
function balancedArgs(src, open) {
    let depth = 0, inStr = null, esc = false;
    for (let i = open; i < src.length; i++) {
        const c = src[i];
        if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
        if (c === "'" || c === '"' || c === '`') { inStr = c; continue; }
        if (c === '(' || c === '{' || c === '[') depth++;
        if (c === ')' || c === '}' || c === ']') { depth--; if (depth === 0) return i; }
    }
    throw new Error('لم يُعثَر على قوس إغلاق مطابق');
}
function extractFunction(src, name) {
    let start = src.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `الدالة ${name} غير موجودة`);
    const asyncMatch = src.slice(0, start).match(/async\s*$/);
    if (asyncMatch) start = asyncMatch.index;
    const paren = src.indexOf('(', start);
    const brace = src.indexOf('{', balancedArgs(src, paren) + 1);
    return src.slice(start, balancedArgs(src, brace) + 1);
}
// مرآة ثوابت/حالة الوحدة — القيم مثبَّتة سلكيًا ضد المصدر في (9).
const PRELUDE = `
const MAX_MIMO_DELEGATION_ROUNDS = 2;
const mimoProcessedReplyIds = new Set();
const MIMO_SESSION_KEY = 'mad3oom-agent-hub-mimo-session-v1';
const MIMO_COLLAB_KEY = 'mad3oom-agent-hub-mimo-collab-session-v1';
let mimoStatus = null;
let hermesStatus = null;
let hubOwnerId = null;
const AGENT_NAME = { human: 'أنت (المالك)', 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي', 'muse-assistant': 'ميمو — المساعد الداخلي', chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' };
let messages = [];
let __pushed = [];
function pushMessage(from, type, text, taskId) { const m = { from, type, text, taskId: taskId || '' }; __pushed.push(m); return m; }
function renderTimeline() {}
`;
function evalFns(src, names) {
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    return new Function(`${PRELUDE}\n${body}\nreturn { ${names.join(', ')}, _mimoStatus: () => mimoStatus, _setMimoStatus: (v) => { mimoStatus = v; }, _hubOwnerId: () => hubOwnerId, _pushed: () => __pushed, _clearPushed: () => { __pushed.length = 0; } };`)();
}

const FNS = [
    'mimoStoreGet', 'mimoStoreSet',
    'parseMimoDirective', 'buildMimoRelayText',
    'buildMimoTaskBody', 'buildHermesDelegateTaskBody',
    'mimoAvailability', 'mimoCardStatus', 'displayAgent',
    'hermesCardStatus', 'chatAgentIntegrationId', 'chatTargetAvailability',
    'runtimeErrorNote', 'buildRuntimeBody', 'buildChatTaskBody',
    'describeProviderError', 'looksRawProviderError',
    'findOrCreateMimoSession', 'findOrCreateMimoCollabSession',
    'findMimoReplyAfter', 'pollMimoReply', 'completeHubTask',
    'chatResultFromExecute', 'delegateToHermes',
    'buildThreadContextPrompt',
    'getMimoOwnerId', 'loadMimoStatus', 'loadMimoHistory', 'handleMimoEvent',
    'runMimoLoop', 'runChatSend',
];
const fns = evalFns(pageJs(), FNS);

/* ── مخزن محقون (بديل localStorage في الاختبار) ── */
function makeStore() {
    const map = new Map();
    return {
        get: (k) => (map.has(k) ? map.get(k) : null),
        set: (k, v) => { map.set(k, v); },
        has: (k) => map.has(k),
        _map: map,
    };
}

/* ── supabase وهمي: جلسات + رسائل بسلاسل .eq/.order/.limit/.single ── */
// ساعة واحدة مشتركة بين إدراجات الوهمي والرسائل المبرمجة — الترتيب
// الزمني هو ترتيب الحدوث الفعلي (رسالة مستخدم → رد → ترحيل → متابعة).
let clock = Date.parse('2026-12-03T10:00:00.000Z');
const nextStamp = () => new Date((clock += 1000)).toISOString();
function makeFakeSb({ sessions = [], messages = [], appendInserts = true, failInsert = null } = {}) {
    const db = { sessions: sessions.map((s) => ({ ...s })), messages: messages.map((m) => ({ ...m })) };
    let seq = 0;
    const sb = {
        _db: db,
        _inserts: [],
        from(table) {
            const q = {
                _table: table, _filters: [], _order: null, _limit: null, _insert: null,
                select() { return this; },
                eq(c, v) { this._filters.push([c, v]); return this; },
                order(c, opts = {}) { this._order = [c, opts.ascending !== false]; return this; },
                limit(n) { this._limit = n; return this; },
                insert(row) { this._insert = row; return this; },
                _rows() { return table === 'ai_sessions' ? db.sessions : db.messages; },
                _filtered() {
                    let rows = this._rows().filter((r) => this._filters.every(([c, v]) => r[c] === v));
                    if (this._order) { const [c, asc] = this._order; rows = rows.slice().sort((a, b) => String(a[c] ?? '').localeCompare(String(b[c] ?? '')) * (asc ? 1 : -1)); }
                    if (this._limit != null) rows = rows.slice(0, this._limit);
                    return rows;
                },
                async maybeSingle() { return { data: this._filtered()[0] || null, error: null }; },
                async single() {
                    if (!this._insert) { const rows = this._filtered(); return { data: rows[0] || null, error: rows.length ? null : { message: 'No rows' } }; }
                    if (failInsert && failInsert.table === table) throw failInsert.error;
                    const row = { id: `sb-${++seq}`, created_at: nextStamp(), ...this._insert };
                    sb._inserts.push({ table, row });
                    if (appendInserts) this._rows().push(row);
                    return { data: row, error: null };
                },
                then(resolve, reject) {
                    try { resolve({ data: this._filtered(), error: null }); } catch (e) { reject(e); }
                },
            };
            return q;
        },
    };
    return sb;
}

/* ── runtime وهمي يسجل النداءات بالترتيب ── */
function fakeRuntime(handlers) {
    const calls = [];
    const fn = async (body) => {
        calls.push(body);
        const h = handlers[body.action];
        if (!h) throw new Error('unexpected action ' + body.action);
        return typeof h === 'function' ? h(body, calls.length) : h;
    };
    fn.calls = calls;
    return fn;
}
function makeHubRuntime({ executeBehavior = 'ok' } = {}) {
    let taskN = 0;
    return fakeRuntime({
        create_session: () => ({ data: { session: { id: 'collab-1' } }, error: null }),
        create_task: () => ({ data: { task: { id: `task-${++taskN}` } }, error: null }),
        update_task_status: (body) => ({ data: { task: { id: body.task_id, status: body.to } }, error: null }),
        send_message: () => ({ data: { message: { message_id: 'env-1' } }, error: null }),
        execute: (body) => (executeBehavior === 'fail'
            ? { data: null, error: 'خطأ من المزوّد (502)' }
            : { data: { reply: 'نفّذت المطلوب: الملخص جاهز.', task_id: body.task_id, status: 'completed', usage: { total_tokens: 7 }, latency_ms: 90, model: 'hermes-agent', provider: 'hermes' }, error: null }),
    });
}
/* نوم وهمي: ينفّذ تسليمًا مبرمجًا عند النداء رقم n (محاكاة رد الجسر). */
function makeScriptedSleep(deliveries = {}) {
    let n = 0;
    const calls = [];
    const sleep = async (ms) => { calls.push(ms); n++; if (deliveries[n]) deliveries[n](); };
    sleep.calls = calls;
    return sleep;
}
const assistantMsg = (id, content) => ({ id, role: 'assistant', content, created_at: nextStamp(), session_id: 'sess-1' });
const DIRECTIVE_1 = 'سأنفذ عبر Hermes.\n```delegate-hermes\nاجمع ملخص المشروع من المهام\n```';

/* ═══════════ (1) توجيه التفويض ═══════════ */

test('(1) parseMimoDirective: سياج واحد — الموجه والظاهر', () => {
    const d = fns.parseMimoDirective(DIRECTIVE_1);
    assert.equal(d.prompt, 'اجمع ملخص المشروع من المهام');
    assert.equal(d.visible, 'سأنفذ عبر Hermes.');
});

test('(1) parseMimoDirective: بلا سياج → null، وسياج بلا إغلاق → null', () => {
    assert.equal(fns.parseMimoDirective('رد عادي بلا توجيه.'), null);
    assert.equal(fns.parseMimoDirective('سأنفذ.\n```delegate-hermes\nبلا إغلاق'), null);
    assert.equal(fns.parseMimoDirective(null), null);
    assert.equal(fns.parseMimoDirective(''), null);
});

test('(1) parseMimoDirective: سياجان — الأول فقط، والثاني يبقى في الظاهر', () => {
    const d = fns.parseMimoDirective('قبل\n```delegate-hermes\nأول\n```\nوسط\n```delegate-hermes\nثانٍ\n```\nبعد');
    assert.equal(d.prompt, 'أول');
    assert.match(d.visible, /وسط/);
    assert.match(d.visible, /ثانٍ/);
    assert.doesNotMatch(d.visible, /أول/);
});

test('(1) parseMimoDirective: سياج فارغ → null', () => {
    assert.equal(fns.parseMimoDirective('```delegate-hermes\n```'), null);
    assert.equal(fns.parseMimoDirective('```delegate-hermes```'), null);
    assert.equal(fns.parseMimoDirective('نص\n```delegate-hermes\n   \n```\nبعد'), null);
});

test('(1) parseMimoDirective: نص قبل السياج وبعده في الظاهر', () => {
    const d = fns.parseMimoDirective('أهلاً محمود.\n```delegate-hermes\nنفّذ X\n```\nسأعود بالنتيجة.');
    assert.equal(d.prompt, 'نفّذ X');
    assert.match(d.visible, /أهلاً محمود/);
    assert.match(d.visible, /سأعود بالنتيجة/);
    assert.doesNotMatch(d.visible, /delegate-hermes/);
});

/* ═══════════ (2) نص الترحيل ═══════════ */

test('(2) buildMimoRelayText: نجاح وفشل بالبادئتين الدقيقتين', () => {
    assert.equal(
        fns.buildMimoRelayText({ reply: 'الملخص جاهز.' }),
        '[تفويض Hub — رد Hermes]: الملخص جاهز.\nتابع: لخّص النتيجة لمحمود أو اطلب الخطوة التالية.');
    assert.equal(
        fns.buildMimoRelayText({ error: 'خطأ من المزوّد (502)' }),
        '[تفويض Hub — فشل Hermes]: خطأ من المزوّد (502)');
});

/* ═══════════ (3) أجسام المهام ═══════════ */

test('(3) buildMimoTaskBody: مُسند + متعاون، direct، مفتاح chat:<nonce>', () => {
    const b = fns.buildMimoTaskBody({ text: 'مرحبًا ميمو', nonce: 'n1', sessionId: 'collab-1' });
    assert.equal(b.title, 'مرحبًا ميمو');
    assert.deepEqual(b.agents, [{ agent_key: 'muse-assistant', role: 'assignee' }, { agent_key: 'hermes-agent', role: 'collaborator' }]);
    assert.equal(b.strategy, 'direct');
    assert.equal(b.session_id, 'collab-1');
    assert.equal(b.idempotency_key, 'chat:n1');
    const noSession = fns.buildMimoTaskBody({ text: 'x', nonce: 'n2' });
    assert.equal(noSession.session_id, undefined);
    assert.equal('session_id' in noSession, false);
    const long = fns.buildMimoTaskBody({ text: 'س'.repeat(200), nonce: 'n3' });
    assert.equal(long.title.length, 120);
    assert.equal(long.description.length, 200);
});

test('(3) buildHermesDelegateTaskBody: Hermes وحده مُسندًا، مفتاح chat-delegate:<nonce>', () => {
    const b = fns.buildHermesDelegateTaskBody({ prompt: 'نفّذ X', nonce: 'n1', sessionId: 'collab-1' });
    assert.deepEqual(b.agents, [{ agent_key: 'hermes-agent', role: 'assignee' }]);
    assert.equal(b.strategy, 'direct');
    assert.equal(b.session_id, 'collab-1');
    assert.equal(b.idempotency_key, 'chat-delegate:n1');
    assert.equal(fns.buildHermesDelegateTaskBody({ prompt: 'x', nonce: 'n2' }).session_id, undefined);
});

/* ═══════════ (4) التوفر والبطاقة والعرض ═══════════ */

test('(4) mimoAvailability: مجهول/متاح/غير متاح', () => {
    assert.deepEqual(fns.mimoAvailability(null), { live: false, reason: 'mimo-unknown' });
    assert.deepEqual(fns.mimoAvailability('x'), { live: false, reason: 'mimo-unknown' });
    assert.deepEqual(fns.mimoAvailability({ available: true }), { live: true, reason: 'live' });
    assert.deepEqual(fns.mimoAvailability({ available: false }), { live: false, reason: 'mimo-unavailable' });
    assert.deepEqual(fns.mimoAvailability({}), { live: false, reason: 'mimo-unavailable' });
});

test('(4) chatTargetAvailability: ميمو يتبع mimoStatus، وباقي الأهداف كما هي', () => {
    const t = (m) => fns.chatTargetAvailability('mimo', { hermesStatus: null, drafts: {}, mimoStatus: m });
    assert.deepEqual(t(null), { live: false, reason: 'mimo-unknown' });
    assert.deepEqual(t({ available: true }), { live: true, reason: 'live' });
    assert.deepEqual(t({ available: false }), { live: false, reason: 'mimo-unavailable' });
    assert.deepEqual(
        fns.chatTargetAvailability('hermes-agent', { hermesStatus: { available: true, agent: { has_key: true }, health: { ok: true } }, drafts: {}, mimoStatus: null }),
        { live: true, reason: 'live' });
    assert.deepEqual(
        fns.chatTargetAvailability('', { hermesStatus: null, drafts: {}, mimoStatus: null }),
        { live: false, reason: 'local-orchestrator' });
});

test('(4) mimoCardStatus + displayAgent: تراكب ميمو فقط عند وجود حالة حية', () => {
    assert.deepEqual(fns.mimoCardStatus({ available: true }).status, 'local');
    assert.equal(fns.mimoCardStatus({ available: true }).statusLabel, 'متاح');
    assert.equal(fns.mimoCardStatus({ available: false }).statusLabel, 'غير متصل');
    const seed = { id: 'mimo', name: 'ميمو — المساعد الداخلي', status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'بذرة', lastActivity: '—', activity: 'غير متصل' };
    fns._setMimoStatus(null);
    assert.equal(fns.displayAgent(seed), seed);
    fns._setMimoStatus({ available: true });
    const shown = fns.displayAgent(seed);
    assert.notEqual(shown, seed);
    assert.equal(shown.status, 'local');
    assert.equal(shown.statusLabel, 'متاح');
    assert.match(shown.note, /دقيقة أو دقيقتين/);
    assert.equal(shown.lastActivity, 'يعمل الآن');
    assert.deepEqual(seed.statusLabel, 'غير متصل');
    fns._setMimoStatus({ available: false });
    assert.equal(fns.displayAgent(seed).statusLabel, 'غير متصل');
    fns._setMimoStatus(null);
});

test('(4) handleMimoEvent: المتكلم والاتجاه موسومان في كل حدث', () => {
    fns._clearPushed();
    fns.handleMimoEvent({ kind: 'mimo-reply', visible: 'أهلاً بك.', taskId: 'task-1' });
    fns.handleMimoEvent({ kind: 'delegated', prompt: 'اجمع الملخص', taskId: 'task-1' });
    fns.handleMimoEvent({ kind: 'hermes-reply', reply: 'الملخص جاهز.', taskId: 'task-2' });
    fns.handleMimoEvent({ kind: 'hermes-error', error: 'خطأ من المزوّد (502)', taskId: 'task-2' });
    fns.handleMimoEvent({ kind: 'mimo-followup', visible: 'تم — الملخص أعلاه.', taskId: 'task-3' });
    fns.handleMimoEvent({ kind: 'timeout', taskId: 'task-1' });
    const pushed = fns._pushed();
    assert.equal(pushed[0].from, 'mimo');
    assert.equal(pushed[0].type, 'normal');
    assert.equal(pushed[1].from, 'mimo');
    assert.equal(pushed[1].type, 'delegation');
    assert.match(pushed[1].text, /فوّض ميمو إلى Hermes: «اجمع الملخص»/);
    assert.equal(pushed[2].from, 'hermes-agent');
    assert.equal(pushed[2].type, 'delegation-result');
    assert.equal(pushed[2].text, 'الملخص جاهز.');
    assert.equal(pushed[3].from, 'hermes-agent');
    assert.equal(pushed[3].type, 'delegation-error');
    assert.equal(pushed[3].text, 'خطأ من المزوّد (502)');
    assert.equal(pushed[4].from, 'mimo');
    assert.equal(pushed[4].type, 'followup');
    assert.equal(pushed[5].type, 'system');
    assert.match(pushed[5].text, /لم يصل رد ميمو بعد/);
    fns._clearPushed();
});

test('(4) loadMimoHistory: آخر 20 رسالة، بلا رسائل ترحيل', async () => {
    const prevLocalStorage = globalThis.localStorage;
    const store = makeStore();
    store.set('mad3oom-agent-hub-mimo-session-v1', 'sess-1');
    globalThis.localStorage = { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: (k) => store._map.delete(k) };
    try {
        const sb = makeFakeSb({
            messages: [
                { id: 'h1', session_id: 'sess-1', role: 'user', content: 'مرحبًا ميمو', created_at: '2026-12-03T10:00:00.000Z' },
                { id: 'a1', session_id: 'sess-1', role: 'assistant', content: 'أهلاً بك.', created_at: '2026-12-03T10:01:00.000Z' },
                { id: 'r1', session_id: 'sess-1', role: 'user', content: '[تفويض Hub — رد Hermes]: الملخص جاهز.', created_at: '2026-12-03T10:02:00.000Z' },
                { id: 'h2', session_id: 'sess-1', role: 'user', content: 'شكرًا', created_at: '2026-12-03T10:03:00.000Z' },
            ],
        });
        fns._clearPushed();
        assert.equal(await fns.loadMimoHistory(sb), 3);
        const pushed = fns._pushed();
        assert.deepEqual(pushed.map((m) => m.from), ['human', 'mimo', 'human']);
        assert.ok(pushed.every((m) => !m.text.startsWith('[تفويض Hub')));
        fns._clearPushed();
    } finally {
        if (prevLocalStorage === undefined) delete globalThis.localStorage;
        else globalThis.localStorage = prevLocalStorage;
    }
    // بلا جلسة محفوظة: صفر، بلا نداء.
    const sb2 = makeFakeSb({ messages: [] });
    assert.equal(await fns.loadMimoHistory(sb2), 0);
});

/* ═══════════ (5) جلسة الجسر وجلسة التعاون ═══════════ */

test('(5) findOrCreateMimoSession: ذاكرة ثم إيجاد ثم إنشاء', async () => {
    const store = makeStore();
    store.set('mad3oom-agent-hub-mimo-session-v1', 'sess-cached');
    const sbCached = makeFakeSb({});
    assert.deepEqual(await fns.findOrCreateMimoSession(sbCached, 'owner-a', { store }), { id: 'sess-cached', cached: true });
    assert.equal(sbCached._inserts.length, 0);

    const store2 = makeStore();
    const existing = { id: 'sess-live', owner_id: 'owner-a', model_id: 'muse-hub', status: 'active', last_active_at: '2026-12-03T09:00:00.000Z' };
    const sb2 = makeFakeSb({ sessions: [existing, { id: 'sess-other', owner_id: 'owner-a', model_id: 'muse', status: 'active', last_active_at: '2026-12-03T09:30:00.000Z' }] });
    assert.equal((await fns.findOrCreateMimoSession(sb2, 'owner-a', { store: store2 })).id, 'sess-live');
    assert.equal(store2.get('mad3oom-agent-hub-mimo-session-v1'), 'sess-live');
    assert.equal(sb2._inserts.length, 0);

    const store3 = makeStore();
    const sb3 = makeFakeSb({ sessions: [] });
    const created = await fns.findOrCreateMimoSession(sb3, 'owner-a', { store: store3 });
    assert.ok(created.id);
    assert.equal(store3.get('mad3oom-agent-hub-mimo-session-v1'), created.id);
    const ins = sb3._inserts.find((i) => i.table === 'ai_sessions');
    assert.equal(ins.row.owner_id, 'owner-a');
    assert.equal(ins.row.title, 'Agent Hub — ميمو');
    assert.equal(ins.row.mode, 'chat');
    assert.equal(ins.row.model_id, 'muse-hub');
    assert.equal(ins.row.status, 'active');
    assert.equal(typeof ins.row.system_prompt, 'string');
    assert.ok(ins.row.system_prompt.length > 0);
});

test('(5) findOrCreateMimoCollabSession: ذاكرة ثم إنشاء بالمشاركين', async () => {
    const store = makeStore();
    store.set('mad3oom-agent-hub-mimo-collab-session-v1', 'collab-cached');
    const rtCached = fakeRuntime({ create_session: () => { throw new Error('must not be called'); } });
    assert.deepEqual(await fns.findOrCreateMimoCollabSession(rtCached, { store }), { id: 'collab-cached', cached: true });
    assert.equal(rtCached.calls.length, 0);

    const store2 = makeStore();
    const rt = fakeRuntime({
        create_session: () => ({ data: { session: { id: 'collab-9' } }, error: null }),
    });
    assert.equal((await fns.findOrCreateMimoCollabSession(rt, { store: store2 })).id, 'collab-9');
    assert.equal(store2.get('mad3oom-agent-hub-mimo-collab-session-v1'), 'collab-9');
    assert.equal(rt.calls[0].action, 'create_session');
    assert.equal(rt.calls[0].title, 'Agent Hub — ميمو↔Hermes');
    assert.equal(rt.calls[0].mode, 'direct');
    assert.deepEqual(rt.calls[0].agents, [{ agent_key: 'muse-assistant' }, { agent_key: 'hermes-agent' }]);

    const rtFail = fakeRuntime({ create_session: () => ({ data: null, error: 'تعذّر إنشاء الجلسة' }) });
    await assert.rejects(() => fns.findOrCreateMimoCollabSession(rtFail, { store: makeStore() }), /تعذّر إنشاء جلسة التعاون/);
});

test('(5) getMimoOwnerId: جلسة ثم ذاكرة، وبلا جلسة → null', async () => {
    const fresh = evalFns(pageJs(), FNS);
    const client = { auth: { getSession: async () => ({ data: { session: { user: { id: 'owner-z' } } } }) } };
    assert.equal(await fresh.getMimoOwnerId(client), 'owner-z');
    assert.equal(fresh._hubOwnerId(), 'owner-z');
    const throwing = { auth: { getSession: async () => { throw new Error('no session'); } } };
    assert.equal(await fresh.getMimoOwnerId(throwing), 'owner-z');
    const fresh2 = evalFns(pageJs(), FNS);
    const empty = { auth: { getSession: async () => ({ data: { session: null } }) } };
    assert.equal(await fresh2.getMimoOwnerId(empty), null);
});

test('(5) loadMimoStatus: متاح يحدّث الحالة، وخطأ يصفّرها', async () => {
    const rt = fakeRuntime({ mimo_status: () => ({ data: { available: true, activated: true }, error: null }) });
    assert.deepEqual(await fns.loadMimoStatus(rt), { available: true, activated: true });
    assert.deepEqual(fns._mimoStatus(), { available: true, activated: true });
    assert.deepEqual(rt.calls[0], { action: 'mimo_status' });
    const rtFail = fakeRuntime({ mimo_status: () => ({ data: null, error: 'Unauthorized' }) });
    assert.equal(await fns.loadMimoStatus(rtFail), null);
    assert.equal(fns._mimoStatus(), null);
});

/* ═══════════ (6) runMimoLoop ═══════════ */

function loopArgs(overrides = {}) {
    return {
        text: 'لخّص لي حالة المشروع', nonce: 'n1',
        getOwnerId: async () => 'owner-a',
        store: makeStore(),
        pollIntervalMs: 5, pollMaxWaitMs: 1000,
        ...overrides,
    };
}
function seedSessionSb() {
    return makeFakeSb({
        sessions: [{ id: 'sess-1', owner_id: 'owner-a', model_id: 'muse-hub', status: 'active', last_active_at: '2026-12-03T09:00:00.000Z' }],
        messages: [],
    });
}

test('(6) نجاح كامل: مهمة → إدراج → استطلاع → إغلاق → تفويض → تنفيذ → نتيجة → ترحيل → متابعة', async () => {
    const sb = seedSessionSb();
    const rt = makeHubRuntime();
    const events = [];
    const sleep = makeScriptedSleep({
        1: () => { sb._db.messages.push(assistantMsg('r1-ok', DIRECTIVE_1)); },
        2: () => { sb._db.messages.push(assistantMsg('r2-ok', 'تم التنفيذ — الملخص جاهز.')); },
    });
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, sleep, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'done');
    assert.deepEqual(events.map((e) => e.kind), ['mimo-waiting', 'mimo-reply', 'delegated', 'hermes-reply', 'mimo-followup', 'done']);
    assert.equal(events[1].visible, 'سأنفذ عبر Hermes.');
    assert.equal(events[1].directive, 'اجمع ملخص المشروع من المهام');
    assert.equal(events[3].reply, 'نفّذت المطلوب: الملخص جاهز.');
    assert.equal(events[4].visible, 'تم التنفيذ — الملخص جاهز.');
    // تسلسل نداءات الـ runtime بالضبط.
    assert.deepEqual(rt.calls.map((c) => c.action), [
        'create_session', 'create_task',
        'update_task_status', 'update_task_status', 'update_task_status',
        'send_message', 'create_task', 'execute', 'send_message',
        'create_task',
        'update_task_status', 'update_task_status', 'update_task_status',
    ]);
    const userMsgId = sb._inserts.find((i) => i.table === 'ai_session_messages').row.id;
    const t1 = rt.calls[1];
    assert.deepEqual(t1.agents, [{ agent_key: 'muse-assistant', role: 'assignee' }, { agent_key: 'hermes-agent', role: 'collaborator' }]);
    assert.equal(t1.strategy, 'direct');
    assert.equal(t1.session_id, 'collab-1');
    assert.equal(t1.idempotency_key, 'chat:n1');
    assert.equal(t1.title, 'لخّص لي حالة المشروع');
    const delegation = rt.calls[5];
    assert.equal(delegation.message_type, 'agent.delegation');
    assert.equal(delegation.sender_agent_key, 'muse-assistant');
    assert.equal(delegation.recipient_agent_key, 'hermes-agent');
    assert.equal(delegation.correlation_id, `dlg:${userMsgId}`);
    assert.equal(delegation.payload.text, 'اجمع ملخص المشروع من المهام');
    const t2 = rt.calls[6];
    assert.deepEqual(t2.agents, [{ agent_key: 'hermes-agent', role: 'assignee' }]);
    assert.equal(t2.idempotency_key, 'chat-delegate:n1-r1');
    assert.equal(rt.calls[7].action, 'execute');
    assert.equal(rt.calls[7].prompt, 'اجمع ملخص المشروع من المهام');
    assert.equal(rt.calls[7].idempotency_key, 'exec-delegate:n1-r1');
    const resultEnv = rt.calls[8];
    assert.equal(resultEnv.message_type, 'agent.result');
    assert.equal(resultEnv.sender_agent_key, 'hermes-agent');
    assert.equal(resultEnv.recipient_agent_key, 'muse-assistant');
    assert.equal(resultEnv.correlation_id, `dlg:${userMsgId}:result`);
    assert.equal(resultEnv.payload.text, 'نفّذت المطلوب: الملخص جاهز.');
    // الترحيل إلى ميمو بنص البادئة الدقيقة.
    const relay = sb._inserts.filter((i) => i.table === 'ai_session_messages')[1];
    assert.equal(relay.row.content, '[تفويض Hub — رد Hermes]: نفّذت المطلوب: الملخص جاهز.\nتابع: لخّص النتيجة لمحمود أو اطلب الخطوة التالية.');
    assert.equal(relay.row.role, 'user');
    assert.equal(relay.row.model_id, 'muse-hub');
    // إغلاق المهمة بالتسلسل القانوني.
    assert.deepEqual(rt.calls.filter((c) => c.action === 'update_task_status').map((c) => c.to),
        ['queued', 'running', 'completed', 'queued', 'running', 'completed']);
});

test('(6) رد بلا توجيه: نهاية نظيفة بلا أي تفويض', async () => {
    const sb = seedSessionSb();
    const rt = makeHubRuntime();
    const events = [];
    const sleep = makeScriptedSleep({
        1: () => { sb._db.messages.push(assistantMsg('r1-plain', 'حالة المشروع مستقرة، بلا مهام متعثرة.')); },
    });
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, sleep, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'done');
    assert.deepEqual(events.map((e) => e.kind), ['mimo-waiting', 'mimo-reply', 'done']);
    assert.equal(events[1].visible, 'حالة المشروع مستقرة، بلا مهام متعثرة.');
    assert.equal(rt.calls.filter((c) => c.action === 'execute').length, 0);
    assert.equal(rt.calls.filter((c) => c.action === 'send_message').length, 0);
    assert.equal(rt.calls.filter((c) => c.action === 'create_task').length, 1);
});

test('(6) دور ثانٍ: توجيهان متتاليان يُنفَّذان، والثالث بلا توجيه ينهي', async () => {
    const sb = seedSessionSb();
    const rt = makeHubRuntime();
    const events = [];
    const sleep = makeScriptedSleep({
        1: () => { sb._db.messages.push(assistantMsg('r1-two', 'أولاً:\n```delegate-hermes\nنفّذ الخطوة الأولى\n```')); },
        2: () => { sb._db.messages.push(assistantMsg('r2-two', 'ثانيًا:\n```delegate-hermes\nنفّذ الخطوة الثانية\n```')); },
        3: () => { sb._db.messages.push(assistantMsg('r3-two', 'اكتمل كل شيء.')); },
    });
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, sleep, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'done');
    assert.deepEqual(events.map((e) => e.kind),
        ['mimo-waiting', 'mimo-reply', 'delegated', 'hermes-reply', 'mimo-followup', 'delegated', 'hermes-reply', 'mimo-followup', 'done']);
    assert.equal(rt.calls.filter((c) => c.action === 'execute').length, 2);
    assert.deepEqual(rt.calls.filter((c) => c.action === 'execute').map((c) => c.prompt),
        ['نفّذ الخطوة الأولى', 'نفّذ الخطوة الثانية']);
    assert.deepEqual(rt.calls.filter((c) => c.action === 'execute').map((c) => c.idempotency_key),
        ['exec-delegate:n1-r1', 'exec-delegate:n1-r2']);
});

test('(6) فشل Hermes: العنوان النظيف في الحدث وفي الترحيل، ثم متابعة ميمو', async () => {
    const sb = seedSessionSb();
    const rt = makeHubRuntime({ executeBehavior: 'fail' });
    const events = [];
    const sleep = makeScriptedSleep({
        1: () => { sb._db.messages.push(assistantMsg('r1-fail', DIRECTIVE_1)); },
        2: () => { sb._db.messages.push(assistantMsg('r2-fail', 'وصلني فشل Hermes — سأبلغ محمود بصراحة.')); },
    });
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, sleep, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'done');
    assert.deepEqual(events.map((e) => e.kind), ['mimo-waiting', 'mimo-reply', 'delegated', 'hermes-error', 'mimo-followup', 'done']);
    assert.equal(events[3].error, 'خطأ من المزوّد (502)');
    const relay = sb._inserts.filter((i) => i.table === 'ai_session_messages')[1];
    assert.equal(relay.row.content, '[تفويض Hub — فشل Hermes]: خطأ من المزوّد (502)');
    assert.equal(events[4].visible, 'وصلني فشل Hermes — سأبلغ محمود بصراحة.');
});

test('(6) حد الجولات: التوجيه الثالث يُقرأ ويُتجاهل مع ملاحظة صادقة', async () => {
    const sb = seedSessionSb();
    const rt = makeHubRuntime();
    const events = [];
    const sleep = makeScriptedSleep({
        1: () => { sb._db.messages.push(assistantMsg('r1-cap', 'أولاً:\n```delegate-hermes\nنفّذ أ\n```')); },
        2: () => { sb._db.messages.push(assistantMsg('r2-cap', 'ثانيًا:\n```delegate-hermes\nنفّذ ب\n```')); },
        3: () => { sb._db.messages.push(assistantMsg('r3-cap', 'ثالثًا:\n```delegate-hermes\nنفّذ ج\n```')); },
    });
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, sleep, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'done');
    assert.equal(r.capped, true);
    assert.equal(rt.calls.filter((c) => c.action === 'execute').length, 2);
    assert.ok(!rt.calls.some((c) => c.action === 'execute' && c.prompt === 'نفّذ ج'));
    const note = events.find((e) => e.kind === 'system-note');
    assert.ok(note);
    assert.match(note.text, /جولتان/);
    assert.deepEqual(events.map((e) => e.kind),
        ['mimo-waiting', 'mimo-reply', 'delegated', 'hermes-reply', 'mimo-followup', 'delegated', 'hermes-reply', 'mimo-followup', 'system-note', 'done']);
});

test('(6) إعادة استطلاع لنفس الرد لا تعيد التنفيذ أبدًا', async () => {
    // إدراجات الرسائل لا تظهر في القراءة (محاكاة تأخر ظهور الترحيل):
    // استطلاع المتابعة يجد الرد القديم نفسه فيُنهي كمكرر.
    const sbNoAppend = makeFakeSb({
        sessions: [{ id: 'sess-1', owner_id: 'owner-a', model_id: 'muse-hub', status: 'active', last_active_at: '2026-12-03T09:00:00.000Z' }],
        messages: [],
        appendInserts: false,
    });
    const rt = makeHubRuntime();
    const events = [];
    const sleep = makeScriptedSleep({
        1: () => { sbNoAppend._db.messages.push(assistantMsg('r1-dup', DIRECTIVE_1)); },
    });
    const r = await fns.runMimoLoop(loopArgs({ sb: sbNoAppend, callRuntime: rt, sleep, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'done');
    assert.equal(r.duplicate, true);
    assert.equal(rt.calls.filter((c) => c.action === 'execute').length, 1);
    assert.equal(events.filter((e) => e.kind === 'delegated').length, 1);
    assert.deepEqual(events.map((e) => e.kind), ['mimo-waiting', 'mimo-reply', 'delegated', 'hermes-reply', 'done']);
});

test('(6) مهلة الاستطلاع: صادقة، بلا رد مزيّف، بلا تنفيذ', async () => {
    const sb = seedSessionSb();
    const rt = makeHubRuntime();
    const events = [];
    const sleep = makeScriptedSleep({});
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, sleep, pollIntervalMs: 5, pollMaxWaitMs: 10, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'timeout');
    assert.deepEqual(events.map((e) => e.kind), ['mimo-waiting', 'timeout']);
    assert.equal(sleep.calls.length, 1);
    assert.equal(rt.calls.filter((c) => c.action === 'execute').length, 0);
    assert.equal(rt.calls.filter((c) => c.action === 'update_task_status').length, 0);
});

test('(6) فشل جلسة التعاون: التفويض يُنفَّذ بلا أظرف، مع ملاحظة صادقة', async () => {
    const sb = seedSessionSb();
    const rt = fakeRuntime({
        create_session: () => ({ data: null, error: 'تعذّر إنشاء الجلسة' }),
        create_task: (() => { let n = 0; return () => ({ data: { task: { id: `task-${++n}` } }, error: null }); })(),
        update_task_status: (body) => ({ data: { task: { id: body.task_id, status: body.to } }, error: null }),
        send_message: () => { throw new Error('must not be called — بلا جلسة تعاون'); },
        execute: (body) => ({ data: { reply: 'نفّذت المطلوب.', task_id: body.task_id, status: 'completed' }, error: null }),
    });
    const events = [];
    const sleep = makeScriptedSleep({
        1: () => { sb._db.messages.push(assistantMsg('r1-nocollab', DIRECTIVE_1)); },
        2: () => { sb._db.messages.push(assistantMsg('r2-nocollab', 'تم.')); },
    });
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, sleep, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'done');
    assert.equal(rt.calls.filter((c) => c.action === 'execute').length, 1);
    assert.equal(rt.calls.filter((c) => c.action === 'send_message').length, 0);
    const note = events.find((e) => e.kind === 'system-note');
    assert.ok(note);
    assert.match(note.text, /دون ظرف/);
    assert.equal(rt.calls.find((c) => c.action === 'create_task').session_id, undefined);
});

test('(6) بلا مالك: خطأ صادق، بلا أي نداء', async () => {
    const sb = seedSessionSb();
    const rt = makeHubRuntime();
    const events = [];
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, getOwnerId: async () => null, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'error');
    assert.match(r.message, /هوية المالك/);
    assert.equal(rt.calls.length, 0);
    assert.equal(sb._inserts.length, 0);
    assert.deepEqual(events.map((e) => e.kind), ['error']);
});

test('(6) فشل إدراج رسالة المستخدم: خطأ صادق، بلا استطلاع', async () => {
    const sb = makeFakeSb({
        sessions: [{ id: 'sess-1', owner_id: 'owner-a', model_id: 'muse-hub', status: 'active', last_active_at: '2026-12-03T09:00:00.000Z' }],
        messages: [],
        failInsert: { table: 'ai_session_messages', error: new Error('RLS: مرفوض') },
    });
    const rt = makeHubRuntime();
    const events = [];
    const r = await fns.runMimoLoop(loopArgs({ sb, callRuntime: rt, sleep: async () => { throw new Error('must not sleep'); }, onProgress: (ev) => events.push(ev) }));
    assert.equal(r.kind, 'error');
    assert.match(r.message, /تعذّر إرسال رسالتك إلى ميمو/);
    assert.deepEqual(events.map((e) => e.kind), ['mimo-waiting', 'error']);
});

/* ═══════════ (7) runChatSend فرع mimo ═══════════ */

test('(7) runChatSend: ميمو مجهول — تحديث واحد ثم الحلقة الحية', async () => {
    const sb = seedSessionSb();
    const rt = makeHubRuntime();
    const events = [];
    let refreshCalls = 0;
    let availCalls = 0;
    const getAvailability = () => {
        availCalls++;
        return availCalls === 1 ? { live: false, reason: 'mimo-unknown' } : { live: true, reason: 'live' };
    };
    const sleep = makeScriptedSleep({
        1: () => { sb._db.messages.push(assistantMsg('r1-rc', 'حالة المشروع مستقرة.')); },
    });
    const r = await fns.runChatSend({
        text: 'ما حالة المشروع؟', targetKey: 'mimo', nonce: 'n7',
        callRuntime: rt, getAvailability,
        refreshMimo: async () => { refreshCalls++; },
        refreshHermes: async () => { throw new Error('must not be called'); },
        onMimoProgress: (ev) => events.push(ev),
        sb, getOwnerId: async () => 'owner-a', sleep,
    });
    assert.equal(refreshCalls, 1);
    assert.equal(r.kind, 'done');
    assert.deepEqual(events.map((e) => e.kind), ['mimo-waiting', 'mimo-reply', 'done']);
});

test('(7) runChatSend: ميمو غير متاح — local، صفر نداءات خادم', async () => {
    const rt = fakeRuntime({
        create_task: () => { throw new Error('must not be called'); },
        execute: () => { throw new Error('must not be called'); },
    });
    const r = await fns.runChatSend({
        text: 'x', targetKey: 'mimo', nonce: 'n8',
        callRuntime: rt, getAvailability: () => ({ live: false, reason: 'mimo-unavailable' }),
        refreshMimo: async () => { throw new Error('must not be called'); },
        refreshHermes: async () => { throw new Error('must not be called'); },
    });
    assert.equal(r.kind, 'local');
    assert.equal(r.reason, 'mimo-unavailable');
    assert.equal(rt.calls.length, 0);
});

test('(7) runChatSend: بلا حلقة retry في فرع ميمو', () => {
    const src = extractFunction(pageJs(), 'runChatSend');
    assert.doesNotMatch(src, /\bretry\b/i);
    assert.doesNotMatch(src, /\bwhile\s*\(/);
    assert.doesNotMatch(src, /\bfor\s*\(/);
});

/* ═══════════ (8) mimo_status في الـ runtime ═══════════ */

function makeMimoDb(rows) {
    return {
        from(table) {
            const q = {
                _filters: [],
                select() { return this; },
                eq(c, v) { this._filters.push([c, v]); return this; },
                async maybeSingle() {
                    const found = (table === 'muse_account_activations' ? rows : [])
                        .find((r) => this._filters.every(([c, v]) => r[c] === v));
                    return { data: found || null, error: null };
                },
            };
            return q;
        },
    };
}
function makeMimoDeps(db, caller) {
    return { adminClient: db, caller, nowMs: () => Date.parse('2026-12-03T10:00:00.000Z'), random: () => 0.5, newId: () => 'id-x' };
}

test('(8) mimo_status: مفعّل → متاح؛ غير مفعّل/بلا صف → غير متاح', async () => {
    assert.ok(HUB_RUNTIME_ACTIONS.includes('mimo_status'), 'mimo_status معلن');
    assert.equal(HUB_RUNTIME_ACTIONS.length, 39);
    const db = makeMimoDb([{ owner_id: 'owner-a', email: 'mahmoud@mad3oom.com', active: true }]);
    const r = await handleHubRuntime(makeMimoDeps(db, { userId: 'owner-a', isAdmin: false }), { action: 'mimo_status' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { available: true, activated: true });
    const dbInactive = makeMimoDb([{ owner_id: 'owner-a', email: 'mahmoud@mad3oom.com', active: false }]);
    const r2 = await handleHubRuntime(makeMimoDeps(dbInactive, { userId: 'owner-a', isAdmin: false }), { action: 'mimo_status' });
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.json, { available: false, activated: false });
    const dbEmpty = makeMimoDb([]);
    const r3 = await handleHubRuntime(makeMimoDeps(dbEmpty, { userId: 'owner-a', isAdmin: false }), { action: 'mimo_status' });
    assert.equal(r3.status, 200);
    assert.deepEqual(r3.json, { available: false, activated: false });
    // عزل: صف مالك آخر لا يُفعّل المتصل.
    const dbOther = makeMimoDb([{ owner_id: 'owner-b', email: 'other@example.com', active: true }]);
    const r4 = await handleHubRuntime(makeMimoDeps(dbOther, { userId: 'owner-a', isAdmin: false }), { action: 'mimo_status' });
    assert.deepEqual(r4.json, { available: false, activated: false });
});

test('(8) mimo_status: بلا JWT → 401', async () => {
    const db = makeMimoDb([{ owner_id: 'owner-a', email: 'mahmoud@mad3oom.com', active: true }]);
    const r = await handleHubRuntime(makeMimoDeps(db, null), { action: 'mimo_status' });
    assert.equal(r.status, 401);
    assert.match(r.json.error, /Unauthorized/);
});

/* ═══════════ (9) فحوص سلكية ثابتة ═══════════ */

test('(9) بطاقة mimo: الاسم والمزوّد وسطر التمييز عن Meta Muse', () => {
    const src = pageJs();
    // بطاقة ميمو تأتي من mapRealAgent على صف ai_agents (slug muse-assistant)
    // — لا مصفوفة AGENTS ثابتة.
    assert.match(src, /const id = slug === 'muse-assistant' \? 'mimo' : slug;/);
    assert.match(src, /const name = id === 'mimo' \? 'ميمو — المساعد الداخلي'/);
    assert.ok(src.includes("provider: 'داخلي (الجسر)'"), 'مزوّد البطاقة');
    assert.ok(src.includes('لا موديلات Meta'), 'سطر التمييز عن Meta Muse');
    // التنفيذ الحقيقي: الصف الخام ← mimo غير متصل افتراضيًا.
    const defsStart = src.indexOf('const REAL_AGENT_DEFAULTS = {');
    const defsEnd = src.indexOf('\n};', defsStart) + 3;
    const map = new Function(`${src.slice(defsStart, defsEnd)}\n${extractFunction(src, 'mapRealAgent')}\nreturn mapRealAgent;`)();
    const mapped = map({ id: 'r1', slug: 'muse-assistant', name: 'Muse Assistant', type: 'muse', status: 'stopped', enabled: true, endpoint: null });
    assert.equal(mapped.id, 'mimo');
    assert.equal(mapped.slug, 'muse-assistant');
    assert.equal(mapped.name, 'ميمو — المساعد الداخلي');
    assert.equal(mapped.status, 'not-connected');
    assert.equal(mapped.statusLabel, 'غير متصل');
    const html = pageHtml();
    assert.match(html, /<option value="mimo">ميمو — المساعد الداخلي<\/option>/);
    assert.match(html, /ميمو — المساعد الداخلي — يرد عبر الجسر خلال دقيقة أو دقيقتين عادةً/);
});

test('(9) sendComposer: فرع ميمو — نص الانتظار الصادق + onMimoProgress + handleMimoEvent', () => {
    const src = pageJs();
    const sendSrc = extractFunction(src, 'sendComposer');
    assert.match(sendSrc, /بانتظار رد ميمو — الجسر يرد خلال دقيقة أو دقيقتين عادةً/);
    // onMimoProgress يمرر recordReply ليسجَّل رد ميمو في الخيط المشترك.
    assert.match(sendSrc, /onMimoProgress: isMimo \? \(ev\) => handleMimoEvent\(ev, \{ waiting, recordReply: recordReplyFor\(\) \}\) : undefined/);
    assert.match(sendSrc, /chatTargetAvailability\(target, \{ hermesStatus, drafts, mimoStatus, integrations: serverIntegrations \}\)/);
    assert.match(sendSrc, /availability\.reason !== 'mimo-unknown'/);
    // فروع نتيجة ميمو تعيش الآن في finishChatTarget (المستدعاة من المؤلّف والمروحة).
    const finishSrc = extractFunction(src, 'finishChatTarget');
    assert.match(finishSrc, /result\.kind === 'timeout'/);
    assert.match(finishSrc, /لم يصل رد ميمو بعد — الرسالة محفوظة في الجلسة وسيظهر الرد عند إعادة فتح الصفحة/);
    assert.match(sendSrc, /finishChatTarget\(/);
    const runSrc = extractFunction(src, 'runChatSend');
    assert.match(runSrc, /targetKey === 'mimo'/);
    assert.match(runSrc, /runMimoLoop\(\{/);
    assert.match(runSrc, /mimo-unknown/);
    assert.match(src, /loadMimoStatus\(\)\.then/);
    assert.match(src, /loadMimoHistory\(\);/);
    assert.match(src, /handleMimoEvent\(ev, ctx/);
});

test('(9) ثوابت الوحدة تطابق مرآة الاختبار: حد الجولات 2 + مفتاحا الجلسة', () => {
    const src = pageJs();
    assert.match(src, /const MAX_MIMO_DELEGATION_ROUNDS = 2;/);
    assert.match(src, /const MIMO_SESSION_KEY = 'mad3oom-agent-hub-mimo-session-v1';/);
    assert.match(src, /const MIMO_COLLAB_KEY = 'mad3oom-agent-hub-mimo-collab-session-v1';/);
    assert.match(src, /model_id: 'muse-hub'/);
    assert.match(src, /title: 'Agent Hub — ميمو'/);
    assert.match(src, /title: 'Agent Hub — ميمو↔Hermes'/);
    assert.match(src, /mimo_status/);
    assert.match(src, /loadMimoHistory/);
    // لا execute لميمو إطلاقًا: ميمو ليس مزوّدًا.
    assert.doesNotMatch(src, /mimo.*execute|execute.*mimo/i);
});

test('(9) تسميات الاتجاه في MSG_TYPE_LABEL', () => {
    const src = pageJs();
    assert.match(src, /delegation: 'ميمو → Hermes \(تفويض\)'/);
    assert.match(src, /'delegation-result': 'Hermes → ميمو \(نتيجة\)'/);
    assert.match(src, /'delegation-error': 'Hermes → ميمو \(فشل\)'/);
    assert.match(src, /followup: 'ميمو \(متابعة\)'/);
});
