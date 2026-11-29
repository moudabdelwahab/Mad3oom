// =============================================================================
// _shared/pure.ts — دوال خالصة بلا Deno ولا شبكة ولا supabase-js
// =============================================================================
// تُختبر تحت Deno بلا شبكة (tests/pure.test.ts)، ومنسوخة دلاليًا من
// admin-api/_shared/status.ts في ريبو التطبيق حتى يبقى شكل `overview`
// مطابقًا له: نفس العتبات، نفس قاعدة «المقام صفر ⇒ null لا 0%»، ونفس
// قاعدة «غير معروف حالة مشروعة».
//
// القواعد التي تحرسها هذه الوحدة:
//  - لا سرّ يخرج: التقنيع آخر 4 محارف فقط.
//  - لا أرقام مخترَعة: الغائب ⇒ null أو '—'، والمقام صفر ⇒ null.
//  - `payment_url` ممنوع في `variable_map` — الحارس هنا يمنع حفظه
//    في أي عقد قالب يمرّ عبر البروكسي (الـ resolver في عقار يرفضه
//    بـ binding_field_unknown فيوقف الإرسال؛ الرابط يعيش في
//    `template_contract.payment_url_template` فقط).
// =============================================================================

export type HealthStatus = 'operational' | 'degraded' | 'down' | 'unknown';

export const SYSTEM_STATUSES: readonly HealthStatus[] = [
  'operational',
  'degraded',
  'down',
  'unknown',
];

/** أوضاع الإرسال المسموحة في `aqar.integration_settings` — لا غيرها. */
export const AQAR_SEND_MODES = ['disabled', 'mad3oom_sandbox', 'mad3oom_live'] as const;
export type AqarSendMode = (typeof AQAR_SEND_MODES)[number];

/** أوضاع الفوترة لكل قناة — كما في `integrations.metadata.billing_method`. */
export const BILLING_MODES = ['wallet', 'meta'] as const;

/** الشريحة المجانية من Meta: 1000 رسالة لكل رقم شهريًا. */
export const META_FREE_MONTHLY_LIMIT = 1000;

/** حالات وسيلة دفع Meta لكل رقم. */
export const META_PAYMENT_METHOD_STATES = ['added', 'missing', 'unknown'] as const;
export type MetaPaymentMethod = (typeof META_PAYMENT_METHOD_STATES)[number];

/** أسماء ممنوعة في `variable_map` — يرفضها الـ resolver فيوقف الإرسال. */
export const FORBIDDEN_VARIABLE_MAP_ENTRIES = ['payment_url'] as const;

/** ساعات منذ طابع زمني. null = لا طابع أصلًا. */
export function hoursSince(iso: unknown, now: number = Date.now()): number | null {
  if (typeof iso !== 'string' || !iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return (now - parsed) / 3_600_000;
}

/** حالة مبنيّة على حداثة آخر نشاط. لا نشاط ⇒ unknown لا down. */
export function freshnessStatus(
  lastActivityIso: unknown,
  opts: { degradedAfterHours: number; downAfterHours: number },
  now: number = Date.now(),
): HealthStatus {
  const hours = hoursSince(lastActivityIso, now);
  if (hours === null) return 'unknown';
  if (hours >= opts.downAfterHours) return 'down';
  if (hours >= opts.degradedAfterHours) return 'degraded';
  return 'operational';
}

/**
 * نسبة مئوية آمنة (كما في admin-api: 0–100 بمنزلة عشرية واحدة).
 * المقام صفر ⇒ null لا صفر: «لا محاولات» ليست «صفر نجاح».
 */
export function safeRate(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

/** حالة مبنيّة على نسبة الفشل. لا محاولات ⇒ unknown. */
export function failureRateStatus(
  failures: number,
  total: number,
  opts: { degradedPercent: number; downPercent: number },
): HealthStatus {
  const rate = safeRate(failures, total);
  if (rate === null) return 'unknown';
  if (rate >= opts.downPercent) return 'down';
  if (rate >= opts.degradedPercent) return 'degraded';
  return 'operational';
}

/** أسوأ حالة في مجموعة — لملخّص النظام في الترويسة. */
export function worstStatus(statuses: readonly HealthStatus[]): HealthStatus {
  if (!statuses || statuses.length === 0) return 'unknown';
  if (statuses.includes('down')) return 'down';
  if (statuses.includes('degraded')) return 'degraded';
  if (statuses.every((s) => s === 'unknown')) return 'unknown';
  return statuses.includes('unknown') ? 'degraded' : 'operational';
}

/**
 * حالة الإرسال عبر مدعوم من `send_mode`.
 * disabled ⇒ unknown لا down: التعطيل قرار إداري لا عطل.
 */
export function sendModeStatus(sendMode: unknown): HealthStatus {
  switch (sendMode) {
    case 'mad3oom_live':
    case 'mad3oom_sandbox':
      return 'operational';
    case 'disabled':
      return 'unknown';
    default:
      return 'unknown';
  }
}

/**
 * يقنّع رقمًا أو معرّفًا طويلًا للعرض (كما في admin-api): يُبقي آخر
 * أربعة محارف. نصّ أقصر من 5 محارف يُستَر كاملًا.
 */
export function maskIdentifier(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.length <= 4) return '*'.repeat(text.length);
  return `${'*'.repeat(Math.min(text.length - 4, 8))}${text.slice(-4)}`;
}

/**
 * هاتف مستأجر: آخر 4 أرقام فقط بالصيغة التي تعرضها الصفحة
 * (`••••1234`)، وما دون ذلك يُخفى كاملًا. مطابِق لمخرجات
 * `maskPhone` في `utils/aqar-admin.js` فيعيد تطبيقها عليه بلا تغيير.
 */
export function maskPhone(phone: unknown): string {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length === 0) return '—';
  if (digits.length < 4) return '••••';
  return `••••${digits.slice(-4)}`;
}

/** قيمة عرض آمنة: فارغ/مفقود ⇒ `—`، ولا يُعرض كائن كما هو. */
export function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return '—';
  return String(value);
}

/**
 * يحدّد وضع الفوترة لقناة من `integrations.metadata.billing_method` —
 * كما في `resolveBillingMode` في `utils/aqar-admin.js`: `meta` ⇒ `meta`،
 * وكل شيء آخر — ومنه الغياب — ⇒ `wallet` (غياب billing_method يعني
 * محفظة مدعوم).
 */
export function resolveBillingMode(billingMethod: unknown): 'wallet' | 'meta' {
  if (billingMethod === 'meta') return 'meta';
  return 'wallet';
}

/** يطبّع حالة وسيلة دفع Meta: `not_added` القديمة ⇒ `missing`. */
export function normalizeMetaPaymentMethod(status: unknown): MetaPaymentMethod {
  if (status === 'added' || status === 'missing' || status === 'unknown') return status;
  if (status === 'not_added') return 'missing';
  return 'unknown';
}

/**
 * يحوّل نتيجة `validate-meta-billing` إلى حالة وسيلة دفع Meta لقناة.
 * `checks.hasPaymentMethod`: true ⇒ مضافة، false ⇒ غير مضافة،
 * null/غائب ⇒ غير معروف (لم يُفحَص).
 */
export function metaPaymentMethodFromBillingCheck(
  checks: { hasPaymentMethod?: boolean | null } | null | undefined,
): MetaPaymentMethod {
  if (!checks || checks.hasPaymentMethod === null || checks.hasPaymentMethod === undefined) {
    return 'unknown';
  }
  return checks.hasPaymentMethod ? 'added' : 'missing';
}

/**
 * يحوّل سبب التزويد كما يرجعه `aqar_provision_live_credential` إلى
 * النتيجة التي تنتظرها الصفحة (`provisionResultLabel`).
 * الـ RPC يرجع `created` عند النجاح، و`already_active` عند وجود مفتاح
 * فعّال، و`not_owned` عند فشل الملكية.
 */
export function mapProvisionReason(reason: unknown, provisioned: unknown): string {
  if (provisioned === true) return 'provisioned';
  const r = String(reason ?? '').trim();
  if (r === 'already_active') return 'already_active';
  if (r === 'not_owned') return 'not_owned';
  if (r === 'created') return 'provisioned';
  return 'error';
}

/**
 * يتحقق من patch إعدادات قبل حفظه — مرآة خادمية لـ
 * `validateSettingsPatch` في `utils/aqar-admin.js` (نفس القواعد
 * والرسائل). `channels`: قنوات العميل `[{phone_number_id}]` — الرقم
 * المختار يجب أن يكون منها أو فارغًا. يردّ `{ok, errors}` برسائل عربية.
 */
export function validateSettingsPatch(
  patch: unknown,
  channels: Array<{ phone_number_id?: unknown }> = [],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, errors: ['بيانات الإعدادات مفقودة'] };
  }
  const p = patch as Record<string, unknown>;
  if (p.send_mode !== undefined && !AQAR_SEND_MODES.includes(p.send_mode as AqarSendMode)) {
    errors.push('وضع الإرسال غير صالح — القيم المسموحة: disabled أو mad3oom_sandbox أو mad3oom_live');
  }
  if (p.enabled !== undefined && typeof p.enabled !== 'boolean') {
    errors.push('حقل التفعيل يجب أن يكون صحيحًا أو خاطئًا');
  }
  const selected = p.selected_phone_number_id;
  if (selected !== undefined && selected !== null && String(selected).trim() !== '') {
    const known = channels.some((c) => String(c?.phone_number_id) === String(selected));
    if (!known) errors.push('الرقم المختار ليس من قنوات هذا العميل');
  }
  const collection = p.collection_phone;
  if (collection !== undefined && collection !== null && String(collection).trim() !== '') {
    if (!/^\+?\d{6,20}$/.test(String(collection).trim())) {
      errors.push('رقم التحصيل غير صالح — أرقام فقط (6–20 رقمًا) مع + اختيارية');
    }
  }
  if (
    p.default_recipient !== undefined && p.default_recipient !== null &&
    String(p.default_recipient).trim() !== '' &&
    String(p.default_recipient).length > 200
  ) {
    errors.push('المستلم الافتراضي أطول من 200 حرف');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * يحلّ عناصر `{payment_id}` / `{tenant_id}` (وصيغة `{{...}}` أيضًا)
 * في قالب رابط دفع — للاستخدام المستقبلي عند الإرسال فقط؛ البروكسي
 * لا يستدعي أي بوابة دفع. القيم تُرمَّز للرابط، والعناصر المجهولة
 * تُترك كما هي. (مرآة لـ `resolvePaymentUrlTemplate` في
 * `utils/aqar-admin.js`.)
 */
export function resolvePaymentUrlTemplate(
  urlTemplate: unknown,
  { payment_id, tenant_id }: { payment_id?: unknown; tenant_id?: unknown } = {},
): string {
  const tpl = String(urlTemplate ?? '');
  if (!tpl) return '';
  const values: Record<string, unknown> = { payment_id, tenant_id };
  return tpl.replace(/\{\{?(\w+)\}?\}/g, (match, name: string) => {
    if (!(name in values)) return match;
    const v = values[name];
    if (v === null || v === undefined || v === '') return match;
    return encodeURIComponent(String(v));
  });
}

/**
 * ينظّف نص خطأ قبل إرجاعه للمتصفح: يقصّ إلى حدّ أقصى (200 محرف
 * افتراضيًا) مع `…` عند القصّ، ويستّر أي تسلسل أرقام من 7 فأكثر
 * (قد يكون هاتفًا تسرّب إلى رسالة خطأ) بإبقاء آخر 4 أرقام فقط.
 */
export function scrubErrorText(text: unknown, maxLength = 200): string {
  let out = String(text ?? '').trim();
  if (!out) return '';
  out = out.replace(/\d{7,}/g, (run) => `••••${run.slice(-4)}`);
  if (out.length > maxLength) out = `${out.slice(0, maxLength)}…`;
  return out;
}

/**
 * يبني حمولة زر ردّ سريع باتفاقية المعرّف القابل للحلّ `KIND:<ref>`
 * (مثلًا `PAY_CONFIRM:<outbox_id>`) — الاتفاقية التي يطابق عليها
 * ويبهوك مدعوم (template-button trigger). تحقق فقط؛ مسار الردّ الآلي
 * ليس حيًا بعد (عقدة `action.api_request` معطّلة، ولا مصادقة عبر
 * المشاريع). (مرآة لـ `buildButtonPayload` في `utils/aqar-admin.js`.)
 */
export function buildButtonPayload(kind: unknown, refId: unknown): string {
  const k = String(kind ?? '').trim();
  const ref = String(refId ?? '').trim();
  if (!/^[A-Z][A-Z0-9_]*$/.test(k)) {
    throw new Error('نوع الحمولة غير صالح — أحرف كبيرة وشرطة سفلية فقط (مثال: PAY_CONFIRM)');
  }
  if (!ref || /:/.test(ref)) {
    throw new Error('مرجع الحمولة غير صالح — غير فارغ وبلا نقطتين');
  }
  return `${k}:${ref}`;
}
