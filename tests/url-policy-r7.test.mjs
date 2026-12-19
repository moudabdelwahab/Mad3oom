/**
 * R-7أ — سياسات URL بحسب نوع المورد (إكمال أمن P0-1).
 *
 * كل نسخة sanitizeUrl/safeUrl تُستخرج نصيًا وتُنفَّذ كما في
 * xss-regression-3b (أجسام نقية: regex/replace وURL القياسي فقط،
 * بلا شبكة/DOM/بيئة). السياسات المثبتة من الكود:
 *  - مرفقات/صور تذاكر: Supabase Storage موقّع/عام + فاتورة قديمة
 *    mad3oom.com/.online/invoice.html + داخلي. لا أي مضيف.
 *  - أفاتار forum وشعار settings: Supabase Storage + داخلي فقط.
 *  - توثيق MCP وإعلان ومدونة: https لأي مضيف (خارجي بطبيعته)،
 *    http و//host يُرقّيان إلى https، userinfo/عكسية مرفوضة.
 *  - إشعارات: داخلي .html فقط (SAN-02، بلا تغيير).
 *  - chat-logic: الدالة الميتة حُذفت (صفر مستدعين).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractFn(src, name) {
    const m = new RegExp(`(?:export\\s+)?function\\s+${name}\\s*\\(`).exec(src);
    assert.ok(m, `لا تعريف ${name}`);
    let i = src.indexOf('{', m.index);
    let depth = 0;
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}' && --depth === 0) {
            return src.slice(m.index, j + 1).replace(/^export\s+/, '');
        }
    }
    throw new Error(`جسم ${name} غير مغلق`);
}

function evalHelper(rel, name, deps = []) {
    const src = read(rel);
    // customer-dashboard تستورد escapeHtml من portal-ui (كما في 3B)
    const depSrc = rel === 'customer-dashboard.js'
        ? read('assets/js/customer/portal-ui.js') : src;
    // esc في owner مستوردة من owner-page.js:22 (سهمية لا تُستخرج كدالة)
    const parts = deps.map((d) => d === 'esc'
        ? `const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));`
        : extractFn(depSrc, d));
    parts.push(extractFn(src, name));
    return new Function(parts.join('\n') + `; return ${name};`)();
}

const SUPA = 'srnelrdpqkcntbgudyto.supabase.co';
const SIGNED = `https://${SUPA}/storage/v1/object/sign/tickets/t1/file.pdf?token=abc&download=1`;
const PUBLIC = `https://${SUPA}/storage/v1/object/public/tickets/t1/file.pdf`;

// تجاوزات مشتركة يجب أن تُرفض في كل سياسة
const UNIVERSAL_REJECT = [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)',
    'java\nscript:alert(1)', ' javascript:alert(1)', '\u0000javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>', 'data:image/png;base64,AAAA',
    'vbscript:msgbox(1)', 'file:///etc/passwd', 'blob:https://example.com/x',
    '/\\evil.example.com', '\\/evil.example.com', '\\\\evil.example.com',
    '/\\\\evil.example.com', '  /\\evil.example.com', '/\t\\evil.example.com',
    '/ /evil.example.com', 'https:\\\\evil.example.com', 'https:/\\evil.example.com',
    'ht tps://evil.example.com', 'https://example.com/a b',
    'https://example.com/"onmouseover="x', "https://example.com/'x",
    'https://mad3oom.com@evil.example.com/', 'https://user:pass@example.com/',
    '', '   ', null, undefined, 0, 123, true, {}, [],
];

const ATTACHMENT_FILES = [
    ['assets/js/admin/tickets.js', ['escapeHtml'], true],
    ['customer-dashboard.js', ['escapeHtml'], true],
    ['assets/js/owner/pages/tickets.js', ['esc'], true],
    ['assets/js/admin/dashboard.js', [], false],
    ['assets/js/admin/admin-utils.js', [], false],
];

test('R7-ATT مرفقات/صور التذاكر: تخزين Supabase وفاتورة قديمة وداخلي فقط', () => {
    for (const [rel, deps, escaped] of ATTACHMENT_FILES) {
        const fn = evalHelper(rel, 'sanitizeUrl', deps);
        // مصادر مشروعة مثبتة تبقى
        assert.notEqual(fn(SIGNED), '', `${rel}: موقّع`);
        assert.notEqual(fn(PUBLIC), '', `${rel}: عام`);
        assert.notEqual(fn('https://mad3oom.com/invoice.html?t=tok'), '', `${rel}: فاتورة 051`);
        assert.notEqual(fn('https://mad3oom.online/invoice.html?t=tok'), '', `${rel}: فاتورة 005`);
        assert.notEqual(fn('/local/path.png'), '', `${rel}: داخلي`);
        assert.notEqual(fn('./a.png'), '', `${rel}: داخلي ./`);
        // http و// للمضيف المثبت يُرقّيان إلى https لا يُرفضان ولا يمران http
        assert.ok(fn(`http://${SUPA}/storage/v1/object/public/tickets/a.pdf`).startsWith('https://'), `${rel}: ترقية http تخزين`);
        assert.ok(fn(`//${SUPA}/storage/v1/object/public/tickets/a.pdf`).startsWith('https://'), `${rel}: // تخزين خارجي صريح مرقّى`);
        assert.ok(fn('http://mad3oom.com/invoice.html?t=tok').startsWith('https://'), `${rel}: ترقية http فاتورة`);
        // أي مضيف آخر مرفوض ولو https/http// — قلب R-7
        for (const u of [
            'https://evil.example.com/file.pdf', 'http://evil.example.com/file.pdf',
            '//evil.example.com/file.pdf', 'https://storage.example.test/storage/v1/object/sign/tickets/a.pdf',
            `https://${SUPA}.evil.example.com/storage/v1/object/public/tickets/a.pdf`,
            `https://${SUPA}/rest/v1/tickets`, `https://${SUPA}:8443/storage/v1/object/public/tickets/a.pdf`,
            'https://mad3oom.com/other.html', 'https://mad3oom.com.evil.example.com/invoice.html',
            'relative/a.png', '../a.png', 'images\\logo.png', '/local path/a.png',
            ...UNIVERSAL_REJECT,
        ]) assert.equal(fn(u), '', `${rel}: يجب رفض ${JSON.stringify(u)}`);
        // عقد الناتج: لا اقتباس/مسافة/زاوية خام أبدًا؛ والمهرّب يهرّب &
        const out = fn(SIGNED);
        assert.ok(!/[\s"'<>`]/.test(out), `${rel}: ناتج بلا كسر سمة`);
        if (escaped) assert.match(out, /&amp;/, `${rel}: & مهرّبة لسياق HTML`);
        else assert.match(out, /&download=/, `${rel}: خاصية DOM تبقي & كما هي`);
    }
});

test('R7-AVA/LOGO أفاتار forum وشعار settings: تخزين Supabase وداخلي فقط', () => {
    const cases = [
        ['forum.js', ['escapeHtml'], `https://${SUPA}/storage/v1/object/public/avatars/u1/avatar-1.png`],
        ['assets/js/admin/settings.js', [], `https://${SUPA}/storage/v1/object/public/platform-assets/logo/1.png`],
    ];
    for (const [rel, deps, legit] of cases) {
        const fn = evalHelper(rel, 'sanitizeUrl', deps);
        assert.notEqual(fn(legit), '', `${rel}: مصدر مثبت`);
        assert.notEqual(fn('/assets/images/logo.png'), '', `${rel}: داخلي`);
        assert.ok(fn(legit.replace('https://', 'http://')).startsWith('https://'), `${rel}: ترقية http`);
        assert.ok(fn(legit.replace('https://', '//')).startsWith('https://'), `${rel}: // خارجي صريح مرقّى`);
        for (const u of [
            'https://example.com/a.png', 'http://example.com/a.png', '//cdn.example.com/a.png',
            'https://lh3.googleusercontent.com/a/photo', 'relative/a.png', '../a.png',
            '/local path/a.png', ...UNIVERSAL_REJECT,
        ]) assert.equal(fn(u), '', `${rel}: يجب رفض ${JSON.stringify(u)}`);
        assert.ok(!/[\s"'<>`]/.test(fn(legit)), `${rel}: ناتج بلا كسر سمة`);
    }
});

test('R7-DOCS توثيق MCP: https أي مضيف، ترقية http//، لا userinfo/عكسية/نسبي عارٍ', () => {
    const bodies = ['assets/js/admin/mcp.js', 'mcp/mcp.js']
        .map((rel) => extractFn(read(rel), 'sanitizeUrl'));
    assert.equal(bodies[1], bodies[0], 'نسختا mcp غير متطابقتين');
    for (const rel of ['assets/js/admin/mcp.js', 'mcp/mcp.js']) {
        const fn = evalHelper(rel, 'sanitizeUrl');
        for (const u of [ // بذور الكتالوج المثبتة في mcp-service.js
            'https://supabase.com/docs/guides/getting-started/mcp',
            'https://github.com/github/github-mcp-server',
            'https://developers.notion.com/guides/mcp/get-started-with-mcp',
            'https://slack.com/help/articles/messaging-with-mcp',
            'https://developers.google.com/workspace/drive/api/guides/configure-mcp-server',
            '/local/docs.html', './docs.html',
        ]) assert.notEqual(fn(u), '', `${rel}: يجب قبول ${u}`);
        assert.equal(fn('http://example.com/docs'), 'https://example.com/docs', `${rel}: ترقية http`);
        assert.equal(fn('//example.com/docs'), 'https://example.com/docs', `${rel}: // خارجي صريح مرقّى`);
        for (const u of ['relative/page.html', '../page.html', 'images\\logo.png',
            '/local path/page.html', ...UNIVERSAL_REJECT]) {
            assert.equal(fn(u), '', `${rel}: يجب رفض ${JSON.stringify(u)}`);
        }
        // عقد آمن موثق: ناتج مطبّع بلا اقتباس/مسافة/زاوية، والمصرف يهرّب
        assert.ok(!/[\s"'<>`]/.test(fn('https://example.com/?a=1&b=2')), `${rel}: ناتج مطبّع`);
        assert.match(read(rel), /href="\$\{escapeHtml\(docsUrl\)\}"/, `${rel}: المصرف يهرّب`);
    }
});

test('R7-ADS إعلان: https أي مضيف فقط، ترقية http//، لا نسبي', () => {
    const fn = evalHelper('ads-ticker.js', 'sanitizeUrl', ['escapeHtml']);
    assert.equal(fn('https://example.com/promo'), 'https://example.com/promo');
    assert.equal(fn('http://example.com/promo'), 'https://example.com/promo');
    assert.equal(fn('//example.com/promo'), 'https://example.com/promo');
    assert.match(fn('https://example.com/?a=1&b=2'), /&amp;/, 'ناتج مهرّب لinnerHTML');
    for (const u of ['/promo.html', './promo.html', 'relative/promo', ...UNIVERSAL_REJECT]) {
        assert.equal(fn(u), '', `ads: يجب رفض ${JSON.stringify(u)}`);
    }
});

const { safeUrl, renderInline, renderArticleHtml, validatePost } =
    await import('../assets/js/blog/blog-model.js');

test('R7-BLOG safeUrl: https أي مضيف، /\\evil مرفوض، mailto/tel للنص فقط', () => {
    assert.equal(safeUrl('https://mad3oom.com/x'), 'https://mad3oom.com/x');
    assert.equal(safeUrl('https://example.com/img.png'), 'https://example.com/img.png');
    assert.equal(safeUrl('http://example.com/x'), 'https://example.com/x');
    assert.equal(safeUrl('//cdn.example.com/x.png'), 'https://cdn.example.com/x.png');
    assert.equal(safeUrl('/subscriptions.html'), '/subscriptions.html');
    assert.equal(safeUrl('#سؤال'), '#سؤال');
    for (const u of ['/\\evil.example.com', '\\\\evil.example.com', '\\/evil.example.com',
        'https://mad3oom.com@evil.example.com/', 'relative/x.png', '../x.png',
        ...UNIVERSAL_REJECT.filter((u) => typeof u === 'string')]) {
        assert.equal(safeUrl(u), '', `blog: يجب رفض ${JSON.stringify(u)}`);
    }
    // mailto/tel: روابط نص فقط، لا صورة/غلاف
    assert.equal(safeUrl('mailto:a@example.com'), '');
    assert.equal(safeUrl('mailto:a@example.com', { contact: true }), 'mailto:a@example.com');
    assert.equal(safeUrl('tel:+201000000000', { contact: true }), 'tel:+201000000000');
    assert.equal(safeUrl('mailto:a@example.com"onclick="x', { contact: true }), '');
    // مصارف: رابط خارجي متنكّر بمضيف شبيه يأخذ nofollow، والداخلي لا
    assert.match(renderInline('[x](https://mad3oom.com.evil.example.com/)'), /nofollow/);
    assert.doesNotMatch(renderInline('[x](https://mad3oom.com/pricing)'), /nofollow/);
    assert.match(renderInline('[بريد](mailto:a@example.com)'), /href="mailto:a@example\.com"/);
    // صورة /\\evil في المتن لا تُرسم، والخارجية https تُرسم مهرّبة
    assert.doesNotMatch(renderArticleHtml('![x](/\\evil.example.com/a.png)'), /<img/);
    assert.match(renderArticleHtml('![x](https://example.com/a.png)'), /<img src="https:\/\/example\.com\/a\.png"/);
    // تحقق الغلاف: mailto مرفوض، https خارجي مقبول كما تعد الرسالة
    const base = { title: 'عنوان', slug: 'a-b', content: 'نص '.repeat(60) };
    assert.ok(validatePost({ ...base, cover_url: 'mailto:a@example.com' }).errors.cover_url);
    assert.ok(!validatePost({ ...base, cover_url: 'https://example.com/c.png' }).errors.cover_url);
});

test('R7-NOTIF إشعارات داخلي فقط بلا تغيير، وchat-logic الميت محذوف', () => {
    const fn = evalHelper('assets/js/admin/notifications-page.js', 'sanitizeUrl', ['escapeHtml']);
    assert.notEqual(fn('/dashboard.html?page=wallet'), '');
    assert.notEqual(fn('admin/tickets.html?ticket=123'), '');
    for (const u of ['https://example.com/x.html', '//example.com/x.html',
        '/\\example.com/x.html', 'javascript:alert(1)']) {
        assert.equal(fn(u), '', `notifications: يجب رفض ${u}`);
    }
    assert.doesNotMatch(read('assets/js/chat-logic.js'), /sanitizeUrl/,
        'chat-logic: الدالة الميتة يجب أن تكون محذوفة (صفر مستدعين)');
});

test('R7-SINKS مصارف مرفوضة لا تنتج img فارغ المصدر', () => {
    const forum = read('forum.js');
    assert.doesNotMatch(forum, /avatar_url \? `<img src="\$\{sanitizeUrl/);
    assert.match(forum, /sanitizeUrl\(thread\.author\?\.avatar_url\) \? `<img/);
    assert.match(read('assets/js/admin/tickets.js'),
        /\$\{sanitizeUrl\(ticket\.image_url\) \? `/);
});

/* ===== R-7 بقايا: مصارف مكافئة مكتشفة بعد الجولة الأولى ===== */

test('R7-REST-STORAGE أفاتار auth/account وشعار owner/subdomains: تخزين Supabase وداخلي فقط', () => {
    const cases = [
        // [ملف, تبعيات, مصدر مشروع مثبت, الناتج مهرّب؟]
        ['assets/js/admin/auth.js', ['escapeHtml'],
            `https://${SUPA}/storage/v1/object/public/avatars/u1/avatar-1.png`, true],
        ['assets/js/account/account-settings.js', [],
            `https://${SUPA}/storage/v1/object/public/avatars/u1/avatar-1.png`, false],
        ['assets/js/owner/pages/settings.js', [],
            `https://${SUPA}/storage/v1/object/public/platform-assets/logo/1.png`, false],
        ['subdomains/manage-subdomains.html', [],
            `https://${SUPA}/storage/v1/object/public/subdomain-logos/acme/logo.png?t=123`, false],
    ];
    for (const [rel, deps, legit, escaped] of cases) {
        const fn = evalHelper(rel, 'sanitizeUrl', deps);
        assert.notEqual(fn(legit), '', `${rel}: مصدر مثبت`);
        assert.notEqual(fn('/assets/images/logo.png'), '', `${rel}: داخلي/افتراضي`);
        assert.ok(fn(legit.replace('https://', 'http://')).startsWith('https://'), `${rel}: ترقية http`);
        assert.ok(fn(legit.replace('https://', '//')).startsWith('https://'), `${rel}: // خارجي صريح مرقّى`);
        for (const u of [
            'https://example.com/a.png', 'http://example.com/a.png', '//cdn.example.com/a.png',
            'https://lh3.googleusercontent.com/a/photo', 'relative/a.png', '../a.png',
            `https://${SUPA}:8443/storage/v1/object/public/avatars/a.png`,
            `https://${SUPA}/rest/v1/profiles`, '/local path/a.png', ...UNIVERSAL_REJECT,
        ]) assert.equal(fn(u), '', `${rel}: يجب رفض ${JSON.stringify(u)}`);
        assert.ok(!/[\s"'<>`]/.test(fn(legit)), `${rel}: ناتج بلا كسر سمة`);
        const withAmp = fn(`${legit}?a=1&b=2`);
        if (escaped) assert.match(withAmp, /&amp;/, `${rel}: & مهرّبة لinnerHTML`);
        else assert.match(withAmp, /&b=2/, `${rel}: مطبّع والمصرف يهرّب`);
    }
});

test('R7-REST-DOCS docs_url في providers-view وmcp-integrations: https أي مضيف وترقية http', () => {
    const bodies = ['assets/js/admin/ai/ui/providers-view.js', 'assets/js/admin/mcp-integrations.js']
        .map((rel) => extractFn(read(rel), 'sanitizeUrl'));
    assert.equal(bodies[1], bodies[0], 'نسختا docs_url غير متطابقتين');
    for (const rel of ['assets/js/admin/ai/ui/providers-view.js', 'assets/js/admin/mcp-integrations.js']) {
        const fn = evalHelper(rel, 'sanitizeUrl');
        for (const u of [ // بذور مثبتة: ترحيل 002 وكتالوج MCP
            'https://platform.openai.com/docs', 'https://docs.anthropic.com',
            'https://ai.google.dev/docs', 'https://openrouter.ai/docs',
            'https://supabase.com/docs/guides/getting-started/mcp',
            'https://github.com/github/github-mcp-server', '/local/docs.html',
        ]) assert.notEqual(fn(u), '', `${rel}: يجب قبول ${u}`);
        assert.equal(fn('http://example.com/docs'), 'https://example.com/docs', `${rel}: ترقية http`);
        assert.equal(fn('//example.com/docs'), 'https://example.com/docs', `${rel}: // مرقّى`);
        for (const u of ['relative/page.html', '../page.html', ...UNIVERSAL_REJECT]) {
            assert.equal(fn(u), '', `${rel}: يجب رفض ${JSON.stringify(u)}`);
        }
    }
});

test('R7-REST-BLOG غلاف المقال بنفس safeUrl في الرئيسي والمرتبط وog:image', () => {
    assert.equal(safeUrl('https://example.com/cover.png'), 'https://example.com/cover.png');
    assert.equal(safeUrl('http://example.com/cover.png'), 'https://example.com/cover.png');
    for (const u of ['javascript:alert(1)', 'data:image/svg+xml,<svg onload=alert(1)>',
        'https://mad3oom.com@evil.example.com/c.png', '/\\evil.example.com/c.png']) {
        assert.equal(safeUrl(u), '', `cover: يجب رفض ${u}`);
    }
    const src = read('assets/js/blog/blog-article.js');
    assert.match(src, /escapeHtml, safeUrl,/, 'safeUrl مستوردة من blog-model');
    assert.match(src, /const coverUrl = safeUrl\(post\.cover_url\);/);
    assert.match(src, /img\.src = coverUrl;/);
    assert.doesNotMatch(src, /img\.src = post\.cover_url;/, 'إسناد غلاف خام متبقٍّ');
    assert.doesNotMatch(src, /escapeHtml\(post\.cover_url\)/, 'غلاف مرتبط بالهروب وحده');
    assert.doesNotMatch(src, /absoluteUrl\(post\.cover_url\)/, 'og:image خام متبقٍّ');
});

const { safeHref } = await import('../assets/js/site-errors-model.js');

test('R7-REST-ERR safeHref: http يُرقّى https وuserinfo/تمويه مرفوض', () => {
    assert.equal(safeHref('https://mad3oom.com/x?a=1'), 'https://mad3oom.com/x?a=1');
    assert.equal(safeHref('http://mad3oom.com/x'), 'https://mad3oom.com/x');
    assert.equal(safeHref('http://wa.mad3oom.com/dashboard'), 'https://wa.mad3oom.com/dashboard');
    for (const u of [
        'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)',
        'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)',
        'https://mad3oom.com@evil.example.com/', 'https://user:pass@example.com/',
        '//evil.example.com/x', '/\\evil.example.com', 'https:\\\\evil.example.com',
        'https://example.com/a b', 'https://example.com/"onclick="x',
        '/relative/path', '', '   ', null, undefined, 123, {},
    ]) assert.equal(safeHref(u), null, `safeHref: يجب رفض ${JSON.stringify(u)}`);
});

test('R7-REST-SINKS لا مصرف خام/هروب-وحده متبقٍّ في المواضع المصلحة', () => {
    const auth = read('assets/js/admin/auth.js');
    assert.doesNotMatch(auth, /\$\{profile\.avatar_url\}/, 'auth: أفاتار خام');
    assert.match(auth, /const avatarUrl = sanitizeUrl\(profile\.avatar_url\);/);
    assert.match(auth, /\$\{escapeHtml\(initial\)\}/, 'auth: حرف أولي غير مهرّب');

    const providers = read('assets/js/admin/ai/ui/providers-view.js');
    assert.doesNotMatch(providers, /escapeHtml\(row\.docs_url\)/, 'providers: docs_url بالهروب وحده');
    assert.match(providers, /docsUrl \? ` <a href="\$\{escapeHtml\(docsUrl\)\}"/);

    const integrations = read('assets/js/admin/mcp-integrations.js');
    assert.doesNotMatch(integrations, /esc\(entry\.docs_url\)/, 'integrations: docs_url بالهروب وحده');
    assert.match(integrations, /docsUrl \? ` <a href="\$\{esc\(docsUrl\)\}"/);

    const owner = read('assets/js/owner/pages/settings.js');
    assert.doesNotMatch(owner, /esc\(s\.(logo|favicon)_url/, 'owner: شعار بالهروب وحده');
    assert.match(owner, /esc\(sanitizeUrl\(s\.logo_url\) \|\| '\/assets\/images\/logo\.png'\)/);
    assert.match(owner, /esc\(sanitizeUrl\(s\.favicon_url\) \|\| '\/assets\/images\/logo\.png'\)/);

    const sub = read('subdomains/manage-subdomains.html');
    assert.doesNotMatch(sub, /\$\{pendingLogoUrl\}/, 'subdomains: معاينة شعار خام');
    assert.doesNotMatch(sub, /escapeHtml\(item\.logo_url\)/, 'subdomains: شعار جدول بالهروب وحده');
    assert.match(sub, /pendingLogoUrl = sanitizeUrl\(item\.logo_url\) \|\| null;/);

    const account = read('assets/js/account/account-settings.js');
    assert.doesNotMatch(account, /escapeHtml\((a|res\.data)\.avatar_url\)/, 'account: أفاتار بالهروب وحده');
    assert.match(account, /const avatarUrl = sanitizeUrl\(a\.avatar_url\);/);
});
