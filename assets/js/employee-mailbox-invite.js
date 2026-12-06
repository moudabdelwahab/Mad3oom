import { SUPABASE_CONFIG } from '/supabase-config.js';

// صفحة قبول دعوة بريد الموظف: بلا دخول، وبلا عميل Supabase.
// التوكن يأتي من ?token= في الرابط، ويُستخدم مرة واحدة لتعيين كلمة المرور.
const FN_BASE = `${SUPABASE_CONFIG.url}/functions/v1/`;
const SESSION_KEY = 'mad3oom-mailbox-session';
const EMAIL_KEY = 'mad3oom-mailbox-email';

const inviteError = document.getElementById('inviteError');
const inviteValid = document.getElementById('inviteValid');
const inviteEmail = document.getElementById('inviteEmail');
const inviteDisplayName = document.getElementById('inviteDisplayName');
const inviteExpiry = document.getElementById('inviteExpiry');
const setPasswordForm = document.getElementById('setPasswordForm');
const newPassword = document.getElementById('newPassword');
const confirmPassword = document.getElementById('confirmPassword');
const inviteFormError = document.getElementById('inviteFormError');
const setPasswordSubmit = document.getElementById('setPasswordSubmit');

const token = new URLSearchParams(window.location.search).get('token');

function showInvalidState() {
    inviteValid.hidden = true;
    inviteError.hidden = false;
}

function showValidState(email, displayName, expiresAt) {
    inviteError.hidden = true;
    inviteValid.hidden = false;
    inviteEmail.textContent = email || '';
    inviteDisplayName.textContent = displayName || '';
    if (expiresAt) {
        const d = new Date(expiresAt);
        inviteExpiry.textContent = `الرابط صالح حتى ${d.toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' })}`;
        inviteExpiry.hidden = false;
    }
}

function showFormError(message) {
    inviteFormError.textContent = message;
    inviteFormError.hidden = false;
}

async function loadInviteInfo() {
    if (!token) {
        showInvalidState();
        return;
    }
    try {
        const res = await fetch(`${FN_BASE}mailbox-invite-accept`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'info', token }),
        });
        const data = await res.json().catch(() => ({}));
        if (!data?.success || !data.valid) {
            showInvalidState();
            return;
        }
        showValidState(data.email, data.display_name, data.expires_at);
    } catch (err) {
        console.error('Invite info error:', err);
        showInvalidState();
    }
}

async function handleSetPassword(event) {
    event.preventDefault();
    const password = newPassword.value;
    const confirm = confirmPassword.value;
    inviteFormError.hidden = true;
    if (password.length < 8) {
        showFormError('كلمة المرور قصيرة — 8 أحرف على الأقل');
        return;
    }
    if (password !== confirm) {
        showFormError('كلمتا المرور غير متطابقتين');
        return;
    }
    setPasswordSubmit.disabled = true;
    try {
        const res = await fetch(`${FN_BASE}mailbox-invite-accept`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'accept', token, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!data?.success) {
            if (data?.error === 'invalid_or_expired') {
                showInvalidState();
                return;
            }
            if (data?.error === 'weak_password') {
                showFormError('كلمة المرور ضعيفة — 8 أحرف على الأقل');
                return;
            }
            if (data?.error === 'disabled') {
                showFormError('هذا البريد معطّل — تواصل مع الأدمن');
                return;
            }
            showFormError(data?.error || 'تعذّر تعيين كلمة المرور — حاول مجددًا');
            return;
        }
        localStorage.setItem(SESSION_KEY, data.session_token);
        localStorage.setItem(EMAIL_KEY, data.email || inviteEmail.textContent);
        window.location.href = '/employee-mailbox.html';
    } catch (err) {
        console.error('Invite accept error:', err);
        showFormError('تعذّر الاتصال — تحقق من الإنترنت وحاول مجددًا');
    } finally {
        setPasswordSubmit.disabled = false;
    }
}

setPasswordForm.addEventListener('submit', handleSetPassword);

await loadInviteInfo();
