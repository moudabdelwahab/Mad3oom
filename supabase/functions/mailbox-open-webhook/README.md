# mailbox-open-webhook

إيصالات قراءة البريد الصادر — تستقبل حدث `email.opened` من Resend وتسجّل أول فتح في `employee_mailbox_read_receipts` (تظهر «تم الفتح» على البريد الصادر).

## كيف يعمل

1. Resend يرسل `email.opened` عند فتح المستلم للرسالة (تتبّع الفتح مفعَّل على مستوى النطاق في لوحة Resend).
2. الدالة تتحقق من توقيع Svix (نفس كود `inbound-email-webhook`).
3. تبحث عن الصادر في `mailbox_emails` بـ `provider_message_id`، ثم عن صندوقه في `employee_mailboxes`، ثم upsert في `employee_mailbox_read_receipts` مع `ON CONFLICT DO NOTHING` — أول فتح فقط.

## خطوات التطبيق (منفصلة — تحتاج موافقة محمود)

1. فعّل **open tracking** على نطاق `mad3oom.com` في لوحة Resend (الإعدادات ← النطاقات ← تتبّع الفتح).
2. سجّل webhook جديد في لوحة Resend للحدث `email.opened` على:
   `https://srnelrdpqkcntbgudyto.supabase.co/functions/v1/mailbox-open-webhook`
3. خذ سر التوقيع الجديد (`whsec_...`) وضعه سرًا للدالة باسم `RESEND_MAILBOX_OPEN_WEBHOOK_SECRET`:
   ```bash
   supabase secrets set RESEND_MAILBOX_OPEN_WEBHOOK_SECRET=whsec_... --project-ref srnelrdpqkcntbgudyto
   ```
4. انشر الدالة:
   ```bash
   supabase functions deploy mailbox-open-webhook --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
   ```

ملاحظة: إعداد `track_opens` لكل موظف في `employee_mailbox_settings` يتحكم في **العرض** فقط — التتبع نفسه على مستوى النطاق، فالفتح يُسجَّل دائمًا بعد التفعيل.

## التفويض

توقيع Svix لا JWT — تُنشَر بـ `--no-verify-jwt` (`verify_jwt=false`).
