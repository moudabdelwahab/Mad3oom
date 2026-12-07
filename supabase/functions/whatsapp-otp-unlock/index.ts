// ============================================================
// whatsapp-otp-unlock — رفع قفل طلبات كود واتساب بيد الدعم
// ------------------------------------------------------------
// POST { user_id, phone } — بجلسة موظَّف موثَّقة (verify_jwt).
// لا service_role هنا عمدًا: دالة SQL تتحقق من أن المنادي من فريق
// المنصة عبر is_platform_staff() — وتلك تقرأ auth.uid() من الـ JWT.
// أي منادٍ بلا جلسة موظَّف يُرفَض بـ 42501 من SQL نفسها.
//
// الأثر: تصفير عدّاد الدورة + إلغاء locked_until + تدقيق في
// privileged_audit (action = whatsapp_otp_lockout_lifted).
// لا رفع تلقائي في أي مكان آخر — لا عند مرور 7 أيام إلا بانتهاء
// المدة نفسها (الدورة تُعاد من الصفر)، ولا عند نجاح الدخول.
// ============================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { normalizePhoneE164 } from "./core/policy.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return json({ error: "unauthorized" }, 401);
  }

  let body: { user_id?: unknown; phone?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const userId = typeof body.user_id === "string" ? body.user_id : "";
  const phoneE164 = normalizePhoneE164(
    typeof body.phone === "string" ? body.phone : "",
  );
  if (!userId || !phoneE164) {
    return json({ error: "invalid_input" }, 400);
  }

  // عميل بجلسة المنادي نفسها (لا service_role) حتى يرى SQL الـ auth.uid().
  const client = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data, error } = await client.rpc("whatsapp_otp_support_unlock", {
    p_user_id: userId,
    p_phone_e164: phoneE164,
  });
  if (error) {
    const status = error.code === "42501" ? 403 : 500;
    return json({ error: "unlock_failed", message: error.message }, status);
  }
  if (data === false) {
    return json({ error: "no_lockout", message: "لا يوجد قفل نشط لهذا الحساب." }, 404);
  }
  return json({ ok: true, message: "تم رفع القفل — يمكن للمستخدم طلب كود جديد." });
});
