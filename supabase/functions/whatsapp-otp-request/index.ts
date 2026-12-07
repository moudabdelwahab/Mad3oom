// ============================================================
// whatsapp-otp-request — طلب كود دخول واتساب (6 أرقام)
// ------------------------------------------------------------
// POST { phone, turnstile_token } — بلا جلسة (الدخول لم يتم بعد).
//
// الترتيب مقصود، وكل خطوة قبله تمنع استهلاك ما بعدها:
//   1. Turnstile: يُتحقَّق من التوكن عبر دالة verify-turnstile
//      الداخلية (نفس بوابة الدخول بكلمة المرور). بلا توكن صالح لا
//      بحث عن الحساب ولا حجز طلب. الاستثناء الوحيد الموروث من
//      الدخول: secret_not_configured → تنبيه + متابعة (fail-open
//      لخطأ الإعداد وحده).
//   2. الإعدادات: تُقرأ من advanced_settings (whatsapp_otp_login)
//      قبل حلّ الحساب. mode=disabled أو غيابها أو فسادها →
//      503 otp_not_configured برسالة عامة بلا تفاصيل. لا اسم قالب
//      ولا رقم مرسل في الكود إطلاقًا — كلاهما من الإعدادات.
//   3. حلّ الهاتف: تطبيع E.164 + بحث service_role في profiles
//      (phone → id/email/two_factor_enabled/whatsapp_phone).
//      هاتف بلا حساب → الرد العام نفسه بلا أي أثر جانبي (لا كشف).
//      mode=owner_only: غير المالك يأخذ الرد العام نفسه بلا كشف.
//   4. المرسَل: قراءة integrations.metadata للـ pnid من الإعدادات +
//      قراءة حيّة GET /{pnid} (قراءة فقط، لا /register إطلاقًا).
//      إن لم يكن CONNECTED → 503 sender_not_registered، ولا يُحجَز
//      طلب ولا يُولَّد كود — عطل المرسَل لا يأكل من الـ 3 طلبات.
//   5. القالب: صف whatsapp_templates للمرسِل نفسه — APPROVED +
//      AUTHENTICATION قبل كل إرسال، وإلا otp_not_configured.
//   6. حجز خانة ذرّي عبر whatsapp_otp_request_slot: 3 طلبات، انتظار
//      دقيقتين ثم 5 دقائق، قفل 7 أيام بعد الثالث (رسالته توجّه للدعم).
//   7. توليد الكود + هاش SHA-256 + صف pending (10 دقائق) + إرسال
//      قالب AUTHENTICATION عبر Graph بالتوكن المفكوك للمرسِل.
//      الكود يُمرَّر في بارامتر الجسم وبارامتر الزر معًا (buildTemplatePayload).
//      فشل الإرسال → يُبطَل الكود ويُرجَع خطأ Meta كما هو (بالكود)؛
//      الخانة المحجوزة تبقى مستهلَكة (موثَّق في التقرير).
//
// لا كود نصًا صريحًا في أي لوج أو رد أو جدول — الهاش وحده.
// لا جلسة تُنشَأ هنا إطلاقًا؛ إنشاء الجلسة في whatsapp-otp-verify.
// لا اسم قالب ولا رقم مرسل في أي رد — الرد العام وحده للزائر.
//
// لا كود نصًا صريحًا في أي لوج أو رد أو جدول — الهاش وحده.
// لا جلسة تُنشَأ هنا إطلاقًا؛ إنشاء الجلسة في whatsapp-otp-verify.
// ============================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  OTP_CODE_TTL_MINUTES,
  buildTemplatePayload,
  cooldownMessage,
  generateOtpCode,
  isSenderProvisioned,
  isUsableOtpTemplate,
  lockoutMessage,
  normalizePhoneE164,
  resolveOtpMode,
  sha256Hex,
  GENERIC_NO_ACCOUNT_MESSAGE,
  OTP_NOT_CONFIGURED_MESSAGE,
  SENDER_NOT_REGISTERED_MESSAGE,
} from "./core/policy.ts";
import { decryptSecret } from "./_shared/crypto.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const GRAPH_VERSION = "v25.0";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  ms = 8000,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** التحقق من Turnstile عبر دالة verify-turnstile الداخلية (نفس البوابة). */
async function verifyTurnstile(
  token: string,
): Promise<{ ok: boolean; failOpen: boolean }> {
  try {
    const res = await fetchWithTimeout(
      `${SUPABASE_URL}/functions/v1/verify-turnstile`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: ANON_KEY,
          Authorization: `Bearer ${ANON_KEY}`,
        },
        body: JSON.stringify({ token }),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (data?.success === true) return { ok: true, failOpen: false };
    // الاستثناء الموروث من الدخول بكلمة المرور: السرّ غير مضبوط → تنبيه
    // ومتابعة، حتى لا يُقفل الدخول على الجميع بسبب خطأ إعداد.
    if (data?.error === "secret_not_configured") {
      console.warn("[otp-request] Turnstile secret not configured — fail-open");
      return { ok: true, failOpen: true };
    }
    return { ok: false, failOpen: false };
  } catch (err) {
    console.error("[otp-request] Turnstile check failed:", err);
    return { ok: false, failOpen: false };
  }
}

/** قراءة حيّة لحالة الرقم المرسِل — قراءة فقط، لا /register إطلاقًا. */
async function fetchSenderState(
  pnid: string,
  accessToken: string,
): Promise<{ status?: string; platform_type?: string } | null> {
  try {
    const res = await fetchWithTimeout(
      `https://graph.facebook.com/${GRAPH_VERSION}/${pnid}` +
        `?fields=id,display_phone_number,platform_type,status,code_verification_status`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: { phone?: unknown; turnstile_token?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const phoneRaw = typeof body.phone === "string" ? body.phone : "";
  const turnstileToken =
    typeof body.turnstile_token === "string" ? body.turnstile_token : "";

  // 1) Turnstile أولًا — قبل أي بحث عن الحساب.
  if (!turnstileToken) return json({ error: "missing_turnstile_token" }, 400);
  const turnstile = await verifyTurnstile(turnstileToken);
  if (!turnstile.ok) {
    return json({ error: "turnstile_failed" }, 403);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  // 2) الإعدادات من القاعدة أولًا — لا اسم قالب ولا رقم مرسل في الكود.
  // غائبة/ملغاة/فاسدة → 503 برسالة عامة بلا تفاصيل (fail-closed).
  const { data: settingsRow } = await admin
    .from("advanced_settings")
    .select("value")
    .eq("key", "whatsapp_otp_login")
    .maybeSingle();
  const otpSettings = (settingsRow?.value ?? {}) as Record<string, unknown>;
  const { mode } = resolveOtpMode(otpSettings);
  if (mode === "disabled") {
    return json(
      { error: "otp_not_configured", message: OTP_NOT_CONFIGURED_MESSAGE },
      503,
    );
  }
  const senderPnid =
    typeof otpSettings["sender_pnid"] === "string" ? otpSettings["sender_pnid"] : "";
  const senderWaba =
    typeof otpSettings["sender_waba"] === "string" ? otpSettings["sender_waba"] : "";
  const templateName =
    typeof otpSettings["template_name"] === "string" ? otpSettings["template_name"] : "";
  const templateLanguage =
    typeof otpSettings["template_language"] === "string"
      ? otpSettings["template_language"]
      : "ar";
  if (!senderPnid || !senderWaba || !templateName) {
    return json(
      { error: "otp_not_configured", message: OTP_NOT_CONFIGURED_MESSAGE },
      503,
    );
  }

  // 3) تطبيع الهاتف وحلّ الحساب (service_role — بلا كشف للعميل).
  const phoneE164 = normalizePhoneE164(phoneRaw);
  if (!phoneE164) return json({ error: "invalid_phone" }, 400);

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, email, two_factor_enabled, phone, whatsapp_phone")
    .eq("phone", phoneE164)
    .maybeSingle();
  // ملاحظة: البحث بمطابقة normalize_phone داخل SQL أدق من المساواة
  // النصية؛ لكن profiles.phone يُوحَّد عند الكتابة بمحفّز 042، والعيش
  // الحي أثبت أن كل المخزَّن E.164 (+20…). يُعاد البحث المطابِق عند
  // أول عدم تطابق في الاختبار الحي.
  let resolved = profile;
  if (profileError || !resolved) {
    const { data: rows } = await admin.rpc("get_email_by_phone", {
      p_phone: phoneE164,
    });
    if (rows && rows.length > 0) {
      const { data: byEmail } = await admin
        .from("profiles")
        .select("id, email, two_factor_enabled, phone, whatsapp_phone")
        .eq("email", rows[0].email)
        .maybeSingle();
      resolved = byEmail ?? null;
    }
  }

  // هاتف بلا حساب: الرد العام نفسه — بلا حجز، بلا كود، بلا كشف.
  if (!resolved) {
    return json({ ok: true, message: GENERIC_NO_ACCOUNT_MESSAGE });
  }

  const userId: string = resolved.id;
  const sendTo = normalizePhoneE164(resolved.whatsapp_phone) ?? phoneE164;

  // owner_only: المالك وحده (platform_authority + رتبة platform_owner
  // عبر whatsapp_otp_is_owner). غير المالك يأخذ الرد العام نفسه بلا كشف.
  if (mode === "owner_only") {
    const { data: isOwner } = await admin.rpc("whatsapp_otp_is_owner", {
      p_user_id: userId,
    });
    if (isOwner !== true) {
      return json({ ok: true, message: GENERIC_NO_ACCOUNT_MESSAGE });
    }
  }

  // 4) المرسَل قبل حجز أي خانة: مخزَّن + حيّ، وكلاهما قراءة فقط.
  // نفس نمط register-whatsapp: جلب صفوف integrations ثم المطابقة في
  // JS (صيغة ->> في فلتر PostgREST غير مضمونة هنا).
  const { data: senderRows } = await admin
    .from("integrations")
    .select("id, encrypted_access_token, metadata")
    .eq("provider", "whatsapp");
  const senderRow = (senderRows ?? []).find(
    (r: { metadata?: { phone_number_id?: string } }) =>
      r.metadata?.phone_number_id === senderPnid,
  );

  if (!senderRow?.encrypted_access_token || !isSenderProvisioned(senderRow.metadata)) {
    return json(
      { error: "sender_not_registered", message: SENDER_NOT_REGISTERED_MESSAGE },
      503,
    );
  }

  let senderToken: string;
  try {
    senderToken = await decryptSecret(senderRow.encrypted_access_token);
  } catch {
    return json(
      { error: "sender_not_registered", message: SENDER_NOT_REGISTERED_MESSAGE },
      503,
    );
  }

  const liveState = await fetchSenderState(senderPnid, senderToken);
  if (!liveState || liveState.status !== "CONNECTED") {
    return json(
      { error: "sender_not_registered", message: SENDER_NOT_REGISTERED_MESSAGE },
      503,
    );
  }

  // 5) القالب: صف whatsapp_templates للمرسِل نفسه — APPROVED +
  // AUTHENTICATION قبل كل إرسال، وإلا otp_not_configured.
  const { data: templateRows } = await admin
    .from("whatsapp_templates")
    .select("name, language, category, status")
    .eq("integration_id", senderRow.id)
    .eq("name", templateName)
    .eq("language", templateLanguage)
    .limit(1);
  const templateRow = (templateRows ?? [])[0];
  if (
    !templateRow ||
    !isUsableOtpTemplate(
      { ...templateRow, waba_account_id: senderWaba },
      senderWaba,
    )
  ) {
    return json(
      { error: "otp_not_configured", message: OTP_NOT_CONFIGURED_MESSAGE },
      503,
    );
  }

  // 6) حجز خانة ذرّي: 3 طلبات، انتظار 2 ثم 5 دقائق، قفل 7 أيام.
  const { data: slot, error: slotError } = await admin.rpc(
    "whatsapp_otp_request_slot",
    { p_user_id: userId, p_phone_e164: phoneE164 },
  );
  if (slotError || !slot || slot.length === 0) {
    console.error("[otp-request] slot RPC failed:", slotError);
    return json({ error: "unexpected_error" }, 500);
  }
  const s = slot[0] as {
    allowed: boolean;
    reason: string;
    request_number: number;
    next_allowed_at: string | null;
    locked_until: string | null;
  };
  if (!s.allowed) {
    if (s.reason === "locked") {
      return json(
        {
          error: "locked",
          message: lockoutMessage(s.locked_until ?? ""),
          locked_until: s.locked_until,
        },
        429,
      );
    }
    const waitSeconds = s.next_allowed_at
      ? Math.max(
          0,
          Math.ceil(
            (new Date(s.next_allowed_at).getTime() - Date.now()) / 1000,
          ),
        )
      : 0;
    return json(
      {
        error: "cooldown",
        message: cooldownMessage(waitSeconds),
        next_allowed_at: s.next_allowed_at,
        wait_seconds: waitSeconds,
      },
      429,
    );
  }

  // 7) توليد الكود + هاش + صف pending (10 دقائق) + إرسال القالب.
  const code = generateOtpCode();
  const codeHash = await sha256Hex(code);
  const expiresAt = new Date(
    Date.now() + OTP_CODE_TTL_MINUTES * 60 * 1000,
  ).toISOString();

  const { data: codeRow, error: codeError } = await admin
    .from("whatsapp_otp_codes")
    .insert({
      user_id: userId,
      phone_e164: phoneE164,
      code_hash: codeHash,
      status: "pending",
      expires_at: expiresAt,
    })
    .select("id")
    .single();
  if (codeError || !codeRow) {
    console.error("[otp-request] code insert failed:", codeError);
    return json({ error: "unexpected_error" }, 500);
  }

  const graphRes = await fetchWithTimeout(
    `https://graph.facebook.com/${GRAPH_VERSION}/${senderPnid}/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${senderToken}`,
      },
      body: JSON.stringify(
        buildTemplatePayload(sendTo, templateName, code, templateLanguage),
      ),
    },
    10000,
  );
  const graphData = await graphRes.json().catch(() => ({}));
  if (!graphRes.ok || graphData?.error) {
    // فشل الإرسال: يُبطَل الكود فورًا؛ الخانة المحجوزة تبقى مستهلَكة
    // (موثَّق في التقرير — طلبٌ حُجِز ثم فشل إرساله لا يُسترد).
    await admin
      .from("whatsapp_otp_codes")
      .update({ status: "invalidated" })
      .eq("id", codeRow.id);
    return json(
      {
        error: "send_failed",
        message: "تعذّر إرسال الكود على واتساب، حاول مرة أخرى.",
        meta_error: graphData?.error
          ? {
              code: graphData.error.code,
              message: graphData.error.message,
              error_subcode: graphData.error.error_subcode,
            }
          : undefined,
      },
      502,
    );
  }

  return json({
    ok: true,
    message: "هيوصلك الكود على واتساب خلال لحظات.",
    request_number: s.request_number,
    expires_in_seconds: OTP_CODE_TTL_MINUTES * 60,
    next_allowed_at: s.next_allowed_at,
    locked_until: s.locked_until,
  });
});
