-- ============================================================================
-- 173_admin_trusted_devices_read_delete.sql — قراءة وحذف أجهزة العملاء
-- الموثوقة للأدمن (صفحة admin-manage-customer-devices.html).
--
-- السياق: سياسات trusted_devices الأربع كلها (auth.uid() = user_id) بلا
-- استثناء إداري، فاستعلام الصفحة (select * مع profiles:user_id) يرجع صفر
-- صفوف لكل أدمن، وحذف جهاز عميل يفشل — الصفحة عديمة الفائدة للإدارة كلها.
--
-- ما يفعله هذا الترحيل — إضافة فقط، بلا تغيير ولا إضعاف لأي سياسة قائمة:
--
--   ① سياسة قراءة إدارية: trusted_devices_admin_select — أي حساب إداري
--      (is_platform_staff: رتبة admin/support، أو مالك المنصة في سياقه —
--      نفس شرط بوابة الصفحة نفسها في admin-manage-customer-devices.html)
--      يقرأ كل صفوف trusted_devices.
--   ② سياسة حذف إدارية: trusted_devices_admin_delete — الحساب الإداري
--      نفسه يحذف أي جهاز (زر «حذف» في الصفحة).
--
--   لا INSERT ولا UPDATE إدارية: الإدارة لا تُنشئ أجهزة نيابة عن عميل ولا
--   تعدّلها؛ وسياسات الصفوف الذاتية الأربع تبقى كما هي حرفيًا.
--   الصيغة مطابقة لنمط 117 لجداول الإدارة:
--   `create policy ... as permissive for select to public using (public.is_platform_staff())`.
--
-- قابل لإعادة التشغيل. التراجع:
-- `migrations/_rollback/173_admin_trusted_devices_read_delete.down.sql`
-- (إسقاط السياستين الجديدتين فقط؛ السياسات الأربع الأصلية تبقى).
-- ============================================================================

begin;

-- ── 0) الشروط المسبقة ────────────────────────────────────────────────────
do $$
begin
  if to_regprocedure('public.is_platform_staff()') is null then
    raise exception '173 يتطلب public.is_platform_staff() من الترحيل 040';
  end if;
  if to_regclass('public.trusted_devices') is null then
    raise exception '173 يتطلب الجدول public.trusted_devices (134)';
  end if;
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'trusted_devices'
                    and policyname = 'Users can view own trusted devices' and cmd = 'SELECT')
     or not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'trusted_devices'
                    and policyname = 'Users can delete own trusted devices' and cmd = 'DELETE')
     or not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'trusted_devices'
                    and policyname = 'Users can insert own trusted devices' and cmd = 'INSERT')
     or not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'trusted_devices'
                    and policyname = 'Users can update own trusted devices' and cmd = 'UPDATE') then
    raise exception '173 يتطلب سياسات الصفوف الذاتية الأربع على trusted_devices كما هي حيًا';
  end if;
end $$;

-- ── 1) السياستان الإداريتان الجديدتان ───────────────────────────────────
drop policy if exists trusted_devices_admin_select on public.trusted_devices;
create policy trusted_devices_admin_select
  on public.trusted_devices
  as permissive for select to public
  using (public.is_platform_staff());

drop policy if exists trusted_devices_admin_delete on public.trusted_devices;
create policy trusted_devices_admin_delete
  on public.trusted_devices
  as permissive for delete to public
  using (public.is_platform_staff());

-- ── 2) التحقق بعد التطبيق: الصيغة المخزنة لا نص المصدر ─────────────────
-- (Postgres يكتب الشرط بين قوسين؛ فالنمط يطابق الصيغة المخزنة في pg_policies.)
do $$
declare
  v_admin_select text;
  v_admin_delete text;
  v_own integer;
begin
  select qual into v_admin_select from pg_policies
   where schemaname = 'public' and tablename = 'trusted_devices'
     and policyname = 'trusted_devices_admin_select' and cmd = 'SELECT';
  -- الصيغة المخزنة المُثبتة (لا نص المصدر): is_platform_staff() — بلا
  -- أقواس خارجية وبلا بادئة public.، كما يخزنها pg_policies.
  if v_admin_select is null
     or v_admin_select <> 'is_platform_staff()' then
    raise exception '173: سياسة القراءة الإدارية غائبة أو شرطها ليس is_platform_staff(): %', v_admin_select;
  end if;

  select qual into v_admin_delete from pg_policies
   where schemaname = 'public' and tablename = 'trusted_devices'
     and policyname = 'trusted_devices_admin_delete' and cmd = 'DELETE';
  if v_admin_delete is null
     or v_admin_delete <> 'is_platform_staff()' then
    raise exception '173: سياسة الحذف الإدارية غائبة أو شرطها ليس is_platform_staff(): %', v_admin_delete;
  end if;

  -- السياسات الأربع الأصلية باقية كما هي — بلا تعديل ولا حذف:
  select count(*) into v_own from pg_policies
   where schemaname = 'public' and tablename = 'trusted_devices'
     and policyname in ('Users can view own trusted devices',
                        'Users can insert own trusted devices',
                        'Users can update own trusted devices',
                        'Users can delete own trusted devices');
  if v_own <> 4 then
    raise exception '173: السياسات الذاتية الأربع لم تعد أربعًا (% بعد التطبيق)', v_own;
  end if;

  -- بلا سياسة إدارية للإدراج أو التحديث (لم تُطلب، ولا تُفتح):
  if exists (select 1 from pg_policies
              where schemaname = 'public' and tablename = 'trusted_devices'
                and policyname like 'trusted_devices_admin_%'
                and cmd in ('INSERT', 'UPDATE')) then
    raise exception '173: سياسة إدارية للإدراج/التحديث ظهرت بلا طلب';
  end if;

  raise notice 'OK 173: قراءة + حذف trusted_devices للإدارة (is_platform_staff) — والسياسات الذاتية الأربع باقية';
end $$;

commit;
