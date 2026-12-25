/**
 * D2-UI — تضييق قبول المرفقات في الواجهة قبل الإنشاء.
 *
 * الخلل (مراجعة ما قبل الدمج): منتقي مرفقات العميل كان يعرض image/* و.log
 * فيُختار GIF/LOG ثم يرفضه الحارس بعد إنشاء التذكرة؛ وإثبات تحويل واتساب
 * كان يقبل أي image/* فيمرّ GIF/SVG/HEIC/BMP ثم يُرفض بعد إنشاء الطلب
 * فيُلغى. الإصلاح: accept من قائمة الأنواع المعتمدة فقط + فحص بالحارس
 * قبل إنشاء التذكرة/الطلب، برسالة عربية تسمّي الأنواع والحد الأشد
 * (عميل 5MB / إثبات 8MB).
 *
 * آليتان بلا شبكة ولا متصفح: ① ثابت نصي (قوائم accept + ترتيب الفحص قبل
 * الإنشاء) ② سلوكي باستخراج الدوال نفسها من الملفات وحقن الحارس الحقيقي
 * المستخرج من tickets-service.js.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const customer = read('customer-dashboard.js');
const whatsapp = read('whatsapp-subscription-service.js');
const tickets = read('tickets-service.js');

const APPROVED = ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'doc', 'docx',
    'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv'];
const BANNED = ['gif', 'svg', 'heic', 'bmp', 'log', 'html', 'zip', 'exe'];
const file = (name, type, size = 1024) => ({ name, type, size });

function assertAcceptClean(accept, label) {
    const parts = accept.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    assert.ok(parts.length > 0, `${label}: accept فارغة`);
    for (const part of parts) {
        assert.ok(!part.includes('*'), `${label}: wildcard ممنوع في accept: ${part}`);
        for (const banned of BANNED) {
            assert.ok(part !== `.${banned}` && !part.endsWith(`/${banned}`),
                `${label}: نوع محظور في accept: ${part}`);
        }
    }
    return parts;
}

/* ── استخراج الحارس الحقيقي من tickets-service.js ─────────────────── */

function extractGuard() {
    const constsStart = tickets.indexOf('export const TICKET_ATTACHMENT_MAX_BYTES');
    const fnStart = tickets.indexOf('export function validateTicketAttachmentFile');
    const fnEnd = tickets.indexOf('\n}\n', fnStart) + 3;
    assert.ok(constsStart >= 0 && fnStart > constsStart && fnEnd > fnStart,
        'تعذّر استخراج حارس tickets-service');
    const src = (tickets.slice(constsStart, fnStart) + tickets.slice(fnStart, fnEnd))
        .replaceAll('export const ', 'const ')
        .replace('export function ', 'function ');
    return new Function(`${src}\nreturn { validateTicketAttachmentFile, TICKET_ATTACHMENT_ACCEPT, TICKET_ATTACHMENT_TYPES };`)();
}

const guard = extractGuard();

/* ── العميل: accept ─────────────────────────────────────────────────── */

test('قائمة accept للعميل هي الأنواع المعتمدة فقط بلا wildcard ولا محظورات', () => {
    const parts = assertAcceptClean(guard.TICKET_ATTACHMENT_ACCEPT, 'customer');
    assert.deepEqual(parts, APPROVED.map((e) => `.${e}`));
    assert.deepEqual(Object.keys(guard.TICKET_ATTACHMENT_TYPES), APPROVED);
});

test('customer-dashboard يضيّق المنتقي من قائمة الحارس ولا يحمل accept واسعة', () => {
    assert.match(customer, /validateTicketAttachmentFile,\s*\n\s*TICKET_ATTACHMENT_ACCEPT,/,
        'يجب استيراد الحارس وقائمة accept من tickets-service');
    assert.ok(customer.includes('attachmentsInput.accept = TICKET_ATTACHMENT_ACCEPT'),
        'يجب استبدال accept الواسعة في HTML بقائمة الحارس عند التهيئة');
    assert.ok(!/\.accept\s*=\s*['"`][^'"`]*image\/\*/.test(customer),
        'لا accept فيها image/*');
    assert.ok(!/accept\s*=\s*["'][^"']*(\.log|image\/\*)/.test(customer),
        'لا accept ثابتة فيها .log أو image/*');
});

/* ── العميل: فحص قبل الإضافة وقبل الإنشاء ───────────────────────────── */

test('فحص العميل عند الاختيار يسبق الإضافة، وعند الإرسال يسبق إنشاء التذكرة ويُلغيها', () => {
    const changeStart = customer.indexOf("attachmentsInput?.addEventListener('change'");
    const changeEnd = customer.indexOf("attachmentsChips?.addEventListener('click'", changeStart);
    const change = customer.slice(changeStart, changeEnd);
    assert.ok(changeStart >= 0 && changeEnd > changeStart);
    assert.ok(change.indexOf('validateCustomerAttachment(file)') >= 0 &&
        change.indexOf('validateCustomerAttachment(file)') < change.indexOf('pendingAttachments.push(file)'),
        'الفحص يجب أن يسبق push في معالج الاختيار');

    const submitStart = customer.indexOf("createTicketForm?.addEventListener('submit'");
    const submit = customer.slice(submitStart, customer.indexOf('/* ================= فلاتر التذاكر', submitStart));
    const validateAt = submit.indexOf('validateCustomerAttachment(file)');
    const createAt = submit.indexOf('await createTicket(');
    assert.ok(validateAt >= 0 && createAt > validateAt,
        'إعادة الفحص يجب أن تسبق createTicket');
    assert.match(submit.slice(validateAt, createAt), /ui\.showToast\(err\.message[^)]*\);\s*\n\s*return;/,
        'الملف غير الصالح يُلغي الإنشاء بالكامل (return قبل createTicket)');
    assert.ok(customer.includes('const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024'),
        'حد العميل الأشد 5MB باقٍ');
});

test('سلوك فحص العميل: GIF/LOG/كبير يُرفض عربيًا بالأنواع و5MB، والمعتمد يمر', () => {
    const fnStart = customer.indexOf('function validateCustomerAttachment(file)');
    const fnEnd = customer.indexOf('\n    }\n', fnStart) + 7;
    assert.ok(fnStart >= 0 && fnEnd > fnStart);
    const typesAr = customer.match(/const ATTACHMENT_TYPES_AR =\s*\n?\s*'([^']+)'/)[1];
    const validateCustomerAttachment = new Function(
        'validateTicketAttachmentFile', 'MAX_ATTACHMENT_BYTES', 'ATTACHMENT_TYPES_AR',
        `${customer.slice(fnStart, fnEnd)}\nreturn validateCustomerAttachment;`
    )(guard.validateTicketAttachmentFile, 5 * 1024 * 1024, typesAr);

    for (const bad of [file('a.gif', 'image/gif'), file('a.log', 'text/plain'),
        file('a.svg', 'image/svg+xml'), file('a.heic', 'image/heic'),
        file('a.bmp', 'image/bmp'), file('a.png', 'image/gif')]) {
        assert.throws(() => validateCustomerAttachment(bad),
            /غير مسموح.*الأنواع المسموحة: PNG.*CSV.*5 ميجابايت/s, bad.name);
    }
    assert.throws(() => validateCustomerAttachment(file('a.pdf', 'application/pdf', 6 * 1024 * 1024)),
        /أكبر من الحد المسموح \(5 ميجابايت\).*الأنواع المسموحة/s);
    for (const ok of [file('a.png', 'image/png'), file('a.jpg', 'image/jpeg'),
        file('a.webp', 'image/webp'), file('a.docx',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
        file('a.csv', 'text/csv'), file('a.txt', 'text/plain')]) {
        validateCustomerAttachment(ok); // لا يرمي
    }
});

/* ── إثبات التحويل: accept + فحص قبل إنشاء الطلب ────────────────────── */

test('قائمة accept لإثبات التحويل صورة معتمدة/PDF فقط بلا wildcard ولا محظورات', () => {
    const accept = whatsapp.match(/export const PROOF_FILE_ACCEPT =\s*\n?\s*'([^']+)'/)[1];
    const parts = assertAcceptClean(accept, 'proof');
    assert.deepEqual(parts, ['.png', '.jpg', '.jpeg', '.webp', '.pdf',
        'image/png', 'image/jpeg', 'image/webp', 'application/pdf']);
    assert.ok(!whatsapp.includes("PROOF_ALLOWED_MIME_PREFIXES"),
        'قبول بادئة image/ أُزيل');
    assert.ok(!/startsWith\(['"]image\/['"]\)/.test(whatsapp),
        'لا فحص بادئة image/ باقٍ');
    assert.match(whatsapp, /const PROOF_MAX_SIZE_BYTES = 8 \* 1024 \* 1024/,
        'حد الإثبات الأشد 8MB باقٍ');
    assert.match(whatsapp, /PROOF_FILE_HINT =\s*\n?\s*'الأنواع المسموحة لإثبات التحويل: PNG، JPG، JPEG، WEBP، PDF، والحد الأقصى 8 ميجابايت\.'/,
        'رسالة عربية تسمّي الأنواع والحد');
});

test('فحص إثبات التحويل بالحارس يسبق إنشاء الطلب والرفع', () => {
    assert.match(whatsapp,
        /import \{ uploadTicketAttachment, validateTicketAttachmentFile \} from '\/tickets-service\.js'/);
    const createStart = whatsapp.indexOf('export async function createSubscriptionTicket');
    const create = whatsapp.slice(createStart,
        whatsapp.indexOf('export async function checkPurchaseAllowed', createStart));
    const assertAt = create.indexOf('assertValidProofFile(options.paymentMethod, options.proofFile)');
    const rpcAt = create.indexOf("supabase.rpc('submit_subscription_request'");
    const uploadAt = create.indexOf('await uploadTicketAttachment(ticket.id, proofFile)');
    assert.ok(assertAt >= 0 && rpcAt > assertAt && uploadAt > assertAt,
        'assertValidProofFile يجب أن يسبق RPC الإنشاء والرفع معًا');
    const fnStart = whatsapp.indexOf('export function assertValidProofFile');
    const fn = whatsapp.slice(fnStart, whatsapp.indexOf('function addBillingPeriod', fnStart));
    assert.ok(fn.includes('validateTicketAttachmentFile(proofFile)'),
        'الفحص يستخدم حارس المرفقات نفسه قبل الإنشاء');
});

test('سلوك فحص الإثبات: GIF/SVG/HEIC/BMP/مستند/كبير يُرفض عربيًا قبل أي إنشاء', () => {
    const constsStart = whatsapp.indexOf('export const PROOF_ALLOWED_EXTENSIONS');
    const constsEnd = whatsapp.indexOf('const PROOF_MAX_SIZE_BYTES');
    const constsEndLine = whatsapp.indexOf('\n', constsEnd);
    const fnStart = whatsapp.indexOf('export function assertValidProofFile');
    const fnEnd = whatsapp.indexOf('\n}\n', fnStart) + 3;
    assert.ok(constsStart >= 0 && fnStart > constsEndLine && fnEnd > fnStart);
    const src = (whatsapp.slice(constsStart, constsEndLine) + '\n' +
        whatsapp.slice(fnStart, fnEnd))
        .replaceAll('export const ', 'const ')
        .replace('export function ', 'function ');
    const { assertValidProofFile } = new Function(
        'validateTicketAttachmentFile', 'EXTERNAL_PAYMENT_METHODS',
        `${src}\nreturn { assertValidProofFile };`
    )(guard.validateTicketAttachmentFile, ['bank_transfer', 'cash_wallet', 'instapay']);

    for (const bad of [file('a.gif', 'image/gif'), file('a.svg', 'image/svg+xml'),
        file('a.heic', 'image/heic'), file('a.bmp', 'image/bmp'),
        file('a.log', 'text/plain'), file('a.docx',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
        file('a.png', 'image/gif')]) {
        assert.throws(() => assertValidProofFile('bank_transfer', bad),
            /إثبات التحويل.*الأنواع المسموحة لإثبات التحويل: PNG.*PDF.*8 ميجابايت/s, bad.name);
    }
    assert.throws(() => assertValidProofFile('bank_transfer',
        file('a.pdf', 'application/pdf', 9 * 1024 * 1024)),
        /أكبر من الحد المسموح لإثبات التحويل.*8 ميجابايت/s);
    assert.throws(() => assertValidProofFile('bank_transfer', null),
        /يتطلب إرفاق إثبات تحويل.*الأنواع المسموحة/s);
    for (const ok of [file('a.png', 'image/png'), file('a.jpeg', 'image/jpeg'),
        file('a.webp', 'image/webp'), file('a.pdf', 'application/pdf')]) {
        assertValidProofFile('bank_transfer', ok); // لا يرمي
    }
    // T2-final: لا بوابة دفع لطلب جديد — 'gateway' مرفوضة لا تمرّ بلا إثبات
    assert.throws(() => assertValidProofFile('gateway', null), /لا توجد بوابة دفع إلكترونية/);
});
