// mailbox-login — دخول موظف إلى صندوق بريده (دالة عامة: البريد وكلمة
// المرور هما الاعتماد — بلا رأس Authorization).
//
// POST { email, password }:
//   نجاح ← { success:true, session_token, email, display_name } (جلسة 7 أيام).
//   بريد مجهول أو كلمة خاطئة ← 401 { error:'invalid_credentials' } (الرد
//     نفسه — لا تسريب لوجود البريد).
//   قفل بعد 5 فشل في 15 دقيقة ← 429 { error:'too_many_attempts' }.
//   مع TOTP مفعّل ← { success:true, totp_required:true, challenge_token }
//     (تحدٍّ 5 دقائق)؛ ثم POST { challenge_token, totp_code }:
//     رمز صحيح ← جلسة؛ خاطئ أو تحدٍّ منتهٍ ← 401 invalid_totp.
//     صناديق بلا TOTP تسلك المسار القديم كما هي.
//
// عنوان IP لا يُخزَّن ولا يُسجَّل خامًا: أول مدخل في x-forwarded-for (أو
// 'unknown') يُهشّ SHA-256 قبل تمريره إلى RPCs.
//
// المنطق في handler.js (مُختبَر بلا Deno). هنا: CORS وربط القاعدة بمفتاح
// الخدمة (الدالة مغلقة على service_role).
//
// النشر (ليس جزءًا من هذا الفرع — يحتاج موافقة منفصلة):
//   supabase functions deploy mailbox-login --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
// أي verify_jwt=false: دالة عامة بلا JWT أصلًا.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { randomToken, sha256Hex } from "../_shared/mailbox-crypto.js";
import { handleMailboxLogin, clientIpFromHeader } from "./handler.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, accept",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
  const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let payload: Record<string, unknown> | null = null;
  try { payload = await req.json(); } catch { /* جسم غير JSON */ }

  try {
    const result = await handleMailboxLogin(payload || {}, {
      db,
      crypto: { randomToken, sha256Hex },
      clientIp: clientIpFromHeader(req.headers.get("x-forwarded-for")),
      log: (event: Record<string, unknown>) =>
        console.error(JSON.stringify({ fn: "mailbox-login", ...event })),
    });
    return json(result.status, result.body);
  } catch (error) {
    console.error(JSON.stringify({ fn: "mailbox-login", event: "unhandled", name: (error as Error)?.name || "Error" }));
    return json(500, { error: "تعذّر تسجيل الدخول" });
  }
});
