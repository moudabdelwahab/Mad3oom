/**
 * users-hub-model.js — منطق صفحة «المستخدمين» الموحّدة (بلا DOM ولا شبكة).
 *
 * الصفحة تجمع في مكان واحد ما كان موزّعًا على ثماني صفحات: كل المستخدمين،
 * المحظورون، العملاء، Super Users، مستخدميني، طلبات الحسابات، طلبات حسابات
 * الشركات، قائمة الانتظار.
 *
 * من يرى أي تبويب: نفس القواعد التي كانت تُظهر روابطها في القائمة الجانبية
 * (sidebar.js → applySidebarPermissions)، منقولة كما هي. الإخفاء هنا تنظيم
 * عرض فقط: كل صفحة وكل دالة تتحقق في القاعدة بنفسها.
 *
 * وضع التضمين (embed=1 داخل لوحة المالك): التبويبات المستضافة (src) تُخفى —
 * صفحاتها (/admin/customers.html وSuper Users و«مستخدميني» وطلبات الحسابات
 * وطلبات الشركات وقائمة الانتظار) لوحات إدارية أخرى، وقاعدة «لا رابط من لوحة
 * المالك إلى لوحة أخرى» تمنع فتحها من هنا. لا صفحات مالك بديلة لها بعد في
 * هذا الفرع، فالإخفاء هو السلوك حتى تُبنى مساراتها الأصلية. يبقى تبويبا
 * القائمة نفسها («كل المستخدمين» و«المحظورون») وهما الوحيدان بلا src.
 */
import { isAccountRestricted } from '../account-status.js';

/** التبويبات بترتيب العرض. src = الصفحة القائمة التي يستضيفها التبويب (وضع التضمين). */
export const HUB_TABS = Object.freeze([
    { id: 'all',             label: 'كل المستخدمين' },
    { id: 'customers',       label: 'العملاء',               src: '/admin/customers.html' },
    { id: 'superUsers',      label: 'Super Users',           src: '/admin/super-users.html' },
    { id: 'myUsers',         label: 'مستخدميني',              src: '/admin/my-users.html' },
    { id: 'banned',          label: 'المحظورون' },
    { id: 'accountRequests', label: 'طلبات الحسابات',         src: '/admin/account-requests.html' },
    { id: 'companyRequests', label: 'طلبات حسابات الشركات',   src: '/admin/company-requests.html' },
    { id: 'waitlist',        label: 'قائمة الانتظار',          src: '/admin/waitlist.html' }
]);

/**
 * التبويبات المتاحة لصلاحيات الحساب الحالي.
 * access: { isAdmin, isSupport, isSuperUser, isMainAdmin } كما يحسبها sidebar.js.
 *
 * opts.embedded: الصفحة مضمّنة في لوحة المالك (?embed=1) — تُخفى التبويبات
 * المستضافة (src) لأن صفحاتها لوحات إدارية أخرى بلا بديل مالك بعد؛ يبقى
 * تبويبا القائمة نفسها («كل المستخدمين» و«المحظورون»).
 *
 * المقابلة مع الروابط القديمة:
 *   all, banned, customers, accountRequests → كانت ضمن STAFF_ONLY_LINK_IDS
 *     (تُخفى عن Super User الصِّرف)، والعملاء وطلبات الحسابات للأدمن فقط.
 *   companyRequests, waitlist → للأدمن فقط.
 *   superUsers → للأدمن الرئيسي فقط (has_elevated_authority).
 *   myUsers → لـ Super User أو الأدمن.
 */
export function visibleHubTabs(access = {}, { embedded = false } = {}) {
    const { isAdmin = false, isSupport = false, isSuperUser = false, isMainAdmin = false } = access;
    const pureSuperUser = isSuperUser && !isAdmin && !isSupport && !isMainAdmin;
    const allowed = {
        all: !pureSuperUser,
        banned: !pureSuperUser,
        customers: isAdmin && !pureSuperUser,
        accountRequests: isAdmin && !pureSuperUser,
        companyRequests: isAdmin,
        waitlist: isAdmin,
        superUsers: isMainAdmin,
        myUsers: isSuperUser || isAdmin
    };
    // في وضع التضمين داخل لوحة المالك: بلا تبويبات مستضافة (صفحات /admin/ أخرى).
    return HUB_TABS.filter(t => allowed[t.id] && (!embedded || !t.src));
}

/** التبويب المطلوب من الـhash إن كان متاحًا، وإلا أول تبويب متاح. */
export function resolveHubTab(hash, tabs) {
    const wanted = String(hash || '').replace(/^#/, '');
    return tabs.find(t => t.id === wanted)?.id || tabs[0]?.id || null;
}

export const ROLE_LABELS = Object.freeze({
    user: 'مستخدم',
    super_user: 'مستخدم مميز',
    admin: 'مدير',
    support: 'دعم فني',
    platform_owner: 'مالك المنصة'
});

export function roleLabel(role) {
    return ROLE_LABELS[role] || ROLE_LABELS.user;
}

/**
 * محظور فعلًا — نفس شرط is_banned() في القاعدة (account-status.js). كان هنا u.status === 'banned'، و profiles بلا
 * عمود status: فلا يظهر أحد محظورًا، ولا يعمل الحظر نفسه.
 */
export const isBanned = (u) => isAccountRestricted(u);

/** نص البحث: الاسم والبريد والجوال، بلا اعتبار لحالة الأحرف أو المسافات الزائدة. */
function haystack(u) {
    return [u.full_name, u.email, u.phone, u.whatsapp_phone].filter(Boolean).join(' ').toLowerCase();
}

/**
 * تصفية وترتيب قائمة المستخدمين في المتصفح (الصفحة تجلب الملفات كلها كما كانت).
 * filters: { q, role, status: ''|'active'|'banned'|'frozen', from, to (YYYY-MM-DD), sort }
 * frozen: Map/Set لمعرّفات المحافظ المجمّدة (اختياري).
 */
export function filterUsers(users, filters = {}, frozen = null) {
    const q = String(filters.q || '').trim().toLowerCase();
    const from = filters.from ? new Date(`${filters.from}T00:00:00`) : null;
    const to = filters.to ? new Date(`${filters.to}T23:59:59.999`) : null;
    const isFrozen = (id) => !!(frozen && (frozen.get ? frozen.get(id) : frozen.has(id)));

    const rows = (users || []).filter(u => {
        if (q && !haystack(u).includes(q)) return false;
        if (filters.role && (u.role || 'user') !== filters.role) return false;
        if (filters.status === 'banned' && !isBanned(u)) return false;
        if (filters.status === 'active' && isBanned(u)) return false;
        if (filters.status === 'frozen' && !isFrozen(u.id)) return false;
        const created = u.created_at ? new Date(u.created_at) : null;
        if (from && (!created || created < from)) return false;
        if (to && (!created || created > to)) return false;
        return true;
    });

    const byName = (u) => String(u.full_name || u.email || '');
    const byDate = (u) => (u.created_at ? Date.parse(u.created_at) : 0);
    const sorters = {
        newest: (a, b) => byDate(b) - byDate(a),
        oldest: (a, b) => byDate(a) - byDate(b),
        name: (a, b) => byName(a).localeCompare(byName(b), 'ar'),
        points: (a, b) => (Number(b.points) || 0) - (Number(a.points) || 0)
    };
    return rows.sort(sorters[filters.sort] || sorters.newest);
}

/**
 * تحويل «تعيين نقاط مطلقة» إلى نداء manage_user_points (134/147) —
 * الدالة تقبل فرقًا فقط (amount_change) مع 'add'/'deduct'، لا قيمة مطلقة،
 * وتكتب user_wallets وحده (لا profiles.points). الوسائط بأسمائها الحيّة
 * حرفيًا: target_user_email, amount_change, action_type.
 * ترجع null حين لا تغيير (نفس القيمة) أو بلا بريد (الـRPC يردّ
 * USER_NOT_FOUND)؛ والرفض لغير المخوَّل يأتي من الـRPC نفسه
 * { success:false, error_code:'UNAUTHORIZED' } لا 42501 خام.
 */
export function pointsEditCall({ email, currentPoints, newPoints }) {
    if (!email) return null;
    const current = Number(currentPoints) || 0;
    const next = Number(newPoints);
    if (!Number.isFinite(next) || next < 0) return null;
    const delta = next - current;
    if (delta === 0) return null;
    return {
        rpc: 'manage_user_points',
        args: {
            target_user_email: email,
            amount_change: Math.abs(delta),
            action_type: delta > 0 ? 'add' : 'deduct'
        }
    };
}

/**
 * إجراءات قائمة «خيارات» لصف مستخدم — نفس الإجراءات القائمة قبلًا، بنفس شروطها:
 *   view        «عرض» (الدخول كمستخدم) — كان زرًّا في كل صف.
 *   points      «النقاط» — كان زرًّا في كل صف.
 *   role:*      تغيير الصلاحية — كان في النافذة الجانبية، ومخفي حين يفتح
 *               Super User خياراته هو.
 *   ban/unban   الحظر (النافذة) وإلغاؤه (صفحة المحظورين).
 *   freeze      تجميد الرصيد — كان يظهر فقط لحساب الدعم الرئيسي.
 *   sie         إعدادات SIE — لمن ترجع له is_sie_admin() true فقط.
 *   copyEmail   نسخ البريد (لا يغيّر شيئًا).
 * ctx: { viewer: { id, role, email }, isSieAdmin, canManageCentralWallet, frozen: boolean }
 */
export function userActions(target, ctx = {}) {
    const viewer = ctx.viewer || {};
    const isSelf = !!viewer.id && viewer.id === target.id;
    const superUserSelf = isSelf && viewer.role === 'super_user';
    const role = target.role || 'user';
    const actions = [
        { id: 'view', label: 'عرض الحساب (الدخول كمستخدم)' },
        { id: 'points', label: 'تعديل النقاط' }
    ];
    if (!superUserSelf) {
        actions.push({ group: 'تغيير الصلاحية' });
        // super_user ليست رتبة في القاعدة (profiles_role_check) — كان الخيار يُرفض دائمًا
        for (const [r, label] of [['user', 'عضو'], ['admin', 'Admin']]) {
            actions.push({ id: `role:${r}`, label, current: role === r });
        }
    }
    actions.push({ group: 'الحساب' });
    // التجميد عبر manage_user_points ← can_manage_central_wallet() (117): support@ كما كان، أو المالك في سياقه —
    // من القاعدة (platform-authority.js)، لا من بريد المشاهد
    if (ctx.canManageCentralWallet === true) {
        actions.push({ id: 'freeze', label: ctx.frozen ? 'إلغاء تجميد الرصيد' : 'تجميد الرصيد' });
    }
    if (ctx.isSieAdmin) actions.push({ id: 'sie', label: 'إعدادات محرك الدعم (SIE)…' });
    if (target.email) actions.push({ id: 'copyEmail', label: 'نسخ البريد الإلكتروني' });
    actions.push(isBanned(target)
        ? { id: 'unban', label: 'إلغاء الحظر' }
        : { id: 'ban', label: 'حظر المستخدم', danger: true });
    return actions;
}
