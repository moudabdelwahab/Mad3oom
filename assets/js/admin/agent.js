/**
 * Agent Admin Page Logic
 * --------------------------------------------------------
 * منطق صفحة /admin/agent.html (إدارة وكلاء الذكاء الاصطناعي).
 * كل عمليات القراءة/الكتابة تمر عبر agent-service.js (والتي بدورها
 * تستدعي Edge Function باسم agent-manager، مع سقوط تلقائي على
 * تخزين محلي لو الدالة لسه غير منشورة على السيرفر).
 *
 * ===================== إصلاحات هذه المراجعة =====================
 * - last_error المخزّن في ai_agents لم يكن يظهر في أي مكان بالواجهة رغم أن
 *   agent-manager يحفظه فعليًا عند فشل start/stop/restart. أضفنا عرضه في
 *   كرت الوكيل (لما تكون الحالة "خطأ") وفي تبويب "الحالة والأداء".
 * - إضافة حقل health_check_interval (عمود موجود في القاعدة لم يكن له أي
 *   عنصر إدخال في الواجهة، فكان دائمًا يأخذ القيمة الافتراضية 30 فقط).
 */

import {
    callAgentManager, isUsingLocalFallback, fetchAgentMetrics,
    AGENT_RESOURCES, AGENT_PERMISSIONS, AGENT_STATUS_LABELS,
} from '/agent-service.js';
import * as modalA11y from '/assets/js/admin/modal-a11y.js';
import {
    hasDirectEndpoint, isEndpointLessAgent,
    NO_ENDPOINT_MESSAGE, NO_ENDPOINT_CARD_NOTE,
} from '/assets/js/admin/agent-connection-state.js';

let agentsCache = [];
let currentAgentId = null; // null = إنشاء وكيل جديد
let pendingDeleteId = null; // الوكيل بانتظار تأكيد الحذف في نافذة التأكيد
let envVars = []; // {key, value, is_secret}
let initialized = false;

// مقاييس الكروت (FEATURE 2): Hermes + Northflank، تُجلب من agent-manager.
// cardMetrics: id → { state: 'loading'|'ready'|'error', data?, fetchedAt? }
// الخنق: Northflank لا يُسأل أسرع من مرة كل 60 ثانية لكل وكيل — التحديث
// اليدوي داخل النافذة يُتجاهل (والزر يُعطَّل) ويُعرض وقت آخر تحديث.
let cardMetrics = {};
let metricsInFlight = new Set();
const METRICS_MIN_INTERVAL_MS = 60_000;
const NORTHFLANK_HINT = 'يُفعّل عند إدخال توكن Northflank';

export async function initAgentAdminPage() {
    if (initialized) { loadAgents(); return; } // إعادة تحميل فقط لو استُدعيت مرة تانية
    initialized = true;
    modalA11y.init(); // حبس التركيز داخل النوافذ وقفل تمرير الخلفية — نفس نمط mcp.js

    bindStaticEvents();

    const usingLocal = await isUsingLocalFallback();
    if (usingLocal) {
        document.getElementById('backendNotice').style.display = 'flex';
    }

    loadAgents();
}

/* ================= تحميل وعرض الوكلاء ================= */
async function loadAgents() {
    try {
        const result = await callAgentManager('list');
        agentsCache = result.agents || [];
        renderAgents();
        renderDashboardStats();
    } catch (err) {
        toast(err.message, 'error');
        agentsCache = [];
        renderAgents();
    }
}

function renderDashboardStats() {
    const total = agentsCache.length;
    const active = agentsCache.filter(a => a.status === 'running').length;
    const stopped = agentsCache.filter(a => a.status === 'stopped' || !a.enabled).length;
    const errored = agentsCache.filter(a => a.status === 'error').length;
    document.getElementById('statTotal').textContent = total;
    document.getElementById('statActive').textContent = active;
    document.getElementById('statStopped').textContent = stopped;
    const statSystemEl = document.getElementById('statSystem');
    statSystemEl.innerHTML = errored > 0 ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M12 4 2.8 20h18.4Z"/><path d="M12 10v4.5M12 17.4v.1"/></svg> ' + errored + ' بحالة خطأ' : (total === 0 ? 'لا يوجد وكلاء' : 'مستقر');
    statSystemEl.style.color = errored > 0 ? 'var(--color-danger)' : 'var(--color-success)';
    document.getElementById('statTasks').textContent = '—'; // Runtime metric — تُجمّع لاحقاً من status لكل وكيل نشط
}

function renderAgents(filter = '') {
    const grid = document.getElementById('agentsGrid');
    const list = agentsCache.filter(a => (a.name || '').toLowerCase().includes(filter.toLowerCase()));
    if (list.length === 0) {
        grid.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 9h6v6H9z"/></svg>
        <h3>لا يوجد وكلاء بعد</h3>
        <p>ابدأ بإضافة أول وكيل ذكاء اصطناعي في مدعوم.</p>
      </div>`;
        return;
    }
    grid.innerHTML = list.map(agentCardHTML).join('');
    grid.querySelectorAll('[data-open-agent]').forEach(el => el.addEventListener('click', () => openAgentModal(el.dataset.openAgent)));
    grid.querySelectorAll('[data-quick-act]').forEach(el => el.addEventListener('click', (e) => {
        e.stopPropagation();
        quickAction(el.dataset.quickAct, el.dataset.agentId);
    }));
    // زر تحديث المقاييس داخل الكرت: نقرته لا تفتح نافذة الإعدادات.
    grid.querySelectorAll('[data-refresh-metrics]').forEach(el => el.addEventListener('click', (e) => {
        e.stopPropagation();
        refreshCardMetrics(el.dataset.refreshMetrics);
    }));
    loadCardMetrics(list);
}

function agentCardHTML(a) {
    const statusClass = a.enabled ? (a.status || 'unknown') : 'disabled';
    const statusLabel = a.enabled ? (AGENT_STATUS_LABELS[a.status] || a.status) : 'معطّل';
    const initial = (a.name || '?').trim().charAt(0).toUpperCase();
    const heartbeat = a.last_heartbeat ? timeAgo(a.last_heartbeat) : '—';
    // إظهار سبب الخطأ لو الوكيل واقف بسببه — last_error كان مخزّناً بدون أي عرض له
    const errorNote = (a.status === 'error' && a.last_error)
        ? `<div class="meta-row" style="color:var(--color-danger);"><span title="${escapeAttr(a.last_error)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M12 4 2.8 20h18.4Z"/><path d="M12 10v4.5M12 17.4v.1"/></svg> ${escapeHtml(truncate(a.last_error, 70))}</span></div>`
        : '';
    // وكيل بلا endpoint (مثل Muse عبر MCP) ليس معطّلاً ولا مخطئاً — حالته
    // تُدار من خارج مدعوم، فنوضّح ذلك في الكرت بدل تركه بلا تفسير.
    const noEndpointNote = isEndpointLessAgent(a)
        ? `<div class="meta-row"><span>${NO_ENDPOINT_CARD_NOTE}</span></div>`
        : '';
    return `
  <div class="agent-card" data-open-agent="${a.id}">
    <div class="head">
      <div class="agent-id">
        <div class="agent-avatar">${initial}</div>
        <div style="min-width:0">
          <div class="agent-name">${escapeHtml(a.name)}</div>
          <div class="agent-type">${escapeHtml(a.type || '')} ${a.version ? '· v' + escapeHtml(a.version) : ''}</div>
        </div>
      </div>
      <span class="pill ${statusClass}"><span class="dot"></span>${statusLabel}</span>
    </div>
    ${a.description ? `<div class="agent-desc">${escapeHtml(a.description)}</div>` : ''}
    ${metricsRowHTML(a)}
    ${metricsDetailsHTML(a)}
    <div class="meta-row"><span>آخر Heartbeat: ${heartbeat}</span></div>
    ${noEndpointNote}
    ${errorNote}
    <div class="card-actions">
      <button class="btn btn-outline btn-sm" data-open-agent="${a.id}">الإعدادات</button>
      <button class="btn btn-outline btn-sm icon-only" data-quick-act="start" data-agent-id="${a.id}" title="تشغيل"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;flex:none"><path d="m7 4.5 13 7.5-13 7.5Z"/></svg></button>
      <button class="btn btn-outline btn-sm icon-only" data-quick-act="stop" data-agent-id="${a.id}" title="إيقاف"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;flex:none"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg></button>
      <button class="btn btn-outline btn-sm icon-only" data-quick-act="restart" data-agent-id="${a.id}" title="إعادة تشغيل"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;flex:none"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 3v4h-4"/></svg></button>
      <button class="btn btn-outline btn-sm icon-only" data-quick-act="delete" data-agent-id="${a.id}" title="حذف الوكيل" style="color:var(--color-danger);"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13"/></svg></button>
    </div>
  </div>`;
}

/* ================= مقاييس الكرت (Hermes + Northflank) ================= */
// المقاييس تُجلب تلقائيًا لوكلاء Hermes بمفتاح مخزَّن فقط
// (api_key_last4 موجود) — وكيل بلا مفتاح أو من نوع آخر لا يُنادى إطلاقًا.
function isMetricsEligible(a) {
    return a?.type === 'hermes' && !!a?.api_key_last4;
}

// صف المقاييس الأربع في الكرت: CPU/RAM/Uptime من Northflank (أو "—" مع
// تلميح التفعيل)، والمهام النشطة من Hermes. يُعاد رسمه عند كل تغيير حالة.
function metricsRowHTML(a) {
    const entry = cardMetrics[a.id];
    const h = entry?.state === 'ready' ? entry.data?.hermes : null;
    const nf = entry?.state === 'ready' ? entry.data?.northflank : null;
    const loading = entry?.state === 'loading' || (!entry && isMetricsEligible(a));
    const tasks = loading ? '…' : (h?.active_runs ?? '—');
    const cpu = loading ? '…' : (nf?.cpu_percent != null ? `${nf.cpu_percent}%` : '—');
    const ram = loading ? '…' : (nf?.memory_percent != null ? `${nf.memory_percent}%` : '—');
    const uptime = loading ? '…' : (nf?.uptime_seconds != null ? formatUptime(nf.uptime_seconds) : '—');
    return `
    <div class="metrics-row" data-metrics-row="${a.id}">
      <div class="metric${nf?.cpu_percent != null ? '' : ' na'}" title="${NORTHFLANK_HINT}"><b>${cpu}</b><span>CPU</span></div>
      <div class="metric${nf?.memory_percent != null ? '' : ' na'}" title="${NORTHFLANK_HINT}"><b>${ram}</b><span>RAM</span></div>
      <div class="metric${nf?.uptime_seconds != null ? '' : ' na'}" title="${NORTHFLANK_HINT}"><b>${uptime}</b><span>Uptime</span></div>
      <div class="metric${h?.active_runs != null ? '' : ' na'}"><b>${tasks}</b><span>المهام</span></div>
    </div>`;
}

// قسم المقاييس الموسَّع تحت صف الكرت — لوكلاء Hermes بمفتاح فقط؛ غيرهم
// يبقى صفهم الأربع كما هو بلا قسم إضافي.
function metricsDetailsHTML(a) {
    if (!isMetricsEligible(a)) return '';
    const entry = cardMetrics[a.id];
    const state = entry?.state || 'loading'; // بلا إدخال بعد: التحميل التلقائي وشيك
    if (state === 'loading') {
        return `<div class="metrics-details" data-metrics-for="${a.id}"><p class="metrics-note">جاري تحميل المقاييس…</p></div>`;
    }
    if (state === 'error') {
        return `<div class="metrics-details" data-metrics-for="${a.id}">
      <p class="metrics-note">تعذّر تحميل المقاييس</p>
      ${metricsRefreshHTML(a.id, entry)}
    </div>`;
    }
    const h = entry.data?.hermes || {};
    const nf = entry.data?.northflank || {};
    const fmt = (v) => (v == null ? '—' : String(v));
    const healthNote = h.available === false
        ? `<p class="metrics-note">حالة Hermes غير متاحة حالياً — الأرقام أدناه من الوظائف والجلسات فقط.</p>`
        : '';
    const nfNote = nf.configured
        ? (nf.error
            ? `<p class="metrics-note">${escapeHtml(nf.error)}</p>`
            : `<p class="metrics-note">الذاكرة: ${fmt(nf.memory_mb)}MB · المعالج: ${fmt(nf.cpu_vcpu)} vCPU${nf.service_status?.status ? ` · الحالة: ${escapeHtml(nf.service_status.status)}` : ''}</p>`)
        : `<p class="metrics-note">CPU / RAM / مدة التشغيل: — (${NORTHFLANK_HINT})</p>`;
    return `<div class="metrics-details" data-metrics-for="${a.id}">
      <div class="metrics-row">
        <div class="metric"><b>${fmt(h.active_runs)}</b><span>المهام النشطة</span></div>
        <div class="metric"><b>${fmt(h.stored_runs)}</b><span>المهام المحفوظة</span></div>
        <div class="metric"><b>${fmt(h.jobs_count)}</b><span>الوظائف</span></div>
        <div class="metric"><b>${fmt(h.sessions_count)}</b><span>الجلسات</span></div>
      </div>
      <div class="metrics-row">
        <div class="metric"><b>${fmt(h.requests_today)}</b><span>طلبات اليوم</span></div>
        <div class="metric"><b>${fmt(h.messages_today)}</b><span>رسائل اليوم</span></div>
        <div class="metric"><b>${fmt(h.tokens_today)}</b><span>توكنات اليوم</span></div>
        <div class="metric"><b>${h.latency_p95_ms != null ? `${h.latency_p95_ms}ms` : '—'}</b><span>زمن الاستجابة p95</span></div>
      </div>
      <div class="metrics-row">
        <div class="metric"><b>${fmt(h.active_agents)}</b><span>الوكلاء النشطون</span></div>
        <div class="metric"><b>${escapeHtml(fmt(h.gateway_state))}</b><span>حالة البوابة</span></div>
        <div class="metric"><b>${escapeHtml(fmt(h.version))}</b><span>الإصدار</span></div>
        <div class="metric"><b>${fmt(h.sessions_messages)} / ${fmt(h.sessions_tool_calls)}</b><span>رسائل / أدوات الجلسات</span></div>
      </div>
      ${healthNote}
      ${nfNote}
      ${metricsRefreshHTML(a.id, entry)}
    </div>`;
}

// زر التحديث اليدوي + وقت آخر تحديث. داخل نافذة الـ 60 ثانية الزر معطَّل
// (الخنق: Northflank لا يُسأل أسرع من ذلك).
function metricsRefreshHTML(id, entry) {
    const last = entry?.fetchedAt;
    const throttled = last && (Date.now() - last < METRICS_MIN_INTERVAL_MS);
    const lastText = last ? `آخر تحديث: ${new Date(last).toLocaleTimeString('ar-EG')}` : '';
    return `<div class="card-actions">
      <button class="btn btn-outline btn-sm" data-refresh-metrics="${id}" ${throttled ? 'disabled' : ''} title="${throttled ? 'تُحدَّث المقاييس مرة كل دقيقة كحد أقصى' : 'تحديث المقاييس'}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 3v4h-4"/></svg> تحديث المقاييس</button>
      ${lastText ? `<span class="hint">${lastText}</span>` : ''}
    </div>`;
}

// تحميل مقاييس الكروت: نداء واحد لكل وكيل في كل تحميل — وكيل في الذاكرة
// أو قيد الجلب لا يُعاد نداؤه. الفشل حالة محايدة في الكرت، لا يكسر القائمة.
function loadCardMetrics(agents) {
    for (const a of agents) {
        if (!isMetricsEligible(a)) continue;
        if (cardMetrics[a.id] || metricsInFlight.has(a.id)) continue;
        metricsInFlight.add(a.id);
        cardMetrics[a.id] = { state: 'loading' };
        updateCardMetricsDOM(a.id);
        fetchAgentMetrics(a.id).then((result) => {
            const ok = result?.ok && result?.hermes;
            cardMetrics[a.id] = ok
                ? { state: 'ready', data: result, fetchedAt: Date.now() }
                : { state: 'error', data: result, fetchedAt: Date.now() };
        }).catch(() => {
            cardMetrics[a.id] = { state: 'error', fetchedAt: Date.now() };
        }).finally(() => {
            metricsInFlight.delete(a.id);
            updateCardMetricsDOM(a.id);
            // إعادة رسم بعد نافذة الخنق حتى يُفعَّل زر التحديث من جديد.
            setTimeout(() => updateCardMetricsDOM(a.id), METRICS_MIN_INTERVAL_MS);
        });
    }
}

// تحديث يدوي لكرت واحد — يُتجاهل داخل نافذة الـ 60 ثانية (خنق Northflank).
function refreshCardMetrics(id) {
    const agent = agentsCache.find((x) => x.id === id);
    if (!agent || metricsInFlight.has(id)) return;
    const last = cardMetrics[id]?.fetchedAt;
    if (last && Date.now() - last < METRICS_MIN_INTERVAL_MS) {
        toast('المقاييس تُحدَّث مرة كل دقيقة كحد أقصى — انتظر قليلاً', 'info');
        return;
    }
    delete cardMetrics[id];
    loadCardMetrics([agent]);
}

// يعيد رسم صف المقاييس وقسمها في الكرت فقط — بلا إعادة رسم الشبكة كلها
// (حتى لا يضيع تمرير الصفحة أو نص البحث).
function updateCardMetricsDOM(id) {
    const agent = agentsCache.find((x) => x.id === id);
    const card = document.querySelector(`.agent-card[data-open-agent="${id}"]`);
    if (!agent || !card) return;
    const row = card.querySelector('.metrics-row');
    if (row) row.outerHTML = metricsRowHTML(agent);
    const details = card.querySelector('[data-metrics-for]');
    const fresh = metricsDetailsHTML(agent);
    if (details) {
        if (fresh) details.outerHTML = fresh;
        else details.remove();
    } else if (fresh) {
        const rowEl = card.querySelector('.metrics-row');
        if (rowEl) rowEl.insertAdjacentHTML('afterend', fresh);
    }
    // زر التحديث مستبدَل مع القسم، فيُربط من جديد (مع إيقاف الفقاعة حتى
    // لا تفتح نقرته نافذة الإعدادات).
    card.querySelectorAll('[data-refresh-metrics]').forEach((el) => el.addEventListener('click', (e) => {
        e.stopPropagation();
        refreshCardMetrics(el.dataset.refreshMetrics);
    }));
}

function formatUptime(totalSeconds) {
    const s = Math.floor(totalSeconds);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

async function quickAction(action, id) {
    // الحذف لا ينفَّذ مباشرة من الكرت — يمر بنافذة تأكيد تعرض اسم الوكيل.
    if (action === 'delete') { openDeleteConfirm(id); return; }
    // تشغيل/إيقاف/إعادة تشغيل وكيل بلا endpoint لا معنى لها من هنا: لا يوجد
    // اتصال مباشر يتحكم فيه، والنداء كان يرجع أصلاً كخطأ أحمر. نعرض الحالة
    // كمعلومة محايدة ونتخطّى النداء — إلا في الوضع المحلي التجريبي حيث
    // start/stop محاكاة لتغيير الحالة فقط ولا تحتاج endpoint أصلاً.
    const agent = agentsCache.find(a => a.id === id);
    if (agent && isEndpointLessAgent(agent) && !(await isUsingLocalFallback())) {
        toast(NO_ENDPOINT_MESSAGE, 'info');
        return;
    }
    try {
        toast('جاري التنفيذ...', 'info');
        const result = await callAgentManager(action, { id });
        if (result.ok === false) throw new Error(result.error || 'فشل الإجراء');
        toast('تم التنفيذ بنجاح', 'success');
        loadAgents();
    } catch (err) {
        toast(err.message, 'error');
    }
}

/* ================= ربط الأحداث الثابتة (مرة واحدة) ================= */
function bindStaticEvents() {
    document.getElementById('btnAddAgent').addEventListener('click', () => openAgentModal(null));
    document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
    document.getElementById('btnCancelModal').addEventListener('click', closeModal);
    document.getElementById('agentModal').addEventListener('click', (e) => { if (e.target.id === 'agentModal') closeModal(); });

    document.getElementById('modalTabs').addEventListener('click', (e) => {
        const btn = e.target.closest('.tab-btn');
        if (!btn) return;
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.querySelector(`.tab-panel[data-panel="${btn.dataset.tab}"]`).classList.add('active');
        // التبويبات التسعة أعرض من النافذة فشريطها قابل للتمرير — نضمن أن
        // التبويب النشط ظاهر دائماً بدل أن يبقى مخفياً خارج الشاشة.
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (btn.dataset.tab === 'status' && currentAgentId) refreshLiveStatus();
        if (btn.dataset.tab === 'logs' && currentAgentId) loadLogs();
    });

    document.getElementById('btnAddEnvVar').addEventListener('click', () => {
        envVars.push({ key: '', value: '', is_secret: false });
        renderEnvVars();
    });

    document.getElementById('btnRefreshStatus').addEventListener('click', refreshLiveStatus);
    document.getElementById('btnLoadLogs').addEventListener('click', loadLogs);
    document.getElementById('btnDownloadLogs').addEventListener('click', () => downloadLogsAsFile());

    document.querySelector('.actions-grid')?.addEventListener('click', handleActionTileClick);
    document.getElementById('btnSaveAgent').addEventListener('click', handleSaveAgent);
    document.getElementById('searchInput').addEventListener('input', (e) => renderAgents(e.target.value));

    // تبويب التشغيل يخص العمليات المحلية فقط — يظهر/يختفي مع نوع الاتصال.
    document.getElementById('fConnectionType').addEventListener('change', updateRuntimeTabVisibility);

    // تحديد الكل / إلغاء التحديد في شبكتي الموارد والصلاحيات.
    document.querySelectorAll('[data-check-all]').forEach(btn => btn.addEventListener('click', () => setAllChecked(btn.dataset.checkAll, true)));
    document.querySelectorAll('[data-check-none]').forEach(btn => btn.addEventListener('click', () => setAllChecked(btn.dataset.checkNone, false)));

    // نافذة تأكيد الحذف (تُفتح فوق نافذة الإعدادات، فإغلاقها يعيد التركيز إليها).
    document.getElementById('btnCancelDelete').addEventListener('click', closeDeleteConfirm);
    document.getElementById('deleteConfirmCloseBtn').addEventListener('click', closeDeleteConfirm);
    document.getElementById('deleteConfirmModal').addEventListener('click', (e) => { if (e.target.id === 'deleteConfirmModal') closeDeleteConfirm(); });
    document.getElementById('btnConfirmDelete').addEventListener('click', confirmDeleteAgent);

    // Escape يغلق نافذة التأكيد أولاً، ثم نافذة الإعدادات.
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (document.getElementById('deleteConfirmModal').classList.contains('open')) closeDeleteConfirm();
        else if (document.getElementById('agentModal').classList.contains('open')) closeModal();
    });
}

/* ================= المودال: فتح/إغلاق ================= */
function closeModal() {
    document.getElementById('agentModal').classList.remove('open');
}

function openAgentModal(agentId) {
    currentAgentId = agentId;
    const isEdit = !!agentId;
    document.getElementById('modalTitle').textContent = isEdit ? 'إعدادات الوكيل' : 'إضافة وكيل جديد';
    document.querySelectorAll('.edit-only').forEach(el => el.style.display = isEdit ? '' : 'none');
    document.querySelectorAll('.tab-btn')[0].click(); // ارجع دايماً لأول تاب

    const agent = isEdit ? agentsCache.find(a => a.id === agentId) : null;

    document.getElementById('fName').value = agent?.name || '';
    document.getElementById('fSlug').value = agent?.slug || '';
    document.getElementById('fSlug').disabled = isEdit; // الـ slug ثابت بعد الإنشاء
    document.getElementById('fDescription').value = agent?.description || '';
    document.getElementById('fType').value = agent?.type || '';
    document.getElementById('fVersion').value = agent?.version || '';
    document.getElementById('fStatusReadonly').value = agent ? (AGENT_STATUS_LABELS[agent.status] || agent.status) : 'لم يُنشأ بعد';
    document.getElementById('fEnabled').checked = agent ? !!agent.enabled : true;
    document.getElementById('fAutoStart').checked = !!agent?.auto_start;
    document.getElementById('fAutoRestart').checked = !!agent?.auto_restart;

    document.getElementById('fConnectionType').value = agent?.connection_type || 'http';
    document.getElementById('fProtocol').value = agent?.protocol || '';
    document.getElementById('fPort').value = agent?.port ?? '';
    document.getElementById('fHost').value = agent?.host || '';
    document.getElementById('fEndpoint').value = agent?.endpoint || '';
    document.getElementById('fHealthEndpoint').value = agent?.health_endpoint || '';
    document.getElementById('fApiKey').value = '';
    document.getElementById('fApiKey').placeholder = agent?.api_key_last4 ? `•••• ${agent.api_key_last4} — اتركه فارغاً للإبقاء عليه` : 'اتركه فارغاً إن لم تحتاج الي مفتاح API';
    // توكن Northflank: نفس نمط API Key — لا يُعاد تعبئته أبدًا، وتلميح last4
    // فقط لو مخزَّن. الحقل قد يغيب في نسخة قديمة من الصفحة، فالحارس `if`
    // يمنع كسر فتح النافذة.
    const nfField = document.getElementById('fNorthflankToken');
    if (nfField) {
        nfField.value = '';
        nfField.placeholder = agent?.northflank_token_last4 ? `•••• ${agent.northflank_token_last4} — اتركه فارغاً للإبقاء عليه` : 'اتركه فارغاً إن لم تحتاج توكن Northflank';
    }
    document.getElementById('fTimeout').value = agent?.timeout_ms ?? 10000;
    document.getElementById('fRetryCount').value = agent?.retry_count ?? 3;
    document.getElementById('fRetryDelay').value = agent?.retry_delay_ms ?? 2000;
    document.getElementById('fHealthCheckInterval').value = agent?.health_check_interval ?? 30;

    document.getElementById('fExecutable').value = agent?.executable || '';
    document.getElementById('fWorkingDir').value = agent?.working_directory || '';
    document.getElementById('fCmdStart').value = agent?.command_start || '';
    document.getElementById('fCmdStop').value = agent?.command_stop || '';
    document.getElementById('fCmdRestart').value = agent?.command_restart || '';

    renderCheckboxGrid('resourcesGrid', AGENT_RESOURCES, agent?.resources || []);
    renderCheckboxGrid('permissionsGrid', AGENT_PERMISSIONS, agent?.permissions || []);

    envVars = Array.isArray(agent?.environment_variables) ? JSON.parse(JSON.stringify(agent.environment_variables)) : [];
    renderEnvVars();

    // تصفير تابات الحالة/السجلات
    document.getElementById('logsBox').innerHTML = `<div class="log-line info"><span class="ts">—</span><span class="lvl">INFO</span><span>اضغط "تحديث" لجلب السجلات من الوكيل.</span></div>`;
    ['mCpu', 'mRam', 'mUptime', 'mQueue', 'mLatency', 'mHeartbeat'].forEach(id => document.getElementById(id).textContent = '—');
    renderLastErrorNote(agent?.last_error || null);

    // تبويب التشغيل يظهر فقط للعمليات المحلية (process/stdio).
    updateRuntimeTabVisibility();

    // وكيل بلا endpoint: الحالة والسجلات لا تُفحص من هنا أصلاً، فنوضّح ذلك
    // في التبويب نفسه ونعطّل زر التحديث بدل أن يرجع خطأً أحمر.
    const noEndpoint = agent ? isEndpointLessAgent(agent) : false;
    document.getElementById('noEndpointNote').hidden = !noEndpoint;
    const refreshBtn = document.getElementById('btnRefreshStatus');
    refreshBtn.disabled = noEndpoint;
    refreshBtn.title = noEndpoint ? NO_ENDPOINT_MESSAGE : '';

    document.getElementById('agentModal').classList.add('open');
}

// تبويب «التشغيل» (executable وأوامر البدء/الإيقاف) يخص الوكلاء المُدارين
// كعمليات محلية فقط. لوكيل HTTP بعيد الحقول دي بلا معنى، فإخفاء التبويب
// يختصر النافذة من 9 تبويبات ويمنع تعبئة حقول لا تُستخدم أبداً.
function updateRuntimeTabVisibility() {
    const type = document.getElementById('fConnectionType').value;
    const btn = document.querySelector('.tab-btn[data-tab="runtime"]');
    const show = type === 'process' || type === 'stdio';
    btn.style.display = show ? '' : 'none';
    if (!show && btn.classList.contains('active')) {
        document.querySelector('.tab-btn[data-tab="general"]').click();
    }
}

// [إضافة] عرض last_error في تبويب "الحالة والأداء" — كان مخزّناً في القاعدة
// بدون أي مكان يعرضه للمستخدم، فما كانش في طريقة لمعرفة سبب فشل وكيل متوقّف بخطأ.
function renderLastErrorNote(lastError) {
    const container = document.getElementById('liveMetricsGrid');
    const existing = document.getElementById('lastErrorNote');
    if (existing) existing.remove();
    if (!lastError) return;
    const note = document.createElement('p');
    note.id = 'lastErrorNote';
    note.className = 'metrics-note';
    note.style.color = 'var(--color-danger)';
    note.style.gridColumn = '1 / -1';
    note.textContent = `آخر خطأ مسجّل: ${lastError}`;
    container.insertAdjacentElement('afterend', note);
}

function renderCheckboxGrid(containerId, items, selected) {
    const el = document.getElementById(containerId);
    el.innerHTML = items.map(it => `
    <label class="check-item ${selected.includes(it.key) ? 'checked' : ''}">
      <input type="checkbox" value="${it.key}" ${selected.includes(it.key) ? 'checked' : ''}>
      ${it.label}
    </label>`).join('');
    el.querySelectorAll('input').forEach(cb => cb.addEventListener('change', () => cb.closest('.check-item').classList.toggle('checked', cb.checked)));
}
function getCheckedValues(containerId) {
    return Array.from(document.querySelectorAll(`#${containerId} input:checked`)).map(i => i.value);
}

// تحديد/إلغاء كل الخيارات في شبكة موارد أو صلاحيات دفعة واحدة.
function setAllChecked(containerId, checked) {
    document.querySelectorAll(`#${containerId} input[type="checkbox"]`).forEach(cb => {
        cb.checked = checked;
        cb.closest('.check-item').classList.toggle('checked', checked);
    });
}

/* ---------- متغيرات البيئة ---------- */
function renderEnvVars() {
    const list = document.getElementById('envvarList');
    if (envVars.length === 0) {
        list.innerHTML = `<p class="hint">لا توجد متغيرات بيئة بعد.</p>`;
        return;
    }
    list.innerHTML = envVars.map((v, i) => `
    <div class="envvar-row">
      <input type="text" placeholder="KEY" value="${escapeAttr(v.key)}" data-env-idx="${i}" data-env-field="key">
      <input type="${v.is_secret ? 'password' : 'text'}" placeholder="${v.is_secret && v.value === '••••••••' ? '•••••••• (اتركه فارغاً للإبقاء عليه)' : 'VALUE'}" value="${v.is_secret && v.value === '••••••••' ? '' : escapeAttr(v.value)}" data-env-idx="${i}" data-env-field="value">
      <label class="secret-toggle"><input type="checkbox" data-env-idx="${i}" data-env-field="is_secret" ${v.is_secret ? 'checked' : ''}> سرّي</label>
      <button class="envvar-remove" data-env-remove="${i}" title="حذف">×</button>
    </div>`).join('');

    list.querySelectorAll('[data-env-field]').forEach(el => el.addEventListener('input', onEnvVarChange));
    list.querySelectorAll("[data-env-field='is_secret']").forEach(el => el.addEventListener('change', onEnvVarChange));
    list.querySelectorAll('[data-env-remove]').forEach(el => el.addEventListener('click', () => {
        envVars.splice(Number(el.dataset.envRemove), 1);
        renderEnvVars();
    }));
}
function onEnvVarChange(e) {
    const idx = Number(e.target.dataset.envIdx);
    const field = e.target.dataset.envField;
    if (field === 'is_secret') {
        envVars[idx].is_secret = e.target.checked;
        renderEnvVars(); // إعادة رسم عشان نبدّل نوع input بين text/password
    } else {
        envVars[idx][field] = e.target.value;
    }
}

/* ================= الحالة والأداء (Runtime، لا تُخزَّن) ================= */
async function refreshLiveStatus() {
    if (!currentAgentId) return;
    // وكيل بلا endpoint لا تُجلب حالته من هنا — نتخطّى النداء أصلاً بدل أن
    // يرجع خطأً أحمر عن حالة عادية (الاستثناء: الوضع المحلي التجريبي،
    // حيث رسائل الخطأ نفسها جزء من توضيح حدود الوضع).
    const agent = agentsCache.find(a => a.id === currentAgentId);
    if (agent && isEndpointLessAgent(agent) && !(await isUsingLocalFallback())) {
        toast(NO_ENDPOINT_MESSAGE, 'info');
        resetLiveMetrics();
        return;
    }
    ['mCpu', 'mRam', 'mUptime', 'mQueue', 'mLatency', 'mHeartbeat'].forEach(id => document.getElementById(id).textContent = '...');
    try {
        const result = await callAgentManager('status', { id: currentAgentId });
        if (!result.ok) { toast(result.error || 'تعذّر جلب الحالة', 'error'); resetLiveMetrics(); return; }
        const m = result.data || {};
        document.getElementById('mCpu').textContent = m.cpu != null ? `${m.cpu}%` : '—';
        document.getElementById('mRam').textContent = m.ram != null ? `${m.ram}%` : '—';
        document.getElementById('mUptime').textContent = m.uptime || '—';
        document.getElementById('mQueue').textContent = m.queue_size ?? '—';
        document.getElementById('mLatency').textContent = m.latency_ms != null ? `${m.latency_ms}ms` : '—';
        document.getElementById('mHeartbeat').textContent = 'الآن';
    } catch (err) {
        toast(err.message, 'error');
        resetLiveMetrics();
    }
}
function resetLiveMetrics() {
    ['mCpu', 'mRam', 'mUptime', 'mQueue', 'mLatency', 'mHeartbeat'].forEach(id => document.getElementById(id).textContent = '—');
}

/* ================= السجلات ================= */
async function loadLogs() {
    if (!currentAgentId) return;
    const box = document.getElementById('logsBox');
    // وكيل بلا endpoint ليست له سجلات تُجلب من هنا — نوضّح ذلك في الصندوق
    // نفسه بدل نداء يفشل.
    const agent = agentsCache.find(a => a.id === currentAgentId);
    if (agent && isEndpointLessAgent(agent) && !(await isUsingLocalFallback())) {
        box.innerHTML = `<div class="log-line info"><span class="lvl">INFO</span><span>${escapeHtml(NO_ENDPOINT_MESSAGE)}</span></div>`;
        return;
    }
    box.innerHTML = `<div class="log-line info"><span class="lvl">INFO</span><span>جاري الجلب...</span></div>`;
    try {
        const level = document.getElementById('logLevelFilter').value;
        const search = document.getElementById('logSearch').value;
        const result = await callAgentManager('logs', { id: currentAgentId, level, search, limit: 300 });
        if (!result.ok) { box.innerHTML = `<div class="log-line error"><span class="lvl">ERROR</span><span>${escapeHtml(result.error || 'تعذّر جلب السجلات')}</span></div>`; return; }
        // الوكيل لا يوفّر مسار سجلات: الرسالة نفسها
        // تُعرض كسطر INFO محايد في الصندوق، بنفس نمط رسالة بلا endpoint أعلاه.
        if (result.data?.unsupported) {
            box.innerHTML = `<div class="log-line info"><span class="lvl">INFO</span><span>${escapeHtml(result.data.message || 'السجلات غير متاحة لهذا الوكيل.')}</span></div>`;
            return;
        }
        const lines = Array.isArray(result.data) ? result.data : (result.data?.logs || []);
        if (!lines.length) { box.innerHTML = `<div class="log-line info"><span class="lvl">INFO</span><span>لا توجد سجلات مطابقة.</span></div>`; return; }
        box.innerHTML = lines.map(l => `
      <div class="log-line ${l.level || 'info'}">
        <span class="ts">${l.timestamp ? new Date(l.timestamp).toLocaleTimeString('ar-EG') : ''}</span>
        <span class="lvl">${(l.level || 'info').toUpperCase()}</span>
        <span>${escapeHtml(l.message || '')}</span>
      </div>`).join('');
    } catch (err) {
        box.innerHTML = `<div class="log-line error"><span class="lvl">ERROR</span><span>${escapeHtml(err.message)}</span></div>`;
    }
}
function downloadLogsAsFile() {
    const text = Array.from(document.querySelectorAll('#logsBox .log-line')).map(l => l.textContent.trim()).join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `agent-logs-${currentAgentId || 'new'}-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
}

/* ================= الإجراءات ================= */
async function handleActionTileClick(e) {
    const tile = e.target.closest('.action-tile');
    if (!tile || !currentAgentId) return;
    const act = tile.dataset.act;
    if (act === 'download_logs_full') return downloadLogsAsFile();
    // الحذف يمر بنافذة تأكيد تعرض اسم الوكيل — لا حذف مباشر من التبويب.
    if (act === 'delete_agent') { openDeleteConfirm(currentAgentId); return; }
    // فحص الاتصال والتحكم المباشر يحتاجان endpoint؛ وكيل بلا endpoint
    // (مثل Muse عبر MCP) لا يُفحص ولا يُتحكم فيه من هنا أصلاً.
    if (act === 'test_connection' || act === 'start' || act === 'stop' || act === 'restart') {
        const agent = agentsCache.find(a => a.id === currentAgentId);
        if (agent && isEndpointLessAgent(agent) && !(await isUsingLocalFallback())) {
            toast(NO_ENDPOINT_MESSAGE, 'info');
            return;
        }
    }
    try {
        toast('جاري التنفيذ...', 'info');
        const result = await callAgentManager(act, { id: currentAgentId });
        if (result.ok === false) throw new Error(result.error || 'فشل الإجراء');
        toast('تم التنفيذ بنجاح', 'success');
        loadAgents();
        if (act !== 'test_connection') document.getElementById('fStatusReadonly').value = 'قيد التحديث...';
    } catch (err) {
        toast(err.message, 'error');
    }
}

/* ================= حذف الوكيل ================= */
// الحذف في agent-manager حذف صف من ai_agents فقط — لا يحتاج endpoint ولا
// يتصل بالوكيل، فيعمل لوكيل بلا endpoint ولآخر وكيل في القائمة بنفس الشكل.
// نافذة التأكيد تعرض اسم الوكيل، ولو كان آخر وكيل تنبّه أن القائمة ستفرغ.
function openDeleteConfirm(agentId) {
    const agent = agentsCache.find(a => a.id === agentId);
    pendingDeleteId = agentId;
    document.getElementById('deleteConfirmText').textContent =
        `سيتم حذف الوكيل «${agent?.name || 'هذا الوكيل'}» نهائياً من مدعوم.`;
    document.getElementById('deleteConfirmLastNote').hidden = agentsCache.length !== 1;
    document.getElementById('deleteConfirmModal').classList.add('open');
}
function closeDeleteConfirm() {
    document.getElementById('deleteConfirmModal').classList.remove('open');
    pendingDeleteId = null;
}
async function confirmDeleteAgent() {
    const id = pendingDeleteId;
    if (!id) return;
    const btn = document.getElementById('btnConfirmDelete');
    btn.disabled = true; // منع النقر المزدوج أثناء الحذف
    try {
        await callAgentManager('delete', { id });
        toast('تم حذف الوكيل', 'success');
        const wasOpen = currentAgentId === id;
        closeDeleteConfirm();
        if (wasOpen) { currentAgentId = null; closeModal(); }
        loadAgents();
    } catch (err) {
        toast(err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

/* ================= الحفظ (إنشاء/تعديل) ================= */
async function handleSaveAgent() {
    const payload = {
        name: document.getElementById('fName').value.trim(),
        slug: document.getElementById('fSlug').value.trim(),
        description: document.getElementById('fDescription').value.trim() || null,
        type: document.getElementById('fType').value.trim() || 'custom',
        version: document.getElementById('fVersion').value.trim() || null,
        enabled: document.getElementById('fEnabled').checked,
        auto_start: document.getElementById('fAutoStart').checked,
        auto_restart: document.getElementById('fAutoRestart').checked,

        connection_type: document.getElementById('fConnectionType').value,
        protocol: document.getElementById('fProtocol').value || null,
        port: document.getElementById('fPort').value ? Number(document.getElementById('fPort').value) : null,
        host: document.getElementById('fHost').value.trim() || null,
        endpoint: document.getElementById('fEndpoint').value.trim() || null,
        health_endpoint: document.getElementById('fHealthEndpoint').value.trim() || null,
        timeout_ms: Number(document.getElementById('fTimeout').value) || 10000,
        retry_count: Number(document.getElementById('fRetryCount').value) || 3,
        retry_delay_ms: Number(document.getElementById('fRetryDelay').value) || 2000,
        health_check_interval: Number(document.getElementById('fHealthCheckInterval').value) || 30,

        executable: document.getElementById('fExecutable').value.trim() || null,
        working_directory: document.getElementById('fWorkingDir').value.trim() || null,
        command_start: document.getElementById('fCmdStart').value.trim() || null,
        command_stop: document.getElementById('fCmdStop').value.trim() || null,
        command_restart: document.getElementById('fCmdRestart').value.trim() || null,

        resources: getCheckedValues('resourcesGrid'),
        permissions: getCheckedValues('permissionsGrid'),
        environment_variables: envVars.filter(v => v.key.trim() !== ''),
    };

    const apiKeyVal = document.getElementById('fApiKey').value.trim();
    if (apiKeyVal) payload.api_key = apiKeyVal;
    // توكن Northflank: يُرسَل فقط عند إدخال قيمة جديدة — القراءة بـ ?.
    // حتى لا يكسر الحفظ لو غاب الحقل من الصفحة.
    const nfTokenVal = document.getElementById('fNorthflankToken')?.value?.trim();
    if (nfTokenVal) payload.northflank_token = nfTokenVal;

    if (!payload.name || !payload.slug) { toast('اسم الوكيل والمعرّف مطلوبان', 'error'); return; }
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(payload.slug)) {
        // [إضافة] فحص شكل الـ slug في الواجهة قبل الإرسال — نفس القيد الموجود
        // فعلياً في قاعدة البيانات وفي agent-manager، كان غير مُتحقق منه هنا
        // فيضطر المستخدم ينتظر رد الخادم ليكتشف الخطأ.
        toast('المعرّف (Slug) يجب أن يبدأ بحرف/رقم ويحتوي فقط على حروف إنجليزية صغيرة وأرقام و - و _', 'error');
        return;
    }

    try {
        if (currentAgentId) {
            payload.id = currentAgentId;
            await callAgentManager('update', payload);
            toast('تم حفظ التعديلات', 'success');
        } else {
            await callAgentManager('create', payload);
            toast('تم إنشاء الوكيل', 'success');
        }
        closeModal();
        loadAgents();
    } catch (err) {
        toast(err.message, 'error');
    }
}

/* ================= أدوات مساعدة ================= */
function toast(msg, type = 'info') {
    const wrap = document.getElementById('toastWrap');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 3200);
}
function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) { return escapeHtml(str); }
function truncate(str, max) {
    const s = String(str ?? '');
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
function timeAgo(iso) {
    const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (diffSec < 60) return 'الآن';
    if (diffSec < 3600) return `منذ ${Math.floor(diffSec / 60)} دقيقة`;
    if (diffSec < 86400) return `منذ ${Math.floor(diffSec / 3600)} ساعة`;
    return `منذ ${Math.floor(diffSec / 86400)} يوم`;
}
