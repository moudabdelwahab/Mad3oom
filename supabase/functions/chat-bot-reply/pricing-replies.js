/**
 * pricing-replies.js — ردود أسعار بوت المحادثة عند الإطلاق المختصر
 * (قرار المالك 2026-12-22): باقتان فقط للبيع الجديد بالأسعار المعتمدة
 * بالجنيه، ولا أسعار قديمة ولا دولار ولا عروض إطلاق. واتساب والشاملة
 * والمتجر وPi غير متاحة للعملاء الجدد حاليًا، والاشتراكات القائمة
 * محفوظة حتى نهاية مدتها.
 *
 * وحدة خالصة بلا Deno ولا شبكة، مُختبَرة في
 * tests/t2-3-mcp-bot-accounting-pi.test.mjs.
 */

export const APPROVED_PLAN_PRICES = Object.freeze({
    support: Object.freeze({ label: 'الخطة المتقدمة', monthly: 1599, yearly: 15990, currency: 'EGP' }),
    ultimate: Object.freeze({ label: 'الخطة الفائقة', monthly: 2599, yearly: 25990, currency: 'EGP' }),
});

const fmt = (n) => n.toLocaleString('en-US');

export const CLOSED_PLAN_TEXT =
    'الباقة دي غير متاحة للعملاء الجدد حاليًا، ومفيش موعد معلن لعودتها. ' +
    'لو عندك اشتراك قائم فيها فهو محفوظ حتى نهاية مدته المدفوعة. ' +
    'الباقات المتاحة للاشتراك الجديد دلوقتي: المتقدمة والفائقة، واكتب «الأسعار» عشان أقولك تفاصيلها.';

export const PLAN_TEXT = Object.freeze({
    free: `من غير اشتراك مدفوع تقدر تستخدم الأساسيات وتبعت تذاكر دعم في ساعات العمل (الأحد–الخميس، 9 صباحًا–6 مساءً بتوقيت مصر).
والباقات المدفوعة المتاحة للاشتراك الجديد: المتقدمة والفائقة. اكتب «الأسعار» للتفاصيل.`,

    support: `الخطة المتقدمة [[icon:ticket]] بـ ${fmt(APPROVED_PLAN_PRICES.support.monthly)} ج.م/شهر، أو ${fmt(APPROVED_PLAN_PRICES.support.yearly)} ج.م/سنة:
• نظام الدعم والتذاكر والمحادثات لإدارة خدمة عملائك
• التفاصيل الكاملة للمزايا في صفحة الاشتراكات
الدفع بتحويل يدوي، والتفعيل بعد مراجعة فريق الدعم لإثبات التحويل.`,

    ultimate: `الخطة الفائقة [[icon:growth]] بـ ${fmt(APPROVED_PLAN_PRICES.ultimate.monthly)} ج.م/شهر، أو ${fmt(APPROVED_PLAN_PRICES.ultimate.yearly)} ج.م/سنة:
• نظام الدعم والتذاكر والمحادثات بمزايا الفائقة كما هي معروضة في صفحة الاشتراكات
الدفع بتحويل يدوي، والتفعيل بعد مراجعة فريق الدعم لإثبات التحويل.`,

    // باقات مغلقة للبيع الجديد: لا سعر ولا وعد تفعيل، والقائم محفوظ.
    whatsapp: CLOSED_PLAN_TEXT,
    bundle: CLOSED_PLAN_TEXT,
    store: CLOSED_PLAN_TEXT,
    pi: CLOSED_PLAN_TEXT,

    enterprise: `الباقات المتاحة للاشتراك الجديد حاليًا هي المتقدمة (${fmt(APPROVED_PLAN_PRICES.support.monthly)} ج.م/شهر) والفائقة (${fmt(APPROVED_PLAN_PRICES.ultimate.monthly)} ج.م/شهر)، ومفيش خطط شركات مخصصة معلنة دلوقتي. تحب أفتحلك تذكرة وفريق الدعم يرد عليك في ساعات العمل (الأحد–الخميس، 9 صباحًا–6 مساءً بتوقيت مصر)؟`,

    compare: `الفرق باختصار:
[[icon:ticket]] المتقدمة: ${fmt(APPROVED_PLAN_PRICES.support.monthly)} ج.م/شهر أو ${fmt(APPROVED_PLAN_PRICES.support.yearly)} ج.م/سنة
[[icon:growth]] الفائقة: ${fmt(APPROVED_PLAN_PRICES.ultimate.monthly)} ج.م/شهر أو ${fmt(APPROVED_PLAN_PRICES.ultimate.yearly)} ج.م/سنة، بمزايا أوسع كما هي معروضة في صفحة الاشتراكات
الدفع في الحالتين بتحويل يدوي والتفعيل بعد مراجعة إثبات التحويل.`,

    general: `الباقات المتاحة للاشتراك الجديد حاليًا باقتين:
[[icon:ticket]] المتقدمة — ${fmt(APPROVED_PLAN_PRICES.support.monthly)} ج.م/شهر أو ${fmt(APPROVED_PLAN_PRICES.support.yearly)} ج.م/سنة
[[icon:growth]] الفائقة — ${fmt(APPROVED_PLAN_PRICES.ultimate.monthly)} ج.م/شهر أو ${fmt(APPROVED_PLAN_PRICES.ultimate.yearly)} ج.م/سنة
الدفع بتحويل يدوي، والتفعيل بعد مراجعة فريق الدعم لإثبات التحويل.`,
});

export const DISCOUNT_TEXT =
    'مفيش عروض أو خصومات إطلاق سارية حاليًا. الأسعار المعتمدة: ' +
    `المتقدمة ${fmt(APPROVED_PLAN_PRICES.support.monthly)} ج.م/شهر أو ${fmt(APPROVED_PLAN_PRICES.support.yearly)} ج.م/سنة، ` +
    `والفائقة ${fmt(APPROVED_PLAN_PRICES.ultimate.monthly)} ج.م/شهر أو ${fmt(APPROVED_PLAN_PRICES.ultimate.yearly)} ج.م/سنة.`;
