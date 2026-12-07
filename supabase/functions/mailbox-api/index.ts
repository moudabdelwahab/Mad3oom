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
//   dashboard {} — عدّادات كل مجلد وتصنيف (من employee_mailbox_counts:
//     السبام والأرشيف مستثنيان من الوارد) + آخر 5 رسائل.
//   dashboard {} — عدّادات كل مجلد وتصنيف + إحصاءات اليوم (القاهرة)
//     + متوسط الرد + المتابعة المحسوبة.
//   list {folder, category_id?, query?, unread_only?, starred_only?,
//     has_attachment?, sender?, date_from?, date_to?, sort?,
//     new_replies_only?, needs_reply_only?, limit?, offset?} — صف واحد لكل محادثة
//     (thread: موضوع مطبَّع + طرف آخر) من employee_mailbox_list_emails
//     (بحث خادم الطرف في الموضوع والمرسل والمستلم وtext_body؛
//     html_body لا يُبحَث). direction القديم (inbound/outbound)
//     يُترجَم لمجلد inbox/sent للتوافق.
//   thread {message_id} — المحادثة كاملة زمنيًا + تعليم واردها
//     كمقروء (تختفي علامة «رد جديد»).
//   read {id} — الصف الكامل + label {is_spam,is_starred,is_low_priority,
//     is_archived, category_id}؛ الوارد غير المقروء يُعلَّم مقروءًا
//     بشرط الملكية في WHERE.
//   list_categories {} / create_category {name, color} /
//     rename_category {category_id, name} / delete_category {category_id}
//   list_rules {} / create_rule {match_type, match_value, category_id} /
//     delete_rule {rule_id} — القواعد تُطبَّق عند الوصول بمشغّل القاعدة،
//     لا هنا؛ والإنشاء يعبّئ الوارد المطابق بلا تصنيف بعد.
//   set_label {id, is_spam?, is_starred?, is_low_priority?, is_archived?,
//     snoozed_until?, clear_snooze?, needs_reply?, is_trashed?,
//     internal_note?, clear_note?, is_pinned?, category_id?, clear_category?}
//     / bulk_label {message_ids[], bulk_action, category_id?, snoozed_until?}
//     — bulk_action: mark_read/spam/unspam/star/unstar/low_priority/clear_low/
//     move_to_category/archive/unarchive/snooze/unsnooze/mark_needs_reply/
//     clear_needs_reply/trash/restore/delete_forever/pin/unpin.
//   list_templates {} / create_template {title, body} /
//     update_template {template_id, title, body} / delete_template {template_id}
//   get_settings {} / set_settings {signature?, follow_up_days?, theme?,
//     language?, font_size?, notify_new_mail?, notify_browser?, dnd_enabled?,
//     dnd_start?, dnd_end?, confirm_before_send?, track_opens?, ooo_enabled?,
//     ooo_message?, ooo_start?, ooo_end?}
//   schedule_send {to, cc?, bcc?, subject, text, html?, send_at} /
//     list_scheduled {} / cancel_scheduled {scheduled_id} — الإرسال الفعلي
//     للموزّع mailbox-scheduled-dispatch (خطوة تطبيق منفصلة).
//   suggest_recipients {prefix} — من سجل إرسال الصندوق وحده.
//   list_mailbox_addresses {} — الصناديق النشطة (بلا أسرار).
//   convert_to_ticket {id} — مالكها created_by الصندوق.
//   get_follow_ups {} — صادر بلا رد وعمره ≥ follow_up_days.
//   forward {id, to, note?} — المستلم صندوق نشط أو support@mad3oom.com.
//   list_blocklist {} / add_blocklist {sender} / remove_blocklist {blocklist_id}
//   list_vip_senders {} / add_vip_sender {sender} / remove_vip_sender {vip_id}
//   report_phishing {id} — سبام + علم + صف بلاغ.
//   totp_setup {} / totp_confirm {code} / totp_disable {} — إعداد TOTP
//     (السر يُخزَّن مغلقًا؛ الرابط otpauth يُعرَض كرمز QR).
//   list_sessions {} / revoke_session {session_id} / revoke_all_sessions {}
//   list_saved_searches {} / create_saved_search {name, query} /
//     delete_saved_search {saved_search_id}
//   export_mailbox {} — حد 1000 صف.
//   list_drafts {} / save_draft {draft_key, to_email?, subject?, body?} /
//     get_draft {draft_key} / delete_draft {draft_key} — draft_key هو
//     'new' أو 'reply:<message_id>'؛ الحفظ خادم الطرف لا localStorage.
//   send {to, cc?, bcc?, subject, text, html?, attachments?} — عبر Resend
//     (sendEmail في ../_shared/email.js) بمفتاح عدم تكرار؛ التوقيع يُلحَق
//     تلقائيًا عند ضبطه؛ يُسجَّل في mailbox_emails؛ ويمسح «يحتاج رد».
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
