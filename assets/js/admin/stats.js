import { supabase } from '/api-config.js';
import { checkAdminAuth, updateAdminUI } from './auth.js';
import { initSidebar } from './sidebar.js';

// نموذج الإحصائيات المعتمد (2026-12-26): 4 بطاقات KPI كبيرة + مؤشرات إضافية
// أصغر + لوحتا قمع واتجاه، عبر المكوّن المشترك Mad3oomStats (SVG فقط).
// مصادر البيانات هي نفسها السابقة حرفيًا: عدّادات مباشرة من profiles وtickets
// وticket_replies وbot_api_keys وuser_wallets وuser_reports وactivity_logs،
// وRPC ‏admin_platform_stats()‎ للأجهزة وجلسات/رسائل المحادثة وردود البوت.
// لا سلسلة زمنية حقيقية إلا نشاط آخر 7 أيام، فهي وحدها التي تحمل sparkline
// ولوحة الاتجاه؛ بقية البطاقات بلا sparkline بدل أي رقم مختلق.

let user = null;

// القيم null حتى تصل من مصدرها — تُعرض «—» لا صفرًا مختلقًا.
const state = {
    totalUsers: null, bannedUsers: null, users2FA: null, trustedDevices: null,
    totalTickets: null, openTickets: null, resolvedTickets: null, totalReplies: null,
    chatSessions: null, chatMessages: null, botReplies: null, activeApiKeys: null,
    totalPoints: null, approvedReports: null, proMembers: null, activityLogs: null,
    activitySeries: null, // [{label, value}] آخر 7 أيام من activity_logs
};

async function init() {
    initSidebar();
    user = await checkAdminAuth();
    if (!user) return;

    updateAdminUI(user);
    render();
    fetchAllStats();
    setupRealtimeSubscriptions();
}

function fmt(value) {
    return value === null || value === undefined ? '—' : Number(value).toLocaleString('en-US');
}

function render() {
    const S = window.Mad3oomStats;
    if (!S) return;

    const large = [
        { label: 'إجمالي المستخدمين', icon: 'users', color: '#1d6fe0', value: fmt(state.totalUsers) },
        { label: 'إجمالي التذاكر', icon: 'ticket', color: '#7c5cd6', value: fmt(state.totalTickets) },
        { label: 'جلسات المحادثة', icon: 'chat', color: '#0d9488', value: fmt(state.chatSessions) },
        {
            label: 'سجلات النشاط', icon: 'activity', color: '#d97706', value: fmt(state.activityLogs),
            // sparkline من سلسلة النشاط الحقيقية (آخر 7 أيام) فقط عند وصولها
            spark: state.activitySeries ? state.activitySeries.map(p => p.value) : null,
        },
    ];
    document.getElementById('kpiLarge').innerHTML = large.map(c => S.kpiCard(c)).join('');

    const smallRows = [
        [
            { label: 'المستخدمين المحظورين', icon: 'alert', color: '#e11d48', value: fmt(state.bannedUsers) },
            { label: 'مفعلين 2FA', icon: 'shield', color: '#16a34a', value: fmt(state.users2FA) },
            { label: 'الأجهزة الموثوقة', icon: 'card', color: '#d97706', value: fmt(state.trustedDevices) },
            { label: 'تذاكر قيد الانتظار', icon: 'clock', color: '#d97706', value: fmt(state.openTickets) },
        ],
        [
            { label: 'تذاكر تم حلها', icon: 'check', color: '#16a34a', value: fmt(state.resolvedTickets) },
            { label: 'إجمالي الردود', icon: 'chat', color: '#7c5cd6', value: fmt(state.totalReplies) },
            { label: 'إجمالي الرسائل', icon: 'chat', color: '#0d9488', value: fmt(state.chatMessages) },
            { label: 'ردود البوت', icon: 'repeat', color: '#d97706', value: fmt(state.botReplies) },
        ],
        [
            { label: 'مفاتيح API نشطة', icon: 'card', color: '#e11d48', value: fmt(state.activeApiKeys) },
            { label: 'إجمالي النقاط الموزعة', icon: 'star', color: '#d97706', value: fmt(state.totalPoints) },
            { label: 'بلاغات مقبولة', icon: 'check', color: '#16a34a', value: fmt(state.approvedReports) },
            { label: 'أعضاء PRO', icon: 'crown', color: '#7c5cd6', value: fmt(state.proMembers) },
        ],
    ];
    smallRows.forEach((row, i) => {
        document.getElementById(`kpiSmall${i + 1}`).innerHTML = row.map(c => S.kpiCard(c)).join('');
    });

    // الحفاظ على معرّفات عناصر القيم القديمة (عقد DOM قائم تعتمد عليه اختبارات
    // العرض) على عنصر الرقم داخل كل بطاقة، بنفس ترتيب البطاقات أعلاه.
    const valueIds = [
        'totalUsers', 'totalTickets', 'chatSessions', 'activityLogs',
        'bannedUsers', 'users2FA', 'trustedDevices', 'openTickets',
        'resolvedTickets', 'totalReplies', 'chatMessages', 'botReplies',
        'activeApiKeys', 'totalPoints', 'approvedReports', 'proMembers',
    ];
    document.querySelectorAll('#statsRoot .md-kpi-value .md-num')
        .forEach((el, i) => { if (valueIds[i]) el.id = valueIds[i]; });

    // قمع المستخدمين والأمان: نفس أرقام رسم «توزيع المستخدمين والحالات» السابق
    // (إجمالي، نشطين = الإجمالي ناقص المحظورين، مفعّلين 2FA).
    // تسميات مراحل قصيرة حتى لا تُقصّ عند حواف SVG؛ الأسماء الكاملة في المفتاح
    const stages = (state.totalUsers !== null && state.bannedUsers !== null && state.users2FA !== null)
        ? [
            { label: 'الإجمالي', legend: 'إجمالي المستخدمين', value: state.totalUsers },
            { label: 'نشطين', legend: 'نشطين', value: state.totalUsers - state.bannedUsers },
            { label: '2FA', legend: 'مفعلين 2FA', value: state.users2FA },
        ]
        : [];
    document.getElementById('usersFunnel').innerHTML = S.funnel(stages, '#0d9488');
    document.getElementById('funnelLegend').innerHTML = stages.length && stages[0].value
        ? stages.map(s => {
            const pct = s.value / stages[0].value * 100;
            const pctTxt = (pct % 1 ? pct.toFixed(1) : pct.toFixed(0)) + '%';
            return `<div><b>${pctTxt}</b> ${S.esc(s.legend)} — ${fmt(s.value)}</div>`;
        }).join('')
        : '';

    // اتجاه النشاط: سلسلة آخر 7 أيام الحقيقية من activity_logs
    document.getElementById('activityTrend').innerHTML =
        S.trend(state.activitySeries || [], '#2563eb');
}

async function fetchAllStats() {
    fetchUserStats();
    fetchTicketStats();
    fetchChatStats();
    fetchRewardStats();
    fetchActivitySeries();
}

/**
 * عدّادات المنصة الحقيقية عبر RPC ‏admin_platform_stats()‎ (ترحيل 174).
 * القراءة المباشرة من trusted_devices وchat_sessions وchat_messages مقصوصة
 * بـ RLS على الأدمن العادي (own/elevated فقط) فتعيد أرقامًا ناقصة؛ أمّا
 * profiles وtickets وticket_replies وbot_api_keys فالأدمن يراها كاملةً
 * أصلًا عبر سياساتها، فتبقى قراءتها المباشرة كما هي.
 * الدالة تعيد jsonb ‏{trusted_devices, chat_sessions, chat_messages, bot_replies}‎
 * (postgrest يفكّ الغلاف — data هي الكائن نفسه لا مصفوفة).
 */
async function fetchPlatformStats() {
    const { data, error } = await supabase.rpc('admin_platform_stats');
    if (error) throw error;
    if (!data || typeof data !== 'object') throw new Error('admin_platform_stats returned no data');
    return data;
}

async function fetchUserStats() {
    try {
        const { count: total } = await supabase.from('profiles').select('*', { count: 'exact', head: true });
        const { count: banned } = await supabase.from('profiles').select('*', { count: 'exact', head: true }).not('ban_status', 'in', '(none,active)');
        const { count: tfa } = await supabase.from('profiles').select('*', { count: 'exact', head: true }).eq('two_factor_enabled', true);

        state.totalUsers = total;
        state.bannedUsers = banned;
        state.users2FA = tfa;
        render();
    } catch (e) { console.error(e); }
    // عدّاد الأجهزة في try مستقل: فشل RPC لا يُسقط عدّادات المستخدمين المباشرة (والعكس)
    try {
        const { trusted_devices: devices } = await fetchPlatformStats();
        state.trustedDevices = devices;
        render();
    } catch (e) { console.error(e); }
}

async function fetchTicketStats() {
    try {
        const { count: total } = await supabase.from('tickets').select('*', { count: 'exact', head: true });
        const { count: open } = await supabase.from('tickets').select('*', { count: 'exact', head: true }).eq('status', 'open');
        const { count: resolved } = await supabase.from('tickets').select('*', { count: 'exact', head: true }).eq('status', 'resolved');
        const { count: replies } = await supabase.from('ticket_replies').select('*', { count: 'exact', head: true });

        state.totalTickets = total;
        state.openTickets = open;
        state.resolvedTickets = resolved;
        state.totalReplies = replies;
        render();
    } catch (e) { console.error(e); }
}

async function fetchChatStats() {
    try {
        const { chat_sessions: sessions, chat_messages: messages, bot_replies: bot } = await fetchPlatformStats();

        state.chatSessions = sessions;
        state.chatMessages = messages;
        state.botReplies = bot;
        render();
    } catch (e) { console.error(e); }
    // عدّاد المفاتيح في try مستقل: فشل RPC لا يُسقطه (والعكس)
    try {
        const { count: api } = await supabase.from('bot_api_keys').select('*', { count: 'exact', head: true }).eq('status', 'active');

        state.activeApiKeys = api;
        render();
    } catch (e) { console.error(e); }
}

async function fetchRewardStats() {
    try {
        const { data: wallets } = await supabase.from('user_wallets').select('total_points');
        state.totalPoints = wallets?.reduce((sum, w) => sum + (w.total_points || 0), 0) || 0;

        const { count: approved } = await supabase.from('user_reports').select('*', { count: 'exact', head: true }).eq('status', 'approved');
        state.approvedReports = approved;

        const { count: pro } = await supabase.from('user_wallets').select('*', { count: 'exact', head: true }).eq('is_pro', true);
        state.proMembers = pro;

        const { count: logs } = await supabase.from('activity_logs').select('*', { count: 'exact', head: true });
        state.activityLogs = logs;
        render();
    } catch (e) { console.error(e); }
}

async function fetchActivitySeries() {
    try {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

        const { data: logs } = await supabase
            .from('activity_logs')
            .select('created_at')
            .gte('created_at', sevenDaysAgo.toISOString());

        const countsByDay = {};
        const labels = [];

        for (let i = 6; i >= 0; i--) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            const label = `${d.getDate()}/${d.getMonth() + 1}`;
            const dateStr = d.toISOString().split('T')[0];
            countsByDay[dateStr] = 0;
            labels.push(label);
        }

        logs?.forEach(log => {
            const dateStr = log.created_at.split('T')[0];
            if (countsByDay[dateStr] !== undefined) countsByDay[dateStr]++;
        });

        const values = Object.keys(countsByDay).sort().map(key => countsByDay[key]);
        state.activitySeries = labels.map((label, i) => ({ label, value: values[i] }));
        render();
    } catch (e) { console.error(e); }
}

function setupRealtimeSubscriptions() {
    const tables = ['profiles', 'tickets', 'ticket_replies', 'chat_sessions', 'chat_messages', 'user_wallets', 'user_reports', 'activity_logs'];
    tables.forEach(table => {
        supabase.channel(`stats-${table}`).on('postgres_changes', { event: '*', schema: 'public', table }, () => {
            if (table === 'profiles') fetchUserStats();
            if (table === 'tickets' || table === 'ticket_replies') fetchTicketStats();
            if (table === 'chat_sessions' || table === 'chat_messages') fetchChatStats();
            if (table === 'user_wallets' || table === 'user_reports') fetchRewardStats();
            if (table === 'activity_logs') { fetchRewardStats(); fetchActivitySeries(); }
        }).subscribe();
    });
}

init();
