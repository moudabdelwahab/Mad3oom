-- 20261211192608_open_registration_cancel_whitelist.sql
-- فتح تسجيل مدعوم وإلغاء بوابة قائمة الانتظار/الوايت ليست بقرار المالك
-- بتاريخ 2026-12-11، مع الموافقة على كل الحسابات المعلقة وقت التطبيق.
--
-- ما يتغير:
--   1) advanced_settings.registration_mode.mode = 'open'
--      (نص الانتظار وموعد الإطلاق يبقيان كما هما للرجوع إليهما).
--   2) كل waitlist_entries بحالة pending تصبح approved، واسم الحساب
--      الفارغ يُستكمل من اسم طلب الانتظار كما تفعل دالة الموافقة الحالية.
--   3) account_is_whitelisted() لم تعد تشترط موافقة مسبقة: أي حساب له
--      ملف شخصي يمر، باستثناء من له طلب مرفوض صراحة.
--
-- ما لا يتغير:
--   - الحظر: account_is_active() ما زالت ترفض المحظور أولًا.
--   - التحقق بالهاتف/كود المرور: account_verification_ok() كما هي،
--     فمن لا هاتف له يرى needs_phone بدل waiting_approval.
--   - الطلبات المرفوضة تبقى مرفوضة ومحجوبة.

do $$
begin
  if not exists (select 1 from public.advanced_settings where key = 'registration_mode') then
    raise exception 'registration_mode row missing';
  end if;
  if not exists (select 1 from public.profiles where lower(email) = 'mahmoud@mad3oom.com') then
    raise exception 'owner profile missing';
  end if;
end $$;

-- استكمال اسم الحساب الفارغ من طلب الانتظار (نفس سلوك approve-waitlist-entry).
update public.profiles p
   set full_name = w.name
  from public.waitlist_entries w
 where w.status = 'pending'
   and w.approved_user_id = p.id
   and coalesce(nullif(btrim(p.full_name), ''),
                nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '')) is null
   and nullif(btrim(w.name), '') is not null;

-- الموافقة على كل الحسابات المعلقة.
update public.waitlist_entries w
   set status = 'approved',
       reviewed_at = now(),
       reviewed_by = (select id from public.profiles
                       where lower(email) = 'mahmoud@mad3oom.com')
 where w.status = 'pending';

-- فتح التسجيل.
update public.advanced_settings
   set value = jsonb_set(value, '{mode}', '"open"'::jsonb)
 where key = 'registration_mode';

-- إلغاء شرط الموافقة المسبقة، مع إبقاء الرفض الصريح حاجبًا.
create or replace function public.account_is_whitelisted(p_user_id uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select p_user_id is not null
     and exists (select 1 from public.profiles p where p.id = p_user_id)
     and not exists (
           select 1
             from public.waitlist_entries w
             join public.profiles p on p.id = p_user_id
            where w.status = 'rejected'
              and (w.approved_user_id = p_user_id
                   or lower(w.email) = lower(p.email)));
$$;

comment on function public.account_is_whitelisted(uuid) is
  '20261211192608: التسجيل مفتوح — لا موافقة مسبقة؛ يمر كل حساب له ملف شخصي ما عدا من له طلب انتظار مرفوض صراحة. الحظر والتحقق بالهاتف في account_is_active() كما هما.';

revoke all on function public.account_is_whitelisted(uuid) from public, anon;
grant execute on function public.account_is_whitelisted(uuid) to authenticated, service_role;

do $$
begin
  if exists (select 1 from public.waitlist_entries where status = 'pending') then
    raise exception 'pending waitlist entries remain';
  end if;
  if (select value->>'mode' from public.advanced_settings
       where key = 'registration_mode') <> 'open' then
    raise exception 'registration mode is not open';
  end if;
end $$;
