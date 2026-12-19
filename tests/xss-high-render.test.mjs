/**
 * اختبارات رجوع XSS عالية الخطورة (X1–X6 من تدقيق 2026-12-11).
 *
 * بلا متصفح حي، على نمط tests/employee-mailbox.render.test.mjs الساكن،
 * لكن بحمولات حقيقية تُنفَّذ على دوال escape المستخرجة من المصدر نفسه:
 *
 *  1. مصارف القوالب (X1–X4): لا interpolation خام لحقل يتحكم فيه
 *     العميل/المستخدم داخل innerHTML. الإصلاح المقبول أيٌّ من: تهريب
 *     الحقل بـ escape/esc/sanitize عند المصرف، أو تهريبه عند تعريف
 *     المتغير المشتق، أو حذف الصفحة/الملف، أو العرض بـ textContent
 *     (عندها لا يبقى interpolation خام أصلًا).
 *  2. دوال escape (X5 + أي helper يُضاف لأسطح X1–X4): تُستخرج من
 *     الملف (أو من وحدة مستوردة) وتُشغَّل بحمولات نص وattribute؛
 *     يجب أن تهرّب & < > " ' كلها. النسخة الضعيفة عبر textContent
 *     تهرّب &<> فقط فتفشل هنا كما فشلت في المتصفح.
 *  3. MCP (X6): لا بيانات مضمّنة داخل onclick="..." إطلاقًا؛ كيانات
 *     HTML تُفك قبل تنفيذ JS فلا يكفي التهريب داخل سلسلة JS.
 *
 * الحقول المستبعدة عمدًا من «الملوّثة»: المعرّفات (id/user_id)،
 * والحالات enum (status)، والتواريخ والأرقام — ليست مصارف التدقيق،
 * ومذكورة في قائمة تحقق المنسق كبقايا كامنة لا كفشل هنا.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

function readIfExists(rel) {
    const abs = path.join(ROOT, rel);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
}

/** جسم الملف بلا تعليقات، مع حفظ أرقام الأسطر الأصلية في التقارير. */
function codeOnly(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
        .split('\n')
        .map((line) => (line.trim().startsWith('//') ? '' : line))
        .join('\n');
}

/* ── استخراج interpolations القوالب ─────────────────────────────────── */

/** كل `${...}` في المصدر مع رقم السطر، بموازنة أقواس واقتباسات. */
function interpolations(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
        const start = src.indexOf('${', i);
        if (start === -1) break;
        let depth = 1;
        let j = start + 2;
        let quote = null;
        while (j < src.length && depth > 0) {
            const ch = src[j];
            if (quote) {
                if (ch === '\\') j++;
                else if (ch === quote) quote = null;
            } else if (ch === "'" || ch === '"' || ch === '`') {
                quote = ch;
            } else if (ch === '{') depth++;
            else if (ch === '}') depth--;
            j++;
        }
        const expr = src.slice(start + 2, j - 1);
        out.push({ expr, line: src.slice(0, start).split('\n').length });
        i = start + 2; // تابع من الداخل أيضًا: قوالب متداخلة تُفحص
    }
    return out;
}

// getSeverityColor يعيد hex ثابتًا من خريطة مغلقة فقط، فهو آمن بذاته.
const ESCAPE_CALL = /^\s*(?:escape\w*|esc|sanitize\w*|encodeURIComponent|DOMPurify\.sanitize|getSeverityColor)\s*\(/;

/** إزالة استدعاءات escape المتوازنة الأقواس من تعبير (تهريب متداخل). */
function stripEscapeCalls(expr) {
    let out = expr;
    const re = /(?:escape\w*|esc|sanitize\w*|encodeURIComponent|DOMPurify\.sanitize|getSeverityColor)\s*\(/g;
    let m;
    while ((m = re.exec(out))) {
        let depth = 1;
        let j = m.index + m[0].length;
        let quote = null;
        while (j < out.length && depth > 0) {
            const ch = out[j];
            if (quote) {
                if (ch === '\\') j++;
                else if (ch === quote) quote = null;
            } else if (ch === "'" || ch === '"' || ch === '`') quote = ch;
            else if (ch === '(') depth++;
            else if (ch === ')') depth--;
            j++;
        }
        out = out.slice(0, m.index) + "''" + out.slice(j);
        re.lastIndex = m.index + 2;
    }
    return out;
}

/**
 * ما يبقى من التعبير بعد حذف ما لا يُخرج قيمة المستخدم:
 * استدعاءات escape، وفهارس الخرائط الثابتة categoryMap[s.category]،
 * وشرط ternary (الصدق فقط لا يُعرض). البديل الخام بعد || يبقى ويُبلَّغ.
 */
function outputPart(expr) {
    let out = stripEscapeCalls(expr);
    out = out.replace(/\[[^\[\]]*\]/g, '[]');
    const q = out.indexOf('?');
    if (q !== -1 && !out.slice(0, q).includes('||')) {
        // شرط قبل ? على المستوى الأعلى تقريبًا؛ ?. ليست ternary
        if (out[q + 1] !== '.') out = out.slice(q + 1);
    }
    return out;
}

/** متغيرات عُرّفت مسبقًا بقيمة مهرّبة: const x = escapeHtml(...) */
function preEscapedVars(src) {
    const vars = new Set();
    const re = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:escape\w*|esc|sanitize\w*)\s*\(/g;
    let m;
    while ((m = re.exec(src))) vars.add(m[1]);
    return vars;
}

/**
 * لا interpolation خام لأي حقل ملوّث في الملف.
 * tainted: قائمة regex لحقول/متغيرات مشتقة يتحكم فيها مستخدم.
 * ملف محذوف = إصلاح مقبول (حذف الصفحة القديمة).
 */
function assertNoRawInterpolation(rel, tainted, label) {
    const raw = readIfExists(rel);
    if (raw === null) return; // حُذف الملف: لا مصرف
    const src = codeOnly(raw);
    const srcLines = src.split('\n');
    const safeVars = preEscapedVars(src);
    const violations = [];
    for (const { expr, line } of interpolations(src)) {
        if (ESCAPE_CALL.test(expr)) continue;
        // سياق نصي لا HTML: textContent/innerText/confirm لا ينفّذ وسومًا
        const lineText = srcLines[line - 1] || '';
        if (/\.(?:textContent|innerText)\s*=/.test(lineText)) continue;
        if (/\b(?:confirm|alert)\s*\(/.test(lineText)) continue;
        const trimmed = expr.trim();
        if (/^[A-Za-z_$][\w$]*$/.test(trimmed) && safeVars.has(trimmed)) continue;
        // تعبير يبدأ بمتغير مهرّب مسبقًا مع بديل ثابت: ${userName || '—'}
        const head = trimmed.match(/^([A-Za-z_$][\w$]*)\s*(?:\|\||\?\?)/);
        if (head && safeVars.has(head[1])) continue;
        const emitted = outputPart(expr);
        for (const pattern of tainted) {
            if (pattern.test(emitted)) {
                violations.push(`${rel}:${line}  \${${expr.trim().slice(0, 90)}}`);
                break;
            }
        }
    }
    assert.deepEqual(
        violations, [],
        `${label}: interpolations خام لحقول مستخدم داخل HTML:\n${violations.join('\n')}`
    );
}

/* ── استخراج دالة escape وتشغيلها بحمولات ───────────────────────────── */

/** جسم دالة escapeHtml/esc من المصدر (function أو arrow)، أو null. */
function extractEscapeFn(src) {
    const patterns = [
        /(?:export\s+)?(?:async\s+)?function\s+(escape\w*|esc)\s*\([^)]*\)\s*\{/,
        /(?:const|let|var)\s+(escape\w*|esc)\s*=\s*(?:function\s*)?\([^)]*\)\s*(?:=>\s*)?\{/,
        /(?:const|let|var)\s+(escape\w*|esc)\s*=\s*[A-Za-z_$][\w$]*\s*=>\s*\{/,
    ];
    for (const re of patterns) {
        const m = src.match(re);
        if (!m) continue;
        const braceStart = m.index + m[0].length - 1;
        let depth = 0;
        let quote = null;
        for (let j = braceStart; j < src.length; j++) {
            const ch = src[j];
            if (quote) {
                if (ch === '\\') j++;
                else if (ch === quote) quote = null;
            } else if (ch === "'" || ch === '"' || ch === '`') quote = ch;
            else if (ch === '/') {
                // regex literal مثل /"/g أو /'/g: اقتباساته ليست سلاسل.
                // يُعرف بموضعه بعد عامل/قوس/return لا بعد قيمة.
                const prev = src.slice(braceStart, j).trimEnd().slice(-1);
                if ('(=,:;!&|?{}[+-*%<>^~'.includes(prev) || src.slice(braceStart, j).trimEnd().endsWith('return')) {
                    let inClass = false;
                    for (j++; j < src.length; j++) {
                        if (src[j] === '\\') j++;
                        else if (src[j] === '[') inClass = true;
                        else if (src[j] === ']') inClass = false;
                        else if (src[j] === '/' && !inClass) break;
                    }
                }
            }
            else if (ch === '{') depth++;
            else if (ch === '}' && --depth === 0) {
                const fnSrc = src.slice(m.index, j + 1).replace(/^export\s+/, '');
                return { name: m[1], fnSrc };
            }
        }
    }
    return null;
}

/**
 * دالة escape الفعلية للملف: تعريف محلي، أو استيراد من وحدة نسبية
 * (توحيد helper مشترك إصلاح مقبول). null إن لا تعريف ولا استيراد.
 */
function resolveEscapeFn(rel) {
    const raw = readIfExists(rel);
    if (raw === null) return null;
    const src = codeOnly(raw);
    const local = extractEscapeFn(src);
    if (local) return local;
    const imp = src.match(/import\s*\{[^}]*\b(escape\w*|esc)\b[^}]*\}\s*from\s*['"]([^'"]+)['"]/);
    if (imp && (imp[2].startsWith('.') || imp[2].startsWith('/'))) {
        const target = imp[2].startsWith('/')
            ? imp[2].slice(1)
            : path.posix.normalize(path.posix.join(path.posix.dirname(rel), imp[2]));
        const targetRaw = readIfExists(target);
        if (targetRaw !== null) return extractEscapeFn(codeOnly(targetRaw));
    }
    return null;
}

/**
 * تشغيل الدالة المستخرجة. document وهمي يحاكي دلالة المتصفح بدقة
 * للنسخة الضعيفة: textContent ثم innerHTML يهرّب & < > فقط،
 * ولا يمس الاقتباسات — وهو أصل ثغرة X5.
 */
function evalEscape({ name, fnSrc }) {
    const fakeDocument = {
        createElement() {
            let text = '';
            return {
                set textContent(v) { text = String(v ?? ''); },
                get textContent() { return text; },
                get innerHTML() {
                    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                },
            };
        },
    };
    // eslint-disable-next-line no-new-func
    return new Function('document', `${fnSrc}; return ${name};`)(fakeDocument);
}

const PAYLOADS = [
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)>',
    '" autofocus onfocus="alert(1)',
    "' );alert(1);//",
    '"><script>alert(1)</script>',
    "a & b < c > d \"e\" 'f'",
];

function assertEscapeNeutralizes(rel, label) {
    const resolved = resolveEscapeFn(rel);
    assert.ok(resolved, `${label}: لا دالة escape معرّفة أو مستوردة في ${rel}`);
    const escape = evalEscape(resolved);
    for (const payload of PAYLOADS) {
        const out = String(escape(payload));
        assert.ok(!/[<>"']/.test(out),
            `${label} (${rel}): الحمولة ${JSON.stringify(payload)} خرجت غير مهرّبة كليًا: ${JSON.stringify(out)}`);
    }
    // & يجب أن تُهرّب أولًا حتى لا تُفك الكيانات المزروعة
    assert.equal(String(escape('&lt;img&gt;')), '&amp;lt;img&amp;gt;',
        `${label} (${rel}): & لا تُهرّب — كيان مزروع قد يُفك عند العرض`);
    // قيمة عادية عربية تمر كما هي
    assert.equal(String(escape('عنوان التذكرة')), 'عنوان التذكرة');
}

/* ── X1: تذاكر العملاء → admin ──────────────────────────────────────── */

test('X1 tickets.html: اسم/بريد/عنوان/وصف التذكرة لا تُعرض خامًا', () => {
    assertNoRawInterpolation('tickets.html', [
        /full_name/, /\.email\b/, /\bt\.title\b/, /\bt\.description\b/,
    ], 'X1 tickets.html');
});

test('X1 dashboard.js: عنوان/اسم التذكرة وردودها لا تُعرض خامًا', () => {
    assertNoRawInterpolation('assets/js/admin/dashboard.js', [
        /full_name/, /\bt\.title\b/, /\br\.message\b/,
    ], 'X1 dashboard.js');
});

/* ── X2: بلاغات المكافآت ────────────────────────────────────────────── */

test('X2 admin-rewards.js: عنوان/وصف/نوع/خطورة/اسم/بريد البلاغ لا تُعرض خامًا', () => {
    assertNoRawInterpolation('admin-rewards.js', [
        /\buserName\b/, /\buserEmail\b/,
        /report\.title/, /report\.description/, /report\.problem_type/,
        /report\.severity/, /report\.rejection_reason/,
        /full_name/, /\.email\b/,
    ], 'X2 admin-rewards.js');
});

/* ── X3: الاقتراحات ─────────────────────────────────────────────────── */

test('X3 admin/suggestions.html: عنوان/وصف/تصنيف/مؤلف الاقتراح لا تُعرض خامًا', () => {
    assertNoRawInterpolation('admin/suggestions.html', [
        /\bs\.title\b/, /\bs\.description\b/, /\bs\.category\b/, /full_name/,
    ], 'X3 suggestions.html');
});

/* ── X4: اسم/بريد الملف الشخصي في قوائم admin ───────────────────────── */

const X4_SURFACES = [
    ['assets/js/admin/banned.js', [/full_name/, /\bu\.email\b/]],
    ['assets/js/admin/my-users.js', [/full_name/, /username/, /\bu\.email\b/, /error\.message/]],
    ['assets/js/admin/super-users.js', [
        /full_name/, /username/, /\.email\b/, /last_ip/, /error\.message/,
    ]],
    ['assets/js/admin/settings.js', [
        /full_name/, /\.email\b/, /custom_roles/, /\bu\.role\b/,
    ]],
    ['assets/js/admin/send-email.js', [/full_name/, /\bu\.email\b/]],
];

for (const [rel, tainted] of X4_SURFACES) {
    test(`X4 ${rel}: اسم/بريد المستخدم لا يُعرض خامًا`, () => {
        assertNoRawInterpolation(rel, tainted, `X4 ${rel}`);
    });
}

test('X4 activity-log.js: اسم/بريد/تفاصيل/جهاز النشاط لا تُعرض خامًا', () => {
    assertNoRawInterpolation('assets/js/admin/activity-log.js', [
        /\buserName\b/, /\buserEmail\b/,
        /JSON\.stringify\(a\.details/, /a\.device_info/, /a\.action/,
        /location_info/, /a\.ip_address/,
    ], 'X4 activity-log.js');
});

test('X4 activity: رسالة النشاط مهرّبة عند المصرف أو داخل formatActivityMessage', () => {
    // formatActivityMessage يبني HTML فيه اسم المستخدم وتفاصيله خامًا؛
    // يكفي إصلاح أحد الطرفين: تهريب activityMsg عند العرض (يكسر
    // <strong> لكنه آمن) أو تهريب الحقول داخل الدالة نفسها.
    const logRaw = readIfExists('assets/js/admin/activity-log.js');
    if (logRaw === null) return;
    const logSrc = codeOnly(logRaw);
    const sinkEscaped = interpolations(logSrc).some(({ expr }) =>
        /\bactivityMsg\b/.test(expr) && ESCAPE_CALL.test(expr))
        || preEscapedVars(logSrc).has('activityMsg');
    if (sinkEscaped) return;
    assertNoRawInterpolation('activity-service.js', [
        /\bname\b/, /details\./, /log\.action/,
    ], 'X4 activity-service.js formatActivityMessage');
});

/* ── helper أي سطح X1–X4 يجب أن يهرّب الاقتباسات أيضًا ──────────────── */

const X1_X4_FILES = [
    'tickets.html', 'assets/js/admin/dashboard.js', 'admin-rewards.js',
    'admin/suggestions.html', 'assets/js/admin/banned.js',
    'assets/js/admin/my-users.js', 'assets/js/admin/super-users.js',
    'assets/js/admin/activity-log.js', 'assets/js/admin/settings.js',
    'assets/js/admin/send-email.js',
];

for (const rel of X1_X4_FILES) {
    test(`X1-X4 ${rel}: إن وُجد helper تهريب فهو كامل (&<>"')`, () => {
        if (readIfExists(rel) === null) return; // محذوف
        if (!resolveEscapeFn(rel)) return; // إصلاح بلا helper (textContent/حذف القالب)
        assertEscapeNeutralizes(rel, 'X1-X4');
    });
}

/* ── X5: هروب ناقص الاقتباسات في بريد الموظف والنسخ الضعيفة ─────────── */

test('X5 employee-mailbox.js: escapeHtml يهرّب الاقتباسات (كسر attribute)', () => {
    assertEscapeNeutralizes('assets/js/employee-mailbox.js', 'X5');
});

test('X5 employee-mailbox.js: موضوع/مستلم/ملاحظة داخل value="..." مهرّبة', () => {
    // كانت مهرّبة أصلًا بالدالة الضعيفة؛ هذا يمنع رجوعها خامًا،
    // واكتمال الدالة نفسه مثبت بالاختبار السابق.
    assertNoRawInterpolation('assets/js/employee-mailbox.js', [
        /initial\.subject/, /initial\.to\b/, /internal_note/, /other_party/,
    ], 'X5 employee-mailbox attribute sinks');
});

const X5_WEAK_COPIES = [
    'assets/js/admin/mailbox.js',
    'assets/js/admin/employee-mailboxes.js',
    'assets/js/admin/admin-utils.js',
    'forum.js',
    'customer-history.js',
    'script.js',
    'modules/profiles/app.js',
];

for (const rel of X5_WEAK_COPIES) {
    test(`X5 ${rel}: نسخة escape الضعيفة أُصلحت أو حُذفت`, () => {
        if (readIfExists(rel) === null) return; // محذوف
        assertEscapeNeutralizes(rel, 'X5 weak copy');
    });
}

/* ── X6: حقن JS-string داخل onclick في MCP ──────────────────────────── */

for (const rel of ['assets/js/admin/mcp.js', 'mcp/mcp.js']) {
    test(`X6 ${rel}: لا بيانات مضمّنة داخل onclick`, () => {
        const raw = readIfExists(rel);
        if (raw === null) return; // محذوف
        const src = codeOnly(raw);
        const violations = [];
        src.split('\n').forEach((line, idx) => {
            // قيمة onclick حتى اقتباس الإغلاق من نفس النوع؛ داخلها
            // اقتباسات مفردة حول سلاسل JS فلا يصح إيقاف المسح عندها.
            const m = line.match(/onclick\s*=\s*(["'])(.*?)\1/);
            if (m && m[2].includes('${')) {
                violations.push(`${rel}:${idx + 1}  ${line.trim().slice(0, 110)}`);
            }
        });
        assert.deepEqual(violations, [],
            `X6: قيم مضمّنة في onclick (تهريب HTML لا يحمي سلسلة JS):\n${violations.join('\n')}`);
    });

    test(`X6 ${rel}: escapeHtml نفسه كامل (حارس رجوع)`, () => {
        if (readIfExists(rel) === null) return;
        assertEscapeNeutralizes(rel, 'X6');
    });
}
