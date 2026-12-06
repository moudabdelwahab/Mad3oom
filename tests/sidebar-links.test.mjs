/**
 * فحوص ساكنة على روابط المكونات المشتركة (assets/components/).
 *
 * المكونات المشتركة تُحمَّل بالجلب داخل صفحات من أعماق مختلفة (الجذر
 * و/admin/ وغيرها)، فأي href نسبي ينكسر حسب الصفحة الحاملة: مثالًا
 * href="admin/notifications.html" يعمل من الجذر لكنه يصير
 * /admin/admin/notifications.html من أي صفحة داخل /admin/.
 * القاعدة: كل رابط تنقّل في مكون مشترك مطلق (يبدأ بـ /) أو خارجي
 * أو مرساة (#) — لا روابط نسبية أبدًا.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const COMPONENTS = path.join(ROOT, 'assets/components');

const FILES = fs.readdirSync(COMPONENTS)
    .filter(f => f.endsWith('.html'))
    .sort();

test('مكونات مشتركة موجودة للفحص', () => {
    assert.ok(FILES.length > 0, 'لا ملفات html في assets/components/');
});

for (const file of FILES) {
    test(`${file}: لا روابط href نسبية`, () => {
        const html = fs.readFileSync(path.join(COMPONENTS, file), 'utf8');
        const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map(m => m[1]);
        const relative = hrefs.filter(h =>
            h !== '' &&
            !h.startsWith('/') &&
            !h.startsWith('#') &&
            !/^[a-z][a-z0-9+.-]*:/i.test(h));
        assert.deepEqual(relative, [],
            `روابط نسبية تنكسر من صفحات متداخلة: ${relative.join(', ')}`);
    });
}

test('رابط «عرض كل الإشعارات» في الشريط الجانبي مطلق', () => {
    const html = fs.readFileSync(path.join(COMPONENTS, 'sidebar.html'), 'utf8');
    assert.match(html, /href="\/admin\/notifications\.html"[^>]*data-i18n="nav_view_all"/,
        'رابط عرض كل الإشعارات ليس /admin/notifications.html');
    assert.doesNotMatch(html, /href="admin\/notifications\.html"/,
        'ما زال الرابط النسبي admin/notifications.html موجودًا');
});
