/**
 * sale-policy.js — إغلاق بيع Pi للجدد عند الإطلاق المختصر
 * (قرار المالك 2026-12-22: Pi مؤجل خارج الإطلاق، بياناته محفوظة).
 *
 * الإغلاق عند بوابة "approve" قبل أي خصم: لا دفعة Pi جديدة تُعتمد،
 * فلا تفعيل جديد ولا خصم يبدأ. ما سبق اعتماده/إتمامه قبل الإغلاق
 * محفوظ: "complete" و"settle" و"cancel" لصفوف قائمة تعمل كما هي،
 * و"status" للمالك و"config" يبلّغان عدم الإتاحة بصدق.
 *
 * وحدة خالصة بلا Deno ولا شبكة، مُختبَرة في
 * tests/t2-3-mcp-bot-accounting-pi.test.mjs.
 */

export const PI_NEW_SALES_ENABLED = false;

export const PI_CLOSED_MESSAGE =
    'الدفع عبر Pi غير متاح حاليًا. الاشتراك المتاح بالتحويل اليدوي بعد مراجعة فريق الدعم.';

/** هل يجوز بدء دفعة Pi جديدة (approve)؟ */
export function piNewPaymentAllowed() {
    return PI_NEW_SALES_ENABLED === true;
}

/** إتاحة Pi كما تُبلَّغ لصفحة الاشتراكات: مغلقة مهما كانت الإعدادات. */
export function piAvailableForNewSale(settingsEnabled, keyConfigured) {
    return piNewPaymentAllowed() && settingsEnabled === true && keyConfigured === true;
}
