# mailbox-scheduled-dispatch

موزّع الإرسال المجدول وردود خارج المكتب وتطهير السلة — تُستدعى بمفتاح الخدمة من مهمة مجدولة كل دقيقة.

## ما تفعله (كل تشغيل)

1. **المجدول**: صفوف `employee_mailbox_scheduled` بحالة `pending` و`send_at` مضى (50 كحد أقصى) — إرسال عبر Resend بمفتاح عدم تكرار ثابت `scheduled-<id>`، وتسجيل الصادر في `mailbox_emails`، ثم `sent` أو `failed` (مع `error_message`).
2. **خارج المكتب**: تسميات `ooo_pending` — الرد فقط إن كان OOO مفعّلًا وداخل النافذة، والمرسل ليس الصندوق نفسه، ولم يُرسَل له رد خلال 7 أيام (`employee_mailbox_ooo_sent`)؛ والعلم يُمسَح بعد المعالجة في كل الحالات.
3. **السلة**: `employee_mailbox_purge_trash` — حذف صفوف تسميات مهملة منذ أكثر من 30 يومًا (صف التسميات وحده؛ صف `mailbox_emails` المشترك لا يُحذَف أبدًا).

## التفويض

`Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>` — لا JWT ولا جلسة موظف. تُنشَر بـ `--no-verify-jwt` (`verify_jwt=false`).

## الجدولة (خطوة تطبيق منفصلة — تحتاج موافقة محمود)

كل دقيقة:

```
* * * * * → POST https://srnelrdpqkcntbgudyto.supabase.co/functions/v1/mailbox-scheduled-dispatch
  Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>
```

تُنشَأ من لوحة Supabase أو pg_cron. بلا هذه المهمة: لا يُرسَل مجدول، ولا ردود OOO، ولا تطهير سلة — والصفوف تبقى `pending`/`ooo_pending` إلى أن تعمل المهمة.

## النشر

```bash
supabase functions deploy mailbox-scheduled-dispatch --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
```

## الاختبار

منطق الموزّع في `handler.js` ومُختبَر بلا Deno في `tests/employee-mailbox.test.mjs` (اختيار المستحق وحده، sent/failed، OOO مع إزالة التكرار 7 أيام، التطهير).
