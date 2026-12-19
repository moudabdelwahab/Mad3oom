# session-handoff (R-2 — إغلاق P0-1)

استبدال تسليم `access_token` + `refresh_token` في URL hash من `login.html`
إلى `https://wa.mad3oom.com` بكود تفويض قصير العمر (60 ثانية) أحادي
الاستخدام يُستبدل عبر endpoint خادمي HTTPS. الرابط يحمل الكود فقط؛
التوكنات تسافر في أجسام POST، وتُخزَّن مشفّرة AES-GCM حتى الاستبدال ثم
تُمسح. لا توكنات في URLs/سجل المتصفح/logs.

**الحالة: مصدر محلي فقط — لا شيء منشور.** عميل `login.html` خلف علم
`SESSION_HANDOFF_CODE_ENABLED = false`؛ ما دام معطّلًا يبقى التسليم
الحالي بالـhash كما هو (ليس حلًا نهائيًا مدّعى، بل مرحلة انتقال حتى
اكتمال ترتيب النشر أدناه وموافقة المالك على كل خطوة حية).

## لماذا جدول جديد؟ (العائق الدقيق)

الاستهلاك الأحادي الذرّي يحتاج مخزنًا خادميًا بقيد/تحديث مشروط:

- `oauth_authorization_codes` قائم لكنه لأكواد MCP OAuth (client_id/scope/
  PKCE ويصدر api_tokens) — إعادة استعماله لحمل جلسة Supabase تخلط دلالتين
  وتعرّض الجلسة لمسارات OAuth؛ مرفوض.
- `oauth_rate_limit_hits` بلا قيد فريد على (endpoint, identifier) —
  فحص-ثم-إدراج فيه سباق استبدال متزامن؛ يصلح لحد المعدل فقط (وهو
  مستعمل لذلك هنا) لا للاستهلاك الأحادي.
- كود عديم الحالة (payload مشفّر داخل الكود نفسه) يترك نص refresh token
  المشفّر في سجل المتصفح للأبد، ولا يمنع replay داخل TTL بلا مخزن.

إذن الإغلاق الكامل يتطلب migration الجدول أدناه + نشر الدالة + تعديل
مستقبِل wa (مستودع منفصل، ليس في هذه الشجرة) + تفعيل العلم. كلها
قرارات/موافقات مالك منفصلة؛ لم يُنفَّذ أي منها هنا.

لا سر جديد مطلوب: مفتاح تشفير payload يُشتق HKDF-SHA256 من
`SUPABASE_SERVICE_ROLE_KEY` القائم مع فصل نطاق. سر مخصص مستقل خيار
تقوية لاحق بقرار مالك، ليس شرطًا.

## SQL المقترح (لم يُطبَّق — يُراجَع ويُطبَّق بموافقة منفصلة)

```sql
create table if not exists public.session_handoff_codes (
    id uuid primary key default gen_random_uuid(),
    code_hash text not null unique,
    user_id uuid not null,
    destination_origin text not null,
    destination_url text not null,
    payload_ciphertext text,
    expires_at timestamptz not null,
    used_at timestamptz,
    created_at timestamptz not null default now()
);
create index if not exists session_handoff_codes_expires_idx
    on public.session_handoff_codes (expires_at);
alter table public.session_handoff_codes enable row level security;
-- بلا أي policy: service_role فقط (يتجاوز RLS)، ولا منح لـanon/authenticated.
revoke all on public.session_handoff_codes from anon, authenticated;
```

تنظيف: حذف الصفوف المنتهية/المستهلكة دوريًا (cron قائم أو يدويًا) —
الـpayload يُمسح لحظة الاستهلاك، والصف المنتهي لا يحمل إلا ciphertext
لجلسة قد تكون حية، فلا يُترك بلا تنظيف مجدول عند النشر.

## العقد

إصدار (من login.html بعد اكتمال الدخول و2FA/OTP كما اليوم):

```
POST /functions/v1/session-handoff
Authorization: Bearer <access_token>
Origin: https://mad3oom.com            (أو company.md3.in)
{ "action": "issue", "destination": "https://wa.mad3oom.com/index.html",
  "refresh_token": "<...>", "expires_in": 3600 }
→ 200 { "success": true, "code": "<43 حرفًا>", "expires_in": 60 }
```

ثم التحويل إلى `destination#handoff_code=<code>` (fragment: لا يصل
لخادم wa ولا لسجلاته).

استبدال (من مستقبِل wa فور الوصول، قبل أي routing):

```
POST /functions/v1/session-handoff
Origin: https://wa.mad3oom.com
{ "action": "redeem", "code": "<...>",
  "destination": "https://wa.mad3oom.com/index.html" }
→ 200 { "success": true, "access_token": "...", "refresh_token": "...",
        "expires_in": 3600, "token_type": "bearer" }
→ أي فشل: 400 { "success": false, "error": "invalid_code" } (عام عمدًا)
→ تجاوز حد المعدل: 429 { "success": false, "error": "rate_limited" }
```

الربط: الكود مربوط بالوجهة الدقيقة (origin + URL كامل)، وبـuser_id و
session_id للجلسة المُتحقق منها عند الإصدار؛ عند الاستبدال يُشترط تطابق
Origin والوجهة المعلنة حرفيًا، ويُعاد التحقق الحي من access_token.
الاستهلاك UPDATE مشروط (`used_at IS NULL AND expires_at > now()`) مع
مسح payload — متزامنان ينجح واحد فقط. حدود المعدل عبر
`oauth_rate_limit_hits`: إصدار 10/مستخدم و30/IP، استبدال 30/IP و5/كود،
لكل 10 دقائق، والمعرفات مهشّشة.

## عقد مستقبِل wa (مستودع whatsapp-mad3oom — خارج هذه الشجرة)

1. عند تحميل الصفحة: اقرأ `handoff_code` من `location.hash`، ثم امسحه
   فورًا بـ`history.replaceState` قبل أي شيء آخر (لا يبقى في السجل).
2. أرسل redeem بجسم POST كما أعلاه، `destination` = الرابط كما وصل
   حرفيًا بلا fragment (`location.href.split('#')[0]`)، قبل أي إعادة
   توجيه/تطبيع مسار.
3. عند النجاح: `supabase.auth.setSession({ access_token, refresh_token })`
   ثم تابع كالمعتاد. عند الفشل: عامل كغير مسجّل (بوابة الدخول الحالية).
4. لا تسجّل الكود ولا التوكنات في console/analytics/logs أبدًا.
5. أثناء الانتقال فقط: أبقِ قبول hash التوكنات القديم (detectSessionInUrl)
   حتى يُفعَّل علم login.html ويُتحقق حيًا، ثم أزله في إصدار لاحق —
   إزالته قبل تفعيل العلم تكسر التسليم الحالي.

## ترتيب النشر المطلوب (كل خطوة بموافقة مالك منفصلة)

1. تطبيق migration الجدول + جدولة تنظيف الصفوف المنتهية.
2. نشر الدالة: `supabase functions deploy session-handoff --no-verify-jwt`
   (الاستبدال بلا JWT؛ الإصدار يتحقق من JWT بنفسه).
3. نشر مستقبِل wa بالعقد أعلاه مع إبقاء قبول hash القديم مؤقتًا.
4. اختبار حي: دخول من mad3oom.com بوجهة wa، التأكد أن الرابط يحمل
   `handoff_code` فقط وأن الجلسة وصلت (وإعادة استعمال نفس الكود تفشل).
5. تفعيل `SESSION_HANDOFF_CODE_ENABLED = true` في login.html ونشره.
   فشل الإصدار بعد التفعيل يسقط مغلقًا لصفحة المنصة (لا رجوع صامت
   لتوكنات hash).
6. بعد فترة تحقق: إزالة قبول hash التوكنات من wa وإزالة فرع legacy
   من login.html — عندها فقط يُغلق R-2 نهائيًا.

التراجع في أي خطوة قبل 5: لا أثر (العلم معطّل). بعد 5: إعادة العلم
false تعيد التسليم القديم فورًا ما دام قبول hash في wa قائمًا.
