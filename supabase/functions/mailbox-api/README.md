# mailbox-api

واجهة صندوق الموظف (لوحة، قائمة، قراءة، إرسال، تغيير كلمة المرور، خروج،
تنزيل مرفق).

## التفويض

كل طلب برأس `Authorization: Bearer <session_token>` (رمز الجلسة من
`mailbox-login` / `mailbox-invite-accept`) — يُهشّ SHA-256 ثم
`employee_mailbox_validate_session`؛ غير صالح ← 401 `invalid_session`.
كل إجراء مقيَّد بخادم الطرف ببريد الجلسة وحده؛ لا بريد يؤخذ من جسم
العميل أبدًا.

## الإجراءات (POST `{action, ...}`)

| action | الحمولة | النجاح |
|---|---|---|
| `dashboard` | `{}` | `{success, unread, inbox_total, sent_total, recent:[{id,direction,from_email,to_email,subject,created_at,is_read}]}` |
| `list` | `{direction:'inbound'\|'outbound'}` | `{success, emails:[{…, has_attachments}]}` — 30 رسالة بلا أجسام |
| `read` | `{id}` | `{success, email:{…}}` — الوارد غير المقروء يُعلَّم مقروءًا؛ غير المملوك ← 404 |
| `send` | `{to, subject, text, html?}` | `{success, id:<resend id>, mailbox_id:<row id>}` — المرسل بريد الجلسة (مع اسم العرض)؛ فشل المزوّد ← 400 `send_failed` بلا تفصيله |
| `change_password` | `{current_password, new_password}` | `{success}` — خاطئة ← 401؛ نفس الحالية ← 400 `same_password`؛ ضعيفة ← 400 `weak_password` |
| `logout` | `{}` | `{success}` |
| `download_attachment` | `{provider_message_id, attachment_id}` | `{success, download_url, filename, expires_at}` — غير المملوك/غير الموجود ← 404 |

## النشر

**`verify_jwt=false` عند النشر** — التفويض جلسة موظف لا JWT من Supabase
Auth:

```bash
supabase functions deploy mailbox-api --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
```

الإرسال عبر Resend (`RESEND_API_KEY`) بمفتاح عدم تكرار؛ رابط المرفق من
نقطة نهاية Resend نفسها التي يستعملها `get-attachment-url`. المنطق في
`handler.js` (مُختبَر في `tests/employee-mailbox.test.mjs`)؛ الترحيل
`migrations/20261206150000_employee_mailbox.sql`.
