import { supabase } from '/api-config.js';
import { initSidebar } from './sidebar.js';
import { checkAdminAuth } from './auth.js';

initSidebar();

// حارس دخول الأدمن: بلا جلسة أدمن لا تُعرض أي بيانات — checkAdminAuth
// يحوّل للدخول أو يرسم لوحة الرفض، والرمي هنا يوقف بقية الوحدة قبل
// أي قراءة من mailbox-admin.
const adminUser = await checkAdminAuth();
if (!adminUser) throw new Error('Admin access required — employee-mailboxes page load stopped after guard.');

const mailboxesList = document.getElementById('mailboxesList');
const mailboxesCount = document.getElementById('mailboxesCount');
const createForm = document.getElementById('createForm');
const createEmail = document.getElementById('createEmail');
const createDisplayName = document.getElementById('createDisplayName');
const createSubmit = document.getElementById('createSubmit');
const inviteResult = document.getElementById('inviteResult');
const inviteLinkText = document.getElementById('inviteLinkText');
const copyInviteLinkBtn = document.getElementById('copyInviteLinkBtn');

let mailboxes = [];
// روابط الدعوة الكاملة تُحفظ في الذاكرة فقط، للروابط الصادرة في هذه
// الجلسة (إنشاء/تجديد) — القائمة نفسها لا تعيد invite_url أبدًا، فلا
// يُعرض التوكن في DOM القائمة إطلاقًا.
const knownInviteUrls = new Map();

const ICONS = {
    checkCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>',
    xCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>',
};

function escapeHtml(str) {
    if (!str) return '';
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatDate(dateStr) {
    if (!dateStr) return '—';
    const d = new Date(dateStr);
    return d.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
}

function showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    const icon = type === 'success' ? ICONS.checkCircle : ICONS.xCircle;
    toast.innerHTML = `<span style="display:inline-flex;width:18px;height:18px;">${icon}</span><span>${escapeHtml(message)}</span>`;
    toast.style.background = type === 'success' ? 'var(--color-success)' : 'var(--color-danger)';
    toast.style.display = 'flex';
    setTimeout(() => { toast.style.display = 'none'; }, 3000);
}

async function copyTextToClipboard(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (_e) {
        // بديل للمتصفحات/السياقات بلا صلاحية حافظة
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return ok;
        } catch (_e2) {
            return false;
        }
    }
}

/** استدعاء واحد موحّد لدالة mailbox-admin عبر عميل الأدمن (JWT مرفق تلقائيًا). */
async function mailboxAdminCall(action, extra = {}) {
    const { data, error } = await supabase.functions.invoke('mailbox-admin', {
        body: { action, ...extra },
    });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    if (!data?.success) throw new Error('mailbox-admin call failed');
    return data;
}

function statusPill(mailbox) {
    if (mailbox.status === 'disabled') {
        return '<span class="status-pill status-disabled">معطّل</span>';
    }
    if (mailbox.has_valid_invite && !mailbox.last_login_at) {
        return '<span class="status-pill status-pending">دعوة معلّقة</span>';
    }
    return '<span class="status-pill status-active">نشط</span>';
}

function inviteCellHtml(mailbox) {
    if (mailbox.has_valid_invite) {
        return `دعوة صالحة حتى ${formatDate(mailbox.invite_expires_at)}`;
    }
    return 'لا يوجد رابط صالح';
}

async function loadMailboxes() {
    mailboxesList.innerHTML = `
        <tr><td colspan="6" style="text-align:center;color:var(--color-text-secondary,#888);">جاري التحميل...</td></tr>
    `;
    try {
        const data = await mailboxAdminCall('list', {});
        mailboxes = data.mailboxes || [];
        renderMailboxes();
    } catch (err) {
        console.error('Error loading mailboxes:', err);
        mailboxesList.innerHTML = `
            <tr><td colspan="6" style="text-align:center;color:var(--color-danger);">تعذّر تحميل بريد الموظفين — حاول مجددًا</td></tr>
        `;
        mailboxesCount.textContent = '—';
    }
}

function renderMailboxes() {
    mailboxesCount.textContent = mailboxes.length === 1 ? 'بريد واحد' : `${mailboxes.length} بريد`;
    if (mailboxes.length === 0) {
        mailboxesList.innerHTML = `
            <tr><td colspan="6" style="text-align:center;color:var(--color-text-secondary,#888);">لا يوجد بريد موظفين بعد — أنشئ أول بريد من النموذج أعلاه</td></tr>
        `;
        return;
    }
    mailboxesList.innerHTML = mailboxes.map((mb) => {
        const isDisabled = mb.status === 'disabled';
        const canRevoke = !!mb.has_valid_invite && !!mb.invite_id;
        return `
            <tr data-mailbox-id="${escapeHtml(String(mb.id))}">
                <td><strong>${escapeHtml(mb.email || '')}</strong></td>
                <td>${escapeHtml(mb.display_name || '—')}</td>
                <td>${statusPill(mb)}</td>
                <td>${mb.last_login_at ? formatDate(mb.last_login_at) : 'لم يسجّل بعد'}</td>
                <td>${escapeHtml(inviteCellHtml(mb))}</td>
                <td>
                    <div class="row-actions">
                        <button class="btn btn-secondary btn-sm" data-action="copy-invite" data-mailbox-id="${escapeHtml(String(mb.id))}">نسخ رابط الدعوة</button>
                        <button class="btn btn-secondary btn-sm" data-action="regenerate-invite" data-mailbox-id="${escapeHtml(String(mb.id))}">تجديد الدعوة</button>
                        <button class="btn btn-secondary btn-sm" data-action="revoke-invite" data-mailbox-id="${escapeHtml(String(mb.id))}" data-invite-id="${escapeHtml(String(mb.invite_id || ''))}" ${canRevoke ? '' : 'disabled'}>إلغاء الدعوة</button>
                        <button class="btn ${isDisabled ? 'btn-primary' : 'btn-secondary'} btn-sm" data-action="toggle-status" data-mailbox-id="${escapeHtml(String(mb.id))}" data-disabled="${isDisabled ? '1' : '0'}">${isDisabled ? 'تفعيل' : 'تعطيل'}</button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    mailboxesList.querySelectorAll('[data-action="copy-invite"]').forEach((btn) => {
        btn.addEventListener('click', () => copyInviteLink(btn.dataset.mailboxId));
    });
    mailboxesList.querySelectorAll('[data-action="regenerate-invite"]').forEach((btn) => {
        btn.addEventListener('click', () => regenerateInvite(btn.dataset.mailboxId));
    });
    mailboxesList.querySelectorAll('[data-action="revoke-invite"]').forEach((btn) => {
        btn.addEventListener('click', () => revokeInvite(btn.dataset.mailboxId, btn.dataset.inviteId));
    });
    mailboxesList.querySelectorAll('[data-action="toggle-status"]').forEach((btn) => {
        btn.addEventListener('click', () => toggleMailboxStatus(btn.dataset.mailboxId, btn.dataset.disabled === '1'));
    });
}

function showInviteBox(inviteUrl, expiresAt) {
    inviteLinkText.textContent = inviteUrl;
    inviteLinkText.href = inviteUrl;
    const expiry = document.getElementById('inviteExpiryText');
    expiry.textContent = expiresAt ? `صالح حتى ${formatDate(expiresAt)}` : '';
    inviteResult.hidden = false;
    inviteResult.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function handleCreate(event) {
    event.preventDefault();
    const email = createEmail.value.trim();
    const displayName = createDisplayName.value.trim();
    if (!email || !displayName) {
        showToast('اكتب البريد والاسم المعروض', 'error');
        return;
    }
    createSubmit.disabled = true;
    try {
        const data = await mailboxAdminCall('create', { email, display_name: displayName });
        if (data.invite_url) {
            knownInviteUrls.set(String(data.mailbox?.id), data.invite_url);
            showInviteBox(data.invite_url, data.invite_expires_at);
        }
        showToast('تم إنشاء البريد وإرسال رابط الدعوة', 'success');
        createForm.reset();
        await loadMailboxes();
    } catch (err) {
        console.error('Create mailbox error:', err);
        const msg = err?.message === 'mailbox_exists' || /already|exists|duplicate/i.test(err?.message || '')
            ? 'هذا البريد موجود بالفعل'
            : (err?.message || 'تعذّر إنشاء البريد');
        showToast(msg, 'error');
    } finally {
        createSubmit.disabled = false;
    }
}

async function copyInviteLink(mailboxId) {
    const mailbox = mailboxes.find((mb) => String(mb.id) === String(mailboxId));
    const knownUrl = knownInviteUrls.get(String(mailboxId));
    if (knownUrl) {
        const ok = await copyTextToClipboard(knownUrl);
        showToast(ok ? 'تم نسخ رابط الدعوة' : 'تعذّر النسخ — انسخ الرابط يدويًا من المربع أعلاه', ok ? 'success' : 'error');
        return;
    }
    // القائمة لا تعيد invite_url أبدًا: رابط صالح صادر قبل هذه الجلسة لا
    // يمكن نسخه من هنا دون تجديده — ولا نجدّد تلقائيًا لأن التجديد قد
    // يُبطل الرابط الحالي الذي قد يكون في يد الموظف.
    if (mailbox?.has_valid_invite) {
        showToast('الرابط الحالي يظهر مرة واحدة فقط عند الإنشاء أو التجديد — جدّد الدعوة لنسخ رابط جديد', 'error');
    } else {
        showToast('لا يوجد رابط صالح — جدّد الدعوة أولاً', 'error');
    }
}

async function regenerateInvite(mailboxId) {
    try {
        const data = await mailboxAdminCall('invite_regenerate', { mailbox_id: mailboxId });
        if (data.invite_url) {
            knownInviteUrls.set(String(mailboxId), data.invite_url);
            showInviteBox(data.invite_url, data.invite_expires_at);
            const ok = await copyTextToClipboard(data.invite_url);
            showToast(ok ? 'تم تجديد الدعوة ونسخ الرابط الجديد' : 'تم تجديد الدعوة — انسخ الرابط الجديد من المربع أعلاه', 'success');
        } else {
            showToast('تم تجديد الدعوة', 'success');
        }
        await loadMailboxes();
    } catch (err) {
        console.error('Regenerate invite error:', err);
        showToast('تعذّر تجديد الدعوة', 'error');
    }
}

async function revokeInvite(mailboxId, inviteId) {
    if (!inviteId) {
        showToast('لا توجد دعوة صالحة لإلغائها', 'error');
        return;
    }
    if (!window.confirm('إلغاء هذه الدعوة؟ لن يتمكن الموظف من استخدام رابطها بعد الآن.')) return;
    try {
        await mailboxAdminCall('invite_revoke', { invite_id: inviteId });
        knownInviteUrls.delete(String(mailboxId));
        showToast('تم إلغاء الدعوة', 'success');
        await loadMailboxes();
    } catch (err) {
        console.error('Revoke invite error:', err);
        showToast('تعذّر إلغاء الدعوة', 'error');
    }
}

async function toggleMailboxStatus(mailboxId, isCurrentlyDisabled) {
    const action = isCurrentlyDisabled ? 'enable' : 'disable';
    const label = isCurrentlyDisabled ? 'تفعيل' : 'تعطيل';
    if (!window.confirm(`${label} هذا البريد؟`)) return;
    try {
        await mailboxAdminCall(action, { mailbox_id: mailboxId });
        showToast(`تم ${label} البريد`, 'success');
        await loadMailboxes();
    } catch (err) {
        console.error('Toggle mailbox error:', err);
        showToast(`تعذّر ${label} البريد`, 'error');
    }
}

createForm.addEventListener('submit', handleCreate);

copyInviteLinkBtn.addEventListener('click', async () => {
    const url = inviteLinkText.textContent.trim();
    if (!url) return;
    const ok = await copyTextToClipboard(url);
    showToast(ok ? 'تم نسخ رابط الدعوة' : 'تعذّر النسخ — انسخ الرابط يدويًا', ok ? 'success' : 'error');
});

await loadMailboxes();
