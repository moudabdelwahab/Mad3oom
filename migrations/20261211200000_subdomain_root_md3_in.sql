-- 20261211200000: النطاق الجذر لنطاقات الشركات الفرعية أصبح md3.in
-- (company.md3.in) بقرار محمود 2026-12-11، بدل mad3oom.com.
-- هذا الترحيل يحدّث وصف الميزة فقط؛ صفوف subdomain_requests القائمة
-- (admins/teha على mad3oom.online) لا تُمسّ هنا — ترحيلها قرار منفصل.
update public.feature_flags
   set description = 'نطاق فرعي باسم الشركة على md3.in'
 where key = 'subdomain';
