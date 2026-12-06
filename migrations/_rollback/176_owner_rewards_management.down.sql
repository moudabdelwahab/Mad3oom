-- تراجع 176_owner_rewards_management.sql: يسقط الدوال الثلاث وجدول
-- rewards_ledger (مع سياسته وفهرسه).
--
-- الجدول جديد كليًا في 176، فالتراجع إسقاط فقط — بلا استعادة نسخة سابقة.
-- تحذير: إسقاط الجدول يمحو سجل النقاط التاريخي كله (كل صفوف المنح/الخصم
-- السابقة)، فالتراجع للطوارئ فقط ويُعاد تطبيق 176 فور زوال سبب التراجع.
-- لا سياسات أخرى ولا دوال قائمة تُستعاد — الدوال الثلاث جديدة، و
-- user_wallets/profiles/reward_activity_logs لم تُمسّ أصلًا.
begin;

drop function if exists public.owner_rewards_ledger(uuid, integer, integer);
drop function if exists public.owner_grant_reward(uuid, integer, text);
drop function if exists public.owner_rewards_overview(integer, integer);
drop table if exists public.rewards_ledger;

-- التحقق بعد التراجع: الدوال الثلاث والجدول غير موجودة.
do $$
begin
  if to_regprocedure('public.owner_rewards_overview(integer,integer)') is not null
     or to_regprocedure('public.owner_grant_reward(uuid,integer,text)') is not null
     or to_regprocedure('public.owner_rewards_ledger(uuid,integer,integer)') is not null then
    raise exception '176-down: بقيت دالة من 176 بعد التراجع';
  end if;
  if to_regclass('public.rewards_ledger') is not null then
    raise exception '176-down: جدول rewards_ledger ما زال موجودًا بعد التراجع';
  end if;
  raise notice 'OK 176-down: الدوال الثلاث والجدول مسقَطة';
end $$;

commit;
