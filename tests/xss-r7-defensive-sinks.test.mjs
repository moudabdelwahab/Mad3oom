/**
 * Regression R-7ب — مصارف دفاعية: mailbox initials/status-class،
 * MCP label fallbacks، IDs في خصائص HTML، حقن CSS بلا كسر سمة،
 * وسياقات ديناميكية مرتبطة (أرقام خام، مصفوفات OAuth، toast class).
 * آليتان فقط: استخراج helper وتنفيذه بـ new Function بعد مراجعة نصية
 * (regex/replace نقية)، وحراس نصية على مواضع الاستيفاء. لا DOM/شبكة.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const MAILBOX = 'assets/js/employee-mailbox.js';
const MCP_FILES = ['mcp/mcp.js', 'assets/js/admin/mcp.js'];
const INTEGRATIONS = 'assets/js/admin/mcp-integrations.js';
const PAYLOAD = '"><svg onload=alert(1)>';
const CSS_PAYLOAD = 'red;position:fixed;inset:0;z-index:9999';

function extractFn(src, name) {
    const m = new RegExp(`function\\s+${name}\\s*\\(`).exec(src);
    assert.ok(m, `الدالة ${name} غير موجودة`);
    let i = src.indexOf('{', m.index);
    let depth = 0;
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) break;
    }
    return src.slice(m.index, i + 1);
}

function evalFns(rel, names, prelude = '') {
    const src = read(rel);
    const body = names.map((n) => extractFn(src, n)).join('\n');
    return new Function(`${prelude}\n${body}\nreturn { ${names.join(', ')} };`)();
}

/* ===== mailbox ===== */

test('R7B-MB-1 initials مهرّبة في كل innerHTML وتبقى خامًا في textContent فقط', () => {
    const src = read(MAILBOX);
    const raw = [...src.matchAll(/\$\{initialsFromEmail\(/g)];
    assert.equal(raw.length, 0, 'initials خام داخل قالب HTML');
    assert.equal([...src.matchAll(/\$\{escapeHtml\(initialsFromEmail\(/g)].length, 5);
    assert.match(src, /avatar\.textContent = initialsFromEmail\(storedEmail\)/);
    const { escapeHtml, initialsFromEmail } = evalFns(MAILBOX, ['escapeHtml', 'initialsFromEmail']);
    assert.equal(escapeHtml(initialsFromEmail('<svg@x.example')), '&lt;S');
    assert.equal(escapeHtml(initialsFromEmail('a.b@x.example')), 'AB');
    assert.equal(initialsFromEmail(null), '?');
});

test('R7B-MB-2 statusPill: class من قائمة سماح والتسمية المجهولة نص مهرّب', () => {
    const src = read(MAILBOX);
    const metaStart = src.indexOf('const statusMeta = {');
    const metaEnd = src.indexOf('\n};', metaStart) + 3;
    const prelude = `const ICONS = new Proxy({}, { get: () => '<svg></svg>' });\n`
        + src.slice(metaStart, metaEnd);
    const { statusPill } = evalFns(MAILBOX, ['escapeHtml', 'statusPill'], prelude);
    assert.match(statusPill('sent'), /class="status-pill status-sent"/);
    assert.match(statusPill('received'), /status-received/);
    for (const bad of [PAYLOAD, 'x injected-class', 'sent" onclick="alert(1)', '__proto__', 'constructor', null, undefined]) {
        const html = statusPill(bad);
        assert.match(html, /class="status-pill status-unknown"/, `حالة ${String(bad)}`);
        assert.ok(!html.includes('<svg onload'), 'لا حقن HTML من الحالة');
        assert.ok(!html.includes('onclick="'), 'لا حقن خاصية من الحالة (النص المهرّب &quot; خامل)');
    }
    assert.ok(statusPill('<b>جديد</b>').includes('&lt;b&gt;جديد&lt;/b&gt;'), 'التسمية المجهولة تظهر كنص');
});

test('R7B-MB-3 safeId: UUID/رقمي/slug يمر وأي كسر خاصية يصبح فارغًا', () => {
    const { safeId } = evalFns(MAILBOX, ['safeId']);
    assert.equal(safeId('550e8400-e29b-41d4-a716-446655440000'), '550e8400-e29b-41d4-a716-446655440000');
    assert.equal(safeId(42), '42');
    assert.equal(safeId('cat_1-x'), 'cat_1-x');
    for (const bad of [PAYLOAD, 'a b', 'a"b', "a'b", 'a/b', '-lead', '', null, undefined, 'x'.repeat(200)]) {
        assert.equal(safeId(bad), '', `معرّف ${String(bad)}`);
    }
    const src = read(MAILBOX);
    // لا معرّف حقيقي يصل لخاصية بالهروب وحده بعد الآن
    assert.ok(!/\$\{escapeHtml\(String\((email|c|t|r|sess|row|sv)\.id\)\)\}/.test(src));
    assert.ok([...src.matchAll(/\$\{safeId\(/g)].length >= 20);
});

test('R7B-MB-4 سياقات مرتبطة: أرقام خام وdatetime في value لا تكسر القالب', () => {
    const src = read(MAILBOX);
    assert.match(src, /state\.total = Number\(data\.total\) \|\| 0/);
    assert.match(src, /\$\{Number\(thread\.count\) \|\| 0\} رسائل/);
    assert.match(src, /\(\$\{Number\(r\.count\) \|\| 0\}\)/);
    assert.match(src, /Number\(f\.days_waiting\) \|\| 0/);
    assert.equal([...src.matchAll(/Math\.min\(30, Math\.max\(1, Number\(settings\.follow_up_days\) \|\| 3\)\)/g)].length, 2);
    assert.match(src, /escapeHtml\(String\(settings\.ooo_start\)\.slice\(0, 16\)\)/);
    assert.match(src, /escapeHtml\(String\(settings\.ooo_end\)\.slice\(0, 16\)\)/);
    assert.ok(!src.includes('${settings.follow_up_days ?? 3}'));
    assert.ok(!src.includes('${thread.count}'));
});

test('R7B-MB-5 style interpolation الوحيد لونه safeColor ولا onclick مضمّن', () => {
    const src = read(MAILBOX);
    const { safeColor } = evalFns(MAILBOX, ['safeColor']);
    assert.equal(safeColor('#3b82f6'), '#3b82f6');
    assert.equal(safeColor(CSS_PAYLOAD), '#3b82f6');
    assert.equal(safeColor('url(javascript:alert(1))'), '#3b82f6');
    assert.ok(!/onclick\s*=\s*["']/.test(src), 'لا onclick مضمّن بقيم ديناميكية');
});

/* ===== MCP (النسختان) ===== */

for (const rel of MCP_FILES) {
    test(`R7B-MCP-1 ${rel}: label fallbacks مهرّبة والمعروف كما هو`, () => {
        const prelude = `const ICN = new Proxy({}, { get: () => '<svg></svg>' });`;
        const fns = evalFns(rel,
            ['escapeHtml', 'transportLabel', 'authTypeLabel', 'capabilityLabel', 'credentialTypeLabel'],
            prelude);
        assert.equal(fns.transportLabel('stdio'), 'stdio');
        assert.equal(fns.transportLabel(PAYLOAD), '&quot;&gt;&lt;svg onload=alert(1)&gt;');
        assert.equal(fns.authTypeLabel('oauth2'), 'OAuth 2.0');
        assert.ok(!fns.authTypeLabel(PAYLOAD).includes('<svg onload'));
        assert.equal(fns.capabilityLabel('tools'), 'Tools');
        assert.ok(!fns.capabilityLabel(PAYLOAD).includes('<svg onload'));
        // المعروف يحمل SVG موثوقًا من ICN فلا يُهرَّب، والمجهول يُهرَّب
        assert.ok(fns.credentialTypeLabel('bearer').includes('<svg></svg>'));
        assert.ok(!fns.credentialTypeLabel(PAYLOAD).includes('<svg onload'));
        const src = read(rel);
        assert.match(src, /escapeHtml\(INTEGRATION_PROVIDER_LABELS\[i\.provider\] \|\| i\.provider\)/);
        // authMethodLabel مهرّب عند موقع استدعائه الوحيد فلا هروب مزدوج
        assert.match(src, /\$\{escapeHtml\(authMethodLabel\(m\)\)\}/);
        assert.match(src, /<label>\$\{escapeHtml\(label\)\}<\/label>/);
    });

    test(`R7B-MCP-2 ${rel}: safeId/safeColor وصفوف/أرقام/مصفوفات مرتبطة`, () => {
        const { safeId, safeColor } = evalFns(rel, ['escapeHtml', 'safeId', 'safeColor']);
        assert.equal(safeId('550e8400-e29b-41d4-a716-446655440000'), '550e8400-e29b-41d4-a716-446655440000');
        assert.equal(safeId('supabase'), 'supabase');
        for (const bad of [PAYLOAD, 'a b', 'a"b', '', null]) assert.equal(safeId(bad), '');
        assert.equal(safeColor('#3ECF8E'), '#3ECF8E');
        assert.equal(safeColor('rgb(1, 2, 3)'), 'rgb(1, 2, 3)');
        assert.equal(safeColor(CSS_PAYLOAD), '#64748b');
        assert.equal(safeColor('red'), '#64748b');
        const src = read(rel);
        assert.match(src, /style="background:\$\{safeColor\(c\.brandColor\)\}"/);
        assert.ok(!/\$\{escapeHtml\((s|t|i|c)\.(id|key)\)\}/.test(src), 'لا ID بالهروب وحده');
        assert.ok(!src.includes('${escapeHtml(server?.id)}') && !src.includes('${escapeHtml(server.id)}'));
        assert.match(src, /sanitizeId\(server\.id\)/);
        assert.match(src, /escapeHtml\(\(cfg\.code_challenge_methods_supported \|\| \[\]\)\.join/);
        assert.match(src, /escapeHtml\(\(cfg\.token_endpoint_auth_methods_supported \|\| \[\]\)\.join/);
        assert.match(src, /\$\{Number\(t\.usage_count\) \|\| 0\} استدعاء/);
        assert.match(src, /escapeHtml\(String\(l\.status_code \?\? '-'\)\)/);
        assert.match(src, /escapeHtml\(String\(i\.priority \?\? 100\)\)/);
        assert.match(src, /\['success', 'error', 'info'\]\.includes\(type\) \? type : 'info'/);
        assert.ok(!/onclick\s*=\s*["']/.test(src), 'لا onclick مضمّن');
    });
}

/* ===== mcp-integrations (سطح مرتبط) ===== */

test('R7B-INT-1 state class قائمة سماح وbrandColor safeColor وIDs safeId', () => {
    const src = read(INTEGRATIONS);
    const uiSrc = read('assets/js/admin/mcp-ui-state.js');
    const states = uiSrc.slice(uiSrc.indexOf('export const UI_STATES'), uiSrc.indexOf('export const STATE_LABEL'))
        .replace('export ', '');
    const labels = uiSrc.slice(uiSrc.indexOf('export const STATE_LABEL'), uiSrc.indexOf('const AUTH_ERROR_PATTERNS'))
        .replace('export ', '');
    // esc سهمي: نستخرج تعريفه نصيًا
    const escDef = src.slice(src.indexOf('const esc ='), src.indexOf('function safeId'));
    const { statePill, safeId, safeColor } = evalFns(
        INTEGRATIONS, ['safeId', 'safeColor', 'statePill'], `${escDef}\n${states}\n${labels}`);
    assert.match(statePill('connected'), /class="mi-pill s-connected"/);
    for (const bad of [PAYLOAD, 'x injected', null]) {
        const html = statePill(bad);
        assert.match(html, /class="mi-pill s-unknown"/);
        assert.ok(!html.includes('<svg onload'));
    }
    assert.equal(safeColor('#24292F'), '#24292F');
    assert.equal(safeColor(CSS_PAYLOAD), '#64748b');
    assert.equal(safeId(PAYLOAD), '');
    assert.equal([...src.matchAll(/style="background:\$\{safeColor\(/g)].length, 8);
    assert.ok(!src.includes('${esc(server.id)}') && !src.includes('${esc(entry.key)}'));
    assert.match(src, /for="\$\{esc\(f\.id\)\}"/);
    assert.match(src, /id="\$\{esc\(f\.id\)\}" type="\$\{esc\(f\.type\)\}"/);
    assert.ok(!/onclick\s*=\s*["']/.test(src), 'لا onclick مضمّن');
});
