/**
 * invoice-policy.js — مواءمة فاتورة المحاسبة عند الإطلاق المختصر
 * (قرار المالك 2026-12-22): الفاتورة من price_snapshot بالجنيه بمبلغ
 * مطابق للتحويل، أو لا فاتورة تلقائية أصلًا — لا فاتورة من كتالوج
 * خارجي بسعر قديم أو عملة دولار تناقض التحويل الصحيح.
 *
 * ترتيب المصادر:
 *   1. price_snapshot على الاشتراك (المبلغ المجمّد وقت الشراء/التجديد،
 *      فيحفظ سعر المشترك القائم لنهاية فترته) بشرط عملة EGP صريحة.
 *   2. كتالوج المحاسبة فقط إن طابق السعر المعتمد للباقتين بالجنيه
 *      حرفيًا (مواءمة مثبتة، لا افتراض).
 *   غير ذلك: تخطّي مع سبب مُبلَّغ، ويبقى قرار الإصدار اليدوي/المواءمة
 *   للمالك. الباقات المغلقة للجدد (whatsapp/bundle/store) لا تُفوتر
 *   من الكتالوج أبدًا؛ من snapshot فقط إن وُجد.
 *
 * وحدة خالصة بلا Deno ولا شبكة، مُختبَرة في
 * tests/t2-3-mcp-bot-accounting-pi.test.mjs.
 */

export const APPROVED_PLAN_PRICES = Object.freeze({
    support: Object.freeze({ monthly: 1599, yearly: 15990, currency: 'EGP' }),
    ultimate: Object.freeze({ monthly: 2599, yearly: 25990, currency: 'EGP' }),
});

function parseSnapshot(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
        try { return JSON.parse(raw); } catch { return null; }
    }
    return typeof raw === 'object' ? raw : null;
}

/**
 * @param {{plan?:string, billing_cycle?:string, price_snapshot?:unknown}} sub
 * @param {{price?:unknown, currency?:unknown}|null} catalogPlan صف service_plans المطابق أو null
 * @returns {{amount:number, currency:'EGP', source:string} | {skip:true, reason:string}}
 */
export function resolveInvoiceAmount(sub, catalogPlan) {
    const snapshot = parseSnapshot(sub?.price_snapshot);
    if (snapshot) {
        const amount = Number(snapshot.amount ?? snapshot.total ?? snapshot.price);
        const currency = snapshot.currency;
        if (Number.isFinite(amount) && amount > 0 && currency === 'EGP') {
            return { amount, currency: 'EGP', source: 'price_snapshot' };
        }
        // Snapshot موجود لكنه غير قابل للفوترة بأمان (عملة غير الجنيه
        // أو مبلغ مفقود): لا نسقط للكتالوج فيناقض التحويل.
        return { skip: true, reason: 'snapshot_not_egp' };
    }

    const approved = APPROVED_PLAN_PRICES[sub?.plan];
    if (!approved) {
        // باقة مغلقة/تاريخية بلا snapshot: مبلغها المدفوع غير معروف هنا،
        // فلا تُخترع فاتورة من كتالوج قديم.
        return { skip: true, reason: 'no_snapshot_closed_plan' };
    }
    const expected = approved[sub?.billing_cycle];
    if (expected === undefined) return { skip: true, reason: 'unknown_billing_cycle' };

    if (catalogPlan && Number(catalogPlan.price) === expected && catalogPlan.currency === 'EGP') {
        return { amount: expected, currency: 'EGP', source: 'catalog_aligned' };
    }
    return { skip: true, reason: 'catalog_misaligned' };
}
