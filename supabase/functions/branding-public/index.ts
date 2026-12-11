import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// branding-public — الحمولة العامة لهوية الشركة (DESIGN §5.1)
// GET ?slug=<subdomain> → إسقاط الإصدار المنشور فقط، أو 204 (الافتراضي).
// لا مسودة ولا user_id ولا محتوى داخلي أبدًا: الإخراج قائمة بيضاء صريحة
// تُبنى هنا حقلًا حقلًا، فلا يمر أي حقل إضافي ترجعه الـRPC مستقبلًا.

// تسميات منصة محجوزة — ليست شركات أبدًا، ترجع 204 فورًا دون استدعاء RPC.
const RESERVED_SLUGS = new Set([
  "www", "acc", "aqar", "emp", "muajjer", "social", "stage", "wa", "sie",
]);

// تسمية DNS واحدة: حروف صغيرة وأرقام وشرطات داخلية، 1–63 حرفًا.
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// كاش قصير: مفتاح قتل المنصة يجب أن يصل بسرعة، وETag يجعل إعادة
// التحقق رخيصة بعد انتهاء المدة.
const CACHE_200 = "public, max-age=60";
const CACHE_204 = "public, max-age=30";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, if-none-match",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    // حتى يستطيع متصفح نطاق الشركة قراءة ETag من الاستجابة عبر الأصول.
    "Access-Control-Expose-Headers": "ETag",
  };
}

function jsonError(code: string, message: string, status: number) {
  return new Response(JSON.stringify({ error: message, code }), {
    status,
    headers: { ...corsHeaders(), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function noBranding() {
  // لا هوية منشورة / مفتاح قتل مفعّل / slug غير صالح — كلها نفس الرد
  // الصامت حتى لا تسرّب الدالة أي معلومة عن وجود الشركة أو حالتها.
  return new Response(null, {
    status: 204,
    headers: { ...corsHeaders(), "Cache-Control": CACHE_204 },
  });
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function pick(source: unknown, keys: string[]): Record<string, string | null> {
  const obj = (source && typeof source === "object" && !Array.isArray(source))
    ? source as Record<string, unknown>
    : {};
  const out: Record<string, string | null> = {};
  for (const key of keys) out[key] = str(obj[key]);
  return out;
}

// إسقاط العقد حرفيًا — أي حقل خارج هذه القائمة يُحذف مهما رجع من الـRPC.
function projectBranding(slug: string, raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  return {
    slug: str(row.slug) ?? slug,
    company_name: str(row.company_name),
    version_id: str(row.version_id),
    content_hash: str(row.content_hash),
    identity: pick(row.identity, ["display_name", "logo_asset_id", "favicon_asset_id"]),
    tokens: pick(row.tokens, ["primary", "accent"]),
    login: pick(row.login, ["welcome_title", "welcome_text"]),
    logo_url: str(row.logo_url),
    favicon_url: str(row.favicon_url),
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders() });
  }
  if (req.method !== "GET") {
    return jsonError("method_not_allowed", "طريقة الطلب غير مدعومة", 405);
  }

  const slug = (new URL(req.url).searchParams.get("slug") ?? "").trim().toLowerCase();
  if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
    return noBranding();
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("branding-public: missing SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY");
    return jsonError("branding_unavailable", "الهوية غير متاحة مؤقتًا", 500);
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  const { data, error } = await supabase.rpc("customization_public_branding", {
    p_slug: slug,
  });

  if (error) {
    // التفاصيل للسجل فقط — العميل يرى رسالة عربية عامة ورمزًا ثابتًا.
    console.error("branding-public: rpc failed", error.code ?? "", error.message ?? "");
    return jsonError("branding_unavailable", "الهوية غير متاحة مؤقتًا", 500);
  }

  // الـRPC ترجع jsonb (كائن أو null)؛ نتحمل شكل صف واحد داخل مصفوفة أيضًا.
  const raw = Array.isArray(data) ? (data[0] ?? null) : data;
  const branding = projectBranding(slug, raw);
  if (!branding) return noBranding();

  const headers: Record<string, string> = {
    ...corsHeaders(),
    "Content-Type": "application/json",
    "Cache-Control": CACHE_200,
  };

  if (branding.content_hash) {
    const etag = `"${branding.content_hash}"`;
    headers["ETag"] = etag;
    const ifNoneMatch = req.headers.get("if-none-match") ?? "";
    const candidates = ifNoneMatch.split(",").map((v) => v.trim().replace(/^W\//, ""));
    if (candidates.includes("*") || candidates.includes(etag)) {
      return new Response(null, {
        status: 304,
        headers: { ...corsHeaders(), "ETag": etag, "Cache-Control": CACHE_200 },
      });
    }
  }

  return new Response(JSON.stringify(branding), { status: 200, headers });
});
