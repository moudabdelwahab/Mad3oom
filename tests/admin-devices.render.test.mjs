/**
 * صفحة «إدارة أجهزة العملاء» (admin-manage-customer-devices.html) بعد
 * الترحيل 173 (إصلاح التدقيق 5): سياسات trusted_devices كانت بلا استثناء
 * إداري، فاستعلام الصفحة كان يرجع صفر صفوف لكل أدمن.
 *
 * يثبت في متصفح حقيقي على بديل Supabase أن الأدمن يرى صفوف أجهزة عملاء
 * آخرين (الاسم والبريد والجهاز وزر الحذف)، وأن زر الحذف ينادي حذف
 * trusted_devices فعلًا. إنفاذ RLS نفسه (أدمن يقرأ/يحذف، غير أدمن لا)
 * مقيس في tests/sql/173-admin-trusted-devices.test.sql.
 *
 * ملاحظة: الصفحة تحمّل sidebar.js كسكربت كلاسيكي رغم أنه وحدة ES (imports)
 * فيفشل تحميله في الإنتاج كما هنا — يُستبدل ببديل فارغ في الاختبار،
 * فالشريط الجانبي خارج نطاق هذا الإصلاح.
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
const DEVICES = [
    { id: 'd0000001-0001-4001-8001-000000000001', user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      device_name: 'iPhone 15', last_login: '2026-12-01T10:00:00Z',
      profiles: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', full_name: 'عميل أ', email: 'a@test.local' } },
    { id: 'd0000002-0002-4002-8002-000000000002', user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      device_name: 'Chrome على ويندوز', last_login: '2026-12-02T10:00:00Z',
      profiles: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', full_name: 'عميل ب', email: 'b@test.local' } }
];

function fixtures() {
    return {
        user: { id: ADMIN, email: 'admin@test.local' },
        authUser: { id: ADMIN, email: 'admin@test.local', profile: { id: ADMIN, full_name: 'أدمن', role: 'admin', ban_status: 'none' } },
        tables: { trusted_devices: DEVICES, profiles: [], notifications: [], tickets: [] },
        rpc: {
            is_admin: true, is_platform_staff: true,
            has_elevated_authority: false, is_platform_owner: false,
            active_context: null, can_manage_central_wallet: false
        }
    };
}

let browser, server, baseUrl;
const chromiumPath = resolveChromium();
if (!chromiumPath) console.error('SKIP: لا يوجد متصفح Chromium متاح؛ اختبارات صفحة الأجهزة لم تُنفَّذ');

test.before(async () => {
    if (!chromiumPath) return;
    server = await startServer();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: chromiumPath });
});
test.after(async () => { await browser?.close(); server?.close(); });

async function openDevices(fx) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const doubleSupabase = fs.readFileSync(path.join(ROOT, 'tests/fixtures/supabase-double.js'), 'utf8');
    await page.route('**/api-config.js', r => r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: doubleSupabase }));
    await page.route('**/error-tracker.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('**/assets/js/admin/sidebar.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.addInitScript(data => { window.__FIXTURES__ = data; }, fx);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.goto(`${baseUrl}/admin-manage-customer-devices.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.device-row');
    return { page, context, errors };
}

test('الأدمن يرى أجهزة عملاء آخرين مع زر حذف يعمل', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openDevices(fixtures());
    assert.equal(await page.locator('.device-row').count(), 2);
    const text = await page.textContent('#devicesListContainer');
    assert.match(text, /عميل أ/);
    assert.match(text, /a@test\.local/);
    assert.match(text, /iPhone 15/);
    assert.match(text, /عميل ب/);
    assert.equal(await page.locator('.device-row button.btn-danger').count(), 2);
    await page.click('.device-row button.btn-danger');
    await page.waitForFunction(() => (window.__WRITES__ || []).some(w => w.op === 'delete' && w.table === 'trusted_devices'));
    assert.deepEqual(errors, []);
    await context.close();
});
