/**
 * اختبارات عرض إدارة مكافآت المالك (الترحيل 176):
 * تشغيل حقيقي في Chromium مقابل البديل الاختباري، بنفس حزام
 * tests/owner-status-console-live.render.test.mjs.
 *
 * يثبت:
 *   ① جدول المحافظ يعرض الصفوف مرتبة بالنقاط تنازليًا مع KPI المجاميع،
 *      والمحفظة المجمّدة موسومة وزر منحها معطّل.
 *   ② سجل النقاط يعرض المبلغ بإشارته (+/−) والرصيد بعده والسبب والمنفّذ.
 *   ③ نموذج المنح يستدعي owner_grant_reward بالمعاملات الثلاثة
 *      (p_user وp_amount وp_reason) ويعرض رسالة نجاح بالرصيد الجديد.
 *   ④ البحث يضيّق جدول المحافظ بالاسم أو البريد.
 *   ⑤ فلترة السجل بمستخدم تستدعي owner_rewards_ledger بـ p_user وتعرض
 *      صفوفه وحده.
 *   ⑥ حمولة قبل 176 (الدالة غير موجودة PGRST202) تعرض حالة «غير متاحة
 *      بعد» بلا انهيار وبلا خطأ كونسول.
 *   ⑦ ثابت: الصفحة تقرأ الدوال الثلاث من 176، ونموذج المنح يمرّر السبب،
 *      وتبويب محفظة العميل فيه حاوية سجل النقاط، وخدمة المكافآت تقرأ
 *      السجل من rewards_ledger مع معالجة غياب الجدول قبل 176.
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
const USER1 = '55555555-5555-4555-8555-555555555555';
const USER2 = '66666666-6666-4666-8666-666666666666';
const USER3 = '77777777-7777-4777-8777-777777777777';

const LEDGER_ROWS = [
    { id: 'l1', user_id: USER1, user_name: 'عميل أول', user_email: 'user1@example.com', amount: 50, balance_after: 170, reason: 'تعويض عن تأخر', actor_id: OWNER, actor_name: 'مالك المنصة', created_at: '2026-12-06T10:00:00Z' },
    { id: 'l2', user_id: USER1, user_name: 'عميل أول', user_email: 'user1@example.com', amount: -20, balance_after: 150, reason: 'تصحيح رصيد', actor_id: OWNER, actor_name: 'مالك المنصة', created_at: '2026-12-05T10:00:00Z' },
    { id: 'l3', user_id: USER2, user_name: 'عميل بلا محفظة', user_email: 'user2@example.com', amount: 30, balance_after: 80, reason: 'منحة ترحيب', actor_id: OWNER, actor_name: 'مالك المنصة', created_at: '2026-12-04T10:00:00Z' }
];

function fixtures176(overrides = {}) {
    const fx = {
        user: { id: OWNER, email: 'owner@example.com' },
        authUser: { id: OWNER, email: 'owner@example.com', profile: { id: OWNER, full_name: 'مالك المنصة', role: 'platform_owner', ban_status: 'none' } },
        rpc: {
            owner_context_status: { is_platform_owner: true, active_context: 'owner', preview_mode: false, expires_at: '2099-01-01T00:00:00Z' },
            available_contexts: [{ key: 'owner', granted: true, destination: '/owner-dashboard.html' }],
            owner_security_status: { mfa_enrolled: true, step_up_fresh: false, step_up_expires_at: null, in_owner_context: true },
            get_public_registration_settings: { mode: 'waitlist', expected_launch_date: '2026-12-01' },
            owner_feature_switches: [],
            owner_rewards_overview: {
                wallets: [
                    { user_id: USER1, user_email: 'user1@example.com', user_name: 'عميل أول', total_points: 120, available_points: 100, pending_points: 20, membership_level: 'عضو نشط', is_pro: false, is_frozen: false, updated_at: '2026-12-06T09:00:00Z' },
                    { user_id: USER3, user_email: 'user3@example.com', user_name: 'عميل مجمّد', total_points: 80, available_points: 80, pending_points: 0, membership_level: 'عضو جديد', is_pro: false, is_frozen: true, updated_at: '2026-12-05T09:00:00Z' },
                    { user_id: USER2, user_email: 'user2@example.com', user_name: 'عميل بلا محفظة', total_points: 30, available_points: 30, pending_points: 0, membership_level: 'عضو جديد', is_pro: false, is_frozen: false, updated_at: '2026-12-04T09:00:00Z' }
                ],
                totals: { wallets: 3, total_points: 230, pro_wallets: 0, ledger_entries: 3 }
            },
            owner_rewards_ledger: LEDGER_ROWS,
            owner_grant_reward: {
                user_id: USER1, amount: 50, total_points: 170,
                available_points: 150, membership_level: 'عضو نشط', is_pro: false,
                ledger_id: 'l-new'
            }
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

test('176 ثابت: الصفحة تقرأ دوال 176 الثلاث، والمنح يمرّر السبب، ومحفظة العميل فيها سجل', () => {
    const js = fs.readFileSync(path.join(ROOT, 'assets/js/owner/pages/rewards.js'), 'utf8');
    assert.match(js, /owner_rewards_overview/);
    assert.match(js, /owner_rewards_ledger/);
    assert.match(js, /owner_grant_reward/);
    assert.match(js, /p_reason/);
    // بلا كتابة مباشرة في user_wallets من هذه الصفحة — المنح من الدالة وحدها.
    assert.doesNotMatch(js, /\.from\('user_wallets'\)/);
    const html = fs.readFileSync(path.join(ROOT, 'owner/rewards.html'), 'utf8');
    assert.match(html, /id="rewardsKpis"/);
    assert.match(html, /id="walletsContainer"/);
    assert.match(html, /id="ledgerContainer"/);
    assert.match(html, /id="walletSearch"/);
    assert.match(html, /id="ledgerUserFilter"/);
    assert.match(html, /إدارة المكافآت/);
    const customer = fs.readFileSync(path.join(ROOT, 'customer-dashboard.html'), 'utf8');
    assert.match(customer, /id="walletLedgerContainer"/);
    assert.match(customer, /سجل النقاط/);
    const service = fs.readFileSync(path.join(ROOT, 'rewards-service.js'), 'utf8');
    assert.match(service, /getWalletLedger/);
    assert.match(service, /\.from\('rewards_ledger'\)/);
    const dash = fs.readFileSync(path.join(ROOT, 'rewards-dashboard.js'), 'utf8');
    assert.match(dash, /loadWalletLedger/);
    assert.match(dash, /isLedgerUnavailable/);
    assert.match(dash, /PGRST205/);
});

/* ── ① جدول المحافظ + KPI ─────────────────────────────────────────────── */

test('176: جدول المحافظ يعرض الصفوف مع KPI المجاميع، والمجمّدة موسومة وزر منحها معطّل', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'rewards', fixtures176());
    await page.waitForSelector('#walletsContainer tbody tr');
    const rows = page.locator('#walletsContainer tbody tr');
    assert.equal(await rows.count(), 3);
    // الترتيب من الحمولة نفسها (بالنقاط تنازليًا): عميل أول 120، مجمّد 80، بلا محفظة 30.
    assert.match(await rows.nth(0).textContent(), /عميل أول/);
    assert.match(await rows.nth(1).textContent(), /عميل مجمّد/);
    assert.match(await rows.nth(2).textContent(), /عميل بلا محفظة/);
    assert.match(await rows.nth(0).textContent(), /[١١1][٢٢2][٠0]/);
    // KPI المجاميع: 3 محافظ، 230 نقطة، 0 Pro، 3 حركات.
    const kpis = await page.textContent('#rewardsKpis');
    assert.match(kpis, /المحافظ/);
    assert.match(kpis, /[٢٢2][٣٣3][٠0]/);
    assert.match(kpis, /حركات السجل/);
    // المجمّدة موسومة وزر منحها معطّل؛ وغير المجمّدة زرها مفعّل.
    assert.match(await rows.nth(1).textContent(), /مجمّدة/);
    assert.equal(await page.locator(`[data-grant="${USER3}"]`).isDisabled(), true);
    assert.equal(await page.locator(`[data-grant="${USER1}"]`).isDisabled(), false);
    assert.equal(await noHorizontalScroll(page), true);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ② سجل النقاط ─────────────────────────────────────────────────────── */

test('176: سجل النقاط يعرض المبلغ بإشارته والرصيد بعده والسبب والمنفّذ', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'rewards', fixtures176());
    await page.waitForSelector('#ledgerContainer tbody tr');
    const rows = page.locator('#ledgerContainer tbody tr');
    assert.equal(await rows.count(), 3);
    const first = await rows.nth(0).textContent();
    assert.match(first, /\+[٥5][٠0]/);
    assert.match(first, /تعويض عن تأخر/);
    assert.match(first, /[١١1][٧٧7][٠0]/);
    assert.match(first, /مالك المنصة/);
    const second = await rows.nth(1).textContent();
    assert.match(second, /[-−][٢٢2][٠0]/);
    assert.match(second, /تصحيح رصيد/);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ③ نموذج المنح ────────────────────────────────────────────────────── */

test('176: نموذج المنح يستدعي owner_grant_reward بالمعاملات الثلاثة ويعرض النجاح', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'rewards', fixtures176());
    await page.waitForSelector('#walletsContainer tbody tr');
    await page.click(`[data-grant="${USER1}"]`);
    await page.waitForSelector('#grantRewardForm');
    await page.fill('#grantAmount', '50');
    await page.fill('#grantReason', 'تعويض عن تأخر');
    await page.click('#grantRewardForm button[type="submit"]');
    await page.waitForFunction(() => {
        const el = document.getElementById('pageStatus');
        return el && !el.hidden && /تم منح/.test(el.textContent || '');
    });
    const calls = await page.evaluate(() => window.__RPC_ARGS__ || []);
    const grant = calls.find(([name]) => name === 'owner_grant_reward');
    assert.ok(grant, 'owner_grant_reward was not called');
    assert.deepEqual(grant[1], { p_user: USER1, p_amount: 50, p_reason: 'تعويض عن تأخر' });
    // النموذج أُغلق بعد النجاح.
    assert.equal(await page.locator('#grantRewardForm').count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
});

test('176: نموذج المنح يرفض مبلغ صفر بلا نداء، والسبب الفارغ بلا نداء', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'rewards', fixtures176());
    await page.waitForSelector('#walletsContainer tbody tr');
    await page.click(`[data-grant="${USER1}"]`);
    await page.waitForSelector('#grantRewardForm');
    await page.fill('#grantAmount', '0');
    await page.fill('#grantReason', 'سبب ما');
    await page.click('#grantRewardForm button[type="submit"]');
    await page.waitForSelector('#grantFormError:not([hidden])');
    assert.match(await page.textContent('#grantFormError'), /غير صفر/);
    let calls = await page.evaluate(() => window.__RPC_ARGS__ || []);
    assert.equal(calls.filter(([name]) => name === 'owner_grant_reward').length, 0);
    await page.fill('#grantAmount', '10');
    await page.fill('#grantReason', '   ');
    await page.click('#grantRewardForm button[type="submit"]');
    await page.waitForFunction(() => {
        const el = document.getElementById('grantFormError');
        return el && !el.hidden && /السبب مطلوب/.test(el.textContent || '');
    });
    calls = await page.evaluate(() => window.__RPC_ARGS__ || []);
    assert.equal(calls.filter(([name]) => name === 'owner_grant_reward').length, 0);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ④ البحث في المحافظ ───────────────────────────────────────────────── */

test('176: البحث يضيّق جدول المحافظ بالاسم أو البريد', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'rewards', fixtures176());
    await page.waitForSelector('#walletsContainer tbody tr');
    await page.fill('#walletSearch', 'user2@example.com');
    await page.waitForFunction(() => document.querySelectorAll('#walletsContainer tbody tr').length === 1);
    assert.match(await page.textContent('#walletsContainer tbody tr'), /عميل بلا محفظة/);
    await page.fill('#walletSearch', 'غير موجود');
    await page.waitForFunction(() => /لا توجد محافظ تطابق البحث/.test(document.getElementById('walletsContainer').textContent || ''));
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ⑤ فلترة السجل بمستخدم ────────────────────────────────────────────── */

test('176: فلترة السجل بمستخدم تستدعي owner_rewards_ledger بـ p_user وتعرض صفوفه وحده', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPage(browser, baseUrl, 'rewards', fixtures176());
    await page.waitForSelector('#ledgerContainer tbody tr');
    // الدالة المرشِّحة لا تعبر addInitScript (لا تُسلسَل الدوال) — تُثبَّت
    // داخل الصفحة، والبديل يقرأ window.__FIXTURES__ لحظة كل نداء.
    await page.evaluate((rows) => {
        window.__FIXTURES__.rpc.owner_rewards_ledger = (args) =>
            args?.p_user ? rows.filter(r => r.user_id === args.p_user) : rows;
    }, LEDGER_ROWS);
    await page.selectOption('#ledgerUserFilter', USER2);
    await page.waitForFunction(() => document.querySelectorAll('#ledgerContainer tbody tr').length === 1);
    assert.match(await page.textContent('#ledgerContainer tbody tr'), /منحة ترحيب/);
    const calls = await page.evaluate(() => window.__RPC_ARGS__ || []);
    const ledgerCalls = calls.filter(([name, args]) => name === 'owner_rewards_ledger' && args?.p_user === USER2);
    assert.ok(ledgerCalls.length >= 1, 'owner_rewards_ledger was not called with p_user');
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ⑥ حمولة قبل 176 ──────────────────────────────────────────────────── */

test('176: حمولة قبل 176 (الدالة غير موجودة) تعرض «غير متاحة بعد» بلا انهيار', { skip: !chromiumPath }, async () => {
    const fx = fixtures176();
    fx.rpcErrors = { owner_rewards_overview: { message: 'function public.owner_rewards_overview() does not exist', code: 'PGRST202' } };
    const { page, context, errors } = await openPage(browser, baseUrl, 'rewards', fx);
    await page.waitForFunction(() => /غير متاحة بعد/.test(document.getElementById('walletsContainer').textContent || ''));
    assert.match(await page.textContent('#walletsContainer'), /الترحيل 176/);
    assert.match(await page.textContent('#ledgerContainer'), /غير متاحة بعد/);
    assert.deepEqual(errors, []);
    await context.close();
});
