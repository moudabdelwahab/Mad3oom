/**
 * login.html في Chromium فعلي: تصحيح تدفق OTP (2026-12-07) —
 * لا زر «الدخول برمز واتساب» مستقل إطلاقًا؛ بعد كلمة المرور:
 * عاملان ثانيان → خطوة اختيار واحدة، عامل واحد → خطوته مباشرةً،
 * بلا عامل → دخول مباشر بكلمة المرور. الرقم في خطوة واتساب هو
 * الرقم المربوط في الحساب (يُعرَض ولا يُكتَب — لا نموذج هاتف).
 * الإلغاء يسجّل الخروج فلا تُترَك جلسة كلمة المرور حيّة.
 *
 * مكتبة Supabase من CDN تُستبدل ببديل يسجّل كل نداء، وسكربت Turnstile
 * يُستبدل ببديل يعيد توكنًا وهميًا (التوكن يُتحقق منه عبر verify-turnstile
 * في البديل). لا اتصال خارجي.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.png': 'image/png', '.svg': 'image/svg+xml'
};

function startServer() {
    const server = http.createServer((req, res) => {
        const filePath = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
        if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            res.writeHead(404); res.end('not found'); return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function resolveChromium() {
    try {
        const p = chromium.executablePath();
        if (p && fs.existsSync(p)) return p;
    } catch { /* no default download */ }
    const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
    if (root && fs.existsSync(root)) {
        for (const dir of fs.readdirSync(root).filter(d => d.startsWith('chromium')).sort().reverse()) {
            for (const rel of ['chrome-linux/chrome', 'chrome-linux/headless_shell', 'chrome']) {
                const candidate = path.join(root, dir, rel);
                if (fs.existsSync(candidate)) return candidate;
            }
        }
    }
    return null;
}

const TURNSTILE_STUB = `
window.turnstile = {
  render: () => 'ts-widget-1',
  reset: () => {},
  getResponse: () => 'fake-turnstile-token',
  remove: () => {}
};`;

/**
 * بديل @supabase/supabase-js: كل نداء يُسجَّل في window.__CALLS__.
 * الحساب (two_factor_enabled / role / phone) من window.__PROFILE__،
 * وإعدادات OTP العامة من window.__OTP__ (يمكن تغييرها أثناء الاختبار).
 */
const SUPABASE_DOUBLE = `
// تُحفَظ نسخة من كل نداء في sessionStorage لأن التنقل النهائي
// (customer-dashboard.html) يعيد إنشاء window.__CALLS__ فارغةً في
// الصفحة الجديدة؛ بلا هذه النسخة يستحيل رصد نداء يسبق التنقل بأجزاء
// من الثانية. المفتاح لا يطابق نمط sb-*-auth-token فلا يمسحه
// purgeSessionFromInactiveStorage()، وكل اختبار بسياق جديد فلا
// تلوّث بين الاختبارات.
const log = (e) => {
  (window.__CALLS__ ||= []).push(e);
  try {
    const arr = JSON.parse(sessionStorage.getItem('__CALLS_LOG__') || '[]');
    arr.push(e);
    sessionStorage.setItem('__CALLS_LOG__', JSON.stringify(arr));
  } catch { /* التخزين غير متاح — يبقى __CALLS__ وحده */ }
};
const ok = (data) => Promise.resolve({ data, error: null });
class Q {
  constructor(t) { this.t = t; this.op = 'select'; log(['from', t]); }
  select() { return this; } eq() { return this; } maybeSingle() { return this._r(); } single() { return this._r(); }
  insert(p) { this.op = 'insert'; log(['insert', this.t, p]); return this; }
  upsert(p) { this.op = 'upsert'; log(['upsert', this.t]); return this; }
  update() { this.op = 'update'; return this; }
  _r() {
    if (this.t === 'profiles') return ok(window.__PROFILE__ ?? null);
    if (this.t === 'trusted_devices') return ok(null);
    return ok(null);
  }
  then(a, b) { return this._r().then(a, b); }
}
export function createClient() {
  return {
    from: (t) => new Q(t),
    rpc: async (name, args) => {
      log(['rpc', name]);
      if (name === 'get_public_whatsapp_otp_settings') {
        const r = window.__OTP__ || {};
        if (r.throws) throw new Error('network down');
        return { data: r.data ?? null, error: r.error ?? null };
      }
      if (name === 'get_public_registration_settings') {
        return { data: { mode: 'open', waitlist_message: null, expected_launch_date: null }, error: null };
      }
      if (name === 'my_account_gate') return { data: { status: 'active' }, error: null };
      if (name === 'is_reserved_username') return { data: false, error: null };
      if (name === 'my_account_kind') return { data: null, error: null };
      if (name === 'current_company_id') return { data: null, error: null };
      return { data: null, error: null };
    },
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signUp: async (p) => { log(['signUp', p.email]); return { data: { user: null }, error: null }; },
      signInWithPassword: async () => {
        log(['signInWithPassword']);
        return { data: { user: { id: 'u1', email: 'user@example.com' }, session: { access_token: 'tok-pw', refresh_token: 'r-pw', expires_in: 3600 } }, error: null };
      },
      signInWithOAuth: async () => { log(['oauth']); return { error: null }; },
      verifyOtp: async () => {
        log(['verifyOtp']);
        return { data: { user: { id: 'u1', email: 'user@example.com' }, session: { access_token: 'tok-otp', refresh_token: 'r-otp', expires_in: 3600 } }, error: null };
      },
      signOut: async () => { log(['signOut']); return { error: null }; }
    },
    functions: { invoke: async (name, opts) => {
      log(['invoke', name, opts?.body]);
      if (name === 'verify-turnstile') return { data: { success: true }, error: null };
      if (name === 'whatsapp-otp-request') return { data: { ok: true, next_allowed_at: new Date(Date.now() + 120000).toISOString() }, error: null };
      if (name === 'whatsapp-otp-verify') return { data: { ok: true, token_hash: 'th_test' }, error: null };
      if (name === 'verify-2fa') return { data: { verified: true }, error: null };
      return { data: null, error: null };
    } }
  };
}`;

const OTP_OWNER_ONLY = { data: { enabled: true, mode: 'owner_only' } };
const OTP_CUSTOMERS = { data: { enabled: true, mode: 'customers_with_phone' } };
const OTP_DISABLED = { data: { enabled: false, mode: 'disabled' } };
const OTP_THROWS = { throws: true };

const OWNER_BOTH = { two_factor_enabled: true, role: 'platform_owner', phone: '+201025998920' };
const USER_BOTH = { two_factor_enabled: true, role: 'user', phone: '+201025998920' };
const USER_TOTP_ONLY = { two_factor_enabled: true, role: 'user', phone: null };
const USER_WA_ONLY = { two_factor_enabled: false, role: 'user', phone: '+201025998920' };
const USER_NONE = { two_factor_enabled: false, role: 'user', phone: null };

let server, baseUrl, browser;
const chromiumPath = resolveChromium();
if (!chromiumPath) console.error('SKIP: لا يوجد Chromium؛ اختبارات اختيار طريقة التحقق في login.html لم تُنفَّذ');

test.before(async () => {
    if (!chromiumPath) return;
    server = await startServer();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: chromiumPath });
});
test.after(async () => { await browser?.close(); server?.close(); });

async function openLogin(profile, otp) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(u => u.href.includes('cdn.jsdelivr.net/npm/@supabase/supabase-js'),
        r => r.fulfill({ contentType: 'text/javascript', body: SUPABASE_DOUBLE }));
    await page.route(u => u.href.includes('challenges.cloudflare.com'),
        r => r.fulfill({ contentType: 'text/javascript', body: TURNSTILE_STUB }));
    await page.route(u => !u.href.startsWith(baseUrl) && !u.href.includes('cdn.jsdelivr.net/npm/@supabase') && !u.href.includes('challenges.cloudflare.com'), r => r.abort());
    await page.addInitScript(({ profile, otp }) => { window.__PROFILE__ = profile; window.__OTP__ = otp; window.__CALLS__ = []; }, { profile, otp });
    await page.goto(`${baseUrl}/login.html`);
    await page.waitForFunction(() => (window.__CALLS__ || []).some(c => c[1] === 'get_public_whatsapp_otp_settings'));
    await page.waitForTimeout(300);
    return { page, context, errors };
}

const calls = (page) => page.evaluate(() => window.__CALLS__);
// السجل العابر للتنقل (انظر تعليق log في البديل أعلاه): يُقرأ بعد
// التنقل النهائي، لأن __CALLS__ حينها تكون للصفحة الجديدة فارغةً.
const persistedCalls = (page) => page.evaluate(() => {
    try { return JSON.parse(sessionStorage.getItem('__CALLS_LOG__') || '[]'); } catch { return []; }
});
const steps = (page) => page.evaluate(() => {
    const vis = (id) => { const el = document.getElementById(id); return !!el && getComputedStyle(el).display !== 'none' && el.offsetParent !== null; };
    return {
        credentials: vis('login-step-credentials'),
        twofa: vis('login-step-2fa'),
        choice: vis('login-step-verify-choice'),
        otp: vis('login-step-whatsapp-otp'),
        sendPanel: vis('whatsapp-otp-send-panel'),
        codeForm: vis('whatsapp-otp-code-form'),
        phoneDisplay: document.getElementById('whatsapp-otp-phone-display')?.textContent || '',
    };
});

async function submitPassword(page) {
    await page.fill('#email', 'user@example.com');
    await page.fill('#password', 'Demo#2026x');
    await page.click('#login-form .btn-primary');
}

test('لا زر واتساب مستقل ولا نموذج هاتف في الصفحة', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openLogin(USER_BOTH, OTP_CUSTOMERS);
    assert.equal(await page.evaluate(() => !!document.getElementById('whatsapp-otp-btn')), false, 'no standalone button');
    assert.equal(await page.evaluate(() => !!document.getElementById('whatsapp-otp-phone-form')), false, 'no phone form');
    assert.equal(await page.evaluate(() => !!document.getElementById('whatsapp-otp-phone')), false, 'no phone input');
    assert.equal((await steps(page)).credentials, true, 'credentials step shown');
    assert.deepEqual(errors, []);
    await context.close();
});

test('العاملان معًا (مالك + owner_only): خطوة اختيار، واختيار واتساب يعرض الرقم المربوط ويرسل الكود به', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openLogin(OWNER_BOTH, OTP_OWNER_ONLY);
    await submitPassword(page);
    await page.waitForSelector('#login-step-verify-choice', { state: 'visible' });
    const s = await steps(page);
    assert.equal(s.choice, true, 'choice step shown');
    assert.equal(s.twofa, false, '2FA step not shown yet');
    assert.equal(s.otp, false, 'OTP step not shown yet');
    await page.click('#verify-choice-whatsapp');
    await page.waitForSelector('#login-step-whatsapp-otp', { state: 'visible' });
    const s2 = await steps(page);
    assert.equal(s2.otp, true, 'OTP step shown');
    assert.equal(s2.sendPanel, true, 'send panel shown');
    assert.equal(s2.codeForm, false, 'code form hidden until send');
    assert.match(s2.phoneDisplay, /\+201025998920/, 'linked phone displayed');
    await page.click('#whatsapp-otp-send-btn');
    await page.waitForSelector('#whatsapp-otp-code-form', { state: 'visible' });
    const c = await calls(page);
    const req = c.find(x => x[0] === 'invoke' && x[1] === 'whatsapp-otp-request');
    assert.ok(req, 'otp request invoked');
    assert.equal(req[2]?.phone, '+201025998920', 'request uses the linked profile phone');
    assert.ok(req[2]?.turnstile_token, 'Turnstile token sent');
    assert.equal((await steps(page)).sendPanel, false, 'send panel hidden after send');
    assert.deepEqual(errors, []);
    await context.close();
});

test('العاملان معًا (مستخدم + customers_with_phone): اختيار واتساب ثم الكود يُكمل الدخول مباشرةً بلا 2FA فوقه', { skip: !chromiumPath }, async () => {
    const { page, context } = await openLogin(USER_BOTH, OTP_CUSTOMERS);
    await submitPassword(page);
    await page.waitForSelector('#login-step-verify-choice', { state: 'visible' });
    await page.click('#verify-choice-whatsapp');
    await page.waitForSelector('#whatsapp-otp-send-btn', { state: 'visible' });
    await page.click('#whatsapp-otp-send-btn');
    await page.waitForSelector('#whatsapp-otp-code-form', { state: 'visible' });
    await page.fill('#whatsapp-otp-code', '123456');
    await page.click('#whatsapp-otp-code-form .btn-primary');
    // لا waitForFunction على __CALLS__ هنا: سلسلة
    // verify → verifyOtp → finalizeLogin → تنقل كلها وعود جاهزة
    // (microtasks) فتكتمل خلال إطار واحد، وقبل أي poll يراها يكون
    // التنقل قد أعاد إنشاء __CALLS__ فارغةً في الصفحة الجديدة —
    // فيتوقف الانتظار 30 ثانية رغم نجاح التدفق. النتيجة الدائمة
    // (التنقل) تُنتظَر أولًا، ثم تُقرأ النداءات من السجل العابر
    // للتنقل في sessionStorage.
    await page.waitForURL(/customer-dashboard\.html/, { timeout: 10000 });
    const c = await persistedCalls(page);
    assert.ok(c.some(x => x[0] === 'invoke' && x[1] === 'whatsapp-otp-verify'), 'otp verify invoked');
    assert.ok(c.some(x => x[0] === 'verifyOtp'), 'session created via verifyOtp');
    assert.ok(!c.some(x => x[0] === 'invoke' && x[1] === 'verify-2fa'), 'no 2FA step after WhatsApp OTP');
    await context.close();
});

test('العاملان معًا: اختيار 2FA يعرض خطوة رمز التطبيق', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openLogin(USER_BOTH, OTP_CUSTOMERS);
    await submitPassword(page);
    await page.waitForSelector('#login-step-verify-choice', { state: 'visible' });
    await page.click('#verify-choice-totp');
    await page.waitForSelector('#login-step-2fa', { state: 'visible' });
    const s = await steps(page);
    assert.equal(s.twofa, true, '2FA step shown');
    assert.equal(s.choice, false, 'choice step hidden');
    assert.equal(s.otp, false, 'OTP step hidden');
    assert.deepEqual(errors, []);
    await context.close();
});

test('2FA وحده: خطوة رمز التطبيق مباشرةً بلا اختيار', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openLogin(USER_TOTP_ONLY, OTP_CUSTOMERS);
    await submitPassword(page);
    await page.waitForSelector('#login-step-2fa', { state: 'visible' });
    const s = await steps(page);
    assert.equal(s.twofa, true, '2FA step shown directly');
    assert.equal(s.choice, false, 'no choice step');
    assert.equal(s.otp, false, 'no OTP step');
    assert.deepEqual(errors, []);
    await context.close();
});

test('واتساب وحده: خطوة رمز واتساب مباشرةً بالرقم المربوط بلا اختيار', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openLogin(USER_WA_ONLY, OTP_CUSTOMERS);
    await submitPassword(page);
    await page.waitForSelector('#login-step-whatsapp-otp', { state: 'visible' });
    const s = await steps(page);
    assert.equal(s.otp, true, 'OTP step shown directly');
    assert.equal(s.choice, false, 'no choice step');
    assert.equal(s.twofa, false, 'no 2FA step');
    assert.match(s.phoneDisplay, /\+201025998920/, 'linked phone displayed');
    assert.deepEqual(errors, []);
    await context.close();
});

test('بلا أي عامل ثانٍ: دخول مباشر بكلمة المرور', { skip: !chromiumPath }, async () => {
    const { page, context } = await openLogin(USER_NONE, OTP_CUSTOMERS);
    await submitPassword(page);
    await page.waitForURL(/customer-dashboard\.html/, { timeout: 10000 });
    const s = await steps(page);
    assert.equal(s.choice, false, 'no choice step');
    assert.equal(s.twofa, false, 'no 2FA step');
    assert.equal(s.otp, false, 'no OTP step');
    await context.close();
});

for (const [label, otp] of [
    ['الإعدادات معطَّلة', OTP_DISABLED],
    ['فشل جلب الإعدادات (شبكة)', OTP_THROWS],
    ['الإعدادات غائبة (null)', { data: null }],
]) {
    test(`لا خيار واتساب عند ${label}: 2FA وحده مباشرةً (fail-closed)`, { skip: !chromiumPath }, async () => {
        const { page, context, errors } = await openLogin(USER_BOTH, otp);
        await submitPassword(page);
        await page.waitForSelector('#login-step-2fa', { state: 'visible' });
        const s = await steps(page);
        assert.equal(s.twofa, true, '2FA step shown directly');
        assert.equal(s.choice, false, 'no choice step');
        assert.equal(s.otp, false, 'no OTP step');
        assert.deepEqual(errors, []);
        await context.close();
    });
}

test('owner_only لا يمنح واتساب لغير المالك: 2FA وحده مباشرةً', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openLogin(USER_BOTH, OTP_OWNER_ONLY);
    await submitPassword(page);
    await page.waitForSelector('#login-step-2fa', { state: 'visible' });
    const s = await steps(page);
    assert.equal(s.twofa, true, '2FA step shown directly');
    assert.equal(s.choice, false, 'no choice step');
    assert.deepEqual(errors, []);
    await context.close();
});

test('إلغاء الاختيار: رجوع لخطوة البيانات مع تسجيل خروج', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openLogin(USER_BOTH, OTP_CUSTOMERS);
    await submitPassword(page);
    await page.waitForSelector('#login-step-verify-choice', { state: 'visible' });
    await page.click('#verify-choice-cancel-btn');
    await page.waitForSelector('#login-step-credentials', { state: 'visible' });
    const s = await steps(page);
    assert.equal(s.credentials, true, 'credentials step shown again');
    assert.equal(s.choice, false, 'choice step hidden');
    assert.equal(await page.evaluate(() => document.getElementById('password').value), '', 'password cleared');
    assert.ok((await calls(page)).some(x => x[0] === 'signOut'), 'signed out on cancel');
    assert.deepEqual(errors, []);
    await context.close();
});
