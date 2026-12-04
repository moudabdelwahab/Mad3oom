/**
 * اختبارات مركز الوكلاء — Phase 1: إصلاح announce + الـ wizard + إعادة
 * التعيين + مسودات الوكلاء + عزل المستخدم + سلامة DOM + حدود Demo/حقيقي.
 *
 * الطبقة: (أ) UI فقط — هذه الاختبارات تتحقق من كود الواجهة وسلوكه المحلي.
 * لا تثبت أي تكامل مع مزوّد ولا تبادل رسائل حي بين الوكلاء (طبقتا (ج) و(د)
 * غير منفذتين وغير مختبَرتين — انظر ANNOUNCE_AUDIT.md).
 *
 * النمط: نفس نمط agent-chat-page.test.mjs — فحوص ساكنة على المصدر +
 * تنفيذ الدوال الحقيقية المستخرَجة من agent-hub.js نفسه (captureWizardStep،
 * sanitizeDraft، saveAgentDraft، loadLS، applyOwnerIsolation، معالج إعادة
 * التعيين) مع stubs لـ DOM/localStorage؛ أي تغيير في التوقيع يُفشل
 * الاستخراج بصوت عالٍ بدل اختبار نسخة قديمة بصمت.
 *
 * بلا أي نداء حي: لا مفاتيح، لا fetch، لا Supabase.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pageJs = () => read('assets/js/owner/pages/agent-hub.js');
const pageHtml = () => read('owner/agents.html');
// قسم المركز وحده داخل الصفحة الموحّدة — فحوص «بلا عرض تجريبي» تخصّ
// المركز: قسم الوكلاء يحوي بانر «وضع تجريبي محلي» قديمًا (يظهر فقط حين
// تكون agent-manager غير منشورة) فلا يشمله الفحص.
const hubSectionHtml = () => {
    const html = pageHtml();
    return html.slice(html.indexOf('id="agentsTab-hub"'), html.indexOf('id="pageStatus"'));
};
const workspaceJs = () => read('assets/js/owner/owner-workspace.js');

// الدالة المشتركة announce الحقيقية — مستخرَجة من owner-workspace.js نفسه
// (بدل استيراد ملف .js الذي يطلق تحذير MODULE_TYPELESS_PACKAGE_JSON في Node؛
// أي تغيير في توقيعها يُفشل الاستخراج بصوت عالٍ).
function realAnnounce() {
    const src = workspaceJs();
    const start = src.indexOf('export function announce(');
    assert.ok(start !== -1, 'دالة announce مفقودة من owner-workspace.js');
    let depth = 0;
    let i = src.indexOf('{', start);
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        if (src[i] === '}') { depth--; if (depth === 0) break; }
    }
    const fnSrc = src.slice(start, i + 1).replace(/^export /m, '');
    // announce تعتمد على hideTimers المعرَّفة على مستوى الوحدة في الملف الأصلي.
    return new Function(`const hideTimers = new WeakMap(); ${fnSrc}; return announce;`)();
}
const announce = realAnnounce();

/* ── أدوات استخراج صغيرة ─────────────────────────────────────────── */

// يمسح نصاً مع احترام السلاسل (' " `) والهروب — لإيجاد قوس الإغلاق المطابق.
function balancedArgs(src, openParenIdx) {
    let depth = 0;
    let quote = null;
    for (let i = openParenIdx; i < src.length; i++) {
        const ch = src[i];
        if (quote) {
            if (ch === '\\') { i++; continue; }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
        if (ch === '(') depth++;
        if (ch === ')') { depth--; if (depth === 0) return src.slice(openParenIdx + 1, i); }
    }
    throw new Error('لم يُعثَر على قوس إغلاق مطابق');
}

// يقسّم وسائط دالة على الفواصل العليا فقط (مع احترام السلاسل والأقواس).
function splitTopArgs(args) {
    const out = [];
    let depth = 0;
    let quote = null;
    let cur = '';
    for (let i = 0; i < args.length; i++) {
        const ch = args[i];
        if (quote) {
            cur += ch;
            if (ch === '\\') { cur += args[++i] || ''; continue; }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        if (ch === ')' || ch === ']' || ch === '}') depth--;
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    out.push(cur.trim());
    return out.filter((s) => s !== '');
}

// كل مواقع استدعاء say( في المصدر (عدا سطر التعريف نفسه).
function sayCallSites(src) {
    const sites = [];
    src.split('\n').forEach((line, idx) => {
        const at = line.indexOf('say(');
        if (at === -1) return;
        if (/const say =/.test(line)) return; // سطر تعريف الـ wrapper نفسه
        const args = balancedArgs(line, line.indexOf('(', at));
        sites.push({ line: idx + 1, args });
    });
    return sites;
}

// يستخرج دالة `function name(...) {...}` كاملة من المصدر (توازن أقواس حقيقي،
// مع تخطّي قائمة الوسائط أولاً لأنها قد تحوي أقواس تفكيك `{...}`).
function extractFunction(src, name) {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start !== -1, `الدالة ${name} مفقودة من المصدر`);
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

// يستخرج أي قابل للاستدعاء: إعلان `function` أو ثابت سهمي `const name = ...`.
function extractCallable(src, name) {
    if (src.includes(`function ${name}(`)) return extractFunction(src, name);
    return `const ${name} = ${extractConstValue(src, name)};`;
}

// يستخرج قيمة `const name = <literal>;` كاملة (مصفوفة/كائن/سلسلة/سهمي) مع
// احترام السلاسل والأقواس المتداخلة.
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

// يبني دالة حقيقية من المصدر مع تبعياتها (دوال/ثوابت) المستخرجة من المصدر نفسه.
function fnFrom(src, name, { fns = [], consts = [] } = {}) {
    const parts = [
        ...consts.map((c) => `const ${c} = ${extractConstValue(src, c)};`),
        ...fns.map((d) => extractCallable(src, d)),
        extractCallable(src, name),
    ];
    return new Function(`${parts.join('\n')}\nreturn ${name};`)();
}

// الـ wrapper say الحقيقي من المصدر (لا نسخة مكتوبة يدوياً في الاختبار).
function makeSay($stub) {
    const line = pageJs().split('\n').find((l) => l.trimStart().startsWith('const say ='));
    assert.ok(line, 'تعريف say مفقود');
    return new Function('announce', '$', `${line}; return say;`)(announce, $stub);
}

// سياق بديل لتقييم وسائط say (نفس أسماء المتغيرات المحلية في agent-hub.js).
const STUB_CTX = {
    agent: { name: 'ChatGPT' },
    text: 'نص تجريبي',
    t: { id: 'TASK-101' },
    next: 'review',
    id: 'TASK-200',
    item: { id: 'APR-201', title: 'عنصر تجريبي' },
    b: { dataset: { decision: 'approved', id: 'APR-201' } },
    m: 'direct',
    name: 'ChatGPT',
    err: { message: 'boom' },
    error: { message: 'boom' },
    // مواقع say الجديدة من ربط المؤلّف الحي (محادثة الخادم).
    targetAgent: { name: 'Hermes Agent' },
    target: 'hermes-agent',
    result: { ok: true, message: 'تم الاتصال بنجاح.', latencyMs: 12 },
    outcomeMsg: 'نجح اختبار الاتصال: تم الاتصال بنجاح. (12ms)',
    // مواقع say الجديدة من عرض الأخطاء النظيف (وضع النقاش).
    mapped: { headline: 'خطأ نظيف.', action: 'أعد المحاولة.', detail: 'تفصيل خام.', mapped: true },
    headline: 'خطأ نظيف.',
    integrationId: 'openai',
    MODE_LABEL: { direct: 'تواصل مباشر', parallel: 'تنفيذ متوازٍ' },
    TASK_STATUSES: { review: 'قيد المراجعة', pending: 'معلّقة' },
    // مواقع say الجديدة من ربط الخادم (Phase 2 — hub-agent-runtime).
    runtimeErrorNote: (e) => `ERR:${e}`,
    runtimeTaskStatusLabel: (s) => `LABEL:${s}`,
    r: { error: 'boom', data: { task_note: 'ملاحظة تجريبية' } },
    data: { status: 'completed', usage: { total_tokens: 42 }, deduped: false },
    recipientKey: 'chatgpt',
    sessionId: 'sess-1',
    kind: 'execute',
    decision: 'approved',
    AGENT_NAME: { chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' },
};
const evalArg = (expr, ctx = STUB_CTX) => new Function(...Object.keys(ctx), `return (${expr});`)(...Object.values(ctx));

const makeEl = () => ({ textContent: '', dataset: {}, hidden: true });

// localStorage بديل قائم على Map، مع وضع «محظور» اختياري يرمي عند كل وصول.
function makeStore(initial = {}, blocked = false) {
    const map = new Map(Object.entries(initial));
    return {
        getItem: (k) => { if (blocked) throw new Error('localStorage محظور'); return map.has(k) ? map.get(k) : null; },
        setItem: (k, v) => { if (blocked) throw new Error('localStorage محظور'); map.set(k, String(v)); },
        removeItem: (k) => { if (blocked) throw new Error('localStorage محظور'); map.delete(k); },
        keys: () => [...map.keys()],
        has: (k) => map.has(k),
    };
}

// نموذج وهمي بسيط: querySelector يعيد الحقول المعطاة أو null.
const stubForm = (fields) => ({ querySelector: (sel) => fields[sel] || null });

/* ── (1) تدقيق announce: كل المواقع + الـ wrapper ─────────────────── */

test('(1) الـ wrapper say موجود بشكله الصحيح ووحيد، وآمن عند غياب #pageStatus', () => {
    const src = pageJs();
    const line = src.split('\n').find((l) => l.trimStart().startsWith('const say ='));
    assert.ok(line, 'تعريف say مفقود');
    assert.match(line, /\$\('pageStatus'\)/, 'say لا تمرر #pageStatus');
    assert.match(line, /if \(el\)/, 'say بلا حارس null للعنصر — غياب #pageStatus سيرمي');
    assert.match(line, /announce\(el, text, tone\)/, 'say لا تستدعي announce بالعنصر أولاً');
    // لا يبقى أي استدعاء عارٍ لـ announce( إلا داخل تعريف say نفسه.
    const announceUses = src.split('\n').filter((l) => l.includes('announce('));
    assert.equal(announceUses.length, 1, `استخدامات announce(: ${announceUses.length}`);
    assert.match(announceUses[0], /const say =/);
    // ولا يزال announce مستورَداً (say تستخدمه).
    assert.match(src, /import \{[^}]*\bannounce\b[^}]*\} from '\/assets\/js\/owner\/owner-page\.js'/);
});

test('(1) عدد مواقع say هو 64 بالضبط، وكلها نص غير فارغ ونبرة صالحة', () => {
    const sites = sayCallSites(pageJs());
    assert.equal(sites.length, 64, `مواقع say: ${sites.length} (المتوقع 64) — ${sites.map((s) => s.line).join(',')}`);
    const tones = new Set(['info', 'success', 'error', undefined]);
    for (const s of sites) {
        const parts = splitTopArgs(s.args);
        assert.ok(parts.length >= 1 && parts.length <= 2, `سطر ${s.line}: عدد وسائط غير متوقع (${parts.length})`);
        const text = evalArg(parts[0]);
        assert.equal(typeof text, 'string', `سطر ${s.line}: الوسيط الأول ليس نصاً`);
        assert.ok(text.length > 0, `سطر ${s.line}: النص فارغ`);
        if (parts[1] !== undefined) {
            const tone = evalArg(parts[1]);
            assert.ok(tones.has(tone), `سطر ${s.line}: نبرة غير صالحة (${tone})`);
        }
    }
});

test('(1) عنصر #pageStatus موجود في الصفحة مرة واحدة', () => {
    const matches = pageHtml().match(/id="pageStatus"/g) || [];
    assert.equal(matches.length, 1);
});

test('(1) الدالة المشتركة announce ما زالت تتوقع عنصراً أولاً (عقدها لم يتغير)', () => {
    assert.match(workspaceJs(), /export function announce\(el, text, tone = 'info'\)/);
    assert.match(workspaceJs(), /el\.textContent = text;/);
    // استدعاء announce بنص عارٍ يرمي TypeError — هذا هو الخطأ الأصلي نفسه.
    assert.throws(() => announce('نص عارٍ'), TypeError);
});

/* ── (4) معالجة الأخطاء: say لا يرمي أبداً ────────────────────────── */

test('(4) كل مواقع say الـ 64 تعمل بلا رمي مع العنصر الحقيقي', () => {
    const src = pageJs();
    for (const s of sayCallSites(src)) {
        const el = makeEl();
        const $stub = (id) => (id === 'pageStatus' ? el : null);
        const say = makeSay($stub);
        const parts = splitTopArgs(s.args);
        const text = evalArg(parts[0]);
        const tone = parts[1] !== undefined ? evalArg(parts[1]) : undefined;
        assert.doesNotThrow(() => (tone === undefined ? say(text) : say(text, tone)), `سطر ${s.line} رمى`);
        assert.equal(el.textContent, text, `سطر ${s.line}: textContent لم يُضبط`);
        assert.equal(el.dataset.tone, tone || 'info', `سطر ${s.line}: النبرة لم تُضبط`);
        assert.equal(el.hidden, false, `سطر ${s.line}: العنصر بقي مخفياً`);
    }
});

test('(13) غياب #pageStatus لا يرمي: say تتجاهل بصمت', () => {
    const say = makeSay(() => null);
    assert.doesNotThrow(() => say('نص تجريبي'), 'say رمت مع غياب العنصر');
    assert.doesNotThrow(() => say('نص تجريبي', 'error'), 'say رمت مع غياب العنصر ونبرة error');
});

/* ── (3) مسار السر: #wzKey يُقرأ مرة واحدة إلى الذاكرة فقط (Phase 2) ──
 * القاعدة الجديدة (تحل محل «لا يُقرأ أبداً» من Phase 1): المفتاح يُقرأ مرة
 * واحدة في captureWizardStep (خطوة 2) إلى draft._key — نسخة عمل في الذاكرة
 * فقط — ويُرسَل مرة واحدة عند الحفظ النهائي في جسم hub_save، ثم يُمسح.
 * لا يصل أبدًا إلى localStorage (sanitizeDraft يُسقط _key)، ولا إلى أي سجل،
 * ولا يُعاد عرضه في DOM. */

test('(3) حقل #wzKey عنصر إدخال واحد فقط، ويُقرأ مرة واحدة إلى الذاكرة', () => {
    const src = pageJs();
    const inputs = src.split('\n').filter((l) => l.includes('id="wzKey"'));
    assert.equal(inputs.length, 1, `عناصر إدخال wzKey: ${inputs.length}`);
    assert.match(inputs[0], /<input[^>]*type="password"[^>]*id="wzKey"/);
    // القراءة الوحيدة في الملف كله: داخل captureWizardStep (خطوة 2).
    const reads = [...src.matchAll(/querySelector\('#wzKey'\)\?\.value/g)];
    assert.equal(reads.length, 1, `قراءات #wzKey: ${reads.length} (المتوقع 1)`);
    const captureBody = extractFunction(src, 'captureWizardStep');
    assert.ok(captureBody.includes('wzKey'), 'القراءة يجب أن تكون داخل captureWizardStep');
    assert.match(captureBody, /draft\._key = form\.querySelector\('#wzKey'\)\?\.value \|\| '';/);
    // لا قراءة أخرى: لا FormData، لا getElementById.
    assert.doesNotMatch(src, /FormData/);
    assert.doesNotMatch(src, /getElementById\('wzKey'\)/);
    // السر لا يعيش إلا في draft._key (ذاكرة) — لا حقل سر آخر في أي مسودة.
    assert.doesNotMatch(src, /draft\.(key|secret|apiKey)|drafts\[[^\]]+\]\.(key|secret|apiKey)/);
    // sanitizeDraft يُسقط _key: لا يصل إلى localStorage أبدًا.
    const sanitize = fnFrom(src, 'sanitizeDraft');
    assert.ok(!('_key' in sanitize({ type: 'api', _key: 'sk-test-12345678', endpoint: 'https://x.example' })), 'sanitize مرّر _key إلى التخزين');
    // والحفظ النهائي على الخادم يمسح _key فور القراءة.
    const saver = src.slice(src.indexOf('async function saveWizardToServer'), src.indexOf('function openIntegrationWizard'));
    assert.match(saver, /const secret = draft\._key \|\| '';/);
    assert.match(saver, /draft\._key = '';/);
    // جسم hub_save هو الموضع الوحيد الذي يحمل السر خارج الذاكرة — ولا سجل له.
    assert.equal((src.match(/body: buildHubSaveBody\(integrationId, draft, secret\)/g) || []).length, 1);
    assert.doesNotMatch(saver, /console\./);
});

test('(3) الشبكة: نداءان عبر supabase.functions.invoke + fetchان مقيَّدان — hub-agent-runtime و agent-manager — بلا تسجيل', () => {
    const src = pageJs();
    assert.doesNotMatch(src, /XMLHttpRequest|WebSocket|EventSource|sendBeacon/);
    assert.doesNotMatch(src, /document\.cookie|sessionStorage/);
    assert.doesNotMatch(src, /console\.log/);
    // console.error الوحيد في معالج boot — والخطأ هناك لا يحمل السر أبداً
    // لأن قيمة المفتاح لا تُسند لأي متغير خارج draft._key المؤقت.
    const errors = src.split('\n').filter((l) => l.includes('console.'));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /console\.error\('\[AgentHub\]', err\)/);
    // النداءان المسموح بهما فقط، باسميهما الصريحين.
    const invokes = [...src.matchAll(/supabase\.functions\.invoke\('([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(invokes.sort(), ['ai-gateway', 'manage-external-integration']);
    // fetch خام اثنان فقط: callHubRuntime إلى hub-agent-runtime، و
    // callAgentManager إلى agent-manager (قائمة الوكلاء الحقيقية) —
    // (وليس invoke) لأن invoke يخفي جسم JSON للأخطاء غير 2xx خلف
    // FunctionsHttpError فتضيع رسائل الخادم العربية. لا fetch آخر.
    const fetches = [...src.matchAll(/\bfetch\s*\(/g)];
    assert.equal(fetches.length, 2, `عدد fetch الخام: ${fetches.length} (المتوقع 2)`);
    const runtimeFn = src.slice(src.indexOf('async function callHubRuntime'), src.indexOf('function runtimeErrorNote'));
    assert.match(runtimeFn, /await fetch\(HUB_RUNTIME_URL\(\)/);
    assert.match(src, /const HUB_RUNTIME_URL = \(\) => `\$\{supabase\.supabaseUrl\}\/functions\/v1\/hub-agent-runtime`/);
    assert.doesNotMatch(runtimeFn, /buildHubSaveBody|draft\._key|secret/);
    const managerFn = src.slice(src.indexOf('async function callAgentManager'), src.indexOf('function runtimeErrorNote'));
    assert.match(managerFn, /await fetch\(AGENT_MANAGER_URL\(\)/);
    assert.match(src, /const AGENT_MANAGER_URL = \(\) => `\$\{supabase\.supabaseUrl\}\/functions\/v1\/agent-manager`/);
    assert.doesNotMatch(managerFn, /buildHubSaveBody|draft\._key|secret/);
    // لا يُرسَل السر إلا في جسم hub_save — وليس في أي نداء آخر.
    assert.ok(src.includes("body: buildHubSaveBody(integrationId, draft, secret)"));
    assert.doesNotMatch(src, /secret: draft\._key|api_key: draft\._key/);
});

/* ── (4) تخزين المسودة: localStorage فقط، وبلا سر ─────────────────── */

test('(4) كتلة LS تحوي المفاتيح الثلاثة فقط (مسودات المستخدم + إعدادات + نمط)، وعلامة المالك منفصلة عنها', () => {
    const src = pageJs();
    const LS = constFrom(src, 'LS');
    assert.deepEqual(Object.keys(LS).sort(), ['drafts', 'mode', 'settings']);
    assert.equal(LS.drafts, 'mad3oom-agent-hub-drafts-v1');
    assert.equal(constFrom(src, 'OWNER_KEY'), 'mad3oom-agent-hub-owner-v1');
    // مفاتيح بيانات العرض القديمة لا تعيش إلا في قائمة الحذف لمرة واحدة
    // (LEGACY_DEMO_KEYS) — لا في LS ولا في أي قراءة.
    assert.doesNotMatch(src, /LS = \{[^}]*mad3oom-agent-hub-(tasks|memory|approvals|audit)/);
});

test('(4) captureWizardStep الحقيقية: التقاط كل خطوة + تنظيف + بلا سر', () => {
    const src = pageJs();
    const capture = fnFrom(src, 'captureWizardStep', { fns: ['isValidHttpUrl'] });
    const sanitize = fnFrom(src, 'sanitizeDraft');
    const isValid = fnFrom(src, 'isValidDraft', { fns: ['isValidHttpUrl'] });

    // خطوة 0: نوع جديد يمسح endpoint القديم؛ النوع نفسه يُبقيه.
    const d1 = { type: 'api', endpoint: 'https://old.example/v1' };
    assert.equal(capture(0, stubForm({ '#wzType': { value: 'mcp' } }), d1), null);
    assert.equal(d1.type, 'mcp');
    assert.equal(d1.endpoint, '', 'تغيير النوع لم يمسح نقطة النهاية القديمة');
    const d1b = { type: 'api', endpoint: 'https://old.example/v1' };
    assert.equal(capture(0, stubForm({ '#wzType': { value: 'api' } }), d1b), null);
    assert.equal(d1b.endpoint, 'https://old.example/v1', 'النوع نفسه يجب أن يُبقي نقطة النهاية');
    // خطوة 0: نوع خارج المجموعة يُرفض ولا يُكتب.
    const dBad = { type: 'api', endpoint: 'https://old.example/v1' };
    assert.match(capture(0, stubForm({ '#wzType': { value: 'carrier-pigeon' } }), dBad), /غير صالح/);
    assert.equal(dBad.type, 'api');
    assert.equal(dBad.endpoint, 'https://old.example/v1');

    // خطوة 1: المصادقة تُقرأ وتُحفظ؛ قيمة غير صالحة تُرفض.
    const d2 = {};
    assert.equal(capture(1, stubForm({ '#wzAuth': { value: 'oauth' } }), d2), null);
    assert.equal(d2.auth, 'oauth');
    assert.match(capture(1, stubForm({ '#wzAuth': { value: 'magic' } }), d2), /غير صالح/);
    assert.equal(d2.auth, 'oauth', 'مصادقة غير صالحة كتبت فوق الصالحة');

    // خطوة 2: endpoint يُقلَّم ويُتحقق منه؛ رابط غير صالح يُرفض ولا يُكتب.
    const d3 = {};
    assert.equal(capture(2, stubForm({ '#wzEndpoint': { value: '  https://api.openai.com/v1  ' } }), d3), null);
    assert.equal(d3.endpoint, 'https://api.openai.com/v1');
    assert.match(capture(2, stubForm({ '#wzEndpoint': { value: 'notaurl' } }), d3), /ليست رابطاً صالحاً/);
    assert.equal(d3.endpoint, 'https://api.openai.com/v1', 'endpoint غير صالح كتب فوق الصالح');
    assert.match(capture(2, stubForm({ '#wzEndpoint': { value: 'ftp://x.example/y' } }), d3), /ليست رابطاً صالحاً/);
    assert.equal(capture(2, stubForm({ '#wzEndpoint': { value: '' } }), d3), null);
    assert.equal(d3.endpoint, '');
    // خطوة 2 (Phase 2): المفتاح يُقرأ إلى الذاكرة فقط (draft._key) — لا يصل
    // إلى sanitize/localStorage أبدًا، وحقل فارغ يمسح السابق.
    const d3k = {};
    assert.equal(capture(2, stubForm({ '#wzKey': { value: 'sk-test-12345678' } }), d3k), null);
    assert.equal(d3k._key, 'sk-test-12345678');
    assert.ok(!('_key' in sanitize(d3k)), 'sanitize مرّر _key إلى التخزين');
    assert.equal(capture(2, stubForm({}), d3k), null);
    assert.equal(d3k._key, '', 'حقل مفتاح فارغ لم يمسح المفتاح السابق من نسخة العمل');

    // خطوة 4: الأذونات.
    const d4 = {};
    assert.equal(capture(4, stubForm({
        '#wzPermRead': { checked: true },
        '#wzPermWrite': { checked: false },
        '#wzPermExec': { checked: true },
    }), d4), null);
    assert.deepEqual(d4.perms, { read: true, write: false, exec: true });
    // خطوة بلا حقول (3 و5) تعيد null ولا تمس المسودة.
    const d5 = { type: 'api' };
    assert.equal(capture(3, stubForm({}), d5), null);
    assert.equal(capture(5, stubForm({}), d5), null);
    assert.deepEqual(d5, { type: 'api' });

    // sanitizeDraft: الحقول الأربعة فقط، بالافتراضيات، وبلا أي حقل سر.
    assert.deepEqual(sanitize({ type: 'api', auth: 'oauth', endpoint: 'https://api.openai.com/v1', perms: { read: true, write: false, exec: false } }),
        { type: 'api', auth: 'oauth', endpoint: 'https://api.openai.com/v1', perms: { read: true, write: false, exec: false } });
    assert.deepEqual(sanitize({}), { type: 'api', auth: 'api-key', endpoint: '', perms: { read: true, write: false, exec: false } });
    const sanitized = sanitize({ type: 'api', key: 'sk-xyz', secret: 's', apiKey: 'k', _key: 'sk-test-12345678', endpoint: 'https://x.example' });
    assert.ok(!('key' in sanitized) && !('secret' in sanitized) && !('apiKey' in sanitized) && !('_key' in sanitized), 'sanitize مرّر حقل سر');

    // isValidDraft: صالح / نوع خارج المجموعة / endpoint غير صالح / مصادقة غير صالحة.
    assert.equal(isValid({ type: 'api', auth: 'oauth', endpoint: 'https://x.example', perms: { read: true } }), true);
    assert.equal(isValid({}), true, 'مسودة فارغة ليست غير صالحة — غير مكتملة فقط');
    assert.equal(isValid({ type: 'carrier-pigeon' }), false);
    assert.equal(isValid({ endpoint: 'notaurl' }), false);
    assert.equal(isValid({ endpoint: '' }), true);
    assert.equal(isValid({ auth: 'magic' }), false);
    assert.equal(isValid(null), false);
});

test('(4) saveLS الحقيقية تكتب JSON في localStorage فقط، ولا ترمي عند الحظر', () => {
    const src = pageJs();
    const deepCopy = constFrom(src, 'deepCopy');
    const store = makeStore();
    const saveLS = new Function('localStorage', `${extractFunction(src, 'saveLS')}; return saveLS;`)(store);
    saveLS('mad3oom-agent-hub-drafts-v1', { openai: { type: 'api', auth: 'oauth', endpoint: 'https://api.openai.com/v1', perms: { read: true, write: false, exec: false } } });
    const saved = JSON.parse(store.getItem('mad3oom-agent-hub-drafts-v1'));
    assert.equal(saved.openai.endpoint, 'https://api.openai.com/v1');
    assert.equal(saved.openai.auth, 'oauth');
    assert.ok(!JSON.stringify(saved).includes('sk-'), 'المسودة المحفوظة تحوي ما يشبه مفتاحاً');
    assert.deepEqual(deepCopy({ a: { b: [1, 2] } }), { a: { b: [1, 2] } });
    // التخزين المحظور: saveLS لا ترمي.
    const blocked = new Function('localStorage', `${extractFunction(src, 'saveLS')}; return saveLS;`)(makeStore({}, true));
    assert.doesNotThrow(() => blocked('k', { a: 1 }));
});

/* ── (2) حفظ الإعداد: جولة wizard كاملة تحفظ الحقول الأربعة ──────── */

test('(2) جولة wizard كاملة بالدوال الحقيقية: type + auth + endpoint + perms تُحفظ', () => {
    const src = pageJs();
    const capture = fnFrom(src, 'captureWizardStep', { fns: ['isValidHttpUrl'] });
    const sanitize = fnFrom(src, 'sanitizeDraft');
    const store = makeStore();
    const saveLS = new Function('localStorage', `${extractFunction(src, 'saveLS')}; return saveLS;`)(store);
    const LS = constFrom(src, 'LS');

    const draft = {}; // نسخة عمل كما يفتحها الـ wizard
    assert.equal(capture(0, stubForm({ '#wzType': { value: 'mcp' } }), draft), null);
    assert.equal(capture(1, stubForm({ '#wzAuth': { value: 'oauth' } }), draft), null);
    assert.equal(capture(2, stubForm({ '#wzEndpoint': { value: 'https://mcp.example.local/v1' } }), draft), null);
    assert.equal(capture(3, stubForm({}), draft), null);
    assert.equal(capture(4, stubForm({
        '#wzPermRead': { checked: true }, '#wzPermWrite': { checked: true }, '#wzPermExec': { checked: false },
    }), draft), null);
    const drafts = {};
    drafts.mcp = sanitize(draft); // الحفظ النهائي وحده يكتب
    saveLS(LS.drafts, drafts);
    const saved = JSON.parse(store.getItem(LS.drafts));
    assert.deepEqual(saved.mcp, {
        type: 'mcp', auth: 'oauth', endpoint: 'https://mcp.example.local/v1',
        perms: { read: true, write: true, exec: false },
    });
    assert.ok(!('key' in saved.mcp) && !('secret' in saved.mcp) && !('apiKey' in saved.mcp) && !('_key' in saved.mcp));
});

/* ── (5) الـ wizard للأمام: العودة لخطوات سابقة تعيد القيم من المسودة ── */

test('(5) قالب renderStep يملأ type/auth/endpoint/perms من المسودة لا فراغاً', () => {
    const src = pageJs();
    const wizard = src.slice(src.indexOf('function openIntegrationWizard'), src.indexOf('/* ───────────────────────── الموافقات'));
    // النوع: كل خيار يحدد selected من draft.type صراحة (ولا يعود api افتراضياً عند cli).
    assert.match(wizard, /<option value="api" \$\{!draft\.type \|\| draft\.type === 'api' \? 'selected' : ''\}>/);
    assert.match(wizard, /<option value="mcp" \$\{draft\.type === 'mcp' \? 'selected' : ''\}>/);
    assert.match(wizard, /<option value="cli" \$\{draft\.type === 'cli' \? 'selected' : ''\}>/);
    // المصادقة: كل خيار يحدد selected من draft.auth (الافتراضي api-key عند غيابها).
    assert.match(wizard, /<option value="api-key" \$\{!draft\.auth \|\| draft\.auth === 'api-key' \? 'selected' : ''\}>/);
    assert.match(wizard, /<option value="oauth" \$\{draft\.auth === 'oauth' \? 'selected' : ''\}>/);
    assert.match(wizard, /<option value="none" \$\{draft\.auth === 'none' \? 'selected' : ''\}>/);
    // نقطة النهاية مملوءة من المسودة.
    assert.match(wizard, /value="\$\{esc\(draft\.endpoint \|\| ''\)\}"/);
    // الأذونات مملوءة من draft.perms (read افتراضياً مفعّلة لمسودة جديدة).
    assert.match(wizard, /id="wzPermRead" \$\{draft\.perms\?\.read \?\? true \? 'checked' : ''\}/);
    assert.match(wizard, /id="wzPermWrite" \$\{draft\.perms\?\.write \? 'checked' : ''\}/);
    assert.match(wizard, /id="wzPermExec" \$\{draft\.perms\?\.exec \? 'checked' : ''\}/);
    // عنصر الخطأ الداخلي موجود في النموذج.
    assert.match(wizard, /id="wzError"/);
});

/* ── (6) الـ wizard للخلف: بلا فقدان بيانات ──────────────────────── */

test('(6) زر «السابق» يلتقط حقول الخطوة الحالية قبل التراجع (تنفيذ حقيقي)', () => {
    const src = pageJs();
    const capture = fnFrom(src, 'captureWizardStep', { fns: ['isValidHttpUrl'] });
    // محاكاة: المستخدم كتب endpoint في الخطوة 2 ثم ضغط «السابق».
    const draft = { type: 'api', auth: 'api-key' };
    const err = capture(2, stubForm({ '#wzEndpoint': { value: 'https://api.example.com/v1' } }), draft);
    assert.equal(err, null);
    const stepAfterBack = 2 - 1;
    assert.equal(stepAfterBack, 1);
    assert.equal(draft.endpoint, 'https://api.example.com/v1', 'endpoint فُقد عند الرجوع');
    assert.equal(draft.type, 'api');
    assert.equal(draft.auth, 'api-key');
    // والمعالج نفسه يستدعي الالتقاط قبل step -= 1.
    const wizard = src.slice(src.indexOf('function openIntegrationWizard'), src.indexOf('/* ───────────────────────── الموافقات'));
    const backIdx = wizard.indexOf("back.addEventListener('click'");
    assert.ok(backIdx !== -1, 'معالج زر السابق مفقود');
    const backBlock = wizard.slice(backIdx, backIdx + 400);
    assert.match(backBlock, /captureWizardStep\(step, form, draft\);/);
    assert.ok(backBlock.indexOf('captureWizardStep') < backBlock.indexOf('step -= 1'), 'الالتقاط يجب أن يسبق التراجع');
});

/* ── (7) تغيير النوع يمسح endpoint القديم ────────────────────────── */

test('(7) تغيير النوع عند خطوة 0 يمسح endpoint القديم، والنوع نفسه يُبقيه', () => {
    const src = pageJs();
    const capture = fnFrom(src, 'captureWizardStep', { fns: ['isValidHttpUrl'] });
    const changed = { type: 'api', endpoint: 'https://api.openai.com/v1', auth: 'api-key' };
    capture(0, stubForm({ '#wzType': { value: 'cli' } }), changed);
    assert.equal(changed.type, 'cli');
    assert.equal(changed.endpoint, '', 'endpoint من نوع API بقي عالقاً على مسودة CLI');
    const same = { type: 'mcp', endpoint: 'https://mcp.example/v1' };
    capture(0, stubForm({ '#wzType': { value: 'mcp' } }), same);
    assert.equal(same.endpoint, 'https://mcp.example/v1');
});

/* ── (8) المصادقة تُحفظ وتُستعاد ─────────────────────────────────── */

test('(8) اختيار المصادقة يُحفظ في المسودة ويُعرض محدداً عند العودة', () => {
    const src = pageJs();
    const capture = fnFrom(src, 'captureWizardStep', { fns: ['isValidHttpUrl'] });
    const draft = {};
    capture(1, stubForm({ '#wzAuth': { value: 'none' } }), draft);
    assert.equal(draft.auth, 'none');
    const sanitize = fnFrom(src, 'sanitizeDraft');
    assert.equal(sanitize(draft).auth, 'none', 'الحفظ النهائي أسقط المصادقة');
    const wizard = src.slice(src.indexOf('function openIntegrationWizard'), src.indexOf('/* ───────────────────────── الموافقات'));
    assert.match(wizard, /draft\.auth === 'none' \? 'selected' : ''/);
    // والـ wizard يفتح نسخة عميقة لا مرجعاً للمسودة المحفوظة.
    assert.match(wizard, /const draft = deepCopy\(drafts\[integrationId\] \|\| \{\}\);/);
    assert.doesNotMatch(wizard, /const draft = drafts\[integrationId\] \|\| \{\};/);
});

/* ── (6أ) حفظ الإعداد: المسودة تُحفظ ويُغلق المودال مع تأكيد ─────── */

test('(6أ) مسار حفظ المسودة: حفظ + إعادة رسم + تأكيد say + إغلاق — بلا رمي', () => {
    const src = pageJs();
    // ترتيب الجُمل في معالج الحفظ النهائي: sanitize ثم saveLS ثم renderIntegrations ثم say ثم modal.close
    const tail = src.slice(src.indexOf('drafts[integrationId] = sanitizeDraft(draft);'), src.indexOf('modal.close();', src.indexOf('drafts[integrationId] = sanitizeDraft(draft);')) + 'modal.close();'.length);
    assert.match(tail, /saveLS\(LS\.drafts, drafts\);[\s\S]*renderIntegrations\(\);[\s\S]*say\(`حُفظت مسودة إعداد/);
    assert.ok(tail.includes('modal.close();'), 'الحفظ لا يغلق المودال');
    // إعادة التنفيذ الرمزي للترتيب مع say الحقيقية: لا رمي.
    const el = makeEl();
    const say = makeSay((id) => (id === 'pageStatus' ? el : null));
    let closed = false;
    assert.doesNotThrow(() => {
        say('حُفظت مسودة إعداد ChatGPT محلياً (بلا أسرار). الحالة: غير مُكوَّن حتى الحفظ على الخادم.');
        closed = true; // يمثل modal.close()
    });
    assert.equal(closed, true);
    assert.match(el.textContent, /حُفظت مسودة إعداد/);
});

/* ── (6ب) اختبار الاتصال: معطَّل بلا مؤشر خادم، وحقيقي عبر ai-gateway ── */

test('(6ب) زر الاختبار معطَّل بلا تكامل مُكوَّن، ومعالجته تنادي ai-gateway/test بالصف الحقيقي أولاً', () => {
    const src = pageJs();
    assert.match(src, /data-integration-test=.*\$\{configured \? '' : 'disabled title="احفظ الإعداد على الخادم أولاً"'\}/);
    const handler = src.slice(src.indexOf('[data-integration-test]'), src.indexOf('[data-integration-test]') + 300);
    assert.match(handler, /testHubIntegration\(b\.dataset\.integrationTest\)/);
    assert.doesNotMatch(handler, /غير متاح بعد/);
    // testHubIntegration تنادي ai-gateway/test فقط، وتقرأ الرد المعقَّم فقط —
    // ومعرّف التكامل من الصف الحقيقي (list_integrations) أولاً، ثم مؤشر المسودة.
    const fn = extractFunction(src, 'testHubIntegration');
    assert.match(fn, /serverIntegrations\.find\(\(r\) => r\.provider === integrationId\)/);
    assert.match(fn, /const integration_id = row\?\.id \|\| draft\?\.server\?\.integration_id;/);
    assert.match(fn, /supabase\.functions\.invoke\('ai-gateway', \{ body: \{ action: 'test', integration_id \} \}\)/);
    assert.match(fn, /readHubTestResult\(data\)/);
    assert.doesNotMatch(fn, /test_connection/);
    // لا ادعاء نجاح قبل تأكيد الخادم: النجاح مشروط بـ result.ok من الرد.
    assert.match(fn, /last_test_status: result\.ok \? 'success' : 'failed'/);
    assert.match(fn, /say\('جارٍ اختبار الاتصال مع المزوّد…'\);/);
    // بعد الاختبار تُعاد قراءة الصفوف الحقيقية من الخادم (لا الاكتفاء بالمؤشر المحلي).
    assert.match(fn, /await loadIntegrations\(\);/);
    // agent-manager/test_connection مذكور مرتين فقط — في توضيحين صادقين أنه
    // فحص وصول Hermes لا اختبار اعتماد مزوّد (تعليق الدالة + خطوة الاختبار).
    assert.equal((src.match(/test_connection/g) || []).length, 2);
    assert.match(src, /فحص agent-manager\/test_connection هو فحص وصول لوكيل Hermes فقط، وليس اختبار اعتماد مزوّد/);
});

test('(5) لا مسار يضع أي تكامل أو وكيل في حالة connected/متصل — والحالات من الخادم فقط', () => {
    const src = pageJs();
    assert.doesNotMatch(src, /status:\s*'connected'|status\s*=\s*'connected'/);
    assert.doesNotMatch(src, /statusLabel\s*=/);
    // لا وكيل تجريبي إطلاقاً: لا حالة 'demo' ولا شارة «متصل (تجريبي)».
    assert.doesNotMatch(src, /status: 'demo'|متصل \(تجريبي\)/);
    assert.doesNotMatch(src, /const AGENTS = \[/);
    // mapRealAgent الحقيقية: الصف الخام ← 'not-connected' افتراضياً،
    // وmuse-assistant تُعرض بالمعرّف 'mimo' مع بقاء slug الأصلي للخادم.
    const map = fnFrom(src, 'mapRealAgent', { consts: ['REAL_AGENT_DEFAULTS'] });
    const row = { id: 'r1', slug: 'muse-assistant', name: 'Muse Assistant', type: 'muse', status: 'running', enabled: true, endpoint: null };
    const mapped = map(row);
    assert.equal(mapped.id, 'mimo');
    assert.equal(mapped.slug, 'muse-assistant');
    assert.equal(mapped.status, 'not-connected');
    assert.equal(map({ ...row, enabled: false }).status, 'not-connected');
    // حالات التكاملات محسوبة حياً من الصف الحقيقي (integrationCardStatus)،
    // وليست حقولاً ثابتة في مصفوفة INTEGRATIONS.
    const intBlock = src.slice(src.indexOf('const INTEGRATIONS = ['), src.indexOf('];', src.indexOf('const INTEGRATIONS = [')) + 2);
    assert.doesNotMatch(intBlock, /status:|statusLabel:|tone:/);
    const cardStatus = fnFrom(src, 'integrationCardStatus');
    assert.deepEqual(cardStatus({ id: 'openai' }, null), { statusLabel: 'غير مُكوَّن', tone: 'status-neutral' });
    assert.deepEqual(cardStatus({ id: 'openai' }, { is_active: false }), { statusLabel: 'معطّل', tone: 'status-tone-warning' });
    assert.deepEqual(cardStatus({ id: 'openai' }, { is_active: true }), { statusLabel: 'مُكوَّن', tone: 'status-tone-success' });
    assert.deepEqual(cardStatus({ id: 'future' }, null), { statusLabel: 'غير متاح', tone: 'status-neutral' });
    // test_connection مذكور مرتين فقط — في توضيحين صادقين أنه فحص وصول Hermes
    // لا اختبار اعتماد مزوّد (تعليق testHubIntegration + خطوة الاختبار بالـ wizard).
    assert.equal((src.match(/test_connection/g) || []).length, 2);
    assert.match(src, /فحص agent-manager\/test_connection هو فحص وصول لوكيل Hermes فقط، وليس اختبار اعتماد مزوّد/);
    // ملاحظة المسودة تظهر بعد الحفظ للمسودة الصالحة فقط، والحالة تبقى «غير مُكوَّن».
    assert.match(src, /مسودة محفوظة محلياً \(بلا أسرار\) — بانتظار الحفظ على الخادم/);
    assert.match(src, /مسودة محفوظة لكنها غير صالحة — افتح الإعداد لتصحيحها/);
    // والتكامل المحفوظ على الخادم يعلن ذلك صراحة مع حالة اختباره الأخيرة.
    assert.match(src, /مُكوَّن على الخادم — /);
});

/* ── (9) إعادة التعيين: نسخ عميقة + مسح drafts/settings + إعادة رسم كل الأقسام ── */

test('(9) لا زر إعادة تعيين ولا بذور: مفاتيح العرض القديمة تُمسح مرة واحدة عند التهيئة', () => {
    const src = pageJs();
    // لا زر إعادة تعيين، ولا أي بذرة تجريبية في الملف كله.
    assert.doesNotMatch(src, /resetDemoBtn/);
    assert.doesNotMatch(src, /SEED_TASKS|SEED_MEMORY|SEED_APPROVALS|SEED_MESSAGES/);
    assert.doesNotMatch(pageHtml(), /resetDemoBtn/);
    // قائمة الحذف لمرة واحدة: مفاتيح بيانات العرض الأربعة فقط.
    const LEGACY = constFrom(src, 'LEGACY_DEMO_KEYS');
    assert.deepEqual([...LEGACY].sort(), [
        'mad3oom-agent-hub-approvals-v1',
        'mad3oom-agent-hub-audit-v1',
        'mad3oom-agent-hub-memory-v1',
        'mad3oom-agent-hub-tasks-v1',
    ]);
    // التنفيذ الحقيقي: يمسح مفاتيح العرض القديمة فقط، ويُبقي مسودات المستخدم
    // ومفاتيح خارج المركز، ويعيد عدد المحذوفات.
    const drop = fnFrom(src, 'dropLegacyDemoKeys', { consts: ['LEGACY_DEMO_KEYS'] });
    const store = makeStore({
        'mad3oom-agent-hub-tasks-v1': JSON.stringify([{ id: 'TASK-101' }]),
        'mad3oom-agent-hub-memory-v1': JSON.stringify([{ id: 'mem-1' }]),
        'mad3oom-agent-hub-drafts-v1': JSON.stringify({ openai: { type: 'api' } }),
        'mad3oom-guest-session': 'keep-me',
    });
    assert.equal(drop(store), 2, 'يجب حذف مفتاحين قديمين فقط');
    assert.equal(store.has('mad3oom-agent-hub-tasks-v1'), false);
    assert.equal(store.has('mad3oom-agent-hub-memory-v1'), false);
    assert.equal(store.has('mad3oom-agent-hub-drafts-v1'), true, 'مسودات المستخدم يجب أن تبقى');
    assert.equal(store.has('mad3oom-guest-session'), true, 'المسح طال مفتاحاً خارج المركز');
    assert.equal(drop(store), 0, 'النداء الثاني بلا مفاتيح قديمة يعيد 0');
    // والتخزين المحظور لا يرمي.
    assert.doesNotThrow(() => drop(makeStore({}, true)));
    // وinit تستدعيها قبل أي قراءة أو عزل.
    const init = src.slice(src.indexOf('async function init()'), src.indexOf('init().catch'));
    assert.ok(init.includes('dropLegacyDemoKeys();'), 'init لا تستدعي dropLegacyDemoKeys');
    assert.ok(init.indexOf('dropLegacyDemoKeys();') < init.indexOf('applyOwnerIsolation(boot);'), 'الحذف يجب أن يسبق العزل');
});

/* ── (10) مسودات الوكلاء: حفظ + تعديل بنفس المفتاح + حذف + بلا تكرار ── */

test('(10) مسودات الوكلاء: حفظ + تعديل بنفس المفتاح + حذف + بلا تكرار', () => {
    const src = pageJs();
    const saveAgentDraft = fnFrom(src, 'saveAgentDraft');
    const agentDraftEntries = fnFrom(src, 'agentDraftEntries');
    const drafts = {};
    const k1 = saveAgentDraft(drafts, { name: 'وكيل المراجعة', provider: 'OpenAI', type: 'api' });
    assert.match(k1, /^draft-agent-/);
    assert.equal(agentDraftEntries(drafts).length, 1);
    assert.equal(agentDraftEntries(drafts)[0][1].name, 'وكيل المراجعة');
    // تعديل بنفس المفتاح: لا مفتاح جديد ولا تكرار.
    const k1b = saveAgentDraft(drafts, { key: k1, name: 'وكيل المراجعة 2', provider: 'Anthropic', type: 'mcp' });
    assert.equal(k1b, k1);
    assert.equal(Object.keys(drafts).length, 1);
    assert.equal(drafts[k1].name, 'وكيل المراجعة 2');
    assert.equal(drafts[k1].kind, 'agent-draft');
    // وكيل ثانٍ + مسودة تكامل: الدليل يرى مسودتي الوكيل فقط.
    saveAgentDraft(drafts, { name: 'وكيل ثانٍ', provider: 'Meta', type: 'cli' });
    drafts.openai = { type: 'api', endpoint: 'https://x.example' };
    assert.equal(agentDraftEntries(drafts).length, 2);
    // مفتاح غير نصي (مثل كائن حدث) يُتجاهل ويُنشأ مفتاح جديد.
    const k3 = saveAgentDraft(drafts, { key: {}, name: 'وكيل ثالث', provider: '', type: 'api' });
    assert.match(k3, /^draft-agent-/);
    assert.equal(agentDraftEntries(drafts).length, 3);
    // الحذف يزيل المسودة من العرض.
    delete drafts[k1];
    assert.equal(agentDraftEntries(drafts).length, 2);
    // العرض: بطاقة مسودة محلية بأزرار تعديل/حذف في renderAgents.
    assert.match(src, /data-agent-draft="\$\{esc\(key\)\}"/);
    assert.match(src, /مسودة محلية<\/span>/);
    assert.match(src, /data-agent-draft-edit="\$\{esc\(key\)\}"/);
    assert.match(src, /data-agent-draft-del="\$\{esc\(key\)\}"/);
    assert.match(src, /openNewAgent\(b\.dataset\.agentDraftEdit\)/);
    assert.match(src, /delete drafts\[b\.dataset\.agentDraftDel\];/);
    // بعد الحفظ يعيد رسم الوكلاء والدليل قبل الإغلاق.
    const na = src.slice(src.indexOf('function openNewAgent'), src.indexOf('function openNewCollab'));
    const saveIdx = na.indexOf('saveAgentDraft(drafts,');
    assert.ok(saveIdx !== -1, 'openNewAgent لا يستخدم saveAgentDraft');
    const afterSave = na.slice(saveIdx);
    assert.ok(afterSave.indexOf('renderAgents();') !== -1 && afterSave.indexOf('renderDirectory();') !== -1);
    assert.ok(afterSave.indexOf('renderAgents();') < afterSave.indexOf('modal.close();'));
    // التعديل يملأ النموذج من المسودة نفسها (name/provider/type).
    assert.match(na, /value="\$\{esc\(existing\?\.name \|\| ''\)\}"/);
    assert.match(na, /value="\$\{esc\(existing\?\.provider \|\| ''\)\}"/);
    assert.match(na, /existing\?\.type === 'cli' \? 'selected' : ''/);
    // الدليل يضم صفوف المسودات بشارة «مسودة محلية».
    const dir = src.slice(src.indexOf('function renderDirectory'), src.indexOf('/* ───────────────────────── مساحة التعاون'));
    assert.match(dir, /agentDraftEntries\(drafts\)/);
    assert.match(dir, /statusLabel: 'مسودة محلية'/);
});

/* ── (11) localStorage مشوَّه: JSON فاسد وشكل خاطئ وتخزين محظور ──── */

test('(11) localStorage مشوَّه: JSON فاسد وشكل خاطئ وتخزين محظور — بديل بلا رمي', () => {
    const src = pageJs();
    const deepCopy = constFrom(src, 'deepCopy');
    const loadLS = (store) => new Function('localStorage', 'deepCopy', `${extractFunction(src, 'loadLS')}; return loadLS;`)(store, deepCopy);
    const LS = constFrom(src, 'LS');
    const isDraftsObject = fnFrom(src, 'isDraftsObject', { fns: ['isPlainObject'] });
    const normalizeSettings = fnFrom(src, 'normalizeSettings', { fns: ['isPlainObject'], consts: ['DEFAULT_SETTINGS'] });
    const isValidMode = fnFrom(src, 'isValidMode', { consts: ['MODE_LABEL'] });

    // JSON فاسد → البديل (ونسخة عميقة لا مرجع البديل).
    const fallback = { openai: { type: 'api' } };
    let store = makeStore({ [LS.drafts]: '{bad json' });
    let out = loadLS(store)(LS.drafts, fallback, isDraftsObject);
    assert.deepEqual(out, fallback);
    assert.notEqual(out, fallback, 'loadLS أعاد مرجع البديل نفسه — التعديل سيفسده');
    // JSON سليم بشكل خاطئ (مصفوفة بدل كائن) → {}.
    store = makeStore({ [LS.drafts]: JSON.stringify([]) });
    assert.deepEqual(loadLS(store)(LS.drafts, {}, isDraftsObject), {});
    // قيمة صالحة تُعاد كما هي.
    const good = { openai: { type: 'api', endpoint: 'https://x.example' } };
    store = makeStore({ [LS.drafts]: JSON.stringify(good) });
    assert.deepEqual(loadLS(store)(LS.drafts, {}, isDraftsObject), good);
    // إعدادات: قيمة غير منطقية تُتجاهل ويُستخدم الافتراضي.
    const DEFAULT_SETTINGS = constFrom(src, 'DEFAULT_SETTINGS');
    assert.deepEqual(normalizeSettings({ approve_prod_code: 'yes', autonomous_full: true }), { ...DEFAULT_SETTINGS, autonomous_full: true });
    assert.deepEqual(normalizeSettings('not-an-object'), DEFAULT_SETTINGS);
    assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
    // النمط: صالح / غير صالح.
    assert.equal(isValidMode('direct'), true);
    assert.equal(isValidMode('parallel'), true);
    assert.equal(isValidMode('bogus'), false);
    assert.equal(isValidMode(42), false);
    assert.equal(isValidMode(null), false);
    // تخزين محظور كلياً: loadLS تعيد البديل ولا ترمي.
    const blocked = loadLS(makeStore({}, true));
    assert.doesNotThrow(() => blocked(LS.drafts, {}, isDraftsObject));
    assert.deepEqual(blocked(LS.drafts, {}, isDraftsObject), {});
    // نسخة البديل عميقة: تعديل المعاد لا يمس البديل.
    const copy = loadLS(makeStore())(LS.drafts, fallback, isDraftsObject);
    copy.openai.type = 'mcp';
    assert.equal(fallback.openai.type, 'api');
});

/* ── (12) عزل المستخدم: تبدّل المالك يمسح مفاتيح المركز فقط ──────── */

test('(12) عزل المستخدم: تبدّل المالك يمسح مفاتيح المركز فقط ويصفّر الحالة — بلا بذور', () => {
    const src = pageJs();
    const LS = constFrom(src, 'LS');
    const OWNER_KEY = constFrom(src, 'OWNER_KEY');
    const DEFAULT_SETTINGS = constFrom(src, 'DEFAULT_SETTINGS');
    const fnSrc = extractFunction(src, 'applyOwnerIsolation');
    const runIsolation = (boot, store, init, says) => new Function(
        'boot', 'localStorage', 'LS', 'OWNER_KEY', 'DEFAULT_SETTINGS', 'say', 'init',
        `let settings = init.settings; let drafts = init.drafts; let messages = init.messages; let mode = init.mode;
         let realAgents = init.realAgents; let agentsAvailable = init.agentsAvailable;
         let serverTasks = init.serverTasks; let serverTasksAvailable = init.serverTasksAvailable;
         let serverMemory = init.serverMemory; let serverMemoryAvailable = init.serverMemoryAvailable;
         let serverApprovals = init.serverApprovals; let serverActivity = init.serverActivity;
         let serverActivityAvailable = init.serverActivityAvailable;
         let serverIntegrations = init.serverIntegrations; let integrationsAvailable = init.integrationsAvailable;
         let hermesStatus = init.hermesStatus; let mimoStatus = init.mimoStatus;
         ${fnSrc}
         applyOwnerIsolation(boot);
         return { settings, drafts, messages, mode, realAgents, agentsAvailable, serverTasks, serverTasksAvailable, serverMemory, serverMemoryAvailable, serverApprovals, serverActivity, serverActivityAvailable, serverIntegrations, integrationsAvailable, hermesStatus, mimoStatus };`,
    )(boot, store, LS, OWNER_KEY, DEFAULT_SETTINGS, (t) => says.push(t), init);
    const otherUserData = () => ({
        settings: { approve_prod_code: false },
        drafts: { openai: { type: 'api' }, 'draft-agent-1': { name: 'x', kind: 'agent-draft' } },
        messages: [{ id: 'm9', text: 'رسالة المالك الأول' }],
        mode: 'parallel',
        realAgents: [{ id: 'hermes-agent', name: 'Hermes Agent' }],
        agentsAvailable: true,
        serverTasks: [{ id: 't1', title: 'مهمة' }],
        serverTasksAvailable: true,
        serverMemory: [{ id: 'm1', title: 'ذاكرة' }],
        serverMemoryAvailable: true,
        serverApprovals: [{ id: 'a1' }],
        serverActivity: [{ id: 'e1' }],
        serverActivityAvailable: true,
        serverIntegrations: [{ id: 'i1', provider: 'openai' }],
        integrationsAvailable: true,
        hermesStatus: { ok: true },
        mimoStatus: { ok: true },
    });

    // (أ) مستخدم مختلف: مسح مفاتيح المركز الثلاثة فقط + تصفير الحالة + علامة جديدة.
    {
        const says = [];
        const store = makeStore({
            [OWNER_KEY]: 'user-A',
            [LS.drafts]: JSON.stringify({ openai: { type: 'api' } }),
            'mad3oom-guest-session': 'keep-me',
        });
        const out = runIsolation({ session: { user: { id: 'user-B' } } }, store, otherUserData(), says);
        for (const k of Object.values(LS)) assert.equal(store.has(k), false, `المفتاح ${k} لم يُمسح`);
        assert.equal(store.has('mad3oom-guest-session'), true, 'المسح طال مفتاحاً خارج المركز');
        assert.equal(store.getItem(OWNER_KEY), 'user-B');
        assert.deepEqual(out.settings, DEFAULT_SETTINGS);
        assert.deepEqual(out.drafts, {});
        assert.deepEqual(out.messages, []);
        assert.equal(out.mode, 'direct');
        assert.deepEqual(out.realAgents, []);
        assert.equal(out.agentsAvailable, null);
        assert.deepEqual(out.serverTasks, []);
        assert.equal(out.serverTasksAvailable, null);
        assert.deepEqual(out.serverMemory, []);
        assert.equal(out.serverMemoryAvailable, null);
        assert.deepEqual(out.serverApprovals, []);
        assert.deepEqual(out.serverActivity, []);
        assert.equal(out.serverActivityAvailable, null);
        assert.deepEqual(out.serverIntegrations, []);
        assert.equal(out.integrationsAvailable, null);
        assert.equal(out.hermesStatus, null);
        assert.equal(out.mimoStatus, null);
        assert.equal(says.length, 1);
        assert.match(says[0], /مستخدم آخر/);
        assert.doesNotMatch(says[0], /بذرة|عرض/);
    }
    // (ب) المستخدم نفسه: لا مسح ولا رسالة.
    {
        const says = [];
        const store = makeStore({ [OWNER_KEY]: 'user-B', [LS.drafts]: JSON.stringify({ openai: { type: 'api' } }) });
        const init = otherUserData();
        const out = runIsolation({ session: { user: { id: 'user-B' } } }, store, init, says);
        assert.deepEqual(out.drafts, init.drafts);
        assert.deepEqual(out.realAgents, init.realAgents);
        assert.deepEqual(out.serverTasks, init.serverTasks);
        assert.equal(out.mode, 'parallel');
        assert.equal(store.has(LS.drafts), true);
        assert.equal(says.length, 0);
    }
    // (ج) بلا علامة مخزنة: تُختم بالحالي وتُبقى البيانات.
    {
        const says = [];
        const store = makeStore({});
        const init = otherUserData();
        const out = runIsolation({ session: { user: { id: 'user-B' } } }, store, init, says);
        assert.equal(store.getItem(OWNER_KEY), 'user-B');
        assert.deepEqual(out.drafts, init.drafts);
        assert.equal(says.length, 0);
    }
    // (د) بلا هوية موثوقة: لا شيء يحدث ولا رمي.
    {
        const says = [];
        const store = makeStore({ [OWNER_KEY]: 'user-A' });
        const init = otherUserData();
        assert.doesNotThrow(() => runIsolation({}, store, init, says));
        assert.doesNotThrow(() => runIsolation({ session: {} }, store, init, says));
        assert.equal(store.getItem(OWNER_KEY), 'user-A');
        assert.equal(says.length, 0);
    }
    // (هـ) الهوية مصدرها bootOwnerPage حصراً: session.user.id — لا مصدر مخترع.
    assert.match(src, /boot\?\.session\?\.user\?\.id/);
    // وكتلة التوثيق تصف دورة الحياة المؤقتة صراحة.
    assert.match(src, /دورة حياة المسودات المؤقتة/);
    assert.match(src, /ليست حداً أمنياً/);
});

/* ── (13) عناصر DOM مفقودة ───────────────────────────────────────── */

test('(13) عناصر DOM مفقودة: حارس null في renderSessionIntel ومعالجة #pageStatus', () => {
    const src = pageJs();
    // المحدد الهش القديم أُزيل تمامًا — الهدف يُكتب عبر معرّف ثابت بحارس null.
    assert.doesNotMatch(src, /document\.querySelector\('\.hub-session-list div dd'\)/);
    const intel = src.slice(src.indexOf('function renderSessionIntel'), src.indexOf('/* ───────────────────────── ميمو'));
    assert.match(intel, /const goalEl = \$\('sessionGoal'\);/);
    assert.match(intel, /if \(goalEl\) goalEl\.textContent = /);
    assert.match(intel, /if \(phaseEl\) phaseEl\.textContent = /);
    assert.match(intel, /if \(ctxEl\) ctxEl\.textContent = /);
    assert.match(intel, /if \(sumEl\) sumEl\.textContent = /);
    // openNewCollab يعتمد renderSessionIntel بدل الكتابة المباشرة.
    const collab = src.slice(src.indexOf('function openNewCollab'), src.indexOf('/* ───────────────────────── ربط الخادم'));
    assert.match(collab, /renderSessionIntel\(\);/);
    assert.doesNotMatch(collab, /\.textContent = goal;/);
    // say مع #pageStatus مفقودة: لا رمي.
    const say = makeSay(() => null);
    assert.doesNotThrow(() => say('نص', 'error'));
});

/* ── (14) دورة حياة المودال: المقبض وحده، والفشل يبقي المودال مفتوحاً ── */

test('(14) دورة حياة المودال: كل مسار نجاح يغلق بالمقبض، وكل مسار فشل يبقيه مفتوحاً', () => {
    const src = pageJs();
    // لا إغلاق هش عبر querySelector إطلاقاً.
    assert.equal((src.match(/document\.querySelector\('\.modal\.active\.owner-modal \[data-modal-close\]'\)/g) || []).length, 0);
    // كل نموذج يخزّن مقبض openModal ويغلق به.
    for (const fn of ['openServerTaskDetails', 'openNewServerTask', 'openServerMemoryForm', 'openNewAgent', 'openNewCollab']) {
        const body = extractFunction(src, fn);
        assert.match(body, /const modal = openModal\(/, `${fn}: لا يخزّن مقبض openModal`);
        assert.match(body, /modal\.close\(\);/, `${fn}: لا يغلق بالمقبض`);
    }
    // تأكيد الحذف يستخدم delModal في المسارين (إلغاء + تأكيد).
    assert.match(src, /\$\('srvMemDelCancel'\)\.addEventListener\('click', \(\) => delModal\.close\(\)\);/);
    // مسارات الفشل تعيد قبل أي close: عنوان/اسم/هدف فارغ في كل نموذج.
    for (const [fn, re] of [
        ['openNewServerTask', /if \(!title\) \{[\s\S]*?return;/],
        ['openServerMemoryForm', /if \(!title \|\| !content\) \{[\s\S]*?return;/],
        ['openNewAgent', /if \(!name\) \{[\s\S]*?return;/],
        ['openNewCollab', /if \(!goal\) \{[\s\S]*?return;/],
    ]) {
        const body = extractFunction(src, fn);
        const m = body.match(re);
        assert.ok(m, `${fn}: مسار الفشل مفقود`);
        assert.ok(!m[0].includes('close()'), `${fn}: مسار الفشل يغلق المودال`);
    }
    // الـ wizard: خطأ التحقق يعيد قبل التقدّم وقبل الإغلاق.
    const wizard = src.slice(src.indexOf('function openIntegrationWizard'), src.indexOf('/* ───────────────────────── الموافقات'));
    const submitIdx = wizard.indexOf("form.addEventListener('submit'");
    const submitBlock = wizard.slice(submitIdx, submitIdx + 1400);
    assert.match(submitBlock, /const err = captureWizardStep\(step, form, draft\);/);
    const errBranch = submitBlock.slice(submitBlock.indexOf('if (err)'), submitBlock.indexOf('if (err)') + 220);
    assert.match(errBranch, /return;/);
    assert.ok(!errBranch.includes('close()'), 'خطأ الـ wizard يغلق المودال');
    assert.ok(submitBlock.indexOf('modal.close();') > submitBlock.indexOf('say(`حُفظت مسودة إعداد'), 'الإغلاق يجب أن يأتي بعد التأكيد');
});

/* ── (15) حدود Demo/حقيقي ────────────────────────────────────────── */

test('(15) حدود حقيقي/محلي: approve_* موسومة، والتدقيق من الخادم، والـ KPIs حيّة بلا أرقام مختلقة', () => {
    const html = hubSectionHtml();
    const src = pageJs();
    // كل مفاتيح approve_* الأربعة تحمل شارة «مفروضة من الخادم» (Phase 3:
    // الخادم يفرض الموافقة — أُزيلت شارة «غير منفذة — عرض فقط» القديمة).
    // (4 شارات + جملة توضيحية واحدة في عنوان القسم).
    assert.equal((html.match(/<span class="pill status-neutral">مفروضة من الخادم<\/span>/g) || []).length, 4, 'شارة «مفروضة من الخادم» يجب أن تظهر 4 مرات');
    assert.equal((html.match(/مفروضة من الخادم/g) || []).length, 5);
    for (const key of ['approve_prod_code', 'approve_db', 'approve_external', 'approve_financial']) {
        const idx = html.indexOf(`data-setting="${key}"`);
        assert.ok(idx !== -1, `المفتاح ${key} مفقود من الصفحة`);
        const row = html.slice(Math.max(0, idx - 400), idx);
        assert.match(row, /مفروضة من الخادم/, `المفتاح ${key} بلا شارة`);
    }
    // سجل تدقيق الموافقات الآن من الخادم — لا «محلي فقط» في الصفحة كلها.
    assert.match(html, /وهو السجل الرسمي للموافقات/);
    assert.doesNotMatch(html, /السجل محلي فقط/);
    // قسم النشاط حي منذ Stage 7: أحداث حقيقية من ai_agent_activity عبر
    // list_activity — بلا بذرة ساكنة.
    assert.match(html, /أحداث حقيقية من جدول ai_agent_activity/);
    assert.doesNotMatch(html, /بيانات بذرة ساكنة لا تسجّل أفعالك الحقيقية/);
    // لا أرقام مختلقة: كل الـ KPIs العلوية والتحليلية معرّفات حيّة تُملأ من
    // الخادم، وقيمتها الأولية «—» لا رقماً.
    for (const id of ['kpiTotalAgents', 'kpiConnectedAgents', 'kpiActiveTasks', 'kpiPendingApprovals', 'anTotalAgents', 'anConnectedAgents', 'anActiveSessions', 'anCompletedTasks', 'anFailedTasks', 'anAvgLatency']) {
        assert.ok(html.includes(`id="${id}">—<`), `المعرّف ${id} مفقود أو بلا قيمة أولية «—»`);
    }
    // لوحة الاستخدام الحقيقي موجودة (ai_usage_events) بدل كتلة «غير متاح».
    assert.match(html, /الاستخدام الحقيقي — ai_usage_events/);
    assert.doesNotMatch(html, /استهلاك التوكنات والتكلفة: غير متاح/);
    assert.doesNotMatch(html, /زمن استجابة الوكلاء: غير متاح/);
    // لا بانر عرض ولا كلمة «تجريبي» في الصفحة.
    assert.doesNotMatch(html, /hub-demo-notice|نسخة عرض|تجريبي/);
    // لا حالة connected في JS.
    assert.doesNotMatch(src, /status:\s*'connected'/);
});

/* ── فجوات سابقة — أُصلحت في Phase 1 (كانت توصيفاً للسلوك المكسور) ── */

test('إصلاح: زر «السابق» في الـ wizard يلتقط حقول الخطوة الحالية', () => {
    const src = pageJs();
    const wizard = src.slice(src.indexOf('function openIntegrationWizard'), src.indexOf('/* ───────────────────────── الموافقات'));
    const backIdx = wizard.indexOf("back.addEventListener('click'");
    assert.ok(backIdx !== -1, 'معالج زر السابق مفقود');
    const backBlock = wizard.slice(backIdx, backIdx + 400);
    assert.match(backBlock, /captureWizardStep\(step, form, draft\);/);
    assert.ok(backBlock.indexOf('captureWizardStep') < backBlock.indexOf('step -= 1'), 'الالتقاط يجب أن يسبق التراجع');
});

test('إصلاح: طريقة المصادقة wzAuth تُقرأ وتُحفظ وتُستعاد', () => {
    const src = pageJs();
    assert.match(src, /form\.querySelector\('#wzAuth'\)\?\.value/);
    assert.match(src, /draft\.auth = auth;/);
    const capture = fnFrom(src, 'captureWizardStep', { fns: ['isValidHttpUrl'] });
    const d = {};
    capture(1, stubForm({ '#wzAuth': { value: 'oauth' } }), d);
    assert.equal(d.auth, 'oauth');
});

test('إصلاح: goSection أُزيلت (كانت كوداً ميتاً)', () => {
    const src = pageJs();
    assert.equal((src.match(/goSection/g) || []).length, 0, 'goSection ما زالت موجودة');
});
