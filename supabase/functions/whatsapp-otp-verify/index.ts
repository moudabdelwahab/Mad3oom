// ============================================================
// whatsapp-otp-verify — التحقق من كود دخول واتساب وإنشاء الجلسة
// ------------------------------------------------------------
// POST { phone, code } — بلا جلسة (الدخول لم يتم بعد).
//
//   1. تطبيع الهاتف + حلّ الحساب (service_role).
//      هاتف بلا حساب → رد عام لا يكشف الوجود (نفس رسالة الخطأ
//      العامة للكود الخاطئ — لا تمييز).
//   2. التحقق الذرّي عبر whatsapp_otp_verify_code: مقارنة الهاش
//      فقط، 5 محاولات خاطئة تُبطِل الكود، الكود استخدام واحد،
//      النجاح لا يمسّ دورة الطلبات (لا رفع للقفل عند نجاح الدخول).
//   3. عند النجاح: auth.admin.generateLink({ type: 'magiclink' })
//      للبريد المرتبط، ويُرجَع token_hash فقط — والمتصفح يبدّله
//      بجلسة عبر supabase.auth.verifyOtp({ token_hash, type:
//      'magiclink' })، نفس نمط دخول Pi في login.html تمامًا.
//      لا جلسة تُنشَأ في هذه الدالة ولا يُعاد توكن جلسة جاهز.
//      تنبيه تسمية: GoTrue يرد التوكن في
//      link.properties.hashed_token — أما token_hash فهو اسم
//      بارامتر verifyOtp لدى العميل، لا حقل في رد generateLink
//      (نمط pi-auth/aqar-auth القائم). قراءة token_hash هنا كانت
//      تعيد undefined دائمًا فيرد النجاح 500 بعد استهلاك الكود.
//      يُخزَّن التوكن فورًا على صف الكود (magiclink_token_hash)
//      قبل إرجاع الرد؛ فشل التخزين وحده لا يُفشل الرد الحالي.
//   4. يُرجَع requires_2fa من profiles.two_factor_enabled، فيطبّق
//      المتصفح بعده فحص 2FA القائم نفسه (الجهاز الموثوق / خطوة
//      الرمز) قبل finalizeLogin — الكود بديل لكلمة المرور كعامل
//      أول، لا بديل عن 2FA.
//   5. إعادة الرد الضائع (حادثة 2026-12-08): عند no_code تُعاد
//      قراءة الإعدادات أولًا، ثم تُستدعى
//      whatsapp_otp_replay_verified_token؛ فإن وُجد صف موثَّق
//      لنفس الكود خلال 120 ثانية أُعيد التوكن المخزّن نفسه
//      (replayed: true) بلا generateLink جديد وبلا أي تعديل
//      (لا عدّاد، لا دورة طلبات، لا تمديد صلاحية).
//
// لا كود نصًا صريحًا في أي لوج أو رد — الهاش وحده.
// ============================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  OTP_REPLAY_WINDOW_SECONDS,
  normalizePhoneE164,
  resolveOtpMode,
  sha256Hex,
} from "./core/policy.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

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

/** رسالة عامة واحدة لكل فشل تحقق — لا تمييز بين غير موجود/خاطئ/منتهٍ. */
const GENERIC_INVALID_MESSAGE = "الكود غير صحيح أو منتهي الصلاحية، حاول مرة أخرى.";

/**
 * هل يسمح وضع OTP الحالي لهذا المستخدم؟ يُفحَص قبل التحقق، ويُعاد
 * فحصه قبل أي إعادة توكن — دفاعًا عن تغيّر الإعداد بين الطلب
 * والتحقق (أُلغيت الميزة بعد إرسال الكود). بلا كشف: false تعني
 * الرد العام نفسه.
 */
async function isOtpAllowed(
  admin: ReturnType<typeof createClient>,
  userId: string,
): Promise<boolean> {
  const { data: settingsRow } = await admin
    .from("advanced_settings")
    .select("value")
    .eq("key", "whatsapp_otp_login")
    .maybeSingle();
  const { mode } = resolveOtpMode(settingsRow?.value ?? {});
  if (mode === "disabled") return false;
  if (mode === "owner_only") {
    const { data: isOwner } = await admin.rpc("whatsapp_otp_is_owner", {
      p_user_id: userId,
    });
    if (isOwner !== true) return false;
  }
  return true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: { phone?: unknown; code?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const phoneRaw = typeof body.phone === "string" ? body.phone : "";
  const codeRaw = typeof body.code === "string" ? body.code.trim() : "";
  const phoneE164 = normalizePhoneE164(phoneRaw);
  if (!phoneE164 || !/^\d{6}$/.test(codeRaw)) {
    return json({ error: "invalid_code", message: GENERIC_INVALID_MESSAGE }, 400);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  const { data: profile } = await admin
    .from("profiles")
    .select("id, email, two_factor_enabled, phone")
    .eq("phone", phoneE164)
    .maybeSingle();
  let resolved = profile;
  if (!resolved) {
    const { data: rows } = await admin.rpc("get_email_by_phone", {
      p_phone: phoneE164,
    });
    if (rows && rows.length > 0) {
      const { data: byEmail } = await admin
        .from("profiles")
        .select("id, email, two_factor_enabled, phone")
        .eq("email", rows[0].email)
        .maybeSingle();
      resolved = byEmail ?? null;
    }
  }

  // بلا حساب: نفس الرد العام — لا كشف، ولا استدعاء لدالة التحقق.
  if (!resolved?.email) {
    return json({ error: "invalid_code", message: GENERIC_INVALID_MESSAGE }, 400);
  }

  // إعادة فحص الإعدادات قبل التحقق — دفاعًا عن تغيّر الإعداد بين الطلب
  // والتحقق (أُلغيت الميزة بعد إرسال الكود). الرد العام نفسه بلا كشف.
  if (!(await isOtpAllowed(admin, resolved.id))) {
    return json({ error: "invalid_code", message: GENERIC_INVALID_MESSAGE }, 400);
  }

  const codeHash = await sha256Hex(codeRaw);
  const { data: result, error: verifyError } = await admin.rpc(
    "whatsapp_otp_verify_code",
    { p_user_id: resolved.id, p_phone_e164: phoneE164, p_code_hash: codeHash },
  );
  if (verifyError || !result || result.length === 0) {
    console.error("[otp-verify] verify RPC failed:", verifyError);
    return json({ error: "unexpected_error" }, 500);
  }
  const v = result[0] as {
    verified: boolean;
    reason: string;
    attempts_remaining: number;
    code_id: string | null;
  };
  if (!v.verified) {
    if (v.reason === "too_many_attempts") {
      return json(
        {
          error: "too_many_attempts",
          message: "محاولات كثيرة خاطئة — تم إبطال هذا الكود. اطلب كودًا جديدًا.",
        },
        429,
      );
    }
    // إعادة الرد الضائع: لا صف pending لهذا الكود — قد يكون هو نفسه
    // الكود الذي وُثِّق قبل لحظات وضاع رده. تُعاد قراءة الإعدادات
    // أولًا، ثم يُبحث عن توكن مخزّن لنفس الهاش خلال النافذة.
    // كود خاطئ لا يطابق أي هاش موثَّق فيسقط نحو الرد العام بلا أي
    // أثر جانبي (RPC الإعادة قراءة فقط).
    if (v.reason === "no_code") {
      if (await isOtpAllowed(admin, resolved.id)) {
        const { data: replay, error: replayError } = await admin.rpc(
          "whatsapp_otp_replay_verified_token",
          {
            p_user_id: resolved.id,
            p_phone_e164: phoneE164,
            p_code_hash: codeHash,
            p_replay_window_seconds: OTP_REPLAY_WINDOW_SECONDS,
          },
        );
        if (!replayError && replay && replay.length > 0 && replay[0]?.token_hash) {
          return json({
            ok: true,
            token_hash: replay[0].token_hash,
            requires_2fa: resolved.two_factor_enabled === true,
            replayed: true,
          });
        }
        if (replayError) {
          console.error("[otp-verify] replay RPC failed:", replayError);
        }
      }
    }
    return json(
      {
        error: "invalid_code",
        message: GENERIC_INVALID_MESSAGE,
        attempts_remaining: v.attempts_remaining,
      },
      400,
    );
  }

  // نجاح: رابط سحري لمرة واحدة يُبدَّل بجلسة في المتصفح (نمط Pi).
  // ملاحظة: generateLink لا يرسل بريدًا — نأخذ التوكن فقط.
  // GoTrue يرده في properties.hashed_token (لا token_hash — ذاك اسم
  // بارامتر verifyOtp لدى العميل). يُخزَّن على صف الكود قبل الرد
  // لإعادة الرد نفسه عند ضياعه؛ فشل التخزين لا يُفشل هذا الرد.
  const { data: link, error: linkError } =
    await admin.auth.admin.generateLink({
      type: "magiclink",
      email: resolved.email,
    });
  const tokenHash = link?.properties?.hashed_token;
  if (linkError || !tokenHash) {
    console.error("[otp-verify] generateLink failed:", linkError);
    return json({ error: "unexpected_error" }, 500);
  }
  if (v.code_id) {
    const { error: storeError } = await admin
      .from("whatsapp_otp_codes")
      .update({ magiclink_token_hash: tokenHash })
      .eq("id", v.code_id);
    if (storeError) {
      // بلا التوكن في اللوج: التخزين أمانٌ لإعادة الرد فقط،
      // والرد الحالي ينجح به.
      console.error("[otp-verify] store token_hash failed:", storeError.message);
    }
  }

  return json({
    ok: true,
    token_hash: tokenHash,
    requires_2fa: resolved.two_factor_enabled === true,
  });
});
