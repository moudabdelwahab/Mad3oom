// mailbox-scheduled-dispatch — موزّع الإرسال المجدول وردود خارج المكتب
// وتطهير السلة (كل دقيقة عبر مهمة مجدولة — ليست جزءًا من هذا الفرع).
//
// التفويض: Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY> — لا JWT
// ولا جلسة موظف؛ الدالة بلا واجهة عامة. verify_jwt=false عند النشر
// (المهمة المجدولة تحمل مفتاح الخدمة).
//
// POST {} (بلا جسم):
//   → { success, dispatched: {sent, failed}, ooo: {sent, skipped}, purged }
//   dispatched: صفوف pending وsend_at مضى (50/تشغيل)، إرسال Resend
//     بمفتاح عدم تكرار ثابت scheduled-<id>، وتسجيل الصادر في
//     mailbox_emails، ثم sent/failed.
//   ooo: تسميات ooo_pending — الرد فقط إن كان OOO مفعّلًا وداخل
//     النافذة، والمرسل ليس الصندوق نفسه، ولم يُرسَل له رد خلال 7 أيام؛
//     والعلم يُمسَح بعد المعالجة في كل الحالات.
//   purged: عدد صفوف التسميات المهملة >30 يومًا (صف التسميات وحده؛
//     صف mailbox_emails المشترك لا يُحذَف أبدًا).
//
// المنطق في handler.js (مُختبَر بلا Deno). هنا: CORS وربط القاعدة
// بمفتاح الخدمة والإرسال.
//
// الجدولة المطلوبة (خطوة تطبيق منفصلة — تحتاج موافقة محمود):
//   كل دقيقة: * * * * * → POST
//     https://srnelrdpqkcntbgudyto.supabase.co/functions/v1/mailbox-scheduled-dispatch
//     برأس Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>
//   (تُنشَأ من لوحة Supabase أو pg_cron — لا جدولة تُخترَع هنا).
//
// الأسرار: RESEND_API_KEY (../_shared/email.js) وSUPABASE_URL /
// SUPABASE_SERVICE_ROLE_KEY من بيئة المنصة.
//
// النشر (ليس جزءًا من هذا الفرع — يحتاج موافقة منفصلة):
//   supabase functions deploy mailbox-scheduled-dispatch --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { emailConfig, sendEmail } from "../_shared/email.js";
import { handleScheduledDispatch } from "./handler.js";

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

  const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const auth = String(req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!SERVICE_ROLE_KEY || auth !== SERVICE_ROLE_KEY) {
    return json(401, { error: "invalid_service_key" });
  }

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const mail = emailConfig((k: string) => Deno.env.get(k));

  try {
    const result = await handleScheduledDispatch({
      db,
      send: (message: Parameters<typeof sendEmail>[0]) => sendEmail(message, { config: mail }),
      log: (event: Record<string, unknown>) =>
        console.error(JSON.stringify({ fn: "mailbox-scheduled-dispatch", ...event })),
    });
    return json(result.status, result.body);
  } catch (error) {
    console.error(JSON.stringify({ fn: "mailbox-scheduled-dispatch", event: "unhandled", name: (error as Error)?.name || "Error" }));
    return json(500, { error: "تعذّر تنفيذ الطلب" });
  }
});
