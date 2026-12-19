import { supabase } from './api-config.js';

/**
 * تنقية أي نص قادم من قاعدة البيانات قبل حقنه داخل innerHTML
 * لمنع هجمات XSS (Cross-Site Scripting).
 */
function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * سياسة رابط الإعلان R-7أ (التفاصيل في جسم الدالة): https لأي مضيف فقط.
 */
function sanitizeUrl(url) {
    // R-7أ: رابط الإعلان خارجي بطبيعته ويكتبه الأدمن/المالك (placeholder
    // https://example.com/promo في admin/settings.html) فيبقى أي مضيف،
    // لكن https فقط: http و//host يُرقّيان إلى https (// خارجي صريح)،
    // وuserinfo والشرطة العكسية والمسافة والاقتباس والنسبي مرفوضة.
    // الناتج مهرّب لسياق سمة HTML داخل innerHTML.
    if (!url || typeof url !== 'string') return '';
    const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!cleaned || /[\s\\"'<>`]/.test(cleaned)) return '';
    let parsed;
    try {
        parsed = new URL(cleaned.startsWith('//') ? `https:${cleaned}` : cleaned);
    } catch { return ''; }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
        || parsed.username || parsed.password) return '';
    parsed.protocol = 'https:';
    return escapeHtml(parsed.href);
}

async function fetchAdsSettings() {
    const { data, error } = await supabase
        .from('ads_settings')
        .select('enabled,content,link')
        .limit(1)
        .maybeSingle();
    if (error) throw error;
    return data;
}

async function initAdsTicker() {
    // الشريط زينة اختيارية: فشل جلبه (شبكة عابرة مثلًا) لا يكسر الصفحة
    // ولا يُسجَّل خطأً — error-tracker يلتقط console.error فيلوّث
    // site_errors، ويلتقط فشل fetch نفسه أصلًا. محاولة ثانية واحدة بعد
    // مهلة قصيرة للعابر، ثم صمت (console.warn لا يلتقطه المتعقّب).
    let ads = null;
    try {
        ads = await fetchAdsSettings();
    } catch (firstErr) {
        try {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            ads = await fetchAdsSettings();
        } catch (err) {
            console.warn('Ads ticker skipped:', err?.message || err);
            return;
        }
    }
    if (ads && ads.enabled && ads.content) {
        renderTicker(ads);
    }
}

function renderTicker(ads) {
    // Check if ticker already exists
    if (document.querySelector('.news-ticker-container')) return;

    const ticker = document.createElement('div');
    ticker.className = 'news-ticker-container';
    ticker.style.display = 'block';

    const safeContent = escapeHtml(ads.content);
    const safeLink = sanitizeUrl(ads.link);

    const content = safeLink
        ? `${safeContent} <a href="${safeLink}" target="_blank" rel="noopener noreferrer">اضغط هنا للمزيد</a>`
        : safeContent;

    ticker.innerHTML = `
        <div class="news-ticker-content">
            <div class="news-ticker-item">${content}</div>
            <div class="news-ticker-item">${content}</div>
            <div class="news-ticker-item">${content}</div>
        </div>
    `;

    // Insert at the very top of the body
    document.body.prepend(ticker);
}

// Run when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAdsTicker);
} else {
    initAdsTicker();
}
