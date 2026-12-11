/**
 * owner/governance.html — حوكمة صلاحيات المنتجات (REPORT-V2 §10.6-أ/ج).
 *
 * الواجهة تعرض وتطلب فقط: لا قرار سلطة هنا، ولا رمز أو هوية موثوقة في أي رابط.
 * الفرض كله خادمي (central_* RPCs)؛ الرفض يعود { ok:false, error } أو خطأ PostgREST
 * أو step_up_required فيُعرض كما هو بلا ادعاء نجاح.
 */
import { supabase, bootOwnerPage, esc, when, table, stateBlock, errorBlock, loadingBlock, friendlyError, openModal } from '/assets/js/owner/owner-page.js';
import { announce } from '/assets/js/owner/owner-workspace.js';

const $ = (id) => document.getElementById(id);
/* فخ announce: العنصر أولًا دائمًا — لا تستدعِ announce('text') أبدًا. */
const say = (text, tone = 'info') => announce($('pageToast'), text, tone);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVITY = { low: 'منخفضة', medium: 'متوسطة', high: 'عالية', critical: 'حرجة', forbidden: 'محظورة' };
const SENSITIVITY_ORDER = ['low', 'medium', 'high', 'critical', 'forbidden'];
const STATUS = {
    active: 'سارٍ', scheduled: 'مجدول', suspended: 'موقوف مؤقتًا',
    expired: 'منتهٍ', revoked: 'مسحوب', pending: 'معلّق', draft: 'مسودة'
};
const ERRORS = {
    step_up_required: 'يتطلب هذا تحققًا بخطوتين: فعّل جلسة التحرير من الشريط العلوي ثم أعد المحاولة. لم يُنفَّذ شيء.',
    forbidden: 'مرفوض: لمالك المنصة وحده داخل واجهته.',
    not_found: 'غير موجود — ربما تغيّرت حالته. حدّث القائمة.',
    invalid: 'قيمة غير مقبولة من الخادم.',
    reason_required: 'السبب إلزامي.',
    self_grant: 'لا يجوز منح التفويض لنفسك.',
    permanent_requires_step_up: 'التفويض الدائم يتطلب تحققًا بخطوتين (جلسة تحرير سارية). لم يُنشأ شيء.'
};

/** نداء RPC موحّد: يلتقط رمي الشبكة و{ ok:false } وstep_up_required في نتيجة واحدة. */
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
        return { ok: false, code, message: ERRORS[code] || data.message || `رفض الخادم العملية (${code || 'بلا رمز'}).` };
    }
    return { ok: true, data: data || {} };
}

const approvalLabel = (v) => {
    if (v === true || v === 'approval_required' || v === 'required') return 'موافقة مطلوبة';
    if (v === false || v === 'direct' || v === 'none') return 'مباشرة';
    return v ? String(v) : '—';
};

function remaining(endsAt, isPermanent) {
    if (isPermanent) return 'دائم — بلا انتهاء';
    if (!endsAt) return '—';
    const ms = new Date(endsAt).getTime() - Date.now();
    if (Number.isNaN(ms)) return '—';
    if (ms <= 0) return 'انتهى';
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `متبقٍ ${mins} دقيقة`;
    const hours = Math.floor(mins / 60);
    if (hours < 48) return `متبقٍ ${hours} ساعة`;
    return `متبقٍ ${Math.floor(hours / 24)} يوم`;
}

let catalog = [];        // منتجات central_catalog كما عادت من الخادم
let delegations = [];    // آخر قائمة معروضة (لإجراءات الصفوف)
let chosenGrantee = null; // { id, email } من البحث؛ حقل UUID اليدوي يغلبه إن مُلئ

const productName = (id) => catalog.find(p => p.product_id === id)?.name_ar || id || '—';

async function loadCatalog() {
    const out = await rpc('central_catalog');
    if (!out.ok) {
        $('govOperations').innerHTML = errorBlock(out.message);
        say(`تعذّرت قراءة كتالوج المنتجات: ${out.message}`, 'error');
        return;
    }
    catalog = Array.isArray(out.data.products) ? out.data.products : [];
    const filter = $('govFilterProduct');
    const current = filter.value;
    filter.innerHTML = '<option value="">كل المنتجات</option>' + catalog.map(p =>
        `<option value="${esc(p.product_id)}">${esc(p.name_ar || p.product_id)}</option>`).join('');
    filter.value = current;
    $('govProduct').innerHTML = catalog.map(p =>
        `<option value="${esc(p.product_id)}">${esc(p.name_ar || p.product_id)}</option>`).join('')
        || '<option value="">لا منتجات في الكتالوج</option>';
    renderOperations();
}

function renderOperations() {
    const product = catalog.find(p => p.product_id === $('govProduct').value);
    const box = $('govOperations');
    if (!product) {
        $('govProductMeta').textContent = '';
        box.innerHTML = stateBlock({ text: 'اختر منتجًا لعرض عملياته.' });
        return;
    }
    $('govProductMeta').textContent =
        `الحالة: ${product.status || '—'} · وضع الإنفاذ: ${product.enforcement_mode || '—'}`;
    const ops = Array.isArray(product.operations) ? product.operations : [];
    if (!ops.length) {
        box.innerHTML = stateBlock({ text: 'لا عمليات مسجلة لهذا المنتج في الكتالوج.' });
        return;
    }
    const groups = SENSITIVITY_ORDER
        .map(s => ({ s, items: ops.filter(o => (o.sensitivity || 'medium') === s) }))
        .filter(g => g.items.length);
    const rest = ops.filter(o => !SENSITIVITY_ORDER.includes(o.sensitivity || 'medium'));
    if (rest.length) groups.push({ s: '', items: rest });
    box.innerHTML = groups.map(g => `
        <div class="owner-perm-group">
            <h3 class="owner-perm-group-title">حساسية ${esc(SENSITIVITY[g.s] || g.s || 'غير مصنفة')}</h3>
            ${g.items.map(o => {
                const blocked = o.enabled === false || o.sensitivity === 'forbidden';
                return `<label>
                    <input type="checkbox" name="govOperation" value="${esc(o.operation_key)}" ${blocked ? 'disabled' : ''}>
                    ${esc(o.label_ar || o.operation_key)}
                    <span class="owner-cell-muted owner-mono" dir="ltr">${esc(o.operation_key)}</span>
                    <span class="owner-cell-muted">[${esc(SENSITIVITY[o.sensitivity] || o.sensitivity || '—')}]</span>
                    <span class="owner-cell-muted">[${esc(approvalLabel(o.default_approval))}]</span>
                    ${o.requires_step_up ? '<span class="owner-cell-muted">[تحقق بخطوتين]</span>' : ''}
                    ${o.mandatory ? '<span class="owner-cell-muted">[سياسة إلزامية]</span>' : ''}
                    ${blocked ? `<span class="owner-cell-muted">${o.sensitivity === 'forbidden' ? 'محظورة — لا تُمنح' : 'معطّلة في الكتالوج'}</span>` : ''}
                </label>`;
            }).join('')}
        </div>`).join('');
}

function scopeText(scope) {
    if (!scope || typeof scope !== 'object' || !Object.keys(scope).length) return 'النطاق كله';
    return Object.entries(scope).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
}

function rowActions(d) {
    const btn = (action, label, cls = 'btn-outline') =>
        `<button type="button" class="btn ${cls} btn-sm" data-gov-action="${action}" data-gov-id="${esc(d.id)}">${label}</button>`;
    const out = [];
    if (d.status === 'active') out.push(btn('suspend', 'إيقاف مؤقت'), btn('renew', 'تجديد'));
    if (d.status === 'suspended') out.push(btn('resume', 'استئناف'));
    if (['active', 'suspended', 'scheduled'].includes(d.status)) out.push(btn('revoke', 'سحب', 'btn-danger'));
    return out.join(' ') || '<span class="owner-cell-muted">—</span>';
}

async function loadDelegations() {
    const box = $('govList');
    box.innerHTML = loadingBlock();
    const out = await rpc('central_delegations_list', {
        p_status: $('govFilterStatus').value || null,
        p_product: $('govFilterProduct').value || null
    });
    if (!out.ok) { box.innerHTML = errorBlock(out.message); return; }
    delegations = Array.isArray(out.data.delegations) ? out.data.delegations : [];
    let rows = delegations;
    if ($('govFilterExpiring').checked) {
        const horizon = Date.now() + 7 * 24 * 3600 * 1000;
        rows = rows.filter(d => !d.is_permanent && d.ends_at
            && new Date(d.ends_at).getTime() > Date.now()
            && new Date(d.ends_at).getTime() <= horizon);
    }
    box.innerHTML = table(
        ['الممنوح', 'المنتج والعمليات', 'النافذة', 'الحالة', 'النطاق والسبب', 'المانح / الموافِق', 'إجراءات'],
        rows,
        (d) => `<tr>
            <td>${esc(d.grantee_email || '—')}
                <span class="owner-cell-muted owner-mono" dir="ltr">${esc(d.grantee_id || '')}</span></td>
            <td>${esc(productName(d.product_id))}
                <span class="owner-cell-muted">${esc((d.operations || []).length)} عملية</span>
                <span class="owner-cell-muted owner-mono" dir="ltr">${esc((d.operations || []).join(', '))}</span></td>
            <td>${esc(when(d.starts_at))} ← ${d.is_permanent ? 'دائم' : esc(when(d.ends_at))}
                <span class="owner-cell-muted" data-countdown="${esc(d.ends_at || '')}" data-permanent="${d.is_permanent ? '1' : ''}">${esc(remaining(d.ends_at, d.is_permanent))}</span></td>
            <td>${esc(STATUS[d.status] || d.status || '—')}</td>
            <td>${esc(scopeText(d.scope))}
                <span class="owner-cell-muted">${esc(d.reason || '')}</span></td>
            <td>${esc(d.delegator_email || '—')}
                <span class="owner-cell-muted">الموافِق: ${esc(d.approver_email || '—')}</span></td>
            <td>${rowActions(d)}</td>
        </tr>`,
        { empty: 'لا تفويضات مطابقة للفلاتر.' }
    );
}

/** نافذة سبب لإجراء على تفويض (إيقاف/استئناف/سحب/تجديد) — السبب إلزامي ويُدقَّق. */
function actionModal(d, action) {
    const titles = { suspend: 'إيقاف مؤقت', resume: 'استئناف', revoke: 'سحب نهائي', renew: 'تجديد' };
    const modal = openModal({
        title: `${titles[action]} — ${d.grantee_email || d.grantee_id || ''}`,
        html: `
            ${action === 'revoke' ? '<p>السحب فوري من الطلب التالي ولا يُلغى؛ التجديد بعده تفويض جديد.</p>' : ''}
            ${action === 'renew' ? `<label>تاريخ الانتهاء الجديد
                <input type="datetime-local" class="form-control" id="govRenewEnds"></label>` : ''}
            <label>السبب (إلزامي، يُسجَّل في التدقيق)
                <textarea class="form-control" id="govActionReason" rows="3" maxlength="1000"></textarea></label>
            <button type="button" class="btn ${action === 'revoke' ? 'btn-danger' : 'btn-primary'}" id="govActionConfirm">${titles[action]}</button>
            <button type="button" class="btn btn-outline" id="govActionCancel">إلغاء</button>`
    });
    modal.body.querySelector('#govActionCancel').addEventListener('click', modal.close);
    modal.body.querySelector('#govActionConfirm').addEventListener('click', async (e) => {
        const reason = modal.body.querySelector('#govActionReason').value.trim();
        if (!reason) { say('السبب إلزامي.', 'error'); return; }
        let out;
        e.target.disabled = true;
        if (action === 'renew') {
            const ends = modal.body.querySelector('#govRenewEnds').value;
            if (!ends || new Date(ends).getTime() <= Date.now()) {
                e.target.disabled = false;
                say('اختر تاريخ انتهاء جديدًا في المستقبل.', 'error');
                return;
            }
            out = await rpc('central_delegation_renew', {
                p_delegation_id: d.id, p_new_ends_at: new Date(ends).toISOString(), p_reason: reason
            });
        } else {
            out = await rpc(`central_delegation_${action}`, { p_delegation_id: d.id, p_reason: reason });
        }
        e.target.disabled = false;
        if (!out.ok) { say(out.message, 'error'); return; }
        modal.close();
        say(`تم ${titles[action]}. القاعدة تفرض الحالة الجديدة من الطلب التالي.`, 'success');
        loadDelegations();
    });
}

async function searchUsers() {
    const q = $('govUserSearch').value.trim();
    const box = $('govUserResults');
    if (!q) { say('اكتب بريدًا أو اسمًا للبحث، أو أدخل UUID مباشرة.', 'error'); return; }
    box.innerHTML = loadingBlock();
    const out = await rpc('central_users_search', { p_q: q });
    if (!out.ok) {
        /* تدهور رشيق: غياب RPC البحث لا يعطّل الإنشاء — UUID يدوي. */
        box.innerHTML = stateBlock({ text: 'بحث المستخدمين غير متاح الآن — أدخل معرّف المستخدم (UUID) في الحقل التالي.' });
        $('govGranteeUuid').focus();
        return;
    }
    const users = Array.isArray(out.data.users) ? out.data.users : [];
    if (!users.length) { box.innerHTML = stateBlock({ text: 'لا مستخدمين مطابقين.' }); return; }
    box.innerHTML = users.map(u => `
        <label><input type="radio" name="govGranteePick" value="${esc(u.id)}" data-email="${esc(u.email || '')}">
            ${esc(u.email || u.id)} <span class="owner-cell-muted">${esc(u.role || '')}</span>
            <span class="owner-cell-muted owner-mono" dir="ltr">${esc(u.id)}</span></label>`).join('');
    box.querySelectorAll('input[name="govGranteePick"]').forEach(radio =>
        radio.addEventListener('change', () => {
            chosenGrantee = { id: radio.value, email: radio.dataset.email };
            $('govGranteeChosen').textContent = `المختار: ${chosenGrantee.email || chosenGrantee.id}`;
        }));
}

async function createDelegation(e) {
    e.preventDefault();
    const manualUuid = $('govGranteeUuid').value.trim();
    const grantee = manualUuid || chosenGrantee?.id || '';
    if (!UUID_RE.test(grantee)) { say('اختر مستخدمًا من البحث أو أدخل UUID صحيحًا للممنوح.', 'error'); return; }
    const product = $('govProduct').value;
    if (!product) { say('اختر منتجًا.', 'error'); return; }
    const operations = [...document.querySelectorAll('input[name="govOperation"]:checked')].map(i => i.value);
    if (!operations.length) { say('اختر عملية واحدة على الأقل — لا حزمة «كل شيء».', 'error'); return; }
    const reason = $('govReason').value.trim();
    if (!reason) { say('سبب المنح إلزامي.', 'error'); $('govReason').focus(); return; }
    const approver = $('govApproverUuid').value.trim();
    const alternate = $('govAlternateUuid').value.trim();
    if (approver && !UUID_RE.test(approver)) { say('معرّف الموافِق ليس UUID صحيحًا.', 'error'); return; }
    if (alternate && !UUID_RE.test(alternate)) { say('معرّف الموافِق البديل ليس UUID صحيحًا.', 'error'); return; }

    const duration = document.querySelector('input[name="govDuration"]:checked')?.value || '1d';
    const isPermanent = duration === 'permanent';
    let startsAt = new Date();
    let endsAt = null;
    const presetMs = { '1h': 3600e3, '1d': 86400e3, '1w': 7 * 86400e3, '1m': 30 * 86400e3 };
    if (presetMs[duration]) {
        endsAt = new Date(Date.now() + presetMs[duration]);
    } else if (duration === 'custom') {
        const s = $('govStartsAt').value;
        const en = $('govEndsAt').value;
        if (!s || !en || new Date(en) <= new Date(s)) {
            say('في المدة المخصصة: النهاية يجب أن تكون بعد البداية.', 'error');
            return;
        }
        startsAt = new Date(s);
        endsAt = new Date(en);
    }

    const scope = {};
    const scopeFields = {
        company_id: 'govScopeCompany', channel_id: 'govScopeChannel',
        landlord_id: 'govScopeLandlord', connection_id: 'govScopeConnection'
    };
    for (const [key, id] of Object.entries(scopeFields)) {
        const v = $(id).value.trim();
        if (v) scope[key] = v;
    }

    const btn = $('govCreateBtn');
    btn.disabled = true;
    const out = await rpc('central_delegation_create', {
        p_grantee_id: grantee,
        p_product: product,
        p_operation_keys: operations,
        p_starts_at: startsAt.toISOString(),
        p_ends_at: isPermanent ? null : endsAt.toISOString(),
        p_is_permanent: isPermanent,
        p_scope_company_id: scope.company_id || null,
        p_scope_channel_id: scope.channel_id || null,
        p_scope_landlord_id: scope.landlord_id || null,
        p_scope_connection_id: scope.connection_id || null,
        p_reason: reason,
        p_approver_user_id: approver || null,
        p_alternate_approver_user_id: alternate || null,
        p_can_redelegate: $('govCanRedelegate').checked,
        p_approval_mode: $('govApprovalMode').value
    });
    btn.disabled = false;
    if (!out.ok) { say(out.message, 'error'); return; }
    say('أُنشئ التفويض. الفرض خادمي من الطلب التالي، وكل استخدام يُدقَّق.', 'success');
    $('govWizard').reset();
    chosenGrantee = null;
    $('govGranteeChosen').textContent = '';
    $('govUserResults').innerHTML = '';
    syncDurationUi();
    renderOperations();
    loadDelegations();
}

function syncDurationUi() {
    const duration = document.querySelector('input[name="govDuration"]:checked')?.value;
    $('govCustomWindow').hidden = duration !== 'custom';
    $('govPermanentWarn').hidden = duration !== 'permanent';
}

function bind() {
    $('govRefresh').addEventListener('click', () => { loadCatalog(); loadDelegations(); });
    $('govFilterProduct').addEventListener('change', loadDelegations);
    $('govFilterStatus').addEventListener('change', loadDelegations);
    $('govFilterExpiring').addEventListener('change', loadDelegations);
    $('govFilters').addEventListener('submit', (e) => e.preventDefault());
    $('govNewToggle').addEventListener('click', () => {
        const panel = $('govWizardPanel');
        panel.hidden = !panel.hidden;
        $('govNewToggle').setAttribute('aria-expanded', String(!panel.hidden));
        if (!panel.hidden) $('govUserSearch').focus();
    });
    $('govWizardCancel').addEventListener('click', () => {
        $('govWizardPanel').hidden = true;
        $('govNewToggle').setAttribute('aria-expanded', 'false');
    });
    $('govProduct').addEventListener('change', renderOperations);
    $('govUserSearchBtn').addEventListener('click', searchUsers);
    $('govUserSearch').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); searchUsers(); }
    });
    document.querySelectorAll('input[name="govDuration"]').forEach(r =>
        r.addEventListener('change', syncDurationUi));
    $('govWizard').addEventListener('submit', createDelegation);
    $('govList').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-gov-action]');
        if (!btn) return;
        const d = delegations.find(x => String(x.id) === btn.dataset.govId);
        if (d) actionModal(d, btn.dataset.govAction);
    });
    /* العدّ التنازلي يُحدَّث في مكانه كل دقيقة بلا إعادة قراءة من الخادم. */
    setInterval(() => {
        document.querySelectorAll('[data-countdown]').forEach(el => {
            el.textContent = remaining(el.dataset.countdown || null, el.dataset.permanent === '1');
        });
    }, 60000);
}

(async function init() {
    const ctx = await bootOwnerPage();
    if (!ctx) return;
    bind();
    await loadCatalog();
    loadDelegations();
})();
