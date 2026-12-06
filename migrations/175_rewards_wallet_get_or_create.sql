-- ============================================================================
-- 175_rewards_wallet_get_or_create.sql
--   محفظة المكافآت: إنشاء ذرّي بلا سباق (get_or_create_user_wallet)
--
-- المشكلة (تدقيق لوحات المعلومات #11): كان getUserWallet() في
-- rewards-service.js يقرأ بـ .single() ثم يُدرج عند غياب الصف؛ نافذتان
-- لنفس المستخدم تُدرجان معًا فيصطدم الثاني بـ 23505 (مفتاح مكرر على
-- user_wallets_user_id_key) ويعيد PostgREST ‏406 عبر .single(). آخر خطأ
-- حي مسجَّل 2026-12-05 22:43 على user_wallets.
--
-- الحل: دالة SECURITY DEFINER واحدة تفعل الإدراج والقراءة في جملة ذرّية
-- واحدة — INSERT ... ON CONFLICT (user_id) DO NOTHING ثم SELECT — فمهما
-- تزامن المنادون يبقى صف واحد ولا يرجع أي خطأ. النمط نفسه مستعمل أصلًا في
-- approve_reward_report() ‏(117) لإنشاء المحفظة عند الموافقة على بلاغ،
-- وهنا يُعمَّم على مسار قراءة المحفظة من الواجهة.
--
-- العقد: get_or_create_user_wallet(p_user_id uuid) returns jsonb — صف
-- user_wallets كاملًا كما هو (نفس الشكل الذي كان يعيده .single()).
-- القيم الافتراضية للصف الجديد مطابقة تمامًا لما كان يدرجه العميل قبلًا:
--   total_points = 0, available_points = 0, pending_points = 0,
--   membership_level = 'عضو جديد', is_pro = false, pro_badge_earned_at = null.
--
-- البوابات (محفوظة من مسار الإدراج المباشر، لأن SECURITY DEFINER يتجاوز RLS):
--   • المنادي هو صاحب المحفظة فقط (p_user_id = auth.uid())، مثل سياسة
--     wallet_insert_self — وإلا 42501.
--   • الحساب نشط (account_is_active() ‏042) — وإلا 42501.
--   • المعاينة للقراءة فقط: محفّز trg_preview_read_only على user_wallets
--     يرفض الإدراج أصلًا، والدالة لا تتجاوزه.
-- لا وسيط يسمّي مستخدمًا آخر، ولا تعديل على أرصدة: الدالة تُنشئ الصف
-- الصفري فقط؛ كل تغيير رصيد يبقى عبر approve/reject_reward_report.
--
-- قابل لإعادة التشغيل. التراجع: migrations/_rollback/175_rewards_wallet_get_or_create.down.sql
-- ============================================================================


-- ============================================================================
-- 0) المتطلبات
-- ============================================================================
do $$
begin
  if to_regclass('public.user_wallets') is null then
    raise exception '175 يتطلب public.user_wallets';
  end if;
  if to_regprocedure('public.account_is_active()') is null then
    raise exception '175 يتطلب public.account_is_active()';
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.user_wallets'::regclass
                    and contype = 'u'
                    and pg_get_constraintdef(oid) = 'UNIQUE (user_id)') then
    raise exception '175 يتطلب قيد UNIQUE على user_wallets(user_id) هدفًا للتعارض';
  end if;
end $$;


-- ============================================================================
-- 1) الدالة
-- ============================================================================
create or replace function public.get_or_create_user_wallet(p_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_wallet public.user_wallets;
begin
  if p_user_id is null then
    raise exception 'wallet: معرّف المستخدم مطلوب' using errcode = '22023';
  end if;
  if auth.uid() is null or p_user_id <> auth.uid() then
    raise exception 'wallet: غير مصرح' using errcode = '42501';
  end if;
  if not public.account_is_active() then
    raise exception 'wallet: الحساب غير نشط' using errcode = '42501';
  end if;

  -- إدراج ذرّي: لو سبقنا منادٍ آخر لنفس المستخدم يبتلع التعارض بهدوء
  -- (ON CONFLICT DO NOTHING) ثم نقرأ الصف الوحيد — بلا 23505 وبلا 406.
  insert into public.user_wallets
    (user_id, total_points, available_points, pending_points,
     membership_level, is_pro, pro_badge_earned_at)
  values (p_user_id, 0, 0, 0, 'عضو جديد', false, null)
  on conflict (user_id) do nothing;

  select * into v_wallet from public.user_wallets where user_id = p_user_id;
  if v_wallet.id is null then
    raise exception 'wallet: تعذّر إنشاء المحفظة' using errcode = 'P0002';
  end if;
  return to_jsonb(v_wallet);
end $$;

comment on function public.get_or_create_user_wallet(uuid) is
  'محفظة المكافآت للمنادي: إنشاء ذرّي عند الغياب (ON CONFLICT DO NOTHING) ثم قراءة الصف الوحيد. يلغي سباق .single() ثم insert في rewards-service.js (‏23505/406). صاحب المحفظة فقط، والحساب النشط فقط (175).';


-- ============================================================================
-- 2) الصلاحيات — نفس نمط my_ticket_wallet (065) وapprove_reward_report (117)
-- ============================================================================
revoke all on function public.get_or_create_user_wallet(uuid) from public, anon;
grant execute on function public.get_or_create_user_wallet(uuid) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.get_or_create_user_wallet(uuid) from service_role;
  end if;
end $$;


-- ============================================================================
-- 3) تحقق
-- ============================================================================
do $$
begin
  if to_regprocedure('public.get_or_create_user_wallet(uuid)') is null then
    raise exception '175: الدالة غير موجودة';
  end if;
  if has_function_privilege('anon', 'public.get_or_create_user_wallet(uuid)', 'EXECUTE') then
    raise exception '175: الدالة مكشوفة لـ anon';
  end if;
  if not has_function_privilege('authenticated', 'public.get_or_create_user_wallet(uuid)', 'EXECUTE') then
    raise exception '175: الدالة غير متاحة لـ authenticated';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'get_or_create_user_wallet'
                and (not p.prosecdef or not coalesce(p.proconfig::text like '%search_path=public%', false))) then
    raise exception '175: الدالة بلا SECURITY DEFINER أو بلا search_path ثابت';
  end if;
  raise notice '175: محفظة المكافآت الذرّية جاهزة';
end $$;
