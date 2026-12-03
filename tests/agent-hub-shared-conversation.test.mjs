/**
 * agent-hub-shared-conversation.test.mjs — المحادثة المشتركة: خيط واحد يراه الجميع.
 *
 * النمط: نفس نمط agent-hub-chat-live.test.mjs — الدوال الحقيقية المستخرَجة
 * من agent-hub.js نفسه (استخراج نصي + new Function؛ أي تغيير في التوقيع
 * يُفشل الاستخراج بصوت عالٍ بدل اختبار نسخة قديمة بصمت).
 *
 * 1) sharedFanOutTargets: الكل متاح / بعضهم متعذّر / الكل غير معروف.
 * 2) sharedServerKey + مغلفات المالك والرد (مفاتيح الخادم + correlation).
 * 3) sharedUnavailableNote: تسمّي كل وكيل وسببه — بلا ادعاء كاذب.
 * 4) buildThreadContextPrompt: سياق آخر 10 رسائل ذات محتوى + الرسالة الجديدة.
 * 5) mapSessionEnvelopeToMessage: مغلف list_messages ← رسالة خط زمني.
 * 6) sessionIntelCounts: عدّادات الجلسة مقتصرة عليها.
 * 7) runChatSend مع sessionId + thread: المهمة مربوطة بالجلسة، والموجه
 *    يحمل السياق؛ وبلا جلسة/سياق يبقى السلوك القديم حرفيًا.
 * 8) recordSharedOwnerMessage / recordSharedReply: تسجيل best-effort.
 * 9) runSharedFanOut: متسلسل بالترتيب، وفشل هدف لا يوقف الباقين.
 * 10) فحوص سلكية: الرسالة الجاهزة القديمة (1032) زالت؛ والمؤلّف يستدعي
 *     ensureWorkspaceSession + المروحة + التسجيل؛ والإجراء الوحيد الجديد
 *     منذ v7 هو rename_agent (إعادة تسمية — فرع UX).
 *
 * بلا أي نداء حي وبلا مفتاح حقيقي: كل الأسرار هنا وهمية، وfetch وهمي.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pageJs = () => read('assets/js/owner/pages/agent-hub.js');
const pageHtml = () => read('owner/agent-hub.html');
const runtimeJs = () => read('supabase/functions/hub-agent-runtime/handlers.js');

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
// مرآة ثوابت/حالة الوحدة — القيم مثبَّتة سلكيًا ضد المصدر في (10).
const PRELUDE = `
const AGENT_NAME = { human: 'أنت (المالك)', 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي', 'muse-assistant': 'ميمو — المساعد الداخلي', chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' };
const SHARED_FANOUT_KEYS = ['hermes-agent', 'mimo', 'chatgpt', 'muse', 'claude'];
const SHARED_UNAVAILABLE_REASON_LABEL = { 'hermes-unknown': 'تعذّر التحقق من توفره', 'hermes-unregistered': 'غير مسجّل في سجل الوكلاء', 'hermes-no-key': 'بلا مفتاح محفوظ', 'hermes-down': 'متعذّر الوصول إليه الآن', 'mimo-unknown': 'تعذّر التحقق من التفعيل', 'mimo-unavailable': 'حساب المالك غير مفعّل لخدمة ميمو', 'provider-not-configured': 'غير مُكوَّن بعد', 'local-orchestrator': 'المنسّق لا ينفّذ عبر مزوّد', 'local-unknown-target': 'هدف غير معروف' };
`;
function evalFns(src, names) {
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    return new Function(`${PRELUDE}${body}\nreturn { ${names.join(', ')} };`)();
}

const FNS = [
    'chatAgentIntegrationId', 'hermesCardStatus', 'chatTargetAvailability',
    'integrationIsLive', 'mimoAvailability',
    'buildChatTaskBody', 'buildRuntimeBody', 'runtimeErrorNote',
    'describeProviderError', 'looksRawProviderError',
    'chatResultFromExecute', 'buildThreadContextPrompt', 'runChatSend',
    'sharedServerKey', 'sharedFanOutTargets', 'sharedUnavailableNote',
    'buildSharedOwnerEnvelope', 'buildSharedReplyEnvelope',
    'mapSessionEnvelopeToMessage', 'sessionIntelCounts', 'workspaceSessionTitle',
    'runSharedFanOut', 'recordSharedOwnerMessage', 'recordSharedReply',
];
const fns = evalFns(pageJs(), FNS);

/* ── runtime وهمي يسجل النداءات بالترتيب ── */
function fakeRuntime(handlers) {
    const calls = [];
    const fn = async (body) => {
        calls.push(body);
        const h = handlers[body.action];
        if (!h) throw new Error('unexpected action ' + body.action);
        return typeof h === 'function' ? h(body) : h;
    };
    fn.calls = calls;
    return fn;
}
const LIVE_STATE = {
    hermesStatus: { available: true, agent: { has_key: true }, health: { ok: true } },
    drafts: {},
    mimoStatus: { available: true },
    integrations: [
        { provider: 'openai', is_active: true },
        { provider: 'muse', is_active: true },
        { provider: 'anthropic', is_active: true },
    ],
};
const liveAvailability = (t) => fns.chatTargetAvailability(t, LIVE_STATE);

/* ═══════════ (1) sharedFanOutTargets ═══════════ */

test('(1) المروحة: الكل متاح → live الخمسة وunavailable فارغة', () => {
    const { live, unavailable } = fns.sharedFanOutTargets(LIVE_STATE);
    assert.deepEqual(live, ['hermes-agent', 'mimo', 'chatgpt', 'muse', 'claude']);
    assert.deepEqual(unavailable, []);
});

test('(1) المروحة: Hermes متعذّر + ميمو غير مفعّل + بلا مزودين → live فارغة وأسباب مسماة', () => {
    const { live, unavailable } = fns.sharedFanOutTargets({
        hermesStatus: { available: true, agent: { has_key: true }, health: { ok: false } },
        drafts: {},
        mimoStatus: { available: false },
        integrations: [],
    });
    assert.deepEqual(live, []);
    assert.deepEqual(unavailable, [
        { key: 'hermes-agent', reason: 'hermes-down' },
        { key: 'mimo', reason: 'mimo-unavailable' },
        { key: 'chatgpt', reason: 'provider-not-configured' },
        { key: 'muse', reason: 'provider-not-configured' },
        { key: 'claude', reason: 'provider-not-configured' },
    ]);
});

test('(1) المروحة: حالات غير معروفة تُسمَّى لا تُفترَض', () => {
    const { live, unavailable } = fns.sharedFanOutTargets({ hermesStatus: null, drafts: {}, mimoStatus: null, integrations: [] });
    assert.deepEqual(live, []);
    assert.equal(unavailable.find((u) => u.key === 'hermes-agent').reason, 'hermes-unknown');
    assert.equal(unavailable.find((u) => u.key === 'mimo').reason, 'mimo-unknown');
});

test('(1) المروحة: مؤشر مسودة محفوظ يُحيي المزوّد بلا قائمة تكاملات', () => {
    const { live } = fns.sharedFanOutTargets({
        hermesStatus: { available: false },
        drafts: { openai: { server: { integration_id: 'int-1' } } },
        mimoStatus: { available: false },
        integrations: [],
    });
    assert.deepEqual(live, ['chatgpt']);
});

/* ═══════════ (2) مفاتيح الخادم والمغلفات ═══════════ */

test('(2) sharedServerKey: mimo ← muse-assistant، والباقي كما هو', () => {
    assert.equal(fns.sharedServerKey('mimo'), 'muse-assistant');
    assert.equal(fns.sharedServerKey('hermes-agent'), 'hermes-agent');
    assert.equal(fns.sharedServerKey('chatgpt'), 'chatgpt');
});

test('(2) مغلف المالك: المرسل المنسّق، والمستلم بمفتاح الخادم، وcorrelation مميز', () => {
    const env = fns.buildSharedOwnerEnvelope({ sessionId: 's1', recipientKey: 'mimo', text: 'مرحبًا', nonce: 'n1' });
    assert.equal(env.session_id, 's1');
    assert.equal(env.sender_agent_key, 'orchestrator');
    assert.equal(env.recipient_agent_key, 'muse-assistant');
    assert.equal(env.message_type, 'agent.message');
    assert.equal(env.payload.text, 'مرحبًا');
    assert.equal(env.correlation_id, 'chat:n1:muse-assistant');
    const h = fns.buildSharedOwnerEnvelope({ sessionId: 's1', recipientKey: 'hermes-agent', text: 'x', nonce: 'n1' });
    assert.equal(h.correlation_id, 'chat:n1:hermes-agent');
});

test('(2) مغلف الرد: المرسل الوكيل، والمستلم المنسّق، ونوع agent.result', () => {
    const env = fns.buildSharedReplyEnvelope({ sessionId: 's1', senderKey: 'mimo', taskId: 't9', text: 'رد ميمو', nonce: 'n2' });
    assert.equal(env.sender_agent_key, 'muse-assistant');
    assert.equal(env.recipient_agent_key, 'orchestrator');
    assert.equal(env.message_type, 'agent.result');
    assert.equal(env.task_id, 't9');
    assert.equal(env.payload.text, 'رد ميمو');
    assert.equal(env.correlation_id, 'chat:n2:result');
});

/* ═══════════ (3) ملاحظة عدم التوفر ═══════════ */

test('(3) ملاحظة عدم التوفر تسمّي كل وكيل وسببه — بلا «لا يوجد وكيل» مبهمة', () => {
    const note = fns.sharedUnavailableNote([
        { key: 'hermes-agent', reason: 'hermes-no-key' },
        { key: 'mimo', reason: 'mimo-unavailable' },
        { key: 'chatgpt', reason: 'provider-not-configured' },
    ]);
    assert.match(note, /Hermes Agent: بلا مفتاح محفوظ/);
    assert.match(note, /ميمو — المساعد الداخلي: حساب المالك غير مفعّل لخدمة ميمو/);
    assert.match(note, /ChatGPT: غير مُكوَّن بعد/);
    assert.match(note, /لم تُرسَل الرسالة إلى أي وكيل/);
    assert.doesNotMatch(note, /محفوظة محلياً فقط/);
});

test('(3) ملاحظة عدم التوفر بلا قائمة: «لم يُفحَص أي وكيل»', () => {
    assert.match(fns.sharedUnavailableNote([]), /لم يُفحَص أي وكيل/);
});

/* ═══════════ (4) سياق الخيط في الموجه ═══════════ */

test('(4) سياق الخيط: خيط فارغ يعيد النص كما هو', () => {
    assert.equal(fns.buildThreadContextPrompt({ text: 'سؤال', thread: [] }), 'سؤال');
    assert.equal(fns.buildThreadContextPrompt({ text: 'سؤال' }), 'سؤال');
});

test('(4) سياق الخيط: آخر الرسائل موسومة بالمتكلم + الرسالة الجديدة', () => {
    const out = fns.buildThreadContextPrompt({
        text: 'سؤال ثانٍ',
        thread: [
            { from: 'human', type: 'normal', text: 'سؤال أول' },
            { from: 'hermes-agent', type: 'normal', text: 'إجابة أولى' },
            { from: 'mimo', type: 'normal', text: 'متابعة ميمو' },
            { from: 'orchestrator', type: 'system', text: 'جارٍ…' },
        ],
    });
    assert.match(out, /أنت \(المالك\): سؤال أول/);
    assert.match(out, /Hermes Agent: إجابة أولى/);
    assert.match(out, /ميمو — المساعد الداخلي: متابعة ميمو/);
    assert.doesNotMatch(out, /جارٍ…/);
    assert.match(out, /الرسالة الجديدة من المالك:\nسؤال ثانٍ/);
});

test('(4) سياق الخيط: حد 10 رسائل، والرسالة الطويلة تُقصّ عند 500', () => {
    const thread = Array.from({ length: 12 }, (_, i) => ({ from: 'human', type: 'normal', text: `رسالة ${i}` }));
    const out = fns.buildThreadContextPrompt({ text: 'جديد', thread });
    assert.doesNotMatch(out, /رسالة 0\n/);
    assert.doesNotMatch(out, /رسالة 1\n/);
    assert.match(out, /رسالة 2/);
    assert.match(out, /رسالة 11/);
    const long = fns.buildThreadContextPrompt({ text: 'x', thread: [{ from: 'human', type: 'normal', text: 'أ'.repeat(600) }] });
    assert.equal(long.split('\n').find((l) => l.startsWith('أنت (المالك):')).length, 'أنت (المالك): '.length + 500);
});

/* ═══════════ (5) ترجمة المغلفات ═══════════ */

test('(5) ترجمة المغلف: المنسّق ← مالك، وmuse-assistant ← ميمو، والتفويض نوعه delegation', () => {
    const m = fns.mapSessionEnvelopeToMessage({
        sender_agent_key: 'orchestrator', recipient_agent_key: 'hermes-agent',
        message_type: 'agent.message', task_id: 't1',
        payload: { text: 'نفّذ التقرير' }, created_at: '2026-12-03T14:58:00.000Z',
    });
    assert.deepEqual(m, { from: 'human', type: 'normal', text: 'نفّذ التقرير', taskId: 't1', at: '2026-12-03 14:58' });
    const d = fns.mapSessionEnvelopeToMessage({
        sender_agent_key: 'muse-assistant', recipient_agent_key: 'hermes-agent',
        message_type: 'agent.delegation', task_id: 't2', payload: { text: 'نفّذ' }, created_at: '2026-12-03T15:00:00.000Z',
    });
    assert.equal(d.from, 'mimo');
    assert.equal(d.type, 'delegation');
    const r = fns.mapSessionEnvelopeToMessage({
        sender_agent_key: 'hermes-agent', recipient_agent_key: 'orchestrator',
        message_type: 'agent.result', task_id: 't2', payload: { text: 'تم' }, created_at: '2026-12-03T15:01:00.000Z',
    });
    assert.equal(r.from, 'hermes-agent');
    assert.equal(r.type, 'normal');
    assert.equal(fns.mapSessionEnvelopeToMessage(null), null);
});

/* ═══════════ (6) عدّادات الجلسة ═══════════ */

test('(6) عدّادات الجلسة مقتصرة عليها: مهام منتهية وموافقات خارجها لا تُحسب', () => {
    const counts = fns.sessionIntelCounts({
        sessionId: 's1',
        tasks: [
            { id: 't1', session_id: 's1', status: 'running' },
            { id: 't2', session_id: 's1', status: 'completed' },
            { id: 't3', session_id: 's2', status: 'running' },
            { id: 't4', session_id: 's1', status: 'failed' },
        ],
        approvals: [
            { id: 'a1', task_id: 't1', status: 'pending' },
            { id: 'a2', task_id: 't3', status: 'pending' },
            { id: 'a3', task_id: 't1', status: 'approved' },
            { id: 'a4', status: 'pending' },
        ],
    });
    assert.deepEqual(counts, { activeTasks: 1, pendingApprovals: 1 });
    assert.deepEqual(fns.sessionIntelCounts({ tasks: [], approvals: [] }), { activeTasks: 0, pendingApprovals: 0 });
});

/* ═══════════ (7) عنوان الجلسة ═══════════ */

test('(7) عنوان الجلسة: أول رسالة حتى 120 حرفًا، والفارغ افتراضي', () => {
    assert.equal(fns.workspaceSessionTitle('  مرحبًا  '), 'مرحبًا');
    assert.equal(fns.workspaceSessionTitle('أ'.repeat(200)).length, 120);
    assert.equal(fns.workspaceSessionTitle(''), 'محادثة مساحة التعاون');
});

/* ═══════════ (8) runChatSend مع الجلسة والسياق ═══════════ */

test('(8) runChatSend: المهمة مربوطة بالجلسة، والموجه يحمل سياق الخيط', async () => {
    const rt = fakeRuntime({
        create_task: () => ({ data: { task: { id: 'task-1' } }, error: null }),
        execute: (b) => ({ data: { reply: 'رد Hermes', usage: { total_tokens: 5 }, latency_ms: 12 }, error: null }),
    });
    const r = await fns.runChatSend({
        text: 'سؤال ثانٍ', targetKey: 'hermes-agent', nonce: 'n9',
        callRuntime: rt, getAvailability: liveAvailability,
        sessionId: 'sess-1',
        thread: [
            { from: 'human', type: 'normal', text: 'سؤال أول' },
            { from: 'hermes-agent', type: 'normal', text: 'إجابة أولى' },
        ],
    });
    assert.equal(r.kind, 'reply');
    assert.equal(r.taskId, 'task-1');
    const created = rt.calls.find((c) => c.action === 'create_task');
    assert.equal(created.session_id, 'sess-1');
    assert.equal(created.title, 'سؤال ثانٍ');
    const exec = rt.calls.find((c) => c.action === 'execute');
    assert.match(exec.prompt, /أنت \(المالك\): سؤال أول/);
    assert.match(exec.prompt, /Hermes Agent: إجابة أولى/);
    assert.match(exec.prompt, /الرسالة الجديدة من المالك:\nسؤال ثانٍ/);
});

test('(8) runChatSend بلا جلسة/سياق: السلوك القديم حرفيًا (بلا session_id، والموجه نص خام)', async () => {
    const rt = fakeRuntime({
        create_task: () => ({ data: { task: { id: 'task-1' } }, error: null }),
        execute: (b) => ({ data: { reply: 'رد', usage: null, latency_ms: 1 }, error: null }),
    });
    const r = await fns.runChatSend({
        text: 'سؤال', targetKey: 'hermes-agent', nonce: 'n8',
        callRuntime: rt, getAvailability: liveAvailability,
    });
    assert.equal(r.kind, 'reply');
    const created = rt.calls.find((c) => c.action === 'create_task');
    assert.equal('session_id' in created, false);
    const exec = rt.calls.find((c) => c.action === 'execute');
    assert.equal(exec.prompt, 'سؤال');
    assert.deepEqual(fns.buildChatTaskBody({ text: 'س', targetKey: 'hermes-agent', nonce: 'n' }), {
        title: 'س', description: 'س',
        agents: [{ agent_key: 'hermes-agent', role: 'assignee' }],
        strategy: 'direct', priority: 'medium', idempotency_key: 'chat:n',
    });
});

/* ═══════════ (9) التسجيل best-effort والمروحة ═══════════ */

test('(9) recordSharedOwnerMessage: مغلف لكل مستلم، والفاشل يُجمَع ولا يرمي', async () => {
    const rt = fakeRuntime({
        send_message: (b) => b.recipient_agent_key === 'hermes-agent'
            ? { data: { message: { message_id: 'm1' } }, error: null }
            : { data: null, error: 'تعذّر التسجيل' },
    });
    const out = await fns.recordSharedOwnerMessage({
        sessionId: 's1', recipientKeys: ['hermes-agent', 'mimo'], text: 'نفّذوا', nonce: 'n3', callRuntime: rt,
    });
    assert.deepEqual(out, { recorded: ['hermes-agent'], failed: ['mimo'] });
    assert.equal(rt.calls.length, 2);
    assert.equal(rt.calls[1].recipient_agent_key, 'muse-assistant');
    assert.equal(rt.calls[1].correlation_id, 'chat:n3:muse-assistant');
});

test('(9) recordSharedReply: نجاح true، وفشل false، ونص فارغ بلا نداء', async () => {
    const rt = fakeRuntime({ send_message: () => ({ data: { message: {} }, error: null }) });
    assert.equal(await fns.recordSharedReply({ sessionId: 's1', senderKey: 'hermes-agent', taskId: 't1', text: 'تم', nonce: 'n4', callRuntime: rt }), true);
    assert.equal(rt.calls[0].correlation_id, 'chat:n4:result');
    const bad = fakeRuntime({ send_message: () => { throw new Error('سقط'); } });
    assert.equal(await fns.recordSharedReply({ sessionId: 's1', senderKey: 'hermes-agent', taskId: 't1', text: 'تم', nonce: 'n4', callRuntime: bad }), false);
    const rt2 = fakeRuntime({ send_message: () => ({ data: {}, error: null }) });
    assert.equal(await fns.recordSharedReply({ sessionId: 's1', senderKey: 'hermes-agent', taskId: 't1', text: '   ', nonce: 'n4', callRuntime: rt2 }), false);
    assert.equal(rt2.calls.length, 0);
});

test('(9) runSharedFanOut: متسلسل بالترتيب، وفشل هدف لا يوقف الباقين', async () => {
    const order = [];
    const results = await fns.runSharedFanOut({
        targets: ['hermes-agent', 'mimo', 'chatgpt'],
        sendOne: async (key) => {
            order.push(key);
            if (key === 'mimo') throw new Error('سقط الجسر');
            return { kind: 'reply', reply: `رد ${key}` };
        },
        onResult: async (key, result) => { order.push(`done:${key}:${result.kind}`); },
    });
    assert.deepEqual(order, ['hermes-agent', 'done:hermes-agent:reply', 'mimo', 'done:mimo:error', 'chatgpt', 'done:chatgpt:reply']);
    assert.equal(results[1].result.kind, 'error');
    assert.match(results[1].result.message, /سقط الجسر/);
    assert.equal(results[2].result.reply, 'رد chatgpt');
});

/* ═══════════ (10) فحوص سلكية ═══════════ */

test('(10) الرسالة الجاهزة القديمة (1032) زالت؛ والمؤلّف يستدعي الجلسة والمروحة والتسجيل', () => {
    const src = pageJs();
    assert.doesNotMatch(src, /استلم المنسّق رسالتك\. لا يوجد وكيل متصل فعلياً للرد/);
    const composer = src.slice(src.indexOf('async function sendComposer'), src.indexOf('/* ───────────────────────── المهام'));
    assert.match(composer, /ensureWorkspaceSession\(\{ text \}\)/);
    assert.match(composer, /sharedFanOutTargets\(/);
    assert.match(composer, /runSharedFanOut\(/);
    assert.match(composer, /recordSharedOwnerMessage\(/);
    assert.match(composer, /المنسّق لا ينفّذ عبر مزوّد/);
    assert.match(composer, /sharedUnavailableNote\(/);
    // زر «رد على» ما زال يوجّه المؤلّف لكاتب الرسالة داخل الخيط نفسه.
    assert.match(composer, /replyTo/);
    // مرآة PRELUDE مطابقة للمصدر.
    assert.match(src, /const SHARED_FANOUT_KEYS = \['hermes-agent', 'mimo', 'chatgpt', 'muse', 'claude'\];/);
    assert.match(src, /'hermes-no-key': 'بلا مفتاح محفوظ'/);
    // لوحة «ذكاء الجلسة» لها معرّفات ثابتة.
    assert.match(pageHtml(), /id="sessionGoal"/);
    assert.match(pageHtml(), /id="sessionPhase"/);
    assert.match(pageHtml(), /id="sessionContext"/);
});

test('(10) إجراء runtime الوحيد الجديد منذ v7 هو rename_agent: الجلسة والرسائل والقوائم موجودة حيًا (v7)', () => {
    const handlers = runtimeJs();
    for (const a of ['create_session', 'send_message', 'list_messages', 'create_task', 'execute', 'update_task_status', 'rename_agent']) {
        assert.match(handlers, new RegExp(`case "${a}":`), `الإجراء ${a} مفقود`);
    }
    assert.doesNotMatch(pageJs(), /list_sessions/);
});
