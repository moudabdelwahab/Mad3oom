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
//  - مسار الردّ الآلي عبر البروكسي (25/26): حلّ حمولة الزر
//    `PAY_CONFIRM:<outbox_id>`، ومطابقة الهاتف على آخر 8 أرقام،
//    وملخّص حالة الإيجار — كلها دوال خالصة هنا لتُختبر بلا شبكة،
//    والكتابة في عقار (إدراج بلاغ `detected`) تعيش في `aqar-flow.ts`.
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

/**
 * يوحّد رقم هاتف: أرقام فقط، والمحلي المصري يصير دوليًا — مرآة
 * `normalizePhone` في aqar-api (ريبو التطبيق). `00` البادئة تُسقَط،
 * و`0` المحلية تُستبدل برمز البلد.
 */
export function normalizePhone(raw: unknown, countryCode = '20'): string {
  if (raw === null || raw === undefined) return '';
  let digits = String(raw).replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = countryCode + digits.slice(1);
  return digits;
}

/**
 * مطابقة هاتفين على آخر 8 أرقام — كما في aqar-api `getTenantByPhone` —
 * لتفادي اختلاف صيغ الإدخال (0100… مقابل 20100…). أقل من 8 أرقام
 * بعد التطبيع ⇒ لا مطابقة أبدًا (لا تخمين على بادئة قصيرة).
 */
export function phonesMatchLast8(a: unknown, b: unknown): boolean {
  const na = normalizePhone(a);
  const nb = normalizePhone(b);
  if (na.length < 8 || nb.length < 8) return false;
  return na.slice(-8) === nb.slice(-8);
}

/** يحلّ حمولة زر `KIND:<ref>` — عكس `buildButtonPayload`. */
export function parseButtonPayload(payload: unknown): { kind: string; ref: string } {
  const text = String(payload ?? '').trim();
  const idx = text.indexOf(':');
  if (idx <= 0 || idx === text.length - 1) {
    throw new Error('حمولة الزر غير صالحة — الصيغة المتوقعة KIND:<ref>');
  }
  const kind = text.slice(0, idx);
  const ref = text.slice(idx + 1);
  if (!/^[A-Z][A-Z0-9_]*$/.test(kind) || /:/.test(ref)) {
    throw new Error('حمولة الزر غير صالحة — الصيغة المتوقعة KIND:<ref>');
  }
  return { kind, ref };
}

/** تسميات حالة الإيجار العربية — كما في aqar-api `STATUS_LABELS`. */
export const RENT_STATUS_LABELS: Record<string, string> = {
  paid: 'مدفوع',
  pending: 'مؤجل',
  overdue: 'غير مدفوع',
};

/**
 * ملخّص حالة الإيجار الجاهز للرد الآلي — نفس صياغة aqar-api
 * `getRentStatus` حرفيًا، حتى لا يختلف نص الرد بين المسارين.
 */
export function buildRentSummary(input: {
  apartmentNumber: unknown;
  amountDue: unknown;
  dueDay: unknown;
  rentStatus: unknown;
}): string {
  const n = String(input.apartmentNumber ?? '').trim() || '—';
  if (input.rentStatus === 'paid') {
    return `إيجار شقة ${n} مسدَّد بالكامل. شكرًا لالتزامك.`;
  }
  const due = input.amountDue ?? '';
  const word = input.rentStatus === 'overdue' ? 'متأخر' : 'مستحق';
  return `إيجار شقة ${n} بمبلغ ${due} ج.م ${word}، ويوم الاستحقاق ${input.dueDay} من كل شهر.`;
}

/**
 * يتحقق من تعريف أزرار قالب قبل حفظه — مرآة قواعد ميتا لقوالب
 * الواتساب (3 أزرار حدًا أقصى؛ نص الزر 20 حرفًا لرد سريع و25 لرابط؛
 * حمولة الرد السريع 1–200 حرفًا؛ رابط https فقط) + قاعدة عقد مدعوم:
 * رابط الزر قد يحمل متغيّر لاحقة واحدًا `{{var}}`، ويجب أن يكون
 * `var` من متغيّرات القالب المعلَنة (إن مُرّرت) — وألا يكون أبدًا
 * `payment_url` (ممنوع في `variable_map`: الـ resolver يرفضه
 * فيوقف الإرسال؛ الرابط يعيش في `template_contract.payment_url_template`
 * فقط). يردّ `{ok, errors}` برسائل عربية.
 */
export function validateTemplateButtons(
  buttons: unknown,
  declaredVariables: readonly string[] = [],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (buttons === undefined || buttons === null) return { ok: true, errors };
  if (!Array.isArray(buttons)) {
    return { ok: false, errors: ['الأزرار يجب أن تكون قائمة'] };
  }
  if (buttons.length > 3) {
    errors.push('القالب يقبل 3 أزرار حدًا أقصى');
  }
  buttons.forEach((b, i) => {
    const at = `الزر ${i + 1}`;
    if (!b || typeof b !== 'object' || Array.isArray(b)) {
      errors.push(`${at}: يجب أن يكون كائنًا`);
      return;
    }
    const btn = b as Record<string, unknown>;
    if (btn.type !== 'quick_reply' && btn.type !== 'url') {
      errors.push(`${at}: النوع يجب أن يكون quick_reply أو url`);
      return;
    }
    const text = typeof btn.text === 'string' ? btn.text.trim() : '';
    const maxText = btn.type === 'quick_reply' ? 20 : 25;
    if (!text) errors.push(`${at}: النص مطلوب`);
    else if (text.length > maxText) errors.push(`${at}: النص أطول من ${maxText} حرفًا`);
    if (btn.type === 'quick_reply') {
      const payload = typeof btn.payload === 'string' ? btn.payload.trim() : '';
      if (!payload) errors.push(`${at}: حمولة الرد السريع مطلوبة`);
      else if (payload.length > 200) errors.push(`${at}: الحمولة أطول من 200 حرف`);
    } else {
      const url = typeof btn.url === 'string' ? btn.url.trim() : '';
      if (!url) {
        errors.push(`${at}: الرابط مطلوب`);
      } else if (!url.startsWith('https://')) {
        errors.push(`${at}: الرابط يجب أن يبدأ بـ https://`);
      } else if (url.length > 2000) {
        errors.push(`${at}: الرابط أطول من 2000 حرف`);
      } else {
        const placeholders = [...url.matchAll(/\{\{?\s*(\w+)\s*\}?\}/g)].map((m) => m[1]);
        if (placeholders.length > 1) {
          errors.push(`${at}: الرابط يقبل متغيّر لاحقة واحدًا فقط`);
        } else if (placeholders.length === 1) {
          const name = placeholders[0];
          if (name === 'payment_url') {
            errors.push(`${at}: payment_url ممنوع في variable_map — الرابط يعيش في payment_url_template فقط`);
          } else if (declaredVariables.length > 0 && !declaredVariables.includes(name)) {
            errors.push(`${at}: متغيّر اللاحقة ${name} ليس من متغيّرات القالب المعلَنة`);
          }
        }
      }
    }
  });
  return { ok: errors.length === 0, errors };
}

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
 * خريطة حالة صحة الـ dispatch الصادقة (البند 34):
 * - أي قراءة أساسية متعذرة ⇒ 'unknown' (لا تخمين).
 * - فشل في آخر 30 يومًا أو آخر خطأ حاضر أو طابور عالق > 24 ساعة ⇒ 'down'.
 * - إرسال ناجح في آخر 30 يومًا بلا فشل ⇒ 'operational' (أخضر).
 * - غير ذلك (0 مرسل بلا فشل ولا طابور عالق) ⇒ 'degraded' — «انتباه» لا
 *   «معطّل»: الصفحة تميّز «لا شيء مستحق» (due_apartments === 0) عن
 *   «مستحق بلا إرسال» (due_apartments > 0) من حقول البلوك نفسها.
 */
export function dispatchHealthStatus(input: {
  readFailed: boolean;
  failed30d: number | null;
  hasLastError: boolean;
  stuckOver24h: boolean;
  sent30d: number | null;
}): HealthStatus {
  if (input.readFailed) return 'unknown';
  if (
    (typeof input.failed30d === 'number' && input.failed30d > 0) ||
    input.hasLastError ||
    input.stuckOver24h
  ) return 'down';
  if (typeof input.sent30d === 'number' && input.sent30d > 0) return 'operational';
  return 'degraded';
}

/**
 * تاريخ اليوم بتقويم القاهرة كـ Date عند منتصف الليل UTC — لحساب
 * `next_due_date` بالتقويم الذي يراه الأدمن لا UTC. (مصر EET/EEST
 * عبر Intl؛ بلا Intl ⇒ UTC كاحتياط.)
 */
export function cairoToday(now: Date = new Date()): Date {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const get = (t: string): number =>
      Number(parts.find((p) => p.type === t)?.value);
    const y = get('year');
    const m = get('month');
    const d = get('day');
    if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
      return new Date(Date.UTC(y, m - 1, d));
    }
  } catch {
    // احتياط أدناه
  }
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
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

// ─── أفعال البروكسي v2 (عقد docs/aqar-proxy-contract-v2.md) ───────────
// دوال خالصة لأفعال `kpis` و`payments` و`outbox` و`report_monthly` و
// `tenant_statement` و`alerts_report` و`send_test` — بلا شبكة ولا Deno.

/** فترات التقارير المسموحة — البند 1 (الجولة 2): `12m` و`all` مقبولتان إلى جانب 7d/30d/90d. */
export const REPORT_PERIODS = ['7d', '30d', '90d', '12m', 'all'] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

const PERIOD_DAYS: Record<Exclude<ReportPeriod, 'all'>, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '12m': 365,
};

/** يحلّل `period` — صالح ⇒ القيمة، غائب ⇒ الافتراضي، مخالف ⇒ null. */
export function parsePeriod(value: unknown, fallback: ReportPeriod = '30d'): ReportPeriod | null {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string' && (REPORT_PERIODS as readonly string[]).includes(value)) {
    return value as ReportPeriod;
  }
  return null;
}

/**
 * بداية نافذة فترة كـ ISO (للمقارنة مع `created_at`/`confirmed_at`) —
 * و`all` ⇒ null (بلا نافذة: كل الفترات).
 */
export function periodWindowStart(period: ReportPeriod, nowMs: number = Date.now()): string | null {
  if (period === 'all') return null;
  return new Date(nowMs - PERIOD_DAYS[period] * 24 * 60 * 60 * 1000).toISOString();
}

/** ترقيم خادمي: `page` ≥ 1 (افتراضي 1)، و`per_page` 1–100 (افتراضي 20). */
export function parsePageParams(body: unknown): { page: number; per_page: number } {
  const b = (body ?? {}) as Record<string, unknown>;
  const rawPage = Number(b.page);
  const rawPer = Number(b.per_page);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  let perPage = Number.isFinite(rawPer) ? Math.floor(rawPer) : 20;
  if (perPage < 1) perPage = 20;
  if (perPage > 100) perPage = 100;
  return { page, per_page: perPage };
}

/** شهر `YYYY-MM` صالح — غائب ⇒ null (لا افتراضي هنا؛ المتصل يقرره). */
export function parseMonth(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  return m ? `${m[1]}-${m[2]}` : null;
}

/** الشهر الحالي بتقويم القاهرة `YYYY-MM` (لافتراضي `tenant_statement`). */
export function currentMonthCairo(now: Date = new Date()): string {
  return cairoToday(now).toISOString().slice(0, 7);
}

/** أرقام فقط — لمطابقة `bot_user_states.phone_number` (أرقام بلا `+` ولا مسافات). */
export function digitsOnly(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

/**
 * نافذة المحادثة مفتوحة؟ آخر تفاعل وارد خلال 24 ساعة حرفيًا — مرآة
 * `checkConversationWindow` في ريبو الواتساب (أقل من 24 ساعة؛ غائب أو
 * غير صالح ⇒ مغلقة).
 */
export function isWindowOpen(lastInteraction: unknown, now: Date = new Date()): boolean {
  if (typeof lastInteraction !== 'string' || !lastInteraction.trim()) return false;
  const t = new Date(lastInteraction).getTime();
  if (!Number.isFinite(t)) return false;
  return now.getTime() - t < 24 * 60 * 60 * 1000;
}

/**
 * يحلّل نسبة عمولة تحصيل (البند 7 — القرار: `collection_rate` عمولة
 * مئوية من الإيجار، لا نسبة تحصيل): رقم أو نصّ رقمي 0–100، يُقرَّب
 * لمنزلتين عشريتين (عمود `aqar.apartments.collection_rate`
 * `numeric(5,2)`) — غير ذلك ⇒ `{ok:false}` برسالة عربية.
 */
export function parseCollectionRate(
  value: unknown,
): { ok: true; rate: number } | { ok: false; error: string } {
  const n = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
    ? Number(value.trim())
    : NaN;
  if (!Number.isFinite(n)) {
    return { ok: false, error: 'عمولة التحصيل غير صالحة — أدخل رقمًا بين 0 و100' };
  }
  if (n < 0 || n > 100) {
    return { ok: false, error: 'عمولة التحصيل بين 0 و100 — أدخل نسبة مئوية ضمن الحد' };
  }
  return { ok: true, rate: Math.round(n * 100) / 100 };
}

/**
 * قيمة عمولة التحصيل لشقة: الإيجار الشهري × النسبة ÷ 100، بمنزلتين
 * عشريتين (إيجار 2000 × 10% = 200 — القرار #7). غائب ⇒ null.
 */
export function commissionAmount(monthlyRent: unknown, rate: unknown): number | null {
  if (typeof monthlyRent !== 'number' || !Number.isFinite(monthlyRent)) return null;
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return null;
  return Math.round(monthlyRent * rate) / 100;
}

/** حد الشريحة المجانية من Meta: أول 1,000 رسالة خدمة شهريًا لكل رقم أعمال. */
export const FREE_TIER_LIMIT = 1000;

function cairoOffsetMsAt(utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(utcMs));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - utcMs;
}

/**
 * بداية الشهر الحالي بتقويم القاهرة كـ ISO — مرآة
 * `WalletPricing.getCairoMonthStartIso()` في ريبو الواتساب: أول الشهر
 * 00:00 بتوقيت القاهرة (EET/EEST عبر Intl). تُستخدم لعدّاد الشريحة
 * المجانية (أول 1,000 رسالة خدمة شهريًا لكل رقم).
 */
export function cairoMonthStartIso(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit',
    }).formatToParts(now);
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const y = get('year'), m = get('month');
    if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) throw new Error('bad parts');
    const offsetMs = cairoOffsetMsAt(Date.UTC(y, m - 1, 15, 12, 0, 0));
    return new Date(Date.UTC(y, m - 1, 1, 0, 0, 0) - offsetMs).toISOString();
  } catch {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  }
}

/**
 * هل تجاوزت شقة تاريخ استحقاق هذا الشهر؟ `todayCairo` من `cairoToday`
 * (منتصف ليل UTC لتاريخ القاهرة). يوم استحقاق غير صالح ⇒ false.
 */
export function isOverdue(dueDay: unknown, todayCairo: Date): boolean {
  const d = typeof dueDay === 'number' ? dueDay : Number(dueDay);
  if (!Number.isFinite(d) || d < 1 || d > 31) return false;
  const y = todayCairo.getUTCFullYear();
  const m = todayCairo.getUTCMonth();
  const daysIn = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const due = new Date(Date.UTC(y, m, Math.min(d, daysIn)));
  return todayCairo.getTime() > due.getTime();
}

// ─── تقادم المستحق (aging — البند 5، الجولة 2) ────────────────────────

/** حزم تقادم المستحق: 1–7 أيام / 8–30 يومًا / أكثر من 30 يومًا. */
export type AgingBucket = '1_7' | '8_30' | 'over_30';
export const AGING_BUCKETS = ['1_7', '8_30', 'over_30'] as const;

/**
 * أيام مضت منذ أحدث يوم استحقاق للشقة (بتقويم القاهرة): يوم الاستحقاق
 * هذا الشهر إن مضى، وإلا يوم الاستحقاق نفسه في الشهر الماضي (مثبَّتًا
 * على أيام ذلك الشهر — فـ 31 في فبراير ⇒ 28). يوم الاستحقاق نفسه ⇒ 0
 * (ليس متأخرًا بعد)؛ يوم غير صالح ⇒ null. يختلف عن `isOverdue` (ذاك
 * هذا الشهر فقط) — وهنا الأحدث قد يكون الشهر الماضي.
 *
 * حدّ رياضي موثّق: مع يوم استحقاق شهري (1–31) لا تتجاوز المسافة من
 * أحدث يوم استحقاق 30 يومًا أبدًا، فحزمة `over_30` في `aggregateAging`
 * تبقى صفرًا — لا لأن التأخر لا يتجاوز شهرًا، بل لأن الصف لا يحمل
 * مرساة «متأخر منذ» (أول شهر غير مدفوع). إن أراد محمود أن تمتلئ
 * الحزمة، المرساة تُشتق من سجل المدفوعات (آخر دفعة مؤكدة `period`)،
 * لا من `due_day` وحده.
 */
export function daysPastDueDay(dueDay: unknown, todayCairo: Date): number | null {
  const d = typeof dueDay === 'number' ? dueDay : Number(dueDay);
  if (!Number.isFinite(d) || d < 1 || d > 31) return null;
  const y = todayCairo.getUTCFullYear();
  const m = todayCairo.getUTCMonth();
  const todayMs = Date.UTC(y, m, todayCairo.getUTCDate());
  const daysInThis = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const thisDue = Date.UTC(y, m, Math.min(d, daysInThis));
  if (todayMs >= thisDue) return Math.floor((todayMs - thisDue) / 86400000);
  const prevY = m === 0 ? y - 1 : y;
  const prevM = m === 0 ? 11 : m - 1;
  const daysInPrev = new Date(Date.UTC(prevY, prevM + 1, 0)).getUTCDate();
  const prevDue = Date.UTC(prevY, prevM, Math.min(d, daysInPrev));
  return Math.floor((todayMs - prevDue) / 86400000);
}

/** حزمة التقادم لعدد أيام تأخر: 1–7 / 8–30 / أكثر من 30؛ غير متأخر ⇒ null. */
export function agingBucket(daysOverdue: number): AgingBucket | null {
  if (!Number.isFinite(daysOverdue) || daysOverdue < 1) return null;
  if (daysOverdue <= 7) return '1_7';
  if (daysOverdue <= 30) return '8_30';
  return 'over_30';
}

export interface AgingInput {
  due_day?: unknown;
  monthly_rent?: unknown;
  rent_status?: unknown;
}

/**
 * يجمّع تقادم الشقق غير المدفوعة: كل حزمة `{count, amount_due}` +
 * الإجمالي. تُستبعد المدفوعة (`rent_status = 'paid'`) ومن لم يمضِ يوم
 * استحقاقها بعد (0 أيام) ومن بلا يوم استحقاق صالح. المبالغ من
 * `monthly_rent` (إيجار الشقق المتأخرة في الحزمة).
 */
export function aggregateAging(
  apartments: readonly AgingInput[],
  todayCairo: Date,
): {
  buckets: Record<AgingBucket, { count: number; amount_due: number }>;
  total_overdue: number;
  total_amount_due: number;
} {
  const buckets: Record<AgingBucket, { count: number; amount_due: number }> = {
    '1_7': { count: 0, amount_due: 0 },
    '8_30': { count: 0, amount_due: 0 },
    'over_30': { count: 0, amount_due: 0 },
  };
  let totalOverdue = 0;
  let totalAmount = 0;
  for (const a of apartments) {
    if (String(a.rent_status ?? '') === 'paid') continue;
    const bucket = agingBucket(daysPastDueDay(a.due_day, todayCairo) ?? 0);
    if (!bucket) continue;
    const rent = typeof a.monthly_rent === 'number' && Number.isFinite(a.monthly_rent)
      ? a.monthly_rent
      : 0;
    buckets[bucket].count += 1;
    buckets[bucket].amount_due = Math.round((buckets[bucket].amount_due + rent) * 100) / 100;
    totalOverdue += 1;
    totalAmount = Math.round((totalAmount + rent) * 100) / 100;
  }
  return { buckets, total_overdue: totalOverdue, total_amount_due: totalAmount };
}

/** حالات صفوف `automation_outbox` الحيّة (لا `pending` في القيد). */
export const OUTBOX_STATUSES = ['queued', 'processing', 'sent', 'failed', 'skipped'] as const;
/** ما تقبل إعادة المحاولة اليدوية: فاشل أو متخطّى فقط. */
export const OUTBOX_RETRYABLE = ['failed', 'skipped'] as const;
/** ما يقبل التخطّي اليدوي: كل شيء عدا المرسَل والمتخطّى أصلًا. */
export const OUTBOX_SKIPPABLE = ['queued', 'processing', 'failed'] as const;
/** حالات `payment_records` الحيّة (لا `partial` قبل تطبيق ترحيلها). */
export const PAYMENT_STATUSES = ['detected', 'confirmed', 'rejected'] as const;

/**
 * يحلّل مرشّح حالة الطابور: غائب ⇒ كل الحالات (`statuses: null`)؛
 * `pending` اسم مستعار لـ `queued`+`processing` (العقد يستخدمه
 * والقيد الحيّ لا يعرفه)؛ حالة صالحة ⇒ نفسها؛ مخالف ⇒ `ok: false`.
 */
export function parseOutboxStatusFilter(value: unknown): { ok: boolean; statuses: string[] | null } {
  if (value === undefined || value === null || value === '') return { ok: true, statuses: null };
  if (value === 'pending') return { ok: true, statuses: ['queued', 'processing'] };
  if (typeof value === 'string' && (OUTBOX_STATUSES as readonly string[]).includes(value)) {
    return { ok: true, statuses: [value] };
  }
  return { ok: false, statuses: null };
}

/** يتحقق من حالة دفعة في المرشّح — غائب ⇒ كل الحالات؛ مخالف ⇒ `ok: false`. */
export function parsePaymentStatusFilter(value: unknown): { ok: boolean; status: string | null } {
  if (value === undefined || value === null || value === '') return { ok: true, status: null };
  if (typeof value === 'string' && (PAYMENT_STATUSES as readonly string[]).includes(value)) {
    return { ok: true, status: value };
  }
  return { ok: false, status: null };
}

/**
 * يطبّع هاتفًا إلى E.164 (السياق مصري): `+` يُبقى كما هو؛ `00` ⇒ `+`؛
 * محلي `01…` (11 رقمًا) ⇒ `+20…`؛ `1…` (10 أرقام) ⇒ `+20…`؛
 * `20…` (12 رقمًا) ⇒ `+20…`. غير ذلك ⇒ null — لا تخمين.
 */
export function normalizeEgyptPhone(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (raw.startsWith('+')) {
    const digits = raw.slice(1).replace(/\D/g, '');
    return digits.length >= 6 && digits.length <= 20 ? `+${digits}` : null;
  }
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0') && digits.length === 11) return `+20${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('1')) return `+20${digits}`;
  if (digits.startsWith('20') && digits.length === 12) return `+${digits}`;
  return null;
}

/**
 * يستخرج مستلمًا مقنّعًا من حمولة طابور خام — خادميًا فقط، ولا يُرجَع
 * أي حقل حمولة آخر. بلا هاتف ⇒ null.
 */
export function maskRecipientFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const key of ['tenant_phone', 'recipient', 'phone', 'to']) {
    const v = p[key];
    if (typeof v === 'string' && v.trim()) {
      const masked = maskPhone(v);
      return masked === '—' ? null : masked;
    }
  }
  return null;
}

/**
 * يبني مكوّنات `body` لقالب Meta من ترتيب المتغيّرات وقيمها — القيم
 * الغائبة تُسقَط (للمتغيّرات الاختيارية)؛ بلا قيم ⇒ `[]`.
 */
export function buildTemplateComponents(
  order: readonly string[],
  values: Record<string, unknown>,
): Array<{ type: string; parameters: Array<{ type: string; text: string }> }> {
  const parameters: Array<{ type: string; text: string }> = [];
  for (const name of order) {
    const v = values[name];
    if (v === null || v === undefined || v === '') continue;
    parameters.push({ type: 'text', text: String(v) });
  }
  if (parameters.length === 0) return [];
  return [{ type: 'body', parameters }];
}

/**
 * يحلّ متغيّرات `{{name}}` (وصيغة `{name}` أيضًا) في نصّ بقيم —
 * مرآة `resolveTemplateVariables` في `utils/aqar-admin.js`. المتغيّر
 * بلا قيمة يُترك كما هو ويُسجَّل في `unresolved`.
 */
export function resolveTemplateText(
  text: unknown,
  values: Record<string, unknown>,
): { text: string; unresolved: string[]; resolved: string[] } {
  const source = String(text ?? '');
  const unresolved: string[] = [];
  const resolved: string[] = [];
  const out = source.replace(/\{\{?([A-Za-z0-9_]+)\}?\}/g, (match, name: string) => {
    const v = values[name];
    if (v === null || v === undefined || v === '') {
      if (!unresolved.includes(name)) unresolved.push(name);
      return match;
    }
    if (!resolved.includes(name)) resolved.push(name);
    return String(v);
  });
  return { text: out, unresolved, resolved };
}

// ─── إيصالات الدفع (receipt_upload / receipt_confirm) ────────────────────
// النقل بقرار محمود signed URL — لا base64. الباكت الخاص
// `aqar-attachments` (الاسم الحيّ بشرطات — لا `aqar_attachments`)، والمسار
// المعتمد هو ما تولّده `aqar.build_attachment_path` الحيّة:
// `<owner>/<entity>/<id>/<uuid>-<name>` — لا صيغة `receipts/…` المختصرة.

/** باكت مرفقات عقار (خاص) — الاسم الحيّ بشرطات. */
export const RECEIPT_BUCKET = 'aqar-attachments';
/** امتدادات الإيصالات المسموحة. */
export const RECEIPT_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'pdf'] as const;
/** أنواع MIME المسموحة للإيصالات (تطابق الباكت الحيّ — ومنه heic). */
export const RECEIPT_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'] as const;
/** الحد الأقصى لحجم الإيصال: 10MB (أشدّ من حد الباكت الحيّ 15MB). */
export const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
/** نوع المرفق المسجَّل في `aqar.attachments` للإيصالات. */
export const RECEIPT_KIND = 'receipt';

/** امتداد اسم ملف (صغيرًا) أو null — بلا نقطة/بلا امتداد/اسم خفي ⇒ null. */
export function receiptExtension(fileName: unknown): string | null {
  if (typeof fileName !== 'string') return null;
  const name = fileName.trim();
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

/** هل امتداد اسم الملف مسموح للإيصالات؟ */
export function isReceiptExtension(fileName: unknown): boolean {
  const ext = receiptExtension(fileName);
  return ext !== null && (RECEIPT_EXTENSIONS as readonly string[]).includes(ext);
}

/** هل نوع MIME مسموح للإيصالات؟ (بلا اعتبار لحالة الأحرف). */
export function isReceiptMime(mime: unknown): boolean {
  return typeof mime === 'string' &&
    (RECEIPT_MIME_TYPES as readonly string[]).includes(mime.trim().toLowerCase());
}

/** يجزّئ مسار مرفق إلى دليله واسم ملفه — شرطة أولى/أخيرة أو بلا شرطة ⇒ null. */
export function splitReceiptPath(path: unknown): { dir: string; fileName: string } | null {
  if (typeof path !== 'string') return null;
  const clean = path.trim();
  if (!clean || clean.startsWith('/') || clean.endsWith('/')) return null;
  const slash = clean.lastIndexOf('/');
  if (slash <= 0) return null;
  return { dir: clean.slice(0, slash), fileName: clean.slice(slash + 1) };
}

/**
 * هل هذا المسار مسار إيصال صالح لهذا المالك وهذه الدفعة؟ الشكل المعتمد
 * `<owner>/payment/<payment>/…` — أي بادئة أخرى أو `..` أو `\` ⇒ false.
 */
export function isReceiptPathFor(path: unknown, ownerId: string, paymentId: string): boolean {
  if (typeof path !== 'string' || !ownerId || !paymentId) return false;
  const clean = path.trim();
  if (!clean || clean.includes('..') || clean.includes('\\')) return false;
  const prefix = `${ownerId}/payment/${paymentId}/`;
  return clean.startsWith(prefix) && clean.length > prefix.length;
}

/**
 * اسم الملف الظاهر من مسار مرفق — يحذف بادئة `<uuid>-` التي تولّدها
 * `build_attachment_path`، فيبقى الاسم الأصلي المنقّى. بلا بادئة ⇒ الاسم كما هو.
 */
export function receiptDisplayName(path: unknown): string | null {
  const split = splitReceiptPath(path);
  if (!split) return null;
  const m = split.fileName.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(.+)$/i);
  return m ? m[1] : split.fileName;
}

// ─── لوحة تحكم إشعارات الدفع (push-control — 2026-12-01) ──────────────
// أحداث الدفع المسموحة = قيد CHECK الحيّ على
// `aqar.notification_preferences` و`aqar.push_notifications_log`
// (مُتحقَّق حيًا 2026-12-01 عبر pg_constraint): الأحداث العشرة
// الأصلية + `morning_digest` + `test_push` + `custom_push`.
// ⚠️ `custom_push` دخل القيد بترحيل `20261201120000_custom_push_event.sql`
// — يجب تطبيقه حيًا قبل نشر البروكسي (ترتيب النشر: الترحيل ←
// الـ dispatch ← البروكسي)، وإلا رفض القيد الحيّ (23514) الـ upsert
// في `set_push_preference` وإدراج `custom_push` في السجلّ.

/** أحداث الدفع المسموحة في قيد CHECK الحيّ — بالترتيب الحيّ نفسه. */
export const PUSH_EVENTS = [
  'payment_detected',
  'payment_confirmed',
  'rent_overdue',
  'rent_due_today',
  'dispatch_failed',
  'queue_stuck',
  'payment_awaiting_confirmation',
  'template_binding_missing',
  'credential_revoked',
  'verification_expired',
  'morning_digest',
  'test_push',
  'custom_push',
] as const;
export type PushEvent = (typeof PUSH_EVENTS)[number];

/** التسميات العربية لأحداث الدفع كما تظهر في اللوحة. */
export const PUSH_EVENT_LABELS_AR: Record<string, string> = {
  payment_detected: 'اكتشاف دفعة جديدة',
  payment_confirmed: 'تأكيد دفعة',
  rent_overdue: 'إيجار متأخر',
  rent_due_today: 'إيجار مستحق اليوم',
  dispatch_failed: 'فشل في الإرسال',
  queue_stuck: 'طابور عالق',
  payment_awaiting_confirmation: 'دفعة بانتظار التأكيد',
  template_binding_missing: 'قالب غير مربوط',
  credential_revoked: 'إبطال اعتماد',
  verification_expired: 'انتهاء تحقق',
  morning_digest: 'الملخص الصباحي',
  test_push: 'إشعار تجريبي',
  custom_push: 'إشعار مخصص',
};

/** جدول الملخص الصباحي الحيّ (كرون aqar-morning-digest) — بتوقيت UTC. */
export const DIGEST_SCHEDULE = '0 7 * * *';
export const DIGEST_TIMEZONE = 'UTC';
/** حدود الإرسال المخصص (عقد الـ dispatch): العنوان ≤ 80، النص ≤ 400. */
export const CUSTOM_PUSH_TITLE_MAX = 80;
export const CUSTOM_PUSH_BODY_MAX = 400;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** هل القيمة حدث دفع معروف (من قيد CHECK الحيّ)؟ */
export function isPushEvent(value: unknown): value is PushEvent {
  return typeof value === 'string' && (PUSH_EVENTS as readonly string[]).includes(value);
}

/** هل القيمة UUID صالحًا؟ */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * يتحقق من جسم `send_custom_push` — مرآة عقد الـ dispatch حرفيًا:
 * عنوان ونصّ مقصوصا الفراغات غير فارغين، العنوان ≤ 80 حرفًا، النصّ
 * ≤ 400 حرفًا. `owner_id`: غائب/null ⇒ null (كل الملاك)؛ نصّ غير
 * فارغ ⇒ يجب أن يكون UUID. يردّ القيم المُنظَّفة الجاهزة للتمرير.
 */
export function validateCustomPush(
  body: unknown,
): { ok: true; title: string; body: string; owner_id: string | null } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errors: ['بيانات الإرسال مفقودة'] };
  }
  const b = body as Record<string, unknown>;
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  const text = typeof b.body === 'string' ? b.body.trim() : '';
  if (!title) errors.push('عنوان الإشعار مطلوب');
  else if (title.length > CUSTOM_PUSH_TITLE_MAX) {
    errors.push(`عنوان الإشعار أطول من ${CUSTOM_PUSH_TITLE_MAX} حرفًا`);
  }
  if (!text) errors.push('نص الإشعار مطلوب');
  else if (text.length > CUSTOM_PUSH_BODY_MAX) {
    errors.push(`نص الإشعار أطول من ${CUSTOM_PUSH_BODY_MAX} حرفًا`);
  }
  let ownerId: string | null = null;
  const rawOwner = b.owner_id;
  if (rawOwner !== undefined && rawOwner !== null && String(rawOwner).trim() !== '') {
    if (typeof rawOwner === 'string' && isUuid(rawOwner.trim())) {
      ownerId = rawOwner.trim();
    } else {
      errors.push('معرّف المالك المستلم غير صالح — UUID أو فارغ (كل الملاك)');
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, title, body: text, owner_id: ownerId };
}

/**
 * يتحقق من جسم `set_push_preference`: الحدث من قائمة CHECK الحيّ،
 * و`enabled` منطقي صراحةً (لا نصّ ولا رقم). `custom_push` مقبول هنا
 * منذ ترحيل `20261201120000_custom_push_event.sql` — يجب تطبيقه حيًا
 * قبل نشر البروكسي (ترتيب النشر: الترحيل ← الـ dispatch ←
 * البروكسي)، وإلا رفض القيد الحيّ (23514) الـ upsert.
 */
export function validatePushPreference(
  body: unknown,
): { ok: true; event: PushEvent; enabled: boolean } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errors: ['بيانات التفضيل مفقودة'] };
  }
  const b = body as Record<string, unknown>;
  const event = typeof b.event === 'string' ? b.event.trim() : '';
  if (!isPushEvent(event)) {
    errors.push('حدث الإشعار غير صالح');
  }
  if (typeof b.enabled !== 'boolean') {
    errors.push('حقل التفعيل يجب أن يكون صحيحًا أو خاطئًا');
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, event: event as PushEvent, enabled: b.enabled as boolean };
}

/**
 * يطبّع وقتًا `HH:MM` أو `HH:MM:SS` إلى `HH:MM:SS` (عمود `time` في
 * قاعدة البيانات) — مخالف ⇒ null. لا يقبل ثواني 60+ ولا ساعة 24+.
 */
export function parseTimeOfDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] !== undefined ? Number(m[3]) : 0;
  if (h > 23 || min > 59 || sec > 59) return null;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(min)}:${pad(sec)}`;
}

/**
 * يتحقق من patch إعدادات الأتمتة `set_automation_settings` على القيم
 * المدموجة (المُرسَلة فوق الصفّ الحالي) — لأن قيد قاعدة البيانات
 * `automation_settings_quiet_hours_pair_check` يفرض أن تكون بداية
 * ساعات الهدوء ونهايتها معًا مضبوطتين أو معًا null، فالتحقق على
 * المُرسَل وحده لا يكفي (إرسال البداية وحدها فوق صفّ بلا نهاية
 * يرفضه القيد). القيد الآخر: السقف عدد صحيح 0–1000 (`smallint`).
 * يردّ القيم المُطبَّعة المدموجة؛ والمتصل يكتب منها الحقول المُرسَلة
 * فقط. حقول غير هذه الأربعة تُسقَط.
 */
export function validateAutomationSettingsPatch(
  patch: unknown,
  existing: Record<string, unknown> = {},
): {
  ok: true;
  values: { quiet_hours_start: string | null; quiet_hours_end: string | null; monthly_reminder_cap: number | null; reminder_time: string | null };
} | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, errors: ['بيانات الإعدادات مفقودة'] };
  }
  const p = patch as Record<string, unknown>;
  const merged: Record<string, unknown> = {
    quiet_hours_start: p.quiet_hours_start !== undefined ? p.quiet_hours_start : existing.quiet_hours_start ?? null,
    quiet_hours_end: p.quiet_hours_end !== undefined ? p.quiet_hours_end : existing.quiet_hours_end ?? null,
    monthly_reminder_cap: p.monthly_reminder_cap !== undefined ? p.monthly_reminder_cap : existing.monthly_reminder_cap ?? null,
    reminder_time: p.reminder_time !== undefined ? p.reminder_time : existing.reminder_time ?? null,
  };
  const parseOrNull = (key: string, label: string): string | null => {
    const v = merged[key];
    if (v === null || v === undefined || v === '') return null;
    const parsed = parseTimeOfDay(v);
    if (parsed === null) errors.push(`${label} غير صالح — الصيغة HH:MM أو HH:MM:SS`);
    return parsed;
  };
  const start = parseOrNull('quiet_hours_start', 'بداية ساعات الهدوء');
  const end = parseOrNull('quiet_hours_end', 'نهاية ساعات الهدوء');
  if ((start === null) !== (end === null)) {
    errors.push('ساعات الهدوء تُضبط معًا: بداية ونهاية، أو تُمسحان معًا');
  }
  let cap: number | null = null;
  const rawCap = merged.monthly_reminder_cap;
  if (rawCap !== null && rawCap !== undefined && rawCap !== '') {
    if (typeof rawCap !== 'number' || !Number.isInteger(rawCap) || rawCap < 0 || rawCap > 1000) {
      errors.push('السقف الشهري عدد صحيح بين 0 و1000');
    } else {
      cap = rawCap;
    }
  }
  let reminder: string | null = null;
  const rawReminder = merged.reminder_time;
  if (rawReminder !== null && rawReminder !== undefined && rawReminder !== '') {
    reminder = parseTimeOfDay(rawReminder);
    if (reminder === null) errors.push('ساعة التذكير غير صالحة — الصيغة HH:MM أو HH:MM:SS');
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, values: { quiet_hours_start: start, quiet_hours_end: end, monthly_reminder_cap: cap, reminder_time: reminder } };
}

/**
 * مقتطف قالب واتساب للعرض: أول ~80 محرفًا بعد طيّ الفراغات؛
 * يُضاف `…` عند القصّ. فارغ ⇒ `—`.
 */
export function templateSnippet(template: unknown, maxChars = 80): string {
  const text = String(template ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '—';
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

export interface PushEventLastSent {
  last_sent_at: string | null;
  last_status: string | null;
}

/**
 * يبني صفوف `push_events` للوحة: حدث لكل عنصر في قيد CHECK الحيّ
 * بالترتيب نفسه، مفعَّل افتراضيًا (بلا صفّ تفضيل ⇒ مفعَّل — opt-out
 * كما في `sendOwnerPush`)، وآخر إرسال/حالة من السجلّ (بلا سجلّ ⇒ null).
 */
export function buildPushEventRows(
  prefs: ReadonlyArray<{ event: unknown; enabled: unknown }>,
  lastSent: Readonly<Record<string, PushEventLastSent | null | undefined>>,
): Array<{ event: string; label_ar: string; channel: 'push'; enabled: boolean; last_sent_at: string | null; last_status: string | null }> {
  const byEvent = new Map<string, boolean>();
  for (const p of prefs) {
    if (typeof p.event === 'string' && typeof p.enabled === 'boolean') {
      byEvent.set(p.event, p.enabled);
    }
  }
  return PUSH_EVENTS.map((event) => {
    const last = lastSent[event] ?? null;
    return {
      event,
      label_ar: PUSH_EVENT_LABELS_AR[event] ?? event,
      channel: 'push' as const,
      enabled: byEvent.get(event) ?? true,
      last_sent_at: last?.last_sent_at ?? null,
      last_status: last?.last_status ?? null,
    };
  });
}

/**
 * يدمج مصادر الجمهور (مالكو `push_tokens` ثم `automation_settings`
 * ثم `app_access` المفعَّل) في قائمة مالكين بلا تكرار — الترتيب هو
 * ترتيب أول ظهور، فيبقى مستقرًا عبر النداءات.
 */
export function mergeAudienceIds(...lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const id of list) {
      if (typeof id === 'string' && id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

export interface AudienceDevice {
  device_label: string | null;
  last_seen_at: string | null;
  is_active: boolean;
}

/**
 * يبني صفّ مالك في `audience`: `token_count` يعدّ التوكنات الفعّالة
 * وحدها (القابلة للإرسال)، و`has_tokens` صحيحة عند وجود فعّال واحد
 * على الأقل؛ و`devices` تسرد كل التوكنات (بما فيها غير الفعّالة)
 * مع حالتها، فيرى الأدمن الجهاز المعطَّل ولا يُحسب مرسَلًا.
 */
export function buildAudienceRow(input: {
  owner_id: string;
  display_name: string | null;
  email: string | null;
  devices: readonly AudienceDevice[];
}): {
  owner_id: string;
  display_name: string | null;
  email: string | null;
  devices: AudienceDevice[];
  token_count: number;
  has_tokens: boolean;
} {
  const devices = [...input.devices];
  const active = devices.filter((d) => d.is_active).length;
  return {
    owner_id: input.owner_id,
    display_name: input.display_name,
    email: input.email,
    devices,
    token_count: active,
    has_tokens: active > 0,
  };
}
