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
const pageHtml = () => read('owner/agent-hub.html');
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

test('(1) عدد مواقع say هو 63 بالضبط، وكلها نص غير فارغ ونبرة صالحة', () => {
    const sites = sayCallSites(pageJs());
    assert.equal(sites.length, 63, `مواقع say: ${sites.length} (المتوقع 63) — ${sites.map((s) => s.line).join(',')}`);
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

test('(4) كل مواقع say الـ 63 تعمل بلا رمي مع العنصر الحقيقي', () => {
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

test('(3) الشبكة: نداءان عبر supabase.functions.invoke + fetch واحد مقيَّد لـ hub-agent-runtime — بلا تسجيل', () => {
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
    // fetch خام واحد فقط، داخل callHubRuntime، إلى hub-agent-runtime حصرًا —
    // (وليس invoke) لأن invoke يخفي جسم JSON للأخطاء غير 2xx خلف
    // FunctionsHttpError فتضيع رسائل الخادم العربية. لا fetch آخر.
    const fetches = [...src.matchAll(/\bfetch\s*\(/g)];
    assert.equal(fetches.length, 1, `عدد fetch الخام: ${fetches.length} (المتوقع 1)`);
    const runtimeFn = src.slice(src.indexOf('async function callHubRuntime'), src.indexOf('function runtimeErrorNote'));
    assert.match(runtimeFn, /await fetch\(HUB_RUNTIME_URL\(\)/);
    assert.match(src, /const HUB_RUNTIME_URL = \(\) => `\$\{supabase\.supabaseUrl\}\/functions\/v1\/hub-agent-runtime`/);
    assert.doesNotMatch(runtimeFn, /buildHubSaveBody|draft\._key|secret/);
    // لا يُرسَل السر إلا في جسم hub_save — وليس في أي نداء آخر.
    assert.ok(src.includes("body: buildHubSaveBody(integrationId, draft, secret)"));
    assert.doesNotMatch(src, /secret: draft\._key|api_key: draft\._key/);
});

/* ── (4) تخزين المسودة: localStorage فقط، وبلا سر ─────────────────── */

test('(4) كتلة LS تحوي المفاتيح السبعة فقط، وعلامة المالك منفصلة عنها', () => {
    const src = pageJs();
    const LS = constFrom(src, 'LS');
    assert.deepEqual(Object.keys(LS).sort(), ['approvals', 'audit', 'drafts', 'memory', 'mode', 'settings', 'tasks']);
    assert.equal(LS.drafts, 'mad3oom-agent-hub-drafts-v1');
    assert.equal(constFrom(src, 'OWNER_KEY'), 'mad3oom-agent-hub-owner-v1');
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

test('(6ب) زر الاختبار معطَّل بلا مؤشر خادم، ومعالجته تنادي ai-gateway/test', () => {
    const src = pageJs();
    assert.match(src, /data-integration-test=.*\$\{server \? '' : 'disabled title="احفظ الإعداد على الخادم أولاً"'\}/);
    const handler = src.slice(src.indexOf('[data-integration-test]'), src.indexOf('[data-integration-test]') + 300);
    assert.match(handler, /testHubIntegration\(b\.dataset\.integrationTest\)/);
    assert.doesNotMatch(handler, /غير متاح بعد/);
    // testHubIntegration تنادي ai-gateway/test فقط، وتقرأ الرد المعقَّم فقط.
    const fn = extractFunction(src, 'testHubIntegration');
    assert.match(fn, /supabase\.functions\.invoke\('ai-gateway', \{ body: \{ action: 'test', integration_id \} \}\)/);
    assert.match(fn, /readHubTestResult\(data\)/);
    assert.doesNotMatch(fn, /test_connection/);
    // لا ادعاء نجاح قبل تأكيد الخادم: النجاح مشروط بـ result.ok من الرد.
    assert.match(fn, /last_test_status: result\.ok \? 'success' : 'failed'/);
    assert.match(fn, /say\('جارٍ اختبار الاتصال مع المزوّد…'\);/);
    // agent-manager/test_connection مذكور مرتين فقط — في توضيحين صادقين أنه
    // فحص وصول Hermes لا اختبار اعتماد مزوّد (تعليق الدالة + خطوة الاختبار).
    assert.equal((src.match(/test_connection/g) || []).length, 2);
    assert.match(src, /فحص agent-manager\/test_connection هو فحص وصول لوكيل Hermes فقط، وليس اختبار اعتماد مزوّد/);
});

test('(5) لا مسار يضع أي تكامل أو وكيل في حالة connected/متصل', () => {
    const src = pageJs();
    assert.doesNotMatch(src, /status:\s*'connected'|status\s*=\s*'connected'/);
    assert.doesNotMatch(src, /statusLabel\s*=/);
    // حالات الوكلاء المسموح بها فقط: demo / not-connected / local.
    const agentStatuses = [...src.matchAll(/^\s*status: '([a-z-]+)',/gm)].map((m) => m[1]);
    assert.ok(agentStatuses.length > 0);
    for (const s of agentStatuses) assert.ok(['demo', 'not-connected', 'local'].includes(s), `حالة وكيل غير متوقعة: ${s}`);
    // شارات حالة الوكلاء المسموح بها فقط (داخل مصفوفة AGENTS حصراً):
    // «متصل (تجريبي)» موسومة، أو «غير متصل»، أو «متاح (محلي)».
    // (شارات التكاملات «غير مُكوَّن»/«غير متاح»/«قيد الإعداد» تُفحص أدناه منفصلة.)
    const agentsBlock = src.slice(src.indexOf('const AGENTS = ['), src.indexOf('\n];', src.indexOf('const AGENTS = [')) + 3);
    const labels = [...agentsBlock.matchAll(/statusLabel: '([^']+)',/g)].map((m) => m[1]);
    assert.ok(labels.length > 0);
    for (const l of labels) assert.ok(['متصل (تجريبي)', 'غير متصل', 'متاح (محلي)'].includes(l), `شارة حالة غير متوقعة: ${l}`);
    // حالات التكاملات المسموح بها فقط (داخل مصفوفة INTEGRATIONS حصراً —
    // كلمة 'pending' تظهر أيضاً في مهام/موافقات البذرة فلا تُحسب هنا).
    const intBlock = src.slice(src.indexOf('const INTEGRATIONS = ['), src.indexOf('];', src.indexOf('const INTEGRATIONS = [')) + 2);
    const intStatuses = [...intBlock.matchAll(/status: '(not-configured|unavailable|pending)',/g)].map((m) => m[1]);
    assert.equal(intStatuses.length, 5);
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

test('(9) إعادة التعيين تنفَّذ فعلاً: بذور عميقة + مسح كامل + كل الأقسام تُرسم', () => {
    const src = pageJs();
    const LS = constFrom(src, 'LS');
    const SEED_TASKS = constFrom(src, 'SEED_TASKS');
    const SEED_MEMORY = constFrom(src, 'SEED_MEMORY');
    const SEED_APPROVALS = constFrom(src, 'SEED_APPROVALS');
    const SEED_MESSAGES = constFrom(src, 'SEED_MESSAGES');
    const DEFAULT_SETTINGS = constFrom(src, 'DEFAULT_SETTINGS');
    const deepCopy = constFrom(src, 'deepCopy');

    // استخراج جسم معالج النقر على resetDemoBtn (توازن أقواس حقيقي).
    const marker = "$('resetDemoBtn').addEventListener('click', () => {";
    const start = src.indexOf(marker);
    assert.ok(start !== -1, 'معالج إعادة التعيين مفقود');
    const open = src.indexOf('{', start + marker.length - 1);
    let depth = 0;
    let i = open;
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        if (src[i] === '}') { depth--; if (depth === 0) break; }
    }
    const body = src.slice(open + 1, i);

    const store = makeStore({
        [LS.tasks]: JSON.stringify([{ id: 'TASK-9', title: 'x', status: 'completed' }]),
        [LS.drafts]: JSON.stringify({ 'draft-agent-1': { name: 'x', kind: 'agent-draft' } }),
        [LS.settings]: JSON.stringify({ approve_prod_code: false, autonomous_full: true }),
        'mad3oom-guest-session': 'keep-me',
    });
    const calls = [];
    const renderStub = (name) => () => calls.push(name);
    const settingsBoxes = [
        { dataset: { setting: 'approve_prod_code' }, checked: false },
        { dataset: { setting: 'autonomous_full' }, checked: true },
    ];
    const documentStub = { querySelectorAll: (sel) => (sel === '[data-setting]' ? settingsBoxes : []) };
    const says = [];
    const appliedModes = [];
    const initState = {
        tasks: [{ ...SEED_TASKS[0], status: 'completed' }],
        memory: [{ ...SEED_MEMORY[0], title: 'معدَّل' }],
        approvals: [{ ...SEED_APPROVALS[0], status: 'approved' }],
        audit: [{ at: 'x', actor: 'y', action: 'z' }],
        settings: { approve_prod_code: false, autonomous_full: true },
        drafts: { 'draft-agent-1': { name: 'x', provider: 'p', type: 'api', kind: 'agent-draft' }, openai: { type: 'api' } },
        messages: [{ id: 'm9', from: 'human', type: 'normal', taskId: '', at: '00:00', text: 'رسالة جلسة' }],
        mode: 'parallel',
    };
    const run = new Function(
        'localStorage', 'LS', 'SEED_TASKS', 'SEED_MEMORY', 'SEED_APPROVALS', 'SEED_MESSAGES', 'DEFAULT_SETTINGS', 'deepCopy', 'init',
        'renderAgents', 'renderDirectory', 'renderParticipants', 'renderTimeline', 'renderTasks', 'renderMemory', 'renderActivity', 'renderIntegrations', 'renderApprovals', 'renderAudit', 'renderAnalyticsBars', 'applyMode', 'say', 'document',
        `let tasks = init.tasks; let memory = init.memory; let approvals = init.approvals; let audit = init.audit;
         let settings = init.settings; let drafts = init.drafts; let messages = init.messages; let mode = init.mode;
         ${body}
         return { tasks, memory, approvals, audit, settings, drafts, messages, mode };`,
    );
    const out = run(store, LS, SEED_TASKS, SEED_MEMORY, SEED_APPROVALS, SEED_MESSAGES, DEFAULT_SETTINGS, deepCopy, initState,
        renderStub('renderAgents'), renderStub('renderDirectory'), renderStub('renderParticipants'), renderStub('renderTimeline'),
        renderStub('renderTasks'), renderStub('renderMemory'), renderStub('renderActivity'), renderStub('renderIntegrations'),
        renderStub('renderApprovals'), renderStub('renderAudit'), renderStub('renderAnalyticsBars'),
        (...a) => appliedModes.push(a), (t) => says.push(t), documentStub);

    // مفاتيح المركز السبعة مُسحت؛ مفاتيح خارج المركز لم تُمس.
    for (const k of Object.values(LS)) assert.equal(store.has(k), false, `المفتاح ${k} لم يُمسح`);
    assert.equal(store.has('mad3oom-guest-session'), true, 'المسح طال مفتاحاً خارج المركز');
    // الحالة عادت إلى البذور والافتراضيات.
    assert.deepEqual(out.tasks, SEED_TASKS);
    assert.deepEqual(out.memory, SEED_MEMORY);
    assert.deepEqual(out.approvals, SEED_APPROVALS);
    assert.deepEqual(out.audit, []);
    assert.deepEqual(out.settings, DEFAULT_SETTINGS);
    assert.deepEqual(out.drafts, {}, 'مسودات الوكلاء اليتيمة (draft-agent-*) لم تُمسح');
    assert.deepEqual(out.messages, SEED_MESSAGES);
    assert.equal(out.mode, 'direct');
    // النسخ عميقة فعلاً: كائنات البذور غير مشارَكة، وتعديل المعاد لا يفسدها.
    assert.notEqual(out.tasks[0], SEED_TASKS[0], 'إعادة التعيين تشارك كائنات البذرة (نسخة ضحلة)');
    out.tasks[0].status = 'failed';
    assert.equal(SEED_TASKS[0].status, 'review', 'تعديل مهمة بعد إعادة التعيين أفسد البذرة');
    // كل الأقسام الـ 11 أُعيد رسمها.
    for (const r of ['renderAgents', 'renderDirectory', 'renderParticipants', 'renderTimeline', 'renderTasks', 'renderMemory', 'renderActivity', 'renderIntegrations', 'renderApprovals', 'renderAudit', 'renderAnalyticsBars']) {
        assert.ok(calls.includes(r), `القسم ${r} لم يُعَد رسمه بعد إعادة التعيين`);
    }
    assert.deepEqual(appliedModes, [['direct', { silent: true }]]);
    // مفاتيح الإعدادات في DOM أُعيدت إلى الافتراضيات.
    assert.equal(settingsBoxes[0].checked, true);
    assert.equal(settingsBoxes[1].checked, false);
    assert.equal(says.length, 1);
    assert.match(says[0], /أُعيد تعيين بيانات العرض/);
    // اتساق ما بعد إعادة التحميل: مفاتيح LS أُزيلت فـ loadLS تعيد البذور.
    const loadLS = new Function('localStorage', 'deepCopy', `${extractFunction(src, 'loadLS')}; return loadLS;`)(store, deepCopy);
    const isTaskArray = fnFrom(src, 'isTaskArray', { fns: ['isPlainObject'] });
    const reloaded = loadLS(LS.tasks, SEED_TASKS, isTaskArray);
    assert.deepEqual(reloaded, SEED_TASKS);
    assert.notEqual(reloaded[0], SEED_TASKS[0]);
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
    const SEED_TASKS = constFrom(src, 'SEED_TASKS');
    const LS = constFrom(src, 'LS');
    const isTaskArray = fnFrom(src, 'isTaskArray', { fns: ['isPlainObject'] });
    const isDraftsObject = fnFrom(src, 'isDraftsObject', { fns: ['isPlainObject'] });
    const normalizeSettings = fnFrom(src, 'normalizeSettings', { fns: ['isPlainObject'], consts: ['DEFAULT_SETTINGS'] });
    const isValidMode = fnFrom(src, 'isValidMode', { consts: ['MODE_LABEL'] });

    // JSON فاسد → البذرة (ونسخة عميقة لا مرجع البذرة).
    let store = makeStore({ [LS.tasks]: '{bad json' });
    let out = loadLS(store)(LS.tasks, SEED_TASKS, isTaskArray);
    assert.deepEqual(out, SEED_TASKS);
    assert.notEqual(out[0], SEED_TASKS[0], 'loadLS أعاد مرجع البذرة نفسه — التعديل سيفسدها');
    // JSON سليم بشكل خاطئ (كائن بدل مصفوفة) → البذرة.
    store = makeStore({ [LS.tasks]: JSON.stringify({ not: 'array' }) });
    assert.deepEqual(loadLS(store)(LS.tasks, SEED_TASKS, isTaskArray), SEED_TASKS);
    // عنصر بشكل خاطئ (id رقمي) → البذرة.
    store = makeStore({ [LS.tasks]: JSON.stringify([{ id: 1, title: 'x', status: 'pending' }]) });
    assert.deepEqual(loadLS(store)(LS.tasks, SEED_TASKS, isTaskArray), SEED_TASKS);
    // قيمة صالحة تُعاد كما هي.
    const good = [{ id: 'TASK-9', title: 'مهمة محفوظة', status: 'pending' }];
    store = makeStore({ [LS.tasks]: JSON.stringify(good) });
    assert.deepEqual(loadLS(store)(LS.tasks, SEED_TASKS, isTaskArray), good);
    // مسودات كمصفوفة بدل كائن → {}.
    store = makeStore({ [LS.drafts]: JSON.stringify([]) });
    assert.deepEqual(loadLS(store)(LS.drafts, {}, isDraftsObject), {});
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
    assert.doesNotThrow(() => blocked(LS.tasks, SEED_TASKS, isTaskArray));
    assert.deepEqual(blocked(LS.tasks, SEED_TASKS, isTaskArray), SEED_TASKS);
    // نسخة البديل عميقة: تعديل المعاد لا يمس البذرة.
    const copy = loadLS(makeStore())(LS.tasks, SEED_TASKS, isTaskArray);
    copy[0].status = 'failed';
    assert.equal(SEED_TASKS[0].status, 'review');
});

/* ── (12) عزل المستخدم: تبدّل المالك يمسح مفاتيح المركز فقط ──────── */

test('(12) عزل المستخدم: تبدّل المالك يمسح مفاتيح المركز فقط ويبدأ من البذور', () => {
    const src = pageJs();
    const LS = constFrom(src, 'LS');
    const OWNER_KEY = constFrom(src, 'OWNER_KEY');
    const SEED_TASKS = constFrom(src, 'SEED_TASKS');
    const SEED_MEMORY = constFrom(src, 'SEED_MEMORY');
    const SEED_APPROVALS = constFrom(src, 'SEED_APPROVALS');
    const SEED_MESSAGES = constFrom(src, 'SEED_MESSAGES');
    const DEFAULT_SETTINGS = constFrom(src, 'DEFAULT_SETTINGS');
    const deepCopy = constFrom(src, 'deepCopy');
    const fnSrc = extractFunction(src, 'applyOwnerIsolation');
    const runIsolation = (boot, store, init, says) => new Function(
        'boot', 'localStorage', 'LS', 'OWNER_KEY', 'deepCopy', 'SEED_TASKS', 'SEED_MEMORY', 'SEED_APPROVALS', 'SEED_MESSAGES', 'DEFAULT_SETTINGS', 'say', 'init',
        `let tasks = init.tasks; let memory = init.memory; let approvals = init.approvals; let audit = init.audit;
         let settings = init.settings; let drafts = init.drafts; let messages = init.messages; let mode = init.mode;
         ${fnSrc}
         applyOwnerIsolation(boot);
         return { tasks, memory, approvals, audit, settings, drafts, messages, mode };`,
    )(boot, store, LS, OWNER_KEY, deepCopy, SEED_TASKS, SEED_MEMORY, SEED_APPROVALS, SEED_MESSAGES, DEFAULT_SETTINGS, (t) => says.push(t), init);
    const otherUserData = () => ({
        tasks: [{ id: 'TASK-9', title: 'مهمة المالك الأول', status: 'completed' }],
        memory: [], approvals: [], audit: [{ at: 'x', actor: 'y', action: 'z' }],
        settings: { approve_prod_code: false },
        drafts: { openai: { type: 'api' }, 'draft-agent-1': { name: 'x', kind: 'agent-draft' } },
        messages: [{ id: 'm9', text: 'رسالة المالك الأول' }],
        mode: 'parallel',
    });

    // (أ) مستخدم مختلف: مسح مفاتيح المركز السبعة فقط + بذور + علامة جديدة.
    {
        const says = [];
        const store = makeStore({
            [OWNER_KEY]: 'user-A',
            [LS.tasks]: JSON.stringify([{ id: 'TASK-9' }]),
            [LS.drafts]: JSON.stringify({ openai: { type: 'api' } }),
            'mad3oom-guest-session': 'keep-me',
        });
        const out = runIsolation({ session: { user: { id: 'user-B' } } }, store, otherUserData(), says);
        for (const k of Object.values(LS)) assert.equal(store.has(k), false, `المفتاح ${k} لم يُمسح`);
        assert.equal(store.has('mad3oom-guest-session'), true, 'المسح طال مفتاحاً خارج المركز');
        assert.equal(store.getItem(OWNER_KEY), 'user-B');
        assert.deepEqual(out.tasks, SEED_TASKS);
        assert.deepEqual(out.memory, SEED_MEMORY);
        assert.deepEqual(out.approvals, SEED_APPROVALS);
        assert.deepEqual(out.audit, []);
        assert.deepEqual(out.settings, DEFAULT_SETTINGS);
        assert.deepEqual(out.drafts, {});
        assert.deepEqual(out.messages, SEED_MESSAGES);
        assert.equal(out.mode, 'direct');
        assert.equal(says.length, 1);
        assert.match(says[0], /لمستخدم آخر/);
    }
    // (ب) المستخدم نفسه: لا مسح ولا رسالة.
    {
        const says = [];
        const store = makeStore({ [OWNER_KEY]: 'user-B', [LS.tasks]: JSON.stringify([{ id: 'TASK-9' }]) });
        const init = otherUserData();
        const out = runIsolation({ session: { user: { id: 'user-B' } } }, store, init, says);
        assert.deepEqual(out.tasks, init.tasks);
        assert.deepEqual(out.drafts, init.drafts);
        assert.equal(out.mode, 'parallel');
        assert.equal(store.has(LS.tasks), true);
        assert.equal(says.length, 0);
    }
    // (ج) بلا علامة مخزنة: تُختم بالحالي وتُبقى البيانات.
    {
        const says = [];
        const store = makeStore({});
        const init = otherUserData();
        const out = runIsolation({ session: { user: { id: 'user-B' } } }, store, init, says);
        assert.equal(store.getItem(OWNER_KEY), 'user-B');
        assert.deepEqual(out.tasks, init.tasks);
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

test('(13) عناصر DOM مفقودة: حارس null في openNewCollab ومعالجة #pageStatus', () => {
    const src = pageJs();
    const collab = src.slice(src.indexOf('function openNewCollab'), src.indexOf('/* ───────────────────────── التهيئة'));
    assert.match(collab, /const goalDd = document\.querySelector\('\.hub-session-list div dd'\);/);
    assert.match(collab, /if \(goalDd\) goalDd\.textContent = goal;/);
    assert.doesNotMatch(collab, /document\.querySelector\('\.hub-session-list div dd'\)\.textContent = goal;/);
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
    for (const fn of ['openTaskDetails', 'openNewTask', 'openMemoryForm', 'openNewAgent', 'openNewCollab']) {
        const body = extractFunction(src, fn);
        assert.match(body, /const modal = openModal\(/, `${fn}: لا يخزّن مقبض openModal`);
        assert.match(body, /modal\.close\(\);/, `${fn}: لا يغلق بالمقبض`);
    }
    // تأكيد الحذف يستخدم delModal في المسارين (إلغاء + تأكيد).
    assert.match(src, /\$\('memDelCancel'\)\.addEventListener\('click', \(\) => delModal\.close\(\)\);/);
    // مسارات الفشل تعيد قبل أي close: عنوان/اسم/هدف فارغ في كل نموذج.
    for (const [fn, re] of [
        ['openNewTask', /if \(!title\) \{[\s\S]*?return;/],
        ['openMemoryForm', /if \(!title\) \{[\s\S]*?return;/],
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

test('(15) حدود Demo/حقيقي: approve_* موسومة، والتدقيق محلي فقط، والنشاط حي', () => {
    const html = pageHtml();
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
    // ملاحظة أن سجل التدقيق محلي فقط وليس مدعوماً من الخادم.
    assert.match(html, /السجل محلي فقط في هذا المتصفح وليس مدعوماً من الخادم/);
    // قسم النشاط حي منذ Stage 7: أحداث حقيقية من ai_agent_activity عبر
    // list_activity — بلا بذرة ساكنة.
    assert.match(html, /أحداث حقيقية من جدول ai_agent_activity/);
    assert.doesNotMatch(html, /بيانات بذرة ساكنة لا تسجّل أفعالك الحقيقية/);
    // لا أرقام مختلقة: التوكنات/التكلفة/زمن الاستجابة «غير متاح».
    assert.match(html, /استهلاك التوكنات والتكلفة: غير متاح/);
    assert.match(html, /زمن استجابة الوكلاء: غير متاح/);
    // KPI «متصل فعلياً» قيمته 0 في كل ظهور.
    const kpiHits = [...html.matchAll(/متصل فعلياً<\/p><p class="kpi-value">(\d+)<\/p>/g)].map((m) => m[1]);
    assert.ok(kpiHits.length >= 1, 'KPI متصل فعلياً مفقود');
    for (const v of kpiHits) assert.equal(v, '0');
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

test('إصلاح: إعادة تعيين بيانات العرض تعيد drafts/settings وترسم كل الأقسام', () => {
    const src = pageJs();
    const marker = "$('resetDemoBtn').addEventListener('click', () => {";
    const start = src.indexOf(marker);
    assert.ok(start !== -1, 'معالج إعادة التعيين مفقود');
    const reset = src.slice(start, start + 2000);
    assert.match(reset, /drafts = \{\};/);
    assert.match(reset, /settings = \{ \.\.\.DEFAULT_SETTINGS \};/);
    assert.match(reset, /tasks = deepCopy\(SEED_TASKS\);/);
    assert.match(reset, /memory = deepCopy\(SEED_MEMORY\);/);
    assert.match(reset, /approvals = deepCopy\(SEED_APPROVALS\);/);
    assert.match(reset, /renderIntegrations\(\);/);
    assert.match(reset, /renderAgents\(\);/);
    assert.match(reset, /renderDirectory\(\);/);
    assert.match(reset, /renderParticipants\(\);/);
    assert.match(reset, /renderApprovals\(\);/);
    assert.match(reset, /renderAudit\(\);/);
    assert.match(reset, /renderAnalyticsBars\(\);/);
    assert.doesNotMatch(reset, /\.slice\(\)/);
});

test('إصلاح: goSection أُزيلت (كانت كوداً ميتاً)', () => {
    const src = pageJs();
    assert.equal((src.match(/goSection/g) || []).length, 0, 'goSection ما زالت موجودة');
});
