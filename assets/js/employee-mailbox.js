import { SUPABASE_CONFIG } from '/supabase-config.js';

// بريد الموظف: جلسة صندوق بريد مستقلة تمامًا عن حسابات Mad3oom.
// لا يوجد هنا عميل Supabase ولا جلسة Supabase Auth — كل الطلبات fetch()
// عادية إلى دوال mailbox-*، وجلسة الموظف توكن يُحفظ في localStorage فقط.
//
// الترقية (20261207030000): مجلدات (وارد/مميزة/غير هام/سبام/صادر/تصنيف)،
// وبحث وفلاتر خادم الطرف، وتسميات (سبام/نجمة/غير هام/تصنيف) لكل صندوق،
// وقواعد مرسلين يطبّقها مشغّل القاعدة عند الوصول — لا الواجهة.
// التصنيفات والقواعد والتسميات لكل صندوق بريد على حدة.
const FN_BASE = `${SUPABASE_CONFIG.url}/functions/v1/`;
const SESSION_KEY = 'mad3oom-mailbox-session';
const EMAIL_KEY = 'mad3oom-mailbox-email';
const PAGE_SIZE = 30;

const loginView = document.getElementById('loginView');
const mailboxView = document.getElementById('mailboxView');
const loginForm = document.getElementById('loginForm');
const loginEmail = document.getElementById('loginEmail');
const loginPassword = document.getElementById('loginPassword');
const loginError = document.getElementById('loginError');
const loginSubmit = document.getElementById('loginSubmit');
const employeeDisplayName = document.getElementById('employeeDisplayName');
const employeeEmail = document.getElementById('employeeEmail');
const logoutBtn = document.getElementById('logoutBtn');
const statUnread = document.getElementById('statUnread');
const statInbox = document.getElementById('statInbox');
const statSent = document.getElementById('statSent');
const mailList = document.getElementById('mailList');
const mailDetail = document.getElementById('mailDetail');
const mailListCount = document.getElementById('mailListCount');
const tabInbound = document.getElementById('tabInbound');
const tabOutbound = document.getElementById('tabOutbound');
const inboundBadge = document.getElementById('inboundBadge');
const spamBadge = document.getElementById('spamBadge');
const starredBadge = document.getElementById('starredBadge');
const lowPriorityBadge = document.getElementById('lowPriorityBadge');
const archiveBadge = document.getElementById('archiveBadge');
const draftsBadge = document.getElementById('draftsBadge');
const folderPanel = document.getElementById('folderPanel');
const foldersToggle = document.getElementById('foldersToggle');
const refreshBtn = document.getElementById('refreshBtn');
const composeBtn = document.getElementById('composeBtn');
const changePasswordForm = document.getElementById('changePasswordForm');
const currentPassword = document.getElementById('currentPassword');
const newPassword = document.getElementById('newPassword');
const confirmPassword = document.getElementById('confirmPassword');
const changePasswordStatus = document.getElementById('changePasswordStatus');
const searchInput = document.getElementById('searchInput');
const sortSelect = document.getElementById('sortSelect');
const filtersToggle = document.getElementById('filtersToggle');
const filterRow = document.getElementById('filterRow');
const filterUnread = document.getElementById('filterUnread');
const filterStarred = document.getElementById('filterStarred');
const filterNewReplies = document.getElementById('filterNewReplies');
const filterAttachments = document.getElementById('filterAttachments');
const filterSender = document.getElementById('filterSender');
const filterDateFrom = document.getElementById('filterDateFrom');
const filterDateTo = document.getElementById('filterDateTo');
const filterCategory = document.getElementById('filterCategory');
const clearFiltersBtn = document.getElementById('clearFiltersBtn');
const bulkBar = document.getElementById('bulkBar');
const bulkCount = document.getElementById('bulkCount');
const selectAllCheckbox = document.getElementById('selectAllCheckbox');
const bulkMarkReadBtn = document.getElementById('bulkMarkReadBtn');
const bulkStarBtn = document.getElementById('bulkStarBtn');
const bulkSpamBtn = document.getElementById('bulkSpamBtn');
const bulkArchiveBtn = document.getElementById('bulkArchiveBtn');
const bulkCategorySelect = document.getElementById('bulkCategorySelect');
const bulkClearSelectionBtn = document.getElementById('bulkClearSelectionBtn');
const loadMoreWrap = document.getElementById('loadMoreWrap');
const loadMoreBtn = document.getElementById('loadMoreBtn');
const newCategoryName = document.getElementById('newCategoryName');
const newCategoryColor = document.getElementById('newCategoryColor');
const createCategoryBtn = document.getElementById('createCategoryBtn');
const categoriesList = document.getElementById('categoriesList');
const ruleMatchType = document.getElementById('ruleMatchType');
const ruleMatchValue = document.getElementById('ruleMatchValue');
const ruleCategorySelect = document.getElementById('ruleCategorySelect');
const createRuleBtn = document.getElementById('createRuleBtn');
const rulesList = document.getElementById('rulesList');
const statReceivedToday = document.getElementById('statReceivedToday');
const statRepliedToday = document.getElementById('statRepliedToday');
const statAvgReply = document.getElementById('statAvgReply');
const snoozedBadge = document.getElementById('snoozedBadge');
const needsReplyBadge = document.getElementById('needsReplyBadge');
const trashBadge = document.getElementById('trashBadge');
const filterNeedsReply = document.getElementById('filterNeedsReply');
const savedSearchSelect = document.getElementById('savedSearchSelect');
const saveSearchBtn = document.getElementById('saveSearchBtn');
const bulkTrashBtn = document.getElementById('bulkTrashBtn');
const bulkPinBtn = document.getElementById('bulkPinBtn');
const bulkSnoozeBtn = document.getElementById('bulkSnoozeBtn');
const bulkNeedsReplyBtn = document.getElementById('bulkNeedsReplyBtn');
const bulkMarkAllReadBtn = document.getElementById('bulkMarkAllReadBtn');
const loginTotpForm = document.getElementById('loginTotpForm');
const totpCode = document.getElementById('totpCode');
const totpError = document.getElementById('totpError');
const totpBackBtn = document.getElementById('totpBackBtn');
const themeToggleBtn = document.getElementById('themeToggleBtn');
const langToggleBtn = document.getElementById('langToggleBtn');
const shortcutsHelpBtn = document.getElementById('shortcutsHelpBtn');
const undoBar = document.getElementById('undoBar');
const undoBarText = document.getElementById('undoBarText');
const undoBarUndoBtn = document.getElementById('undoBarUndoBtn');
const undoBarSendNowBtn = document.getElementById('undoBarSendNowBtn');
const shortcutsDialog = document.getElementById('shortcutsDialog');
const shortcutsCloseBtn = document.getElementById('shortcutsCloseBtn');
const forwardDialog = document.getElementById('forwardDialog');
const forwardToSelect = document.getElementById('forwardToSelect');
const forwardNote = document.getElementById('forwardNote');
const forwardSendBtn = document.getElementById('forwardSendBtn');
const forwardCancelBtn = document.getElementById('forwardCancelBtn');
const snoozeDialog = document.getElementById('snoozeDialog');
const snoozeCustomInput = document.getElementById('snoozeCustomInput');
const snoozeApplyBtn = document.getElementById('snoozeApplyBtn');
const snoozeCancelBtn = document.getElementById('snoozeCancelBtn');
const mailboxLayout = document.querySelector('.mailbox-layout');
const settingsManage = document.getElementById('settingsManage');
const folderScrim = document.getElementById('folderScrim');

// حالة العرض الحالية: المجلد والبحث والفلاتر والترتيب والترقيم.
// التحديث التلقائي يعيد تحميل البيانات فقط ولا يمسّ هذه الحالة أبدًا.
const state = {
    folder: 'inbox',
    categoryId: null,
    query: '',
    unreadOnly: false,
    starredOnly: false,
    newRepliesOnly: false,
    needsReplyOnly: false,
    hasAttachment: false,
    sender: '',
    dateFrom: '',
    dateTo: '',
    sort: 'newest',
    offset: 0,
    total: 0,
};
let currentDirection = 'inbound';
let emails = [];
let threads = [];
let drafts = [];
let currentThread = null;
let selectedEmailId = null;
let currentDisplayName = '';
let categories = [];
let rules = [];
let counts = {};
let selectedIds = new Set();
let currentDetailLabel = null;
let searchTimer = null;
let settings = {};
let templates = [];
let followUps = [];
let scheduledList = [];
let sessions = [];
let savedSearches = [];
let blocklist = [];
let vipSenders = [];
let lastUnreadTotal = null;
let totpChallengeToken = null;
let pendingSend = null;
let composeAttachments = [];
let snoozeTargetId = null;
let forwardTarget = null;
let senderViewEmail = null;

const FOLDER_NAMES = {
    inbox: 'الوارد',
    sent: 'الصادر',
    spam: 'البريد المزعج',
    starred: 'المميزة',
    low_priority: 'غير هام',
    archive: 'الأرشيف',
    drafts: 'المسودات',
    snoozed: 'المؤجلة',
    trash: 'السلة',
    needs_reply: 'يحتاج رد',
    follow_ups: 'يحتاج متابعة',
    scheduled: 'مجدولة الإرسال',
    settings: 'الإعدادات',
    sessions: 'الجلسات النشطة',
};

const ICONS = {
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>',
    doubleCheck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 6 7 17 2 12"></polyline><polyline points="22 6 11 17 9 15"></polyline></svg>',
    inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    alertTriangle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"></path><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"></path></svg>',
    note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>',
    mailOpen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8"/><path d="M22 6 12 13 2 6"/><path d="M22 6H2a1 1 0 0 0-1 1v.2a1 1 0 0 0 .45.83l10 6.67a1 1 0 0 0 1.1 0l10-6.67A1 1 0 0 0 23 7.2V7a1 1 0 0 0-1-1Z"/></svg>',
    inboxEmpty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    paperclip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05 12.25 20.24a6 6 0 0 1-8.49-8.49L12.91 2.6a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>',
    reply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>',
    at: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"></path></svg>',
    checkCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>',
    xCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>',
    inboxArrowDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>',
    archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"></polyline><rect x="1" y="3" width="22" height="5"></rect><line x1="10" y1="12" x2="14" y2="12"></line></svg>',
    starOutline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>',
    pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path></svg>',
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>',
};

const statusMeta = {
    sent: { label: 'تم الإرسال', icon: ICONS.check },
    delivered: { label: 'تم التسليم', icon: ICONS.doubleCheck },
    received: { label: 'وارد', icon: ICONS.inboxArrowDown },
    failed: { label: 'فشل', icon: ICONS.xCircle },
    bounced: { label: 'ارتد', icon: ICONS.alertTriangle },
    complained: { label: 'شكوى (سبام)', icon: ICONS.alertTriangle },
    delayed: { label: 'تأخر التسليم', icon: ICONS.clock },
};

function escapeHtml(str) {
    if (!str) return '';
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ألوان التصنيفات داخل style: escapeHtml وحده لا يقيّد CSS (قيمة مثل
// "red;position:fixed;inset:0" تخرج من خاصية اللون لخصائص أخرى).
// الألوان المشروعة هنا hex (منتقي اللون عند الإنشاء والافتراضي
// #3b82f6)؛ نسمح أيضًا بـ rgb/hsl بسيط عددي، وأي شيء آخر يعود
// للافتراضي #3b82f6.
function safeColor(value) {
    const v = String(value ?? '').trim();
    if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return v;
    if (/^(?:rgb|hsl)a?\(\s*\d{1,3}(?:\.\d+)?(?:deg|%)?\s*(?:,\s*\d{1,3}(?:\.\d+)?%?\s*){2}(?:,\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i.test(v)) return v;
    if (/^(?:rgb|hsl)a?\(\s*\d{1,3}(?:\.\d+)?(?:deg|%)?(?:\s+\d{1,3}(?:\.\d+)?%?){2}\s*(?:\/\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i.test(v)) return v;
    return '#3b82f6';
}

// معرّفات حقيقية (رسالة/تصنيف/قالب/قاعدة/جلسة/مجدولة/بحث محفوظ) داخل
// خصائص HTML: قائمة سماح صارمة بدل الاكتفاء بالهروب، فأي قيمة خارج
// شكل المعرّف (UUID/رقمي/slug) تصبح فارغة ولا تصل للخاصية أصلًا.
// المفاتيح المعتمة (draft_key/provider_message_id/attachment id) ليست
// معرّفات بهذا الشكل وتبقى escapeHtml في خاصية مقتبسة لحفظ قيمتها.
function safeId(value) {
    const v = String(value ?? '');
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v) ? v : '';
}

function formatDate(dateStr) {
    const d = new Date(dateStr);
    return d.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
}

/** وقت نسبي عربي بصيغ صحيحة (منذ ساعة / منذ ساعتين / منذ 5 ساعات). */
function formatRelativeTime(dateStr) {
    const d = new Date(dateStr);
    const diffMs = Date.now() - d.getTime();
    if (diffMs < 0) return 'الآن';
    const diffMin = Math.floor(diffMs / 60000);
    if (diffMin < 1) return 'الآن';
    if (diffMin === 1) return 'منذ دقيقة';
    if (diffMin === 2) return 'منذ دقيقتين';
    if (diffMin < 11) return `منذ ${diffMin} دقائق`;
    if (diffMin < 60) return `منذ ${diffMin} دقيقة`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr === 1) return 'منذ ساعة';
    if (diffHr === 2) return 'منذ ساعتين';
    if (diffHr < 11) return `منذ ${diffHr} ساعات`;
    if (diffHr < 24) return `منذ ${diffHr} ساعة`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay === 1) return 'منذ يوم';
    if (diffDay === 2) return 'منذ يومين';
    if (diffDay < 11) return `منذ ${diffDay} أيام`;
    if (diffDay < 30) return `منذ ${diffDay} يومًا`;
    return d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short', year: 'numeric' });
}

function initialsFromEmail(email) {
    if (!email) return '?';
    const namePart = String(email).split('@')[0];
    const cleaned = namePart.replace(/[._-]/g, ' ').trim();
    const parts = cleaned.split(' ').filter(Boolean);
    if (parts.length === 0) return String(email)[0].toUpperCase();
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
}

function statusPill(status) {
    const meta = statusMeta[status] || { label: status, icon: '' };
    // class من قائمة الحالات المعروفة فقط: قيمة خام مثل
    // 'x\"><svg…' كانت تكسر الخاصية، ومسافة كانت تحقن classes أخرى.
    // التسمية المجهولة تبقى معروضة كنص مهرّب بلا لون حالة.
    const cls = Object.hasOwn(statusMeta, status) ? `status-${status}` : 'status-unknown';
    return `<span class="status-pill ${cls}">${meta.icon}${escapeHtml(meta.label)}</span>`;
}

function categoryById(id) {
    return categories.find((c) => String(c.id) === String(id)) || null;
}

function getSessionToken() {
    return localStorage.getItem(SESSION_KEY);
}

function clearSession() {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(EMAIL_KEY);
}

/** درج المجلدات على الجوال: فتح/إغلاق مع خلفية وaria وإرجاع تركيز. */
function setDrawer(open, { returnFocus = false } = {}) {
    folderPanel.classList.toggle('open', open);
    if (folderScrim) folderScrim.hidden = !open;
    if (foldersToggle) foldersToggle.setAttribute('aria-expanded', String(open));
    if (open) {
        const active = folderPanel.querySelector('.folder-item.active');
        if (active) active.focus();
    } else if (returnFocus && foldersToggle) {
        foldersToggle.focus();
    }
}
function closeDrawer(opts) {
    if (folderPanel.classList.contains('open')) setDrawer(false, opts);
}

function showLoginView(message) {
    closeDrawer();
    mailboxLayout.classList.remove('settings-open', 'sessions-open');
    if (settingsManage) settingsManage.hidden = true;
    mailDetail.classList.remove('detail-open');
    mailboxView.hidden = true;
    loginView.hidden = false;
    if (message) {
        loginError.textContent = message;
        loginError.hidden = false;
    } else {
        loginError.hidden = true;
    }
}

function showMailboxView() {
    loginView.hidden = true;
    mailboxView.hidden = false;
    loginError.hidden = true;
    const storedEmail = localStorage.getItem(EMAIL_KEY) || '';
    employeeEmail.textContent = storedEmail;
    employeeDisplayName.textContent = currentDisplayName || '';
    const avatar = document.getElementById('employeeAvatar');
    if (avatar) avatar.textContent = initialsFromEmail(storedEmail);
}

function showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    const icon = type === 'success' ? ICONS.checkCircle : ICONS.xCircle;
    toast.innerHTML = `<span style="display:inline-flex;width:18px;height:18px;">${icon}</span><span>${escapeHtml(message)}</span><button id="toastClose" aria-label="إغلاق التنبيه" style="background:transparent;border:none;color:#fff;cursor:pointer;font-size:1.1em;line-height:1;padding:0.2rem 0.4rem;min-width:36px;min-height:36px;"><span style="display:inline-flex;width:14px;height:14px;">${ICONS.x}</span></button>`;
    toast.style.background = type === 'success' ? 'var(--color-success)' : 'var(--color-danger)';
    toast.style.display = 'flex';
    clearTimeout(showToast._timer);
    // رسائل الخطأ تبقى ضعف مدة النجاح حتى تُقرأ.
    showToast._timer = setTimeout(() => { toast.style.display = 'none'; }, type === 'error' ? 6000 : 3000);
}

/** طلب بلا توكن (الدخول): mailbox-login بلا أي ترويسة مصادقة. */
async function callPublic(fnName, body) {
    const res = await fetch(`${FN_BASE}${fnName}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
}

/**
 * طلب بتوكن جلسة صندوق البريد: mailbox-api.
 * أي 401 invalid_session تعني انتهاء الجلسة: نمسح المفتاحين ونرجع للدخول.
 */
async function callMailboxApi(body) {
    const token = getSessionToken();
    if (!token) {
        showLoginView('انتهت الجلسة — سجّل الدخول مجددًا');
        return { status: 401, ok: false, data: { error: 'invalid_session' } };
    }
    const res = await fetch(`${FN_BASE}mailbox-api`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data?.error === 'invalid_session') {
        clearSession();
        showLoginView('انتهت الجلسة — سجّل الدخول مجددًا');
    }
    return { status: res.status, ok: res.ok, data };
}

async function handleLogin(event) {
    event.preventDefault();
    const email = loginEmail.value.trim();
    const password = loginPassword.value;
    if (!email || !password) {
        loginError.textContent = 'اكتب البريد وكلمة المرور';
        loginError.hidden = false;
        return;
    }
    loginSubmit.disabled = true;
    loginError.hidden = true;
    try {
        const { status, data } = await callPublic('mailbox-login', { email, password });
        if (status === 401 || data?.error === 'invalid_credentials') {
            loginError.textContent = 'بيانات الدخول غير صحيحة — تأكد من البريد وكلمة المرور';
            loginError.hidden = false;
            return;
        }
        if (status === 429 || data?.error === 'too_many_attempts') {
            loginError.textContent = 'محاولات دخول كثيرة — انتظر قليلًا ثم حاول مجددًا';
            loginError.hidden = false;
            return;
        }
        if (data?.totp_required && data?.challenge_token) {
            // الخطوة الثانية: مصادقة ثنائية مفعّلة على هذا الصندوق.
            totpChallengeToken = data.challenge_token;
            loginForm.hidden = true;
            loginTotpForm.hidden = false;
            totpError.hidden = true;
            totpCode.value = '';
            totpCode.focus();
            return;
        }
        if (!data?.success || !data?.session_token) {
            loginError.textContent = data?.error || 'تعذّر تسجيل الدخول — حاول مجددًا';
            loginError.hidden = false;
            return;
        }
        localStorage.setItem(SESSION_KEY, data.session_token);
        localStorage.setItem(EMAIL_KEY, data.email || email);
        currentDisplayName = data.display_name || '';
        loginPassword.value = '';
        showMailboxView();
        await loadDashboard();
        await loadCategories();
        await loadRules();
        await loadSettings();
        await loadTemplates();
        await loadSavedSearches();
        await refreshDraftsBadge();
        switchFolder('inbox');
    } catch (err) {
        console.error('Mailbox login error:', err);
        loginError.textContent = 'تعذّر الاتصال — تحقق من الإنترنت وحاول مجددًا';
        loginError.hidden = false;
    } finally {
        loginSubmit.disabled = false;
    }
}

async function handleLogout() {
    try {
        await callMailboxApi({ action: 'logout' });
    } catch (err) {
        console.error('Mailbox logout error:', err);
    }
    clearSession();
    currentDisplayName = '';
    emails = [];
    selectedEmailId = null;
    selectedIds = new Set();
    categories = [];
    rules = [];
    showLoginView();
}

function setBadge(el, n) {
    if (!el) return;
    el.textContent = n;
    el.style.display = n > 0 ? 'inline-flex' : 'none';
}

async function loadDashboard({ silent = false } = {}) {
    try {
        const { ok, data } = await callMailboxApi({ action: 'dashboard' });
        if (!ok || !data?.success) return;
        counts = data;
        statUnread.textContent = data.unread ?? 0;
        statInbox.textContent = data.inbox_total ?? 0;
        statSent.textContent = data.sent_total ?? 0;
        setBadge(inboundBadge, Number(data.unread || 0));
        setBadge(spamBadge, Number(data.spam_unread || 0));
        setBadge(starredBadge, Number(data.starred_unread || 0));
        setBadge(lowPriorityBadge, Number(data.low_priority_unread || 0));
        setBadge(archiveBadge, Number(data.archive_unread || 0));
        setBadge(snoozedBadge, Number(data.snoozed_unread || 0));
        setBadge(needsReplyBadge, Number(data.needs_reply_unread || 0));
        setBadge(trashBadge, Number(data.trash_unread || 0));
        statReceivedToday.textContent = data.received_today ?? 0;
        statRepliedToday.textContent = data.replied_today ?? 0;
        statAvgReply.textContent = formatAvgReply(data.avg_reply_minutes);
        followUps = data.follow_ups || [];
        updateTitleBadge(Number(data.unread || 0));
        checkNewMail(Number(data.unread || 0));
    } catch (err) {
        if (!silent) console.error('Dashboard load error:', err);
    }
}

function renderSkeleton() {
    let html = '';
    for (let i = 0; i < 6; i++) {
        html += `
            <div class="skeleton-item">
                <div class="sk-circle"></div>
                <div style="flex:1;">
                    <div class="sk-line" style="width:70%;"></div>
                    <div class="sk-line" style="width:45%;"></div>
                </div>
            </div>
        `;
    }
    mailList.innerHTML = html;
}

function emptyDetailHtml() {
    return `
        <div class="mail-detail-empty">
            <img src="/assets/images/mad3oom-logo-384.png" alt="">
            <p>اختر رسالة من القائمة لعرض تفاصيلها</p>
            <div class="empty-shortcuts">
                <span><kbd>/</kbd> بحث</span>
                <span><kbd>j</kbd> / <kbd>k</kbd> تنقّل بين الرسائل</span>
                <span><kbd>?</kbd> كل الاختصارات</span>
            </div>
        </div>
    `;
}

function listPayload() {
    return {
        action: 'list',
        folder: state.folder,
        category_id: state.categoryId || null,
        query: state.query || null,
        unread_only: state.unreadOnly,
        starred_only: state.starredOnly,
        has_attachment: state.hasAttachment,
        sender: state.sender || null,
        date_from: state.dateFrom || null,
        date_to: state.dateTo || null,
        sort: state.sort,
        new_replies_only: state.newRepliesOnly,
        needs_reply_only: state.needsReplyOnly,
        limit: PAGE_SIZE,
        offset: state.offset,
    };
}

/**
 * تحميل القائمة من الحالة الحالية (المجلد/البحث/الفلاتر/الترتيب).
 * silent: يعيد تحميل البيانات فقط — لا يمسّ الاستعلام ولا المجلد
 * ولا الرسالة المختارة ولا موضع الترقيم.
 */
async function loadEmails({ silent = false, append = false } = {}) {
    if (state.folder === 'drafts') {
        await loadDrafts({ silent });
        return;
    }
    if (!silent && !append) {
        renderSkeleton();
        mailListCount.textContent = '—';
        mailDetail.innerHTML = emptyDetailHtml();
        selectedEmailId = null;
        currentDetailLabel = null;
        currentThread = null;
    }
    try {
        const { ok, data } = await callMailboxApi(listPayload());
        if (!ok || !data?.success) throw new Error(data?.error || 'load failed');
        state.total = Number(data.total) || 0;
        const pageThreads = data.threads || [];
        threads = append ? [...threads, ...pageThreads] : pageThreads;
        emails = threads.map((t) => t.latest);
        renderList();
    } catch (err) {
        console.error('Error loading emails:', err);
        if (!append) {
            mailList.innerHTML = `
                <div class="empty-state">
                    ${ICONS.alertTriangle}
                    <p>تعذّر تحميل الرسائل، حاول التحديث مرة أخرى</p>
                </div>
            `;
            mailListCount.textContent = '—';
        }
    }
}

function folderEmptyCopy() {
    switch (state.folder) {
        case 'spam': return 'لا توجد رسائل في البريد المزعج';
        case 'archive': return 'الأرشيف فارغ — أرشف رسالة لتظهر هنا';
        case 'sent': return 'لم يتم إرسال أي رسائل بعد';
        case 'starred': return 'لا توجد رسائل مميزة بعد — اضغط النجمة على أي رسالة';
        case 'low_priority': return 'لا توجد رسائل غير هامة';
        case 'snoozed': return 'لا توجد رسائل مؤجلة';
        case 'trash': return 'السلة فارغة';
        case 'needs_reply': return 'لا توجد رسائل تحتاج ردًا';
        case 'follow_ups': return 'لا توجد رسائل تحتاج متابعة';
        case 'scheduled': return 'لا توجد رسائل مجدولة';
        case 'settings': return '';
        case 'sessions': return '';
        default: return state.query || state.unreadOnly || state.starredOnly || state.newRepliesOnly
            ? 'لا توجد رسائل مطابقة للبحث أو الفلاتر'
            : 'لا توجد رسائل واردة حتى الآن';
    }
}

function renderList() {
    mailListCount.textContent = state.total === 1 ? 'محادثة واحدة' : `${state.total} محادثة`;
    loadMoreWrap.hidden = threads.length >= state.total || state.total === 0;
    updateBulkBar();
    if (threads.length === 0) {
        mailList.innerHTML = `
            <div class="empty-state">
                ${ICONS.inboxEmpty}
                <p>${folderEmptyCopy()}</p>
            </div>
        `;
        return;
    }
    const trashBar = state.folder === 'trash' && threads.length > 0 ? `
        <div style="display:flex;justify-content:flex-end;margin-bottom:0.5rem;">
            <button class="mini-btn danger" id="emptyTrashBtn">إفراغ السلة</button>
        </div>
    ` : '';
    const senderBanner = senderViewEmail ? `
        <div style="display:flex;align-items:center;gap:0.6rem;padding:0.7rem 0.9rem;margin-bottom:0.5rem;border:1px solid var(--color-border);border-radius:var(--mb-radius-sm);background:var(--color-surface);">
            <div class="mail-avatar">${escapeHtml(initialsFromEmail(senderViewEmail))}</div>
            <div style="flex:1;min-width:0;"><strong>${escapeHtml(senderViewEmail)}</strong>
            <div style="font-size:0.82em;color:var(--color-text-secondary,#888);">${state.total === 1 ? 'محادثة واحدة' : `${state.total} محادثة`} مع هذا المرسل (وارد وصادر)</div></div>
            <button class="mini-btn" id="clearSenderViewBtn">مسح العرض</button>
        </div>
    ` : '';
    mailList.innerHTML = trashBar + senderBanner + threads.map((thread) => {
        const email = thread.latest;
        const isUnread = (thread.unread_count || 0) > 0;
        const partyLabel = email.direction === 'inbound' ? email.from_email : email.to_email;
        const hasAttachments = email.has_attachments === true;
        const cat = email.category_id ? categoryById(email.category_id) : null;
        const catName = email.category_name || cat?.name || null;
        const catColor = safeColor(email.category_color || cat?.color);
        const isSelected = String(email.id) === String(selectedEmailId);
        const snippet = String(email.snippet || email.preview || email.text_body || '')
            .replace(/\s+/g, ' ').trim().slice(0, 110);
        return `
            <div class="mail-item ${isUnread ? 'unread' : ''} ${email.is_low_priority ? 'low-priority' : ''} ${email.is_spam ? 'spam-row' : ''} ${isSelected ? 'selected' : ''}" data-id="${safeId(email.id)}" draggable="true">
                <input type="checkbox" class="bulk-checkbox" data-id="${safeId(email.id)}" ${selectedIds.has(String(email.id)) ? 'checked' : ''} aria-label="تحديد الرسالة">
                <button class="row-star ${email.is_starred ? 'starred' : ''}" data-id="${safeId(email.id)}" title="${email.is_starred ? 'إزالة النجمة' : 'تمييز بنجمة'}" aria-label="${email.is_starred ? 'إزالة النجمة' : 'تمييز بنجمة'}" aria-pressed="${email.is_starred ? 'true' : 'false'}">${email.is_starred ? ICONS.star : ICONS.starOutline}</button>
                <div class="mail-avatar sender-link" data-email="${escapeHtml(partyLabel || '')}" title="عرض كل الرسائل مع هذا المرسل">${escapeHtml(initialsFromEmail(partyLabel))}</div>
                <div class="mail-item-body">
                    <div class="mi-top">
                        <span class="mi-from sender-link" data-email="${escapeHtml(partyLabel || '')}" title="عرض كل الرسائل مع هذا المرسل">${escapeHtml(partyLabel || '')}</span>
                        <span class="mi-time">${formatRelativeTime(email.created_at)}</span>
                    </div>
                    <div class="mi-subject">${escapeHtml(email.subject || '(بدون عنوان)')}</div>
                    ${snippet ? `<div class="mi-snippet">${escapeHtml(snippet)}</div>` : ''}
                    <div class="mi-bottom">
                        ${isUnread ? '<span class="unread-dot"></span>' : ''}
                        ${email.is_pinned ? `<span class="row-mark" title="مثبتة" aria-label="مثبتة">${ICONS.pin}</span>` : ''}
                        ${email.has_note ? `<span class="row-mark" title="بها ملاحظة داخلية" aria-label="بها ملاحظة داخلية">${ICONS.note}</span>` : ''}
                        ${email.ticket_id ? `<span class="cat-chip" title="تحوّلت لتذكرة">تذكرة #${escapeHtml(String(email.ticket_id).slice(0, 8))}</span>` : ''}
                        ${thread.count > 1 ? `<span class="cat-chip">${Number(thread.count) || 0} رسائل</span>` : ''}
                        ${thread.has_new_reply ? '<span class="status-pill status-received">رد جديد</span>' : ''}
                        ${email.needs_reply ? '<span class="cat-chip">يحتاج رد</span>' : ''}
                        ${email.snoozed_until ? `<span class="cat-chip">تعود ${formatRelativeTime(email.snoozed_until)}</span>` : ''}
                        ${catName ? `<span class="cat-chip"><span class="cat-dot" style="background:${escapeHtml(catColor)}"></span>${escapeHtml(catName)}</span>` : ''}
                        ${email.is_low_priority ? '<span class="low-pill">غير هام</span>' : ''}
                        ${email.status === 'received' ? '' : statusPill(email.status)}
                        ${hasAttachments ? `<span class="att-mark" title="بها مرفقات" aria-label="بها مرفقات">${ICONS.paperclip}</span>` : ''}
                    </div>
                </div>
                <span class="row-actions">
                    ${email.direction === 'inbound' ? `<button class="row-star row-quick-reply" data-id="${safeId(email.id)}" title="رد سريع من القائمة" aria-label="رد سريع">${ICONS.reply}</button>` : ''}
                    <button class="row-star row-archive" data-id="${safeId(email.id)}" title="${email.is_archived ? 'إلغاء الأرشفة' : 'أرشفة'}" aria-label="${email.is_archived ? 'إلغاء الأرشفة' : 'أرشفة'}">${ICONS.archive}</button>
                </span>
            </div>
        `;
    }).join('');
    const clearSenderBtn = document.getElementById('clearSenderViewBtn');
    if (clearSenderBtn) clearSenderBtn.addEventListener('click', clearSenderView);
    const emptyTrashBtn = document.getElementById('emptyTrashBtn');
    if (emptyTrashBtn) emptyTrashBtn.addEventListener('click', emptyTrash);
    mailList.querySelectorAll('.sender-link').forEach((el) => {
        el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            showSenderView(el.dataset.email);
        });
    });
    mailList.querySelectorAll('.mail-item').forEach((item) => {
        item.addEventListener('click', (ev) => {
            if (ev.target.closest('.bulk-checkbox') || ev.target.closest('.row-star') || ev.target.closest('.sender-link')) return;
            selectEmail(item.dataset.id);
        });
        item.addEventListener('dragstart', (ev) => {
            ev.dataTransfer.setData('text/plain', item.dataset.id);
            ev.dataTransfer.effectAllowed = 'move';
        });
    });
    mailList.querySelectorAll('.row-quick-reply').forEach((btn) => {
        btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const thread = threads.find((t) => String(t.latest.id) === String(btn.dataset.id));
            if (thread) toggleInlineReply(btn.closest('.mail-item'), thread);
        });
    });
    mailList.querySelectorAll('.bulk-checkbox').forEach((cb) => {
        cb.addEventListener('change', () => {
            if (cb.checked) selectedIds.add(String(cb.dataset.id));
            else selectedIds.delete(String(cb.dataset.id));
            updateBulkBar();
        });
    });
    mailList.querySelectorAll('.row-star:not(.row-archive):not(.row-quick-reply)').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            const thread = threads.find((t) => String(t.latest.id) === String(btn.dataset.id));
            if (!thread) return;
            await setLabelForMessage(thread.latest.id, { is_starred: !thread.latest.is_starred });
        });
    });
    mailList.querySelectorAll('.row-archive').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            const thread = threads.find((t) => String(t.latest.id) === String(btn.dataset.id));
            if (!thread) return;
            await setLabelForMessage(thread.latest.id, { is_archived: !thread.latest.is_archived });
        });
    });
}

/** تسمية رسالة (أحدث رسالة في محادثة) ثم تحديث القائمة والعدّادات. */
async function setLabelForMessage(id, patch) {
    try {
        const { ok, data } = await callMailboxApi({ action: 'set_label', id, ...patch });
        if (!ok || !data?.success) throw new Error(data?.error || 'set_label failed');
        await loadEmails({ silent: true });
        loadDashboard({ silent: true });
        if (String(selectedEmailId) === String(id) && currentThread) {
            await selectEmail(id);
        }
    } catch (err) {
        console.error('Set label error:', err);
        showToast('تعذّر تنفيذ الإجراء', 'error');
    }
}

async function selectEmail(id) {
    selectedEmailId = id;
    mailDetail.classList.add('detail-open');
    renderList();
    try {
        const { ok, data } = await callMailboxApi({ action: 'thread', message_id: id });
        if (ok && data?.success && data.messages) {
            currentThread = data;
            // الفتح علّم وارد المحادثة كمقروء: نحدّث صفها محليًا فورًا.
            const thread = threads.find((t) => String(t.latest.id) === String(id));
            if (thread) {
                thread.unread_count = 0;
                thread.has_new_reply = false;
                if (thread.latest.direction === 'inbound') thread.latest.is_read = true;
                renderList();
            }
            renderThreadDetail(data);
            if (window.innerWidth <= 1023) {
                const closeBtn = document.getElementById('detailCloseBtn');
                if (closeBtn) closeBtn.focus();
            }
            loadDashboard({ silent: true });
            return;
        }
        if (data?.error === 'not_found') {
            showToast('الرسالة غير موجودة', 'error');
            return;
        }
        throw new Error(data?.error || 'thread failed');
    } catch (err) {
        console.error('Thread load error:', err);
        showToast('تعذّر فتح المحادثة', 'error');
    }
}

function renderThreadDetail(thread) {
    const messages = thread.messages || [];
    const latest = messages[messages.length - 1];
    if (!latest) {
        mailDetail.innerHTML = emptyDetailHtml();
        return;
    }
    const latestLabel = {
        is_spam: latest.is_spam === true,
        is_starred: latest.is_starred === true,
        is_low_priority: latest.is_low_priority === true,
        is_archived: latest.is_archived === true,
        category_id: latest.category_id ?? null,
    };
    currentDetailLabel = latestLabel;
    const otherParty = thread.other_party || latest.from_email;
    const isInboundThread = latest.direction === 'inbound';

    const latestLabelFull = latest;
    mailDetail.innerHTML = `
        <div class="detail-toolbar">
            <div class="detail-actions">
                <button class="detail-action-btn mail-detail-close" id="detailCloseBtn" aria-label="رجوع إلى القائمة"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg><span>رجوع</span></button>
                <button class="detail-action-btn ${latestLabel.is_starred ? 'active' : ''}" id="detailStarBtn" aria-pressed="${latestLabel.is_starred ? 'true' : 'false'}">${ICONS.starOutline}<span>${latestLabel.is_starred ? 'مميزة' : 'تمييز بنجمة'}</span></button>
                <button class="detail-action-btn ${latestLabel.is_spam ? 'active-danger' : ''}" id="detailSpamBtn">${ICONS.alertTriangle}<span>${latestLabel.is_spam ? 'إلغاء السبام' : 'سبام'}</span></button>
                <button class="detail-action-btn ${latestLabel.is_low_priority ? 'active-muted' : ''}" id="detailLowPriorityBtn">${ICONS.clock}<span>${latestLabel.is_low_priority ? `غير هام <span class="mb-inline-ico">${ICONS.check}</span>` : 'غير هام'}</span></button>
                <button class="detail-action-btn ${latestLabel.is_archived ? 'active-muted' : ''}" id="detailArchiveBtn"><span>${latestLabel.is_archived ? 'إلغاء الأرشفة' : 'أرشفة'}</span></button>
                <button class="detail-action-btn" id="detailPinBtn">${ICONS.pin}<span>${latest.is_pinned ? 'إلغاء التثبيت' : 'تثبيت'}</span></button>
                <button class="detail-action-btn" id="detailTrashBtn"><span>${latest.is_trashed ? 'استعادة من السلة' : 'نقل للسلة'}</span></button>
                ${latest.is_trashed ? '<button class="detail-action-btn" id="detailDeleteForeverBtn"><span>حذف نهائي</span></button>' : ''}
                <details class="detail-more">
                    <summary>إجراءات إضافية</summary>
                    <div class="detail-more-body">
                        <button class="detail-action-btn" id="detailSnoozeBtn">${ICONS.clock}<span>تأجيل</span></button>
                        <button class="detail-action-btn" id="detailNeedsReplyBtn"><span>${latest.needs_reply ? `تم <span class="mb-inline-ico">${ICONS.check}</span>` : 'يحتاج رد'}</span></button>
                        <button class="detail-action-btn" id="detailPrintBtn"><span>طباعة / PDF</span></button>
                        ${isInboundThread ? `<button class="detail-action-btn" id="detailConvertBtn"><span>تحويل لتذكرة</span></button>
                        <button class="detail-action-btn" id="detailForwardBtn"><span>تحويل لزميل</span></button>
                        <button class="detail-action-btn" id="detailPhishingBtn"><span>إبلاغ تصيّد</span></button>
                        <button class="detail-action-btn" id="detailBlockBtn"><span>حظر المرسل</span></button>
                        <button class="detail-action-btn" id="detailVipBtn"><span>أضف للمميزين</span></button>` : ''}
                        ${!isInboundThread ? `<button class="detail-action-btn" id="detailResendBtn"><span>إعادة إرسال</span></button>` : ''}
                        <select class="detail-category-select" id="detailCategorySelect" aria-label="تصنيف الرسالة">
                            <option value="">بلا تصنيف</option>
                            ${categories.map((c) => `<option value="${safeId(c.id)}" ${String(latestLabel.category_id) === String(c.id) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
                        </select>
                        ${isInboundThread ? `<button class="detail-action-btn" id="createRuleFromMessageBtn"><span>قاعدة من هذه الرسالة</span></button>` : ''}
                        ${latest.ticket_id ? `<span class="cat-chip">مرتبطة بتذكرة #${escapeHtml(String(latest.ticket_id).slice(0, 8))}</span>` : ''}
                    </div>
                </details>
            </div>
        </div>
        <div class="mail-detail-header">
            <h2>${escapeHtml(thread.subject || latest.subject || '(بدون عنوان)')}</h2>
            <div class="mail-parties">
                <div class="mail-detail-avatar">${escapeHtml(initialsFromEmail(otherParty))}</div>
                <div class="mail-party-info">
                    <div><strong>${escapeHtml(otherParty || '')}</strong></div>
                    <div class="mp-rows">
                        <span class="mp-row">${ICONS.at}<span>${messages.length === 1 ? 'رسالة واحدة' : `${messages.length} رسائل في المحادثة`}</span></span>
                        <span class="mp-row">${ICONS.calendar}<span>${formatDate(latest.created_at)}</span></span>
                    </div>
                </div>
                <div class="mail-detail-meta-right">
                    ${statusPill(latest.status)}
                </div>
            </div>
            <details class="note-details" ${latest.internal_note ? 'open' : ''}>
                <summary>ملاحظة داخلية (خاصة بك فقط)${latest.internal_note ? '' : ' — إضافة'}</summary>
                <div class="note-row">
                    <input type="text" id="noteEditor" placeholder="اكتب ملاحظة خاصة..." value="${escapeHtml(latest.internal_note || '')}" aria-label="الملاحظة الداخلية">
                    <button class="mini-btn" id="noteSaveBtn">حفظ الملاحظة</button>
                </div>
            </details>
        </div>
        <div class="mail-body-wrap" id="threadMessages"></div>
        ${isInboundThread ? `
            <div class="reply-box">
                <div class="reply-box-label">${ICONS.reply}<span>رد سريع</span></div>
                <select id="quickReplyTemplateSelect" class="detail-category-select" aria-label="إدراج قالب جاهز" style="max-width:280px;margin-bottom:0.5rem;">
                    <option value="">إدراج قالب جاهز...</option>
                    ${templates.map((t) => `<option value="${safeId(t.id)}">${escapeHtml(t.title)}</option>`).join('')}
                </select>
                <textarea id="quickReplyText" rows="4" placeholder="اكتب ردك هنا..."></textarea>
                <div class="reply-box-actions">
                    <button class="btn btn-primary btn-icon" id="quickReplyBtn">${ICONS.send}إرسال الرد</button>
                    <span id="quickReplyStatus" style="font-weight:600;font-size:0.9em;"></span>
                    <span id="quickReplyDraftStatus" style="font-size:0.82em;color:var(--color-text-secondary,#888);"></span>
                </div>
            </div>
        ` : ''}
    `;

    const holder = document.getElementById('threadMessages');
    for (const msg of messages) {
        const party = msg.direction === 'inbound' ? msg.from_email : msg.to_email;
        const wrap = document.createElement('div');
        wrap.className = 'thread-msg' + (msg.direction === 'outbound' ? ' thread-msg-out' : '');
        const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
        wrap.innerHTML = `
            <div style="display:flex;align-items:center;gap:0.6rem;margin-bottom:0.6rem;">
                <div class="mail-avatar" style="width:32px;height:32px;font-size:0.75em;">${escapeHtml(initialsFromEmail(party))}</div>
                <div style="flex:1;min-width:0;">
                    <strong style="font-size:0.9em;">${escapeHtml(party || '')}</strong>
                    <span style="font-size:0.8em;color:var(--color-text-secondary,#888);"> — ${msg.direction === 'inbound' ? 'وارد' : 'صادر'} · ${formatRelativeTime(msg.created_at)}</span>
                </div>
                ${statusPill(msg.status)}
                ${msg.direction === 'outbound' && msg.opened_at ? `<span class="cat-chip" title="فتحها المستلم">تم الفتح <span class="mb-inline-ico">${ICONS.check}</span> ${formatRelativeTime(msg.opened_at)}</span>` : ''}
            </div>
            <div class="thread-msg-body"></div>
            ${attachments.length > 0 ? `
                <div class="mail-attachments">
                    ${attachments.map((a) => `
                        <div class="attachment-chip" data-provider-message-id="${escapeHtml(msg.provider_message_id || '')}" data-attachment-id="${escapeHtml(a.id || '')}">
                            ${ICONS.paperclip}
                            <span>${escapeHtml(a.filename || 'ملف')}</span>
                            ${/\.(png|jpe?g|gif|webp)$/i.test(a.filename || '') ? '<button class="mini-btn att-preview-btn" type="button">معاينة</button>' : ''}
                            <span class="att-download">${ICONS.download}</span>
                        </div>
                    `).join('')}
                </div>
            ` : ''}
            ${msg.error_message ? `
                <div class="mail-error-box">${ICONS.alertTriangle}<span>${escapeHtml(msg.error_message)}</span></div>
            ` : ''}
        `;
        const bodyHolder = wrap.querySelector('.thread-msg-body');
        const iframe = document.createElement('iframe');
        iframe.className = 'mail-body-frame';
        iframe.setAttribute('sandbox', 'allow-same-origin');
        const bodyContent = msg.html_body
            || `<pre style="font-family:inherit;white-space:pre-wrap;margin:0;padding:12px;">${escapeHtml(msg.text_body || '(بدون محتوى)')}</pre>`;
        iframe.srcdoc = `<!DOCTYPE html><html dir="auto"><head><meta charset="UTF-8"><style>body{margin:0;padding:12px;font-family:Cairo,sans-serif;color:#111;line-height:1.6;word-wrap:break-word;}img{max-width:100%;}</style></head><body>${bodyContent}</body></html>`;
        bodyHolder.appendChild(iframe);
        iframe.addEventListener('load', () => {
            try {
                const doc = iframe.contentDocument;
                if (doc) {
                    const h = doc.documentElement.scrollHeight;
                    iframe.style.height = Math.min(Math.max(h + 20, 160), 700) + 'px';
                }
            } catch (_e) { /* تجاهل لو تعذر الوصول */ }
        });
        holder.appendChild(wrap);
    }

    mailDetail.querySelectorAll('.attachment-chip').forEach((chip) => {
        chip.addEventListener('click', (ev) => {
            if (ev.target.closest('.att-preview-btn')) return;
            const filename = chip.querySelector('span').textContent.trim();
            downloadAttachment(chip.dataset.providerMessageId, chip.dataset.attachmentId, filename);
        });
    });
    mailDetail.querySelectorAll('.att-preview-btn').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            const chip = btn.closest('.attachment-chip');
            const existing = chip.parentElement.querySelector('img.att-preview');
            if (existing) { existing.remove(); btn.textContent = 'معاينة'; return; }
            btn.textContent = 'جارٍ التحميل...';
            try {
                const { ok, data } = await callMailboxApi({
                    action: 'download_attachment',
                    provider_message_id: chip.dataset.providerMessageId,
                    attachment_id: chip.dataset.attachmentId,
                });
                if (!ok || !data?.success || !data.download_url) throw new Error('no url');
                const img = document.createElement('img');
                img.className = 'att-preview';
                img.src = data.download_url;
                img.alt = 'معاينة المرفق';
                img.addEventListener('click', () => window.open(data.download_url, '_blank'));
                chip.parentElement.appendChild(img);
                btn.textContent = 'إخفاء المعاينة';
            } catch (err) {
                showToast('تعذّرت معاينة المرفق', 'error');
                btn.textContent = 'معاينة';
            }
        });
    });

    document.getElementById('detailStarBtn').addEventListener('click', () =>
        setLabelForMessage(latest.id, { is_starred: !latestLabel.is_starred }));
    document.getElementById('detailSpamBtn').addEventListener('click', () =>
        setLabelForMessage(latest.id, { is_spam: !latestLabel.is_spam }));
    document.getElementById('detailLowPriorityBtn').addEventListener('click', () =>
        setLabelForMessage(latest.id, { is_low_priority: !latestLabel.is_low_priority }));
    document.getElementById('detailArchiveBtn').addEventListener('click', () =>
        setLabelForMessage(latest.id, { is_archived: !latestLabel.is_archived }));
    const detailCloseBtn = document.getElementById('detailCloseBtn');
    if (detailCloseBtn) detailCloseBtn.addEventListener('click', () => {
        const backId = selectedEmailId;
        mailDetail.classList.remove('detail-open');
        selectedEmailId = null;
        renderList();
        const row = backId ? mailList.querySelector(`.mail-item[data-id="${CSS.escape(String(backId))}"]`) : null;
        if (row) { row.setAttribute('tabindex', '-1'); row.focus(); }
    });
    document.getElementById('detailPinBtn').addEventListener('click', () =>
        setLabelForMessage(latest.id, { is_pinned: !latest.is_pinned }));
    document.getElementById('detailSnoozeBtn').addEventListener('click', () => openSnoozeDialog(latest.id));
    document.getElementById('detailNeedsReplyBtn').addEventListener('click', () =>
        setLabelForMessage(latest.id, { needs_reply: !latest.needs_reply }));
    document.getElementById('detailTrashBtn').addEventListener('click', async () => {
        if (latest.is_trashed) {
            await setLabelForMessage(latest.id, { is_trashed: false });
        } else {
            await setLabelForMessage(latest.id, { is_trashed: true });
        }
    });
    const deleteForeverBtn = document.getElementById('detailDeleteForeverBtn');
    if (deleteForeverBtn) deleteForeverBtn.addEventListener('click', async () => {
        if (!window.confirm('حذف نهائي من سلتك فقط؟ الرسالة الأصلية المشتركة مع الأدمن لا تُحذف.')) return;
        const { ok, data } = await callMailboxApi({ action: 'bulk_label', message_ids: [latest.id], bulk_action: 'delete_forever' });
        if (!ok || !data?.success) { showToast('تعذّر الحذف النهائي', 'error'); return; }
        showToast('تم الحذف النهائي من سلتك', 'success');
        selectedEmailId = null;
        await loadEmails({ silent: true });
        loadDashboard({ silent: true });
    });
    document.getElementById('detailPrintBtn').addEventListener('click', printMessage);
    const noteSaveBtn = document.getElementById('noteSaveBtn');
    if (noteSaveBtn) noteSaveBtn.addEventListener('click', async () => {
        const note = document.getElementById('noteEditor').value.trim();
        await setLabelForMessage(latest.id, note ? { internal_note: note } : { clear_note: true });
        showToast('تم حفظ الملاحظة', 'success');
    });
    const convertBtn = document.getElementById('detailConvertBtn');
    if (convertBtn) convertBtn.addEventListener('click', () => convertToTicket(latest.id));
    const forwardBtn = document.getElementById('detailForwardBtn');
    if (forwardBtn) forwardBtn.addEventListener('click', () => openForwardDialog(latest));
    const phishingBtn = document.getElementById('detailPhishingBtn');
    if (phishingBtn) phishingBtn.addEventListener('click', () => reportPhishing(latest.id));
    const blockBtn = document.getElementById('detailBlockBtn');
    if (blockBtn) blockBtn.addEventListener('click', () => blockSender(otherParty));
    const vipBtn = document.getElementById('detailVipBtn');
    if (vipBtn) vipBtn.addEventListener('click', () => addVipSender(otherParty));
    const resendBtn = document.getElementById('detailResendBtn');
    if (resendBtn) resendBtn.addEventListener('click', () => resendMessage(latest));
    document.getElementById('detailCategorySelect').addEventListener('change', (ev) => {
        const v = ev.target.value;
        if (v) setLabelForMessage(latest.id, { category_id: v });
        else setLabelForMessage(latest.id, { clear_category: true });
    });
    const ruleBtn = document.getElementById('createRuleFromMessageBtn');
    if (ruleBtn) {
        ruleBtn.addEventListener('click', async () => {
            ruleMatchType.value = 'sender';
            ruleMatchValue.value = otherParty || '';
            await switchFolder('settings');
            document.getElementById('rulesSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
            ruleCategorySelect.focus({ preventScroll: true });
            showToast('اختر التصنيف ثم أنشئ القاعدة', 'success');
        });
    }

    const replyBtn = document.getElementById('quickReplyBtn');
    if (replyBtn) {
        replyBtn.addEventListener('click', () => sendQuickReply(latest, otherParty));
        const textarea = document.getElementById('quickReplyText');
        // استئناف مسودة الرد المحفوظة خادم الطرف، ثم حفظ تلقائي بعد كل توقف كتابة.
        callMailboxApi({ action: 'get_draft', draft_key: `reply:${latest.id}` }).then(({ ok, data }) => {
            if (ok && data?.success && data.draft?.body && !textarea.value) {
                textarea.value = data.draft.body;
                const st = document.getElementById('quickReplyDraftStatus');
                if (st) st.textContent = 'مسودة مستأنفة';
            }
        }).catch(() => {});
        textarea.addEventListener('input', () => {
            scheduleDraftSave(`reply:${latest.id}`,
                () => ({ to: otherParty, subject: latest.subject ? `رد: ${latest.subject}` : 'رد على رسالتك', body: textarea.value }),
                document.getElementById('quickReplyDraftStatus'));
        });
        // إدراج قالب جاهز (مع تعبئة {{name}} / {{email}} من الطرف الآخر).
        const tplSelect = document.getElementById('quickReplyTemplateSelect');
        if (tplSelect) {
            tplSelect.addEventListener('change', () => {
                const tpl = templates.find((t) => String(t.id) === tplSelect.value);
                if (!tpl) return;
                const name = (otherParty || '').split('@')[0].replace(/[._-]/g, ' ').trim();
                textarea.value = applyTemplateVariables(tpl.body || '', name, otherParty);
                textarea.dispatchEvent(new Event('input'));
                tplSelect.value = '';
                textarea.focus();
            });
        }
    }
}

/** حفظ مسودة خادم الطرف بعد ثانية من آخر ضغطة (أو حذفها لو فرغت). */
let draftTimer = null;
function scheduleDraftSave(draftKey, getFields, statusEl) {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(async () => {
        const fields = getFields();
        try {
            if (!fields.to && !fields.subject && !fields.body) {
                await callMailboxApi({ action: 'delete_draft', draft_key: draftKey });
                if (statusEl) statusEl.textContent = '';
                refreshDraftsBadge();
                return;
            }
            const { ok } = await callMailboxApi({
                action: 'save_draft', draft_key: draftKey,
                to_email: fields.to || null, subject: fields.subject || null, body: fields.body || null,
            });
            if (ok && statusEl) statusEl.textContent = 'مسودة محفوظة ' + new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
            refreshDraftsBadge();
        } catch (err) {
            console.error('Draft save error:', err);
        }
    }, 1000);
}

async function refreshDraftsBadge() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_drafts' });
        if (ok && data?.success) setBadge(draftsBadge, (data.drafts || []).length);
    } catch (err) { /* الشارة تجميلية — لا تفشل الصفحة */ }
}

async function downloadAttachment(providerMessageId, attachmentId, label) {
    if (!providerMessageId || !attachmentId) {
        showToast('بيانات المرفق غير مكتملة', 'error');
        return;
    }
    try {
        const { ok, data } = await callMailboxApi({
            action: 'download_attachment',
            provider_message_id: providerMessageId,
            attachment_id: attachmentId,
        });
        if (!ok || !data?.success || !data.download_url) throw new Error(data?.error || 'no download url');
        window.open(data.download_url, '_blank');
    } catch (err) {
        console.error('Attachment download error:', err);
        showToast('فشل تحميل المرفق', 'error');
    }
}

async function doSendQuickReply(email, otherParty, message) {
    const { ok, data } = await callMailboxApi({
        action: 'send',
        to: otherParty || email.from_email,
        subject: email.subject ? `رد: ${email.subject}` : 'رد على رسالتك',
        text: message,
        html: escapeHtml(message).replace(/\n/g, '<br>'),
    });
    if (!ok || !data?.success) throw new Error(data?.error || 'send failed');
    await callMailboxApi({ action: 'delete_draft', draft_key: `reply:${email.id}` });
    return true;
}

async function sendQuickReply(email, otherParty) {
    const textarea = document.getElementById('quickReplyText');
    const btn = document.getElementById('quickReplyBtn');
    const status = document.getElementById('quickReplyStatus');
    const message = textarea.value.trim();
    if (!message) {
        showToast('اكتب محتوى الرد أولاً', 'error');
        return;
    }
    btn.disabled = true;
    status.textContent = 'سيُرسل خلال 10 ثوانٍ — يمكنك التراجع';
    status.style.color = 'var(--color-info)';
    // تأجيل 10 ثوانٍ مع زر تراجع (لا استرجاع بعد قبول Resend).
    // الرسالة محفوظة كمسودة أثناء المهلة فلا تضيع لو أُغلقت الصفحة.
    await callMailboxApi({
        action: 'save_draft', draft_key: `reply:${email.id}`,
        to_email: otherParty || email.from_email,
        subject: email.subject ? `رد: ${email.subject}` : 'رد على رسالتك', body: message,
    });
    delayedSend({
        label: 'جارٍ إرسال الرد...',
        draftKey: `reply:${email.id}`,
        fire: async () => doSendQuickReply(email, otherParty, message),
        onSent: async () => {
            showToast('تم إرسال الرد بنجاح', 'success');
            textarea.value = '';
            status.textContent = '';
            refreshDraftsBadge();
            loadDashboard({ silent: true });
            await loadEmails({ silent: true });
        },
        onCancel: () => {
            status.textContent = 'تم التراجع — المسودة محفوظة';
            status.style.color = 'var(--color-text-secondary)';
        },
        onError: () => {
            status.textContent = 'فشل الإرسال';
            status.style.color = 'var(--color-danger)';
            showToast('فشل إرسال الرد — حاول مجددًا', 'error');
        },
    });
    btn.disabled = false;
}

/* ── المسودات: قائمة مجلد المسودات ─────────────────────────────────────── */

async function loadDrafts({ silent = false } = {}) {
    if (!silent) {
        renderSkeleton();
        mailListCount.textContent = '—';
        mailDetail.innerHTML = emptyDetailHtml();
        selectedEmailId = null;
        currentThread = null;
    }
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_drafts' });
        if (!ok || !data?.success) throw new Error(data?.error || 'load drafts failed');
        drafts = data.drafts || [];
        setBadge(draftsBadge, drafts.length);
        renderDraftList();
    } catch (err) {
        console.error('Error loading drafts:', err);
        mailList.innerHTML = `
            <div class="empty-state">
                ${ICONS.alertTriangle}
                <p>تعذّر تحميل المسودات، حاول التحديث مرة أخرى</p>
            </div>
        `;
        mailListCount.textContent = '—';
    }
}

function renderDraftList() {
    mailListCount.textContent = drafts.length === 1 ? 'مسودة واحدة' : `${drafts.length} مسودة`;
    loadMoreWrap.hidden = true;
    updateBulkBar();
    if (drafts.length === 0) {
        mailList.innerHTML = `
            <div class="empty-state">
                ${ICONS.inboxEmpty}
                <p>لا توجد مسودات — ابدأ رسالة جديدة وستُحفظ تلقائيًا أثناء الكتابة</p>
            </div>
        `;
        return;
    }
    mailList.innerHTML = drafts.map((d) => `
        <div class="mail-item" data-draft-key="${escapeHtml(d.draft_key)}">
            <div class="mail-avatar">${ICONS.pencil}</div>
            <div class="mail-item-body">
                <div class="mi-top">
                    <span class="mi-from">${escapeHtml(d.to_email || '(بلا مستلم)')}</span>
                    <span class="mi-time">${formatRelativeTime(d.updated_at)}</span>
                </div>
                <div class="mi-subject">${escapeHtml(d.subject || '(بدون عنوان)')}</div>
                <div class="mi-bottom">
                    <span class="cat-chip">مسودة</span>
                    <span style="font-size:0.8em;color:var(--color-text-secondary,#888);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml((d.body || '').slice(0, 80))}</span>
                </div>
            </div>
        </div>
    `).join('');
    mailList.querySelectorAll('.mail-item').forEach((item) => {
        item.addEventListener('click', () => {
            const draft = drafts.find((d) => d.draft_key === item.dataset.draftKey);
            if (draft) renderComposeForm(draft);
        });
    });
}

/* ── الإنشاء والرد مع الحفظ التلقائي للمسودات ─────────────────────────── */

async function renderComposeForm(prefill) {
    closeDrawer();
    mailDetail.classList.add('detail-open');
    selectedEmailId = null;
    currentThread = null;
    renderList();
    let draftKey = 'new';
    let initial = { to: '', subject: '', body: '' };
    if (prefill && prefill.draft_key) {
        draftKey = prefill.draft_key;
        initial = { to: prefill.to_email || '', subject: prefill.subject || '', body: prefill.body || '' };
    } else if (!prefill) {
        // استئناف مسودة «جديدة» المحفوظة خادم الطرف (لو وُجدت).
        try {
            const { ok, data } = await callMailboxApi({ action: 'get_draft', draft_key: 'new' });
            if (ok && data?.success && data.draft) {
                initial = { to: data.draft.to_email || '', subject: data.draft.subject || '', body: data.draft.body || '' };
            }
        } catch (_e) { /* بلا مسودة — نموذج فارغ */ }
    }
    const resumed = Boolean(initial.to || initial.subject || initial.body);
    composeAttachments = [];
    mailDetail.innerHTML = `
        <div class="mail-detail-header">
            <h2>رسالة جديدة ${resumed ? '<span class="cat-chip">مسودة مستأنفة</span>' : ''}</h2>
        </div>
        <div class="mail-body-wrap">
            <form id="composeForm">
                <div class="form-group field-wrap">
                    <label for="composeTo">إلى</label>
                    <input type="email" id="composeTo" class="form-control" placeholder="name@example.com" required dir="ltr" style="text-align:left;" value="${escapeHtml(initial.to)}" autocomplete="off">
                    <div class="suggest-list" id="composeToSuggest" hidden></div>
                </div>
                <button type="button" class="mini-btn" id="composeCcToggle" aria-expanded="false" aria-controls="composeCcBccWrap" style="margin-bottom:0.75rem;">إضافة نسخة / نسخة مخفية (Cc/Bcc)</button>
                <div id="composeCcBccWrap" hidden>
                <div class="form-group field-wrap">
                    <label for="composeCc">نسخة (Cc)</label>
                    <input type="text" id="composeCc" class="form-control" placeholder="بريد أو أكثر مفصولة بفاصلة" dir="ltr" style="text-align:left;" autocomplete="off">
                    <div class="suggest-list" id="composeCcSuggest" hidden></div>
                </div>
                <div class="form-group field-wrap">
                    <label for="composeBcc">نسخة مخفية (Bcc)</label>
                    <input type="text" id="composeBcc" class="form-control" placeholder="بريد أو أكثر مفصولة بفاصلة" dir="ltr" style="text-align:left;" autocomplete="off">
                    <div class="suggest-list" id="composeBccSuggest" hidden></div>
                </div>
                </div>
                <div class="form-group">
                    <label for="composeTemplateSelect">قالب جاهز ({{name}} و{{email}} و{{my_name}} تُستبدل تلقائيًا)</label>
                    <select id="composeTemplateSelect" class="form-control">
                        <option value="">— إدراج قالب —</option>
                        ${templates.map((t) => `<option value="${safeId(t.id)}">${escapeHtml(t.title)}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label for="composeSubject">الموضوع</label>
                    <input type="text" id="composeSubject" class="form-control" placeholder="موضوع الرسالة" required value="${escapeHtml(initial.subject)}">
                </div>
                <div class="form-group">
                    <label for="composeBody">نص الرسالة</label>
                    <textarea id="composeBody" class="form-control" rows="8" placeholder="اكتب رسالتك هنا..." required>${escapeHtml(initial.body)}</textarea>
                </div>
                <div class="drop-zone" id="composeDropZone">
                    اسحب ملفات هنا لإرفاقها (حد 5 ميجا للملف، 10 ملفات) أو
                    <label style="cursor:pointer;color:var(--color-primary,#007bff);text-decoration:underline;">اختر من جهازك
                        <input type="file" id="composeFileInput" multiple hidden>
                    </label>
                    <div class="compose-att-list" id="composeAttList"></div>
                </div>
                <div class="form-group" style="margin-top:0.75rem;">
                    <label for="composeSendAt">أو جدولة الإرسال (اتركه فارغًا للإرسال الفوري)</label>
                    <input type="datetime-local" id="composeSendAt" class="form-control">
                </div>
                <div class="reply-box-actions">
                    <button type="submit" class="btn btn-primary btn-icon" id="composeSendBtn">${ICONS.send}إرسال</button>
                    <button type="button" class="btn btn-secondary" id="composeScheduleBtn">جدولة الإرسال</button>
                    <button type="button" class="btn btn-secondary" id="composeDiscardBtn">تجاهل المسودة</button>
                    <button type="button" class="btn btn-secondary" id="composeCancelBtn">إلغاء</button>
                    <span id="composeStatus" style="font-weight:600;font-size:0.9em;"></span>
                    <span id="composeDraftStatus" style="font-size:0.82em;color:var(--color-text-secondary,#888);">${resumed ? 'مسودة محفوظة خادم الطرف' : ''}</span>
                </div>
            </form>
        </div>
    `;
    const readFields = () => ({
        to: document.getElementById('composeTo').value.trim(),
        subject: document.getElementById('composeSubject').value.trim(),
        body: document.getElementById('composeBody').value,
    });
    const schedule = () => scheduleDraftSave(draftKey, readFields, document.getElementById('composeDraftStatus'));
    for (const id of ['composeTo', 'composeSubject', 'composeBody']) {
        document.getElementById(id).addEventListener('input', schedule);
    }
    attachAutocomplete(document.getElementById('composeTo'), document.getElementById('composeToSuggest'));
    attachAutocomplete(document.getElementById('composeCc'), document.getElementById('composeCcSuggest'));
    attachAutocomplete(document.getElementById('composeBcc'), document.getElementById('composeBccSuggest'));
    document.getElementById('composeTemplateSelect').addEventListener('change', (ev) => {
        const tpl = templates.find((t) => String(t.id) === String(ev.target.value));
        if (!tpl) return;
        const to = document.getElementById('composeTo').value.trim();
        const name = to ? to.split('@')[0].replace(/[._-]/g, ' ') : '';
        const bodyEl = document.getElementById('composeBody');
        const inserted = applyTemplateVariables(tpl.body || '', name, to);
        bodyEl.value = bodyEl.value ? bodyEl.value + '\n' + inserted : inserted;
        ev.target.value = '';
        schedule();
    });
    const dropZone = document.getElementById('composeDropZone');
    const fileInput = document.getElementById('composeFileInput');
    // إظهار/إخفاء حقول Cc/Bcc (مخفية افتراضيًا لتبسيط نموذج الإنشاء).
    const ccToggle = document.getElementById('composeCcToggle');
    const ccWrap = document.getElementById('composeCcBccWrap');
    if (ccToggle && ccWrap) {
        ccToggle.addEventListener('click', () => {
            const showing = ccWrap.hidden;
            ccWrap.hidden = !showing;
            ccToggle.setAttribute('aria-expanded', String(showing));
            ccToggle.textContent = showing ? 'إخفاء النسخة / النسخة المخفية (Cc/Bcc)' : 'إضافة نسخة / نسخة مخفية (Cc/Bcc)';
            if (showing) document.getElementById('composeCc').focus();
        });
    }
    const addComposeFiles = (files) => addComposeAttachments(files);
    dropZone.addEventListener('dragover', (ev) => { ev.preventDefault(); dropZone.classList.add('drag-over'); });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
    dropZone.addEventListener('drop', (ev) => {
        ev.preventDefault();
        dropZone.classList.remove('drag-over');
        addComposeFiles(ev.dataTransfer.files);
    });
    fileInput.addEventListener('change', () => addComposeFiles(fileInput.files));
    document.getElementById('composeScheduleBtn').addEventListener('click', () => scheduleCompose(draftKey));
    document.getElementById('composeForm').addEventListener('submit', (ev) => sendCompose(ev, draftKey));
    document.getElementById('composeCancelBtn').addEventListener('click', () => {
        mailDetail.classList.remove('detail-open');
        mailDetail.innerHTML = emptyDetailHtml();
        if (window.innerWidth <= 1023) foldersToggle.focus();
        else composeBtn.focus();
    });
    document.getElementById('composeDiscardBtn').addEventListener('click', async () => {
        await callMailboxApi({ action: 'delete_draft', draft_key: draftKey });
        refreshDraftsBadge();
        mailDetail.classList.remove('detail-open');
        mailDetail.innerHTML = emptyDetailHtml();
        showToast('تم تجاهل المسودة', 'success');
    });
    document.getElementById('composeTo').focus();
}

function parseAddressList(raw) {
    return String(raw || '').split(',').map((x) => x.trim()).filter(Boolean);
}

async function sendCompose(event, draftKey = 'new') {
    event.preventDefault();
    const to = document.getElementById('composeTo').value.trim();
    const subject = document.getElementById('composeSubject').value.trim();
    const body = document.getElementById('composeBody').value.trim();
    const cc = parseAddressList(document.getElementById('composeCc').value);
    const bcc = parseAddressList(document.getElementById('composeBcc').value);
    const btn = document.getElementById('composeSendBtn');
    const status = document.getElementById('composeStatus');
    if (!to || !subject || !body) {
        showToast('املأ كل حقول الرسالة أولاً', 'error');
        return;
    }
    if (settings.confirm_before_send) {
        const summary = `إرسال إلى: ${to}${cc.length ? `\nنسخة: ${cc.join(', ')}` : ''}${bcc.length ? `\nنسخة مخفية: ${bcc.join(', ')}` : ''}\nالموضوع: ${subject}`;
        if (!window.confirm(summary)) return;
    }
    btn.disabled = true;
    status.textContent = 'سيُرسل خلال 10 ثوانٍ — يمكنك التراجع';
    // تأجيل 10 ثوانٍ مع زر تراجع؛ الرسالة محفوظة كمسودة أثناء المهلة.
    await callMailboxApi({
        action: 'save_draft', draft_key: draftKey,
        to_email: to, subject, body,
    });
    delayedSend({
        label: 'جارٍ إرسال الرسالة...',
        draftKey,
        fire: async () => {
            const { ok, data } = await callMailboxApi({
                action: 'send',
                to,
                subject,
                text: body,
                html: escapeHtml(body).replace(/\n/g, '<br>'),
                cc: cc.length ? cc : undefined,
                bcc: bcc.length ? bcc : undefined,
                attachments: composeAttachments.length ? composeAttachments : undefined,
            });
            if (!ok || !data?.success) throw new Error(data?.error || 'send failed');
            await callMailboxApi({ action: 'delete_draft', draft_key: draftKey });
            return true;
        },
        onSent: async () => {
            composeAttachments = [];
            refreshDraftsBadge();
            showToast('تم إرسال الرسالة بنجاح', 'success');
            mailDetail.innerHTML = emptyDetailHtml();
            await switchFolder('sent');
            loadDashboard({ silent: true });
        },
        onCancel: () => {
            status.textContent = 'تم التراجع — المسودة محفوظة';
            status.style.color = 'var(--color-text-secondary)';
        },
        onError: () => {
            showToast('فشل إرسال الرسالة', 'error');
            status.textContent = 'فشل الإرسال';
            status.style.color = 'var(--color-danger)';
        },
    });
    btn.disabled = false;
}

async function scheduleCompose(draftKey = 'new') {
    const to = document.getElementById('composeTo').value.trim();
    const subject = document.getElementById('composeSubject').value.trim();
    const body = document.getElementById('composeBody').value.trim();
    const sendAt = document.getElementById('composeSendAt').value;
    const cc = parseAddressList(document.getElementById('composeCc').value);
    const bcc = parseAddressList(document.getElementById('composeBcc').value);
    if (!to || !subject || !body) {
        showToast('املأ كل حقول الرسالة أولاً', 'error');
        return;
    }
    if (!sendAt) {
        showToast('اختر وقت الإرسال المجدول أولاً', 'error');
        return;
    }
    if (new Date(sendAt).getTime() <= Date.now()) {
        showToast('وقت الجدولة يجب أن يكون في المستقبل', 'error');
        return;
    }
    try {
        const { ok, data } = await callMailboxApi({
            action: 'schedule_send',
            to_email: to,
            cc: cc.length ? cc : undefined,
            bcc: bcc.length ? bcc : undefined,
            subject,
            body_html: escapeHtml(body).replace(/\n/g, '<br>'),
            body_text: body,
            send_at: new Date(sendAt).toISOString(),
        });
        if (!ok || !data?.success) throw new Error(data?.error || 'schedule failed');
        await callMailboxApi({ action: 'delete_draft', draft_key: draftKey });
        refreshDraftsBadge();
        showToast('تمت جدولة الرسالة — تُرسل تلقائيًا في وقتها', 'success');
        mailDetail.innerHTML = emptyDetailHtml();
        await switchFolder('scheduled');
    } catch (err) {
        console.error('Schedule error:', err);
        showToast('تعذّرت جدولة الرسالة', 'error');
    }
}

/* ── التصنيفات والقواعد ────────────────────────────────────────────────── */

function renderCategorySelects() {
    const opts = categories.map((c) => `<option value="${safeId(c.id)}">${escapeHtml(c.name)}</option>`).join('');
    bulkCategorySelect.innerHTML = '<option value="">نقل لتصنيف...</option>' + opts;
    ruleCategorySelect.innerHTML = '<option value="">اختر تصنيفًا...</option>' + opts;
    const advCat = document.getElementById('advRuleCategorySelect');
    if (advCat) {
        const prevAdv = advCat.value;
        advCat.innerHTML = '<option value="">— تصنيف (اختياري) —</option>' + opts;
        advCat.value = categories.some((c) => String(c.id) === String(prevAdv)) ? prevAdv : '';
    }
    if (filterCategory) {
        const prev = filterCategory.value;
        filterCategory.innerHTML = '<option value="">كل التصنيفات</option>' + opts;
        filterCategory.value = categories.some((c) => String(c.id) === String(prev)) ? prev : '';
        if (!filterCategory.value) state.categoryId = null;
    }
}

function renderCategoriesManage() {
    if (categories.length === 0) {
        categoriesList.innerHTML = '<p style="font-size:0.88em;color:var(--color-text-secondary,#888);">لا توجد تصنيفات بعد — أنشئ أول تصنيف من الأعلى.</p>';
        return;
    }
    categoriesList.innerHTML = categories.map((c) => `
        <div class="manage-row" data-id="${safeId(c.id)}">
            <span class="cat-dot" style="--cat-color:${safeColor(c.color)}"></span>
            <span class="manage-row-main">${escapeHtml(c.name)}</span>
            <button class="mini-btn" data-rename="${safeId(c.id)}">إعادة تسمية</button>
            <button class="mini-btn danger" data-delete="${safeId(c.id)}">حذف</button>
        </div>
    `).join('');
    categoriesList.querySelectorAll('[data-rename]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const cat = categoryById(btn.dataset.rename);
            const name = window.prompt('اسم التصنيف الجديد:', cat?.name || '');
            if (name === null) return;
            const { ok, data } = await callMailboxApi({ action: 'rename_category', category_id: btn.dataset.rename, name: name.trim() });
            if (!ok || !data?.success) {
                showToast(data?.error === 'already_exists' ? 'تصنيف بهذا الاسم موجود' : 'تعذّرت إعادة التسمية', 'error');
                return;
            }
            showToast('تمت إعادة التسمية', 'success');
            await loadCategories();
            await loadEmails({ silent: true });
        });
    });
    categoriesList.querySelectorAll('[data-delete]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const cat = categoryById(btn.dataset.delete);
            if (!window.confirm(`حذف تصنيف «${cat?.name || ''}»؟ قواعده تُحذف معه، ورسائله تصير بلا تصنيف.`)) return;
            const { ok, data } = await callMailboxApi({ action: 'delete_category', category_id: btn.dataset.delete });
            if (!ok || !data?.success) {
                showToast('تعذّر حذف التصنيف', 'error');
                return;
            }
            showToast('تم حذف التصنيف', 'success');
            await loadCategories();
            await loadRules();
            await loadEmails({ silent: true });
            loadDashboard({ silent: true });
        });
    });
}

function renderRulesManage() {
    ensureAdvancedRulesUI();
    if (rules.length === 0) {
        rulesList.innerHTML = '<p style="font-size:0.88em;color:var(--color-text-secondary,#888);">لا توجد قواعد بعد — أنشئ قاعدة ليُصنَّف الوارد الجديد تلقائيًا.</p>';
        return;
    }
    rulesList.innerHTML = rules.map((r) => {
        const conds = Array.isArray(r.conditions) ? r.conditions : [];
        const acts = r.actions || {};
        if (conds.length > 0) {
            const condText = conds.map((c) => `${c.field} ${c.op} «${c.value}»`).join(' و ');
            const actText = [
                acts.category_id ? `تصنيف: ${escapeHtml(categoryById(acts.category_id)?.name || '')}` : '',
                acts.mark_important ? 'مهمة' : '',
                acts.mark_spam ? 'سبام' : '',
                acts.mark_low_priority ? 'غير هامة' : '',
            ].filter(Boolean).join(' + ');
            return `
                <div class="manage-row" data-id="${safeId(r.id)}">
                    <span class="manage-row-main" dir="ltr" style="text-align:left;">متقدمة: ${escapeHtml(condText)}</span>
                    <span class="manage-row-sub"><span class="mb-inline-ico">${ICONS.arrow}</span> ${actText || '—'}</span>
                    <button class="mini-btn danger" data-delete="${safeId(r.id)}">حذف</button>
                </div>
            `;
        }
        return `
            <div class="manage-row" data-id="${safeId(r.id)}">
                <span class="manage-row-main" dir="ltr" style="text-align:left;">${r.match_type === 'sender' ? 'مرسل: ' : 'نطاق: '}${escapeHtml(r.match_value)}</span>
                <span class="manage-row-sub"><span class="mb-inline-ico">${ICONS.arrow}</span> ${escapeHtml(r.category_name || '')}</span>
                <button class="mini-btn danger" data-delete="${safeId(r.id)}">حذف</button>
            </div>
        `;
    }).join('');
    rulesList.querySelectorAll('[data-delete]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (!window.confirm('حذف هذه القاعدة؟ لن يُصنَّف الوارد الجديد بها بعد الآن.')) return;
            const { ok, data } = await callMailboxApi({ action: 'delete_rule', rule_id: btn.dataset.delete });
            if (!ok || !data?.success) {
                showToast('تعذّر حذف القاعدة', 'error');
                return;
            }
            showToast('تم حذف القاعدة', 'success');
            await loadRules();
        });
    });
}

async function loadCategories() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_categories' });
        if (!ok || !data?.success) return;
        categories = data.categories || [];
        renderCategoriesManage();
        renderCategorySelects();
    } catch (err) {
        console.error('Categories load error:', err);
    }
}

async function loadRules() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_rules' });
        if (!ok || !data?.success) return;
        rules = data.rules || [];
        renderRulesManage();
    } catch (err) {
        console.error('Rules load error:', err);
    }
}

async function handleCreateCategory() {
    const name = newCategoryName.value.trim();
    const color = newCategoryColor.value;
    if (!name) {
        showToast('اكتب اسم التصنيف أولاً', 'error');
        return;
    }
    const { ok, data } = await callMailboxApi({ action: 'create_category', name, color });
    if (!ok || !data?.success) {
        if (data?.error === 'already_exists') showToast('تصنيف بهذا الاسم موجود', 'error');
        else if (data?.error === 'category_limit') showToast('وصلت للحد الأقصى — 20 تصنيفًا', 'error');
        else showToast('تعذّر إنشاء التصنيف', 'error');
        return;
    }
    showToast('تم إنشاء التصنيف', 'success');
    newCategoryName.value = '';
    await loadCategories();
}

async function handleCreateRule() {
    const matchType = ruleMatchType.value;
    const matchValue = ruleMatchValue.value.trim();
    const categoryId = ruleCategorySelect.value;
    if (!matchValue) {
        showToast('اكتب المرسل أو النطاق أولاً', 'error');
        return;
    }
    if (!categoryId) {
        showToast('اختر التصنيف أولاً', 'error');
        return;
    }
    const { ok, data } = await callMailboxApi({ action: 'create_rule', match_type: matchType, match_value: matchValue, category_id: categoryId });
    if (!ok || !data?.success) {
        if (data?.error === 'already_exists') showToast('هذه القاعدة موجودة', 'error');
        else if (data?.error === 'invalid_match_value') showToast(matchType === 'sender' ? 'اكتب بريدًا صحيحًا (name@example.com)' : 'اكتب نطاقًا صحيحًا (example.com)', 'error');
        else showToast('تعذّر إنشاء القاعدة', 'error');
        return;
    }
    const n = Number(data.backfilled || 0);
    showToast(n > 0 ? `تم إنشاء القاعدة وطُبقت على ${n} رسالة واردة` : 'تم إنشاء القاعدة', 'success');
    ruleMatchValue.value = '';
    await loadRules();
    await loadEmails({ silent: true });
    loadDashboard({ silent: true });
}

/* ── الإجراءات الجماعية ───────────────────────────────────────────────── */

function updateBulkBar() {
    bulkBar.classList.toggle('visible', selectedIds.size > 0);
    bulkCount.textContent = selectedIds.size === 1 ? 'رسالة واحدة محددة' : `${selectedIds.size} رسائل محددة`;
    const visibleIds = emails.map((e) => String(e.id));
    selectAllCheckbox.checked = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    selectAllCheckbox.indeterminate = !selectAllCheckbox.checked
        && visibleIds.some((id) => selectedIds.has(id));
}

async function bulkAction(bulk_action, category_id) {
    if (selectedIds.size === 0) return;
    const ids = [...selectedIds];
    try {
        const { ok, data } = await callMailboxApi({
            action: 'bulk_label', message_ids: ids, bulk_action,
            ...(category_id ? { category_id } : {}),
        });
        if (!ok || !data?.success) throw new Error(data?.error || 'bulk failed');
        showToast(`تم تنفيذ الإجراء على ${data.updated} رسالة`, 'success');
        selectedIds = new Set();
        await loadEmails({ silent: true });
        loadDashboard({ silent: true });
    } catch (err) {
        console.error('Bulk action error:', err);
        showToast('تعذّر تنفيذ الإجراء الجماعي', 'error');
    }
}

/* ── المجلدات والفلاتر والتحديث ───────────────────────────────────────── */

async function switchFolder(folder) {
    state.folder = folder;
    state.offset = 0;
    selectedEmailId = null;
    currentThread = null;
    selectedIds = new Set();
    currentDirection = folder === 'sent' ? 'outbound' : 'inbound';
    document.querySelectorAll('#folderList .folder-item').forEach((btn) => {
        const isActive = btn.dataset.folder === folder;
        btn.classList.toggle('active', isActive);
        if (isActive) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });
    closeDrawer({ returnFocus: window.innerWidth <= 1023 });
    mailboxLayout.classList.toggle('settings-open', folder === 'settings');
    mailboxLayout.classList.toggle('sessions-open', folder === 'sessions');
    if (settingsManage) settingsManage.hidden = folder !== 'settings';
    mailDetail.classList.remove('detail-open');
    updateBulkBar();
    if (folder === 'settings') { renderSettings(); return; }
    if (folder === 'sessions') { await renderSessions(); return; }
    if (folder === 'follow_ups') { renderFollowUpsList(); return; }
    if (folder === 'scheduled') { await renderScheduledList(); return; }
    await loadEmails();
}

function resetFilters() {
    state.query = '';
    state.unreadOnly = false;
    state.starredOnly = false;
    state.newRepliesOnly = false;
    state.needsReplyOnly = false;
    state.hasAttachment = false;
    state.categoryId = null;
    senderViewEmail = null;
    state.sender = '';
    state.dateFrom = '';
    state.dateTo = '';
    state.sort = 'newest';
    state.offset = 0;
    searchInput.value = '';
    filterUnread.checked = false;
    filterStarred.checked = false;
    filterNewReplies.checked = false;
    filterNeedsReply.checked = false;
    filterAttachments.checked = false;
    if (savedSearchSelect) savedSearchSelect.value = '';
    filterSender.value = '';
    if (filterCategory) filterCategory.value = '';
    filterDateFrom.value = '';
    filterDateTo.value = '';
    sortSelect.value = 'newest';
    updateFiltersToggle();
}

/** نقطة زرقاء على زر «الفلاتر» عند وجود أي فلتر نشط. */
function updateFiltersToggle() {
    if (!filtersToggle) return;
    const active = state.unreadOnly || state.starredOnly || state.newRepliesOnly || state.needsReplyOnly
        || state.hasAttachment || Boolean(state.sender) || Boolean(state.dateFrom) || Boolean(state.dateTo) || Boolean(state.categoryId);
    filtersToggle.classList.toggle('has-active', Boolean(active));
}

async function handleChangePassword(event) {
    event.preventDefault();
    const current = currentPassword.value;
    const next = newPassword.value;
    const confirm = confirmPassword.value;
    changePasswordStatus.textContent = '';
    if (next.length < 8) {
        changePasswordStatus.textContent = 'كلمة المرور الجديدة قصيرة — 8 أحرف على الأقل';
        changePasswordStatus.style.color = 'var(--color-danger)';
        return;
    }
    if (next !== confirm) {
        changePasswordStatus.textContent = 'كلمتا المرور الجديدتان غير متطابقتين';
        changePasswordStatus.style.color = 'var(--color-danger)';
        return;
    }
    try {
        const { ok, data } = await callMailboxApi({
            action: 'change_password',
            current_password: current,
            new_password: next,
        });
        if (!ok || !data?.success) {
            if (data?.error === 'wrong_current_password') {
                changePasswordStatus.textContent = 'كلمة المرور الحالية غير صحيحة';
            } else if (data?.error === 'weak_password') {
                changePasswordStatus.textContent = 'كلمة المرور الجديدة ضعيفة — 8 أحرف على الأقل';
            } else if (data?.error === 'same_password') {
                changePasswordStatus.textContent = 'كلمة المرور الجديدة مطابقة للقديمة';
            } else {
                changePasswordStatus.textContent = data?.error || 'تعذّر تغيير كلمة المرور';
            }
            changePasswordStatus.style.color = 'var(--color-danger)';
            return;
        }
        changePasswordStatus.textContent = 'تم تغيير كلمة المرور بنجاح';
        changePasswordStatus.style.color = 'var(--color-success)';
        showToast('تم تغيير كلمة المرور بنجاح', 'success');
        changePasswordForm.reset();
    } catch (err) {
        console.error('Change password error:', err);
        changePasswordStatus.textContent = 'تعذّر تغيير كلمة المرور — حاول مجددًا';
        changePasswordStatus.style.color = 'var(--color-danger)';
    }
}

/** التحديث التلقائي: يعيد تحميل البيانات فقط — لا يمسّ الاستعلام
 *  ولا المجلد ولا الفلاتر ولا الرسالة المختارة. يُتخطَّى كليًا
 *  أثناء فتح محادثة حتى لا يهتز العرض تحت يد الموظف. */
function refreshCurrentList() {
    if (selectedEmailId) return;
    loadEmails({ silent: true });
    loadDashboard({ silent: true });
}


/* ══ التوسعات 2–4: قوالب، إعدادات، إشعارات، جلسات، بحث محفوظ ══ */

function formatAvgReply(minutes) {
    if (minutes === null || minutes === undefined) return '—';
    const m = Math.round(Number(minutes));
    if (m < 60) return `${m} دقيقة`;
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return rest ? `${h} س ${rest} د` : `${h} ساعة`;
}

/** هل الآن داخل ساعات «عدم الإزعاج»؟ (نطاقات ليلية تعبر منتصف الليل). */
function isDndNow() {
    if (!settings.dnd_enabled || !settings.dnd_start || !settings.dnd_end) return false;
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    const toMin = (t) => {
        const [h, m] = String(t).split(':').map(Number);
        return h * 60 + (m || 0);
    };
    const start = toMin(settings.dnd_start);
    const end = toMin(settings.dnd_end);
    if (start === end) return false;
    return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end);
}

function updateTitleBadge(n) {
    const base = 'بريد الموظف — Mad3oom';
    document.title = n > 0 ? `(${n}) ${base}` : base;
    updateFaviconBadge(n);
}

/** شارة عدد غير المقروء على أيقونة الصفحة (canvas — بلا ملف خارجي). */
function updateFaviconBadge(n) {
    try {
        let link = document.querySelector('link[rel="icon"]');
        if (!link) {
            link = document.createElement('link');
            link.rel = 'icon';
            document.head.appendChild(link);
        }
        if (n <= 0) return;
        const canvas = document.createElement('canvas');
        canvas.width = 32; canvas.height = 32;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#dc3545';
        ctx.beginPath(); ctx.arc(16, 16, 15, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 17px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(n > 99 ? '99+' : String(n), 16, 17);
        link.href = canvas.toDataURL();
    } catch (_e) { /* الشارة تجميلية */ }
}

/** إشعار بريد جديد: داخل الصفحة دائمًا، والمتصفح فقط بإذن وتبويب مخفي وبلا DND. */
function checkNewMail(unread) {
    if (lastUnreadTotal === null) { lastUnreadTotal = unread; return; }
    const diff = unread - lastUnreadTotal;
    lastUnreadTotal = unread;
    if (diff <= 0) return;
    if (settings.notify_new_mail === false) return;
    showToast(`وصلت ${diff === 1 ? 'رسالة جديدة' : `${diff} رسائل جديدة`}`, 'success');
    if (!settings.notify_browser) return;
    if (isDndNow()) return;
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        try { new Notification('بريد جديد — Mad3oom', { body: diff === 1 ? 'وصلت رسالة جديدة' : `وصلت ${diff} رسائل جديدة` }); } catch (_e) { /* تجاهل */ }
    }
}

/** تحديث تسمية زر أيقوني دون مسح أيقونته SVG (span داخلي + aria). */
function setBtnLabel(btn, text) {
    if (!btn) return;
    const label = btn.querySelector('.mb-btn-label');
    if (label) label.textContent = text;
    btn.setAttribute('aria-label', text);
    btn.title = text;
}

function applyTheme(theme) {
    const t = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.mailboxTheme = t;
    setBtnLabel(themeToggleBtn, t === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن');
}

function applyFontSize(size) {
    document.documentElement.dataset.mailboxFont = ['small', 'large'].includes(size) ? size : 'medium';
}

/** قاموس مصغّر لواجهة الصندوق (التنقل والأفعال)؛ المحتوى الديناميكي يبقى عربيًا. */
const MAILBOX_I18N = {
    en: {
        inbox: 'Inbox', sent: 'Sent', spam: 'Spam', starred: 'Starred', low_priority: 'Low priority',
        archive: 'Archive', drafts: 'Drafts', snoozed: 'Snoozed', trash: 'Trash',
        needs_reply: 'Needs reply', follow_ups: 'Follow-ups', scheduled: 'Scheduled',
        settings: 'Settings', sessions: 'Active sessions', newMessage: 'New message',
        searchPlaceholder: 'Search subject, sender or body...', refresh: 'Refresh',
    },
    ar: {
        inbox: 'الوارد', sent: 'الصادر', spam: 'البريد المزعج', starred: 'المميزة', low_priority: 'غير هام',
        archive: 'الأرشيف', drafts: 'المسودات', snoozed: 'المؤجلة', trash: 'السلة',
        needs_reply: 'يحتاج رد', follow_ups: 'يحتاج متابعة', scheduled: 'مجدولة الإرسال',
        settings: 'الإعدادات', sessions: 'الجلسات النشطة', newMessage: 'رسالة جديدة',
        searchPlaceholder: 'بحث في الموضوع أو المرسل أو النص...', refresh: 'تحديث',
    },
};

function applyLanguage(lang) {
    const l = lang === 'en' ? 'en' : 'ar';
    const dict = MAILBOX_I18N[l];
    document.documentElement.lang = l;
    document.documentElement.dir = l === 'en' ? 'ltr' : 'rtl';
    document.querySelectorAll('#folderList .folder-item[data-folder]').forEach((btn) => {
        const label = btn.querySelector('.folder-label');
        if (label && dict[btn.dataset.folder]) label.textContent = dict[btn.dataset.folder];
    });
    if (composeBtn) {
        const label = composeBtn.querySelector('.mb-btn-label');
        if (label) label.textContent = dict.newMessage;
    }
    if (searchInput) searchInput.placeholder = dict.searchPlaceholder;
    setBtnLabel(refreshBtn, dict.refresh);
    if (langToggleBtn) {
        const label = langToggleBtn.querySelector('.mb-btn-label');
        if (label) label.textContent = l === 'en' ? 'العربية' : 'English';
        langToggleBtn.setAttribute('aria-label', l === 'en' ? 'Switch to Arabic' : 'التبديل إلى English');
    }
}

function applyTemplateVariables(text, name, email) {
    const myName = currentDisplayName || '';
    return String(text || '')
        .replace(/\{\{\s*name\s*\}\}/g, name || '')
        .replace(/\{\{\s*email\s*\}\}/g, email || '')
        .replace(/\{\{\s*my_name\s*\}\}/g, myName);
}

/** إكمال تلقائي للمستلمين من سجل الإرسال الخاص بالموظف فقط (min حرفين، أعلى 5). */
function attachAutocomplete(inputEl, listEl) {
    if (!inputEl || !listEl) return;
    let timer = null;
    inputEl.addEventListener('input', () => {
        clearTimeout(timer);
        const parts = inputEl.value.split(',');
        const current = parts[parts.length - 1].trim();
        if (current.length < 2) { listEl.hidden = true; return; }
        timer = setTimeout(async () => {
            try {
                const { ok, data } = await callMailboxApi({ action: 'suggest_recipients', q: current });
                const recips = (ok && data?.success ? data.recipients : []).slice(0, 5);
                if (!recips.length) { listEl.hidden = true; return; }
                listEl.innerHTML = recips.map((r) =>
                    `<button type="button" data-email="${escapeHtml(r.email)}">${escapeHtml(r.email)} <span style="color:var(--color-text-secondary,#888);">(${Number(r.count) || 0})</span></button>`).join('');
                listEl.hidden = false;
                listEl.querySelectorAll('button').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        parts[parts.length - 1] = ' ' + btn.dataset.email;
                        inputEl.value = parts.join(',').trim();
                        listEl.hidden = true;
                        inputEl.focus();
                    });
                });
            } catch (_e) { listEl.hidden = true; }
        }, 250);
    });
    inputEl.addEventListener('blur', () => setTimeout(() => { listEl.hidden = true; }, 200));
}

/**
 * تأجيل الإرسال 10 ثوانٍ مع زر تراجع — ليست استرجاعًا حقيقيًا:
 * بعد قبول Resend لا يمكن سحب الرسالة. الرسالة محفوظة كمسودة
 * أثناء المهلة فلا تضيع لو أُغلقت الصفحة.
 */
function delayedSend({ label, draftKey, fire, onSent, onCancel, onError }) {
    if (pendingSend) pendingSend.cancel(true);
    let secondsLeft = 10;
    let cancelled = false;
    let timer = null;
    const render = () => {
        undoBarText.textContent = `${label} (${secondsLeft} ث) — يمكنك التراجع`;
    };
    const cleanup = () => {
        clearInterval(timer);
        undoBar.classList.remove('visible');
        if (pendingSend && pendingSend.id === id) pendingSend = null;
    };
    const id = Date.now();
    const cancel = (silent) => {
        cancelled = true;
        cleanup();
        if (!silent && onCancel) onCancel();
    };
    const fireNow = async () => {
        cleanup();
        try {
            await fire();
            if (onSent) await onSent();
        } catch (err) {
            console.error('Delayed send error:', err);
            if (onError) onError(err);
        }
    };
    pendingSend = { id, cancel };
    render();
    undoBar.classList.add('visible');
    undoBarUndoBtn.onclick = () => cancel(false);
    undoBarSendNowBtn.onclick = () => { if (!cancelled) fireNow(); };
    timer = setInterval(() => {
        secondsLeft -= 1;
        if (secondsLeft <= 0) { fireNow(); return; }
        render();
    }, 1000);
}

const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;
function addComposeAttachments(files) {
    const list = document.getElementById('composeAttList');
    for (const file of (files || [])) {
        if (composeAttachments.length >= 10) { showToast('حد 10 ملفات كحد أقصى', 'error'); break; }
        if (file.size > MAX_ATTACHMENT_SIZE) { showToast(`الملف ${file.name} أكبر من 5 ميجا`, 'error'); continue; }
        const reader = new FileReader();
        reader.onload = () => {
            const base64 = String(reader.result || '').split(',')[1] || '';
            composeAttachments.push({ filename: file.name, content_type: file.type || 'application/octet-stream', size: file.size, content_base64: base64 });
            renderComposeAttList();
        };
        reader.readAsDataURL(file);
    }
}

function renderComposeAttList() {
    const list = document.getElementById('composeAttList');
    if (!list) return;
    list.innerHTML = composeAttachments.map((a, i) => `
        <span class="cat-chip">${escapeHtml(a.filename)} (${Math.round(a.size / 1024)} ك.ب)
            <button type="button" class="mini-btn" data-remove-att="${i}" aria-label="إزالة المرفق" title="إزالة المرفق">${ICONS.x}</button>
        </span>`).join('');
    list.querySelectorAll('[data-remove-att]').forEach((btn) => {
        btn.addEventListener('click', () => {
            composeAttachments.splice(Number(btn.dataset.removeAtt), 1);
            renderComposeAttList();
        });
    });
}

/* ── الإعدادات (توقيع، مظهر، إشعارات، عدم إزعاج، خارج المكتب، TOTP) ── */

async function loadSettings() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'get_settings' });
        if (ok && data?.success && data.settings) {
            settings = data.settings;
            applyTheme(settings.theme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
            applyLanguage(settings.language || 'ar');
            applyFontSize(settings.font_size || 'medium');
        }
    } catch (err) { console.error('Settings load error:', err); }
}

function renderSettings() {
    mailListCount.textContent = 'الإعدادات';
    loadMoreWrap.hidden = true;
    mailList.innerHTML = `
        <div class="empty-state">${ICONS.inboxEmpty}<p>الإعدادات تظهر في لوحة القراءة — عدّل واحفظ من هناك.</p></div>
    `;
    mailDetail.classList.add('detail-open');
    mailDetail.innerHTML = `
        <div class="mail-detail-header"><h2>إعدادات صندوق البريد</h2></div>
        <div class="mail-body-wrap">
            <form id="settingsForm">
                <div class="form-group">
                    <label for="setSignature">التوقيع (يُلحق تلقائيًا بكل رسالة صادرة)</label>
                    <textarea id="setSignature" class="form-control" rows="3" placeholder="مثال: أحمد — دعم Mad3oom">${escapeHtml(settings.signature || '')}</textarea>
                </div>
                <div class="form-group">
                    <label for="setFollowUpDays">تذكير المتابعة بعد (أيام)</label>
                    <input type="number" id="setFollowUpDays" class="form-control" min="1" max="30" value="${Math.min(30, Math.max(1, Number(settings.follow_up_days) || 3))}">
                </div>
                <div class="form-group">
                    <label for="setTheme">المظهر</label>
                    <select id="setTheme" class="form-control">
                        <option value="light" ${settings.theme !== 'dark' ? 'selected' : ''}>فاتح</option>
                        <option value="dark" ${settings.theme === 'dark' ? 'selected' : ''}>داكن</option>
                    </select>
                </div>
                <div class="form-group">
                    <label for="setLanguage">اللغة</label>
                    <select id="setLanguage" class="form-control">
                        <option value="ar" ${settings.language !== 'en' ? 'selected' : ''}>العربية</option>
                        <option value="en" ${settings.language === 'en' ? 'selected' : ''}>English</option>
                    </select>
                </div>
                <div class="form-group">
                    <label for="setFontSize">حجم الخط</label>
                    <select id="setFontSize" class="form-control">
                        <option value="small" ${settings.font_size === 'small' ? 'selected' : ''}>صغير</option>
                        <option value="medium" ${settings.font_size !== 'small' && settings.font_size !== 'large' ? 'selected' : ''}>متوسط</option>
                        <option value="large" ${settings.font_size === 'large' ? 'selected' : ''}>كبير</option>
                    </select>
                </div>
                <div class="form-group">
                    <label><input type="checkbox" id="setNotifyNewMail" ${settings.notify_new_mail !== false ? 'checked' : ''}> إشعار داخل الصفحة عند وصول بريد جديد</label>
                    <label><input type="checkbox" id="setNotifyBrowser" ${settings.notify_browser ? 'checked' : ''}> إشعار المتصفح (يطلب إذنًا مرة واحدة)</label>
                    <label><input type="checkbox" id="setConfirmBeforeSend" ${settings.confirm_before_send ? 'checked' : ''}> تأكيد قبل الإرسال</label>
                    <label><input type="checkbox" id="setTrackOpens" ${settings.track_opens !== false ? 'checked' : ''}> عرض إشعارات فتح الرسائل المرسلة (تتبع Resend على مستوى النطاق)</label>
                </div>
                <div class="form-group">
                    <label><input type="checkbox" id="setDndEnabled" ${settings.dnd_enabled ? 'checked' : ''}> عدم الإزعاج (لا إشعارات متصفح في هذه الساعات)</label>
                    <div style="display:flex;gap:0.6rem;">
                        <input type="time" id="setDndStart" class="form-control" value="${escapeHtml(settings.dnd_start || '')}">
                        <input type="time" id="setDndEnd" class="form-control" value="${escapeHtml(settings.dnd_end || '')}">
                    </div>
                </div>
                <div class="form-group">
                    <label><input type="checkbox" id="setOooEnabled" ${settings.ooo_enabled ? 'checked' : ''}> رد تلقائي خارج المكتب</label>
                    <textarea id="setOooMessage" class="form-control" rows="3" placeholder="مثال: أنا خارج المكتب حتى الأحد، سأرد فور عودتي.">${escapeHtml(settings.ooo_message || '')}</textarea>
                    <div style="display:flex;gap:0.6rem;margin-top:0.5rem;">
                        <input type="datetime-local" id="setOooStart" class="form-control" value="${settings.ooo_start ? escapeHtml(String(settings.ooo_start).slice(0, 16)) : ''}">
                        <input type="datetime-local" id="setOooEnd" class="form-control" value="${settings.ooo_end ? escapeHtml(String(settings.ooo_end).slice(0, 16)) : ''}">
                    </div>
                    <p style="font-size:0.82em;color:var(--color-text-secondary,#888);">يُرسل الرد مرة واحدة لكل مرسل كل 7 أيام، عبر مهمة الإرسال المجدول.</p>
                </div>
                <div class="reply-box-actions">
                    <button type="submit" class="btn btn-primary">حفظ الإعدادات</button>
                    <span id="settingsStatus" style="font-weight:600;font-size:0.9em;"></span>
                </div>
            </form>
            <hr style="margin:1.5rem 0;border-color:var(--color-border);">
            <h3 style="margin-bottom:0.75rem;">المصادقة الثنائية (TOTP)</h3>
            <div id="totpSection"><p style="font-size:0.9em;">جارٍ التحميل...</p></div>
            <hr style="margin:1.5rem 0;border-color:var(--color-border);">
            <h3 style="margin-bottom:0.75rem;">القوالب الجاهزة</h3>
            <div id="templatesManage"></div>
            <hr style="margin:1.5rem 0;border-color:var(--color-border);">
            <h3 style="margin-bottom:0.75rem;">قائمة الحظر</h3>
            <div id="blocklistManage"><p style="font-size:0.9em;">جارٍ التحميل...</p></div>
            <hr style="margin:1.5rem 0;border-color:var(--color-border);">
            <h3 style="margin-bottom:0.75rem;">المرسلون المميزون (VIP)</h3>
            <div id="vipManage"><p style="font-size:0.9em;">جارٍ التحميل...</p></div>
            <hr style="margin:1.5rem 0;border-color:var(--color-border);">
            <h3 style="margin-bottom:0.75rem;">نسخة من الصندوق</h3>
            <p style="font-size:0.9em;">تصدير كل رسائلك (وارد + صادر + تسميات) كملف JSON — حد 1000 رسالة.</p>
            <button class="btn btn-secondary" id="exportMailboxBtn">تنزيل نسخة JSON</button>
        </div>
    `;
    document.getElementById('settingsForm').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const status = document.getElementById('settingsStatus');
        const patch = {
            signature: document.getElementById('setSignature').value.trim() || null,
            follow_up_days: Number(document.getElementById('setFollowUpDays').value) || 3,
            theme: document.getElementById('setTheme').value,
            language: document.getElementById('setLanguage').value,
            font_size: document.getElementById('setFontSize').value,
            notify_new_mail: document.getElementById('setNotifyNewMail').checked,
            notify_browser: document.getElementById('setNotifyBrowser').checked,
            confirm_before_send: document.getElementById('setConfirmBeforeSend').checked,
            track_opens: document.getElementById('setTrackOpens').checked,
            dnd_enabled: document.getElementById('setDndEnabled').checked,
            dnd_start: document.getElementById('setDndStart').value || null,
            dnd_end: document.getElementById('setDndEnd').value || null,
            ooo_enabled: document.getElementById('setOooEnabled').checked,
            ooo_message: document.getElementById('setOooMessage').value.trim() || null,
            ooo_start: document.getElementById('setOooStart').value ? new Date(document.getElementById('setOooStart').value).toISOString() : null,
            ooo_end: document.getElementById('setOooEnd').value ? new Date(document.getElementById('setOooEnd').value).toISOString() : null,
        };
        try {
            const { ok, data } = await callMailboxApi({ action: 'set_settings', ...patch });
            if (!ok || !data?.success) throw new Error(data?.error || 'save failed');
            settings = { ...settings, ...patch };
            applyTheme(settings.theme);
            applyLanguage(settings.language);
            applyFontSize(settings.font_size);
            if (patch.notify_browser && 'Notification' in window && Notification.permission === 'default') {
                try { await Notification.requestPermission(); } catch (_e) { /* مرة واحدة فقط */ }
            }
            status.textContent = 'تم حفظ الإعدادات';
            status.style.color = 'var(--color-success)';
            showToast('تم حفظ الإعدادات', 'success');
        } catch (err) {
            console.error('Settings save error:', err);
            status.textContent = 'تعذّر حفظ الإعدادات';
            status.style.color = 'var(--color-danger)';
        }
    });
    document.getElementById('exportMailboxBtn').addEventListener('click', exportMailbox);
    renderTemplatesManage();
    renderTotpSection();
    loadBlocklist();
    loadVipSenders();
}

async function exportMailbox() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'export_mailbox' });
        if (!ok || !data?.success) throw new Error(data?.error || 'export failed');
        const blob = new Blob([JSON.stringify(data.messages || [], null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `mailbox-export-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast(`تم تنزيل النسخة (${(data.messages || []).length} رسالة)`, 'success');
    } catch (err) {
        console.error('Export error:', err);
        showToast('تعذّر تصدير النسخة', 'error');
    }
}

/* ── القوالب ── */

async function loadTemplates() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_templates' });
        if (ok && data?.success) templates = data.templates || [];
    } catch (err) { console.error('Templates load error:', err); }
}

function renderTemplatesManage() {
    const host = document.getElementById('templatesManage');
    if (!host) return;
    host.innerHTML = `
        <div class="form-group">
            <input type="text" id="newTemplateTitle" class="form-control" placeholder="عنوان القالب" style="margin-bottom:0.5rem;">
            <textarea id="newTemplateBody" class="form-control" rows="3" placeholder="نص القالب — يدعم {{name}} و{{email}} و{{my_name}}"></textarea>
            <button class="btn btn-secondary btn-sm" id="createTemplateBtn" style="margin-top:0.5rem;">إنشاء قالب</button>
            <p style="font-size:0.82em;color:var(--color-text-secondary,#888);">المتغيرات: {{name}} اسم المستلم، {{email}} بريده، {{my_name}} اسمك.</p>
        </div>
        ${templates.length ? templates.map((t) => `
            <div class="manage-row" data-id="${safeId(t.id)}">
                <span class="manage-row-main">${escapeHtml(t.title)}</span>
                <span class="manage-row-sub">${escapeHtml((t.body || '').slice(0, 60))}</span>
                <button class="mini-btn danger" data-delete-tpl="${safeId(t.id)}">حذف</button>
            </div>`).join('') : '<p style="font-size:0.88em;color:var(--color-text-secondary,#888);">لا توجد قوالب بعد.</p>'}
    `;
    document.getElementById('createTemplateBtn').addEventListener('click', async () => {
        const title = document.getElementById('newTemplateTitle').value.trim();
        const body = document.getElementById('newTemplateBody').value.trim();
        if (!title || !body) { showToast('اكتب عنوان القالب ونصه', 'error'); return; }
        const { ok, data } = await callMailboxApi({ action: 'create_template', title, body });
        if (!ok || !data?.success) {
            showToast(data?.error === 'already_exists' ? 'قالب بهذا العنوان موجود' : data?.error === 'template_limit' ? 'وصلت للحد الأقصى — 20 قالبًا' : 'تعذّر إنشاء القالب', 'error');
            return;
        }
        showToast('تم إنشاء القالب', 'success');
        await loadTemplates();
        renderTemplatesManage();
    });
    host.querySelectorAll('[data-delete-tpl]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const { ok, data } = await callMailboxApi({ action: 'delete_template', template_id: btn.dataset.deleteTpl });
            if (!ok || !data?.success) { showToast('تعذّر حذف القالب', 'error'); return; }
            showToast('تم حذف القالب', 'success');
            await loadTemplates();
            renderTemplatesManage();
        });
    });
}

/* ── TOTP والجلسات ── */

function renderTotpSection() {
    const host = document.getElementById('totpSection');
    if (!host) return;
    host.innerHTML = `
        <p style="font-size:0.9em;">فعّل المصادقة الثنائية لحماية صندوقك برمز من تطبيق مصادقة (Google Authenticator أو غيره).</p>
        <button class="btn btn-secondary btn-sm" id="totpSetupBtn">إعداد المصادقة الثنائية</button>
        <div id="totpSetupBox" hidden style="margin-top:0.75rem;">
            <p style="font-size:0.88em;word-break:break-all;">أضف هذا الرابط في تطبيق المصادقة:<br><code id="totpUrlText" dir="ltr"></code></p>
            <div class="form-group">
                <label for="totpConfirmCode">رمز التفعيل (6 أرقام)</label>
                <input type="text" id="totpConfirmCode" class="form-control" maxlength="6" inputmode="numeric" dir="ltr" style="text-align:left;">
            </div>
            <button class="btn btn-primary btn-sm" id="totpConfirmBtn">تفعيل</button>
            <button class="btn btn-secondary btn-sm" id="totpDisableBtn">تعطيل المصادقة الثنائية</button>
            <span id="totpSetupStatus" style="font-size:0.88em;font-weight:600;"></span>
        </div>
    `;
    document.getElementById('totpSetupBtn').addEventListener('click', async () => {
        const box = document.getElementById('totpSetupBox');
        const { ok, data } = await callMailboxApi({ action: 'totp_setup' });
        if (!ok || !data?.success || !data?.otpauth_url) {
            showToast('تعذّر بدء إعداد المصادقة الثنائية', 'error');
            return;
        }
        document.getElementById('totpUrlText').textContent = data.otpauth_url;
        box.hidden = false;
    });
    document.getElementById('totpConfirmBtn').addEventListener('click', async () => {
        const code = document.getElementById('totpConfirmCode').value.trim();
        const st = document.getElementById('totpSetupStatus');
        const { ok, data } = await callMailboxApi({ action: 'totp_confirm', totp_code: code });
        if (!ok || !data?.success) { st.textContent = 'الرمز غير صحيح — حاول مجددًا'; st.style.color = 'var(--color-danger)'; return; }
        st.textContent = 'تم تفعيل المصادقة الثنائية';
        st.style.color = 'var(--color-success)';
        showToast('تم تفعيل المصادقة الثنائية', 'success');
    });
    document.getElementById('totpDisableBtn').addEventListener('click', async () => {
        if (!window.confirm('تعطيل المصادقة الثنائية؟ سيعود الدخول بكلمة المرور فقط.')) return;
        const { ok, data } = await callMailboxApi({ action: 'totp_disable' });
        if (!ok || !data?.success) { showToast('تعذّر تعطيل المصادقة الثنائية', 'error'); return; }
        showToast('تم تعطيل المصادقة الثنائية', 'success');
    });
}

async function handleTotpLogin(event) {
    event.preventDefault();
    const code = totpCode.value.trim();
    if (!/^\d{6}$/.test(code)) {
        totpError.textContent = 'اكتب الرمز المكوّن من 6 أرقام';
        totpError.hidden = false;
        return;
    }
    totpError.hidden = true;
    try {
        const { status, data } = await callPublic('mailbox-login', {
            challenge_token: totpChallengeToken, totp_code: code,
        });
        if (status === 401 || data?.error === 'invalid_credentials' || data?.error === 'invalid_totp') {
            totpError.textContent = 'الرمز غير صحيح أو منتهي — حاول مجددًا';
            totpError.hidden = false;
            return;
        }
        if (!data?.success || !data?.session_token) {
            totpError.textContent = data?.error || 'تعذّر تأكيد الدخول';
            totpError.hidden = false;
            return;
        }
        localStorage.setItem(SESSION_KEY, data.session_token);
        localStorage.setItem(EMAIL_KEY, data.email || loginEmail.value.trim());
        currentDisplayName = data.display_name || '';
        totpChallengeToken = null;
        loginTotpForm.hidden = true;
        loginForm.hidden = false;
        showMailboxView();
        await loadDashboard();
        await loadCategories();
        await loadRules();
        await loadSettings();
        await loadTemplates();
        await loadSavedSearches();
        await refreshDraftsBadge();
        switchFolder('inbox');
    } catch (err) {
        console.error('TOTP login error:', err);
        totpError.textContent = 'تعذّر الاتصال — حاول مجددًا';
        totpError.hidden = false;
    }
}

async function renderSessions() {
    mailListCount.textContent = 'الجلسات النشطة';
    loadMoreWrap.hidden = true;
    mailList.innerHTML = `<div class="empty-state">${ICONS.inboxEmpty}<p>الجلسات تظهر في لوحة القراءة.</p></div>`;
    mailDetail.classList.add('detail-open');
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_sessions' });
        if (!ok || !data?.success) throw new Error(data?.error || 'load failed');
        sessions = data.sessions || [];
        mailDetail.innerHTML = `
            <div class="mail-detail-header"><h2>الجلسات النشطة</h2></div>
            <div class="mail-body-wrap">
                <p style="font-size:0.9em;">الجلسات تعرض وقت الإنشاء وآخر استخدام وانتهاء الصلاحية؛ لا تُخزَّن عناوين IP أو الأجهزة في جدول الجلسات الحالي.</p>
                ${sessions.length ? sessions.map((sess) => `
                    <div class="manage-row">
                        <span class="manage-row-main">${sess.is_current ? `الجلسة الحالية <span class="mb-inline-ico">${ICONS.check}</span>` : 'جلسة'}</span>
                        <span class="manage-row-sub">أُنشئت ${formatRelativeTime(sess.created_at)} · آخر استخدام ${sess.last_used_at ? formatRelativeTime(sess.last_used_at) : '—'} · تنتهي ${formatDate(sess.expires_at)}</span>
                        ${sess.is_current ? '' : `<button class="mini-btn danger" data-revoke="${safeId(sess.id)}">إنهاء</button>`}
                    </div>`).join('') : '<p>لا توجد جلسات.</p>'}
                <div class="reply-box-actions" style="margin-top:1rem;">
                    <button class="btn btn-secondary" id="revokeAllSessionsBtn">تسجيل الخروج من كل الأجهزة</button>
                </div>
            </div>
        `;
        mailDetail.querySelectorAll('[data-revoke]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const { ok, data: r } = await callMailboxApi({ action: 'revoke_session', session_id: btn.dataset.revoke });
                if (!ok || !r?.success) { showToast('تعذّر إنهاء الجلسة', 'error'); return; }
                showToast('تم إنهاء الجلسة', 'success');
                await renderSessions();
            });
        });
        document.getElementById('revokeAllSessionsBtn').addEventListener('click', async () => {
            if (!window.confirm('تسجيل الخروج من كل الجلسات بما فيها هذه؟')) return;
            const { ok, data: r } = await callMailboxApi({ action: 'revoke_all_sessions' });
            if (!ok || !r?.success) { showToast('تعذّر إنهاء الجلسات', 'error'); return; }
            clearSession();
            showLoginView('تم تسجيل الخروج من كل الأجهزة');
        });
    } catch (err) {
        console.error('Sessions load error:', err);
        mailDetail.innerHTML = `<div class="mail-detail-header"><h2>الجلسات النشطة</h2></div><div class="mail-body-wrap"><p>تعذّر تحميل الجلسات.</p></div>`;
    }
}

/* ── متابعة، مجدولة، بحث محفوظ، عرض مرسل ── */

function renderFollowUpsList() {
    mailListCount.textContent = followUps.length === 1 ? 'رسالة تحتاج متابعة' : `${followUps.length} رسائل تحتاج متابعة`;
    loadMoreWrap.hidden = true;
    updateBulkBar();
    if (followUps.length === 0) {
        mailList.innerHTML = `<div class="empty-state">${ICONS.inboxEmpty}<p>لا توجد رسائل أرسلتها بلا رد منذ ${Math.min(30, Math.max(1, Number(settings.follow_up_days) || 3))} أيام أو أكثر.</p></div>`;
        return;
    }
    mailList.innerHTML = followUps.map((f) => `
        <div class="mail-item" data-followup-to="${escapeHtml(f.to_email || '')}" data-followup-subject="${escapeHtml(f.subject || '')}">
            <div class="mail-avatar">${escapeHtml(initialsFromEmail(f.to_email))}</div>
            <div class="mail-item-body">
                <div class="mi-top">
                    <span class="mi-from">${escapeHtml(f.to_email || '')}</span>
                    <span class="mi-time">${f.days_waiting ? `منذ ${Number(f.days_waiting) || 0} ${Number(f.days_waiting) === 1 ? 'يوم' : 'أيام'}` : ''}</span>
                </div>
                <div class="mi-subject">${escapeHtml(f.subject || '(بدون عنوان)')}</div>
                <div class="mi-bottom"><span class="cat-chip">يحتاج متابعة</span></div>
            </div>
            <button class="mini-btn followup-reply-btn">رد/متابعة</button>
        </div>`).join('');
    mailList.querySelectorAll('.followup-reply-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const item = btn.closest('.mail-item');
            renderComposeForm({
                draft_key: 'new',
                to_email: item.dataset.followupTo,
                subject: item.dataset.followupSubject ? `متابعة: ${item.dataset.followupSubject}` : 'متابعة',
                body: '',
            });
        });
    });
}

async function renderScheduledList() {
    mailListCount.textContent = 'مجدولة الإرسال';
    loadMoreWrap.hidden = true;
    updateBulkBar();
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_scheduled' });
        if (!ok || !data?.success) throw new Error(data?.error || 'load failed');
        scheduledList = data.scheduled || [];
        if (scheduledList.length === 0) {
            mailList.innerHTML = `<div class="empty-state">${ICONS.inboxEmpty}<p>لا توجد رسائل مجدولة.</p></div>`;
            return;
        }
        mailList.innerHTML = scheduledList.map((row) => `
            <div class="mail-item" data-id="${safeId(row.id)}">
                <div class="mail-avatar">${ICONS.calendar}</div>
                <div class="mail-item-body">
                    <div class="mi-top">
                        <span class="mi-from">${escapeHtml(row.to_email || '')}</span>
                        <span class="mi-time">${formatRelativeTime(row.send_at)}</span>
                    </div>
                    <div class="mi-subject">${escapeHtml(row.subject || '(بدون عنوان)')}</div>
                    <div class="mi-bottom">
                        <span class="cat-chip">${row.status === 'pending' ? 'بانتظار الإرسال' : row.status === 'sent' ? 'أُرسلت' : row.status === 'cancelled' ? 'أُلغيت' : 'فشلت'}</span>
                        ${row.error_message ? `<span style="font-size:0.8em;color:var(--color-danger);">${escapeHtml(row.error_message)}</span>` : ''}
                    </div>
                </div>
                ${row.status === 'pending' ? `<button class="mini-btn danger cancel-scheduled-btn" data-id="${safeId(row.id)}">إلغاء</button>` : ''}
            </div>`).join('');
        mailList.querySelectorAll('.cancel-scheduled-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const { ok, data: r } = await callMailboxApi({ action: 'cancel_scheduled', scheduled_id: btn.dataset.id });
                if (!ok || !r?.success) { showToast('تعذّر إلغاء الجدولة', 'error'); return; }
                showToast('تم إلغاء الرسالة المجدولة', 'success');
                await renderScheduledList();
            });
        });
    } catch (err) {
        console.error('Scheduled load error:', err);
        mailList.innerHTML = `<div class="empty-state">${ICONS.alertTriangle}<p>تعذّر تحميل الرسائل المجدولة.</p></div>`;
    }
}

async function loadSavedSearches() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_saved_searches' });
        if (ok && data?.success) {
            savedSearches = data.saved_searches || [];
            renderSavedSearches();
        }
    } catch (err) { console.error('Saved searches load error:', err); }
}

function renderSavedSearches() {
    if (!savedSearchSelect) return;
    savedSearchSelect.innerHTML = '<option value="">بحث محفوظ...</option>' +
        savedSearches.map((sv) => `<option value="${safeId(sv.id)}">${escapeHtml(sv.name)}</option>`).join('');
}

async function saveCurrentSearch() {
    const name = window.prompt('اسم هذا البحث المحفوظ:');
    if (!name || !name.trim()) return;
    const query = {
        query: state.query || null,
        unread_only: state.unreadOnly,
        starred_only: state.starredOnly,
        new_replies_only: state.newRepliesOnly,
        needs_reply_only: state.needsReplyOnly,
        has_attachment: state.hasAttachment,
        sender: state.sender || null,
        category_id: state.categoryId || null,
        sort: state.sort,
    };
    const { ok, data } = await callMailboxApi({ action: 'create_saved_search', name: name.trim(), query });
    if (!ok || !data?.success) {
        showToast(data?.error === 'already_exists' ? 'بحث بهذا الاسم موجود' : 'تعذّر حفظ البحث', 'error');
        return;
    }
    showToast('تم حفظ البحث', 'success');
    await loadSavedSearches();
}

function applySavedSearch(id) {
    const sv = savedSearches.find((x) => String(x.id) === String(id));
    if (!sv || !sv.query) return;
    const q = sv.query;
    state.query = q.query || '';
    state.unreadOnly = q.unread_only === true;
    state.starredOnly = q.starred_only === true;
    state.newRepliesOnly = q.new_replies_only === true;
    state.needsReplyOnly = q.needs_reply_only === true;
    state.hasAttachment = q.has_attachment === true;
    state.sender = q.sender || '';
    state.categoryId = q.category_id || null;
    state.sort = q.sort || 'newest';
    searchInput.value = state.query;
    filterUnread.checked = state.unreadOnly;
    filterStarred.checked = state.starredOnly;
    filterNewReplies.checked = state.newRepliesOnly;
    filterNeedsReply.checked = state.needsReplyOnly;
    filterAttachments.checked = state.hasAttachment;
    filterSender.value = state.sender;
    if (filterCategory) filterCategory.value = state.categoryId || '';
    sortSelect.value = state.sort;
    state.offset = 0;
    loadEmails();
}

function showSenderView(email) {
    if (!email) return;
    senderViewEmail = email;
    state.sender = email;
    state.folder = 'inbox';
    state.categoryId = null;
    state.offset = 0;
    filterSender.value = email;
    if (filterCategory) filterCategory.value = '';
    switchFolder('inbox');
}

function clearSenderView() {
    senderViewEmail = null;
    state.sender = '';
    filterSender.value = '';
    state.offset = 0;
    loadEmails();
}

/* ── حظر / VIP / تصيّد / تذكرة / تحويل / غفوة / طباعة / إعادة إرسال ── */

async function loadBlocklist() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_blocklist' });
        if (ok && data?.success) blocklist = data.blocklist || [];
        renderBlocklistManage();
    } catch (err) { console.error('Blocklist load error:', err); }
}

function renderBlocklistManage() {
    const host = document.getElementById('blocklistManage');
    if (!host) return;
    host.innerHTML = blocklist.length ? blocklist.map((b) => `
        <div class="manage-row">
            <span class="manage-row-main" dir="ltr" style="text-align:left;">${escapeHtml(b.sender)}</span>
            <button class="mini-btn" data-unblock="${escapeHtml(b.sender)}">إلغاء الحظر</button>
        </div>`).join('') : '<p style="font-size:0.88em;color:var(--color-text-secondary,#888);">لا توجد عناوين محظورة.</p>';
    host.querySelectorAll('[data-unblock]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const { ok, data } = await callMailboxApi({ action: 'remove_blocklist', sender: btn.dataset.unblock });
            if (!ok || !data?.success) { showToast('تعذّر إلغاء الحظر', 'error'); return; }
            showToast('تم إلغاء الحظر', 'success');
            await loadBlocklist();
        });
    });
}

async function blockSender(email) {
    if (!email) return;
    if (!window.confirm(`حظر المرسل ${email}؟ رسائله القادمة تذهب للسبام تلقائيًا.`)) return;
    const { ok, data } = await callMailboxApi({ action: 'add_blocklist', sender: email });
    if (!ok || !data?.success) { showToast('تعذّر حظر المرسل', 'error'); return; }
    showToast('تم حظر المرسل', 'success');
    await loadBlocklist();
    await loadEmails({ silent: true });
}

async function loadVipSenders() {
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_vip_senders' });
        if (ok && data?.success) vipSenders = data.vip_senders || [];
        renderVipManage();
    } catch (err) { console.error('VIP load error:', err); }
}

function renderVipManage() {
    const host = document.getElementById('vipManage');
    if (!host) return;
    host.innerHTML = vipSenders.length ? vipSenders.map((v) => `
        <div class="manage-row">
            <span class="manage-row-main" dir="ltr" style="text-align:left;">${escapeHtml(v.sender)}</span>
            <button class="mini-btn" data-unvip="${escapeHtml(v.sender)}">إزالة</button>
        </div>`).join('') : '<p style="font-size:0.88em;color:var(--color-text-secondary,#888);">لا توجد أسماء مميزة بعد.</p>';
    host.querySelectorAll('[data-unvip]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const { ok, data } = await callMailboxApi({ action: 'remove_vip_sender', sender: btn.dataset.unvip });
            if (!ok || !data?.success) { showToast('تعذّر الإزالة', 'error'); return; }
            showToast('تمت الإزالة من المميزين', 'success');
            await loadVipSenders();
        });
    });
}

async function addVipSender(email) {
    if (!email) return;
    const { ok, data } = await callMailboxApi({ action: 'add_vip_sender', sender: email });
    if (!ok || !data?.success) { showToast('تعذّر الإضافة للمميزين', 'error'); return; }
    showToast('أُضيف المرسل للمميزين — رسائله تُميَّز بنجمة وتُنبَّه حتى في عدم الإزعاج', 'success');
    await loadVipSenders();
}

async function reportPhishing(messageId) {
    if (!window.confirm('الإبلاغ عن هذه الرسالة كتصيّد؟ ستُنقل للسبام وتُسجَّل للمراجعة.')) return;
    const { ok, data } = await callMailboxApi({ action: 'report_phishing', message_id: messageId });
    if (!ok || !data?.success) { showToast('تعذّر الإبلاغ', 'error'); return; }
    showToast('تم الإبلاغ ونُقلت الرسالة للسبام', 'success');
    await loadEmails({ silent: true });
    loadDashboard({ silent: true });
}

async function convertToTicket(messageId) {
    try {
        const { ok, data } = await callMailboxApi({ action: 'convert_to_ticket', message_id: messageId });
        if (!ok || !data?.success) {
            if (data?.error === 'no_ticket_owner') showToast('لا يمكن إنشاء تذكرة — صندوقك بلا أدمن منشئ', 'error');
            else showToast('تعذّر تحويل الرسالة لتذكرة', 'error');
            return;
        }
        showToast(data.already ? `التذكرة موجودة بالفعل (${String(data.ticket_id).slice(0, 8)})` : 'تم إنشاء التذكرة من الرسالة', 'success');
        await loadEmails({ silent: true });
        if (selectedEmailId) await selectEmail(selectedEmailId);
    } catch (err) {
        console.error('Convert to ticket error:', err);
        showToast('تعذّر تحويل الرسالة لتذكرة', 'error');
    }
}

async function openForwardDialog(message) {
    forwardTarget = message;
    try {
        const { ok, data } = await callMailboxApi({ action: 'list_mailbox_addresses' });
        const addresses = (ok && data?.success ? data.addresses : []).filter((a) => a !== localStorage.getItem(EMAIL_KEY));
        forwardToSelect.innerHTML = '<option value="support@mad3oom.com">الأدمن (support@mad3oom.com)</option>' +
            addresses.map((a) => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('');
    } catch (_e) {
        forwardToSelect.innerHTML = '<option value="support@mad3oom.com">الأدمن (support@mad3oom.com)</option>';
    }
    forwardNote.value = '';
    forwardDialog.classList.add('open');
}

async function sendForward() {
    if (!forwardTarget) return;
    const to = forwardToSelect.value;
    const note = forwardNote.value.trim();
    const original = forwardTarget.text_body || forwardTarget.html_body || '';
    const body = `${note ? note + '\\n\\n' : ''}--- رسالة محوَّلة ---\\nمن: ${forwardTarget.from_email}\\nالموضوع: ${forwardTarget.subject || ''}\\n\\n${original}`;
    try {
        const { ok, data } = await callMailboxApi({
            action: 'forward',
            to,
            message_id: forwardTarget.id,
            note: note || null,
            subject: `تحويل: ${forwardTarget.subject || ''}`,
            text: body,
            html: escapeHtml(body).replace(/\\n/g, '<br>'),
        });
        if (!ok || !data?.success) throw new Error(data?.error || 'forward failed');
        forwardDialog.classList.remove('open');
        showToast('تم تحويل الرسالة', 'success');
        loadDashboard({ silent: true });
        await loadEmails({ silent: true });
    } catch (err) {
        console.error('Forward error:', err);
        showToast('تعذّر تحويل الرسالة', 'error');
    }
}

function openSnoozeDialog(messageId) {
    snoozeTargetId = messageId;
    snoozeCustomInput.value = '';
    snoozeDialog.classList.add('open');
}

async function applySnooze(untilIso) {
    if (!snoozeTargetId) return;
    try {
        const { ok, data } = await callMailboxApi({
            action: 'set_label', id: snoozeTargetId, snoozed_until: untilIso,
        });
        if (!ok || !data?.success) throw new Error(data?.error || 'snooze failed');
        snoozeDialog.classList.remove('open');
        showToast('تم تأجيل الرسالة', 'success');
        await loadEmails({ silent: true });
        loadDashboard({ silent: true });
    } catch (err) {
        console.error('Snooze error:', err);
        showToast('تعذّر تأجيل الرسالة', 'error');
    }
}

function printMessage() {
    window.print();
}

async function resendMessage(message) {
    if (!message) return;
    renderComposeForm({
        draft_key: 'new',
        to_email: message.to_email || '',
        subject: message.subject || '',
        body: message.text_body || '',
    });
    showToast('أُعيد تعبئة الرسالة — راجعها ثم أرسل (مهلة التراجع 10 ثوانٍ تنطبق)', 'success');
}

async function markAllRead() {
    const ids = emails.map((e) => String(e.id));
    if (!ids.length) return;
    try {
        const { ok, data } = await callMailboxApi({ action: 'bulk_label', message_ids: ids, bulk_action: 'mark_read' });
        if (!ok || !data?.success) throw new Error(data?.error || 'mark all failed');
        showToast(`تم تعليم ${data.updated} رسالة كمقروءة`, 'success');
        await loadEmails({ silent: true });
        loadDashboard({ silent: true });
    } catch (err) {
        console.error('Mark all read error:', err);
        showToast('تعذّر تعليم الكل كمقروءة', 'error');
    }
}

async function emptyTrash() {
    const ids = emails.map((e) => String(e.id));
    if (!ids.length) return;
    if (!window.confirm(`حذف نهائي لكل رسائل السلة الظاهرة (${ids.length})؟ تُحذف من سلتك فقط.`)) return;
    try {
        const { ok, data } = await callMailboxApi({ action: 'bulk_label', message_ids: ids, bulk_action: 'delete_forever' });
        if (!ok || !data?.success) throw new Error(data?.error || 'empty trash failed');
        showToast('تم إفراغ السلة', 'success');
        await loadEmails({ silent: true });
        loadDashboard({ silent: true });
    } catch (err) {
        console.error('Empty trash error:', err);
        showToast('تعذّر إفراغ السلة', 'error');
    }
}

/** رد سريع مضمَّن تحت صف القائمة دون فتح الرسالة. */
function toggleInlineReply(rowEl, thread) {
    const existing = rowEl.parentElement.querySelector('.inline-reply-box');
    if (existing) { existing.remove(); return; }
    const box = document.createElement('div');
    box.className = 'inline-reply-box';
    box.style.cssText = 'padding:0.75rem;border:1px solid var(--color-border);border-radius:var(--mb-radius-sm);margin-bottom:0.5rem;background:var(--color-surface);';
    box.innerHTML = `
        <textarea rows="3" class="form-control" placeholder="رد سريع إلى ${escapeHtml(thread.other_party || '')}..."></textarea>
        <div class="reply-box-actions" style="margin-top:0.5rem;">
            <button class="btn btn-primary btn-sm">إرسال الرد</button>
            <button class="btn btn-secondary btn-sm">إلغاء</button>
            <span class="inline-reply-status" style="font-size:0.85em;font-weight:600;"></span>
        </div>
    `;
    rowEl.after(box);
    const textarea = box.querySelector('textarea');
    const status = box.querySelector('.inline-reply-status');
    textarea.focus();
    box.querySelector('.btn-secondary').addEventListener('click', () => box.remove());
    box.querySelector('.btn-primary').addEventListener('click', async () => {
        const message = textarea.value.trim();
        if (!message) { showToast('اكتب محتوى الرد أولاً', 'error'); return; }
        const email = thread.latest;
        const otherParty = thread.other_party || email.from_email;
        await callMailboxApi({
            action: 'save_draft', draft_key: `reply:${email.id}`,
            to_email: otherParty, subject: email.subject ? `رد: ${email.subject}` : 'رد على رسالتك', body: message,
        });
        status.textContent = 'سيُرسل خلال 10 ثوانٍ — يمكنك التراجع';
        delayedSend({
            label: 'جارٍ إرسال الرد...',
            draftKey: `reply:${email.id}`,
            fire: async () => doSendQuickReply(email, otherParty, message),
            onSent: async () => {
                showToast('تم إرسال الرد بنجاح', 'success');
                box.remove();
                refreshDraftsBadge();
                loadDashboard({ silent: true });
                await loadEmails({ silent: true });
            },
            onCancel: () => { status.textContent = 'تم التراجع — المسودة محفوظة'; },
            onError: () => { status.textContent = 'فشل الإرسال'; showToast('فشل إرسال الرد', 'error'); },
        });
    });
}

/* ── قواعد متقدمة: وضع متعدد الشروط والأفعال ── */

function ensureAdvancedRulesUI() {
    if (document.getElementById('advRuleBox')) return;
    const host = createRuleBtn.parentElement;
    const box = document.createElement('div');
    box.innerHTML = `
        <label style="font-size:0.9em;"><input type="checkbox" id="advRuleMode"> قاعدة متقدمة (شروط متعددة + أفعال متعددة)</label>
        <div id="advRuleBox" hidden style="margin-top:0.75rem;">
            <div id="advConditions"></div>
            <button class="mini-btn" id="advAddConditionBtn" type="button">إضافة شرط</button>
            <div class="form-group" style="margin-top:0.75rem;">
                <label>الأفعال عند المطابقة (أول قاعدة مطابقة تفوز)</label>
                <select id="advRuleCategorySelect" class="form-control" style="margin-bottom:0.4rem;">
                    <option value="">— تصنيف (اختياري) —</option>
                </select>
                <label><input type="checkbox" id="advMarkImportant"> تمييز كمهمة</label>
                <label><input type="checkbox" id="advMarkSpam"> نقل للسبام</label>
                <label><input type="checkbox" id="advMarkLow"> تعليم غير هامة</label>
            </div>
            <button class="btn btn-secondary btn-sm" id="advCreateRuleBtn" type="button">إنشاء القاعدة المتقدمة</button>
        </div>
    `;
    host.appendChild(box);
    const mode = document.getElementById('advRuleMode');
    mode.addEventListener('change', () => {
        document.getElementById('advRuleBox').hidden = !mode.checked;
    });
    const addRow = () => {
        const row = document.createElement('div');
        row.className = 'adv-condition-row';
        row.style.cssText = 'display:flex;gap:0.4rem;margin-bottom:0.4rem;';
        row.innerHTML = `
            <select class="form-control adv-cond-field">
                <option value="sender">المرسل</option>
                <option value="subject">الموضوع</option>
                <option value="from_domain">النطاق</option>
                <option value="has_attachment">بها مرفق</option>
            </select>
            <select class="form-control adv-cond-op">
                <option value="contains">يحتوي</option>
                <option value="equals">يساوي</option>
                <option value="starts_with">يبدأ بـ</option>
            </select>
            <input type="text" class="form-control adv-cond-value" placeholder="القيمة">
            <button class="mini-btn danger adv-cond-remove" type="button" aria-label="إزالة الشرط" title="إزالة الشرط">${ICONS.x}</button>
        `;
        row.querySelector('.adv-cond-remove').addEventListener('click', () => row.remove());
        document.getElementById('advConditions').appendChild(row);
    };
    document.getElementById('advAddConditionBtn').addEventListener('click', addRow);
    addRow();
    const catSel = document.getElementById('advRuleCategorySelect');
    catSel.innerHTML = '<option value="">— تصنيف (اختياري) —</option>' +
        categories.map((c) => `<option value="${safeId(c.id)}">${escapeHtml(c.name)}</option>`).join('');
    document.getElementById('advCreateRuleBtn').addEventListener('click', async () => {
        const conditions = [...document.querySelectorAll('.adv-condition-row')].map((row) => ({
            field: row.querySelector('.adv-cond-field').value,
            op: row.querySelector('.adv-cond-op').value,
            value: row.querySelector('.adv-cond-value').value.trim(),
        })).filter((c) => c.value);
        const actions = {
            ...(catSel.value ? { category_id: catSel.value } : {}),
            ...(document.getElementById('advMarkImportant').checked ? { mark_important: true } : {}),
            ...(document.getElementById('advMarkSpam').checked ? { mark_spam: true } : {}),
            ...(document.getElementById('advMarkLow').checked ? { mark_low_priority: true } : {}),
        };
        if (!conditions.length) { showToast('أضف شرطًا واحدًا على الأقل', 'error'); return; }
        if (!Object.keys(actions).length) { showToast('اختر فعلًا واحدًا على الأقل', 'error'); return; }
        const { ok, data } = await callMailboxApi({ action: 'create_rule', conditions, actions });
        if (!ok || !data?.success) {
            showToast(data?.error === 'invalid_condition' ? 'شرط غير صالح — راجع الحقول والقيم' : 'تعذّر إنشاء القاعدة المتقدمة', 'error');
            return;
        }
        showToast('تم إنشاء القاعدة المتقدمة (تُطبق على الوارد الجديد فقط — بلا تطبيق رجعي)', 'success');
        await loadRules();
        await loadEmails({ silent: true });
    });
}

/* ── اختصارات لوحة المفاتيح ── */

function initShortcuts() {
    document.addEventListener('keydown', (ev) => {
        const tag = (ev.target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || ev.target?.isContentEditable) return;
        if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
        if (mailboxView.hidden) return;
        if (ev.key === '/') {
            ev.preventDefault();
            searchInput.focus();
        } else if (ev.key === '?') {
            ev.preventDefault();
            shortcutsDialog.classList.add('open');
        } else if (ev.key === 'j' || ev.key === 'k') {
            if (!threads.length) return;
            const idx = threads.findIndex((t) => String(t.latest.id) === String(selectedEmailId));
            const next = ev.key === 'j'
                ? threads[Math.min(idx + 1, threads.length - 1)]
                : threads[Math.max(idx - 1, 0)];
            if (next) selectEmail(next.latest.id);
        } else if (ev.key === 'e' && selectedEmailId) {
            const thread = threads.find((t) => String(t.latest.id) === String(selectedEmailId));
            if (thread) setLabelForMessage(selectedEmailId, { is_archived: !thread.latest.is_archived });
        } else if (ev.key === 's' && selectedEmailId) {
            const thread = threads.find((t) => String(t.latest.id) === String(selectedEmailId));
            if (thread) setLabelForMessage(selectedEmailId, { is_spam: !thread.latest.is_spam });
        } else if (ev.key === 'r') {
            const ta = document.getElementById('quickReplyText');
            if (ta) { ta.focus(); ev.preventDefault(); }
        } else if (ev.key === 'u' && selectedEmailId) {
            bulkAction('mark_read');
        }
    });
}


loginForm.addEventListener('submit', handleLogin);
loginTotpForm.addEventListener('submit', handleTotpLogin);
totpBackBtn.addEventListener('click', () => {
    totpChallengeToken = null;
    loginTotpForm.hidden = true;
    loginForm.hidden = false;
    totpError.hidden = true;
});
logoutBtn.addEventListener('click', handleLogout);
themeToggleBtn.addEventListener('click', async () => {
    const next = document.documentElement.dataset.mailboxTheme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    await callMailboxApi({ action: 'set_settings', theme: next });
    settings.theme = next;
});
langToggleBtn.addEventListener('click', async () => {
    const next = document.documentElement.lang === 'en' ? 'ar' : 'en';
    applyLanguage(next);
    await callMailboxApi({ action: 'set_settings', language: next });
    settings.language = next;
});
shortcutsHelpBtn.addEventListener('click', () => shortcutsDialog.classList.add('open'));
shortcutsCloseBtn.addEventListener('click', () => shortcutsDialog.classList.remove('open'));
shortcutsDialog.addEventListener('click', (ev) => {
    if (ev.target === shortcutsDialog) shortcutsDialog.classList.remove('open');
});
forwardCancelBtn.addEventListener('click', () => forwardDialog.classList.remove('open'));
forwardSendBtn.addEventListener('click', sendForward);
snoozeCancelBtn.addEventListener('click', () => snoozeDialog.classList.remove('open'));
snoozeDialog.querySelectorAll('[data-snooze-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const now = new Date();
        let until;
        if (btn.dataset.snoozePreset === 'hour') {
            until = new Date(now.getTime() + 60 * 60 * 1000);
        } else {
            until = new Date(now);
            until.setDate(until.getDate() + 1);
            until.setHours(9, 0, 0, 0);
        }
        applySnooze(until.toISOString());
    });
});
snoozeApplyBtn.addEventListener('click', () => {
    if (!snoozeCustomInput.value) { showToast('اختر وقتًا للتأجيل', 'error'); return; }
    applySnooze(new Date(snoozeCustomInput.value).toISOString());
});
initShortcuts();
changePasswordForm.addEventListener('submit', handleChangePassword);
composeBtn.addEventListener('click', async () => {
    if (state.folder === 'settings' || state.folder === 'sessions') await switchFolder('inbox');
    renderComposeForm();
});
foldersToggle.addEventListener('click', () => {
    setDrawer(!folderPanel.classList.contains('open'), { returnFocus: true });
});
if (folderScrim) folderScrim.addEventListener('click', () => closeDrawer({ returnFocus: true }));
window.addEventListener('resize', () => {
    if (window.innerWidth > 1023) closeDrawer();
});
/** Esc: يغلق الحوارات الثلاثة ثم الفلاتر ثم الدرج ثم تفاصيل الجوال. */
document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || mailboxView.hidden) return;
    const openDialog = document.querySelector('.mb-dialog.open');
    if (openDialog) { openDialog.classList.remove('open'); return; }
    if (filterRow && filterRow.classList.contains('filters-open')) {
        filterRow.classList.remove('filters-open');
        if (filtersToggle) { filtersToggle.setAttribute('aria-expanded', 'false'); filtersToggle.focus(); }
        return;
    }
    if (folderPanel.classList.contains('open')) { closeDrawer({ returnFocus: true }); return; }
    if (window.innerWidth <= 1023 && mailDetail.classList.contains('detail-open')
        && !mailboxLayout.classList.contains('settings-open')
        && !mailboxLayout.classList.contains('sessions-open')) {
        const closeBtn = document.getElementById('detailCloseBtn');
        if (closeBtn) closeBtn.click();
        else mailDetail.classList.remove('detail-open');
    }
});
document.addEventListener('click', (ev) => {
    if (!filterRow || !filterRow.classList.contains('filters-open')) return;
    if (ev.target.closest('#filterRow') || ev.target.closest('#filtersToggle')) return;
    filterRow.classList.remove('filters-open');
    if (filtersToggle) filtersToggle.setAttribute('aria-expanded', 'false');
});
// زر «الفلاتر» يطوي/يفرد صف الفلاتر (مطوي افتراضيًا على الهاتف).
if (filtersToggle && filterRow) {
    filtersToggle.addEventListener('click', () => {
        const open = filterRow.classList.toggle('filters-open');
        filtersToggle.setAttribute('aria-expanded', String(open));
    });
    filterRow.addEventListener('change', updateFiltersToggle);
    filterRow.addEventListener('input', updateFiltersToggle);
}
// زر إغلاق التنبيه (مفوَّض — showToast يعيد بناء محتوى التنبيه في كل مرة).
document.getElementById('toast').addEventListener('click', (ev) => {
    if (ev.target.closest('#toastClose')) {
        document.getElementById('toast').style.display = 'none';
        clearTimeout(showToast._timer);
    }
});

document.querySelectorAll('#folderList .folder-item[data-folder]').forEach((btn) => {
    btn.addEventListener('click', () => switchFolder(btn.dataset.folder));
});

searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        state.query = searchInput.value.trim();
        state.offset = 0;
        loadEmails();
    }, 400);
});
sortSelect.addEventListener('change', () => {
    state.sort = sortSelect.value;
    state.offset = 0;
    loadEmails();
});
filterUnread.addEventListener('change', () => {
    state.unreadOnly = filterUnread.checked;
    state.offset = 0;
    loadEmails();
});
filterStarred.addEventListener('change', () => {
    state.starredOnly = filterStarred.checked;
    state.offset = 0;
    loadEmails();
});
filterNewReplies.addEventListener('change', () => {
    state.newRepliesOnly = filterNewReplies.checked;
    state.offset = 0;
    loadEmails();
});
filterNeedsReply.addEventListener('change', () => {
    state.needsReplyOnly = filterNeedsReply.checked;
    state.offset = 0;
    loadEmails();
});
filterCategory.addEventListener('change', () => {
    state.categoryId = filterCategory.value || null;
    state.offset = 0;
    updateFiltersToggle();
    loadEmails();
});
saveSearchBtn.addEventListener('click', saveCurrentSearch);
savedSearchSelect.addEventListener('change', () => {
    if (savedSearchSelect.value) applySavedSearch(savedSearchSelect.value);
});
filterAttachments.addEventListener('change', () => {
    state.hasAttachment = filterAttachments.checked;
    state.offset = 0;
    loadEmails();
});
filterSender.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        state.sender = filterSender.value.trim();
        state.offset = 0;
        loadEmails();
    }, 400);
});
filterDateFrom.addEventListener('change', () => {
    state.dateFrom = filterDateFrom.value;
    state.offset = 0;
    loadEmails();
});
filterDateTo.addEventListener('change', () => {
    state.dateTo = filterDateTo.value;
    state.offset = 0;
    loadEmails();
});
clearFiltersBtn.addEventListener('click', () => {
    resetFilters();
    loadEmails();
});

selectAllCheckbox.addEventListener('change', () => {
    if (selectAllCheckbox.checked) {
        for (const e of emails) selectedIds.add(String(e.id));
    } else {
        selectedIds = new Set();
    }
    renderList();
});
bulkMarkReadBtn.addEventListener('click', () => bulkAction('mark_read'));
bulkStarBtn.addEventListener('click', () => bulkAction('star'));
bulkSpamBtn.addEventListener('click', () => bulkAction('spam'));
bulkArchiveBtn.addEventListener('click', () => bulkAction('archive'));
bulkTrashBtn.addEventListener('click', () => bulkAction('trash'));
bulkPinBtn.addEventListener('click', () => bulkAction('pin'));
bulkSnoozeBtn.addEventListener('click', () => {
    const until = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    if (selectedIds.size === 0) return;
    callMailboxApi({ action: 'bulk_label', message_ids: [...selectedIds], bulk_action: 'snooze', snoozed_until: until })
        .then(({ ok, data }) => {
            if (!ok || !data?.success) throw new Error(data?.error || 'bulk snooze failed');
            showToast('تم تأجيل الرسائل المحددة ساعة', 'success');
            selectedIds = new Set();
            loadEmails({ silent: true });
            loadDashboard({ silent: true });
        })
        .catch(() => showToast('تعذّر تأجيل الرسائل', 'error'));
});
bulkNeedsReplyBtn.addEventListener('click', () => bulkAction('mark_needs_reply'));
bulkMarkAllReadBtn.addEventListener('click', markAllRead);
bulkCategorySelect.addEventListener('change', () => {
    if (bulkCategorySelect.value) {
        bulkAction('move_to_category', bulkCategorySelect.value);
        bulkCategorySelect.value = '';
    }
});
bulkClearSelectionBtn.addEventListener('click', () => {
    selectedIds = new Set();
    renderList();
});

loadMoreBtn.addEventListener('click', async () => {
    state.offset = threads.length;
    await loadEmails({ silent: true, append: true });
});

createCategoryBtn.addEventListener('click', handleCreateCategory);
createRuleBtn.addEventListener('click', handleCreateRule);

refreshBtn.addEventListener('click', async () => {
    refreshBtn.classList.add('spinning');
    refreshCurrentList();
    setTimeout(() => refreshBtn.classList.remove('spinning'), 400);
});

// تحديث تلقائي كل 30 ثانية: البيانات فقط، والحالة (المجلد/البحث/
// الفلاتر/المختارة) لا تُمسّ أبدًا — وبلا تحديث أثناء فتح محادثة.
setInterval(() => {
    refreshCurrentList();
}, 30000);

// عند التحميل: لو فيه توكن محفوظ نتحقق منه عبر لوحة المعلومات؛
// 401 تعني جلسة منتهية ونرجع لشاشة الدخول.
if (getSessionToken()) {
    try {
        const { ok, data } = await callMailboxApi({ action: 'dashboard' });
        if (ok && data?.success) {
            currentDisplayName = data.display_name || '';
            showMailboxView();
            counts = data;
            statUnread.textContent = data.unread ?? 0;
            statInbox.textContent = data.inbox_total ?? 0;
            statSent.textContent = data.sent_total ?? 0;
            // إحصاءات اليوم كانت تبقى «—» حتى أول تحديث دوري (loadDashboard)؛
            // البيانات في اليد أصلًا فتُعرض من أول تحميل.
            statReceivedToday.textContent = data.received_today ?? 0;
            statRepliedToday.textContent = data.replied_today ?? 0;
            statAvgReply.textContent = formatAvgReply(data.avg_reply_minutes);
            setBadge(inboundBadge, Number(data.unread || 0));
            setBadge(spamBadge, Number(data.spam_unread || 0));
            setBadge(starredBadge, Number(data.starred_unread || 0));
            setBadge(lowPriorityBadge, Number(data.low_priority_unread || 0));
            setBadge(archiveBadge, Number(data.archive_unread || 0));
                await loadCategories();
            await loadRules();
            await loadSettings();
            await loadTemplates();
            await loadSavedSearches();
            await refreshDraftsBadge();
            await loadEmails();
        } else if (data?.error !== 'invalid_session') {
            showLoginView('تعذّر التحقق من الجلسة — سجّل الدخول مجددًا');
        }
        // لو invalid_session فـ callMailboxApi نفسها مسحت الجلسة وعرضت الدخول.
    } catch (err) {
        console.error('Mailbox session check error:', err);
        showLoginView('تعذّر التحقق من الجلسة — تحقق من الإنترنت وحاول مجددًا');
    }
} else {
    showLoginView();
}
