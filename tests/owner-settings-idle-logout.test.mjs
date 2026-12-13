/**
 * اختبارات زر «تجربة النافذة الآن» في إعدادات لوحة المالك
 * (owner/settings.html + assets/js/owner/pages/settings.js).
 *
 * بنيوية على النص: تشغيل DOM كامل للصفحة غير متاح هنا، فتُثبَّت الخصائص
 * التي يعتمد عليها الزر فعليًا — تحميل المكوّن مرة واحدة في موضعه، وجود
 * التبويب والقسم والزر، وربط النقر بـshowNow مع مسار غياب المكوّن.
 * سلوك النافذة نفسها مختبَر في tests/idle-logout.test.mjs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(ROOT, 'owner/settings.html'), 'utf8');
const js = readFileSync(path.join(ROOT, 'assets/js/owner/pages/settings.js'), 'utf8');

test('مكوّن خمول الجلسة محمَّل مرة واحدة بعد responsive-global.js في الـhead', () => {
    const tag = '<script type="module" src="/assets/js/idle-logout.js"></script>';
    assert.equal(html.split(tag).length - 1, 1, 'وسم تحميل المكوّن يجب أن يظهر مرة واحدة بالضبط');
    const responsiveAt = html.indexOf('<script src="/assets/responsive-global.js" defer></script>');
    const idleAt = html.indexOf(tag);
    assert.ok(responsiveAt !== -1 && idleAt > responsiveAt, 'المكوّن بعد responsive-global.js كسائر الصفحات');
    assert.ok(idleAt < html.indexOf('</head>'), 'التحميل داخل الـhead');
});

test('تبويب وقسم «خمول الجلسة» وزر التجربة موجودون في الصفحة', () => {
    assert.match(html, /data-tab="idle">خمول الجلسة<\/button>/, 'زر التبويب');
    assert.match(html, /<section class="panel owner-settings-tab" id="tab-idle"/, 'قسم التبويب');
    assert.match(html, /بعد ساعتين من عدم النشاط في كل اللوحات/, 'شرح الساعتين');
    assert.match(html, /<button type="button" class="btn btn-primary btn-sm" id="idleLogoutTestBtn">تجربة النافذة الآن<\/button>/, 'زر التجربة');
    assert.match(html, /id="idleLogoutTestStatus" role="status" aria-live="polite"/, 'سطر حالة لرسالة الغياب');
});

test('settings.js يعرف التبويب ويربط النقر بـshowNow', () => {
    assert.match(js, /SETTINGS_TABS = Object\.freeze\(\[[^\]]*'idle'/, "'idle' ضمن SETTINGS_TABS وإلا لن يظهر القسم");
    assert.match(js, /\$\('idleLogoutTestBtn'\)/, 'الوصول إلى الزر');
    assert.match(js, /btn\.addEventListener\('click'/, 'ربط النقر');
    assert.match(js, /window\.Mad3oomIdleLogout\.showNow\(\)/, 'استدعاء showNow');
    assert.match(js, /wireIdleLogoutTest\(\);/, 'الربط يُستدعى عند الإقلاع');
});

test('غياب المكوّن: إعادة تحميل ديناميكية ثم رسالة عربية، لا صمت ولا خطأ خام', () => {
    assert.match(js, /await import\('\/assets\/js\/idle-logout\.js'\)/, 'إعادة التحميل الديناميكية');
    assert.match(js, /تعذّر تحميل مكوّن خمول الجلسة\. حدّث الصفحة وحاول مرة أخرى\./, 'الرسالة العربية');
    assert.match(js, /btn\.disabled = true/, 'تعطيل الزر أثناء المحاولة');
});
