/**
 * إزالة Stripe من payment.html — بلا واجهة ولا نداء ولا أسعار بالدولار.
 *
 * يثبت:
 *   ① ساكنًا: payment.html بلا أي ذكر لـ Stripe، وبلا نداء
 *      نداء الدفع القديم (functions/v1)، وبلا priceId/processPayment،
 *      وبلا أسعار $15/$150 — وبلا أي نداء checkout قديم في أي ملف
 *      كود بالمستودع.
 *   ② عرضًا: الملخص يعرض السعر الحي بالجنيه من subscription_plans
 *      (شهري/سنوي)، ووسيلة الدفع الوحيدة تحويل يدوي (bank_transfer)،
 *      والزر ينقل لصفحة الاشتراكات حيث الطلب اليدوي الحي.
 *   ③ عرضًا: خطة غير معروفة لا تخترع سعرًا — نص احتياطي صريح.
 *   ④ عرضًا: لا أي طلب شبكة إلى نداء الدفع القديم أو functions/v1.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const PAGE = fs.readFileSync(path.join(ROOT, 'payment.html'), 'utf8');

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon'
};
function startServer() {
    const server = http.createServer((req, res) => {
        const urlPath = decodeURIComponent(req.url.split('?')[0]);
        const filePath = path.join(ROOT, urlPath === '/' ? '/index.html' : urlPath);
        if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            res.writeHead(404); res.end('not found'); return;
        }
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

/** جسم الملف بلا تعليقات — الفحوص تنظر إلى الكود لا إلى شرحه. */
function codeOnly(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter(line => !line.trim().startsWith('//'))
        .join('\n');
}
const PAGE_CODE = codeOnly(PAGE);
// النداء القديم مبني ديناميكيًا عمدًا: لو كُتب حرفيًا هنا لالتقطه فحص
// المسح نفسه في هذا الملف.
const CHECKOUT_CALL = new RegExp('stripe' + '-' + 'checkout');

// الأسعار الحية كما في subscription_plans (تُقرأ من الصفحة عبر REST).
const PLANS = {
    support: { key: 'support', name_ar: 'الخطة المتقدمة', price_monthly: 999, price_yearly: 9999 },
    ultimate: { key: 'ultimate', name_ar: 'الخطة الفائقة', price_monthly: 1999, price_yearly: 19999 },
    whatsapp: { key: 'whatsapp', name_ar: 'واتساب بيزنس', price_monthly: 1299, price_yearly: 12999 },
    bundle: { key: 'bundle', name_ar: 'الباقة الشاملة', price_monthly: 2099, price_yearly: 22999 }
};

const chromiumPath = resolveChromium();
let server, baseUrl, browser;
test.before(async () => {
    if (!chromiumPath) return;
    server = await startServer();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: chromiumPath });
});
test.after(async () => { await browser?.close(); server?.close(); });

async function openPayment(query) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    const requests = [];
    page.on('request', r => requests.push(r.url()));
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.route('**/supabase-config.js', r => r.fulfill({
        contentType: 'text/javascript; charset=utf-8',
        body: `export const SUPABASE_CONFIG = { url: 'https://test.supabase.co', anonKey: 'test-anon-key' };`
    }));
    await page.route('**/rest/v1/subscription_plans**', r => {
        const url = new URL(r.request().url());
        const key = url.searchParams.get('key')?.replace(/^eq\./, '');
        const row = PLANS[key];
        return r.fulfill({
            contentType: 'application/json',
            body: JSON.stringify(row ? [row] : [])
        });
    });
    await page.route('**/error-tracker.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
    await page.goto(`${baseUrl}/payment.html${query}`, { waitUntil: 'networkidle' });
    // الملخص يُملأ بعد جلب السعر — انتظر خروج «…» من الإجمالي.
    await page.waitForFunction(
        () => document.getElementById('totalAmount')?.textContent !== '…',
        { timeout: 10000 });
    return { page, context, errors, requests };
}

/* ── ① ساكن: بلا Stripe وبلا أسعار دولار ─────────────────────────────── */

test('payment.html بلا Stripe وبلا نداء checkout وبلا أسعار بالدولار', () => {
    assert.doesNotMatch(PAGE_CODE, /stripe/i, 'ما زال ذكر Stripe في كود الصفحة');
    assert.doesNotMatch(PAGE_CODE, CHECKOUT_CALL, 'ما زال نداء الدفع القديم');
    assert.doesNotMatch(PAGE_CODE, /functions\/v1\//, 'ما زال نداء Edge Function للدفع');
    assert.doesNotMatch(PAGE_CODE, /processPayment/, 'ما زالت دالة processPayment');
    assert.doesNotMatch(PAGE_CODE, /priceId/, 'ما زال priceId (مدخل Stripe)');
    assert.doesNotMatch(PAGE_CODE, /loadingOverlay/, 'ما زالت طبقة تحويل Stripe');
    assert.doesNotMatch(PAGE_CODE, /\$15|\$150/, 'ما زالت الأسعار المكتوبة $15/$150');
    assert.doesNotMatch(PAGE_CODE, /\$\d/, 'ما زال أي مبلغ بالدولار في الكود');
    assert.match(PAGE_CODE, /data-method="bank_transfer"/, 'لا بطاقة تحويل يدوي');
    assert.match(PAGE_CODE, /goToSubscriptions/, 'لا انتقال لصفحة الاشتراكات');
    assert.match(PAGE_CODE, /subscription_plans/, 'السعر لا يُقرأ من subscription_plans الحي');
});

test('لا نداء الدفع القديم في أي ملف كود بالمستودع', () => {
    const SKIP = new Set(['node_modules', '.git']);
    const hits = [];
    (function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (SKIP.has(entry.name)) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { walk(full); continue; }
            if (!/\.(html|js|mjs|ts|sql|json)$/.test(entry.name)) continue;
            if (fs.readFileSync(full, 'utf8').includes(CHECKOUT_CALL.source.replace(/\\/g, ''))) hits.push(path.relative(ROOT, full));
        }
    })(ROOT);
    assert.deepEqual(hits, [], `نداء الدفع القديم ما زال في: ${hits.join(', ')}`);
});

/* ── ② عرض: سعر حي بالجنيه + تحويل يدوي وحده ─────────────────────────── */

test('شهري: الإجمالي 999 ج.م للخطة المتقدمة، ووسيلة الدفع تحويل يدوي وحده', { skip: !chromiumPath }, async () => {
    const { page, context, errors, requests } = await openPayment('?plan=support&period=monthly');
    assert.equal(await page.textContent('#totalAmount'), '999 ج.م');
    assert.equal(await page.textContent('#selectedPlan'), 'الخطة المتقدمة');
    assert.equal(await page.textContent('#selectedPeriod'), 'شهري');
    const cards = page.locator('.method-card');
    assert.equal(await cards.count(), 1);
    assert.equal(await cards.nth(0).getAttribute('data-method'), 'bank_transfer');
    assert.equal(await page.locator('.method-card[data-method="stripe"]').count(), 0);
    assert.match(await page.textContent('#payButton'), /صفحة الاشتراكات/);
    assert.match(await page.textContent('body'), /إثبات تحويل/);
    assert.ok(!requests.some(u => CHECKOUT_CALL.test(u) || u.includes('functions/v1')),
        `طلب دفع قديم: ${requests.filter(u => u.includes('stripe') || u.includes('functions/v1')).join(', ')}`);
    assert.deepEqual(errors, []);
    await context.close();
});

test('سنوي: الإجمالي 19,999 ج.م للخطة الفائقة', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPayment('?plan=ultimate&period=yearly');
    assert.equal(await page.textContent('#totalAmount'), '19,999 ج.م');
    assert.equal(await page.textContent('#selectedPlan'), 'الخطة الفائقة');
    assert.equal(await page.textContent('#selectedPeriod'), 'سنوي');
    assert.deepEqual(errors, []);
    await context.close();
});

test('زر الدفع ينقل لصفحة الاشتراكات حيث الطلب اليدوي الحي', { skip: !chromiumPath }, async () => {
    const { page, context } = await openPayment('?plan=support&period=monthly');
    await Promise.all([
        page.waitForURL('**/subscriptions.html', { timeout: 10000 }),
        page.click('#payButton')
    ]);
    assert.ok(page.url().includes('/subscriptions.html'), `لم ينتقل للاشتراكات: ${page.url()}`);
    await context.close();
});

/* ── ③ عرض: خطة غير معروفة بلا سعر مخترَع ────────────────────────────── */

test('خطة غير معروفة: نص احتياطي صريح بدل سعر مخترَع', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openPayment('?plan=nope&period=monthly');
    assert.equal(await page.textContent('#totalAmount'), 'يُعرض السعر الحالي في صفحة الاشتراكات');
    assert.deepEqual(errors, []);
    await context.close();
});

test('لا تمرير أفقي على الجوال', { skip: !chromiumPath }, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.route('**/supabase-config.js', r => r.fulfill({
        contentType: 'text/javascript; charset=utf-8',
        body: `export const SUPABASE_CONFIG = { url: 'https://test.supabase.co', anonKey: 'test-anon-key' };`
    }));
    await page.route('**/rest/v1/subscription_plans**', r => r.fulfill({
        contentType: 'application/json', body: JSON.stringify([PLANS.support])
    }));
    await page.route('**/error-tracker.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.goto(`${baseUrl}/payment.html?plan=support&period=monthly`, { waitUntil: 'networkidle' });
    await page.waitForFunction(
        () => document.getElementById('totalAmount')?.textContent !== '…',
        { timeout: 10000 });
    const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `تمرير أفقي ${overflow}px عند 390px`);
    await context.close();
});
