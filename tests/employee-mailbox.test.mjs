/**
 * صندوق بريد الموظفين — الوحدات الخالصة (mailbox-crypto)، ومعالجات دوال Edge
 * الأربع بقاعدة ومزوّد بديلين، وعزل العناوين عن بعضها.
 *
 * يثبت: قبول الدعوة (صالحة/منتهية/مستعملة/مبطلة) ومعلوماتها؛ الدخول
 * (نجاح/كلمة خاطئة/بريد مجهول بنفس الرد/قفل)؛ تغيير كلمة المرور؛ نطاق
 * الجلسة (لوحة/قائمة/قراءة/إرسال تستعلم بريد الجلسة وحده)؛ عزل
 * ahmed@ عن mohamed@؛ تحقق الإرسال؛ إنشاء الأدمن (نطاق مرفوض/مكرر/شكل
 * رابط الدعوة)؛ تفويض الأدمن (بلا JWT ← 401، غير موظف ← 403)؛ وثبات
 * عقد الترحيل (جداول/دوال/منح) في نص الملف.
 *
 * الترقية (20261207030000): اللوحة والقائمة عبر RPCs (محادثات threads،
 * عدّادات بلا فئات/أرشيف)، والتصنيفات/القواعد/التسميات الجماعية/المحادثة/
 * المسودات عبر RPCs بقيم canned؛ عقد الترحيل الجديد (15 جدولًا، 52 RPC،
 * محفز، REVOKE/GRANT). التوسعات 2–4: قوالب/إعدادات/جدولة/اقتراحات/
 * تحويل لتذكرة/تحويل لزميل/حظر/VIP/تصيّد/TOTP/جلسات/بحث محفوظ/
 * تصدير + الموزّع mailbox-scheduled-dispatch + متجهات RFC 6238.
 *
 * منطق RPC نفسه (قفل 5/15 دقيقة، bcrypt، استهلاك الدعوة) يُختبَر تنفيذيًا
 * في tests/sql/employee-mailbox.test.sql — هنا يُختبَر تعيين المعالج
 * لنتائج RPC فقط، بقيم canned.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomToken, sha256Hex, isValidPassword, passwordByteLength } from '../supabase/functions/_shared/mailbox-crypto.js';
import { handleMailboxAdmin, authorizeMailboxAdmin, normalizeEmployeeEmail } from '../supabase/functions/mailbox-admin/handler.js';
import { handleMailboxInviteAccept } from '../supabase/functions/mailbox-invite-accept/handler.js';
import { handleMailboxLogin, clientIpFromHeader } from '../supabase/functions/mailbox-login/handler.js';
import { base32Decode, generateTOTP } from '../supabase/functions/_shared/mailbox-totp.js';
import { handleScheduledDispatch } from '../supabase/functions/mailbox-scheduled-dispatch/handler.js';
import { handleMailboxApi, authenticateMailboxSession } from '../supabase/functions/mailbox-api/handler.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const NOW = new Date('2026-12-06T12:00:00Z');
const AHMED = 'ahmed@mad3oom.com';
const MOHAMED = 'mohamed@mad3oom.com';

/* ── قاعدة بديلة (supabase-js مصغّرة) ──────────────────────────────────── */

function fakeDb(seed = {}, rpcImpl = null) {
    const tables = JSON.parse(JSON.stringify(seed));
    const calls = { queries: [], inserts: [], updates: [], deletes: [], rpc: [] };
    let idSeq = 0;
    const nextId = (table) => `id-${table}-${++idSeq}`;

    const match = (row, f) => {
        const v = row[f.col];
        if (f.op === 'eq') return v === f.val;
        if (f.op === 'neq') return v !== f.val;
        if (f.op === 'is') return f.val === null ? v == null : v === f.val;
        if (f.op === 'gt') return v != null && v > f.val;
        if (f.op === 'gte') return v != null && v >= f.val;
        if (f.op === 'lt') return v != null && v < f.val;
        if (f.op === 'lte') return v != null && v <= f.val;
        return true;
    };

    class Query {
        constructor(table, op) {
            this.table = table; this.op = op; this.filters = [];
            this.orderBy = null; this.limitN = null;
            this.selectCols = null; this.selectOpts = null;
            this.patch = null; this.rows = null; this.didSelect = false;
        }
        select(cols, opts) { this.selectCols = cols; this.selectOpts = opts || null; this.didSelect = true; return this; }
        eq(col, val) { this.filters.push({ op: 'eq', col, val }); return this; }
        neq(col, val) { this.filters.push({ op: 'neq', col, val }); return this; }
        is(col, val) { this.filters.push({ op: 'is', col, val }); return this; }
        gt(col, val) { this.filters.push({ op: 'gt', col, val }); return this; }
        gte(col, val) { this.filters.push({ op: 'gte', col, val }); return this; }
        lt(col, val) { this.filters.push({ op: 'lt', col, val }); return this; }
        lte(col, val) { this.filters.push({ op: 'lte', col, val }); return this; }
        order(col, { ascending = true } = {}) { this.orderBy = { col, ascending }; return this; }
        limit(n) { this.limitN = n; return this; }
        async maybeSingle() { const r = await this.exec(); return { data: r.data?.[0] ?? null, error: null }; }
        async single() {
            const r = await this.exec();
            const first = r.data?.[0] ?? null;
            return first ? { data: first, error: null }
                         : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
        }
        then(resolve, reject) { return this.exec().then(resolve, reject); }
        async exec() {
            const table = (tables[this.table] = tables[this.table] || []);
            if (this.op === 'insert') {
                const inserted = this.rows.map((r) => ({ id: nextId(this.table), ...r }));
                table.push(...inserted);
                calls.inserts.push({ table: this.table, rows: inserted });
                return { data: inserted, error: null };
            }
            if (this.op === 'update') {
                const hit = table.filter((r) => this.filters.every((f) => match(r, f)));
                for (const r of hit) Object.assign(r, this.patch);
                calls.updates.push({ table: this.table, patch: this.patch, filters: [...this.filters], count: hit.length });
                return { data: this.didSelect ? hit : null, error: null };
            }
            if (this.op === 'delete') {
                const before = table.length;
                tables[this.table] = table.filter((r) => !this.filters.every((f) => match(r, f)));
                const n = before - tables[this.table].length;
                calls.deletes.push({ table: this.table, filters: [...this.filters], count: n });
                return { data: null, error: null };
            }
            let rows = table.filter((r) => this.filters.every((f) => match(r, f)));
            if (this.orderBy) {
                const { col, ascending } = this.orderBy;
                rows = [...rows].sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (ascending ? 1 : -1));
            }
            if (this.limitN != null) rows = rows.slice(0, this.limitN);
            calls.queries.push({ table: this.table, filters: [...this.filters], cols: this.selectCols, opts: this.selectOpts });
            if (this.selectOpts?.head) return { data: [], count: rows.length, error: null };
            return { data: rows, error: null, count: this.selectOpts?.count === 'exact' ? rows.length : undefined };
        }
    }

    const db = {
        from(table) {
            return {
                select: (cols, opts) => new Query(table, 'select').select(cols, opts),
                insert: (rows) => {
                    const q = new Query(table, 'insert');
                    q.rows = Array.isArray(rows) ? rows : [rows];
                    return q;
                },
                update: (patch) => {
                    const q = new Query(table, 'update');
                    q.patch = patch;
                    return q;
                },
                delete: () => new Query(table, 'delete')
            };
        },
        async rpc(name, args) {
            calls.rpc.push({ name, args });
            if (typeof rpcImpl === 'function') return rpcImpl(name, args);
            return { data: null, error: null };
        }
    };
    return { db, calls, tables };
}

/** crypto بديلة حتمية: رمز خام عدّاد، وهاش نصي بسيط. */
function fakeCrypto() {
    let n = 0;
    return {
        randomToken: () => `raw-token-${++n}`,
        sha256Hex: async (s) => `hash(${s})`,
        randomUuid: () => `uuid-${++n}`
    };
}

const AHMED_SESSION = { mailbox_id: 'mb-ahmed', email: AHMED, display_name: 'أحمد', tokenHash: 'hash(session-ahmed)' };
const MOHAMED_SESSION = { mailbox_id: 'mb-mohamed', email: MOHAMED, display_name: 'محمد', tokenHash: 'hash(session-mohamed)' };

function seedMailbox() {
    return {
        mailbox_emails: [
            { id: 'e-in-1', direction: 'inbound', from_email: 'client@x.test', to_email: AHMED,
              subject: 'مشكلة', status: 'received', is_read: false, created_at: '2026-12-06T10:00:00Z',
              attachments: [{ id: 'att-1', filename: 'a.pdf' }], provider_message_id: 'resend-in-1' },
            { id: 'e-in-2', direction: 'inbound', from_email: 'client@y.test', to_email: AHMED,
              subject: 'سؤال', status: 'received', is_read: true, created_at: '2026-12-06T09:00:00Z',
              attachments: [], provider_message_id: 'resend-in-2' },
            { id: 'e-in-3', direction: 'inbound', from_email: 'client@z.test', to_email: MOHAMED,
              subject: 'لمحمد', status: 'received', is_read: false, created_at: '2026-12-06T11:00:00Z',
              attachments: [], provider_message_id: 'resend-in-3' },
            { id: 'e-out-1', direction: 'outbound', from_email: AHMED, to_email: 'client@x.test',
              subject: 'رد', status: 'sent', is_read: true, created_at: '2026-12-06T08:00:00Z',
              attachments: [], provider_message_id: 'resend-out-1' },
            { id: 'e-out-2', direction: 'outbound', from_email: MOHAMED, to_email: 'client@z.test',
              subject: 'رد محمد', status: 'sent', is_read: true, created_at: '2026-12-06T07:00:00Z',
              attachments: [], provider_message_id: 'resend-out-2' }
        ],
        employee_mailbox_labels: [
            { id: 'lb-1', mailbox_id: 'mb-ahmed', message_id: 'e-in-1', is_spam: false, is_starred: true,
              is_low_priority: false, is_archived: false, category_id: 'c-1' }
        ]
    };
}

/* ── mailbox-crypto ──────────────────────────────────────────────────────── */

test('كلمة المرور: 8..72 بايتًا لا أحرفًا (bcrypt يقتطع بعد 72)', () => {
    assert.equal(isValidPassword('1234567'), false);
    assert.equal(isValidPassword('12345678'), true);
    assert.equal(isValidPassword('x'.repeat(72)), true);
    assert.equal(isValidPassword('x'.repeat(73)), false);
    assert.equal(isValidPassword('é'.repeat(36)), true, '36 × حرف بايتين = 72 بايتًا');
    assert.equal(isValidPassword('é'.repeat(37)), false, '37 × حرف بايتين = 74 بايتًا');
    assert.equal(isValidPassword(''), false);
    assert.equal(isValidPassword(null), false);
    assert.equal(passwordByteLength('é'), 2);
});

test('randomToken: 32 بايتًا بصيغة base64url، وsha256Hex يطابق المتجه المعروف', async () => {
    const t = randomToken();
    assert.match(t, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(t, 'base64url').length, 32);
    assert.notEqual(randomToken(), t);
    assert.equal(await sha256Hex('abc'),
                 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(await sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

/* ── mailbox-admin: التفويض ─────────────────────────────────────────────── */

test('أدمن: بلا JWT ← 401، وغير موظف ← 403، وموظف ← ok مع معرّفه', async () => {
    const staff = async () => true;
    const nonStaff = async () => false;
    assert.deepEqual(await authorizeMailboxAdmin(null, { callerHas: staff }), { ok: false, status: 401, error: 'unauthorized' });
    assert.deepEqual(await authorizeMailboxAdmin('Bearer x', { callerHas: nonStaff }),
                     { ok: false, status: 403, error: 'forbidden' });
    assert.deepEqual(await authorizeMailboxAdmin('Bearer x', { callerHas: staff, getAdminId: async () => 'admin-1' }),
                     { ok: true, adminId: 'admin-1' });
    // تعذّر قراءة معرّف الأدمن لا يُفشل التفويض (يُترك null)
    assert.deepEqual(await authorizeMailboxAdmin('Bearer x', { callerHas: staff, getAdminId: async () => { throw new Error('boom'); } }),
                     { ok: true, adminId: null });
});

/* ── mailbox-admin: الإنشاء ─────────────────────────────────────────────── */

test('أدمن create: نطاق غير mad3oom.com مرفوض، ومحليّ غير صالح مرفوض', async () => {
    const { db, calls } = fakeDb({ employee_mailboxes: [], employee_mailbox_invites: [] });
    const deps = { db, crypto: fakeCrypto(), siteOrigin: 'https://mad3oom.com', now: NOW, adminId: 'admin-1' };
    assert.deepEqual(await handleMailboxAdmin({ action: 'create', email: 'ahmed@gmail.com' }, deps),
                     { status: 400, body: { error: 'invalid_email' } });
    assert.deepEqual(await handleMailboxAdmin({ action: 'create', email: 'AHMED@MAD3OOM.COM' }, deps).then((r) => r),
                     { status: 200, body: { success: true, mailbox: { id: 'id-employee_mailboxes-1', email: AHMED, display_name: null, status: 'invited', created_at: undefined, last_login_at: null },
                                            invite_url: 'https://mad3oom.com/employee-mailbox-invite.html?token=raw-token-1',
                                            invite_expires_at: '2026-12-08T12:00:00.000Z' } });
    assert.equal(calls.inserts.filter((i) => i.table === 'employee_mailbox_invites')[0].rows[0].kind, 'initial');
    assert.equal(calls.inserts.filter((i) => i.table === 'employee_mailbox_invites')[0].rows[0].token_hash, 'hash(raw-token-1)');
    assert.equal(calls.inserts.filter((i) => i.table === 'employee_mailboxes')[0].rows[0].created_by, 'admin-1');
});

test('أدمن create: محليّ بأحرف غير مسموحة أو بلا نطاق ← invalid_email', () => {
    assert.equal(normalizeEmployeeEmail('ahmed+tag@mad3oom.com'), null);
    assert.equal(normalizeEmployeeEmail('ahmed@mad3oom.com'), AHMED);
    assert.equal(normalizeEmployeeEmail('  Ahmed@Mad3oom.com '), AHMED);
    assert.equal(normalizeEmployeeEmail('ahmed@sub.mad3oom.com'), null);
    assert.equal(normalizeEmployeeEmail('not-an-email'), null);
    assert.equal(normalizeEmployeeEmail('ahmed@mad3oom.online'), null);
});

test('أدمن create: مكرر ← 409 already_exists (ولو بسباق UNIQUE 23505)', async () => {
    const { db } = fakeDb({ employee_mailboxes: [{ id: 'mb-1', email: AHMED, status: 'invited' }], employee_mailbox_invites: [] });
    const deps = { db, crypto: fakeCrypto(), siteOrigin: 'https://mad3oom.com', now: NOW };
    assert.deepEqual(await handleMailboxAdmin({ action: 'create', email: AHMED }, deps),
                     { status: 409, body: { error: 'already_exists' } });
});

/* ── mailbox-admin: القائمة والتجديد والإبطال والتعطيل ──────────────────── */

test('أدمن list: دعوة صالحة واحدة لكل صندوق (منتهية/مستعملة/مبطلة لا تُحتسب)', async () => {
    const { db } = fakeDb({
        employee_mailboxes: [
            { id: 'mb-1', email: AHMED, display_name: 'أحمد', status: 'active', created_at: '2026-12-01T00:00:00Z', last_login_at: '2026-12-06T00:00:00Z' },
            { id: 'mb-2', email: MOHAMED, display_name: null, status: 'invited', created_at: '2026-12-02T00:00:00Z', last_login_at: null }
        ],
        employee_mailbox_invites: [
            { id: 'inv-1', mailbox_id: 'mb-1', expires_at: '2026-12-08T00:00:00Z', used_at: null, revoked_at: null },
            { id: 'inv-2', mailbox_id: 'mb-2', expires_at: '2026-12-08T00:00:00Z', used_at: '2026-12-03T00:00:00Z', revoked_at: null }
        ]
    });
    const r = await handleMailboxAdmin({ action: 'list' }, { db, crypto: fakeCrypto(), now: NOW });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.mailboxes, [
        { id: 'mb-2', email: MOHAMED, display_name: null, status: 'invited', created_at: '2026-12-02T00:00:00Z',
          last_login_at: null, has_valid_invite: false, invite_expires_at: null, invite_id: null },
        { id: 'mb-1', email: AHMED, display_name: 'أحمد', status: 'active', created_at: '2026-12-01T00:00:00Z',
          last_login_at: '2026-12-06T00:00:00Z', has_valid_invite: true, invite_expires_at: '2026-12-08T00:00:00Z', invite_id: 'inv-1' }
    ]);
});

test('أدمن invite_regenerate: يُبطل المفتوحة، ونوع الدعوة من الحالة (invited→initial، وإلا reset)', async () => {
    const { db, calls } = fakeDb({
        employee_mailboxes: [
            { id: 'mb-1', email: AHMED, status: 'invited' },
            { id: 'mb-2', email: MOHAMED, status: 'active' }
        ],
        employee_mailbox_invites: [
            { id: 'inv-old', mailbox_id: 'mb-1', used_at: null, revoked_at: null, expires_at: '2026-12-08T00:00:00Z' }
        ]
    });
    const deps = { db, crypto: fakeCrypto(), siteOrigin: 'https://mad3oom.com', now: NOW };
    const r1 = await handleMailboxAdmin({ action: 'invite_regenerate', mailbox_id: 'mb-1' }, deps);
    assert.deepEqual(r1, { status: 200, body: { success: true,
        invite_url: 'https://mad3oom.com/employee-mailbox-invite.html?token=raw-token-1',
        invite_expires_at: '2026-12-08T12:00:00.000Z', kind: 'initial' } });
    assert.equal(calls.updates.filter((u) => u.table === 'employee_mailbox_invites')[0].patch.revoked_at, '2026-12-06T12:00:00.000Z');
    const r2 = await handleMailboxAdmin({ action: 'invite_regenerate', mailbox_id: 'mb-2' }, deps);
    assert.equal(r2.body.kind, 'reset');
    assert.deepEqual(await handleMailboxAdmin({ action: 'invite_regenerate', mailbox_id: 'mb-missing' }, deps),
                     { status: 404, body: { error: 'not_found' } });
});

test('أدمن invite_revoke وdisable/enable: الإبطال غير مشروط، والتعطيل يحذف الجلسات، والتفعيل من بيانات الدخول', async () => {
    const { db, calls, tables } = fakeDb({
        employee_mailboxes: [
            { id: 'mb-1', email: AHMED, status: 'active' },
            { id: 'mb-2', email: MOHAMED, status: 'disabled' }
        ],
        employee_mailbox_invites: [{ id: 'inv-1', mailbox_id: 'mb-1', used_at: null, revoked_at: null }],
        employee_mailbox_sessions: [{ id: 's-1', mailbox_id: 'mb-1', token_hash: 'h1' }],
        employee_mailbox_credentials: [{ mailbox_id: 'mb-1', password_hash: 'x' }]
    });
    const deps = { db, crypto: fakeCrypto(), now: NOW };
    assert.deepEqual(await handleMailboxAdmin({ action: 'invite_revoke', invite_id: 'inv-1' }, deps),
                     { status: 200, body: { success: true } });
    assert.equal(tables.employee_mailbox_invites[0].revoked_at, '2026-12-06T12:00:00.000Z');
    assert.deepEqual(await handleMailboxAdmin({ action: 'disable', mailbox_id: 'mb-1' }, deps),
                     { status: 200, body: { success: true, status: 'disabled' } });
    assert.equal(tables.employee_mailboxes[0].status, 'disabled');
    assert.equal(calls.deletes.filter((d) => d.table === 'employee_mailbox_sessions').length, 1);
    assert.equal(tables.employee_mailbox_sessions.length, 0);
    // mb-1 معطَّل لكن بيانات دخوله موجودة → active
    assert.deepEqual(await handleMailboxAdmin({ action: 'enable', mailbox_id: 'mb-1' }, deps),
                     { status: 200, body: { success: true, status: 'active' } });
    // mb-2 بلا بيانات دخول → invited
    assert.deepEqual(await handleMailboxAdmin({ action: 'enable', mailbox_id: 'mb-2' }, deps),
                     { status: 200, body: { success: true, status: 'invited' } });
    assert.deepEqual(await handleMailboxAdmin({ action: 'disable', mailbox_id: 'mb-missing' }, deps),
                     { status: 404, body: { error: 'not_found' } });
    assert.deepEqual(await handleMailboxAdmin({ action: 'bogus' }, deps),
                     { status: 400, body: { error: 'unknown_action' } });
});

/* ── mailbox-invite-accept ───────────────────────────────────────────────── */

function inviteRpc(resultFor) {
    return (name, args) => {
        if (name === 'employee_mailbox_invite_info') {
            return { data: resultFor(args.p_token_hash), error: null };
        }
        if (name === 'employee_mailbox_accept_invite') {
            return { data: resultFor(args.p_token_hash), error: null };
        }
        return { data: null, error: null };
    };
}

test('دعوة info: صالحة ترد بياناتها، وغير صالحة ترد valid:false', async () => {
    const { db } = fakeDb({}, inviteRpc((h) => h === 'hash(raw-good)'
        ? { valid: true, email: AHMED, display_name: 'أحمد', kind: 'initial', expires_at: '2026-12-08T00:00:00Z' }
        : { valid: false }));
    const good = await handleMailboxInviteAccept({ action: 'info', token: 'raw-good' }, { db, crypto: fakeCrypto(), now: NOW });
    assert.deepEqual(good, { status: 200, body: { success: true, valid: true, email: AHMED, display_name: 'أحمد',
                                                  kind: 'initial', expires_at: '2026-12-08T00:00:00Z' } });
    const bad = await handleMailboxInviteAccept({ action: 'info', token: 'raw-bad' }, { db, crypto: fakeCrypto(), now: NOW });
    assert.deepEqual(bad, { status: 200, body: { success: true, valid: false } });
    const empty = await handleMailboxInviteAccept({ action: 'info', token: '' }, { db, crypto: fakeCrypto(), now: NOW });
    assert.deepEqual(empty, { status: 200, body: { success: true, valid: false } });
});

test('دعوة accept: صالحة ← جلسة خام؛ منتهية/مستعملة/مبطلة ← 400 invalid_or_expired؛ معطَّلة ← disabled', async () => {
    const mk = (result) => {
        const { db, calls } = fakeDb({}, inviteRpc(() => result));
        return { db, calls };
    };
    const good = mk({ ok: true, mailbox_id: 'mb-1', email: AHMED, display_name: 'أحمد' });
    const r = await handleMailboxInviteAccept({ action: 'accept', token: 'raw-good', password: 'Secret123' },
                                              { db: good.db, crypto: fakeCrypto(), now: NOW });
    assert.deepEqual(r, { status: 200, body: { success: true, session_token: 'raw-token-1', email: AHMED, display_name: 'أحمد' } });
    // الرمز الخام للجلسة لا يساوي هاش الدعوة الممرَّر، وهاش الجلسة الممرَّر للقاعدة منه لا منه هو
    assert.equal(good.calls.rpc[0].args.p_token_hash, 'hash(raw-good)');
    assert.equal(good.calls.rpc[0].args.p_session_token_hash, 'hash(raw-token-1)');
    assert.equal(good.calls.rpc[0].args.p_session_expires_at, '2026-12-13T12:00:00.000Z');
    for (const [result, error] of [
        [{ ok: false, error: 'invalid_or_expired' }, 'invalid_or_expired'],
        [{ ok: false, error: 'disabled' }, 'disabled']
    ]) {
        const t = mk(result);
        assert.deepEqual(await handleMailboxInviteAccept({ action: 'accept', token: 'raw-x', password: 'Secret123' },
                                                         { db: t.db, crypto: fakeCrypto(), now: NOW }),
                         { status: 400, body: { error } });
    }
});

test('دعوة accept: كلمة ضعيفة (قصيرة أو >72 بايتًا) ← 400 weak_password قبل أي نداء قاعدة', async () => {
    const { db, calls } = fakeDb({}, inviteRpc(() => { throw new Error('must not be called'); }));
    for (const pw of ['short', 'x'.repeat(73)]) {
        assert.deepEqual(await handleMailboxInviteAccept({ action: 'accept', token: 'raw-good', password: pw },
                                                         { db, crypto: fakeCrypto(), now: NOW }),
                         { status: 400, body: { error: 'weak_password' } });
    }
    assert.equal(calls.rpc.length, 0);
});

/* ── mailbox-login ───────────────────────────────────────────────────────── */

test('دخول: نجاح ← جلسة خام؛ كلمة خاطئة وبريد مجهول ← الرد نفسه 401', async () => {
    const loginRpc = (name) => {
        if (name === 'employee_mailbox_verify_password') {
            return { data: { ok: true, mailbox_id: 'mb-1', email: AHMED, display_name: 'أحمد', totp_enabled: false }, error: null };
        }
        if (name === 'employee_mailbox_issue_session') {
            return { data: { ok: true, mailbox_id: 'mb-1', email: AHMED, display_name: 'أحمد' }, error: null };
        }
        return { data: null, error: null };
    };
    const okDb = fakeDb({}, loginRpc);
    const r = await handleMailboxLogin({ email: '  Ahmed@Mad3oom.com ', password: 'Secret123' },
                                       { db: okDb.db, crypto: fakeCrypto(), clientIp: '1.2.3.4', now: NOW });
    assert.deepEqual(r, { status: 200, body: { success: true, session_token: 'raw-token-1', email: AHMED, display_name: 'أحمد' } });
    assert.equal(okDb.calls.rpc[0].name, 'employee_mailbox_verify_password', 'كلمة المرور أولًا بلا جلسة');
    assert.equal(okDb.calls.rpc[0].args.p_email, AHMED, 'البريد يُصفَّى ويُصغَّر قبل القاعدة');
    assert.equal(okDb.calls.rpc[0].args.p_ip_hash, 'hash(1.2.3.4)');
    assert.equal(okDb.calls.rpc[1].name, 'employee_mailbox_issue_session');
    assert.equal(okDb.calls.rpc[1].args.p_mailbox_id, 'mb-1');
    assert.equal(okDb.calls.rpc[1].args.p_token_hash, 'hash(raw-token-1)');
    assert.equal(okDb.calls.rpc[1].args.p_expires_at, '2026-12-13T12:00:00.000Z');

    const wrong = fakeDb({}, () => ({ data: { ok: false }, error: null }));
    const w = await handleMailboxLogin({ email: AHMED, password: 'WrongPass1' },
                                       { db: wrong.db, crypto: fakeCrypto(), clientIp: '9.9.9.9', now: NOW });
    const unknown = fakeDb({}, () => ({ data: { ok: false }, error: null }));
    const u = await handleMailboxLogin({ email: 'ghost@mad3oom.com', password: 'WrongPass1' },
                                       { db: unknown.db, crypto: fakeCrypto(), clientIp: '9.9.9.9', now: NOW });
    assert.deepEqual(w, { status: 401, body: { error: 'invalid_credentials' } });
    assert.deepEqual(u, w, 'مجهول = خاطئة حرفيًا');
    assert.equal(wrong.calls.rpc.length, 1, 'خاطئة لا تصدر جلسة');
});

test('دخول: قفل ← 429 too_many_attempts؛ وIP يُهشّ من أول x-forwarded-for', async () => {
    const { db } = fakeDb({}, () => ({ data: { ok: false, locked: true }, error: null }));
    assert.deepEqual(await handleMailboxLogin({ email: AHMED, password: 'Secret123' },
                                              { db, crypto: fakeCrypto(), clientIp: '5.6.7.8', now: NOW }),
                     { status: 429, body: { error: 'too_many_attempts' } });
    assert.equal(clientIpFromHeader('  1.1.1.1, 2.2.2.2 '), '1.1.1.1');
    assert.equal(clientIpFromHeader(''), 'unknown');
    assert.equal(clientIpFromHeader(null), 'unknown');
});

test('دخول TOTP: مفعّل ← totp_required + تحدٍّ خام؛ ثم رمز صحيح ← جلسة، وخاطئ/تحدٍّ سيئ ← 401 invalid_totp', async () => {
    const SECRET = 'JBSWY3DPEHPK3PXP';
    const step1Rpc = (name) => {
        if (name === 'employee_mailbox_verify_password') {
            return { data: { ok: true, mailbox_id: 'mb-1', email: AHMED, display_name: 'أحمد', totp_enabled: true }, error: null };
        }
        if (name === 'employee_mailbox_totp_challenge_create') return { data: { ok: true }, error: null };
        return { data: null, error: null };
    };
    const s1 = fakeDb({}, step1Rpc);
    const first = await handleMailboxLogin({ email: AHMED, password: 'Secret123' },
                                           { db: s1.db, crypto: fakeCrypto(), clientIp: '1.2.3.4', now: NOW });
    assert.deepEqual(first, { status: 200, body: { success: true, totp_required: true, challenge_token: 'raw-token-1' } });
    assert.equal(s1.calls.rpc[1].name, 'employee_mailbox_totp_challenge_create');
    assert.equal(s1.calls.rpc[1].args.p_mailbox_id, 'mb-1');
    assert.equal(s1.calls.rpc[1].args.p_token_hash, 'hash(raw-token-1)', 'الهاش وحده يُخزَّن');
    assert.ok(!first.body.session_token, 'بلا TOTP لا جلسة');

    const validCode = await generateTOTP(base32Decode(SECRET), Math.floor(Date.now() / 1000 / 30));
    const wrongCode = String((Number(validCode) + 1) % 1000000).padStart(6, '0');
    const step2Rpc = (name) => {
        if (name === 'employee_mailbox_totp_challenge_verify') {
            return { data: { ok: true, mailbox_id: 'mb-1', secret: SECRET }, error: null };
        }
        if (name === 'employee_mailbox_issue_session') {
            return { data: { ok: true, mailbox_id: 'mb-1', email: AHMED, display_name: 'أحمد' }, error: null };
        }
        return { data: null, error: null };
    };
    const s2 = fakeDb({}, step2Rpc);
    const second = await handleMailboxLogin({ challenge_token: 'raw-challenge', totp_code: validCode },
                                            { db: s2.db, crypto: fakeCrypto(), clientIp: '1.2.3.4', now: NOW });
    assert.deepEqual(second, { status: 200, body: { success: true, session_token: 'raw-token-1', email: AHMED, display_name: 'أحمد' } });
    assert.equal(s2.calls.rpc[0].args.p_token_hash, 'hash(raw-challenge)');

    const s3 = fakeDb({}, step2Rpc);
    assert.deepEqual(await handleMailboxLogin({ challenge_token: 'raw-challenge', totp_code: wrongCode },
                                              { db: s3.db, crypto: fakeCrypto(), now: NOW }),
                     { status: 401, body: { error: 'invalid_totp' } });
    assert.ok(!s3.calls.rpc.some((c) => c.name === 'employee_mailbox_issue_session'), 'رمز خاطئ لا يصدر جلسة');

    const badChallenge = fakeDb({}, () => ({ data: { ok: false, error: 'invalid_challenge' }, error: null }));
    assert.deepEqual(await handleMailboxLogin({ challenge_token: 'raw-challenge', totp_code: validCode },
                                              { db: badChallenge.db, crypto: fakeCrypto(), now: NOW }),
                     { status: 401, body: { error: 'invalid_totp' } });
    const malformed = fakeDb({}, () => { throw new Error('must not be called'); });
    assert.deepEqual(await handleMailboxLogin({ challenge_token: 'raw-challenge' },
                                              { db: malformed.db, crypto: fakeCrypto(), now: NOW }),
                     { status: 401, body: { error: 'invalid_totp' } });
});

/* ── mailbox-api: التفويض ────────────────────────────────────────────────── */

test('جلسة API: بلا رأس أو رمز غير صالح ← 401 invalid_session؛ صالحة ← بريد الجلسة', async () => {
    const { db, calls } = fakeDb({}, (name, args) => {
        if (name === 'employee_mailbox_validate_session') {
            return { data: args.p_token_hash === 'hash(raw-good)' ?
                { valid: true, mailbox_id: 'mb-1', email: AHMED, display_name: 'أحمد' } : { valid: false }, error: null };
        }
        return { data: null, error: null };
    });
    assert.deepEqual(await authenticateMailboxSession(null, { db, crypto: fakeCrypto() }),
                     { ok: false, status: 401, error: 'invalid_session' });
    assert.deepEqual(await authenticateMailboxSession('Bearer raw-bad', { db, crypto: fakeCrypto() }),
                     { ok: false, status: 401, error: 'invalid_session' });
    const good = await authenticateMailboxSession('Bearer raw-good', { db, crypto: fakeCrypto() });
    assert.deepEqual(good, { ok: true, session: { mailbox_id: 'mb-1', email: AHMED, display_name: 'أحمد', tokenHash: 'hash(raw-good)' } });
    assert.equal(calls.rpc[0].name, 'employee_mailbox_validate_session');
});

/* ── mailbox-api: نطاق الجلسة ────────────────────────────────────────────── */

function apiDeps(seed, rpcImpl, sendImpl) {
    const { db, calls, tables } = fakeDb(seed, rpcImpl);
    const sends = [];
    const deps = {
        db, crypto: fakeCrypto(),
        send: async (m) => { sends.push(m); return sendImpl ? sendImpl(m) : { ok: true, id: 'resend-1', status: 200 }; }
    };
    return { db, calls, tables, sends, deps };
}

test('لوحة: العدّادات من RPC الترقية (بما فيها الأرشيف والتصنيفات) والأحدث من بريد الجلسة وحده', async () => {
    const counts = { ok: true, unread: 1, inbox_total: 2, sent_total: 1,
        spam_total: 0, spam_unread: 0, starred_total: 1, starred_unread: 1,
        low_priority_total: 0, low_priority_unread: 0, archive_total: 0, archive_unread: 0,
        categories: [{ id: 'c-1', name: 'عمل', color: '#3b82f6', total: 1, unread: 1 }] };
    const { calls, deps } = apiDeps(seedMailbox(), (name) =>
        name === 'employee_mailbox_counts' ? { data: counts, error: null } : { data: null, error: null });
    const r = await handleMailboxApi({ action: 'dashboard' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
    assert.equal(r.body.unread, 1);
    assert.equal(r.body.inbox_total, 2);
    assert.equal(r.body.sent_total, 1);
    assert.equal(r.body.spam_total, 0);
    assert.equal(r.body.starred_unread, 1);
    assert.equal(r.body.archive_total, 0);
    assert.deepEqual(r.body.categories, counts.categories);
    assert.deepEqual(r.body.recent.map((e) => e.id), ['e-in-1', 'e-in-2', 'e-out-1']);
    assert.equal(calls.rpc[0].name, 'employee_mailbox_counts');
    assert.equal(calls.rpc[0].args.p_token_hash, 'hash(session-ahmed)', 'هاش الجلسة لا خامها');
    const scoped = calls.queries.filter((q) => q.table === 'mailbox_emails');
    assert.ok(scoped.length >= 2, 'الأحدث من استعلامات مقيدة ببريد الجلسة');
    for (const q of scoped) {
        assert.ok(q.filters.some((x) => (x.col === 'to_email' && x.val === AHMED) ||
                                        (x.col === 'from_email' && x.val === AHMED)),
                  `استعلام بلا فلتر بريد الجلسة: ${JSON.stringify(q.filters)}`);
        assert.ok(!q.filters.some((x) => x.val === MOHAMED), 'فلتر يشير إلى بريد آخر');
    }
    // فشل RPC العدّادات ← 500 dashboard_failed
    const bad = apiDeps(seedMailbox(), () => ({ data: null, error: { message: 'boom' } }));
    assert.deepEqual(await handleMailboxApi({ action: 'dashboard' }, AHMED_SESSION, bad.deps),
                     { status: 500, body: { error: 'dashboard_failed' } });
});

test('قائمة: محادثات عبر RPC — المجلد والفلاتر تُمرَّر، والرد يعيد threads + total', async () => {
    const threads = [{
        thread_key: 'مشكلة|client@x.test', subject: 'مشكلة', other_party: 'client@x.test',
        count: 2, unread_count: 1, has_new_reply: true,
        latest: { id: 'e-in-1', direction: 'inbound', from_email: 'client@x.test', to_email: AHMED,
                  subject: 'مشكلة', status: 'received', is_read: false, created_at: '2026-12-06T10:00:00Z',
                  has_attachments: true, is_spam: false, is_starred: false, is_low_priority: false,
                  is_archived: false, category_id: null, category_name: null, category_color: null }
    }];
    const rpcImpl = (name) => name === 'employee_mailbox_list_emails'
        ? { data: { ok: true, threads, total: 1, limit: 30, offset: 0 }, error: null }
        : { data: null, error: null };
    const { calls, deps } = apiDeps(seedMailbox(), rpcImpl);
    const r = await handleMailboxApi({ action: 'list', folder: 'inbox', query: 'مشكلة', unread_only: true, sort: 'oldest' },
                                     AHMED_SESSION, deps);
    assert.deepEqual(r, { status: 200, body: { success: true, threads, total: 1, limit: 30, offset: 0 } });
    const call = calls.rpc[0];
    assert.equal(call.name, 'employee_mailbox_list_emails');
    assert.equal(call.args.p_token_hash, 'hash(session-ahmed)');
    assert.equal(call.args.p_folder, 'inbox');
    assert.equal(call.args.p_query, 'مشكلة');
    assert.equal(call.args.p_unread_only, true);
    assert.equal(call.args.p_sort, 'oldest');
    assert.equal(call.args.p_new_replies_only, false);
    // direction القديم يُترجَم لمجلد (inbound→inbox، outbound→sent)
    await handleMailboxApi({ action: 'list', direction: 'outbound' }, AHMED_SESSION, deps);
    assert.equal(calls.rpc[1].args.p_folder, 'sent');
    await handleMailboxApi({ action: 'list', direction: 'inbound' }, AHMED_SESSION, deps);
    assert.equal(calls.rpc[2].args.p_folder, 'inbox');
    // بلا مجلد ولا اتجاه ← invalid_folder
    assert.deepEqual(await handleMailboxApi({ action: 'list' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_folder' } });
    // خطأ RPC يُترجَم (تصنيف غير مملوك ← 400)
    const bad = apiDeps(seedMailbox(), () => ({ data: { ok: false, error: 'invalid_category' }, error: null }));
    assert.deepEqual(await handleMailboxApi({ action: 'list', folder: 'category', category_id: 'c-x' }, AHMED_SESSION, bad.deps),
                     { status: 400, body: { error: 'invalid_category' } });
});

test('قراءة: صف الآخر 404؛ صفّي يُعلَّم مقروءًا بشرط الملكية في UPDATE', async () => {
    const { calls, tables, deps } = apiDeps(seedMailbox());
    assert.deepEqual(await handleMailboxApi({ action: 'read', id: 'e-in-3' }, AHMED_SESSION, deps),
                     { status: 404, body: { error: 'not_found' } }, 'وارد محمد لا يقرأه أحمد');
    assert.deepEqual(await handleMailboxApi({ action: 'read', id: 'e-out-2' }, AHMED_SESSION, deps),
                     { status: 404, body: { error: 'not_found' } }, 'صادر محمد لا يقرأه أحمد');
    const r = await handleMailboxApi({ action: 'read', id: 'e-in-1' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.equal(r.body.email.id, 'e-in-1');
    assert.equal(r.body.email.is_read, true);
    assert.deepEqual(r.body.label, { is_spam: false, is_starred: true, is_low_priority: false,
                                     is_archived: false, category_id: 'c-1', snoozed_until: null,
                                     needs_reply: false, is_trashed: false, internal_note: null,
                                     is_pinned: false, is_phishing_reported: false, ticket_id: null,
                                     opened_at: null }, 'تسمية الرسالة تعود مع القراءة');
    assert.equal(tables.mailbox_emails.find((e) => e.id === 'e-in-1').is_read, true);
    const mark = calls.updates.filter((u) => u.table === 'mailbox_emails');
    assert.equal(mark.length, 1);
    assert.deepEqual(mark[0].patch, { is_read: true });
    assert.ok(mark[0].filters.some((f) => f.col === 'id' && f.val === 'e-in-1'));
    assert.ok(mark[0].filters.some((f) => f.col === 'to_email' && f.val === AHMED), 'شرط الملكية في WHERE');
    assert.ok(mark[0].filters.some((f) => f.col === 'direction' && f.val === 'inbound'));
    // قراءة صادر مملوك: بلا تعليم، وبلا تسمية ← القيم الافتراضية
    const out = await handleMailboxApi({ action: 'read', id: 'e-out-1' }, AHMED_SESSION, deps);
    assert.equal(out.status, 200);
    assert.deepEqual(out.body.label, { is_spam: false, is_starred: false, is_low_priority: false,
                                       is_archived: false, category_id: null, snoozed_until: null,
                                       needs_reply: false, is_trashed: false, internal_note: null,
                                       is_pinned: false, is_phishing_reported: false, ticket_id: null,
                                       opened_at: null });
    assert.equal(calls.updates.filter((u) => u.table === 'mailbox_emails').length, 1, 'الصادر لا يُعلَّم');
    assert.deepEqual(await handleMailboxApi({ action: 'read', id: 'e-missing' }, AHMED_SESSION, deps),
                     { status: 404, body: { error: 'not_found' } });
});

/* ── mailbox-api: الإرسال ────────────────────────────────────────────────── */

test('إرسال: from يُفرض من الجلسة (الاسم + البريد)، والصف outbound مسجَّل بلا بريد عميل في from', async () => {
    const { sends, tables, deps } = apiDeps(seedMailbox());
    const r = await handleMailboxApi({ action: 'send', to: 'client@x.test', subject: 'رد', text: 'مرحبًا' },
                                     AHMED_SESSION, deps);
    assert.deepEqual(r, { status: 200, body: { success: true, id: 'resend-1', mailbox_id: 'id-mailbox_emails-1' } });
    assert.equal(sends[0].from, 'أحمد <ahmed@mad3oom.com>');
    assert.equal(sends[0].to, 'client@x.test');
    assert.ok(sends[0].idempotencyKey, 'مفتاح عدم تكرار مع كل إرسال');
    const row = tables.mailbox_emails.at(-1);
    assert.equal(row.direction, 'outbound');
    assert.equal(row.from_email, AHMED);
    assert.equal(row.to_email, 'client@x.test');
    assert.equal(row.status, 'sent');
    assert.equal(row.provider_message_id, 'resend-1');
    assert.deepEqual(row.attachments, []);
    assert.equal(row.related_user_id, null);
    assert.equal(row.is_read, true);
    // بلا اسم عرض: from بريد مجرد
    const { sends: sends2, deps: deps2 } = apiDeps(seedMailbox());
    await handleMailboxApi({ action: 'send', to: 'c@x.test', subject: 's', text: 'b' },
                           { ...AHMED_SESSION, display_name: null }, deps2);
    assert.equal(sends2[0].from, AHMED);
});

test('إرسال: تحقق المدخلات — مستلم سيئ، موضوع فارغ/طويل، بلا جسم', async () => {
    const { sends, deps } = apiDeps(seedMailbox());
    for (const [payload, error] of [
        [{ to: 'not-an-email', subject: 's', text: 'b' }, 'invalid_recipient'],
        [{ to: 'c@x.test', subject: '   ', text: 'b' }, 'invalid_subject'],
        [{ to: 'c@x.test', subject: 'x'.repeat(999), text: 'b' }, 'invalid_subject'],
        [{ to: 'c@x.test', subject: 's' }, 'missing_body']
    ]) {
        assert.deepEqual(await handleMailboxApi({ action: 'send', ...payload }, AHMED_SESSION, deps),
                         { status: 400, body: { error } }, error);
    }
    assert.equal(sends.length, 0, 'لا إرسال مع مدخلات غير صالحة');
});

test('إرسال: فشل المزوّد ← 400 send_failed بلا تفصيله، والصف failed مسجَّل', async () => {
    const { sends, tables, deps } = apiDeps(seedMailbox(), null,
        () => ({ ok: false, code: 'rate_limited', status: 429, detail: '429 rate_limited: quota exceeded' }));
    const r = await handleMailboxApi({ action: 'send', to: 'c@x.test', subject: 's', text: 'b' }, AHMED_SESSION, deps);
    assert.deepEqual(r, { status: 400, body: { error: 'send_failed' } });
    assert.ok(!JSON.stringify(r.body).includes('quota'), 'تفصيل المزوّد لا يعود للمتصفح');
    const row = tables.mailbox_emails.at(-1);
    assert.equal(row.status, 'failed');
    assert.equal(row.provider_message_id, null);
    assert.match(row.error_message, /rate_limited/);
    assert.equal(sends.length, 1);
});

/* ── mailbox-api: كلمة المرور والخروج والمرفقات ─────────────────────────── */

test('تغيير كلمة المرور: خاطئة ← 401، نفس الحالية ← 400، نجاح ← ok (وضعيفة ← 400 قبل القاعدة)', async () => {
    const mk = (result) => apiDeps(seedMailbox(), (name) =>
        name === 'employee_mailbox_change_password' ? { data: result, error: null } : { data: null, error: null });
    const wrong = mk({ ok: false, error: 'wrong_current_password' });
    assert.deepEqual(await handleMailboxApi({ action: 'change_password', current_password: 'Old12345', new_password: 'New12345' },
                                            AHMED_SESSION, wrong.deps),
                     { status: 401, body: { error: 'wrong_current_password' } });
    assert.equal(wrong.calls.rpc[0].args.p_token_hash, 'hash(session-ahmed)', 'هاش جلسة الجلسة لا خامها');
    const same = mk({ ok: false, error: 'same_password' });
    assert.deepEqual(await handleMailboxApi({ action: 'change_password', current_password: 'Old12345', new_password: 'Old12345' },
                                            AHMED_SESSION, same.deps),
                     { status: 400, body: { error: 'same_password' } });
    const good = mk({ ok: true });
    assert.deepEqual(await handleMailboxApi({ action: 'change_password', current_password: 'Old12345', new_password: 'New12345' },
                                            AHMED_SESSION, good.deps),
                     { status: 200, body: { success: true } });
    const weak = mk({ ok: true });
    assert.deepEqual(await handleMailboxApi({ action: 'change_password', current_password: 'Old12345', new_password: 'short' },
                                            AHMED_SESSION, weak.deps),
                     { status: 400, body: { error: 'weak_password' } });
    assert.equal(weak.calls.rpc.length, 0, 'ضعيفة لا تصل إلى القاعدة');
});

test('خروج: يستدعي إلغاء الجلسة بهاشها؛ والمرفق: مملوك ← رابط Resend، وغير مملوك/غير موجود ← 404', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), (name) => {
        if (name === 'employee_mailbox_revoke_session') return { data: null, error: null };
        return { data: null, error: null };
    });
    assert.deepEqual(await handleMailboxApi({ action: 'logout' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true } });
    assert.equal(calls.rpc[0].name, 'employee_mailbox_revoke_session');
    assert.equal(calls.rpc[0].args.p_token_hash, 'hash(session-ahmed)');

    const fetched = [];
    const fetchImpl = async (url, opts) => {
        fetched.push({ url, auth: opts.headers.Authorization });
        return { ok: true, json: async () => ({ download_url: 'https://dl.resend/a.pdf?x=1', filename: 'a.pdf', expires_at: '2026-12-07T00:00:00Z' }) };
    };
    const att = apiDeps(seedMailbox());
    att.deps.fetchImpl = fetchImpl;
    att.deps.resendApiKey = 're_test_key';
    const r = await handleMailboxApi({ action: 'download_attachment', provider_message_id: 'resend-in-1', attachment_id: 'att-1' },
                                     AHMED_SESSION, att.deps);
    assert.deepEqual(r, { status: 200, body: { success: true, download_url: 'https://dl.resend/a.pdf?x=1',
                                               filename: 'a.pdf', expires_at: '2026-12-07T00:00:00Z' } });
    assert.equal(fetched[0].url, 'https://api.resend.com/emails/receiving/resend-in-1/attachments/att-1');
    assert.equal(fetched[0].auth, 'Bearer re_test_key');
    // مرفق محمد، وصف محمد، ومعرّف مرفق غير موجود في صف أحمد
    assert.deepEqual(await handleMailboxApi({ action: 'download_attachment', provider_message_id: 'resend-in-3', attachment_id: 'att-9' },
                                            AHMED_SESSION, att.deps),
                     { status: 404, body: { error: 'not_found' } });
    assert.deepEqual(await handleMailboxApi({ action: 'download_attachment', provider_message_id: 'resend-in-1', attachment_id: 'att-9' },
                                            AHMED_SESSION, att.deps),
                     { status: 404, body: { error: 'not_found' } });
    assert.equal(fetched.length, 1, 'المرفوض لا يصل إلى Resend');
    assert.deepEqual(await handleMailboxApi({ action: 'bogus' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'unknown_action' } });
});

/* ── عزل العناوين: جلسة محمد لا ترى رسائل أحمد ولا ترسل باسمه ───────────── */

test('عزل: لوحة محمد أعدادها وحدها، وإرساله from محمد لا أحمد', async () => {
    const countsMohamed = { ok: true, unread: 1, inbox_total: 1, sent_total: 1,
        spam_total: 0, spam_unread: 0, starred_total: 0, starred_unread: 0,
        low_priority_total: 0, low_priority_unread: 0, archive_total: 0, archive_unread: 0, categories: [] };
    const { deps, sends, tables } = apiDeps(seedMailbox(),
        (name) => name === 'employee_mailbox_counts' ? { data: countsMohamed, error: null } : { data: null, error: null });
    const dash = await handleMailboxApi({ action: 'dashboard' }, MOHAMED_SESSION, deps);
    assert.deepEqual([dash.body.unread, dash.body.inbox_total, dash.body.sent_total], [1, 1, 1]);
    assert.deepEqual(dash.body.recent.map((e) => e.id), ['e-in-3', 'e-out-2']);
    await handleMailboxApi({ action: 'send', to: 'c@x.test', subject: 's', text: 'b' }, MOHAMED_SESSION, deps);
    assert.equal(sends[0].from, 'محمد <mohamed@mad3oom.com>');
    assert.equal(tables.mailbox_emails.at(-1).from_email, MOHAMED);
});

/* ── mailbox-api: التصنيفات والقواعد والتسميات والمسودات ────────────────── */

function upgradeRpc(handlers) {
    return (name, args) => {
        const fn = handlers[name];
        if (typeof fn === 'function') return fn(args);
        return { data: null, error: null };
    };
}

test('تصنيفات: CRUD يمرّر هاش الجلسة ويترجم الأخطاء (409 مكرر، 400 الحد)', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_create_category: (a) => ({ data: { ok: true, category: { id: 'c-9', name: a.p_name, color: a.p_color } }, error: null }),
        employee_mailbox_rename_category: () => ({ data: { ok: false, error: 'already_exists' }, error: null }),
        employee_mailbox_delete_category: () => ({ data: { ok: true, deleted: true }, error: null }),
    }));
    const created = await handleMailboxApi({ action: 'create_category', name: 'عمل', color: '#3b82f6' }, AHMED_SESSION, deps);
    assert.deepEqual(created, { status: 200, body: { success: true, category: { id: 'c-9', name: 'عمل', color: '#3b82f6' } } });
    assert.equal(calls.rpc[0].args.p_token_hash, 'hash(session-ahmed)');
    assert.equal(calls.rpc[0].args.p_name, 'عمل');
    assert.deepEqual(await handleMailboxApi({ action: 'rename_category', category_id: 'c-1', name: 'عمل' }, AHMED_SESSION, deps),
                     { status: 409, body: { error: 'already_exists' } });
    assert.deepEqual(await handleMailboxApi({ action: 'delete_category', category_id: 'c-1' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, deleted: true } });
    assert.deepEqual(await handleMailboxApi({ action: 'create_category', name: '   ' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_name' } });
});

test('قواعد: إنشاء يمرّر نوع المطابقة ويعيد backfilled؛ وحذف وقائمة', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_create_rule: (a) => ({ data: { ok: true, rule: { id: 'r-1', match_type: a.p_match_type, match_value: a.p_match_value, category_id: a.p_category_id }, backfilled: 2 }, error: null }),
        employee_mailbox_delete_rule: () => ({ data: { ok: true, deleted: true }, error: null }),
        employee_mailbox_list_rules: () => ({ data: { ok: true, rules: [{ id: 'r-1', match_type: 'domain', match_value: 'x.test', category_id: 'c-1' }] }, error: null }),
    }));
    const r = await handleMailboxApi({ action: 'create_rule', match_type: 'domain', match_value: 'X.Test', category_id: 'c-1' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.equal(r.body.backfilled, 2, 'عدد الرسائل المطبَّقة رجعيًا يعود');
    assert.equal(calls.rpc[0].args.p_match_value, 'X.Test', 'الخادم يطبّع القيمة — الواجهة لا تغيّرها');
    assert.equal(calls.rpc[0].args.p_token_hash, 'hash(session-ahmed)');
    const list = await handleMailboxApi({ action: 'list_rules' }, AHMED_SESSION, deps);
    assert.equal(list.body.rules[0].match_value, 'x.test');
    assert.deepEqual(await handleMailboxApi({ action: 'delete_rule', rule_id: 'r-1' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, deleted: true } });
    assert.deepEqual(await handleMailboxApi({ action: 'create_rule', match_type: 'weird', match_value: 'x', category_id: 'c-1' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_match_type' } });
    assert.deepEqual(await handleMailboxApi({ action: 'create_rule', match_type: 'sender', match_value: 'x', category_id: 'c-1' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_match_value' } });
});

test('تسمية: set_label يمرّر الأعلام والأرشيف؛ وbulk يمرّر الفعل والقائمة ويترجم الأخطاء', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_set_label: (a) => a.p_message_id === 'e-in-3'
            ? { data: { ok: false, error: 'not_found' }, error: null }
            : { data: { ok: true, label: { is_spam: a.p_is_spam, is_starred: a.p_is_starred, is_low_priority: a.p_is_low_priority, is_archived: a.p_is_archived, category_id: a.p_category_id } }, error: null },
        employee_mailbox_bulk_label: (a) => ({ data: { ok: true, updated: a.p_message_ids.length }, error: null }),
    }));
    const r = await handleMailboxApi({ action: 'set_label', id: 'e-in-1', is_spam: true, is_archived: true, category_id: 'c-1' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.label, { is_spam: true, is_starred: null, is_low_priority: null, is_archived: true, category_id: 'c-1' },
                     'الأعلام غير المرسلة تُمرَّر null (لا تغيير)؛ المرسلة تُمرَّر بقيمتها');
    assert.equal(calls.rpc[0].args.p_message_id, 'e-in-1');
    assert.equal(calls.rpc[0].args.p_is_archived, true);
    const bulk = await handleMailboxApi({ action: 'bulk_label', message_ids: ['e-in-1', 'e-in-2'], bulk_action: 'archive' }, AHMED_SESSION, deps);
    assert.deepEqual(bulk, { status: 200, body: { success: true, updated: 2 } });
    assert.equal(calls.rpc[1].args.p_action, 'archive');
    assert.deepEqual(calls.rpc[1].args.p_message_ids, ['e-in-1', 'e-in-2']);
    // فحوص الإدخال قبل القاعدة
    assert.deepEqual(await handleMailboxApi({ action: 'bulk_label', message_ids: [], bulk_action: 'spam' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_message_ids' } });
    assert.deepEqual(await handleMailboxApi({ action: 'bulk_label', message_ids: ['e-in-1'], bulk_action: 'zap' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_action' } });
    assert.deepEqual(await handleMailboxApi({ action: 'set_label', id: 'e-in-3' }, AHMED_SESSION, deps),
                     { status: 404, body: { error: 'not_found' } }, 'رسالة محمد ليست لأحمد — RPC يرد not_found');
});

test('محادثة: thread يمرّر معرّف الرسالة ويعيد الرسائل زمنيًا؛ وبلا معرّف ← 400', async () => {
    const thread = { ok: true, thread_key: 'مشكلة|client@x.test', messages: [
        { id: 'e-out-1', direction: 'outbound', subject: 'مشكلة', created_at: '2026-12-06T08:00:00Z' },
        { id: 'e-in-1', direction: 'inbound', subject: 'Re: مشكلة', created_at: '2026-12-06T10:00:00Z' }
    ] };
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_get_thread: (a) => ({ data: a.p_message_id === 'e-in-1' ? thread : { ok: false, error: 'not_found' }, error: null }),
    }));
    const r = await handleMailboxApi({ action: 'thread', message_id: 'e-in-1' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.equal(r.body.messages.length, 2);
    assert.equal(r.body.messages[0].direction, 'outbound', 'الأقدم أولًا');
    assert.equal(calls.rpc[0].args.p_token_hash, 'hash(session-ahmed)');
    assert.deepEqual(await handleMailboxApi({ action: 'thread' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'id_required' } });
    assert.deepEqual(await handleMailboxApi({ action: 'thread', message_id: 'e-in-3' }, AHMED_SESSION, deps),
                     { status: 404, body: { error: 'not_found' } });
});

test('مسودات: حفظ/قراءة/حذف/قائمة تمرّر المفتاح والجلسة؛ والمفقود ← 404', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_save_draft: (a) => ({ data: { ok: true, draft: { draft_key: a.p_draft_key, to_email: a.p_to_email, subject: a.p_subject, body: a.p_body } }, error: null }),
        employee_mailbox_get_draft: (a) => ({ data: a.p_draft_key === 'new' ? { ok: true, draft: { draft_key: 'new', to_email: 'c@x.test', subject: 's', body: 'b' } } : { ok: false, error: 'not_found' }, error: null }),
        employee_mailbox_delete_draft: () => ({ data: { ok: true, deleted: true }, error: null }),
        employee_mailbox_list_drafts: () => ({ data: { ok: true, drafts: [{ draft_key: 'new', to_email: 'c@x.test', subject: 's', body: 'b', updated_at: '2026-12-06T10:00:00Z' }] }, error: null }),
    }));
    const saved = await handleMailboxApi({ action: 'save_draft', draft_key: 'new', to_email: 'c@x.test', subject: 's', body: 'b' }, AHMED_SESSION, deps);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.draft.draft_key, 'new');
    assert.equal(calls.rpc[0].args.p_token_hash, 'hash(session-ahmed)');
    const got = await handleMailboxApi({ action: 'get_draft', draft_key: 'new' }, AHMED_SESSION, deps);
    assert.equal(got.body.draft.to_email, 'c@x.test');
    assert.deepEqual(await handleMailboxApi({ action: 'get_draft', draft_key: 'reply:e-in-1' }, AHMED_SESSION, deps),
                     { status: 404, body: { error: 'not_found' } });
    const list = await handleMailboxApi({ action: 'list_drafts' }, AHMED_SESSION, deps);
    assert.equal(list.body.drafts.length, 1);
    assert.deepEqual(await handleMailboxApi({ action: 'delete_draft', draft_key: 'new' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, deleted: true } });
    assert.deepEqual(await handleMailboxApi({ action: 'save_draft', draft_key: 'junk', to_email: 'c@x.test', subject: 's', body: 'b' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_draft_key' } });
    assert.deepEqual(await handleMailboxApi({ action: 'save_draft', draft_key: 'new', to_email: 'not-an-email', subject: 's', body: 'b' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_to_email' } });
});

/* ── التوسعات 2–4: إجراءات mailbox-api الجديدة ────────────────────────── */

test('لوحة: إحصاءات اليوم + متوسط الرد + المتابعة تعود من اللوحة', async () => {
    const counts = { ok: true, unread: 1, inbox_total: 2, sent_total: 1,
        spam_total: 0, spam_unread: 0, starred_total: 1, starred_unread: 1,
        low_priority_total: 0, low_priority_unread: 0, archive_total: 0, archive_unread: 0,
        snoozed_total: 1, snoozed_unread: 0, trash_total: 0, trash_unread: 0,
        needs_reply_total: 1, needs_reply_unread: 1, received_today: 3, replied_today: 2,
        avg_reply_minutes: 60, categories: [] };
    const { deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_counts: () => ({ data: counts, error: null }),
        employee_mailbox_get_follow_ups: () => ({ data: { ok: true, follow_ups: [{ thread_key: 't1', other_party: 'client@x.test', days_waiting: 5 }] }, error: null }),
    }));
    const r = await handleMailboxApi({ action: 'dashboard' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.equal(r.body.received_today, 3);
    assert.equal(r.body.replied_today, 2);
    assert.equal(r.body.avg_reply_minutes, 60);
    assert.equal(r.body.snoozed_total, 1);
    assert.equal(r.body.needs_reply_unread, 1);
    assert.equal(r.body.follow_ups.length, 1);
    assert.equal(r.body.follow_ups[0].other_party, 'client@x.test');
});

test('قوالب: CRUD يمرّر الجلسة والعنوان والجسم؛ وعنوان فارغ ← 400', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_list_templates: () => ({ data: { ok: true, templates: [{ id: 't-1', title: 'شكر', body: 'شكرًا' }] }, error: null }),
        employee_mailbox_create_template: (a) => ({ data: { ok: true, template: { id: 't-2', title: a.p_title, body: a.p_body } }, error: null }),
        employee_mailbox_update_template: (a) => ({ data: { ok: true, template: { id: a.p_template_id, title: a.p_title, body: a.p_body } }, error: null }),
        employee_mailbox_delete_template: () => ({ data: { ok: true, deleted: true }, error: null }),
    }));
    const list = await handleMailboxApi({ action: 'list_templates' }, AHMED_SESSION, deps);
    assert.equal(list.body.templates[0].title, 'شكر');
    const created = await handleMailboxApi({ action: 'create_template', title: 'ترحيب', body: 'أهلًا {{name}}' }, AHMED_SESSION, deps);
    assert.equal(created.body.template.title, 'ترحيب');
    assert.equal(calls.rpc[1].args.p_token_hash, 'hash(session-ahmed)');
    assert.deepEqual(await handleMailboxApi({ action: 'create_template', title: '   ', body: 'x' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_title' } });
    const updated = await handleMailboxApi({ action: 'update_template', template_id: 't-1', title: 'شكر 2', body: 'شكرًا لك' }, AHMED_SESSION, deps);
    assert.equal(updated.body.template.title, 'شكر 2');
    assert.deepEqual(await handleMailboxApi({ action: 'delete_template', template_id: 't-1' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, deleted: true } });
});

test('إعدادات: قراءة وحفظ مع تحقق السمة واللغة وحجم الخط ووقت DND', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_get_settings: () => ({ data: { ok: true, settings: { signature: null, follow_up_days: 3, theme: 'light', language: 'ar', font_size: 'medium' } }, error: null }),
        employee_mailbox_set_settings: (a) => ({ data: { ok: true, settings: a }, error: null }),
    }));
    const got = await handleMailboxApi({ action: 'get_settings' }, AHMED_SESSION, deps);
    assert.equal(got.body.settings.follow_up_days, 3);
    const saved = await handleMailboxApi({ action: 'set_settings', signature: 'تحياتي', theme: 'dark', language: 'en', font_size: 'large', follow_up_days: 5, dnd_enabled: true, dnd_start: '22:00', dnd_end: '08:00' }, AHMED_SESSION, deps);
    assert.equal(saved.status, 200);
    const args = calls.rpc[1].args;
    assert.equal(args.p_signature, 'تحياتي');
    assert.equal(args.p_theme, 'dark');
    assert.equal(args.p_dnd_start, '22:00');
    for (const bad of [{ theme: 'pink' }, { language: 'fr' }, { font_size: 'huge' }, { dnd_start: '25:00' }]) {
        assert.deepEqual(await handleMailboxApi({ action: 'set_settings', ...bad }, AHMED_SESSION, deps),
                         { status: 400, body: { error: 'invalid_settings' } }, JSON.stringify(bad));
    }
});

test('جدولة: إنشاء بقائمة CC/BCC + إلغاء؛ ومستلم سيئ أو موعد غائب ← 400', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_schedule_send: (a) => ({ data: { ok: true, scheduled: { id: 's-1', to_email: a.p_to_email, status: 'pending' } }, error: null }),
        employee_mailbox_list_scheduled: () => ({ data: { ok: true, scheduled: [] }, error: null }),
        employee_mailbox_cancel_scheduled: () => ({ data: { ok: true, status: 'cancelled' }, error: null }),
    }));
    const r = await handleMailboxApi({ action: 'schedule_send', to: 'c@x.test', cc: 'a@x.test, b@x.test', subject: 'لاحقًا', text: 'نص', send_at: '2026-12-08T10:00:00Z' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.deepEqual(calls.rpc[0].args.p_cc, ['a@x.test', 'b@x.test']);
    assert.equal(calls.rpc[0].args.p_send_at, '2026-12-08T10:00:00Z');
    assert.deepEqual(await handleMailboxApi({ action: 'schedule_send', to: 'bad', subject: 's', text: 'b', send_at: '2026-12-08T10:00:00Z' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_recipient' } });
    assert.deepEqual(await handleMailboxApi({ action: 'schedule_send', to: 'c@x.test', subject: 's', text: 'b' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_send_at' } });
    assert.deepEqual(await handleMailboxApi({ action: 'cancel_scheduled', scheduled_id: 's-1' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, status: 'cancelled' } });
});

test('اقتراح مستلمين: البادئة تُمرَّر؛ وتحويل لتذكرة يمرّر الرسالة', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_suggest_recipients: (a) => ({ data: { ok: true, suggestions: [{ email: 'client@x.test', count: 3 }] }, error: null }),
        employee_mailbox_convert_to_ticket: () => ({ data: { ok: true, ticket_id: 'tk-1', already: false }, error: null }),
    }));
    const s = await handleMailboxApi({ action: 'suggest_recipients', prefix: 'cl' }, AHMED_SESSION, deps);
    assert.equal(s.body.suggestions[0].email, 'client@x.test');
    assert.equal(calls.rpc[0].args.p_prefix, 'cl');
    const t = await handleMailboxApi({ action: 'convert_to_ticket', id: 'e-in-1' }, AHMED_SESSION, deps);
    assert.deepEqual(t, { status: 200, body: { success: true, ticket_id: 'tk-1', already: false } });
    assert.deepEqual(await handleMailboxApi({ action: 'convert_to_ticket' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'id_required' } });
});

test('إرسال: cc/bcc تُمرَّران إلى Resend، والتوقيع يُلحَق، والمرفق يُسجَّل ميتاداتا؛ ومرفق ضخم ← 400', async () => {
    const { sends, tables, calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_get_settings: () => ({ data: { ok: true, settings: { signature: 'مع التحية، أحمد' } }, error: null }),
        employee_mailbox_clear_needs_reply: () => ({ data: { ok: true, cleared: 1 }, error: null }),
    }));
    const content = Buffer.from('hello').toString('base64');
    const r = await handleMailboxApi({ action: 'send', to: 'c@x.test', cc: 'cc@x.test', bcc: 'bcc@x.test',
        subject: 'رد', text: 'مرحبًا', attachments: [{ filename: 'a.txt', content }] }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.deepEqual(sends[0].cc, ['cc@x.test']);
    assert.deepEqual(sends[0].bcc, ['bcc@x.test']);
    assert.ok(sends[0].text.endsWith('\n\nمع التحية، أحمد'), 'التوقيع في نهاية النص');
    assert.deepEqual(sends[0].attachments[0].filename, 'a.txt');
    assert.equal(tables.mailbox_emails.at(-1).attachments[0].filename, 'a.txt');
    assert.ok(calls.rpc.some((c) => c.name === 'employee_mailbox_clear_needs_reply'), 'مسح يحتاج رد بعد الإرسال');
    assert.deepEqual(await handleMailboxApi({ action: 'send', to: 'c@x.test', cc: 'bad', subject: 's', text: 'b' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_cc' } });
    const big = 'A'.repeat(8 * 1024 * 1024);
    assert.deepEqual(await handleMailboxApi({ action: 'send', to: 'c@x.test', subject: 's', text: 'b', attachments: [{ filename: 'big.bin', content: big }] }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_attachment' } });
});

test('تحويل لزميل: مستلم غير صندوق نشط ولا الإدارة ← 400؛ وصندوق نشط ← إرسال باقتباس', async () => {
    const rpc = upgradeRpc({
        employee_mailbox_list_mailbox_addresses: () => ({ data: { ok: true, addresses: [{ email: 'mohamed@mad3oom.com', display_name: 'محمد' }] }, error: null }),
        employee_mailbox_get_settings: () => ({ data: { ok: true, settings: { signature: null } }, error: null }),
        employee_mailbox_clear_needs_reply: () => ({ data: { ok: true, cleared: 0 }, error: null }),
    });
    const { sends, deps } = apiDeps(seedMailbox(), rpc);
    assert.deepEqual(await handleMailboxApi({ action: 'forward', id: 'e-in-1', to: 'stranger@x.test', note: 'تابع' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_forward_recipient' } });
    const r = await handleMailboxApi({ action: 'forward', id: 'e-in-1', to: 'mohamed@mad3oom.com', note: 'تابع أنت' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.equal(sends[0].to, 'mohamed@mad3oom.com');
    assert.ok(sends[0].subject.startsWith('تحويل: '));
    assert.ok(sends[0].text.includes('تابع أنت'));
    assert.ok(sends[0].text.includes('مشكلة'), 'الأصل مقتبس');
    const admin = await handleMailboxApi({ action: 'forward', id: 'e-in-1', to: 'support@mad3oom.com', note: '' }, AHMED_SESSION, deps);
    assert.equal(admin.status, 200, 'الإدارة مستلم دائم');
    assert.deepEqual(await handleMailboxApi({ action: 'forward', id: 'e-in-3', to: 'mohamed@mad3oom.com' }, AHMED_SESSION, deps),
                     { status: 404, body: { error: 'not_found' } }, 'تحويل رسالة الآخر مرفوض');
});

test('حظر ومميزون وتصيّد: إضافة بتحقق البريد وقائمة وإزالة؛ وبلاغ مكرر يعيد already', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_list_blocklist: () => ({ data: { ok: true, blocklist: [{ id: 'b-1', sender: 'spam@x.test' }] }, error: null }),
        employee_mailbox_add_blocklist: (a) => ({ data: { ok: true, blocklist: { id: 'b-2', sender: a.p_sender } }, error: null }),
        employee_mailbox_remove_blocklist: () => ({ data: { ok: true, deleted: true }, error: null }),
        employee_mailbox_list_vip_senders: () => ({ data: { ok: true, vip_senders: [] }, error: null }),
        employee_mailbox_add_vip_sender: (a) => ({ data: { ok: true, vip_sender: { id: 'v-1', sender: a.p_sender } }, error: null }),
        employee_mailbox_remove_vip_sender: () => ({ data: { ok: true, deleted: true }, error: null }),
        employee_mailbox_report_phishing: () => ({ data: { ok: true, reported: true, already: true }, error: null }),
    }));
    const added = await handleMailboxApi({ action: 'add_blocklist', sender: 'SPAM@X.TEST' }, AHMED_SESSION, deps);
    assert.equal(added.body.blocklist.sender, 'spam@x.test', 'المرسل يُصغَّر');
    assert.deepEqual(await handleMailboxApi({ action: 'add_blocklist', sender: 'bad' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_sender' } });
    const listed = await handleMailboxApi({ action: 'list_blocklist' }, AHMED_SESSION, deps);
    assert.equal(listed.body.blocklist[0].sender, 'spam@x.test');
    assert.deepEqual(await handleMailboxApi({ action: 'remove_blocklist', blocklist_id: 'b-1' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, deleted: true } });
    const vip = await handleMailboxApi({ action: 'add_vip_sender', sender: 'boss@x.test' }, AHMED_SESSION, deps);
    assert.equal(vip.body.vip_sender.sender, 'boss@x.test');
    const ph = await handleMailboxApi({ action: 'report_phishing', id: 'e-in-1' }, AHMED_SESSION, deps);
    assert.equal(ph.body.already, true);
    assert.ok(calls.rpc.every((c) => c.args.p_token_hash === 'hash(session-ahmed)'), 'كلها بهاش الجلسة');
});

test('TOTP في API: إعداد يعيد otpauth دون السر خامًا؛ وتأكيد برمز صحيح/خاطئ', async () => {
    const SECRET = 'JBSWY3DPEHPK3PXP';
    const { deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_totp_setup: () => ({ data: { ok: true, enabled: false }, error: null }),
        employee_mailbox_totp_secret: () => ({ data: { ok: true, secret: SECRET, enabled: false }, error: null }),
        employee_mailbox_totp_enable: () => ({ data: { ok: true, enabled: true }, error: null }),
        employee_mailbox_totp_disable: () => ({ data: { ok: true, enabled: false }, error: null }),
    }));
    const setup = await handleMailboxApi({ action: 'totp_setup' }, AHMED_SESSION, deps);
    assert.equal(setup.status, 200);
    assert.ok(setup.body.otpauth_url.startsWith('otpauth://totp/Mad3oom:'), 'رابط otpauth باسم الصندوق');
    assert.equal(setup.body.secret, undefined, 'السر لا يُعاد خامًا');
    const validCode = await generateTOTP(base32Decode(SECRET), Math.floor(Date.now() / 1000 / 30));
    const confirmed = await handleMailboxApi({ action: 'totp_confirm', code: validCode }, AHMED_SESSION, deps);
    assert.deepEqual(confirmed, { status: 200, body: { success: true, enabled: true } });
    const wrongCode = String((Number(validCode) + 1) % 1000000).padStart(6, '0');
    assert.deepEqual(await handleMailboxApi({ action: 'totp_confirm', code: wrongCode }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_code' } });
    assert.deepEqual(await handleMailboxApi({ action: 'totp_disable' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, enabled: false } });
});

test('جلسات وبحث محفوظ: قائمة وإلغاء بالمعرّف وإلغاء الكل؛ وإنشاء بحث وحذفه', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_list_sessions: () => ({ data: { ok: true, sessions: [{ id: 's-1', is_current: true }] }, error: null }),
        employee_mailbox_revoke_session_by_id: () => ({ data: { ok: true, deleted: true }, error: null }),
        employee_mailbox_revoke_all_sessions: () => ({ data: { ok: true, revoked: 2 }, error: null }),
        employee_mailbox_list_saved_searches: () => ({ data: { ok: true, saved_searches: [{ id: 'ss-1', name: 'فواتير', query: { q: 'فاتورة' } }] }, error: null }),
        employee_mailbox_create_saved_search: (a) => ({ data: { ok: true, saved_search: { id: 'ss-2', name: a.p_name, query: a.p_query } }, error: null }),
        employee_mailbox_delete_saved_search: () => ({ data: { ok: true, deleted: true }, error: null }),
    }));
    const list = await handleMailboxApi({ action: 'list_sessions' }, AHMED_SESSION, deps);
    assert.equal(list.body.sessions[0].is_current, true);
    assert.deepEqual(await handleMailboxApi({ action: 'revoke_session', session_id: 's-1' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, deleted: true } });
    assert.equal(calls.rpc[1].args.p_session_id, 's-1');
    assert.deepEqual(await handleMailboxApi({ action: 'revoke_all_sessions' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, revoked: 2 } });
    const created = await handleMailboxApi({ action: 'create_saved_search', name: 'فواتير', query: { q: 'فاتورة', folder: 'inbox' } }, AHMED_SESSION, deps);
    assert.equal(created.body.saved_search.name, 'فواتير');
    assert.deepEqual(await handleMailboxApi({ action: 'create_saved_search', name: 'x' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_query' } });
    assert.deepEqual(await handleMailboxApi({ action: 'delete_saved_search', saved_search_id: 'ss-1' }, AHMED_SESSION, deps),
                     { status: 200, body: { success: true, deleted: true } });
});

test('تصدير: رسائل الجلسة وحدها بحد 1000؛ وقائمة تمرّر فلتر يحتاج رد', async () => {
    const { deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_list_emails: (a) => ({ data: { ok: true, threads: [], total: 0, limit: a.p_limit, offset: 0 }, error: null }),
    }));
    const exp = await handleMailboxApi({ action: 'export_mailbox' }, AHMED_SESSION, deps);
    assert.equal(exp.status, 200);
    assert.equal(exp.body.count, 3);
    assert.equal(exp.body.capped, false);
    assert.deepEqual(exp.body.messages.map((m) => m.id).sort(), ['e-in-1', 'e-in-2', 'e-out-1']);
    assert.ok(!exp.body.messages.some((m) => m.id === 'e-in-3' || m.id === 'e-out-2'), 'بلا رسائل محمد');
    const listed = await handleMailboxApi({ action: 'list', folder: 'needs_reply', needs_reply_only: true }, AHMED_SESSION, deps);
    assert.equal(listed.status, 200);
});

test('تسمية جماعية: أفعال جديدة (سلة/تثبيت/غفوة) تُمرَّر؛ وفعل مجهول ← 400', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_bulk_label: (a) => ({ data: { ok: true, affected: a.p_message_ids.length }, error: null }),
    }));
    for (const bulkAction of ['trash', 'restore', 'delete_forever', 'pin', 'unpin', 'snooze', 'unsnooze', 'mark_needs_reply', 'clear_needs_reply']) {
        const r = await handleMailboxApi({ action: 'bulk_label', message_ids: ['e-in-1'], bulk_action: bulkAction, snoozed_until: '2026-12-07T10:00:00Z' }, AHMED_SESSION, deps);
        assert.equal(r.status, 200, bulkAction);
    }
    assert.equal(calls.rpc[0].args.p_action, 'trash');
    assert.equal(calls.rpc[5].args.p_snoozed_until, '2026-12-07T10:00:00Z');
    assert.deepEqual(await handleMailboxApi({ action: 'bulk_label', message_ids: ['e-in-1'], bulk_action: 'explode' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_action' } });
});

test('قاعدة متقدمة: شروط وأفعال JSON تُمرَّران؛ وبسيطة بلا نوع ← 400', async () => {
    const { calls, deps } = apiDeps(seedMailbox(), upgradeRpc({
        employee_mailbox_create_rule: (a) => ({ data: { ok: true, rule: { id: 'r-9', conditions: a.p_conditions, actions: a.p_actions }, backfilled: 0 }, error: null }),
    }));
    const conditions = [{ field: 'subject', op: 'contains', value: 'فاتورة' }, { field: 'has_attachment', op: 'equals', value: 'true' }];
    const actions = { category_id: 'c-1', mark_important: true };
    const r = await handleMailboxApi({ action: 'create_rule', conditions, actions }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.deepEqual(calls.rpc[0].args.p_conditions, conditions);
    assert.deepEqual(calls.rpc[0].args.p_actions, actions);
    assert.equal(calls.rpc[0].args.p_match_type, null, 'متقدمة بلا match_type');
    assert.deepEqual(await handleMailboxApi({ action: 'create_rule', conditions: [], actions: {} }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_rule' } });
    assert.deepEqual(await handleMailboxApi({ action: 'create_rule', match_type: 'sender', match_value: 'bad' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_match_value' } });
});

test('TOTP: متجهات RFC 6238 (SHA1) — أزمنة 59 و1111111109 و1234567890 و2000000000', async () => {
    // متجهات RFC 6238 بسر '12345678901234567890'؛ المنصة 6 أرقام (كما في
    // verify-2fa) فالمتوقع هو الأرقام الستة الأخيرة من متجهات الـ8 أرقام.
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32 لـ '12345678901234567890'
    const { verifyTotp } = await import('../supabase/functions/_shared/mailbox-totp.js');
    assert.equal(await verifyTotp(secret, '287082', 59 * 1000), true); // 94287082
    assert.equal(await verifyTotp(secret, '081804', 1111111109 * 1000), true); // 07081804
    assert.equal(await verifyTotp(secret, '005924', 1234567890 * 1000), true); // 89005924
    assert.equal(await verifyTotp(secret, '279037', 2000000000 * 1000), true); // 69279037
    assert.equal(await verifyTotp(secret, '287082', 1111111109 * 1000), false, 'رمز زمن آخر مرفوض');
    assert.equal(await verifyTotp(secret, '12345', 59 * 1000), false, 'ليس 6 أرقام');
});

/* ── الموزّع mailbox-scheduled-dispatch ──────────────────────────────────── */

test('موزّع: المستحق وحده يُرسَل ويُسجَّل ويُعلَّم sent؛ والفاشل failed؛ وOOO مع إزالة التكرار 7 أيام؛ والتطهير', async () => {
    const seed = {
        employee_mailbox_scheduled: [
            { id: 'sch-due', mailbox_id: 'mb-ahmed', to_email: 'c@x.test', cc: [], bcc: [], subject: 'مجدول', body_html: null, body_text: 'نص', send_at: '2026-12-06T10:00:00Z', status: 'pending' },
            { id: 'sch-future', mailbox_id: 'mb-ahmed', to_email: 'c@x.test', cc: [], bcc: [], subject: 'لاحقًا', body_html: null, body_text: 'نص', send_at: '2099-01-01T00:00:00Z', status: 'pending' },
            { id: 'sch-cancelled', mailbox_id: 'mb-ahmed', to_email: 'c@x.test', cc: [], bcc: [], subject: 'ملغاة', body_html: null, body_text: 'نص', send_at: '2026-12-06T10:00:00Z', status: 'cancelled' },
            { id: 'sch-fail', mailbox_id: 'mb-ahmed', to_email: 'bad@x.test', cc: [], bcc: [], subject: 'يفشل', body_html: null, body_text: 'نص', send_at: '2026-12-06T09:00:00Z', status: 'pending' },
        ],
        employee_mailboxes: [
            { id: 'mb-ahmed', email: AHMED, display_name: 'أحمد' },
        ],
        employee_mailbox_settings: [
            { mailbox_id: 'mb-ahmed', signature: 'توقيعي', ooo_enabled: true, ooo_message: 'خارج المكتب', ooo_start: '2026-12-01T00:00:00Z', ooo_end: '2099-01-01T00:00:00Z' },
        ],
        employee_mailbox_labels: [
            { mailbox_id: 'mb-ahmed', message_id: 'e-in-1', ooo_pending: true },
            { mailbox_id: 'mb-ahmed', message_id: 'e-in-2', ooo_pending: true },
        ],
        employee_mailbox_ooo_sent: [
            { id: 'ooo-1', mailbox_id: 'mb-ahmed', sender: 'client@y.test', sent_at: new Date(Date.now() - 24 * 3600 * 1000).toISOString() },
        ],
        mailbox_emails: [
            { id: 'e-in-1', direction: 'inbound', from_email: 'client@x.test', to_email: AHMED, subject: 'سؤال', status: 'received', is_read: false },
            { id: 'e-in-2', direction: 'inbound', from_email: 'client@y.test', to_email: AHMED, subject: 'سؤال 2', status: 'received', is_read: false },
        ],
    };
    const rpcImpl = (name) => name === 'employee_mailbox_purge_trash'
        ? { data: { ok: true, purged: 2 }, error: null } : { data: null, error: null };
    const { db, calls, tables } = fakeDb(seed, rpcImpl);
    const sends = [];
    const deps = { db, send: async (m) => {
        sends.push(m);
        if (m.to === 'bad@x.test') return { ok: false, code: 'rejected', status: 400 };
        return { ok: true, id: `resend-${m.to}`, status: 200 };
    } };
    const r = await handleScheduledDispatch(deps);
    assert.equal(r.status, 200);
    assert.equal(r.body.dispatched.sent, 1, 'المستحق وحده');
    assert.equal(r.body.dispatched.failed, 1, 'الفاشل يُعلَّم failed');
    assert.equal(r.body.ooo.sent, 1, 'OOO لمرسل جديد وحده');
    assert.equal(r.body.ooo.skipped, 1, 'مرسل رُدَّ عليه خلال 7 أيام يُتخطَّى');
    assert.equal(r.body.purged, 2);
    const dueRow = tables.employee_mailbox_scheduled.find((x) => x.id === 'sch-due');
    assert.equal(dueRow.status, 'sent');
    assert.ok(dueRow.sent_at);
    assert.equal(tables.employee_mailbox_scheduled.find((x) => x.id === 'sch-future').status, 'pending', 'المستقبل لا يُلمَس');
    assert.equal(tables.employee_mailbox_scheduled.find((x) => x.id === 'sch-cancelled').status, 'cancelled');
    assert.equal(tables.employee_mailbox_scheduled.find((x) => x.id === 'sch-fail').status, 'failed');
    const sentMail = tables.mailbox_emails.filter((m) => m.direction === 'outbound' && m.status === 'sent');
    assert.equal(sentMail.length, 2, 'صادر المجدول + صادر OOO');
    assert.ok(sentMail.some((m) => m.text_body.endsWith('\n\nتوقيعي')), 'توقيع المجدول يُلحَق');
    assert.ok(sends.some((m) => m.idempotencyKey === 'scheduled-sch-due'), 'مفتاح عدم تكرار ثابت');
    assert.ok(tables.employee_mailbox_ooo_sent.some((o) => o.sender === 'client@x.test'), 'إزالة التكرار سُجّلت');
    assert.ok(tables.employee_mailbox_labels.every((l) => l.ooo_pending === false), 'العلم يُمسَح بعد المعالجة');
    assert.ok(calls.rpc.some((c) => c.name === 'employee_mailbox_purge_trash'), 'التطهير يُنادَى');
});

/* ── عقد الملفات: الترحيل والربط والتوثيق ────────────────────────────────── */

test('الترحيل: الجداول الخمس والدوال الست والمنح والتشديدات في نص الملف', () => {
    const sql = read('migrations/20261206150000_employee_mailbox.sql');
    for (const t of ['employee_mailboxes', 'employee_mailbox_credentials', 'employee_mailbox_invites',
                     'employee_mailbox_sessions', 'employee_mailbox_login_attempts']) {
        assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS public.${t}`), t);
        assert.ok(sql.includes(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`), `${t}: RLS`);
    }
    assert.doesNotMatch(sql, /CREATE POLICY/, 'بلا سياسات — service_role / DEFINER فقط');
    for (const fn of ['employee_mailbox_login', 'employee_mailbox_accept_invite', 'employee_mailbox_invite_info',
                      'employee_mailbox_validate_session', 'employee_mailbox_change_password',
                      'employee_mailbox_revoke_session']) {
        assert.ok(sql.includes(`FUNCTION public.${fn}(`), fn);
        assert.ok(sql.includes('SECURITY DEFINER'), fn);
        assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${fn}`), `${fn}: REVOKE`);
    }
    assert.ok(sql.includes('GRANT EXECUTE ON FUNCTION public.employee_mailbox_login'), 'منح service_role');
    assert.ok(sql.includes('TO service_role'), 'service_role');
    assert.ok(sql.includes("extensions.crypt("), 'crypt مؤهَّل بمخطط extensions (حي pgcrypto هناك)');
    assert.ok(sql.includes("extensions.gen_salt('bf')"), 'gen_salt bf');
    assert.ok(sql.includes('octet_length(p_password) BETWEEN 8 AND 72'), 'حد البايت في RPC');
    assert.ok(sql.includes("CHECK (status IN ('invited', 'active', 'disabled'))"), 'قيد الحالة');
    assert.ok(sql.includes("CHECK (kind IN ('initial', 'reset'))"), 'قيد نوع الدعوة');
});

test('الترحيل (الترقية 20261207030000): 15 جدولًا + 52 RPC + محفز + بلا سياسات + REVOKE/GRANT', () => {
    const sql = read('migrations/20261207030000_employee_mailbox_upgrade.sql');
    for (const t of ['employee_mailbox_categories', 'employee_mailbox_rules',
                     'employee_mailbox_labels', 'employee_mailbox_drafts',
                     'employee_mailbox_templates', 'employee_mailbox_settings',
                     'employee_mailbox_scheduled', 'employee_mailbox_blocklist',
                     'employee_mailbox_vip_senders', 'employee_mailbox_ooo_sent',
                     'employee_mailbox_totp', 'employee_mailbox_totp_challenges',
                     'employee_mailbox_phishing_reports', 'employee_mailbox_saved_searches',
                     'employee_mailbox_read_receipts']) {
        assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS public.${t}`), t);
        assert.ok(sql.includes(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`), `${t}: RLS`);
    }
    assert.doesNotMatch(sql, /CREATE POLICY/, 'بلا سياسات — service_role / DEFINER فقط');
    assert.ok(sql.includes('UNIQUE (mailbox_id, name)'), 'تصنيف فريد لكل صندوق');
    assert.ok(sql.includes('UNIQUE (mailbox_id, match_type, match_value)'), 'قاعدة فريدة لكل صندوق');
    assert.ok(sql.includes('UNIQUE (mailbox_id, message_id)'), 'تسمية فريدة لكل رسالة');
    assert.ok(sql.includes('UNIQUE (mailbox_id, draft_key)'), 'مسودة فريدة لكل مفتاح');
    assert.ok(sql.includes('is_archived boolean NOT NULL DEFAULT false'), 'علم الأرشيف');
    assert.ok(sql.includes("CHECK (match_type IN ('sender', 'domain'))"), 'نوعا مطابقة القاعدة فقط');
    assert.ok(sql.includes("char_length(draft_key) BETWEEN 1 AND 200"), 'حد مفتاح المسودة');
    assert.ok(sql.includes('CREATE TRIGGER employee_mailbox_apply_sender_rules_tg'),
              'محفز تطبيق القواعد عند الوصول');
    assert.ok(sql.includes('AFTER INSERT ON public.mailbox_emails'), 'المحفز بعد الإدراج');
    assert.ok(sql.includes('NEW.direction'), 'المحفز وارد فقط');
    assert.ok(sql.includes('employee_mailbox_normalize_subject'), 'تطبيع الموضوع');
    assert.ok(sql.includes('employee_mailbox_thread_key'), 'مفتاح المحادثة');
    for (const fn of ['employee_mailbox_list_categories', 'employee_mailbox_create_category',
                      'employee_mailbox_rename_category', 'employee_mailbox_delete_category',
                      'employee_mailbox_list_rules', 'employee_mailbox_create_rule', 'employee_mailbox_delete_rule',
                      'employee_mailbox_set_label', 'employee_mailbox_bulk_label',
                      'employee_mailbox_list_emails', 'employee_mailbox_counts', 'employee_mailbox_get_thread',
                      'employee_mailbox_save_draft', 'employee_mailbox_get_draft',
                      'employee_mailbox_delete_draft', 'employee_mailbox_list_drafts',
                      'employee_mailbox_list_templates', 'employee_mailbox_create_template',
                      'employee_mailbox_update_template', 'employee_mailbox_delete_template',
                      'employee_mailbox_get_settings', 'employee_mailbox_set_settings',
                      'employee_mailbox_schedule_send', 'employee_mailbox_list_scheduled',
                      'employee_mailbox_cancel_scheduled', 'employee_mailbox_suggest_recipients',
                      'employee_mailbox_clear_needs_reply', 'employee_mailbox_list_mailbox_addresses',
                      'employee_mailbox_convert_to_ticket', 'employee_mailbox_get_follow_ups',
                      'employee_mailbox_purge_trash', 'employee_mailbox_list_blocklist',
                      'employee_mailbox_add_blocklist', 'employee_mailbox_remove_blocklist',
                      'employee_mailbox_list_vip_senders', 'employee_mailbox_add_vip_sender',
                      'employee_mailbox_remove_vip_sender', 'employee_mailbox_report_phishing',
                      'employee_mailbox_totp_setup', 'employee_mailbox_totp_secret',
                      'employee_mailbox_totp_enable', 'employee_mailbox_totp_disable',
                      'employee_mailbox_verify_password', 'employee_mailbox_totp_challenge_create',
                      'employee_mailbox_totp_challenge_verify', 'employee_mailbox_issue_session',
                      'employee_mailbox_list_sessions', 'employee_mailbox_revoke_session_by_id',
                      'employee_mailbox_revoke_all_sessions', 'employee_mailbox_list_saved_searches',
                      'employee_mailbox_create_saved_search', 'employee_mailbox_delete_saved_search']) {
        assert.ok(sql.includes(`FUNCTION public.${fn}(`), `${fn}: موجود`);
        assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${fn}`), `${fn}: REVOKE`);
    }
    // المساعدون الداخليون: REVOKE بلا منح — لا يُستدعَون مباشرةً من PostgREST
    for (const fn of ['employee_mailbox_session_mailbox', 'employee_mailbox_sender_address',
                      'employee_mailbox_normalize_subject', 'employee_mailbox_thread_key',
                      'employee_mailbox_rule_condition_matches', 'employee_mailbox_rule_conditions_match',
                      'employee_mailbox_upsert_label', 'employee_mailbox_apply_sender_rules']) {
        assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${fn}`), `${fn}: REVOKE داخلي`);
    }
    assert.ok(sql.includes("GRANT EXECUTE ON FUNCTION public.employee_mailbox_save_draft"), 'منح مسودة');
    assert.ok(sql.includes('TO service_role'), 'service_role');
    assert.ok(sql.includes('has_new_reply'), 'علم الرد الجديد');
    for (const col of ['snoozed_until', 'needs_reply', 'is_trashed', 'trashed_at', 'internal_note',
                       'ticket_id', 'is_pinned', 'is_phishing_reported', 'ooo_pending',
                       'follow_up_days', "theme text NOT NULL DEFAULT 'light'",
                       "language text NOT NULL DEFAULT 'ar'", 'ooo_enabled', 'notify_new_mail',
                       'dnd_enabled', 'confirm_before_send', 'font_size']) {
        assert.ok(sql.includes(col), `عمود/حقل جديد: ${col}`);
    }
    assert.ok(sql.includes("conditions jsonb NOT NULL DEFAULT '[]'"), 'شروط القاعدة المتقدمة');
    assert.ok(sql.includes("actions jsonb NOT NULL DEFAULT '{}'"), 'أفعال القاعدة المتقدمة');
    assert.ok(sql.includes('employee_mailbox_purge_trash'), 'تطهير السلة');
    assert.ok(sql.includes('employee_mailbox_issue_session'), 'إصدار جلسة بعد TOTP');
    assert.ok(sql.includes('avg_reply_minutes'), 'متوسط زمن الرد');
    assert.ok(sql.includes('received_today'), 'استلام اليوم');
    assert.ok(sql.includes('backfilled'), 'تعبئة القاعدة رجعيًا');
    assert.ok(sql.includes("ON CONFLICT (mailbox_id, message_id)"), 'تسمية idempotent');
});

test('الربط: index.ts رفيعة تستدعي المعالج، وكل README يوثّق verify_jwt=false', () => {
    for (const fn of ['mailbox-admin', 'mailbox-invite-accept', 'mailbox-login', 'mailbox-api',
                     'mailbox-scheduled-dispatch']) {
        const idx = read(`supabase/functions/${fn}/index.ts`);
        assert.match(idx, /from "\.\/handler\.js"/, fn);
        assert.match(idx, /no-verify-jwt/, `${fn}: توثيق النشر`);
        assert.match(idx, /Access-Control-Allow-Origin": "\*"/, `${fn}: CORS`);
        const readme = read(`supabase/functions/${fn}/README.md`);
        assert.match(readme, /verify_jwt=false/, `${fn}: README`);
    }
    // mailbox-open-webhook: ملف واحد (بلا handler.js) — Svix لا JWT.
    const openIdx = read('supabase/functions/mailbox-open-webhook/index.ts');
    assert.match(openIdx, /no-verify-jwt/, 'open-webhook: توثيق النشر');
    assert.match(openIdx, /verifySvixSignature/, 'open-webhook: تحقق Svix');
    assert.match(openIdx, /email\.opened/, 'open-webhook: حدث الفتح');
    assert.match(read('supabase/functions/mailbox-open-webhook/README.md'), /verify_jwt=false/, 'open-webhook: README');
    const dispatch = read('supabase/functions/mailbox-scheduled-dispatch/index.ts');
    assert.match(dispatch, /SUPABASE_SERVICE_ROLE_KEY/, 'الموزّع: مفتاح الخدمة');
    assert.match(dispatch, /invalid_service_key/, 'الموزّع: رفض بلا مفتاح خدمة');
    const admin = read('supabase/functions/mailbox-admin/index.ts');
    assert.match(admin, /authorizeMailboxAdmin\(authHeader/);
    assert.match(admin, /predicate: "is_platform_staff"/);
    assert.match(admin, /callerHas\(predicate, header/);
    const api = read('supabase/functions/mailbox-api/index.ts');
    assert.match(api, /authenticateMailboxSession\(/);
    assert.doesNotMatch(read('supabase/functions/mailbox-api/handler.js'), /senderFor/, 'الإرسال لا يمر بـ senderFor (المقيد بالصناديق الأربعة)');
    assert.match(read('supabase/functions/mailbox-api/handler.js'), /api\.resend\.com\/emails\/receiving/, 'نقطة نهاية المرفقات نفس get-attachment-url');
});
