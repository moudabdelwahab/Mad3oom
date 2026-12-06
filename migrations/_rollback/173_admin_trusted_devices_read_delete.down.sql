-- تراجع 173_admin_trusted_devices_read_delete.sql: يسقط السياستين
-- الإداريتين الجديدتين على trusted_devices فقط (القراءة والحذف).
--
-- السياسات الأربع الأصلية للصفوف الذاتية لم يمسّها 173 أصلًا، فلا شيء
-- يُستعاد فيها. بعد التراجع تعود صفحة إدارة الأجهزة إلى صفر صفوف لكل
-- أدمن — للطوارئ فقط، ويُعاد تطبيق 173 فور زوال سبب التراجع.
drop policy if exists trusted_devices_admin_select on public.trusted_devices;
drop policy if exists trusted_devices_admin_delete on public.trusted_devices;

-- التحقق بعد التراجع: السياستان الجديدتان غير موجودتين، والأربع الأصلية باقية.
do $$
declare
  v_new integer;
  v_own integer;
begin
  select count(*) into v_new from pg_policies
   where schemaname = 'public' and tablename = 'trusted_devices'
     and policyname in ('trusted_devices_admin_select', 'trusted_devices_admin_delete');
  if v_new <> 0 then
    raise exception '173-down: بقيت % سياسة إدارية بعد التراجع', v_new;
  end if;

  select count(*) into v_own from pg_policies
   where schemaname = 'public' and tablename = 'trusted_devices'
     and policyname in ('Users can view own trusted devices',
                        'Users can insert own trusted devices',
                        'Users can update own trusted devices',
                        'Users can delete own trusted devices');
  if v_own <> 4 then
    raise exception '173-down: السياسات الذاتية الأربع لم تعد أربعًا (% بعد التراجع)', v_own;
  end if;

  raise notice 'OK 173-down: السياستان الإداريتان مسقَطتان، والسياسات الذاتية الأربع باقية';
end $$;
