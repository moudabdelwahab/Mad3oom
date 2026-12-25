/**
 * plan-sale-policy.js — سياسة بيع الباقات عبر MCP عند الإطلاق المختصر
 * (قرار المالك 2026-12-22): البيع الجديد لباقتين فقط بالأسعار المعتمدة
 * بالجنيه، وبيع whatsapp/bundle/store/pi للجدد مغلق. الاشتراكات القائمة
 * محفوظة لنهاية مدتها: هذه الوحدة تحرس إنشاء/تجديد الطلبات وعرض كتالوج
 * البيع فقط، ولا تمس قراءة اشتراك قائم أو إلغاء طلب معلّق.
 *
 * وحدة خالصة بلا Deno ولا شبكة، مُختبَرة في
 * tests/t2-3-mcp-bot-accounting-pi.test.mjs.
 */

export const APPROVED_PLAN_PRICES = Object.freeze({
    support: Object.freeze({ label: 'الخطة المتقدمة', monthly: 1599, yearly: 15990, currency: 'EGP' }),
    ultimate: Object.freeze({ label: 'الخطة الفائقة', monthly: 2599, yearly: 25990, currency: 'EGP' }),
});

export const SELLABLE_PLANS = Object.freeze(Object.keys(APPROVED_PLAN_PRICES));

/** باقات مؤجلة/ملغاة للبيع الجديد؛ القائم منها محفوظ لنهاية مدته. */
export const CLOSED_NEW_SALE_PLANS = Object.freeze(['whatsapp', 'bundle', 'store', 'pi']);

export function isSellablePlan(plan) {
    return SELLABLE_PLANS.includes(plan);
}

export function approvedPrice(plan, billingCycle) {
    const approved = APPROVED_PLAN_PRICES[plan];
    if (!approved) return null;
    if (billingCycle !== 'monthly' && billingCycle !== 'yearly') return null;
    return { amount: approved[billingCycle], currency: approved.currency, label: approved.label };
}

/**
 * حارس إنشاء/تجديد طلب اشتراك: يرفض البيع الجديد المغلق قبل أي كتابة،
 * ويرفض أي خطة غير معروفة. التجديد لباقة مغلقة بيع جديد أيضًا (الحق
 * القائم ينتهي بانتهاء مدته المدفوعة، بلا ترحيل أو إلغاء صامت).
 */
export function assertPlanSellable(plan) {
    if (CLOSED_NEW_SALE_PLANS.includes(plan)) {
        throw new Error(
            `باقة "${plan}" غير متاحة للعملاء الجدد حاليًا ولا يمكن إنشاء أو تجديد طلب لها. ` +
            'الاشتراكات القائمة محفوظة حتى نهاية مدتها. الباقات المتاحة: support (المتقدمة)، ultimate (الفائقة).'
        );
    }
    if (!isSellablePlan(plan)) {
        throw new Error(`plan غير صالح. القيم المسموحة: ${SELLABLE_PLANS.join(', ')}`);
    }
}

/**
 * وصف مزايا موحّد مع واجهة الأسعار (planFeatureRows في
 * assets/js/plan-pricing-model.js): نفس المزايا ونفس الصياغة، وبلا
 * واتساب بيزنس ولا متجر إلكتروني في أي باقة معروضة للبيع الجديد —
 * فلا يظهر أيٌّ منهما ميزةً مشمولة في الفائقة (ultimate) أو المتقدمة
 * مهما حمل صف القاعدة من نصوص قديمة. الحقوق القائمة محفوظة لنهاية
 * مدتها ولا يمسّها هذا الوصف.
 */
export const PLAN_FEATURE_DESCRIPTIONS = Object.freeze({
    support: Object.freeze([
        'تذاكر الدعم الشهرية: 300 تذكرة',
        'المحادثة مع الدعم: الأحد–الخميس، 9ص–6م',
        'نطاق فرعي مجاني',
        'أعضاء الفريق: حتى 25 عضوًا',
        'مفاتيح API',
        'الإحصائيات المتقدمة وسجل النشاط',
        'الدعم الأولوي',
    ]),
    ultimate: Object.freeze([
        'تذاكر الدعم الشهرية: غير محدودة',
        'المحادثة مع الدعم: الأحد–الخميس، 9ص–6م',
        'نطاق فرعي مجاني',
        'أعضاء الفريق: حتى 25 عضوًا',
        'مفاتيح API',
        'الإحصائيات المتقدمة وسجل النشاط',
        'الدعم الأولوي: الأحد–الخميس، 9ص–6م',
    ]),
});

/**
 * مفاتيح مزايا مغلقة للبيع الجديد: لا تُعرض مشمولةً في باقة تُباع الآن.
 * القائمة الصريحة مرآة _t2_closed_feature_keys() في ترحيل T2 حرفيًا
 * (B2: النمط وحده كان يمرّر integrations_hub لأنه لا يحوي
 * whatsapp/store/shopify)، والنمط شبكة أمان لأي مفتاح واتساب/متجر
 * مستقبلي أو صيغة كتابة مختلفة للمفاتيح نفسها.
 */
export const CLOSED_FEATURE_KEYS = Object.freeze([
    'whatsapp_sender', 'whatsapp_autoreply', 'whatsapp_campaigns',
    'whatsapp_wallet', 'integrations_hub', 'shopify_integration',
    'store_support', 'shopify_management',
]);
const CLOSED_FEATURE_KEY_SET = new Set(CLOSED_FEATURE_KEYS);
const CLOSED_FEATURE_KEY = /whatsapp|store|shopify|ecommerce|integrations?_hub/i;

function isClosedFeatureKey(featureKey) {
    const key = String(featureKey || '').trim().toLowerCase();
    return CLOSED_FEATURE_KEY_SET.has(key) || CLOSED_FEATURE_KEY.test(key);
}

/**
 * تنقية صفوف plan_features قبل عرضها في كتالوج البيع: المفعَّلة فقط،
 * وبلا أي مفتاح مغلق (واتساب/متجر/تكاملات) حتى لو كان مفعَّلًا على
 * صف الفائقة في القاعدة قبل الترحيل. هذا تنقية عرض للكتالوج فقط؛ منح
 * الامتياز الفعلي تحكمه القاعدة وحقوق المشتركين القائمين لا تُمَس هنا.
 */
export function sellablePlanFeatures(featureRows) {
    return (featureRows || []).filter((f) =>
        f && f.enabled === true
        && String(f.feature_key || '').trim() !== ''
        && !isClosedFeatureKey(f.feature_key));
}

/**
 * كتالوج البيع كما يُعرض عبر MCP: الباقتان المعتمدتان فقط، وبأسعارهما
 * المعتمدة بالجنيه ووصف مزاياهما الموحّد مهما كانت قيم صفوف
 * subscription_plans قبل ترحيل الأسعار، فلا يُقتبس سعر قديم أو باقة
 * مغلقة أو وعد واتساب/متجر من هذا السطح. الحقول قائمة بيضاء صريحة:
 * أي حقل نصي إضافي في الصف (description/tagline/features...) لا
 * يمرّ كما هو، بل يُستبدل بالوصف المعتمد.
 */
export function sellablePlanCatalog(rows) {
    return (rows || [])
        .filter((row) => row && isSellablePlan(row.key))
        .map((row) => {
            const approved = APPROVED_PLAN_PRICES[row.key];
            const featureDescriptions = [...PLAN_FEATURE_DESCRIPTIONS[row.key]];
            return {
                id: row.id ?? null,
                key: row.key,
                name: row.key === 'ultimate' ? 'Ultimate' : 'Support',
                name_ar: approved.label,
                description: featureDescriptions.join('؛ '),
                feature_descriptions: featureDescriptions,
                price_monthly: approved.monthly,
                price_yearly: approved.yearly,
                currency: approved.currency,
                is_active: true,
                sort_order: row.sort_order ?? null,
                requires_company: row.requires_company ?? null,
            };
        });
}
