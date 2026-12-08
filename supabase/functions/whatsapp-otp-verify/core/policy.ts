/**
 * core/policy.ts — منطق سياسة OTP الخالص (بلا Deno وبلا شبكة وبلا قاعدة
 * بيانات)، فيُختبر بـ Node مباشرة (tests/whatsapp-otp-policy.test.mjs).
 *
 * سياسة محمود (2026-12-05) — منفَّذة هنا وفي الترحيل 20261205000400:
 *   * 3 طلبات كود كحد أقصى لكل دورة لكل هاتف/مستخدم.
 *   * الطلب 2 بعد دقيقتين من الطلب 1؛ الطلب 3 بعد 5 دقائق من الطلب 2.
 *   * بعد الطلب 3: قفل 7 أيام، يُرفَع بيد الدعم فقط (01274000741)؛
 *     لا رفع تلقائي قبل 7 أيام، ولا رفع تلقائي عند نجاح الدخول.
 *   * الجلسة المحفوظة (تذكّرني) لا يُطلب معها كود إطلاقًا (login.html).
 *
 * افتراضات مسجَّلة: الكود 6 أرقام صالح 10 دقائق، استخدام واحد،
 * 5 محاولات إدخال خاطئة للكود الواحد ثم يُبطَل (لا تُحسَب من الـ 3).
 * إعادة الرد الضائع: كود وُثِّق وضاع رده يُعاد توكنه نفسه خلال
 * 120 ثانية من verified_at (بلا generateLink جديد وبلا أي تعديل).
 */

// ── الثوابت ──────────────────────────────────────────────────────────
export const OTP_CODE_LENGTH = 6;
export const OTP_CODE_TTL_MINUTES = 10;
export const OTP_MAX_VERIFY_ATTEMPTS = 5;
export const OTP_MAX_REQUESTS = 3;
export const OTP_COOLDOWN_AFTER_FIRST_MS = 2 * 60 * 1000;
export const OTP_COOLDOWN_AFTER_SECOND_MS = 5 * 60 * 1000;
export const OTP_LOCKOUT_DAYS = 7;

/** نافذة إعادة نفس توكن الدخول عند ضياع رد التحقق: 120 ثانية من verified_at. */
export const OTP_REPLAY_WINDOW_SECONDS = 120;

/** رقم الدعم لرفع القفل — يظهر في رسالة القفل للمستخدم. */
export const OTP_SUPPORT_WHATSAPP = "01274000741";

/**
 * أوضاع تفعيل OTP (إعدادات المالك `advanced_settings.whatsapp_otp_login`).
 * لا اسم قالب ولا رقم مرسل هنا إطلاقًا — القالب والمرسل اختيارٌ من
 * الإعدادات، ودوال الحافة تقرأهما من القاعدة عند كل طلب.
 */
export const OTP_MODES = ["disabled", "owner_only", "customers_with_phone"] as const;
export type OtpMode = (typeof OTP_MODES)[number];

/** لغة القالب الافتراضية عند غياب لغة محفوظة في الإعدادات. */
export const OTP_TEMPLATE_LANGUAGE = "ar";

/**
 * المرسل الافتراضي المقترَح في واجهة المالك فقط عند غياب اختيار محفوظ
 * (01116198317 — القناة المتصلة الوحيدة المعتمدة للاختبار). هذا اقتراح
 * عرض لا افتراض إرسال: دوال الحافة لا تستخدمه أبدًا، فإن غابت الإعدادات
 * المحفوظة ترفض الطلب بـ otp_not_configured (fail-closed).
 */
export const OTP_DEFAULT_SENDER_PNID = "1131354250058738";
export const OTP_DEFAULT_SENDER_PHONE = "01116198317";

// ── التطبيع: مطابِق لـ normalize_phone في الترحيل 042 ────────────────
/**
 * يوحّد رقم الهاتف إلى E.164:
 *   "01274000741"      → "+201274000741"
 *   "+201274000741"    → "+201274000741"
 *   "00201274000741"   → "+201274000741"
 *   "201274000741"     → "+201274000741" (دولي بلا +)
 *   أي شكل آخر         → null
 * مطابِق لمنطق normalize_phone في قاعدة البيانات (الترحيل 042)؛ أي
 * اختلاف بينهما خلل يجب إصلاحه في الطرفين معًا.
 */
export function normalizePhoneE164(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let s = input.trim().replace(/[\s\-()]/g, "");
  if (!s) return null;
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (s.startsWith("+")) {
    const digits = s.slice(1);
    return /^\d{10,15}$/.test(digits) ? "+" + digits : null;
  }
  if (/^01\d{9}$/.test(s)) return "+2" + s;
  if (/^\d{11,15}$/.test(s)) return "+" + s;
  return null;
}

// ── الكود: توليد + هاش ───────────────────────────────────────────────
/** كود 6 أرقام، أول رقم 1-9 (لا أصفار بادئة تضيع في الرسائل). */
export function generateOtpCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(100000 + (buf[0] % 900000));
}

/** هاش SHA-256 سداسي عشري — ما يُخزَّن ويُقارَن؛ الكود نفسه لا يُخزَّن أبدًا. */
export async function sha256Hex(text: string): Promise<string> {
  const data = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(data)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ── الانتظار والقفل (منطق خالص — نفس قواعد الترحيل 20261205000400) ─────────────
/** مدة الانتظار المطلوبة قبل الطلب التالي، حسب عدد الطلبات السابقة. */
export function cooldownMsAfter(requestCount: number): number {
  if (requestCount === 1) return OTP_COOLDOWN_AFTER_FIRST_MS;
  if (requestCount === 2) return OTP_COOLDOWN_AFTER_SECOND_MS;
  return 0;
}

/** هل انتهت صلاحية الكود؟ */
export function isCodeExpired(expiresAt: string | Date, now = new Date()): boolean {
  return new Date(expiresAt).getTime() <= now.getTime();
}

/** هل ما زال صف موثَّق داخل نافذة إعادة الرد؟ الحدّ: verified_at + النافذة > الآن. */
export function isWithinReplayWindow(
  verifiedAt: string | Date,
  now: string | Date = new Date(),
  windowSeconds: number = OTP_REPLAY_WINDOW_SECONDS,
): boolean {
  return new Date(verifiedAt).getTime() + windowSeconds * 1000 > new Date(now).getTime();
}

// ── رسائل المستخدم (عربية) ───────────────────────────────────────────
/** رسالة القفل 7 أيام — تُعرَض باستمرار ويُعطَّل زر الطلب معها. */
export function lockoutMessage(lockedUntil: string | Date): string {
  const d = new Date(lockedUntil);
  const date = Number.isNaN(d.getTime())
    ? ""
    : ` (حتى ${d.toLocaleDateString("ar-EG", { day: "numeric", month: "long", year: "numeric" })})`;
  return (
    `تم إيقاف إرسال أكواد التحقق مؤقتًا لمدة 7 أيام${date} بعد 3 محاولات. ` +
    `لرفع القيد تواصل مع الدعم على واتساب ${OTP_SUPPORT_WHATSAPP}.`
  );
}

/** رسالة الانتظار بين الطلبات. */
export function cooldownMessage(waitSeconds: number): string {
  const m = Math.floor(waitSeconds / 60);
  const s = waitSeconds % 60;
  const wait = m > 0 ? `${m} دقيقة${s > 0 ? ` و${s} ثانية` : ""}` : `${s} ثانية`;
  return `يمكنك طلب كود جديد بعد ${wait}. هيوصلك الكود على واتساب.`;
}

/** رسالة المرسَل غير المسجَّل — لا تُستهلَك خانة طلب بسببها. */
export const SENDER_NOT_REGISTERED_MESSAGE =
  "خدمة الدخول عبر واتساب غير متاحة حاليًا لأن رقم الإرسال غير مسجَّل لدى ميتا بعد. " +
  "جرّب الدخول بكلمة المرور، أو تواصل مع الدعم على واتساب 01274000741.";

/** الرد العام للهاتف غير المرتبط بحساب — لا يكشف وجود الحساب. */
export const GENERIC_NO_ACCOUNT_MESSAGE =
  "إذا كان الرقم مرتبطًا بحساب على مدعوم، هيوصلك الكود على واتساب خلال لحظات.";

/** رد الإعدادات الغائبة/الملغاة — عام بلا تفاصيل (لا يكشف ما الناقص). */
export const OTP_NOT_CONFIGURED_MESSAGE =
  "خدمة الدخول عبر واتساب غير مفعّلة حاليًا. جرّب الدخول بكلمة المرور.";

// ── المرسَل: هل يصلح للإرسال؟ ────────────────────────────────────────
/**
 * البوابة الرخيصة بلا نداء Meta: بيانات integrations.metadata المخزَّنة.
 * صالح ⟺ provisioned === true و number_status === 'CONNECTED'.
 * أي قيمة أخرى (PENDING / failed / غائبة) تعني: لا إرسال ولا حجز طلب.
 */
export function isSenderProvisioned(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const m = metadata as Record<string, unknown>;
  return m["provisioned"] === true && m["number_status"] === "CONNECTED";
}

// ── إعدادات المالك (منطق خالص — نفس قواعد الترحيل الجديد) ───────────
/**
 * حلّ وضع OTP من قيمة `advanced_settings.whatsapp_otp_login` المخزّنة.
 * fail-closed: أي غياب أو فساد أو وضع غير معروف → disabled.
 * يعيد { mode, enabled } فقط — بلا اسم قالب ولا مرسل (نفس ما تعيده
 * `get_public_whatsapp_otp_settings()` للزائر).
 */
export function resolveOtpMode(settings: unknown): { mode: OtpMode; enabled: boolean } {
  const mode = (settings as Record<string, unknown> | null)?.["mode"];
  if (typeof mode === "string" && (OTP_MODES as readonly string[]).includes(mode)) {
    const m = mode as OtpMode;
    return { mode: m, enabled: m !== "disabled" };
  }
  return { mode: "disabled", enabled: false };
}

/**
 * هل يصلح صف `whatsapp_templates` قالبَ OTP للإرسال؟
 * APPROVED + AUTHENTICATION + نفس الـ WABA المرسِلة فقط. صف بلا
 * `waba_account_id` (قديم) يُرفَض — لا تخمين للانتماء.
 */
export function isUsableOtpTemplate(
  row: unknown,
  expectedWaba: string,
): boolean {
  if (!row || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  return (
    r["status"] === "APPROVED" &&
    r["category"] === "AUTHENTICATION" &&
    typeof r["name"] === "string" &&
    r["name"] !== "" &&
    typeof r["language"] === "string" &&
    r["language"] !== "" &&
    r["waba_account_id"] === expectedWaba
  );
}

/** صفوف القوالب الصالحة للاختيار في لوحة المالك (لنفس الـ WABA). */
export function filterUsableOtpTemplates(
  rows: unknown[],
  expectedWaba: string,
): Record<string, unknown>[] {
  return (rows ?? []).filter((r): r is Record<string, unknown> =>
    isUsableOtpTemplate(r, expectedWaba),
  );
}

/**
 * حلّ المرسل للعرض/الاقتراح في لوحة المالك: الاختيار المحفوظ إن كان
 * ما زال متصلًا، وإلا المرسل الافتراضي المقترَح إن كان متصلًا، وإلا أول
 * قناة متصلة، وإلا null. قناة PENDING غير قابلة للاختيار أبدًا.
 * كل قناة: { phone_number_id, number_status, provisioned }.
 */
export function resolveDefaultSender(
  channels: unknown[],
  savedPnid?: string | null,
): string | null {
  const connected = (channels ?? []).filter(
    (c): c is Record<string, unknown> =>
      !!c &&
      typeof c === "object" &&
      (c as Record<string, unknown>)["number_status"] === "CONNECTED" &&
      (c as Record<string, unknown>)["provisioned"] === true &&
      typeof (c as Record<string, unknown>)["phone_number_id"] === "string",
  );
  const byPnid = (pnid: string | null | undefined) =>
    connected.find((c) => c["phone_number_id"] === pnid)?.["phone_number_id"] as string | undefined;
  return (
    byPnid(savedPnid) ??
    byPnid(OTP_DEFAULT_SENDER_PNID) ??
    (connected[0]?.["phone_number_id"] as string | undefined) ??
    null
  );
}

// ── حمولة Graph لإرسال القالب ────────────────────────────────────────
/**
 * حمولة POST /v25.0/{pnid}/messages لقالب AUTHENTICATION بالكود.
 * الكود يظهر مرتين بالضبط — بارامتر الجسم وبارامتر الزر معًا (مرآة Kapso
 * لتوثيق Meta: "this value must appear twice in the payload"، ونوع الزر
 * عند الإنشاء `otp` يصبح بعدها `url` — لذلك `sub_type: "url"`).
 * لا يُمرَّر الكود أبدًا كنص زر (`text`) — درس 2388060.
 * اسم القالب ولغته بارامتران من الإعدادات، لا ثابتان.
 */
export function buildTemplatePayload(
  toE164: string,
  templateName: string,
  code: string,
  language = OTP_TEMPLATE_LANGUAGE,
): Record<string, unknown> {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: toE164,
    type: "template",
    template: {
      name: templateName,
      language: { code: language },
      components: [
        { type: "body", parameters: [{ type: "text", text: code }] },
        {
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: code }],
        },
      ],
    },
  };
}
