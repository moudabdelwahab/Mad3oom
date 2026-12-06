// mailbox-admin — إدارة صناديق بريد الموظفين (أدمن المنصة فقط).
//
// POST { action, ... } برأس Authorization (JWT موظف منصة — is_platform_staff
// عبر callerHas، مثل send-ticket-email):
//   create {email, display_name} — صندوق + دعوة أولية 48 ساعة.
//   list {} — الصناديق مع حالة الدعوة الصالحة.
//   invite_regenerate {mailbox_id} — إبطال الدعوات المفتوحة + دعوة جديدة
//     (initial إن كان الصندوق invited، وإلا reset).
//   invite_revoke {invite_id} — إبطال دعوة مفتوحة.
//   disable {mailbox_id} — تعطيل + حذف كل الجلسات.
//   enable {mailbox_id} — إعادة تفعيل (active إن وُجدت بيانات دخول، وإلا invited).
//
// المنطق في handler.js (مُختبَر بلا Deno). هنا: CORS والتفويض وربط القاعدة.
// الأسرار: SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY من
// بيئة المنصة، وPUBLIC_SITE_ORIGIN (افتراضيًا https://mad3oom.com) لأصل
// رابط الدعوة.
//
// النشر (ليس جزءًا من هذا الفرع — يحتاج موافقة منفصلة):
//   supabase functions deploy mailbox-admin --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
// أي verify_jwt=false: الدالة تتحقق من JWT بنفسها (callerHas)؛ التحقق
// المدمج يرفض رموزًا صالحة في هذا المشروع.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { randomToken, sha256Hex } from "../_shared/mailbox-crypto.js";
import { handleMailboxAdmin, authorizeMailboxAdmin } from "./handler.js";
import { callerHas } from "../_shared/caller-authority.js";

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
  const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

  const authHeader = req.headers.get("Authorization");
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader || "" } },
  });
  const auth = await authorizeMailboxAdmin(authHeader, {
    callerHas: (predicate: "is_platform_staff", header: string | null) =>
      callerHas(predicate, header, { supabaseUrl: SUPABASE_URL, anonKey: ANON_KEY }),
    getAdminId: async () => {
      const { data } = await userClient.auth.getUser();
      return data?.user?.id ?? null;
    },
  });
  if (!auth.ok) return json(auth.status, { error: auth.error });

  let payload: Record<string, unknown> | null = null;
  try { payload = await req.json(); } catch { /* جسم غير JSON */ }

  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const result = await handleMailboxAdmin(payload || {}, {
      db,
      crypto: { randomToken, sha256Hex },
      adminId: auth.adminId,
      siteOrigin: Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "https://mad3oom.com",
      log: (event: Record<string, unknown>) =>
        console.error(JSON.stringify({ fn: "mailbox-admin", ...event })),
    });
    return json(result.status, result.body);
  } catch (error) {
    console.error(JSON.stringify({ fn: "mailbox-admin", event: "unhandled", name: (error as Error)?.name || "Error" }));
    return json(500, { error: "تعذّرت إدارة صندوق البريد" });
  }
});
