/**
 * R-8 — ترويسات الأمان وCSP (P0-1).
 *
 * يثبّت: vercel.json صالح، redirects/rewrites القائمة محفوظة كما هي
 * (8 + 8، لا استبدال)، الترويسات المنفّذة موجودة بقيمها، وCSP في وضع
 * Report-Only فقط (الإنفاذ يكسر inline القائم: عشرات كتل <script>
 * ومعالجات inline ومئات سمات style) بلا unsafe-eval وبلا report-uri
 * مخترع (نقطة التقارير غير موجودة بعد — تنفيذها منفصل).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const config = JSON.parse(
    readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')
);

const headerBlock = (config.headers || []).find((h) => h.source === '/(.*)');
const headers = Object.fromEntries(
    (headerBlock?.headers || []).map((h) => [h.key, h.value])
);
const csp = headers['Content-Security-Policy-Report-Only'] || '';
const directive = (name) =>
    csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(name + ' ')) || '';

test('vercel.json صالح وredirects/rewrites محفوظة بلا استبدال', () => {
    assert.equal(config.redirects.length, 8);
    assert.equal(config.rewrites.length, 8);
    // عيّنات مفتاحية من القائم: بريد ex، ومسارات OAuth/MCP إلى Supabase
    assert.ok(config.redirects.some(
        (r) => r.source === '/employee-mailbox.html' && r.destination === 'https://ex.md3.in/'));
    assert.ok(config.redirects.some(
        (r) => r.source === '/chat-admin.html' && r.destination === '/admin/inbox.html'));
    assert.ok(config.rewrites.some(
        (r) => r.source === '/mcp'
            && r.destination === 'https://srnelrdpqkcntbgudyto.supabase.co/functions/v1/mcp'));
    assert.ok(config.rewrites.some(
        (r) => r.source === '/.well-known/oauth-authorization-server'));
});

test('الترويسات المنفّذة موجودة بقيمها المضبوطة', () => {
    assert.ok(headerBlock, 'كتلة headers على /(.*) مفقودة');
    // HSTS قصير أولًا وبلا preload (لزج؛ التحقق من HTTPS كل النطاقات الفرعية قبل التمديد)
    assert.equal(headers['Strict-Transport-Security'], 'max-age=86400; includeSubDomains');
    assert.ok(!headers['Strict-Transport-Security'].includes('preload'));
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
    // إطار الإدارة/المعاينة نفس الأصل مشروع؛ التأطير الخارجي ممنوع
    assert.equal(headers['X-Frame-Options'], 'SAMEORIGIN');
});

test('Permissions-Policy: الميزات المستعملة فعلًا فقط', () => {
    const pp = headers['Permissions-Policy'] || '';
    // مستعملة في الكود: ميكروفون (تسجيل صوتي)، موقع (تسجيل الدخول)،
    // دفع Pi، حافظة كتابة، تشغيل تلقائي داخل إطارات الإدارة
    for (const allowed of ['microphone=(self)', 'geolocation=(self)', 'payment=(self)',
        'clipboard-write=(self)', 'autoplay=(self)']) {
        assert.ok(pp.includes(allowed), `مفقود: ${allowed}`);
    }
    for (const denied of ['camera=()', 'clipboard-read=()', 'usb=()',
        'bluetooth=()', 'serial=()', 'interest-cohort=()']) {
        assert.ok(pp.includes(denied), `مفقود: ${denied}`);
    }
});

test('CSP Report-Only فقط — لا إنفاذ ولا نقطة تقارير مخترعة', () => {
    assert.ok(csp.length > 0, 'Content-Security-Policy-Report-Only مفقودة');
    assert.equal(headers['Content-Security-Policy'], undefined,
        'CSP منفّذة موجودة رغم inline القائم');
    assert.ok(!csp.includes('report-uri') && !csp.includes('report-to'),
        'نقطة تقارير مخترعة — لا توجد نقطة csp-report بعد');
});

test('CSP لا تسمح unsafe-eval ولا wildcard في script-src', () => {
    assert.ok(!csp.includes('unsafe-eval'));
    const scriptSrc = directive('script-src');
    assert.ok(scriptSrc && !scriptSrc.includes('*'), scriptSrc);
    // المصادر الخارجية المثبتة من الكود فقط
    for (const host of ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com',
        'https://challenges.cloudflare.com', 'https://sdk.minepi.com',
        'https://wa.mad3oom.com']) {
        assert.ok(scriptSrc.includes(host), `script-src ينقصه ${host}`);
    }
});

test('CSP: توجيهات الإغلاق الأساسية والمصادر الموثقة', () => {
    assert.equal(directive('default-src'), "default-src 'self'");
    assert.equal(directive('object-src'), "object-src 'none'");
    assert.equal(directive('base-uri'), "base-uri 'self'");
    assert.equal(directive('frame-ancestors'), "frame-ancestors 'self'");
    assert.equal(directive('form-action'), "form-action 'self'");
    assert.equal(directive('worker-src'), "worker-src 'self'");
    assert.ok(directive('style-src').includes('https://fonts.googleapis.com'));
    assert.ok(directive('font-src').includes('https://fonts.gstatic.com'));
    assert.ok(directive('frame-src').includes('https://challenges.cloudflare.com'));
    const connect = directive('connect-src');
    for (const host of ['https://srnelrdpqkcntbgudyto.supabase.co',
        'wss://srnelrdpqkcntbgudyto.supabase.co', 'https://wa.mad3oom.com',
        'https://api.ipify.org', 'https://ipapi.co']) {
        assert.ok(connect.includes(host), `connect-src ينقصه ${host}`);
    }
});
