/**
 * agent-hub-ux-export-rename.test.mjs — فرع UX: تصدير المحادثة + إعادة
 * تسمية الوكلاء + مشاركة المالك في النقاش + مزوّد يختفي أثناء النقاش +
 * فكّ ازدحام مساحة التعاون.
 *
 * النمط: نفس نمط agent-hub-chat-live.test.mjs — الدوال الحقيقية المستخرَجة
 * من agent-hub.js نفسه (استخراج نصي + new Function)؛ ومعالج rename_agent
 * الحقيقي من handlers.js ضد قاعدة بيانات وهمية صغيرة في الذاكرة.
 *
 * 1) التصدير: Markdown + JSON (المتحدث + الوقت + الترتيب)، واسم الملف
 *    يعرّف الجلسة والتاريخ، والخيط الفارغ صادق، والفشل لا ينزّل ملفًا.
 * 2) exportWorkspaceConversation: يقرأ list_messages من الخادم فعلًا
 *    (لا الحالة المحلية وحدها)؛ وبلا جلسة أو فشل خادم لا ملف.
 * 3) rename_agent (خادم): مالك فقط، تحقق الاسم، الـ slug والـ id لا
 *    يُمسَّان، سجل تدقيق agent.renamed، والرد بلا أعمدة حساسة.
 * 4) إعادة التسمية (واجهة): تحقق + قائمة جديدة بلا طفرة + حلّ الاسم في
 *    كل موضع، وأزرار التسمية موصولة، وخطأ «action غير معروف» صريح
 *    (الدالة v7 بلا الإجراء حتى إعادة النشر بعد الدمج).
 * 5) مداخلة المالك: رسالته في سياق الدور التالي، وعدّ الأدوار/الجولات
 *    لا يُلمَس، والإيقاف ما زال يعمل، ودور ميمو الجاري لا يُسقِطها.
 * 6) مزوّد يختفي (ChatGPT حُذف حيًا): يُستبعَد من المروحة والمؤلّف،
 *    ودوره في الحلقة يُتخطّى بلا عدّ فشل وبلا إيقاف وبلا رمي.
 * 7) التخطيط: مقاسات جديدة في CSS + الأزرار الجديدة في HTML + ألوان
 *    خارج اللوحة أُزيلت (بنفسجي/كهرماني كشارة متحدث، أخضر كفقاعة نظام،
 *    ‎#fff صريح) + بلا نص عرض/بذور.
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
const BASE_PRELUDE = `
const AGENT_NAME = { human: 'أنت (المالك)', 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي', 'muse-assistant': 'ميمو — المساعد الداخلي', chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' };
const SHARED_FANOUT_KEYS = ['hermes-agent', 'mimo', 'chatgpt', 'muse', 'claude'];
const SHARED_UNAVAILABLE_REASON_LABEL = { 'hermes-unknown': 'تعذّر التحقق من توفره', 'hermes-unregistered': 'غير مسجّل في سجل الوكلاء', 'hermes-no-key': 'بلا مفتاح محفوظ', 'hermes-down': 'متعذّر الوصول إليه الآن', 'mimo-unknown': 'تعذّر التحقق من التفعيل', 'mimo-unavailable': 'حساب المالك غير مفعّل لخدمة ميمو', 'provider-not-configured': 'غير مُكوَّن بعد', 'local-orchestrator': 'المنسّق لا ينفّذ عبر مزوّد', 'local-unknown-target': 'هدف غير معروف' };
const DIALOGUE_MAX_TURNS = 30;
const DIALOGUE_MAX_CONSECUTIVE_FAILURES = 3;
`;
function evalFns(src, names, prelude = BASE_PRELUDE) {
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    return new Function(`${prelude}${body}\nreturn { ${names.join(', ')} };`)();
}

const fns = evalFns(pageJs(), [
    'conversationExportFilename', 'buildConversationExportMarkdown', 'buildConversationExportJson',
    'mapSessionEnvelopeToMessage',
    'validateAgentName', 'renameAgentInList', 'agentDisplayName', 'renameAgentOnServer',
    'chatAgentIntegrationId', 'hermesCardStatus', 'chatTargetAvailability',
    'integrationIsLive', 'mimoAvailability', 'sharedFanOutTargets',
    'looksRawProviderError', 'describeProviderError',
    'buildDialogueTurnPrompt', 'dialogueNextSpeaker',
    'dialogueStoppedError', 'isDialogueStoppedError', 'runDialogue',
    'buildRuntimeBody', 'runtimeErrorNote',
]);

/* ── (1) تنسيق التصدير ── */
const THREAD = [
    { from: 'human', type: 'normal', taskId: '', at: '2026-12-03 17:00', text: 'ما رأيكم في خطة الإطلاق؟' },
    { from: 'hermes-agent', type: 'normal', taskId: 'task-1', at: '2026-12-03 17:01', text: 'الخطة جاهزة للمراجعة.' },
    { from: 'mimo', type: 'normal', taskId: '', at: '2026-12-03 17:03', text: 'أوافق — مع ملاحظة على التوقيت.' },
];

test('(1) Markdown: المتحدث + الوقت + الترتيب كما في الخيط، بلا اختراع', () => {
    const md = fns.buildConversationExportMarkdown({ sessionId: 'sess-abcdef01', sessionTitle: 'نقاش الإطلاق', messages: THREAD, names: { 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي' } });
    assert.match(md, /# نقاش الإطلاق/);
    assert.match(md, /معرّف الجلسة: sess-abcdef01/);
    assert.match(md, /عدد الرسائل: 3/);
    const i1 = md.indexOf('## 1. أنت (المالك) — 2026-12-03 17:00');
    const i2 = md.indexOf('## 2. Hermes Agent — 2026-12-03 17:01');
    const i3 = md.indexOf('## 3. ميمو — المساعد الداخلي — 2026-12-03 17:03');
    assert.ok(i1 !== -1 && i2 !== -1 && i3 !== -1, 'عناوين الرسائل الثلاث مفقودة');
    assert.ok(i1 < i2 && i2 < i3, 'ترتيب الرسائل في الملف ليس ترتيب الخيط');
    assert.ok(md.indexOf('ما رأيكم في خطة الإطلاق؟') < md.indexOf('الخطة جاهزة للمراجعة.'));
    assert.ok(md.indexOf('الخطة جاهزة للمراجعة.') < md.indexOf('أوافق — مع ملاحظة على التوقيت.'));
});

test('(1) JSON: نفس الرسائل والترتيب بهيكل آلي قابل للتحليل', () => {
    const out = JSON.parse(fns.buildConversationExportJson({ sessionId: 'sess-abcdef01', sessionTitle: 'نقاش الإطلاق', messages: THREAD, names: { 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي' } }));
    assert.equal(out.session_id, 'sess-abcdef01');
    assert.equal(out.message_count, 3);
    assert.deepEqual(out.messages.map((m) => m.index), [1, 2, 3]);
    assert.deepEqual(out.messages.map((m) => m.from), ['human', 'hermes-agent', 'mimo']);
    assert.deepEqual(out.messages.map((m) => m.speaker), ['أنت (المالك)', 'Hermes Agent', 'ميمو — المساعد الداخلي']);
    assert.deepEqual(out.messages.map((m) => m.at), ['2026-12-03 17:00', '2026-12-03 17:01', '2026-12-03 17:03']);
    assert.equal(out.messages[1].task_id, 'task-1');
    assert.equal(out.messages[0].text, 'ما رأيكم في خطة الإطلاق؟');
});

test('(1) الخيط الفارغ صادق: 0 رسائل بلا نص مختلق', () => {
    const md = fns.buildConversationExportMarkdown({ sessionId: 'sess-x', messages: [], names: {} });
    assert.match(md, /عدد الرسائل: 0/);
    assert.match(md, /لا رسائل في هذه الجلسة بعد/);
    const out = JSON.parse(fns.buildConversationExportJson({ sessionId: 'sess-x', messages: [] }));
    assert.equal(out.message_count, 0);
    assert.deepEqual(out.messages, []);
});

test('(1) اسم الملف يعرّف الجلسة والتاريخ والصيغة', () => {
    const d = new Date('2026-12-03T17:30:00');
    assert.equal(fns.conversationExportFilename('sess-abcdef01-xyz', 'md', d), 'agent-hub-session-sess-abc-20261203-1730.md');
    assert.equal(fns.conversationExportFilename('sess-abcdef01-xyz', 'json', d), 'agent-hub-session-sess-abc-20261203-1730.json');
    assert.match(fns.conversationExportFilename('sess-abcdef01', 'md'), /^agent-hub-session-sess-abc-\d{8}-\d{4}\.md$/);
});

/* ── (2) التصدير من الخيط الحقيقي على الخادم ── */
function makeExportFns(sessionStub) {
    const prelude = `${BASE_PRELUDE}
let workspaceSession = null;
const __sessionStub = ${JSON.stringify(sessionStub)};
function workspaceSessionFromStore() { return __sessionStub ? JSON.parse(JSON.stringify(__sessionStub)) : null; }
const __downloads = [];
function downloadTextFile(filename, content, mime) { __downloads.push({ filename, content, mime }); return true; }
`;
    const src = pageJs();
    const names = ['conversationExportFilename', 'buildConversationExportMarkdown', 'buildConversationExportJson', 'mapSessionEnvelopeToMessage', 'buildRuntimeBody', 'runtimeErrorNote', 'exportWorkspaceConversation'];
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    const factory = new Function(`${prelude}${body}\nreturn { __downloads, ${names.join(', ')} };`);
    const ctx = factory();
    // __downloads في الإغلاق هي المصفوفة نفسها التي تسجّل فيها التنزيلات.
    return { ctx, downloads: ctx.__downloads };
}

test('(2) التصدير يقرأ list_messages من الخادم — لا الحالة المحلية وحدها', async () => {
    const { ctx, downloads } = makeExportFns({ id: 'sess-abcdef01', title: 'نقاش الإطلاق' });
    const calls = [];
    const envelopes = [
        { sender_agent_key: 'orchestrator', recipient_agent_key: 'hermes-agent', message_type: 'agent.message', payload: { text: 'ما رأيكم في خطة الإطلاق؟' }, created_at: '2026-12-03T17:00:00Z', task_id: null },
        { sender_agent_key: 'hermes-agent', recipient_agent_key: 'orchestrator', message_type: 'agent.result', payload: { text: 'الخطة جاهزة للمراجعة.' }, created_at: '2026-12-03T17:01:00Z', task_id: 'task-1' },
        { sender_agent_key: 'muse-assistant', recipient_agent_key: 'orchestrator', message_type: 'agent.result', payload: { text: 'أوافق — مع ملاحظة على التوقيت.' }, created_at: '2026-12-03T17:03:00Z', task_id: null },
    ];
    const runtime = async (body) => { calls.push(body); return { data: { messages: envelopes }, error: null }; };
    const res = await ctx.exportWorkspaceConversation('md', { callRuntime: runtime });
    assert.equal(res.ok, true);
    assert.equal(res.messageCount, 3);
    assert.match(res.filename, /^agent-hub-session-sess-abc-\d{8}-\d{4}\.md$/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'list_messages');
    assert.equal(calls[0].session_id, 'sess-abcdef01');
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filename, res.filename);
    assert.match(downloads[0].content, /الخطة جاهزة للمراجعة/);
    assert.ok(downloads[0].content.indexOf('ما رأيكم') < downloads[0].content.indexOf('الخطة جاهزة'));
    // JSON من الخيط نفسه
    const resJson = await ctx.exportWorkspaceConversation('json', { callRuntime: runtime });
    assert.equal(resJson.ok, true);
    assert.match(resJson.filename, /\.json$/);
    const parsed = JSON.parse(downloads[1].content);
    assert.equal(parsed.message_count, 3);
    assert.equal(parsed.messages[2].speaker, 'ميمو — المساعد الداخلي');
});

test('(2) بلا جلسة أو فشل خادم: لا ملف إطلاقًا', async () => {
    const { ctx, downloads } = makeExportFns(null);
    const res = await ctx.exportWorkspaceConversation('md', { callRuntime: async () => ({ data: { messages: [] }, error: null }) });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'no-session');
    assert.equal(downloads.length, 0);
    const { ctx: ctx2, downloads: dl2 } = makeExportFns({ id: 'sess-abcdef01', title: 'نقاش' });
    const res2 = await ctx2.exportWorkspaceConversation('md', { callRuntime: async () => ({ data: null, error: 'تعذّر الوصول إلى الخادم' }) });
    assert.equal(res2.ok, false);
    assert.equal(res2.reason, 'server');
    assert.equal(dl2.length, 0);
});

/* ── (3) rename_agent على الخادم ── */
class RenameFakeQuery {
    constructor(db, table) {
        this.db = db; this.table = table;
        this.filters = []; this.op = null; this.patch = null; this.insertRows = null;
    }
    select() { if (!this.op) this.op = 'select'; return this; }
    insert(rows) { this.op = 'insert'; this.insertRows = Array.isArray(rows) ? rows : [rows]; return this; }
    update(patch) { this.op = 'update'; this.patch = patch; return this; }
    eq(c, v) { this.filters.push([c, v]); return this; }
    rows() { return this.db.tables[this.table] || (this.db.tables[this.table] = []); }
    matches(row) { return this.filters.every(([c, v]) => row[c] === v); }
    async maybeSingle() {
        // نسخة من الصف (كما يعيد Supabase صفًا جديدًا كل مرة) — وإلا طفرة
        // التحديث اللاحقة غيّرت «القديم» في يد المعالج.
        const found = this.rows().filter((r) => this.matches(r))[0];
        return { data: found ? { ...found } : null, error: null };
    }
    async single() {
        if (this.op === 'insert') {
            const row = { id: `id-${Math.random().toString(36).slice(2, 8)}`, created_at: new Date().toISOString(), ...this.insertRows[0] };
            this.rows().push(row);
            return { data: row, error: null };
        }
        const rows = this.rows().filter((r) => this.matches(r));
        if (!rows.length) return { data: null, error: { message: 'No rows found', code: 'PGRST116' } };
        return { data: rows[0], error: null };
    }
    then(resolve) {
        if (this.op === 'insert') {
            const out = this.insertRows.map((r) => {
                const row = { id: `id-${Math.random().toString(36).slice(2, 8)}`, created_at: new Date().toISOString(), ...r };
                this.rows().push(row);
                return row;
            });
            resolve({ data: out, error: null });
        } else if (this.op === 'update') {
            const rows = this.rows().filter((r) => this.matches(r));
            for (const r of rows) Object.assign(r, this.patch);
            resolve({ data: rows, error: null });
        } else {
            resolve({ data: this.rows().filter((r) => this.matches(r)), error: null });
        }
    }
}
function makeRenameDb() {
    const db = { tables: {} };
    db.from = (table) => new RenameFakeQuery(db, table);
    (db.tables.ai_agents ||= []).push({
        id: 'agent-uuid-1', slug: 'hermes-agent', name: 'Hermes Agent',
        api_key_encrypted: 'SECRET-NEVER-RETURNED', enabled: true, status: 'running',
    });
    (db.tables.ai_agents ||= []).push({
        id: 'agent-uuid-2', slug: 'muse-assistant', name: 'ميمو — المساعد الداخلي',
        api_key_encrypted: 'SECRET-NEVER-RETURNED', enabled: true, status: 'running',
    });
    return db;
}
function makeRenameDeps(db, caller) {
    return { adminClient: db, caller, nowMs: () => Date.parse('2026-12-03T10:00:00.000Z'), random: () => 0.5, newId: () => 'id-x' };
}

test('(3) rename_agent معلن (الإجمالي 40) وموجَّه في الموجّه', () => {
    assert.ok(HUB_RUNTIME_ACTIONS.includes('rename_agent'), 'rename_agent معلن');
    assert.equal(HUB_RUNTIME_ACTIONS.length, 40);
    assert.match(runtimeJs(), /case "rename_agent": return await handleRenameAgent\(deps, body\);/);
});

test('(3) المالك يعيد التسمية بالـ slug: الاسم يتغير والـ slug والـ id كما هما + تدقيق', async () => {
    const db = makeRenameDb();
    const r = await handleHubRuntime(makeRenameDeps(db, { userId: 'owner-1', isAdmin: true }), { action: 'rename_agent', agent_key: 'hermes-agent', name: 'هيرمس المنفذ' });
    assert.equal(r.status, 200);
    assert.equal(r.json.agent.name, 'هيرمس المنفذ');
    assert.equal(r.json.agent.slug, 'hermes-agent');
    assert.equal(r.json.agent.id, 'agent-uuid-1');
    assert.equal(db.tables.ai_agents[0].name, 'هيرمس المنفذ');
    assert.equal(db.tables.ai_agents[0].slug, 'hermes-agent');
    const audit = (db.tables.ai_agent_activity || []).find((a) => a.action === 'agent.renamed');
    assert.ok(audit, 'سجل التدقيق agent.renamed مفقود');
    assert.equal(audit.details.old_name, 'Hermes Agent');
    assert.equal(audit.details.new_name, 'هيرمس المنفذ');
    assert.equal(audit.details.slug, 'hermes-agent');
    assert.equal(r.json.agent.api_key_encrypted, undefined, 'الرد كشف عمودًا حساسًا');
    assert.equal(JSON.stringify(r.json).includes('SECRET-NEVER-RETURNED'), false, 'الرد كشف سرًا');
});

test('(3) إعادة التسمية بالـ agent_id تعمل؛ والاسم نفسه لا يكتب', async () => {
    const db = makeRenameDb();
    const r = await handleHubRuntime(makeRenameDeps(db, { userId: 'owner-1', isAdmin: true }), { action: 'rename_agent', agent_id: 'agent-uuid-2', name: 'ميمو' });
    assert.equal(r.status, 200);
    assert.equal(r.json.agent.slug, 'muse-assistant');
    assert.equal(r.json.agent.name, 'ميمو');
    const same = await handleHubRuntime(makeRenameDeps(db, { userId: 'owner-1', isAdmin: true }), { action: 'rename_agent', agent_key: 'hermes-agent', name: 'Hermes Agent' });
    assert.equal(same.status, 200);
    assert.equal(same.json.unchanged, true);
});

test('(3) تحقق الإدخال: بلا هوية 401، غير مالك 403، اسم فارغ/طويل/غير موجود 400/404', async () => {
    const db = makeRenameDb();
    const noAuth = await handleHubRuntime(makeRenameDeps(db, null), { action: 'rename_agent', agent_key: 'hermes-agent', name: 'س' });
    assert.equal(noAuth.status, 401);
    const notAdmin = await handleHubRuntime(makeRenameDeps(db, { userId: 'user-9', isAdmin: false }), { action: 'rename_agent', agent_key: 'hermes-agent', name: 'س' });
    assert.equal(notAdmin.status, 403);
    for (const body of [
        { action: 'rename_agent', agent_key: 'hermes-agent', name: '   ' },
        { action: 'rename_agent', agent_key: 'hermes-agent', name: 'س'.repeat(101) },
        { action: 'rename_agent', agent_key: 'hermes-agent', name: 'اسم\u0001خفي' },
        { action: 'rename_agent', name: 'س' },
    ]) {
        const r = await handleHubRuntime(makeRenameDeps(db, { userId: 'owner-1', isAdmin: true }), body);
        assert.equal(r.status, 400, JSON.stringify(body));
    }
    const missing = await handleHubRuntime(makeRenameDeps(db, { userId: 'owner-1', isAdmin: true }), { action: 'rename_agent', agent_key: 'no-such-agent', name: 'س' });
    assert.equal(missing.status, 404);
});

/* ── (4) إعادة التسمية في الواجهة ── */
test('(4) التحقق المحلي للاسم + قائمة جديدة بلا طفرة + الـ slug سليم', () => {
    assert.deepEqual(fns.validateAgentName('  هيرمس المنفذ  '), { ok: true, name: 'هيرمس المنفذ' });
    assert.equal(fns.validateAgentName('   ').ok, false);
    assert.equal(fns.validateAgentName('').ok, false);
    assert.equal(fns.validateAgentName('س'.repeat(101)).ok, false);
    assert.equal(fns.validateAgentName('س'.repeat(100)).ok, true);
    assert.equal(fns.validateAgentName('اسم\u0001خفي').ok, false);
    const agents = [
        { id: 'hermes-agent', slug: 'hermes-agent', name: 'Hermes Agent' },
        { id: 'mimo', slug: 'muse-assistant', name: 'ميمو — المساعد الداخلي' },
    ];
    const renamed = fns.renameAgentInList(agents, 'hermes-agent', 'هيرمس المنفذ');
    assert.equal(renamed[0].name, 'هيرمس المنفذ');
    assert.equal(renamed[0].slug, 'hermes-agent');
    assert.equal(renamed[0].id, 'hermes-agent');
    assert.equal(renamed[1].name, 'ميمو — المساعد الداخلي');
    assert.equal(agents[0].name, 'Hermes Agent', 'القائمة الأصلية طُفِرت');
    assert.deepEqual(fns.renameAgentInList(agents, 'no-such', 'س'), agents);
});

test('(4) حلّ الاسم في كل موضع: من القائمة المسماة أولًا ثم الافتراضي', () => {
    const agents = [{ id: 'hermes-agent', slug: 'hermes-agent', name: 'هيرمس المنفذ' }];
    const fallback = { 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي' };
    assert.equal(fns.agentDisplayName('hermes-agent', agents, fallback), 'هيرمس المنفذ');
    assert.equal(fns.agentDisplayName('mimo', agents, fallback), 'ميمو — المساعد الداخلي');
    assert.equal(fns.agentDisplayName('muse-assistant', [{ id: 'mimo', slug: 'muse-assistant', name: 'ميمو الجديد' }], fallback), 'ميمو الجديد');
    assert.equal(fns.agentDisplayName('ghost', agents, fallback), 'ghost');
});

test('(4) أزرار التسمية في البطاقات والمشاركين + المودال + تدهور صادق قبل إعادة النشر', async () => {
    const js = pageJs();
    assert.ok(js.includes('data-agent-rename='), 'زر إعادة التسمية في البطاقات مفقود');
    assert.ok(js.includes('data-participant-rename='), 'زر إعادة التسمية في المشاركين مفقود');
    assert.ok(js.includes('function openRenameAgentDialog('), 'مودال إعادة التسمية مفقود');
    assert.ok(js.includes('renameAgentSave'), 'زر حفظ الاسم مفقود');
    assert.ok(js.includes('إجراء rename_agent غير منشور على الخادم بعد'), 'رسالة عدم النشر الصادقة مفقودة');
    assert.ok(js.includes("realAgents = renameAgentInList(realAgents, a.slug, res.agent.name);"), 'تحديث القائمة المحلية بعد النجاح مفقود');
    assert.ok(js.includes('renderParticipants();') && js.includes('renderTimeline();'), 'إعادة العرض في كل المواضع مفقودة');
    // «action غير معروف» من خادم v7 → notDeployed صحيح وبلا نجاح وهمي.
    const notDeployed = await fns.renameAgentOnServer({
        agentKey: 'hermes-agent', newName: 'هيرمس',
        callRuntime: async () => ({ data: null, error: 'action غير معروف. المتاح: create_task | execute' }),
    });
    assert.equal(notDeployed.ok, false);
    assert.equal(notDeployed.notDeployed, true);
    const ok = await fns.renameAgentOnServer({
        agentKey: 'hermes-agent', newName: 'هيرمس',
        callRuntime: async () => ({ data: { agent: { id: 'agent-uuid-1', slug: 'hermes-agent', name: 'هيرمس' } }, error: null }),
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.agent.name, 'هيرمس');
});

/* ── (5) مداخلة المالك في النقاش ── */
test('(5) رسالة المالك تدخل سياق الدور التالي (آخر 10) — لا تُسقَط', () => {
    const thread = [
        { from: 'hermes-agent', type: 'normal', text: 'الخطة جاهزة.' },
        { from: 'human', type: 'normal', text: 'ركّزوا على التكلفة أولًا.' },
        { from: 'mimo', type: 'normal', text: 'التكلفة تحت السيطرة.' },
    ];
    const prompt = fns.buildDialogueTurnPrompt({ topic: 'الإطلاق', thread, speakerKey: 'hermes-agent', prevKey: 'mimo' });
    assert.match(prompt, /ركّزوا على التكلفة أولًا/);
    assert.match(prompt, /الخطة جاهزة/);
    assert.match(prompt, /رد على آخر ما قاله ميمو/);
});

test('(5) الحلقة: مداخلة بين دورين تُقرأ في الدور التالي + العدّ كما هو + الإيقاف يعمل', async () => {
    const thread = [];
    const prompts = [];
    const events = [];
    let stop = false;
    const sendOne = async (key, prompt) => {
        prompts.push({ key, prompt });
        thread.push({ from: key, type: 'normal', text: `رد ${key}` });
        return { kind: 'reply', reply: `رد ${key}`, taskId: '' };
    };
    const getThread = () => thread.slice();
    // مداخلة المالك بعد الدور الأول — قبل بناء موجه الدور الثاني.
    let injected = false;
    const sendOneWithInterjection = async (key, prompt, t, sleep) => {
        const r = await sendOne(key, prompt);
        if (!injected) {
            injected = true;
            thread.push({ from: 'human', type: 'normal', text: 'ركّزوا على التكلفة أولًا.' });
        }
        return r;
    };
    const outcome = await runDialogueShim({ sendOne: sendOneWithInterjection, getThread, prompts, events, shouldStop: () => stop });
    assert.equal(outcome.turns, 2, 'الأدوار تُعَدّ للوكلاء فقط — المداخلة ليست دورًا');
    assert.equal(outcome.rounds, 1);
    assert.equal(outcome.reason, 'capped');
    assert.match(prompts[1].prompt, /ركّزوا على التكلفة أولًا/, 'الدور الثاني لم يقرأ مداخلة المالك');
    assert.doesNotMatch(prompts[0].prompt, /ركّزوا على التكلفة/, 'المداخلة ظهرت في دور سابق لها');
    // الإيقاف بعد المداخلة يوقف الحلقة مع حفظ ما اكتمل.
    const outcome2 = await runDialogueShim({
        sendOne: async (key, prompt) => {
            prompts.push({ key, prompt });
            stop = true;
            return { kind: 'reply', reply: 'رد', taskId: '' };
        },
        getThread: () => [], prompts: [], events: [],
        shouldStop: () => stop,
    });
    assert.equal(outcome2.reason, 'stopped');
    assert.equal(outcome2.turns, 1, 'الدور المكتمل يُحتسَب قبل الإيقاف');
    void events;
    async function runDialogueShim(opts) {
        return fns.runDialogue({
            topic: 'الإطلاق', participants: ['hermes-agent', 'mimo'], sessionId: 'sess-1', nonce: 'n1',
            sendOne: opts.sendOne, getThread: opts.getThread,
            sleep: async () => {}, shouldStop: opts.shouldStop,
            onEvent: (ev) => opts.events.push(ev),
            maxTurns: 2,
        });
    }
});

test('(5) دور ميمو الجاري لا يُسقِط المداخلة: تُسجَّل وتُقرأ في الدور الذي بعده', async () => {
    // محاكاة: دور ميمو يستغرق (turnSleep)؛ أثناءه تصل مداخلة المالك إلى
    // الخيط؛ الدور التالي (Hermes) يبني موجهه من الخيط الحي فيجدها.
    const thread = [{ from: 'hermes-agent', type: 'normal', text: 'الخطة جاهزة.' }];
    const prompts = [];
    let interjected = false;
    const outcome = await fns.runDialogue({
        topic: 'الإطلاق', participants: ['mimo', 'hermes-agent'], sessionId: 'sess-1', nonce: 'n1',
        sendOne: async (key, prompt, t, turnSleep) => {
            prompts.push({ key, prompt });
            if (key === 'mimo') {
                // أثناء استطلاع ميمو: مداخلة المالك تصل إلى الخيط.
                await turnSleep(1);
                thread.push({ from: 'human', type: 'normal', text: 'أضيفوا بند التكلفة.' });
                return { kind: 'done' };
            }
            return { kind: 'reply', reply: 'رد Hermes', taskId: '' };
        },
        getThread: () => thread.slice(),
        sleep: async () => {},
        shouldStop: () => false,
        onEvent: () => {},
        maxTurns: 2,
    });
    assert.equal(outcome.turns, 2);
    assert.equal(outcome.reason, 'capped');
    assert.match(prompts[1].prompt, /أضيفوا بند التكلفة/, 'دور Hermes التالي لم يقرأ المداخلة');
});

/* ── (6) مزوّد يختفي أثناء النقاش ── */
test('(6) ChatGPT بلا تكامل حي: خارج المروحة والمؤلّف، بسبب صريح، بلا رمي', () => {
    const noOpenAi = [];
    assert.equal(fns.chatTargetAvailability('chatgpt', { hermesStatus: null, drafts: {}, mimoStatus: null, integrations: noOpenAi }).live, false);
    assert.equal(fns.chatTargetAvailability('chatgpt', { hermesStatus: null, drafts: {}, mimoStatus: null, integrations: noOpenAi }).reason, 'provider-not-configured');
    const fan = fns.sharedFanOutTargets({ hermesStatus: { available: true, agent: { has_key: true }, health: { ok: true } }, drafts: {}, mimoStatus: { available: true }, integrations: noOpenAi });
    assert.deepEqual(fan.live, ['hermes-agent', 'mimo']);
    assert.ok(fan.unavailable.some((u) => u.key === 'chatgpt' && u.reason === 'provider-not-configured'));
    // composerTargets يبني الخيارات من التكاملات الحية فقط (سلكيًا).
    const js = pageJs();
    assert.ok(js.includes('if (integrationIsLive(serverIntegrations, p.integration) || hasHubServerPointer(drafts[p.integration]))'), 'المؤلّف ما زال يعرض مزودًا بلا تكامل حي');
    assert.equal(fns.integrationIsLive(noOpenAi, 'openai'), false);
});

test('(6) الحلقة تتخطى المختفي بلا عدّ فشل وبلا إيقاف وبلا رمي', async () => {
    const events = [];
    const outcome = await fns.runDialogue({
        topic: 'الإطلاق', participants: ['chatgpt', 'hermes-agent', 'mimo'], sessionId: 'sess-1', nonce: 'n1',
        sendOne: async (key) => {
            if (key === 'chatgpt') return { kind: 'local', reason: 'provider-not-configured' };
            return { kind: 'reply', reply: `رد ${key}`, taskId: '' };
        },
        getThread: () => [],
        sleep: async () => {},
        shouldStop: () => false,
        onEvent: (ev) => events.push(ev),
        maxTurns: 2,
    });
    assert.equal(outcome.reason, 'capped');
    assert.equal(outcome.turns, 2, 'دورا Hermes وميمو فقط يُحتسَبان (التخطّي لا يستهلك دورًا)');
    assert.deepEqual(outcome.skipped, ['chatgpt']);
    const skippedEv = events.find((e) => e.kind === 'turn-skipped' && e.key === 'chatgpt');
    assert.ok(skippedEv, 'حدث تخطٍّ للمختفي مفقود');
    assert.equal(skippedEv.reason, 'vanished');
    assert.equal(events.filter((e) => e.kind === 'turn-error').length, 0, 'المختفي عُدّ خطأً بدل تخطٍّ');
    // الملاحظة الصادقة في startDialogue تسمّي المغادر.
    assert.ok(pageJs().includes('لم يعد مهيأً (حُذف تكامله) فتُخطّى دوره'), 'ملاحظة المغادرة الصادقة مفقودة');
});

/* ── (7) التخطيط والألوان والأزرار ── */
test('(7) الخط الزمني أطول وأوسع والمؤلّف أكبر وتباعد الرسائل أكبر', () => {
    const css = pageCss();
    assert.match(css, /\.hub-timeline\s*\{[^}]*min-block-size:\s*34rem;/);
    assert.match(css, /\.hub-timeline\s*\{[^}]*max-block-size:\s*calc\(100vh - 21rem\);/);
    assert.match(css, /\.hub-timeline\s*\{[^}]*gap:\s*var\(--sp-4\);/);
    assert.match(css, /\.hub-msg\s*\{[^}]*padding:\s*var\(--sp-4\);/);
    assert.match(css, /\.hub-msg\s*\{[^}]*font-size:\s*var\(--fs-md\);/);
    assert.match(css, /\.hub-msg p\s*\{[^}]*max-width:\s*68ch;/);
    assert.match(css, /#composerText\s*\{[^}]*min-block-size:\s*3\.25rem;/);
    assert.match(css, /#composerText\s*\{[^}]*font-size:\s*var\(--fs-md\);/);
    assert.match(css, /\.hub-workspace\s*\{[^}]*align-items:\s*stretch;/);
});

test('(7) ألوان خارج اللوحة أُزيلت: لا بنفسجي ولا كهرماني كشارة متحدث، ولا أخضر كفقاعة، ولا hex صريح', () => {
    const css = pageCss();
    assert.doesNotMatch(css, /--color-purple/, 'بنفسجي ما زال في أنماط المركز');
    assert.doesNotMatch(css, /#fff/, 'hex صريح ما زال في الملف (قاعدة «لا hex»)');
    assert.doesNotMatch(css, /\.hub-msg--chatgpt\s*\{[^}]*--color-warning/, 'شارة ChatGPT ما زالت كهرمانية');
    assert.doesNotMatch(css, /\.hub-msg--claude\s*\{[^}]*--on-warning/, 'شارة Claude ما زالت توكن نص-على-تحذير');
    assert.doesNotMatch(css, /\.hub-msg--orchestrator\s*\{[^}]*tint-success/, 'فقاعة المنسّق ما زالت خضراء');
    assert.doesNotMatch(css, /\.hub-agent-icon--claude\s*\{[^}]*tint-warning/, 'أيقونة Claude ما زالت كهرمانية');
    assert.doesNotMatch(css, /\.hub-agent-icon--orchestrator\s*\{[^}]*tint-success/, 'أيقونة المنسّق ما زالت خضراء');
    assert.doesNotMatch(css, /\.hub-flow-node--decision\s*\{[^}]*tint-success/, 'عقدة القرار ما زالت خضراء');
    // الشارات الجديدة من عائلة الـ teal، والأحمر الدلالي باقٍ للأخطاء/الإيقاف فقط.
    assert.match(css, /\.hub-msg--chatgpt\s*\{[^}]*--color-accent-soft/);
    assert.match(css, /\.hub-msg--muse\s*\{[^}]*--color-accent\)/);
    assert.match(css, /\.hub-msg--orchestrator\s*\{[^}]*tint-accent/);
    assert.match(css, /\.hub-msg--error\s*\{[^}]*--color-danger/);
    assert.match(css, /\.hub-dialogue-stop\s*\{[^}]*--color-danger/);
    assert.match(css, /\.hub-participant\.is-online \.hub-dot\s*\{[^}]*--color-success/, 'نقطة «متصل» الخضراء الدلالية يجب أن تبقى');
});

test('(7) الأزرار الجديدة في HTML وموصولة في JS', () => {
    const html = pageHtml();
    for (const id of ['exportMdBtn', 'exportJsonBtn', 'dialogueJoinBtn', 'dialogueJoinHint']) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(html.includes('تصدير المحادثة (Markdown)'));
    assert.ok(html.includes('تصدير المحادثة (JSON)'));
    assert.ok(html.includes('شارك في النقاش'));
    const js = pageJs();
    assert.ok(js.includes(`$('exportMdBtn').addEventListener('click'`));
    assert.ok(js.includes(`$('exportJsonBtn').addEventListener('click'`));
    assert.ok(js.includes(`$('dialogueJoinBtn').addEventListener('click'`));
    assert.ok(js.includes('function exportWorkspaceConversation('));
    assert.ok(js.includes("buildRuntimeBody('list_messages', { session_id: session.id })"), 'التصدير لا يقرأ list_messages');
    // المؤلّف مفتوح أثناء الجريان سلكيًا.
    assert.ok(js.includes('if (textEl) textEl.disabled = false;'), 'حقل المؤلّف ما زال يُقفل أثناء النقاش');
    assert.ok(js.includes('if (joinHint) joinHint.hidden = !dialogueState.running;'), 'تلميح المشاركة غير موصول بحالة النقاش');
});

test('(7) بلا نص عرض/بذور في ملفات الفرع', () => {
    for (const [label, src] of [['HTML', pageHtml()], ['CSS', pageCss()], ['JS', pageJs()], ['handlers', runtimeJs()]]) {
        assert.equal(src.includes('نسخة عرض أولى'), false, label);
        assert.equal(src.includes('متصل (تجريبي)'), false, label);
        assert.equal(src.includes('SEED_'), false, label);
    }
});
