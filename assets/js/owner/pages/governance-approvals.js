/**
 * owner/governance-approvals.html — لوحة موافقات الحوكمة (REPORT-V2 §10.6-د).
 *
 * الطلبات المعلقة بحمولتها ونطاقها وسببها والوقت المتبقي من 72 ساعة.
 * البت خادمي (central_approval_decide)؛ الحرجة قد تعود step_up_required.
 * لا موافقة بنقرة من بريد، ولا رمز في أي رابط، ولا قرار سلطة في الواجهة.
 */
import { supabase, bootOwnerPage, esc, when, stateBlock, errorBlock, loadingBlock, friendlyError } from '/assets/js/owner/owner-page.js';
import { announce } from '/assets/js/owner/owner-workspace.js';

const $ = (id) => document.getElementById(id);
/* فخ announce: العنصر أولًا دائمًا — لا تستدعِ announce('text') أبدًا. */
const say = (text, tone = 'info') => announce($('pageToast'), text, tone);

const ERRORS = {
    step_up_required: 'هذه عملية حرجة تتطلب تحققًا بخطوتين: فعّل جلسة التحرير من الشريط العلوي ثم أعد البت. لم يُبتّ في الطلب.',
    forbidden: 'مرفوض: لمالك المنصة وحده داخل واجهته.',
    not_found: 'الطلب غير موجود — ربما بُتّ فيه أو انتهى. حدّث القائمة.',
    self_approval: 'لا موافقة ذاتية: لا يجوز أن تبتّ في طلبك أنت.',
    expired: 'انتهت مهلة الطلب (72 ساعة) — لا يُبتّ فيه، ولا تمديد تلقائي.',
    note_required: 'ملاحظة الرفض إلزامية.'
};

async function rpc(name, args) {
    let res;
    try {
        res = await supabase.rpc(name, args);
    } catch (err) {
        res = { data: null, error: err };
    }
    if (res.error) {
        const raw = `${res.error.message || ''} ${res.error.hint || ''} ${res.error.code || ''}`;
        if (raw.includes('step_up_required')) return { ok: false, code: 'step_up_required', message: ERRORS.step_up_required };
        return { ok: false, code: res.error.code || '', message: friendlyError(res.error) };
    }
    const data = res.data;
    if (data && data.ok === false) {
        const code = String(data.error || '');
        const already = code.startsWith('already_') ? 'تم البت في الطلب من قبل.' : null;
        return { ok: false, code, message: ERRORS[code] || already || data.message || `رفض الخادم العملية (${code || 'بلا رمز'}).` };
    }
    return { ok: true, data: data || {} };
}

function remaining(expiresAt) {
    if (!expiresAt) return '—';
    const ms = new Date(expiresAt).getTime() - Date.now();
    if (Number.isNaN(ms)) return '—';
    if (ms <= 0) return 'انتهت المهلة';
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `متبقٍ ${mins} دقيقة من 72 ساعة`;
    const hours = Math.floor(mins / 60);
    return `متبقٍ ${hours} ساعة و${mins % 60} دقيقة من 72 ساعة`;
}

const pretty = (v) => {
    try { return JSON.stringify(v ?? null, null, 2); } catch { return String(v); }
};

/**
 * عرض الحمولة: إن حملت before/after (أو old/new) تُعرض كفرق قبل/بعد،
 * وإلا جدول مفتاح/قيمة، ومعه دائمًا JSON الخام كاملًا — لا إخفاء لشيء عن الموافِق.
 * كل قيمة مهرَّبة بـ esc() قبل الحقن.
 */
function payloadView(payload) {
    if (payload === null || payload === undefined) return '<p class="owner-cell-muted">لا حمولة.</p>';
    let diff = '';
    if (typeof payload === 'object' && !Array.isArray(payload)) {
        const before = payload.before ?? payload.old ?? payload.previous;
        const after = payload.after ?? payload.new ?? payload.proposed;
        if (before !== undefined || after !== undefined) {
            diff = `<div class="table-container"><table class="admin-table">
                <thead><tr><th scope="col">قبل</th><th scope="col">بعد (المقترح)</th></tr></thead>
                <tbody><tr>
                    <td><pre dir="ltr">${esc(pretty(before ?? null))}</pre></td>
                    <td><pre dir="ltr">${esc(pretty(after ?? null))}</pre></td>
                </tr></tbody></table></div>`;
        } else {
            const rows = Object.entries(payload).map(([k, v]) =>
                `<tr><th scope="row" class="owner-mono" dir="ltr">${esc(k)}</th>
                     <td>${typeof v === 'object' && v !== null
                        ? `<pre dir="ltr">${esc(pretty(v))}</pre>` : esc(v)}</td></tr>`).join('');
            if (rows) diff = `<div class="table-container"><table class="admin-table"><tbody>${rows}</tbody></table></div>`;
        }
    }
    return `${diff}<details><summary>الحمولة كاملة (JSON)</summary><pre dir="ltr">${esc(pretty(payload))}</pre></details>`;
}

function scopeText(scope) {
    if (!scope || typeof scope !== 'object' || !Object.keys(scope).length) return 'النطاق كله';
    return Object.entries(scope).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
}

let requests = [];

async function loadQueue() {
    const box = $('govQueue');
    box.innerHTML = loadingBlock();
    const out = await rpc('central_approval_queue');
    if (!out.ok) { box.innerHTML = errorBlock(out.message); return; }
    requests = Array.isArray(out.data.requests) ? out.data.requests : [];
    if (!requests.length) {
        box.innerHTML = stateBlock({ title: 'لا طلبات معلقة', text: 'حين يطلب مفوَّض تنفيذ عملية خاضعة للموافقة ستظهر هنا، وتصلك إشعارات داخل اللوحة وبالبريد برابط للوحة فقط.' });
        return;
    }
    box.innerHTML = requests.map(r => {
        const expired = r.expires_at && new Date(r.expires_at).getTime() <= Date.now();
        return `<article class="owner-perm-group" data-request="${esc(r.id)}">
            <h3 class="owner-perm-group-title">${esc(r.product_id || '—')} · <span class="owner-mono" dir="ltr">${esc(r.operation_key || '—')}</span></h3>
            <p>الطالب: ${esc(r.requester_email || '—')}
                <span class="owner-cell-muted">الموضوع: ${esc(typeof r.subject === 'object' ? JSON.stringify(r.subject) : (r.subject ?? '—'))}</span>
                <span class="owner-cell-muted">النطاق: ${esc(scopeText(r.scope))}</span>
                <span class="owner-cell-muted">السبب: ${esc(r.reason || '—')}</span>
                <span class="owner-cell-muted">أُنشئ ${esc(when(r.created_at))} · ينتهي ${esc(when(r.expires_at))}</span>
                <span class="owner-cell-muted" data-countdown="${esc(r.expires_at || '')}">${esc(remaining(r.expires_at))}</span>
                ${expired ? '<span class="owner-cell-muted">منتهي المهلة — البت مغلق خادميًا</span>' : ''}
                ${r.status && r.status !== 'pending' ? `<span class="owner-cell-muted">الحالة: ${esc(r.status)}</span>` : ''}
            </p>
            ${payloadView(r.payload)}
            <label>ملاحظة البت (إلزامية عند الرفض، تُسجَّل في التدقيق)
                <textarea class="form-control" rows="2" maxlength="1000" data-note="${esc(r.id)}" ${expired ? 'disabled' : ''}></textarea>
            </label>
            <button type="button" class="btn btn-primary btn-sm" data-decide="approved" data-id="${esc(r.id)}" ${expired ? 'disabled' : ''}>موافقة</button>
            <button type="button" class="btn btn-danger btn-sm" data-decide="denied" data-id="${esc(r.id)}" ${expired ? 'disabled' : ''}>رفض</button>
        </article>`;
    }).join('');
}

async function decide(btn) {
    const id = btn.dataset.id;
    const decision = btn.dataset.decide;
    const note = document.querySelector(`textarea[data-note="${CSS.escape(id)}"]`)?.value.trim() || '';
    if (decision === 'denied' && !note) {
        say('ملاحظة الرفض إلزامية — اكتب سبب الرفض قبل البت.', 'error');
        document.querySelector(`textarea[data-note="${CSS.escape(id)}"]`)?.focus();
        return;
    }
    const siblings = document.querySelectorAll(`button[data-id="${CSS.escape(id)}"]`);
    siblings.forEach(b => { b.disabled = true; });
    const out = await rpc('central_approval_decide', {
        p_request_id: id, p_decision: decision, p_note: note || null
    });
    if (!out.ok) {
        siblings.forEach(b => { b.disabled = false; });
        say(out.message, 'error');
        if (out.code === 'expired' || out.code.startsWith('already_') || out.code === 'not_found') loadQueue();
        return;
    }
    say(decision === 'approved'
        ? 'وُوفق على الطلب. التنفيذ مربوط ببصمة الحمولة وأحادي الاستخدام خادميًا.'
        : 'رُفض الطلب وسُجّل السبب في التدقيق.', 'success');
    loadQueue();
}

function bind() {
    $('govRefresh').addEventListener('click', loadQueue);
    $('govQueue').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-decide]');
        if (btn && !btn.disabled) decide(btn);
    });
    setInterval(() => {
        document.querySelectorAll('[data-countdown]').forEach(el => {
            el.textContent = remaining(el.dataset.countdown || null);
        });
    }, 60000);
}

(async function init() {
    const ctx = await bootOwnerPage();
    if (!ctx) return;
    bind();
    loadQueue();
})();
