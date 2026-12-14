/**
 * توجيه بريد الموظفين إلى ex.md3.in (vercel.json + middleware.js).
 * ملف جديد لأن لا اختبار vercel قائمًا في المجموعة.
 *
 * القواعد كلها permanent:false (307) مؤقتًا حتى الإثبات الحي.
 * ثمن missing-host: أي host غير ex (mad3oom.com وwww ونطاقات
 * الشركات وpreview *.vercel.app) يحوّل /employee-mailbox.html إلى
 * ex الإنتاجي — مقصود وموثّق، والـpreview لا يعرض الصفحة محليًا.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const config = JSON.parse(read('vercel.json'));
const redirects = config.redirects || [];
const rewrites = config.rewrites || [];

const hostCond = (rule, kind) =>
    (rule[kind] || []).some((c) => c.type === 'host' && c.value === 'ex.md3.in');
const find = (source, kind) =>
    redirects.find((r) => r.source === source && hostCond(r, kind));

test('ex.md3.in: مسار الصفحة القديم يحوّل للجذر canonical', () => {
    for (const source of ['/employee-mailbox.html', '/employee-mailbox']) {
        const rule = find(source, 'has');
        assert.ok(rule, `${source} على ex بلا قاعدة`);
        assert.equal(rule.destination, '/');
        assert.equal(rule.permanent, false);
    }
});

test('أي host غير ex: مسار الصفحة يحوّل إلى ex.md3.in/', () => {
    for (const source of ['/employee-mailbox.html', '/employee-mailbox']) {
        const rule = find(source, 'missing');
        assert.ok(rule, `${source} بلا قاعدة missing-host`);
        assert.equal(rule.destination, 'https://ex.md3.in/');
        assert.equal(rule.permanent, false);
    }
});

test('ex.md3.in: كل مسار آخر عدا أصول الصفحة يحوّل لنفس المسار على mad3oom.com', () => {
    const rule = redirects.find((r) => hostCond(r, 'has') && r.source.includes(':path('));
    assert.ok(rule, 'قاعدة catch-all على ex مفقودة');
    assert.equal(rule.destination, 'https://mad3oom.com/:path*');
    assert.equal(rule.permanent, false);

    // محاكاة نمط المصدر كـregex: الالتقاط داخل :path(...)
    const pattern = rule.source.match(/:path\((.*)\)$/)[1];
    const re = new RegExp(`^/(${pattern})$`);
    const redirected = [
        '/login.html', '/admin/inbox.html', '/mcp', '/oauth/token',
        '/index.html', '/employee-mailbox-invite.html', '/favicon.ico',
        '/assets', '/styles.css/extra', '/logo.png.bak',
    ];
    for (const path of redirected) {
        assert.ok(re.test(path), `${path} يجب أن يحوّل إلى mad3oom.com`);
    }
    const served = [
        '/', // الجذر: middleware يخدم الصفحة
        '/assets/js/employee-mailbox.js', '/assets/responsive-global.css',
        '/assets/images/mad3oom-logo-384.png',
        '/styles.css', '/logo.png', '/supabase-config.js',
        '/employee-mailbox.html', '/employee-mailbox', // قاعدتا الجذر قبله
    ];
    for (const path of served) {
        assert.ok(!re.test(path), `${path} يجب أن يُخدم من ex نفسه`);
    }
});

test('قواعد التوجيه القديمة والـrewrites لم تُكسر', () => {
    for (const [source, destination] of [
        ['/chat-admin.html', '/admin/inbox.html'],
        ['/admin/chat-admin.html', '/admin/inbox.html'],
        ['/admin/relay.html', '/admin/continuity.html'],
    ]) {
        const rule = redirects.find((r) => r.source === source);
        assert.ok(rule, `${source} مفقودة`);
        assert.equal(rule.destination, destination);
        assert.equal(rule.permanent, false);
    }
    const rewriteSources = rewrites.map((r) => r.source);
    for (const source of [
        '/validation-key.txt', '/.well-known/oauth-authorization-server',
        '/.well-known/oauth-protected-resource', '/oauth/register',
        '/oauth/authorize', '/oauth/token', '/mcp',
    ]) {
        assert.ok(rewriteSources.includes(source), `rewrite ${source} مفقود`);
    }
    assert.equal(rewrites.length, 8);
    // لا rewrite لجذر / (يخسر أمام index.html) — الجذر للـmiddleware
    assert.ok(!rewriteSources.includes('/'));
});

test('middleware: جذر ex وحده يُعاد كتابته لصفحة البريد، وغيره يمر', async () => {
    // package.json بلا "type":"module" فاستيراد middleware.js مباشرة
    // يفشل في Node؛ data URL ينفّذ النص نفسه حرفيًا.
    const src = read('middleware.js');
    const mod = await import(
        `data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
    assert.equal(mod.config.matcher, '/');

    const onEx = mod.default(new Request('https://ex.md3.in/?x=1'));
    assert.equal(
        onEx.headers.get('x-middleware-rewrite'),
        'https://ex.md3.in/employee-mailbox.html?x=1');

    for (const url of [
        'https://mad3oom.com/',
        'https://www.mad3oom.com/',
        'https://company.md3.in/',
        'https://ex.md3.in/login.html', // matcher الجذر فقط أصلًا
    ]) {
        const res = mod.default(new Request(url));
        assert.equal(res.headers.get('x-middleware-rewrite'), null, url);
        assert.equal(res.headers.get('x-middleware-next'), '1', url);
    }
});
