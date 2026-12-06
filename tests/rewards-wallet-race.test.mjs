/**
 * فحوص ساكنة على مسار محفظة المكافآت الذرّي (175).
 *
 * السباق الأصلي: getUserWallet() كان يقرأ بـ .single() ثم يُدرج عند غياب
 * الصف؛ نافذتان لنفس المستخدم تُدرجان معًا فيصطدم الثاني بـ 23505 ويعيد
 * PostgREST ‏406. الإصلاح: نداء RPC واحد (get_or_create_user_wallet) يفعل
 * الإدراج والقراءة ذرّيًا على الخادم. هذه الفحوص تثبت من المصدر أن مسار
 * الإدراج المباشر من العميل اختفى، وأن النداء الذرّي هو المستعمل.
 * السلوك التنفيذي (صف واحد تحت تزامن حقيقي) مثبَت في
 * tests/sql/rewards-wallet-race.test.sql.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'rewards-service.js'), 'utf8');

/** جسم الملف بلا تعليقات — الفحوص يجب أن تنظر إلى الكود لا إلى شرحه. */
function codeOnly(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter(line => !line.trim().startsWith('//'))
        .join('\n');
}

const CODE = codeOnly(SRC);

test('getUserWallet ينشئ المحفظة عبر الدالة الذرّية لا بقراءة ثم إدراج', () => {
    assert.match(CODE, /rpc\(['"]get_or_create_user_wallet['"]/,
        'getUserWallet لا يستدعي get_or_create_user_wallet');
    assert.match(CODE, /p_user_id:\s*userId/,
        'النداء لا يمرّر معرّف المستخدم كـ p_user_id');
});

test('لا إدراج مباشر في user_wallets من العميل — مصدر السباق 23505', () => {
    assert.doesNotMatch(CODE, /\.from\(['"]user_wallets['"]\)\s*\.\s*insert\(/,
        'ما زال في الملف إدراج مباشر في user_wallets يتصادم تحت التزامن');
});

test('لا .single() على مسار المحفظة — مصدر خطأ 406 عند التعارض', () => {
    const walletSection = CODE.slice(CODE.indexOf('getUserWallet'), CODE.indexOf('submitReport'));
    assert.doesNotMatch(walletSection, /\.single\(\)/,
        'ما زال .single() في مسار المحفظة: التعارض يعيد 406 بدل الصف');
});

test('createUserWallet يفوض للدالة الذرّية نفسها لا لإدراج مستقل', () => {
    const fn = CODE.slice(CODE.indexOf('export async function createUserWallet'),
        CODE.indexOf('export async function submitReport'));
    assert.match(fn, /rpc\(['"]get_or_create_user_wallet['"]/,
        'createUserWallet لا يفوض لـ get_or_create_user_wallet');
    assert.doesNotMatch(fn, /\.insert\(/,
        'createUserWallet ما زال يُدرج مباشرةً');
});

test('ترحيلة 175 تحوي الإدراج الذرّي والبوابات نفسها المثبتة في الاختبار', () => {
    const mig = fs.readFileSync(
        path.join(ROOT, 'migrations/175_rewards_wallet_get_or_create.sql'), 'utf8');
    assert.match(mig, /ON CONFLICT \(user_id\) DO NOTHING/,
        'الترحيلة بلا ON CONFLICT على user_id');
    assert.match(mig, /p_user_id <>\s*auth\.uid\(\)/,
        'الترحيلة بلا فحص أن المنادي هو صاحب المحفظة');
    assert.match(mig, /account_is_active\(\)/,
        'الترحيلة بلا بوابة الحساب النشط');
    assert.match(mig, /SECURITY DEFINER/i,
        'الدالة ليست SECURITY DEFINER');
    assert.doesNotMatch(mig, /UPDATE public\.user_wallets SET/,
        'الدالة تعدّل أرصدة قائمة — دورها الإنشاء فقط');
});
