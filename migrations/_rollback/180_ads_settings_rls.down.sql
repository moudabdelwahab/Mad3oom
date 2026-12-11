-- تراجع 180_ads_settings_rls.sql: يسقط السياسات الخمس ويعيد منح ما قبل 180
-- (كل الامتيازات لـanon/authenticated كما كانت حيًا 2026-12-11 قبل الترحيل،
-- وRLS مفعّلة بلا سياسات). تحذير: التراجع يعيد كسر الشريط وحفظ الإعدادات
-- (قراءة [] دائمًا وكتابة مرفوضة) — للطوارئ فقط. لا بيانات تُمسّ.
begin;

drop policy if exists ads_settings_public_read_enabled on public.ads_settings;
drop policy if exists ads_settings_admin_read on public.ads_settings;
drop policy if exists ads_settings_admin_insert on public.ads_settings;
drop policy if exists ads_settings_admin_update on public.ads_settings;
drop policy if exists ads_settings_admin_delete on public.ads_settings;

grant all on table public.ads_settings to anon, authenticated;

do $$
begin
  if exists (select 1 from pg_policies
              where schemaname = 'public' and tablename = 'ads_settings') then
    raise exception '180-down: بقيت سياسة على ads_settings بعد التراجع';
  end if;
  raise notice 'OK 180-down: سياسات ads_settings مسقَطة والمنح مستعادة';
end $$;

commit;
