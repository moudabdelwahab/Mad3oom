// session-handoff — كود تفويض قصير العمر أحادي الاستخدام لتسليم جلسة
// login.html إلى https://wa.mad3oom.com بدل access+refresh في URL hash
// (R-2 من إغلاق P0-1). المنطق كله في handler.js (مُختبَر بلا Deno)؛
// هنا: CORS بانعكاس أصول مسموحة فقط، وربط القاعدة بمفتاح الخدمة،
// والتحقق الحي من access_token عبر auth.getUser.
//
// POST { action:'issue', destination, refresh_token, expires_in? }
//   Authorization: Bearer <access_token> ← { success, code, expires_in:60 }
// POST { action:'redeem', code, destination }  (Origin = wa.mad3oom.com)
//   ← { success, access_token, refresh_token, expires_in, token_type }
//   مرة واحدة فقط؛ أي فشل ← 400 { success:false, error:'invalid_code' }.
//
// لا سر جديد: مفتاح تشفير payload يُشتق HKDF من SUPABASE_SERVICE_ROLE_KEY
// القائم داخل handler.js. تدوير مفتاح الخدمة يبطل الأكواد القائمة فقط
// (عمرها 60 ثانية).
//
// النشر (ليس جزءًا من هذا الفرع — يحتاج موافقة وترتيبًا في README.md:
// جدول أولًا، ثم هذه الدالة، ثم مستقبِل wa، ثم تفعيل علم login.html):
//   supabase functions deploy session-handoff --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
// أي verify_jwt=false: الاستبدال بلا JWT (الكود هو الاعتماد)، والإصدار
// يتحقق من JWT المستخدم بنفسه عبر auth.getUser.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { allowedCorsOrigin, clientIpFromHeader, handleSessionHandoff } from "./handler.js";

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = allowedCorsOrigin(origin || "");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, accept",
    "Vary": "Origin",
  };
  if (allowed) headers["Access-Control-Allow-Origin"] = allowed;
  return headers;
}

const json = (status: number, body: unknown, origin: string | null) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
    },
  });

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") return json(405, { success: false, error: "method_not_allowed" }, origin);

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
  const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let payload: Record<string, unknown> | null = null;
  try { payload = await req.json(); } catch { /* جسم غير JSON */ }

  const authHeader = req.headers.get("authorization") || "";
  const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();

  try {
    const result = await handleSessionHandoff(payload || {}, {
      db,
      encryptionSecret: SERVICE_ROLE_KEY,
      origin: origin || "",
      accessToken,
      clientIp: clientIpFromHeader(req.headers.get("x-forwarded-for")),
      verifyAccessToken: async (jwt: string) => {
        const { data, error } = await db.auth.getUser(jwt);
        if (error || !data?.user) return null;
        return { userId: data.user.id };
      },
      // رموز أحداث فقط — لا كود ولا توكنات ولا payload في السجلات.
      log: (event: Record<string, unknown>) =>
        console.error(JSON.stringify({ fn: "session-handoff", ...event })),
    });
    return json(result.status, result.body, origin);
  } catch {
    console.error(JSON.stringify({ fn: "session-handoff", event: "handoff_unhandled" }));
    return json(500, { success: false, error: "handoff_failed" }, origin);
  }
});
