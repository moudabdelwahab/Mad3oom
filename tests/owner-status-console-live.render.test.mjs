/**
 * اختبارات عرض لوحة حالة المالك مع إشارة أخطاء الكونسول (الترحيل 171):
 * تشغيل حقيقي في Chromium مقابل البديل الاختباري، بنفس حزام
 * tests/owner-no-redirect-f2.render.test.mjs.
 *
 * يثبت:
 *   ① بطاقة الخدمة ذات الأخطاء تظهر أولًا (قبل خدمة بلا أخطاء) بإطار
 *      أحمر ودليل الخطأ: عدد 24 ساعة، وعدد الساعة الأخيرة، وآخر رسالة
 *      مقصوصة 140 حرفًا، ووقت آخر خطأ — وresponse_time لا يظهر أبدًا
 *      في المخرجات (بذرة يونيو 2026 لا قياس حي).
 *   ② الشارة العامة خطر («أخطاء كونسول نشطة الآن») عند errors_1h > 0،
 *      وتحذير («أخطاء كونسول خلال آخر 24 ساعة») عند errors_24h >= 10
 *      بلا أخطاء في الساعة الأخيرة.
 *   ③ قسم «أخطاء الكونسول الأخيرة» يعرض المجموعات مع العدد واسم الخدمة
 *      (عبر error_signal) ورابط «عرض كل الأخطاء» إلى /admin/errors.html،
 *      والمجموعة غير المربوطة (service_key null) بلا اسم خدمة مخترَع.
 *   ④ فلتر «مشاكل» يشمل خدمة مستقرة فيها أخطاء كونسول حديثة.
 *   ⑤ حمولة قبل 171 (بلا مفتاحي error_signal/recent_errors) تُعرض كما
 *      قبل بلا انهيار: ملاحظة محايدة في قسم الأخطاء، وبلا KPI أخطاء.
 *   ⑥ بمفاتيح 171 فارغة تظهر حالة «لا توجد أخطاء كونسول خلال آخر 24
 *      ساعة» والشارة العامة مثالية.
 *   ⑦ ثابت: المفاتيح الجديدة تُقرأ من owner_service_status()، وقسم
 *      الأخطاء موجود في status.html، وresponse_time لا يُستخدم في كود
 *      العرض (عدا التعليقات).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
function startServer() {
    const server = http.createServer((req, res) => {
        const urlPath = decodeURIComponent(req.url.split('?')[0]);
        const filePath = path.join(ROOT, urlPath === '/' ? '/index.html' : urlPath);
        if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
function resolveChromium() {
    try { const p = chromium.executablePath(); if (p && fs.existsSync(p)) return p; } catch { /* none */ }
    const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
    if (root && fs.existsSync(root)) {
        for (const dir of fs.readdirSync(root).filter(d => d.startsWith('chromium')).sort().reverse()) {
            for (const rel of ['chrome-linux/chrome', 'chrome-linux/headless_shell', 'chrome']) {
                const c = path.join(root, dir, rel);
                if (fs.existsSync(c)) return c;
            }
        }
    }
    return null;
}

const OWNER = '11111111-1111-4111-8111-111111111111';
const isoAgo = (ms) => new Date(Date.now() - ms).toISOString();
const LONG_MESSAGE = 'Failed to fetch https://xyz.supabase.co/auth/v1/token?grant_type=password — the server responded with a status of 500 and the request could not be completed because of an internal error in the authentication service';
// ذيل الرسالة الطويلة — يجب ألا يظهر إطلاقًا (القص 140 حرفًا).
const LONG_MESSAGE_TAIL = 'internal error in the authentication service';

function fixtures171(overrides = {}) {
    const fx = {
        user: { id: OWNER, email: 'owner@example.com' },
        authUser: { id: OWNER, email: 'owner@example.com', profile: { id: OWNER, full_name: 'مالك المنصة', role: 'platform_owner', ban_status: 'none' } },
        rpc: {
            owner_context_status: { is_platform_owner: true, active_context: 'owner', preview_mode: false, expires_at: '2099-01-01T00:00:00Z' },
            available_contexts: [{ key: 'owner', granted: true, destination: '/owner-dashboard.html' }],
            owner_security_status: { mfa_enrolled: true, step_up_fresh: false, step_up_expires_at: null, in_owner_context: true },
            get_public_registration_settings: { mode: 'waitlist', expected_launch_date: '2026-12-01' },
            owner_feature_switches: [],
            owner_service_status: {
                services: [
                    // بلا أخطاء، وlast_checked قديم (>7 أيام) ليُوسم «بيانات قديمة».
                    { id: 'svc-core', name: 'المنصة', description: 'الخدمة الأساسية', status: 'operational', response_time: 120, status_changed_at: '2026-12-01T00:00:00Z', last_checked: '2026-11-20T00:00:00Z' },
                    // مستقرة يدويًا لكن فيها أخطاء كونسول — يجب أن تتصدّر.
                    { id: 'svc-auth', name: 'المصادقة', description: 'تسجيل الدخول', status: 'operational', response_time: 900, status_changed_at: '2026-12-01T00:00:00Z', last_checked: isoAgo(60 * 60 * 1000) }
                ],
                incidents: [],
                report_summary: [],
                error_signal: [
                    { service_id: 'svc-auth', service_key: 'auth', errors_1h: 2, errors_24h: 5, latest_message: LONG_MESSAGE, latest_at: isoAgo(30 * 60 * 1000) }
                ],
                recent_errors: [
                    { fingerprint: 'fp-auth-1', message: 'Failed to fetch https://xyz.supabase.co/auth/v1/token', type: 'network', service_key: 'auth', count: 3,
                      first_seen: isoAgo(5 * 60 * 60 * 1000), last_seen: isoAgo(30 * 60 * 1000), page_url: 'https://mad3oom.com/login.html', file_name: 'https://xyz.supabase.co/auth/v1/token' },
                    { fingerprint: 'fp-core-1', message: 'HTTP 502: Bad Gateway', type: 'network', service_key: 'core', count: 1,
                      first_seen: isoAgo(3 * 60 * 60 * 1000), last_seen: isoAgo(3 * 60 * 60 * 1000), page_url: 'https://mad3oom.com/', file_name: 'https://xyz.supabase.co/rest/v1/tickets' },
                    // غير مربوطة (واتساب Graph بلا صف خدمة): تظهر بلا اسم خدمة مخترَع.
                    { fingerprint: 'fp-wa-1', message: 'HTTP 400: (#133012) number already linked', type: 'network', service_key: null, count: 2,
                      first_seen: isoAgo(2 * 60 * 60 * 1000), last_seen: isoAgo(40 * 60 * 1000), page_url: 'https://mad3oom.com/', file_name: 'https://graph.facebook.com/v21.0/01274000741/messages' }
                ]
            },
            owner_set_service_status: { ok: true }
        },
        tables: { profiles: [], services: [], incidents: [] }
    };
    return { ...fx, ...overrides };
}

async function openPage(browser, baseUrl, file, fx, { width = 1440, query = '' } = {}) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    const page = await context.newPage();
    const dbl = fs.readFileSync(path.join(ROOT, 'tests/fixtures/supabase-double.js'), 'utf8');
    const auth = fs.readFileSync(path.join(ROOT, 'tests/fixtures/auth-client-double.js'), 'utf8');
    await page.route('**/api-config.js', r => r.fulfill({ contentType: 'text/javascript', body: dbl }));
    await page.route('**/auth-client.js', r => r.fulfill({ contentType: 'text/javascript', body: auth }));
    await page.route('**/error-tracker.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
    await page.addInitScript(d => { window.__FIXTURES__ = d; }, fx);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${baseUrl}/owner/${file}.html${query}`, { waitUntil: 'networkidle' });
    return { page, context, errors };
}
const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

const chromiumPath = resolveChromium();
let server, baseUrl, browser;
test.before(async () => {
    if (!chromiumPath) return;
    server = await startServer();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: chromiumPath });
});
test.after(async () => { await browser?.close(); server?.close(); });

/* ── ⑦ ثابت ───────────────────────────────────────────────────────────── */

test('171 ثابت: المفاتيح الجديدة تُقرأ من owner_service_status()، وقسم الأخطاء في الصفحة، وresponse_time خارج كود العرض', () => {
    const js = fs.readFileSync(path.join(ROOT, 'assets/js/owner/pages/status.js'), 'utf8');
    assert.match(js, /error_signal/);
    assert.match(js, /recent_errors/);
    assert.match(js, /hasErrorData/);
    // response_time يظهر في التعليقات فقط (توثيق أنه بذرة لا تُعرض) — لا في
    // قالب ولا في شرط: لا `${...response_time` ولا `response_time ?`.
    assert.doesNotMatch(js, /\$\{[^}]*response_time/);
    assert.doesNotMatch(js, /response_time \?/);
    const html = fs.readFileSync(path.join(ROOT, 'owner/status.html'), 'utf8');
    assert.match(html, /أخطاء الكونسول الأخيرة/);
    assert.match(html, /id="consoleErrorsContainer"/);
    assert.match(html, /href="\/admin\/errors\.html"/);
    assert.match(html, /\.service-status-card--error/);
});

/* ── ① بطاقة الخطأ أولًا + دليل الخطأ + بلا response_time ─────────────── */

test('171: بطاقة الخدمة ذات الأخطاء تتصدّر بإطار أحمر ودليل الخطأ، وresponse_time لا يظهر أبدًا', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'status', fixtures171());
    await page.waitForSelector('#servicesList .service-status-card');
    const cards = page.locator('#servicesList .service-status-card');
    assert.equal(await cards.count(), 2);
    // الأولى هي المصادقة (فيها أخطاء) رغم أن المنصة أولًا في الحمولة.
    assert.match(await cards.nth(0).textContent(), /المصادقة/);
    assert.match(await cards.nth(1).textContent(), /المنصة/);
    assert.equal(await cards.nth(0).evaluate(el => el.classList.contains('service-status-card--error')), true);
    assert.equal(await cards.nth(1).evaluate(el => el.classList.contains('service-status-card--error')), false);
    const first = await cards.nth(0).textContent();
    assert.match(first, /[٥5] خطأ خلال 24 ساعة/);
    assert.match(first, /[٢2] في الساعة الأخيرة/);
    assert.match(first, /آخر خطأ/);
    // آخر رسالة مقصوصة 140 حرفًا: بدايتها ظاهرة وذيلها غائب.
    assert.match(first, /Failed to fetch https:\/\/xyz\.supabase\.co\/auth\/v1\/token\?grant_type=password/);
    assert.doesNotMatch(first, new RegExp(LONG_MESSAGE_TAIL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    // response_time (120/900) لا يظهر في أي بطاقة، والتذييل بلا زمن استجابة.
    const servicesText = await page.textContent('#servicesList');
    assert.doesNotMatch(servicesText, /120|900/);
    assert.doesNotMatch(servicesText, /ms|⏱️/);
    // الخدمة بلا أخطاء وقديمة آخر تحديث يدوي تُوسم «بيانات قديمة».
    assert.match(await cards.nth(1).textContent(), /بيانات قديمة/);
    // KPI الأخطاء يظهر فقط مع بيانات 171.
    assert.match(await page.textContent('#statusKpis'), /أخطاء كونسول \(24 ساعة\)/);
    assert.equal(await noHorizontalScroll(page), true);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ② الشارة العامة: خطر ثم تحذير ───────────────────────────────────── */

test('171: الشارة العامة خطر «أخطاء كونسول نشطة الآن» عند أخطاء في الساعة الأخيرة', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'status', fixtures171());
    await page.waitForSelector('#servicesList .service-status-card');
    assert.match(await page.textContent('#globalTitle'), /أخطاء نشطة خلال الساعة الأخيرة/);
    assert.match(await page.textContent('#globalDesc'), /المصادقة/);
    assert.equal(await page.evaluate(() => document.getElementById('globalIcon').className.includes('bg-danger-light')), true);
    assert.deepEqual(errors, []);
    await context.close();
});

test('171: الشارة العامة تحذير عند 10+ أخطاء في 24 ساعة بلا أخطاء في الساعة الأخيرة', { skip: !chromiumPath }, async () => {
    const fx = fixtures171();
    fx.rpc.owner_service_status.error_signal = [
        { service_id: 'svc-auth', service_key: 'auth', errors_1h: 0, errors_24h: 12, latest_message: 'Failed to fetch', latest_at: isoAgo(5 * 60 * 60 * 1000) }
    ];
    fx.rpc.owner_service_status.recent_errors = [];
    const { page, context, errors } = await openPage(browser, baseUrl, 'status', fx);
    await page.waitForSelector('#servicesList .service-status-card');
    assert.match(await page.textContent('#globalTitle'), /أخطاء كونسول خلال آخر 24 ساعة/);
    assert.match(await page.textContent('#globalDesc'), /[١١1][٢2]/);
    assert.equal(await page.evaluate(() => document.getElementById('globalIcon').className.includes('bg-warning-light')), true);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ③ قسم أخطاء الكونسول الأخيرة ────────────────────────────────────── */

test('171: قسم أخطاء الكونسول الأخيرة يعرض المجموعات مع العدد واسم الخدمة ورابط كل الأخطاء', { skip: !chromiumPath }, async () => {
    const fx = fixtures171();
    // في بيانات 171 الحقيقية أي service_key في recent_errors له صف مقابل في
    // error_signal (نفس الصفوف ونفس النافذة) — فيُحلّ الاسم عبره.
    fx.rpc.owner_service_status.error_signal = [
        { service_id: 'svc-auth', service_key: 'auth', errors_1h: 2, errors_24h: 5, latest_message: LONG_MESSAGE, latest_at: isoAgo(30 * 60 * 1000) },
        { service_id: 'svc-core', service_key: 'core', errors_1h: 0, errors_24h: 1, latest_message: 'HTTP 502: Bad Gateway', latest_at: isoAgo(3 * 60 * 60 * 1000) }
    ];
    const { page, context, errors } = await openPage(browser, baseUrl, 'status', fx);
    await page.waitForSelector('#consoleErrorsContainer .incident-entry');
    const section = await page.textContent('#consoleErrorsContainer');
    assert.match(await page.textContent('#ownerContent'), /أخطاء الكونسول الأخيرة/);
    assert.equal(await page.getAttribute('a[href="/admin/errors.html"]', 'href'), '/admin/errors.html');
    const entries = page.locator('#consoleErrorsContainer .incident-entry');
    assert.equal(await entries.count(), 3);
    const first = await entries.nth(0).textContent();
    assert.match(first, /Failed to fetch/);
    assert.match(first, /[٣3] مرة/);
    assert.match(first, /الخدمة: المصادقة/);
    assert.match(first, /النوع: network/);
    const second = await entries.nth(1).textContent();
    assert.match(second, /HTTP 502/);
    assert.match(second, /الخدمة: المنصة/);
    // غير المربوطة: تظهر بلا اسم خدمة مخترَع.
    const third = await entries.nth(2).textContent();
    assert.match(third, /133012/);
    assert.doesNotMatch(third, /الخدمة:/);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ④ فلتر «مشاكل» يشمل خدمة مستقرة فيها أخطاء ─────────────────────── */

test('171: فلتر «مشاكل» يشمل خدمة مستقرة فيها أخطاء كونسول ويخفي السليمة', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'status', fixtures171());
    await page.waitForSelector('#servicesList .service-status-card');
    await page.click('[data-filter="issue"]');
    const cards = page.locator('#servicesList .service-status-card');
    assert.equal(await cards.count(), 1);
    assert.match(await cards.nth(0).textContent(), /المصادقة/);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ⑤ حمولة قبل 171 ─────────────────────────────────────────────────── */

test('171: حمولة قبل 171 (بلا مفتاحي الأخطاء) تُعرض كما قبل بلا انهيار وبلا KPI أخطاء', { skip: !chromiumPath }, async () => {
    const fx = fixtures171();
    delete fx.rpc.owner_service_status.error_signal;
    delete fx.rpc.owner_service_status.recent_errors;
    const { page, context, errors } = await openPage(browser, baseUrl, 'status', fx);
    await page.waitForSelector('#servicesList .service-status-card');
    assert.match(await page.textContent('#consoleErrorsContainer'), /بيانات أخطاء الكونسول غير متاحة بعد/);
    assert.doesNotMatch(await page.textContent('#statusKpis'), /أخطاء كونسول/);
    // الشارة العامة تعود للمنطق اليدوي: كل الخدمات مستقرة.
    assert.match(await page.textContent('#globalTitle'), /لا أخطاء مرصودة ولا أعطال مسجّلة/);
    assert.equal(await page.locator('#servicesList .service-status-card').count(), 2);
    assert.equal(await noHorizontalScroll(page), true);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ⑥ مفاتيح 171 فارغة ─────────────────────────────────────────────── */

test('171: بمفاتيح 171 فارغة تظهر حالة «لا توجد أخطاء» والشارة مثالية', { skip: !chromiumPath }, async () => {
    const fx = fixtures171();
    fx.rpc.owner_service_status.error_signal = [];
    fx.rpc.owner_service_status.recent_errors = [];
    const { page, context, errors } = await openPage(browser, baseUrl, 'status', fx);
    await page.waitForSelector('#servicesList .service-status-card');
    assert.match(await page.textContent('#consoleErrorsContainer'), /لا توجد أخطاء كونسول خلال آخر 24 ساعة/);
    assert.match(await page.textContent('#globalTitle'), /لا أخطاء مرصودة ولا أعطال مسجّلة/);
    assert.match(await page.textContent('#statusKpis'), /أخطاء كونسول \(24 ساعة\)/);
    assert.deepEqual(errors, []);
    await context.close();
});
