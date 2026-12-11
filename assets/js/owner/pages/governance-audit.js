/**
 * owner/governance-audit.html — سجل نشاط الحوكمة (REPORT-V2 §10.6-هـ).
 *
 * قراءة فقط من central_audit_log عبر central_audit_list: فلاتر منتج/حدث وترقيم صفحات.
 * لا تعديل ولا حذف من الواجهة؛ كل قيمة معروضة مهرَّبة بـ esc().
 */
import { supabase, bootOwnerPage, esc, when, table, errorBlock, loadingBlock, friendlyError, renderPager } from '/assets/js/owner/owner-page.js';
import { announce } from '/assets/js/owner/owner-workspace.js';

const $ = (id) => document.getElementById(id);
/* فخ announce: العنصر أولًا دائمًا — لا تستدعِ announce('text') أبدًا. */
const say = (text, tone = 'info') => announce($('pageToast'), text, tone);

async function rpc(name, args) {
    let res;
    try {
        res = await supabase.rpc(name, args);
    } catch (err) {
        res = { data: null, error: err };
    }
    if (res.error) {
        const raw = `${res.error.message || ''} ${res.error.hint || ''} ${res.error.code || ''}`;
        if (raw.includes('step_up_required')) {
            return { ok: false, code: 'step_up_required', message: 'قراءة السجل تتطلب تحققًا بخطوتين: فعّل جلسة التحرير من الشريط العلوي ثم حدّث.' };
        }
        return { ok: false, code: res.error.code || '', message: friendlyError(res.error) };
    }
    const data = res.data;
    if (data && data.ok === false) {
        const code = String(data.error || '');
        return { ok: false, code, message: data.message || `رفض الخادم القراءة (${code || 'بلا رمز'}).` };
    }
    return { ok: true, data: data || {} };
}

let page = 0;
let lastRowCount = 0;

const pretty = (v) => {
    try { return JSON.stringify(v ?? null, null, 2); } catch { return String(v); }
};

const shortId = (id) => id ? `${String(id).slice(0, 8)}…` : '—';

async function loadProducts() {
    /* قائمة المنتجات للفلتر أفضل-جهد: فشلها لا يعطّل قراءة السجل. */
    const out = await rpc('central_catalog');
    if (!out.ok || !Array.isArray(out.data.products)) return;
    const select = $('govAuditProduct');
    const current = select.value;
    select.innerHTML = '<option value="">كل المنتجات</option>' + out.data.products.map(p =>
        `<option value="${esc(p.product_id)}">${esc(p.name_ar || p.product_id)}</option>`).join('');
    select.value = current;
}

async function loadAudit() {
    const box = $('govAuditList');
    box.innerHTML = loadingBlock();
    const limit = Number($('govAuditLimit').value) || 25;
    const out = await rpc('central_audit_list', {
        p_product: $('govAuditProduct').value || null,
        p_event_type: $('govAuditEvent').value.trim() || null,
        p_limit: limit,
        p_offset: page * limit
    });
    if (!out.ok) {
        box.innerHTML = errorBlock(out.message);
        renderPager($('govAuditPager'), { page: 0, size: limit, total: 0, onPage: () => {}, text: '' });
        return;
    }
    const rows = Array.isArray(out.data.rows) ? out.data.rows : [];
    lastRowCount = rows.length;
    box.innerHTML = table(
        ['الوقت', 'الحدث', 'الفاعل', 'الموضوع', 'المنتج / الإجراء', 'القرار', 'الربط والسياق'],
        rows,
        (r) => `<tr>
            <td>${esc(when(r.at))}</td>
            <td><span class="owner-mono" dir="ltr">${esc(r.event_type || '—')}</span></td>
            <td>${esc(r.actor_email || '—')}</td>
            <td>${esc(typeof r.subject === 'object' && r.subject !== null ? JSON.stringify(r.subject) : (r.subject ?? '—'))}</td>
            <td>${esc(r.product_id || '—')}
                <span class="owner-cell-muted owner-mono" dir="ltr">${esc(r.action_key || '')}</span></td>
            <td>${esc(r.decision || '—')}
                ${r.reason_code ? `<span class="owner-cell-muted owner-mono" dir="ltr">${esc(r.reason_code)}</span>` : ''}</td>
            <td>
                ${r.delegation_id ? `<span class="owner-cell-muted">تفويض <span class="owner-mono" dir="ltr" title="${esc(r.delegation_id)}">${esc(shortId(r.delegation_id))}</span></span>` : ''}
                ${r.request_id ? `<span class="owner-cell-muted">طلب <span class="owner-mono" dir="ltr" title="${esc(r.request_id)}">${esc(shortId(r.request_id))}</span></span>` : ''}
                ${r.context && Object.keys(r.context).length
                    ? `<details><summary>السياق</summary><pre dir="ltr">${esc(pretty(r.context))}</pre></details>` : ''}
            </td>
        </tr>`,
        { empty: 'لا أحداث مطابقة للفلاتر في هذه الصفحة.' }
    );
    /* العقد لا يعيد مجموعًا: صفحة ممتلئة تعني احتمال وجود تالية. */
    const hasNext = rows.length === limit;
    renderPager($('govAuditPager'), {
        page,
        size: limit,
        total: hasNext ? (page + 2) * limit : page * limit + rows.length,
        onPage: (n) => { page = Math.max(0, n); loadAudit(); },
        text: `الصفحة ${page + 1} · ${rows.length} حدثًا`
    });
}

function bind() {
    $('govRefresh').addEventListener('click', () => { loadProducts(); loadAudit(); });
    $('govAuditFilters').addEventListener('submit', (e) => {
        e.preventDefault();
        page = 0;
        loadAudit();
    });
    $('govAuditProduct').addEventListener('change', () => { page = 0; loadAudit(); });
    $('govAuditLimit').addEventListener('change', () => { page = 0; loadAudit(); });
}

(async function init() {
    const ctx = await bootOwnerPage();
    if (!ctx) return;
    bind();
    loadProducts();
    loadAudit();
})();
