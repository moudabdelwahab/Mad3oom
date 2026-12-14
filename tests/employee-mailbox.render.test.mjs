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
        'statUnread', 'statInbox', 'statSent',
        'tabInbound', 'tabOutbound', 'inboundBadge',
        'mailList', 'mailListCount', 'refreshBtn', 'mailDetail', 'composeBtn',
        'changePasswordForm', 'currentPassword', 'newPassword', 'confirmPassword',
        'changePasswordBtn', 'changePasswordStatus', 'toast',
        // الترقية: مجلدات (بما فيها الأرشيف والمسودات) + بحث وفلاتر + شريط جماعي
        'folderPanel', 'foldersToggle', 'folderList', 'folderArchive', 'archiveBadge',
        'folderDrafts', 'draftsBadge', 'filterCategory',
        'searchInput', 'sortSelect', 'filtersToggle', 'filterRow', 'filterUnread', 'filterStarred', 'filterNewReplies',
        'filterAttachments', 'filterSender', 'filterDateFrom', 'filterDateTo', 'clearFiltersBtn',
        'bulkBar', 'bulkCount', 'selectAllCheckbox', 'bulkMarkReadBtn', 'bulkStarBtn',
        'bulkSpamBtn', 'bulkArchiveBtn', 'bulkCategorySelect', 'bulkClearSelectionBtn',
        'loadMoreWrap', 'loadMoreBtn',
        // الترقية: إدارة التصنيفات والقواعد
        'newCategoryName', 'newCategoryColor', 'createCategoryBtn', 'categoriesList',
        'ruleMatchType', 'ruleMatchValue', 'ruleCategorySelect', 'createRuleBtn', 'rulesList',
    ], 'employee-mailbox.html');
    assert.match(EMP_HTML, /نسيت كلمة المرور؟ اطلب رابطًا جديدًا من الأدمن/,
        'تلميح نسيان كلمة المرور مفقود');
    assert.match(EMP_HTML, /<html lang="ar" dir="rtl">/, 'الصفحة ليست عربية RTL');
    assert.match(EMP_HTML, /رسالة جديدة/, 'زر إنشاء رسالة مفقود');
    // تحسين UI/UX: قسم «الأحدث» المكرر أُزيل (القائمة نفسها هي الأحدث)،
    // والتنبيه معلن لقارئ الشاشة وقابل للإغلاق، والحوارات بأدوار ARIA.
    assert.doesNotMatch(EMP_HTML, /<h2>الأحدث<\/h2>/, 'قسم «الأحدث» المكرر ما زال موجودًا');
    assert.doesNotMatch(EMP_HTML, /id="recentList"/, 'عنصر recentList ما زال موجودًا');
    assert.match(EMP_HTML, /id="toast" role="status" aria-live="polite"/, 'التنبيه بلا role="status"');
    assert.strictEqual((EMP_HTML.match(/role="dialog" aria-modal="true"/g) || []).length, 3,
        'الحوارات الثلاثة بلا role="dialog"');
    assert.match(EMP_HTML, /class="emp-login-logo"/, 'شعار بطاقة الدخول مفقود');
    // شعار مدعوم الصحيح (حلقة زرقاء) لا القديم (درع+ترس) في الدخول والـfavicon
    assert.match(EMP_HTML, /src="\/assets\/images\/mad3oom-logo-384\.png"[^>]*class="emp-login-logo"|class="emp-login-logo"[^>]*src="\/assets\/images\/mad3oom-logo-384\.png"/,
        'شعار الدخول ليس شعار مدعوم الصحيح');
    assert.match(EMP_HTML, /rel="icon"[^>]*href="\/assets\/images\/mad3oom-logo-384\.png"/,
        'favicon ليس شعار مدعوم الصحيح');
    assert.doesNotMatch(EMP_HTML, /assets\/images\/logo\.png/,
        'الشعار القديم ما زال في صفحة البريد');
    assert.match(EMP_HTML, /emp-login-brand/, 'شريط الهوية الأزرق مفقود');
    assert.match(EMP_HTML, />مدعوم</, 'اسم مدعوم بجانب الشعار مفقود');
    assert.match(EMP_HTML, /الخطوة 2 من 2/, 'مؤشر خطوة TOTP مفقود');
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
    assert.match(EMP_JS, /handleLogin|loadDashboard|loadEmails|renderList|selectEmail|renderThreadDetail|sendQuickReply|renderComposeForm|sendCompose|handleChangePassword|handleLogout|showToast/,
        'أسماء الدوال الأساسية مفقودة');
});

test('صفحة بريد الموظف: سلوك صندوق الأدمن منسوخ — شارة وتحديث تلقائي وهيكل iframe', () => {
    assert.match(EMP_JS, /setInterval\([\s\S]*?30000/, 'التحديث التلقائي كل 30 ثانية مفقود');
    assert.match(EMP_JS, /inboundBadge/, 'شارة الوارد مفقودة');
    // التحديث التلقائي يعيد تحميل البيانات فقط: لا يمسّ المجلد/البحث/
    // الفلاتر/المختارة، ويُتخطَّى كليًا أثناء فتح محادثة.
    assert.match(EMP_JS, /function refreshCurrentList\(\)/, 'دالة التحديث المقيَّد مفقودة');
    assert.match(EMP_JS, /if \(selectedEmailId\) return;/, 'التحديث لا يُتخطَّى عند فتح محادثة');
    assert.match(EMP_JS, /loadEmails\(\{ silent: true \}\)/, 'التحديث لا يعيد تحميل القائمة صامتًا');
    assert.match(EMP_JS, /refreshCurrentList\(\);/, 'التحديث الدوري لا ينادي refreshCurrentList');
    assert.match(EMP_JS, /setAttribute\('sandbox', 'allow-same-origin'\)/,
        'sandbox الـ iframe مفقود');
    assert.match(EMP_JS, /iframe\.srcdoc =/, 'srcdoc لا يُضبط كـ property');
    assert.match(EMP_JS, /initialsFromEmail|formatRelativeTime|statusPill|renderSkeleton/,
        'دوال العرض المنسوخة من صندوق الأدمن مفقودة');
    assert.match(EMP_JS, /download_attachment/, 'تحميل المرفقات مفقود');
    assert.match(EMP_JS, /window\.open\(data\.download_url/, 'فتح رابط التنزيل مفقود');
});

test('صفحة بريد الموظف (الترقية): مجلد الأرشيف وزر الأرشيف في القائمة والتفاصيل والشريط الجماعي', () => {
    assert.match(EMP_HTML, /الأرشيف/, 'مجلد الأرشيف مفقود من الصفحة');
    assert.match(EMP_HTML, /المسودات/, 'مجلد المسودات مفقود من الصفحة');
    assert.match(EMP_HTML, /data-folder="archive"/, 'زر مجلد الأرشيف مفقود');
    assert.match(EMP_JS, /folder: state\.folder/, 'المجلد الحالي لا يُمرَّر لـ list');
    assert.match(EMP_JS, /case 'archive': return 'الأرشيف فارغ/, 'الحالة الفارغة للأرشيف مفقودة');
    assert.match(EMP_JS, /is_archived/, 'علم الأرشيف مفقود من الكود');
    assert.match(EMP_JS, /bulkArchiveBtn/, 'زر الأرشيف الجماعي مفقود');
    assert.match(EMP_JS, /bulkAction\('archive'\)/, 'الإجراء الجماعي archive مفقود');
    assert.match(EMP_JS, /archive_unread/, 'عدّاد الأرشيف غير المقروء مفقود');
    assert.match(EMP_JS, /أرشفة|إلغاء الأرشفة/, 'زرا الأرشيف/إلغاء الأرشفة في التفاصيل مفقودان');
});

test('صفحة بريد الموظف (الترقية): المحادثات — صف لكل thread وعرض زمني وعلامة «رد جديد»', () => {
    assert.match(EMP_JS, /function renderThreadDetail/, 'عرض المحادثة مفقود');
    assert.match(EMP_JS, /action: 'thread'/, 'نداء جلب المحادثة مفقود');
    assert.match(EMP_JS, /has_new_reply/, 'علم الرد الجديد مفقود');
    assert.match(EMP_JS, /رد جديد/, 'نص «رد جديد» مفقود');
    assert.match(EMP_JS, /new_replies_only/, 'فلتر الردود الجديدة مفقود');
    assert.match(EMP_JS, /threads/, 'القائمة لا تعرض threads');
    assert.match(EMP_JS, /count/, 'عدد رسائل المحادثة مفقود');
    assert.match(EMP_JS, /other_party|otherParty/, 'الطرف الآخر في المحادثة مفقود');
    assert.match(EMP_JS, /thread\.has_new_reply = false/, 'فتح المحادثة لا يمسح علامة الرد الجديد');
});

test('صفحة بريد الموظف (الترقية): المسودات خادم الطرف — حفظ تلقائي واستئناف وحذف عند الإرسال', () => {
    assert.match(EMP_JS, /scheduleDraftSave/, 'جدولة الحفظ التلقائي مفقودة');
    assert.match(EMP_JS, /setTimeout\([\s\S]*?1000/, 'مهلة الحفظ التلقائي (~1 ثانية) مفقودة');
    assert.match(EMP_JS, /action: 'save_draft'/, 'حفظ المسودة خادم الطرف مفقود');
    assert.match(EMP_JS, /action: 'get_draft'/, 'قراءة المسودة مفقودة');
    assert.match(EMP_JS, /action: 'delete_draft'/, 'حذف المسودة مفقود');
    assert.match(EMP_JS, /action: 'list_drafts'/, 'قائمة المسودات مفقودة');
    assert.match(EMP_JS, /draft_key/, 'مفتاح المسودة مفقود');
    assert.match(EMP_JS, /reply:\$\{/, 'مفتاح مسودة الرد reply:<id> مفقود');
    assert.match(EMP_JS, /draft_key: 'new'/, 'مفتاح مسودة الرسالة الجديدة مفقود');
    assert.match(EMP_JS, /مسودة مستأنفة|مسودة محفوظة/, 'مؤشر المسودة مفقود');
    assert.doesNotMatch(EMP_JS, /localStorage\.setItem\(['"]mailbox-draft/, 'المسودة تُحفظ محليًا لا خادم الطرف');
});

test('صفحة بريد الموظف (الترقية): بحث وفلاتر وتصنيفات وقواعد من الواجهة', () => {
    assert.match(EMP_JS, /unread_only: state\.unreadOnly/, 'فلتر غير المقروء لا يُمرَّر');
    assert.match(EMP_JS, /starred_only: state\.starredOnly/, 'فلتر المميزة لا يُمرَّر');
    assert.match(EMP_JS, /has_attachment: state\.hasAttachment/, 'فلتر المرفقات لا يُمرَّر');
    assert.match(EMP_JS, /query: state\.query/, 'استعلام البحث لا يُمرَّر');
    assert.match(EMP_JS, /sort: state\.sort/, 'الترتيب لا يُمرَّر');
    assert.match(EMP_JS, /action: 'create_category'/, 'إنشاء التصنيف مفقود');
    assert.match(EMP_JS, /action: 'create_rule'/, 'إنشاء القاعدة مفقود');
    assert.match(EMP_JS, /action: 'list_categories'/, 'قائمة التصنيفات مفقودة');
    assert.match(EMP_JS, /action: 'list_rules'/, 'قائمة القواعد مفقودة');
    assert.match(EMP_JS, /category_limit/, 'ترجمة خطأ حد التصنيفات (20) مفقودة');
    assert.match(EMP_JS, /backfilled/, 'عدد الرسائل المطبَّقة رجعيًا عند إنشاء قاعدة مفقود');
    assert.match(EMP_JS, /action: 'bulk_label'/, 'الإجراءات الجماعية مفقودة');
    assert.match(EMP_JS, /action: 'set_label'/, 'تسمية رسالة واحدة مفقودة');
    assert.match(EMP_JS, /منذ/, 'الأوقات النسبية بالعربية مفقودة');
});

test('صفحة بريد الموظف: كلمة المرور والتصنيفات وقواعد المرسلين في الإعدادات فقط', () => {
    // لا مجموعة تصنيفات مستقلة في الشريط الجانبي ولا أزرار مجلدات تصنيف
    assert.doesNotMatch(EMP_HTML, /id="categoryList"/, 'مجموعة التصنيفات ما زالت في الشريط الجانبي');
    assert.doesNotMatch(EMP_JS, /renderCategoryFolders/, 'عرض مجلدات التصنيف في الشريط ما زال موجودًا');
    assert.doesNotMatch(EMP_HTML, /data-folder="category"/, 'زر مجلد تصنيف ما زال في الشريط الجانبي');
    // الفلترة بالتصنيف متاحة من صف الفلاتر
    assert.ok(EMP_HTML.includes('id="filterCategory"'), 'قائمة فلترة التصنيف مفقودة من صف الفلاتر');
    assert.match(EMP_JS, /category_id: state\.categoryId/, 'فلتر التصنيف لا يُمرَّر للقائمة');
    // الأقسام الثلاثة ما زالت داخل عرض الإعدادات
    assert.ok(EMP_HTML.includes('id="categoriesSection"'), 'قسم التصنيفات مفقود من الإعدادات');
    assert.ok(EMP_HTML.includes('id="rulesSection"'), 'قسم قواعد المرسلين مفقود من الإعدادات');
    assert.ok(EMP_HTML.includes('id="changePasswordForm"'), 'نموذج تغيير كلمة المرور مفقود من الإعدادات');
});

test('صفحة بريد الموظف: الرد السريع للوارد فقط، بموضوع «رد:»', () => {
    assert.match(EMP_JS, /latest\.direction === 'inbound'/, 'تمييز الوارد مفقود');
    assert.match(EMP_JS, /isInboundThread \?/, 'صندوق الرد غير مشروط بأن آخر رسالة في المحادثة واردة');
    assert.match(EMP_JS, /quickReplyText/, 'صندوق الرد السريع مفقود');
    assert.ok(EMP_JS.includes('رد: ${email.subject}'), 'موضوع الرد ليس «رد: <الموضوع>»');
    assert.match(EMP_JS, /action: 'send',\s*\n?\s*to: otherParty \|\| email\.from_email/,
        'الرد لا يُرسل للطرف الآخر عبر send');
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
    // البريد على ex.md3.in: لا حفظ توكن على أصل الدعوة القديم،
    // والتحويل لجذر ex حيث الدخول بكلمة المرور المعيّنة للتو.
    assert.doesNotMatch(INVITE_JS, /localStorage\.setItem/,
        'الدعوة تحفظ توكنًا يتيمًا على الأصل القديم');
    assert.match(INVITE_JS, /window\.location\.href = 'https:\/\/ex\.md3\.in\/'/,
        'التحويل لبريد ex.md3.in بعد القبول مفقود');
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

/* ── التوسعات 2–4: واجهة الميزات الإضافية (فحوص ساكنة) ─────────────── */

test('صفحة بريد الموظف (التوسعات): عناصر القوالب وcc/bcc والتراجع والغفوة', () => {
    assertIds(EMP_HTML, [
        'undoBar', 'undoBarText', 'undoBarUndoBtn', 'undoBarSendNowBtn',
        'snoozeDialog', 'snoozeCustomInput', 'snoozeApplyBtn', 'snoozeCancelBtn',
        'folderSnoozed', 'snoozedBadge', 'folderNeedsReply', 'needsReplyBadge',
        'folderTrash', 'trashBadge', 'folderFollowUps', 'folderScheduled',
        'filterNeedsReply', 'savedSearchSelect', 'saveSearchBtn',
        'bulkTrashBtn', 'bulkPinBtn', 'bulkSnoozeBtn', 'bulkNeedsReplyBtn', 'bulkMarkAllReadBtn',
    ], 'employee-mailbox.html');
    assert.match(EMP_HTML, /data-snooze-preset="hour"/, 'إعداد الغفوة «بعد ساعة» مفقود');
    assert.match(EMP_HTML, /data-snooze-preset="tomorrow"/, 'إعداد الغفوة «غدًا 09:00» مفقود');
    assert.match(EMP_JS, /action: 'list_templates'/, 'قائمة القوالب مفقودة');
    assert.match(EMP_JS, /action: 'create_template'/, 'إنشاء القالب مفقود');
    assert.match(EMP_JS, /action: 'delete_template'/, 'حذف القالب مفقود');
    assert.match(EMP_JS, /composeCc|composeBcc/, 'حقول cc/bcc في الإنشاء مفقودة');
    assert.match(EMP_JS, /action: 'suggest_recipients'/, 'الإكمال التلقائي للمستلمين مفقود');
    assert.match(EMP_JS, /delayedSend/, 'تأجيل الإرسال (تراجع 10 ثوانٍ) مفقود');
    assert.match(EMP_JS, /setInterval\([\s\S]*?1000/, 'عدّاد مهلة التراجع مفقود');
    assert.match(EMP_JS, /action: 'schedule_send'/, 'الإرسال المجدول مفقود');
    assert.match(EMP_JS, /action: 'list_scheduled'/, 'قائمة المجدولة مفقودة');
    assert.match(EMP_JS, /action: 'cancel_scheduled'/, 'إلغاء الجدولة مفقود');
    assert.match(EMP_JS, /needs_reply_only: state\.needsReplyOnly/, 'فلتر «يحتاج رد» لا يُمرَّر');
    assert.match(EMP_JS, /action: 'get_settings'/, 'قراءة الإعدادات مفقودة');
    assert.match(EMP_JS, /action: 'set_settings'/, 'حفظ الإعدادات مفقود');
    assert.match(EMP_JS, /signature/, 'التوقيع مفقود');
    assert.match(EMP_JS, /follow_up_days/, 'أيام المتابعة مفقودة');
});

test('صفحة بريد الموظف (التوسعات): سلة وملاحظة وتذكرة وتحويل وتصيّد وحظر وVIP', () => {
    assert.match(EMP_JS, /action: 'convert_to_ticket'/, 'تحويل الرسالة لتذكرة مفقود');
    assert.match(EMP_JS, /action: 'forward'/, 'تحويل الرسالة لزميل مفقود');
    assert.match(EMP_JS, /action: 'list_mailbox_addresses'/, 'قائمة عناوين الصناديق للتحويل مفقودة');
    assert.match(EMP_JS, /emptyTrash/, 'إفراغ السلة مفقود');
    assert.match(EMP_JS, /delete_forever/, 'الحذف النهائي (صف التسميات فقط) مفقود');
    assert.match(EMP_JS, /noteEditor|internal_note/, 'الملاحظة الداخلية مفقودة');
    assert.match(EMP_JS, /action: 'report_phishing'/, 'الإبلاغ عن التصيّد مفقود');
    assert.match(EMP_JS, /action: 'add_blocklist'/, 'حظر المرسل مفقود');
    assert.match(EMP_JS, /action: 'add_vip_sender'/, 'إضافة مرسل مميز مفقودة');
    // المتابعة محسوبة في لوحة المعلومات (follow_ups) لا نداء منفصل —
    // راجع dashboard في handler.
    assert.match(EMP_JS, /follow_ups/, 'قائمة المتابعة مفقودة');
    assert.match(EMP_JS, /renderFollowUpsList/, 'عرض قائمة المتابعة مفقود');
    assert.match(EMP_JS, /senderViewEmail|showSenderView/, 'عرض المرسل مفقود');
    assert.match(EMP_JS, /received_today|replied_today|avg_reply_minutes/, 'إحصاءات اليوم ومتوسط الرد مفقودة');
    assert.match(EMP_JS, /att-preview-btn/, 'زر معاينة الصور المرفقة مفقود');
    assert.match(EMP_JS, /composeDropZone/, 'منطقة سحب وإفلات المرفقات مفقودة');
    assert.match(EMP_JS, /MAX_ATTACHMENT_SIZE = 5 \* 1024 \* 1024/, 'حد 5 ميجا للمرفق مفقود');
});

test('صفحة بريد الموظف (التوسعات): TOTP والجلسات والإشعارات والعرض المنقسم', () => {
    assertIds(EMP_HTML, [
        'loginTotpForm', 'totpCode', 'totpError', 'totpBackBtn',
        'folderSettings', 'folderSessions', 'themeToggleBtn', 'langToggleBtn',
        'shortcutsHelpBtn', 'shortcutsDialog', 'shortcutsCloseBtn',
        'forwardDialog', 'forwardToSelect', 'forwardNote', 'forwardSendBtn', 'forwardCancelBtn',
        'statReceivedToday', 'statRepliedToday', 'statAvgReply',
    ], 'employee-mailbox.html');
    assert.match(EMP_JS, /totp_required/, 'خطوة TOTP في الدخول مفقودة');
    assert.match(EMP_JS, /challenge_token/, 'رمز تحدي TOTP مفقود');
    assert.match(EMP_JS, /action: 'totp_setup'/, 'إعداد TOTP مفقود');
    assert.match(EMP_JS, /action: 'totp_confirm'/, 'تأكيد TOTP مفقود');
    assert.match(EMP_JS, /action: 'list_sessions'/, 'قائمة الجلسات مفقودة');
    assert.match(EMP_JS, /action: 'revoke_all_sessions'/, 'تسجيل الخروج من كل الأجهزة مفقود');
    assert.match(EMP_JS, /Notification/, 'إشعار المتصفح مفقود');
    assert.match(EMP_JS, /updateTitleBadge|updateFaviconBadge/, 'شارة العنوان/الأيقونة مفقودة');
    assert.match(EMP_JS, /isDndNow/, 'احترام عدم الإزعاج مفقود');
    assert.match(EMP_JS, /detail-open/, 'طبقة التفاصيل للشاشات الضيقة مفقودة');
    assert.match(EMP_HTML, /@media \(max-width: 1023px\)/, 'نقطة العرض المنقسم 1024px مفقودة');
    assert.match(EMP_JS, /applyTemplateVariables/, 'استبدال متغيرات القوالب مفقود');
    assert.match(EMP_JS, /\{\{\s*name\s*\}\}/, 'متغير {{name}} مفقود');
    assert.match(EMP_JS, /\{\{\s*my_name\s*\}\}/, 'متغير {{my_name}} مفقود');
    assert.match(EMP_JS, /draggable="true"/, 'سحب الرسالة مفقود');
    assert.match(EMP_JS, /drag-over/, 'هدف إفلات التصنيف مفقود');
    assert.match(EMP_JS, /action: 'create_rule', conditions/, 'إنشاء قاعدة متقدمة مفقود');
    assert.match(EMP_JS, /action: 'create_saved_search'/, 'حفظ البحث مفقود');
    assert.match(EMP_JS, /window\.print\(\)/, 'الطباعة/PDF مفقودة');
    assert.match(EMP_JS, /resendMessage/, 'إعادة إرسال رسالة صادرة مفقودة');
    assert.match(EMP_JS, /action: 'export_mailbox'/, 'تصدير نسخة الصندوق مفقود');
    assert.match(EMP_JS, /initShortcuts/, 'اختصارات لوحة المفاتيح مفقودة');
    assert.match(EMP_JS, /applyTheme|applyLanguage|applyFontSize/, 'تطبيق المظهر/اللغة/حجم الخط مفقود');
    assert.match(EMP_JS, /toggleInlineReply/, 'الرد السريع المضمَّن في القائمة مفقود');
    assert.match(EMP_JS, /confirm_before_send/, 'تأكيد قبل الإرسال مفقود');
    assert.match(EMP_JS, /ooo_enabled/, 'الرد خارج المكتب مفقود');
    assert.match(EMP_JS, /is_pinned/, 'تثبيت الرسالة مفقود');
    assert.match(EMP_JS, /markAllRead/, 'تعليم الكل كمقروءة مفقود');
    assert.match(EMP_JS, /opened_at|تم الفتح/, 'إيصال فتح الرسالة المرسلة مفقود');
});

/* ── تحسين UI/UX 2026-12-07: هيكل التطبيق والفلاتر والإجراءات ─────── */

test('صفحة بريد الموظف (تحسين UI/UX): هيكل التطبيق والفلاتر القابلة للطي والإجراءات المجمّعة', () => {
    // هيكل التطبيق: مجلدات + قائمة + تفاصيل بشبكة واحدة
    assert.match(EMP_HTML, /class="mailbox-layout"/, 'قشرة التطبيق mailbox-layout مفقودة');
    assert.match(EMP_HTML, /grid-template-columns: 248px 360px minmax\(0, 1fr\)/,
        'شبكة التطبيق (سكة 248/قائمة 360/قراءة) مفقودة');
    // الفلاتر قابلة للطي مع زر ومؤشر فلاتر نشطة
    assert.match(EMP_JS, /filters-open/, 'طيّ الفلاتر مفقود');
    assert.match(EMP_JS, /updateFiltersToggle/, 'مؤشر الفلاتر النشطة مفقود');
    assert.match(EMP_JS, /has-active/, 'كلاس الفلاتر النشطة مفقود');
    // الإعدادات والجلسات داخل #folderList (كانتا خارجها فلا يعملان)
    assert.match(EMP_HTML, /id="folderList"[\s\S]*?id="folderSettings"[\s\S]*?id="folderSessions"[\s\S]*?<\/nav>/,
        'الإعدادات/الجلسات خارج #folderList');
    assert.match(EMP_HTML, /المتابعة/, 'مجموعة «المتابعة» مفقودة');
    assert.match(EMP_HTML, /الإدارة/, 'مجموعة «الإدارة» مفقودة');
    // التفاصيل: إجراءات أساسية + إضافية قابلة للطي، وتمييز بصري للصادر
    assert.match(EMP_JS, /detail-more/, 'قائمة «إجراءات إضافية» مفقودة');
    assert.match(EMP_JS, /thread-msg-out/, 'تمييز رسائل الصادر في المحادثة مفقود');
    assert.match(EMP_JS, /thread-msg/, 'كلاس رسائل المحادثة مفقود');
    // الرد السريع يقبل قالبًا جاهزًا، وCc/Bcc مخفية خلف زر
    assert.match(EMP_JS, /quickReplyTemplateSelect/, 'قائمة قوالب الرد السريع مفقودة');
    assert.match(EMP_JS, /composeCcToggle/, 'زر إظهار Cc/Bcc مفقود');
    assert.match(EMP_JS, /composeCcBccWrap/, 'حاوية Cc/Bcc مفقودة');
    // بلا شارة «وارد» على كل صف، وبلا إيموجي في علامات الصف
    assert.match(EMP_JS, /email\.status === 'received' \? '' : statusPill\(email\.status\)/,
        'شارة «وارد» ما زالت على كل صف');
    assert.doesNotMatch(EMP_JS, /📌|📝|⏰/, 'إيموجي في علامات الصف/التفاصيل');
    // التنبيه قابل للإغلاق ومعلن لقارئ الشاشة؛ أخطاؤه تبقى أطول
    assert.match(EMP_JS, /toastClose/, 'زر إغلاق التنبيه مفقود');
    assert.match(EMP_JS, /type === 'error' \? 6000 : 3000/, 'مدة تنبيه الخطأ (6ث) مفقودة');
    // نظام بصري: تركيز مرئي، تقليل الحركة، تباين النص الثانوي، لون تمييز موحد
    assert.match(EMP_HTML, /:focus-visible/, 'حالة التركيز المرئي مفقودة');
    assert.match(EMP_HTML, /prefers-reduced-motion/, 'احترام تقليل الحركة مفقود');
    assert.match(EMP_HTML, /--color-text-secondary: #5b6470/, 'لون النص الثانوي الجديد مفقود');
    assert.match(EMP_HTML, /var\(--color-accent\)/, 'التمييز لا يستخدم لون Mad3oom الموحد (--color-accent)');
    // أعمدة الشبكة تنكمش دون حدّ أدنى تلقائي (بلا هذا يفيض الهاتف أفقيًا)
    assert.match(EMP_HTML, /\.mail-list-col, \.mail-reading-col, \.folder-panel \{ min-width: 0; min-height: 0; \}/,
        'min-width:0 لأعمدة الشبكة مفقود');
    // إحصاءات اليوم تُضبط من بيانات التهيئة مباشرة (بلا انتظار أول تحديث دوري)
    assert.match(EMP_JS, /statReceivedToday\.textContent = data\.received_today/,
        'إحصاءات اليوم لا تُضبط عند أول تحميل');
});

/* ── تحسين UI/UX ex.md3.in: هيكل تطبيق كامل الشاشة بعد الدخول ─────── */

test('صفحة بريد الموظف (ex UI): شريط علوي أزرق وقشرة 100dvh بلا تمرير صفحة', () => {
    // شريط علوي: لوجو أبيض + مدعوم + بريد الموظف + بحث بالمنتصف + حساب + خروج
    assert.match(EMP_HTML, /class="mb-topbar"/, 'الشريط العلوي مفقود');
    assert.match(EMP_HTML, /class="mb-brand-logo"/, 'لوجو الشريط العلوي مفقود');
    assert.match(EMP_HTML, /بريد الموظف/, 'عنوان «بريد الموظف» في الشريط مفقود');
    // البحث داخل الشريط العلوي، والخروج والحساب فيه أيضًا
    assert.match(EMP_HTML, /class="mb-topbar"[\s\S]*?id="searchInput"[\s\S]*?id="employeeEmail"[\s\S]*?id="logoutBtn"[\s\S]*?<\/header>/,
        'البحث/الحساب/الخروج ليست داخل الشريط العلوي');
    // تدرج داكن الطرفين: النص الأبيض الصغير على #0f52ba (7.15:1)
    assert.match(EMP_HTML, /linear-gradient\(90deg, #0f52ba 0%, #0f52ba 20%, #1677ff 50%, #0f52ba 80%, #0f52ba 100%\)/,
        'تدرج الشريط العلوي (داكن الطرفين) مفقود');
    // قشرة كاملة الارتفاع بعد الدخول فقط، بلا حسابات سحرية ولا max-width
    assert.match(EMP_HTML, /body:has\(#mailboxView:not\(\[hidden\]\)\) \{ overflow: hidden; \}/,
        'منع تمرير الصفحة بعد الدخول مفقود');
    assert.match(EMP_HTML, /#mailboxView \{[^}]*height: 100dvh/, 'ارتفاع 100dvh لعرض البريد مفقود');
    assert.doesNotMatch(EMP_HTML, /calc\(100dvh - 19rem\)|calc\(100dvh - 21rem\)/,
        'حسابات الارتفاع السحرية القديمة ما زالت موجودة');
    assert.doesNotMatch(EMP_HTML, /max-width: 1400px/, 'max-width القديم ما زال موجودًا');
    assert.doesNotMatch(EMP_HTML, /emp-account-bar|emp-header|mailbox-card/,
        'طبقات الهيدر/شريط الحساب القديمة ما زالت موجودة');
    // الإنشاء أعلى سكة المجلدات، والإحصاءات الست أسفلها بنفس IDs
    assert.match(EMP_HTML, /id="folderPanel"[\s\S]*?id="composeBtn"[\s\S]*?id="folderList"[\s\S]*?id="statsStrip"[\s\S]*?<\/aside>/,
        'الإنشاء/الإحصاءات ليست داخل سكة المجلدات');
    for (const id of ['statUnread', 'statInbox', 'statSent', 'statReceivedToday', 'statRepliedToday', 'statAvgReply']) {
        assert.ok(EMP_HTML.includes(`id="${id}"`), `إحصاء ${id} مفقود`);
    }
    assert.match(EMP_HTML, /\.stat-strip \{[^}]*grid-template-columns: 1fr 1fr/,
        'شبكة الإحصاءات المدمجة 2×3 مفقودة');
});

test('صفحة بريد الموظف (ex UI): أدوات القائمة والفلاتر المنسدلة والشريط الجماعي', () => {
    // شريط أدوات واحد: تحديد الكل + عدّاد + فرز + فلاتر + تحديث أيقوني
    assert.match(EMP_HTML, /class="list-toolbar-wrap"[\s\S]*?id="selectAllCheckbox"[\s\S]*?id="mailListCount"[\s\S]*?id="sortSelect"[\s\S]*?id="filtersToggle"[\s\S]*?id="refreshBtn"/,
        'شريط أدوات القائمة الموحد مفقود');
    assert.match(EMP_HTML, /id="refreshBtn" title="تحديث" aria-label="تحديث"/,
        'زر التحديث بلا aria-label');
    // الشريط الجماعي يستبدل شريط الأدوات في الارتفاع نفسه
    assert.match(EMP_HTML, /\.list-toolbar-stack:has\(\.bulk-bar\.visible\) \.list-toolbar \{ visibility: hidden; \}/,
        'استبدال شريط الأدوات بالشريط الجماعي مفقود');
    // الفلاتر لوحة منسدلة مطلقة فوق القائمة
    assert.match(EMP_HTML, /\.filter-row \{[^}]*position: absolute/,
        'الفلاتر ليست لوحة منسدلة فوق القائمة');
    assert.match(EMP_HTML, /id="filtersToggle" aria-expanded="false" aria-controls="filterRow"/,
        'زر الفلاتر بلا aria-expanded/controls');
    // أفعال الصف طبقة عائمة + نجمة بـ aria-pressed + مقتطف
    assert.match(EMP_JS, /row-actions/, 'طبقة أفعال الصف مفقودة');
    assert.match(EMP_JS, /aria-pressed="\$\{email\.is_starred/, 'نجمة الصف بلا aria-pressed');
    assert.match(EMP_JS, /mi-snippet/, 'مقتطف صف الرسالة مفقود');
    assert.doesNotMatch(EMP_JS, /row-quick-reply"[^>]*>↩|row-archive"[^>]*>▤/,
        'أيقونات أفعال الصف ما زالت حروفًا نصية');
});

test('صفحة بريد الموظف (ex UI): الإعدادات تستضيف التصنيفات/القواعد/كلمة المرور', () => {
    // حاوية أخت لجزء القراءة (لا داخل #mailDetail حتى لا يمحوها innerHTML)
    assert.match(EMP_HTML, /id="mailDetail"[\s\S]*?id="settingsManage" hidden[\s\S]*?id="categoriesSection"[\s\S]*?id="rulesSection"[\s\S]*?id="changePasswordForm"/,
        'أقسام الإعدادات ليست في حاوية أخت بعد جزء القراءة');
    assert.match(EMP_JS, /settingsManage\.hidden = folder !== 'settings'/,
        'إظهار أقسام الإعدادات في عرض الإعدادات فقط مفقود');
    assert.match(EMP_JS, /classList\.toggle\('settings-open'/, 'كلاس إخفاء عمود القائمة في الإعدادات مفقود');
    assert.match(EMP_JS, /classList\.toggle\('sessions-open'/, 'كلاس إخفاء عمود القائمة في الجلسات مفقود');
    // «قاعدة من هذه الرسالة» ينتقل لعرض الإعدادات ثم لقسم القواعد
    assert.match(EMP_JS, /await switchFolder\('settings'\);[\s\S]*?rulesSection/,
        'زر قاعدة من هذه الرسالة لا يصل لقسم القواعد في موضعه الجديد');
    // واجهة القواعد المتقدمة تظهر حتى بلا قواعد
    assert.match(EMP_JS, /function renderRulesManage\(\) \{\s*ensureAdvancedRulesUI\(\);/,
        'واجهة القواعد المتقدمة غائبة عند صفر قواعد');
});

test('صفحة بريد الموظف (ex UI): درج الجوال وEsc وaria والأيقونات لا تُمحى', () => {
    assert.match(EMP_HTML, /id="foldersToggle" aria-expanded="false" aria-controls="folderPanel"/,
        'زر المجلدات بلا aria-expanded/controls');
    assert.match(EMP_HTML, /id="folderScrim" hidden/, 'خلفية درج المجلدات مفقودة');
    assert.match(EMP_JS, /function setDrawer/, 'منطق درج المجلدات مفقود');
    assert.match(EMP_JS, /ev\.key !== 'Escape'/, 'معالج Esc مفقود');
    assert.match(EMP_JS, /querySelector\('\.mb-dialog\.open'\)/, 'Esc لا يغلق الحوارات');
    assert.match(EMP_JS, /aria-current/, 'aria-current للمجلد النشط مفقود');
    assert.match(EMP_HTML, /id="tabInbound" data-folder="inbox" aria-current="page"/,
        'aria-current الابتدائي للوارد مفقود');
    // إصلاح محو الأيقونات: لا textContent على الأزرار الأيقونية نفسها
    assert.doesNotMatch(EMP_JS, /composeBtn\.textContent|refreshBtn\.textContent|themeToggleBtn\.textContent|langToggleBtn\.textContent/,
        'applyTheme/applyLanguage ما زالا يمحوان أيقونات الأزرار');
    assert.match(EMP_JS, /function setBtnLabel/, 'تحديث تسمية الزر عبر span داخلي مفقود');
    for (const id of ['themeToggleBtn', 'langToggleBtn', 'shortcutsHelpBtn']) {
        assert.match(EMP_HTML, new RegExp(`id="${id}"[^>]*aria-label=`), `زر ${id} بلا aria-label`);
    }
    // إنشاء الرسالة على الجوال يفتح طبقة التفاصيل
    assert.match(EMP_JS, /async function renderComposeForm\(prefill\) \{\s*closeDrawer\(\);\s*mailDetail\.classList\.add\('detail-open'\);/,
        'renderComposeForm لا يضيف detail-open');
    // زر رجوع بدل «✕ إغلاق» وملاحظة مطوية وشريط أفعال لاصق
    assert.match(EMP_JS, /id="detailCloseBtn" aria-label="رجوع إلى القائمة"/, 'زر الرجوع مفقود');
    assert.doesNotMatch(EMP_JS, /✕ إغلاق/, 'زر «✕ إغلاق» القديم ما زال موجودًا');
    assert.match(EMP_JS, /class="note-details"/, 'الملاحظة الداخلية المطوية مفقودة');
    assert.match(EMP_HTML, /\.detail-toolbar \{[^}]*position: sticky/, 'شريط أفعال الرسالة اللاصق مفقود');
    // طباعة مع القشرة الجديدة
    assert.match(EMP_HTML, /@media print \{[\s\S]*?\.mb-topbar, \.folder-panel/,
        'CSS الطباعة لا يخفي الشريط والسكة');
});
