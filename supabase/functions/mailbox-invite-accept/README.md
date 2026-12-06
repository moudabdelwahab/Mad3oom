# mailbox-invite-accept

قبول دعوة صندوق موظف — **دالة عامة** (بلا رأس `Authorization`؛ رمز الدعوة
نفسه هو الاعتماد).

## الإجراءات (POST `{action, ...}`)

| action | الحمولة | النجاح |
|---|---|---|
| `info` | `{token}` | `{success, valid, email?, display_name?, kind?, expires_at?}` — بلا استهلاك للدعوة |
| `accept` | `{token, password}` | `{success, session_token, email, display_name}` — جلسة 7 أيام؛ كلمة المرور 8..72 بايت |

الأخطاء: دعوة منتهية/مستعملة/مبطلة ← 400 `invalid_or_expired`؛ صندوق
معطَّل ← 400 `disabled`؛ كلمة مرور ضعيفة ← 400 `weak_password`.

## النشر

**`verify_jwt=false` عند النشر** — الدالة عامة بلا JWT أصلًا:

```bash
supabase functions deploy mailbox-invite-accept --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
```

الرمز الخام يُهشّ SHA-256 قبل أي نداء قاعدة ولا يُسجَّل. المنطق في
`handler.js` (مُختبَر في `tests/employee-mailbox.test.mjs`)؛ الترحيل
`migrations/20261206150000_employee_mailbox.sql`.
