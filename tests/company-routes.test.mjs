/**
 * خريطة صفحات لوحة الشركة ونماذج عرض صفحاتها الجديدة — دوال خالصة.
 *
 * الخريطة مصدر واحد للقائمة الجانبية ومسار التنقّل ورأس كل مجال؛ هنا نثبت أن
 * كل صفحة لها مجال وحاوية ورابط، وأن «متاحة» لا تفتح لدور ما لا يخصه.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    COMPANY_PAGES, COMPANY_GROUPS, COMPANY_ROUTES, pageAvailable, routeFromHash,
    groupOf, siblingsOf, breadcrumbFor, pageHeadFor
} from '../assets/js/company/company-routes.js';
import {
    overviewAlerts, permissionsView, grantState, REQUESTER_LABELS
} from '../assets/js/company/company-pages-model.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* ── الخريطة ─────────────────────────────────────────────────────────────── */

test('كل صفحة في مجال واحد بالضبط، ولها اسم وحاوية ورابط في القائمة', () => {
    const html = read('company-dashboard/index.html');
    const nav = read('assets/components/company-sidebar.html');
    const seen = new Map();
    for (const group of COMPANY_GROUPS) {
        assert.ok(group.label && group.pages.length, `مجال بلا اسم أو صفحات: ${group.key}`);
        for (const page of group.pages) {
            assert.ok(!seen.has(page), `الصفحة ${page} في مجالين`);
            seen.set(page, group.key);
            assert.ok(COMPANY_PAGES[page]?.label, `الصفحة ${page} بلا اسم`);
            assert.ok(html.includes(`id="${page}TabContent"`), `الصفحة ${page} بلا حاوية`);
            assert.ok(nav.includes(`data-tab="${page}"`), `الصفحة ${page} بلا رابط في القائمة`);
        }
    }
    assert.deepEqual([...seen.keys()].sort(), Object.keys(COMPANY_PAGES).sort());
    assert.equal(COMPANY_ROUTES.length, Object.keys(COMPANY_PAGES).length);
});

test('المجالات الاثنا عشر كما في هيكل المعلومات (المتجر لحسابات المتاجر وحدها، والموارد البشرية للشركات المستحقة وحدها)', () => {
    assert.deepEqual(COMPANY_GROUPS.map(g => g.label), [
        'الرئيسية', 'المتجر', 'الدعم والتذاكر', 'المحتوى', 'الفريق والصلاحيات', 'الموارد البشرية', 'الاشتراك والفوترة',
        'التكاملات وواجهة API', 'التقارير والنشاط', 'الإشعارات', 'حساب الشركة', 'حسابي والأمان'
    ]);
    assert.equal(COMPANY_GROUPS.length, 12);
    assert.deepEqual(groupOf('hrEmployees').pages, ['hrOverview', 'hrEmployees', 'hrDepartments', 'hrImport', 'hrLeave']);
    // بيانات الشركة منفصلة عن الحساب الشخصي
    assert.notEqual(groupOf('company').key, groupOf('profile').key);
    assert.equal(groupOf('security').key, groupOf('profile').key);
});

test('صفحات الموارد البشرية: تُحجب بلا استحقاق وتظهر به (ctx.hr)', () => {
    for (const page of ['hrOverview', 'hrEmployees', 'hrDepartments', 'hrImport', 'hrLeave']) {
        assert.equal(pageAvailable(page, { viewerRole: 'admin' }), false, `${page} ظهرت بلا استحقاق`);
        assert.equal(pageAvailable(page, { viewerRole: 'admin', hr: false }), false, `${page} ظهرت مع hr:false`);
        assert.equal(pageAvailable(page, { viewerRole: 'admin', hr: true }), true, `${page} حُجبت مع hr:true`);
        assert.equal(pageAvailable(page, { viewerRole: 'supervisor', hr: true }), true, `${page} حُجبت عن مشرف مستحق`);
        assert.equal(pageAvailable(page, { viewerRole: 'agent', hr: true }), true, `${page} حُجبت عن موظف مستحق — الحارس الحقيقي RPC`);
        assert.equal(pageAvailable(page, { viewerRole: 'admin', hr: 'yes' }), false, `${page} ظهرت مع hr غير true حرفيًا`);
    }
    // الصفحات العادية لا تتأثر بمفتاح HR
    assert.equal(pageAvailable('overview', { viewerRole: 'admin' }), true);
    assert.equal(pageAvailable('tickets', { viewerRole: 'admin' }), true);
});

test('الروابط القديمة تبقى صالحة، والمجهول يعود إلى النظرة العامة', () => {
    for (const legacy of ['overview', 'members', 'subscriptions', 'tickets', 'customerTickets', 'inbox',
                          'support', 'notifications', 'api', 'integrations', 'reports', 'activity',
                          'profile', 'security']) {
        assert.equal(routeFromHash(`#${legacy}`), legacy, `رابط قديم انكسر: #${legacy}`);
    }
    assert.equal(routeFromHash('#usage'), 'usage');
    assert.equal(routeFromHash('#refundPolicy'), 'refundPolicy');
    assert.equal(routeFromHash(''), 'overview');
    assert.equal(routeFromHash('#admin'), 'overview');
    assert.equal(routeFromHash('#../../etc'), 'overview');
});

test('الإتاحة حسب الدور: صفحات المدير لا تظهر للمشرف ولا لموظف الدعم', () => {
    const adminOnly = ['subscriptions', 'api', 'permissions', 'accessLog'];
    for (const page of adminOnly) {
        assert.equal(pageAvailable(page, { viewerRole: 'admin' }), true, page);
        assert.equal(pageAvailable(page, { viewerRole: 'supervisor' }), false, page);
        assert.equal(pageAvailable(page, { viewerRole: 'agent' }), false, page);
    }
    // العملاء: للمدير (الدعوة) والمشرف (القائمة)، لا لموظف الدعم
    assert.equal(pageAvailable('customers', { viewerRole: 'supervisor' }), true);
    assert.equal(pageAvailable('customers', { viewerRole: 'agent' }), false);
    // أداء الفريق: كالعملاء تمامًا — للمدير والمشرف، لا لموظف الدعم
    assert.equal(pageAvailable('teamPerformance', { viewerRole: 'admin' }), true);
    assert.equal(pageAvailable('teamPerformance', { viewerRole: 'supervisor' }), true);
    assert.equal(pageAvailable('teamPerformance', { viewerRole: 'agent' }), false);
    // صفحات الجميع
    for (const page of ['overview', 'tickets', 'customerTickets', 'support', 'members', 'entitlements',
                        'refundPolicy', 'usage', 'integrations', 'reports', 'activity', 'notifications', 'company',
                        'profile', 'security', 'workspace', 'continuity', 'customerHistory',
                        'community', 'knowledge', 'blog']) {
        assert.equal(pageAvailable(page, { viewerRole: 'agent' }), true, page);
    }
    assert.equal(pageAvailable('nope', { viewerRole: 'admin' }), false);
});

test('الأقسام الخمسة من لوحة الإدارة: مكانها في لوحة الشركة', () => {
    assert.equal(groupOf('workspace').key, 'support', 'مساحة العمل مع الدعم والتذاكر');
    assert.equal(groupOf('continuity').key, 'support', 'الاستمرارية مع الدعم والتذاكر');
    assert.equal(groupOf('customerHistory').key, 'team', 'سجل العميل مع الفريق');
    assert.equal(groupOf('teamPerformance').key, 'team', 'أداء الفريق مع الفريق');
    assert.deepEqual(breadcrumbFor('workspace'), ['لوحة الشركة', 'الدعم والتذاكر', 'مساحة العمل']);
    assert.deepEqual(breadcrumbFor('teamPerformance'), ['لوحة الشركة', 'الفريق والصلاحيات', 'أداء الفريق']);
    for (const page of ['workspace', 'continuity', 'customerHistory', 'teamPerformance']) {
        assert.equal(routeFromHash(`#${page}`), page);
    }
});

test('أقسام المحتوى: مجالها بعد الدعم، ومسارها وشقيقاتها، وروابطها', () => {
    // أمر محمود 2026-12-11: مجتمع مدعوم وقاعدة المعرفة والمدونة أقسام
    // أصلية داخل اللوحة في مجال «المحتوى» بعد «الدعم والتذاكر».
    for (const page of ['community', 'knowledge', 'blog']) {
        assert.equal(groupOf(page).key, 'content', `${page} خارج مجال المحتوى`);
        assert.equal(routeFromHash(`#${page}`), page);
    }
    assert.deepEqual(breadcrumbFor('community'), ['لوحة الشركة', 'المحتوى', 'مجتمع مدعوم']);
    assert.deepEqual(breadcrumbFor('knowledge'), ['لوحة الشركة', 'المحتوى', 'قاعدة المعرفة']);
    assert.deepEqual(breadcrumbFor('blog'), ['لوحة الشركة', 'المحتوى', 'المدونة']);
    // للجميع: موظف الدعم يرى الشقيقات الثلاث في رأس المجال
    assert.deepEqual(siblingsOf('community', { viewerRole: 'agent' }), ['community', 'knowledge', 'blog']);
    assert.deepEqual(siblingsOf('blog', { viewerRole: 'admin' }), ['community', 'knowledge', 'blog']);
});

test('صندوق الرسائل لا يظهر إلا حين ترد القاعدة بصندوق', () => {
    assert.equal(pageAvailable('inbox', { viewerRole: 'admin', inbox: false }), false);
    assert.equal(pageAvailable('inbox', { viewerRole: 'admin' }), false);
    assert.equal(pageAvailable('inbox', { viewerRole: 'agent', inbox: true }), true);
});

test('مسار التنقّل ثلاثي في المجالات، وثنائي حين يطابق المجال الصفحة', () => {
    assert.deepEqual(breadcrumbFor('customerTickets'), ['لوحة الشركة', 'الدعم والتذاكر', 'تذاكر العملاء']);
    assert.deepEqual(breadcrumbFor('usage'), ['لوحة الشركة', 'الاشتراك والفوترة', 'الاستخدام والحدود']);
    assert.deepEqual(breadcrumbFor('refundPolicy'), ['لوحة الشركة', 'الاشتراك والفوترة', 'سياسة الإلغاء والاسترداد']);
    assert.deepEqual(breadcrumbFor('overview'), ['لوحة الشركة', 'نظرة عامة']);
    assert.deepEqual(breadcrumbFor('notifications'), ['لوحة الشركة', 'الإشعارات']);
    assert.deepEqual(breadcrumbFor('company'), ['لوحة الشركة', 'بيانات الشركة']);
});

test('رأس المجال: الصفحات الشقيقة المتاحة فقط، والحالية معلَّمة', () => {
    const head = pageHeadFor('members', { viewerRole: 'agent' });
    assert.equal(head.title, 'الفريق والصلاحيات');
    assert.deepEqual(head.tabs.map(t => t.page), ['users', 'members', 'customerHistory'], 'موظف الدعم يرى صفحات المدير في رأس المجال');
    const admin = pageHeadFor('permissions', { viewerRole: 'admin' });
    assert.deepEqual(admin.tabs.map(t => t.page), ['users', 'members', 'customers', 'customerHistory', 'teamPerformance', 'permissions', 'accessLog']);
    assert.deepEqual(admin.tabs.filter(t => t.current).map(t => t.page), ['permissions']);
    // المجال ذو الصفحة الواحدة بلا رأس (لا عنوان مكرّر فوق عنوان لوحته)
    assert.equal(pageHeadFor('notifications', { viewerRole: 'admin' }), null);
    assert.equal(pageHeadFor('overview', { viewerRole: 'admin' }), null);
    assert.deepEqual(siblingsOf('tickets', { viewerRole: 'admin', inbox: true }),
        ['workspace', 'tickets', 'customerTickets', 'inbox', 'continuity', 'support']);
    // صفحة السياسة: في مجال الاشتراك والفوترة بعد الاشتراكات، متاحة لكل الأدوار
    assert.deepEqual(siblingsOf('refundPolicy', { viewerRole: 'agent' }),
        ['refundPolicy', 'entitlements', 'usage']);
    assert.deepEqual(siblingsOf('refundPolicy', { viewerRole: 'admin' }),
        ['subscriptions', 'refundPolicy', 'entitlements', 'usage']);
});

/* ── تنبيهات النظرة العامة ──────────────────────────────────────────────── */

function dashboardWith({ subs = [], registration = { expiry_date: '2030-01-01', is_expired: false, days_to_expiry: 900 },
                         active = true } = {}) {
    return {
        company: { id: 'c', name: 'ش', is_owner: true },
        registration,
        subscriptions: subs,
        entitlements: [],
        access: { active_plans: active ? ['support'] : [], has_active_subscription: active }
    };
}

test('التنبيهات لمدير الشركة وحده، ومن الحمولة فقط', () => {
    const dash = dashboardWith({ registration: { expiry_date: '2020-01-01', is_expired: true, days_to_expiry: -5 } });
    assert.equal(overviewAlerts(dash, 'agent').length, 0);
    assert.equal(overviewAlerts(dash, 'supervisor').length, 0);
    const alerts = overviewAlerts(dash, 'admin');
    assert.equal(alerts[0].tone, 'danger');
    assert.equal(alerts[0].page, 'company');
    assert.equal(overviewAlerts(null, 'admin').length, 0);
});

test('اشتراك قارب على الانتهاء وطلب قيد المراجعة وغياب الاشتراك — كلٌّ يشير لصفحته', () => {
    const soon = { id: 's1', plan: 'support', plan_name_ar: 'باقة الدعم', status: 'active', is_active: true,
                   start_date: '2026-01-01', end_date: '2099-01-01', days_remaining: 5 };
    const pending = { id: 's2', plan: 'whatsapp', plan_name_ar: 'واتساب', status: 'pending', is_active: false };
    const alerts = overviewAlerts(dashboardWith({ subs: [soon, pending] }), 'admin');
    const titles = alerts.map(a => a.title);
    assert.ok(titles.some(t => /باقة الدعم ينتهي قريبًا/.test(t)), titles.join(' | '));
    assert.ok(titles.some(t => /1 طلب اشتراك قيد المراجعة/.test(t)));
    assert.ok(alerts.every(a => COMPANY_ROUTES.includes(a.page)));

    const none = overviewAlerts(dashboardWith({ active: false }), 'admin');
    assert.ok(none.some(a => a.title === 'لا يوجد اشتراك فعّال' && a.page === 'subscriptions'));
    // حال سليمة: لا تنبيه مختلق
    assert.deepEqual(overviewAlerts(dashboardWith(), 'admin'), []);
});

/* ── الأدوار والصلاحيات وسجل الوصول ─────────────────────────────────────── */

test('مصفوفة الصلاحيات تُقرأ كما رجّعتها القاعدة، وenabled لا يُفترض', () => {
    assert.equal(permissionsView(null), null);
    assert.equal(permissionsView({ enabled: true }), null, 'حمولة بلا كتالوج');
    const view = permissionsView({
        catalog: [{ key: 'tickets.assign', label: 'إسناد', supervisor: true, agent: 'yes' }],
        overrides: [{ user_id: 'u1', permission: 'tickets.assign', allowed: true },
                    { user_id: 'u1', permission: 'tickets.view_all', allowed: false }]
    });
    assert.equal(view.enabled, false, 'غياب enabled يعني للقراءة فقط');
    assert.equal(view.rows[0].supervisor, true);
    assert.equal(view.rows[0].agent, false, 'قيمة غير منطقية صريحة لا تُعدّ سماحًا');
    assert.equal(view.overridesCount, 2);
    assert.equal(view.overriddenUsers, 1);
});

test('حالة منح الوصول: ملغى، منتهٍ، ساري', () => {
    const now = new Date('2026-10-14T12:00:00Z');
    assert.equal(grantState({ revoked_at: '2026-10-10T00:00:00Z', expires_at: '2026-12-01' }, now).key, 'revoked');
    assert.equal(grantState({ expires_at: '2026-10-14T11:59:00Z' }, now).key, 'expired');
    assert.equal(grantState({ expires_at: '2026-10-14T13:00:00Z' }, now).key, 'active');
    assert.equal(REQUESTER_LABELS.support, 'فريق دعم مدعوم');
});

/* ── حدود الأمان في الوحدات الجديدة ─────────────────────────────────────── */

test('الصفحات الجديدة تقرأ وتكتب عبر RPC فقط، بلا معرّف شركة من الواجهة', () => {
    const data = read('assets/js/company/company-data.js');
    for (const fn of ['company_permissions_matrix', 'company_set_role_permission', 'company_access_log',
                      'my_ticket_wallet', 'cancel_my_subscription_request']) {
        assert.match(data, new RegExp(`rpc\\('${fn}'`), `${fn} ليس نداء RPC`);
    }
    const setRole = data.slice(data.indexOf("rpc('company_set_role_permission'"));
    assert.doesNotMatch(setRole.slice(0, 200), /company_id|p_company/, 'معرّف شركة يُرسل من الواجهة');
    for (const file of ['company-access.js', 'company-billing.js', 'company-overview.js', 'company-routes.js',
                        'company-pages-model.js', 'company-ui.js']) {
        const src = read(`assets/js/company/${file}`);
        assert.doesNotMatch(src, /\.from\(['"][a-z_]+['"]\)\s*\.(insert|update|delete|upsert)/, `${file} يكتب في جدول مباشرةً`);
        assert.doesNotMatch(src, /service_role|SERVICE_ROLE/, `${file} يذكر مفتاح الخدمة`);
    }
});

test('صفحة الصلاحيات لا تعرض مفاتيح تعديل حين تقول القاعدة إن الميزة مطفأة', () => {
    const src = read('assets/js/company/company-access.js');
    // الخلية في وضع القراءة شارة نصية؛ الـinput لا يُبنى إلا بعد فحص enabled
    const cell = src.slice(src.indexOf('function permissionCell'), src.indexOf('async function onToggle'));
    assert.match(cell, /if \(!enabled\) \{[\s\S]*?return `<span class="pill/);
    // فشل الحفظ يعيد القيمة ولا يعلن نجاحًا
    const toggle = src.slice(src.indexOf('async function onToggle'));
    assert.match(toggle, /if \(!result\.ok\) \{[\s\S]*?input\.checked = !next;[\s\S]*?return;/);
});

test('118/119: صفحات المتجر لحساب ecommerce_store وحده، وShopify للمدير، والتقارير للمدير والمشرف', () => {
    const store = ['storeOverview', 'shopify', 'storeOrders', 'storeManage', 'storeRequests', 'storeReports'];
    for (const page of store) {
        for (const viewerRole of ['admin', 'supervisor', 'agent']) {
            assert.equal(pageAvailable(page, { viewerRole }), false, `${page} بلا store`);
            assert.equal(pageAvailable(page, { viewerRole, store: false }), false, `${page} شركة عادية`);
        }
        assert.equal(pageAvailable(page, { viewerRole: 'admin', store: true }), true, page);
    }
    assert.equal(pageAvailable('shopify', { viewerRole: 'supervisor', store: true }), false);
    assert.equal(pageAvailable('storeReports', { viewerRole: 'supervisor', store: true }), true);
    assert.equal(pageAvailable('storeReports', { viewerRole: 'agent', store: true }), false);
    // 120: إدارة المتجر لكل أدوار فريق المتجر — الأقسام والأزرار من صلاحيات القاعدة (ihub_shopify_manage_status)
    for (const page of ['storeOverview', 'storeOrders', 'storeManage', 'storeRequests']) {
        assert.equal(pageAvailable(page, { viewerRole: 'agent', store: true }), true, page);
    }
    // صفحات الشركة كما هي لحساب المتجر
    assert.equal(pageAvailable('integrations', { viewerRole: 'admin', store: true }), true);
    assert.equal(routeFromHash('#shopify'), 'shopify');
    assert.deepEqual(breadcrumbFor('storeOrders'), ['لوحة الشركة', 'المتجر', 'العملاء والطلبات']);
});
