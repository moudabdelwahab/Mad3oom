/**
 * whatsapp-otp-settings-model.js — منطق إعدادات OTP الخالص (بلا DOM وبلا
 * شبكة)، فيُختبر بـ Node مباشرة (tests/whatsapp-otp-settings.test.mjs).
 *
 * مرآة المتصفح للدوال الخالصة في
 * supabase/functions/whatsapp-otp-request/core/policy.ts (resolveOtpMode /
 * isUsableOtpTemplate / filterUsableOtpTemplates / resolveDefaultSender):
 * دوال الحافة لا تستطيع استيراد أصول المتصفح، والمتصفح لا يستطيع استيراد
 * TypeScript الدوال — فالمنطق مكرَّر عمدًا في المكانين، والاختبارات تثبّت
 * تطابقهما بالسلوك. أي تغيير في القاعدة هنا يُغيَّر هناك أيضًا.
 *
 * قواعد ثابتة:
 *   * الوضع واحد من ثلاثة فقط، والغائب/الفاسد = disabled (fail-closed).
 *   * القالب الصالح: APPROVED + AUTHENTICATION + نفس WABA المرسِل فقط.
 *   * المرسل المتصل فقط قابل للاختيار؛ PENDING غير قابل أبدًا.
 *   * مزامنة القوالب تكتب الأعمدة الموجودة في whatsapp_templates فقط —
 *     بلا `components` (الجدول الحي بلا هذا العمود). نوع الزر يُستخرَج
 *     من رد Graph ويُعرَض في الذاكرة فقط، لا يُخزَّن.
 */

export const OTP_MODES = Object.freeze(['disabled', 'owner_only', 'customers_with_phone']);

/**
 * المرسل الافتراضي المقترَح في الواجهة فقط عند غياب اختيار محفوظ
 * (01116198317 — القناة المتصلة). اقتراح عرض لا افتراض إرسال: دوال
 * الحافة ترفض الطلب إن غابت الإعدادات المحفوظة (fail-closed).
 */
export const OTP_DEFAULT_SENDER_PNID = '1131354250058738';
export const OTP_DEFAULT_SENDER_PHONE = '01116198317';

export const OTP_SETTINGS_KEY = 'whatsapp_otp_login';

/** حلّ الوضع من قيمة advanced_settings المخزّنة — fail-closed. */
export function resolveOtpMode(settings) {
    const mode = settings && typeof settings === 'object' ? settings.mode : undefined;
    if (typeof mode === 'string' && OTP_MODES.includes(mode)) {
        return { mode, enabled: mode !== 'disabled' };
    }
    return { mode: 'disabled', enabled: false };
}

/**
 * حلّ عاملي التحقق الثانيين بعد كلمة المرور — قرار عرض فقط في login.html.
 * الخادم هو السلطة: whatsapp-otp-request يفحص الوضع والمالك قبل كل إرسال،
 * وverify-2fa يتحقق بالسرّ المخزَّن وحده.
 *
 *   * TOTP متاح ⟺ profiles.two_factor_enabled.
 *   * واتساب متاح ⟺ الإعدادات مفعّلة والوضع يسمح لهذا الحساب ورقم مربوط:
 *     - customers_with_phone: أي حساب برقم مربوط.
 *     - owner_only: مالك المنصة وحده (role === 'platform_owner' — نفس
 *       شرط whatsapp_otp_is_owner في الخادم تقريبًا للعرض).
 *     - disabled أو غياب الإعدادات أو غياب الرقم → بلا واتساب (fail-closed).
 *   * step: 'choice' عند توفر الاثنين، وإلا العامل الوحيد المتوفر،
 *     وإلا 'none' فيُستكمَل الدخول بكلمة المرور كما اليوم.
 */
export function resolveSecondFactors(profile, otpSettings) {
    const totp = profile?.two_factor_enabled === true;
    const { enabled, mode } = resolveOtpMode(otpSettings);
    const phone = typeof profile?.phone === 'string' ? profile.phone.trim() : '';
    const whatsapp = enabled && phone !== '' && (
        mode === 'customers_with_phone' ||
        (mode === 'owner_only' && profile?.role === 'platform_owner')
    );
    const step = totp && whatsapp ? 'choice' : totp ? 'totp' : whatsapp ? 'whatsapp' : 'none';
    return { totp, whatsapp, step };
}

/**
 * هل يصلح صف whatsapp_templates قالبَ OTP؟ APPROVED + AUTHENTICATION +
 * نفس الـ WABA فقط. صف بلا waba_account_id يُرفَض — لا تخمين للانتماء.
 */
export function isUsableOtpTemplate(row, expectedWaba) {
    if (!row || typeof row !== 'object') return false;
    return (
        row.status === 'APPROVED' &&
        row.category === 'AUTHENTICATION' &&
        typeof row.name === 'string' && row.name !== '' &&
        typeof row.language === 'string' && row.language !== '' &&
        row.waba_account_id === expectedWaba
    );
}

/** صفوف القوالب الصالحة للاختيار في لوحة المالك (لنفس الـ WABA). */
export function filterUsableOtpTemplates(rows, expectedWaba) {
    return (rows || []).filter((r) => isUsableOtpTemplate(r, expectedWaba));
}

/**
 * حلّ المرسل للعرض: الاختيار المحفوظ إن كان ما زال متصلًا، وإلا
 * الافتراضي المقترَح إن كان متصلًا، وإلا أول قناة متصلة، وإلا null.
 * كل قناة: { phone_number_id, number_status, provisioned }.
 */
export function resolveDefaultSender(channels, savedPnid) {
    const connected = (channels || []).filter(
        (c) => c && typeof c === 'object' &&
            c.number_status === 'CONNECTED' &&
            c.provisioned === true &&
            typeof c.phone_number_id === 'string',
    );
    const byPnid = (pnid) => connected.find((c) => c.phone_number_id === pnid)?.phone_number_id;
    return byPnid(savedPnid) ?? byPnid(OTP_DEFAULT_SENDER_PNID) ?? connected[0]?.phone_number_id ?? null;
}

/**
 * ترجمة قالب واحد من رد Graph (getTemplates) إلى صف whatsapp_templates.
 * الأعمدة الموجودة فقط — بلا `components` إطلاقًا (الجدول الحي بلا العمود،
 * وإدراجه يفشل). نوع الزر (COPY_CODE / OTP→url) يُستخرَج من مكوّنات Graph
 * ويُعاد في `buttonType` للعرض في الذاكرة فقط، لا يُخزَّن.
 */
export function mapGraphTemplateToRow(graphTpl, integrationId, userId) {
    const components = Array.isArray(graphTpl?.components) ? graphTpl.components : [];
    const button = components.find((c) => String(c?.type || '').toUpperCase() === 'BUTTON');
    // عند الإنشاء نوع الزر `otp`، وبعدها يصبح `url` (مرآة Kapso)؛ ونوع
    // زر النسخ يظهر `copy_code` في بعض الردود — أيًّا كان، يُعرَض كما وصل.
    const buttonType = button ? (button.sub_type || button.button_type || button.type || null) : null;
    return {
        row: {
            integration_id: integrationId,
            user_id: userId || null,
            name: graphTpl?.name || null,
            language: graphTpl?.language || null,
            category: graphTpl?.category || null,
            status: graphTpl?.status || null,
            meta_template_id: graphTpl?.id ? String(graphTpl.id) : null,
            last_synced_at: new Date().toISOString(),
        },
        buttonType,
    };
}

/**
 * تحقق الحفظ قبل الكتابة: الوضع معروف، والمرسل متصل، والقالب معتمد
 * ومن نفس WABA المرسل. أي مخالفة → { ok:false, message } عربية واضحة.
 */
export function validateOtpSettings({ mode, sender, template }) {
    if (!OTP_MODES.includes(mode)) return { ok: false, message: 'وضع غير معروف.' };
    if (mode === 'disabled') return { ok: true, message: '' };
    if (!sender || sender.number_status !== 'CONNECTED' || sender.provisioned !== true) {
        return { ok: false, message: 'اختر رقم مرسل متصل — الرقم المعلق غير قابل للاختيار.' };
    }
    if (!template || !isUsableOtpTemplate(template, sender.waba_account_id)) {
        return { ok: false, message: 'اختر قالب OTP معتمد (AUTHENTICATION) من نفس حساب واتساب المرسل.' };
    }
    return { ok: true, message: '' };
}
