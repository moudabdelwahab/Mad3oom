-- 180_ads_settings_rls.sql — سياسات ads_settings: الشريط الإعلاني العلوي.
--
-- السياق: الجدول موجود حيًا وRLS مفعّلة عليه لكن بلا أي سياسة (تحقق حي
-- 2026-12-11: relrowsecurity=true، صفر سياسات، صفر صفوف). بلا سياسة:
-- قراءة العميل (ads-ticker.js على customer-dashboard.html) ترجع [] دائمًا
-- فلا يظهر الإعلان أبدًا، وحفظ المالك/الإدارة (owner/settings.html،
-- admin/settings.html) يُرفض من RLS. طلب GET نفسه سليم الشكل (200 [] لـanon
-- وCORS سليم) — فشل fetch المسجّل 2026-12-11 00:01 عابر شبكيًا، لكن غياب
-- السياسات كسر وظيفي حتمي يصلحه هذا الترحيل.
--
-- السياسات:
--   ① قراءة عامة للصف المفعَّل فقط (anon + authenticated): محتوى الشريط
--      إعلان علوي مقصود عرضه للعملاء؛ الصف المعطَّل لا يُقرأ علنًا.
--   ② قراءة كاملة للإدارة (is_admin(): دور admin أو قدرة المالك) لعرض
--      الصف المعطَّل في صفحة الإعدادات قبل تفعيله.
--   ③ إدراج/تحديث/حذف للإدارة فقط (is_admin()) — نفس نمط جداول الإعدادات.
--   ④ تضييق المنح: سحب كل شيء من anon/authenticated ثم منح SELECT لهما
--      وINSERT/UPDATE/DELETE لـauthenticated (RLS تحرسها)؛ لا TRUNCATE ولا
--      REFERENCES/TRIGGER لأدوار العميل. service_role لا يُمسّ.
-- لا تغيير بيانات: لا صفوف تُزرع ولا تُعدَّل (الجدول فارغ حيًا).
begin;

alter table public.ads_settings enable row level security;

drop policy if exists ads_settings_public_read_enabled on public.ads_settings;
create policy ads_settings_public_read_enabled
  on public.ads_settings for select
  to anon, authenticated
  using (enabled is true);

drop policy if exists ads_settings_admin_read on public.ads_settings;
create policy ads_settings_admin_read
  on public.ads_settings for select
  to authenticated
  using (public.is_admin());

drop policy if exists ads_settings_admin_insert on public.ads_settings;
create policy ads_settings_admin_insert
  on public.ads_settings for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists ads_settings_admin_update on public.ads_settings;
create policy ads_settings_admin_update
  on public.ads_settings for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists ads_settings_admin_delete on public.ads_settings;
create policy ads_settings_admin_delete
  on public.ads_settings for delete
  to authenticated
  using (public.is_admin());

revoke all on table public.ads_settings from anon, authenticated;
grant select on table public.ads_settings to anon, authenticated;
grant insert, update, delete on table public.ads_settings to authenticated;

-- التحقق: خمس سياسات بالضبط، RLS مفعّلة، ومنح العميل مضيّقة.
do $$
declare
  n_policies int;
  n_bad_grants int;
begin
  select count(*) into n_policies from pg_policies
   where schemaname = 'public' and tablename = 'ads_settings';
  if n_policies <> 5 then
    raise exception '180: توقعت 5 سياسات على ads_settings ووجدت %', n_policies;
  end if;
  if not (select relrowsecurity from pg_class
           where oid = 'public.ads_settings'::regclass) then
    raise exception '180: RLS غير مفعّلة على ads_settings';
  end if;
  select count(*) into n_bad_grants
    from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'ads_settings'
     and grantee in ('anon', 'authenticated')
     and privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE');
  if n_bad_grants <> 0 then
    raise exception '180: بقيت % منح زائدة لأدوار العميل', n_bad_grants;
  end if;
  raise notice 'OK 180: ads_settings خمس سياسات وRLS مفعّلة ومنح مضيّقة';
end $$;

commit;
