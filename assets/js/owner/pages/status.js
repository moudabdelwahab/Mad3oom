/**
 * owner/status.html — حالة الخدمات لمالك المنصة.
 *
 * نفس عرض admin/status-page.html (البطاقات، الشارة العامة، بلاغات العملاء، سجل الحوادث)
 * لكن من دالتين للمالك (الترحيل 147):
 *   • owner_service_status() → {services, incidents, report_summary} — قراءة واحدة بدل ثلاث قراءات.
 *   • owner_set_service_status(p_service, p_status) — الكتابة عبر الدالة وحدها.
 * لا يُستخدم هنا مسار الكتابة المباشر في service-status.js (سياسته تشترط الرتبة الحرفية
 * 'admin'/'support' فيرفض المالك)، ولا get_service_report_summary() (نفس القيد).
 * قبل الترحيل 147 تظهر حالة «غير متاح بعد» بدل تفريغ خطأ — الدالة غير موجودة أصلًا.
 * الترحيل 171 يضيف مفتاحين اختياريين إلى owner_service_status() (إشارة أخطاء الكونسول):
 *   • error_signal: [{service_id, service_key, errors_1h, errors_24h, latest_message, latest_at}]
 *     — فقط الخدمات التي فيها errors_24h > 0.
 *   • recent_errors: [{fingerprint, message, type, service_key, count, first_seen, last_seen,
 *     page_url, file_name}] — أحدث ~10 مجموعات من آخر 24 ساعة، بدون ضجيج.
 * قبل 171 قد يغيب المفتاحان — يُعاملان كمصفوفتين فارغتين ولا ينهار العرض ولا يظهر خطأ مخيف.
 * ملاحظة أمانة بيانات: عمود services.response_time بذرة من 2026-06-12 وليس قياسًا حيًا،
 * فلا يُعرض إطلاقًا؛ التذييل يعرض آخر خطأ (عند وجود إشارة) أو last_checked كآخر تحديث يدوي.
 */
import {
    supabase, bootOwnerPage, announce, esc, when, day, num, kpis, stateBlock, errorBlock,
    loadingBlock, friendlyError
} from '/assets/js/owner/owner-page.js';

const $ = (id) => document.getElementById(id);
const say = (text, tone = 'info') => announce($('pageStatus'), text, tone);

const STATUS_OPTIONS = [
    ['operational', 'مستقر'],
    ['degraded', 'أداء منخفض'],
    ['partial_outage', 'عطل جزئي'],
    ['down', 'متوقف'],
    ['maintenance', 'صيانة مجدولة']
];
const STATUS_LABELS = Object.fromEntries(STATUS_OPTIONS);

let currentFilter = 'all';
let cache = { services: [], incidents: [], report_summary: [], error_signal: [], recent_errors: [] };
let unavailable = false;
/** هل أرجعت الدالة مفاتيح 171؟ غيابهما لا يعني «لا أخطاء» بل «لا بيانات بعد». */
let hasErrorData = false;

/** عتبة عرض فقط للشارة العامة: 10 أخطاء كونسول خلال 24 ساعة تستحق تحذيرًا. */
const HIGH_ERRORS_24H = 10;
/** 7 أيام بالمللي ثانية — بعدها يُعدّ last_checked بيانات قديمة. */
const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const truncate = (v, n = 140) => {
    const t = String(v ?? '');
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

const statusBadgeClass = (status) => {
    if (status === 'operational') return 'status-resolved';
    if (status === 'down' || status === 'partial_outage') return 'status-danger';
    return 'status-pending';
};

/** إشارة الأخطاء لخدمة ما (مطابقة بمعرّف الخدمة كما في عقد 171)، أو undefined. */
const signalById = new Map();
const signalFor = (serviceId) => signalById.get(String(serviceId));
const serviceNameForSignal = (entry) => {
    const svc = cache.services.find(x => String(x.id) === String(entry?.service_id));
    return svc ? svc.name : (entry?.service_key || '');
};

/** اسم خدمة من service_key في recent_errors: عبر error_signal (service_key ← service_id)،
 *  ثم مطابقة مباشرة بالاسم؛ إن لم تُعرف يُعاد المفتاح نفسه كما هو (لا يُخترع اسم). */
const serviceNameForKey = (key) => {
    if (!key) return '';
    for (const e of cache.error_signal) {
        if (String(e.service_key) === String(key)) {
            const name = serviceNameForSignal(e);
            if (name) return name;
        }
    }
    const direct = cache.services.find(x => x.name === key);
    return direct ? direct.name : String(key);
};

/** الدالة غير موجودة على الخادم بعد (قبل 147): PostgREST يرد PGRST202، أو 42883 من القاعدة. */
function isMissingFunction(error) {
    if (!error) return false;
    if (error.code === 'PGRST202' || error.code === '42883') return true;
    return /does not exist|not found|PGRST202|42883/i.test(error.message || '');
}

function unavailableBlock() {
    return stateBlock({
        title: 'حالة الخدمات غير متاحة بعد',
        text: 'دالة المالك owner_service_status() لم تُنشر على الخادم بعد (الترحيل 147). تُفعَّل هذه الصفحة فور تطبيقه.'
    });
}

async function load() {
    $('servicesList').innerHTML = loadingBlock();
    $('customerReportsContainer').innerHTML = loadingBlock();
    $('consoleErrorsContainer').innerHTML = loadingBlock();
    $('incidentsContainer').innerHTML = loadingBlock();
    let data, error = null;
    try {
        ({ data, error } = await supabase.rpc('owner_service_status'));
    } catch (err) {
        error = err;
    }
    if (error) {
        if (isMissingFunction(error)) {
            unavailable = true;
            $('statusKpis').innerHTML = '';
            $('servicesList').innerHTML = unavailableBlock();
            $('customerReportsContainer').innerHTML = unavailableBlock();
            $('consoleErrorsContainer').innerHTML = unavailableBlock();
            $('incidentsContainer').innerHTML = unavailableBlock();
            $('globalTitle').textContent = 'حالة الخدمات غير متاحة بعد';
            $('globalDesc').textContent = 'تُفعَّل مع الترحيل 147.';
            return;
        }
        unavailable = false;
        $('statusKpis').innerHTML = '';
        $('servicesList').innerHTML = errorBlock(friendlyError(error));
        $('customerReportsContainer').innerHTML = errorBlock(friendlyError(error));
        $('consoleErrorsContainer').innerHTML = errorBlock(friendlyError(error));
        $('incidentsContainer').innerHTML = errorBlock(friendlyError(error));
        return;
    }
    unavailable = false;
    cache = {
        services: Array.isArray(data?.services) ? data.services : [],
        incidents: Array.isArray(data?.incidents) ? data.incidents : [],
        report_summary: Array.isArray(data?.report_summary) ? data.report_summary : [],
        // مفتاحا 171 اختياريان: غيابهما قبل التطبيق = مصفوفتان فارغتان، لا انهيار.
        error_signal: Array.isArray(data?.error_signal) ? data.error_signal : [],
        recent_errors: Array.isArray(data?.recent_errors) ? data.recent_errors : []
    };
    hasErrorData = Array.isArray(data?.error_signal) || Array.isArray(data?.recent_errors);
    signalById.clear();
    for (const e of cache.error_signal) {
        if (e?.service_id) signalById.set(String(e.service_id), e);
    }
    renderAll();
}

function renderKpis() {
    const s = cache.services;
    const down = s.filter(x => x.status === 'down' || x.status === 'partial_outage').length;
    const degraded = s.filter(x => x.status === 'degraded').length;
    const maintenance = s.filter(x => x.status === 'maintenance').length;
    const operational = s.filter(x => x.status === 'operational').length;
    // KPI الأخطاء يظهر فقط عند وجود بيانات 171؛ قبلها لا يُعرض صفر مضلّل.
    const totalErrors24 = cache.error_signal.reduce((a, e) => a + (Number(e.errors_24h) || 0), 0);
    $('statusKpis').innerHTML = kpis([
        ['الخدمات', num(s.length), ''],
        ['تعمل', num(operational), operational ? 'kpi--success' : ''],
        ['أداء منخفض', num(degraded), degraded ? 'kpi--warning' : ''],
        ['متوقفة', num(down), down ? 'kpi--danger' : ''],
        ['صيانة مجدولة', num(maintenance), ''],
        ['حوادث مفتوحة', num(cache.incidents.filter(i => i.status !== 'resolved').length), ''],
        ...(hasErrorData ? [['أخطاء كونسول (24 ساعة)', num(totalErrors24), totalErrors24 ? 'kpi--danger' : '']] : [])
    ]);
}

function renderGlobal() {
    const s = cache.services;
    const down = s.filter(x => x.status === 'down' || x.status === 'partial_outage').length;
    const degraded = s.filter(x => x.status === 'degraded').length;
    const icon = $('globalIcon');
    const title = $('globalTitle');
    const desc = $('globalDesc');
    const ok = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>';
    const warn = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path></svg>';
    const bad = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>';
    // إشارة الأخطاء الحقيقية تتقدّم على الحالة اليدوية: قد تكون كل الحالات «مستقر»
    // بينما الكونسول يسجّل أخطاء فعلية. المنطق اليدوي أدناه بديل عند غياب الإشارة.
    const signals = cache.error_signal;
    const total24 = signals.reduce((a, e) => a + (Number(e.errors_24h) || 0), 0);
    const lastHour = signals.filter(e => (Number(e.errors_1h) || 0) > 0);
    const namesOf = (entries, limit = 3) => {
        const names = entries.map(e => serviceNameForSignal(e)).filter(Boolean);
        const shown = names.slice(0, limit);
        return shown.join('، ') + (names.length > limit ? ` و${names.length - limit} خدمة أخرى` : '');
    };
    if (lastHour.length) {
        icon.className = 'status-icon-wrapper bg-danger-light';
        icon.innerHTML = bad;
        title.textContent = 'أخطاء كونسول نشطة الآن';
        desc.textContent = `رُصدت أخطاء كونسول خلال الساعة الأخيرة في: ${namesOf(lastHour)} — راجع قسم «أخطاء الكونسول الأخيرة» أدناه.`;
        return;
    }
    if (total24 >= HIGH_ERRORS_24H) {
        icon.className = 'status-icon-wrapper bg-warning-light';
        icon.innerHTML = warn;
        title.textContent = 'أخطاء كونسول خلال آخر 24 ساعة';
        desc.textContent = `رُصد ${num(total24)} خطأ كونسول خلال آخر 24 ساعة في: ${namesOf(signals)} — راجع قسم «أخطاء الكونسول الأخيرة» أدناه.`;
        return;
    }
    if (down > 0) {
        icon.className = 'status-icon-wrapper bg-danger-light';
        icon.innerHTML = bad;
        title.textContent = 'انقطاع في بعض الخدمات';
        desc.textContent = 'نعمل حالياً على إصلاح المشاكل التقنية واستعادة استقرار النظام.';
    } else if (degraded > 0) {
        icon.className = 'status-icon-wrapper bg-warning-light';
        icon.innerHTML = warn;
        title.textContent = 'أداء بعض الأنظمة متأثر';
        desc.textContent = 'قد تواجه بعض الخدمات بطئاً في الاستجابة، جاري التحسين.';
    } else {
        icon.className = 'status-icon-wrapper bg-success-light';
        icon.innerHTML = ok;
        title.textContent = 'جميع الأنظمة تعمل بشكل مثالي';
        desc.textContent = 'نراقب الخدمات باستمرار لضمان أفضل تجربة مستخدم.';
    }
}

function renderServices() {
    // الخدمات ذات أخطاء الكونسول أولًا (الترتيب الأصلي محفوظ داخل كل مجموعة).
    const ordered = [...cache.services].sort((a, b) =>
        (signalFor(b.id) ? 1 : 0) - (signalFor(a.id) ? 1 : 0));
    const filtered = ordered.filter(s => {
        if (currentFilter === 'all') return true;
        if (currentFilter === 'operational') return s.status === 'operational';
        // «مشاكل» تشمل الحالة اليدوية غير المستقرة وأي خدمة فيها أخطاء كونسول حديثة.
        if (currentFilter === 'issue') return s.status !== 'operational' || !!signalFor(s.id);
        return true;
    });
    if (!filtered.length) {
        $('servicesList').innerHTML = stateBlock({ text: cache.services.length ? 'لا توجد خدمات تطابق الفلتر المختار' : 'لا توجد خدمات مسجّلة.' });
        return;
    }
    // ملاحظة كما في صفحة الإدارة: لا شريط إتاحة ولا «99.9%» — كانا مرسومين من
    // بيانات ثابتة، والإتاحة الحقيقية تحتاج سجل service_status_history.
    $('servicesList').innerHTML = filtered.map(s => {
        const sig = signalFor(s.id);
        return `
        <div class="service-status-card${sig ? ' service-status-card--error' : ''}">
            <div class="service-card-header">
                <span class="service-title">${esc(s.name)}</span>
                <span class="status-badge ${statusBadgeClass(s.status)}">${esc(STATUS_LABELS[s.status] || s.status)}</span>
            </div>
            <p style="font-size: 0.95rem; color: var(--color-text-secondary); line-height: 1.5;">${esc(s.description || 'لا يوجد وصف متاح')}</p>
            ${sig ? `
            <div style="background: rgba(217, 83, 79, 0.08); border: 1px solid rgba(217, 83, 79, 0.35); border-radius: 0.75rem; padding: 0.75rem 1rem; margin: 0.75rem 0;">
                <span class="status-badge status-danger">⚠️ ${esc(num(sig.errors_24h))} خطأ خلال 24 ساعة${(Number(sig.errors_1h) || 0) > 0 ? ` · ${esc(num(sig.errors_1h))} في الساعة الأخيرة` : ''}</span>
                ${sig.latest_message ? `<p style="font-size: 0.9rem; color: var(--color-text-secondary); line-height: 1.5; margin: 0.6rem 0 0; overflow-wrap: anywhere;">${esc(truncate(sig.latest_message, 140))}</p>` : ''}
                ${sig.latest_at ? `<p style="font-size: 0.85rem; color: var(--color-text-secondary); font-weight: 600; margin: 0.4rem 0 0;">آخر خطأ ${esc(when(sig.latest_at))}</p>` : ''}
            </div>` : ''}
            <label class="visually-hidden" for="svc-${esc(s.id)}">تغيير حالة ${esc(s.name)}</label>
            <select class="form-control service-status-select" id="svc-${esc(s.id)}" data-service="${esc(s.id)}" data-previous="${esc(s.status)}">
                ${STATUS_OPTIONS.map(([value, label]) => `
                    <option value="${value}"${s.status === value ? ' selected' : ''}>${label}</option>`).join('')}
            </select>
            <div class="service-card-footer">
                <span>${footerTime(s, sig)}</span>
                <span>${s.status_changed_at ? 'منذ ' + esc(day(s.status_changed_at)) : ''}</span>
            </div>
        </div>`;
    }).join('');
}

/**
 * تذييل البطاقة بلا زمن استجابة مزيّف: response_time بذرة من 2026-06-12 لا يُعرض.
 * مع إشارة أخطاء يُعرض وقت آخر خطأ؛ وإلا last_checked كآخر تحديث يدوي للحالة،
 * وإن تجاوز 7 أيام يُوسم «بيانات قديمة».
 */
function footerTime(s, sig) {
    if (sig?.latest_at) return `⚠️ آخر خطأ ${esc(when(sig.latest_at))}`;
    if (s.last_checked) {
        const stale = Date.now() - new Date(s.last_checked).getTime() > STALE_AFTER_MS;
        return stale
            ? `بيانات قديمة منذ ${esc(day(s.last_checked))}`
            : `آخر تحديث يدوي ${esc(when(s.last_checked))}`;
    }
    return '—';
}

function renderReports() {
    const rows = cache.report_summary;
    if (!rows.length) {
        $('customerReportsContainer').innerHTML = `
            <div class="section-card" style="padding: 2rem; text-align: center;">
                <p style="color: var(--color-text-secondary); font-weight: 600;">لا توجد بلاغات عملاء مفتوحة</p>
                <p style="color: var(--color-text-secondary); font-size: 0.9rem;">عندما يبلّغ عميل عن عطل في خدمة سيظهر هنا مع عدد المتأثرين.</p>
            </div>`;
        return;
    }
    $('customerReportsContainer').innerHTML = rows.map(row => {
        const reporters = Array.isArray(row.reporters) ? row.reporters : [];
        return `
        <div class="incident-entry active">
            <div class="incident-entry-header">
                <span style="font-weight: 800; font-size: 1.1rem;">${esc(row.service_name)}</span>
                <span class="status-badge status-danger">${esc(num(row.report_count))} عميل متأثر</span>
            </div>
            <p style="font-size: 0.9rem; color: var(--color-text-secondary); margin-bottom: 1rem;">
                أول بلاغ ${esc(when(row.first_reported))} · آخر بلاغ ${esc(when(row.last_reported))}
            </p>
            <ul style="margin: 0; padding-inline-start: 1.25rem; color: var(--color-text-secondary); font-size: 0.9rem;">
                ${reporters.slice(0, 10).map(r => `
                    <li>${esc(r.name)} — أبلغ ${esc(new Date(r.reported_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }))}</li>`).join('')}
                ${reporters.length > 10 ? `<li>و${reporters.length - 10} عميلاً آخر</li>` : ''}
            </ul>
        </div>`;
    }).join('');
}

function renderConsoleErrors() {
    const el = $('consoleErrorsContainer');
    // قبل 171 لا توجد بيانات أخطاء أصلًا — ملاحظة محايدة، لا «لا أخطاء» مضلّلة ولا خطأ مخيف.
    if (!hasErrorData) {
        el.innerHTML = stateBlock({ text: 'بيانات أخطاء الكونسول غير متاحة بعد — تُفعَّل مع الترحيل 171.' });
        return;
    }
    const rows = cache.recent_errors;
    if (!rows.length) {
        el.innerHTML = `
            <div class="section-card" style="padding: 2rem; text-align: center;">
                <p style="color: var(--color-text-secondary); font-weight: 600;">لا توجد أخطاء كونسول خلال آخر 24 ساعة</p>
                <p style="color: var(--color-text-secondary); font-size: 0.9rem;">الأخطاء الحقيقية التي يرصدها متتبّع الأخطاء ستظهر هنا فور وقوعها.</p>
            </div>`;
        return;
    }
    el.innerHTML = rows.map(e => {
        const serviceName = serviceNameForKey(e.service_key);
        const meta = [
            serviceName ? `الخدمة: ${serviceName}` : '',
            e.type ? `النوع: ${e.type}` : '',
            e.first_seen ? `أول ظهور ${when(e.first_seen)}` : '',
            e.last_seen ? `آخر ظهور ${when(e.last_seen)}` : ''
        ].filter(Boolean).join(' · ');
        const source = [
            e.file_name ? `📄 ${e.file_name}` : '',
            e.page_url ? truncate(e.page_url, 80) : ''
        ].filter(Boolean).join(' — ');
        return `
        <div class="incident-entry active">
            <div class="incident-entry-header">
                <span style="font-weight: 800; font-size: 1.05rem; overflow-wrap: anywhere;">${esc(truncate(e.message || 'خطأ بدون رسالة', 160))}</span>
                <span class="status-badge status-danger">${esc(num(e.count))} مرة</span>
            </div>
            ${meta ? `<p style="font-size: 0.9rem; color: var(--color-text-secondary); margin-bottom: 0.5rem;">${esc(meta)}</p>` : ''}
            ${source ? `<p style="font-size: 0.85rem; color: var(--color-text-secondary); margin-bottom: 0; overflow-wrap: anywhere;">${esc(source)}</p>` : ''}
        </div>`;
    }).join('');
}

function renderIncidents() {
    if (!cache.incidents.length) {
        $('incidentsContainer').innerHTML = `
            <div class="section-card" style="text-align: center; padding: 4rem;">
                <p style="color: var(--color-text-secondary); font-weight: 600;">لا توجد حوادث مسجلة حالياً</p>
            </div>`;
        return;
    }
    $('incidentsContainer').innerHTML = cache.incidents.map(inc => `
        <div class="incident-entry ${inc.status === 'resolved' ? 'resolved' : 'active'}">
            <div class="incident-entry-header">
                <span style="font-weight: 800; font-size: 1.1rem; color: var(--color-heading);">${esc(inc.title)}</span>
                <span class="status-badge status-${inc.status === 'resolved' ? 'resolved' : 'danger'}">
                    ${inc.status === 'resolved' ? 'تم الحل' : 'نشط'}
                </span>
            </div>
            <p style="font-size: 1rem; color: var(--color-text-secondary); margin-bottom: 1rem; line-height: 1.6;">${esc(inc.description || '')}</p>
            <div style="font-size: 0.85rem; color: #999; font-weight: 600;">🗓️ ${esc(when(inc.created_at))}</div>
        </div>`).join('');
}

function renderAll() {
    renderKpis();
    renderGlobal();
    renderServices();
    renderReports();
    renderConsoleErrors();
    renderIncidents();
}

async function setServiceStatus(select) {
    const previous = select.dataset.previous || '';
    const serviceId = select.dataset.service;
    const next = select.value;
    select.disabled = true;
    say('جارٍ تحديث حالة الخدمة…');
    let error = null;
    try {
        ({ error } = await supabase.rpc('owner_set_service_status', { p_service: serviceId, p_status: next }));
    } catch (err) {
        error = err;
    } finally {
        select.disabled = false;
    }
    if (error) {
        say(friendlyError(error), 'error');
        if (previous) select.value = previous;
        return;
    }
    say('تم تحديث حالة الخدمة.', 'success');
    load();
}

function subscribe() {
    // تحديث فوري كما في صفحة الإدارة (Realtime على الخدمات والحوادث).
    try {
        supabase.channel('owner-service-status')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'services' }, () => { if (!unavailable) load(); })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'incidents' }, () => { if (!unavailable) load(); })
            .subscribe();
    } catch (err) {
        console.error('[OwnerStatus] realtime:', err?.message || err);
    }
}

(async function init() {
    if (!await bootOwnerPage()) return;
    $('statusRefresh').addEventListener('click', load);
    document.querySelectorAll('.btn-filter').forEach(btn => btn.addEventListener('click', () => {
        document.querySelectorAll('.btn-filter').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentFilter = btn.dataset.filter;
        renderServices();
    }));
    $('servicesList').addEventListener('change', (e) => {
        const select = e.target.closest('.service-status-select');
        if (select) setServiceStatus(select);
    });
    subscribe();
    load();
})();
