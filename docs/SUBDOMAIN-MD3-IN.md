# نطاقات الشركات الفرعية على md3.in

قرار محمود 2026-12-11: النطاق الجذر لنطاقات الشركات الفرعية هو `md3.in`،
فيكون نطاق الشركة `company.md3.in` (بدل `company.mad3oom.com` /
`company.mad3oom.online`).

## ما تغيّر في الكود

- `supabase/functions/_shared/subdomain-root.js`: المصدر الوحيد للجذر
  (`md3.in`) والأسماء المحجوزة والتحقق واختيار منطقة Cloudflare.
  الأسماء المحجوزة تشمل خدمات المنصة الحيّة على md3.in:
  `www, acc, aqar, emp, muajjer, social, stage, wa, sie, ex`
  (`ex.md3.in` = بريد الموظفين، ليس نطاق شركة).
- `create-subdomain` / `request-subdomain` / `manage-subdomain`:
  الإنشاء والموافقة وإعادة التسمية تنتج `name.md3.in` فقط. لا متغير بيئة
  يعيد الجذر إلى نطاق آخر.
- صفحات الإنشاء/الإدارة/الطلب و`login.html` (بانر النطاق + شعار الشركة +
  فحص الملكية) والأمثلة العامة تعرض `md3.in`.

## خطوات التفعيل الحي (بالترتيب، بعد موافقة محمود)

1. **سرّ منطقة Cloudflare**: ضبط `CLOUDFLARE_ZONE_ID_MD3_IN` في أسرار
   Edge Functions على معرّف منطقة `md3.in` في Cloudflare. بدونه يفشل
   الإنشاء مغلقًا برسالة واضحة ولا يُنشأ سجل في منطقة خاطئة.
   السرّ القديم `CLOUDFLARE_ZONE_ID` يبقى لمنطقة النطاقات القديمة فقط
   (أو يُضبط `CLOUDFLARE_ZONE_ID_LEGACY` صراحةً).
2. **Turnstile**: إضافة `md3.in` إلى Hostnames في ويدجت Mad3oom —
   إضافة الجذر تغطي كل النطاقات الفرعية، وبدونها لا يعمل كابتشا تسجيل
   الدخول على `company.md3.in`.
3. **Supabase Auth**: إضافة `https://*.md3.in/**` إلى Redirect URLs حتى
   تعمل روابط تأكيد البريد/استعادة كلمة المرور/Google من نطاق الشركة.
4. **نشر دوال الحافة**: `create-subdomain`، `request-subdomain`،
   `manage-subdomain`، `chat-bot-reply` (نص المثال فقط).
5. **ترحيل قاعدة البيانات**: `20261211200000_subdomain_root_md3_in.sql`
   (وصف الميزة فقط) وتسجيله في `schema_migrations`.
6. **نشر الواجهة** (دمج في main ثم Vercel).
7. **اختبار حي**: إنشاء نطاق تجريبي من صفحة الإدارة، التأكد من سجل
   CNAME في منطقة md3.in، وربط النطاق بمشروع Vercel، وفتح
   `https://<name>.md3.in/login.html` (بانر + شعار + Turnstile + دخول
   المالك، ورفض حساب آخر).

## النطاقات القائمة

في قاعدة البيانات نطاقان مفعّلان على الجذر القديم:
`admins.mad3oom.online` و`teha.mad3oom.online` (منطقة `.online` لم تعد
في حساب Cloudflare والنطاقان لا يستجيبان حاليًا). ترحيلهما إلى
`admins.md3.in` / `teha.md3.in` (سجل DNS + ربط Vercel + تحديث
`full_domain`) قرار منفصل لم يُنفَّذ في هذا التغيير.
