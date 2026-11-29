// =============================================================================
// verification-code.ts — منطق التحقق من رمز رابط الواتساب الخالص (البند 27)
// =============================================================================
// مرآة حرفية لقواعد `aqar-api/_shared/verificationCode.ts` في ريبو
// التطبيق — تُنسخ القواعد هنا حرفيًا، لا استيراد عبر المستودعات.
//
// الحدود الحية (هجرة 20261129125000 المطبَّقة حيًا — لا تُعاد هنا):
//   • الرمز 6 أرقام، صالح 15 دقيقة من الطلب (يضبطها RPC الطلب).
//   • 5 محاولات خاطئة تمسح الرمز (يضبطها RPC التحقق).
//
// المقارنة نفسها تتم في RPC (هاش md5 للرمز + معرّف المستأجر) — لا نص
// رمز يغادر قاعدة البيانات أبدًا.
//
// لماذا طبقة تحويل هنا أصلًا؟ RPC يعيد `no_active_code` واحدة لثلاث
// حالات (لا رمز، منتهٍ، مُسح بعد المحاولات)؛ التمييز بينها يحتاج قراءة
// مسبقة لصف الرابط (يفعلها verifyTenantCodeForOwner قبل النداء)، وهذه
// الدالة هي التي تحوّل «سبب RPC + حالة الصف» إلى النتيجة الصريحة التي
// يراها الـ flow والمستأجر: verified / wrong_code / expired /
// too_many_attempts / no_pending_code.
//
// لا تستورد Deno ولا supabase-js، فتُختبر تحت `deno test` بلا شبكة.
// =============================================================================

/** الحد الأقصى للمحاولات الخاطئة قبل مسح الرمز — كما في الهجرة الحية. */
export const MAX_VERIFICATION_ATTEMPTS = 5;

/** مدة صلاحية الرمز بالدقائق — كما يضبطها RPC الطلب في الهجرة الحية. */
export const VERIFICATION_CODE_TTL_MINUTES = 15;

/** النتيجة الصريحة التي يراها الـ flow والمستأجر. */
export type VerifyResultCode =
  | 'verified'
  | 'wrong_code'
  | 'expired'
  | 'too_many_attempts'
  | 'no_pending_code';

/** حالة صف الرابط كما قُرئت قبل نداء RPC (لتمييز أسباب no_active_code). */
export interface VerifyLinkState {
  /** هل يوجد رمز نشط مخزَّن (هاش غير NULL). */
  hasCode: boolean;
  /** انتهاء الرمز النشط، أو null حين لا رمز. */
  expiresAt: string | null;
  /** المحاولات الخاطئة المسجَّلة على الرمز النشط. */
  attempts: number;
}

export interface MappedVerifyResult {
  verified: boolean;
  result: VerifyResultCode;
  /** السبب الخام من RPC (أو من الطبقة حين لا يُنادى RPC). */
  reason: string;
  /** المحاولات المتبقية قبل مسح الرمز — null حين لا معنى لها. */
  attemptsLeft: number | null;
}

/**
 * يستخرج رمز التحقق من نص ردّ المستأجر: أول تتابع من 6 أرقام بالضبط.
 * الرد قد يكون «123456» أو «الرمز 123456» أو «123456 شكرًا» — كلها
 * تُقبل. تتابع أطول (7+ أرقام، رقم هاتف مثلًا) لا يُقطَّع منه رمز.
 * يعيد null حين لا يوجد تتابع 6 أرقام — وعندها لا يُنادى RPC أصلًا
 * (لا تُستهلك محاولة على نص بلا رمز).
 */
export function extractVerificationCode(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = String(text).match(/(?<!\d)(\d{6})(?!\d)/);
  return match ? match[1] : null;
}

/** رمز صالح للتحقق هو 6 أرقام بالضبط — لا أكثر ولا أقل. */
export function isSixDigitCode(code: string | null | undefined): boolean {
  return typeof code === 'string' && /^\d{6}$/.test(code);
}

/**
 * يحوّل ناتج `aqar.verify_whatsapp_link_code` إلى النتيجة الصريحة.
 *
 * أسباب RPC (كما في الهجرة الحية):
 *   code → نجاح · already_verified → موثَّق أصلًا · wrong_code → خطأ
 *   (مع attempts_left) · too_many_attempts → قفل · no_active_code →
 *   لا رمز نشط (وهنا يأتي دور حالة الصف) · no_link /
 *   missing_owner_or_tenant → لا رابط أصلًا.
 *
 * ملاحظة عن `too_many_attempts` من RPC نفسه: فرعه في SQL لا يُبلَغ
 * عمليًا عبر المسار الطبيعي — المحاولة الخامسة الخاطئة تمسح الهاش
 * فورًا، فالنداء التالي يعيد no_active_code لا too_many_attempts.
 * لذلك يُستنتج too_many_attempts هنا من حالة الصف: no_active_code
 * مع attempts >= 5 تعني «مُسح بعد استنفاد المحاولات»، لا «لم يُطلَب».
 * أما no_active_code مع attempts < 5 وانتهاء ماضٍ فهي expired،
 * ومع لا رمز أصلًا فهي no_pending_code.
 */
export function mapVerifyResult(
  rpc: { verified?: boolean; reason?: string | null; attempts_left?: number | null } | null,
  link: VerifyLinkState,
  now = new Date(),
): MappedVerifyResult {
  const reason = typeof rpc?.reason === 'string' ? rpc.reason : '';

  if (reason === 'code' || reason === 'already_verified') {
    return { verified: true, result: 'verified', reason, attemptsLeft: null };
  }

  if (reason === 'wrong_code') {
    const left = typeof rpc?.attempts_left === 'number'
      ? Math.max(0, rpc.attempts_left)
      : Math.max(0, MAX_VERIFICATION_ATTEMPTS - (link.attempts + 1));
    return { verified: false, result: 'wrong_code', reason, attemptsLeft: left };
  }

  if (reason === 'too_many_attempts') {
    return { verified: false, result: 'too_many_attempts', reason, attemptsLeft: 0 };
  }

  if (reason === 'no_active_code') {
    if (link.attempts >= MAX_VERIFICATION_ATTEMPTS) {
      return { verified: false, result: 'too_many_attempts', reason: 'too_many_attempts', attemptsLeft: 0 };
    }
    const expires = link.expiresAt ? Date.parse(link.expiresAt) : NaN;
    if (Number.isFinite(expires) && expires <= now.getTime()) {
      return { verified: false, result: 'expired', reason: 'expired', attemptsLeft: null };
    }
    return { verified: false, result: 'no_pending_code', reason: 'no_active_code', attemptsLeft: null };
  }

  // no_link / missing_owner_or_tenant / RPC بلا سبب: لا رابط يُتحقق منه.
  return { verified: false, result: 'no_pending_code', reason: reason || 'no_link', attemptsLeft: null };
}

/**
 * يبني نص الرد على المستأجر من نتيجة التحقق (عربي — نصوص §3 من
 * docs/flow-verify-code-wiring-2026-11-29.md حرفيًا).
 *
 * `no_pending_code` ⇒ null عمدًا: لا يُبنى رد تحقق — الـ flow يوجّه
 * الرسالة للمسار العادي، لأن الرد بـ«لا يوجد رمز بانتظارك» يؤكد حالة
 * داخلية لمرسِل قد لا يكون المستأجر أصلًا.
 */
export function buildVerifyReplyText(
  result: VerifyResultCode,
  attemptsLeft: number | null,
): string | null {
  switch (result) {
    case 'verified':
      return 'تم توثيق رقم واتسابك بنجاح ✅ — ستصلك تذكيرات الإيجار على هذا الرقم.';
    case 'wrong_code':
      return attemptsLeft === null
        ? 'الرمز غير صحيح، حاول مجددًا.'
        : `الرمز غير صحيح. تبقّى لك ${attemptsLeft} محاولات.`;
    case 'expired':
      return 'انتهت صلاحية الرمز (15 دقيقة). اطلب رمزًا جديدًا من مالك العقار.';
    case 'too_many_attempts':
      return 'تجاوزت عدد المحاولات المسموح. اطلب رمزًا جديدًا من مالك العقار.';
    case 'no_pending_code':
      return null;
  }
}
