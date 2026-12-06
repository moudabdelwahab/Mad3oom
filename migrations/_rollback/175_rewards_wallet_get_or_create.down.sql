-- ============================================================================
-- تراجع 175_rewards_wallet_get_or_create
--
-- يسقط get_or_create_user_wallet() وحدها. لا جداول ولا سياسات ولا أعمدة في
-- 175، فلا شيء آخر يُستعاد — ومحافظ user_wallets القائمة تبقى كما هي
-- (التراجع لا يحذف صفوفًا). بعد التراجع يعود getUserWallet() في الواجهة
-- إلى مساره القديم (.single() ثم insert) بسباقه المعروف، إلى أن يُعاد
-- تطبيق 175؛ الواجهة الجديدة تستدعي الدالة فترجع 42883 بدل المحفظة،
-- فيظهر خطأ «خطأ في جلب المحفظة» في تبويب المكافآت حتى يُعاد التطبيق.
-- ============================================================================

begin;

drop function if exists public.get_or_create_user_wallet(uuid);

do $$
begin
  if to_regprocedure('public.get_or_create_user_wallet(uuid)') is not null then
    raise exception 'تراجع 175: الدالة ما زالت موجودة';
  end if;
  raise notice 'تراجع 175: اكتمل';
end $$;

commit;
