// mailbox-api — واجهة صندوق الموظف (لوحة، قائمة، قراءة، إرسال، تغيير
// كلمة المرور، خروج، تنزيل مرفق).
//
// كل طلب: رأس Authorization: Bearer <session_token> (رمز الجلسة من
// mailbox-login / mailbox-invite-accept) — يُهشّ SHA-256 ثم
// employee_mailbox_validate_session؛ غير صالح ← 401 invalid_session.
// بعدها كل إجراء مقيَّد بخادم الطرف ببريد الجلسة وحده: لا بريد يؤخذ من
// جسم العميل أبدًا.
//
// POST { action, ... }:
//   dashboard {} — unread/inbox_total/sent_total + آخر 5 رسائل.
//   list {direction} — 30 رسالة بلا أجسام (has_attachments بدلها).
//   read {id} — الصف الكامل؛ الوارد غير المقروء يُعلَّم مقروءًا بشرط
//     الملكية في WHERE.
//   send {to, subject, text, html?} — عبر Resend (sendEmail في
//     ../_shared/email.js) بمفتاح عدم تكرار؛ يُسجَّل في mailbox_emails.
//   change_password {current_password, new_password}
//   logout {} — إلغاء الجلسة.
//   download_attachment {provider_message_id, attachment_id} — رابط Resend
//     (نفس نقطة نهاية get-attachment-url).
//
// المنطق في handler.js (مُختبَر بلا Deno). هنا: CORS وربط القاعدة بمفتاح
// الخدمة (دوال employee_mailbox_* مغلقة على service_role) والإرسال.
//
// الأسرار: RESEND_API_KEY (../_shared/email.js) وSUPABASE_URL /
// SUPABASE_SERVICE_ROLE_KEY من بيئة المنصة.
//
// النشر (ليس جزءًا من هذا الفرع — يحتاج موافقة منفصلة):
//   supabase functions deploy mailbox-api --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
// أي verify_jwt=false: التفويض جلسة موظف لا JWT من Supabase Auth.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { emailConfig, sendEmail } from "../_shared/email.js";
import { randomToken, randomUuid, sha256Hex } from "../_shared/mailbox-crypto.js";
import { handleMailboxApi, authenticateMailboxSession } from "./handler.js";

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

  const auth = await authenticateMailboxSession(req.headers.get("Authorization"), {
    db,
    crypto: { sha256Hex },
  });
  if (!auth.ok) return json(auth.status, { error: auth.error });

  let payload: Record<string, unknown> | null = null;
  try { payload = await req.json(); } catch { /* جسم غير JSON */ }

  const mail = emailConfig((k: string) => Deno.env.get(k));

  try {
    const result = await handleMailboxApi(payload || {}, auth.session, {
      db,
      crypto: { randomToken, randomUuid, sha256Hex },
      send: (message: Parameters<typeof sendEmail>[0]) => sendEmail(message, { config: mail }),
      resendApiKey: Deno.env.get("RESEND_API_KEY") || "",
      log: (event: Record<string, unknown>) =>
        console.error(JSON.stringify({ fn: "mailbox-api", ...event })),
    });
    return json(result.status, result.body);
  } catch (error) {
    console.error(JSON.stringify({ fn: "mailbox-api", event: "unhandled", name: (error as Error)?.name || "Error" }));
    return json(500, { error: "تعذّر تنفيذ الطلب" });
  }
});
