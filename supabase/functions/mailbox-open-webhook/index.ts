// mailbox-open-webhook — إيصالات قراءة البريد الصادر (Resend email.opened).
//
// Resend يرسل email.opened عند فتح المستلم للرسالة (تتبّع الفتح مفعَّل
// على مستوى النطاق mad3oom.com في لوحة Resend — خطوة تطبيق منفصلة).
// هنا: التحقق من توقيع Svix (منسوخ من inbound-email-webhook)، ثم
// البحث عن الصادر في mailbox_emails بـ provider_message_id، ثم
// upsert في employee_mailbox_read_receipts (أول فتح فقط —
// ON CONFLICT DO NOTHING).
//
// التفويض: توقيع Svix لا JWT؛ الدالة تُنشَر بـ --no-verify-jwt.
// السر: RESEND_MAILBOX_OPEN_WEBHOOK_SECRET (سر توقيع جديد يُسجَّل
// مع الـwebhook في لوحة Resend — خطوة تطبيق منفصلة).
// إعداد track_opens لكل موظف في employee_mailbox_settings يتحكم في
// العرض فقط — التتبع نفسه على مستوى النطاق.
//
// POST {type: 'email.opened', data: {email_id, ...}}:
//   → {ok:true, recorded:true} عند أول فتح؛ {ok:true, recorded:false}
//     عند تكرار الفتح أو رسالة ليست صادر موظف (200 في كل الحالات
//     حتى لا يعيد Resend المحاولة).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, accept, svix-id, svix-timestamp, svix-signature",
};

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

// التحقق من توقيع Svix الذي يضيفه Resend على كل Webhook
// (منسوخ من supabase/functions/inbound-email-webhook/index.ts).
async function verifySvixSignature(
  payload: string,
  svixId: string,
  svixTimestamp: string,
  svixSignature: string,
  secret: string,
): Promise<boolean> {
  try {
    const secretBytes = base64Decode(secret.startsWith("whsec_") ? secret.slice(6) : secret);
    const signedContent = `${svixId}.${svixTimestamp}.${payload}`;

    const key = await crypto.subtle.importKey(
      "raw",
      secretBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );

    const signatureBuffer = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(signedContent),
    );

    const expectedSignature = base64Encode(new Uint8Array(signatureBuffer));

    // svix-signature ممكن يحتوي على أكتر من توقيع مفصول بمسافة، كل واحد بصيغة "v1,<base64>"
    const signatures = svixSignature.split(" ").map((s) => s.split(",")[1]).filter(Boolean);

    return signatures.includes(expectedSignature);
  } catch (err) {
    console.error("Signature verification error:", err);
    return false;
  }
}

function base64Decode(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function base64Encode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const webhookSecret = Deno.env.get("RESEND_MAILBOX_OPEN_WEBHOOK_SECRET") || "";
  if (!webhookSecret) {
    console.error("mailbox-open-webhook: RESEND_MAILBOX_OPEN_WEBHOOK_SECRET missing");
    return new Response(JSON.stringify({ error: "webhook_not_configured" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const svixId = req.headers.get("svix-id") || "";
  const svixTimestamp = req.headers.get("svix-timestamp") || "";
  const svixSignature = req.headers.get("svix-signature") || "";
  if (!svixId || !svixTimestamp || !svixSignature) {
    return new Response(JSON.stringify({ error: "Missing svix headers" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const rawBody = await req.text();
  const valid = await verifySvixSignature(rawBody, svixId, svixTimestamp, svixSignature, webhookSecret);
  if (!valid) {
    return new Response(JSON.stringify({ error: "Invalid signature" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let event: { type?: string; data?: { email_id?: string } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // أحداث أخرى على نفس الـwebhook تُتجاهَل بهدوء (200 حتى لا يعيد Resend).
  if (event?.type !== "email.opened" || !event?.data?.email_id) {
    return new Response(JSON.stringify({ ok: true, recorded: false }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const providerId = event.data.email_id;
  const { data: row } = await supabaseAdmin
    .from("mailbox_emails")
    .select("id,from_email")
    .eq("provider_message_id", providerId)
    .eq("direction", "outbound")
    .maybeSingle();
  if (!row) {
    return new Response(JSON.stringify({ ok: true, recorded: false }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { data: mailbox } = await supabaseAdmin
    .from("employee_mailboxes")
    .select("id")
    .eq("email", String(row.from_email).toLowerCase())
    .maybeSingle();
  if (!mailbox) {
    return new Response(JSON.stringify({ ok: true, recorded: false }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // أول فتح فقط: تكرار الفتح لا يحدّث opened_at.
  const { error } = await supabaseAdmin
    .from("employee_mailbox_read_receipts")
    .upsert(
      { mailbox_id: mailbox.id, message_id: row.id, provider_message_id: providerId,
        opened_at: new Date().toISOString() },
      { onConflict: "mailbox_id,message_id", ignoreDuplicates: true },
    );
  if (error) {
    console.error("mailbox-open-webhook: receipt upsert failed:", error.message);
    return new Response(JSON.stringify({ error: "receipt_failed" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ ok: true, recorded: true }), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
