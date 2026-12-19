/**
 * site-errors-model.js — منطق عرض أخطاء الموقع المشترك بين
 * /admin/errors.html و/owner/status.html.
 *
 * مرآة واجهة لتصنيف القاعدة (ترحيل 20261211150000): المكوّن من
 * الرسالة/المصدر/الصفحة، والمصدر host+path بلا query/hash، ومفتاح
 * التجميع النوع+الرسالة+المصدر — حتى لا تندمج «HTTP 400» من
 * hub-agent-runtime مع «HTTP 400» من مصدر آخر كما كان يحدث.
 * دوال نقية بلا DOM ولا شبكة، مختبرة في tests/site-errors-model.test.mjs.
 */

export const COMPONENT_LABELS = {
    'hub-agent-runtime': 'Agent Hub (hub-agent-runtime)',
    'whatsapp-dashboard': 'لوحة واتساب',
    'whatsapp-graph': 'واتساب Graph API',
    'auth': 'المصادقة',
    'storage': 'التخزين',
    'realtime': 'البث المباشر',
    'main-api': 'API الرئيسية (REST)',
    'edge-functions': 'دوال Edge',
    'email': 'البريد',
    'cdn-assets': 'ملفات CDN خارجية',
    'web-pages': 'صفحات الموقع',
    'other': 'أخرى'
};

export const ERROR_TYPE_LABELS = {
    js: 'JavaScript',
    network: 'شبكة / API',
    promise: 'Promise',
    resource: 'تحميل مورد',
    console: 'كونسول',
    unhandled: 'غير معالَج'
};

/** مكوّنات تحت المراقبة دائمًا في صفحة الحالة (حتى بلا أخطاء مرصودة). */
export const WATCHED_COMPONENTS = [
    'hub-agent-runtime', 'whatsapp-dashboard', 'main-api',
    'edge-functions', 'auth', 'storage', 'email'
];

const lower = (v) => String(v ?? '').toLowerCase();

/** مصدر موحَّد: host+path بلا query/hash — لا تُعرض معاملات قد تحمل رموزًا. */
export function sourceKey(error) {
    const raw = String(error?.file_name || error?.page_url || '').trim();
    if (!raw) return 'unknown';
    return raw.replace(/^https?:\/\//i, '').replace(/[?#].*$/, '').toLowerCase().slice(0, 200) || 'unknown';
}

/** مصدر للعرض: المسار وحده لروابط Supabase، وhost+path لغيرها. */
export function sourceLabel(error) {
    const key = typeof error === 'string' ? error : sourceKey(error);
    const supa = key.match(/^[^/]+\.supabase\.co(\/.*)$/);
    return supa ? supa[1] : key;
}

export function classifyComponent(error) {
    const all = lower(`${error?.message || ''} ${error?.file_name || ''} ${error?.page_url || ''}`);
    const page = lower(error?.page_url);
    if (all.includes('hub-agent-runtime')) return 'hub-agent-runtime';
    if (all.includes('graph.facebook.com') || all.includes('graph-video.facebook.com')) return 'whatsapp-graph';
    if (page.includes('wa.mad3oom.com') || all.includes('whatsapp integration')) return 'whatsapp-dashboard';
    if (all.includes('/auth/v1') || /:\/\/auth\./.test(all)) return 'auth';
    if (all.includes('/storage/v1')) return 'storage';
    if (all.includes('/realtime/v1')) return 'realtime';
    if (all.includes('/rest/v1')) return 'main-api';
    if (all.includes('/functions/v1')) return 'edge-functions';
    if (all.includes('api.resend.com') || all.includes('resend')) return 'email';
    if (/cdn\.jsdelivr\.net|unpkg\.com|fonts\.googleapis\.com|fonts\.gstatic\.com/.test(all)) return 'cdn-assets';
    if (page.includes('mad3oom.com')) return 'web-pages';
    return 'other';
}

export const componentLabel = (key) => COMPONENT_LABELS[key] || key || 'غير معروف';

/** رسالة موحَّدة للتجميع: بلا روابط، لكن بالأرقام (HTTP 400 ≠ 502). */
export function normalizeMessage(message) {
    return lower(message).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);
}

export function groupKey(error) {
    return `${error?.type || ''}|${normalizeMessage(error?.message)}|${sourceKey(error)}`;
}

/**
 * تجميع صفوف خام (احتياطي عند غياب RPC التجميع الخادمي):
 * عدّ وأول/آخر ظهور وكل المعرّفات، مرتبة بآخر ظهور تنازليًا.
 */
export function groupErrors(rows) {
    const map = new Map();
    for (const err of rows || []) {
        const key = `${groupKey(err)}|${err.status || ''}`;
        const at = new Date(err.created_at).getTime();
        let g = map.get(key);
        if (!g) {
            g = {
                ...err,
                group_key: null,
                client_group_key: key,
                component_key: classifyComponent(err),
                source_key: sourceKey(err),
                ids: [],
                count: 0,
                first_seen: err.created_at,
                last_seen: err.created_at
            };
            map.set(key, g);
        }
        g.ids.push(err.id);
        g.count += 1;
        if (at < new Date(g.first_seen).getTime()) g.first_seen = err.created_at;
        if (at >= new Date(g.last_seen).getTime()) {
            g.last_seen = err.created_at;
            g.message = err.message;
            g.file_name = err.file_name;
            g.page_url = err.page_url;
            g.stack_trace = err.stack_trace;
            g.latest_id = err.id;
        }
    }
    return [...map.values()].sort((a, b) => new Date(b.last_seen) - new Date(a.last_seen));
}

/** رابط آمن للعرض: https فقط — page_url يأتي من إدراج anon. R-7 بقايا:
 * http يُرقّى إلى https (لا رابط http حي من قيمة مخزنة)، وuserinfo
 * والشرطة العكسية والمسافة والاقتباس والتحكم مرفوضة قبل التحليل
 * (المحلّل يحذف tab/newline بصمت فيخفي التمويه). */
export function safeHref(url) {
    if (!url || typeof url !== 'string') return null;
    const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!cleaned || /[\s\\"'<>`]/.test(cleaned)) return null;
    try {
        const u = new URL(cleaned);
        if ((u.protocol !== 'https:' && u.protocol !== 'http:')
            || u.username || u.password) return null;
        u.protocol = 'https:';
        return u.href;
    } catch {
        return null;
    }
}

/** إخفاء ما يشبه الرموز في نص يُعرض أو يُنسخ (رسائل/روابط من المتصفح). */
export function redactSecrets(text) {
    return String(text ?? '')
        .replace(/(access_token|refresh_token|apikey|api_key|token|password|secret)=([^\s&#]+)/gi, '$1=•••')
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/g, 'Bearer •••')
        .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '•••');
}

/** وقت بتوقيت القاهرة صراحة، لا بتوقيت جهاز العارض. */
export function formatCairo(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('ar-EG', {
        timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short'
    }) + ' (القاهرة)';
}

export function timeAgoAr(iso, now = Date.now()) {
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return '—';
    const seconds = Math.floor((now - t) / 1000);
    if (seconds < 0) return 'في المستقبل (ساعة جهاز المُبلِّغ متقدمة)';
    if (seconds < 60) return 'منذ لحظات';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `منذ ${minutes} ${minutes === 1 ? 'دقيقة' : 'دقائق'}`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `منذ ${hours} ${hours === 1 ? 'ساعة' : 'ساعات'}`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `منذ ${days} ${days === 1 ? 'يوم' : 'أيام'}`;
    return formatCairo(iso);
}
