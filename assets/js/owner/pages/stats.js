/**
 * owner/stats.html — مؤشرات المنصة لمالكها. قراءة فقط.
 *
 * كل رقم عدّ (head + count) على جدول تحرسه RLS، أو دالة تشترط is_admin() — وكلاهما يمرّ للمالك في
 * سياقه عبر owner_capability(). لا جدول هنا تشترط سياسته الرتبة الحرفية 'admin' (user_wallets،
 * chat_messages)، فلا رقم يُعرض صفرًا كاذبًا لأن القاعدة حجبته.
 */
import { supabase, bootOwnerPage, esc, num, bars, errorBlock, when } from '/assets/js/owner/owner-page.js';
import { ROLE_LABELS, TICKET_STATUS_LABELS, SUB_STATUS_LABELS, RESTRICTED_BAN_STATUSES } from '/assets/js/owner/owner-labels.js';

const $ = (id) => document.getElementById(id);

const head = (table) => supabase.from(table).select('id', { count: 'exact', head: true });
const countOf = async (query) => {
    const { count, error } = await query;
    if (error) throw error;
    return count ?? 0;
};

async function accounts() {
    const roles = Object.keys(ROLE_LABELS);
    const nowIso = new Date().toISOString();
    const monthAgo = new Date(Date.now() - 30 * 864e5).toISOString();
    const [total, restricted, fresh, ...byRole] = await Promise.all([
        countOf(head('profiles')),
        countOf(head('profiles').in('ban_status', RESTRICTED_BAN_STATUSES)
            .or(`ban_until.is.null,ban_until.gt.${nowIso}`)),
        countOf(head('profiles').gte('created_at', monthAgo)),
        ...roles.map(r => countOf(head('profiles').eq('role', r)))
    ]);
    return { total, restricted, fresh, byRole: roles.map((r, i) => ({ label: ROLE_LABELS[r], value: byRole[i] })) };
}

async function tickets() {
    const statuses = Object.keys(TICKET_STATUS_LABELS);
    const live = ['open', 'in-progress'];
    const [byStatus, unassigned, overdue, high] = await Promise.all([
        Promise.all(statuses.map(s => countOf(head('tickets').eq('status', s)))),
        countOf(head('tickets').in('status', live).is('assigned_to', null)),
        countOf(head('tickets').in('status', live).lt('sla_resolution_due_at', new Date().toISOString())),
        countOf(head('tickets').in('status', live).eq('priority', 'high'))
    ]);
    const counts = Object.fromEntries(statuses.map((s, i) => [s, byStatus[i]]));
    return {
        open: counts.open + counts['in-progress'], unassigned, overdue, high,
        byStatus: statuses.map((s, i) => ({ label: TICKET_STATUS_LABELS[s], value: byStatus[i] }))
    };
}

async function subscriptions() {
    const { data, error } = await supabase.rpc('admin_list_subscriptions');
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    const byStatus = {};
    const byPlan = {};
    let expiring = 0;
    for (const s of rows) {
        byStatus[s.status] = (byStatus[s.status] || 0) + 1;
        if (s.is_active) {
            const plan = s.plan_name_ar || s.plan || '—';
            byPlan[plan] = (byPlan[plan] || 0) + 1;
            if ((s.days_remaining ?? 99) <= 7) expiring += 1;
        }
    }
    return {
        active: rows.filter(s => s.is_active).length, expiring,
        byStatus: Object.keys(SUB_STATUS_LABELS).map(k => ({ label: SUB_STATUS_LABELS[k], value: byStatus[k] || 0 })),
        byPlan: Object.entries(byPlan).map(([label, value]) => ({ label, value, tone: '' }))
    };
}

async function activity() {
    const days = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let i = 13; i >= 0; i -= 1) {
        const from = new Date(today.getTime() - i * 864e5);
        days.push({ from, to: new Date(from.getTime() + 864e5) });
    }
    const counts = await Promise.all(days.map(d => countOf(head('activity_logs')
        .gte('created_at', d.from.toISOString()).lt('created_at', d.to.toISOString()))));
    return days.map((d, i) => ({
        label: d.from.toLocaleDateString('ar-EG', { weekday: 'short', day: 'numeric', month: 'numeric' }),
        value: counts[i]
    }));
}

/** عدد الشركات: جدول companies لا تقرؤه سياسة المالك كاملًا (صاحب الشركة وأعضاؤها فقط)، فالمصدر دليل العملاء. */
async function companies() {
    const { data, error } = await supabase.rpc('admin_customer_filter_options');
    if (error) throw error;
    return Array.isArray(data?.companies) ? data.companies.length : null;
}

const settle = (p) => p.then(value => ({ value }), error => ({ error: error?.message || String(error) }));

const C = { blue: '#1d6fe0', violet: '#7c5cd6', teal: '#0d9488', green: '#16a34a', amber: '#d97706', rose: '#e11d48' };
const dash = (v) => (v === null || v === undefined ? '—' : num(v));

async function render() {
    $('statsRefresh').disabled = true;
    const [acc, tix, subs, act, comp] = await Promise.all(
        [accounts(), tickets(), subscriptions(), activity(), companies()].map(settle));
    const S = window.Mad3oomStats;
    const actSeries = act.value ? act.value.map(d => d.value) : null;
    const actTotal = actSeries ? actSeries.reduce((a, b) => a + b, 0) : null;
    // مقارنة حقيقية من السلسلة نفسها: آخر 7 أيام مقابل السبعة التي قبلها.
    let actDelta = null;
    if (actSeries && actSeries.length === 14) {
        const prev = actSeries.slice(0, 7).reduce((a, b) => a + b, 0);
        const last = actSeries.slice(7).reduce((a, b) => a + b, 0);
        if (prev > 0) {
            const pct = Math.round((last - prev) / prev * 100);
            actDelta = { delta: `${Math.abs(pct)}% عن الأسبوع السابق`, deltaUp: pct >= 0 };
        }
    }

    // البطاقات الكبيرة: sparkline للنشاط فقط — السلسلة اليومية الحقيقية الوحيدة
    // التي تجلبها الصفحة؛ بقية المؤشرات أعداد لحظية بلا سلسلة فلا خط مخترع لها.
    $('statsKpis').innerHTML = [
        S.kpiCard({
            label: 'الحسابات', icon: 'users', color: C.blue, unit: 'حساب',
            value: acc.value ? num(acc.value.total) : '—',
            delta: acc.value?.fresh ? `${num(acc.value.fresh)} حساب جديد آخر 30 يومًا` : null, deltaUp: true
        }),
        S.kpiCard({
            label: 'اشتراكات فعّالة', icon: 'crown', color: C.violet, unit: 'اشتراك',
            value: subs.value ? num(subs.value.active) : '—',
            delta: subs.value?.expiring ? `${num(subs.value.expiring)} تنتهي خلال 7 أيام` : null, deltaUp: false
        }),
        S.kpiCard({
            label: 'تذاكر مفتوحة', icon: 'ticket', color: C.teal, unit: 'تذكرة',
            value: tix.value ? num(tix.value.open) : '—',
            delta: tix.value?.overdue ? `${num(tix.value.overdue)} متأخرة عن موعد الحل` : null, deltaUp: false
        }),
        S.kpiCard({
            label: 'أحداث النشاط — 14 يومًا', icon: 'activity', color: C.green, unit: 'حدث',
            value: dash(actTotal), spark: actSeries || undefined, ...(actDelta || {})
        })
    ].join('');

    const resolved = tix.value?.byStatus.find(s => s.label === TICKET_STATUS_LABELS.resolved)?.value;
    $('statsSmall').innerHTML = [
        S.kpiCard({ label: 'الشركات', icon: 'building', color: C.blue, unit: 'شركة', value: dash(comp.value) }),
        S.kpiCard({ label: 'حسابات جديدة (30 يومًا)', icon: 'users', color: C.teal, unit: 'حساب', value: acc.value ? num(acc.value.fresh) : '—' }),
        S.kpiCard({ label: 'عليها قيد حظر', icon: 'shield', color: acc.value?.restricted ? C.amber : C.green, unit: 'حساب', value: acc.value ? num(acc.value.restricted) : '—' }),
        S.kpiCard({ label: 'تنتهي خلال 7 أيام', icon: 'calendar', color: subs.value?.expiring ? C.amber : C.green, unit: 'اشتراك', value: subs.value ? num(subs.value.expiring) : '—' }),
        S.kpiCard({ label: 'تذاكر غير مسندة', icon: 'inbox', color: C.violet, unit: 'تذكرة', value: tix.value ? num(tix.value.unassigned) : '—' }),
        S.kpiCard({ label: 'أولوية عالية مفتوحة', icon: 'alert', color: tix.value?.high ? C.rose : C.green, unit: 'تذكرة', value: tix.value ? num(tix.value.high) : '—' }),
        S.kpiCard({ label: 'متأخرة عن موعد الحل', icon: 'clock', color: tix.value?.overdue ? C.rose : C.green, unit: 'تذكرة', value: tix.value ? num(tix.value.overdue) : '—' }),
        S.kpiCard({ label: 'تذاكر محلولة', icon: 'check', color: C.green, unit: 'تذكرة', value: dash(resolved) })
    ].join('');

    // القمع من الأعداد الحقيقية نفسها: حسابات ثم شركات ثم اشتراكات فعّالة.
    if (acc.value && subs.value && comp.value !== null && comp.value !== undefined) {
        const stages = [
            { label: 'الحسابات', value: acc.value.total },
            { label: 'الشركات', value: comp.value },
            { label: 'اشتراكات فعّالة', short: 'فعّالة', value: subs.value.active }
        ];
        const legend = stages.map(s => {
            const pct = stages[0].value ? (s.value / stages[0].value * 100) : 0;
            return `<div><b>${pct % 1 ? pct.toFixed(1) : pct.toFixed(0)}%</b> ${esc(s.label)} — ${esc(num(s.value))}</div>`;
        }).join('');
        $('statsFunnel').innerHTML = `<div class="md-funnel-legend">${legend}</div>${S.funnel(stages.map(s => ({ label: s.short || s.label, value: s.value })), C.teal)}`;
    } else {
        $('statsFunnel').innerHTML = errorBlock(acc.error || subs.error || comp.error || 'تعذّرت قراءة أحد مصادر القمع.');
    }

    $('statsRoles').innerHTML = acc.error ? errorBlock(acc.error) : bars(acc.value.byRole);
    $('statsTickets').innerHTML = tix.error ? errorBlock(tix.error) : `${bars(tix.value.byStatus)}
        <p class="panel-subtitle owner-status-line">غير مسندة: ${esc(num(tix.value.unassigned))} · أولوية عالية مفتوحة: ${esc(num(tix.value.high))}
        · <a href="/owner/tickets.html">فتح التذاكر</a></p>`;
    $('statsSubs').innerHTML = subs.error ? errorBlock(subs.error) : `${bars(subs.value.byStatus)}
        ${subs.value.byPlan.length ? `<h3 class="owner-subsection-label">الفعّالة حسب الباقة</h3>${bars(subs.value.byPlan)}` : ''}`;
    $('statsActivity').innerHTML = act.error ? errorBlock(act.error)
        : `${S.trend(act.value.map(d => ({ label: d.label.split(' ').pop(), value: d.value })), C.green, (n) => num(n))}
           <details><summary>القيم اليومية</summary><div class="md-funnel-legend">${act.value.map(d => `<div><b>${esc(num(d.value))}</b> ${esc(d.label)}</div>`).join('')}</div></details>`;
    $('statsUpdated').textContent = `آخر تحديث: ${when(new Date())}`;
    $('statsRefresh').disabled = false;
}

(async function init() {
    if (!await bootOwnerPage()) return;
    $('statsRefresh').addEventListener('click', render);
    render();
})();
