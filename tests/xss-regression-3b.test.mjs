/**
 * اختبارات Regression للمرحلة 3B — حراس إصلاحات XSS ‏X1–X6 (المرحلة الثانية).
 * التصميم المعتمد: mad3oom-p0-2026-12-16/09-phase3b-test-design.md
 * 38 اختبارًا (34 أصلية + متغيرات sanitizeUrl في معالجة 3B + إغلاق بقية forum + SAN-41/42) بآليتين فقط: A ساكن نصي، B استخراج helper وتنفيذه بـnew Function
 * بعد مراجعة نصية موثقة. لا محاكاة DOM، لا متصفح، لا شبكة، لا كتابة.
 * مصدر البيانات: نصوص ملفات اللقطة وحمولات ثابتة هنا فقط.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const MCP_FILES = ['assets/js/admin/mcp.js', 'mcp/mcp.js'];

// استخراج نص تعريف دالة بموازنة أقواس (نفس نمط ملف الـ34).
function extractFn(src, name) {
    const re = new RegExp(`(?:export\\s+)?function\\s+${name}\\s*\\(`);
    const m = re.exec(src);
    assert.ok(m, `الدالة ${name} غير موجودة`);
    let i = src.indexOf('{', m.index);
    let depth = 0;
    const start = m.index;
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) break;
    }
    return src.slice(start, i + 1).replace(/^export\s+/, '');
}

// تنفيذ helper مستخرج. الأجسام المستخرجة رُوجعت نصيًا قبل التشغيل
// (sanitizeUrl/safeColor/escapeHtml: regex وreplace نقية بلا استدعاء خارجي،
// عدا sanitizeUrl في forum التي تستدعي escapeHtml من نفس الملف فنحقنها).
function evalHelper(rel, name, deps = []) {
    const src = read(rel);
    const parts = deps.map((d) => extractFn(src, d));
    parts.push(extractFn(src, name));
    const fakeDocument = {
        createElement: () => {
            let text = '';
            return {
                set textContent(v) { text = String(v ?? ''); },
                get innerHTML() {
                    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                },
            };
        },
    };
    return new Function('document', parts.join('\n') + `; return ${name};`)(fakeDocument);
}

// R-7أ: القبول بحسب سياسة كل مورد — توثيق MCP خارجي https أي مضيف
// (http و// يُرقّيان)، ومرفقات/شعار تخزين Supabase فقط. النسبي العاري مرفوض الكل.
const URL_ACCEPT = ['https://example.com/docs', 'http://example.com/a?b=1', '/local/path', '//cdn.example.com/x.js'];
const STORAGE_ACCEPT = ['https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/sign/tickets/t1/a.pdf?token=x', '/local/path'];
const URL_REJECT = ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', '\\\\evil.example.com', '   javascript:alert(1)'];

function assertSanitizeUrl(fn, label, { accept = URL_ACCEPT } = {}) {
    for (const u of accept) {
        assert.notEqual(fn(u), '', `${label}: يجب قبول ${u}`);
    }
    assert.equal(fn('relative/page.html'), '', `${label}: النسبي العاري مرفوض R-7أ`);
    for (const u of URL_REJECT) {
        assert.equal(fn(u), '', `${label}: يجب رفض ${JSON.stringify(u)}`);
    }
    assert.equal(fn(null), '', `${label}: null مرفوض`);
    assert.equal(fn(''), '', `${label}: فارغ مرفوض`);
}

/* ===== مجموعة MCP (9) ===== */

test('3B-MCP-1 كل data-mcp-action له مفتاح في MCP_CLICK_ACTIONS والعكس في النسختين', () => {
    for (const rel of MCP_FILES) {
        const src = read(rel);
        const tpl = new Set([...src.matchAll(/data-mcp-action="([^"]+)"/g)].map((m) => m[1]));
        const tableBlock = src.slice(src.indexOf('const MCP_CLICK_ACTIONS'), src.indexOf("document.addEventListener('click'"));
        const keys = new Set([...tableBlock.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]));
        assert.deepEqual([...tpl].sort(), [...keys].sort(), `${rel}: عدم تطابق إجراءات النقر`);
    }
});

test('3B-MCP-2 كل data-mcp-change له مفتاح في MCP_CHANGE_ACTIONS والعكس ويمرر el.checked', () => {
    for (const rel of MCP_FILES) {
        const src = read(rel);
        const tpl = new Set([...src.matchAll(/data-mcp-change="([^"]+)"/g)].map((m) => m[1]));
        const tableBlock = src.slice(src.indexOf('const MCP_CHANGE_ACTIONS'), src.indexOf("document.addEventListener('change'"));
        const keys = new Set([...tableBlock.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]));
        assert.deepEqual([...tpl].sort(), [...keys].sort(), `${rel}: عدم تطابق إجراءات التغيير`);
        for (const line of tableBlock.split('\n').filter((l) => /^\s*'[^']+':/.test(l))) {
            assert.match(line, /el\.checked/, `${rel}: معالج تغيير بلا el.checked: ${line.trim()}`);
        }
    }
});

test('3B-MCP-3 صفر onclick/onchange ببيانات ديناميكية في نسختي mcp', () => {
    for (const rel of MCP_FILES) {
        const src = read(rel);
        assert.equal((src.match(/onclick\s*=/g) || []).length, 0, `${rel}: onclick متبقٍّ`);
        assert.equal((src.match(/onchange\s*=/g) || []).length, 0, `${rel}: onchange متبقٍّ`);
    }
});

test('3B-MCP-4 sanitizeUrl docs_url في النسختين يقبل الآمن ويرفض الخطر والمموه', () => {
    for (const rel of MCP_FILES) assertSanitizeUrl(evalHelper(rel, 'sanitizeUrl'), rel);
});

test('3B-MCP-5 docs_url المرفوض لا ينتج href (شرط إخفاء نصي في النسختين)', () => {
    for (const rel of MCP_FILES) {
        const src = read(rel);
        assert.match(src, /const docsUrl = sanitizeUrl\((?:c|entry)\.docs_url\)/, `${rel}: لا تنقية docs_url`);
        assert.match(src, /docsUrl \? `[^`]*href="\$\{escapeHtml\(docsUrl\)\}"/, `${rel}: href غير مشروط/غير مهرّب`);
        assert.doesNotMatch(src, /href="\$\{(?:c|entry)\.docs_url\}"/, `${rel}: href خام`);
    }
});

test('3B-MCP-6 تحويل is_active: قالب true/false صريح والمعالج يقارن === true حصرًا', () => {
    for (const rel of MCP_FILES) {
        const src = read(rel);
        const tpl = [...src.matchAll(/data-mcp-active="([^"]*)"/g)].map((m) => m[1]);
        assert.ok(tpl.length >= 2, `${rel}: قوالب data-mcp-active مفقودة`);
        for (const v of tpl) assert.match(v, /is_active \? 'true' : 'false'/, `${rel}: قيمة active غير صريحة: ${v}`);
        const handlers = [...src.matchAll(/el\.dataset\.mcpActive === 'true'/g)];
        assert.equal(handlers.length, 2, `${rel}: مقارنات mcpActive ليست اثنتين`);
        assert.doesNotMatch(src, /dataset\.mcpActive(?!\s*===)/, `${rel}: تمرير mcpActive بلا تحويل boolean`);
    }
});

test('3B-MCP-7 server?.id الغائب ينتج فارغًا لا undefined في النسختين', () => {
    // تحديث R-7ب (لا تخفيف): عقد المعرّفات صار safeId بقائمة سماح
    // صارمة بدل escapeHtml وحده — الهروب كان يمرّر قيمة مشوّهة مهرّبة،
    // وsafeId يرفضها كلها فارغةً. فالغائب/الفارغ/المحقون كلها ''،
    // والمعرّف المشروع (UUID/slug) يمر كما هو.
    for (const rel of MCP_FILES) {
        const src = read(rel);
        assert.equal([...src.matchAll(/data-mcp-id="\$\{safeId\(server\?\.id\)\}"/g)].length, 3,
            `${rel}: مواضع safeId(server?.id) ليست ثلاثة`);
        assert.ok(!src.includes('${escapeHtml(server?.id)}'), `${rel}: عاد escapeHtml(server?.id)`);
        const safeId = evalHelper(rel, 'safeId');
        assert.equal(safeId(undefined), '', `${rel}: safeId(undefined) ليست فارغة`);
        assert.equal(safeId(null), '', `${rel}: safeId(null) ليست فارغة`);
        assert.equal(safeId('550e8400-e29b-41d4-a716-446655440000'),
            '550e8400-e29b-41d4-a716-446655440000', `${rel}: UUID مشروع مرفوض`);
        for (const bad of ['"><svg onload=alert(1)>', 'a b', 'a"b', "a'b", 'a/b', '-lead']) {
            assert.equal(safeId(bad), '', `${rel}: معرّف محقون مرّ: ${bad}`);
        }
    }
});

test('3B-MCP-8 سمات data في mcp مهرّبة وبحث البطاقات يستخدم CSS.escape', () => {
    // تحديث R-7ب (لا تخفيف): سمات المعرّفات الحقيقية (id/key) صارت
    // safeId بقائمة سماح — أشد من الهروب لأنه يرفض القيمة كلها — بينما
    // القيم المعتمة (row/tool/copy: اسم أداة/قيمة نسخ) تبقى escapeHtml
    // في سمة مقتبسة لأن تشويهها يكسر وظيفتها. أي سمة بلا أحدهما مرفوضة،
    // وid/key بالهروب وحده مرفوضة أيضًا حتى لا يرتد العقد صامتًا.
    for (const rel of MCP_FILES) {
        const src = read(rel);
        const attrs = [...src.matchAll(/data-mcp-(id|key|row|tool|copy)="([^"]*)"/g)];
        assert.ok(attrs.length > 10, `${rel}: سمات data قليلة غير متوقعة`);
        for (const [, kind, v] of attrs) {
            if (!v.includes('${')) continue;
            if (kind === 'id' || kind === 'key') {
                assert.match(v, /^\$\{safeId\(/, `${rel}: سمة معرّف بلا safeId: ${v}`);
            } else {
                assert.match(v, /^\$\{escapeHtml\(/, `${rel}: سمة data غير مهرّبة: ${v}`);
            }
        }
        assert.match(src, /CSS\.escape\(/, `${rel}: لا CSS.escape في بحث البطاقات`);
        // تصحيح إيجابية كاذبة (معالجة 3B): التأكيد السابق رفض أي
        // interpolation داخل querySelector لا يبدأ بـCSS.escape، فالتقط
        // connectorType رغم أنه مقيد داخليًا بـternary إلى قيمتين حرفيتين
        // ('oauth_connector'/'mcp_server') لا معرّف مستخدم. التأكيد الدقيق:
        // كل interpolation داخل querySelector إما CSS.escape(...) أو
        // connectorType، وكل تعريف connectorType مقيد بذلك الـternary،
        // وعدد التعريفات يساوي عدد الاستخدامات فلا مصدر آخر للقيمة.
        const interpolations = [...src.matchAll(/querySelector\(`[^`]*\$\{([^}]+)\}/g)].map((m) => m[1].trim());
        assert.ok(interpolations.length >= 4, `${rel}: مواضع querySelector أقل من المتوقع`);
        for (const expr of interpolations) {
            assert.ok(expr.startsWith('CSS.escape(') || expr === 'connectorType',
                `${rel}: querySelector بمعرّف خام غير مقيد: ${expr}`);
        }
        const constrained = [...src.matchAll(/const connectorType = (?:entry|s)\.connector_type === 'oauth_connector' \? 'oauth_connector' : 'mcp_server';/g)];
        assert.equal(constrained.length, interpolations.filter((e) => e === 'connectorType').length,
            `${rel}: connectorType غير مقيد بـternary داخلي في كل مواضعه`);
    }
});

test('3B-MCP-9 بقايا كتالوج mcp موثقة كما هي (حارس تغيير صامت لا ادعاء أمان)', () => {
    // تحديث R-7ب (لا تخفيف): brandColor داخل style صار safeColor بقائمة
    // سماح (hex/rgb/hsl عددي) بدل escapeHtml — الهروب يمنع كسر السمة
    // لكنه لا يمنع حقن CSS (red;position:fixed;inset:0) داخلها.
    for (const rel of MCP_FILES) {
        const src = read(rel);
        assert.match(src, /function connectorIconSvg\(/, `${rel}: connectorIconSvg تغيّرت`);
        assert.match(src, /background:\$\{safeColor\(c\.brandColor\)\}/, `${rel}: brandColor بلا safeColor`);
        assert.ok(!src.includes('${escapeHtml(c.brandColor)}'), `${rel}: عاد escapeHtml(c.brandColor)`);
        const safeColor = evalHelper(rel, 'safeColor');
        assert.equal(safeColor('#3ECF8E'), '#3ECF8E', `${rel}: لون كتالوج مشروع مرفوض`);
        assert.equal(safeColor('red;position:fixed;inset:0;z-index:9999'), '#64748b',
            `${rel}: حقن CSS مرّ من safeColor`);
    }
});

/* ===== مجموعة Forum (5) ===== */

test('3B-FORUM-11 صفر معالج inline ببيانات وكل data-forum-action له case والعكس', () => {
    const src = read('forum.js');
    assert.doesNotMatch(src, /onclick\s*=\s*"[^"]*\$\{/, 'forum: onclick ببيانات');
    const tpl = new Set([...src.matchAll(/data-forum-action="([^"]+)"/g)].map((m) => m[1]));
    const cases = new Set([...src.matchAll(/case '([^']+)':/g)].map((m) => m[1]));
    assert.deepEqual([...tpl].sort(), [...cases].sort(), 'forum: عدم تطابق إجراءات التفويض');
});

test('3B-FORUM-12 حارس تسجيل التفويض مرة واحدة موجود نصيًا', () => {
    const src = read('forum.js');
    assert.match(src, /let forumDelegationRegistered = false;/);
    // تصحيح إيجابية كاذبة (معالجة 3B): التأكيد السابق عدّ كل
    // addEventListener('click') في الملف فوجد 6 (مستمع تفويض document
    // واحد + خمسة مستمعين مباشرين على أزرار ثابتة لا علاقة لهم بالتفويض
    // ولا يتضاعفون مع إعادة الرسم). التأكيد الدقيق: مستمع click واحد
    // على document تحديدًا، داخل setupForumDelegation وبعد حارس
    // التسجيل مرة واحدة مباشرة.
    assert.match(src, /function setupForumDelegation\(\) \{\s*if \(forumDelegationRegistered\) return;\s*forumDelegationRegistered = true;\s*document\.addEventListener\('click'/,
        'forum: مستمع التفويض ليس بعد الحارس داخل setupForumDelegation');
    assert.equal((src.match(/document\.addEventListener\('click'/g) || []).length, 1,
        'forum: مستمع تفويض document ليس واحدًا');
});

test('3B-FORUM-13 sanitizeUrl أفاتار forum يقبل الآمن ويرفض الخطر والمموه', () => {
    const fn = evalHelper('forum.js', 'sanitizeUrl', ['escapeHtml']);
    // R-7أ: أفاتار forum من تخزين Supabase أو داخلي فقط، ويرجع مهرّبًا.
    assert.notEqual(fn('https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/avatars/u1/a.png'), '');
    assert.equal(fn('https://example.com/a.png'), '');
    assert.equal(fn('//cdn.example.com/a.png'), '');
    assert.notEqual(fn('/avatars/a.png'), '');
    assert.notEqual(fn('./a.png'), '');
    for (const u of URL_REJECT) assert.equal(fn(u), '', `forum: يجب رفض ${JSON.stringify(u)}`);
    assert.match(fn('https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/avatars/u1/a.png?x=1&y=2'), /&amp;/, 'forum: الناتج يجب أن يكون مهرّبًا');
});

test('3B-FORUM-14 سمات id/data-forum-id مهرّبة وerror.message مهرّب', () => {
    const src = read('forum.js');
    for (const m of src.matchAll(/data-forum-id="([^"]*)"/g)) {
        assert.match(m[1], /^\$\{(?:escapeHtml\(|id|pid)/, `forum: data-forum-id غير مهرّب: ${m[1]}`);
    }
    assert.match(src, /const id = escapeHtml\(reply\.id\);/, 'forum: reply.id غير مهرّب عند التعريف');
    assert.match(src, /id="view-more-\$\{escapeHtml\(rootId\)\}"/, 'forum: id العرض غير مهرّب');
    assert.match(src, /\$\{escapeHtml\(error\.message\)\}/, 'forum: error.message غير مهرّب');
    assert.doesNotMatch(src, /\$\{error\.message\}/, 'forum: error.message خام');
});

test('3B-FORUM-15 oninput/onkeydown محرر المنتدى ثابتان بلا interpolation', () => {
    const src = read('forum.js');
    const inline = [...src.matchAll(/\bon(?:input|keydown)="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(inline.length >= 2, 'forum: معالجا المحرر الثابتان مفقودان');
    for (const v of inline) assert.doesNotMatch(v, /\$\{/, `forum: معالج inline ببيانات: ${v}`);
});

/* ===== مجموعة Rewards (4) ===== */

test('3B-REWARDS-17 أزرار موافقة/رفض/عرض data attributes ومستمعون بعد الرسم بلا onclick ببيانات', () => {
    const src = read('admin-rewards.js');
    assert.doesNotMatch(src, /onclick\s*=\s*"[^"]*\$\{/, 'rewards: onclick ببيانات');
    for (const cls of ['approve-report-btn', 'reject-report-btn', 'view-report-btn']) {
        assert.match(src, new RegExp(`class="[^"]*${cls}[^"]*"[^>]*data-report-id="\\$\\{escapeHtml\\(report\\.id\\)\\}"`), `rewards: زر ${cls} بلا data-report-id مهرّب`);
        assert.match(src, new RegExp(`querySelectorAll\\('\\.${cls}'\\)`), `rewards: لا ربط مستمعين لـ${cls}`);
    }
});

test('3B-REWARDS-18 class الحالة قائمة سماح والخطورة لون ثابت والنص مهرّب', () => {
    const src = read('admin-rewards.js');
    assert.match(src, /\['pending', 'approved', 'rejected'\]\.includes\(report\.status\) \? report\.status : 'unknown'/);
    assert.match(src, /status-\$\{statusClass\}/);
    assert.doesNotMatch(src, /status-\$\{report\.status\}/, 'rewards: حالة خام في class');
    assert.match(src, /background: \$\{getSeverityColor\(report\.severity\)\}/, 'rewards: لون الخطورة ليس من دالة ثابتة');
    assert.match(src, /\$\{escapeHtml\(report\.severity\)\}/, 'rewards: نص الخطورة غير مهرّب');
});

test('3B-REWARDS-19 نقاط null فارغة وغير الرقمية لا تكسر القالب', () => {
    const src = read('admin-rewards.js');
    assert.match(src, /data-estimated-points="\$\{escapeHtml\(report\.estimated_points\)\}"/, 'rewards: نقاط غير مهرّبة في سمة');
    assert.match(src, /btn\.dataset\.estimatedPoints === '' \? null : Number\(btn\.dataset\.estimatedPoints\)/, 'rewards: تحويل النقاط الحدّي مفقود');
    assert.doesNotMatch(src, /onclick\s*=\s*"[^"]*points/, 'rewards: نقاط داخل onclick');
});

test('3B-REWARDS-20 مودال الموافقة وتفاصيل البلاغ وسبب الرفض مهرّبة', () => {
    const src = read('admin-rewards.js');
    for (const field of ['report.title', 'report.problem_type', 'report.severity', 'report.description', 'report.rejection_reason']) {
        assert.match(src, new RegExp(`escapeHtml\\(${field.replace('.', '\\.')}\\)`), `rewards: ${field} غير مهرّب`);
        assert.doesNotMatch(src, new RegExp(`\\$\\{${field.replace('.', '\\.')}\\}`), `rewards: ${field} خام`);
    }
});

/* ===== مجموعة Tickets (5) ===== */

test('3B-TICKETS-22 زر الانتحال data-user-id مهرّب ومستمع بلا onclick ببيانات', () => {
    const src = read('tickets.html');
    assert.doesNotMatch(src, /onclick\s*=\s*"[^"]*\$\{/, 'tickets: onclick ببيانات');
    assert.match(src, /class="[^"]*impersonate-btn" data-user-id="\$\{escapeHtml\(t\.user_id\)\}"/);
    assert.match(src, /impersonateUser\(btn\.dataset\.userId\)/);
});

test('3B-TICKETS-23 sanitizeUrl صورة التذكرة يقبل الآمن ويرفض الخطر والمرفوض يخفي الحاوي', () => {
    assertSanitizeUrl(evalHelper('assets/js/admin/dashboard.js', 'sanitizeUrl'), 'dashboard', { accept: STORAGE_ACCEPT });
    const src = read('assets/js/admin/dashboard.js');
    assert.match(src, /const safeImageUrl = sanitizeUrl\(ticket\.image_url\);/);
    assert.match(src, /if \(safeImageUrl\) \{[\s\S]*?imgContainer\.style\.display = 'block';[\s\S]*?\} else \{\s*\n\s*imgContainer\.style\.display = 'none';/);
});

test('3B-TICKETS-24 class حالة التذكرة قائمة سماح في الملفين والنص مهرّب', () => {
    for (const rel of ['tickets.html', 'assets/js/admin/dashboard.js']) {
        const src = read(rel);
        assert.match(src, /\['open', 'in-progress', 'resolved'\]\.includes\(t(?:icket)?\.status\) \? t(?:icket)?\.status : 'unknown'/, `${rel}: لا قائمة سماح حالة`);
        assert.doesNotMatch(src, /status-\$\{t(?:icket)?\.status\}/, `${rel}: حالة خام في class`);
    }
    assert.match(read('assets/js/admin/dashboard.js'), /\$\{escapeHtml\(t\.status\)\}/, 'dashboard: نص الحالة غير مهرّب');
});

test('3B-TICKETS-25 قص التقييم 0-5 نصيًا وقيم حدّية لا ترمي ولا تتجاوز', () => {
    const src = read('tickets.html');
    assert.match(src, /const rating = Math\.max\(0, Math\.min\(5, Number\(t\.rating\) \|\| 0\)\);/, 'tickets: صيغة قص التقييم تغيّرت');
    const clamp = (v) => Math.max(0, Math.min(5, Number(v) || 0));
    assert.equal(clamp(7), 5);
    assert.equal(clamp(-1), 0);
    assert.equal(clamp('abc'), 0);
    assert.equal(clamp(null), 0);
    assert.equal('★'.repeat(clamp(7)).length, 5);
});

test('3B-TICKETS-26 رابط المحادثة encodeURIComponent وescapeHtml معًا', () => {
    const src = read('tickets.html');
    assert.match(src, /href="\/admin\/inbox\.html\?session=\$\{escapeHtml\(encodeURIComponent\(t\.chat_session_id\)\)\}"/);
    assert.doesNotMatch(src, /session=\$\{t\.chat_session_id\}/, 'tickets: معرّف جلسة خام في href');
});

/* ===== حالات حدّية عابرة (11) ===== */

test('3B-X-28 safeColor بريد الموظف يقبل hex/rgb/hsl عدديًا ويرفض حقن CSS', () => {
    const fn = evalHelper('assets/js/employee-mailbox.js', 'safeColor');
    for (const ok of ['#abc', '#a1b2c3', '#a1b2c3d4', 'rgb(1, 2, 3)', 'rgba(1,2,3,0.5)', 'hsl(120, 50%, 50%)']) {
        assert.equal(fn(ok), ok, `safeColor: يجب قبول ${ok}`);
    }
    for (const bad of ['red;}</style><script>alert(1)</script>', 'var(--x)', 'expression(alert(1))', 'url(javascript:alert(1))', 'red;position:fixed;inset:0', '', null]) {
        assert.equal(fn(bad), '#3b82f6', `safeColor: يجب رفض ${JSON.stringify(bad)}`);
    }
});

test('3B-X-29 settings شعار/favicon عبر sanitizeUrl وdata مرفوض ومعاينة FileReader موثقة', () => {
    const src = read('assets/js/admin/settings.js');
    assert.match(src, /const logoUrl = sanitizeUrl\(settings\.logo_url\);/);
    assert.match(src, /const faviconUrl = sanitizeUrl\(settings\.favicon_url\);/);
    assert.match(src, /if \(logoUrl\) logoPreview\.src = logoUrl;/);
    assert.match(src, /FileReader/, 'settings: معاينة FileReader المحلية مفقودة');
    const fn = evalHelper('assets/js/admin/settings.js', 'sanitizeUrl');
    assert.equal(fn('data:image/png;base64,iVBOR'), '', 'settings: data: يجب أن تُرفض بقرار المرحلة الثانية');
});

test('3B-X-30 sanitizeUrl settings يقبل الآمن ويرفض الخطر والمموه', () => {
    assertSanitizeUrl(evalHelper('assets/js/admin/settings.js', 'sanitizeUrl'), 'settings', { accept: STORAGE_ACCEPT });
});

test('3B-X-31 activity تفاصيل غائبة فارغة ولا ازدواج تهريب في formatActivityMessage', () => {
    const svc = read('activity-service.js');
    assert.match(svc, /const details = log\.details \|\| \{\};/);
    assert.match(svc, /escapeHtml\(details\.ticket_number \|\| ''\)/);
    const log = read('assets/js/admin/activity-log.js');
    assert.match(log, /const activityMsg = formatActivityMessage\(a\);/);
    assert.doesNotMatch(log, /escapeHtml\(formatActivityMessage\(a\)\)/, 'activity-log: تهريب مزدوج');
    assert.match(log, /\$\{escapeHtml\(JSON\.stringify\(a\.details, null, 2\)\)\}/, 'activity-log: JSON تفاصيل غير مهرّب');
});

test('3B-X-32 settings JSON قواعد مهرّب بعد stringify والغائب لا يرمي', () => {
    const src = read('assets/js/admin/settings.js');
    assert.match(src, /escapeHtml\(\(JSON\.stringify\(rule\.conditions\) \|\| ''\)\.substring\(0, 30\)\)/);
    assert.match(src, /escapeHtml\(\(JSON\.stringify\(rule\.actions\) \|\| ''\)\.substring\(0, 30\)\)/);
    assert.doesNotMatch(src, /\$\{JSON\.stringify\(rule\./, 'settings: JSON خام في قالب');
});

test('3B-X-33 send-email value ونص option مهرّبان', () => {
    const src = read('assets/js/admin/send-email.js');
    assert.match(src, /<option value="\$\{escapeHtml\(u\.id\)\}">\$\{escapeHtml\(u\.full_name \|\| u\.email\)\} \(\$\{escapeHtml\(u\.email\)\}\)<\/option>/);
    assert.doesNotMatch(src, /<option value="\$\{u\./, 'send-email: option خام');
});

test('3B-X-34 customer-history روابط encode وescape وسمات note/delete مهرّبة', () => {
    const src = read('customer-history.js');
    for (const pat of [
        /ticket_id=\$\{escapeHtml\(encodeURIComponent\(t\.id\)\)\}/,
        /ticket_id=\$\{escapeHtml\(encodeURIComponent\(s\.ticket_id\)\)\}/,
        /session=\$\{escapeHtml\(encodeURIComponent\(s\.id\)\)\}/,
        /phone=\$\{escapeHtml\(encodeURIComponent\(profile\.phone\)\)\}/,
        /data-note-id="\$\{escapeHtml\(n\.id\)\}"/,
        /data-delete-id="\$\{escapeHtml\(n\.id\)\}"/,
    ]) assert.match(src, pat, `customer-history: نمط مفقود ${pat}`);
    assert.doesNotMatch(src, /ch-chip-\$\{(?!escapeHtml)/, 'customer-history: class chip خام');
});

test('3B-X-35 banned/my-users/super-users سمات معرّفات مهرّبة وصفر onclick ببيانات', () => {
    for (const rel of ['assets/js/admin/banned.js', 'assets/js/admin/my-users.js', 'assets/js/admin/super-users.js']) {
        const src = read(rel);
        assert.doesNotMatch(src, /onclick\s*=\s*"[^"]*\$\{/, `${rel}: onclick ببيانات`);
        const attrs = [...src.matchAll(/data-(?:id|user-id|role)="([^"]*)"/g)].map((m) => m[1]);
        assert.ok(attrs.length >= 2, `${rel}: سمات معرّفات مفقودة`);
        for (const v of attrs) assert.match(v, /^\$\{escapeHtml\(/, `${rel}: سمة غير مهرّبة: ${v}`);
    }
});

test('3B-X-36 suggestions class قائمة بيضاء وتصنيف بديل خام مهرّب', () => {
    const src = read('admin/suggestions.html');
    assert.match(src, /status-\$\{\['pending', 'reviewed', 'implemented'\]\.includes\(s\.status\) \? s\.status : 'pending'\}/);
    assert.match(src, /\$\{escapeHtml\(categoryMap\[s\.category\] \|\| s\.category\)\}/);
    assert.doesNotMatch(src, /status-\$\{s\.status\}/, 'suggestions: حالة خام في class');
});

test('3B-X-37 escapeHtml في الملفات العشرين حمولات إضافية عربي واقتباسات وكيان جاهز', () => {
    const files = [
        'tickets.html', 'assets/js/admin/dashboard.js', 'admin-rewards.js', 'admin/suggestions.html',
        'assets/js/admin/banned.js', 'assets/js/admin/my-users.js', 'assets/js/admin/super-users.js',
        'assets/js/admin/activity-log.js', 'assets/js/admin/settings.js', 'assets/js/admin/send-email.js',
        'assets/js/employee-mailbox.js', 'assets/js/admin/mailbox.js', 'assets/js/admin/employee-mailboxes.js',
        'assets/js/admin/admin-utils.js', 'forum.js', 'customer-history.js', 'script.js',
        'modules/profiles/app.js', 'assets/js/admin/mcp.js', 'mcp/mcp.js',
    ];
    assert.equal(files.length, 20);
    for (const rel of files) {
        const esc = evalHelper(rel, 'escapeHtml');
        assert.match(esc('محمود "أ" \'ب\' <ج> & د'), /^محمود &quot;أ&quot; &#0?39;ب&#0?39; &lt;ج&gt; &amp; د$/, `${rel}: حمولة عربي/اقتباسات`);
        assert.match(esc('&amp;'), /^&amp;amp;$/, `${rel}: كيان جاهز يجب أن يهرّب & لا أن يمر`);
        assert.doesNotMatch(esc('<script>alert(1)</script>'), /<script>/, `${rel}: script خام`);
    }
});

test('3B-X-38 حارس نطاق: عدّ innerHTML في الأسطح الـ21 مطابق للموثق وصفر معالج inline ببيانات', () => {
    const expected = {
        'activity-service.js': 0, 'admin-rewards.js': 6, 'admin/suggestions.html': 3,
        'assets/js/admin/activity-log.js': 3, 'assets/js/admin/admin-utils.js': 4,
        'assets/js/admin/banned.js': 1, 'assets/js/admin/dashboard.js': 6,
        'assets/js/admin/employee-mailboxes.js': 5, 'assets/js/admin/mailbox.js': 7,
        'assets/js/admin/mcp.js': 55, 'assets/js/admin/my-users.js': 2,
        'assets/js/admin/send-email.js': 1, 'assets/js/admin/settings.js': 12,
        'assets/js/admin/super-users.js': 5, 'assets/js/employee-mailbox.js': 49,
        'customer-history.js': 30, 'forum.js': 22, 'mcp/mcp.js': 52,
        'modules/profiles/app.js': 5, 'script.js': 0, 'tickets.html': 2,
    };
    assert.equal(Object.keys(expected).length, 21);
    for (const [rel, count] of Object.entries(expected)) {
        const src = read(rel);
        assert.equal((src.match(/innerHTML/g) || []).length, count, `${rel}: تغيّر عدد مصارف innerHTML — يحتاج مراجعة`);
        assert.doesNotMatch(src, /\bon(?:click|change|input|keydown|error|load)\s*=\s*"[^"]*\$\{/, `${rel}: معالج inline ببيانات`);
    }
});

test('3B-X-39 sanitizeUrl متغيرات الشرطة العكسية والتمويه في نسخ mcp وsettings المصلحة', () => {
    // تغطية متغيرات بقية \\evil (معالجة 3B): زوج شرطة/عكسية بأي ترتيب
    // أو تكرار، مموّهًا بمسافات أو أحرف تحكم، ومخططات مموّهة — كلها رفض.
    // النطاق: نسختا mcp متطابقتان؛ وsettings انفصلت في R-7أ بسياسة
    // تخزين-فقط للشعار فلا تطابق mcp بعد اليوم. dashboard للمقارنة في
    // الزوج الأساسي، وforum يغطيها 3B-FORUM-40 أدناه.
    const bodies = ['assets/js/admin/mcp.js', 'mcp/mcp.js', 'assets/js/admin/settings.js']
        .map((rel) => extractFn(read(rel), 'sanitizeUrl'));
    assert.equal(bodies[1], bodies[0], 'نسختا mcp غير متطابقتين في sanitizeUrl');
    assert.notEqual(bodies[2], bodies[0], 'settings يجب أن تختلف عن mcp بسياسة R-7أ');
    const reject = [
        '\\\\evil.example.com', '\\/evil.example.com', '/\\evil.example.com',
        '\\\\\\\\evil.example.com', '  \\/evil.example.com', '\u0001\\\\evil.example.com',
        '\n\\/evil.example.com', ' \u007f/\\evil.example.com', '/ /evil.example.com',
        'ht tps://evil.example.com', 'https:\\\\evil.example.com', 'https:/\\evil.example.com',
        'java script:alert(1)', ' javascript:alert(1)', '\u0000javascript:alert(1)',
    ];
    // R-7أ: mcp توثيق خارجي https أي مضيف؛ settings شعار تخزين فقط.
    // النسبي العاري و../ والمسافة الداخلية والعكسية مرفوضة في الكل.
    const acceptByRel = {
        'assets/js/admin/mcp.js': ['https://example.com/docs', 'http://example.com/a?b=1', '//cdn.example.com/x.js', '/local/path', './page.html'],
        'mcp/mcp.js': ['https://example.com/docs', 'http://example.com/a?b=1', '//cdn.example.com/x.js', '/local/path', './page.html'],
        'assets/js/admin/settings.js': ['https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/platform-assets/logo/1.png', '/local/path', './page.html'],
    };
    const rejectExtra = ['relative/page.html', '../page.html', 'page.html?x=1&y=2', '/local path/page.html', 'images\\logo.png'];
    for (const rel of ['assets/js/admin/mcp.js', 'mcp/mcp.js', 'assets/js/admin/settings.js']) {
        const fn = evalHelper(rel, 'sanitizeUrl');
        for (const u of [...reject, ...rejectExtra]) assert.equal(fn(u), '', `${rel}: يجب رفض ${JSON.stringify(u)}`);
        for (const u of acceptByRel[rel]) assert.notEqual(fn(u), '', `${rel}: يجب قبول ${JSON.stringify(u)}`);
        assert.equal(fn('  /local/path  '), '/local/path', `${rel}: قص المسافات الطرفية`);
    }
    const mcpFn = evalHelper('assets/js/admin/mcp.js', 'sanitizeUrl');
    assert.equal(mcpFn('https://example.com/a\tb'), 'https://example.com/ab', 'mcp: تحكم يُزال من الناتج');
    assert.equal(mcpFn('http://example.com/docs'), 'https://example.com/docs', 'mcp: ترقية http');
    const dash = evalHelper('assets/js/admin/dashboard.js', 'sanitizeUrl');
    for (const u of ['\\\\evil.example.com', '\\/evil.example.com', '/\\evil.example.com']) {
        assert.equal(dash(u), '', `dashboard: يجب رفض ${JSON.stringify(u)} (اتساق الزوج الأساسي)`);
    }
});

test('3B-FORUM-40 sanitizeUrl forum يرفض زوج الشرطة/العكسية ومموهاته ويحفظ سياسة المنتدى الأضيق', () => {
    // إغلاق بقية forum (اعتماد 2026-12-16 21:21): كانت تقبل '/\evil'
    // لأنها تكتفي بـstartsWith('/'). الآن نفس منطق نسخ mcp/settings
    // المعالجة، مع بقاء سياسة المنتدى الأضيق والناتج المهرّب.
    const fn = evalHelper('forum.js', 'sanitizeUrl', ['escapeHtml']);
    const reject = [
        '/\\evil.example.com', '\\\\evil.example.com', '\\/evil.example.com',
        '\\\\\\\\evil.example.com', '/\\/evil.example.com', '  /\\evil.example.com',
        '/ /evil.example.com', '/ \\evil.example.com', '\\ /evil.example.com',
        '/\t\\evil.example.com', '/\n\\evil.example.com', '\u0001/\\evil.example.com',
        ' \u007f/\\evil.example.com', '\n\\/evil.example.com',
        'https:\\\\evil.example.com', 'https:/\\evil.example.com', 'ht tps://evil.example.com',
        'javascript:alert(1)', 'java script:alert(1)', 'data:image/png;base64,AAAA',
        // سياسة المنتدى الأضيق تبقى: النسبي العاري و../ مرفوضان كما كانا،
        // فلا توسيع لقبول المسارات أو البروتوكولات.
        'relative/a.png', '../a.png', 'images\\logo.png',
    ];
    for (const u of reject) assert.equal(fn(u), '', `forum: يجب رفض ${JSON.stringify(u)}`);
    // R-7أ: أي مضيف خارجي مرفوض ولو https/http// — الأفاتار تخزين/داخلي.
    for (const u of ['https://example.com/a.png', 'http://example.com/a.png?b=1',
        '//cdn.example.com/a.png', '/local path/a.png']) {
        assert.equal(fn(u), '', `forum: يجب رفض ${JSON.stringify(u)}`);
    }
    const accept = [
        'https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/avatars/u1/a.png',
        '/avatars/a.png', './a.png',
    ];
    for (const u of accept) assert.notEqual(fn(u), '', `forum: يجب قبول ${JSON.stringify(u)}`);
    // التطبيع والتهريب: التحكم يُزال من الناتج، الطرفي يُقص، والناتج مهرّب.
    assert.equal(fn('https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/avatars/u1/a\tb.png'),
        'https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/avatars/u1/ab.png', 'forum: تحكم داخل رابط مقبول');
    assert.equal(fn('  /avatars/a.png  '), '/avatars/a.png', 'forum: قص المسافات الطرفية');
    assert.equal(fn('https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/avatars/u1/a.png?x=1&y=2'),
        'https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/avatars/u1/a.png?x=1&amp;y=2', 'forum: الناتج مهرّب');
    assert.equal(fn(null), '', 'forum: null مرفوض');
    assert.equal(fn(''), '', 'forum: فارغ مرفوض');
});

test('SAN-41 notifications-page روابط داخلية فقط SAN-02 ورفض كل مضيف خارجي وتمويه', () => {
    // قرار المالك: زر «فتح الصفحة المرتبطة» داخلي فقط. القبول محصور في
    // أشكال الروابط الداخلية المثبتة من كاتبي الإشعارات في اللقطة
    // (مسارات .html مطلقة المسار أو نسبية عارية مع استعلام).
    const fn = evalHelper('assets/js/admin/notifications-page.js', 'sanitizeUrl', ['escapeHtml']);
    const accept = [
        '/dashboard.html?page=wallet&tab=history',
        '/customer-subscriptions.html',
        'admin-dashboard.html?tab=rewards',
        'customer-dashboard.html?tab=rewards',
        'admin/tickets.html?ticket=123',
        'customer-dashboard.html?ticket=456',
        'admin/suggestions.html?id=789',
    ];
    for (const u of accept) assert.notEqual(fn(u), '', `notifications: يجب قبول داخلي مثبت ${u}`);
    assert.equal(
        fn('/dashboard.html?page=wallet&tab=history'),
        '/dashboard.html?page=wallet&amp;tab=history',
        'notifications: الناتج مهرّب فلا كسر سمة',
    );
    assert.ok(!fn('/a.html?x="onmouseover="y').includes('"'), 'notifications: اقتباس الاستعلام مهرّب');
    const reject = [
        'https://external.example/x.html', 'http://external.example/x.html',
        '//external.example/x.html', '\\\\external.example', '/\\external.example',
        '/\\\\external.example', '\\/external.example',
        '/\t\\external.example', '/\r\\external.example', '/\n\\external.example',
        '/\u0000\\external.example', '/\u007f\\external.example',
        'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)', 'java script:alert(1)', 'java\tscript:alert(1)',
        'java\nscript:alert(1)', ' javascript:alert(1)', '\u0000javascript:alert(1)',
        'https:\\\\external.example', 'https:/\\external.example', 'ht tps://external.example',
        'external.example/x.html', '../admin/tickets.html', '/..%2fadmin/tickets.html'.replace('%2f', '/'),
        '/local path/page.html', 'admin/tickets.html?ticket=1 2',
        'mailto:a@external.example', '#fragment', '?tab=rewards',
    ];
    for (const u of reject) assert.equal(fn(u), '', `notifications: يجب رفض ${JSON.stringify(u)}`);
    for (const u of [null, undefined, '', 0, 123, true, {}, []]) {
        assert.equal(fn(u), '', `notifications: قيمة غير نصية/فارغة ${String(u)}`);
    }
});

test('SAN-42 tickets وcustomer-dashboard إصلاح SAN-01 مع حفظ روابط المرفقات المشروعة', () => {
    // سياسة المرفقات R-7أ: رابط موقّع/عام من تخزين Supabase المثبت
    // (storage-urls/tickets-service) أو فاتورة قديمة mad3oom.com/.online
    // أو داخلي فقط؛ أي مضيف آخر ولو https/http// مرفوض، والزوج
    // الشرطة/العكسية ومموهاته مرفوضة كنسخة forum المعالجة.
    const bodies = ['assets/js/admin/tickets.js', 'customer-dashboard.js']
        .map((rel) => extractFn(read(rel), 'sanitizeUrl'));
    assert.equal(bodies[1], bodies[0], 'tickets وcustomer-dashboard غير متطابقتين في sanitizeUrl');
    const portalEscape = extractFn(read('assets/js/customer/portal-ui.js'), 'escapeHtml');
    const fns = {
        'assets/js/admin/tickets.js': evalHelper('assets/js/admin/tickets.js', 'sanitizeUrl', ['escapeHtml']),
        'customer-dashboard.js': new Function(
            portalEscape + '\n' + bodies[1] + '; return sanitizeUrl;',
        )(),
    };
    const reject = [
        '/\\evil.example', '/\\\\evil.example', '\\/evil.example', '\\\\evil.example',
        '\\\\\\\\evil.example', '/\\/evil.example', '  /\\evil.example',
        '/\t\\evil.example', '/\r\\evil.example', '/\n\\evil.example',
        '/\u0000\\evil.example', '/\u007f\\evil.example', '/ /evil.example',
        '/ \\evil.example', '\\ /evil.example',
        'javascript:alert(1)', 'data:image/png;base64,AAAA', 'vbscript:msgbox(1)',
        'java script:alert(1)', 'java\tscript:alert(1)', '\u0000javascript:alert(1)',
        'https:\\\\evil.example', 'https:/\\evil.example', 'ht tps://evil.example',
        'relative/a.png', '../a.png', 'images\\logo.png',
    ];
    const accept = [
        'https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/sign/tickets/t1/file.pdf?token=abc',
        'https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/tickets/t1/file.pdf',
        'https://mad3oom.com/invoice.html?t=tok',
        'https://mad3oom.online/invoice.html?t=tok',
        '/local/path.png', './a.png',
    ];
    const rejectHosts = [
        'https://storage.example.test/storage/v1/object/sign/tickets/t1/file.pdf',
        'https://invoices.example.test/invoice/123.pdf',
        'http://example.com/a.png?b=1', '//cdn.example.com/a.png',
        '/local path/a.png',
    ];
    for (const [rel, fn] of Object.entries(fns)) {
        for (const u of [...reject, ...rejectHosts]) assert.equal(fn(u), '', `${rel}: يجب رفض ${JSON.stringify(u)}`);
        for (const u of accept) assert.notEqual(fn(u), '', `${rel}: يجب قبول مشروع ${u}`);
        assert.equal(fn('https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/tickets/a\tb.pdf'),
            'https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/tickets/ab.pdf', `${rel}: تحكم يُزال من الناتج`);
        assert.equal(fn('https://mad3oom.com/invoice.html?t=1&x=2'),
            'https://mad3oom.com/invoice.html?t=1&amp;x=2', `${rel}: الناتج مهرّب`);
        assert.ok(!fn('https://mad3oom.com/invoice.html?t="onmouseover="y').includes('"'), `${rel}: اقتباس مرفوض`);
        for (const u of [null, undefined, '', 0, 123, true, {}, []]) {
            assert.equal(fn(u), '', `${rel}: قيمة غير نصية/فارغة ${String(u)}`);
        }
    }
});
