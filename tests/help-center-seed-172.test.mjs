/**
 * بذرة مركز المساعدة (الترحيل 172) + إدارة المقالات.
 *
 * يثبت:
 *   ① ساكنًا: 172 يزرع 8 مقالات بعناوينها وتصنيفاتها المعتمدة، كلها
 *      منشورة غير داخلية، بلا تسجيل ذاتي في schema_migrations،
 *      والتراجع يحذف الثمانية وحدها، والتصنيفات كلها ضمن قائمة
 *      التصنيف في admin/knowledge-base-admin.html.
 *   ② عرضًا (الأدمن): الجدول يعرض المقالات الثمانية المزروعة،
 *      والإنشاء يدرج صفًا جديدًا، والتعديل يغيّر العنوان، والحذف
 *      يصدر نداء حذف على knowledge_base — عبر بديل Supabase.
 *   ③ عرضًا (العميل): knowledge-base.html تعرض المقالات الثمانية
 *      المزروعة كبطاقات.
 *
 * حدود البديل: delete() في tests/fixtures/supabase-double.js يسجّل
 * النداء ولا يزيل الصف من الجدول عند إعادة القراءة، فاختبار الحذف
 * يثبت النداء ونص التأكيد لا اختفاء الصف.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
const MIGRATION = fs.readFileSync(path.join(ROOT, 'migrations/172_help_center_seed.sql'), 'utf8');
const ROLLBACK = fs.readFileSync(path.join(ROOT, 'migrations/_rollback/172_help_center_seed.down.sql'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'admin/knowledge-base-admin.html'), 'utf8');

/** جسم الملف بلا تعليقات — الفحوص تنظر إلى الكود لا إلى شرحه. */
function codeOnly(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter(line => !line.trim().startsWith('--') && !line.trim().startsWith('//'))
        .join('\n');
}
const MIGRATION_CODE = codeOnly(MIGRATION);

/** العناوين والتصنيفات كما زرعها 172 — تُقرأ من قسم VALUES في الترحيل
 *  وحده (قوائم المعرّفات في كتلة التحقق الذاتي لا تُحسب). */
const VALUES_SECTION = MIGRATION.slice(MIGRATION.indexOf('values'), MIGRATION.indexOf('on conflict'));
function seededArticles() {
    const rows = [];
    const re = /'a172[0-9a-f-]+',\s*'([^']+)',\s*'([^']+)'/g;
    let m;
    while ((m = re.exec(VALUES_SECTION)) !== null) rows.push({ title: m[1], category: m[2] });
    return rows;
}
const SEEDED = seededArticles();
const SEEDED_IDS = [...VALUES_SECTION.matchAll(/'(a172[0-9a-f-]+)'/g)].map(m => m[1]);

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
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

const chromiumPath = resolveChromium();
let server, baseUrl, browser;
test.before(async () => {
    if (!chromiumPath) return;
    server = await startServer();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: chromiumPath });
});
test.after(async () => { await browser?.close(); server?.close(); });

/* ── ① ساكن: البذرة ──────────────────────────────────────────────────── */

test('172 يزرع 8 مقالات بعناوينها وتصنيفاتها المعتمدة', () => {
    assert.equal(SEEDED.length, 8, `البذرة ${SEEDED.length} مقالات لا 8`);
    assert.deepEqual(SEEDED.map(a => a.title), [
        'بعد تسجيل الدخول هوصل لأنهي لوحة؟',
        'إزاي أفتح تذكرة دعم جديدة؟',
        'إزاي أتابع تذكرتي وأعرف إن فريق الدعم رد؟',
        'ما هي باقات مدعوم وأسعارها؟',
        'إيه طرق الدفع المتاحة؟',
        'إزاي أدفع بالتحويل البنكي؟',
        'إيه التجربة المجانية 3 أيام؟',
        'إزاي أتواصل مع فريق الدعم؟'
    ]);
    assert.deepEqual(SEEDED.map(a => a.category), [
        'الحساب وإدارة المستخدم',
        'التذاكر والدعم',
        'التذاكر والدعم',
        'الاشتراكات والباقات',
        'الفوترة والمدفوعات',
        'الفوترة والمدفوعات',
        'الاشتراكات والباقات',
        'التذاكر والدعم'
    ]);
    // كل مقال منشور غير داخلي بعدّاد 0 — الصيغة الحرفية للإدخال.
    assert.equal((MIGRATION.match(/'published', false, 0/g) || []).length, 8);
    // الحقائق المعتمدة حاضرة حرفيًا (T2-final): الأسعار المعتمدة، إغلاق
    // واتساب/الشاملة/المتاجر للبيع الجديد مع حفظ القائم، دفع يدوي بلا
    // بوابة ومراجعة الأحد–الخميس 9–6، البريد العام، التجربة. النص نفسه
    // الذي يكتبه ترحيل KB ‏20261225170000 حتى لا تعيد بيئة جديدة القديم.
    assert.match(MIGRATION, /الخطة المتقدمة: 1,599 ج\.م شهريًا \/ 15,990 ج\.م سنويًا/);
    assert.match(MIGRATION, /الخطة الفائقة: 2,599 ج\.م شهريًا \/ 25,990 ج\.م سنويًا/);
    assert.match(MIGRATION, /واتساب بيزنس والباقة الشاملة وباقة المتاجر مش متاحة للبيع أو التفعيل الجديد حاليًا/);
    assert.match(MIGRATION, /الاشتراكات القائمة عليها حقوقها محفوظة لحد نهاية فترتها المدفوعة/);
    assert.match(MIGRATION, /لا توجد بوابة دفع إلكترونية في مدعوم حاليًا/);
    assert.match(MIGRATION, /الأحد إلى الخميس، 9 صباحًا إلى 6 مساءً \(بتوقيت مصر\)/);
    assert.match(MIGRATION, /مفيش تفعيل تلقائي/);
    // لا أسعار/وعود قديمة في أي موضع من البذرة (تعليقاتها ضمنًا).
    assert.doesNotMatch(MIGRATION, /(?<![0-9,])(999|9,999|1,999|19,999|1,299|12,999|2,099|22,999)(?![0-9])/);
    assert.doesNotMatch(MIGRATION, /بوابة دفع إلكترونية \(داخلية\)|ساعة واحدة|مراجعة خلال ساعة/);
    assert.doesNotMatch(MIGRATION, /واتساب بيزنس:|الباقة الشاملة:|المتاجر الإلكترونية:|ضمن الخطة الفائقة/);
    assert.doesNotMatch(MIGRATION, /باقة المتاجر الإلكترونية: 500 ج\.م شهريًا \/ 5,000 ج\.م سنويًا/);
    assert.match(MIGRATION, /support@mad3oom\.com/);
    assert.match(MIGRATION, /3 أيام/);
    assert.match(MIGRATION, /إثبات تحويل/);
    // بلا تسجيل ذاتي وبلا أسعار دولار.
    assert.doesNotMatch(MIGRATION_CODE, /INSERT INTO\s+(supabase_migrations\.)?schema_migrations/i);
    assert.doesNotMatch(MIGRATION, /\$\d/);
    assert.doesNotMatch(MIGRATION, /stripe/i);
    // إعادة التطبيق آمنة.
    assert.match(MIGRATION_CODE, /on conflict \(id\) do nothing/i);
});

test('تصنيفات البذرة كلها ضمن قائمة التصنيف في صفحة الإدارة', () => {
    const selectBlock = ADMIN_HTML.match(/<select id="category"[\s\S]*?<\/select>/);
    assert.ok(selectBlock, 'لا قائمة تصنيف في صفحة الإدارة');
    const options = [...selectBlock[0].matchAll(/value="([^"]+)"/g)].map(m => m[1]);
    for (const { category } of SEEDED) {
        assert.ok(options.includes(category), `التصنيف «${category}» ليس في قائمة الإدارة`);
    }
});

test('التراجع يحذف المقالات الثمانية وحدها', () => {
    const rollbackIds = [...ROLLBACK.matchAll(/'(a172[0-9a-f-]+)'/g)].map(m => m[1]);
    assert.deepEqual([...new Set(rollbackIds)].sort(), [...new Set(SEEDED_IDS)].sort(),
        'معرّفات التراجع لا تطابق معرّفات البذرة');
    assert.doesNotMatch(codeOnly(ROLLBACK), /insert into/i, 'التراجع يُدخل صفوفًا');
    assert.match(ROLLBACK, /delete from public\.knowledge_base/i);
});

/* ── ② عرض: إدارة المقالات ──────────────────────────────────────────── */

function seedRows() {
    return SEEDED.map((a, i) => ({
        id: SEEDED_IDS[i],
        title: a.title,
        category: a.category,
        excerpt: 'مقتطف بذرة.',
        content: 'محتوى بذرة.',
        status: 'published',
        is_internal: false,
        view_count: 0,
        created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-05T10:00:00Z'
    }));
}

async function openAdmin() {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    const dbl = fs.readFileSync(path.join(ROOT, 'tests/fixtures/supabase-double.js'), 'utf8');
    await page.route('**/api-config.js', r => r.fulfill({ contentType: 'text/javascript', body: dbl }));
    await page.route('**/assets/js/admin/auth.js', r => r.fulfill({
        contentType: 'text/javascript',
        body: `export async function checkAdminAuth() { return { id: '44444444-4444-4444-8444-444444444444', email: 'admin@test' }; }`
    }));
    await page.route('**/assets/js/admin/sidebar.js', r => r.fulfill({
        contentType: 'text/javascript', body: `export function initSidebar() {}`
    }));
    await page.route('**/error-tracker.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('**/chat-widget.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('**/assets/js/muse-bubble.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
    await page.addInitScript((rows) => {
        window.__FIXTURES__ = {
            user: { id: '44444444-4444-4444-8444-444444444444', email: 'admin@test' },
            authUser: { id: '44444444-4444-4444-8444-444444444444', email: 'admin@test',
                        profile: { id: '44444444-4444-4444-8444-444444444444', role: 'admin' } },
            returnUpdatedRows: true,
            tables: { knowledge_base: rows }
        };
    }, seedRows());
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${baseUrl}/admin/knowledge-base-admin.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#articlesTableBody tr', { timeout: 10000 });
    return { page, context, errors };
}
const writes = (page) => page.evaluate(() => window.__WRITES__ || []);

test('172: جدول الإدارة يعرض المقالات الثمانية المزروعة', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openAdmin();
    const rows = page.locator('#articlesTableBody tr');
    assert.equal(await rows.count(), 8);
    const text = await page.textContent('#articlesTableBody');
    for (const { title, category } of SEEDED) {
        assert.match(text, new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `العنوان غائب: ${title}`);
        assert.ok(text.includes(category), `التصنيف غائب: ${category}`);
    }
    assert.match(text, /منشور/);
    assert.deepEqual(errors, []);
    await context.close();
});

test('172: إنشاء مقال جديد يدرج صفًا ويظهر في الجدول', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openAdmin();
    await page.click('#addArticleBtn');
    await page.waitForSelector('#articleModal.active');
    await page.fill('#title', 'مقال اختبار جديد');
    await page.selectOption('#category', 'الأمان');
    await page.fill('#excerpt', 'مقتطف اختبار.');
    await page.fill('#content', 'محتوى اختبار.');
    await page.click('#articleForm button[type="submit"]');
    await page.waitForFunction(
        () => document.querySelector('#articlesTableBody')?.textContent.includes('مقال اختبار جديد'),
        { timeout: 10000 });
    assert.equal(await page.locator('#articlesTableBody tr').count(), 9);
    const inserted = (await writes(page)).filter(w => w.op === 'insert' && w.table === 'knowledge_base');
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].row.title, 'مقال اختبار جديد');
    assert.equal(inserted[0].row.category, 'الأمان');
    assert.deepEqual(errors, []);
    await context.close();
});

test('172: تعديل مقال مزروع يملأ النموذج بقيمه ويغيّر العنوان', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openAdmin();
    await page.locator('#articlesTableBody tr', { hasText: SEEDED[1].title })
        .locator('button:has-text("تعديل")').click();
    await page.waitForSelector('#articleModal.active');
    assert.equal(await page.inputValue('#title'), SEEDED[1].title);
    assert.equal(await page.inputValue('#category'), SEEDED[1].category);
    assert.equal(await page.textContent('#modalTitle'), 'تعديل المقال');
    await page.fill('#title', 'إزاي أفتح تذكرة دعم جديدة؟ (معدّل)');
    await page.click('#articleForm button[type="submit"]');
    await page.waitForFunction(
        () => document.querySelector('#articlesTableBody')?.textContent.includes('(معدّل)'),
        { timeout: 10000 });
    const updated = (await writes(page)).filter(w => w.op === 'update' && w.table === 'knowledge_base');
    assert.equal(updated.length, 1);
    assert.match(updated[0].row.title, /معدّل/);
    assert.deepEqual(errors, []);
    await context.close();
});

test('172: حذف مقال مزروع يطلب تأكيدًا ويصدر نداء حذف', { skip: !chromiumPath }, async () => {
    const { page, context, errors } = await openAdmin();
    let dialogText = null;
    page.on('dialog', d => { dialogText = d.message(); return d.accept(); });
    await page.locator('#articlesTableBody tr', { hasText: SEEDED[0].title })
        .locator('button:has-text("حذف")').click();
    await page.waitForFunction(
        () => (window.__WRITES__ || []).some(w => w.op === 'delete' && w.table === 'knowledge_base'),
        { timeout: 10000 });
    assert.match(dialogText || '', /هل أنت متأكد من حذف هذا المقال؟/);
    const deleted = (await writes(page)).filter(w => w.op === 'delete' && w.table === 'knowledge_base');
    assert.equal(deleted.length, 1);
    assert.deepEqual(errors, []);
    await context.close();
});

/* ── ③ عرض: العميل يرى البذرة ───────────────────────────────────────── */

test('172: مركز المساعدة يعرض المقالات الثمانية المزروعة', { skip: !chromiumPath }, async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    const dbl = fs.readFileSync(path.join(ROOT, 'tests/fixtures/supabase-double.js'), 'utf8');
    const auth = fs.readFileSync(path.join(ROOT, 'tests/fixtures/auth-client-double.js'), 'utf8');
    await page.route('**/api-config.js', r => r.fulfill({ contentType: 'text/javascript', body: dbl }));
    await page.route('**/auth-client.js', r => r.fulfill({ contentType: 'text/javascript', body: auth }));
    await page.route('**/error-tracker.js', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
    await page.addInitScript((rows) => {
        window.__FIXTURES__ = {
            user: { id: '11111111-1111-1111-1111-111111111111', email: 'client@example.com' },
            authUser: { id: '11111111-1111-1111-1111-111111111111', email: 'client@example.com',
                        profile: { id: '11111111-1111-1111-1111-111111111111', full_name: 'عميل تجريبي', role: 'user' } },
            rpc: {},
            tables: {
                knowledge_base: rows,
                kb_article_feedback: [],
                suggested_questions: [],
                profiles: [{ id: '11111111-1111-1111-1111-111111111111', email: 'client@example.com', role: 'user' }],
                services: [], incidents: [], customer_sie_access: [],
                customer_service_reports: [], whatsapp_subscriptions: [], tickets: [],
                ticket_replies: [], notifications: []
            }
        };
    }, seedRows());
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${baseUrl}/knowledge-base.html`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#helpArticlesList .article-card', { timeout: 10000 });
    const cards = await page.$$('#helpArticlesList .article-card');
    assert.equal(cards.length, 8, 'عدد بطاقات المقالات غير 8');
    const body = await page.textContent('#helpArticlesList');
    for (const { title } of SEEDED) {
        assert.ok(body.includes(title), `العنوان غائب من مركز المساعدة: ${title}`);
    }
    assert.deepEqual(errors, []);
    await context.close();
});
