/**
 * اختبارات تنقّل لوحة الشركة — القاعدة التي أرساها قرار المنتج:
 *
 *   بمجرد ارتباط الحساب بشركة تصبح لوحة الشركة لوحته الرسمية، فلا يوجد في
 *   مسارها أي انتقال إلى بوابة العميل ولا إلى لوحة الإدارة.
 *
 * الاختبارات هنا ثابتة (تفحص المصدر) وتُكمّل الاختبارات السلوكية في
 * tests/company-add-member.render.test.mjs التي تمرّن الأمر في متصفح فعلي.
 * الفصل مقصود: الضوابط الثابتة تكشف رابطًا مضافًا في مراجعة كود حتى لو لم
 * يمرّ عليه اختبار سلوكي.
 */
import { COMPANY_ROUTES } from '../assets/js/company/company-routes.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** كل ما يُشكّل لوحة الشركة: الصفحة، قائمتها، ووحداتها. */
const COMPANY_SURFACE = [
    'company-dashboard/index.html',
    'assets/js/company/company-api.js',
    'assets/js/company/company-reports.js',
    'assets/js/company/company-activity.js',
    'assets/components/company-sidebar.html',
    'assets/js/company/company-dashboard.js',
    'assets/js/company/company-tickets.js',
    'assets/js/company/company-workspace.js',
    'assets/js/company/company-workspace-model.js',
    'assets/js/company/company-support.js',
    'assets/js/company/company-community.js',
    'assets/js/company/company-knowledge.js',
    'assets/js/company/company-blog.js',
    'assets/js/company/company-notifications.js',
    'assets/js/company/company-account.js',
    'assets/js/company/company-data.js',
    'assets/js/company/company-model.js',
    'assets/js/company/company-onboarding.js'
];

/** صفحات بوابة العميل — أي إشارة قابلة للتنقّل إليها من لوحة الشركة ممنوعة. */
const CUSTOMER_PAGES = [
    'customer-dashboard.html',
    'customer-subscriptions.html',
    'customer-security-settings.html',
    'customer-history.html',
    'knowledge-base.html',
    'chat-customer.html',
    'community.html',
    'roadmap.html',
    'rewards.html'
];

/**
 * الإشارات القابلة للتنقّل في ملف: href/src/action وقيم window.location.
 * ملفات الأنماط والسكربتات المستوردة ليست تنقّلًا — الفصل مقصود حتى لا
 * يمنع الاختبارُ إعادةَ استخدام نظام التصميم نفسه.
 */
function navigableTargets(src) {
    const targets = [];

    for (const m of src.matchAll(/(?:href|action)\s*=\s*["']([^"']+)["']/g)) targets.push(m[1]);
    for (const m of src.matchAll(/window\.location(?:\.href|\.replace\(|\.assign\()?\s*=?\s*['"`]([^'"`]+)['"`]/g)) {
        targets.push(m[1]);
    }
    // قيم مسارات مكتوبة صراحةً داخل نصوص (مثل goto: '/x.html')
    for (const m of src.matchAll(/['"`](\/[A-Za-z0-9._\-/]*\.html[^'"`]*)['"`]/g)) targets.push(m[1]);

    // استيراد الوحدات وملفات الأنماط ليست تنقّلًا
    return targets.filter(t => !/\.(css|js|mjs|png|svg|ico|woff2?)($|\?)/.test(t));
}

/* ── القاعدة الأساسية ───────────────────────────────────────────────────── */

test('لا رابط واحد في لوحة الشركة يذهب إلى بوابة العميل', () => {
    for (const rel of COMPANY_SURFACE) {
        for (const target of navigableTargets(read(rel))) {
            const hit = CUSTOMER_PAGES.find(page => target.includes(page));
            assert.equal(hit, undefined,
                `${rel} ينقل إلى صفحة من بوابة العميل: ${target}`);
        }
    }
});

test('لا رابط واحد في لوحة الشركة يذهب إلى /admin/ — بلا استثناء', () => {
    for (const rel of COMPANY_SURFACE) {
        for (const target of navigableTargets(read(rel))) {
            assert.ok(!target.includes('/admin/'),
                `${rel} ينقل إلى لوحة الإدارة: ${target}`);
        }
    }
});

test('كل روابط قائمة الشركة تبقى داخل /company-dashboard/', () => {
    const nav = read('assets/components/company-sidebar.html');
    const hrefs = [...nav.matchAll(/href\s*=\s*["']([^"']+)["']/g)].map(m => m[1]);

    assert.ok(hrefs.length >= 10, `عدد روابط القائمة أقل من المتوقع: ${hrefs.length}`);
    for (const href of hrefs) {
        const ok = href === '#' || href.startsWith('#') || href.startsWith('/company-dashboard/');
        assert.ok(ok, `رابط في قائمة الشركة يغادر اللوحة: ${href}`);
    }
});

/* ── كل وظيفة إما نُقلت أو استُبعدت بقرار ──────────────────────────────── */

/**
 * الجرد الكامل لما كانت قائمة بوابة العميل تقدّمه للوحة الشركة.
 * كل سطر إما `section` (نُقل إلى قسم في لوحة الشركة) أو `dropped` (لا معنى
 * له لحساب شركة، فحُذف بدل اختراع نسخة). لا يوجد سطر بلا قرار — وهذا هو
 * المطلوب في البند «كل وظيفة أصبحت متاحة أو تم تحديد أنها غير مناسبة».
 */
const FUNCTION_INVENTORY = [
    { name: 'نظرة عامة',        section: 'overview' },
    { name: 'مستخدمو الشركة',   section: 'members' },
    { name: 'عملاء الشركة',     section: 'customers' },
    { name: 'الأدوار والصلاحيات', section: 'permissions' },
    { name: 'سجل وصول مدعوم',   section: 'accessLog' },
    { name: 'الخدمات والامتيازات', section: 'entitlements' },
    { name: 'بيانات الشركة',     section: 'company' },
    { name: 'الاشتراكات',       section: 'subscriptions' },
    { name: 'تذاكري مع مدعوم',  section: 'tickets' },
    { name: 'تذاكر العملاء',    section: 'customerTickets' },
    { name: 'صندوق الرسائل',    section: 'inbox' },
    { name: 'مساحة العمل',      section: 'workspace' },
    { name: 'الاستمرارية',      section: 'continuity' },
    { name: 'سجل العميل',       section: 'customerHistory' },
    { name: 'أداء الفريق',      section: 'teamPerformance' },
    { name: 'مركز الدعم',       section: 'support' },
    { name: 'مقالات المساعدة',  section: 'support' },
    // أقسام المحتوى (أمر محمود 2026-12-11): قرار استبعاد «مجتمع مدعوم»
    // السابق («مساحة مستخدمين أفراد») انعكس — صارت أقسامًا أصلية داخل
    // اللوحة مع قاعدة المعرفة والمدونة. «مقالات المساعدة» تبقى في support
    // لأن قسم الدعم ما زال يعرض المقالات داخله.
    { name: 'مجتمع مدعوم',      section: 'community' },
    { name: 'قاعدة المعرفة',    section: 'knowledge' },
    { name: 'المدونة',          section: 'blog' },
    { name: 'حالة النظام',      section: 'support' },
    { name: 'الإشعارات',        section: 'notifications' },
    { name: 'الملف الشخصي',     section: 'profile' },
    { name: 'الأمان',           section: 'security' },
    { name: 'سجل الدخول',       section: 'security' },

    // مستوحاة من لوحة الإدارة بعد جرد أقسامها، بمقاييس تخصّ الشركة
    { name: 'API ومفاتيحه',     section: 'api' },
    { name: 'التكاملات',        section: 'integrations' },
    { name: 'التقارير',         section: 'reports' },
    { name: 'النشاط',           section: 'activity' },

    { name: 'الاستهلاك والحدود', section: 'usage' },
    { name: 'المكافآت والنقاط',  dropped: 'برنامج ولاء فردي لا معنى له لكيان شركة' },
    { name: 'الشارات',           dropped: 'إنجازات فردية' },
    { name: 'خارطة الطريق',      dropped: 'محتوى منتج عام، ليس وظيفة حساب' },
    { name: 'المحادثة الفورية',  dropped: 'قناة دعم فردية — دعم الشركة عبر التذاكر بأثر موثّق' }
];

/**
 * الأقسام المعلَنة: خريطة الصفحات في company-routes.js هي المصدر الواحد، والموجّه
 * (company-dashboard.js) يستعملها كما هي (const SECTIONS = COMPANY_ROUTES).
 */
function declaredSections() {
    const router = read('assets/js/company/company-dashboard.js');
    assert.match(router, /const SECTIONS = COMPANY_ROUTES;/, 'الموجّه لا يقرأ خريطة الصفحات');
    return [...COMPANY_ROUTES];
}

test('كل وظيفة في الجرد إما قسم حقيقي في لوحة الشركة أو استُبعدت بسبب معلن', () => {
    const sections = declaredSections();

    for (const entry of FUNCTION_INVENTORY) {
        assert.ok(entry.section || entry.dropped,
            `الوظيفة «${entry.name}» بلا قرار — لا قسم ولا سبب استبعاد`);

        if (entry.section) {
            assert.ok(sections.includes(entry.section),
                `الوظيفة «${entry.name}» تشير إلى قسم غير موجود: ${entry.section}`);
        } else {
            assert.ok(entry.dropped.length > 10,
                `الوظيفة «${entry.name}» استُبعدت بلا سبب مكتوب`);
        }
    }
});

test('كل قسم معلَن له حاوية في الصفحة ومُحمِّل أو محتوى ثابت', () => {
    const html = read('company-dashboard/index.html');
    const js = read('assets/js/company/company-dashboard.js');

    for (const section of declaredSections()) {
        assert.ok(html.includes(`id="${section}TabContent"`),
            `القسم ${section} معلَن في الموجّه لكن لا حاوية له في الصفحة`);
    }

    // الأقسام التي تُحمَّل عند الفتح لازم تكون مسجّلة في LOADERS
    for (const section of ['overview', 'tickets', 'customerTickets', 'inbox', 'workspace', 'support', 'notifications',
                           'users', 'members', 'customers', 'permissions', 'accessLog', 'usage', 'company',
                           'api', 'integrations', 'reports', 'activity', 'profile', 'security',
                           'continuity', 'customerHistory', 'teamPerformance',
                           'community', 'knowledge', 'blog']) {
        assert.match(js, new RegExp(`${section}:\\s*\\(\\)\\s*=>`),
            `القسم ${section} بلا مُحمِّل — سيفتح فارغًا`);
    }
});

/**
 * أقسام المرحلة ب (continuity/customerHistory/teamPerformance): لها مُحمِّلات
 * وحاويات بلا placeholder، ووحداتها RPC فقط — بلا تنقّل إلى لوحة الإدارة
 * وبلا استعلام مباشر عن الجداول.
 */
test('أقسام المرحلة ب لها مُحمِّلات وحاويات بلا placeholder، وبلا تنقّل خارج اللوحة', () => {
    const html = read('company-dashboard/index.html');
    const js = read('assets/js/company/company-dashboard.js');
    for (const section of ['continuity', 'customerHistory', 'teamPerformance']) {
        assert.ok(html.includes(`id="${section}TabContent"`), `القسم ${section} بلا حاوية`);
        const start = html.indexOf(`id="${section}TabContent"`);
        assert.doesNotMatch(html.slice(start, start + 800), /قيد الإعداد/, `القسم ${section} ما زال placeholder`);
        assert.match(js, new RegExp(`${section}:\\s*\\(\\)\\s*=>`), `القسم ${section} بلا مُحمِّل`);
    }
    // الوحدات الجديدة: بلا تنقّل إلى /admin/ (الاستيراد وحده مستثنى: نموذج
    // الأداء الخالص في assets/js/admin/ يُستورَد لا يُنقَّل إليه — والاستيراد
    // قد يمتد على أسطر، فيُحذف كاملًا قبل الفحص)، وبلا استعلام مباشر
    // عن الجداول — القراءة كلها عبر RPC في company-data.js.
    for (const file of ['assets/js/company/company-continuity.js', 'assets/js/company/company-customer-history.js',
                        'assets/js/company/company-team-performance.js',
                        'assets/js/company/company-continuity-model.js',
                        'assets/js/company/company-customer-history-model.js',
                        'assets/js/company/company-team-performance-model.js']) {
        const src = read(file);
        const body = src.replace(/import[\s\S]*?;/g, '');
        assert.doesNotMatch(body, /\/admin\//, `${file} ينقّل إلى لوحة الإدارة`);
        assert.doesNotMatch(src, /supabase\.from\(\s*['"](tickets|profiles|chat_sessions)['"]\s*\)/,
            `${file} يستعلم الجداول مباشرة`);
    }
    // أسماء RPC كما في 146 تمامًا — بلا إعادة تسمية وبلا اختراع
    const data = read('assets/js/company/company-data.js');
    for (const rpc of ['company_continuity_my_access', 'company_continuity_list', 'company_continuity_get',
                       'company_continuity_create', 'company_continuity_update', 'company_continuity_transition',
                       'company_continuity_assign', 'company_continuity_note_add', 'company_continuity_notes_for',
                       'company_continuity_events_for', 'company_customer_history', 'company_team_performance']) {
        assert.ok(data.includes(`'${rpc}'`), `غلاف ${rpc} مفقود من company-data.js`);
    }
    // أداء الفريق يستورد نموذج الأداء المشترك كما هو ولا ينسخه
    const perf = read('assets/js/company/company-team-performance.js');
    assert.match(perf, /from '\/assets\/js\/admin\/team-performance-model\.js'/);
    assert.doesNotMatch(perf, /function buildTeamPerformance|function dailyResolved|function sortRows/,
        'نسخة مكررة من نموذج الأداء في تبويب الشركة');
    // سجل العميل لا يطابق واتساب برقم الهاتف، وروابطه داخل اللوحة فقط
    const history = read('assets/js/company/company-customer-history.js');
    assert.doesNotMatch(history, /whatsapp/i, 'سجل العميل يذكر واتساب');
    assert.doesNotMatch(history, /\/admin\//, 'سجل العميل يربط لوحة الإدارة');
});

/* ── المنطق مشترك، الواجهة مستقلة ───────────────────────────────────────── */

test('أقسام الشركة تُبنى فوق الوحدات المشتركة، لا نسخة ثانية من المنطق', () => {
    const shared = {
        'assets/js/company/company-tickets.js': ['/tickets-service.js', 'ticket-view-model.js', 'fetchMemberTickets'],
        'assets/js/company/company-api.js': ['customer-data.js', 'fetchApiUsage'],
        'assets/js/company/company-reports.js': ['ticket-view-model.js', 'company-model.js'],
        'assets/js/company/company-activity.js': ['customer-data.js', 'activity-model.js'],
        'assets/js/company/company-support.js': ['/tickets-service.js', 'customer-data.js', 'service-status-model.js', 'help-data.js'],
        'assets/js/company/company-notifications.js': ['/notifications-service.js', 'notification-router.js'],
        'assets/js/company/company-account.js': ['/assets/js/account/account-settings.js', 'customer-data.js', 'activity-model.js'],
        // المرحلة ب: الوحدات الجديدة فوق company-data.js ونماذجها الخالصة
        // والمشترك الموجود — بلا نسخ لمنطق الإدارة أو التقارير
        'assets/js/company/company-continuity.js': ['company-data.js', 'company-continuity-model.js', 'fetchContinuityList'],
        'assets/js/company/company-customer-history.js': ['company-data.js', 'company-customer-history-model.js', 'byCustomer', 'transferRowInfo'],
        'assets/js/company/company-team-performance.js': ['company-data.js', 'company-team-performance-model.js', 'sortRows', 'formatHours'],
        // أقسام المحتوى فوق الوحدات المشتركة القائمة — بلا نسخ لمنطقها
        'assets/js/company/company-knowledge.js': ['help-data.js', 'fetchArticles', 'searchArticles', 'fetchArticle', 'fetchCategories'],
        'assets/js/company/company-blog.js': ['blog-data.js', 'blog-model.js', 'fetchFeed', 'fetchPost'],
        'assets/js/company/company-community.js': ['/api-config.js', 'increment_thread_views']
    };

    for (const [file, imports] of Object.entries(shared)) {
        const src = read(file);
        // نفصل كتلة الاستيراد عن جسم الملف: وجود الاسم في import وحده ليس
        // إعادة استخدام — الاستيراد الميت كان سيمرّ بلا ذلك.
        const lastImport = src.lastIndexOf("from '");
        const body = src.slice(src.indexOf('\n', lastImport) + 1);

        for (const dep of imports) {
            assert.ok(src.includes(dep), `${file} لا يستورد ${dep}`);
            if (/^[a-z][A-Za-z]*$/.test(dep)) {
                assert.ok(body.includes(dep), `${file} يستورد ${dep} ولا يستعمله`);
            }
        }
    }
});

test('قشرة البوابة واحدة تخدم اللوحتين — بلا ملف قائمة ثانٍ بنفس المنطق', () => {
    const shell = read('assets/js/customer-sidebar.js');
    assert.match(shell, /export function initCompanyShell/);
    assert.match(shell, /export function initCustomerSidebar/);

    // البيتان مختلفان صراحةً: هذا ما يمنع قائمة الشركة من إرسال المستخدم
    // إلى بوابة العميل
    assert.match(shell, /home:\s*'\/customer-dashboard\.html'/);
    assert.match(shell, /home:\s*'\/company-dashboard\/'/);

    // لا يوجد ملف قشرة ثانٍ يكرّر المنطق
    assert.equal(fs.existsSync(path.join(ROOT, 'assets/js/company/company-sidebar.js')), false,
        'ظهر ملف قشرة ثانٍ للشركة — المنطق يجب أن يبقى في قشرة واحدة');
});

/* ── قاعدة البيانات لم تتغيّر من أجل الواجهة ────────────────────────────── */

test('لا وحدة من وحدات لوحة الشركة تكتب في جداول القاعدة مباشرةً', () => {
    // الكتابة كلها عبر RPC (SECURITY DEFINER) أو Edge Function أو خدمة
    // مشتركة قائمة — فلا صلاحية جديدة ولا تعديل مخطط لمجرد تشغيل واجهة.
    // القراءة من كتالوج عام (subscription_plans) مسموحة: هي بيانات أسعار
    // معروضة للجميع، وليست بيانات مستأجر.
    const WRITE_OPS = /\.\s*(insert|update|upsert|delete)\s*\(/;
    const TENANT_TABLES = ['profiles', 'companies', 'tickets', 'notifications', 'whatsapp_subscriptions'];

    /**
     * استثناءات مُبرَّرة: كتابة مباشرة تكون سياسة RLS فيها **هي** التفويض
     * الدقيق، فلا حاجة لدالة وسيطة.
     *
     *   api_tokens.update ← السياسة على الإنتاج:
     *     USING/WITH CHECK (auth.uid() = user_id OR is_admin() OR is_owner_or_super_of(user_id))
     *   وهي بالضبط القاعدة المطلوبة: صاحب المفتاح أو مالك شركته.
     *
     * في المقابل tickets لا تُستثنى: حارسها (enforce_customer_ticket_update)
     * لا يقيّد مالك الشركة، فمنحه UPDATE كان سيفتح تغيير user_id — ولذلك
     * إجراءا الحالة هناك يمرّان بدالتَي القاعدة.
     */
    const RLS_AUTHORIZED_WRITES = new Set(['api_tokens.update']);

    for (const rel of COMPANY_SURFACE.filter(f => f.endsWith('.js'))) {
        const src = read(rel);

        for (const m of src.matchAll(/supabase\s*\.\s*from\s*\(\s*['"]([^'"]+)['"]\s*\)([\s\S]{0,160})/g)) {
            const [, table, tail] = m;
            assert.ok(!TENANT_TABLES.includes(table),
                `${rel} يصل إلى جدول مستأجر مباشرةً (${table}) — استخدم RPC`);

            const write = tail.match(WRITE_OPS);
            if (write) {
                assert.ok(RLS_AUTHORIZED_WRITES.has(`${table}.${write[1]}`),
                    `${rel} يكتب في ${table} مباشرةً بلا مبرّر — الكتابة عبر RPC أو Edge Function`);
            }
        }
    }
});

test('لا ترحيل جديد بلا قرار صريح', () => {
    const migrations = fs.readdirSync(path.join(ROOT, 'migrations')).filter(f => f.endsWith('.sql')).sort();
    // شَرَك مقصود: تغيير واجهة لا يجوز أن يزيد هذا الرقم. كل زيادة هنا
    // تحتاج قرارًا صريحًا من صاحب المنتج، وتُوثَّق سببها في هذه القائمة.
    //
    //   033 — فصل مساري التذاكر كشف تسرّبًا في سياسة الردود لا يُصلَح من الواجهة.
    //   034 — الردّ لم يعد يعيد فتح التذكرة؛ إعادة الفتح إجراء صريح.
    //   035 — إدخال company_admin و company_user رسميًا. لا يمكن أن يكون
    //         تغيير واجهة: الرتبة القديمة كانت تمنح سلطة طاقم منصة في 5 دوال
    //         و22 سياسة RLS، ودورة الاشتراك كانت تعيد كتابتها كل ساعة.
    //   036 — بوابة إصدار مفاتيح API. الدالة المنشورة تُنشئ مفتاحًا لأي حساب
    //         مسجّل بأي صلاحية، ومنها admin:full. سقف الصلاحيات لا يمكن أن
    //         يُفرَض من الواجهة، فمكانه القاعدة.
    //   037 — بوابة إنشاء الحسابات. الترحيل 035 قاعد super_user فانكسر مسار
    //         إضافة عضو الشركة، والنسخة المُحصَّنة الأولى أغفلت مسار طاقم
    //         المنصة فكانت ستكسر لوحة الإدارة. المساران يُقرَّران في القاعدة.
    //   038 — سلطة المنصة كبيانات (platform_authority) والسياق كمُرشِّح عليها.
    //         التدقيق أثبت أن معنى «حساب مرتفع السلطة» لم يكن مخزَّنًا في أي
    //         علاقة: ستة حسابات تحمل 'admin' ولا شيء يميّز الاثنين، و
    //         custom_roles جدول صلاحيات عام بصفر صفوف لم يُستعمل قط.
    //   039 — زرع المالك والحسابين المرتفعين بمعرّفات. يسبق 040 عمدًا حتى لا
    //         تمرّ لحظة يفقد فيها support@/info@ سلطتهما بنزع البريد.
    //   040 — نزع profiles.email من خمس دوال تفويض. العمود قابل للكتابة من
    //         العميل (027)، والمانع الوحيد كان تعارض مفتاح فريد — حظّ لا
    //         حاجز. لا يمكن أن يكون تغيير واجهة: 76 سياسة RLS تعتمد عليها.
    //   041 — احتواء معاينة عضو الشركة. المالك يظل مالكًا بحكم العلاقة داخل
    //         المعاينة، فيرى تذاكر أعضائه ورموزهم — تصعيد صلاحية لا تُصلحه
    //         الواجهة، ومقيسٌ بضابط سلبي في platform-owner-context.test.sql.
    //   042 — بوابة الحساب: هاتف إلزامي وفريد، وقائمة انتظار، وكود مرور
    //         بديل. مطلوب صراحةً من صاحب المنتج. ولا يمكن أن يكون تغيير
    //         واجهة بحال: المنع نفسه هو المطلوب، وأي فحص في المتصفح
    //         يتجاوزه نداء PostgREST مباشر. لذلك الفرض سياسات RESTRICTIVE
    //         تُدمج بـAND فوق السياسات القائمة على 17 جدول بيانات عميل —
    //         بلا تعديل سياسة واحدة قائمة، والتراجع حذفها وحدها.
    //         مقيسٌ في tests/sql/account-gate.test.sql.
    //
    //   043..048 — وصلت عبر طلبات دمج أخرى، وسببُ كلٍّ منها موثَّق في طلبه:
    //         043_api_token_mutation_guard · 043_blog ·
    //         044_site_errors_status_integrity · 045_whatsapp_send_billing_settings ·
    //         046_otp_verification_hardening · 047_forum_author_identity ·
    //         048_mcp_per_account_isolation.
    //         لا أنسب لها هنا تبريرًا لم أكتبه؛ الشرَك يحرس الرقم، والتبرير
    //         مكانه طلب الدمج الذي أدخل الترحيل.
    //   049 — تدقيق الملف الشخصي والأمان (معتمَد: «أضف Migration جديدة لكل
    //         مشكلة مؤكَّدة»). كلها لا تُصلَح من الواجهة: سرّ TOTP ورموز
    //         الاستعادة مقروءة لكل أدمن ولصاحب الشركة عبر SELECT (PS-02)،
    //         والكتابة على أعمدة أمان حساب آخر تمرّ من RLS (PS-07)، والشركة
    //         الموقوفة ترفع إيقافها بـPATCH (PS-09)، و profiles.email ينفصل عن
    //         بريد الدخول (PS-13)، والدخول بصيغة الهاتف المحلية يفشل (PS-14).
    //         مقيسٌ بضوابط سلبية في tests/sql/profile-security-hardening.test.sql.
    //   050 — النطاق العام mad3oom.com (مطلوب صراحةً من صاحب المنتج: «أي
    //         مكان بينادي mad3oom.online غيّره إلى mad3oom.com»). رابط التحقق
    //         من الفاتورة يُبنى داخل القاعدة من إعداد وقيم افتراضية على .online
    //         المنتهي، فلا يُصلَح من الواجهة.
    //   051 — زر «إرفاق فاتورة» (مطلوب صراحةً من صاحب المنتج: الاشتراك يذهب
    //         أولًا إلى acc، ثم يُرفق المالك أو الأدمن أو الموظف الفاتورة
    //         في ردود التذكرة بزر). الإرفاق كان داخل record_accounting_invoice
    //         تلقائيًا، وفصله وفحص صلاحية الزر (is_platform_staff) مكانهما
    //         القاعدة لا الواجهة.
    //   052 — سلطة مالك المنصة على SIE (مطلوب صراحةً: «يجب أن تُفرض على
    //         مستوى التفويض لا الواجهة»). is_sie_admin() كانت بريد support@
    //         مكتوبًا في جسم الدالة فلم يكن المالك مدير SIE في أي سياق،
    //         و platform_authority كانت تُقرأ صفًّا ذاتيًا فقسم «السلطة والمنح»
    //         لم يعرض إلا المالك. 051 طُبِّق على الإنتاج من خارج المستودع.
    //         مقيسٌ بضوابط سلبية في tests/sql/owner-sie-authority.test.sql.
    //   053 — الملكية ليست «أدمن بصلاحيات أكثر» (معتمَد: «إدارة الإداريين للمالك
    //         وحده، حماية المالك من الحظر والحذف والتخفيض، سجل امتيازات، وتحقق
    //         بخطوتين»). أدمن عادي كان يحظر المالك فيُقفله خارج المنصة، ومدير
    //         المنصة يخفّض زملاءه — لا يُصلَح أيٌّ منهما من الواجهة.
    //         مقيسٌ بضوابط سلبية في tests/sql/owner-authority.test.sql.
    //   054 — مرفقات الشات ووضع الرد (معتمَد صراحةً: «Additive nullable
    //         column» لـchat_messages.attachment). حدود الحجم والنوع على
    //         المستودع، ومسار المرفق يجب أن يكون في مجلد المرسل وموجودًا،
    //         و«الوضع التقليدي» لا يُختار ولا بنداء PostgREST مباشر — منعٌ لا
    //         يُفرَض من الواجهة. مقيسٌ في tests/sql/chat-attachments.test.sql.
    //   055 — صندوق الرسائل كـ helpdesk، المرحلة 1 (معتمَد: «موافق على
    //         التوصيات كلها، ابدأ المرحلة الأولى» على docs/INBOX_HELPDESK_PLAN_AR.md،
    //         ثم «approve applying 054_inbox_helpdesk_core.sql» — الرقم صار 055
    //         لأن 054 أعلاه طُبِّق على الإنتاج قبله).
    //         الإسناد والفرق والملاحظات الداخلية لا مكان لها في الجداول
    //         القائمة: chat_sessions يعدّلها صاحب الجلسة بكل أعمدتها، و
    //         chat_messages يقرؤها العميل ويستمع لها الويدجت — فأي حالة فريق
    //         هناك يغيّرها العميل أو تتسرّب له. وقراءة الشات كانت للمرتفعين
    //         وحدهم، فالإسناد لغيرهم يحتاج سياسة SELECT مضافة (D1=C).
    //         مقيسٌ بضوابط سلبية في tests/sql/inbox-helpdesk-core.test.sql.
    //   056 — الصندوق، المرحلة 2 (معتمَد: «ابدأ المرحلة التانية»): مرفقات الدعم
    //         والتفاعلات الداخلية وتعديل/حذف ردود الدعم. العميل لا يقرأ من
    //         المستودع إلا مجلده، فمرفق رد الدعم يحتاج سياسة قراءة مضافة؛
    //         والحذف لازم يمحو النص من صف يملك العميل SELECT عليه — لا يُفرَض
    //         من الواجهة. مقيسٌ في tests/sql/inbox-phase2.test.sql.
    //   057 — إصلاح بلاغ إنتاج (المالك في سياق الإدارة أخد 403 على كل رد؛
    //         معتمَد: «ضمّه مع المرحلة التالتة»). الإشراف على الصندوق كان مربوطًا
    //         بـ owner_only فقط؛ صار الأدمن المرتفع أو المالك في سياق owner/admin
    //         — قرار سلطة داخل RPCs الصندوق، لا يُفرَض من الواجهة. مقيسٌ بدوال
    //         السياق الحقيقية في tests/sql/inbox-owner-context.test.sql.
    //   058 — الصندوق، المرحلة 3: جدولة رد الدعم (معتمَد: «ضمّه مع المرحلة
    //         التالتة وابدأ فيها»، على §1.10 من الخطة). الرد المجدول لازم
    //         يتبعت في ميعاده والموظف مش فاتح الصفحة — مهمة pg_cron تنادي دالة
    //         غير متاحة للمستخدمين، ومسار الإرسال نفسه (_inbox_post_reply)
    //         مشترك مع الرد الفوري. مقيسٌ (بما فيه جلستين متوازيتين) في
    //         tests/sql/inbox-scheduled.test.sql.
    //   059 — ضمان التسليم للإنسان، Phase 2 (معتمَد: «Database changes are
    //         allowed in this phase» ثم «كمل Phase 2 بناءً على القرارات دي»).
    //         الحارس الوحيد كان فحص is_manual_mode في المتصفح: persist_bot_turn
    //         وتذكرة SIE وإدراجات المتصفح و service_role كانوا يكتبوا رد البوت
    //         بعد رد الدعم (8 رسايل في الإنتاج)، والعميل يرجّع البوت بتحديث
    //         مباشر. لا يُفرَض من الواجهة: الحارس محفّز يقفل صف الجلسة جوه
    //         معاملة الكتابة، والرجوع للبوت مسار خادم مسجَّل للموظف وحده.
    //         مقيسٌ (بما فيه سباق بجلسات متوازية حقيقية) في
    //         tests/sql/handoff-guarantee.test.sql.
    //   060 — تكملة 059 من مراجعة الـPR (نفس Phase 2 المعتمدة): «امسك» و«رجّع
    //         للبوت» كانوا بيفحصوا الإقفال من غير قفل، فـ inbox_close بين الفحص
    //         والتسليم كان يرجّع محادثة مقفولة للبوت. القفل قبل الفحص — قرار
    //         تزامن في الخادم، لا يُفرَض من الواجهة. مقيسٌ بجلستين متوازيتين
    //         حقيقيتين في tests/sql/handoff-guarantee.test.sql (⑦هـ).
    //   061 — Phase 3، الجزء 1 (معتمَد: «ابدأ Phase 3 مباشرة… نفّذ الإصلاحات
    //         المطلوبة مع اختبارات كاملة»): رسايل البوت الثابتة (الترحيب، SIE
    //         مش متاح، الأعطال، حد المعدل) كانت بتتكتب من المتصفح بعلم
    //         is_bot_reply. chat_post_notice بتكتبها من الخادم بنص ثابت، مرة
    //         واحدة لكل رسالة عميل، وترحيب واحد حتى من تبويبين (قفل الصف). إضافة
    //         بس — لا يُفرَض من الواجهة. مقيسٌ في tests/sql/chat-message-authority.test.sql.
    //   062 — Phase 3، الجزء 2: العميل كان يقدر يدرج رد دعم أو رد بوت مزيّف في
    //         جلسته، ينادي persist_bot_turn بأي نص، ويعدّل bot_state. سياسة
    //         الإدراج بقت رسايل العميل هو بس، الـ RPCين للخادم بس، وحارس على
    //         bot_state — قرار سلطة في قاعدة البيانات، مش في الواجهة. بيتطبّق بعد
    //         نشر sie-api والواجهة. مقيسٌ (بما فيه الثغرات قبله) في نفس الملف.
    //   063 — W1 من خطة Conversation Core (معتمَد: «ابدأ التنفيذ… W1 → P0 → B»):
    //         رسالة واتساب الواردة كانت بتتخزّن من غير wa_message_id ومن غير
    //         قيد، فإعادة إرسال ميتا بتخزّنها مرتين وتشغّل التدفق مرتين (مجموعتين
    //         في الإنتاج). قيد فريد جزئي + إدراج ذري ON CONFLICT DO NOTHING، والنسخ
    //         الموجودة بتتعلّم بـ duplicate_of_id من غير حذف — قرار تزامن في
    //         قاعدة البيانات، مش قراءة قبل الكتابة. مقيسٌ (بجلستين حقيقيتين
    //         والتراجع) في tests/sql/whatsapp-inbound-idempotency.test.sql.
    //   064 — B من خطة Conversation Core (معتمَد: «ابدأ التنفيذ… W1 → P0 → B»،
    //         والقرارات D1–D6 في تقرير التدقيق): حدود ذرية في قاعدة البيانات
    //         (conv_ingest_message / conv_commit_turn بـ state_version، الملكية
    //         جوه نفس القفل، seq، والأحداث في نفس المعاملة) — على chat_sessions /
    //         chat_messages الموجودين بأعمدة إضافية، من غير جدول محادثات موحّد،
    //         والأعلام مقفولة. قرار تزامن وسلطة في الخادم، مش في الواجهة. مقيسٌ
    //         (الإثباتات السبعة بجلسات حقيقية، المسارات القديمة، والتراجع) في
    //         tests/sql/conversation-core.test.sql.
    //   063 و064 — محجوزان لفرعَي keen-rubin-ogkj72 (063 مطبَّق في الإنتاج
    //         باسم whatsapp_inbound_idempotency)، فلا يُعاد استخدام رقمهما.
    //   065 — خطط الدعم بالجنيه (معتمَد: «القيود علي الخطة المجانيه تتنفذ
    //         بالفعل»): حد 20 تذكرة شهريًا للمجانية و300 للمتقدمة وبلا حد
    //         للفائقة، يفرضه محفّز قبل الإدراج على tickets بقفل لكل حساب، مش
    //         الواجهة. ومعاه بوابة النطاق الفرعي ورصيد my_ticket_wallet للمحفظة.
    //         مقيسٌ في tests/sql/ticket-quota.test.sql.
    //   066 — قائمة الانتظار تلتقط كل تسجيل (معتمَد: «عايز قايمة الانتظار تكون
    //         شغالة… شوف حل للعملا الجديدة اللي مسجلة ومش مضافة»): تسجيل Google
    //         كان يتخطى نموذج الانتظار فلا يظهر للأدمن. محفّز على profiles يضيفه
    //         للقائمة، وإدراج الحسابات الناقصة — في القاعدة لأن OAuth لا يمر
    //         بالواجهة. مقيسٌ في tests/sql/waitlist-capture.test.sql.
    //   067 — بوابة Conversation Core (معتمَد: «اعتمد Production» — 064 و067
    //         على الإنتاج والأعلام مقفولة، اتطبّقوا 2026-10-08): تقفل فجوات 064
    //         قبل أي تشغيل — الحصة جوه savepoint، ترتيب الأقفال، المرفقات، ملكية
    //         الإنسان، الكاتب الواحد، بوابة الحساب، مساحة turn:، حد محاولات
    //         الإرسال، وأعلام تدريجية. قرار تزامن وسلطة في الخادم. مقيسٌ على نسخة
    //         بشكل الإنتاج في tests/sql/conversation-core-gate.test.sql.
    //   068 — «فرد أم شركة؟» عند الاشتراك (معتمَد: «لو اختار شركة وملى البيانات
    //         وبعتها يتبعت الطلب ولما يتوافق عليه من الإدارة يتغير الحساب لحساب
    //         شركة»، ثم «طبق التعديل علي قاعدة بيانات الانتاج» — اتطبّق 2026-10-09
    //         من SQL Editor، docs/COMPANY_ACCOUNT_REQUESTS_PROD_INSTALL_2026-10-09_AR.md).
    //         الشركة كانت تُنشأ ذاتيًا من الجلسة (upsert_my_company +
    //         سياسة إدراج مباشر)، والمسار نفسه معطوب في الإنتاج: حارس الرتب يرفض
    //         ترقية العميل لنفسه، ويرفض كمان اشتقاقها من جلسة أدمن. جدول طلبات
    //         بلا سياسات كتابة، موافقة/رفض للإدارة بس، واستثناء ضيّق في الحارس
    //         (محفّز + علاقة مطابقة) — قرار سلطة في القاعدة، مش في الواجهة. مقيسٌ
    //         على نسخة بشكل الإنتاج (بما فيه الخلل قبله والتراجع) في
    //         tests/sql/company-account-requests.test.sql.
    //   069 — تذاكر الفوترة (معتمَد: «أخلي التذاكر اللي العميل بيفتحها بنفسه
    //         بتصنيف «اشتراك» تتحسب من الـ 20، والإعفاء يفضل بس لطلبات الاشتراك
    //         والتجديد والترقية اللي النظام بيعملها» ← «اعمل كدا»). الإعفاء كان
    //         بالتصنيف، والتصنيف متاح في نموذج التذكرة العادي (#1120 على
    //         الإنتاج ما اتحسبتش). التذكرة والطلب بقوا معاملة واحدة على الخادم
    //         بعلم معاملة لا يضعه غيرها، والعدّ بالارتباط الفعلي بطلب — قرار في
    //         القاعدة، مش في الواجهة. مقيسٌ على نسخة بشكل الإنتاج (بما فيه
    //         المسار القديم والتراجع) في tests/sql/billing-ticket-quota.test.sql.
    //   070 — بلاغ إنتاج (صاحب المنصة: «لما دخلت من حساب المالك علي لوحة الادارة
    //         التذاكر بتاعت العملا مظهرتش»). 040 جعل سلطة المالك سياقية، لكن
    //         سياسات tickets/ticket_replies ومحفّزا تعديل التذكرة كانت بالرتبة
    //         الحرفية 'admin' — فالمالك في سياق admin (is_admin()=true) لا يرى
    //         تذكرة عميل (33 مخفية على الإنتاج). الشرط الحرفي صار is_admin()،
    //         والاحتواء في السياقات الأخرى كما هو. مقيسٌ على نسخة بشكل الإنتاج في
    //         tests/sql/owner-admin-context-tickets.test.sql. اتطبّق 2026-10-09
    //         («طبق 070 على الانتاج»).
    //   069 و070 اتطبّقوا على الإنتاج 2026-10-09
    //         (docs/BILLING_TICKETS_AND_OWNER_CONTEXT_PROD_INSTALL_2026-10-09_AR.md).
    //   071 — بلاغ إنتاج تابع لـ 070 (صاحب المنصة: «المفترض في تذاكر الاشتراك
    //         يكون في زر تاكيد الاشتراك او رفض … ملقيتش الزر موجود … من حساب
    //         مالك المنصه»، #1121). سياستا الإدارة على whatsapp_subscriptions و
    //         whatsapp_wallet_topup_requests كانتا بالرتبة الحرفية 'admin'، فلوحة
    //         التذاكر ماتقراش صف الطلب وماترسمش الأزرار. صارتا is_admin()،
    //         و admin_recompute_user_access (024، غير موجودة على الإنتاج) اتعرّفت
    //         بنصها. مقيسٌ على نسخة بشكل الإنتاج في
    //         tests/sql/owner-admin-context-billing-requests.test.sql. اتطبّق 2026-10-09
    //         («الاتنين»، docs/OWNER_BILLING_REQUESTS_AND_ACCOUNTING_SYNC_PROD_INSTALL_2026-10-09_AR.md).
    //   072 — طلب صاحب المنصة: «محتاج ارفاقها ك pdf ضروري وتكون فاتوره كامله زي
    //         اللي بتكون موجوده في نظام المحاسبه». زر 051 كان بيرفق رابط صفحة
    //         التحقق (text/html) بس. ticket_invoice_document بتدّي الطاقم بيانات
    //         الفاتورة الكاملة، المتصفح بيرسمها بتصميم acc ويرفعها PDF في مجلد
    //         التذكرة، و attach_accounting_invoice_pdf بتتحقق من الملف في التخزين
    //         (المسار، النوع، الرافع) قبل ما تربطه — وبترقّي مرفق 051 لنفس الـ PDF.
    //         مقيسٌ على نسخة بشكل الإنتاج في tests/sql/invoice-pdf-attachment.test.sql،
    //         والرسم في tests/invoice-pdf.render.test.mjs. اتطبّق 2026-10-09 («طبّق 072»).
    //   073 — Relay المرحلة B (معتمَد صراحةً من صاحب المنصة 2026-10-09: «authorized
    //         you to execute Phase B only»). جداول ودوال جديدة فقط، Relay مطفأ
    //         (enabled=false). قاعدة C3 (المقتطف يحتاج وصولًا حاليًا للمحادثة) والحجب
    //         بعد 365 يومًا من الإغلاق لا يمكن فرضهما من الواجهة. مقيسٌ على نسخة بشكل
    //         الإنتاج في tests/sql/relay-core.test.sql. اتطبّق 2026-10-09 واتفعّل.
    //   074 — Relay المرحلة C (صاحب المنصة 2026-10-09 14:21 UTC: الإسناد عند الإنشاء
    //         «Only supervisors and staff explicitly authorized»، و14:24 «Restrict
    //         owners» لإعادة الإسناد). جدول منح relay_assigners وعمود تصنيف، وإعادة
    //         تعريف خمس دوال من 073. القيد على الخادم لا الواجهة. مقيسٌ على نسخة
    //         بشكل الإنتاج في tests/sql/relay-phase-c.test.sql. اتطبّق 2026-10-09 15:20 UTC.
    //   075 — ترتيب «مساحة العمل» لكل موظف (مواصفة مساحة العمل القابلة للإرساء من
    //         صاحب المنصة: «If Supabase persistence is appropriate, propose a minimal
    //         schema and migration using the repository's existing conventions»). جدول
    //         واحد بلا أي صلاحية مباشرة، ودالتان SECURITY DEFINER لا تلمسان إلا صف
    //         المنادي. تفضيل واجهة لا تفويض: الواجهة تعمل بدونه (حفظ محلي) وتعامل ما
    //         يرجع منه كمُدخل غير موثوق. مقيسٌ على نسخة بشكل الإنتاج في
    //         tests/sql/workspace-layouts.test.sql. غير مطبَّق على الإنتاج.
    //   076 — Relay المحذوفات (صاحب المنصة 2026-10-09 15:39 UTC: «محذوفات + مسح
    //         للمالك»). إزالة مصدر من سجل تنقله للمحذوفات مع استرجاع لمن يرى السجل،
    //         والمسح النهائي ومنح/سحب صلاحية الإسناد لمالك المنصة فقط
    //         (is_platform_owner). أعمدة على relay_sources وأربع دوال جديدة. مقيسٌ على
    //         نسخة بشكل الإنتاج في tests/sql/relay-trash-owner.test.sql. اتطبّق 2026-10-09
    //         (السجل 20261009193924).
    //   077 — نقل المساحة الداخلية relay → continuity (طلب صاحب المنصة 2026-10-12: «Rename
    //         the internal database namespace from relay to continuity … through a new
    //         forward-only Supabase migration»). إعادة تسمية فقط بلا فقد بيانات أو صلاحيات،
    //         وأغلفة relay_* الـ19 للتوافق. مقيسٌ على نسخة بشكل الإنتاج في
    //         tests/sql/continuity-namespace.test.sql. غير مطبَّق على الإنتاج.
    //   078 — سياسات الاستمرارية ومفاتيح الإيقاف (قرارات صاحب المنصة 2026-10-12: D1–D4
    //         «Implement these as configurable policies, not hardcoded business rules»).
    //         جدولان بلا أي صلاحية مباشرة، كل القدرات مطفأة ولا تُفعَّل قبل تثبيت كودها،
    //         والتغيير للمالك فقط. مقيسٌ على نسخة بشكل الإنتاج في
    //         tests/sql/continuity-policies.test.sql. غير مطبَّق على الإنتاج.
    //   079 — تاريخ الإغلاق وإعادة الفتح المنضبطة (طلب صاحب المنصة 2026-10-12: «Closed-record
    //         reopening and lifecycle tests»). جدول continuity_closures للإلحاق فقط، وإعادة
    //         الفتح لا تمحو نص الإغلاق ولا تعيد استخدام موعد منتهٍ. مقيسٌ على نسخة بشكل
    //         الإنتاج في tests/sql/continuity-reopen.test.sql. غير مطبَّق على الإنتاج.
    //   080 — مرفقات الاستمرارية (طلب صاحب المنصة 2026-10-12: «Images: 3 MiB, Videos: 16 MiB,
    //         Audio: 8 MiB … server-side size/MIME/signature validation; private storage; signed
    //         URLs»). مستودع خاص بلا سياسة كتابة، والقدرة مطفأة حتى قرار منفصل. مقيسٌ على نسخة
    //         بشكل الإنتاج في tests/sql/continuity-attachments.test.sql. غير مطبَّق على الإنتاج.
    //   081 — تسليم السجل بقبول المستلم (قرار H1 بضوابطه، 2026-10-12). الملكية تتغير فقط
    //         بالقبول، والطلب المعلّق لا يمنح وصولًا؛ القدرة مطفأة حتى قرار منفصل. مقيسٌ على
    //         نسخة بشكل الإنتاج في tests/sql/continuity-handovers.test.sql. غير مطبَّق على الإنتاج.
    //   085 — خصوصية أعضاء الشركة (صاحب المنصة 2026-10-12: «fix the existing
    //         company_members() privacy exposure»). القائمة الكاملة لمدير الشركة وحده؛
    //         عميل الشركة يرى نفسه ومديره بالاسم فقط. إعادة تعريف دالة واحدة، بلا جداول.
    //         كُتب باسم 080 ونُقل إلى 085: 077–081 لسلسلة continuity (#116–#119، #121، #124) و082–084
    //         محجوزة لها في الخطة، و085+ لعمل الشركات (الاقتراح §16)، و086 لفريق الشركة. كلها غير
    //         مطبَّقة ولا تعتمد على 085. مقيسٌ على نسخة بشكل الإنتاج في
    //         tests/sql/company-members-privacy.test.sql. غير مطبَّق على الإنتاج.
    //   086 — فريق الشركة (صاحب المنصة 2026-10-12: «Approve D0–D3 as recommended, start
    //         increment 1»؛ docs/relay/CONTINUITY_MULTITENANT_ARCHITECTURE_REPORT.md §5.2).
    //         عضوية موظف صريحة (supervisor/agent) منفصلة عن عملاء الشركة؛ المالك مدير
    //         بالملكية. جدولان بلا أي صلاحية مباشرة وأربع دوال لا تأخذ معرّف شركة. لا يمنح
    //         وصولًا لأي شيء بعد. مقيسٌ على نسخة بشكل الإنتاج في
    //         tests/sql/company-staff.test.sql. غير مطبَّق على الإنتاج. كُتب باسم 077 ثم 081 ونُقل
    //         إلى 086: 077–081 لسلسلة continuity (#116–#124) و082–084 محجوزة لها، و085 لخصوصية الأعضاء (#120).
    //   087 — صلاحية التعديل منفصلة عن القراءة (صاحب المنصة 2026-10-12، «Complete Mad3oom
    //         Continuity»: «لا تسمح بالتعديل لمجرد أن المستخدم يستطيع رؤية السجل»). بوابة سطر
    //         واحد في تسع دوال على نص الإنتاج بالضبط؛ القراءة والإسناد والانتقال كما هي. مقيسٌ
    //         على نسخة بشكل الإنتاج في tests/sql/continuity-edit-permissions.test.sql. الترقيم:
    //         الإنتاج طبّق 077–081 ثم 085 و086، فالجديد يأتي بعد 086 لا في 082–084 (تبقى غير مستعملة).
    //   088 — مركز التكاملات (طلب صاحب المنصة 2026-10-12: «Mad3oom Integrations Hub —
    //         WordPress + WooCommerce + Salla + Daftra … Database migrations where necessary»).
    //         لا جدول قائم يعرف «ربط شركة بحساب خارجي»: external_integrations لكل حساب ولمزوّدي
    //         الذكاء الاصطناعي، و integration_* في الإنتاج لواجهة واتساب. 11 جدولًا ihub_* بلا أي
    //         صلاحية مباشرة، وكل المزوّدين مقفلون، ولا باقة تشمل integrations_hub. البادئة ihub_
    //         لا integration_ حتى لا تلمس أنماط المنح دوال integration_* المنشورة. مقيسٌ على نسخة
    //         بشكل الإنتاج في tests/sql/integrations-hub.test.sql. غير مطبَّق على الإنتاج. كُتب باسم 087
    //         ونُقل إلى 088 بعد دمج 087_continuity_edit_permissions في main (لا اعتماد بينهما).
    //   089 — جدولة الحذف الفعلي لملفات المرفقات الممسوحة (شرط قبل تشغيل المرفقات): سر داخلي
    //         يُولَّد في القاعدة (internal_service_secrets) ونداء pg_cron كل ساعة لدالة
    //         continuity-attachment-cleanup. مقيسٌ في tests/sql/continuity-attachment-cleanup-schedule.test.sql.
    //         كُتب باسم 088 ونُقل إلى 089 بعد دمج 088_integrations_hub في main (لا اعتماد بينهما).
    //   090 — جدولة عامل مركز التكاملات (طلب صاحب المنصة 2026-10-13: «جهّز Background Worker
    //         وجدولته وفق المعمارية الموجودة»): نفس نمط 089 — سر يُولَّد في القاعدة
    //         (internal_service_secrets 'ihub_worker') ونداء pg_cron كل 5 دقائق لـ integrations-worker.
    //         مقيسٌ في tests/sql/ihub-worker-schedule.test.sql (ومنه: لا تكرار في حجز الأحداث).
    //   091 — التسليم المحدود (082a، #125): مراجعة عرض فقط لرسائل ومرفقات مختارة صراحة، تبدأ مدتها
    //         عند القبول (افتراضي 4 ساعات، أقصى 7 أيام، المستمر مطفأ)، والمرفقات عبر
    //         continuity-shared-attachment (≤ 60 ثانية). يرقّع 6 دوال على نص الإنتاج بالضبط.
    //         مقيسٌ في tests/sql/continuity-scoped-handover.test.sql.
    //   092 — استثناء امتياز لشركة بعينها (طلب صاحب المنصة 2026-10-13: «موافق على جدول الاستثناءات
    //         لشركتي» لتجربة مركز التكاملات «دون تعديل الخطط العامة»). company_has_feature() = شرط
    //         الباقة حرفيًا أو استثناء ساري؛ الجدول مغلق على كل الأدوار ومقيَّد بـ integrations_hub.
    //         مقيسٌ في tests/sql/company-feature-overrides.test.sql (والتراجع يعيد التعريف حرفيًا).
    //         كُتب باسم 091 ونُقل إلى 092 بعد دمج 091_continuity_scoped_handover (لا اعتماد بينهما).
    //   093 — إجراءات المشاركة التعاونية (082b، #125): ملاحظات بخيط لكل منحة، اقتراحات يطبّقها المالك
    //         عبر continuity_update، تعديل الحقول المسموحة، وإضافة رسائل ومرفقات تظهر للمنحة فقط.
    //         مفتاح delegation_allow_collab مطفأ افتراضيًا. مقيسٌ في tests/sql/continuity-collab-actions.test.sql.
    //   094 — المجدول والتذكيرات والتصعيد (D1–D4، R3/R4/R7): مهام وصندوق تسليم بلا نص، إشعارات داخل
    //         المنصة بقوالب ثابتة، تصعيد للمشرفين ينتظر ساعات العمل بتوقيت القاهرة، احتفاظ 180 يومًا.
    //         المفتاحان مطفآن افتراضيًا. مقيسٌ في tests/sql/continuity-reminders.test.sql.
    //   095 — حدود الحسابات (أمر التنفيذ 2026-10-14، القرار D8 والسؤال 11): لوحة الشركة لفريقها فقط،
    //         عميل الشركة لبوابة /portal/، وأسرار الحساب (رموز API وسجلاتها، التكاملات الشخصية،
    //         IP والجهاز، النقاط) لأصحابها. مقيسٌ في tests/sql/account-boundaries.test.sql
    //         (والتراجع يعيد النصوص حرفيًا بنهايات CRLF كما في الإنتاج).
    //   096 — العضويات المتعددة (السؤال 4): company_memberships مصدرًا مرجعيًا و super_user_id مرآة
    //         الأساسية، ودعوات بقبول صاحب الحساب، وسياق عميل يتحقق منه الخادم. مفتاح
    //         multi_company_memberships_enabled مطفأ افتراضيًا (السلوك حرفيًا كما قبل 096).
    //         مقيسٌ في tests/sql/company-memberships.test.sql.
    //   097 — نطاق التذاكر والعزل (D9، السؤال 8 و16 و17): tickets.scope/company_id مختومان عند الإنشاء،
    //         سياسات تقييدية خلف company_isolation_enforced (مطفأ)، بوابات القنوات الجانبية، وطلبات
    //         وصول مؤقت بموافقة المالك وحده مع تسجيل كل قراءة (data_access_grants_enabled مطفأ).
    //         إصلاح دائم: مرفقات الملاحظات الداخلية لم تعد ظاهرة لصاحب التذكرة.
    //         مقيسٌ في tests/sql/ticket-isolation.test.sql.
    //   098 — صلاحيات الفريق وسجل الاستهلاك (السؤال 9 و10 و11): كتالوج ثابت بإعداد للدور وللحساب،
    //         وصول الفريق لتذاكر الشركة خلف company_permissions_enabled (مطفأ)، الحالة والإسناد
    //         عبر دالتين، وسجل استهلاك إلحاقي بقواعد مُرقَّمة في وضع الظل يطابق الحساب الحالي.
    //         مقيسٌ في tests/sql/company-permissions-ledger.test.sql.
    //   099 — الهيكل الإداري (السؤال 1–3): وحدات متداخلة، أعضاء من طاقم المنصة مفصولون عن الشركات،
    //         إسناد الشركات بتاريخ، تفويض بقدرات من كتالوج ثابت لا يفتح بيانات الشركات، إيقاف بنطاق
    //         (delegation_enabled وcompany_suspension_enforced مطفآن)، ومراجعة الإداريين بعد تسليم العمل.
    //         مقيسٌ في tests/sql/admin-hierarchy.test.sql.
    //   100 — مستندات الشركات (السؤال 12–15): إصدارات بمسار يولّده الخادم في مستودع خاص بلا سياسة،
    //         عزل pending_scan حتى نتيجة فحص موقَّعة (لا عامل فحص منشور)، تنزيل 60 ثانية مسجَّل، مراجعة
    //         بالمالك أو المراجع المسند، احتفاظ وحجز قانوني بتجربة جافة فقط. company_documents_enabled مطفأ.
    //         مقيسٌ في tests/sql/company-documents.test.sql.
    //   101 — النقل والنسخ والوصول التاريخي (السؤال 5–7): نقل الشركة الأساسية بموافقة المديرين وتأكيد
    //         العميل (ونقل استثنائي للمالك بسبب)، نسخ تذاكر يختارها العميل بمحتواه وحده دون حصة أو فوترة
    //         مزدوجة، ووصول تاريخي بموافقة العميل ثم المالك. customer_transfers_enabled وticket_carry_enabled
    //         وhistorical_access_enabled مطفأة. مقيسٌ في tests/sql/customer-transfers-carry.test.sql.
    //   102 — محادثات الشركة وصندوقها (المرحلتان C وD): جداول خاصة بالشركة من البداية بلا منح مباشرة
    //         ولا سياسة لطاقم المنصة ولا Realtime، العميل يراسل شركته الحالية، والفريق بصلاحيات 098
    //         (conversations.*). company_inbox_enabled مطفأ. مقيسٌ في tests/sql/company-conversations.test.sql.
    //   103 — إصلاحات أمامية لـ 099 (مطبَّق في الإنتاج، ملفه لا يُعدَّل): حذف الحساب أو الشركة لا يتعطل
    //         بسجل الهيكل، فقد الأهلية يسحب التفويض نهائيًا، المفوَّض يحتاج aal2 ويوقف ولا يعيد التفعيل،
    //         القرار المطبَّق نهائي، والتفويض المنتهي غير نشط. مقيسٌ في tests/sql/admin-hierarchy-followups.test.sql.
    //   104 — إصلاحات أمامية لـ 100: المستندات تبقى بعد حذف الشركة (القرار A)، فحص سياسات التخزين، تنزيل
    //         المالك بتحقق خطوتين، المراجع للإصدار الحالي، البصمة من الخادم، إعادة الفحص حتى 3، nonce للنتيجة،
    //         حدود الرفع. company_documents_enabled مطفأ. مقيسٌ في tests/sql/company-documents-followups.test.sql.
    //   105 — هيكل الحسابات: «عميل مباشر» علاقة صريحة، مدير الحساب مسؤولية بلا صلاحية، دليل عملاء على الخادم
    //         لمن يقرأ الحسابات اليوم، وطلبات الحسابات بقرار المالك وحده (لا موافقة بلا تنفيذ؛ النقل الكامل
    //         غير متاح بعد). account_request_execution_enabled مطفأ. مقيسٌ في tests/sql/account-hierarchy-customers.test.sql.
    //   106 — تنفيذ طلبات الحسابات فعليًا: الإضافة والنقل (نفس الهوية، العلاقة المباشرة ومدير الحساب يُنهيان، التاريخ
    //         خاص بالعزل، اشتراك شخصي نشط يمنع التنفيذ)، والفشل يُسجَّل والطلب قابل للاستئناف. مشروط بالمفاتيح
    //         المطفأة نفسها. مقيسٌ في tests/sql/account-request-execution.test.sql.
    //   107 — جاهزية العزل: ticket_in_my_scope و can_access_ticket (بامتياز المالك) تحترمان tenant_isolation حين
    //         يُفعَّل العزل، فلا إغلاق ولا إعادة فتح ولا كاشف وجود لتذكرة شخصية عبر super_user_id. بلا العزل لا تغيير.
    //         مقيسٌ في tests/sql/isolation-readiness.test.sql.
    //   108 — إصلاحات جاهزية المرحلة 1: منحة الوصول لا تُقرأ بعد خفض دور المستفيد أو إيقاف حق نوعه،
    //         evaluate_customer_badges بنداء مباشر لنفس المستخدم أو طاقم المنصة، ولوحة الشركة الموقوفة لا تعرض
    //         امتيازات مرفوضة. مقيسٌ في tests/sql/phase1-readiness.test.sql.
    //   109 — قراءة الزائر لوضع التسجيل: سياسة إدارة advanced_settings لـ authenticated وحده (كانت تُفشل قراءة
    //         الزائر بـ has_elevated_authority فيظهر له التسجيل المفتوح)، ودالة عامة ضيقة get_public_registration_settings.
    //         مقيسٌ في tests/sql/registration-mode-public-read.test.sql.
    //   110 — أعمدة الاعتماد في api_tokens لا يكتبها أي JWT، والأدمن منه (F7): كان الأدمن يكتب secret_hash أو
    //         bearer_token_hash أو user_id لمفتاح غيره ثم يصادق بهويته. مقيسٌ في tests/sql/api-token-credentials-immutable.test.sql.
    //   111 — فواتير المحاسبة وطلبات الاشتراك لا تعبر إلى تذكرة شركة (I1، I2): دوال فواتير الطاقم تعامل تذكرة
    //         الشركة مع العزل «بلا فاتورة»، وطلب الشراء والترقية يقبل تذكرة المنادي لمدعوم فقط.
    //         مقيسٌ في tests/sql/billing-ticket-isolation.test.sql و tests/sql/tenant-isolation-matrix.test.sql.
    //   112 — بريد دعوة عميل الشركة: «إرسال دعوة» كان يحفظ صفًا بلا بريد. حالة البريد على الدعوة، ورمز قبول
    //         تُخزَّن تجزئته وحدها، ودوال تحضير البريد ونتيجته لمفتاح الخدمة وحده (منع التكرار والحدود)، وربط
    //         الدعوة بصاحب البريد المؤكَّد عبر الرابط. مقيسٌ في tests/sql/company-invitation-email.test.sql
    //         و tests/http/company-invite-http.test.mjs.
    //   113 — إدارة أعضاء الشركة بطلب صاحب المنتج (2026-10-26): ملف العضو لدى الشركة، تفاصيله، تعديل حساب أنشأته
    //         الشركة (الاسم والجوال والبريد عبر مفتاح الخدمة في دالة Edge)، رابط إعادة كلمة المرور، الإيقاف المؤقت
    //         وإعادة التفعيل، وطلب نقل العضو بقرار مالك المنصة. مقيسٌ في tests/sql/company-member-management.test.sql
    //         و tests/http/company-member-admin-http.test.mjs.
    //   114 — قوالب بريد التذاكر بطلب صاحب المنتج (2026-10-27): الدالة تقرأ التذكرة من القاعدة بمعرّفها، فيحتاج
    //         المحفّزان مفتاحين فقط في الحمولة: previous_status (إعادة فتح/حل/إغلاق) وreply_id (قراءة الرد والتحقق
    //         أنه غير داخلي). لا تغيير في شروط الإطلاق ولا المستلم. مقيسٌ في tests/sql/ticket-email-payload.test.sql
    //         و tests/ticket-email.test.mjs.
    //   115 — تكامل Pi Network (مدموج في main، 2026-10-27): ثلاثة جداول جديدة (pi_settings و pi_plan_prices و
    //         pi_payments) بسياسات is_platform_owner()، ولا تعديل على جدول قائم. مفتاح Pi API سرّ Edge لا عمود.
    //   116 — تسوية دفعات Pi المؤكَّدة على الخادم (مدموج في main، 2026-10-27): تذكرة + تفعيل + فاتورة بنفس مسار
    //         submit_subscription_request وتأكيد الأدمن، فلا تُخصم دفعة بلا اشتراك إن لم يعد العميل للصفحة.
    //   117 — صلاحيات مالك المنصة داخل لوحة الإدارة بطلب صاحب المنتج (2026-10-27): 46 سياسة وأربع دوال كانت تفحص
    //         profiles.role = 'admin' (أو admin/support أو بريد support@) حرفيًا فتردّ المالك في سياق الإدارة رغم
    //         is_admin(). أُعيدت إلى is_admin()/is_platform_staff() (نفس النطاق + فرع المالك المشروط بسياقه، قاعدة
    //         040 ①)، والمحفظة المركزية إلى can_manage_central_wallet(). لا يمكن أن يكون تغيير واجهة: الرفض في RLS.
    //         مقيسٌ في tests/sql/owner-admin-parity.test.sql (بصمة الإنتاج قبل وبعد التراجع).
    //   118 — حسابات المتاجر الإلكترونية بطلب صاحب المنتج (2026-10-28): companies.account_kind يُنسخ من طلب الحساب
    //         المعتمد (068 بلا تعديل)، وجمهور الباقة، وباقة store غير مفعّلة وبلا سعر (قيد يمنع تفعيلها بلا سعر)،
    //         ومحفّز يقصر باقة المتاجر على مالك متجر. مقيسٌ في tests/sql/ecommerce-store-accounts.test.sql.
    //   119 — Shopify في مركز التكاملات (2026-10-28): مزوّد مقفل، مزامنة طلبات 30 يومًا، امتثال، طلبات متابعة المتجر
    //         (سجل لا عملية في Shopify)، وتشخيص وصفي للمالك. مقيسٌ في tests/sql/shopify-store-integration.test.sql.
    //   120 — إدارة متجر Shopify بطلب صاحب المنتج (2026-10-28): امتياز shopify_management لا تمنحه أي باقة، سبع صلاحيات
    //         للمتجر مطفأة افتراضيًا، كتالوج عمليات على الخادم، تأكيد لمرة واحدة مربوط ببصمة المدخلات، سجل عمليات،
    //         وحدود. إضافي فقط، لا يمس دوال 088/119، ولا عمليات مالية. مقيسٌ في tests/sql/shopify-store-management.test.sql.
    //   121 — مركز سلطة المالك وأمانه بطلب صاحب المنتج (2026-11-03): مدة جلسة التحرير من سياسة يحددها المالك
    //         (تُفرض في owner_step_up/step_up_fresh)، سجل أمان append-only بسلسلة SHA-256، مراقبة الدخول من
    //         auth.sessions (IP مشترك)، الجلسات والأجهزة، حجز تغيير كلمة مرور/بريد المالك بموافقة، مصفوفة صلاحيات
    //         للأدوار عبر سياسات RESTRICTIVE فقط، وسجل تغييرات بتراجع. مقيسٌ في tests/sql/owner-security-center.test.sql.
    //   122 — إصلاح 121 من مراجعة PR 165: رقم صف سجل الأمان يُؤخذ تحت قفل السلسلة، فإضافتان متزامنتان لا تفرّعانها.
    //         دالة المحفّز وحدها، بلا تغيير في الجدول أو البصمة. مقيسٌ في tests/sql/owner-security-center.test.sql ⑩ (dblink).
    //   123 — حفظ إصلاح معدل تسليم واتساب كترحيل بطلب صاحب المنتج (2026-11-23): الدالة get_whatsapp_dashboard_stats
    //         كانت مُصلَحة حيًا فقط (delivery_status بدل status) وبلا أثر في المستودع، فأي إعادة بناء من الترحيلات
    //         تعيد الخطأ القديم. الترحيل يسجّل التعريف الحي حرفيًا؛ بلا كتابة حية. مقيسٌ في
    //         tests/sql/whatsapp-delivery-fix.test.sql.
    //   124 — تقييمات المحادثة بطلب صاحب المنتج (2026-11-23): النجوم كانت بصرية فقط بلا حفظ. الجدول chat_ratings
    //         (تقييم واحد لكل جلسة، نجوم 1..5) وسياساته مطابقة لـ chat_messages: مالك الجلسة أو صلاحية مرتفعة.
    //         مقيسٌ في tests/sql/chat-ratings.test.sql و tests/chat-ratings.test.mjs.
    //   125 — أسعار واتساب المصدَّرة بطلب صاحب المنتج (2026-11-23)، وأُعيدت
    //         صياغته في اليوم نفسه بطلبه أيضًا: الأسعار بالدولار من بطاقة
    //         Meta لمصر (سارية 1 أكتوبر 2026) بلا مصاريف مدعوم وبلا سعر
    //         صرف مثبَّت؛ الجنيه يُحسب وقت المحاسبة من سعر الصرف الحي
    //         (دالة fx-rate، الترحيل 126). المفتاحان القديمتان بالجنيه
    //         تُتركان في القاعدة بلا قراءة. مقيسٌ في
    //         tests/whatsapp-pricing-sourced-rates.test.mjs.
    //   126 — ذاكرة أسعار الصرف لدالة fx-rate، بطلب صاحب المنتج أيضًا
    //         (2026-11-23): جدول fx_rates يحفظ كل سعر يُجلب (المصدر +
    //         الشراء/البيع + تاريخ النشرة)، فالدالة تردّ آخر سعر عند تعذّر
    //         البنك المركزي وFrankfurter، ولا تفشل إلا بلا أي سعر مخزَّن.
    //         RLS بلا سياسات للعموم (ذاكرة خادم بمفتاح الخدمة فقط).
    //         مقيسٌ في tests/sql/fx-rates-cache.test.sql و
    //         tests/fx-rate-function-static.test.mjs.
    //   127 — إصلاح ثغرة عزل في company_of()، بطلب صاحب المنتج ضمن خطة
    //         2026-11-24 («نفذ الخطة: شجرة هرمية + تجهيز لوحة الشركة»):
    //         الدالة SECURITY DEFINER كانت تعيد شركة أي UUID يُمرَّر لها،
    //         فأي مستخدم موثَّق يستكشف شركة غيره. صارت عن غير المتصل NULL
    //         بصمت ما لم يكن مالك المنصة أو إداريًا أو service_role؛
    //         الاستدعاء عن النفس وبلا مُعامل كما كان، ومسار التذاكر (097)
    //         لا يناديها أصلًا فلا مسار قائم ينكسر. مقيسٌ في
    //         tests/sql/company-of-auth-check.test.sql.
    //   128 — شجرة الحسابات للمالك، بطلب صاحب المنتج ضمن الخطة نفسها:
    //         دالة owner_account_tree() قراءة فقط تعيد الشجرة كاملة في نداء
    //         واحد (وحدات ≤6 وشركاتها وأعضاؤها، فرع العملاء المباشرين،
    //         شركات بلا وحدة) مع العدّادات والاشتراك والرصيد ومدير الحساب؛
    //         الحارس owner_only؛ بلا جداول جديدة وبلا كتابة. مقيسٌ في
    //         tests/sql/owner-account-tree.test.sql و
    //         tests/owner-accounts-tree.test.mjs.
    //   129 — نقل الحساب وتفاصيله الكاملة وتعديل بياناته، بقرار صريح ضمن
    //         خطة شجرة الحسابات (2026-11-24): owner_account_transfer()
    //         يعيد استخدام _transfer_execute() وcustomer_transfers (101)
    //         لنقل العضوية الأساسية بين شركتين، وowner_account_details()
    //         قراءة فقط للتفاصيل الكاملة، وowner_update_account_profile()
    //         للاسم والجوال فقط (البريد والرتبة خارج التوقيع عمدًا)؛ ونقل
    //         الشركة بين الوحدتين يعيد استخدام owner_assign_company_unit()
    //         القائم (099) بلا دالة جديدة. الحارس owner_only /
    //         owner_critical_ok؛ بلا جداول جديدة وبلا تغيير مفاتيح. مقيسٌ في
    //         tests/sql/owner-account-transfer-details.test.sql و
    //         tests/owner-accounts-tree.test.mjs.
    //   130 — إغلاق ثغرة UUID في owns_a_company() وbelongs_to_a_company()
    //         (035)، بقرار صريح من صاحب المنتج (2026-11-24) كمتابعة منفصلة
    //         نصّ عليها 127: الدالتان SECURITY DEFINER كانتا تعيدان علاقة
    //         أي UUID يُمرَّر لهما، فأي مستخدم موثَّق يستكشف هل حساب ما يملك
    //         شركة أو ينتمي لواحدة. نسخ حارس 127 حرفيًا كان هيكسر خمسة
    //         مستدعين خادميين يمرّرون معرّف مستخدم آخر عن قصد، فأُضيفت
    //         دالتان داخليتان _owns_a_company و_belongs_to_a_company بالمنطق
    //         الأصلي للمستدعين الخمسة (محفّزا مزامنة الأدوار، و
    //         guard_profile_role_change، وcompany_invite_customer، و
    //         _hierarchy_eligible)، والدالتان العامتان بنفس حارس 127
    //         (النفس أو مالك المنصة أو إداري أو service_role، وإلا false
    //         بصمت)؛ ومستدعو النفس بلا تغيير. مقيسٌ في
    //         tests/sql/uuid-guard-owns-belongs.test.sql.
    //   131 — مواقع تسجيل الدخول الدقيقة لحساب المالك وحده، بطلب صاحب
    //         المنتج (2026-11-24): جدول login_locations يسجّل موقع المتصفح
    //         الذي تلتقطه صفحة الدخول بعد نجاح الدخول (بإذن المتصفح)،
    //         والجسر يضمّه لتقرير تسجيل الدخول في شات Muse؛ وإن غاب يرجع
    //         التقرير لموقع الـ IP. الالتقاط لحساب mahmoud@mad3oom.com
    //         وحده (login-location.js)، والجدول إلحاقي بلا UPDATE/DELETE،
    //         وRLS صف صاحبه. الرقم 130 محجوز لحارس owns/belongs (المدخل
    //         أعلاه، دُمج بقرار صريح). مقيسٌ في tests/sql/login-locations.test.sql و
    //         tests/login-location.test.mjs.
    //   132 — المسار السريع لردود Muse داخل المنصة، بقرار صريح من صاحب
    //         المنتج (2026-11-24): الرد كان يصل بعد ~165 ثانية لأن الجسر
    //         كرون كل دقيقة + وكيل يُشغَّل من الصفر لكل رسالة، والـ runs
    //         نفسها تتكدّس (133-300 ثانية). لا يمكن أن يكون تغيير واجهة:
    //         الرد الفوري يحتاج trigger على INSERT في ai_session_messages
    //         ينادي Edge Function عبر pg_net (نمط 089/090)، وحجزًا ذريًا
    //         لمنع الرد المكرر (muse_reply_claims — لا قفل تطبيقي في
    //         المتصفح يمنع سباق الجسر والمسار السريع)، وإضافة الجدول
    //         إلى publication ‏supabase_realtime‏ حتى يصل الرد للصفحة
    //         لحظة إدخاله. السر في internal_service_secrets (089) ولا
    //         يظهر في أي كود؛ والجدولان agent_activity_log و
    //         muse_account_activations موجودان حيًا بلا تعريف ترحيل،
    //         فهذا الترحيل يوثّقهما فقط (IF NOT EXISTS). مقيسٌ في
    //         tests/sql/muse-fast-reply.test.sql و
    //         tests/muse-fast-reply.test.mjs.
    //   133 — أولويات صفحة المتاجر للمالك، بطلب صاحب المنتج (2026-11-24، ثلاث
    //         مهام متتابعة): سعر باقة المتاجر (500/5000 معتمَد، يُدخل من
    //         الواجهة بعد الدمج) وإجراءات المزامنة وإعادة الأحداث للمالك
    //         وإدارة اشتراك متجر كاستثناء (منح/انتهاء/إيقاف/استئناف/دورة)
    //         والاقتراحات الستة (تنبيهات داخل الصفحة، طلبات معلّقة، حد
    //         التذاكر والمزايا، فلاتر وتصدير، سجل عمليات، مبدّل المزوّد).
    //         كلها دوال مالك owner_only/owner_critical_ok بلا منح لغير
    //         المالك وبلا تطبيق حي. مقيسٌ في tests/sql/owner-stores-133.test.sql و
    //         tests/owner-pages.render.test.mjs.
    //   134 — إصلاحات لوحة الإدارة، بطلب صاحب المنتج (2026-11-25 «صلح كل
    //         دول»، والرقم 134 مخصَّص في التكليف): جدول suggestions جديد،
    //         ودوال المحفظة المركزية واختبار تيليجرام ودوال سير العمل
    //         (بلا تعريف ترحيل قبلها)، وتثبيت 125 جدولًا منجرفًا
    //         بـ IF NOT EXISTS (بلا قيود/سياسات إضافية إلا ما تعتمد
    //         عليه الدوال الجديدة)، وبلا تطبيق حي. مقيسٌ في
    //         tests/sql/admin-fix-134.test.sql و tests/admin-fix-134.test.mjs.
    //   135 — إصلاحات لوحة المتاجر بعد 133، بقرار صريح من صاحب المنتج
    //         (2026-11-25 «صلح كل دول»): إلغاء تفعيل باقة المتاجر من
    //         الواجهة بتأكيد وسبب (التفعيل كان أحادي الاتجاه)، وإصلاح
    //         تمديد الإيقاف المزدوج (التاريخ اليدوي أثناء الإيقاف نهائي)،
    //         وتحذير وتأكيد قبل تعطيل shopify_integration أو إلغاء كل
    //         المزايا، وتشخيص مستقل الأقسام (نموذج السعر من إعداد الباقة
    //         لا من التشخيص)، وإغلاق ثغرة حد الدقيقتين للمزامنة (المهمة
    //         القائمة تُعاد بلا مكرر — في 133 والتوأم 119). بلا تحديث
    //         بيانات وبلا تفعيل حي. مقيسٌ في tests/sql/owner-stores-135.test.sql و
    //         tests/store-plan-135.test.mjs و tests/owner-pages.render.test.mjs.
    //   136 — التجديد والترقية والتخفيض والإلغاء ذاتيًا من لوحة الشركة،
    //         بقرار صريح من صاحب المنتج (2026-11-25، تكليف «التجديد داخل
    //         لوحة الشركة» ضمن بناء باقة SaaS، والترحيل 136 مخصَّص في
    //         التكليف): إلغاء اشتراك فعّال في نهاية مدته (علَم
    //         cancel_at_period_end، الخدمة تبقى حتى الانتهاء، تدقيق في
    //         السجل) والتراجع عنه، وعرض تخفيض وطلب تخفيض (بلا مبلغ الآن،
    //         يسري من نهاية الدورة)، وحارس يمنع أكثر من طلب معلّق على
    //         المصدر نفسه في كل الاتجاهات، وحمولة اللوحة ترجع العلَم.
    //         التجديد والترقية عبر مسار طلب الاشتراك القائم (069) بلا
    //         بوابة دفع جديدة ولا سعر جديد. مقيسٌ في
    //         tests/sql/company-subscription-self-service.test.sql و
    //         tests/company-subscription-model.test.mjs و
    //         tests/company-dashboard.render.test.mjs و
    //         tests/company-billing-readonly.test.mjs.
    //   137 — التجربة المجانية 3 أيام للباقات المدفوعة، بتكليف صريح من
    //         صاحب المنتج (2026-11-25، مجموعة «تجربة مجانية 3 أيام»،
    //         والرقم 137 مخصَّص في التكليف): طلب تجربة من مالك الشركة،
    //         ثم موافقة/رفض المالك أولًا، وتبدأ الـ 3 أيام فقط لحظة
    //         الموافقة باشتراك تجربة على الحساب الحي نفسه (بلا بيئة
    //         تجريبية، وبلا بطاقة وبلا دفع وبلا تجديد تلقائي)، وتنتهي
    //         تلقائيًا بانتهاء المدة بلا تحويل لاشتراك مدفوع، وتجربة
    //         واحدة لكل شركة وكل باقة. بلا تحديث بيانات وبلا تطبيق حي.
    //         مقيسٌ في tests/sql/saas-trial-137.test.sql و
    //         tests/saas-trial-137.test.mjs و tests/owner-pages.render.test.mjs.
    //   138 — مدخل مستقل لطلب إنشاء حساب شركة من خارج مسار الشراء
    //         (2026-11-25، مجموعة «طلب إنشاء شركة مستقل»): أعمدة
    //         applicant_type/request_source/website_url وحقول مستند
    //         الإثبات + proof_token على company_account_requests، وقيود
    //         CHECK للإثبات المشروط (شركة⇒مستند، متجر/منصة⇒رابط،
    //         أخرى⇒لا شيء) في الواجهة وفي الخادم معًا، وجدول مرحلي
    //         لرفع الإثبات، ودوال begin/commit/submit مستقلة وتنزيل
    //         الإثبات للإدارة فقط؛ الطلب يبقى بلا تفعيل حتى موافقة
    //         المالك عبر admin_review_company_account_request الموجود.
    //         بلا تطبيق حي. مقيسٌ في
    //         tests/sql/company-account-request-standalone.test.sql و
    //         tests/company-request-standalone.test.mjs.
    //   139 — تنبيهات مخزون Shopify، بقرار صريح من صاحب المنتج (2026-11-25
    //         «إدارة Shopify من لوحة مدعوم»): حد أدنى لكل متجر ولكل متغير،
    //         وتقييم من المخزون الحي عبر ihub-api، وتنبيه مفتوح واحد لكل
    //         حد مع إشعار واحد لمالك الشركة عند أول عبور وحلّ عند التعافي
    //         (حد المتجر يُبلَّغ عند عرض مخزون متغير يسري عليه، إذ لا مسح
    //         كامل للمنتجات). لا عمليات Shopify جديدة: الطلبات المهملة
    //         والشحن بلا عملية في كتالوج 120 فتُعرض حالتهما بصراحة في
    //         الواجهة، والخصومات مكتملة أصلًا في 120. بلا تطبيق حي وبلا
    //         تفعيل باقة. مقيسٌ في tests/sql/shopify-inventory-alerts-139.test.sql و
    //         tests/shopify-inventory-alerts.test.mjs.
    //   140 — تصدير بيانات الشركة وحذف حسابها ذاتيًا، بتكليف صريح من صاحب
    //         المنتج ضمن حزمة SaaS (2026-11-25، والرقم 140 مخصَّص في
    //         التكليف): company_export_data() تجمع الملف الشخصي والأعضاء
    //         والتذاكر والاشتراكات وسجل النشاط في JSON واحد لمدير الشركة
    //         وحده مع صف تدقيق في company_data_exports، والفواتير قسم
    //         صريح available=false — لا مصدر موثوق لها على مستوى الشركة
    //         (company-invoices-model.js) فلا يُخترع سجل؛ و
    //         company_request_account_deletion() طلب حذف بلا تنفيذ فوري
    //         (سبب إلزامي 20 حرفًا، طلب معلّق واحد لكل شركة) مع سياسة
    //         موثقة بما يُحذف/يُجهَّل وما يُحتفظ به للاحتفاظ القانوني.
    //         بلا تطبيق حي وبلا تفعيل باقة. مقيسٌ في
    //         tests/sql/company-data-export-140.test.sql و
    //         tests/company-data-export-model.test.mjs.
    //   141 — «المطوّرون والأسعار» (ساندبوكس API ووثائق المطوّرين داخل
    //         لوحة الشركة وواتساب مشمول في الفائقة)، بالرقم المخصَّص في
    //         التكليف (2026-11-25): جداول ودوال Webhooks الصادرة للشركة
    //         (إنشاء/تعديل/حذف/تدوير سرّ/سجل تسليم حقيقي)، وعمود
    //         api_tokens.environment (live/test) مع مفاتيح اختبار ببادئة
    //         مميزة تُرفَض على نقاط النهاية الحية بـ 403، ومزايا واتساب
    //         الأربع في الفائقة بنفس السعر المعلن «حتى إشعار آخر» مع
    //         بقاء خطتي واتساب المستقلتين مخفيتين من البيع. بلا تطبيق حي
    //         وبلا تغيير أسعار. مقيسٌ في
    //         tests/sql/saas-developers-pricing.test.sql و
    //         tests/saas-developers-pricing.test.mjs و
    //         tests/api-token-sandbox-static.test.mjs.
    //   142 — ميزتان بتكليف صريح من صاحب المنتج (2026-11-25، ملفان
    //         بالرقم نفسه) + تبويب «الطلبات» المجمّع (ملف ثالث بالرقم
    //         نفسه): (أ) إلغاء أي اشتراك مدفوع (المتقدمة والفائقة
    //         والواتساب والشاملة) مع طلب تعويض — جدول refund_requests +
    //         8 دوال، التعويض تناسبي = المدفوع × المتبقي / الإجمالي
    //         بالجنيه أو كامل لاشتراك جديد في أول 7 أيام باستهلاك تذاكر
    //         ≤ 10% من الحد الشهري، بلا إلغاء فوري وبلا صرف مال (الطلب
    //         للمراجعة والقرار)، ومهلتا رد ودفع بأيام العمل، ورسوم تحويل
    //         فعلية وحدها تُخصم، والتراجع عن الإلغاء يغلق الطلب المفتوح
    //         ويمدّد السنوي 14 يومًا هدية مرة واحدة لكل مدة، وتذكرة تعويض
    //         على الآلية القائمة وإشعارا مالك؛ (ب) إشعار مالك المنصة عند
    //         إرسال طلب تجربة 3 أيام — request_saas_trial أُعيد تعريفها
    //         حرفيًا كنسخة 137 + نداء إشعار واحد في notifications، بلا
    //         قناة جديدة. لا يُفرَض أيٌّ منهما من الواجهة: التعويض معادلة
    //         وقيد في القاعدة، والإشعار إدراج ذري في المعاملة نفسها.
    //         بلا تطبيق حي وبلا تفعيل باقة. مقيسٌ في
    //         tests/sql/cancel-refund-142.test.sql و
    //         tests/cancel-refund-142.test.mjs و
    //         tests/sql/saas-trial-notify-142.test.sql و
    //         tests/saas-trial-notify-142.test.mjs؛ (ج) مجمّع الطلبات
    //         للمالك — دالة قراءة واحدة owner_list_requests تجمع الأنواع
    //         الخمسة (حساب شركة، تجربة، تعويض اشتراك مدفوع، حذف حساب،
    //         اقتراحات) بـ UNION على جداولها القائمة وبلا جدول جديد،
    //         وكل صف برابط عميق لصفحته الأصلية والتعويض مرة واحدة.
    //         بلا تطبيق حي.
    //         مقيسٌ في tests/sql/owner-requests-aggregator-142.test.sql و
    //         tests/owner-requests-aggregator-142.test.mjs.
    //   143 — وحدة الموارد البشرية، المرحلة 2 (الأساسيات + الموظفين)،
    //         بقرار صريح من صاحب المنتج (2026-11-25 ~23:54 EET): نظام
    //         مستقل جديد بجداول hr_* عامة (emp_ops يبقى داخليًا ولا
    //         يُمدَّد للشركات)؛ مفتاح إزالة التكرار employee_number فريد
    //         داخل كل شركة؛ التفعيل بثلاثة مستويات معًا (إتاحة المنصة +
    //         اشتراك الخطة + استثناء لكل شركة)؛ والرواتب والحضور والمهام
    //         تُفعَّل كلٌّ بمفتاح مستقل؛ وتوثيق انحراف القاعدة (خط الأساس)
    //         قبل أي تعديل جديد. بلا تطبيق حي وبلا نشر. مقيسٌ في
    //         tests/sql/hr-module-143.test.sql و tests/hr-model.test.mjs.
    //   144 — تثبيت ربط الحظر ببوابة الحساب (توثيق لا إصلاح سلوكي حي)،
    //         بالرقم المخصَّص في التكليف (2026-11-26): الدالة الحية
    //         account_is_active() تستدعي is_banned() فعلًا منذ 2026-09-18
    //         عبر ترحيل مسجَّل بلا ملف (h04_wire_is_banned_into_account_gate،
    //         الإصدار 20260918134408)، وملف 042 ما زال على النسخة القديمة
    //         بلا فحص حظر؛ فهذا الترحيل ينقل نص h04 حرفيًا إلى ملف مرقَّم
    //         حتى لا يُفقد الربط عند إعادة تطبيق 042 أو بناء بيئة جديدة
    //         من الملفات وحدها. السلوك الحي لا يتغير إطلاقًا بتطبيقه، ولا
    //         يُعدَّل ملف 042، وإعفاء المالك محفوظ (الحظر فوق الإعفاء كما
    //         في الحي وكما في 058/067). بلا تطبيق حي. مقيسٌ في
    //         tests/sql/account-gate-ban-144.test.sql.
    //   145 — تضييق supervises() لنفس الشركة فقط (الخيار (ج))، بقرار صريح
    //         من محمود 2026-11-26 ~13:02 EET بعد تحقق حي (قراءة فقط) أثبت
    //         أن الفرع ما زال حرفيًا في tickets_select_policy و
    //         profiles_select_policy و ticket_in_my_scope بلا أي قيد شركة،
    //         وأن العلم هو الحاجز الوحيد على التذاكر و profiles بلا عزل
    //         إطلاقًا — والتسريب غير قابل للتنفيذ اليوم (شركة واحدة،
    //         0 تذكرة scope='company'، 0 عضوية متعددة) فالإصلاح وقائي قبل
    //         أي شركة ثانية. حذف الفرع لوحده كان سيكسر رؤية مالك الوجهة
    //         لتذاكر العميل القديمة بعد النقل وإعادة فتحها/إغلاقها، فالتضييق
    //         عبر العضوية الأساسية يحفظها. بلا تطبيق حي. مقيسٌ في
    //         tests/sql/supervises-same-company-145.test.sql.
    //   146 — الأقسام الخمسة داخل لوحة الشركة (workspace, inbox, continuity،
    //         سجل العميل، أداء الفريق)، بالرقم المخصَّص في التكليف
    //         (2026-11-26): التبويبات الخمسة تُبنى داخل لوحة الشركة لا في
    //         لوحة الإدارة (قاعدة 2026-11-26: لا زر/رابط داخل أي لوحة ينتقل
    //         إلى لوحة مختلفة)، وهذا الترحيل جزؤها الخاص بقاعدة البيانات:
    //         استمرارية الشركة على جداول الاستمرارية نفسها بمساحة company
    //         (بلا handover/مشاركات/سياسات/تطهير)، وسجل العميل، وأداء
    //         الفريق — والشركة تُشتق من auth.uid() وحدها بلا معامل company_id،
    //         وبلا اعتماد على فرع supervises() المسرِّب. الصندوق نفسه بلا
    //         تغيير خادم: دوال 102 قائمة وترد null والمفتاح
    //         company_inbox_enabled مطفأ، فتفعيله قرار مالك منفصل. بلا
    //         تطبيق حي. مقيسٌ في tests/sql/company-five-sections.test.sql.
    //         (142 و143 و145 مدموجة.)
    //   147 — دوال المالك لعرض لوحة المالك بلا تحويل إلى لوحة الإدارة
    //         (2026-11-26): سبع دوال مالك جديدة بالأسماء التي تناديها
    //         مجموعات الواجهة (حالة الخدمات وتغييرها، نظرة متجر شركة،
    //         قائمة MCP بلا أسرار، تغيير الرتبة user↔admin، الحظر، النقاط)
    //         + داخلية لاستحقاق شركة هدف؛ بلا أي تغيير سياسات (فحص
    //         «تحقق أولًا» أثبت أن RLS الأربع جداول وحاوية tickets كلها
    //         is_admin()/is_platform_staff() أصلًا). 146 محجوز لفرع
    //         company-five-sections المتوازي. مقيسٌ في
    //         tests/sql/owner-no-redirect-147.test.sql.
    //   148 — تخزين توكن Northflank لكل وكيل على حدة (2026-11-27،
    //         بقرار صريح من صاحب المنتج): عمودا northflank_token_encrypted
    //         وnorthflank_token_last4 على ai_agents، مشفَّران بمفتاح
    //         AI_AGENTS_ENC_KEY مثل api_key تمامًا، والتوكن المشفَّر لا
    //         يظهر في أي رد؛ بهما يقرأ إجراء metrics مقاييس Northflank
    //         (CPU/RAM/uptime) لكل خدمة. مقيسٌ في
    //         tests/sql/agent-northflank-148.test.sql.
    //   149 — تقرير المتجر بلا مصطلحات إنجليزية (2026-11-26، بطلب المالك
    //         من لقطة صفحة التقارير): `store_report()` (من 119) كان يرجع
    //         مفتاح `definitions` بأربع جمل إنجليزية تظهر حرفيًا تحت بطاقات
    //         التقارير، والواجهة كانت تعرضها كـ hint مع حاشية تقنية
    //         «محسوبة في القاعدة». الترحيل يحذف المفتاح من الرد؛ والواجهة
    //         تحذف الـ hints والحاشية، بلا تغيير في الأرقام أو النوافذ أو
    //         الصلاحيات. بلا تطبيق حي. مقيسٌ في tests/store-model.test.mjs
    //         و tests/ecommerce-store.render.test.mjs (اختبار 149) و
    //         tests/sql/shopify-store-integration.test.sql (بلا definitions).
    //   150 — محجوز لفرع owner-store-management-toggle (غير مدموج):
    //         ترحيل إدارة اختبار المتجر (owner_store_test_status مع
    //         shopify_management مفتاحًا رابعًا) أُعيد ترقيمه من 148 إلى
    //         150، فلا يُعاد استخدام الرقم.
    //   151 — حالة اختبار إدارة المتجر في صفحة المالك (2026-11-28،
    //         بطلب المالك): owner_store_test_status() (من 133) تضم
    //         'shopify_management' في قائمة امتيازات متجر الاختبار —
    //         أربعة بدل ثلاثة — فتظهر حالته في صفحة المالك «المتاجر
    //         وشوبيفاي» بلا نداء إضافي؛ بلا تغيير سياسات ولا منح.
    //         مقيسٌ في tests/sql/owner-store-test-management-status.test.sql.
    //   152 — إصلاح اسم العضو في قائمة #users (2026-11-28): نافذة
    //         التفاصيل كانت تقرأ company_member_profiles.display_name
    //         بينما company_members() (096) كانت تقرأ profiles.full_name
    //         فقط، فبدا الاسم قديمًا رغم نجاح الحفظ. الترحيل يعيد تعريف
    //         company_members(): الاسم = coalesce(display_name, full_name,
    //         username, email) مع LEFT JOIN على (company_id + user_id)
    //         فلا يتسرب اسم عرض عبر الشركات؛ النطاق والخصوصية (085/096)
    //         بلا تغيير. مقيسٌ في
    //         tests/sql/company-members-display-name.test.sql. مُطبَّق حيًا.
    //   152 — تحليلات منتجات Shopify (2026-11-28، بطلب المالك لتطوير قسم
    //         شوبيفاي في لوحة الشركة): عملية القراءة الجديدة
    //         `product.analytics` تحتاج صفًا في كتالوج عمليات
    //         `_ihub_shopify_op_catalog()` حتى يراها
    //         `ihub_shopify_manage_status` ويقبلها، فالترحيل يعيد تعريف
    //         الكتالوج بالصف الثاني والستين (صلاحية store.catalog، قراءة،
    //         نطاقا read_products وread_orders). أُعيد ترقيمه من 150 إلى
    //         152 لأن 150 محجوز على main لفرع owner-store-management-toggle.
    //         بلا تطبيق حي. مقيسٌ في tests/shopify-management.test.mjs
    //         (مزامنة الكتالوج 62) و tests/store-manage-model.test.mjs و
    //         tests/store-manage.render.test.mjs و
    //         tests/sql/shopify-store-management.test.sql (§⑫).
    //   153 — إصلاح تفعيل الموارد البشرية (2026-11-28): hr_settings_update
    //         تأخذ p_employee_number_next (معامل خامس مُلحَق؛ التوقيع
    //         القديم ذو الأربعة معاملات يُحذف أولًا لأن CREATE OR REPLACE
    //         لا يستبدل توقيعًا مختلفًا بل يخلق حملًا ثانيًا)، والواجهة
    //         ترسل p_employee_number_prefix/p_employee_number_next وتقرأ
    //         s.employee_number_next؛ والواجهة تنادي hr_employees_list
    //         بـ p_include_archived لا p_include_terminated. مقيسٌ في
    //         tests/sql/hr-settings-update-153.test.sql. مُطبَّق حيًا.
    //   154 — الإجازات، القسم 1 من المرحلة 2 للموارد البشرية (2026-11-28،
    //         بأمر صريح من صاحب المنتج): جداول hr_leave_types
    //         وhr_leave_balances وhr_leave_requests + عشر دوال منشورة؛
    //         الخصم من الرصيد عند الاعتماد فقط (لا عند الطلب)، وإعادة
    //         الاعتماد مرفوضة (pending فقط)، والرفض يتطلب سببًا ≥10 أحرف،
    //         والأنواع الافتراضية سنوية 21 يومًا ومرضية 15 يومًا وبدون أجر
    //         بلا رصيد تُزرع كسولًا. مقيسٌ في
    //         tests/sql/hr-leave-154.test.sql. بلا تطبيق حي.
    //   155 — الحضور والانصراف، القسم 2 من المرحلة 2 للموارد البشرية
    //         (2026-11-28، بأمر صريح من صاحب المنتج): جداول hr_shifts
    //         وhr_shift_assignments وhr_attendance + إحدى عشرة دالة
    //         منشورة؛ تسجيل دخول/خروج بتوقيت السيرفر، وسماح 15 دقيقة،
    //         والغياب مُستنتَج لا مخزَّن. بلا اختبارات بأمر المالك.
    //         بلا تطبيق حي.
    //   156 — ربط الموظفين بالتذاكر، القسم 3 من المرحلة 2 للموارد البشرية
    //         (2026-11-28، بأمر صريح من صاحب المنتج): أربع دوال قراءة
    //         فقط؛ الجسر hr_employees.user_id ← tickets.assigned_to،
    //         بلا جدول ربط وبلا مفتاح جديد. بلا اختبارات بأمر المالك.
    //         بلا تطبيق حي.
    //   157 — التقارير، القسم 4 من المرحلة 2 للموارد البشرية (2026-11-28،
    //         بأمر صريح من صاحب المنتج): أربع دوال تجميعية تعيد استخدام
    //         154/155/156؛ القسم المطفأ يرد available=false لا فشلًا.
    //         بلا اختبارات بأمر المالك. بلا تطبيق حي.
    //   158 — قاعدة منع تكرار ربط الحساب (2026-11-28، بأمر صريح من صاحب
    //         المنتج): فهرس فريد جزئي على (company_id, user_id) حيث
    //         user_id غير فارغ — حساب واحد = سجل موظف واحد داخل الشركة؛
    //         وإعادة ربط الموظف نفسه بنفس الحساب نجاح صامت. بلا اختبارات
    //         بأمر المالك. بلا تطبيق حي.
    //   159 — زر ربط الموظف بحساب + تسجيل الحساب في فريق الشركة
    //         (2026-11-28، بأمر صريح من صاحب المنتج): الربط يسجّل الحساب
    //         في company_staff بدور agent فيظهر في شجرة الحسابات كموظف
    //         شركة ويصبح مؤهلًا لإسناد التذاكر؛ وفك الربط لا يلغي صف
    //         الفريق. بلا اختبارات بأمر المالك. بلا تطبيق حي.
    //   160 — فرع 'banned' في my_account_gate() (2026-11-28، البند 6 من
    //         دفعة محمود): المحظور كان يرى 'needs_phone' المضللة رغم أن
    //         البوابة الحقيقية (144) تمنعه؛ الفرع أولًا في CASE الحالة
    //         مع banned_until/ban_reason للعرض، بلا مساس بـ 144 ولا 029
    //         ولا الإعفاء ولا أي سياسة. ومعه Edge Function `ban-user`
    //         (حظر/رفع عبر Auth Admin API: ban_duration) بدل التحديث
    //         المباشر من لوحة الأدمن الذي لم يكن يلغي جلسة ولا يضبط
    //         banned_until في Auth. مقيسٌ في
    //         tests/sql/account-gate-ban-160.test.sql و
    //         tests/ban-user-function.test.mjs و
    //         tests/account-gate-banned.test.mjs.
    //   161 — عقدة «تواصل → تذكرة» في الرد الآلي لواتساب (2026-11-28،
    //         طلب محمود والقرارات الخمسة في §4.6 كلها محسومة: إعفاء
    //         الحصة، وبعد التذكرة __ENDED__، والمرحلتان معًا، وفئة
    //         «دعم واتساب»، والتفعيل على التدفق الحي مباشرة): جدول رابط
    //         whatsapp_ticket_links بـ flow_run_id فريد (منع تكرار على
    //         مستوى القاعدة)، وعمودا source/source_ref على tickets،
    //         وmessages.ticket_id، وفرع إعفاء في enforce_ticket_quota
    //         بمفتاح source='whatsapp_flow'، وRPC واحدة
    //         wa_create_ticket_from_flow (SECURITY DEFINER، بمفتاح
    //         الخدمة فقط) تنشئ التذكرة + أول رد + صف الربط في معاملة
    //         واحدة وتعيد ticket_number. لا يمكن أن يكون تغيير واجهة:
    //         الحصة يفرضها محفّز قبل الإدراج، ومنع التكرار يحتاج قيدًا
    //         فريدًا ومعاملة ذرية على الخادم، والكتابة من الويبهوك
    //         بمفتاح الخدمة لا من المتصفح. مقيسٌ في
    //         tests/sql/whatsapp-ticket-161.test.sql. بلا تطبيق حي
    //         (بناء فقط — لا دمج ولا دفع ولا نشر Edge Function).
    //   162 — باقة المتاجر تنضم للباقة الفائقة (2026-11-28، البند 2 من
    //         دفعة المالك: «باقة المتاجر تنضم للباقة الفائقة، ولا تكون باقة
    //         منفصلة»): مزايا المتجر الثلاثة (integrations_hub و
    //         shopify_integration وstore_support) تُمنح مع الفائقة عبر
    //         plan_features، والدوال المتقاعدة (السعر والمنح والحصة) ترفض
    //         برسالة الدمج، وطلب تجربة store وحساب متجر بباقة store
    //         مرفوضان، وتحويل دورة اشتراك قائم يسقط إلى سعري اللقطة.
    //         اشتراكات المتاجر القائمة تُدار كما هي. مقيسٌ في
    //         tests/store-into-super-162.test.mjs و
    //         tests/sql/store-into-super-162.test.sql.
    //   163 — أزرار عقد القوالب + عقدة بروكسي عقار في الـ flow
    //         (2026-11-29، بقرار صريح من صاحب المنتج — دمج فرع
    //         wa-aqar-flow): عمود `buttons jsonb` على
    //         `integration_templates` + حارس يرفض `payment_url` في
    //         `variable_map` عند الحفظ (الرابط يعيش في
    //         `template_contract.payment_url_template` فقط)؛ والدوال
    //         الثلاث (upsert/for_client/resolve) تُدوَّن حرفيًا من
    //         اللقطة الحيّة مع إضافة `buttons` وحدها (انحراف موثّق)؛
    //         وصف `wf_node_types` جديد `action.aqar_proxy_call`
    //         (فئة action، نشط) ينادي aqar-admin-proxy بجلسة
    //         المنادي، وحقلا `fallback_template` /
    //         `fallback_template_language` في config_schema لعقدة
    //         `action.send_whatsapp` (قالب البديل عند إغلاق نافذة
    //         الـ 24 ساعة). لا يمكن أن يكون تغيير واجهة: العمود
    //         والحارس والعقدة في القاعدة. مقيسٌ في
    //         tests/aqar-flow.test.mjs. التطبيق الحيّ بكلمة محمود
    //         بعد هذا التسجيل، ويُسجَّل في schema_migrations.
    //         ملاحظة: 163 لا يغيّر آخر ملف مرتّب (يسبق ملفات
    //         2026… أبجديًا) فالـ assert أدناه يبقى كما هو.
    //   20261129040000 — وصول أعضاء مشروع الواتساب لجدول messages
    //         (2026-11-29، بقرار صريح من صاحب المنتج): دالة SECURITY
    //         DEFINER هي is_whatsapp_project_member_for_owner + سياستا
    //         SELECT وUPDATE (read_at) على messages للأعضاء. سياسة EXISTS
    //         مباشرة على integrations خاطئة بصمت (RLS عليها للمالك فقط)
    //         فكان لا بد من الدالة. مُتحقَّق على Postgres 16 مؤقت.
    //         مُطبَّق حيًا 2026-11-29.
    //   20261129050000 — استقبال ميديا واتساب (2026-11-29، بأمر صريح من
    //         صاحب المنتج): توسيع wa_insert_inbound_message (063) بـ 4
    //         بارامترات ميديا اختيارية (file_url/file_name/mime_type/
    //         file_size) وbucket خاص whatsapp-media مع سياسة قراءة
    //         للمالك أو فريق المنصة؛ الويبهوك كان يخزّن أي رسالة ميديا
    //         كنص "[image]" بلا file_url فعرض صندوق الوارد <img src="">
    //         مكسوراً (159 رسالة صورة حية). لا يمكن أن يكون تغيير
    //         واجهة: الحقول تُحفظ في الـ INSERT الذري، والـ bucket
    //         وسياساته في القاعدة. مقيسٌ في
    //         tests/whatsapp-media-ingest-20261129050000.test.mjs.
    //         بلا تطبيق حي (ملفات فقط).
    //   20261129093000 — قائمتا كبت وموافقة واتساب (2026-11-29، إصلاح
    //         مخالفتَي تدقيق سياسة Meta م-1 وم-2): جدولا
    //         whatsapp_suppression_list (مطابقة بآخر 9 أرقام، إعادة
    //         الاشتراك تقلب الحالة ولا تحذف) وwhatsapp_contact_consents
    //         (لكل فئة marketing/utility/all) + دوال التطبيع والفحص.
    //         يفرضها whatsapp-graph-request قبل أي اتصال بـ Meta (403
    //         للمكبوت وبلا موافقة تسويقية). مُطبَّق حيًا 2026-11-29.
    //   20261129100000 — كلمات إيقاف/بدء واتساب لكل رقم (2026-11-29،
    //         بأمر صاحب المنتج بصفحة إعدادات للكلمات بدل التثبيت): جدول
    //         whatsapp_opt_keywords (كلمة لكل مالك/رقم/نوع، RLS للمالك
    //         فقط). الويبهوك يدمج الافتراضيات + كلمات الرقم. مُطبَّق حيًا
    //         2026-11-29.
    //   20261129110000 — إصلاح خطأ 42804 في قائمة أعضاء مشروع الواتساب
    //         (2026-11-29، بقرار صريح من صاحب المنتج): صبّ u.email::text
    //         في list_whatsapp_project_members لأن auth.users.email
    //         varchar(255) لا يطابق text المعلَن. مُتحقَّق على Postgres 16
    //         مؤقت (6 فحوصات). مُطبَّق حيًا 2026-11-29.
    //   20261206150000 — صناديق بريد الموظفين (2026-12-06، بأمر صريح من
    //         صاحب المنتج: «ابنِ صفحة بريد الموظفين» + معمارية الدعوة
    //         والباسوورد المنفصل): 5 جداول (employee_mailboxes و
    //         credentials وinvites وsessions وlogin_attempts) بلا أي سياسة
    //         RLS مباشرة + 6 دوال SECURITY DEFINER مغلقة على service_role؛
    //         كلمات المرور bcrypt عبر pgcrypto، ورموز الدعوة والجلسات
    //         عشوائية 32 بايتًا تُخزَّن SHA-256، وقفل بعد 5 فشل في 15
    //         دقيقة، وقبول الدعوة يُبطل الجلسات السابقة. لا يمكن أن يكون
    //         تغيير واجهة: التجزئة والتحقق والقفل والعزل كلها في القاعدة —
    //         أي فحص في المتصفح يتجاوزه نداء PostgREST مباشر. مقيسٌ في
    //         tests/employee-mailbox.test.mjs و
    //         tests/sql/employee-mailbox.test.sql. بلا تطبيق حي (ملفات فقط).
    //   20261207030000 — ترقية صناديق بريد الموظفين (2026-12-07، بأمر
    //         صريح من صاحب المنتج: 4 ركائز + 41 إضافة — سبام/غير هام،
    //         تصنيفات وقواعد مرسل لكل صندوق، بحث وفلاتر، تجديد واجهة،
    //         أرشيف، محادثات (مفتاح = موضوع مطبَّع + طرف آخر)، علامة
    //         «رد جديد» محسوبة، مسودات خادم الطرف، قوالب، cc/bcc مع
    //         إكمال تلقائي، تراجع عن إرسال كتأجيل 10 ثوانٍ، غفوة،
    //         يحتاج رد، توقيع، إرسال مجدول + موزّع، إشعارات، تحويل
    //         لتذكرة، تحويل لزميل، سلة 30 يومًا، ملاحظة داخلية، متابعة،
    //         عرض مرسل، إحصاءات، معاينة مرفقات وسحب وإفلات، رد خارج
    //         المكتب، تثبيت، حظر، TOTP + جلسات، عرض منقسم، متغيرات
    //         قوالب، سحب لتصنيف، قواعد متقدمة، إبلاغ تصيّد، اختصارات
    //         ووضع داكن، بحث محفوظ، طباعة، إعادة إرسال، تفضيلات إشعار
    //         وعدم إزعاج، إيصالات فتح عبر Resend، تبديل لغة، VIP، رد
    //         سريع مضمَّن، تأكيد قبل الإرسال، تصدير، حجم خط): 15 جدولًا
    //         جديدًا بلا أي سياسة RLS + 52 دالة SECURITY DEFINER مغلقة
    //         على service_role + 8 مساعدات داخلية بلا أي منح + محفز
    //         AFTER INSERT على mailbox_emails يطبّق الحظر ثم VIP ثم
    //         القواعد (وارد فقط، الأقدم يفوز) وعلَم خارج المكتب، ولا
    //         يكسر الاستلام أبدًا. مقيسٌ في
    //         tests/employee-mailbox.test.mjs و
    //         tests/sql/employee-mailbox-upgrade.test.sql (24 كتلة).
    //   20261208093000 — إعادة توكن دخول OTP عند ضياع رد التحقق
    //         (2026-12-08، بأمر صريح من صاحب المنتج: «صلح» الإصلاحات
    //         الثلاثة لحادثة 2026-12-08 — كود صحيح عُرض خطأً كاذبًا لأن
    //         رد التحقق ضاع بعد استهلاك الكود): عمود magiclink_token_hash
    //         على whatsapp_otp_codes (بلا أي منح — لا يقرأه/يكتبه إلا
    //         دوال SECURITY DEFINER وحافة service_role) + إعادة تعريف
    //         whatsapp_otp_verify_code بعمود code_id + دالة قراءة فقط
    //         whatsapp_otp_replay_verified_token تعيد التوكن نفسه خلال
    //         120 ثانية من verified_at، بلا أي تعديل. لا يمكن أن يكون
    //         تغيير واجهة: التخزين وإعادة الرد قرارا خادم وقاعدة. مقيسٌ
    //         في tests/sql/whatsapp-otp.test.sql (J1–J7). بلا تطبيق حي
    //         (ملفات فقط).
    //   20261211150000/20261211192608/20261211200000/20261215000000 —
    //         دخلت دون توثيق في هذا الحارس (كان أحمر أصلًا قبل D2، مراجعة
    //         ما قبل الدمج §5)؛ موثّقة هنا بأسمائها فقط دون ادعاء تطبيق.
    //   20261223230000 — مرفقات تذاكر الشركة D2 (2026-12-22، تفويض مشروط
    //         من المالك): ربط مسار/رد، حدود bucket 10MB وأنواع معتمدة،
    //         إغلاق يتيم بلا صلاحية، سحب TRUNCATE/TRIGGER/REFERENCES من
    //         anon/authenticated. تراجعه في migrations/_rollback/ يدوي فقط.
    //         التطبيق الإنتاجي مشروط بفحوص حية قراءة-فقط واعتماد مرحلي.
    assert.equal(migrations[migrations.length - 1], '20261223230000_company_ticket_attachments.sql',
        'ظهر ترحيل جديد غير مخطَّط له — راجع السبب');
});

/* ── الفصل الصارم بين نطاقات السلطة ─────────────────────────────────────── */

test('أدوار الشركة لا تدخل قائمة طاقم المنصة في أي ملف', () => {
    // الضمانة الأهم في الواجهة: لو دخل company_admin هنا يومًا، فتح حساب
    // شركة لوحة الإدارة. القاعدة تمنع البيانات، لكن الصفحة نفسها لا يجب
    // أن تُفتح له أصلًا.
    for (const rel of ['assets/js/access-policy.js', 'assets/js/account-destination.js']) {
        const src = read(rel);
        const staffLine = src.match(/STAFF_ROLES\s*=\s*\[([^\]]*)\]/);
        assert.ok(staffLine, `${rel} لا يعرّف STAFF_ROLES`);
        for (const companyRole of ['company_admin', 'company_user', 'super_user']) {
            assert.ok(!staffLine[1].includes(companyRole),
                `${rel}: ${companyRole} دخل قائمة طاقم المنصة — الفصل الأمني مكسور`);
        }
        // والطاقم الحقيقي موجود
        assert.match(staffLine[1], /'admin'/);
        assert.match(staffLine[1], /'support'/);
    }
});

test('الواجهة تقرأ دور الشركة من القاعدة ولا تحسبه', () => {
    const model = read('assets/js/company/company-model.js');
    // companyRoleOf تقرأ الحقل كما رجّع، ولا تشتقّه من أي شرط محلي
    assert.match(model, /membersPayload\?\.company_role/);
    // الملف خالص: لا استعلام ولا شبكة، فلا يمكن أن يعيد بناء شرط الملكية
    // من الجداول أصلًا. (ذِكر companies.user_id في تعليق شرحٌ لا حساب.)
    assert.doesNotMatch(model, /supabase|\.from\(|\.rpc\(/,
        'company-model.js لم يعد خالصًا — صار يستعلم بدل أن يقرأ ما مُرِّر إليه');
    // والدور لا يُشتق من قائمة رتب مكتوبة في الواجهة
    assert.doesNotMatch(model, /role\s*===\s*'company_admin'\s*\|\|/,
        'الواجهة تشتقّ دور المدير بشرط محلي بدل قراءة قرار القاعدة');
});

test('إزالة العضو تمرّ بدالة القاعدة لا بحذف صف', () => {
    const data = read('assets/js/company/company-data.js');
    assert.match(data, /rpc\('remove_company_member'/);
    // ولا حذف مباشر لصف بروفايل من الواجهة
    assert.doesNotMatch(data, /from\(\s*'profiles'\s*\)[\s\S]{0,80}\.delete\(/,
        'الواجهة تحذف صف بروفايل مباشرةً — الإزالة قطع علاقة لا حذف');
});

/* ── قسم API: لا أسرار، ولا ثقة في الواجهة ─────────────────────────────── */

test('قسم API لا يقرأ ولا يعرض أي سرّ', () => {
    const src = read('assets/js/company/company-api.js');

    // secret_hash و bearer_token_hash و credentials_encrypted أعمدة سرّية:
    // لا تُطلب في أي select، فلا يمكن أن تصل للمتصفح أصلًا. نفحص محتوى
    // نداءات select وحدها — ذِكر اسم العمود في تعليق يشرح أنه محجوب مقصود.
    const selected = [...src.matchAll(/\.select\(\s*'([^']*)'/g)].map(m => m[1]).join(' ');
    for (const secret of ['secret_hash', 'bearer_token_hash', 'credentials_encrypted']) {
        assert.ok(!selected.includes(secret),
            `قسم API يقرأ عمودًا سرّيًا في select: ${secret}`);
    }

    // المعروض هو آخر أربع خانات فقط
    assert.match(src, /secret_last_four/);
});

test('إنشاء المفتاح يمرّ بالدالة المنشورة لا بكتابة من العميل', () => {
    // القاعدة بلا سياسة INSERT على api_tokens، وده **قرار تصميم**: الكتابة
    // من الخادم بعد التحقق من الجلسة، لا من المتصفح. فالممنوع هو الـinsert
    // المباشر، لا الإنشاء نفسه.
    for (const rel of ['assets/js/company/company-api.js',
                       'assets/js/company/api-token-modal.js',
                       'assets/js/company/company-data.js']) {
        assert.doesNotMatch(read(rel), /from\(\s*'api_tokens'\s*\)[\s\S]{0,120}\.insert\(/,
            `${rel} يحاول كتابة مفتاح مباشرةً في الجدول`);
    }

    // المسار الصحيح: الدالة المنشورة، ومن طبقة البيانات لا من ملف العرض
    assert.match(read('assets/js/company/company-data.js'),
        /functions\.invoke\('create-api-token'/);
    // قسم API يفوّض الفتح للّوحة بدل ما يبني نافذته بنفسه
    assert.match(read('assets/js/company/company-api.js'), /onCreateToken/);
});

test('حمولة إنشاء المفتاح بلا أي معرّف هوية — الهوية من الجلسة', () => {
    const src = read('assets/js/company/api-token-model.js');
    const payload = src.slice(src.indexOf('export function toCreatePayload'));
    for (const forbidden of ['user_id', 'userId', 'company_id', 'companyId']) {
        assert.ok(!payload.includes(`${forbidden}:`),
            `حمولة الإنشاء تمرّر معرّفًا يمكن تزويره: ${forbidden}`);
    }
});

test('لوحة الشركة لا تعرض صلاحيات مشغّل المنصة في نموذج المفاتيح', () => {
    const src = read('assets/js/company/api-token-model.js');
    const catalog = src.slice(src.indexOf('export const SCOPE_CATALOG'),
                              src.indexOf('export const SELECTABLE_SCOPES'));
    for (const scope of ['admin:full', 'settings:manage', 'oauth:manage']) {
        assert.ok(!catalog.includes(scope), `صلاحية مشغّل معروضة في اللوحة: ${scope}`);
    }
});

test('السرّ لا يُسجَّل ولا يُخزَّن في الواجهة', () => {
    const src = read('assets/js/company/api-token-modal.js');
    assert.doesNotMatch(src, /console\.(log|info|warn|error)\(/,
        'النافذة تكتب في الـconsole، وهي تتعامل مع سرّ يظهر مرة واحدة');
    assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB/,
        'النافذة تحفظ السرّ في تخزين المتصفح');
});

test('تغيير حالة التذكرة يمرّ بدوال القاعدة لا بـUPDATE من العميل', () => {
    const service = read('tickets-service.js');
    assert.match(service, /rpc\('reopen_ticket_in_my_scope'/);
    assert.match(service, /rpc\('close_ticket_in_my_scope'/);

    // لا وحدة من وحدات الشركة تحدّث جدول التذاكر مباشرةً
    for (const rel of ['assets/js/company/company-tickets.js']) {
        const src = read(rel);
        assert.doesNotMatch(src, /from\(\s*'tickets'\s*\)/,
            `${rel} يصل إلى جدول التذاكر مباشرةً`);
    }
});

test('الردّ لا يستدعي إعادة الفتح — الفعلان منفصلان في الكود', () => {
    const src = read('assets/js/company/company-tickets.js');
    // القصّ ينتهي عند الدالة التالية مباشرةً: onStatusAction هي التي تستدعي
    // reopenTicket شرعًا، وإدخالها في القصّ كان يقلب النتيجة.
    const onReply = src.slice(
        src.indexOf('async function onReply'),
        src.indexOf('async function onStatusAction')
    );
    assert.ok(!onReply.includes('reopenTicket'), 'دالة الردّ تستدعي إعادة الفتح');
    assert.match(src, /data-stream-action="new"|ReopenBtn/);
});

/* ── جرس الإشعارات ─────────────────────────────────────────────────────── */

test('الجرس يفتح نافذة منبثقة ولا يبدّل القسم في لوحة الشركة', () => {
    const shell = read('assets/js/customer-sidebar.js');
    const router = read('assets/js/company/company-dashboard.js');

    assert.match(router, /notificationsPopover:\s*true/,
        'لوحة الشركة لم تطلب النافذة المنبثقة');
    assert.match(shell, /if \(options\.notificationsPopover === true\)[\s\S]{0,120}toggleNotificationPopover/,
        'الجرس لا يفتح النافذة المنبثقة');

    // «عرض الكل» هو المسار الوحيد إلى القسم
    assert.match(shell, /onSeeAllNotifications/);
    assert.match(router, /onSeeAllNotifications: \(\) => showSection\('notifications'\)/);
});

test('النافذة المنبثقة تُبنى فوق خدمة الإشعارات القائمة لا نظام ثانٍ', () => {
    const shell = read('assets/js/customer-sidebar.js');
    const popover = shell.slice(shell.indexOf('async function fillNotificationPopover'));
    assert.match(popover, /import\('\/notifications-service\.js'\)/,
        'النافذة لا تستخدم خدمة الإشعارات المشتركة');
});
