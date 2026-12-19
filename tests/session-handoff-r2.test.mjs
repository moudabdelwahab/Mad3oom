/**
 * R-2 (إغلاق P0-1) — كود تفويض أحادي الاستخدام لتسليم جلسة login.html
 * إلى wa.mad3oom.com بدل access+refresh في URL hash.
 *
 * يُختبَر منطق supabase/functions/session-handoff/handler.js بقاعدة بديلة
 * تحاكي دلالات PostgREST اللازمة، خصوصًا ذرّية الاستهلاك: UPDATE مشروط
 * بـ used_at IS NULL و expires_at > now() يفحص ويحدّث في خطوة واحدة
 * (قفل صف Postgres + إعادة فحص الشرط) — طلبان متزامنان ينجح واحد فقط.
 * التشفير WebCrypto حقيقي (AES-GCM + HKDF). لا إنتاج ولا شبكة.
 *
 * ويُثبَّت عقد login.html نصيًا: العلم معطّل افتراضيًا (التدفق الحالي لا
 * ينكسر قبل النشر)، وفرع الكود لا يضع توكنات في الرابط ويسقط مغلقًا.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    handleSessionHandoff,
    parseHandoffDestination,
    isAllowedIssueOrigin,
    allowedCorsOrigin,
    HANDOFF_TTL_SECONDS,
} from '../supabase/functions/session-handoff/handler.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const NOW = new Date('2026-12-20T00:00:00Z');
const WA = 'https://wa.mad3oom.com';
const DEST = 'https://wa.mad3oom.com/index.html';
const LOGIN_ORIGIN = 'https://mad3oom.com';
const SECRET = 'test-service-role-secret-not-production';

function fakeJwt(userId, sid = 'session-1') {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b64({ alg: 'HS256' })}.${b64({ sub: userId, sid })}.sig`;
}
const ACCESS = fakeJwt('user-1');
const REFRESH = 'refresh-token-value-1';

/* ── قاعدة بديلة ─────────────────────────────────────────────────────── */

function fakeDb() {
    const tables = { session_handoff_codes: [], oauth_rate_limit_hits: [] };
    let idSeq = 0;

    const match = (row, f) => {
        const v = row[f.col];
        if (f.op === 'eq') return v === f.val;
        if (f.op === 'is') return f.val === null ? v == null : v === f.val;
        if (f.op === 'gt') return v != null && v > f.val;
        if (f.op === 'gte') return v != null && v >= f.val;
        return true;
    };

    class Query {
        constructor(table) {
            this.table = table;
            this.op = null;
            this.filters = [];
            this.payload = null;
            this.countHead = false;
        }
        select(_cols, opts) {
            if (this.op === 'update') return this; // returning
            this.op = 'select';
            this.countHead = !!opts?.head;
            return this;
        }
        insert(row) { this.op = 'insert'; this.payload = row; return this; }
        update(patch) { this.op = 'update'; this.payload = patch; return this; }
        eq(col, val) { this.filters.push({ op: 'eq', col, val }); return this; }
        is(col, val) { this.filters.push({ op: 'is', col, val }); return this; }
        gt(col, val) { this.filters.push({ op: 'gt', col, val }); return this; }
        gte(col, val) { this.filters.push({ op: 'gte', col, val }); return this; }
        rows() { return tables[this.table].filter((r) => this.filters.every((f) => match(r, f))); }
        async maybeSingle() {
            await new Promise((r) => setImmediate(r)); // توسيع نافذة السباق عمدًا
            const rows = this.rows();
            return { data: rows[0] ? { ...rows[0] } : null, error: null };
        }
        then(resolve, reject) {
            (async () => {
                if (this.op === 'insert') {
                    tables[this.table].push({ id: `id-${++idSeq}`, used_at: null, ...this.payload });
                    return { data: null, error: null };
                }
                if (this.op === 'update') {
                    // ذرّي: فحص الشرط والتحديث بلا await بينهما، كما يفعل
                    // UPDATE المشروط في Postgres تحت قفل الصف.
                    const rows = this.rows();
                    for (const row of rows) Object.assign(row, this.payload);
                    return { data: rows.map((r) => ({ id: r.id })), error: null };
                }
                if (this.countHead) return { count: this.rows().length, error: null };
                return { data: this.rows().map((r) => ({ ...r })), error: null };
            })().then(resolve, reject);
        }
    }

    return { tables, from: (table) => new Query(table) };
}

function makeDeps(db, overrides = {}) {
    return {
        db,
        encryptionSecret: SECRET,
        origin: LOGIN_ORIGIN,
        accessToken: ACCESS,
        clientIp: '203.0.113.7',
        now: NOW,
        verifyAccessToken: async (jwt) => (jwt === ACCESS ? { userId: 'user-1' } : null),
        ...overrides,
    };
}

async function issue(db, overrides = {}, payload = {}) {
    return handleSessionHandoff(
        { action: 'issue', destination: DEST, refresh_token: REFRESH, expires_in: 3600, ...payload },
        makeDeps(db, overrides),
    );
}
async function redeem(db, code, overrides = {}, payload = {}) {
    return handleSessionHandoff(
        { action: 'redeem', code, destination: DEST, ...payload },
        makeDeps(db, { origin: WA, accessToken: '', ...overrides }),
    );
}

/* ── الوجهة والأصول ──────────────────────────────────────────────────── */

test('وجهة التسليم: wa https الدقيقة فقط', () => {
    assert.equal(parseHandoffDestination(DEST)?.href, DEST);
    for (const bad of [
        'http://wa.mad3oom.com/index.html',
        'https://wa.mad3oom.com.evil.com/index.html',
        'https://evil.com/index.html',
        'https://user:pass@wa.mad3oom.com/index.html',
        'https://wa.mad3oom.com:8443/index.html',
        'https://wa.mad3oom.com/index.html#access_token=x',
        'https://company.md3.in/index.html',
        '//wa.mad3oom.com/index.html',
        'https://wa.mad3oom.com\\@evil.com/',
        '', null, 42,
    ]) {
        assert.equal(parseHandoffDestination(bad), null, String(bad));
    }
});

test('أصول الإصدار وCORS: المنصة وشركات md3.in وwa فقط، بلا انعكاس غريب', () => {
    assert.equal(isAllowedIssueOrigin('https://mad3oom.com'), true);
    assert.equal(isAllowedIssueOrigin('https://acme.md3.in'), true);
    for (const bad of [
        'https://wa.mad3oom.com', 'https://ex.md3.in', 'https://a.b.md3.in',
        'http://mad3oom.com', 'https://evil.com', 'https://mad3oom.com.evil.com',
        'https://mad3oom.com/path', '', null,
    ]) {
        assert.equal(isAllowedIssueOrigin(bad), false, String(bad));
    }
    assert.equal(allowedCorsOrigin(WA), WA);
    assert.equal(allowedCorsOrigin(LOGIN_ORIGIN), LOGIN_ORIGIN);
    assert.equal(allowedCorsOrigin('https://evil.com'), null);
});

/* ── الإصدار والاستبدال ──────────────────────────────────────────────── */

test('إصدار ثم استبدال: توكنات مرة واحدة، والرابط/القاعدة بلا توكنات صريحة', async () => {
    const db = fakeDb();
    const issued = await issue(db);
    assert.equal(issued.status, 200);
    assert.match(issued.body.code, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(issued.body.expires_in, HANDOFF_TTL_SECONDS);

    const row = db.tables.session_handoff_codes[0];
    assert.ok(row.code_hash && row.code_hash !== issued.body.code);
    assert.equal(row.destination_url, DEST);
    assert.equal(row.user_id, 'user-1');
    // payload مشفّر: لا access ولا refresh صريحًا في القاعدة
    assert.ok(!row.payload_ciphertext.includes(ACCESS));
    assert.ok(!row.payload_ciphertext.includes(REFRESH));

    const redeemed = await redeem(db, issued.body.code);
    assert.equal(redeemed.status, 200);
    assert.equal(redeemed.body.access_token, ACCESS);
    assert.equal(redeemed.body.refresh_token, REFRESH);
    assert.equal(redeemed.body.token_type, 'bearer');
    // payload مُسح لحظة الاستهلاك
    assert.equal(db.tables.session_handoff_codes[0].payload_ciphertext, null);
    assert.ok(db.tables.session_handoff_codes[0].used_at);
});

test('replay: إعادة استعمال الكود نفسه تُرفض', async () => {
    const db = fakeDb();
    const { body } = await issue(db);
    assert.equal((await redeem(db, body.code)).status, 200);
    const again = await redeem(db, body.code);
    assert.equal(again.status, 400);
    assert.equal(again.body.error, 'invalid_code');
    assert.ok(!again.body.access_token);
});

test('استبدال متزامن: طلبان بنفس الكود، واحد فقط ينجح', async () => {
    const db = fakeDb();
    const { body } = await issue(db);
    const [a, b] = await Promise.all([redeem(db, body.code), redeem(db, body.code)]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 400]);
    const winner = a.status === 200 ? a : b;
    assert.equal(winner.body.refresh_token, REFRESH);
});

test('انتهاء: كود بعد TTL يُرفض ولا يسلّم توكنات', async () => {
    const db = fakeDb();
    const { body } = await issue(db);
    const later = new Date(NOW.getTime() + (HANDOFF_TTL_SECONDS + 1) * 1000);
    const res = await redeem(db, body.code, { now: later });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'invalid_code');
});

test('وجهة خاطئة أو أصل غير صالح عند الاستبدال: رفض بلا استهلاك', async () => {
    const db = fakeDb();
    const { body } = await issue(db);
    // وجهة معلنة مختلفة عن المربوطة
    assert.equal((await redeem(db, body.code, {}, { destination: 'https://wa.mad3oom.com/other.html' })).status, 400);
    // أصل غريب حتى مع وجهة صحيحة
    assert.equal((await redeem(db, body.code, { origin: 'https://evil.com' })).status, 400);
    // أصل المنصة ليس مستقبِل التسليم
    assert.equal((await redeem(db, body.code, { origin: LOGIN_ORIGIN })).status, 400);
    // الكود لم يُحرق بمحاولات الربط الفاشلة: الاستبدال الصحيح ما زال يعمل
    assert.equal((await redeem(db, body.code)).status, 200);
});

test('إصدار مرفوض: أصل غريب، وجهة غير مسموحة، جلسة ميتة، بلا refresh', async () => {
    const db = fakeDb();
    assert.equal((await issue(db, { origin: 'https://evil.com' })).status, 403);
    assert.equal((await issue(db, { origin: WA })).status, 403);
    assert.equal((await issue(db, {}, { destination: 'https://evil.com/' })).status, 400);
    assert.equal((await issue(db, { accessToken: fakeJwt('user-9') })).status, 401);
    assert.equal((await issue(db, {}, { refresh_token: '' })).status, 401);
    assert.equal(db.tables.session_handoff_codes.length, 0);
});

test('كود مجهول/مشوّه: رد عام واحد', async () => {
    const db = fakeDb();
    for (const code of ['A'.repeat(43), 'short', '', 'has spaces in it padded to length 43 chars!!']) {
        const res = await redeem(db, code);
        assert.equal(res.status, 400);
        assert.equal(res.body.error, 'invalid_code');
    }
});

test('عبث بـpayload المشفّر: رفض بعد الاستهلاك (فشل مغلق)', async () => {
    const db = fakeDb();
    const { body } = await issue(db);
    const row = db.tables.session_handoff_codes[0];
    row.payload_ciphertext = row.payload_ciphertext.replace(/.$/, 'A');
    const res = await redeem(db, body.code);
    assert.equal(res.status, 400);
    assert.ok(row.used_at, 'الكود مستهلَك رغم فشل فك التشفير');
});

test('جلسة أُلغيت بعد الإصدار: الاستبدال يرفض ولا يسلّم', async () => {
    const db = fakeDb();
    const { body } = await issue(db);
    const res = await redeem(db, body.code, { verifyAccessToken: async () => null });
    assert.equal(res.status, 400);
    assert.ok(!res.body.access_token);
});

test('rate limiting: تجاوز حد الاستبدال لنفس الكود يعطي 429', async () => {
    const db = fakeDb();
    const { body } = await issue(db);
    // محاولات بوجهة خاطئة لا تستهلك لكنها تُحسب على حد الكود (5/10د)
    for (let i = 0; i < 5; i++) {
        assert.equal((await redeem(db, body.code, {}, { destination: 'https://wa.mad3oom.com/x.html' })).status, 400);
    }
    const limited = await redeem(db, body.code);
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error, 'rate_limited');
});

test('rate limiting: تجاوز حد الإصدار للمستخدم يعطي 429، والمعرفات مهشّشة', async () => {
    const db = fakeDb();
    for (let i = 0; i < 10; i++) assert.equal((await issue(db)).status, 200);
    assert.equal((await issue(db)).status, 429);
    const hits = db.tables.oauth_rate_limit_hits;
    assert.ok(hits.length > 0);
    assert.ok(hits.every((h) => !String(h.identifier).includes('203.0.113.7')), 'لا IP خام في hits');
});

test('لا أسرار في logs: أحداث رمزية فقط', async () => {
    const db = fakeDb();
    const events = [];
    const log = (e) => events.push(JSON.stringify(e));
    const issued = await issue(db, { log });
    await redeem(db, issued.body.code, { log });
    await redeem(db, issued.body.code, { log });
    const all = events.join('\n');
    assert.ok(!all.includes(issued.body.code));
    assert.ok(!all.includes(ACCESS) && !all.includes(REFRESH));
});

/* ── عقد login.html ──────────────────────────────────────────────────── */

test('login.html: العلم معطّل افتراضيًا وفرع الكود بلا توكنات في الرابط', () => {
    const login = read('login.html');
    assert.match(login, /const SESSION_HANDOFF_CODE_ENABLED = false;/);
    assert.match(login, /functions\/v1\/session-handoff/);
    assert.match(login, /dest\.hash = `handoff_code=/);
    // فرع الكود قبل فرع legacy، وفشله يسقط مغلقًا لصفحة المنصة
    const codeBranch = login.indexOf('if (SESSION_HANDOFF_CODE_ENABLED)');
    const legacyBranch = login.indexOf('access_token=${encodeURIComponent(session.access_token)}');
    assert.ok(codeBranch !== -1 && legacyBranch !== -1 && codeBranch < legacyBranch);
    const branch = login.slice(codeBranch, legacyBranch);
    assert.ok(!branch.includes('access_token=${'), 'لا توكن في رابط فرع الكود');
    assert.match(branch, /return fallbackPage;/);
    // قائمة وجهات التسليم لم تتوسع
    assert.match(login, /TOKEN_HANDOFF_ORIGINS = new Set\(\['https:\/\/wa\.mad3oom\.com'\]\)/);
});
