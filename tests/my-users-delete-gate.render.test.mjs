/**
 * زر الحذف في «مستخدميني» (admin/my-users.html) وبوابة السلطة المرتفعة
 * (إصلاح التدقيق 3): سياسة حذف profiles تشترط has_elevated_authority()
 * وحدها، فزر حذف ظاهر لأدمن غير مرتفع كان يفشل 42501 دائمًا.
 *
 * يثبت في متصفح حقيقي على بديل Supabase:
 *   ① الأدمن المرتفع يرى زر حذف مفعّلًا، وبلا ملاحظة تقييد؛
 *      والنقر عليه (بعد تأكيد الحوار) ينادي حذف profiles فعلًا.
 *   ② الأدمن غير المرتفع يرى زر الحذف معطَّلًا (disabled) مع سبب عربي
 *      ظاهر في الصفحة («الحذف متاح للأدمن المرتفع فقط»)، ولا نداء حذف
 *      يصدر عنه.
 *   ③ قائمة المستخدمين نفسها تظهر في الحالتين (الصفحة مشروعة لغير المرتفع).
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
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon'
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
    try {
        const p = chromium.executablePath();
        if (p && fs.existsSync(p)) return p;
    } catch { /* لا تنزيل افتراضي */ }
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

const ADMIN = '44444444-4444-4444-8444-444444444444';
const SUBS = [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', full_name: 'عميل أ', email: 'a@test.local', super_user_id: ADMIN, created_at: '2026-01-02T00:00:00Z' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', full_name: 'عميل ب', email: 'b@test.local', super_user_id: ADMIN, created_at: '2026-03-02T00:00:00Z' }
];

function fixtures(elevated) {
    return {
        user: { id: ADMIN, email: 'admin@test.local' },
        authUser: { id: ADMIN, email: 'admin@test.local', profile: { id: ADMIN, full_name: 'أدمن', role: 'admin', ban_status: 'none' } },
        tables: { profiles: SUBS, notifications: [], tickets: [] },
        rpc: {
            is_admin: true, is_platform_staff: true,
            has_elevated_authority: elevated, is_platform_owner: false,
            active_context: null, can_manage_central_wallet: false
        }
    };
}

let browser, server, baseUrl;
const chromiumPath = resolveChromium();
if (!chromiumPath) console.error('SKIP: لا يوجد متصفح Chromium متاح؛ اختبارات زر حذف «مستخدميني» لم تُنفَّذ');

test.before(async () => {
    if (!chromiumPath) return;
    server = await startServer();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: chromiumPath });
});
test.after(async () => { await browser?.close(); server?.close(); });

async function openMyUsers(fx) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const doubleSupabase = fs.readFileSync(path.join(ROOT, 'tests/fixtures/supabase-double.js'), 'utf8');
    const doubleAuth = fs.readFileSync(path.join(ROOT, 'tests/fixtures/auth-client-double.js'), 'utf8');
    await page.route('**/api-config.js', r => r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: doubleSupabase }));
    await page.route('**/auth-client.js', r => r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: doubleAuth }));
    await page.route('**/error-tracker.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.addInitScript(data => { window.__FIXTURES__ = data; }, fx);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.goto(`${baseUrl}/admin/my-users.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#subUsersBody .delete-btn');
    return { page, context, errors };
}

test('الأدمن المرتفع: زر حذف مفعّل، وبلا ملاحظة تقييد، والنقر يحذف فعلًا', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openMyUsers(fixtures(true));
    assert.equal(await page.locator('#subUsersBody tr').count(), 2);
    assert.equal(await page.locator('#subUsersBody .delete-btn').count(), 2);
    assert.equal(await page.locator('#subUsersBody .delete-btn').first().isDisabled(), false);
    assert.equal(await page.locator('#deleteAuthorityNote').isVisible(), false);
    await page.click('#subUsersBody .delete-btn');
    await page.waitForFunction(() => (window.__WRITES__ || []).some(w => w.op === 'delete' && w.table === 'profiles'));
    assert.deepEqual(errors, []);
    await context.close();
});

test('الأدمن غير المرتفع: زر حذف معطَّل مع سبب عربي ظاهر، ولا نداء حذف', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openMyUsers(fixtures(false));
    assert.equal(await page.locator('#subUsersBody tr').count(), 2, 'القائمة نفسها تظهر لغير المرتفع');
    assert.equal(await page.locator('#subUsersBody .delete-btn').count(), 2);
    assert.equal(await page.locator('#subUsersBody .delete-btn').first().isDisabled(), true);
    assert.equal(await page.locator('#subUsersBody .delete-btn').first().getAttribute('title'), 'الحذف متاح للأدمن المرتفع فقط');
    assert.equal(await page.locator('#deleteAuthorityNote').isVisible(), true);
    assert.match(await page.textContent('#deleteAuthorityNote'), /حذف المستخدمين متاح للأدمن المرتفع فقط/);
    assert.equal(await page.evaluate(() => (window.__WRITES__ || []).filter(w => w.op === 'delete').length), 0);
    assert.deepEqual(errors, []);
    await context.close();
});
