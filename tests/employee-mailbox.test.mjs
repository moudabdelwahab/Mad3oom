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
    const mk = (result) => fakeDb({}, () => ({ data: result, error: null }));
    const okDb = mk({ ok: true, mailbox_id: 'mb-1', email: AHMED, display_name: 'أحمد' });
    const r = await handleMailboxLogin({ email: '  Ahmed@Mad3oom.com ', password: 'Secret123' },
                                       { db: okDb.db, crypto: fakeCrypto(), clientIp: '1.2.3.4', now: NOW });
    assert.deepEqual(r, { status: 200, body: { success: true, session_token: 'raw-token-1', email: AHMED, display_name: 'أحمد' } });
    assert.equal(okDb.calls.rpc[0].name, 'employee_mailbox_login');
    assert.equal(okDb.calls.rpc[0].args.p_email, AHMED, 'البريد يُصفَّى ويُصغَّر قبل القاعدة');
    assert.equal(okDb.calls.rpc[0].args.p_ip_hash, 'hash(1.2.3.4)');
    assert.equal(okDb.calls.rpc[0].args.p_token_hash, 'hash(raw-token-1)');

    const wrong = mk({ ok: false });
    const w = await handleMailboxLogin({ email: AHMED, password: 'WrongPass1' },
                                       { db: wrong.db, crypto: fakeCrypto(), clientIp: '9.9.9.9', now: NOW });
    const unknown = mk({ ok: false });
    const u = await handleMailboxLogin({ email: 'ghost@mad3oom.com', password: 'WrongPass1' },
                                       { db: unknown.db, crypto: fakeCrypto(), clientIp: '9.9.9.9', now: NOW });
    assert.deepEqual(w, { status: 401, body: { error: 'invalid_credentials' } });
    assert.deepEqual(u, w, 'مجهول = خاطئة حرفيًا');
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

test('لوحة: العدّادات والأحدث من بريد الجلسة وحده (استعلامات القاعدة تحمل الفلاتر)', async () => {
    const { calls, deps } = apiDeps(seedMailbox());
    const r = await handleMailboxApi({ action: 'dashboard' }, AHMED_SESSION, deps);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, unread: 1, inbox_total: 2, sent_total: 1,
        recent: [
            { id: 'e-in-1', direction: 'inbound', from_email: 'client@x.test', to_email: AHMED, subject: 'مشكلة', created_at: '2026-12-06T10:00:00Z', is_read: false },
            { id: 'e-in-2', direction: 'inbound', from_email: 'client@y.test', to_email: AHMED, subject: 'سؤال', created_at: '2026-12-06T09:00:00Z', is_read: true },
            { id: 'e-out-1', direction: 'outbound', from_email: AHMED, to_email: 'client@x.test', subject: 'رد', created_at: '2026-12-06T08:00:00Z', is_read: true }
        ] });
    const scoped = calls.queries.filter((q) => q.table === 'mailbox_emails');
    assert.ok(scoped.length >= 5);
    for (const q of scoped) {
        assert.ok(q.filters.some((x) => (x.col === 'to_email' && x.val === AHMED) ||
                                        (x.col === 'from_email' && x.val === AHMED)),
                  `استعلام بلا فلتر بريد الجلسة: ${JSON.stringify(q.filters)}`);
        assert.ok(!q.filters.some((x) => x.val === MOHAMED), 'فلتر يشير إلى بريد آخر');
    }
});

test('قائمة: الوارد to_email=أحمد والصادر from_email=أحمد فقط، وبلا أجسام، وhas_attachments من المصفوفة', async () => {
    const { calls, deps } = apiDeps(seedMailbox());
    const inbound = await handleMailboxApi({ action: 'list', direction: 'inbound' }, AHMED_SESSION, deps);
    assert.deepEqual(inbound.body.emails.map((e) => e.id), ['e-in-1', 'e-in-2']);
    assert.equal(inbound.body.emails[0].has_attachments, true);
    assert.equal(inbound.body.emails[1].has_attachments, false);
    assert.ok(!('html_body' in inbound.body.emails[0]) && !('text_body' in inbound.body.emails[0]));
    const outbound = await handleMailboxApi({ action: 'list', direction: 'outbound' }, AHMED_SESSION, deps);
    assert.deepEqual(outbound.body.emails.map((e) => e.id), ['e-out-1']);
    const q = calls.queries.filter((x) => x.table === 'mailbox_emails');
    assert.ok(q.some((x) => x.filters.some((f) => f.col === 'to_email' && f.val === AHMED)));
    assert.ok(q.some((x) => x.filters.some((f) => f.col === 'from_email' && f.val === AHMED)));
    assert.deepEqual(await handleMailboxApi({ action: 'list', direction: 'all' }, AHMED_SESSION, deps),
                     { status: 400, body: { error: 'invalid_direction' } });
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
    assert.equal(tables.mailbox_emails.find((e) => e.id === 'e-in-1').is_read, true);
    const mark = calls.updates.filter((u) => u.table === 'mailbox_emails');
    assert.equal(mark.length, 1);
    assert.deepEqual(mark[0].patch, { is_read: true });
    assert.ok(mark[0].filters.some((f) => f.col === 'id' && f.val === 'e-in-1'));
    assert.ok(mark[0].filters.some((f) => f.col === 'to_email' && f.val === AHMED), 'شرط الملكية في WHERE');
    assert.ok(mark[0].filters.some((f) => f.col === 'direction' && f.val === 'inbound'));
    // قراءة صادر مملوك: بلا تعليم
    const out = await handleMailboxApi({ action: 'read', id: 'e-out-1' }, AHMED_SESSION, deps);
    assert.equal(out.status, 200);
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
    const { deps, sends, tables } = apiDeps(seedMailbox());
    const dash = await handleMailboxApi({ action: 'dashboard' }, MOHAMED_SESSION, deps);
    assert.deepEqual([dash.body.unread, dash.body.inbox_total, dash.body.sent_total], [1, 1, 1]);
    assert.deepEqual(dash.body.recent.map((e) => e.id), ['e-in-3', 'e-out-2']);
    await handleMailboxApi({ action: 'send', to: 'c@x.test', subject: 's', text: 'b' }, MOHAMED_SESSION, deps);
    assert.equal(sends[0].from, 'محمد <mohamed@mad3oom.com>');
    assert.equal(tables.mailbox_emails.at(-1).from_email, MOHAMED);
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

test('الربط: index.ts رفيعة تستدعي المعالج، وكل README يوثّق verify_jwt=false', () => {
    for (const fn of ['mailbox-admin', 'mailbox-invite-accept', 'mailbox-login', 'mailbox-api']) {
        const idx = read(`supabase/functions/${fn}/index.ts`);
        assert.match(idx, /from "\.\/handler\.js"/, fn);
        assert.match(idx, /no-verify-jwt/, `${fn}: توثيق النشر`);
        assert.match(idx, /Access-Control-Allow-Origin": "\*"/, `${fn}: CORS`);
        const readme = read(`supabase/functions/${fn}/README.md`);
        assert.match(readme, /verify_jwt=false/, `${fn}: README`);
    }
    const admin = read('supabase/functions/mailbox-admin/index.ts');
    assert.match(admin, /authorizeMailboxAdmin\(authHeader/);
    assert.match(admin, /predicate: "is_platform_staff"/);
    assert.match(admin, /callerHas\(predicate, header/);
    const api = read('supabase/functions/mailbox-api/index.ts');
    assert.match(api, /authenticateMailboxSession\(/);
    assert.doesNotMatch(read('supabase/functions/mailbox-api/handler.js'), /senderFor/, 'الإرسال لا يمر بـ senderFor (المقيد بالصناديق الأربعة)');
    assert.match(read('supabase/functions/mailbox-api/handler.js'), /api\.resend\.com\/emails\/receiving/, 'نقطة نهاية المرفقات نفس get-attachment-url');
});
