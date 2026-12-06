import { SUPABASE_CONFIG } from '/supabase-config.js';

// بريد الموظف: جلسة صندوق بريد مستقلة تمامًا عن حسابات Mad3oom.
// لا يوجد هنا عميل Supabase ولا جلسة Supabase Auth — كل الطلبات fetch()
// عادية إلى دوال mailbox-*، وجلسة الموظف توكن يُحفظ في localStorage فقط.
const FN_BASE = `${SUPABASE_CONFIG.url}/functions/v1/`;
const SESSION_KEY = 'mad3oom-mailbox-session';
const EMAIL_KEY = 'mad3oom-mailbox-email';
const PAGE_SIZE = 30;

const loginView = document.getElementById('loginView');
const mailboxView = document.getElementById('mailboxView');
const loginForm = document.getElementById('loginForm');
const loginEmail = document.getElementById('loginEmail');
const loginPassword = document.getElementById('loginPassword');
const loginError = document.getElementById('loginError');
const loginSubmit = document.getElementById('loginSubmit');
const employeeDisplayName = document.getElementById('employeeDisplayName');
const employeeEmail = document.getElementById('employeeEmail');
const logoutBtn = document.getElementById('logoutBtn');
const statUnread = document.getElementById('statUnread');
const statInbox = document.getElementById('statInbox');
const statSent = document.getElementById('statSent');
const recentList = document.getElementById('recentList');
const mailList = document.getElementById('mailList');
const mailDetail = document.getElementById('mailDetail');
const mailListCount = document.getElementById('mailListCount');
const tabInbound = document.getElementById('tabInbound');
const tabOutbound = document.getElementById('tabOutbound');
const inboundBadge = document.getElementById('inboundBadge');
const refreshBtn = document.getElementById('refreshBtn');
const composeBtn = document.getElementById('composeBtn');
const changePasswordForm = document.getElementById('changePasswordForm');
const currentPassword = document.getElementById('currentPassword');
const newPassword = document.getElementById('newPassword');
const confirmPassword = document.getElementById('confirmPassword');
const changePasswordStatus = document.getElementById('changePasswordStatus');

let currentDirection = 'inbound';
let emails = [];
let selectedEmailId = null;
let currentDisplayName = '';

const ICONS = {
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>',
    doubleCheck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 6 7 17 2 12"></polyline><polyline points="22 6 11 17 9 15"></polyline></svg>',
    inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    alertTriangle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>',
    mailOpen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8"/><path d="M22 6 12 13 2 6"/><path d="M22 6H2a1 1 0 0 0-1 1v.2a1 1 0 0 0 .45.83l10 6.67a1 1 0 0 0 1.1 0l10-6.67A1 1 0 0 0 23 7.2V7a1 1 0 0 0-1-1Z"/></svg>',
    inboxEmpty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    paperclip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05 12.25 20.24a6 6 0 0 1-8.49-8.49L12.91 2.6a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>',
    reply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>',
    at: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"></path></svg>',
    checkCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>',
    xCircle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>',
    inboxArrowDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
};

const statusMeta = {
    sent: { label: 'تم الإرسال', icon: ICONS.check },
    delivered: { label: 'تم التسليم', icon: ICONS.doubleCheck },
    received: { label: 'وارد', icon: ICONS.inboxArrowDown },
    failed: { label: 'فشل', icon: ICONS.xCircle },
    bounced: { label: 'ارتد', icon: ICONS.alertTriangle },
    complained: { label: 'شكوى (سبام)', icon: ICONS.alertTriangle },
    delayed: { label: 'تأخر التسليم', icon: ICONS.clock },
};

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str || '';
    return div.innerHTML;
}

function formatDate(dateStr) {
    const d = new Date(dateStr);
    return d.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatRelativeTime(dateStr) {
    const d = new Date(dateStr);
    const diffMs = Date.now() - d.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    if (diffMin < 1) return 'الآن';
    if (diffMin < 60) return `منذ ${diffMin} د`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `منذ ${diffHr} س`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `منذ ${diffDay} ي`;
    return d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' });
}

function initialsFromEmail(email) {
    if (!email) return '?';
    const namePart = email.split('@')[0];
    const cleaned = namePart.replace(/[._-]/g, ' ').trim();
    const parts = cleaned.split(' ').filter(Boolean);
    if (parts.length === 0) return email[0].toUpperCase();
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
}

function statusPill(status) {
    const meta = statusMeta[status] || { label: status, icon: '' };
    return `<span class="status-pill status-${status}">${meta.icon}${escapeHtml(meta.label)}</span>`;
}

function getSessionToken() {
    return localStorage.getItem(SESSION_KEY);
}

function clearSession() {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(EMAIL_KEY);
}

function showLoginView(message) {
    mailboxView.hidden = true;
    loginView.hidden = false;
    if (message) {
        loginError.textContent = message;
        loginError.hidden = false;
    } else {
        loginError.hidden = true;
    }
}

function showMailboxView() {
    loginView.hidden = true;
    mailboxView.hidden = false;
    loginError.hidden = true;
    const storedEmail = localStorage.getItem(EMAIL_KEY) || '';
    employeeEmail.textContent = storedEmail;
    employeeDisplayName.textContent = currentDisplayName || '';
    const avatar = document.getElementById('employeeAvatar');
    if (avatar) avatar.textContent = initialsFromEmail(storedEmail);
}

function showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    const icon = type === 'success' ? ICONS.checkCircle : ICONS.xCircle;
    toast.innerHTML = `<span style="display:inline-flex;width:18px;height:18px;">${icon}</span><span>${escapeHtml(message)}</span>`;
    toast.style.background = type === 'success' ? 'var(--color-success)' : 'var(--color-danger)';
    toast.style.display = 'flex';
    setTimeout(() => { toast.style.display = 'none'; }, 3000);
}

/** طلب بلا توكن (الدخول): mailbox-login بلا أي ترويسة مصادقة. */
async function callPublic(fnName, body) {
    const res = await fetch(`${FN_BASE}${fnName}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
}

/**
 * طلب بتوكن جلسة صندوق البريد: mailbox-api.
 * أي 401 invalid_session تعني انتهاء الجلسة: نمسح المفتاحين ونرجع للدخول.
 */
async function callMailboxApi(body) {
    const token = getSessionToken();
    if (!token) {
        showLoginView('انتهت الجلسة — سجّل الدخول مجددًا');
        return { status: 401, ok: false, data: { error: 'invalid_session' } };
    }
    const res = await fetch(`${FN_BASE}mailbox-api`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data?.error === 'invalid_session') {
        clearSession();
        showLoginView('انتهت الجلسة — سجّل الدخول مجددًا');
    }
    return { status: res.status, ok: res.ok, data };
}

async function handleLogin(event) {
    event.preventDefault();
    const email = loginEmail.value.trim();
    const password = loginPassword.value;
    if (!email || !password) {
        loginError.textContent = 'اكتب البريد وكلمة المرور';
        loginError.hidden = false;
        return;
    }
    loginSubmit.disabled = true;
    loginError.hidden = true;
    try {
        const { status, data } = await callPublic('mailbox-login', { email, password });
        if (status === 401 || data?.error === 'invalid_credentials') {
            loginError.textContent = 'بيانات الدخول غير صحيحة — تأكد من البريد وكلمة المرور';
            loginError.hidden = false;
            return;
        }
        if (status === 429 || data?.error === 'too_many_attempts') {
            loginError.textContent = 'محاولات دخول كثيرة — انتظر قليلًا ثم حاول مجددًا';
            loginError.hidden = false;
            return;
        }
        if (!data?.success || !data?.session_token) {
            loginError.textContent = data?.error || 'تعذّر تسجيل الدخول — حاول مجددًا';
            loginError.hidden = false;
            return;
        }
        localStorage.setItem(SESSION_KEY, data.session_token);
        localStorage.setItem(EMAIL_KEY, data.email || email);
        currentDisplayName = data.display_name || '';
        loginPassword.value = '';
        showMailboxView();
        await loadDashboard();
        switchTab('inbound');
    } catch (err) {
        console.error('Mailbox login error:', err);
        loginError.textContent = 'تعذّر الاتصال — تحقق من الإنترنت وحاول مجددًا';
        loginError.hidden = false;
    } finally {
        loginSubmit.disabled = false;
    }
}

async function handleLogout() {
    try {
        await callMailboxApi({ action: 'logout' });
    } catch (err) {
        console.error('Mailbox logout error:', err);
    }
    clearSession();
    currentDisplayName = '';
    emails = [];
    selectedEmailId = null;
    showLoginView();
}

async function loadDashboard({ silent = false } = {}) {
    try {
        const { ok, data } = await callMailboxApi({ action: 'dashboard' });
        if (!ok || !data?.success) return;
        statUnread.textContent = data.unread ?? 0;
        statInbox.textContent = data.inbox_total ?? 0;
        statSent.textContent = data.sent_total ?? 0;
        const unread = Number(data.unread || 0);
        inboundBadge.textContent = unread;
        inboundBadge.style.display = unread > 0 ? 'inline-flex' : 'none';
        renderRecent(data.recent || []);
    } catch (err) {
        if (!silent) console.error('Dashboard load error:', err);
    }
}

function renderRecent(recent) {
    const items = (recent || []).slice(0, 5);
    if (items.length === 0) {
        recentList.innerHTML = `
            <div class="empty-state">
                ${ICONS.inboxEmpty}
                <p>لا توجد رسائل حديثة</p>
            </div>
        `;
        return;
    }
    recentList.innerHTML = items.map((item) => {
        const party = item.direction === 'inbound' ? item.from_email : item.to_email;
        const isUnread = item.direction === 'inbound' && !item.is_read;
        return `
            <div class="recent-item ${isUnread ? 'unread' : ''}" data-id="${escapeHtml(String(item.id))}" data-direction="${escapeHtml(item.direction || 'inbound')}">
                <div class="mail-avatar">${initialsFromEmail(party)}</div>
                <div class="mail-item-body">
                    <div class="mi-top">
                        <span class="mi-from">${escapeHtml(party || '')}</span>
                        <span class="mi-time">${formatRelativeTime(item.created_at)}</span>
                    </div>
                    <div class="mi-subject">${escapeHtml(item.subject || '(بدون عنوان)')}</div>
                </div>
                ${isUnread ? '<span class="unread-dot"></span>' : ''}
            </div>
        `;
    }).join('');
    recentList.querySelectorAll('.recent-item').forEach((row) => {
        row.addEventListener('click', () => openRecent(row.dataset.id, row.dataset.direction));
    });
}

async function openRecent(id, direction) {
    if (direction !== currentDirection) {
        await switchTab(direction || 'inbound');
    }
    // الرسالة قد لا تكون ضمن أول 30 صفًا في القائمة: نفتحها بالقراءة المباشرة.
    const found = emails.find((e) => String(e.id) === String(id));
    if (found) {
        selectEmail(found.id);
        return;
    }
    try {
        const { ok, data } = await callMailboxApi({ action: 'read', id });
        if (ok && data?.success && data.email) {
            selectedEmailId = data.email.id;
            renderList();
            renderDetail(data.email);
        }
    } catch (err) {
        console.error('Open recent error:', err);
        showToast('تعذّر فتح الرسالة', 'error');
    }
}

function renderSkeleton() {
    let html = '';
    for (let i = 0; i < 6; i++) {
        html += `
            <div class="skeleton-item">
                <div class="sk-circle"></div>
                <div style="flex:1;">
                    <div class="sk-line" style="width:70%;"></div>
                    <div class="sk-line" style="width:45%;"></div>
                </div>
            </div>
        `;
    }
    mailList.innerHTML = html;
}

async function loadEmails(direction, { silent = false } = {}) {
    if (!silent) {
        renderSkeleton();
        mailListCount.textContent = '—';
        mailDetail.innerHTML = emptyDetailHtml();
        selectedEmailId = null;
    }
    try {
        const { ok, data } = await callMailboxApi({ action: 'list', direction });
        if (!ok || !data?.success) throw new Error(data?.error || 'load failed');
        emails = (data.emails || []).slice(0, PAGE_SIZE);
        renderList();
    } catch (err) {
        console.error('Error loading emails:', err);
        mailList.innerHTML = `
            <div class="empty-state">
                ${ICONS.alertTriangle}
                <p>تعذّر تحميل الرسائل، حاول التحديث مرة أخرى</p>
            </div>
        `;
        mailListCount.textContent = '—';
    }
}

function emptyDetailHtml() {
    return `
        <div class="mail-detail-empty">
            ${ICONS.mailOpen}
            <p>اختر رسالة من القائمة لعرض تفاصيلها</p>
        </div>
    `;
}

function renderList() {
    mailListCount.textContent = emails.length === 1 ? 'رسالة واحدة' : `${emails.length} رسالة`;
    if (emails.length === 0) {
        const emptyCopy = currentDirection === 'inbound'
            ? 'لا توجد رسائل واردة حتى الآن'
            : 'لم يتم إرسال أي رسائل بعد';
        mailList.innerHTML = `
            <div class="empty-state">
                ${ICONS.inboxEmpty}
                <p>${emptyCopy}</p>
            </div>
        `;
        return;
    }
    mailList.innerHTML = emails.map((email) => {
        const isUnread = currentDirection === 'inbound' && !email.is_read;
        const partyLabel = currentDirection === 'inbound' ? email.from_email : email.to_email;
        const hasAttachments = email.has_attachments === true
            || (Array.isArray(email.attachments) && email.attachments.length > 0);
        return `
            <div class="mail-item ${isUnread ? 'unread' : ''} ${String(email.id) === String(selectedEmailId) ? 'selected' : ''}" data-id="${escapeHtml(String(email.id))}">
                <div class="mail-avatar">${initialsFromEmail(partyLabel)}</div>
                <div class="mail-item-body">
                    <div class="mi-top">
                        <span class="mi-from">${escapeHtml(partyLabel || '')}</span>
                        <span class="mi-time">${formatRelativeTime(email.created_at)}</span>
                    </div>
                    <div class="mi-subject">${escapeHtml(email.subject || '(بدون عنوان)')}</div>
                    <div class="mi-bottom">
                        ${isUnread ? '<span class="unread-dot"></span>' : ''}
                        ${statusPill(email.status)}
                        ${hasAttachments ? `<span style="color:var(--color-text-secondary,#888);display:inline-flex;">${ICONS.paperclip}</span>` : ''}
                    </div>
                </div>
            </div>
        `;
    }).join('');
    mailList.querySelectorAll('.mail-item').forEach((item) => {
        item.addEventListener('click', () => selectEmail(item.dataset.id));
    });
}

async function selectEmail(id) {
    selectedEmailId = id;
    renderList();
    const email = emails.find((e) => String(e.id) === String(id));
    if (!email) return;
    try {
        const { ok, data } = await callMailboxApi({ action: 'read', id });
        if (ok && data?.success && data.email) {
            // القراءة نفسها تعلّم الرسالة كمقروءة في الخادم؛ نحدّث محليًا فورًا
            // ونعيد حساب الشارة من لوحة المعلومات.
            email.is_read = true;
            renderList();
            renderDetail(data.email);
            loadDashboard({ silent: true });
            return;
        }
        if (data?.error === 'not_found') {
            showToast('الرسالة غير موجودة', 'error');
            return;
        }
        throw new Error(data?.error || 'read failed');
    } catch (err) {
        console.error('Read email error:', err);
        renderDetail(email);
    }
}

function renderDetail(email) {
    const attachments = Array.isArray(email.attachments) ? email.attachments : [];
    const isInbound = email.direction === 'inbound';
    const partyLabel = isInbound ? email.from_email : email.to_email;

    let attachmentsHtml = '';
    if (attachments.length > 0) {
        attachmentsHtml = `
            <div class="mail-attachments">
                ${attachments.map((a) => `
                    <div class="attachment-chip" data-provider-message-id="${escapeHtml(email.provider_message_id || '')}" data-attachment-id="${escapeHtml(a.id || '')}">
                        ${ICONS.paperclip}
                        <span>${escapeHtml(a.filename || 'ملف')}</span>
                        <span class="att-download">${ICONS.download}</span>
                    </div>
                `).join('')}
            </div>
        `;
    }

    let errorHtml = '';
    if (email.error_message) {
        errorHtml = `
            <div class="mail-error-box">
                ${ICONS.alertTriangle}
                <span>${escapeHtml(email.error_message)}</span>
            </div>
        `;
    }

    mailDetail.innerHTML = `
        <div class="mail-detail-header">
            <h2>${escapeHtml(email.subject || '(بدون عنوان)')}</h2>
            <div class="mail-parties">
                <div class="mail-detail-avatar">${initialsFromEmail(partyLabel)}</div>
                <div class="mail-party-info">
                    <div><strong>${escapeHtml(partyLabel || '')}</strong></div>
                    <div class="mp-row">${ICONS.at}<span>${isInbound ? 'إلى: ' + escapeHtml(email.to_email || '') : 'من: ' + escapeHtml(email.from_email || '')}</span></div>
                    <div class="mp-row">${ICONS.calendar}<span>${formatDate(email.created_at)}</span></div>
                </div>
                <div class="mail-detail-meta-right">
                    ${statusPill(email.status)}
                </div>
            </div>
        </div>
        <div class="mail-body-wrap">
            <div id="mailBodyFrameHolder"></div>
            ${attachmentsHtml}
            ${errorHtml}
        </div>
        ${isInbound ? `
            <div class="reply-box">
                <div class="reply-box-label">${ICONS.reply}<span>رد سريع</span></div>
                <textarea id="quickReplyText" rows="4" placeholder="اكتب ردك هنا..."></textarea>
                <div class="reply-box-actions">
                    <button class="btn btn-primary btn-icon" id="quickReplyBtn">${ICONS.send}إرسال الرد</button>
                    <span id="quickReplyStatus" style="font-weight:600;font-size:0.9em;"></span>
                </div>
            </div>
        ` : ''}
    `;

    // نبني الـ iframe عن طريق الكود ونضبط srcdoc كـ property مباشرة (مش كنص جوه attribute)
    // عشان أي علامات اقتباس " جوه محتوى الإيميل متبوظش الـ HTML.
    const frameHolder = document.getElementById('mailBodyFrameHolder');
    if (frameHolder) {
        const iframe = document.createElement('iframe');
        iframe.className = 'mail-body-frame';
        iframe.setAttribute('sandbox', 'allow-same-origin');
        const bodyContent = email.html_body
            || `<pre style="font-family:inherit;white-space:pre-wrap;margin:0;padding:12px;">${escapeHtml(email.text_body || '(بدون محتوى)')}</pre>`;
        iframe.srcdoc = `<!DOCTYPE html><html dir="auto"><head><meta charset="UTF-8"><style>body{margin:0;padding:12px;font-family:Cairo,sans-serif;color:#111;line-height:1.6;word-wrap:break-word;}img{max-width:100%;}</style></head><body>${bodyContent}</body></html>`;
        frameHolder.appendChild(iframe);
        iframe.addEventListener('load', () => {
            try {
                const doc = iframe.contentDocument;
                if (doc) {
                    const h = doc.documentElement.scrollHeight;
                    iframe.style.height = Math.min(Math.max(h + 20, 160), 700) + 'px';
                }
            } catch (_e) { /* تجاهل لو تعذر الوصول */ }
        });
    }

    mailDetail.querySelectorAll('.attachment-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
            const filename = chip.querySelector('span').textContent.trim();
            downloadAttachment(chip.dataset.providerMessageId, chip.dataset.attachmentId, filename);
        });
    });

    const replyBtn = document.getElementById('quickReplyBtn');
    if (replyBtn) {
        replyBtn.addEventListener('click', () => sendQuickReply(email));
    }
}

async function downloadAttachment(providerMessageId, attachmentId, label) {
    if (!providerMessageId || !attachmentId) {
        showToast('بيانات المرفق غير مكتملة', 'error');
        return;
    }
    try {
        const { ok, data } = await callMailboxApi({
            action: 'download_attachment',
            provider_message_id: providerMessageId,
            attachment_id: attachmentId,
        });
        if (!ok || !data?.success || !data.download_url) throw new Error(data?.error || 'no download url');
        window.open(data.download_url, '_blank');
    } catch (err) {
        console.error('Attachment download error:', err);
        showToast('فشل تحميل المرفق', 'error');
    }
}

async function sendQuickReply(email) {
    const textarea = document.getElementById('quickReplyText');
    const btn = document.getElementById('quickReplyBtn');
    const status = document.getElementById('quickReplyStatus');
    const message = textarea.value.trim();
    if (!message) {
        showToast('اكتب محتوى الرد أولاً', 'error');
        return;
    }
    btn.disabled = true;
    status.textContent = 'جاري الإرسال...';
    status.style.color = 'var(--color-info)';
    try {
        const { ok, data } = await callMailboxApi({
            action: 'send',
            to: email.from_email,
            subject: email.subject ? `رد: ${email.subject}` : 'رد على رسالتك',
            text: message,
            html: escapeHtml(message).replace(/\n/g, '<br>'),
        });
        if (!ok || !data?.success) throw new Error(data?.error || 'send failed');
        showToast('تم إرسال الرد بنجاح', 'success');
        textarea.value = '';
        status.textContent = '';
        loadDashboard({ silent: true });
    } catch (err) {
        console.error('Reply send error:', err);
        const msg = err?.message === 'send_failed' ? 'فشل إرسال الرد — حاول مجددًا' : 'فشل إرسال الرد';
        showToast(msg, 'error');
        status.textContent = 'فشل الإرسال';
        status.style.color = 'var(--color-danger)';
    } finally {
        btn.disabled = false;
    }
}

function renderComposeForm() {
    selectedEmailId = null;
    renderList();
    mailDetail.innerHTML = `
        <div class="mail-detail-header">
            <h2>رسالة جديدة</h2>
        </div>
        <div class="mail-body-wrap">
            <form id="composeForm">
                <div class="form-group">
                    <label for="composeTo">إلى</label>
                    <input type="email" id="composeTo" class="form-control" placeholder="name@example.com" required dir="ltr" style="text-align:left;">
                </div>
                <div class="form-group">
                    <label for="composeSubject">الموضوع</label>
                    <input type="text" id="composeSubject" class="form-control" placeholder="موضوع الرسالة" required>
                </div>
                <div class="form-group">
                    <label for="composeBody">نص الرسالة</label>
                    <textarea id="composeBody" class="form-control" rows="8" placeholder="اكتب رسالتك هنا..." required></textarea>
                </div>
                <div class="reply-box-actions">
                    <button type="submit" class="btn btn-primary btn-icon" id="composeSendBtn">${ICONS.send}إرسال</button>
                    <button type="button" class="btn btn-secondary" id="composeCancelBtn">إلغاء</button>
                    <span id="composeStatus" style="font-weight:600;font-size:0.9em;"></span>
                </div>
            </form>
        </div>
    `;
    document.getElementById('composeForm').addEventListener('submit', sendCompose);
    document.getElementById('composeCancelBtn').addEventListener('click', () => {
        mailDetail.innerHTML = emptyDetailHtml();
    });
}

async function sendCompose(event) {
    event.preventDefault();
    const to = document.getElementById('composeTo').value.trim();
    const subject = document.getElementById('composeSubject').value.trim();
    const body = document.getElementById('composeBody').value.trim();
    const btn = document.getElementById('composeSendBtn');
    const status = document.getElementById('composeStatus');
    if (!to || !subject || !body) {
        showToast('املأ كل حقول الرسالة أولاً', 'error');
        return;
    }
    btn.disabled = true;
    status.textContent = 'جاري الإرسال...';
    try {
        const { ok, data } = await callMailboxApi({
            action: 'send',
            to,
            subject,
            text: body,
            html: escapeHtml(body).replace(/\n/g, '<br>'),
        });
        if (!ok || !data?.success) throw new Error(data?.error || 'send failed');
        showToast('تم إرسال الرسالة بنجاح', 'success');
        mailDetail.innerHTML = emptyDetailHtml();
        await switchTab('outbound');
        loadDashboard({ silent: true });
    } catch (err) {
        console.error('Compose send error:', err);
        showToast('فشل إرسال الرسالة', 'error');
        status.textContent = 'فشل الإرسال';
        status.style.color = 'var(--color-danger)';
    } finally {
        btn.disabled = false;
    }
}

async function handleChangePassword(event) {
    event.preventDefault();
    const current = currentPassword.value;
    const next = newPassword.value;
    const confirm = confirmPassword.value;
    changePasswordStatus.textContent = '';
    if (next.length < 8) {
        changePasswordStatus.textContent = 'كلمة المرور الجديدة قصيرة — 8 أحرف على الأقل';
        changePasswordStatus.style.color = 'var(--color-danger)';
        return;
    }
    if (next !== confirm) {
        changePasswordStatus.textContent = 'كلمتا المرور الجديدتان غير متطابقتين';
        changePasswordStatus.style.color = 'var(--color-danger)';
        return;
    }
    try {
        const { ok, data } = await callMailboxApi({
            action: 'change_password',
            current_password: current,
            new_password: next,
        });
        if (!ok || !data?.success) {
            if (data?.error === 'wrong_current_password') {
                changePasswordStatus.textContent = 'كلمة المرور الحالية غير صحيحة';
            } else if (data?.error === 'weak_password') {
                changePasswordStatus.textContent = 'كلمة المرور الجديدة ضعيفة — 8 أحرف على الأقل';
            } else if (data?.error === 'same_password') {
                changePasswordStatus.textContent = 'كلمة المرور الجديدة مطابقة للقديمة';
            } else {
                changePasswordStatus.textContent = data?.error || 'تعذّر تغيير كلمة المرور';
            }
            changePasswordStatus.style.color = 'var(--color-danger)';
            return;
        }
        changePasswordStatus.textContent = 'تم تغيير كلمة المرور بنجاح';
        changePasswordStatus.style.color = 'var(--color-success)';
        showToast('تم تغيير كلمة المرور بنجاح', 'success');
        changePasswordForm.reset();
    } catch (err) {
        console.error('Change password error:', err);
        changePasswordStatus.textContent = 'تعذّر تغيير كلمة المرور — حاول مجددًا';
        changePasswordStatus.style.color = 'var(--color-danger)';
    }
}

async function switchTab(direction) {
    currentDirection = direction;
    tabInbound.classList.toggle('active', direction === 'inbound');
    tabOutbound.classList.toggle('active', direction === 'outbound');
    await loadEmails(direction);
}

loginForm.addEventListener('submit', handleLogin);
logoutBtn.addEventListener('click', handleLogout);
changePasswordForm.addEventListener('submit', handleChangePassword);
composeBtn.addEventListener('click', renderComposeForm);
tabInbound.addEventListener('click', () => switchTab('inbound'));
tabOutbound.addEventListener('click', () => switchTab('outbound'));

refreshBtn.addEventListener('click', async () => {
    refreshBtn.classList.add('spinning');
    await Promise.all([
        loadEmails(currentDirection, { silent: true }),
        loadDashboard({ silent: true }),
    ]);
    setTimeout(() => refreshBtn.classList.remove('spinning'), 400);
});

// تحديث تلقائي كل 30 ثانية (نفس قواعد صندوق الأدمن): الشارة والإحصاءات
// دائمًا، والقائمة فقط لو تبويب الوارد مفتوح ولا رسالة مختارة.
setInterval(() => {
    loadDashboard({ silent: true });
    if (currentDirection === 'inbound' && !selectedEmailId) {
        loadEmails('inbound', { silent: true });
    }
}, 30000);

// عند التحميل: لو فيه توكن محفوظ نتحقق منه عبر لوحة المعلومات؛
// 401 تعني جلسة منتهية ونرجع لشاشة الدخول.
if (getSessionToken()) {
    try {
        const { ok, data } = await callMailboxApi({ action: 'dashboard' });
        if (ok && data?.success) {
            currentDisplayName = data.display_name || '';
            showMailboxView();
            statUnread.textContent = data.unread ?? 0;
            statInbox.textContent = data.inbox_total ?? 0;
            statSent.textContent = data.sent_total ?? 0;
            const unread = Number(data.unread || 0);
            inboundBadge.textContent = unread;
            inboundBadge.style.display = unread > 0 ? 'inline-flex' : 'none';
            renderRecent(data.recent || []);
            await loadEmails('inbound');
        } else if (data?.error !== 'invalid_session') {
            showLoginView('تعذّر التحقق من الجلسة — سجّل الدخول مجددًا');
        }
        // لو invalid_session فـ callMailboxApi نفسها مسحت الجلسة وعرضت الدخول.
    } catch (err) {
        console.error('Mailbox session check error:', err);
        showLoginView('تعذّر التحقق من الجلسة — تحقق من الإنترنت وحاول مجددًا');
    }
} else {
    showLoginView();
}
