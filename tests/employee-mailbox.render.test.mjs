/**
 * فحوص ساكنة على واجهة بريد الموظف (الفرونت إند فقط).
 *
 * على نمط tests/emp-activity-static.test.mjs: قراءة الملفات من القرص
 * والإثبات من النص نفسه، بلا متصفح وبلا دوال خلفية منشورة.
 * العقد الخلفي (mailbox-admin / mailbox-invite-accept / mailbox-login /
 * mailbox-api) غير منشور بعد، فلا اختبار هنا ينادي أي دالة حقيقية.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/** جسم الملف بلا تعليقات — الفحوص تنظر إلى الكود لا إلى شرحه. */
function codeOnly(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((line) => !line.trim().startsWith('//'))
        .join('\n');
}

const EMP_HTML = read('employee-mailbox.html');
const EMP_JS = codeOnly(read('assets/js/employee-mailbox.js'));
const EMP_JS_RAW = read('assets/js/employee-mailbox.js');
const INVITE_HTML = read('employee-mailbox-invite.html');
const INVITE_JS = codeOnly(read('assets/js/employee-mailbox-invite.js'));
const ADMIN_HTML = read('admin/employee-mailboxes.html');
const ADMIN_JS = codeOnly(read('assets/js/admin/employee-mailboxes.js'));
const ADMIN_MAILBOX_HTML = read('admin/mailbox.html');

function assertIds(html, ids, label) {
    for (const id of ids) {
        assert.ok(html.includes(`id="${id}"`), `${label}: العنصر #${id} مفقود`);
    }
}

/* ── صفحة بريد الموظف: العناصر المطلوبة ─────────────────────────────── */

test('صفحة بريد الموظف: العرضان وعناصر الدخول والبريد كلها موجودة', () => {
    assertIds(EMP_HTML, [
        'loginView', 'loginForm', 'loginEmail', 'loginPassword', 'loginError', 'loginSubmit',
        'mailboxView', 'employeeDisplayName', 'employeeEmail', 'logoutBtn',
        'statUnread', 'statInbox', 'statSent', 'recentList',
        'tabInbound', 'tabOutbound', 'inboundBadge',
        'mailList', 'mailListCount', 'refreshBtn', 'mailDetail', 'composeBtn',
        'changePasswordForm', 'currentPassword', 'newPassword', 'confirmPassword',
        'changePasswordBtn', 'changePasswordStatus', 'toast',
    ], 'employee-mailbox.html');
    assert.match(EMP_HTML, /نسيت كلمة المرور؟ اطلب رابطًا جديدًا من الأدمن/,
        'تلميح نسيان كلمة المرور مفقود');
    assert.match(EMP_HTML, /<html lang="ar" dir="rtl">/, 'الصفحة ليست عربية RTL');
    assert.match(EMP_HTML, /رسالة جديدة/, 'زر إنشاء رسالة مفقود');
});

test('صفحة بريد الموظف: مستقلة تمامًا — بلا api-config.js وبلا عميل Supabase', () => {
    for (const [name, src] of [['employee-mailbox.html', EMP_HTML], ['employee-mailbox-invite.html', INVITE_HTML]]) {
        assert.doesNotMatch(src, /api-config\.js/, `${name} يستورد api-config.js`);
        assert.doesNotMatch(src, /sidebar-container/, `${name} فيه شريط أدمن`);
    }
    assert.doesNotMatch(EMP_JS, /api-config\.js/, 'كود الموظف يستورد api-config.js');
    assert.doesNotMatch(EMP_JS, /supabase\.auth/, 'كود الموظف يستخدم supabase.auth');
    assert.doesNotMatch(EMP_JS, /supabase\.functions\.invoke/, 'كود الموظف يستخدم supabase.functions.invoke');
    assert.doesNotMatch(EMP_JS, /mailbox-admin/, 'كود الموظف ينادي دالة الأدمن');
    assert.match(EMP_JS, /import \{ SUPABASE_CONFIG \} from '\/supabase-config\.js'/,
        'كود الموظف لا يستورد SUPABASE_CONFIG من supabase-config.js');
});

test('صفحة بريد الموظف: كل الطلبات fetch إلى دوال mailbox-* فقط', () => {
    for (const fn of ['mailbox-login', 'mailbox-api']) {
        // الاسم قد يظهر حرفيًا ('mailbox-login') أو داخل قالب (`${FN_BASE}mailbox-api`)؛
        // الحلقة التالية تضبط أن كل استدعاء عبر FN_BASE هو لدالة mailbox-* فقط.
        assert.ok(EMP_JS.includes(fn), `كود الموظف لا ينادي ${fn}`);
    }
    const called = [...EMP_JS.matchAll(/\$\{FN_BASE\}([a-z-]+)/g)].map((m) => m[1]);
    assert.ok(called.length > 0, 'لا يوجد أي استدعاء دالة في كود الموظف');
    for (const fn of called) {
        assert.ok(fn.startsWith('mailbox-'), `استدعاء دالة خارج عقد البريد: ${fn}`);
    }
    assert.doesNotMatch(EMP_JS, /send-ticket-email|get-attachment-url/,
        'كود الموظف ينادي دوالًا خارج عقد بريد الموظف');
    assert.match(EMP_JS, /\/functions\/v1\//, 'قاعدة الدوال ليست functions/v1');
});

test('صفحة بريد الموظف: جلسة صندوق البريد في localStorage، والـ 401 يمسحها', () => {
    assert.match(EMP_JS, /mad3oom-mailbox-session/, 'مفتاح توكن الجلسة مفقود');
    assert.match(EMP_JS, /mad3oom-mailbox-email/, 'مفتاح بريد الجلسة مفقود');
    assert.match(EMP_JS, /invalid_session/, 'معالجة invalid_session مفقودة');
    const clear = EMP_JS.match(/function clearSession\(\)[\s\S]*?\n\}/);
    assert.ok(clear, 'دالة clearSession مفقودة');
    assert.match(clear[0], /removeItem\(SESSION_KEY\)/, 'مسح التوكن مفقود');
    assert.match(clear[0], /removeItem\(EMAIL_KEY\)/, 'مسح البريد مفقود');
    assert.match(EMP_JS, /handleLogin|loadDashboard|loadEmails|renderList|selectEmail|renderDetail|sendQuickReply|renderComposeForm|sendCompose|handleChangePassword|handleLogout|showToast/,
        'أسماء الدوال الأساسية مفقودة');
});

test('صفحة بريد الموظف: سلوك صندوق الأدمن منسوخ — شارة وتحديث تلقائي وهيكل iframe', () => {
    assert.match(EMP_JS, /setInterval\([\s\S]*?30000/, 'التحديث التلقائي كل 30 ثانية مفقود');
    assert.match(EMP_JS, /inboundBadge/, 'شارة الوارد مفقودة');
    assert.match(EMP_JS, /currentDirection === 'inbound' && !selectedEmailId/,
        'قاعدة التحديث (وارد فقط وبلا رسالة مختارة) مفقودة');
    assert.match(EMP_JS, /setAttribute\('sandbox', 'allow-same-origin'\)/,
        'sandbox الـ iframe مفقود');
    assert.match(EMP_JS, /iframe\.srcdoc =/, 'srcdoc لا يُضبط كـ property');
    assert.match(EMP_JS, /initialsFromEmail|formatRelativeTime|statusPill|renderSkeleton/,
        'دوال العرض المنسوخة من صندوق الأدمن مفقودة');
    assert.match(EMP_JS, /download_attachment/, 'تحميل المرفقات مفقود');
    assert.match(EMP_JS, /window\.open\(data\.download_url/, 'فتح رابط التنزيل مفقود');
});

test('صفحة بريد الموظف: الرد السريع للوارد فقط، بموضوع «رد:»', () => {
    assert.match(EMP_JS, /email\.direction === 'inbound'/, 'تمييز الوارد مفقود');
    assert.match(EMP_JS, /isInbound \?/, 'صندوق الرد غير مشروط بالوارد');
    assert.match(EMP_JS, /quickReplyText/, 'صندوق الرد السريع مفقود');
    assert.ok(EMP_JS.includes('رد: ${email.subject}'), 'موضوع الرد ليس «رد: <الموضوع>»');
    assert.match(EMP_JS, /action: 'send',\s*\n?\s*to: email\.from_email/,
        'الرد لا يُرسل للمرسل الأصلي عبر send');
});

test('صفحة بريد الموظف: كلمة المرور الجديدة 8 أحرف على الأقل وبتأكيد مطابق', () => {
    for (const field of ['newPassword', 'confirmPassword']) {
        assert.match(EMP_HTML, new RegExp(`id="${field}"[^>]*minlength="8"`),
            `حقل ${field} بلا minlength="8" في الصفحة`);
    }
    assert.match(EMP_JS, /next\.length < 8/, 'فحص الطول 8 في تغيير كلمة المرور مفقود');
    assert.match(EMP_JS, /next !== confirm/, 'فحص تطابق التأكيد مفقود');
    assert.match(EMP_JS, /wrong_current_password|weak_password|same_password/,
        'ترجمة أخطاء تغيير كلمة المرور مفقودة');
    assert.match(EMP_HTML, /8 أحرف على الأقل/, 'شرط الطول غير ظاهر تحت الحقل');
});

/* ── صفحة الدعوة ─────────────────────────────────────────────────────── */

test('صفحة الدعوة: العناصر وحالة الرابط غير الصالح موجودة', () => {
    assertIds(INVITE_HTML, [
        'inviteError', 'inviteValid', 'inviteEmail', 'inviteDisplayName', 'inviteExpiry',
        'setPasswordForm', 'newPassword', 'confirmPassword', 'inviteFormError', 'setPasswordSubmit',
    ], 'employee-mailbox-invite.html');
    assert.match(INVITE_HTML, /الرابط غير صالح أو منتهي — اطلب رابطًا جديدًا من الأدمن/,
        'نص حالة الرابط غير الصالح مفقود');
    for (const field of ['newPassword', 'confirmPassword']) {
        assert.match(INVITE_HTML, new RegExp(`id="${field}"[^>]*minlength="8"`),
            `حقل ${field} بلا minlength="8" في صفحة الدعوة`);
    }
});

test('صفحة الدعوة: تقرأ ?token= وتنادي mailbox-invite-accept ثم تحوّل للبريد', () => {
    assert.match(INVITE_JS, /new URLSearchParams\(window\.location\.search\)\.get\('token'\)/,
        'قراءة ?token= مفقودة');
    assert.match(INVITE_JS, /mailbox-invite-accept/, 'دالة قبول الدعوة غير منادية');
    assert.match(INVITE_JS, /action: 'info'/, 'استدعاء info مفقود');
    assert.match(INVITE_JS, /action: 'accept'/, 'استدعاء accept مفقود');
    assert.match(INVITE_JS, /invalid_or_expired/, 'معالجة الرابط المنتهي مفقودة');
    assert.match(INVITE_JS, /mad3oom-mailbox-session/, 'حفظ توكن الجلسة بعد القبول مفقود');
    assert.match(INVITE_JS, /window\.location\.href = '\/employee-mailbox\.html'/,
        'التحويل لصفحة البريد بعد القبول مفقود');
    assert.doesNotMatch(INVITE_JS, /api-config\.js|supabase\.auth|supabase\.functions\.invoke/,
        'صفحة الدعوة تستخدم عميل Supabase');
});

/* ── صفحة إدارة الأدمن ───────────────────────────────────────────────── */

test('صفحة إدارة الأدمن: الحارس قبل أي تحميل، ودالة mailbox-admin عبر عميل الأدمن', () => {
    assertIds(ADMIN_HTML, [
        'createForm', 'createEmail', 'createDisplayName', 'createSubmit',
        'inviteResult', 'inviteLinkText', 'copyInviteLinkBtn', 'inviteExpiryText',
        'mailboxesList', 'mailboxesCount', 'toast',
    ], 'admin/employee-mailboxes.html');
    assert.match(ADMIN_HTML, /<div id="sidebar-container"><\/div>/, 'شريط الأدمن مفقود');
    assert.match(ADMIN_JS, /دعوة معلّقة/, 'حالة «دعوة معلّقة» مفقودة');
    assert.match(ADMIN_JS, /نشط/, 'حالة «نشط» مفقودة');
    assert.match(ADMIN_JS, /معطّل/, 'حالة «معطّل» مفقودة');
    assert.match(ADMIN_JS, /import \{ supabase \} from '\/api-config\.js'/,
        'صفحة الأدمن لا تستورد عميل الأدمن');
    assert.match(ADMIN_JS, /initSidebar\(\)/, 'تهيئة الشريط مفقودة');
    assert.match(ADMIN_JS, /await checkAdminAuth\(\)/, 'حارس الأدمن مفقود');
    assert.ok(ADMIN_JS.indexOf('checkAdminAuth()') < ADMIN_JS.indexOf('loadMailboxes()'),
        'الحارس ليس قبل تحميل البيانات');
    assert.match(ADMIN_JS, /supabase\.functions\.invoke\('mailbox-admin'/,
        'استدعاء mailbox-admin مفقود');
    for (const action of ['create', 'list', 'invite_regenerate', 'invite_revoke', 'disable', 'enable']) {
        assert.ok(ADMIN_JS.includes(`'${action}'`), `الإجراء ${action} مفقود`);
    }
});

test('صفحة إدارة الأدمن: رابط الدعوة يظهر مرة واحدة فقط، وأفعال الصف بلا توكن في DOM', () => {
    assert.match(ADMIN_JS, /knownInviteUrls/, 'حفظ روابط الجلسة في الذاكرة فقط مفقود');
    assert.doesNotMatch(ADMIN_JS, /data-invite-url/, 'رابط الدعوة يظهر في DOM القائمة');
    assert.match(ADMIN_JS, /copyInviteLink|regenerateInvite|revokeInvite|toggleMailboxStatus/,
        'أسماء أفعال الصف مفقودة');
    assert.match(ADMIN_JS, /window\.confirm\(/, 'تأكيد التعطيل/التفعيل والإلغاء مفقود');
    assert.match(ADMIN_JS, /navigator\.clipboard\.writeText/, 'نسخ الرابط للحافظة مفقود');
    assert.match(ADMIN_HTML, /يظهر مرة واحدة فقط/, 'تنبيه ظهور الرابط مرة واحدة مفقود');
});

test('صندوق الأدمن: رابط «بريد الموظفين» في شريط الأدوات', () => {
    assert.match(ADMIN_MAILBOX_HTML, /href="\/admin\/employee-mailboxes\.html"/,
        'رابط صفحة بريد الموظفين مفقود من شريط صندوق الأدمن');
    assert.match(ADMIN_MAILBOX_HTML, /بريد الموظفين/, 'تسمية رابط بريد الموظفين مفقودة');
    assert.match(ADMIN_MAILBOX_HTML, /href="\/admin\/send-email\.html"/,
        'زر «رسالة جديدة» الأصلي اختفى من الشريط');
});
