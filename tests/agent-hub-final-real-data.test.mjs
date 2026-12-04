/**
 * agent-hub-final-real-data.test.mjs — اختبارات النسخة النهائية (بيانات حقيقية فقط).
 *
 * 1) دوال الواجهة الخالصة الجديدة: mapRealAgent + integrationIsLive +
 *    integrationCardStatus + displayAgent (تراكبات Hermes/ميمو/Meta).
 * 2) loadAgents مع مدير وهمي محقون: نجاح يعيّن الصفوف، وفشل يعرض خطأً صادقًا.
 * 3) renderTasks: تحميل / خطأ / فراغ / صفوف + عدّ + تصفية.
 * 4) list_integrations في handlers.js ضد قاعدة بيانات وهمية: عزل المالك،
 *    تصفية المزوّد، وبلا أي سر في الرد.
 * 5) فحوصات سلكية ثابتة: لا بانر عرض ولا بذور ولا لوحات مكررة في HTML/JS.
 *
 * بلا أي نداء حي وبلا مفاتيح: كل الأسرار هنا وهمية. esc/table/stateBlock
 * نُسخ مطابقة محلية لأن owner-page.js غير قابل للاستيراد في Node
 * (يستورد /api-config.js بمسار مطلق).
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
const pageHtml = () => read('owner/agents.html');
// قسم المركز وحده داخل الصفحة الموحّدة — فحوص «بلا عرض تجريبي» تخصّ
// المركز: قسم الوكلاء يحوي بانر «وضع تجريبي محلي» قديمًا (يظهر فقط حين
// تكون agent-manager غير منشورة) فلا يشمله الفحص.
const hubSectionHtml = () => {
    const html = pageHtml();
    return html.slice(html.indexOf('id="agentsTab-hub"'), html.indexOf('id="pageStatus"'));
};

/* ── أدوات استخراج (نفس نمط باقي مجموعات Agent Hub) ── */

function extractFunction(src, name) {
    let start = src.indexOf(`function ${name}(`);
    assert.ok(start !== -1, `الدالة ${name} مفقودة من المصدر`);
    if (src.slice(Math.max(0, start - 6), start) === 'async ') start -= 6; // تحتفظ بـ async
    let i = src.indexOf('(', start);
    let pdepth = 0;
    let quote = null;
    for (; i < src.length; i++) {
        const ch = src[i];
        if (quote) {
            if (ch === '\\') { i++; continue; }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
        if (ch === '(') pdepth++;
        if (ch === ')') { pdepth--; if (pdepth === 0) break; }
    }
    let depth = 0;
    i = src.indexOf('{', i);
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        if (src[i] === '}') { depth--; if (depth === 0) break; }
    }
    return src.slice(start, i + 1);
}

function extractConstValue(src, name) {
    const start = src.indexOf(`const ${name} = `);
    assert.ok(start !== -1, `الثابت ${name} مفقود من المصدر`);
    let i = start + `const ${name} = `.length;
    while (/\s/.test(src[i])) i++;
    const openers = { '[': ']', '{': '}', '(': ')' };
    const closers = new Set(Object.values(openers));
    const stack = [];
    let quote = null;
    let j = i;
    for (; j < src.length; j++) {
        const ch = src[j];
        if (quote) {
            if (ch === '\\') { j++; continue; }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
        if (openers[ch]) { stack.push(openers[ch]); continue; }
        if (closers.has(ch)) {
            const want = stack.pop();
            assert.equal(ch, want, `أقواس غير متوازنة في ${name}`);
            continue;
        }
        if (ch === ';' && stack.length === 0) break;
    }
    return src.slice(i, j);
}

const constFrom = (src, name) => new Function(`return (${extractConstValue(src, name)});`)();

function fnFrom(src, name, { fns = [], consts = [] } = {}) {
    const parts = [
        ...consts.map((c) => `const ${c} = ${extractConstValue(src, c)};`),
        ...fns.map((d) => extractFunction(src, d)),
        extractFunction(src, name),
    ];
    return new Function(`${parts.join('\n')}\nreturn ${name};`)();
}

// نسخ مطابقة من owner-page.js (esc + table + stateBlock) — للاختبار فقط.
const esc = (v) => String(v ?? '').replace(/[&<>\"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function table(cols, rows, render, { empty = 'لا صفوف مطابقة.' } = {}) {
    if (!rows.length) return `<p class="panel-subtitle">${esc(empty)}</p>`;
    return `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(render).join('')}</tbody></table>`;
}
function stateBlock({ title = '', text = '' } = {}) {
    return `<div class="state-block">${title ? `<p class="state-title">${esc(title)}</p>` : ''}<p class="state-text">${esc(text)}</p></div>`;
}

// عنصر DOM وهمي بسيط.
const makeEl = (value = '') => ({
    innerHTML: '', textContent: '', value,
    querySelectorAll: () => [],
    addEventListener: () => {},
});

/* ═══════════ (1) mapRealAgent ═══════════ */

test('(1) mapRealAgent: صف ai_agents خام ← وكيل معيَّن بلا حالة مختلقة', () => {
    const src = pageJs();
    const map = fnFrom(src, 'mapRealAgent', { consts: ['REAL_AGENT_DEFAULTS'] });
    const hermes = map({ id: 'r1', slug: 'hermes-agent', name: 'Hermes Agent', type: 'hermes', status: 'running', enabled: true, endpoint: 'https://p01--hermes-agent--x.code.run' });
    assert.equal(hermes.id, 'hermes-agent');
    assert.equal(hermes.slug, 'hermes-agent');
    assert.equal(hermes.name, 'Hermes Agent');
    assert.equal(hermes.status, 'not-connected', 'الحالة الافتراضية ليست متصلاً قبل فحص حي');
    assert.equal(hermes.statusLabel, 'غير متصل');
    assert.equal(hermes.endpoint, 'https://p01--hermes-agent--x.code.run');
    assert.equal(hermes.provider, 'Hermes');
    // muse-assistant تُعرض بمفتاح mimo مع بقاء slug الأصلي للخادم.
    const mimo = map({ id: 'r2', slug: 'muse-assistant', name: 'Muse Assistant', type: 'muse', status: 'stopped', enabled: true, endpoint: null });
    assert.equal(mimo.id, 'mimo');
    assert.equal(mimo.slug, 'muse-assistant');
    assert.equal(mimo.name, 'ميمو — المساعد الداخلي');
    assert.equal(mimo.status, 'not-connected');
    // وكيل معطّل (enabled=false) يبقى غير متصل بشارة «معطّل».
    const off = map({ id: 'r3', slug: 'muse', name: 'Muse', type: 'muse', status: 'stopped', enabled: false, endpoint: null });
    assert.equal(off.status, 'not-connected');
    assert.equal(off.statusLabel, 'معطّل');
    assert.equal(off.enabled, false);
    // slug مجهول: بلا افتراضيات، وبلا اسم مختلق.
    const unknown = map({ id: 'r4', slug: 'agent-x', name: '', type: 'custom', status: 'running', enabled: true });
    assert.equal(unknown.id, 'agent-x');
    assert.equal(unknown.name, 'agent-x');
    assert.equal(unknown.status, 'not-connected');
    // صف فاسد/فارغ: لا يرمي.
    assert.doesNotThrow(() => map(null));
    assert.equal(map(null).id, '');
    assert.equal(map({}).status, 'not-connected');
});

/* ═══════════ (2) integrationIsLive + integrationCardStatus ═══════════ */

test('(2) integrationIsLive: نشط فقط ← حي؛ وبلا مصفوفة ← غير حي', () => {
    const live = fnFrom(pageJs(), 'integrationIsLive');
    assert.equal(live(undefined, 'openai'), false);
    assert.equal(live(null, 'openai'), false);
    assert.equal(live([], 'openai'), false);
    assert.equal(live([{ provider: 'openai', is_active: true }], 'openai'), true);
    assert.equal(live([{ provider: 'openai', is_active: false }], 'openai'), false);
    assert.equal(live([{ provider: 'anthropic', is_active: true }], 'openai'), false);
    assert.equal(live([{ provider: 'openai', is_active: true }], ''), false);
});

test('(2) integrationCardStatus: غير مُكوَّن / معطّل / مُكوَّن / غير متاح', () => {
    const st = fnFrom(pageJs(), 'integrationCardStatus');
    assert.deepEqual(st({ id: 'openai' }, null), { statusLabel: 'غير مُكوَّن', tone: 'status-neutral' });
    assert.deepEqual(st({ id: 'openai' }, { is_active: false }), { statusLabel: 'معطّل', tone: 'status-tone-warning' });
    assert.deepEqual(st({ id: 'openai' }, { is_active: true }), { statusLabel: 'مُكوَّن', tone: 'status-tone-success' });
    assert.deepEqual(st({ id: 'future' }, null), { statusLabel: 'غير متاح', tone: 'status-neutral' });
    assert.deepEqual(st({ id: 'mcp' }, null), { statusLabel: 'يُدار من صفحة التكاملات', tone: 'status-neutral' });
});

/* ═══════════ (3) displayAgent: تراكبات حية فقط ═══════════ */

test('(3) displayAgent: تراكب Hermes/ميمو/Meta من الحالة الحية فقط، وبلا تعديل للمدخل', () => {
    const src = pageJs();
    const fns = ['hermesCardStatus', 'mimoCardStatus', 'integrationIsLive', 'hasHubServerPointer', 'displayAgent']
        .map((n) => extractFunction(src, n)).join('\n');
    const mk = (hermesStatus, mimoStatus = null, serverIntegrations = [], drafts = {}) =>
        new Function('hermesStatus', 'mimoStatus', 'serverIntegrations', 'drafts', `${fns}\nreturn displayAgent;`)(hermesStatus, mimoStatus, serverIntegrations, drafts);
    const hermesRow = { id: 'hermes-agent', slug: 'hermes-agent', name: 'Hermes Agent', status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'صف', lastActivity: '—', activity: 'غير متصل' };
    const mimoRow = { id: 'mimo', slug: 'muse-assistant', name: 'ميمو — المساعد الداخلي', status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'صف', lastActivity: '—', activity: 'غير متصل' };
    const museRow = { id: 'muse', slug: 'muse', name: 'Muse', status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'صف', lastActivity: '—', activity: 'غير متصل' };
    // بلا حالة حية: نفس الكائن نفسه.
    assert.equal(mk(null)(hermesRow), hermesRow);
    assert.equal(mk(null)(mimoRow), mimoRow);
    assert.equal(mk(null)(museRow), museRow);
    // Hermes حي → نسخة جديدة «متاح»، والمدخل بلا تعديل.
    const live = { available: true, agent: { has_key: true }, health: { ok: true } };
    const shown = mk(live)(hermesRow);
    assert.notEqual(shown, hermesRow);
    assert.equal(shown.status, 'local');
    assert.equal(shown.statusLabel, 'متاح');
    assert.equal(shown.lastActivity, 'يعمل الآن');
    assert.equal(hermesRow.statusLabel, 'غير متصل');
    // ميمو حي → تراكب الجسر.
    const mimoShown = mk(null, { available: true })(mimoRow);
    assert.equal(mimoShown.statusLabel, 'متاح');
    assert.equal(mimoShown.activity, 'يرد عبر الجسر');
    // Meta حي بتكامل حقيقي → «متاح»؛ وبلا تكامل يبقى غير متصل.
    const museShown = mk(null, null, [{ provider: 'muse', is_active: true }])(museRow);
    assert.equal(museShown.statusLabel, 'متاح');
    assert.match(museShown.note, /تكامل Meta مُكوَّن على الخادم/);
    assert.equal(mk(null, null, [{ provider: 'muse', is_active: false }])(museRow), museRow);
    // غير كائن → يُعاد كما هو.
    assert.equal(mk(null)(null), null);
});

/* ═══════════ (4) loadAgents مع مدير وهمي محقون ═══════════ */

test('(4) loadAgents: نجاح يعيّن صفوف ai_agents؛ وفشل يعرض خطأً صادقًا بلا صفوف وهمية', async () => {
    const src = pageJs();
    const defsStart = src.indexOf('const REAL_AGENT_DEFAULTS = {');
    const defsEnd = src.indexOf('\n};', defsStart) + 3;
    const prelude = `${src.slice(defsStart, defsEnd)}\n${extractFunction(src, 'mapRealAgent')}\n${extractFunction(src, 'loadAgents')}`;
    const run = (callManager) => {
        const fn = new Function('callManager', `
            let realAgents = []; let agentsAvailable = null; let agentsError = '';
            const calls = [];
            const rebuildAgentNames = () => calls.push('rebuildAgentNames');
            const renderAgents = () => calls.push('renderAgents');
            const renderDirectory = () => calls.push('renderDirectory');
            const renderParticipants = () => calls.push('renderParticipants');
            const renderComposerTargets = () => calls.push('renderComposerTargets');
            const renderFlowAgents = () => calls.push('renderFlowAgents');
            const renderKpis = () => calls.push('renderKpis');
            ${prelude}
            return (async () => { await loadAgents(callManager); return { realAgents, agentsAvailable, agentsError, calls }; })();
        `);
        return fn(callManager);
    };
    // نجاح: صفان حقيقيان يُعيَّنان، وكل الأقسام تُرسم.
    const ok = await run(async () => ({ data: { agents: [
        { id: 'a1', slug: 'hermes-agent', name: 'Hermes Agent', type: 'hermes', status: 'running', enabled: true, endpoint: 'https://h.example' },
        { id: 'a2', slug: 'muse-assistant', name: 'Muse Assistant', type: 'muse', status: 'stopped', enabled: true, endpoint: null },
    ] }, error: null }));
    assert.equal(ok.agentsAvailable, true);
    assert.equal(ok.agentsError, '');
    assert.equal(ok.realAgents.length, 2);
    assert.equal(ok.realAgents[0].id, 'hermes-agent');
    assert.equal(ok.realAgents[1].id, 'mimo');
    assert.equal(ok.realAgents[1].slug, 'muse-assistant');
    for (const r of ['rebuildAgentNames', 'renderAgents', 'renderDirectory', 'renderParticipants', 'renderComposerTargets', 'renderFlowAgents', 'renderKpis']) {
        assert.ok(ok.calls.includes(r), `لم يُستدعَ ${r} بعد تحميل ناجح`);
    }
    // فشل الخادم: متاح=false، وخطأ صادق، وبلا صفوف.
    const bad = await run(async () => ({ data: null, error: 'تعذّر الوصول إلى agent-manager.' }));
    assert.equal(bad.agentsAvailable, false);
    assert.match(bad.agentsError, /agent-manager/);
    assert.deepEqual(bad.realAgents, []);
    assert.ok(bad.calls.includes('renderAgents'));
    // رمي المدير نفسه: نفس مسار الخطأ، بلا رمي خارجي.
    const threw = await run(async () => { throw new Error('شبكة مقطوعة'); });
    assert.equal(threw.agentsAvailable, false);
    assert.match(threw.agentsError, /شبكة مقطوعة/);
    assert.deepEqual(threw.realAgents, []);
});

/* ═══════════ (5) renderTasks: تحميل / خطأ / فراغ / صفوف ═══════════ */

test('(5) renderTasks: حالة تحميل وخطأ وفراغ صادقة، وصفوف حقيقية مع عدّ وتصفية', () => {
    const src = pageJs();
    const prelude = [
        `const PRIORITY_LABEL = ${extractConstValue(src, 'PRIORITY_LABEL')};`,
        `const PRIORITY_RANK = ${extractConstValue(src, 'PRIORITY_RANK')};`,
        extractFunction(src, 'runtimeTaskStatusLabel'),
        // renderTasks يحدّث لوحة «ذكاء الجلسة» عبر renderSessionIntel — تُستبدل
        // هنا بدالة وهمية تحاكي سلوكها: بلا مهام محمّلة «—»، وإلا عدّ النشطة.
        `function renderSessionIntel() { calls.push('renderSessionIntel'); const el = $('sessionActiveTasks'); if (!el) return; if (!serverTasksAvailable) { el.textContent = '—'; return; } el.textContent = String(serverTasks.filter((t) => !['completed', 'failed', 'cancelled', 'dead_letter'].includes(t.status)).length); }`,
        extractFunction(src, 'renderTasks'),
    ].join('\n');
    const run = (state) => {
        const els = {
            taskTable: makeEl(), taskCount: makeEl(),
            taskSearch: makeEl(state.q || ''), taskStatusFilter: makeEl(state.status || ''),
            taskSort: makeEl(state.sort || 'newest'), sessionActiveTasks: makeEl(),
        };
        const calls = [];
        const fn = new Function('$', 'esc', 'table', 'stateBlock', 'openServerTaskDetails', 'renderAnalyticsBars', 'renderKpis', 'calls', `
            let serverTasks = ${JSON.stringify(state.tasks || [])};
            let serverTasksAvailable = ${state.available === null ? 'null' : String(state.available)};
            let serverTasksError = ${JSON.stringify(state.error || '')};
            ${prelude}
            renderTasks();
            return { html: $('taskTable').innerHTML, count: $('taskCount').textContent, active: $('sessionActiveTasks').textContent, calls };
        `);
        return fn(
            (id) => els[id] || null, esc, table, stateBlock,
            () => {}, () => calls.push('renderAnalyticsBars'), () => calls.push('renderKpis'), calls,
        );
    };
    // تحميل: نص «جارٍ تحميل المهام…» وبلا صفوف.
    const loading = run({ available: null });
    assert.match(loading.html, /جارٍ تحميل المهام/);
    assert.equal(loading.active, '—');
    // خطأ: رسالة الخطأ الحقيقية + «تحقق من نشر hub-agent-runtime».
    const failed = run({ available: false, error: 'تعذّر الوصول إلى hub-agent-runtime.' });
    assert.match(failed.html, /مهام الخادم غير متاحة — تعذّر الوصول إلى hub-agent-runtime\./);
    assert.match(failed.html, /تحقق من نشر hub-agent-runtime/);
    assert.equal(failed.active, '—');
    // فراغ: حالة فراغ صادقة بلا صفوف وهمية.
    const empty = run({ available: true, tasks: [] });
    assert.match(empty.html, /لا مهام بعد — أنشئ أول مهمة من زر «مهمة جديدة»/);
    assert.match(empty.count, /المعروض: 0 من 0 مهمة على الخادم/);
    assert.equal(empty.active, '0');
    // صفوف: عدّ + عنوان + حالة معرّبة + مهام نشطة.
    const rows = run({ available: true, tasks: [
        { id: 't1', title: 'مراجعة التصميم', description: '', strategy: 'direct', priority: 'high', status: 'running', attempts: 1, max_attempts: 3, error_message: null, created_at: '2026-12-03T10:00:00Z' },
        { id: 't2', title: 'تقرير شهري', description: '', strategy: 'sequential', priority: 'low', status: 'completed', attempts: 2, max_attempts: 3, error_message: null, created_at: '2026-12-02T10:00:00Z' },
    ] });
    assert.match(rows.html, /مراجعة التصميم/);
    assert.match(rows.html, /تقرير شهري/);
    assert.match(rows.count, /المعروض: 2 من 2 مهمة على الخادم/);
    assert.equal(rows.active, '1');
    assert.ok(rows.calls.includes('renderKpis'));
    // تصفية بالحالة: مكتملة فقط.
    const filtered = run({ available: true, status: 'completed', tasks: [
        { id: 't1', title: 'جارية', description: '', strategy: 'direct', priority: 'high', status: 'running', attempts: 0, max_attempts: 3, error_message: null, created_at: '2026-12-03T10:00:00Z' },
        { id: 't2', title: 'منتهية', description: '', strategy: 'direct', priority: 'low', status: 'completed', attempts: 1, max_attempts: 3, error_message: null, created_at: '2026-12-02T10:00:00Z' },
    ] });
    assert.match(filtered.html, /منتهية/);
    assert.doesNotMatch(filtered.html, /جارية/);
    assert.match(filtered.count, /المعروض: 1 من 2 مهمة على الخادم/);
});

/* ═══════════ (6) list_integrations ضد قاعدة بيانات وهمية ═══════════ */

class FakeQuery {
    constructor(db, table) {
        this.db = db; this.table = table; this.filters = []; this.cols = '*';
    }
    select(cols) { if (cols) this.cols = cols; return this; }
    eq(c, v) { this.filters.push([c, v]); return this; }
    rows() { return this.db.tables[this.table] || (this.db.tables[this.table] = []); }
    runSelect() {
        let rows = this.rows().filter((r) => this.filters.every(([c, v]) => r[c] === v));
        if (this.cols !== '*') {
            const wanted = this.cols.split(',').map((s) => s.trim());
            rows = rows.map((r) => Object.fromEntries(wanted.filter((k) => k in r).map((k) => [k, r[k]])));
        }
        return rows;
    }
    then(resolve, reject) {
        try { resolve({ data: this.runSelect(), error: null }); } catch (e) { reject(e); }
    }
}

function makeFakeDb() {
    const db = { tables: {} };
    db.from = (table) => new FakeQuery(db, table);
    return db;
}

const OWNER_A = { userId: 'owner-a', isAdmin: false };
const ADMIN = { userId: 'admin-1', isAdmin: true };

function makeDeps(db, caller = OWNER_A) {
    return { adminClient: db, caller, isScheduler: false, nowMs: () => Date.now(), random: () => 0.5, newId: () => 'id-1' };
}

function seedIntegration(db, overrides) {
    const row = {
        id: 'int-1', owner_id: 'owner-a', provider: 'openai', display_name: 'OpenAI',
        protocol: 'openai', is_active: true, priority: 1,
        credentials_encrypted: 'ENC-SECRET-DO-NOT-LEAK',
        last_tested_at: '2026-12-02T10:00:00Z', last_test_status: 'success',
        last_test_message: 'ok', last_used_at: '2026-12-03T09:00:00Z',
        ...overrides,
    };
    (db.tables.external_integrations ||= []).push(row);
    return row;
}

test('(6) list_integrations: مسجّل في الموجّه (الإجمالي 40)؛ وبلا هوية → 401', async () => {
    assert.ok(HUB_RUNTIME_ACTIONS.includes('list_integrations'), 'list_integrations معلن');
    assert.equal(HUB_RUNTIME_ACTIONS.length, 40);
    const r = await handleHubRuntime(makeDeps(makeFakeDb(), null), { action: 'list_integrations' });
    assert.equal(r.status, 401);
});

test('(6) list_integrations: الإداري يرى الكل؛ وغير الإداري يرى تكاملاته فقط', async () => {
    const db = makeFakeDb();
    seedIntegration(db, { id: 'int-1', owner_id: 'owner-a', provider: 'openai' });
    seedIntegration(db, { id: 'int-2', owner_id: 'owner-b', provider: 'anthropic', display_name: 'Anthropic' });
    seedIntegration(db, { id: 'int-3', owner_id: 'owner-a', provider: 'groq', display_name: 'Groq', is_active: false });
    const asAdmin = await handleHubRuntime(makeDeps(db, ADMIN), { action: 'list_integrations' });
    assert.equal(asAdmin.status, 200);
    assert.equal(asAdmin.json.integrations.length, 3);
    const asOwner = await handleHubRuntime(makeDeps(db, OWNER_A), { action: 'list_integrations' });
    assert.equal(asOwner.status, 200);
    assert.deepEqual(asOwner.json.integrations.map((i) => i.id).sort(), ['int-1', 'int-3']);
    // تصفية مزوّد واحد.
    const filtered = await handleHubRuntime(makeDeps(db, ADMIN), { action: 'list_integrations', provider: 'groq' });
    assert.deepEqual(filtered.json.integrations.map((i) => i.id), ['int-3']);
    assert.equal(filtered.json.integrations[0].is_active, false);
});

test('(6) list_integrations: بلا أي سر في الرد — العمود المشفّر لا يُقرأ أصلاً', async () => {
    const db = makeFakeDb();
    seedIntegration(db, { id: 'int-1', owner_id: 'owner-a', provider: 'openai' });
    const r = await handleHubRuntime(makeDeps(db, ADMIN), { action: 'list_integrations' });
    assert.equal(r.status, 200);
    const dump = JSON.stringify(r.json);
    assert.doesNotMatch(dump, /ENC-SECRET-DO-NOT-LEAK/);
    assert.doesNotMatch(dump, /credentials_encrypted/);
    assert.deepEqual(Object.keys(r.json.integrations[0]).sort(), [
        'display_name', 'id', 'is_active', 'last_test_message', 'last_test_status',
        'last_tested_at', 'last_used_at', 'priority', 'protocol', 'provider',
    ]);
    assert.equal(r.json.integrations[0].display_name, 'OpenAI');
    assert.equal(r.json.integrations[0].last_test_status, 'success');
});

/* ═══════════ (7) فحوصات سلكية ثابتة: لا بانر ولا بذور ولا لوحات مكررة ═══════════ */

test('(7) HTML: بلا بانر عرض ولا كلمة تجريبي ولا لوحات خادم مكررة', () => {
    const html = hubSectionHtml();
    assert.doesNotMatch(html, /hub-demo-notice/);
    assert.doesNotMatch(html, /نسخة عرض/);
    assert.doesNotMatch(html, /تجريبي/);
    assert.doesNotMatch(html, /resetDemoBtn/);
    assert.doesNotMatch(html, /taskAgentFilter/);
    assert.doesNotMatch(html, /serverTaskList|serverMemoryList|serverApprovalList/);
    // معرّفات الـ KPIs الحيّة موجودة بقيم أولية «—».
    for (const id of ['kpiTotalAgents', 'kpiConnectedAgents', 'kpiActiveTasks', 'kpiPendingApprovals',
        'anTotalAgents', 'anConnectedAgents', 'anActiveSessions', 'anCompletedTasks', 'anFailedTasks', 'anAvgLatency']) {
        assert.ok(html.includes(`id="${id}">—<`), `المعرّف ${id} مفقود أو بلا قيمة أولية «—»`);
    }
    // حاوية مخطط التدفق تُملأ من الوكلاء الحقيقيين.
    assert.ok(html.includes('id="hubFlowAgents"'), 'حاوية hubFlowAgents مفقودة');
    // القوائم الموحّدة: مهام/ذاكرة/موافقات واحدة لكل قسم.
    assert.ok(html.includes('id="taskTable"'), 'قائمة المهام الموحّدة مفقودة');
    assert.ok(html.includes('id="memoryList"'), 'قائمة الذاكرة الموحّدة مفقودة');
    assert.ok(html.includes('id="approvalList"'), 'قائمة الموافقات الموحّدة مفقودة');
    // فلتر حالات المهام يطابق حالات الخادم التسع.
    for (const s of ['pending', 'queued', 'running', 'waiting_for_agent', 'waiting_for_approval', 'completed', 'failed', 'cancelled', 'dead_letter']) {
        assert.ok(html.includes(`value="${s}"`), `حالة الخادم ${s} مفقودة من فلتر المهام`);
    }
});

test('(7) JS: بلا بذور ولا زر إعادة تعيين ولا حالة تجريبية — والتهيئة تحمّل من الخادم', () => {
    const src = pageJs();
    assert.doesNotMatch(src, /SEED_TASKS|SEED_MEMORY|SEED_APPROVALS|SEED_MESSAGES/);
    assert.doesNotMatch(src, /resetDemoBtn/);
    assert.doesNotMatch(src, /متصل \(تجريبي\)/);
    assert.doesNotMatch(src, /status: 'demo'/);
    assert.doesNotMatch(src, /TASK-101/);
    assert.doesNotMatch(src, /const AGENTS = \[/);
    // LS: ثلاثة مفاتيح فقط (مسودات المستخدم + إعدادات + نمط).
    const LS = constFrom(src, 'LS');
    assert.deepEqual(Object.keys(LS).sort(), ['drafts', 'mode', 'settings']);
    // التهيئة: حذف مفاتيح العرض القديمة أولاً، ثم تحميل الوكلاء والتكاملات.
    const init = src.slice(src.indexOf('async function init()'), src.indexOf('init().catch'));
    assert.ok(init.includes('dropLegacyDemoKeys();'), 'init لا تحذف مفاتيح العرض القديمة');
    assert.ok(init.includes('loadAgents();'), 'init لا تحمّل الوكلاء الحقيقيين');
    assert.ok(init.includes('loadIntegrations();'), 'init لا تحمّل التكاملات الحقيقية');
    assert.ok(init.indexOf('dropLegacyDemoKeys();') < init.indexOf('loadAgents();'), 'الحذف يجب أن يسبق التحميل');
    // الإجراء الجديد معلن (40 إجراءً بعد إضافة rename_agent) وبلا قراءة للعمود المشفّر في handlers.
    assert.equal(HUB_RUNTIME_ACTIONS.length, 40);
    assert.ok(HUB_RUNTIME_ACTIONS.includes('list_integrations'));
    assert.doesNotMatch(read('supabase/functions/hub-agent-runtime/handlers.js'), /credentials_encrypted/);
});
