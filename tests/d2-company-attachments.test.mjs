/**
 * D2 — مرفقات تذاكر الشركة (خطة WORKSTREAM_D2_PATCH_PLAN.md §A/§B/§D).
 *
 * آليتان فقط، بلا شبكة ولا متصفح ولا أسرار:
 *  ① سلوكي: تنفيذ tickets-service.js نفسه بعد نزع الاستيرادات وحقن بدائل
 *     (supabase/storage/إشعارات) — نفس نمط xss-regression-3b في استخراج
 *     الكود المراجَع نصيًا. الأجسام المنفَّذة هي ملف الخدمة كما هو.
 *  ② ثابت نصي لواجهة الشركة (company-tickets.js): المنتقي/القائمة/البوابة.
 *
 * السلوك المستهدف (قرار المالك 2026-12-22): حد 10MB، الأنواع
 * PNG/JPG/JPEG/WEBP/PDF/DOC/DOCX/XLS/XLSX/PPT/PPTX/TXT/CSV فقط —
 * SVG/HTML/ZIP/تنفيذي مرفوض — مسار شركة بعمق 3، تنظيف يتيم عند فشل الإدراج،
 * addTicketReply يرجع id الرد، والواجهة لا تعرض المرفقات بلا tickets.reply.
 * إنفاذ القاعدة (RLS/حد الـbucket) مقيس في اختبارات SQL لا هنا.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const UID = '11111111-1111-4111-8111-111111111111';
const TID = '22222222-2222-4222-8222-222222222222';
const RID = '33333333-3333-4333-8333-333333333333';
const MAX = 10485760;
const file = (name, type, size = 1024) => ({ name, type, size });

/* ── بدائل supabase ─────────────────────────────────────────────────── */

function makeSupabase(cfg = {}) {
    const log = { inserts: [], updates: [], uploads: [], removes: [], selects: [], signs: [] };
    const user = cfg.user === undefined ? { id: UID } : cfg.user;

    class Query {
        constructor(table) { this.table = table; this.op = 'select'; this.row = null; }
        insert(row) { this.op = 'insert'; this.row = row; log.inserts.push({ table: this.table, row }); return this; }
        update(row) { this.op = 'update'; this.row = row; log.updates.push({ table: this.table, row }); return this; }
        delete() { this.op = 'delete'; return this; }
        select() { log.selects.push(this.table); return this; }
        eq() { return this; }
        order() { return this; }
        range() { return this; }
        limit() { return this; }
        result() {
            if (this.table === 'ticket_replies' && this.op === 'insert') {
                return cfg.replyInsertError
                    ? { data: null, error: cfg.replyInsertError }
                    : { data: { id: RID }, error: null };
            }
            if (this.table === 'ticket_attachments' && this.op === 'insert') {
                return cfg.attachInsertError
                    ? { data: null, error: cfg.attachInsertError }
                    : { data: { id: 'att-1', ...this.row }, error: null };
            }
            if (this.table === 'ticket_attachments') {
                return { data: cfg.attachmentsRows || [], error: null };
            }
            if (this.table === 'tickets' && this.op === 'select') {
                return { data: cfg.ticketRow ?? { id: TID, user_id: 'customer-1', ticket_number: 7 }, error: null };
            }
            if (this.table === 'profiles') return { data: [], error: null };
            return { data: null, error: null };
        }
        single() { return Promise.resolve(this.result()); }
        maybeSingle() { return Promise.resolve(this.result()); }
        then(resolve, reject) { return Promise.resolve(this.result()).then(resolve, reject); }
    }

    const supabase = {
        auth: {
            getUser: async () => ({ data: { user } }),
            onAuthStateChange: () => {},
        },
        from: (table) => new Query(table),
        rpc: async () => ({ data: null, error: null }),
        channel: () => ({ on() { return this; }, subscribe() { return this; } }),
        removeChannel: async () => {},
        storage: {
            from: (bucket) => ({
                upload: async (p, f, opts) => {
                    log.uploads.push({ bucket, path: p, file: f, opts });
                    return cfg.uploadError ? { data: null, error: cfg.uploadError } : { data: { path: p }, error: null };
                },
                remove: async (paths) => {
                    log.removes.push({ bucket, paths });
                    if (cfg.removeThrows) throw cfg.removeThrows;
                    // شكل رفض RLS الحقيقي: خطأ في النتيجة لا استثناء
                    return { data: cfg.removeError ? null : [], error: cfg.removeError || null };
                },
                getPublicUrl: (p) => ({ data: { publicUrl: `https://example.invalid/storage/v1/object/public/${bucket}/${p}` } }),
                // توقيع مرفقات بتنزيل قسري: نسجل الخيارات لإثبات download:true
                createSignedUrl: async (p, ttl, opts) => {
                    log.signs.push({ bucket, paths: [p], ttl, opts });
                    return p.includes('unsigned')
                        ? { data: null, error: new Error('rls denied') }
                        : { data: { signedUrl: `https://signed.invalid/${bucket}/${p}?token=x&download=` }, error: null };
                },
                createSignedUrls: async (ps, ttl, opts) => {
                    log.signs.push({ bucket, paths: ps, ttl, opts });
                    return {
                        // ما ليس مسار كائن صالحًا (javascript:…) يفشل توقيعه عند التخزين
                        data: ps.map((p) => (p.includes('unsigned') || p.includes(':'))
                            ? { path: p, signedUrl: null, error: 'rls denied' }
                            : { path: p, signedUrl: `https://signed.invalid/${bucket}/${p}?token=x&download=` }),
                        error: null,
                    };
                },
            }),
        },
    };
    return { supabase, log };
}

/** تنفيذ ملف الخدمة كما هو، باستيرادات منزوعة وبدائل محقونة. */
function loadService(cfg = {}) {
    const { supabase, log } = makeSupabase(cfg);
    let src = read('tickets-service.js');
    const imported = new Set();
    src = src.replace(/^import\s+([\s\S]*?)\s+from\s+['"][^'"]+['"];?/gm, (_m, clause) => {
        for (const name of clause.replace(/[{}]/g, ' ').split(',').map((s) => s.trim()).filter(Boolean)) {
            imported.add(name.split(/\s+as\s+/).pop());
        }
        return '';
    });
    src = src.replace(/^export\s+/gm, '');

    const deps = {
        supabase,
        toObjectPath: (bucket, value) => {
            if (!value || typeof value !== 'string') return null;
            const v = value.trim();
            if (!/^https?:\/\//i.test(v)) {
                return v.split('/').some((s) => s === '..' || s === '.') ? null : v.replace(/^\/+/, '');
            }
            const m = /\/object\/(?:public|sign)\/([^/]+)\/(.+)$/.exec(new URL(v).pathname);
            return m && m[1] === bucket ? m[2] : null;
        },
        SIGNED_URL_TTL: 300,
        logActivity: async () => {},
        trackEmpActivity: () => {},
        createNotification: async () => {},
        platformAuthority: async () => ({ isAdmin: false }),
        resetPlatformAuthority: () => {},
        console: { log() {}, warn() {}, error() {} },
    };
    // أي استيراد جديد يضيفه التنفيذ ولا نعرفه: بديل خامل بدل كسر التحميل
    for (const name of imported) if (!(name in deps)) deps[name] = async () => null;

    const names = Object.keys(deps);
    const factory = new Function(...names, `${src}\nreturn {
        addTicketReply, uploadTicketAttachment, fetchTicketAttachments,
        validateTicketAttachmentFile: typeof validateTicketAttachmentFile !== 'undefined' ? validateTicketAttachmentFile : undefined,
        TICKET_ATTACHMENT_MAX_BYTES: typeof TICKET_ATTACHMENT_MAX_BYTES !== 'undefined' ? TICKET_ATTACHMENT_MAX_BYTES : undefined,
        TICKET_ATTACHMENT_TYPES: typeof TICKET_ATTACHMENT_TYPES !== 'undefined' ? TICKET_ATTACHMENT_TYPES : undefined,
        TICKET_ATTACHMENT_ACCEPT: typeof TICKET_ATTACHMENT_ACCEPT !== 'undefined' ? TICKET_ATTACHMENT_ACCEPT : undefined,
        TICKET_ATTACHMENT_HINT: typeof TICKET_ATTACHMENT_HINT !== 'undefined' ? TICKET_ATTACHMENT_HINT : undefined,
    };`);
    return { svc: factory(...names.map((n) => deps[n])), log };
}

/* ── ① addTicketReply يرجع id ───────────────────────────────────────── */

test('D2: addTicketReply يرجع صف الرد وفيه id، وحمولة الإدراج كما كانت', async () => {
    const { svc, log } = loadService();
    const reply = await svc.addTicketReply(TID, 'مرحبًا', false, { autoTransition: false });
    assert.equal(reply?.id, RID);
    assert.deepEqual(log.inserts, [{
        table: 'ticket_replies',
        row: { ticket_id: TID, user_id: UID, message: 'مرحبًا', is_internal: false },
    }]);
});

test('D2: addTicketReply داخلي بلا تحويل حالة يرجع id ولا يحدّث التذكرة', async () => {
    const { svc, log } = loadService();
    const reply = await svc.addTicketReply(TID, 'ملاحظة', true, { autoTransition: false });
    assert.equal(reply?.id, RID);
    assert.equal(log.inserts[0].row.is_internal, true);
    assert.deepEqual(log.updates, []);
});

test('D2: فشل إدراج الرد يرمي ولا يرجع id وهميًا', async () => {
    const { svc } = loadService({ replyInsertError: new Error('rls denied') });
    await assert.rejects(() => svc.addTicketReply(TID, 'x'), /rls denied/);
});

/* ── ② مسار الرفع: عمق 3 للشركة، عمق 2 كما كان لغيرها ───────────────── */

test('D2: companyPath يرفع بعمق 3 (uid/ticket/file) ويربط الصف بالرد والرافع', async () => {
    const { svc, log } = loadService();
    const out = await svc.uploadTicketAttachment(TID, file('invoice.pdf', 'application/pdf'), RID, { companyPath: true });
    assert.equal(log.uploads.length, 1);
    const p = log.uploads[0].path;
    const seg = p.split('/');
    assert.equal(seg.length, 3, p);
    assert.equal(seg[0], UID);
    assert.equal(seg[1], TID);
    assert.match(seg[2], /^\d+_[a-z0-9]+_invoice\.pdf$/);
    assert.equal(log.uploads[0].bucket, 'tickets');
    assert.equal(log.uploads[0].opts.upsert, false);
    const row = log.inserts.find((i) => i.table === 'ticket_attachments').row;
    assert.equal(row.ticket_id, TID);
    assert.equal(row.reply_id, RID);
    assert.equal(row.file_path, p);
    assert.equal(row.uploaded_by, UID);
    assert.equal(row.file_name, 'invoice.pdf');
    assert.equal(row.mime_type, 'application/pdf');
    assert.match(out.file_url, /^https:\/\/signed\.invalid\/tickets\//, 'العرض برابط موقّع لا العام');
});

test('D2: المسار الافتراضي بعمق 2 كما كان (أدمن/عميل — لا كسر رجعي)', async () => {
    const { svc, log } = loadService();
    await svc.uploadTicketAttachment(TID, file('a.png', 'image/png'));
    const seg = log.uploads[0].path.split('/');
    assert.equal(seg.length, 2, log.uploads[0].path);
    assert.equal(seg[0], TID);
    assert.equal(log.inserts[0].row.reply_id, null);
});

/* ── ③ حارس الحجم والنوع (10MB + قائمة المالك) ──────────────────────── */

test('D2: الثوابت مصدر واحد: 10485760 وقائمة الأنواع وaccept والتلميح', () => {
    const { svc } = loadService();
    assert.equal(svc.TICKET_ATTACHMENT_MAX_BYTES, MAX);
    assert.deepEqual(Object.keys(svc.TICKET_ATTACHMENT_TYPES).sort(),
        ['csv', 'doc', 'docx', 'jpeg', 'jpg', 'pdf', 'png', 'ppt', 'pptx', 'txt', 'webp', 'xls', 'xlsx']);
    for (const bad of ['.svg', '.html', '.zip', '.exe', '.gif']) {
        assert.ok(!svc.TICKET_ATTACHMENT_ACCEPT.includes(bad), `accept يحمل ${bad}`);
    }
    assert.match(svc.TICKET_ATTACHMENT_HINT, /10 ميجابايت/);
});

test('D2: الحجم — الحد نفسه يمر، وما فوقه وصفر يُرفضان قبل أي رفع وبخطأ عربي', async () => {
    const ok = loadService();
    await ok.svc.uploadTicketAttachment(TID, file('big.pdf', 'application/pdf', MAX), null, { companyPath: true });
    assert.equal(ok.log.uploads.length, 1);

    for (const size of [MAX + 1, MAX * 2, 0, -5]) {
        const { svc, log } = loadService();
        await assert.rejects(
            () => svc.uploadTicketAttachment(TID, file('big.pdf', 'application/pdf', size), null, { companyPath: true }),
            /[\u0600-\u06FF]/, `حجم ${size} بلا خطأ عربي`);
        assert.deepEqual(log.uploads, [], `حجم ${size} وصل للتخزين`);
        assert.deepEqual(log.inserts, [], `حجم ${size} وصل للإدراج`);
    }
});

test('D2: كل أنواع قائمة المالك تمر (امتداد + MIME مطابق)', async () => {
    const allowed = [
        ['a.png', 'image/png'], ['a.jpg', 'image/jpeg'], ['a.jpeg', 'image/jpeg'],
        ['a.webp', 'image/webp'], ['a.pdf', 'application/pdf'], ['a.doc', 'application/msword'],
        ['a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        ['a.xls', 'application/vnd.ms-excel'],
        ['a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
        ['a.ppt', 'application/vnd.ms-powerpoint'],
        ['a.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
        ['a.txt', 'text/plain'], ['a.csv', 'text/csv'],
        ['a.csv', 'application/vnd.ms-excel'], // بعض الأنظمة تبلّغ CSV هكذا
        ['A.PNG', 'IMAGE/PNG'], ['a.txt', 'text/plain;charset=utf-8'],
    ];
    const { svc, log } = loadService();
    for (const [name, type] of allowed) {
        await svc.uploadTicketAttachment(TID, file(name, type), RID, { companyPath: true });
    }
    assert.equal(log.uploads.length, allowed.length);
});

test('D2: SVG/HTML/ZIP/تنفيذي وغيرها تُرفض قبل الرفع مهما كان MIME', async () => {
    const rejected = [
        ['a.svg', 'image/svg+xml'], ['a.html', 'text/html'], ['a.htm', 'text/html'],
        ['a.zip', 'application/zip'], ['a.exe', 'application/x-msdownload'],
        ['a.exe', 'application/octet-stream'], ['a.sh', 'text/x-shellscript'],
        ['a.bat', 'application/bat'], ['a.msi', 'application/x-msi'],
        ['a.js', 'text/javascript'], ['a.gif', 'image/gif'], ['a.log', 'text/plain'],
        ['noext', 'image/png'], ['a.', 'image/png'], ['a.png.exe', 'image/png'],
        ['a.pdf.html', 'application/pdf'],
    ];
    for (const [name, type] of rejected) {
        const { svc, log } = loadService();
        await assert.rejects(
            () => svc.uploadTicketAttachment(TID, file(name, type), RID, { companyPath: true }),
            /[\u0600-\u06FF]/, `${name} لم يُرفض بخطأ عربي`);
        assert.deepEqual(log.uploads, [], `${name} وصل للتخزين`);
    }
});

test('D2: تزييف MIME — نوع لا يطابق الامتداد يُرفض في الاتجاهين', async () => {
    const spoofed = [
        ['a.png', 'text/html'], ['a.html', 'image/png'], ['a.svg', 'image/png'],
        ['a.pdf', 'image/png'], ['a.png', 'application/octet-stream'],
        ['a.txt', 'text/html'], ['a.docx', 'application/zip'],
    ];
    for (const [name, type] of spoofed) {
        const { svc, log } = loadService();
        await assert.rejects(
            () => svc.uploadTicketAttachment(TID, file(name, type), RID, { companyPath: true }),
            /[\u0600-\u06FF]/, `${name}/${type} مرّ`);
        assert.deepEqual(log.uploads, [], `${name}/${type} وصل للتخزين`);
    }
});

test('D2: الامتداد الأخير يحكم وMIME الفارغ يعتمد الامتداد (حدّ موثّق للحارس)', async () => {
    // لا فحص محتوى في العميل: a.exe.png بنوع png يمرّ — الإنفاذ/الفحص الحقيقي
    // في القاعدة والتقديم، وهو بقية مخاطرة موثّقة في تقرير المراجعة.
    const { svc, log } = loadService();
    await svc.uploadTicketAttachment(TID, file('a.exe.png', 'image/png'), RID, { companyPath: true });
    await svc.uploadTicketAttachment(TID, file('scan.pdf', ''), RID, { companyPath: true });
    assert.equal(log.uploads.length, 2);
});

/* ── ④ تنظيف اليتيم ─────────────────────────────────────────────────── */

test('D2: فشل إدراج الصف بعد الرفع يحذف الكائن اليتيم بمساره الدقيق ويرمي الأصلي', async () => {
    const { svc, log } = loadService({ attachInsertError: new Error('insert denied') });
    await assert.rejects(
        () => svc.uploadTicketAttachment(TID, file('a.png', 'image/png'), RID, { companyPath: true }),
        /insert denied/);
    assert.equal(log.uploads.length, 1);
    assert.deepEqual(log.removes, [{ bucket: 'tickets', paths: [log.uploads[0].path] }]);
});

test('D2: فشل التنظيف نفسه (رفض RLS في النتيجة أو استثناء) لا يحجب خطأ الإدراج', async () => {
    for (const cfg of [{ removeError: new Error('delete denied') }, { removeThrows: new Error('network') }]) {
        const { svc, log } = loadService({ attachInsertError: new Error('insert denied'), ...cfg });
        await assert.rejects(
            () => svc.uploadTicketAttachment(TID, file('a.png', 'image/png'), RID, { companyPath: true }),
            /insert denied/);
        assert.equal(log.removes.length, 1, 'التنظيف حُوول مرة واحدة');
    }
});

test('D2: فشل الرفع نفسه — لا إدراج ولا حذف؛ والنجاح — لا حذف', async () => {
    const fail = loadService({ uploadError: new Error('storage down') });
    await assert.rejects(
        () => fail.svc.uploadTicketAttachment(TID, file('a.png', 'image/png'), RID, { companyPath: true }),
        /storage down/);
    assert.deepEqual(fail.log.inserts, []);
    assert.deepEqual(fail.log.removes, []);

    const ok = loadService();
    await ok.svc.uploadTicketAttachment(TID, file('a.png', 'image/png'), RID, { companyPath: true });
    assert.deepEqual(ok.log.removes, []);
});

/* ── ⑤ safeName ضد اجتياز المسار ────────────────────────────────────── */

test('D2: اسم ملف عدائي لا يغيّر عمق المسار ولا يزرع مقطع .. أو /', async () => {
    const names = [
        '../../etc/passwd.png', '..\\..\\win.png', 'a/b/c.png',
        '"><svg onload=x>.png', 'صورة العميل (1).png', 'a b\tc.png', '....//x.pdf',
    ];
    for (const name of names) {
        const { svc, log } = loadService();
        const type = name.endsWith('.pdf') ? 'application/pdf' : 'image/png';
        await svc.uploadTicketAttachment(TID, file(name, type), RID, { companyPath: true });
        const seg = log.uploads[0].path.split('/');
        assert.equal(seg.length, 3, `${name} → ${log.uploads[0].path}`);
        assert.equal(seg[0], UID);
        assert.equal(seg[1], TID);
        assert.match(seg[2], /^\d+_[a-z0-9]+_[A-Za-z0-9._-]+$/, seg[2]);
        assert.ok(!seg.includes('..') && !seg.includes('.'));
        // الاسم الأصلي يُحفظ للعرض كما هو — سلامته مسؤولية الهروب عند العرض
        assert.equal(log.inserts[0].row.file_name, name);
    }
});

/* ── ⑥ قراءة المرفقات: توقيع قصير ولا رجوع خام ──────────────────────── */

test('D2: fetchTicketAttachments يوقّع، وفشل التوقيع يعيد null لا القيمة الخام', async () => {
    const rows = [
        { id: '1', file_path: `${UID}/${TID}/a.png`, file_url: 'https://example.invalid/storage/v1/object/public/tickets/x', file_name: 'a.png' },
        { id: '2', file_path: `${UID}/${TID}/unsigned.png`, file_url: 'javascript:alert(1)', file_name: 'b.png' },
        { id: '3', file_path: null, file_url: 'javascript:alert(1)', file_name: 'c.png' },
        { id: '4', file_path: null, file_url: 'https://mad3oom.com/invoice.html?t=abc', file_name: 'فاتورة' },
    ];
    const { svc } = loadService({ attachmentsRows: rows });
    const out = await svc.fetchTicketAttachments(TID);
    assert.match(out[0].file_url, /^https:\/\/signed\.invalid\//);
    assert.equal(out[1].file_url, null);
    assert.equal(out[2].file_url, null);
    assert.equal(out[3].file_url, 'https://mad3oom.com/invoice.html?t=abc', 'رابط الفاتورة القديم الاستثناء الضيق');
});

test('D2: روابط المرفقات الموقعة بتنزيل قسري download:true (Content-Disposition: attachment)', async () => {
    // الرفع: رابط الإرجاع الفوري موقّع بخيار التنزيل
    const up = loadService();
    const out = await up.svc.uploadTicketAttachment(TID, file('a.png', 'image/png'), RID, { companyPath: true });
    assert.match(out.file_url, /download=/);
    assert.deepEqual(up.log.signs, [{
        bucket: 'tickets', paths: [up.log.uploads[0].path], ttl: 300, opts: { download: true },
    }]);

    // القائمة: توقيع الدفعة بالخيار نفسه، وفشل عنصر لا يسقط البقية
    const rows = [
        { id: '1', file_path: `${UID}/${TID}/a.png`, file_url: 'x', file_name: 'a.png' },
        { id: '2', file_path: `${UID}/${TID}/unsigned.png`, file_url: 'x', file_name: 'b.png' },
    ];
    const list = loadService({ attachmentsRows: rows });
    const fetched = await list.svc.fetchTicketAttachments(TID);
    assert.match(fetched[0].file_url, /download=/);
    assert.equal(fetched[1].file_url, null);
    assert.deepEqual(list.log.signs, [{
        bucket: 'tickets',
        paths: [`${UID}/${TID}/a.png`, `${UID}/${TID}/unsigned.png`],
        ttl: 300, opts: { download: true },
    }]);
});

/* ── ⑦ واجهة الشركة (ثابت نصي) ──────────────────────────────────────── */

const companyJs = () => read('assets/js/company/company-tickets.js');

test('D2 UI: واجهة الشركة تستورد دوال المرفقات وثوابتها من الخدمة المشتركة', () => {
    const js = companyJs();
    for (const name of ['fetchTicketAttachments', 'uploadTicketAttachment',
        'TICKET_ATTACHMENT_ACCEPT', 'TICKET_ATTACHMENT_HINT']) {
        assert.match(js, new RegExp(name), name);
    }
});

test('D2 UI: منتقي ملفات متعدد بـaccept من الثابت الموحّد وتلميح الحجم/الأنواع', () => {
    const js = companyJs();
    assert.match(js, /type="file"[^>]*multiple|multiple[^>]*type="file"/, 'منتقي متعدد');
    assert.match(js, /accept="\$\{[^}]*TICKET_ATTACHMENT_ACCEPT/, 'accept من الثابت لا قائمة ثانية');
    assert.match(js, /TICKET_ATTACHMENT_HINT/, 'تلميح معروض');
    assert.doesNotMatch(js, /accept="[^"]*(\.svg|\.html|\.zip|\.exe|image\/\*)/, 'accept لا يفتح أنواعًا مرفوضة');
});

test('D2 UI: الرفع بعد الرد بمعرّفه وبمسار الشركة companyPath', () => {
    const js = companyJs();
    assert.match(js, /(?:const|let)\s+\w+\s*=\s*await addTicketReply\(/, 'يُلتقط رد addTicketReply');
    assert.match(js, /uploadTicketAttachment\([^)]*companyPath:\s*true/, 'رفع بمسار الشركة');
    assert.match(js, /uploadTicketAttachment\([^)]*\.id\b/, 'الرفع مربوط بمعرّف الرد');
});

test('D2 UI: لا منتقي مرفقات بلا صلاحية tickets.reply (بوابة fail-closed)', () => {
    const js = companyJs();
    // البوابة: في وضع فريق 098 لا إرفاق إلا بـcanReply === true صراحة
    // (غيابها/undefined = لا منتقي)، وخارج وضع الفريق الرد نفسه متاح أصلًا.
    assert.match(js, /canReply === true/, 'البوابة fail-closed لا truthy');
    const pickerAt = js.search(/type="file"/);
    assert.ok(pickerAt > 0, 'لا منتقي أصلًا');
    const before = js.slice(Math.max(0, pickerAt - 1200), pickerAt);
    assert.match(before, /canAttach\(\)|canReply|tickets\.reply/, 'المنتقي غير محاط بشرط الصلاحية');
    // وقراءة الملفات عند الإرسال تمر بالبوابة نفسها لا بالمنتقي وحده
    assert.match(js, /canAttach\(\) \? el\(uid\('AttachFiles'\)\)/, 'قراءة الملفات محروسة بالبوابة');
});

test('D2 UI: قائمة المرفقات تهرب اسم الملف وتطهّر الرابط مع rel=noopener', () => {
    const js = companyJs();
    assert.match(js, /escapeHtml\([^)]*file_name/, 'اسم الملف مهرّب');
    // كل سطر يمسّ file_name يهرّبه في السطر نفسه — لا اسم خام إلى قالب
    for (const line of js.split('\n').filter((l) => l.includes('.file_name'))) {
        assert.match(line, /escapeHtml\(/, `سطر file_name بلا هروب: ${line.trim()}`);
    }
    assert.match(js, /href="\$\{(?:sanitizeUrl|escapeHtml)\(/, 'الرابط مطهّر/مهرّب داخل href');
    assert.match(js, /rel="noopener/, 'rel=noopener على روابط المرفقات');
    // أخطاء/تقدّم الرفع تحمل اسم الملف: textContent لا innerHTML
    assert.match(js, /attachStatus\.textContent/, 'حالة الرفع نصية');
    assert.doesNotMatch(js, /innerHTML\s*=\s*`[^`]*\$\{[^}]*file\.name/, 'اسم ملف خام في innerHTML');
});

test('D2 UI: canReply موصّل من صلاحية tickets.reply إلى بوابة المنتقي', async () => {
    // بلا هذا التوصيل يبقى المنتقي مختفيًا عن كل فريق 098 مهما كانت صلاحيته
    // (fail-closed يتحول لتعطيل كامل للميزة عند جمهورها الأساسي).
    const { teamTicketControls } = await import('../assets/js/company/company-model.js');
    const base = { enabled: true, company_id: 'c1', assignees: [] };
    const withReply = teamTicketControls({ ...base, permissions: { 'tickets.view': true, 'tickets.reply': true } });
    assert.equal(withReply.canReply, true, 'tickets.reply لا تصل إلى canReply');
    const withoutReply = teamTicketControls({ ...base, permissions: { 'tickets.view': true } });
    assert.notEqual(withoutReply.canReply, true, 'بلا tickets.reply يجب ألا يكون canReply');
    const dash = read('assets/js/company/company-dashboard.js');
    assert.match(dash, /canReply:\s*controls\.canReply/, 'اللوحة لا تمرر canReply إلى configure');
});

test('D2 UI: نموذج الرد مخفي عن صاحب العرض فقط مع تنبيه عربي وحارس إرسال', () => {
    const js = companyJs();
    // بوابة النموذج fail-closed كالمنتقي: فريق بلا canReply صريح = لا نموذج
    assert.match(js, /const canReplyForm = \(\) => !team \|\| team\.canReply === true;/);
    // النموذج داخل شرط canReplyForm، والبديل تنبيه عرض-فقط بلا حقل/زر إرسال
    const formAt = js.indexOf('id="${uid(\'ReplyForm\')}"');
    assert.ok(formAt > 0);
    assert.match(js.slice(Math.max(0, formAt - 200), formAt), /canReplyForm\(\) \?/,
        'نموذج الرد غير محاط بشرط canReplyForm');
    assert.match(js, /ReplyViewOnly/, 'تنبيه العرض فقط غائب');
    assert.match(js, /صلاحيتك على هذه التذكرة للعرض فقط/, 'تنبيه عربي واضح غائب');
    // حارس دفاعي في onReply نفسه قبل أي قراءة/إرسال
    assert.match(js, /async function onReply\(event, ticketId\) \{\s*event\.preventDefault\(\);\s*(?:\/\/[^\n]*\n\s*)*if \(!canReplyForm\(\)\) return;/,
        'onReply بلا حارس canReplyForm');
    // أدوات الفريق (حالة/إسناد) خارج النموذج: صاحب العرض+status يبقيها
    assert.match(js, /\$\{team \? teamControlsHtml\(ticket\) : ''\}/);
});
