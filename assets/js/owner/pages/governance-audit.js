/**
 * owner/governance-audit.html — سجل نشاط الحوكمة (REPORT-V2 §10.6-هـ).
 *
 * قراءة فقط من central_audit_log عبر central_audit_list: فلاتر منتج/حدث وترقيم صفحات.
 * لا تعديل ولا حذف من الواجهة؛ كل قيمة معروضة مهرَّبة بـ esc().
 */
import { supabase, bootOwnerPage, esc, when, table, errorBlock, loadingBlock, friendlyError, renderPager, openModal } from '/assets/js/owner/owner-page.js';
import { announce } from '/assets/js/owner/owner-workspace.js';

const $ = (id) => document.getElementById(id);
/* فخ announce: العنصر أولًا دائمًا — لا تستدعِ announce('text') أبدًا. */
const say = (text, tone = 'info') => announce($('pageToast'), text, tone);
/** نافذة منبثقة إلزامية لكل خطأ ولكل نجاح مؤكد — لا خطأ صامت ولا رسالة داخلية فقط.
 * النص مُطهَّر: لا رموز ولا أسرار ولا تتبع مكدس يصل إلى الشاشة. */
const sanitise = (v) => String(v ?? '')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[محجوب]')
    .replace(/\b(Bearer|apikey|api_key|access_token|refresh_token|password|secret|token)\b\s*[:=]?\s*\S+/gi, '$1=[محجوب]')
    .replace(/\s+at\s+\S+\s*\([^)]*\)/g, '')
    .slice(0, 700).trim();
function popup(title, message, tone = 'error') {
    const modal = openModal({
        title,
        html: `<p class="state-block state-block--compact ${tone === 'error' ? 'state-block--error' : ''}" role="alert">${esc(sanitise(message))}</p>
            <button type="button" class="btn btn-primary" data-gov-popup-close>حسنًا</button>`
    });
    modal.body.querySelector('[data-gov-popup-close]').addEventListener('click', modal.close);
    return modal;
}
const fail = (message, title = 'حدث خطأ — لم تُنفَّذ العملية') => { say(sanitise(message), 'error'); popup(title, message, 'error'); };
const succeed = (message, title = 'تم بنجاح') => { say(sanitise(message), 'success'); popup(title, message, 'success'); };
/* أي استثناء غير ملتقط في تدفق الحوكمة يظهر في نافذة، لا في وحدة التحكم فقط. */
window.addEventListener('unhandledrejection', (e) => {
    fail(`خطأ غير متوقع: ${sanitise(e.reason?.message || e.reason || 'غير معروف')}`);
});
window.addEventListener('error', (e) => {
    if (e.message) fail(`خطأ غير متوقع: ${sanitise(e.message)}`);
});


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
        const detail = sanitise(res.error.message || friendlyError(res.error));
        return { ok: false, code: res.error.code || '', message: `رفض الخادم القراءة.${detail ? ` تفاصيل الخادم: ${detail}` : ''}` };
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

let productsError = '';
async function loadProducts() {
    /* قائمة المنتجات للفلتر: فشلها لا يعطّل قراءة السجل، لكنه لا يمر صامتًا —
       يُعرض في نافذة بعد قراءة السجل إن نجحت هي وحدها. */
    const out = await rpc('central_catalog');
    if (!out.ok) { productsError = out.message; return; }
    productsError = '';
    if (!Array.isArray(out.data.products)) { productsError = 'كتالوج المنتجات عاد بشكل غير متوقع.'; return; }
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
        fail(`تعذّرت قراءة سجل نشاط الحوكمة: ${out.message}`);
        return;
    }
    if (productsError) fail(`تعذّرت قراءة قائمة منتجات الفلتر: ${productsError}`);
    const rows = Array.isArray(out.data) ? out.data
        : (Array.isArray(out.data.rows) ? out.data.rows : []);
    lastRowCount = rows.length;
    box.innerHTML = table(
        ['الوقت', 'الحدث', 'الفاعل', 'الموضوع', 'المنتج / الإجراء', 'القرار', 'الربط والسياق'],
        rows,
        (r) => `<tr>
            <td>${esc(when(r.at))}</td>
            <td><span class="owner-mono" dir="ltr">${esc(r.event_type || '—')}</span></td>
            <td>${esc(r.actor_email || r.actor_id || '—')}</td>
            <td>${esc([r.subject_user_id, r.subject_company_id, r.subject_channel_id, r.target_user_id].filter(Boolean).join(' · ') || '—')}</td>
            <td>${esc(r.product_id || '—')}
                <span class="owner-cell-muted owner-mono" dir="ltr">${esc(r.operation_key || r.action_key || '')}</span></td>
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
    $('govRefresh').addEventListener('click', async () => { await loadProducts(); loadAudit(); });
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
    await loadProducts();
    loadAudit();
})();
