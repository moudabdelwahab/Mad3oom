/**
 * اختبار عرض «إحصاءات الإدارة» (admin/stats.html) في متصفح حقيقي.
 *
 * يثبت أن الصفحة تعرض عدّادات المنصة الحقيقية من RPC ‏admin_platform_stats()‎
 * (ترحيل 174)، لا من القراءة المباشرة المقصوصة بـ RLS:
 *   - جداول الفيكسچر تحمل أرقام RLS الجزئية (جهاز واحد، جلسة واحدة،
 *     رسالتان منها رد بوت واحد — كما يراها أدمن عادي عبر السياسات)،
 *     بينما RPC يعيد الأرقام الحقيقية (4 أجهزة، 3 جلسات، 6 رسائل، ردّا بوت).
 *   - الصفحة تعرض أرقام RPC في trustedDevices/chatSessions/chatMessages/botReplies،
 *     وتستدعي rpc('admin_platform_stats') فعلًا.
 *   - العدّادات التي يراها الأدمن كاملةً أصلًا عبر سياساتها (profiles،
 *     bot_api_keys) ما زالت تُقرأ مباشرةً وتُعرض صحيحةً.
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

const CHART_STUB = `window.Chart = class {
    constructor(canvas, config) { this.data = config.data; this.options = config.options; }
    update() {} destroy() {}
};`;

function fixtures() {
    return {
        user: { id: 'admin-1', email: 'admin@test.local' },
        authUser: { id: 'admin-1', email: 'admin@test.local', profile: { id: 'admin-1', role: 'admin' } },
        tables: {
            // ما يراه الأدمن العادي مباشرةً عبر RLS: جهازه هو فقط، جلسته هو فقط،
            // ورسائله هو فقط — أرقام جزئية عمدًا، ليثبت الاختبار أن الصفحة لا تعرضها.
            profiles: [
                { id: 'admin-1', full_name: 'الأدمن', email: 'admin@test.local', role: 'admin', ban_status: 'none', two_factor_enabled: false },
                { id: 'u-2', full_name: 'مستخدم', email: 'u2@test.local', role: 'user', ban_status: 'none', two_factor_enabled: true },
                { id: 'u-3', full_name: 'مستخدم', email: 'u3@test.local', role: 'user', ban_status: 'none', two_factor_enabled: false },
                { id: 'u-4', full_name: 'مستخدم', email: 'u4@test.local', role: 'user', ban_status: 'none', two_factor_enabled: false }
            ],
            trusted_devices: [{ id: 'd-1', user_id: 'admin-1', device_name: 'admin-phone' }],
            chat_sessions: [{ id: 's-1', user_id: 'admin-1' }],
            chat_messages: [
                { id: 'm-1', sender_id: 'admin-1', is_bot_reply: false },
                { id: 'm-2', sender_id: null, is_bot_reply: true }
            ],
            bot_api_keys: [
                { id: 'k-1', status: 'active' },
                { id: 'k-2', status: 'revoked' }
            ],
            tickets: [], ticket_replies: [], user_wallets: [], user_reports: [], activity_logs: []
        },
        // الأرقام الحقيقية الكاملة كما يعيدها RPC ‏admin_platform_stats()‎ (174)
        rpc: {
            admin_platform_stats: { trusted_devices: 4, chat_sessions: 3, chat_messages: 6, bot_replies: 2 },
            has_elevated_authority: true, is_platform_owner: false, active_context: null,
            my_account_gate: { status: 'active' }
        }
    };
}

let browser, server, baseUrl;
const chromiumPath = resolveChromium();
if (!chromiumPath) console.error('SKIP: لا يوجد متصفح Chromium متاح؛ اختبارات إحصاءات الإدارة لم تُنفَّذ');

test.before(async () => {
    if (!chromiumPath) return;
    server = await startServer();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: chromiumPath });
});
test.after(async () => { await browser?.close(); server?.close(); });

async function openPage(fx) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route('**/error-tracker.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await context.route('**/chart.js', (r) => r.fulfill({ contentType: 'text/javascript', body: CHART_STUB }));
    // سكربتات الصفحة الجانبية (ودجت المحادثة والفقاعة) خارج نطاق هذا الاختبار
    await context.route('**/chat-widget.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await context.route('**/muse-bubble.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await context.route('**/responsive-global.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
    const page = await context.newPage();
    const doubleSupabase = fs.readFileSync(path.join(ROOT, 'tests/fixtures/supabase-double.js'), 'utf8')
        .replace("const chan = { on: () => chan, subscribe: () => chan, unsubscribe: () => {} };",
            "const chan = { on: (type, opts, cb) => { (window.__RT__ = window.__RT__ || []).push({ table: opts?.table, cb }); return chan; },"
            + " subscribe: (cb) => { setTimeout(() => cb && cb('SUBSCRIBED'), 0); return chan; }, unsubscribe: () => {} };");
    assert.ok(doubleSupabase.includes('__RT__'), 'مقدرتش أضيف القنوات اللحظية للبديل');
    const doubleAuth = fs.readFileSync(path.join(ROOT, 'tests/fixtures/auth-client-double.js'), 'utf8');
    await page.route('**/api-config.js', r => r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: doubleSupabase }));
    await page.route('**/auth-client.js', r => r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: doubleAuth }));
    await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
    await page.addInitScript(data => { window.__FIXTURES__ = data; try { localStorage.clear(); } catch {} }, fx);

    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`${baseUrl}/admin/stats.html`, { waitUntil: 'networkidle' });
    return { page, context, errors };
}

test('الصفحة تعرض أرقام RPC الحقيقية لا أرقام القراءة المباشرة الجزئية', async (t) => {
    if (!chromiumPath) { t.skip('لا يوجد متصفح Chromium متاح'); return; }
    const { page, context, errors } = await openPage(fixtures());
    try {
        await page.waitForFunction(() => document.getElementById('trustedDevices')?.textContent === '4', null, { timeout: 10000 });
        const text = async (id) => await page.evaluate((i) => document.getElementById(i)?.textContent, id);
        // أرقام RPC (الحقيقية) — لا أرقام الجداول الجزئية (1/1/2/1)
        assert.equal(await text('trustedDevices'), '4');
        assert.equal(await text('chatSessions'), '3');
        assert.equal(await text('chatMessages'), '6');
        assert.equal(await text('botReplies'), '2');
        // عدّادات القراءة المباشرة التي يراها الأدمن كاملةً أصلًا
        assert.equal(await text('totalUsers'), '4');
        assert.equal(await text('activeApiKeys'), '1');
        // الصفحة استدعت الـRPC فعلًا
        const rpcCalls = await page.evaluate(() => window.__RPC_CALLS__ || []);
        assert.ok(rpcCalls.includes('admin_platform_stats'), rpcCalls.join(','));
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
    }
});

test('فشل RPC يعرض شرطة صادقة بدل صفر مختلق ولا يكسر الصفحة', async (t) => {
    if (!chromiumPath) { t.skip('لا يوجد متصفح Chromium متاح'); return; }
    const fx = fixtures();
    fx.rpcErrors = { admin_platform_stats: 'هذه الإحصاءات متاحة للإدارة فقط' };
    const { page, context, errors } = await openPage(fx);
    try {
        await page.waitForTimeout(1500);
        const text = async (id) => await page.evaluate((i) => document.getElementById(i)?.textContent, id);
        assert.equal(await text('trustedDevices'), '—');
        assert.equal(await text('chatSessions'), '—');
        // القراءة المباشرة غير المتأثرة ما زالت تعمل
        assert.equal(await text('totalUsers'), '4');
        // الفشل يُسجَّل في console كما في الكود الأصلي (console.error في الـcatch)
        // لا أخطاء صفحة ولا أخطاء أخرى — فقط رسالتا فشل RPC (مستخدمون + محادثات)
        assert.equal(errors.length, 2, errors.join(' | '));
        assert.ok(errors.every(m => m.includes('هذه الإحصاءات متاحة للإدارة فقط')), errors.join(' | '));
    } finally {
        await context.close();
    }
});
