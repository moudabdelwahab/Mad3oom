/**
 * owner-governance-delegation-fix.test.mjs — عقد واجهة الحوكمة مع RPCs الحية.
 *
 * أصل العطل (2026-12-11، محمود جرّب إنشاء تفويض ففشل): الواجهة خالفت عقد
 * الخادم في ثلاثة مواضع — عمليات الكتالوج مصفوفة شقيقة لا داخل المنتج،
 * وقيمة approval_mode الافتراضية per_operation يرفضها RPC (22023)،
 * وقوائم التفويضات/الموافقات/التدقيق تعود مصفوفات عارية لا كائنات مغلفة —
 * وكانت الأخطاء رسائل داخلية فقط. هذا الفحص ثابت (بلا شبكة/DB) ويقفل العقد.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const GOV = read('assets/js/owner/pages/governance.js');
const APP = read('assets/js/owner/pages/governance-approvals.js');
const AUD = read('assets/js/owner/pages/governance-audit.js');
const HTML = read('owner/governance.html');

test('catalog operations come from the sibling operations array, filtered by product', () => {
    assert.match(GOV, /catalogOperations = Array\.isArray\(out\.data\.operations\)/);
    assert.match(GOV, /catalogOperations\.filter\(o => o\.product_id === product\.product_id\)/);
    assert.doesNotMatch(GOV, /product\.operations/);
});

test('approval_mode default is null (server accepts direct/approval_required/null only)', () => {
    assert.doesNotMatch(HTML, /value="per_operation"/);
    assert.match(HTML, /<option value="" selected>/);
    assert.match(GOV, /\['direct', 'approval_required'\]\.includes\(approvalModeRaw\) \? approvalModeRaw : null/);
    assert.match(GOV, /p_approval_mode: approvalMode/);
});

test('bare-array RPC results are accepted for delegations, approvals and audit', () => {
    assert.match(GOV, /delegations = Array\.isArray\(out\.data\) \? out\.data/);
    assert.match(APP, /requests = Array\.isArray\(out\.data\) \? out\.data/);
    assert.match(AUD, /const rows = Array\.isArray\(out\.data\) \? out\.data/);
});

test('real field names: scope_jsonb, requester/grantee ids with email fallback', () => {
    assert.match(GOV, /scopeText\(d\.scope_jsonb \|\| d\.scope\)/);
    assert.match(APP, /r\.requester_email \|\| r\.requester_id/);
    assert.match(APP, /scopeText\(r\.scope_jsonb \|\| r\.scope\)/);
    assert.match(AUD, /r\.actor_email \|\| r\.actor_id/);
});

test('every governance error and success surfaces in a popup modal, sanitised', () => {
    for (const [name, src] of [['governance', GOV], ['approvals', APP], ['audit', AUD]]) {
        assert.match(src, /function popup\(title, message/, name);
        assert.match(src, /openModal\(\{/, name);
        assert.match(src, /const fail = /, name);
        assert.match(src, /sanitise/, name);
        assert.match(src, /unhandledrejection/, name);
        // no error is shown inline-only any more (the fail() helper itself excepted)
        const inlineOnly = src.split('\n').filter(l =>
            /say\(/.test(l) && /'error'/.test(l) && !l.includes('const fail'));
        assert.deepEqual(inlineOnly, [], `${name}: ${inlineOnly.join(' | ')}`);
        // announce trap: element first, via say() wrapper only
        assert.match(src, /const say = \(text, tone = 'info'\) => announce\(\$\('pageToast'\), text, tone\)/, name);
        const badAnnounce = src.split('\n').filter(l =>
            /announce\('/.test(l) && !l.trim().startsWith('/*'));
        assert.deepEqual(badAnnounce, [], name);
    }
    assert.match(GOV, /fail\(out\.message, 'تعذّر إنشاء التفويض/);
    assert.match(GOV, /succeed\(`أُنشئ التفويض بنجاح/);
    assert.match(APP, /fail\(out\.message, 'تعذّر البت في الطلب/);
});

test('create sends redelegation depth consistent with the checkbox', () => {
    assert.match(GOV, /p_max_redelegation_depth: \$\('govCanRedelegate'\)\.checked \? 1 : 0/);
});

test('migration 180 enriches read shapes additively, signatures unchanged', () => {
    const mig = read('migrations/180_central_governance_read_enrichment.sql');
    assert.match(mig, /'label_ar', o\.label_ar/);
    assert.match(mig, /'grantee_email'/);
    assert.match(mig, /'requester_email'/);
    assert.match(mig, /'actor_email'/);
    assert.doesNotMatch(mig, /^\s*(insert into|delete from|update|alter table|drop)\b/im);
    assert.ok(fs.existsSync(path.join(ROOT,
        'migrations/180_central_governance_read_enrichment.down.sql')));
});
