/**
 * company-overview.js — صفحة «نظرة عامة»: توجيه سريع لا نسخة مصغّرة من اللوحة.
 *
 * تعرض فقط: تنبيهات تحتاج قرارًا، ملخّص التذاكر، اختصارات لأقسام قائمة، وآخر
 * الإشعارات والنشاط — وكل تفصيل في صفحته. لا رقم من مصدر فشلت قراءته: «تعذّر
 * التحميل» بدل صفر كاذب.
 *
 * فوق الوحدات المشتركة نفسها:
 *   subscription-model.js / company-model.js   قراءة الاشتراكات والسجل التجاري
 *   ticket-view-model.js (countByView)         نفس عدّادات تبويبات التذاكر
 *   notifications-service.js                   نفس قراءة صفحة الإشعارات
 *   customer-data.js + activity-model.js       نفس قراءة صفحة النشاط
 */
import { overviewAlerts } from '/assets/js/company/company-pages-model.js';
import { pageAvailable } from '/assets/js/company/company-routes.js';
import { countByView } from '/assets/js/customer/ticket-view-model.js';
import { fetchNotifications } from '/notifications-service.js';
import { fetchAccountActivity } from '/assets/js/customer/customer-data.js';
import { toTimeline } from '/assets/js/customer/activity-model.js';
import { escapeHtml, formatDate, timeAgo, renderState, renderSkeletonLines }
    from '/assets/js/customer/portal-ui.js';
import { icon } from '/assets/js/company/company-ui.js';
import { summarizeTickets, formatDuration, periodKey, periodLabel, defaultTimeZone }
    from '/assets/js/company/report-model.js';

/* ── التنبيهات ────────────────────────────────────────────────────────────── */

const ALERT_ICONS = { danger: 'warning', warning: 'alert', info: 'info' };

export function renderOverviewAlerts(dashboard, viewerRole) {
    const box = document.getElementById('companyAlerts');
    if (!box) return;
    const alerts = overviewAlerts(dashboard, viewerRole);
    box.hidden = !alerts.length;
    box.innerHTML = alerts.length ? `
        <ul class="company-alert-list" aria-label="تنبيهات">
            ${alerts.map(a => `
                <li class="company-alert is-${escapeHtml(a.tone)}">
                    <span class="company-alert-icon">${icon(ALERT_ICONS[a.tone] || 'info', 18)}</span>
                    <span class="company-alert-body">
                        <strong class="company-alert-title">${escapeHtml(a.title)}</strong>
                        <span class="company-alert-text">${escapeHtml(a.date ? `${a.text} ${formatDate(a.date)}.` : a.text)}</span>
                    </span>
                    <a class="company-alert-action" href="/company-dashboard/#${escapeHtml(a.page)}"
                       data-tab="${escapeHtml(a.page)}">${escapeHtml(a.action)}</a>
                </li>`).join('')}
        </ul>` : '';
}

/* ── إجراءات سريعة ────────────────────────────────────────────────────────
   اختصارات لصفحات قائمة فعلًا ومتاحة لهذا الدور (pageAvailable) — لا زر لميزة
   غير جاهزة. القاعدة تبقى الحارس؛ هذه روابط تنقّل لا صلاحيات. */
const QUICK_ACTIONS = [
    { page: 'support', icon: 'plus', title: 'فتح تذكرة دعم', text: 'تواصل مع فريق مدعوم بخصوص حساب شركتك' },
    { page: 'customerTickets', icon: 'chat', title: 'تذاكر العملاء', text: 'تابع طلبات عملاء شركتك وردّ عليها' },
    { page: 'inbox', icon: 'inbox', title: 'صندوق الرسائل', text: 'رسائل عملاء الشركة من بوابتهم' },
    { page: 'members', icon: 'users', title: 'الفريق', text: 'الأعضاء وأدوارهم في فريق الشركة' },
    { page: 'usage', icon: 'gauge', title: 'رصيد التذاكر', text: 'المتبقي هذا الشهر وموعد التجديد' },
    { page: 'api', icon: 'code', title: 'مفاتيح API', text: 'أنشئ المفاتيح وراجع آخر النداءات' }
];

export function quickActionsFor(ctx) {
    // الستة كلها: الشبكة في company-dashboard.css عمودان (صفان ونصف لستة
    // عناصر، وعمود واحد على الجوال)، فلا اقتطاع ولا كسر للتخطيط.
    return QUICK_ACTIONS.filter(action => pageAvailable(action.page, ctx));
}

export function renderQuickActions(ctx) {
    const box = document.getElementById('companyQuickActions');
    if (!box) return;
    box.innerHTML = `
        <ul class="company-actions">
            ${quickActionsFor(ctx).map(action => `
                <li>
                    <a class="company-action" href="/company-dashboard/#${escapeHtml(action.page)}" data-tab="${escapeHtml(action.page)}">
                        <span class="company-action-icon">${icon(action.icon, 18)}</span>
                        <span class="company-action-body">
                            <span class="company-action-title">${escapeHtml(action.title)}</span>
                            <span class="company-action-text">${escapeHtml(action.text)}</span>
                        </span>
                        ${icon('forward', 16, 'company-action-go')}
                    </a>
                </li>`).join('')}
        </ul>`;
}

/* ── قائمة «ابدأ هنا» لمالك الشركة الجديد ─────────────────────────────────
   خطوات أولى تُشتق حالة إكمال كلٍّ منها من بيانات محمّلة أصلًا في اللوحة
   (الأعضاء/العملاء/المتجر/التذاكر) — بلا أي جلب جديد وبلا أي تغيير خادم.
   غياب بيانات = الخطوة غير مكتملة، ولا يُرمى خطأ أبدًا (دفاعي تمامًا).
   خطوة المتجر لحسابات المتاجر وحدها؛ لغيرها لا معنى لها فتُستبعد من القائمة
   ومن حساب الاكتمال. اكتمال ربط المتجر نفسه لا يُشتق من البيانات المتاحة
   (حالة ربط Shopify تُقرأ في صفحة Shopify وحدها)، فتظهر غير مكتملة برابط
   لصفحتها دون ادعاء اكتمالها.
   الإخفاء اليدوي يُحفظ في localStorage بالمفتاح أدناه؛ والاكتمال الكامل
   يخفي القائمة دون حفظ (فلو تغيّرت البيانات ظهرت مجددًا). */

/** مفتاح إخفاء قائمة «ابدأ هنا» — إغلاق يدوي يبقى مخفيًا عبر الجلسات. */
export const GETTING_STARTED_DISMISSED_KEY = 'mad3oom.company.getting-started.dismissed.v1';

/** اشتقاق خالص لحالة الخطوات من عدّادات محمّلة أصلًا. */
export function gettingStartedSteps({ membersCount = 0, customersCount = 0, isStoreAccount = false, platformTicketsCount = 0 } = {}) {
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const steps = [
        { key: 'team', title: 'أضف فريقك', text: 'أضف مستخدمًا آخر لشركتك ليظهر في الفريق.', page: 'members', done: n(membersCount) > 1 },
        { key: 'customers', title: 'ادعُ عملاءك', text: 'ادعُ عميلًا بالبريد لينضم إلى شركتك.', page: 'customers', done: n(customersCount) > 0 },
        { key: 'ticket', title: 'افتح أول تذكرة', text: 'تواصل مع فريق مدعوم بأول طلب دعم.', page: 'support', done: n(platformTicketsCount) > 0 }
    ];
    if (isStoreAccount) {
        steps.splice(2, 0, { key: 'store', title: 'حالة تكامل Shopify', text: 'تكامل Shopify غير متاح حاليًا، ولا يُسوَّق ضمن أي باقة حتى إعلان إتاحته رسميًا.', page: 'shopify', done: false });
    }
    return steps;
}

/**
 * يرسم القائمة (أو يحدّثها في مكانها، أو يزيلها عند اكتمال كل الخطوات أو
 * عند إغلاقها يدويًا). يُنادى من loadOverview عبر refreshOverviewTickets
 * بعد تحميل التذاكر، ومن onTicketCreated عبر المسار نفسه.
 */
export function renderGettingStarted(input = {}) {
    try {
        const host = document.getElementById('overviewTabContent');
        if (!host) return;
        const existing = document.getElementById('companyGettingStarted');
        let dismissed = false;
        try { dismissed = window.localStorage?.getItem(GETTING_STARTED_DISMISSED_KEY) === '1'; } catch { dismissed = false; }
        const steps = gettingStartedSteps(input);
        if (dismissed || steps.length === 0 || steps.every(s => s.done)) {
            existing?.remove();
            return;
        }
        const html = `
        <section class="panel" id="companyGettingStarted" aria-labelledby="companyGettingStartedHeading">
            <div class="panel-header">
                <div>
                    <h2 class="panel-title" id="companyGettingStartedHeading">ابدأ هنا</h2>
                    <p class="panel-subtitle">خطوات أولى لتجهيز شركتك — تختفي عند اكتمالها، ويمكن إغلاقها في أي وقت</p>
                </div>
                <button type="button" class="panel-link" id="companyGettingStartedDismiss">إغلاق</button>
            </div>
            <ul class="company-sub-list">
                ${steps.map((step, i) => `
                <li class="company-sub">
                    <div class="company-sub-main">
                        <p class="company-sub-plan">${i + 1}. ${escapeHtml(step.title)}</p>
                        <p class="company-sub-dates">${escapeHtml(step.text)}</p>
                    </div>
                    <div class="company-sub-side">
                        ${step.done
                            ? '<span class="pill status-tone-success"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px"><path d="m4.5 12.5 5 5 10-11"/></svg> مكتملة</span>'
                            : `<a class="panel-link" href="/company-dashboard/#${escapeHtml(step.page)}" data-tab="${escapeHtml(step.page)}">فتح الصفحة</a>`}
                    </div>
                </li>`).join('')}
            </ul>
        </section>`;
        if (existing) {
            existing.outerHTML = html;
        } else {
            const anchor = document.getElementById('companyAlerts');
            if (anchor && anchor.parentNode === host) anchor.insertAdjacentHTML('afterend', html);
            else host.insertAdjacentHTML('afterbegin', html);
        }
        document.getElementById('companyGettingStartedDismiss')?.addEventListener('click', () => {
            try { window.localStorage?.setItem(GETTING_STARTED_DISMISSED_KEY, '1'); } catch { /* التخزين غير متاح: الإغلاق لهذه الجلسة فقط */ }
            document.getElementById('companyGettingStarted')?.remove();
        });
    } catch {
        // دفاعي تمامًا: قائمة البداية لا تكسر النظرة العامة أبدًا.
    }
}


/* ── إحصائيات النظرة العامة (النموذج المعتمد) ─────────────────────────────
   مؤشرات إضافية + قمع + اتجاه، من صفوف المسارين المحمّلة أصلًا وحدها
   (نفس صفوف ملخّص التذاكر والتقارير — summarizeTickets من report-model).
   لا جلب جديد ولا رقم مخترع: مسار فشلت قراءته يعرض «—» وتعذّر التحميل،
   وسلسلة أقل من نقطتين تعرض حالة فراغ صادقة من stats-charts نفسها. */
const STAT_COLORS = { blue: '#1d6fe0', violet: '#7c5cd6', teal: '#0d9488', green: '#16a34a', amber: '#d97706', rose: '#e11d48' };
const statNum = (v) => (v == null ? '—' : Number(v).toLocaleString('en-US'));

/** آخر n شهرًا (مفاتيح YYYY-MM) منتهية بالشهر الحالي بتقويم القارئ. */
function lastMonthKeys(n, timeZone) {
    const keys = [];
    const now = new Date();
    for (let i = n - 1; i >= 0; i--) {
        keys.push(periodKey(new Date(now.getFullYear(), now.getMonth() - i, 15).toISOString(), { timeZone }));
    }
    return keys;
}

/** عدد التذاكر المنشأة في كل شهر من آخر n شهرًا — سلسلة حقيقية من created_at. */
function monthlyCreated(rows, n, timeZone) {
    const counts = new Map(lastMonthKeys(n, timeZone).map(k => [k, 0]));
    for (const row of rows || []) {
        const key = periodKey(row?.created_at, { timeZone });
        if (key && counts.has(key)) counts.set(key, counts.get(key) + 1);
    }
    return [...counts.entries()].map(([key, value]) => ({ key, value }));
}

function statCard(S, { label, iconName, color, value, unit = '', hint = '', spark = null }) {
    return `<div class="md-card">
        <div class="md-kpi-label"><span>${escapeHtml(label)}</span>
            <span class="md-kpi-icon" style="background:${color}24;color:${color}">${S.icon(iconName)}</span></div>
        <div class="md-kpi-value"><span class="md-num">${escapeHtml(value)}</span>${unit ? ` <span class="md-kpi-unit">${escapeHtml(unit)}</span>` : ''}</div>
        ${hint ? `<div class="md-kpi-delta" style="color:var(--md-muted)">${escapeHtml(hint)}</div>` : ''}
        ${spark ? S.sparkline(spark, color) : ''}
    </div>`;
}

function renderOverviewStats({ platform, customers, userId, showCustomers = true }) {
    const box = document.getElementById('companyOverviewStats');
    const S = window.Mad3oomStats;
    if (!box || !S) return;
    const timeZone = defaultTimeZone();
    const unavailable = 'تعذّر التحميل — افتح الصفحة لإعادة المحاولة';
    const pSum = platform?.ok ? summarizeTickets(platform.rows, userId, { timeZone }) : null;
    const cSum = (showCustomers && customers?.ok) ? summarizeTickets(customers.rows, userId, { timeZone }) : null;
    const pSpark = platform?.ok ? monthlyCreated(platform.rows, 6, timeZone).map(m => m.value) : null;
    const cSpark = (showCustomers && customers?.ok) ? monthlyCreated(customers.rows, 6, timeZone).map(m => m.value) : null;
    const closeRate = cSum && cSum.total ? `${Math.round(cSum.closed / cSum.total * 100)}` : null;

    const row1 = [
        statCard(S, { label: 'إجمالي تذاكر مع مدعوم', iconName: 'ticket', color: STAT_COLORS.blue,
            value: statNum(pSum?.total), unit: pSum ? 'تذكرة' : '',
            hint: pSum ? 'إنشاء آخر 6 أشهر' : unavailable, spark: pSpark }),
        statCard(S, { label: 'مغلقة مع مدعوم', iconName: 'check', color: STAT_COLORS.green,
            value: statNum(pSum?.closed), unit: pSum ? 'تذكرة' : '',
            hint: pSum ? `من ${statNum(pSum.total)} إجمالًا` : unavailable }),
        showCustomers
            ? statCard(S, { label: 'إجمالي تذاكر العملاء', iconName: 'chat', color: STAT_COLORS.teal,
                value: statNum(cSum?.total), unit: cSum ? 'تذكرة' : '',
                hint: cSum ? 'إنشاء آخر 6 أشهر' : unavailable, spark: cSpark })
            : statCard(S, { label: 'قيد المعالجة مع مدعوم', iconName: 'activity', color: STAT_COLORS.teal,
                value: statNum(pSum?.inProgress), unit: pSum ? 'تذكرة' : '',
                hint: pSum ? 'جارٍ العمل عليها الآن' : unavailable }),
        showCustomers
            ? statCard(S, { label: 'مغلقة تذاكر العملاء', iconName: 'check', color: STAT_COLORS.violet,
                value: statNum(cSum?.closed), unit: cSum ? 'تذكرة' : '',
                hint: cSum ? `من ${statNum(cSum.total)} إجمالًا` : unavailable })
            : statCard(S, { label: 'بانتظار ردّك', iconName: 'alert', color: STAT_COLORS.amber,
                value: statNum(pSum?.awaiting), unit: pSum ? 'تذكرة' : '',
                hint: pSum ? (pSum.awaiting ? 'ردّ فريق مدعوم ولم تردّ بعد' : 'لا تذكرة تنتظر ردّك') : unavailable })
    ].join('');

    const row2 = [
        statCard(S, { label: showCustomers ? 'متوسط أول استجابة لعملائك' : 'متوسط أول استجابة من مدعوم',
            iconName: 'clock', color: STAT_COLORS.amber,
            value: (showCustomers ? cSum : pSum) ? formatDuration((showCustomers ? cSum : pSum).avgFirstResponseHours) : '—',
            hint: (showCustomers ? cSum : pSum)
                ? ((showCustomers ? cSum : pSum).responded ? `محسوب على ${statNum((showCustomers ? cSum : pSum).responded)} تذكرة` : 'لا استجابات بعد')
                : unavailable }),
        statCard(S, { label: showCustomers ? 'متوسط زمن إغلاق لعملائك' : 'متوسط زمن الإغلاق مع مدعوم',
            iconName: 'repeat', color: STAT_COLORS.green,
            value: (showCustomers ? cSum : pSum) ? formatDuration((showCustomers ? cSum : pSum).avgResolutionHours) : '—',
            hint: (showCustomers ? cSum : pSum)
                ? ((showCustomers ? cSum : pSum).resolved ? `محسوب على ${statNum((showCustomers ? cSum : pSum).resolved)} تذكرة مغلقة` : 'لا إغلاقات بعد')
                : unavailable }),
        showCustomers
            ? statCard(S, { label: 'متوسط أول استجابة من مدعوم', iconName: 'mail', color: STAT_COLORS.blue,
                value: pSum ? formatDuration(pSum.avgFirstResponseHours) : '—',
                hint: pSum ? (pSum.responded ? `محسوب على ${statNum(pSum.responded)} تذكرة` : 'لا استجابات بعد') : unavailable })
            : statCard(S, { label: 'نسبة إغلاق تذاكر مع مدعوم', iconName: 'target', color: STAT_COLORS.blue,
                value: pSum && pSum.total ? `${Math.round(pSum.closed / pSum.total * 100)}` : '—',
                unit: pSum && pSum.total ? '%' : '',
                hint: pSum ? (pSum.total ? 'المغلقة من إجمالي التذاكر' : 'لا تذاكر بعد') : unavailable }),
        showCustomers
            ? statCard(S, { label: 'نسبة إغلاق تذاكر العملاء', iconName: 'target', color: STAT_COLORS.violet,
                value: closeRate ?? '—', unit: closeRate ? '%' : '',
                hint: cSum ? (cSum.total ? 'المغلقة من إجمالي تذاكر العملاء' : 'لا تذاكر عملاء بعد') : unavailable })
            : statCard(S, { label: 'مفتوحة مع مدعوم', iconName: 'inbox', color: STAT_COLORS.violet,
                value: statNum(pSum?.open), unit: pSum ? 'تذكرة' : '',
                hint: pSum ? `من ${statNum(pSum.total)} إجمالًا` : unavailable })
    ].join('');

    // القمع والاتجاه من مسار العملاء (أو مسار مدعوم عند إخفاء العملاء):
    // إجمالي ← تم الرد عليها (first_response_at) ← مغلقة، وإنشاء شهري 12 شهرًا.
    const funnelSum = showCustomers ? cSum : pSum;
    const funnelRows = showCustomers ? customers?.rows : platform?.rows;
    const streamLabel = showCustomers ? 'تذاكر العملاء' : 'تذاكر مع مدعوم';
    let funnelHtml;
    if (!funnelSum) {
        funnelHtml = `<div class="md-empty">${escapeHtml(unavailable)}</div>`;
    } else if (!funnelSum.total) {
        funnelHtml = '<div class="md-empty">لا توجد بيانات كافية بعد</div>';
    } else {
        const stages = [
            { label: 'إجمالي', value: funnelSum.total },
            { label: 'تم الرد عليها', value: funnelSum.responded },
            { label: 'مغلقة', value: funnelSum.closed }
        ];
        const legend = stages.map(s => {
            const pct = s.value / stages[0].value * 100;
            return `<div><b>${pct % 1 ? pct.toFixed(1) : pct.toFixed(0)}%</b> ${escapeHtml(s.label)} — ${statNum(s.value)}</div>`;
        }).join('');
        funnelHtml = `<div class="md-funnel-legend">${legend}</div>${S.funnel(stages, STAT_COLORS.teal)}`;
    }
    const trendPoints = funnelSum
        ? monthlyCreated(funnelRows, 12, timeZone).map(m => ({ label: periodLabel(m.key).split(' ')[0], value: m.value }))
        : [];
    const trendHtml = funnelSum
        ? (funnelSum.total ? S.trend(trendPoints, STAT_COLORS.blue, (n) => statNum(n))
                           : '<div class="md-empty">لا توجد بيانات كافية بعد</div>')
        : `<div class="md-empty">${escapeHtml(unavailable)}</div>`;

    box.innerHTML = `
        <h2 class="md-section">مؤشرات إضافية</h2>
        <div class="md-grid4 md-small">${row1}</div>
        <div class="md-grid4 md-small" style="margin-top:14px">${row2}</div>
        <div class="md-charts">
            <div class="md-card">
                <div class="md-chart-title">مسار ${escapeHtml(streamLabel)}</div>
                <div class="md-chart-sub">من الإنشاء حتى الإغلاق</div>
                ${funnelHtml}
            </div>
            <div class="md-card">
                <div class="md-chart-title">${escapeHtml(streamLabel)} المنشأة شهريًا</div>
                <div class="md-chart-sub">آخر 12 شهرًا — بتاريخ الإنشاء</div>
                ${trendHtml}
            </div>
        </div>`;
}

/* ── ملخّص التذاكر ───────────────────────────────────────────────────────── */

/**
 * platform / customers: { ok, rows } لكل مسار بعد تحميله المشترك. نفس countByView
 * التي تعدّ تبويبات القسمين — رقم واحد للشيء الواحد في الشاشتين.
 */
export function renderOverviewTickets({ platform, customers, userId, showCustomers = true }) {
    renderOverviewStats({ platform, customers, userId, showCustomers });
    const box = document.getElementById('companyOverviewTickets');
    if (!box) return;

    const p = platform?.ok ? countByView(platform.rows, userId) : null;
    const c = customers?.ok ? countByView(customers.rows, userId) : null;
    const unavailable = 'تعذّر التحميل — افتح الصفحة لإعادة المحاولة';

    const stat = ({ page, iconName, label, value, hint, tone = '' }) => `
        <li>
            <a class="company-stat ${tone}" href="/company-dashboard/#${page}" data-tab="${page}">
                <span class="company-stat-icon">${icon(iconName, 18)}</span>
                <span class="company-stat-body">
                    <span class="company-stat-label">${escapeHtml(label)}</span>
                    <span class="company-stat-hint">${escapeHtml(hint)}</span>
                </span>
                <span class="company-stat-value">${escapeHtml(value)}</span>
            </a>
        </li>`;

    box.innerHTML = `
        <ul class="company-stats">
            ${stat({
                page: 'tickets', iconName: 'mail', label: 'مفتوحة مع مدعوم',
                value: p ? String(p.open) : '—',
                hint: p ? `من ${p.all} تذكرة مع فريق مدعوم` : unavailable
            })}
            ${stat({
                page: 'tickets', iconName: 'alert', label: 'بانتظار ردّك',
                value: p ? String(p.awaiting) : '—',
                hint: p ? (p.awaiting ? 'ردّ فريق مدعوم ولم تردّ بعد' : 'لا تذكرة تنتظر ردّك') : unavailable,
                tone: p && p.awaiting ? 'is-attention' : ''
            })}
            ${showCustomers ? stat({
                page: 'customerTickets', iconName: 'chat', label: 'تذاكر عملاء مفتوحة',
                value: c ? String(c.open) : '—',
                hint: c ? `من ${c.all} تذكرة من عملاء الشركة` : unavailable
            }) : ''}
        </ul>`;
}

export function renderOverviewTicketsLoading() {
    const box = document.getElementById('companyOverviewTickets');
    if (box) renderSkeletonLines(box, 3);
    const stats = document.getElementById('companyOverviewStats');
    if (stats && !stats.innerHTML) renderSkeletonLines(stats, 4);
}

/* ── آخر الإشعارات ───────────────────────────────────────────────────────
   قراءة فقط: لا تعليم كمقروء من هنا. النقر يفتح صفحة الإشعارات حيث التفاصيل
   (نافذة الإشعار) والتعليم كمقروء كما هي. */
export async function renderRecentNotifications(limit = 4) {
    const box = document.getElementById('companyRecentNotifications');
    if (!box) return;
    renderSkeletonLines(box, 3);
    let rows;
    try {
        rows = (await fetchNotifications()) || [];
    } catch (err) {
        console.error('[CompanyOverview] notifications:', err?.message || err);
        renderState(box, { variant: 'error', icon: false, title: 'تعذّر تحميل الإشعارات',
            text: 'افتح صفحة الإشعارات لإعادة المحاولة.' });
        return;
    }
    if (!rows.length) {
        renderState(box, { variant: 'empty', icon: false, title: 'لا إشعارات بعد',
            text: 'يصلك هنا ما يخص تذاكرك واشتراكات شركتك.' });
        return;
    }
    box.innerHTML = `
        <ul class="company-feed">
            ${rows.slice(0, limit).map(n => `
                <li>
                    <a class="company-feed-item${n.is_read ? '' : ' is-unread'}" href="/company-dashboard/#notifications" data-tab="notifications">
                        <span class="company-feed-dot" aria-hidden="true"></span>
                        <span class="company-feed-body">
                            <span class="company-feed-title">${escapeHtml(n.title || 'إشعار')}</span>
                            <span class="company-feed-meta">${n.is_read ? '' : '<span class="visually-hidden">غير مقروء · </span>'}${escapeHtml(timeAgo(n.created_at))}</span>
                        </span>
                    </a>
                </li>`).join('')}
        </ul>`;
}

/* ── آخر النشاط ──────────────────────────────────────────────────────────── */
export async function renderRecentActivity(limit = 5) {
    const box = document.getElementById('companyRecentActivity');
    if (!box) return;
    renderSkeletonLines(box, 3);
    const result = await fetchAccountActivity(limit);
    if (!result.ok) {
        renderState(box, { variant: 'error', icon: false, title: 'تعذّر تحميل النشاط',
            text: 'افتح صفحة النشاط لإعادة المحاولة.' });
        return;
    }
    const items = toTimeline(result.data || [], { limit });
    if (!items.length) {
        renderState(box, { variant: 'empty', icon: false, title: 'لا يوجد نشاط مسجّل بعد',
            text: 'يظهر هنا الدخول وتغييرات الحساب وحركة التذاكر.' });
        return;
    }
    box.innerHTML = `
        <ul class="company-feed">
            ${items.map(item => `
                <li class="company-feed-item is-static">
                    <span class="company-feed-dot" aria-hidden="true"></span>
                    <span class="company-feed-body">
                        <span class="company-feed-title">${escapeHtml(item.label)}</span>
                        <span class="company-feed-meta">${escapeHtml(timeAgo(item.createdAt))}${item.device ? ` · ${escapeHtml(item.device)}` : ''}</span>
                    </span>
                </li>`).join('')}
        </ul>`;
}
