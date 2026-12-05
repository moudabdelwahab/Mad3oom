/**
 * فحوص ساكنة على ترحيل 170 + صفحة مفاتيح المالك.
 *
 * ما تحرسه:
 *   • الصفحة: المنتهية لا تُعرض (فلتر على مستوى الاستعلام لا إخفاء CSS)،
 *     ولا pill «منتهٍ»، وKPI «موقوفة» لا «موقوفة أو منتهية»، والجدول
 *     مجمّع لكل حساب (عنوان فرعي لكل حساب).
 *   • الترحيل 170: السياسات الست بأسمائها، دالة الحذف مغلقة، مهمة pg_cron
 *     اليومية، بلا تسجيل في schema_migrations وبلا حذف سياسات.
 *   • الربط: التحقق يرفض المنتهي بـ 401، وكل وصول لاحق مربوط بـ
 *     token.user_id وحده — لا معرّف هوية يُقرأ من جسم الطلب.
 *
 * التنفيذ الفعلي (الحذف + RLS) مقيس في
 * tests/sql/api-tokens-purge-isolation-170.test.sql.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PAGE = fs.readFileSync(path.join(ROOT, 'assets/js/owner/pages/integrations.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'assets/css/owner-pages.css'), 'utf8');
const MIGRATION = fs.readFileSync(path.join(ROOT, 'migrations/170_api_tokens_expired_purge.sql'), 'utf8');
const ROLLBACK = fs.readFileSync(path.join(ROOT, 'migrations/_rollback/170_api_tokens_expired_purge.down.sql'), 'utf8');
const MCP_AUTH = fs.readFileSync(path.join(ROOT, 'supabase/functions/mcp/_shared/api-auth.ts'), 'utf8');
const WA_AUTH = fs.readFileSync(path.join(ROOT, 'supabase/functions/send-whatsapp/_shared/api-auth.ts'), 'utf8');
const MCP = fs.readFileSync(path.join(ROOT, 'supabase/functions/mcp/index.ts'), 'utf8');
const WA = fs.readFileSync(path.join(ROOT, 'supabase/functions/send-whatsapp/index.ts'), 'utf8');

/** جسم الملف بلا تعليقات — الفحوص تنظر إلى الكود لا إلى شرحه. */
function codeOnly(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter(line => !line.trim().startsWith('//'))
        .join('\n');
}

const PAGE_CODE = codeOnly(PAGE);
const MIGRATION_CODE = codeOnly(MIGRATION);

/* ── الصفحة: المنتهية لا تُعرض ─────────────────────────────────────────── */

test('قائمة المفاتيح تُفلتر المنتهية على مستوى الاستعلام لا بإخفاء CSS', () => {
    assert.match(PAGE_CODE, /\.or\('expires_at\.is\.null,expires_at\.gt\.' \+ new Date\(\)\.toISOString\(\)\)/,
        'لا يوجد فلتر انتهاء على مستوى الاستعلام في loadTokens()');
    assert.doesNotMatch(PAGE_CODE, /style\s*=\s*["'][^"']*display\s*:\s*none/,
        'إخفاء CSS بدل الفلتر');
});

test('لا pill «منتهٍ» ولا فرع منتهٍ في عرض المفاتيح', () => {
    assert.doesNotMatch(PAGE_CODE, /منتهٍ/,
        'ما زال ذكر «منتهٍ» في كود العرض (يُسمح به في التعليق فقط)');
    assert.doesNotMatch(PAGE_CODE, /expired \?/,
        'ما زال فرع expired الثلاثي في العرض');
});

test('مؤشر الموقوفة بلا «منتهية»', () => {
    assert.match(PAGE_CODE, /\['موقوفة', num\(tokens\.length - live\)/,
        'مؤشر الموقوفة ليس بالصيغة المتوقعة');
    assert.doesNotMatch(PAGE_CODE, /موقوفة أو منتهية/,
        'ما زال نص «موقوفة أو منتهية» في الصفحة');
});

/* ── الصفحة: التجميع لكل حساب ───────────────────────────────────────────── */

test('جدول المفاتيح مجمّع لكل حساب بعنوان فرعي', () => {
    assert.match(PAGE_CODE, /new Map\(\)/,
        'لا تجميع في renderTokens()');
    assert.match(PAGE_CODE, /groups\.get\(t\.user_id\)\.push\(t\)/,
        'التجميع ليس حسب user_id');
    assert.match(PAGE_CODE, /owner-group-row/,
        'لا صف عنوان مجموعة في الجدول');
    assert.match(PAGE_CODE, /scope="rowgroup"/,
        'عنوان المجموعة ليس th بـ scope=rowgroup');
    assert.match(PAGE_CODE, /colspan="7"/,
        'عنوان المجموعة لا يمتد على الأعمدة السبعة');
    assert.match(CSS, /\.owner-group-row th/,
        'لا قاعدة CSS لصف عنوان المجموعة في owner-pages.css');
});

/* ── الترحيل 170 ───────────────────────────────────────────────────────── */

test('الترحيل يوثّق السياسات الست بأسمائها', () => {
    for (const name of [
        'Admin can view all api tokens',
        'Admin can update any api token',
        'Admin can delete any api token',
        'Users can view their own api tokens',
        'Users can toggle active state of their own tokens',
        'Users can delete their own api tokens'
    ]) {
        assert.ok(MIGRATION.includes(name), `السياسة مفقودة من الترحيل: ${name}`);
    }
    assert.match(MIGRATION_CODE, /CREATE POLICY "Admin can view all api tokens"[\s\S]{0,200}?USING \(\(is_admin\(\) OR is_owner_or_super_of\(user_id\)\)\)/,
        'شرط سياسة عرض المالك لا يطابق الحي');
    assert.match(MIGRATION_CODE, /CREATE POLICY "Users can view their own api tokens"[\s\S]{0,200}?USING \(\(auth\.uid\(\) = user_id\)\)/,
        'شرط سياسة عرض الحساب لا يطابق الحي');
});

test('دالة الحذف معرّفة ومغلقة، والمهمة اليومية مسجّلة', () => {
    assert.match(MIGRATION_CODE, /CREATE OR REPLACE FUNCTION public\.purge_expired_api_tokens\(\)/,
        'دالة الحذف غير معرّفة');
    assert.match(MIGRATION_CODE, /DELETE FROM public\.api_tokens\s+WHERE expires_at IS NOT NULL AND expires_at <= now\(\)/,
        'شرط الحذف ليس المنتهية فقط');
    assert.match(MIGRATION_CODE, /REVOKE ALL ON FUNCTION public\.purge_expired_api_tokens\(\) FROM public, anon, authenticated/,
        'دالة الحذف غير مغلقة على public/anon/authenticated');
    assert.match(MIGRATION_CODE, /cron\.schedule\('api-token-expiry-purge', '7 3 \* \* \*', 'select public\.purge_expired_api_tokens\(\)'\)/,
        'مهمة pg_cron اليومية غير مسجّلة بالجدولة المتوقعة');
});

test('الترحيل لا يسجّل نفسه ولا يحذف سياسات', () => {
    // التذكير في الترويسة مسموح؛ المحظور جملة إدخال فعلية في سجل الهجرات
    assert.doesNotMatch(MIGRATION_CODE, /INSERT INTO\s+(supabase_migrations\.)?schema_migrations/i,
        'الترحيل يسجّل نفسه — التسجيل وقت التطبيق الحي فقط');
    assert.doesNotMatch(MIGRATION_CODE, /DROP POLICY/,
        'الترحيل يحذف سياسات — التوثيق إنشاء فقط إن غابت');
});

test('ملف التراجع يحذف المهمة والدالة فقط ويُبقي السياسات', () => {
    assert.match(ROLLBACK, /cron\.unschedule\(j\.jobid\) FROM cron\.job j WHERE j\.jobname = 'api-token-expiry-purge'/,
        'التراجع لا يلغي المهمة');
    assert.match(ROLLBACK, /DROP FUNCTION IF EXISTS public\.purge_expired_api_tokens\(\)/,
        'التراجع لا يحذف الدالة');
    assert.doesNotMatch(ROLLBACK, /DROP POLICY/,
        'التراجع يحذف سياسات كانت حيّة قبل الترحيل');
});

/* ── الربط: التحقق يرفض المنتهي ويربط الوصول بصاحب المفتاح ─────────────── */

test('نسختا verifyApiToken ترفضان المنتهي بـ 401', () => {
    for (const [label, src] of [['mcp', MCP_AUTH], ['send-whatsapp', WA_AUTH]]) {
        const code = codeOnly(src);
        assert.match(code, /expires_at[\s\S]{0,120}?401[\s\S]{0,60}?Token has expired|Token has expired/,
            `${label}: لا يوجد رفض 401 للمنتهي`);
    }
});

test('لا معرّف هوية يُقرأ من جسم الطلب في MCP/WhatsApp', () => {
    for (const [label, src] of [['mcp/index.ts', MCP], ['send-whatsapp/index.ts', WA]]) {
        const code = codeOnly(src);
        for (const forged of ['body.user_id', 'body.company_id', 'body.owner_id']) {
            assert.ok(!code.includes(forged), `${label} يقرأ معرّفًا قابلًا للتزوير: ${forged}`);
        }
        assert.match(code, /userId: auth\.token\.user_id/,
            `${label}: الوصول غير مربوط بـ token.user_id`);
    }
});
