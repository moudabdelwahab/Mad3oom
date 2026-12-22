/**
 * D2 review item 2 — صلاحية عرض المرفقات منفصلة عن الرد/الرفع/الحذف (واجهة).
 * إنفاذ القاعدة مقيس في tests/sql/d2-attachment-view-permission.test.sql؛
 * هنا: نموذج الصلاحيات كما تستهلكه الواجهة + بوابات العرض النصية الحالية.
 * السلوك الحالي: قائمة المرفقات تُرسم بلا شرط صلاحية داخل التفاصيل
 * (RLS تقرر)، ومنتقي الرفع ونموذج الرد نفسه محروسان بـcanReply فلا
 * يراهما صاحب العرض فقط، ولا حذف مرفقات في الواجهة/الخدمة أصلًا.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { teamTicketControls } from '../assets/js/company/company-model.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const base = { enabled: true, company_id: 'c1', assignees: [] };
const controls = (permissions) => teamTicketControls({ ...base, permissions });

test('view-only: القسم مفعّل، canReply=false (لا منتقي)، العرض بلا رد', () => {
    const c = controls({ 'tickets.view': true });
    assert.equal(c.enabled, true);
    assert.equal(c.canReply, false);
});

test('reply-only: القسم غير مفعّل أصلًا رغم canReply=true (العرض شرط سابق)', () => {
    const c = controls({ 'tickets.reply': true });
    assert.equal(c.enabled, false, 'reply بلا view لا يفتح قسم التذاكر');
    assert.equal(c.canReply, true, 'القيمة تصل لكن configure لا يُستدعى بلا enabled');
    const dash = read('assets/js/company/company-dashboard.js');
    assert.match(dash, /if \(!controls\.enabled\) return;/,
        'اللوحة لا تهيئ وضع الفريق لصاحب الرد فقط');
});

test('neither / view_assigned: لا قسم بلا عرض؛ المسندة تفتحه بلا رد', () => {
    assert.equal(controls({}).enabled, false);
    const va = controls({ 'tickets.view_assigned': true });
    assert.equal(va.enabled, true);
    assert.equal(va.canReply, false);
    const vr = controls({ 'tickets.view': true, 'tickets.reply': true });
    assert.deepEqual([vr.enabled, vr.canReply], [true, true]);
});

test('المفتاح مطفأ/حمولة غائبة: كل شيء false (fail-closed)', () => {
    for (const payload of [null, { ...base, enabled: false, permissions: { 'tickets.view': true, 'tickets.reply': true } }]) {
        const c = teamTicketControls(payload);
        assert.deepEqual([c.enabled, c.canReply], [false, false]);
    }
});

const ui = () => read('assets/js/company/company-tickets.js');

test('UI: قائمة المرفقات تُرسم في التفاصيل بلا شرط صلاحية عرض منفصل', () => {
    const js = ui();
    // renderAttachments تُستدعى مع الردود مباشرة؛ لا canView/canAttach حولها
    assert.match(js, /Promise\.all\(\[renderReplies\(ticketId\), renderAttachments\(ticketId\)\]\)/);
    const renderFn = js.slice(js.indexOf('async function renderAttachments'),
        js.indexOf('async function renderReplies'));
    assert.doesNotMatch(renderFn, /canReply|canAttach|team\./,
        'لا بوابة صلاحية داخل رسم القائمة — الحماية RLS وحدها');
    assert.match(renderFn, /fetchTicketAttachments\(ticketId\)/);
});

test('UI: منتقي الرفع ونموذج الرد محروسان بـcanReply؛ صاحب العرض فقط بلا نموذج', () => {
    const js = ui();
    assert.match(js, /const canAttach = \(\) => !team \|\| team\.canReply === true;/);
    assert.match(js, /\$\{canAttach\(\) \? `[\s\S]*?type="file"/, 'المنتقي داخل شرط canAttach');
    // نموذج الرد كله داخل شرط canReplyForm (fail-closed كالمنتقي)،
    // والبديل تنبيه عرض-فقط — لا نموذج يُرفض عند الإرسال بعد اليوم
    assert.match(js, /const canReplyForm = \(\) => !team \|\| team\.canReply === true;/);
    const formAt = js.indexOf('id="${uid(\'ReplyForm\')}"');
    assert.ok(formAt > 0);
    const around = js.slice(Math.max(0, formAt - 200), formAt);
    assert.match(around, /canReplyForm\(\) \?/, 'نموذج الرد غير محروس بـcanReplyForm');
    assert.match(js, /صلاحيتك على هذه التذكرة للعرض فقط/);
    assert.match(js, /if \(!canReplyForm\(\)\) return;/, 'حارس onReply غائب');
});

test('UI/service: لا حذف مرفقات (لا زر ولا دالة) — الحذف قرار قاعدة/طاقم فقط', () => {
    assert.doesNotMatch(ui(), /deleteTicketAttachment|removeTicketAttachment|حذف المرفق/);
    const svc = read('tickets-service.js');
    assert.doesNotMatch(svc, /export async function (delete|remove)TicketAttachment/);
    // الحذف الوحيد في الخدمة: تنظيف يتيم الرفع الفاشل
    assert.match(svc, /storage\.from\('tickets'\)\.remove\(\[path\]\)/);
});

test('service: fetchTicketAttachments بلا فحص صلاحية عميل — RLS تقرر، وفشل التوقيع null', () => {
    const svc = read('tickets-service.js');
    const fn = svc.slice(svc.indexOf('export async function fetchTicketAttachments'),
        svc.indexOf('export async function fetchTicketActivity'));
    assert.doesNotMatch(fn, /tickets\.(view|reply)|canReply|permission/i);
    assert.match(fn, /signedAttachmentUrls\(/, 'التوقيع عبر storage RLS');
    // التوقيع بتنزيل قسري: Content-Disposition: attachment للمرفقات
    assert.match(svc, /createSignedUrls\(wanted, SIGNED_URL_TTL, \{ download: true \}\)/);
    assert.match(svc, /createSignedUrl\(path, SIGNED_URL_TTL, \{ download: true \}\)/);
    assert.match(fn, /isInvoiceLink \? stored : null/, 'لا رجوع خام عند فشل التوقيع');
});
