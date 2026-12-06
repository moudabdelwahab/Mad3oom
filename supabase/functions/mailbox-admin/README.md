# mailbox-admin

إدارة صناديق بريد الموظفين (`employee_mailboxes`) — أدمن المنصة فقط.

## التفويض

كل إجراء يتطلب رأس `Authorization: Bearer <JWT>` لموظف منصة
(`is_platform_staff` عبر `callerHas` — نفس مُسنَد سياسات RLS).
بلا JWT ← 401، وغير موظف ← 403. القاعدة تُقرأ بمفتاح الخدمة.

## الإجراءات (POST `{action, ...}`)

| action | الحمولة | النجاح |
|---|---|---|
| `create` | `{email, display_name?}` | `{success, mailbox, invite_url, invite_expires_at}` — بريد `mad3oom.com` فقط؛ مكرر ← 409 `already_exists`؛ دعوة أولية 48 ساعة |
| `list` | `{}` | `{success, mailboxes: [{…, has_valid_invite, invite_expires_at, invite_id}]}` |
| `invite_regenerate` | `{mailbox_id}` | `{success, invite_url, invite_expires_at, kind}` — `initial` إن كان الصندوق `invited` وإلا `reset`؛ الدعوات المفتوحة السابقة تُبطَل |
| `invite_revoke` | `{invite_id}` | `{success}` |
| `disable` | `{mailbox_id}` | `{success, status:'disabled'}` — ويحذف كل جلسات الصندوق |
| `enable` | `{mailbox_id}` | `{success, status}` — `active` إن وُجدت بيانات دخول وإلا `invited` |

## النشر

**`verify_jwt=false` عند النشر** — الدالة تتحقق من JWT بنفسها:

```bash
supabase functions deploy mailbox-admin --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
```

رابط الدعوة: `${PUBLIC_SITE_ORIGIN}/employee-mailbox-invite.html?token=<خام>`
(افتراضيًا `https://mad3oom.com`). الرمز الخام لا يُخزَّن ولا يُسجَّل؛
المخزَّن SHA-256 hex وحده. المنطق في `handler.js` (مُختبَر في
`tests/employee-mailbox.test.mjs`)؛ الترحيل
`migrations/20261206150000_employee_mailbox.sql`.
