/**
 * owner/rewards.html — إدارة المكافآت لمالك المنصة.
 *
 * من ثلاث دوال للمالك (الترحيل 176):
 *   • owner_rewards_overview() → {wallets, totals} — كل المحافظ + المجاميع.
 *   • owner_grant_reward(p_user, p_amount, p_reason) — منح/خصم بفرق، يكتب
 *     صف سجل دائمًا (سبب إلزامي). المبلغ الموجب منح والسالب خصم.
 *   • owner_rewards_ledger(p_user, p_limit, p_offset) → [صفوف السجل]
 *     — الكل أو مستخدم واحد، مع اسم المستفيد واسم المنفّذ.
 * قبل الترحيل 176 تظهر حالة «غير متاحة بعد» بدل تفريغ خطأ — الدوال
 * والجدول غير موجودين أصلًا.
 * لا يُستخدم هنا owner_set_user_points() (ضبط مطلق بلا سجل ويشترط تحققًا
 * بخطوتين)، ولا الكتابة المباشرة في user_wallets — المنح من الدالة وحدها.
 * ملاحظة أمانة بيانات: شارة Pro عند 1000 نقطة كما في approve_reward_report()
 * الحيّة، بينما اسم المستوى «محترف (Pro)» من calc_membership_level() عند
 * 1001 — الفرق نقطة واحدة من الخادم نفسه، والعرض ينقل ما تعيده الدالة.
 */
import {
    supabase, bootOwnerPage, announce, esc, when, num, kpis, table, stateBlock,
    errorBlock, loadingBlock, friendlyError, openModal
} from '/assets/js/owner/owner-page.js';

const $ = (id) => document.getElementById(id);
const say = (text, tone = 'info') => announce($('pageStatus'), text, tone);

let cache = { wallets: [], totals: null, ledger: [] };
let unavailable = false;
let searchQuery = '';
let ledgerUser = '';

/** الدوال غير موجودة على الخادم بعد (قبل 176): PostgREST يرد PGRST202، أو 42883 من القاعدة. */
function isMissingFunction(error) {
    if (!error) return false;
    if (error.code === 'PGRST202' || error.code === '42883') return true;
    return /does not exist|not found|PGRST202|42883/i.test(error.message || '');
}

function unavailableBlock() {
    return stateBlock({
        title: 'إدارة المكافآت غير متاحة بعد',
        text: 'دوال المالك owner_rewards_overview() وowner_grant_reward() وowner_rewards_ledger() لم تُنشر على الخادم بعد (الترحيل 176). تُفعَّل هذه الصفحة فور تطبيقه.'
    });
}

async function load() {
    $('walletsContainer').innerHTML = loadingBlock();
    $('ledgerContainer').innerHTML = loadingBlock();
    let overview, ledger, error = null, ledgerError = null;
    try {
        [{ data: overview, error }, { data: ledger, error: ledgerError }] = await Promise.all([
            supabase.rpc('owner_rewards_overview'),
            supabase.rpc('owner_rewards_ledger', { p_user: ledgerUser || null })
        ]);
        if (error) throw error;
        if (ledgerError) throw ledgerError;
    } catch (err) {
        error = err;
    }
    if (error) {
        if (isMissingFunction(error)) {
            unavailable = true;
            $('rewardsKpis').innerHTML = '';
            $('walletsContainer').innerHTML = unavailableBlock();
            $('ledgerContainer').innerHTML = unavailableBlock();
            return;
        }
        unavailable = false;
        $('rewardsKpis').innerHTML = '';
        $('walletsContainer').innerHTML = errorBlock(friendlyError(error));
        $('ledgerContainer').innerHTML = errorBlock(friendlyError(error));
        return;
    }
    unavailable = false;
    cache = {
        wallets: Array.isArray(overview?.wallets) ? overview.wallets : [],
        totals: overview?.totals || null,
        ledger: Array.isArray(ledger) ? ledger : []
    };
    renderAll();
}

function renderKpis() {
    // بلا مجاميع (رد فارغ) تُعرض أصفار لا صف فارغ — كما في status.js: الصفحة
    // تُرسم بمؤشراتها حتى قبل أن تعيد الدالة بيانات.
    const t = cache.totals || { wallets: 0, total_points: 0, pro_wallets: 0, ledger_entries: 0 };
    $('rewardsKpis').innerHTML = kpis([
        ['المحافظ', num(t.wallets), ''],
        ['مجموع النقاط', num(t.total_points), ''],
        ['أعضاء Pro', num(t.pro_wallets), t.pro_wallets ? 'kpi--success' : ''],
        ['حركات السجل', num(t.ledger_entries), '']
    ]);
}

function filteredWallets() {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return cache.wallets;
    return cache.wallets.filter(w =>
        String(w.user_name || '').toLowerCase().includes(q) ||
        String(w.user_email || '').toLowerCase().includes(q));
}

function renderWallets() {
    const rows = filteredWallets();
    $('walletsContainer').innerHTML = table(
        ['المستخدم', 'إجمالي النقاط', 'المتاحة', 'قيد المراجعة', 'المستوى', 'Pro', 'الحالة', 'آخر تحديث', 'إجراءات'],
        rows,
        (w) => `
        <tr>
            <td>
                <div style="font-weight: 700;">${esc(w.user_name || 'مستخدم')}</div>
                <div style="font-size: 0.85rem; color: var(--color-text-secondary);">${esc(w.user_email || '')}</div>
            </td>
            <td style="font-weight: 800;">${esc(num(w.total_points))}</td>
            <td>${esc(num(w.available_points))}</td>
            <td>${esc(num(w.pending_points))}</td>
            <td>${esc(w.membership_level || '—')}</td>
            <td>${w.is_pro ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" style="vertical-align:-2px"><path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.4l6.1-.8Z"/></svg> Pro' : '—'}</td>
            <td>${w.is_frozen ? '<span class="status-badge status-danger">مجمّدة</span>' : '<span class="status-badge status-resolved">نشطة</span>'}</td>
            <td style="font-size: 0.85rem; color: var(--color-text-secondary);">${esc(when(w.updated_at))}</td>
            <td>
                <div style="display: flex; gap: 0.5rem;">
                    <button type="button" class="btn btn-sm btn-primary" data-grant="${esc(w.user_id)}" data-grant-name="${esc(w.user_name || w.user_email || 'مستخدم')}"${w.is_frozen ? ' disabled title="المحفظة مجمّدة — فكّ التجميد أولًا"' : ''}>منح نقاط</button>
                    <button type="button" class="btn btn-sm btn-outline" data-ledger-user="${esc(w.user_id)}">السجل</button>
                </div>
            </td>
        </tr>`,
        { empty: cache.wallets.length ? 'لا توجد محافظ تطابق البحث.' : 'لا توجد محافظ بعد.' }
    );
}

function renderLedgerFilter() {
    const select = $('ledgerUserFilter');
    const current = ledgerUser;
    select.innerHTML = '<option value="">كل المستخدمين</option>' +
        cache.wallets.map(w =>
            `<option value="${esc(w.user_id)}"${String(w.user_id) === String(current) ? ' selected' : ''}>${esc(w.user_name || w.user_email || 'مستخدم')}${w.user_email ? ` (${esc(w.user_email)})` : ''}</option>`).join('');
}

function signedAmount(amount) {
    const n = Number(amount) || 0;
    const cls = n > 0 ? 'grant-amount--plus' : 'grant-amount--minus';
    const sign = n > 0 ? '+' : '';
    return `<span class="${cls}">${esc(sign + num(n))}</span>`;
}

function renderLedger() {
    $('ledgerContainer').innerHTML = table(
        ['المستخدم', 'المبلغ', 'الرصيد بعده', 'السبب', 'المنفّذ', 'التاريخ'],
        cache.ledger,
        (e) => `
        <tr>
            <td>
                <div style="font-weight: 700;">${esc(e.user_name || 'مستخدم')}</div>
                <div style="font-size: 0.85rem; color: var(--color-text-secondary);">${esc(e.user_email || '')}</div>
            </td>
            <td>${signedAmount(e.amount)}</td>
            <td style="font-weight: 700;">${esc(num(e.balance_after))}</td>
            <td style="max-width: 280px;">${esc(e.reason || '')}</td>
            <td>${esc(e.actor_name || 'مالك')}</td>
            <td style="font-size: 0.85rem; color: var(--color-text-secondary);">${esc(when(e.created_at))}</td>
        </tr>`,
        { empty: 'لا توجد حركات نقاط بعد — أول منح أو خصم سيظهر هنا.' }
    );
}

function renderAll() {
    renderKpis();
    renderWallets();
    renderLedgerFilter();
    renderLedger();
}

function openGrantModal(userId, userName) {
    const wallet = cache.wallets.find(w => String(w.user_id) === String(userId));
    const modal = openModal({
        title: `منح نقاط — ${userName}`,
        html: `
            <p style="color: var(--color-text-secondary); font-size: 0.9rem; margin-top: 0;">الرصيد الحالي: <strong>${esc(num(wallet?.total_points))}</strong> نقطة (المتاح ${esc(num(wallet?.available_points))}). المبلغ الموجب منح والسالب خصم؛ والسبب إلزامي ويُحفظ في السجل.</p>
            <form id="grantRewardForm" novalidate>
                <div class="form-group">
                    <label for="grantAmount">المبلغ (نقاط)</label>
                    <input type="number" id="grantAmount" class="form-control" step="1" required placeholder="مثال: 50 للمنح، أو -20 للخصم">
                </div>
                <div class="form-group">
                    <label for="grantReason">السبب</label>
                    <textarea id="grantReason" class="form-control" rows="3" required placeholder="سبب المنح أو الخصم — يظهر في سجل العميل والمالك"></textarea>
                </div>
                <p class="form-error" id="grantFormError" role="alert" hidden></p>
                <div style="display: flex; gap: 0.75rem; margin-top: 1rem;">
                    <button type="button" class="btn btn-secondary" data-modal-close style="flex: 1;">إلغاء</button>
                    <button type="submit" class="btn btn-primary" style="flex: 1;">حفظ في السجل</button>
                </div>
            </form>`
    });
    const form = modal.body.querySelector('#grantRewardForm');
    const errEl = modal.body.querySelector('#grantFormError');
    // زر «إلغاء» داخل الجسم: openModal يربط زر الإغلاق في الترويسة فقط،
    // فهذا الزر يحتاج ربطًا صريحًا هنا.
    modal.body.querySelector('[data-modal-close]').addEventListener('click', () => modal.close());
    const showError = (msg) => { errEl.textContent = msg; errEl.hidden = false; };
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errEl.hidden = true;
        const amount = Number(modal.body.querySelector('#grantAmount').value);
        const reason = modal.body.querySelector('#grantReason').value.trim();
        if (!Number.isInteger(amount) || amount === 0) { showError('المبلغ عدد صحيح غير صفر — موجب للمنح وسالب للخصم.'); return; }
        if (!reason) { showError('السبب مطلوب — يُحفظ مع الحركة في السجل.'); return; }
        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        say('جارٍ حفظ المنح في السجل…');
        let error = null;
        let data = null;
        try {
            ({ data, error } = await supabase.rpc('owner_grant_reward', { p_user: userId, p_amount: amount, p_reason: reason }));
        } catch (err) {
            error = err;
        } finally {
            btn.disabled = false;
        }
        if (error) {
            say(friendlyError(error), 'error');
            showError(friendlyError(error));
            return;
        }
        modal.close();
        say(`تم ${amount > 0 ? 'منح' : 'خصم'} ${Math.abs(amount)} نقطة — الرصيد الآن ${num(data?.total_points)} نقطة.`, 'success');
        load();
    });
}

function subscribe() {
    // منح جديد من أي مكان (هذه الصفحة أو غيرها) يحدّث السجل فورًا.
    try {
        supabase.channel('owner-rewards-ledger')
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'rewards_ledger' }, () => { if (!unavailable) load(); })
            .subscribe();
    } catch (err) {
        console.error('[OwnerRewards] realtime:', err?.message || err);
    }
}

(async function init() {
    if (!await bootOwnerPage()) return;
    $('rewardsRefresh').addEventListener('click', load);
    $('walletSearch').addEventListener('input', (e) => { searchQuery = e.target.value; renderWallets(); });
    $('ledgerUserFilter').addEventListener('change', async (e) => {
        ledgerUser = e.target.value;
        $('ledgerContainer').innerHTML = loadingBlock();
        let ledger, error = null;
        try {
            ({ data: ledger, error } = await supabase.rpc('owner_rewards_ledger', { p_user: ledgerUser || null }));
        } catch (err) {
            error = err;
        }
        if (error) { $('ledgerContainer').innerHTML = errorBlock(friendlyError(error)); return; }
        cache.ledger = Array.isArray(ledger) ? ledger : [];
        renderLedger();
    });
    $('walletsContainer').addEventListener('click', (e) => {
        const grantBtn = e.target.closest('[data-grant]');
        if (grantBtn && !grantBtn.disabled) { openGrantModal(grantBtn.dataset.grant, grantBtn.dataset.grantName); return; }
        const ledgerBtn = e.target.closest('[data-ledger-user]');
        if (ledgerBtn) {
            ledgerUser = ledgerBtn.dataset.ledgerUser;
            $('ledgerUserFilter').value = ledgerUser;
            $('ledgerUserFilter').dispatchEvent(new Event('change'));
            document.getElementById('ledgerHeading').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    });
    subscribe();
    load();
})();
