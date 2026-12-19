import { logout } from '/auth-client.js';
import { guardPage } from '/assets/js/page-guard.js';

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
}

// R-7 بقايا: أفاتار الأدمن: المصدر المثبت الوحيد رفع avatars (account-service uploadAvatar/getPublicUrl) إلى Supabase Storage
// ومسار داخلي؛ لا صورة خارجية مثبتة. الناتج مهرّب لسياق سمة HTML.
// أي مضيف/مخطط آخر أو userinfo أو منفذ غير قياسي يُرفض؛ //host خارجي
// صريح يُرقّى https ويخضع لنفس القائمة، وhttp يُرقّى https، والشرطة
// العكسية والمسافة والاقتباس مرفوضة في أي موضع فلا تجاوز /\evil.
function sanitizeUrl(url) {
    if (!url || typeof url !== 'string') return '';
    const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!cleaned || /[\s\\"'<>`]/.test(cleaned)) return '';
    if ((cleaned.startsWith('/') && !cleaned.startsWith('//')) || cleaned.startsWith('./')) {
        return escapeHtml(cleaned);
    }
    let parsed;
    try {
        parsed = new URL(cleaned.startsWith('//') ? `https:${cleaned}` : cleaned);
    } catch { return ''; }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
        || parsed.username || parsed.password || parsed.port) return '';
    const isStorage = parsed.hostname === 'srnelrdpqkcntbgudyto.supabase.co'
        && parsed.pathname.startsWith('/storage/v1/object/');
    if (!isStorage) return '';
    parsed.protocol = 'https:';
    return escapeHtml(parsed.href);
}

/**
 * حارس صفحات لوحة الإدارة.
 *
 * كان يحوّل كل رفض إلى /login.html — بما فيه رفض حساب جلسته سليمة تمامًا
 * (مالك شركة برتبة super_user مثلًا). ولأن login.html بيلاقي الجلسة قائمة
 * فبيرجّعه للوحة شركته، كانت النتيجة حلقة لا نهائية عند أي زر يقود لصفحة
 * إدارية. دلوقتي: مفيش جلسة → صفحة الدخول؛ جلسة بلا صلاحية → رسالة صريحة.
 */
export async function checkAdminAuth() {
    return guardPage('admin');
}

export async function handleLogout() {
    await logout();
    window.location.replace('/login.html');
}

// آخر مستخدم عُرض في الشريط: القائمة تُجلب بعد التحقق أحيانًا، فتعيد sidebar.js
// تطبيق الهوية بعد تركيبها بدل أن يبقى الحرف الافتراضي «A».
let lastAdminUser = null;

export function refreshAdminIdentity() {
    if (lastAdminUser) updateAdminUI(lastAdminUser);
}

/** الاسم بجوار الصورة الرمزية في الشريط العلوي — نص فقط، لا HTML. */
function renderAdminUserName(adminAvatarBtn, displayName) {
    const meta = document.createElement('span');
    meta.className = 'nav-user-meta';
    const name = document.createElement('span');
    name.className = 'nav-user-name';
    name.id = 'adminUserName';
    name.textContent = displayName;
    const greeting = document.createElement('span');
    greeting.className = 'nav-user-greeting';
    greeting.setAttribute('data-i18n', 'nav_greeting');
    greeting.textContent = window.languageManager?.translate?.('nav_greeting') || 'مرحبًا';
    meta.append(name, greeting);
    adminAvatarBtn.prepend(meta);
}

export function updateAdminUI(user) {
    if (user) {
        lastAdminUser = user;
        const profile = user.profile || {};
        const adminInitial = document.getElementById('adminInitial');
        const adminBadgeContainer = document.getElementById('adminBadgeContainer');
        const adminAvatarBtn = document.getElementById('adminAvatarBtn');

        if (adminInitial) {
            const nameForInitial = profile.full_name || user.email || 'A';
            adminInitial.textContent = nameForInitial.charAt(0).toUpperCase();
        }

        // الارتباط بشركة لا يفتح لوحة الإدارة إطلاقًا (C2/H4): الرتبة هوية حساب،
        // وصلاحيات الشركة تأتي من العلاقة، والخدمات من الاشتراك.
        const isAdmin = ['admin', 'support', 'platform_owner'].includes(profile.role);
        if (isAdmin && adminBadgeContainer) {
            adminBadgeContainer.style.display = 'block';
        }

        if (adminAvatarBtn) {
            const avatarUrl = sanitizeUrl(profile.avatar_url);
            if (avatarUrl) {
                adminAvatarBtn.innerHTML = `<img src="${avatarUrl}" class="nav-avatar" alt="Profile">`;
            } else {
                const nameForInitial = profile.full_name || user.email || 'A';
                const initial = nameForInitial.charAt(0).toUpperCase();
                adminAvatarBtn.innerHTML = `<div class="avatar-circle">${escapeHtml(initial)}</div>`;
            }
            renderAdminUserName(adminAvatarBtn, profile.full_name || user.email || '');
        }
    }
}
