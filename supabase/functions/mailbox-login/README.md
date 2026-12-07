# mailbox-login

دخول موظف إلى صندوق بريده — **دالة عامة** (بلا رأس `Authorization`).

## الطلب

POST `{email, password}`

## الاستجابات

| الحالة | الرد |
|---|---|
| نجاح | `{success, session_token, email, display_name}` — جلسة 7 أيام |
| بريد مجهول أو كلمة خاطئة | 401 `{error:'invalid_credentials'}` — الرد نفسه في الحالتين |
| قفل (5 فشل في 15 دقيقة) | 429 `{error:'too_many_attempts'}` |
| TOTP مفعّل (الخطوة الأولى) | 200 `{success, totp_required:true, challenge_token}` — تحدٍّ 5 دقائق (الرمز الخام؛ الهاش وحده يُخزَّن) |
| TOTP (الخطوة الثانية) | POST `{challenge_token, totp_code}` — رمز صحيح ← جلسة؛ خاطئ أو تحدٍّ مستعمل/منتهٍ ← 401 `{error:'invalid_totp'}` |

عنوان IP لا يُخزَّن ولا يُسجَّل خامًا أبدًا (يُهشّ SHA-256).

## TOTP (مصادقة ثنائية)

الخوارزمية منسوخة من المنصة (`verify-2fa` / `generate-2fa-secret`):
HMAC-SHA1، خطوة 30 ثانية، نافذة ±1 — في
`supabase/functions/_shared/mailbox-totp.js`. الإعداد من داخل الصندوق
(mailbox-api: `totp_setup` → رمز QR من رابط otpauth، ثم `totp_confirm`
برمز صحيح لتفعيله، و`totp_disable` لإيقافه). السر يُخزَّن في
`employee_mailbox_totp` (service_role فقط عبر RPCs؛ بلا تشفير إضافي —
تقسية مستقبلية بـ Vault). صناديق بلا TOTP تسلك المسار القديم كما هي.

## النشر

**`verify_jwt=false` عند النشر** — الدالة عامة بلا JWT أصلًا:

```bash
supabase functions deploy mailbox-login --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
```

المنطق في `handler.js` (مُختبَر في `tests/employee-mailbox.test.mjs`)؛
الترحيل `migrations/20261206150000_employee_mailbox.sql`.
