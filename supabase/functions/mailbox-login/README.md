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

عنوان IP لا يُخزَّن ولا يُسجَّل خامًا أبدًا (يُهشّ SHA-256).

## النشر

**`verify_jwt=false` عند النشر** — الدالة عامة بلا JWT أصلًا:

```bash
supabase functions deploy mailbox-login --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
```

المنطق في `handler.js` (مُختبَر في `tests/employee-mailbox.test.mjs`)؛
الترحيل `migrations/20261206150000_employee_mailbox.sql`.
