/**
 * agent-hub-chat-live.test.mjs — ربط مؤلّف مساحة التعاون بالتنفيذ الحقيقي.
 *
 * النمط: نفس نمط agent-hub-hermes-link.test.mjs — الدوال الحقيقية المستخرَجة
 * من agent-hub.js نفسه (استخراج نصي + new Function؛ أي تغيير في التوقيع
 * يُفشل الاستخراج بصوت عالٍ بدل اختبار نسخة قديمة بصمت).
 *
 * 1) chatTargetAvailability: المنسّق/بلا هدف → محلي؛ Hermes بالحالات الخمس
 *    (مجهول/غير مسجّل/بلا مفتاح/متعذّر/متاح)؛ المزودون بمؤشر خادم أو بدونه.
 * 2) buildChatTaskBody: عنوان ≤120، وصف كامل، إسناد assignee، direct، مفتاح
 *    عدم تكرار.
 * 3) chatResultFromExecute: رد/موافقة/خطأ/رد فارغ.
 * 4) runChatSend مع runtime وهمي: تسلسل create_task→execute، فشل الإنشاء
 *    (بلا execute)، 502، موافقة، تحديث Hermes مرة واحدة عند الحالة المجهولة،
 *    هدف محلي (صفر نداءات).
 * 5) فحوص سلكية ثابتة: خيار hermes-agent في المؤلّف، وsendComposer ينادي
 *    runChatSend، ولا رد مزيّف باسم وكيل.
 *
 * بلا أي نداء حي وبلا مفتاح حقيقي: كل الأسرار هنا وهمية، وfetch وهمي.
 * التنفيذ الحي غير مُثبَت هنا (يتطلب أمرًا صريحًا لاختبار محادثة حية —
 * التكلفة على OpenRouter — ويتم من المتصفح بعد الدمج والنشر).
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

/* ── استخراج الدوال الحقيقية من المصدر (نمط hermes-link) ── */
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
    // دوال async: أبقِ كلمة async وإلا صار await بلا سياق.
    const asyncMatch = src.slice(0, start).match(/async\s*$/);
    if (asyncMatch) start = asyncMatch.index;
    const paren = src.indexOf('(', start);
    const brace = src.indexOf('{', balancedArgs(src, paren) + 1);
    return src.slice(start, balancedArgs(src, brace) + 1);
}
function evalFns(src, names) {
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    // مرآة حالة الوحدة التي تشير إليها الدوال المستخرَجة (AGENT_NAME تُقرأ
    // في runChatSend عند بناء سياق الخيط).
    const prelude = `const AGENT_NAME = { human: 'أنت (المالك)', 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي', 'muse-assistant': 'ميمو — المساعد الداخلي', chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' };\n`;
    return new Function(`${prelude}${body}\nreturn { ${names.join(', ')} };`)();
}

const FNS = [
    'chatAgentIntegrationId', 'hermesCardStatus', 'chatTargetAvailability',
    'integrationIsLive', 'mimoAvailability',
    'buildChatTaskBody', 'buildRuntimeBody', 'runtimeErrorNote',
    'describeProviderError', 'looksRawProviderError',
    'chatResultFromExecute', 'buildThreadContextPrompt', 'runChatSend',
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
const LIVE = { live: true, reason: 'live' };
const HERMES_OK = { available: true, agent: { has_key: true }, health: { ok: true } };

/* ═══════════ (1) توفر هدف المحادثة ═══════════ */

test('(1) المنسّق وبلا هدف → محلي دائمًا، بلا نداء خادم', () => {
    assert.deepEqual(fns.chatTargetAvailability('', { hermesStatus: HERMES_OK, drafts: {} }),
        { live: false, reason: 'local-orchestrator' });
    assert.deepEqual(fns.chatTargetAvailability('orchestrator', { hermesStatus: HERMES_OK, drafts: {} }),
        { live: false, reason: 'local-orchestrator' });
});

test('(1) Hermes: الحالات الخمس — مجهول/غير مسجّل/بلا مفتاح/متعذّر/متاح', () => {
    const t = (s) => fns.chatTargetAvailability('hermes-agent', { hermesStatus: s, drafts: {} });
    assert.deepEqual(t(null), { live: false, reason: 'hermes-unknown' });
    assert.deepEqual(t({ available: false }), { live: false, reason: 'hermes-unregistered' });
    assert.deepEqual(t({ available: true, agent: { has_key: false } }), { live: false, reason: 'hermes-no-key' });
    assert.deepEqual(t({ available: true, agent: { has_key: true }, health: { ok: false } }), { live: false, reason: 'hermes-down' });
    assert.deepEqual(t(HERMES_OK), { live: true, reason: 'live' });
});

test('(1) المزودون: حي بصف تكامل حقيقي أو بمؤشر خادم محفوظ في المسودات', () => {
    const withServer = (id) => ({ drafts: { [id]: { server: { integration_id: 'int-1' } } } });
    assert.deepEqual(
        fns.chatTargetAvailability('chatgpt', { hermesStatus: null, drafts: withServer('openai').drafts }),
        { live: true, reason: 'live' });
    assert.deepEqual(
        fns.chatTargetAvailability('muse', { hermesStatus: null, drafts: withServer('muse').drafts }),
        { live: true, reason: 'live' });
    assert.deepEqual(
        fns.chatTargetAvailability('claude', { hermesStatus: null, drafts: withServer('anthropic').drafts }),
        { live: true, reason: 'live' });
    // حي أيضاً بصف تكامل حقيقي من list_integrations — بلا مسودة محلية.
    assert.deepEqual(
        fns.chatTargetAvailability('chatgpt', { hermesStatus: null, drafts: {}, integrations: [{ provider: 'openai', is_active: true }] }),
        { live: true, reason: 'live' });
    assert.deepEqual(
        fns.chatTargetAvailability('chatgpt', { hermesStatus: null, drafts: {}, integrations: [{ provider: 'openai', is_active: false }] }),
        { live: false, reason: 'provider-not-configured' });
    assert.deepEqual(
        fns.chatTargetAvailability('claude', { hermesStatus: null, drafts: {}, integrations: [{ provider: 'openai', is_active: true }] }),
        { live: false, reason: 'provider-not-configured' });
    // integrationIsLive خالصة: بلا مصفوفة أو مزوّد غير نشط ← false.
    assert.equal(fns.integrationIsLive(undefined, 'openai'), false);
    assert.equal(fns.integrationIsLive(null, 'openai'), false);
    assert.equal(fns.integrationIsLive([{ provider: 'openai', is_active: true }], 'openai'), true);
    assert.equal(fns.integrationIsLive([{ provider: 'openai', is_active: false }], 'openai'), false);
    assert.equal(fns.integrationIsLive([{ provider: 'anthropic', is_active: true }], 'openai'), false);
    assert.deepEqual(
        fns.chatTargetAvailability('chatgpt', { hermesStatus: null, drafts: {} }),
        { live: false, reason: 'provider-not-configured' });
    assert.deepEqual(
        fns.chatTargetAvailability('chatgpt', { hermesStatus: null, drafts: { openai: { type: 'x' } } }),
        { live: false, reason: 'provider-not-configured' });
    assert.deepEqual(
        fns.chatTargetAvailability('unknown-agent', { hermesStatus: null, drafts: {} }),
        { live: false, reason: 'local-unknown-target' });
    assert.equal(fns.chatAgentIntegrationId('chatgpt'), 'openai');
    assert.equal(fns.chatAgentIntegrationId('muse'), 'muse');
    assert.equal(fns.chatAgentIntegrationId('claude'), 'anthropic');
    assert.equal(fns.chatAgentIntegrationId('hermes-agent'), null);
});

/* ═══════════ (2) جسم مهمة المحادثة ═══════════ */

test('(2) buildChatTaskBody: عنوان ≤120، وصف كامل، إسناد assignee، مفتاح عدم تكرار', () => {
    const long = 'س'.repeat(200);
    const b = fns.buildChatTaskBody({ text: long, targetKey: 'hermes-agent', nonce: 'n1' });
    assert.equal(b.title.length, 120);
    assert.equal(b.description, long);
    assert.deepEqual(b.agents, [{ agent_key: 'hermes-agent', role: 'assignee' }]);
    assert.equal(b.strategy, 'direct');
    assert.equal(b.priority, 'medium');
    assert.equal(b.idempotency_key, 'chat:n1');
    const short = fns.buildChatTaskBody({ text: 'مرحبًا', targetKey: 'chatgpt', nonce: 'n2' });
    assert.equal(short.title, 'مرحبًا');
    assert.equal(short.idempotency_key, 'chat:n2');
});

/* ═══════════ (3) تعيين نتيجة execute ═══════════ */

test('(3) chatResultFromExecute: رد/موافقة/خطأ/رد فارغ', () => {
    const ok = fns.chatResultFromExecute({ data: { reply: 'أهلاً بك', task_id: 't1', status: 'completed', usage: { total_tokens: 42 }, latency_ms: 120, model: 'hermes-agent', provider: 'hermes' }, error: null });
    assert.equal(ok.kind, 'reply');
    assert.equal(ok.reply, 'أهلاً بك');
    assert.equal(ok.taskId, 't1');
    assert.equal(ok.usage.total_tokens, 42);
    assert.equal(fns.chatResultFromExecute({ data: { status: 'waiting_for_approval', task_id: 't2' }, error: null }).kind, 'approval');
    assert.equal(fns.chatResultFromExecute({ data: null, error: 'تعذّر الوصول إلى الخادم' }).kind, 'error');
    assert.equal(fns.chatResultFromExecute({ data: null, error: 'هذا الفعل يتطلب موافقة بشرية — أُنشئ طلب موافقة.' }).kind, 'approval');
    assert.equal(fns.chatResultFromExecute({ data: { reply: '   ', task_id: 't3' }, error: null }).kind, 'error');
    assert.equal(fns.chatResultFromExecute({ data: null, error: null }).kind, 'error');
});

/* ═══════════ (4) runChatSend مع runtime وهمي ═══════════ */

test('(4) نجاح: create_task ثم execute بالترتيب، والرد يعاد مع المهمة', async () => {
    const rt = fakeRuntime({
        create_task: () => ({ data: { task: { id: 'task-uuid-1' } }, error: null }),
        execute: (body) => {
            assert.equal(body.task_id, 'task-uuid-1');
            assert.equal(body.prompt, 'ما حالة المشروع؟');
            return { data: { reply: 'المشروع بخير.', task_id: 'task-uuid-1', status: 'completed', usage: { total_tokens: 10 }, latency_ms: 50, model: 'hermes-agent', provider: 'hermes' }, error: null };
        },
    });
    const r = await fns.runChatSend({
        text: 'ما حالة المشروع؟', targetKey: 'hermes-agent', nonce: 'n9',
        callRuntime: rt, getAvailability: () => LIVE, refreshHermes: async () => { throw new Error('must not be called'); },
    });
    assert.equal(r.kind, 'reply');
    assert.equal(r.reply, 'المشروع بخير.');
    assert.equal(r.taskId, 'task-uuid-1');
    assert.deepEqual(rt.calls.map((c) => c.action), ['create_task', 'execute']);
    const created = rt.calls[0];
    assert.equal(created.title, 'ما حالة المشروع؟');
    assert.equal(created.description, 'ما حالة المشروع؟');
    assert.deepEqual(created.agents, [{ agent_key: 'hermes-agent', role: 'assignee' }]);
    assert.equal(created.strategy, 'direct');
    assert.equal(created.idempotency_key, 'chat:n9');
});

test('(4) فشل الإنشاء: لا execute إطلاقًا، وخطأ صادق', async () => {
    const rt = fakeRuntime({
        create_task: () => ({ data: null, error: 'تعذّر إنشاء المهمة' }),
        execute: () => { throw new Error('must not be called'); },
    });
    const r = await fns.runChatSend({
        text: 'x', targetKey: 'hermes-agent', nonce: 'n10',
        callRuntime: rt, getAvailability: () => LIVE, refreshHermes: async () => {},
    });
    assert.equal(r.kind, 'error');
    assert.match(r.message, /تعذّر إنشاء مهمة الخادم/);
    assert.equal(rt.calls.length, 1);
});

test('(4) فشل التنفيذ 502: خطأ بنص الخادم، مع معرّف المهمة، بلا رد مزيّف', async () => {
    const rt = fakeRuntime({
        create_task: () => ({ data: { task: { id: 'task-uuid-2' } }, error: null }),
        execute: () => ({ data: null, error: 'خطأ من المزوّد (502)' }),
    });
    const r = await fns.runChatSend({
        text: 'x', targetKey: 'chatgpt', nonce: 'n11',
        callRuntime: rt, getAvailability: () => LIVE, refreshHermes: async () => {},
    });
    assert.equal(r.kind, 'error');
    assert.equal(r.message, 'خطأ من المزوّد (502)');
    assert.equal(r.taskId, 'task-uuid-2');
    assert.equal(r.reply, undefined);
});

test('(4) موافقة: execute يرد waiting_for_approval → kind approval', async () => {
    const rt = fakeRuntime({
        create_task: () => ({ data: { task: { id: 'task-uuid-3' } }, error: null }),
        execute: () => ({ data: { status: 'waiting_for_approval', task_id: 'task-uuid-3' }, error: null }),
    });
    const r = await fns.runChatSend({
        text: 'x', targetKey: 'hermes-agent', nonce: 'n12',
        callRuntime: rt, getAvailability: () => LIVE, refreshHermes: async () => {},
    });
    assert.equal(r.kind, 'approval');
    assert.equal(r.taskId, 'task-uuid-3');
});

test('(4) Hermes مجهول: تحديث واحد فقط ثم التنفيذ الحي', async () => {
    let refreshCalls = 0;
    let availCalls = 0;
    const getAvailability = () => {
        availCalls++;
        return availCalls === 1 ? { live: false, reason: 'hermes-unknown' } : LIVE;
    };
    const rt = fakeRuntime({
        create_task: () => ({ data: { task: { id: 'task-uuid-4' } }, error: null }),
        execute: () => ({ data: { reply: 'نعم.', task_id: 'task-uuid-4', status: 'completed' }, error: null }),
    });
    const r = await fns.runChatSend({
        text: 'x', targetKey: 'hermes-agent', nonce: 'n13',
        callRuntime: rt, getAvailability, refreshHermes: async () => { refreshCalls++; },
    });
    assert.equal(refreshCalls, 1);
    assert.equal(r.kind, 'reply');
    assert.deepEqual(rt.calls.map((c) => c.action), ['create_task', 'execute']);
});

test('(4) هدف محلي: صفر نداءات خادم، kind local', async () => {
    const rt = fakeRuntime({
        create_task: () => { throw new Error('must not be called'); },
        execute: () => { throw new Error('must not be called'); },
    });
    const r = await fns.runChatSend({
        text: 'x', targetKey: 'chatgpt', nonce: 'n14',
        callRuntime: rt, getAvailability: () => ({ live: false, reason: 'provider-not-configured' }),
        refreshHermes: async () => { throw new Error('must not be called'); },
    });
    assert.equal(r.kind, 'local');
    assert.equal(r.reason, 'provider-not-configured');
    assert.equal(rt.calls.length, 0);
});

test('(4) بلا إعادة محاولة: runChatSend بلا حلقة retry', () => {
    const src = extractFunction(pageJs(), 'runChatSend');
    assert.doesNotMatch(src, /\bretry\b/i);
    assert.doesNotMatch(src, /\bwhile\s*\(/);
    assert.doesNotMatch(src, /\bfor\s*\(/);
});

/* ═══════════ (5) فحوص سلكية ثابتة ═══════════ */

test('(5) المؤلّف يعرض Hermes كهدف، وsendComposer ينادي runChatSend', () => {
    const html = pageHtml();
    assert.match(html, /<option value="hermes-agent">Hermes Agent<\/option>/);
    assert.doesNotMatch(html, /الردود الآلية من الوكلاء متوقفة/);
    const sendSrc = extractFunction(pageJs(), 'sendComposer');
    assert.match(sendSrc, /runChatSend\(\{/);
    assert.match(sendSrc, /composerSending/);
    assert.match(sendSrc, /finishChatTarget\(/);
    // عرض الرد يعيش في finishChatTarget (المستدعاة من المؤلّف والمروحة).
    const finishSrc = extractFunction(pageJs(), 'finishChatTarget');
    assert.match(finishSrc, /result\.reply/);
});

test('(5) لا رد مزيّف: الرد الوحيد باسم وكيل يأتي من result.reply', () => {
    const finishSrc = extractFunction(pageJs(), 'finishChatTarget');
    const pushes = [...finishSrc.matchAll(/pushMessage\(([^,]+),/g)].map((m) => m[1].trim());
    // الرد الوحيد باسم وكيل من result.reply حصرًا — بلا أي نص مزيّف.
    assert.ok(pushes.includes('target'));
    assert.match(finishSrc, /pushMessage\(target, 'normal', result\.reply/);
    assert.doesNotMatch(finishSrc, /pushMessage\(target, 'normal', '[^']*'/);
    // والمؤلّف نفسه لا يدفع أي رد وكيل مباشرة — كلها عبر finishChatTarget.
    const sendSrc = extractFunction(pageJs(), 'sendComposer');
    assert.doesNotMatch(sendSrc, /pushMessage\(target, 'normal', result\.reply/);
});
