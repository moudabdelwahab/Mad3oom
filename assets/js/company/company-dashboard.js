/**
 * company-dashboard.js — منطق لوحة الشركة.
 *
 * البنية زي بوابة العميل بالضبط:
 *   assets/js/company/company-model.js  لغة اللوحة (دوال خالصة، مُختبَرة)
 *   assets/js/company/company-data.js   نداءات RPC المعزولة
 *   assets/js/customer/portal-ui.js     نفس حالات العرض (تحميل/فراغ/خطأ)
 *   assets/js/customer-sidebar.js       نفس القشرة والقائمة الجانبية
 *
 * مفيش هنا أي منطق صلاحيات: اللوحة بترسم اللي رجّعته
 * get_my_company_dashboard() وبس. لو الحمولة رجعت null يبقى المستخدم مش
 * تابع لشركة، وبتظهر بوابة توضّح الخطوة الجاية.
 */

import { guardPage } from '/assets/js/page-guard.js';
import { initEmpActivity } from '/assets/js/emp-activity.js';
import { initCompanyShell, setActiveSidebarTab } from '/assets/js/customer-sidebar.js';
import { createTicketStream } from '/assets/js/company/company-tickets.js';
import { initCompanySupport, loadCompanySupport } from '/assets/js/company/company-support.js';
import { initCompanyNotifications, loadCompanyNotifications, companyDestinationFor } from '/assets/js/company/company-notifications.js';
import { loadCompanyProfile, loadCompanySecurity } from '/assets/js/company/company-account.js';
import { initCompanyApi, setCompanyApiMembers, setCompanyApiEntitlement, loadCompanyApi } from '/assets/js/company/company-api.js';
import { initApiTokenModal, openApiTokenModal } from '/assets/js/company/api-token-modal.js';
import { renderCompanyReports } from '/assets/js/company/company-reports.js';
import {
    analyzeSubscriptions, renewalContext, ANOMALY_NOTES, SUBSCRIPTION_STATES,
    subscriptionActions, pendingRequestFor, quoteCodeMessage
} from '/assets/js/company/subscription-model.js';
import {
    createSubscriptionTicket, assertValidProofFile, getPlanPrices, getChangeQuote, submitDowngradeRequest,
    PAYMENT_METHODS, PAYMENT_METHOD_LABELS, EXTERNAL_PAYMENT_METHODS
} from '/whatsapp-subscription-service.js';
import { formatMoney } from '/assets/js/plan-pricing-model.js';
import {
    isRefundablePlan, REFUND_RULES_TEXT, REFUND_TRANSFER_METHODS,
    REFUND_TRANSFER_METHOD_LABELS, refundQuoteView, refundRequestArgs,
    refundTransferArgs, refundStatusView, formatEgp
} from '/assets/js/cancel-refund-model.js';
import { piCompanyLimitation } from '/assets/js/company/company-invoices-model.js';
import { initCompanyActivity, loadCompanyActivity } from '/assets/js/company/company-activity.js';
import { initCompanyIntegrations, loadCompanyIntegrations, oauthCompletion } from '/assets/js/company/company-integrations.js';
// 118/119: صفحات المتجر (تظهر لحساب ecommerce_store وحده)
import {
    initCompanyStore, loadStoreOverview, loadShopifyPage, loadStoreOrders, loadStoreRequests, loadStoreReports
} from '/assets/js/company/company-store.js';
// 143: وحدة الموارد البشرية (الترحيل 143) — صفحات hr-* تُحجب حين لا استحقاق
// 154: صفحة الإجازات hrLeave (الأنواع والأرصدة والطلبات).
// 155: صفحة الحضور والانصراف hrAttendance (الورديات والتسجيل والسجلات).
// 157: صفحة التقارير hrReports (العدد والحضور والإجازات والتذاكر).
import {
    initHrDashboard, loadHrOverview, loadHrEmployees, loadHrDepartments, loadHrImport, loadHrLeave, loadHrAttendance, loadHrReports
} from '/assets/js/company/hr-dashboard.js';
// 120: إدارة المتجر في Shopify (تظهر الأقسام حسب ihub_shopify_manage_status)
import { loadStoreManage } from '/assets/js/company/store-manage.js';
import { fetchAccountType } from '/assets/js/company/store-data.js';
import {
    escapeHtml, formatDate, renderState, renderSkeletonLines
} from '/assets/js/customer/portal-ui.js';
import { ui } from '/ui-service.js';
import { renderCompanyDocuments } from '/assets/js/company/company-documents.js';
import { initCompanyMoves } from '/assets/js/company/company-moves.js';
import { fetchInboxSummary, applyInboxBadge, loadCompanyInbox } from '/assets/js/company/company-inbox.js';
import { initCompanyWorkspace, loadCompanyWorkspace } from '/assets/js/company/company-workspace.js';
// المرحلة ب: الأقسام الثلاثة الباقية داخل لوحة الشركة (146) — لا استيراد
// من لوحة الإدارة هنا إلا نموذج الأداء الخالص (يستورده تبويب الفريق نفسه)
import { initCompanyContinuity, loadCompanyContinuity } from '/assets/js/company/company-continuity.js';
import { initCompanyCustomerHistory, loadCompanyCustomerHistory } from '/assets/js/company/company-customer-history.js';
import { initCompanyTeamPerformance, loadCompanyTeamPerformance } from '/assets/js/company/company-team-performance.js';
// أقسام المحتوى (أمر محمود 2026-12-11): مجتمع مدعوم وقاعدة المعرفة والمدونة
// أقسام أصلية داخل اللوحة — قراءة فوق الوحدات المشتركة، بلا تنقّل خارجها.
import { initCompanyCommunity, loadCompanyCommunity } from '/assets/js/company/company-community.js';
import { initCompanyKnowledge, loadCompanyKnowledge } from '/assets/js/company/company-knowledge.js';
import { initCompanyBlog, loadCompanyBlog } from '/assets/js/company/company-blog.js';
import {
    COMPANY_ROUTES, routeFromHash, isUnknownHash, pageAvailable, breadcrumbFor, pageHeadFor, COMPANY_PAGES
} from '/assets/js/company/company-routes.js';
import { icon, renderPageHead, renderBreadcrumb } from '/assets/js/company/company-ui.js';
import {
    renderOverviewAlerts, renderQuickActions, renderOverviewTickets, renderOverviewTicketsLoading,
    renderRecentNotifications, renderRecentActivity, renderGettingStarted
} from '/assets/js/company/company-overview.js';
import { loadCompanyPermissions, loadCompanyAccessLog } from '/assets/js/company/company-access.js';
import { initMemberAdmin, openMemberDetails, renderMemberAdminLists } from '/assets/js/company/company-member-admin.js';
import { loadCompanyUsage } from '/assets/js/company/company-billing.js';
import { initStandaloneCompanyRequestEntry } from '/assets/js/company/company-request-standalone.js';
import { buildCompanyDirectory, filterCompanyDirectory, companyUserActions, DIRECTORY_KINDS } from '/assets/js/company/company-users-model.js';
import { createOptionsMenu, optionsTrigger } from '/assets/js/options-menu.js';
import {
    fetchCompanyDashboard,
    fetchAccountKind,
    fetchCompanyMembers,
    createCompanyMember,
    removeCompanyMember,
    fetchCompanyStaff,
    setCompanyStaffRole,
    revokeCompanyStaff,
    saveCompany,
    cancelSubscriptionRequest,
    cancelActiveSubscription,
    resumeSubscription,
    fetchRefundQuote,
    requestCancelRefund,
    fetchMyRefundRequests,
    submitRefundTransferDetails,
    linkSubscriptionToCompany,
    fetchCompanyCustomers,
    fetchCompanyInvitations,
    inviteCompanyCustomer,
    cancelCompanyInvitation,
    fetchMyCompanyPermissions,
    fetchCompanyScopeTickets,
    setCompanyTicketStatus,
    assignCompanyTicket,
    checkCompanyFeature
} from '/assets/js/company/company-data.js';
import {
    subscriptionStatusInfo,
    registrationInfo,
    companyAccess,
    entitlementsByPlan,
    canManageMembers,
    membersScopeIsSelf,
    companyRoleOf,
    memberRoleInfo,
    memberActions,
    staffRoleOf,
    staffRoleInfo,
    staffActions,
    staffChangeFor,
    STAFF_ROLE_OPTIONS,
    hasEntitlement,
    viewerRoleOf,
    VIEWER_ROLE_LABELS,
    customersPanelView,
    isCompanyScopedTicket,
    teamTicketControls,
    TEAM_STATUS_OPTIONS,
    invitationStatusInfo,
    invitationEmailInfo,
    inviteResultView,
    validateInviteEmail,
    BULK_INVITE_MAX_FILE_BYTES,
    parseCustomersCsv,
    checkBulkInviteLimit,
    validateBulkInviteRows,
    summarizeBulkInviteResults,
    validateCompanyForm,
    validateMemberForm
} from '/assets/js/company/company-model.js';

let dashboard = null;
let currentUserId = null;

/** 095: دور الناظر كما قرّرته القاعدة (admin | supervisor | agent). */
let viewerRole = 'admin';

/** القائمة الجانبية تُجلب بعد التحميل؛ إخفاء أقسام المدير ينتظرها. */
let shellReady = Promise.resolve();

/** المساران المستقلان — لكل واحد حالته وحاويته ومصدر قراءته. */
let platformTickets = null;   // الشركة ↔ مدعوم
let customerTickets = null;   // العميل ↔ الشركة

/** أعضاء الشركة كما رجّعتهم القاعدة — تُقرأ منها التقارير وقسم API. */
let companyMembers = [];
// 096: عملاء الشركة كما رجّعتهم القاعدة — لاختيار العميل في طلب الاطلاع التاريخي (101)
let companyCustomerList = [];
// 102: ملخص صندوق الرسائل كما رجّعته القاعدة — null يعني لا رابط في القائمة
let inboxSummary = null;
// 143: استحقاق الموارد البشرية للشركة (مفتاح المنصة + اشتراك/تجاوز) —
// يُحسب مرة في boot() ويُعاد تطبيق التنقّل بعده؛ القاعدة ترفض ما عداه.
let hrEntitled = false;
// 118: نوع الحساب كما رجّعته my_account_type() — عرض فقط؛ القاعدة تقرر كل صفحة متجر
let accountType = null;

/** آخر قرار قرأناه من القاعدة لإدارة المستخدمين — للعرض فقط، لا للتفويض. */
let canManageMembersNow = false;

/** دور الحساب داخل شركته كما رجّعته company_members(): company_admin | company_user */
let myCompanyRole = null;

/** 086: فريق الشركة كما رجّعته company_staff_list() — null للعميل أو قبل 086. */
let companyStaff = null;
/** 085: غير المدير يرى نفسه ومديره فقط. */
let membersScopeSelf = false;

document.addEventListener('DOMContentLoaded', init);

async function init() {
    // اللوحة دي مفتوحة لأي حساب مسجّل؛ اللي بتعرضه بيحدده
    // get_my_company_dashboard() في القاعدة. مفيش قيد رتبة هنا عمدًا.
    const user = await guardPage();
    if (!user) return;

    currentUserId = user.id;

    // تتبّع نشاط موظفي مدعوم (emp_ops) — best-effort؛ أي فشل فيه لا يوقف الصفحة.
    initEmpActivity();

    // قشرة الشركة: قائمتها الخاصة، وكل عناصرها صفحات في هذه اللوحة.
    // onTabChange بيخلي عناصر القائمة تبدّل الصفحة بدل ما تنقل لأي مكان آخر.
    shellReady = initCompanyShell({
        onTabChange: showSection,
        // الجرس يفتح نافذة منبثقة ولا يبدّل الصفحة؛ «عرض الكل» وحده ينقل إليها.
        notificationsPopover: true,
        onSeeAllNotifications: () => showSection('notifications'),
        onOpenNotification: (notification) => {
            const destination = companyDestinationFor(notification);
            if (destination.kind === 'ticket') openTicketInItsStream(destination.ticketId);
            else if (destination.kind === 'section') showSection(destination.section);
            else showSection('notifications');
        }
    });

    // المسارَان يشتركان في كود العرض ويختلفان في مصدر الصفوف — والفصل
    // الحقيقي مفروض في القاعدة، لا هنا.
    platformTickets = createTicketStream('platform', {
        userId: currentUserId,
        onNewTicket: () => showSection('support')
    });
    customerTickets = createTicketStream('customers', { userId: currentUserId, keep: isCompanyScopedTicket });

    // إنشاء المفتاح صار في مكانه: نافذة داخل اللوحة تنادي الدالة المنشورة
    // create-api-token. التوجيه السابق لمركز الدعم كان مبنيًا على قراءة
    // ناقصة (غياب سياسة INSERT)، والقراءة الكاملة من الإنتاج أظهرت أن
    // الإنشاء مدعوم عبر الخادم لا عبر الجدول.
    initCompanyApi({ onCreateToken: openApiTokenModal });
    initApiTokenModal({ onCreated: () => loadCompanyApi({ selfId: currentUserId, companyId: dashboard?.company?.id }) });
    initCompanyActivity();
    // قائمة الأعضاء لاختيار العميل عند تحويل طلب دعم وارد من الموقع إلى تذكرة
    initCompanyIntegrations({ members: () => companyMembers });
    initCompanyStore({ getViewerRole: () => viewerRole, oauthCompletion });
    initCompanySupport({ onCreated: onTicketCreated });
    initCompanyCommunity();
    initCompanyKnowledge();
    initCompanyBlog();
    initCompanyNotifications({
        onNavigate: showSection,
        onOpenTicket: openTicketInItsStream
    });
    // مساحة العمل: إرساء فوق المسارين وصندوق الرسائل — تقرأ صفوفهما كما هي، بلا جلب ثانٍ
    initCompanyWorkspace({
        getCustomerRows: () => customerTickets.rows(),
        getPlatformRows: () => platformTickets.rows(),
        getInboxSummary: () => inboxSummary,
        getCompanyId: () => dashboard?.company?.id,
        ensureStreams: () => Promise.all([
            ensureStreamLoaded('tickets', platformTickets),
            ensureStreamLoaded('customerTickets', customerTickets)
        ]),
        onOpenTicket: openTicketInItsStream
    });
    // المرحلة ب: الاستمرارية تقرأ أسماء الأعضاء من القائمة المحمّلة، وسجل
    // العميل يقرأ صفوف مسار العملاء ويفتح التذكرة في مسارها — بلا جلب ثانٍ
    initCompanyContinuity({
        getMembers: () => companyMembers,
        getCurrentUserId: () => currentUserId
    });
    initCompanyCustomerHistory({
        getCustomerRows: () => customerTickets.rows(),
        onOpenTicket: openTicketInItsStream
    });
    initCompanyTeamPerformance();

    wireForm();
    wireAddMember();
    wireInviteCustomer();
    wireBulkInvite();
    // 143: وحدة الموارد البشرية — أزرار إعادة المحاولة في صفحات hr-*
    initHrDashboard();
    // 138: مدخل مستقل لطلب حساب شركة — زر في بوابة «لا توجد شركة» أدناه،
    // وأي زر [data-standalone-company-request] في اللوحة يفتح النافذة نفسها.
    initStandaloneCompanyRequestEntry();
    // 113: نافذة تفاصيل العضو؛ أي تغيير فيها يعيد رسم القائمتين من القاعدة
    initMemberAdmin({ onChanged: async () => { await renderMembers(); await renderCustomers(); await reloadUsersDirectory(); } });
    wireSectionRouting();

    await boot();
}

/**
 * البدء خفيف: حمولة اللوحة وحدها (الهوية، الدور، الاشتراكات من نفس الرد)، ثم
 * بيانات الصفحة المفتوحة فقط. كل صفحة تجلب بياناتها عند أول فتح لها.
 * يُعاد استدعاؤه من «إعادة المحاولة» إن فشلت الحمولة نفسها.
 */
async function boot() {
    await load();
    if (!dashboard) return;
    // صندوق الرسائل (102) يظهر في التنقّل فقط حين ترد القاعدة بصندوق لهذا الحساب.
    // نوع الحساب (118) يُظهر مجموعة المتجر لحساب ecommerce_store؛ قبل 118 لا رد = لا مجموعة.
    // 143: استحقاق HR — 'hr' أو 'hr_employees'؛ القاعدة تحسم مفتاح المنصة
    // والاشتراك والتجاوز معًا (checkCompanyFeature ينادي company_has_feature).
    const [inbox, kind, hrMain, hrEmp] = await Promise.all([
        fetchInboxSummary(), fetchAccountType(),
        checkCompanyFeature('hr'), checkCompanyFeature('hr_employees')
    ]);
    inboxSummary = inbox;
    accountType = kind?.ok ? kind.data : null;
    hrEntitled = (hrMain?.ok && hrMain.data === true) || (hrEmp?.ok && hrEmp.data === true);
    applyViewerRole();

    // البحث في الشريط العلوي بيوصل هنا كـ?q= (بيت القشرة هو لوحة الشركة
    // نفسها)، فبنفتح التذاكر عليه بدل ما يضيع.
    const query = new URLSearchParams(window.location.search).get('q');
    if (query) {
        loadedOnce.add('tickets');
        showSection('tickets', { history: 'replace' });
        await platformTickets.load({ search: query });
    } else {
        notifyUnknownHash();
        showSection(routeFromHash(window.location.hash), { history: 'none' });
    }
}

/* ── التنقّل بين صفحات لوحة الشركة ───────────────────────────────────────── */

/**
 * التنقّل كله داخل هذه الصفحة. مفيش صفحة بتوديك لمكان تاني، ومفيش رابط
 * لبوابة العميل — وده قرار المنتج اللي بيمنع دورة
 * «لوحة الشركة → بوابة العميل → صفحة الدخول → لوحة الشركة» من الوجود أصلًا.
 *
 * الصفحات ومجالاتها في company-routes.js (مصدر واحد للقائمة ومسار التنقّل
 * ورأس المجال). كل صفحة حاوية مستقلة ‎#<page>TabContent‎ ومُحمِّل عند أول فتح.
 */
const SECTIONS = COMPANY_ROUTES;

/** الصفحات اللي بتتحمّل عند أول فتح لها فقط. */
const LOADERS = {
    overview: () => loadOverview(),
    tickets: () => ensureStreamLoaded('tickets', platformTickets),
    customerTickets: () => ensureStreamLoaded('customerTickets', customerTickets),
    inbox: () => loadCompanyInbox(),
    workspace: () => loadCompanyWorkspace(),
    // المرحلة ب: الفشل يمسح القسم من loadedOnce فيُعاد تحميله عند فتحه
    // مجددًا (نمط loadReports/loadSubscriptionsSection) — وزر «إعادة
    // المحاولة» في حالة الخطأ يمرّ عبر reloadPage بالمفتاح نفسه.
    continuity: () => loadCompanyContinuity().then(ok => { if (!ok) loadedOnce.delete('continuity'); }),
    customerHistory: () => loadCompanyCustomerHistory().then(ok => { if (!ok) loadedOnce.delete('customerHistory'); }),
    teamPerformance: () => loadCompanyTeamPerformance().then(ok => { if (!ok) loadedOnce.delete('teamPerformance'); }),
    support: () => loadCompanySupport(),
    // أقسام المحتوى: بنمط فشل المرحلة ب — الفشل يمسح القسم من loadedOnce
    // فيُعاد تحميله عند فتحه مجددًا.
    community: () => loadCompanyCommunity().then(ok => { if (!ok) loadedOnce.delete('community'); }),
    knowledge: () => loadCompanyKnowledge().then(ok => { if (!ok) loadedOnce.delete('knowledge'); }),
    blog: () => loadCompanyBlog().then(ok => { if (!ok) loadedOnce.delete('blog'); }),
    users: () => loadUsersPage(),
    members: () => ensureMembers(),
    customers: () => loadCustomersPage(),
    permissions: () => loadCompanyPermissions(),
    accessLog: () => loadCompanyAccessLog(),
    usage: () => loadCompanyUsage(),
    // الاشتراكات والامتيازات كانا بلا مُحمِّل: يُرسمان مرة واحدة من حمولة
    // الإقلاع ولا يُعاد تحميلهما أبدًا. مُحمِّلاهما يعيدان قراءة الحمولة.
    subscriptions: () => loadSubscriptionsSection(),
    entitlements: () => loadEntitlementsSection(),
    // سياسة الإلغاء والاسترداد محتوى ثابت في الصفحة — لا بيانات تُحمَّل؛
    // المُحمِّل موجود لأن كل صفحة معلَنة في الخريطة يلزمها مُحمِّل.
    refundPolicy: () => Promise.resolve(),
    company: () => loadCompanyPage(),
    notifications: () => loadCompanyNotifications(),
    profile: () => loadCompanyProfile(),
    security: () => loadCompanySecurity(),
    // قسم API يعرض صاحب كل مفتاح من قائمة الأعضاء
    api: () => ensureMembers().then(() => loadCompanyApi({ selfId: currentUserId, companyId: dashboard?.company?.id })),
    integrations: () => loadCompanyIntegrations(),
    storeOverview: () => loadStoreOverview(),
    shopify: () => loadShopifyPage(),
    storeOrders: () => loadStoreOrders(),
    storeManage: () => loadStoreManage(),
    storeRequests: () => loadStoreRequests(),
    storeReports: () => loadStoreReports(),
    activity: () => loadCompanyActivity(),
    // التقارير تُبنى من المسارين والأعضاء، فنضمن تحميلها أولًا بدل عرض أصفار كاذبة
    reports: () => loadReports(),
    // 143: وحدة الموارد البشرية — تُحجب من التنقّل حين لا استحقاق (pageAvailable)
    hrOverview: () => loadHrOverview(),
    hrEmployees: () => loadHrEmployees(),
    hrDepartments: () => loadHrDepartments(),
    hrImport: () => loadHrImport(),
    hrLeave: () => loadHrLeave(),
    hrAttendance: () => loadHrAttendance(),
    hrReports: () => loadHrReports()
};

const loadedOnce = new Set();

const BASE_TITLE = 'لوحة الشركة - منصة مدعوم';

/** الصفحة المعروضة الآن — يُعاد تطبيقها على القائمة حين تصل بعد التحميل. */
let currentSection = 'overview';

function navContext() {
    return { viewerRole, inbox: inboxSummary !== null, store: accountType?.organization_kind === 'ecommerce_store', hr: hrEntitled === true };
}

function sectionFromHash() {
    return routeFromHash(window.location.hash);
}

/**
 * هاش مجهول في الرابط: نعود للنظرة العامة مع Toast يشرح ذلك.
 * routeFromHash خالصة فلا تعرض هي؛ الفحص هنا في نقاط دخول الهاش وحدها
 * (التحميل وتغيّر الهاش)، لا في showSection — فالنقر داخل اللوحة لا هاش له.
 */
function notifyUnknownHash() {
    if (isUnknownHash(window.location.hash)) {
        ui?.showToast?.('الصفحة المطلوبة غير موجودة — عُدت إلى النظرة العامة.', 'info');
    }
}

/**
 * history: 'push' (نقرة المستخدم) | 'replace' (تصحيح المسار) | 'none' (جاء من hashchange أو التحميل).
 * updateHash القديم ما زال مقبولًا للتوافق: false = 'none'.
 */
export function showSection(name, { history: mode = 'push', updateHash } = {}) {
    if (updateHash === false) mode = 'none';
    // صفحة غير متاحة لهذا الدور (#subscriptions لموظف الدعم مثلًا) تعود إلى النظرة
    // العامة حتى بالرابط المباشر — والقاعدة لا ترسل بياناتها أصلًا لغير المخوَّل.
    const requested = SECTIONS.includes(name) ? name : 'overview';
    const section = pageAvailable(requested, navContext()) ? requested : 'overview';
    if (section !== requested && mode === 'none') mode = 'replace';
    // إعادة توجيه بسبب الدور لا بسبب السياق: الصفحة متاحة للمدير في السياق
    // نفسه (الصندوق والمتجر كما هما)، فالمنع من الدور — نقول ذلك بدل الصمت.
    if (section !== requested && viewerRole !== 'admin'
        && pageAvailable(requested, { ...navContext(), viewerRole: 'admin' })) {
        ui?.showToast?.('هذه الصفحة متاحة لمدير الشركة فقط.', 'info');
    }

    SECTIONS.forEach(key => {
        const el = document.getElementById(`${key}TabContent`);
        if (el) el.classList.toggle('active', key === section);
    });

    currentSection = section;
    setActiveSidebarTab(section);
    // القائمة تُجلب بعد أول رسم: لو وصلت بعد هذا النداء نعلّم عنصرها النشط عند وصولها
    Promise.resolve(shellReady).catch(() => {}).then(() => setActiveSidebarTab(currentSection));
    renderSectionContext(section);

    const target = `#${section}`;
    if (window.location.hash !== target) {
        if (mode === 'push') history.pushState({ page: section }, '', target);
        else if (mode === 'replace') history.replaceState({ page: section }, '', target);
    }
    window.scrollTo({ top: 0, behavior: 'auto' });

    if (!loadedOnce.has(section) && LOADERS[section]) {
        loadedOnce.add(section);
        LOADERS[section]();
    }
}

/** مسار التنقّل ورأس المجال وعنوان التبويب تتبع الصفحة المعروضة. */
function renderSectionContext(section) {
    renderBreadcrumb(document.getElementById('companyCrumbs'), breadcrumbFor(section));
    renderPageHead(document.getElementById('companyPageHead'), pageHeadFor(section, navContext()));
    const label = (COMPANY_PAGES[section] || COMPANY_PAGES.overview).label;
    document.title = section === 'overview' ? BASE_TITLE : `${label} · ${BASE_TITLE}`;
}

function wireSectionRouting() {
    // زر الرجوع والتقدّم في المتصفح والروابط المباشرة (#members مثلًا) تبدّل الصفحة
    window.addEventListener('hashchange', () => { notifyUnknownHash(); showSection(sectionFromHash(), { history: 'none' }); });
    window.addEventListener('popstate', () => { notifyUnknownHash(); showSection(sectionFromHash(), { history: 'none' }); });

    // أي رابط داخل المحتوى يحمل data-tab يبدّل الصفحة بدل ما ينقل المتصفح
    document.addEventListener('click', (event) => {
        const link = event.target.closest('[data-tab]');
        if (!link || !link.closest('#companyMain')) return;
        // فتح في تبويب جديد (Ctrl/⌘/الزر الأوسط) يبقى سلوك المتصفح الطبيعي
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.button === 1) return;
        event.preventDefault();
        showSection(link.getAttribute('data-tab'));
    });
}

/**
 * إعادة تحميل صفحة بعينها بعد فشل قراءتها (زر «إعادة المحاولة» في حالتها).
 * مفاتيح المسارين في company-tickets.js هي platform/customers.
 */
function reloadPage(page) {
    if (page === 'tickets' || page === 'customerTickets') {
        streamLoads.delete(page);
        loadedOnce.delete(page);
    }
    loadedOnce.delete(page);
    if (currentSection === page) showSection(page, { history: 'none' });
    else if (LOADERS[page]) { loadedOnce.add(page); LOADERS[page](); }
}

const RETRY_PAGES = { platform: 'tickets', customers: 'customerTickets' };

/* ── تحميل مشترك لكل مسار تذاكر ────────────────────────────────────────── */

const streamLoads = new Map();

/**
 * تحميل واحد مشترك لكل مسار: النظرة العامة والتقارير وفتح تذكرة من إشعار
 * ينتظرون نفس الوعد، فلا يقرأ أحدهم صفوفًا لم تصل بعد فيعرض أصفارًا كاذبة.
 * الفشل يمسح الوعد فيُعاد التحميل عند فتح الصفحة.
 * مسار العملاء ينتظر ضبط مصدر تذاكر الفريق (098) قبل أول قراءة.
 */
function ensureStreamLoaded(section, stream) {
    if (!streamLoads.has(section)) {
        loadedOnce.add(section);
        const before = section === 'customerTickets' ? ensureTeamConfigured() : Promise.resolve();
        streamLoads.set(section, before.then(() => stream.load()).then(ok => {
            if (ok === false) {
                streamLoads.delete(section);
                loadedOnce.delete(section);
            }
            return ok !== false;
        }));
    }
    return streamLoads.get(section);
}

let teamConfigured = null;
function ensureTeamConfigured() {
    if (!teamConfigured) teamConfigured = configureTeamTickets().catch(() => {});
    return teamConfigured;
}

/** أعضاء الشركة: قراءة واحدة مشتركة بين صفحة الفريق وAPI والتقارير والتكاملات. */
let membersLoad = null;
function ensureMembers() {
    if (!membersLoad) membersLoad = renderMembers().catch(() => { membersLoad = null; });
    return membersLoad;
}

/* ── النظرة العامة ──────────────────────────────────────────────────────── */

/**
 * توجيه لا تفاصيل: التنبيهات والاختصارات من حمولة اللوحة، ثم ثلاث قراءات خفيفة
 * متوازية (مسارا التذاكر، آخر الإشعارات، آخر النشاط) — كلٌّ يعرض حالته بمعزل.
 */
async function loadOverview() {
    renderOverviewAlerts(dashboard, viewerRole);
    renderQuickActions(navContext());
    renderOverviewTicketsLoading();
    renderRecentNotifications();
    renderRecentActivity();
    await refreshOverviewTickets();
}

async function refreshOverviewTickets() {
    const [platformOk, customersOk] = await Promise.all([
        ensureStreamLoaded('tickets', platformTickets),
        ensureStreamLoaded('customerTickets', customerTickets)
    ]);
    renderOverviewTickets({
        platform: { ok: platformOk, rows: platformTickets.rows() },
        customers: { ok: customersOk, rows: customerTickets.rows() },
        userId: currentUserId
    });
    // قائمة «ابدأ هنا» تُشتق من البيانات المحمّلة أصلًا؛ إعادة رسمها هنا تحدث
    // خطوة «افتح أول تذكرة» بعد إنشاء تذكرة دون انتظار إعادة فتح النظرة العامة.
    if (viewerRole === 'admin') renderGettingStarted({
        membersCount: companyMembers.length,
        customersCount: companyCustomerList.length,
        isStoreAccount: accountType?.organization_kind === 'ecommerce_store',
        platformTicketsCount: platformTickets.rows().length
    });
}

/* ── صفحات تُحمَّل عند الفتح ────────────────────────────────────────────── */

/** عملاء الشركة (096) + نقل العملاء والاطلاع التاريخي (101، يظهر فقط والمفتاحان مفعّلان). */
async function loadCustomersPage() {
    const note = document.getElementById('companyCustomersNote');
    await renderCustomers();
    const panel = document.getElementById('companyCustomersPanel');
    // 101: قرارات نقل العملاء وطلبات الاطلاع التاريخي — للمدير وحده، والقاعدة تقرر
    if (viewerRole === 'admin') await initCompanyMoves({ customers: () => companyCustomerList });
    const moves = document.getElementById('companyMovesPanel');
    if (note) {
        const empty = (!panel || panel.hidden) && (!moves || moves.hidden);
        if (empty) {
            renderState(note, {
                variant: 'empty',
                title: 'لا توجد أدوات عملاء متاحة لحسابك بعد',
                text: 'دعوة العملاء بالبريد وقائمة العملاء تظهران هنا حين تتيحها مدعوم لشركتك وتمنحك الصلاحية اللازمة.'
            });
        } else {
            note.innerHTML = '';
        }
    }
}

/** بيانات الشركة + مستنداتها (100، للمدير والميزة مفعّلة — القاعدة تقرر). */
async function loadCompanyPage() {
    if (viewerRole === 'admin') await renderCompanyDocuments();
}

/**
 * التقارير تقرأ المسارين معًا والأعضاء. لو لم تُفتح بعد نحمّلها أولًا — تقرير
 * مبني على قوائم فارغة لم تُقرأ بعدُ أسوأ من انتظار قصير.
 */
async function loadReports() {
    const [platformOk, customersOk] = await Promise.all([
        ensureStreamLoaded('tickets', platformTickets),
        ensureStreamLoaded('customerTickets', customerTickets),
        ensureMembers()
    ]);

    if (!platformOk || !customersOk) {
        // تقرير على قائمة لم تُقرأ = أرقام كاذبة. نقول ذلك، ونعيد المحاولة عند العودة للصفحة.
        loadedOnce.delete('reports');
        renderState(document.getElementById('companyReports'), {
            variant: 'error',
            title: 'تعذّر بناء التقارير',
            text: 'لم نتمكن من قراءة التذاكر اللازمة. افتح الصفحة مرة أخرى لإعادة المحاولة.'
        });
        return;
    }

    renderCompanyReports({
        dashboard,
        platformTickets: platformTickets.rows(),
        customerTickets: customerTickets.rows(),
        members: companyMembers,
        userId: currentUserId
    });
}

/** بعد فتح تذكرة من مركز الدعم: نعرضها في مسار «مع مدعوم» بلا مغادرة اللوحة. */
async function onTicketCreated() {
    loadedOnce.add('tickets');
    showSection('tickets');
    await platformTickets.load();
    // عدّادات النظرة العامة تُقرأ من نفس الصفوف بعد التحديث
    if (loadedOnce.has('overview')) refreshOverviewTickets();
}

/**
 * إشعار يشير إلى تذكرة: نفتحها في مسارها الصحيح.
 * التذكرة إمّا في مساري مع مدعوم أو في تذاكر عملائي — لا تنتمي للاثنين،
 * فنسأل كل مسار عمّا لديه بدل افتراض واحد منهما.
 */
async function openTicketInItsStream(ticketId) {
    await ensureStreamLoaded('tickets', platformTickets);
    if (platformTickets.has(ticketId)) {
        showSection('tickets');
        await platformTickets.open(ticketId);
        return;
    }

    await ensureStreamLoaded('customerTickets', customerTickets);
    if (customerTickets.has(ticketId)) {
        showSection('customerTickets');
        await customerTickets.open(ticketId);
        return;
    }

    // ليست في أي مسار (حُذفت أو خارج النطاق): نفتح المسار الافتراضي بلا خطأ
    showSection('tickets');
}

/**
 * حمولة اللوحة وحدها: هوية الشركة، دور الناظر، الاشتراكات والامتيازات. ما يُعرض
 * منها بلا قراءة إضافية يُرسم هنا؛ كل ما يحتاج قراءة أخرى يُجلب عند فتح صفحته.
 */
async function load() {
    const content = document.getElementById('companyContent');
    const gate = document.getElementById('companyGate');
    renderSkeletonLines(document.getElementById('companyGateBody'), 3);
    gate.hidden = false;
    content.hidden = true;

    const [result, kindResult] = await Promise.all([fetchCompanyDashboard(), fetchAccountKind()]);

    // 095 (D8): عميل الشركة له بوابة منفصلة. رسالة في مكانها وزر يدوي — بلا تحويل
    // تلقائي (قاعدة page-guard). القاعدة ترد null لحمولته على أي حال.
    if (kindResult.ok && kindResult.data === 'company_customer') {
        dashboard = null;
        renderState(document.getElementById('companyGateBody'), {
            variant: 'empty',
            title: 'هذه اللوحة لفريق الشركة',
            text: 'حسابك مسجّل كعميل لدى هذه الشركة. تذاكرك ومراسلاتك معها في بوابة العملاء.',
            action: { label: 'فتح بوابة العملاء', goto: '/portal/', variant: 'btn-primary' }
        });
        return;
    }

    if (!result.ok) {
        renderState(document.getElementById('companyGateBody'), {
            variant: 'error',
            title: 'تعذّر تحميل لوحة الشركة',
            text: result.error,
            action: { label: 'إعادة المحاولة', retry: 'dashboard', variant: 'btn-primary' }
        });
        return;
    }

    dashboard = result.data;

    if (!dashboard) {
        // مش تابع لأي شركة: البوابة بتقول الخطوة الجاية، مش "لا توجد بيانات"
        renderState(document.getElementById('companyGateBody'), {
            variant: 'empty',
            title: 'لا توجد شركة مرتبطة بحسابك',
            text: 'لوحة الشركة تُفعَّل عند الاشتراك في باقة تتطلب كيان شركة. اختر باقة من صفحة الاشتراكات وأدخل بيانات شركتك أثناء الطلب — أو اطلب إنشاء حساب شركة مباشرة من هنا، بلا باقة، ليراجعه فريق الإدارة ويتواصل معك.',
            action: { label: 'استعراض الباقات', goto: '/subscriptions.html', variant: 'btn-primary' }
        });
        // 138: المدخل المستقل — زر ثانٍ تحت زر الباقات (renderState زر واحد فقط)
        document.getElementById('companyGateBody').insertAdjacentHTML('beforeend', `
            <div style="text-align:center; margin-top:0.75rem;">
                <button type="button" class="btn btn-secondary" data-standalone-company-request>طلب إنشاء حساب شركة</button>
                <p style="font-size:0.8rem; color:var(--color-text-secondary); margin:0.5rem 0 0;">بلا باقة وبلا دفع — يُراجَع قبل أي تفعيل.</p>
            </div>`);
        return;
    }

    gate.hidden = true;
    content.hidden = false;

    viewerRole = viewerRoleOf(dashboard);
    applyViewerRole();

    // الاستحقاقات كما رجّعتها القاعدة — الواجهة تقرأ ولا تحسب.
    setCompanyApiEntitlement(hasEntitlement(dashboard, 'api_tokens'));

    renderBanner();
    renderKpis();
    renderProfile();
    if (viewerRole === 'admin') renderSubscriptions();
    renderEntitlements();
}

/** بعد تغيير في الاشتراكات (إلغاء طلب): نعيد قراءة الحمولة ونرسم ما يعتمد عليها. */
async function refreshDashboardPayload() {
    const result = await fetchCompanyDashboard();
    if (!result.ok || !result.data) return false;
    dashboard = result.data;
    renderBanner();
    renderKpis();
    if (viewerRole === 'admin') renderSubscriptions();
    renderEntitlements();
    if (loadedOnce.has('overview')) renderOverviewAlerts(dashboard, viewerRole);
    return true;
}

/**
 * مُحمِّلا قسمَي الاشتراكات والامتيازات: يعيدان قراءة الحمولة عند أول فتح،
 * مع حالة تحميل (skeleton كسائر الأقسام) وحالة خطأ بزر إعادة محاولة
 * (نمط renderMembers؛ زرها يمرّ عبر reloadPage بمفتاح القسم نفسه).
 * رسم المحتوى نفسه لم يتغيّر: هو renderSubscriptions/renderEntitlements
 * كما تناديهما refreshDashboardPayload. عند الفشل يُمسح القسم من loadedOnce
 * فيُعاد تحميله عند فتحه مجددًا.
 */
async function loadSubscriptionsSection() {
    const container = document.getElementById('companySubscriptions');
    if (!container) return;
    // القسم للمدير وحده (sectionAllowed)؛ غيره لا يصل هنا عبر التنقّل أصلًا.
    if (viewerRole !== 'admin') { container.innerHTML = ''; return; }
    renderSkeletonLines(container, 3);
    const ok = await refreshDashboardPayload();
    if (!ok) {
        loadedOnce.delete('subscriptions');
        renderState(container, {
            variant: 'error',
            title: 'تعذّر تحميل الاشتراكات',
            text: 'تحقق من اتصالك ثم أعد المحاولة.',
            action: { label: 'إعادة المحاولة', retry: 'subscriptions', variant: 'btn-primary' }
        });
    }
}

async function loadEntitlementsSection() {
    const container = document.getElementById('companyEntitlements');
    if (!container) return;
    renderSkeletonLines(container, 3);
    const ok = await refreshDashboardPayload();
    if (!ok) {
        loadedOnce.delete('entitlements');
        renderState(container, {
            variant: 'error',
            title: 'تعذّر تحميل الخدمات والامتيازات',
            text: 'تحقق من اتصالك ثم أعد المحاولة.',
            action: { label: 'إعادة المحاولة', retry: 'entitlements', variant: 'btn-primary' }
        });
    }
}

/**
 * 098: مع تفعيل صلاحيات الفريق، «تذاكر العملاء» = تذاكر نطاق الشركة كما تسمح بها القاعدة
 * لكل عضو (كلها للمشرف، المسندة لموظف الدعم افتراضيًا)، مع أدوات الحالة والإسناد بحسب
 * الصلاحية. مطفأ أو قبل 098: القسم كما كان.
 */
async function configureTeamTickets() {
    const result = await fetchMyCompanyPermissions();
    const controls = teamTicketControls(result.ok ? result.data : null);
    if (!controls.enabled) return;
    customerTickets.configure({
        load: fetchCompanyScopeTickets,
        team: {
            canStatus: controls.canStatus,
            canAssign: controls.canAssign,
            canReply: controls.canReply,
            assignees: controls.assignees,
            statusOptions: TEAM_STATUS_OPTIONS,
            setStatus: setCompanyTicketStatus,
            assign: assignCompanyTicket
        }
    });
}

/* ── مستخدمو الشركة ─────────────────────────────────────────────────────── */

/**
 * القسم ده بيعوّض وصول مسؤول الشركة القديم إلى admin/my-users.html بعد ما بقى
 * التحويل بعد الدخول يوديه للوحة شركته. الصلاحية بتتقرر في القاعدة
 * (can_manage = مالك + امتياز sub_users فعّال)، والواجهة بترسم نتيجتها.
 *
 * الإضافة نفسها بقت هنا في سياق الشركة (نافذة addMemberModal) بدل التوجيه
 * إلى لوحة الإدارة: ذاك التوجيه كان يرتد من حارس الأدمن إلى صفحة الدخول،
 * ومنها ترجع الجلسة القائمة إلى لوحة الشركة — حلقة لا نهائية.
 */
async function renderMembers() {
    const panel = document.getElementById('companyMembersPanel');
    const container = document.getElementById('companyMembers');
    const addBtn = document.getElementById('addMemberBtn');

    // الفريق يُقرأ مع الأعضاء: null لعميل الشركة أو قبل 086، فلا يظهر شيء منه.
    const [result, staffResult] = await Promise.all([fetchCompanyMembers(), fetchCompanyStaff()]);
    if (!result.ok) {
        // فشل القراءة ليس «لا أعضاء»: نقول ذلك ونتيح إعادة المحاولة
        panel.hidden = false;
        addBtn.hidden = true;
        renderState(container, {
            variant: 'error',
            title: 'تعذّر تحميل أعضاء الفريق',
            text: 'تحقق من اتصالك ثم أعد المحاولة.',
            action: { label: 'إعادة المحاولة', retry: 'members', variant: 'btn-primary' }
        });
        throw new Error('members');
    }
    if (!result.data) { panel.hidden = true; return; }
    const staff = staffResult.ok ? staffResult.data : null;
    companyStaff = staff;
    membersScopeSelf = membersScopeIsSelf(result.data);
    renderStaffNote(staff);

    // القرار جاي من القاعدة كما هو؛ الواجهة ما بتحسبوش.
    canManageMembersNow = canManageMembers(result.data);
    myCompanyRole = companyRoleOf(result.data);
    const { members = [] } = result.data;
    companyMembers = members;
    setCompanyApiMembers(members);
    panel.hidden = false;
    addBtn.hidden = !canManageMembersNow;
    renderCompanyRoleBadge();

    // 085: غير المدير يرى نفسه ومديره فقط — نقول ذلك بدل أن تبدو القائمة ناقصة.
    const scopeNote = document.getElementById('companyMembersScopeNote');
    if (scopeNote) scopeNote.hidden = !membersScopeIsSelf(result.data);

    // 113: الموقوفون وطلبات النقل للمدير وحده (القاعدة ترفض غيره على أي حال)
    if (canManageMembersNow) {
        renderMemberAdminLists().catch(() => {});
    } else {
        for (const id of ['companySuspendedMembers', 'companyMemberTransfers']) {
            const box = document.getElementById(id);
            if (box) { box.hidden = true; box.innerHTML = ''; }
        }
    }

    if (!members.length) {
        renderState(container, {
            variant: 'empty',
            title: 'لا يوجد مستخدمون بعد',
            text: canManageMembersNow
                ? 'أضف مستخدمًا ليصبح تابعًا لشركتك ويظهر هنا فورًا.'
                : 'إضافة المستخدمين متاحة لمدير الشركة ضمن اشتراك يشمل المستخدمين الفرعيين.'
        });
        return;
    }

    container.innerHTML = `
        <ul class="company-sub-list">
            ${members.map(m => {
                const role = memberRoleInfo(m);
                const actions = memberActions(m, { canManage: canManageMembersNow });
                const staffRole = staffRoleOf(m, staff);
                const staffInfo = staffRoleInfo(staffRole);
                const canEditStaff = staffActions(m, staff).canEdit;
                return `
                <li class="company-sub">
                    <div class="company-sub-main">
                        <p class="company-sub-plan">${escapeHtml(m.name || m.email || '—')}</p>
                        <p class="company-sub-dates">
                            ${escapeHtml(m.email || '')}
                            ${m.created_at ? ` · انضم ${escapeHtml(formatDate(m.created_at))}` : ''}
                        </p>
                        <p class="company-sub-dates is-muted">${escapeHtml(role.hint)}</p>
                    </div>
                    <div class="company-sub-side">
                        <span class="pill ${escapeHtml(role.pill)}">${escapeHtml(role.label)}</span>
                        ${staffInfo && !m.is_owner && !canEditStaff ? `
                        <span class="pill ${escapeHtml(staffInfo.pill)}" data-staff-pill="${escapeHtml(m.id)}"
                              title="${escapeHtml(staffInfo.hint)}">${escapeHtml(staffInfo.label)}</span>` : ''}
                        ${canEditStaff ? `
                        <label class="company-staff-role">
                            <span class="visually-hidden">دور ${escapeHtml(m.name || m.email || 'العضو')} في فريق الشركة</span>
                            <select data-staff-role="${escapeHtml(m.id)}"
                                    data-current-role="${escapeHtml(staffRole)}"
                                    data-member-name="${escapeHtml(m.name || m.email || 'المستخدم')}">
                                ${STAFF_ROLE_OPTIONS.map(o => `
                                <option value="${escapeHtml(o.value)}"${o.value === staffRole ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
                            </select>
                        </label>` : ''}
                        ${m.is_me ? '<span class="company-sub-days">أنت</span>' : ''}
                        ${canManageMembersNow && !m.is_owner && !m.is_me ? `
                        <button type="button" class="panel-link" data-member-details="${escapeHtml(m.id)}">
                            التفاصيل والإدارة
                        </button>` : ''}
                        ${actions.canRemove ? `
                        <button type="button" class="panel-link is-danger"
                                data-remove-member="${escapeHtml(m.id)}"
                                data-member-name="${escapeHtml(m.name || m.email || 'المستخدم')}">
                            إزالة من الشركة
                        </button>` : ''}
                    </div>
                </li>`;
            }).join('')}
        </ul>`;

    container.querySelectorAll('[data-remove-member]').forEach(btn => {
        btn.addEventListener('click', () => onRemoveMember(
            btn.getAttribute('data-remove-member'),
            btn.getAttribute('data-member-name')));
    });
    container.querySelectorAll('[data-staff-role]').forEach(select => {
        select.addEventListener('change', () => onStaffRoleChange(select));
    });
    container.querySelectorAll('[data-member-details]').forEach(btn => {
        btn.addEventListener('click', () => openMemberDetails(btn.getAttribute('data-member-details')));
    });
}

/** سطر يشرح الفرق بين الموظف والعميل — للمدير فقط، وبعد تطبيق 086. */
function renderStaffNote(staff) {
    const note = document.getElementById('companyStaffNote');
    if (!note) return;
    note.hidden = staff?.can_manage !== true;
}

/**
 * تغيير دور عضو في الفريق. القرار في القاعدة (company_staff_set/revoke):
 * المدير + sub_users، والعضو تابع لشركته فعلًا. أي فشل يعيد رسم القائمة من
 * القاعدة، فلا يبقى في الشاشة دور لم يُحفظ.
 */
async function onStaffRoleChange(select) {
    await changeStaffRole({
        memberId: select.getAttribute('data-staff-role'),
        memberName: select.getAttribute('data-member-name'),
        currentRole: select.getAttribute('data-current-role'),
        nextRole: select.value,
        onBusy: () => { select.disabled = true; }
    });
}

/** نفس التغيير من محدِّد صفحة الأعضاء ومن قائمة «خيارات» في صفحة المستخدمين. */
async function changeStaffRole({ memberId, memberName, currentRole, nextRole, onBusy }) {
    const change = staffChangeFor(currentRole, nextRole);
    if (!change) return;

    if (change.kind === 'revoke') {
        const ok = await ui.showConfirm(
            'إلغاء دور الموظف؟',
            `سيعود «${memberName}» عميلًا للشركة ويفقد صلاحيات الموظف فورًا. `
            + 'الحساب يبقى تابعًا لشركتك.',
            { confirmLabel: 'إلغاء الدور', cancelLabel: 'تراجع', danger: true }
        );
        if (!ok) { await renderMembers(); return; }
    }

    onBusy?.();
    const result = change.kind === 'revoke'
        ? await revokeCompanyStaff(memberId)
        : await setCompanyStaffRole(memberId, change.role);

    if (!result.ok) {
        ui?.showToast?.(result.error || 'تعذّر تغيير الدور', 'error');
    } else {
        ui?.showToast?.(change.kind === 'revoke' ? 'عاد الحساب عميلًا للشركة' : 'تم تحديث دور الموظف', 'success');
    }
    await renderMembers();
}

/** شارة دور الحساب الحالي — يعرف المستخدم بأي صفة يتصرّف. */
function renderCompanyRoleBadge() {
    const badge = document.getElementById('companyRoleBadge');
    if (!badge) return;
    const info = memberRoleInfo({ role: myCompanyRole, is_owner: myCompanyRole === 'company_admin' });
    badge.hidden = !myCompanyRole;
    badge.className = `pill ${info.pill}`;
    badge.textContent = info.label;
}

/**
 * إزالة عضو. القرار النهائي في القاعدة: remove_company_member تتحقق من
 * can_manage_company_members ومن أن العضو تابع للمنادي فعلًا — فإخفاء الزر
 * تنظيم للواجهة لا حماية.
 */
async function onRemoveMember(memberId, memberName) {
    const ok = await ui.showConfirm(
        'إزالة المستخدم من الشركة؟',
        `سيصبح «${memberName}» حسابًا شخصيًا مستقلًا. الحساب لا يُحذف، لكنه يفقد `
        + 'وصوله إلى لوحة شركتك وبياناتها فورًا.',
        { confirmLabel: 'إزالة', cancelLabel: 'تراجع', danger: true }
    );
    if (!ok) return;

    const result = await removeCompanyMember(memberId);
    if (!result.ok) {
        ui?.showToast?.(result.error || 'تعذّرت إزالة المستخدم', 'error');
        return;
    }
    ui?.showToast?.('تمت إزالة المستخدم من الشركة', 'success');
    await renderMembers();
}

/* ── عملاء الشركة ودعواتهم (096) ─────────────────────────────────────────── */

/**
 * القرار في القاعدة: company_customers_list() للمدير والمشرف (null لغيرهما، وقبل 096)،
 * ومع تفعيل 098 لمن يملك customers.view؛ والدعوة لمن رجّعت له can_manage والمفتاح مفعّل.
 * الدعوة ترد بنفس الرسالة لأي بريد، فالواجهة لا تقول «الحساب موجود» أو «غير موجود» أبدًا.
 * فشل القراءة ليس «لا عملاء»: حالة خطأ صريحة بزر إعادة محاولة (نمط renderMembers).
 */
let customersQuery = '';
let customersPendingCount = 0;
let customersInvitationsKnown = false;
/** بريد الدعوات المعلّقة (صغير الأحرف) — يرفضها الاستيراد الجماعي في المعاينة. */
let customersPendingInvitationEmails = [];

/**
 * شريط عدّادات وبحث صفحة العملاء — يُبنى مرة واحدة بالجافاسكربت فوق نموذج
 * الدعوة (بلا تغيير في HTML)، فيبقى البحث وتركيزه عبر إعادة الرسم.
 */
function ensureCustomersToolbar(panel) {
    let toolbar = document.getElementById('companyCustomersToolbar');
    if (toolbar) {
        toolbar.hidden = false;
        return toolbar;
    }
    toolbar = document.createElement('div');
    toolbar.id = 'companyCustomersToolbar';
    toolbar.innerHTML = `
        <p class="company-sub-counts" id="companyCustomersCounts"></p>
        <div class="form-field">
            <label class="visually-hidden" for="companyCustomersSearch">ابحث في العملاء والدعوات</label>
            <input type="search" id="companyCustomersSearch" class="form-control"
                   placeholder="ابحث بالاسم أو البريد…" value="${escapeHtml(customersQuery)}">
        </div>`;
    toolbar.querySelector('#companyCustomersSearch').addEventListener('input', (event) => {
        customersQuery = event.target.value;
        applyCustomersFilter();
    });
    panel.insertBefore(toolbar, document.getElementById('companyInviteForm'));
    return toolbar;
}

/** بحث محلي في الصفوف المعروضة (بلا إعادة قراءة)، وتحديث سطر العدّادات. */
function applyCustomersFilter() {
    const q = customersQuery.trim().toLowerCase();
    let visibleCustomers = 0;
    let visibleInvitations = 0;
    document.querySelectorAll('#companyCustomers [data-customer]').forEach(li => {
        const hit = !q || li.textContent.toLowerCase().includes(q);
        li.hidden = !hit;
        if (hit) visibleCustomers++;
    });
    document.querySelectorAll('#companyInvitations [data-invitation-row]').forEach(li => {
        const hit = !q || li.textContent.toLowerCase().includes(q);
        li.hidden = !hit;
        if (hit) visibleInvitations++;
    });
    const counts = document.getElementById('companyCustomersCounts');
    if (!counts) return;
    const parts = [`${companyCustomerList.length.toLocaleString('ar-EG')} عميل`];
    if (customersInvitationsKnown) parts.push(`${customersPendingCount.toLocaleString('ar-EG')} دعوة معلّقة`);
    if (q) parts.push(`عرض ${visibleCustomers.toLocaleString('ar-EG')} عميل و${visibleInvitations.toLocaleString('ar-EG')} دعوة مطابقة للبحث`);
    counts.textContent = parts.join(' · ');
}

/**
 * زر «إعادة المحاولة» في حالة خطأ صفحة العملاء يعيد قراءة الصفحة نفسها.
 * لا نتركه للمعالِج العام: RETRY_PAGES يوجّه data-retry="customers" إلى
 * مسار تذاكر العملاء (customerTickets) لا إلى loadCustomersPage.
 */
function wireCustomersRetry(container) {
    container.querySelector('[data-retry]')?.addEventListener('click', (event) => {
        event.stopPropagation();
        renderCustomers();
    });
}

async function renderCustomers() {
    const panel = document.getElementById('companyCustomersPanel');
    if (!panel) return;
    const list = document.getElementById('companyCustomers');
    const invitationsBox = document.getElementById('companyInvitations');
    const result = await fetchCompanyCustomers();
    if (!result.ok) {
        companyCustomerList = [];
        customersPendingCount = 0;
        customersInvitationsKnown = false;
        customersPendingInvitationEmails = [];
        panel.hidden = false;
        document.getElementById('companyInviteForm').hidden = true;
        document.getElementById('companyBulkInvite').hidden = true;
        const toolbar = document.getElementById('companyCustomersToolbar');
        if (toolbar) toolbar.hidden = true;
        invitationsBox.innerHTML = '';
        renderState(list, {
            variant: 'error',
            title: 'تعذّر تحميل عملاء الشركة',
            text: 'تحقق من اتصالك ثم أعد المحاولة.',
            action: { label: 'إعادة المحاولة', retry: 'customers', variant: 'btn-primary' }
        });
        wireCustomersRetry(list);
        return;
    }
    const view = customersPanelView(result.data, viewerRole);
    companyCustomerList = Array.isArray(view.customers) ? view.customers : [];
    panel.hidden = !view.show;
    if (!view.show) return;

    document.getElementById('companyInviteForm').hidden = !view.canInvite;
    document.getElementById('companyBulkInvite').hidden = !view.canInvite;
    ensureCustomersToolbar(panel);
    if (view.canInvite) {
        const inv = await fetchCompanyInvitations();
        if (!inv.ok) {
            customersPendingCount = 0;
            customersInvitationsKnown = false;
            customersPendingInvitationEmails = [];
            renderState(invitationsBox, {
                variant: 'error',
                title: 'تعذّر تحميل الدعوات',
                text: 'تحقق من اتصالك ثم أعد المحاولة.',
                action: { label: 'إعادة المحاولة', retry: 'customers', variant: 'btn-primary' }
            });
            wireCustomersRetry(invitationsBox);
        } else {
            const rows = Array.isArray(inv.data) ? inv.data : [];
            customersPendingCount = rows.filter(i => i.status === 'pending').length;
            customersInvitationsKnown = true;
            customersPendingInvitationEmails = rows
                .filter(i => i.status === 'pending')
                .map(i => String(i.email || '').trim().toLowerCase())
                .filter(Boolean);
            invitationsBox.innerHTML = rows.length ? `
            <ul class="company-sub-list">
                ${rows.map(i => {
                    const info = invitationStatusInfo(i.status);
                    // 112: حالة البريد للمعلّقة وحدها — «أُرسل» = قَبِله مزوّد البريد، لا مجرد صف محفوظ
                    const mail = invitationEmailInfo(i.status, i.email_status);
                    const expiry = i.expires_at
                        ? (i.status === 'pending' ? ` · تنتهي في ${escapeHtml(formatDate(i.expires_at))}`
                            : i.status === 'expired' ? ` · انتهت في ${escapeHtml(formatDate(i.expires_at))}` : '')
                        : '';
                    return `
                    <li class="company-sub" data-invitation-row="${escapeHtml(i.id)}">
                        <div class="company-sub-main">
                            <p class="company-sub-plan">${escapeHtml(i.email || '—')}</p>
                            <p class="company-sub-dates">دُعي في ${escapeHtml(formatDate(i.created_at))}${expiry}</p>
                        </div>
                        <div class="company-sub-side">
                            <span class="pill ${escapeHtml(info.pill)}">${escapeHtml(info.label)}</span>
                            ${mail ? `<span class="pill ${escapeHtml(mail.pill)}" data-email-status="${escapeHtml(i.email_status || 'not_sent')}">${escapeHtml(mail.label)}</span>` : ''}
                            ${mail?.action ? `
                            <button type="button" class="panel-link" data-resend-invitation="${escapeHtml(i.email)}"
                                    data-resend-mode="${mail.action}">${mail.action === 'retry' ? 'إعادة المحاولة' : 'إعادة الإرسال'}</button>` : ''}
                            ${i.status === 'pending' ? `
                            <button type="button" class="panel-link is-danger" data-cancel-invitation="${escapeHtml(i.id)}"
                                    data-invitation-email="${escapeHtml(i.email || '')}">إلغاء الدعوة</button>` : ''}
                        </div>
                    </li>`;
                }).join('')}
            </ul>` : '';
            invitationsBox.querySelectorAll('[data-cancel-invitation]').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const email = btn.getAttribute('data-invitation-email') || 'هذا العميل';
                    const ok = await ui.showConfirm(
                        'إلغاء الدعوة؟',
                        `سيُلغى إرسال الدعوة إلى «${email}» ولن يتمكن من قبولها بعد ذلك.`,
                        { confirmLabel: 'إلغاء الدعوة', cancelLabel: 'تراجع', danger: true }
                    );
                    if (!ok) return;
                    btn.disabled = true;
                    const r = await cancelCompanyInvitation(btn.getAttribute('data-cancel-invitation'));
                    if (!r.ok) ui?.showToast?.(r.error || 'تعذّر إلغاء الدعوة', 'error');
                    await renderCustomers();
                });
            });
            invitationsBox.querySelectorAll('[data-resend-invitation]').forEach(btn => {
                btn.addEventListener('click', async () => {
                    btn.disabled = true;
                    const resend = btn.getAttribute('data-resend-mode') === 'resend';
                    const view = inviteResultView(await inviteCompanyCustomer(btn.getAttribute('data-resend-invitation'), { resend }));
                    ui?.showToast?.(view.message, view.ok ? 'success' : 'error');
                    await renderCustomers();
                });
            });
        }
    } else {
        customersPendingCount = 0;
        customersInvitationsKnown = false;
        customersPendingInvitationEmails = [];
        invitationsBox.innerHTML = '';
    }

    if (!view.customers.length) {
        renderState(list, { variant: 'empty', title: 'لا يوجد عملاء بعد', text: 'يظهر هنا عملاء الشركة بعد انضمامهم.' });
    } else {
        list.innerHTML = `
        <ul class="company-sub-list">
            ${view.customers.map(c => `
            <li class="company-sub" data-customer="${escapeHtml(c.id)}">
                <div class="company-sub-main">
                    <p class="company-sub-plan">${escapeHtml(c.name || '—')}</p>
                    <p class="company-sub-dates">${escapeHtml(c.email || '')}${c.phone ? ` · ${escapeHtml(c.phone)}` : ''}${c.joined_at || c.created_at ? ` · انضم في ${escapeHtml(formatDate(c.joined_at || c.created_at))}` : ''}</p>
                </div>
            </li>`).join('')}
        </ul>`;
    }
    applyCustomersFilter();
}

/* ── المستخدمون: الأعضاء والعملاء والدعوات في مكان واحد ───────────────────
   القوائم كما ترجعها القاعدة لهذا الناظر، والإجراءات هي نفسها أزرار صفحتي
   «أعضاء الفريق» و«عملاء الشركة» (company-users-model.js). القاعدة تعيد فحص كل نداء. */

let usersLoaded = false;
let usersWired = false;
let usersRows = [];
const usersFilters = { q: '', kind: '', staff: '' };
let usersMenu = null;

async function loadUsersPage() {
    if (!usersWired) wireUsersPage();
    usersLoaded = true;
    await ensureMembers();
    await reloadUsersDirectory();
}

/** يعيد قراءة العملاء والدعوات ويبني القائمة من آخر أعضاء قُرئوا. */
async function reloadUsersDirectory() {
    if (!usersLoaded) return;
    const custResult = await fetchCompanyCustomers();
    const view = customersPanelView(custResult.ok ? custResult.data : null, viewerRole);
    let invitations = [];
    let invitationsFailed = false;
    if (view.canInvite) {
        const inv = await fetchCompanyInvitations();
        invitations = inv.ok && Array.isArray(inv.data) ? inv.data : [];
        invitationsFailed = !inv.ok;
    }
    // فشل قراءة العملاء أو الدعوات لا يُخفى بصمت: تنبيه واحد، والقائمة تُبنى
    // مما وُجد (التفصيل وحالة الخطأ الكاملة في صفحة «عملاء الشركة»).
    if (!custResult.ok || invitationsFailed) {
        ui?.showToast?.('تعذّر تحميل العملاء أو الدعوات — قد تكون القائمة غير مكتملة', 'error');
    }
    usersRows = buildCompanyDirectory({
        members: companyMembers,
        staff: companyStaff,
        customers: view.showList ? view.customers : [],
        invitations
    });

    document.getElementById('usersAddMemberBtn').hidden = !canManageMembersNow;
    document.getElementById('usersInviteLink').hidden = !view.canInvite || !pageAvailable('customers', navContext());
    document.getElementById('cuScopeNote').hidden = !membersScopeSelf;
    // أنواع لا يملكها هذا الناظر لا تُعرض في الفلتر
    const kinds = new Set(usersRows.map(r => r.kind));
    document.querySelectorAll('#cuKind option[value]').forEach(o => { o.hidden = !!o.value && !kinds.has(o.value); });
    renderUsersDirectory();
}

function wireUsersPage() {
    usersWired = true;
    usersMenu = createOptionsMenu({ id: 'cuMenu' });
    const form = document.getElementById('companyUsersFilters');
    form.addEventListener('submit', (e) => e.preventDefault());
    const map = { cuQuery: 'q', cuKind: 'kind', cuStaff: 'staff' };
    for (const [id, key] of Object.entries(map)) {
        const el = document.getElementById(id);
        el.addEventListener(id === 'cuQuery' ? 'input' : 'change', () => { usersFilters[key] = el.value; renderUsersDirectory(); });
    }
    document.getElementById('cuReset').addEventListener('click', () => {
        Object.assign(usersFilters, { q: '', kind: '', staff: '' });
        for (const [id, key] of Object.entries(map)) document.getElementById(id).value = usersFilters[key];
        renderUsersDirectory();
        document.getElementById('cuQuery').focus();
    });
    // «إضافة مستخدم» هنا = نفس نافذة صفحة الأعضاء
    document.getElementById('usersAddMemberBtn').addEventListener('click', () => document.getElementById('addMemberBtn')?.click());

    document.getElementById('companyUsersDirectory').addEventListener('click', (e) => {
        const btn = e.target.closest('.cu-options-btn');
        if (!btn) return;
        const row = usersRows.find(r => r.key === btn.dataset.key);
        if (!row) return;
        if (usersMenu.isOpenFor(btn)) { usersMenu.close(); return; }
        const actions = companyUserActions(row, { canManage: canManageMembersNow, staff: companyStaff });
        usersMenu.open(btn, { title: row.name, subtitle: row.kind === 'invitation' ? DIRECTORY_KINDS.invitation : row.email, actions },
            (id) => runCompanyUserAction(id, row));
    });
}

function textCell(text, className) {
    const td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    return td;
}

function pillCell(label, pill) {
    const td = document.createElement('td');
    if (label) {
        const span = document.createElement('span');
        span.className = `pill ${pill || 'status-neutral'}`;
        span.textContent = label;
        td.append(span);
    }
    return td;
}

function renderUsersDirectory() {
    const box = document.getElementById('companyUsersDirectory');
    const rows = filterCompanyDirectory(usersRows, usersFilters);
    document.getElementById('cuCount').textContent =
        `عرض ${rows.length.toLocaleString('ar-EG')} من ${usersRows.length.toLocaleString('ar-EG')}`;

    if (!usersRows.length) {
        renderState(box, { variant: 'empty', title: 'لا يوجد مستخدمون بعد', text: 'يظهر هنا أعضاء الفريق وعملاء الشركة والدعوات المعلّقة.' });
        return;
    }
    if (!rows.length) {
        renderState(box, { variant: 'empty', title: 'لا توجد نتائج مطابقة', text: 'غيّر البحث أو الفلاتر.' });
        return;
    }

    const table = document.createElement('table');
    table.className = 'admin-table cu-table';
    table.innerHTML = `<thead><tr><th>الاسم</th><th>البريد الإلكتروني</th><th>الجوال</th><th>النوع</th>
        <th>الدور في الفريق</th><th>الحالة</th><th>التاريخ</th><th><span class="visually-hidden">خيارات</span></th></tr></thead>`;
    const body = document.createElement('tbody');
    for (const r of rows) {
        const tr = document.createElement('tr');
        tr.dataset.kind = r.kind;
        const kindTd = pillCell(r.kind === 'member' ? r.roleLabel : DIRECTORY_KINDS[r.kind], r.rolePill);
        const optsTd = document.createElement('td');
        optsTd.className = 'cu-actions-cell';
        const actions = companyUserActions(r, { canManage: canManageMembersNow, staff: companyStaff });
        if (actions.some(a => a.id)) {
            const btn = optionsTrigger({ label: `خيارات ${r.name}`, className: 'cu-options-btn' });
            btn.dataset.key = r.key;
            optsTd.append(btn);
        }
        tr.append(
            textCell(r.name, 'cu-name'),
            textCell(r.email || '—', 'cu-ltr'),
            textCell(r.phone || '—', 'cu-ltr'),
            kindTd,
            pillCell(r.staffLabel, 'status-tone-success'),
            pillCell(r.statusLabel, r.statusPill || 'status-neutral'),
            textCell(r.created_at ? formatDate(r.created_at) : '—'),
            optsTd
        );
        body.append(tr);
    }
    table.append(body);
    const wrap = document.createElement('div');
    wrap.className = 'table-container cu-table-wrap';
    wrap.append(table);
    box.replaceChildren(wrap);
}

async function copyText(value, label) {
    try {
        await navigator.clipboard.writeText(value);
        ui?.showToast?.(`تم نسخ ${label}`, 'success');
    } catch {
        prompt(`انسخ ${label}:`, value);
    }
}

/** تنفيذ الإجراء بنفس دوال صفحتي الأعضاء والعملاء، ثم إعادة بناء القائمة من القاعدة. */
async function runCompanyUserAction(id, row) {
    if (id === 'details') { openMemberDetails(row.id); return; }
    if (id === 'myProfile') { showSection('profile'); return; }
    if (id === 'copyEmail') { await copyText(row.email, 'البريد الإلكتروني'); return; }
    if (id === 'copyPhone') { await copyText(row.phone, 'رقم الجوال'); return; }

    if (id.startsWith('staff:')) {
        await changeStaffRole({ memberId: row.id, memberName: row.name, currentRole: row.staffRole, nextRole: id.slice(6) });
    } else if (id === 'remove') {
        await onRemoveMember(row.id, row.name);
    } else if (id === 'cancelInvite') {
        const ok = await ui.showConfirm(
            'إلغاء الدعوة؟',
            `سيُلغى إرسال الدعوة إلى «${row.email}» ولن يتمكن من قبولها بعد ذلك.`,
            { confirmLabel: 'إلغاء الدعوة', cancelLabel: 'تراجع', danger: true }
        );
        if (!ok) return;
        const r = await cancelCompanyInvitation(row.id);
        if (!r.ok) ui?.showToast?.(r.error || 'تعذّر إلغاء الدعوة', 'error');
        await renderCustomers();
    } else if (id.startsWith('invite:')) {
        const view = inviteResultView(await inviteCompanyCustomer(row.email, { resend: id === 'invite:resend' }));
        ui?.showToast?.(view.message, view.ok ? 'success' : 'error');
        await renderCustomers();
    } else {
        return;
    }
    await reloadUsersDirectory();
}

function wireInviteCustomer() {
    const form = document.getElementById('companyInviteForm');
    if (!form) return;
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorBox = document.getElementById('companyInviteError');
        errorBox.hidden = true;
        const check = validateInviteEmail(document.getElementById('companyInviteEmail').value);
        if (!check.ok) {
            errorBox.textContent = check.error;
            errorBox.hidden = false;
            return;
        }
        const btn = document.getElementById('companyInviteSubmit');
        btn.disabled = true;
        // 112: النجاح يُعلَن فقط حين قَبِل مزوّد البريد الرسالة؛ الصف المحفوظ وحده ليس «إرسالًا»
        const view = inviteResultView(await inviteCompanyCustomer(check.email));
        btn.disabled = false;
        if (!view.ok) {
            errorBox.textContent = view.message;
            errorBox.hidden = false;
            if (view.refresh) await renderCustomers();
            return;
        }
        if (view.clearForm) form.reset();
        ui?.showToast?.(view.message, 'success');
        await renderCustomers();
    });
}

/* ── الاستيراد الجماعي للعملاء من CSV ───────────────────────────────────────
 *
 * المسار لكل صف صالح هو دعوة العميل نفسها (inviteCompanyCustomer — الدالة
 * company-invite-customer)، لا إنشاء مستخدم فرعي: create-sub-user يُنشئ
 * عضوًا في الشركة بكلمة مرور، لا عميلًا. التنفيذ متسلسل صفًا صفًا (لا
 * متوازي) احترامًا لمهلة الدعوة والحد اليومي للشركة؛ وكل صف يُسجَّل في
 * التقرير بنتيجته ورسالة الخادم العربية. لا استيراد صامت: بلا معاينة
 * سابقة لا يعمل زر التنفيذ أصلًا، والصفوف المرفوضة في المعاينة لا تُرسل.
 */

let bulkInvitePreview = null; // { valid, invalid } بعد آخر معاينة صالحة
let bulkInviteRunning = false;

function bulkInviteShowError(message) {
    const box = document.getElementById('companyBulkInviteError');
    if (!box) return;
    if (!message) { box.hidden = true; box.textContent = ''; return; }
    box.textContent = message;
    box.hidden = false;
}

function bulkInviteReset() {
    bulkInvitePreview = null;
    const file = document.getElementById('companyBulkInviteFile');
    if (file) file.value = '';
    const preview = document.getElementById('companyBulkInvitePreview');
    if (preview) preview.innerHTML = '';
    const actions = document.getElementById('companyBulkInviteActions');
    if (actions) actions.hidden = true;
    const submit = document.getElementById('companyBulkInviteSubmit');
    if (submit) { submit.disabled = true; submit.textContent = 'تنفيذ الاستيراد'; }
    const report = document.getElementById('companyBulkInviteReport');
    if (report) report.innerHTML = '';
    bulkInviteShowError(null);
}

function bulkInviteRowHtml(row, pill, label) {
    return `
        <li class="company-sub">
            <div class="company-sub-main">
                <p class="company-sub-plan">${escapeHtml(row.name || row.email || '—')}</p>
                <p class="company-sub-dates">${escapeHtml(row.email || '')}${row.line ? ` · سطر ${row.line}` : ''}</p>
            </div>
            <div class="company-sub-side">
                <span class="pill ${escapeHtml(pill)}">${escapeHtml(label)}</span>
            </div>
        </li>`;
}

function renderBulkInvitePreview(preview, parseErrors) {
    const box = document.getElementById('companyBulkInvitePreview');
    if (!box) return;
    const parts = [`${preview.valid.length.toLocaleString('ar-EG')} جاهز للإرسال`, `${preview.invalid.length.toLocaleString('ar-EG')} مرفوض`];
    if (parseErrors.length) parts.push(`${parseErrors.length.toLocaleString('ar-EG')} سطر غير صالح`);
    const rowsHtml = [
        ...preview.valid.map(r => bulkInviteRowHtml(r, 'status-tone-success', 'جاهز للإرسال')),
        ...preview.invalid.map(r => bulkInviteRowHtml(r, 'status-tone-danger', `مرفوض: ${r.reason}`)),
        ...parseErrors.map(e => bulkInviteRowHtml({ line: e.line, email: '', name: '' }, 'status-tone-danger', `مرفوض: ${e.reason}`))
    ].join('');
    box.innerHTML = `
        <p class="company-sub-counts">${parts.join(' · ')}</p>
        ${preview.invalid.length || parseErrors.length ? '<p class="panel-subtitle">الصفوف المرفوضة لن تُرسل.</p>' : ''}
        <ul class="company-sub-list">${rowsHtml}</ul>`;
    const actions = document.getElementById('companyBulkInviteActions');
    if (actions) actions.hidden = false;
    const submit = document.getElementById('companyBulkInviteSubmit');
    if (submit) {
        submit.disabled = preview.valid.length === 0;
        submit.textContent = `تنفيذ الاستيراد (${preview.valid.length.toLocaleString('ar-EG')} دعوة)`;
    }
}

async function onBulkInviteFileChange(event) {
    // الملف أولًا: bulkInviteReset يمسح قيمة الحقل، فقراءة الملف بعده تعود فارغة.
    const file = event.target.files && event.target.files[0];
    bulkInviteReset();
    if (!file) return;
    const nameOk = /\.csv$/i.test(file.name || '');
    const typeOk = !file.type || file.type === 'text/csv' || file.type === 'application/vnd.ms-excel';
    if (!nameOk && !typeOk) {
        bulkInviteShowError('اختر ملف CSV — الملف المختار ليس بامتداد csv.');
        event.target.value = '';
        return;
    }
    if (file.size > BULK_INVITE_MAX_FILE_BYTES) {
        bulkInviteShowError('الملف كبير جدًا — الحد الأقصى 1 ميجابايت.');
        event.target.value = '';
        return;
    }
    let text;
    try {
        text = await file.text();
    } catch {
        bulkInviteShowError('تعذّر قراءة الملف. حاول مرة أخرى.');
        event.target.value = '';
        return;
    }
    const { rows, errors } = parseCustomersCsv(text);
    const limit = checkBulkInviteLimit(rows.length + errors.length);
    if (!limit.ok) {
        bulkInviteShowError(limit.error);
        event.target.value = '';
        return;
    }
    bulkInvitePreview = validateBulkInviteRows(rows, {
        existingEmails: companyCustomerList.map(c => c.email),
        pendingEmails: customersPendingInvitationEmails
    });
    renderBulkInvitePreview(bulkInvitePreview, errors);
}

function renderBulkInviteReport(results) {
    const box = document.getElementById('companyBulkInviteReport');
    if (!box) return;
    const s = summarizeBulkInviteResults(results);
    const summary = s.failed === 0
        ? `تم إرسال ${s.succeeded.toLocaleString('ar-EG')} دعوة بنجاح${s.alreadySent ? ` (منها ${s.alreadySent.toLocaleString('ar-EG')} أُرسلت من قبل)` : ''}.`
        : `أُرسلت ${s.succeeded.toLocaleString('ar-EG')} دعوة، وتعذّر إرسال ${s.failed.toLocaleString('ar-EG')} — راجع كل صف أدناه.`;
    const rowsHtml = results.map(r => {
        if (r.ok && r.status === 'sent') return bulkInviteRowHtml(r, 'status-tone-success', 'أُرسلت الدعوة');
        if (r.ok && r.status === 'already_sent') return bulkInviteRowHtml(r, 'status-neutral', 'أُرسلت من قبل');
        return bulkInviteRowHtml(r, 'status-tone-danger', r.message || 'تعذّر إرسال الدعوة');
    }).join('');
    box.innerHTML = `
        <p class="company-sub-counts">${escapeHtml(summary)}</p>
        <ul class="company-sub-list">${rowsHtml}</ul>`;
}

async function onBulkInviteSubmit() {
    if (bulkInviteRunning || !bulkInvitePreview || !bulkInvitePreview.valid.length) return;
    bulkInviteRunning = true;
    const submit = document.getElementById('companyBulkInviteSubmit');
    const cancel = document.getElementById('companyBulkInviteCancel');
    const file = document.getElementById('companyBulkInviteFile');
    const report = document.getElementById('companyBulkInviteReport');
    if (submit) { submit.disabled = true; submit.textContent = 'جارٍ إرسال الدعوات…'; }
    if (cancel) cancel.disabled = true;
    if (file) file.disabled = true;
    bulkInviteShowError(null);
    const rows = bulkInvitePreview.valid;
    const results = [];
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (report) report.innerHTML = `<p class="company-sub-counts">جارٍ الإرسال… ${i.toLocaleString('ar-EG')} من ${rows.length.toLocaleString('ar-EG')}</p>`;
        const result = await inviteCompanyCustomer(row.email);
        const view = inviteResultView(result);
        results.push({ ...row, ok: view.ok, status: result?.status || 'server', message: view.message });
    }
    const summary = summarizeBulkInviteResults(results);
    renderBulkInviteReport(results);
    bulkInvitePreview = null;
    const preview = document.getElementById('companyBulkInvitePreview');
    if (preview) preview.innerHTML = '';
    const actions = document.getElementById('companyBulkInviteActions');
    if (actions) actions.hidden = true;
    if (submit) submit.textContent = 'تنفيذ الاستيراد';
    if (cancel) cancel.disabled = false;
    if (file) { file.disabled = false; file.value = ''; }
    bulkInviteRunning = false;
    if (summary.failed === 0) {
        ui?.showToast?.(`تم إرسال ${summary.succeeded} دعوة بنجاح`, 'success');
    } else {
        ui?.showToast?.(`أُرسلت ${summary.succeeded} دعوة، وتعذّر إرسال ${summary.failed}`, 'error');
    }
    await renderCustomers();
}

function downloadBulkInviteTemplate() {
    const blob = new Blob(['email,name\nclient@example.com,اسم العميل\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'customers-template.csv';
    a.click();
    URL.revokeObjectURL(url);
}

function wireBulkInvite() {
    const file = document.getElementById('companyBulkInviteFile');
    if (!file) return;
    file.addEventListener('change', onBulkInviteFileChange);
    document.getElementById('companyBulkInviteTemplate')?.addEventListener('click', downloadBulkInviteTemplate);
    document.getElementById('companyBulkInviteSubmit')?.addEventListener('click', onBulkInviteSubmit);
    document.getElementById('companyBulkInviteCancel')?.addEventListener('click', bulkInviteReset);
}

/* ── نافذة إضافة مستخدم ─────────────────────────────────────────────────── */

/**
 * ربط نافذة الإضافة. بتتنفّذ مرة واحدة عند التهيئة — الربط جوّه renderMembers
 * كان بيعيد تعيين المعالج مع كل تحميل، وكان بيتخطّى تمامًا لو القائمة فاضية.
 */
function wireAddMember() {
    const modal = document.getElementById('addMemberModal');
    const form = document.getElementById('addMemberForm');
    const openBtn = document.getElementById('addMemberBtn');
    if (!modal || !form || !openBtn) return;

    openBtn.addEventListener('click', () => {
        // الفحص قبل الفتح: غير المخوَّل لا تُفتح له النافذة أصلًا، بل Toast
        // يشرح السبب. المسار الآخر الوحيد للنافذة (زرها في صفحة «المستخدمون»)
        // ينادي هذا الزر نفسه، فيمرّ بالفحص نفسه.
        // إخفاء الزر تنظيم للواجهة لا حماية؛ الفحص الحقيقي عند الإرسال
        // (نداء جديد للقاعدة) وفي القاعدة نفسها.
        if (!canManageMembersNow) {
            ui?.showToast?.('حسابك غير مخوَّل بإضافة مستخدمين لهذه الشركة.', 'error');
            return;
        }
        openMemberModal();
    });

    document.getElementById('addMemberClose')?.addEventListener('click', closeMemberModal);
    document.getElementById('cancelMemberBtn')?.addEventListener('click', closeMemberModal);

    // الضغط على الخلفية أو Escape يقفل — نفس سلوك باقي نوافذ البوابة
    modal.addEventListener('click', (event) => {
        if (event.target === modal) closeMemberModal();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && modal.classList.contains('active')) closeMemberModal();
    });

    form.addEventListener('submit', onCreateMember);
}

function openMemberModal() {
    const modal = document.getElementById('addMemberModal');
    clearMemberErrors();
    document.getElementById('addMemberForm').reset();
    modal.classList.add('active');
    document.getElementById('fMemberName')?.focus();
}

function closeMemberModal() {
    document.getElementById('addMemberModal')?.classList.remove('active');
    document.getElementById('addMemberBtn')?.focus();
}

function clearMemberErrors() {
    document.querySelectorAll('#addMemberForm [data-member-error-for]').forEach(el => {
        el.hidden = true;
        el.textContent = '';
    });
    const box = document.getElementById('addMemberError');
    box.hidden = true;
    box.textContent = '';
}

function showMemberFieldErrors(errors) {
    for (const [field, message] of Object.entries(errors)) {
        const el = document.querySelector(`#addMemberForm [data-member-error-for="${field}"]`);
        if (el) { el.textContent = message; el.hidden = false; }
    }
}

/** خطأ عام للنموذج. نص فقط — الرسالة قد تكون قادمة من الخادم. */
function showMemberError(message) {
    const box = document.getElementById('addMemberError');
    box.textContent = message;
    box.hidden = false;
}

async function onCreateMember(event) {
    event.preventDefault();
    clearMemberErrors();

    const values = {
        fullName: document.getElementById('fMemberName').value,
        email: document.getElementById('fMemberEmail').value,
        password: document.getElementById('fMemberPassword').value,
        passwordConfirm: document.getElementById('fMemberPasswordConfirm').value
    };

    const validation = validateMemberForm(values);
    if (!validation.isValid) {
        showMemberFieldErrors(validation.errors);
        return;
    }

    const btn = document.getElementById('submitMemberBtn');
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'جارٍ الإنشاء…';

    // createCompanyMember بتعيد قراءة can_manage من القاعدة قبل النداء،
    // فالرفض بيحصل على الخادم حتى لو اتلاعب أحد بالزر في المتصفح.
    const result = await createCompanyMember(values);

    btn.disabled = false;
    btn.textContent = original;

    if (!result.ok) {
        // فشل الإنشاء يظل داخل النافذة كرسالة مفهومة — مفيش أي تحويل،
        // ولا لصفحة الدخول ولا لغيرها.
        showMemberError(result.error || 'تعذّر إنشاء المستخدم. حاول مرة أخرى.');
        return;
    }

    closeMemberModal();
    ui?.showToast?.('تم إنشاء المستخدم وإضافته لشركتك', 'success');
    await renderMembers();
}

/* ── دور الناظر (095) ──────────────────────────────────────────────────── */

/** يُخفي من القائمة أقسام المدير عن المشرف وموظف الدعم. تنظيم عرض: الحماية في القاعدة. */
function applyViewerRole() {
    // display صريح لا الخاصية hidden: أنماط القائمة تفرض display على العنصر.
    // الإخفاء تنقّل فقط — القاعدة ترفض ما لا يخص الدور مهما ظهر من روابط.
    Promise.resolve(shellReady).catch(() => {}).then(() => {
        const ctx = navContext();
        document.querySelectorAll('.sidebar-item[data-tab]').forEach(item => {
            const tab = item.getAttribute('data-tab');
            if (!SECTIONS.includes(tab)) return;
            const allowed = pageAvailable(tab, ctx);
            item.hidden = !allowed;
            item.style.display = allowed ? '' : 'none';
        });
        // مجموعة بلا عناصر ظاهرة تختفي بعنوانها (القائمة مجموعات .sidebar-group قابلة للطي)
        document.querySelectorAll('.sidebar-menu .sidebar-group').forEach(group => {
            const visible = [...group.querySelectorAll('.sidebar-item')].some(item => !item.hidden);
            group.hidden = !visible;
            group.style.display = visible ? '' : 'none';
        });
        applyInboxBadge(inboxSummary);
    });
    // رأس المجال يعكس الصفحات المتاحة لهذا الدور
    if (dashboard) renderSectionContext(currentSection);
}

/* ── شريط المستوى ───────────────────────────────────────────────────────── */

function renderBanner() {
    const banner = document.getElementById('companyBanner');
    const access = companyAccess(dashboard);
    banner.hidden = false;

    const companyName = dashboard.company.name || 'شركة بلا اسم';
    document.getElementById('companyName').textContent = companyName;
    // الحرف الأول من اسم الشركة شارةً لها — نص لا صورة، فلا مصدر خارجي
    const mark = document.getElementById('companyMark');
    if (mark) mark.textContent = Array.from(companyName.trim())[0] || '—';

    const parts = [];
    if (dashboard.company.cr_number) parts.push(`سجل تجاري: ${dashboard.company.cr_number}`);
    // viewer_role يأتي من 095؛ بدونه (خادم أقدم) تبقى العبارة كما كانت
    const roleLabel = dashboard.viewer_role ? VIEWER_ROLE_LABELS[viewerRole] : null;
    parts.push(access.isOwner ? 'أنت مالك الحساب' : (roleLabel || 'أنت عضو في هذه الشركة'));
    document.getElementById('companyMeta').textContent = parts.join(' • ');

    const pill = document.getElementById('companyAccessPill');
    pill.hidden = false;
    if (viewerRole !== 'admin') {
        // تفاصيل الاشتراكات لمدير الشركة وحده؛ الفريق يرى أن الخدمة مفعّلة أم لا فقط
        pill.className = access.hasActiveSubscription ? 'pill status-tone-success' : 'pill status-tone-danger';
        pill.textContent = access.hasActiveSubscription ? 'خدمات الشركة مفعّلة' : 'خدمات الشركة غير مفعّلة';
    } else if (access.hasActiveSubscription) {
        pill.className = 'pill status-tone-success';
        pill.textContent = `${access.activePlans.length} اشتراك فعّال`;
    } else {
        pill.className = 'pill status-tone-danger';
        pill.textContent = 'لا يوجد اشتراك فعّال';
    }
}

/* ── بطاقات الأرقام ─────────────────────────────────────────────────────── */

function renderKpis() {
    // نفس مصدر قسم الاشتراكات عمدًا — رقمان لنفس الشيء في شاشتين كانا
    // سيفترقان عند أول حالة حدّية (اشتراك لم يبدأ بعد مثلًا).
    const report = analyzeSubscriptions(dashboard.subscriptions);
    const summary = {
        active: report.active,
        pending: report.pending,
        daysToNearestExpiry: report.daysToNearestExpiry,
        nearestExpiry: report.nearest?.sub || null
    };
    const registration = registrationInfo(dashboard.registration);
    const toneClass = { success: 'kpi--success', warning: 'kpi--warning', danger: 'kpi--danger', neutral: '' };

    const cards = [
        {
            icon: 'briefcase', statsIcon: 'crown', color: '#7c5cd6',
            spark: activeSubscriptionsSeries(dashboard.subscriptions),
            label: 'اشتراكات فعّالة',
            value: String(summary.active),
            hint: summary.pending ? `${summary.pending} طلب قيد المراجعة` : 'الباقات السارية الآن',
            tone: summary.active > 0 ? 'success' : 'danger'
        },
        {
            icon: 'clock', statsIcon: 'calendar', color: '#d97706',
            label: 'أقرب انتهاء اشتراك',
            value: summary.daysToNearestExpiry == null ? '—' : `${summary.daysToNearestExpiry} يوم`,
            hint: summary.nearestExpiry
                ? `${summary.nearestExpiry.plan_name_ar} — ${formatDate(summary.nearestExpiry.end_date)}`
                : 'لا يوجد اشتراك فعّال',
            tone: summary.daysToNearestExpiry != null && summary.daysToNearestExpiry <= 7 ? 'warning' : 'neutral'
        },
        {
            icon: 'file', statsIcon: 'shield', color: '#1d6fe0',
            label: 'السجل التجاري',
            value: registration.label,
            hint: registration.hasDate
                ? `ينتهي في ${formatDate(dashboard.registration.expiry_date)}`
                : 'أضف تاريخ انتهاء السجل من بيانات الشركة',
            tone: registration.tone
        },
        {
            icon: 'check', statsIcon: 'star', color: '#0d9488',
            label: 'الخدمات المتاحة',
            value: String((dashboard.entitlements || []).length),
            hint: 'مشتقّة من الباقات الفعّالة',
            tone: 'neutral'
        }
    ];

    // 095: الاشتراكات والسجل التجاري لمدير الشركة وحده (القاعدة لا ترسلهما لغيره)
    const visibleCards = viewerRole === 'admin' ? cards : cards.slice(3);

    // النموذج المعتمد: 4 بطاقات KPI كبيرة (md-stats). نفس البطاقات والقيم
    // والبوابة (visibleCards) — التغيير عرض فقط. sparkline للاشتراكات
    // الفعّالة وحدها لأنها السلسلة الشهرية الحقيقية الوحيدة في الحمولة؛
    // بقية البطاقات أعداد/حالات لحظية بلا سلسلة فلا خط مخترع لها.
    const S = window.Mad3oomStats;
    const box = document.getElementById('companyKpis');
    if (!S) {
        box.innerHTML = `<div class="kpi-grid">${visibleCards.map(card => `
        <div class="kpi ${toneClass[card.tone] || ''}">
            <p class="kpi-label">${icon(card.icon, 16)}${escapeHtml(card.label)}</p>
            <p class="kpi-value">${escapeHtml(card.value)}</p>
            <p class="kpi-hint">${escapeHtml(card.hint)}</p>
        </div>`).join('')}</div>`;
        return;
    }
    const toneColor = { danger: '#e11d48', warning: '#d97706' };
    box.innerHTML = `<div class="md-grid4">${visibleCards.map(card => {
        const color = toneColor[card.tone] || card.color;
        return `<div class="md-card">
            <div class="md-kpi-label"><span>${escapeHtml(card.label)}</span>
                <span class="md-kpi-icon" style="background:${color}24;color:${color}">${S.icon(card.statsIcon)}</span></div>
            <div class="md-kpi-value"><span class="md-num">${escapeHtml(card.value)}</span></div>
            <div class="md-kpi-delta" style="color:var(--md-muted)">${escapeHtml(card.hint)}</div>
            ${card.spark ? S.sparkline(card.spark, color) : ''}
        </div>`;
    }).join('')}</div>`;
}

/**
 * عدد الاشتراكات الفعّالة عند نهاية كل شهر من آخر 6 أشهر — مشتق من
 * start_date/end_date في حمولة اللوحة نفسها (المعلّقة والمرفوضة خارجة،
 * والمنتهية الآن تُحسب في الأشهر التي كانت سارية فيها). بلا تواريخ
 * صالحة يعود undefined فلا يُرسم خط.
 */
function activeSubscriptionsSeries(subscriptions) {
    const rows = (subscriptions || []).filter(sub =>
        sub && sub.status !== 'pending' && sub.status !== 'rejected'
        && !Number.isNaN(Date.parse(sub.start_date || '')));
    if (!rows.length) return undefined;
    const now = new Date();
    const series = [];
    for (let i = 5; i >= 0; i--) {
        const monthEnd = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59).getTime();
        const at = Math.min(monthEnd, Date.now());
        series.push(rows.filter(sub => {
            const start = Date.parse(sub.start_date);
            const end = sub.end_date ? Date.parse(sub.end_date) : Infinity;
            return start <= at && at <= end;
        }).length);
    }
    return series;
}

/* ── بيانات الشركة ──────────────────────────────────────────────────────── */

function renderProfile() {
    const company = dashboard.company;
    const access = companyAccess(dashboard);
    const registration = registrationInfo(dashboard.registration);

    // المالك فقط هو اللي بيعدّل — والقاعدة بترفض غيره حتى لو ظهر الزر
    document.getElementById('editCompanyBtn').hidden = !access.isOwner;

    const rows = viewerRole !== 'admin' ? [['اسم الشركة', company.name]] : [
        ['اسم الشركة', company.name],
        ['رقم السجل التجاري', company.cr_number],
        ['انتهاء السجل التجاري', company.cr_expiry ? formatDate(company.cr_expiry) : null],
        ['البريد الإلكتروني', company.email],
        ['الهاتف', company.phone],
        ['المدينة', company.city],
        ['الدولة', company.country],
        ['العنوان', company.address],
        ['الرقم الضريبي', company.tax_id],
        ['تاريخ التسجيل', company.created_at ? formatDate(company.created_at) : null]
    ];

    document.getElementById('companyProfileBody').innerHTML = `
        ${registration.isExpired ? `
        <p class="company-notice company-notice--danger">
            السجل التجاري المسجّل منتهي الصلاحية. حدّث تاريخ الانتهاء من "تعديل البيانات".
        </p>` : ''}
        <dl class="company-facts">
            ${rows.map(([label, value]) => `
                <div class="company-fact">
                    <dt>${escapeHtml(label)}</dt>
                    <dd>${value ? escapeHtml(String(value)) : '<span class="is-muted">غير مسجّل</span>'}</dd>
                </div>`).join('')}
        </dl>`;
}

/* ── الاشتراكات ─────────────────────────────────────────────────────────── */

/**
 * قسم الاشتراكات.
 *
 * القراءة كلها من subscription-model.js (خالص ومُختبَر). الأهم فيه أنه
 * يفرّق بين «لم يبدأ بعد» و«منتهٍ» — وهما يحملان status='active' و
 * is_active=false معًا، وكانت الواجهة تعرضهما «منتهٍ» بلا تمييز. الفرق بين
 * القراءتين هو الفرق بين «جدّد الآن» و«لا تفعل شيئًا».
 *
 * الأيام المعروضة هي days_remaining كما حسبتها القاعدة بساعتها — ساعة
 * المتصفح لا تُستعمل إلا لكشف الفارق بين الساعتين وإعلانه.
 */
function renderSubscriptions() {
    const container = document.getElementById('companySubscriptions');
    const subscriptions = dashboard.subscriptions || [];

    if (!subscriptions.length) {
        renderState(container, {
            variant: 'empty',
            title: 'لا توجد اشتراكات بعد',
            text: 'اشترك في إحدى الباقات لتفعيل خدمات الشركة.',
            action: { label: 'استعراض الباقات', goto: '/subscriptions.html', variant: 'btn-primary' }
        });
        // قيد Pi قبل خطوة الدفع: من يذهب للاشتراك من هنا يعلم به قبل أن يصل
        // إلى مودال وسيلة الدفع في صفحة الاشتراكات.
        container.insertAdjacentHTML('beforeend', piNoticeHtml());
        return;
    }

    const report = analyzeSubscriptions(subscriptions);

    container.innerHTML = `
        ${subscriptionSummary(report)}
        ${piNoticeHtml()}
        ${renewalPanelHtml(renewalContext(report))}
        ${report.hasAnomalies ? anomalyPanel(report) : ''}
        <ul class="company-sub-list">
            ${report.rows.map(subscriptionRow).join('')}
        </ul>`;

    container.querySelectorAll('[data-cancel-subscription]').forEach(btn => {
        btn.addEventListener('click', () => onCancelSubscriptionRequest(btn));
    });

    // 136: إدارة الاشتراك ذاتيًا من اللوحة — تجديد وترقية وتخفيض وإلغاء.
    container.querySelectorAll('[data-renew-plan]').forEach(btn => {
        btn.addEventListener('click', () => onRenewSubscription(btn));
    });
    container.querySelectorAll('[data-sub-renew]').forEach(btn => {
        btn.addEventListener('click', () => onRenewSubscription(btn));
    });
    container.querySelectorAll('[data-sub-change]').forEach(btn => {
        btn.addEventListener('click', () => onChangePlan(btn));
    });
    container.querySelectorAll('[data-sub-cancel]').forEach(btn => {
        btn.addEventListener('click', () => onCancelActiveSubscription(btn));
    });
    container.querySelectorAll('[data-sub-resume]').forEach(btn => {
        btn.addEventListener('click', () => onResumeSubscription(btn));
    });

    // 142: قسم «طلبات التعويض» — إلغاء الفائقة مع تعويض، وبيانات التحويل.
    renderRefundSection(container);
}

/**
 * إلغاء طلب اشتراك قيد المراجعة (cancel_my_subscription_request، 023): يحذف الطلب
 * وتذكرته المفتوحة إن كانا لصاحب الحساب وما زال pending. القاعدة ترجّع false
 * لغير ذلك فيُعرض فشلًا — لا نجاح مفترض.
 */
async function onCancelSubscriptionRequest(btn) {
    const name = btn.getAttribute('data-plan-name') || 'الطلب';
    const confirmed = await ui.showConfirm(
        'إلغاء طلب الاشتراك',
        `سيُحذف طلب «${name}» وتذكرته المفتوحة. لا يمكن التراجع عن ذلك.`,
        { confirmLabel: 'إلغاء الطلب', cancelLabel: 'رجوع', danger: true });
    if (!confirmed) return;

    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    const result = await cancelSubscriptionRequest(btn.getAttribute('data-cancel-subscription'));
    if (!result.ok) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        ui.showToast(result.error || 'تعذّر إلغاء الطلب', 'error');
        return;
    }
    ui.showToast('أُلغي طلب الاشتراك', 'success');
    const refreshed = await refreshDashboardPayload();
    if (!refreshed) ui.showToast('أُلغي الطلب، لكن تعذّر تحديث القائمة. أعد تحميل الصفحة.', 'warning');
}

/* ── إدارة الاشتراك ذاتيًا من اللوحة (136) ──────────────────────────────────
 *
 * التجديد والترقية عبر مسار طلب الاشتراك الموجود (createSubscriptionTicket:
 * تذكرة + صف pending + إثبات تحويل، وتأكيد الأدمن لاحقًا) — لا بوابة دفع
 * جديدة ولا سعر جديد. التخفيض عبر submitDowngradeRequest (بلا دفع الآن).
 * الإلغاء علَم نهاية مدة فقط، والخدمة تبقى حتى الانتهاء.
 * الدفع بـPi غير معروض هنا أصلًا: حسابات الشركات مستثناة منه (التنبيه
 * أعلاه)، فوسائل الدفع هي الأربع اليدوية/الداخلية فقط.
 */

function buildCompanyModal(title, bodyHtml) {
    const overlay = document.createElement('div');
    overlay.style.cssText = `position:fixed; inset:0; background:rgba(0,0,0,.55);
        display:flex; align-items:center; justify-content:center; z-index:10000; padding:1rem;`;
    const box = document.createElement('div');
    box.style.cssText = `background:var(--color-surface); color:var(--color-text);
        border:1px solid var(--color-border); border-radius:1rem; padding:1.75rem;
        width:100%; max-width:520px; max-height:90vh; overflow-y:auto;
        box-shadow:var(--shadow-lg, 0 10px 30px rgba(0,0,0,.3));`;
    box.innerHTML = `<h3 style="margin:0 0 1rem; font-size:1.15rem; font-weight:800;">${escapeHtml(title)}</h3>${bodyHtml}`;
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    let done = false;
    let resolvePromise;
    const promise = new Promise((resolve) => { resolvePromise = resolve; });
    const close = (value) => {
        if (done) return;
        done = true;
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        resolvePromise(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    return { box, close, promise };
}

function paymentFieldsHtml() {
    return `
        <div style="margin-bottom:1rem;">
            <p style="font-size:.85rem; font-weight:700; margin:0 0 .4rem;">وسيلة الدفع</p>
            ${PAYMENT_METHODS.filter((method) => method !== 'gateway').map((method, idx) => `
                <label style="display:flex; align-items:flex-start; gap:.6rem; padding:.85rem; border:2px solid var(--color-border); border-radius:.75rem; margin-bottom:.6rem; cursor:pointer;" data-method-option="${escapeHtml(method)}">
                    <input type="radio" name="co_pay_method" value="${escapeHtml(method)}" ${idx === 0 ? 'checked' : ''} style="margin-top:.2rem;">
                    <span>
                        <strong>${escapeHtml(PAYMENT_METHOD_LABELS[method])}</strong>
                        <span style="display:block; font-size:.8rem; color:var(--color-text-secondary); margin-top:.2rem;">
                            ${EXTERNAL_PAYMENT_METHODS.includes(method)
                                ? 'تحويل خارجي — يتطلب إرفاق صورة أو PDF لإثبات التحويل. بعد إرفاق إثبات التحويل يُراجَع طلبك من فريق الدعم خلال ساعات العمل المعلنة (الأحد إلى الخميس، 09:00–18:00 بتوقيت مصر)، ويصلك إشعار عند التأكيد أو الرفض. لا يوجد موعد مضمون للمراجعة ما لم يُعلن داخل حسابك.'
                                : 'لا توجد بوابة دفع إلكترونية في مدعوم حاليًا.'}
                        </span>
                    </span>
                </label>`).join('')}
        </div>
        <div id="coProofField" style="margin-bottom:1rem;">
            <label style="display:block; font-size:.85rem; font-weight:700; margin-bottom:.4rem;">صورة أو PDF لإثبات التحويل <span style="color:#e11d48;">*</span></label>
            <input type="file" id="coProofInput" accept=".png,.jpg,.jpeg,.webp,.pdf,image/png,image/jpeg,image/webp,application/pdf" style="width:100%;">
        </div>
        <div style="margin-bottom:1rem;">
            <label style="display:block; font-size:.85rem; font-weight:700; margin-bottom:.4rem;">رقم/مرجع التحويل (اختياري)</label>
            <input type="text" id="coReferenceInput" placeholder="مثال: رقم العملية أو آخر 4 أرقام" style="width:100%; padding:.6rem; border-radius:.5rem; border:1px solid var(--color-border); background:var(--color-surface); color:var(--color-text);">
        </div>
        <p id="coPayError" style="display:none; color:#e11d48; font-size:.82rem; margin:0 0 1rem;"></p>`;
}

/** يقرأ حقول الدفع من نافذة مفتوحة، أو يرجّع رسالة خطأ عربية للعرض. */
function readPaymentFields(box) {
    const errorEl = box.querySelector('#coPayError');
    const showError = (msg) => {
        if (errorEl) { errorEl.textContent = msg; errorEl.style.display = 'block'; }
        return { error: msg };
    };
    const selected = box.querySelector('input[name="co_pay_method"]:checked')?.value;
    if (!selected || !PAYMENT_METHODS.includes(selected)) return showError('يجب اختيار وسيلة الدفع.');
    let proofFile = null;
    if (EXTERNAL_PAYMENT_METHODS.includes(selected)) {
        const input = box.querySelector('#coProofInput');
        proofFile = input?.files?.[0] || null;
        if (!proofFile) return showError(`إرفاق صورة أو PDF لإثبات التحويل إلزامي لوسيلة "${PAYMENT_METHOD_LABELS[selected]}".`);
        try { assertValidProofFile(selected, proofFile); }
        catch (e) { return showError(e.message); }
    }
    return {
        paymentMethod: selected,
        paymentReference: box.querySelector('#coReferenceInput')?.value || '',
        proofFile
    };
}

function wirePaymentVisibility(box) {
    const proofField = box.querySelector('#coProofField');
    const update = () => {
        const selected = box.querySelector('input[name="co_pay_method"]:checked')?.value;
        if (proofField) proofField.style.display = EXTERNAL_PAYMENT_METHODS.includes(selected) ? 'block' : 'none';
    };
    box.querySelectorAll('input[name="co_pay_method"]').forEach(r => r.addEventListener('change', update));
    update();
}

function modalFooterHtml(confirmLabel) {
    return `
        <div style="display:flex; gap:.6rem;">
            <button type="button" class="btn" data-modal-cancel style="flex:1;">إلغاء</button>
            <button type="button" class="btn btn-primary" data-modal-confirm style="flex:1;">${escapeHtml(confirmLabel)}</button>
        </div>`;
}

/**
 * نافذة التجديد: دورة الفوترة + وسيلة الدفع + إثبات التحويل.
 * ترجّع null إن ألغى العميل، وإلا { cycle, paymentMethod, paymentReference, proofFile }.
 */
function openRenewalModal(planName, currentCycle, kind = 'renew') {
    const { box, close, promise } = buildCompanyModal(kind === 'resubscribe' ? `اشترك مجددًا في «${planName}»` : `تجديد «${planName}»`, `
        <p style="margin:0 0 1rem; font-size:.85rem; color:var(--color-text-secondary); line-height:1.8;">
            ${kind === 'resubscribe'
                ? 'اشتراك جديد في الباقة نفسها — يبدأ من تاريخ تأكيد الطلب من فريق الدعم. يُرسَل الطلب للمراجعة، ولا يتفعّل اشتراكك قبل تأكيد الدفع.'
                : 'يبدأ التجديد من تاريخ انتهاء اشتراكك الحالي، لا من اليوم. يُرسَل الطلب لمراجعة فريق الدعم، ولا يتغيّر اشتراكك قبل تأكيد الدفع.'}
        </p>
        <div style="margin-bottom:1rem;">
            <p style="font-size:.85rem; font-weight:700; margin:0 0 .4rem;">دورة الفوترة</p>
            <label style="display:inline-flex; gap:.4rem; align-items:center; margin-inline-end:1rem; cursor:pointer;">
                <input type="radio" name="co_cycle" value="monthly" ${currentCycle !== 'yearly' ? 'checked' : ''}> شهري
            </label>
            <label style="display:inline-flex; gap:.4rem; align-items:center; cursor:pointer;">
                <input type="radio" name="co_cycle" value="yearly" ${currentCycle === 'yearly' ? 'checked' : ''}> سنوي
            </label>
        </div>
        ${paymentFieldsHtml()}
        ${modalFooterHtml(kind === 'resubscribe' ? 'إرسال طلب الاشتراك' : 'إرسال طلب التجديد')}`);
    wirePaymentVisibility(box);
    box.querySelector('[data-modal-cancel]').addEventListener('click', () => close(null));
    box.querySelector('[data-modal-confirm]').addEventListener('click', () => {
        const payment = readPaymentFields(box);
        if (payment.error) return;
        close({ cycle: box.querySelector('input[name="co_cycle"]:checked')?.value || 'monthly', ...payment });
    });
    return promise;
}

/** نافذة الدفع وحدها (للترقية — الدورة موروثة من الاشتراك الحالي). */
function openCompanyPaymentModal(title) {
    const { box, close, promise } = buildCompanyModal(title, `
        <p style="margin:0 0 1rem; font-size:.85rem; color:var(--color-text-secondary); line-height:1.8;">
            اختيار وسيلة الدفع إلزامي قبل إرسال الطلب.
        </p>
        ${paymentFieldsHtml()}
        ${modalFooterHtml('متابعة')}`);
    wirePaymentVisibility(box);
    box.querySelector('[data-modal-cancel]').addEventListener('click', () => close(null));
    box.querySelector('[data-modal-confirm]').addEventListener('click', () => {
        const payment = readPaymentFields(box);
        if (payment.error) return;
        close(payment);
    });
    return promise;
}

/** اختيار باقة أخرى من أسعار القاعدة — لا أسعار مكتوبة في الواجهة. */
function openPlanPickerModal(currentPlan, plans) {
    // 'store' باقة متجر (118: audience=ecommerce_store) تُدار من قسم المتجر
    // لا من اشتراكات الشركة — فلا تظهر هدفًا لتغيير الباقة هنا.
    const others = (plans || []).filter(p => p.key !== currentPlan && p.key !== 'store');
    const { box, close, promise } = buildCompanyModal('تغيير الباقة', `
        <p style="margin:0 0 1rem; font-size:.85rem; color:var(--color-text-secondary); line-height:1.8;">
            اختر الباقة الجديدة. القاعدة هي التي تقرّر إن كانت ترقية أم تخفيضًا،
            وتعرض لك الأرقام قبل أي طلب.
        </p>
        ${others.length ? others.map(p => `
            <button type="button" data-pick-plan="${escapeHtml(p.key)}" data-plan-name="${escapeHtml(p.name_ar || p.name || p.key)}"
                    style="display:flex; justify-content:space-between; gap:1rem; width:100%; text-align:start; padding:.85rem; margin-bottom:.6rem; border:1px solid var(--color-border); border-radius:.75rem; background:transparent; color:var(--color-text); font-family:inherit; cursor:pointer;">
                <strong>${escapeHtml(p.name_ar || p.name || p.key)}</strong>
                <span style="color:var(--color-text-secondary); font-size:.85rem;">${escapeHtml(formatMoney(p.price_monthly, p.currency))} شهريًا · ${escapeHtml(formatMoney(p.price_yearly, p.currency))} سنويًا</span>
            </button>`).join('') : '<p class="company-notice">لا توجد باقات أخرى مفعّلة حاليًا.</p>'}
        <div style="display:flex; gap:.6rem;">
            <button type="button" class="btn" data-modal-cancel style="flex:1;">إلغاء</button>
        </div>`);
    box.querySelectorAll('[data-pick-plan]').forEach(btn => btn.addEventListener('click', () => close({
        key: btn.getAttribute('data-pick-plan'),
        name: btn.getAttribute('data-plan-name')
    })));
    box.querySelector('[data-modal-cancel]').addEventListener('click', () => close(null));
    return promise;
}

/** عرض تغيير الباقة كما حسبته القاعدة، قبل أي طلب. */
function openChangeQuoteModal(change) {
    const q = change.quote;
    const cur = q.current;
    const tgt = q.target;
    const money = (v) => formatMoney(v, q.currency);
    const fmtDate = (d) => new Date(d).toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
    const row = (label, value, strong) => `
        <div style="display:flex; justify-content:space-between; gap:1rem; padding:.45rem 0; ${strong ? 'font-weight:800; font-size:1.05rem;' : ''}">
            <span style="color:var(--color-text-secondary);">${escapeHtml(label)}</span>
            <span>${value}</span>
        </div>`;
    const isUpgrade = change.kind === 'upgrade';
    const features = isUpgrade ? (q.added_features || []) : (q.removed_features || []);
    // الترقية تسري عند تأكيد الدفع (admin_confirm_subscription_upgrade يفعّل
    // الجديد في الدورة نفسها ويعلّم المصدر superseded) — لا عند نهاية الدورة.
    // التخفيض وحده يسري من نهاية الدورة (q.effective_date).
    const { box, close, promise } = buildCompanyModal(
        isUpgrade ? 'ترقية ودمج الباقة' : 'تخفيض الباقة', `
        <p style="margin:0 0 1rem; font-size:.85rem; color:var(--color-text-secondary); line-height:1.8;">
            ${isUpgrade
                ? 'لن تبدأ دورة اشتراك جديدة. تحتفظ بنفس تاريخ انتهاء اشتراكك الحالي، وتدفع فرق السعر عن الأيام المتبقية فقط.'
                : 'لن يتغيّر اشتراكك الحالي قبل نهاية مدّته. يسري التخفيض من نهاية الدورة الحالية، وبلا أي مبلغ الآن.'}
        </p>
        <div style="border:1px solid var(--color-border); border-radius:.75rem; padding:1rem; margin-bottom:1rem;">
            ${row('الباقة الحالية', `${escapeHtml(cur.plan_name_ar)} — ${escapeHtml(money(cur.price))}`)}
            ${row('الباقة الجديدة', `${escapeHtml(tgt.plan_name_ar)} — ${escapeHtml(money(tgt.price))}`)}
            ${row('دورة الفوترة', escapeHtml(billingCycleLabel(cur.billing_cycle)))}
            ${row('ينتهي اشتراكك في', escapeHtml(fmtDate(cur.end_date)))}
            ${row('الأيام المتبقية', `${escapeHtml(String(q.remaining_days))} من ${escapeHtml(String(q.cycle_days))}`)}
            ${row('فرق السعر للدورة كاملة', escapeHtml(money(q.price_difference)))}
            ${row(isUpgrade ? 'يسري من' : 'يسري التخفيض من', isUpgrade ? 'فور تأكيد الدفع من فريق الدعم' : escapeHtml(fmtDate(q.effective_date)))}
        </div>
        <div style="border:1px solid var(--color-accent); border-radius:.75rem; padding:1rem; margin-bottom:1rem;">
            ${row('المبلغ المطلوب الآن', escapeHtml(money(q.amount_due)), true)}
            <p style="margin:.5rem 0 0; font-size:.78rem; color:var(--color-text-secondary); line-height:1.7;">
                ${isUpgrade
                    ? `فرق السعر محسوبًا على ${escapeHtml(String(q.remaining_days))} يومًا متبقية.`
                    : 'لا مبلغ الآن — تدفع عند التجديد التالي السعر الكامل للباقة الجديدة.'}
            </p>
        </div>
        ${features.length ? `<p style="margin:0 0 1rem; font-size:.85rem; line-height:1.8;">${isUpgrade ? 'خدمات ستُضاف: ' : 'خدمات ستُزال عند السريان: '}${escapeHtml(features.join('، '))}</p>` : ''}
        <p style="margin:0 0 1.25rem; font-size:.8rem; color:var(--color-text-secondary); line-height:1.7;">
            عند التجديد بعد ${escapeHtml(fmtDate(cur.end_date))} ستُجدَّد باقة "${escapeHtml(tgt.plan_name_ar)}"
            بالسعر الكامل ${escapeHtml(money(q.next_renewal_price))} ${escapeHtml(billingCycleLabel(cur.billing_cycle))}.
        </p>
        ${modalFooterHtml(isUpgrade ? 'متابعة الترقية' : 'إرسال طلب التخفيض')}`);
    box.querySelector('[data-modal-cancel]').addEventListener('click', () => close(false));
    box.querySelector('[data-modal-confirm]').addEventListener('click', () => close(true));
    return promise;
}

/**
 * نافذة إلغاء الاشتراك الفعّال: تأكيد صريح + سبب اختياري (500 حرف).
 * ترجّع null إن ألغى العميل، وإلا السبب ('' بلا سبب).
 */
function openCancelModal(planName, endDate) {
    const { box, close, promise } = buildCompanyModal(`إلغاء اشتراك «${planName}»`, `
        <p style="margin:0 0 1rem; font-size:.9rem; line-height:1.9;">
            سيبقى اشتراكك فعّالًا حتى <strong>${escapeHtml(formatDate(endDate))}</strong>، ثم ينتهي
            ولا يتجدّد. يمكنك التراجع عن الإلغاء قبل ذلك التاريخ من اللوحة نفسها.
        </p>
        <p style="margin:0 0 1rem; font-size:.85rem; line-height:1.9;">
            <a href="#refundPolicy" data-policy-link>اطّلع على سياسة الإلغاء والاسترداد</a> قبل التأكيد — ومنها شروط الاسترداد الكامل والتناسبي.
        </p>
        <div style="margin-bottom:1rem;">
            <label style="display:block; font-size:.85rem; font-weight:700; margin-bottom:.4rem;">سبب الإلغاء (اختياري)</label>
            <textarea id="coCancelReason" maxlength="500" rows="3" placeholder="مثال: لن نحتاج الخدمة بعد هذا الشهر"
                style="width:100%; padding:.6rem; border-radius:.5rem; border:1px solid var(--color-border); background:var(--color-surface); color:var(--color-text); font-family:inherit; resize:vertical;"></textarea>
        </div>
        ${modalFooterHtml('تأكيد الإلغاء')}`);
    box.querySelector('[data-modal-cancel]').addEventListener('click', () => close(null));
    // رابط السياسة يغلق النافذة بلا إلغاء؛ تغيير الهاش ينقلك إلى قسم السياسة.
    box.querySelector('[data-policy-link]')?.addEventListener('click', () => close(null));
    box.querySelector('[data-modal-confirm]').addEventListener('click', () => {
        close(box.querySelector('#coCancelReason')?.value?.trim() || '');
    });
    return promise;
}

async function onRenewSubscription(btn) {
    const plan = btn.getAttribute('data-plan');
    const planName = btn.getAttribute('data-plan-name') || plan;
    const currentCycle = btn.getAttribute('data-cycle') || 'monthly';
    if (!plan) return;

    const report = analyzeSubscriptions(dashboard.subscriptions);
    if (pendingRequestFor(report, plan)) {
        ui.showToast('لديك بالفعل طلب في هذه الباقة قيد المراجعة. انتظر رد فريق الدعم قبل إرسال طلب جديد.', 'warning');
        return;
    }

    const renewal = await openRenewalModal(planName, currentCycle, btn.getAttribute('data-kind') || 'renew');
    if (!renewal) return;

    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    try {
        const result = await createSubscriptionTicket(plan, renewal.cycle, {
            isRenewal: true,
            paymentMethod: renewal.paymentMethod,
            paymentReference: renewal.paymentReference,
            proofFile: renewal.proofFile
        });
        if (result.subscription?.id) await linkSubscriptionToCompany(result.subscription.id);
        const reviewNote = EXTERNAL_PAYMENT_METHODS.includes(renewal.paymentMethod)
            ? '\n\nبعد إرفاق إثبات التحويل يُراجَع طلبك من فريق الدعم خلال ساعات العمل المعلنة (الأحد إلى الخميس، 09:00–18:00 بتوقيت مصر)، ويصلك إشعار عند التأكيد أو الرفض. لا يوجد موعد مضمون للمراجعة ما لم يُعلن داخل حسابك.' : '';
        ui.showAlert('تم إرسال طلب التجديد',
            `رقم التذكرة: #${result.ticket?.ticket_number ?? '—'}\n\nسيتم التواصل معك قريبًا من فريق الدعم للموافقة على طلبك.${reviewNote}`, 'success');
        const refreshed = await refreshDashboardPayload();
        if (!refreshed) ui.showToast('أُرسل الطلب، لكن تعذّر تحديث القائمة. أعد تحميل الصفحة.', 'warning');
    } catch (error) {
        ui.showToast(error?.message || 'حدث خطأ أثناء إرسال طلب التجديد. حاول مرة أخرى.', 'error');
    } finally {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
    }
}

async function onChangePlan(btn) {
    const plan = btn.getAttribute('data-plan');
    const cycle = btn.getAttribute('data-cycle') || 'monthly';
    if (!plan) return;

    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    try {
        const plans = await getPlanPrices();
        const picked = await openPlanPickerModal(plan, plans);
        if (!picked) return;

        const change = await getChangeQuote(picked.key);
        if (!change || change.eligible === false) {
            ui.showToast(quoteCodeMessage(change?.code) || 'تعذّر حساب عرض تغيير الباقة.', 'error');
            return;
        }
        const confirmed = await openChangeQuoteModal(change);
        if (!confirmed) return;

        if (change.kind === 'upgrade') {
            const payment = await openCompanyPaymentModal(`ترقية إلى «${picked.name}»`);
            if (!payment) return;
            const result = await createSubscriptionTicket(picked.key, cycle, {
                isUpgrade: true,
                paymentMethod: payment.paymentMethod,
                paymentReference: payment.paymentReference,
                proofFile: payment.proofFile
            });
            if (result.subscription?.id) await linkSubscriptionToCompany(result.subscription.id);
            const amount = result.subscription?.upgrade_amount ?? change.quote.amount_due;
            const reviewNote = EXTERNAL_PAYMENT_METHODS.includes(payment.paymentMethod)
                ? '\n\nبعد إرفاق إثبات التحويل يُراجَع طلبك من فريق الدعم خلال ساعات العمل المعلنة (الأحد إلى الخميس، 09:00–18:00 بتوقيت مصر)، ويصلك إشعار عند التأكيد أو الرفض. لا يوجد موعد مضمون للمراجعة ما لم يُعلن داخل حسابك.' : '';
            ui.showAlert('تم إرسال طلب الترقية',
                `رقم التذكرة: #${result.ticket?.ticket_number ?? '—'}\nالمبلغ المطلوب: ${formatMoney(amount, change.quote.currency)}\n\nلن تتغيّر باقتك قبل تأكيد الدفع من فريق الدعم.${reviewNote}`, 'success');
        } else {
            const result = await submitDowngradeRequest(picked.key);
            ui.showAlert('تم إرسال طلب التخفيض',
                `رقم التذكرة: #${result.ticket?.ticket_number ?? '—'}\nيسري التخفيض من ${formatDate(result.subscription?.start_date || change.quote.effective_date)}، وبلا أي مبلغ الآن.`, 'success');
        }
        const refreshed = await refreshDashboardPayload();
        if (!refreshed) ui.showToast('أُرسل الطلب، لكن تعذّر تحديث القائمة. أعد تحميل الصفحة.', 'warning');
    } catch (error) {
        ui.showToast(error?.message || 'حدث خطأ أثناء إرسال الطلب. حاول مرة أخرى.', 'error');
    } finally {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
    }
}

async function onCancelActiveSubscription(btn) {
    const id = btn.getAttribute('data-sub-id');
    const planName = btn.getAttribute('data-plan-name') || 'الاشتراك';
    const endDate = btn.getAttribute('data-end');
    if (!id || !endDate) return;

    // 142: الباقة المدفوعة لها مسارها — عرض التعويض أولًا، ثم طلب الإلغاء معه.
    if (isRefundablePlan(btn.getAttribute('data-plan'))) {
        await onCancelWithRefund(btn, planName, endDate);
        return;
    }

    const reason = await openCancelModal(planName, endDate);
    if (reason === null) return;

    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    const result = await cancelActiveSubscription(id, reason);
    if (!result.ok) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        ui.showToast(result.error || 'تعذّر إلغاء الاشتراك', 'error');
        return;
    }
    ui.showToast(`سيبقى اشتراك «${planName}» فعّالًا حتى ${formatDate(endDate)}، ثم ينتهي ولا يتجدّد. يمكنك التراجع عن الإلغاء قبل ذلك التاريخ.`, 'success');
    const refreshed = await refreshDashboardPayload();
    if (!refreshed) ui.showToast('أُلغي الاشتراك، لكن تعذّر تحديث القائمة. أعد تحميل الصفحة.', 'warning');
}

/* ── إلغاء اشتراك مدفوع مع تعويض (142) ────────────────────────────────────
 *
 * زر «إلغاء مع تعويض» لا يلغي مباشرةً: يعرض أولًا المبلغ المحسوب والأيام
 * المتبقية ونوع التعويض (كامل أو تناسبي) من عرض القاعدة (refund_quote)،
 * مع نص صريح أن الإلغاء والتعويض لا يُنفَّذان تلقائيًا وأن الطلب يذهب
 * للمالك للمراجعة والقرار. التأكيد يرسل طلبًا واحدًا
 * (request_cancel_refund) يلغي الاشتراك في نهاية مدته وينشئ طلب
 * التعويض معًا — والاشتراك يبقى فعّالًا حتى انتهاء مدته. بلا موافقة
 * مالك لا يُدفع شيء.
 */
function openRefundCancelModal(planName, endDate, view) {
    const { box, close, promise } = buildCompanyModal(`إلغاء «${planName}» مع طلب تعويض`, `
        <dl class="company-facts">
            <div class="company-fact"><dt>المبلغ المدفوع عن المدة الحالية</dt><dd>${escapeHtml(formatEgp(view.amountPaid))}</dd></div>
            <div class="company-fact"><dt>الأيام المتبقية من المدة</dt><dd>${escapeHtml(String(view.remainingDays))} من ${escapeHtml(String(view.cycleDays))} يومًا</dd></div>
            <div class="company-fact"><dt>نوع التعويض</dt><dd><strong>${escapeHtml(view.refundKindLabel || 'تعويض')}</strong>${view.refundKind === 'full' ? ' — المبلغ المدفوع كاملًا (اشتراك جديد في أول 7 أيام)' : ''}</dd></div>
            <div class="company-fact"><dt>التعويض المحسوب</dt><dd><strong>${escapeHtml(formatEgp(view.refundAmount))}</strong></dd></div>
            ${view.ticketsUsed != null && view.ticketLimit != null ? `<div class="company-fact"><dt>التذاكر المستخدمة منذ بداية المدة</dt><dd>${escapeHtml(String(view.ticketsUsed))} من حد ${escapeHtml(String(view.ticketLimit))} للتعويض الكامل</dd></div>` : ''}
            <div class="company-fact"><dt>الاشتراك يبقى فعّالًا حتى</dt><dd>${escapeHtml(formatDate(endDate))}</dd></div>
        </dl>
        <p style="margin:0 0 1rem; font-size:.9rem; line-height:1.9;">${escapeHtml(REFUND_RULES_TEXT)}</p>
        ${view.amountMismatch ? `<p style="margin:0 0 1rem; font-size:.9rem; line-height:1.9;" class="is-warning">تنبيه: المبلغ المحسوب محليًا يختلف عن رقم القاعدة — المعتمد هو رقم القاعدة المعروض أعلاه.</p>` : ''}
        <div style="margin-bottom:1rem;">
            <label style="display:block; font-size:.85rem; font-weight:700; margin-bottom:.4rem;">سبب الإلغاء (اختياري)</label>
            <textarea id="coRefundCancelReason" maxlength="500" rows="3" placeholder="مثال: لن نحتاج الخدمة بعد هذا الشهر"
                style="width:100%; padding:.6rem; border-radius:.5rem; border:1px solid var(--color-border); background:var(--color-surface); color:var(--color-text); font-family:inherit; resize:vertical;"></textarea>
        </div>
        ${modalFooterHtml('تأكيد الإلغاء وطلب التعويض')}`);
    box.querySelector('[data-modal-cancel]').addEventListener('click', () => close(null));
    box.querySelector('[data-modal-confirm]').addEventListener('click', () => {
        close(box.querySelector('#coRefundCancelReason')?.value?.trim() || '');
    });
    return promise;
}

async function onCancelWithRefund(btn, planName, endDate) {
    const id = btn.getAttribute('data-sub-id');
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    const quoteRes = await fetchRefundQuote(id);
    if (!quoteRes.ok || !quoteRes.data) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        ui.showToast(quoteRes.error || 'تعذّر حساب عرض التعويض. تحقق من اتصالك ثم أعد المحاولة.', 'error');
        return;
    }
    const view = refundQuoteView(quoteRes.data);
    if (!view.eligible) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        ui.showToast(view.message || 'لا يمكن طلب تعويض إلغاء لهذا الاشتراك.', 'error');
        return;
    }
    btn.disabled = false;
    btn.removeAttribute('aria-busy');

    const reason = await openRefundCancelModal(planName, endDate, view);
    if (reason === null) return;
    const check = refundRequestArgs({ subscriptionId: id, reason });
    if (check.error) { ui.showToast(check.error, 'error'); return; }

    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    const result = await requestCancelRefund(check.args.p_subscription_id, check.args.p_reason);
    if (!result.ok) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        ui.showToast(result.error || 'تعذّر إرسال طلب الإلغاء مع التعويض', 'error');
        return;
    }
    ui.showToast(`أُرسل طلب إلغاء «${planName}» مع ${view.refundKindLabel || 'تعويض'} محسوب ${formatEgp(view.refundAmount)} إلى المالك للمراجعة. اشتراكك يبقى فعّالًا حتى ${formatDate(endDate)}، ولا يُدفع شيء تلقائيًا.`, 'success');
    const refreshed = await refreshDashboardPayload();
    if (!refreshed) ui.showToast('أُرسل الطلب، لكن تعذّر تحديث القائمة. أعد تحميل الصفحة.', 'warning');
}

/**
 * قسم «طلبات التعويض» في تبويب الاشتراكات (142) — للمالك وحده (التبويب
 * نفسه للمدير وحده). يعرض كل طلب: المبلغ والأيام ونوع التعويض والسبب
 * والحالة والتذكرة والمهل، ونموذج بيانات التحويل حين يوافق المالك ويفتح
 * التذكرة. فشل القراءة لا يُسقط التبويب: القسم يعرض حالته وخطأه
 * مستقلًا، وقبل تطبيق 142 تعود الدالة null فيُعرض «غير متاح بعد» بدل خطأ.
 */
async function renderRefundSection(container) {
    const section = document.createElement('section');
    section.className = 'panel';
    section.setAttribute('aria-labelledby', 'companyRefundHeading');
    section.innerHTML = `
        <div class="panel-header">
            <div>
                <h2 class="panel-title" id="companyRefundHeading">طلبات تعويض إلغاء الاشتراك</h2>
                <p class="panel-subtitle">${escapeHtml(REFUND_RULES_TEXT)}</p>
            </div>
        </div>
        <div id="companyRefundBody" aria-live="polite"></div>`;
    container.appendChild(section);
    const body = section.querySelector('#companyRefundBody');
    renderSkeletonLines(body, 3);

    const result = await fetchMyRefundRequests();
    if (!result.ok || !result.data) {
        body.innerHTML = `
            <div class="state-block">
                <p class="state-title">طلبات التعويض غير متاحة حاليًا</p>
                <p class="state-text">${result.ok
                    ? 'لم تُفعَّل بعد على المنصة — جرّب لاحقًا أو راجع الدعم.'
                    : 'تعذّر تحميل طلبات التعويض. تحقق من اتصالك ثم أعد المحاولة.'}</p>
                <button type="button" class="btn btn-outline" id="companyRefundRetry">إعادة المحاولة</button>
            </div>`;
        body.querySelector('#companyRefundRetry')?.addEventListener('click', () => {
            section.remove();
            renderRefundSection(container);
        });
        return;
    }

    const view = refundStatusView(result.data);
    if (!view.requests.length) {
        body.innerHTML = `
            <div class="state-block">
                <p class="state-title">لا توجد طلبات تعويض بعد</p>
                <p class="state-text">عند إلغاء اشتراك مدفوع من زر «إلغاء مع تعويض» يظهر هنا طلب التعويض: المبلغ المحسوب والأيام المتبقية وحالته لدى المالك.</p>
            </div>`;
        return;
    }

    body.innerHTML = `
        <ul class="company-sub-list">
            ${view.requests.map(r => `
            <li class="company-sub">
                <div class="company-sub-main">
                    <p class="company-sub-plan">${escapeHtml(r.refundKindLabel || 'تعويض')} ${escapeHtml(formatEgp(r.refund_amount))}</p>
                    <p class="company-sub-dates">
                        ${escapeHtml(String(r.remaining_days))} ${r.remaining_days === 1 ? 'يوم' : 'أيام'} متبقية من ${escapeHtml(String(r.cycle_days))} يومًا
                        · المدفوع ${escapeHtml(formatEgp(r.amount_paid))}
                        ${r.transfer_fee > 0 ? ` · رسوم تحويل ${escapeHtml(formatEgp(r.transfer_fee))} · الصافي ${escapeHtml(formatEgp(r.refund_net))}` : ''}
                        ${r.requested_at ? ` · طُلب في ${escapeHtml(formatDate(r.requested_at))}` : ''}
                    </p>
                    ${r.cancel_reason ? `<p class="company-sub-dates">السبب: ${escapeHtml(r.cancel_reason)}</p>` : ''}
                    ${r.status === 'rejected' && r.decision_reason ? `<p class="company-sub-dates">سبب الرفض: ${escapeHtml(r.decision_reason)}</p>` : ''}
                    ${r.status === 'closed' && r.close_reason ? `<p class="company-sub-dates">أُغلق: ${escapeHtml(r.close_reason)}</p>` : ''}
                    ${r.status === 'pending' && r.reply_due_at ? `<p class="company-sub-dates">مهلة رد المالك حتى ${escapeHtml(formatDate(r.reply_due_at))}.</p>` : ''}
                    ${r.status === 'approved' && r.payment_due_at ? `<p class="company-sub-dates">مهلة التحويل حتى ${escapeHtml(formatDate(r.payment_due_at))}.</p>` : ''}
                    ${r.status === 'approved' && r.ticket_id ? `
                    <p class="company-sub-dates">تذكرة التعويض ${r.ticket_number ? `#${escapeHtml(String(r.ticket_number))}` : ''}
                        — <a class="panel-link" href="/company-dashboard/#tickets" data-tab="tickets">عرض التذكرة</a></p>` : ''}
                    ${r.status === 'approved' && !r.ticket_id ? `<p class="company-sub-dates">وافق المالك — بانتظار فتح تذكرة التعويض لطلب بيانات التحويل.</p>` : ''}
                    ${r.transfer_details_submitted_at ? `
                    <p class="company-sub-dates">أُرسلت بيانات التحويل (${escapeHtml(r.transfer_method_label || r.transfer_method || '')})
                        في ${escapeHtml(formatDate(r.transfer_details_submitted_at))} — بانتظار تسجيل المالك للدفع.</p>` : ''}
                    ${r.status === 'paid' && r.paid_at ? `<p class="company-sub-dates">سُجّل الدفع في ${escapeHtml(formatDate(r.paid_at))}.</p>` : ''}
                </div>
                <div class="company-sub-side">
                    <span class="pill ${r.isPending ? 'status-tone-warning' : r.isApproved ? 'status-tone-accent' : r.isPaid ? 'status-tone-success' : 'status-neutral'}">${escapeHtml(r.statusLabel)}</span>
                    ${r.needsTransferDetails ? `
                    <form class="company-form" data-refund-transfer="${escapeHtml(r.id)}" novalidate>
                        <div class="form-field">
                            <label for="refundMethod-${escapeHtml(r.id)}">وسيلة التحويل</label>
                            <select class="form-control" id="refundMethod-${escapeHtml(r.id)}">
                                ${REFUND_TRANSFER_METHODS.map(m => `<option value="${escapeHtml(m)}">${escapeHtml(REFUND_TRANSFER_METHOD_LABELS[m])}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-field">
                            <label for="refundAccount-${escapeHtml(r.id)}">رقم/حساب التحويل</label>
                            <input type="text" class="form-control" id="refundAccount-${escapeHtml(r.id)}" maxlength="100" autocomplete="off" dir="ltr">
                        </div>
                        <p class="state-text">لا ترسل بيانات بطاقة ولا كلمة مرور — بيانات التحويل وحدها، وتُحفظ على طلب التعويض.</p>
                        <button type="submit" class="btn btn-primary btn-sm">إرسال بيانات التحويل</button>
                        <p class="state-text" role="status" aria-live="polite"></p>
                    </form>` : ''}
                </div>
            </li>`).join('')}
        </ul>`;

    body.querySelectorAll('[data-refund-transfer]').forEach((form) => {
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            const requestId = form.getAttribute('data-refund-transfer');
            const method = form.querySelector(`#refundMethod-${CSS.escape(requestId)}`)?.value;
            const account = form.querySelector(`#refundAccount-${CSS.escape(requestId)}`)?.value;
            const message = form.querySelector('[role="status"]');
            const check = refundTransferArgs({ requestId, method, account });
            if (check.error) { if (message) message.textContent = check.error; return; }
            const submit = form.querySelector('button[type=submit]');
            submit.disabled = true;
            const res = await submitRefundTransferDetails(check.args.p_request, check.args.p_transfer_method, check.args.p_transfer_account);
            if (!res.ok) {
                submit.disabled = false;
                if (message) message.textContent = res.error || 'تعذّر إرسال بيانات التحويل.';
                return;
            }
            ui.showToast('أُرسلت بيانات التحويل إلى المالك — سيراجع الطلب ويسجّل الدفع بعد التحويل.', 'success');
            section.remove();
            renderRefundSection(container);
        });
    });
}

async function onResumeSubscription(btn) {
    const id = btn.getAttribute('data-sub-id');
    const planName = btn.getAttribute('data-plan-name') || 'الاشتراك';
    if (!id) return;

    const confirmed = await ui.showConfirm(
        'التراجع عن إلغاء الاشتراك',
        `سيستمر اشتراك «${planName}» كالمعتاد ويُجدَّد في موعده.`,
        { confirmLabel: 'تراجع عن الإلغاء', cancelLabel: 'رجوع' });
    if (!confirmed) return;

    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    const result = await resumeSubscription(id);
    if (!result.ok) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        ui.showToast(result.error || 'تعذّر التراجع عن الإلغاء', 'error');
        return;
    }
    const giftDays = Number(result.data?.gift_days_added || 0);
    const closedCount = Number(result.data?.refund_requests_closed || 0);
    ui.showToast('تم التراجع عن الإلغاء. اشتراكك مستمر كالمعتاد.'
        + (giftDays > 0 ? ` أُضيفت ${giftDays} يومًا هدية لاشتراكك السنوي.` : '')
        + (closedCount > 0 ? ' أُغلق طلب التعويض تلقائيًا.' : ''), 'success');
    const refreshed = await refreshDashboardPayload();
    if (!refreshed) ui.showToast('تم التراجع، لكن تعذّر تحديث القائمة. أعد تحميل الصفحة.', 'warning');
}

function subscriptionSummary(report) {
    const cell = (label, value, hint, tone = '') => `
        <div class="kpi ${tone}">
            <p class="kpi-label">${escapeHtml(label)}</p>
            <p class="kpi-value">${escapeHtml(String(value))}</p>
            <p class="kpi-hint">${escapeHtml(hint)}</p>
        </div>`;

    const nearest = report.nearest;
    return `
        <div class="kpi-grid">
            ${cell('اشتراكات نشطة', report.active,
                   report.scheduled ? `${report.scheduled} لم يبدأ بعد` : 'السارية الآن',
                   report.active ? 'kpi--success' : 'kpi--danger')}
            ${cell('أقرب انتهاء',
                   report.daysToNearestExpiry == null ? '—' : `${report.daysToNearestExpiry} يوم`,
                   nearest ? `${nearest.sub.plan_name_ar || nearest.sub.plan} — ${formatDate(nearest.sub.end_date)}`
                           : 'لا اشتراك فعّال',
                   report.daysToNearestExpiry != null && report.daysToNearestExpiry <= 14 ? 'kpi--warning' : '')}
            ${cell('قيد المراجعة', report.pending,
                   report.pending ? 'طلبات بانتظار موافقة الإدارة' : 'لا طلبات معلّقة',
                   report.pending ? 'kpi--warning' : '')}
            ${cell('منتهية', report.expired, 'اشتراكات انقضت مدّتها')}
        </div>`;
}

/**
 * تنبيه قيد Pi مبكرًا: كان يظهر عند خطوة الدفع وحدها في صفحة الاشتراكات
 * (subscriptions-script.js:736 و754)، فعميل الشركة لا يعلم به إلا بعد
 * وصوله هناك. هنا يظهر في قسم الاشتراكات نفسه قبل أي تجديد أو اشتراك.
 */
function piNoticeHtml() {
    return `
        <p class="company-notice company-notice--warning">${escapeHtml(piCompanyLimitation().text)}</p>`;
}

/**
 * زر «جدّد الآن» بسياق الباقة الحالية: اسم الباقة وتاريخ انتهائها وأيامها
 * المتبقية من النموذج الموجود — لكن التجديد نفسه يتم **داخل اللوحة** (136):
 * نافذة تختار فيها دورة الفوترة ووسيلة الدفع، فيُرسَل طلب التجديد عبر مسار
 * طلب الاشتراك الموجود (submit_subscription_request مع is_renewal). رابط
 * «استعراض كل الباقات» ثانوي للتصفح فقط، لا مسار التجديد.
 * بلا سياق تجديد (قيد المراجعة أو لم يبدأ بعد أو بلا اشتراكات) لا شيء.
 */
function renewalPanelHtml(context) {
    if (!context) return '';

    const endText = context.endDate ? ` — تنتهي في ${escapeHtml(formatDate(context.endDate))}` : '';
    const daysText = context.daysRemaining != null
        ? ` (${escapeHtml(String(context.daysRemaining))} يومًا متبقيًا)` : '';
    const heading = context.kind === 'renew' ? 'تجديد الاشتراك' : 'الاشتراكات منتهية';
    const note = context.kind === 'renew'
        ? 'التجديد من هنا مباشرة: تختار دورة الفوترة ووسيلة الدفع، ويُرسَل الطلب لمراجعة فريق الدعم. يبدأ التجديد من تاريخ الانتهاء الحالي لا من اليوم.'
        : 'انتهت مدة الاشتراك. الاشتراك مجددًا يتم من هنا بالدورة ووسيلة الدفع نفسيهما.';

    return `
        <section class="panel" aria-labelledby="companyRenewHeading">
            <div class="panel-header">
                <div>
                    <h2 class="panel-title" id="companyRenewHeading">${heading}</h2>
                    <p class="panel-subtitle">${escapeHtml(context.planName)}${endText}${daysText}</p>
                </div>
                <button type="button" class="btn btn-primary"
                        data-renew-plan
                        data-kind="${escapeHtml(context.kind)}"
                        data-plan="${escapeHtml(context.planKey)}"
                        data-cycle="${escapeHtml(context.billingCycle || 'monthly')}"
                        data-plan-name="${escapeHtml(context.planName)}">${escapeHtml(context.label)}</button>
            </div>
            <p class="company-notice">${escapeHtml(note)}</p>
            <p class="company-notice"><a href="${escapeHtml(context.href)}">استعراض كل الباقات</a></p>
        </section>`;
}

/** لوحة التضاربات — تشرح الأثر لا الرمز التقني. */
function anomalyPanel(report) {
    const seen = new Map();
    for (const row of report.anomalies) {
        for (const key of row.anomalies) {
            if (!seen.has(key)) seen.set(key, []);
            seen.get(key).push(row.sub.plan_name_ar || row.sub.plan);
        }
    }

    return `
        <section class="panel" aria-labelledby="companySubIssuesHeading">
            <div class="panel-header">
                <div>
                    <h2 class="panel-title" id="companySubIssuesHeading">ملاحظات على التواريخ</h2>
                    <p class="panel-subtitle">فروق بين ما يظهر وما يُحتسب فعليًا، وسببها</p>
                </div>
            </div>
            ${[...seen.entries()].map(([key, plans]) => {
                const note = ANOMALY_NOTES[key];
                if (!note) return '';
                const toneClass = note.tone === 'danger' ? 'company-notice--danger'
                    : (note.tone === 'warning' ? 'company-notice--warning' : '');
                return `
                <p class="company-notice ${toneClass}">
                    <strong>${escapeHtml([...new Set(plans)].join('، '))}:</strong>
                    ${escapeHtml(note.text)}
                </p>`;
            }).join('')}
        </section>`;
}

function subscriptionRow(row) {
    const sub = row.sub;
    const state = row.state;
    const isOwner = companyAccess(dashboard).isOwner;
    const actions = subscriptionActions(row, { isOwner });

    const timing = state.key === 'scheduled'
        ? `يبدأ بعد ${escapeHtml(String(row.daysUntilStart))} يومًا`
        : (row.daysRemaining != null && (state.key === 'active' || state.key === 'expiring')
            ? `${escapeHtml(String(row.daysRemaining))} يوم متبقٍ`
            : '');

    const actionBtn = (key) => {
        const attrs = `data-sub-id="${escapeHtml(sub.id)}" data-plan="${escapeHtml(sub.plan)}" `
            + `data-cycle="${escapeHtml(sub.billing_cycle || 'monthly')}" data-plan-name="${escapeHtml(sub.plan_name_ar || sub.plan)}" `
            + (sub.end_date ? `data-end="${escapeHtml(sub.end_date)}" ` : '');
        if (key === 'renew') return `<button type="button" class="btn btn-secondary btn-sm" data-sub-renew data-kind="renew" ${attrs}>تجديد</button>`;
        if (key === 'change-plan') return `<button type="button" class="btn btn-secondary btn-sm" data-sub-change ${attrs}>تغيير الباقة</button>`;
        if (key === 'cancel') return `<button type="button" class="btn btn-secondary btn-sm" data-sub-cancel ${attrs}>${isRefundablePlan(sub.plan) ? 'إلغاء مع تعويض' : 'إلغاء الاشتراك'}</button>`;
        if (key === 'resume') return `<button type="button" class="btn btn-secondary btn-sm" data-sub-resume ${attrs}>تراجع عن الإلغاء</button>`;
        return '';
    };

    return `
        <li class="company-sub">
            <div class="company-sub-main">
                <p class="company-sub-plan">${escapeHtml(sub.plan_name_ar || sub.plan)}</p>
                <p class="company-sub-dates">
                    ${sub.start_date ? `من ${escapeHtml(formatDate(sub.start_date))}` : 'بلا تاريخ بداية'}
                    ${sub.end_date ? ` حتى ${escapeHtml(formatDate(sub.end_date))}` : ' · بلا تاريخ انتهاء'}
                    ${sub.billing_cycle ? ` · ${escapeHtml(billingCycleLabel(sub.billing_cycle))}` : ''}
                </p>
                ${row.cancelAtPeriodEnd && sub.end_date ? `
                <p class="company-sub-dates is-warning">
                    سيُلغى هذا الاشتراك عند انتهائه في ${escapeHtml(formatDate(sub.end_date))}، وتبقى الخدمة حتى ذلك التاريخ.
                </p>` : ''}
                ${row.anomalies.length ? `
                <p class="company-sub-dates is-warning">
                    ${escapeHtml(row.anomalies.map(k => ANOMALY_NOTES[k]?.text || k).join(' '))}
                </p>` : ''}
            </div>
            <div class="company-sub-side">
                <span class="pill ${escapeHtml(state.pill)}">${escapeHtml(state.label)}</span>
                ${timing ? `<span class="company-sub-days">${timing}</span>` : ''}
                ${actions.map(actionBtn).join('')}
                ${state.key === 'pending' && isOwner ? `
                <button type="button" class="btn btn-secondary btn-sm"
                        data-cancel-subscription="${escapeHtml(sub.id)}"
                        data-plan-name="${escapeHtml(sub.plan_name_ar || sub.plan)}">إلغاء الطلب</button>` : ''}
            </div>
        </li>`;
}

const BILLING_CYCLES = {
    monthly: 'شهري', yearly: 'سنوي', quarterly: 'ربع سنوي', weekly: 'أسبوعي'
};
function billingCycleLabel(cycle) {
    return BILLING_CYCLES[cycle] || cycle;
}

/* ── الامتيازات ─────────────────────────────────────────────────────────── */

function renderEntitlements() {
    const container = document.getElementById('companyEntitlements');
    const groups = entitlementsByPlan(dashboard);

    if (!groups.length) {
        renderState(container, {
            variant: 'empty',
            title: 'لا توجد خدمات مفعّلة حاليًا',
            text: 'الخدمات تظهر هنا تلقائيًا عند تفعيل اشتراك الشركة، وتُسحب عند انتهائه.',
            action: { label: 'تجديد أو اشتراك', goto: '/subscriptions.html', variant: 'btn-primary' }
        });
        return;
    }

    container.innerHTML = groups.map(group => `
        <div class="company-plan-group">
            <h3 class="company-plan-name">${escapeHtml(group.planName)}</h3>
            <ul class="company-feature-list">
                ${group.features.map(feature => `
                    <li class="company-feature">
                        <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>
                        <div>
                            <p class="company-feature-name">${escapeHtml(feature.name_ar || feature.feature_key)}</p>
                            ${feature.description ? `<p class="company-feature-desc">${escapeHtml(feature.description)}</p>` : ''}
                        </div>
                    </li>`).join('')}
            </ul>
        </div>`).join('');
}

/* ── نموذج تعديل بيانات الشركة ──────────────────────────────────────────── */

function wireForm() {
    const form = document.getElementById('companyForm');
    const body = document.getElementById('companyProfileBody');
    const editBtn = document.getElementById('editCompanyBtn');

    editBtn?.addEventListener('click', () => {
        fillForm();
        form.hidden = false;
        body.hidden = true;
        editBtn.hidden = true;
    });

    document.getElementById('cancelCompanyBtn')?.addEventListener('click', () => {
        form.hidden = true;
        body.hidden = false;
        editBtn.hidden = false;
        clearErrors();
    });

    form?.addEventListener('submit', onSubmit);

    // إعادة المحاولة وحالات الانتقال المشتركة مع باقي صفحات البوابة
    document.addEventListener('click', (event) => {
        const retry = event.target.closest('[data-retry]');
        if (retry) {
            // «إعادة المحاولة» تعيد قراءة الصفحة التي فشلت وحدها؛ فشل الحمولة نفسها يعيد البدء
            const key = retry.getAttribute('data-retry');
            const page = RETRY_PAGES[key] || key;
            if (dashboard && LOADERS[page]) reloadPage(page);
            else boot();
            return;
        }
        const goto = event.target.closest('[data-goto]');
        if (goto) window.location.href = goto.getAttribute('data-goto');
    });
}

function fillForm() {
    const company = dashboard.company;
    const set = (id, value) => { document.getElementById(id).value = value || ''; };
    set('fCompanyName', company.name);
    set('fCrNumber', company.cr_number);
    set('fCrExpiry', company.cr_expiry ? String(company.cr_expiry).slice(0, 10) : '');
    set('fCompanyEmail', company.email);
    set('fCompanyPhone', company.phone);
    set('fCity', company.city);
    set('fCountry', company.country);
    set('fAddress', company.address);
    set('fTaxId', company.tax_id);
}

function clearErrors() {
    document.querySelectorAll('#companyForm [data-error-for]').forEach(el => {
        el.hidden = true;
        el.textContent = '';
    });
    const formError = document.getElementById('companyFormError');
    formError.hidden = true;
    formError.textContent = '';
}

function showErrors(errors) {
    for (const [field, message] of Object.entries(errors)) {
        const el = document.querySelector(`#companyForm [data-error-for="${field}"]`);
        if (el) { el.textContent = message; el.hidden = false; }
    }
}

async function onSubmit(event) {
    event.preventDefault();
    clearErrors();

    const values = {
        companyName: document.getElementById('fCompanyName').value,
        crNumber: document.getElementById('fCrNumber').value,
        crExpiry: document.getElementById('fCrExpiry').value,
        companyEmail: document.getElementById('fCompanyEmail').value,
        companyPhone: document.getElementById('fCompanyPhone').value,
        city: document.getElementById('fCity').value,
        country: document.getElementById('fCountry').value,
        address: document.getElementById('fAddress').value,
        taxId: document.getElementById('fTaxId').value
    };

    const validation = validateCompanyForm(values);
    if (!validation.isValid) {
        showErrors(validation.errors);
        return;
    }

    const btn = document.getElementById('saveCompanyBtn');
    btn.disabled = true;
    btn.textContent = 'جارٍ الحفظ…';

    const result = await saveCompany(values);

    btn.disabled = false;
    btn.textContent = 'حفظ البيانات';

    if (!result.ok) {
        // رسالة القاعدة بتتعرض زي ما هي (كلها عربية ومفهومة)
        const formError = document.getElementById('companyFormError');
        formError.textContent = result.error;
        formError.hidden = false;
        return;
    }

    ui?.showToast?.('تم حفظ بيانات الشركة', 'success');
    document.getElementById('companyForm').hidden = true;
    document.getElementById('companyProfileBody').hidden = false;
    document.getElementById('editCompanyBtn').hidden = false;
    await load();
}
