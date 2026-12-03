/**
 * agent-hub-dialogue-mode.test.mjs — وضع النقاش المستمر + عرض أخطاء نظيف.
 *
 * النمط: نفس نمط agent-hub-chat-live.test.mjs — الدوال الحقيقية المستخرَجة
 * من agent-hub.js نفسه (استخراج نصي + new Function؛ أي تغيير في التوقيع
 * يُفشل الاستخراج بصوت عالٍ بدل اختبار نسخة قديمة بصمت).
 *
 * 1) describeProviderError: كل خطأ معروف ← عنوان عربي نظيف + إجراء،
 *    والنص الخام يبقى في detail فقط (مطوي) لا في العنوان أبدًا.
 * 2) الحالة الحية telegram_required (router.bynara.id خلف تكامل ChatGPT):
 *    العنوان يسمّي الوكيل والانضمام لـ Telegram وإعادة الربط، بلا URL.
 * 3) غير المعروف ← عام نظيف + الخام في detail؛ والعربي النظيف يمرّ كما هو.
 * 4) chatResultFromExecute: الخطأ يُعيَّن (موافقة «موافقة» تسبق الخطأ).
 * 5) buildDialogueTurnPrompt: آخر 10 رسائل ذات محتوى فقط + تعليمة الرد.
 * 6) dialogueNextSpeaker + isDialogueStoppedError.
 * 7) runDialogue: تناوب + عدّ الجولات + حدّ الأدوار + إيقاف بين الأدوار
 *    (الدور المكتمل يُحتسَب) وإيقاف وسط دور ميمو عبر turnSleep الرامية.
 * 8) runDialogue: فشل وكيل ← تخطٍّ ومتابعة؛ الكل فشل ← إيقاف مؤقت؛
 *    3 فشل متتالٍ ← إيقاف مؤقت؛ موافقة ← تخطٍّ بلا عدّ فشل.
 * 9) renderDialogueStatus + stopDialogue (DOM وهمي عبر globalThis).
 * 10) فحوص سلكية: أزرار النقاش + سطر الحالة + CSS + ربط init + مداخلة
 *     المالك (المؤلّف مفتوح أثناء الجريان) + حدّا الأمان مثبَّتان +
 *     بلا إجراء runtime جديد للنقاش نفسه.
 *
 * ما لا يغطيه هذا الجناح: startDialogue نفسه (يحتاج صفحة كاملة + runtime
 * وهمي + جسر ميمو) — تغطيه الفحوص السلكية (12) + اختبارات المحرك هنا.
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
const pageCss = () => read('assets/css/owner-agent-hub.css');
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
// مرآة ثوابت/حالة الوحدة — القيم مثبَّتة سلكيًا ضد المصدر في (16).
const PRELUDE = `
const AGENT_NAME = { human: 'أنت (المالك)', 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي', 'muse-assistant': 'ميمو — المساعد الداخلي', chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' };
const DIALOGUE_MAX_TURNS = 30;
const DIALOGUE_MAX_CONSECUTIVE_FAILURES = 3;
let composerSending = false;
// حالة DOM الوهمية: تُضبط عبر globalThis.__dlgEls / __dlgState في كل اختبار
// (نفس الكائن يُعاد ضبطه بـ Object.assign — لا يُستبدَل أبدًا).
const $ = (id) => (globalThis.__dlgEls || {})[id] || null;
const dialogueState = globalThis.__dlgState || (globalThis.__dlgState = { running: false, stopRequested: false, turns: 0, rounds: 0, current: null, topic: '' });
`;
function evalFns(src, names) {
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    return new Function(`${PRELUDE}${body}\nreturn { ${names.join(', ')} };`)();
}
const FNS = [
    'describeProviderError', 'looksRawProviderError', 'chatResultFromExecute',
    'buildDialogueTurnPrompt', 'dialogueNextSpeaker',
    'dialogueStoppedError', 'isDialogueStoppedError', 'runDialogue',
    'renderDialogueStatus', 'stopDialogue',
];
const fns = evalFns(pageJs(), FNS);

/* ── النص الخام الحي: 403 telegram_required من router.bynara.id ── */
const TELEGRAM_RAW = 'https://router.bynara.id/v1/chat/completions — كود 403: telegram_required: Join the required Telegram group/channel and relink at /settings to continue. — المفتاح مرفوض أو لا يملك صلاحية هذا الموديل — راجع المفتاح في إعدادات الربط.';

/* ── DOM وهمي لسطر الحالة ── */
function el() { return { hidden: false, disabled: false, textContent: '', value: '' }; }
function seedEls() {
    globalThis.__dlgEls = {
        dialogueStatus: el(), dialogueStartBtn: el(), dialogueStopBtn: el(),
        dialogueJoinBtn: el(), dialogueJoinHint: el(),
        composerSend: el(), composerText: el(), composerAgent: el(),
    };
    return globalThis.__dlgEls;
}
function resetDlg(patch = {}) {
    Object.assign(globalThis.__dlgState,
        { running: false, stopRequested: false, turns: 0, rounds: 0, current: null, topic: '' }, patch);
}

/* ═══════════ (1) الحالة الحية: telegram_required ═══════════ */

test('(1) telegram_required: عنوان نظيف يسمّي الوكيل والإجراء، بلا URL ولا نص خام', () => {
    const m = fns.describeProviderError(TELEGRAM_RAW, { agentKey: 'chatgpt' });
    assert.equal(m.kind, 'telegram_required');
    assert.equal(m.mapped, true);
    assert.match(m.headline, /توقّف مسار ChatGPT/);
    assert.match(m.headline, /Telegram/);
    assert.doesNotMatch(m.headline, /router\.bynara\.id|telegram_required|https?:\/\//);
    assert.match(m.action, /أعد الربط/);
    assert.equal(m.detail, TELEGRAM_RAW);
    // بلا مفتاح وكيل: العنوان عام لا يخترع اسمًا.
    const g = fns.describeProviderError(TELEGRAM_RAW);
    assert.match(g.headline, /توقّف مسار الوكيل:/);
    assert.doesNotMatch(g.headline, /router\.bynara\.id/);
});

/* ═══════════ (2) كل خطأ معروف ← عنوان + إجراء ═══════════ */

test('(2) الأخطاء المعروفة: رصيد/معدّل/مفتاح/رفض/نموذج/مهلة/شبكة/ميزانية', () => {
    const cases = [
        ['insufficient_quota: You exceeded your current quota', 'quota', 'نفد رصيد المزوّد.', /أضف رصيدًا/],
        ['credit_balance_exhausted', 'quota', 'نفد رصيد المزوّد.', /أضف رصيدًا/],
        ['429 Too Many Requests', 'rate_limit', 'تجاوز حدّ المعدّل لدى المزوّد.', /انتظر قليل/],
        ['incorrect api key provided', 'invalid_credentials', 'المفتاح مرفوض.', /المفتاح المحفوظ/],
        ['403 Forbidden: access denied', 'permissions', 'رفض المزوّد الطلب.', /صلاحية المفتاح/],
        ['The model `gpt-9` does not exist', 'unsupported_model', 'النموذج غير متاح لدى المزوّد.', /اختر نموذجًا/],
        ['timeout after 10000ms', 'timeout', 'انتهت المهلة دون رد.', /أعد المحاولة/],
        ['fetch failed: ECONNREFUSED', 'network', 'تعذّر الوصول إلى المزوّد.', /تحقّق من الشبكة/],
        ['budget_exceeded: daily limit', 'budget_exceeded', 'تجاوز حد الميزانية.', /ارفع الحد/],
    ];
    for (const [raw, kind, headline, actionRe] of cases) {
        const m = fns.describeProviderError(raw);
        assert.equal(m.kind, kind, raw);
        assert.equal(m.headline, headline, raw);
        assert.equal(m.mapped, true, raw);
        assert.match(m.action, actionRe, raw);
        assert.equal(m.detail, raw, raw);
        assert.doesNotMatch(m.headline, /https?:\/\//, raw);
    }
    // failure_code من الخادم يصنّف حتى حين لا يحمل النص النمط نفسه؛
    // وبدونه يبقى '401: invalid_credentials' غير مصنَّف (unknown خام).
    const byCode = fns.describeProviderError('401: invalid_credentials', { failureCode: 'invalid_credentials' });
    assert.equal(byCode.kind, 'invalid_credentials');
    assert.equal(byCode.headline, 'المفتاح مرفوض.');
    assert.equal(fns.describeProviderError('401: invalid_credentials').kind, 'unknown');
});

/* ═══════════ (3) غير المعروف ← عام نظيف ═══════════ */

test('(3) خطأ خام غير معروف: عنوان عام فقط، والخام في detail لا في العنوان', () => {
    const raw = 'https://example.com/v1 — كود 502: something_broke';
    const m = fns.describeProviderError(raw);
    assert.equal(m.kind, 'unknown');
    assert.equal(m.mapped, true);
    assert.equal(m.headline, 'تعذّر التنفيذ — خطأ من المزوّد.');
    assert.doesNotMatch(m.headline, /example\.com|something_broke|502/);
    assert.equal(m.detail, raw);
    assert.equal(m.action, 'أعد المحاولة، وإن تكرر راجع سجل التنفيذ.');
});

/* ═══════════ (4) العربي النظيف يمرّ + الفراغ + قصّ التفصيل ═══════════ */

test('(4) نص عربي نظيف يمرّ كما هو؛ فراغ ← عام؛ تفصيل طويل يُقصّ عند 500', () => {
    assert.deepEqual(fns.describeProviderError('خطأ من المزوّد (502)'),
        { kind: 'passthrough', headline: 'خطأ من المزوّد (502)', action: '', detail: 'خطأ من المزوّد (502)', mapped: false });
    assert.deepEqual(fns.describeProviderError('تعذّر الاتصال بالخادم.'),
        { kind: 'passthrough', headline: 'تعذّر الاتصال بالخادم.', action: '', detail: 'تعذّر الاتصال بالخادم.', mapped: false });
    assert.equal(fns.describeProviderError('').headline, 'خطأ غير معروف.');
    assert.equal(fns.describeProviderError(null).headline, 'خطأ غير معروف.');
    assert.equal(fns.describeProviderError(undefined).headline, 'خطأ غير معروف.');
    const long = 'https://x.io/v1 — كود 500: ' + 'y'.repeat(600);
    const m = fns.describeProviderError(long);
    assert.ok(m.detail.length <= 500, `detail: ${m.detail.length}`);
    assert.equal(m.headline, 'تعذّر التنفيذ — خطأ من المزوّد.');
});

/* ═══════════ (5) looksRawProviderError ═══════════ */

test('(5) looksRawProviderError: خام ← نعم، عربي نظيف ← لا', () => {
    assert.equal(fns.looksRawProviderError('https://router.bynara.id/v1/chat/completions — كود 403'), true);
    assert.equal(fns.looksRawProviderError('كود 502: bad_gateway'), true);
    assert.equal(fns.looksRawProviderError('خطأ من المزوّد (502)'), false);
    assert.equal(fns.looksRawProviderError('تعذّر الاتصال بالخادم.'), false);
    assert.equal(fns.looksRawProviderError(''), false);
    assert.equal(fns.looksRawProviderError(null), false);
});

/* ═══════════ (6) chatResultFromExecute ═══════════ */

test('(6) chatResultFromExecute: خطأ التنفيذ يُعيَّن؛ و«موافقة» تسبق الخطأ', () => {
    const r = fns.chatResultFromExecute({ data: null, error: TELEGRAM_RAW });
    assert.equal(r.kind, 'error');
    assert.equal(r.errorKind, 'telegram_required');
    assert.doesNotMatch(r.message, /router\.bynara\.id|telegram_required/);
    assert.match(r.message, /Telegram/);
    assert.match(r.action, /أعد الربط/);
    assert.equal(r.detail, TELEGRAM_RAW);
    // failure_code من الخادم يمرّ كما هو (لا يُخترَع).
    const r2 = fns.chatResultFromExecute({ data: { failure_code: 'unknown' }, error: TELEGRAM_RAW });
    assert.equal(r2.failureCode, 'unknown');
    // موافقة بشرية تسبق أي خطأ.
    const a = fns.chatResultFromExecute({ data: { status: 'waiting_for_approval', approval_request_id: 'APR-1' }, error: null });
    assert.equal(a.kind, 'approval');
    assert.equal(a.taskId, null);
    const a2 = fns.chatResultFromExecute({ data: null, error: 'المهمة بانتظار موافقة بشرية.' });
    assert.equal(a2.kind, 'approval');
});

/* ═══════════ (7) موجّه الدور ═══════════ */

test('(7) buildDialogueTurnPrompt: آخر 10 رسائل ذات محتوى + تعليمة الرد على السابق', () => {
    const thread = Array.from({ length: 12 }, (_, i) => ({ from: i % 2 ? 'mimo' : 'hermes-agent', type: 'normal', text: `رسالة ${i}` }));
    thread.push({ from: 'orchestrator', type: 'system', text: 'ملاحظة نظام — لا تدخل السياق' });
    const p1 = fns.buildDialogueTurnPrompt({ topic: 'أفضل طريقة لتنظيم المهام؟', thread, speakerKey: 'hermes-agent', prevKey: null });
    assert.match(p1, /موضوع النقاش: أفضل طريقة لتنظيم المهام؟/);
    assert.match(p1, /ابدأ النقاش/);
    assert.doesNotMatch(p1, /رسالة 0/); // أول رسالتين خارج آخر 10
    assert.match(p1, /رسالة 11/);
    assert.doesNotMatch(p1, /ملاحظة نظام/);
    const p2 = fns.buildDialogueTurnPrompt({ topic: 'س', thread: thread.slice(-3), speakerKey: 'mimo', prevKey: 'hermes-agent' });
    assert.match(p2, /رد على آخر ما قاله Hermes Agent/);
    assert.doesNotMatch(p2, /ابدأ النقاش/);
    assert.match(p2, /أنت ميمو — المساعد الداخلي/);
    // بلا خيط: الموضوع + التعليمة فقط، بلا سياق فارغ.
    const p3 = fns.buildDialogueTurnPrompt({ topic: 'س', thread: [], speakerKey: 'mimo', prevKey: null });
    assert.doesNotMatch(p3, /سياق النقاش المشترك/);
});

/* ═══════════ (8) تناوب + خطأ الإيقاف ═══════════ */

test('(8) dialogueNextSpeaker: تناوب والتفاف؛ وisDialogueStoppedError', () => {
    assert.equal(fns.dialogueNextSpeaker({ participants: ['hermes-agent', 'mimo'], lastKey: null }), 'hermes-agent');
    assert.equal(fns.dialogueNextSpeaker({ participants: ['hermes-agent', 'mimo'], lastKey: 'hermes-agent' }), 'mimo');
    assert.equal(fns.dialogueNextSpeaker({ participants: ['hermes-agent', 'mimo'], lastKey: 'mimo' }), 'hermes-agent');
    assert.equal(fns.dialogueNextSpeaker({ participants: [], lastKey: null }), null);
    assert.equal(fns.dialogueNextSpeaker({ participants: ['hermes-agent'], lastKey: 'hermes-agent' }), 'hermes-agent');
    const e = fns.dialogueStoppedError();
    assert.equal(e.name, 'DialogueStopped');
    assert.equal(fns.isDialogueStoppedError(e), true);
    assert.equal(fns.isDialogueStoppedError({ message: 'dialogue-stopped' }), true);
    assert.equal(fns.isDialogueStoppedError(new Error('boom')), false);
    assert.equal(fns.isDialogueStoppedError(null), false);
    assert.equal(fns.isDialogueStoppedError(undefined), false);
});

/* ═══════════ (9) المحرك: تناوب + جولات + حدّ + تسلسل الموجه ═══════════ */

test('(9) runDialogue: تناوب Hermes↔ميمو، عدّ الجولات، حدّ الأدوار، والموجه يحمل الرد السابق', async () => {
    const events = [];
    const calls = [];
    const threadMsgs = [];
    const sendOne = async (key, prompt) => {
        calls.push({ key, prompt });
        if (key === 'mimo') return { kind: 'done', taskId: 't-mimo' };
        const reply = `رد ${key} ${calls.length}`;
        threadMsgs.push({ from: key, type: 'normal', text: reply });
        return { kind: 'reply', reply, taskId: `t-${key}` };
    };
    const r = await fns.runDialogue({
        topic: 'تنظيم المهام', participants: ['hermes-agent', 'mimo'],
        sendOne, getThread: () => threadMsgs.slice(), sleep: async () => {}, shouldStop: () => false,
        onEvent: (ev) => events.push(ev), maxTurns: 4,
    });
    assert.deepEqual(r, { turns: 4, rounds: 2, reason: 'capped', skipped: [] });
    assert.deepEqual(events.filter((e) => e.kind === 'turn-start').map((e) => e.key),
        ['hermes-agent', 'mimo', 'hermes-agent', 'mimo']);
    assert.equal(events[0].kind, 'dialogue-started');
    assert.equal(events.filter((e) => e.kind === 'turn-reply').length, 4);
    // دور ميمو 'done': يُحتسَب بلا رد مكرر.
    assert.equal(events.filter((e) => e.kind === 'turn-reply' && e.key === 'mimo')[0].reply, '');
    // الدور الثاني (ميمو) موجّهه يحمل رد هرمس الأول + يسمّيه.
    assert.match(calls[1].prompt, /رد hermes-agent 1/);
    assert.match(calls[1].prompt, /رد على آخر ما قاله Hermes Agent/);
    assert.match(calls[1].prompt, /موضوع النقاش: تنظيم المهام/);
    // الدور الثالث (هرمس) يرى ردّي الدورين السابقين في السياق.
    assert.match(calls[2].prompt, /رد hermes-agent 1/);
});

/* ═══════════ (10) المحرك: الإيقاف ═══════════ */

test('(10) runDialogue: إيقاف بين الأدوار يُحتسَب الدور المكتمل؛ وإيقاف وسط دور ميمو', async () => {
    // أ) الإيقاف بعد اكتمال دور: الدور يُحتسَب ولا يُهدر ردّه.
    let stopA = false;
    const eventsA = [];
    const rA = await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent', 'mimo'],
        sendOne: async () => { stopA = true; return { kind: 'reply', reply: 'رد وصل فعلًا.', taskId: 't1' }; },
        getThread: () => [], sleep: async () => {}, shouldStop: () => stopA,
        onEvent: (ev) => eventsA.push(ev), maxTurns: 10,
    });
    assert.equal(rA.reason, 'stopped');
    assert.equal(rA.turns, 1);
    assert.equal(eventsA.filter((e) => e.kind === 'turn-reply').length, 1);
    assert.equal(eventsA.filter((e) => e.kind === 'turn-start').length, 1);
    // ب) الإيقاف وسط دور ميمو: turnSleep الرامية تنهي خلال فاصل واحد.
    let stopB = false;
    const rB = await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent', 'mimo'],
        sendOne: async (key, _prompt, _thread, turnSleep) => {
            if (key === 'mimo') { stopB = true; await turnSleep(5000); return { kind: 'done' }; }
            return { kind: 'reply', reply: 'رد هرمس', taskId: 't1' };
        },
        getThread: () => [], sleep: async () => {}, shouldStop: () => stopB,
        onEvent: () => {}, maxTurns: 10,
    });
    assert.equal(rB.reason, 'stopped');
    assert.equal(rB.turns, 1);
    // ج) إيقاف قبل أول دور: صفر أدوار.
    const rC = await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent', 'mimo'],
        sendOne: async () => ({ kind: 'reply', reply: 'x' }),
        getThread: () => [], sleep: async () => {}, shouldStop: () => true,
        onEvent: () => {}, maxTurns: 10,
    });
    assert.deepEqual(rC, { turns: 0, rounds: 0, reason: 'stopped', skipped: [] });
});

/* ═══════════ (11) المحرك: فشل وكيل واحد ═══════════ */

test('(11) runDialogue: فشل Hermes (telegram) لا يقتل الحلقة — يُتخطَّى ويواصل ميمو', async () => {
    const events = [];
    const r = await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent', 'mimo'],
        sendOne: async (key) => key === 'hermes-agent'
            ? { kind: 'error', message: TELEGRAM_RAW, failureCode: 'unknown' }
            : { kind: 'done', taskId: 't-m' },
        getThread: () => [], sleep: async () => {}, shouldStop: () => false,
        onEvent: (ev) => events.push(ev), maxTurns: 2,
    });
    assert.equal(r.reason, 'capped');
    assert.equal(r.turns, 2);
    assert.deepEqual(r.skipped, ['hermes-agent']);
    const err = events.find((e) => e.kind === 'turn-error');
    assert.equal(err.key, 'hermes-agent');
    assert.doesNotMatch(err.headline, /router\.bynara\.id|telegram_required/);
    assert.match(err.headline, /Telegram/);
    assert.match(err.action, /أعد الربط/);
    assert.equal(err.detail, TELEGRAM_RAW);
    assert.deepEqual(events.filter((e) => e.kind === 'turn-start').map((e) => e.key),
        ['hermes-agent', 'mimo', 'mimo']);
});

/* ═══════════ (12) المحرك: إيقاف مؤقت ═══════════ */

test('(12) runDialogue: الكل فشل ← paused-all-failed؛ و3 فشل متتالٍ ← paused', async () => {
    const rAll = await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent', 'mimo'],
        sendOne: async (key) => ({ kind: 'error', message: key === 'hermes-agent' ? TELEGRAM_RAW : 'insufficient_quota', failureCode: 'unknown' }),
        getThread: () => [], sleep: async () => {}, shouldStop: () => false,
        onEvent: () => {}, maxTurns: 10,
    });
    assert.equal(rAll.reason, 'paused-all-failed');
    assert.equal(rAll.turns, 0);
    assert.deepEqual([...rAll.skipped].sort(), ['hermes-agent', 'mimo']);
    // 3 فشل متتالٍ مع بقاء متحدثين أحياء: هرمس ثم ميمو ثم ChatGPT يفشلون
    // تباعًا فيصل العدّ إلى 3 قبل أن ينفد المتاحون.
    const rSeq = await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent', 'mimo', 'chatgpt'],
        sendOne: async () => ({ kind: 'error', message: 'timeout after 10000ms' }),
        getThread: () => [], sleep: async () => {}, shouldStop: () => false,
        onEvent: () => {}, maxTurns: 10,
    });
    assert.equal(rSeq.reason, 'paused-consecutive-failures');
    assert.equal(rSeq.turns, 0);
    assert.deepEqual([...rSeq.skipped].sort(), ['chatgpt', 'hermes-agent', 'mimo']);
});

/* ═══════════ (13) المحرك: موافقة + مهلة/محلي ═══════════ */

test('(13) runDialogue: موافقة ← تخطٍّ بلا عدّ فشل؛ ومهلة/محلي ← عنوان نظيف', async () => {
    const events = [];
    const r = await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent', 'mimo'],
        sendOne: async (key) => key === 'hermes-agent' ? { kind: 'approval' } : { kind: 'done' },
        getThread: () => [], sleep: async () => {}, shouldStop: () => false,
        onEvent: (ev) => events.push(ev), maxTurns: 2,
    });
    assert.equal(r.reason, 'capped');
    assert.equal(r.turns, 2);
    assert.deepEqual(r.skipped, ['hermes-agent']);
    assert.equal(events.find((e) => e.kind === 'turn-skipped').reason, 'approval');
    const evTimeout = [];
    await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent'],
        sendOne: async () => ({ kind: 'timeout' }),
        getThread: () => [], sleep: async () => {}, shouldStop: () => false,
        onEvent: (ev) => evTimeout.push(ev), maxTurns: 1,
    });
    assert.match(evTimeout.find((e) => e.kind === 'turn-error').headline, /لم يصل رد الوكيل بعد/);
    const evLocal = [];
    await fns.runDialogue({
        topic: 'س', participants: ['hermes-agent'],
        sendOne: async () => ({ kind: 'local' }),
        getThread: () => [], sleep: async () => {}, shouldStop: () => false,
        onEvent: (ev) => evLocal.push(ev), maxTurns: 1,
    });
    assert.match(evLocal.find((e) => e.kind === 'turn-error').headline, /تعذّر التحقق من توفر الوكيل/);
});

/* ═══════════ (14) سطر الحالة ═══════════ */

test('(14) renderDialogueStatus: الأزرار + المؤلّف مفتوح أثناء الجريان (مداخلة المالك) + نص الدور والجولة ومهلة ميمو', () => {
    const els = seedEls();
    resetDlg({ running: true, current: 'hermes-agent', turns: 2, rounds: 1, topic: 'تنظيم المهام' });
    fns.renderDialogueStatus();
    assert.equal(els.dialogueStartBtn.hidden, true);
    assert.equal(els.dialogueStopBtn.hidden, false);
    assert.equal(els.dialogueStatus.hidden, false);
    assert.match(els.dialogueStatus.textContent, /دور Hermes Agent/);
    assert.match(els.dialogueStatus.textContent, /الجولة 1/);
    assert.match(els.dialogueStatus.textContent, /الدور 3\/30/);
    assert.match(els.dialogueStatus.textContent, /دقيقة أو دقيقتين/);
    assert.match(els.dialogueStatus.textContent, /يمكنك المشاركة من المؤلّف/);
    // المؤلّف مفتوح أثناء الجريان — المداخلة لا قفل المؤلّف (فرع UX).
    assert.equal(els.composerText.disabled, false);
    assert.equal(els.composerAgent.disabled, false);
    assert.equal(els.composerSend.disabled, false);
    assert.equal(els.dialogueJoinBtn.hidden, false);
    assert.equal(els.dialogueJoinHint.hidden, false);
    resetDlg({ running: false, turns: 4, rounds: 2, topic: 'تنظيم المهام' });
    fns.renderDialogueStatus();
    assert.equal(els.dialogueStartBtn.hidden, false);
    assert.equal(els.dialogueStopBtn.hidden, true);
    assert.equal(els.dialogueJoinBtn.hidden, true);
    assert.equal(els.dialogueJoinHint.hidden, true);
    assert.equal(els.composerText.disabled, false);
    assert.equal(els.composerSend.disabled, false);
    assert.match(els.dialogueStatus.textContent, /توقف النقاش — 4 دورًا في 2 جولة/);
});

/* ═══════════ (15) stopDialogue ═══════════ */

test('(15) stopDialogue: يضبط العلم فقط — الحلقة تنهي نفسها؛ وبلا نقاش لا شيء', () => {
    const els = seedEls();
    resetDlg({ running: true, stopRequested: false, topic: 'س' });
    fns.stopDialogue();
    assert.equal(globalThis.__dlgState.stopRequested, true);
    assert.equal(globalThis.__dlgState.running, true);
    assert.equal(els.dialogueStatus.textContent, 'جارٍ إيقاف النقاش…');
    resetDlg({ running: false, stopRequested: false });
    els.dialogueStatus.textContent = '';
    fns.stopDialogue();
    assert.equal(globalThis.__dlgState.stopRequested, false);
    assert.equal(els.dialogueStatus.textContent, '');
});

/* ═══════════ (16) فحوص سلكية ═══════════ */

test('(16) سلكية: الأزرار + سطر الحالة + CSS + ربط init + مداخلة المالك + حدّا الأمان + بلا إجراء runtime جديد للنقاش', () => {
    const html = pageHtml();
    for (const id of ['dialogueStartBtn', 'dialogueStopBtn', 'dialogueStatus']) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(html.includes('ابدأ النقاش'));
    assert.ok(html.includes('أوقف النقاش'));
    const css = pageCss();
    for (const cls of ['.hub-msg-detail', '.hub-msg--error', '.hub-dialogue-stop', '.hub-dialogue-status']) assert.ok(css.includes(cls), cls);
    const js = pageJs();
    assert.ok(js.includes(`$('dialogueStartBtn').addEventListener('click'`));
    assert.ok(js.includes(`$('dialogueStopBtn').addEventListener('click'`));
    // المؤلّف لم يعد مقفلًا أثناء النقاش (فرع agent-hub-ux-export-rename):
    // الحارس القديم «أوقف النقاش أولاً لإرسال رسالة» زال، وحلّت محله مداخلة
    // المالك — sendComposer يسجّل الرسالة في الخيط المشترك أثناء الجريان.
    assert.equal(js.includes('أوقف النقاش أولاً لإرسال رسالة'), false, 'حارس قفل المؤلّف القديم ما زال موجودًا');
    assert.ok(js.includes('if (dialogueState.running) {'), 'فرع الجريان في sendComposer مفقود');
    assert.ok(js.includes('recordSharedOwnerMessage({ sessionId, recipientKeys: fan.live, text, nonce })') || js.includes('interject:'), 'مداخلة المالك لا تسجَّل في الخيط المشترك');
    assert.ok(js.includes(`$('dialogueJoinBtn').addEventListener('click'`), 'زر «شارك في النقاش» غير موصول');
    assert.ok(js.includes('sendBtn.disabled = composerSending;'), 'زر الإرسال ما زال يُقفل مع حالة النقاش');
    assert.ok(js.includes('outcome = await runDialogue({'));
    assert.match(js, /const DIALOGUE_MAX_TURNS = 30;/);
    assert.match(js, /const DIALOGUE_MAX_CONSECUTIVE_FAILURES = 3;/);
    assert.equal(runtimeJs().includes('dialogue'), false);
    // عرض الخطأ يمر بالمُعرِّف في المواقع الثلاثة (مؤلّف/ميمو/غير ميمو).
    assert.ok(js.includes('const mapped = describeProviderError(result.message'));
    assert.ok(js.includes(`pushMessage(target, 'error', action ? `));
    assert.ok(js.includes('hub-msg-detail'));
    // لا نص خام كعنوان: النص القديم الجاهز ما زال غائبًا.
    assert.equal(js.includes('لا يوجد وكيل متصل فعلياً للرد'), false);
});
