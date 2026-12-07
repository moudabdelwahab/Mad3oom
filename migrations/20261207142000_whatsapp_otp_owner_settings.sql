-- ══════════════════════════════════════════════════════════════════════
-- 20261207142000_whatsapp_otp_owner_settings.sql — إعدادات المالك لدخول OTP
-- ══════════════════════════════════════════════════════════════════════
-- يبني على الترحيل 20261205000400 (جداول الأكواد ودورات الطلبات وRPCs):
--
--   1. بذرة صف advanced_settings (key = 'whatsapp_otp_login') بالقيمة
--      الافتراضية: mode='disabled' (fail-closed — لا شيء مفعّل حتى يختار
--      المالك صراحةً). حقول المرسل/القالب المزروعة اقتراحات فقط (القناة
--      المتصلة 01116198317 والقالب المعتمد otp)؛ تفعيلها قرار مالك من
--      لوحة الإعدادات، لا من هذه البذرة.
--   2. get_public_whatsapp_otp_settings(): تُرجِع { enabled, mode }
--      فقط — بلا اسم قالب ولا مرسل — آمنة للزائر من login.html، على نمط
--      get_public_registration_settings (109).
--   3. whatsapp_otp_is_owner(p_user_id): هل المستخدم مالك المنصة؟
--      نفس آلية is_platform_owner (038) حرفيًا: صف owner في
--      platform_authority **و** رتبة platform_owner في profiles.
--      لا is_admin() وحده — فهو يشمل الدعم، والدعم ليس مالكًا.
--
-- لا تغيير في ترحيل 20261205000400 نفسه. يُسجَّل هذا الترحيل في
-- schema_migrations عند التطبيق الحي (خطوة منفصلة بموافقة محمود).
-- ══════════════════════════════════════════════════════════════════════
begin;

do $$
begin
  if to_regclass('public.advanced_settings') is null then
    raise exception 'otp-owner-settings: advanced_settings غير موجود';
  end if;
  if to_regclass('public.platform_authority') is null then
    raise exception 'otp-owner-settings: platform_authority غير موجود (038)';
  end if;
end $$;

-- ① بذرة الإعدادات — ملغاة افتراضيًا ──────────────────────────────────
insert into public.advanced_settings (key, value)
values (
  'whatsapp_otp_login',
  jsonb_build_object(
    'mode', 'disabled',
    'sender_pnid', '1131354250058738',
    'sender_waba', '1619993289056910',
    'sender_phone', '01116198317',
    'template_name', 'otp',
    'template_language', 'ar',
    'updated_at', now()
  )
)
on conflict (key) do nothing;

-- ② RPC العامة للزائر: الوضع فقط ─────────────────────────────────────
create or replace function public.get_public_whatsapp_otp_settings()
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    (select jsonb_build_object(
              'enabled', (s.value->>'mode') in ('owner_only', 'customers_with_phone'),
              'mode', case when s.value->>'mode' in ('disabled', 'owner_only', 'customers_with_phone')
                           then s.value->>'mode'
                           else 'disabled' end)
       from public.advanced_settings s
      where s.key = 'whatsapp_otp_login'),
    '{"enabled": false, "mode": "disabled"}'::jsonb);
$$;

comment on function public.get_public_whatsapp_otp_settings() is
  'وضع دخول OTP العام لصفحة الدخول: enabled و mode فقط. لا يقرأ غير صف '
  'whatsapp_otp_login ولا يعيد اسم قالب ولا مرسل. صف غائب أو وضع غير معروف = '
  'disabled (fail-closed) — والواجهة تخفي خيار OTP بالكامل.';

revoke all on function public.get_public_whatsapp_otp_settings() from public;
grant execute on function public.get_public_whatsapp_otp_settings() to anon, authenticated, service_role;

-- ③ هل المستخدم مالك المنصة؟ (نفس شرطي is_platform_owner — 038) ─────
create or replace function public.whatsapp_otp_is_owner(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
      from public.platform_authority a
      join public.profiles p on p.id = a.user_id
     where a.user_id = p_user_id
       and a.level   = 'owner'
       and p.role    = 'platform_owner'
  );
$$;

comment on function public.whatsapp_otp_is_owner(uuid) is
  'مالك المنصة لوضع owner_only: صف owner في platform_authority **و** رتبة '
  'platform_owner — نفس آلية is_platform_owner (038). لا يقرأ بريدًا إطلاقًا، '
  'ولا يكفي is_admin() (يشمل الدعم). تستدعيها دوال الحافة بـ service_role.';

revoke all on function public.whatsapp_otp_is_owner(uuid) from public;
grant execute on function public.whatsapp_otp_is_owner(uuid) to authenticated, service_role;

commit;
