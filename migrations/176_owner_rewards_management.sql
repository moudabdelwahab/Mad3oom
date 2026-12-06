-- ============================================================================
-- 176_owner_rewards_management.sql — إدارة المكافآت للمالك + سجل النقاط.
--
-- السياق: نظام المكافآت اليوم بلا سجل نقاط إطلاقًا — لا جدول سجل ولا دالة
-- ترجع التاريخ (جرد تراك E: user_wallets + user_reports +
-- reward_activity_logs فقط؛ وreward_activity_logs سجل أنشطة بلا عمود مبلغ،
-- وصف واحد حيًا). وصفحة الإدارة (admin/rewards.html) تراجع البلاغات فقط،
-- والمالك بلا أي إدارة محافظ: أقرب دالة، owner_set_user_points()، تضبط
-- رصيدًا مطلقًا بلا صف سجل، وتشترط تحققًا بخطوتين، ولا تنشئ محفظة.
-- ومحفظة العميل (customer-dashboard.html) تعرض الرصيد الحالي فقط، بلا تاريخ.
--
-- ما يفعله هذا الترحيل (بلا أي تغيير لقواعد الكسب أو الأسعار أو الخطط):
--
--   ① جدول `public.rewards_ledger` — سجل النقاط (الدفتر):
--        id, user_id, amount (فرق موقَّع: + منح / − خصم)، balance_after
--        (الرصيد الكلي بعد العملية — لتدقيق الدفتر)، reason (إلزامي)،
--        actor_id (المالك الذي نفّذ)، created_at.
--      التسمية من اتفاقات القاعدة: user_id/actor_id كما في privileged_audit،
--      وamount كما في central_wallet_transactions، وuser_id مرجع إلى
--      auth.users كما في user_wallets (CASCADE عند حذف الحساب). بلا مرجع
--      لـ actor_id عمدًا — سجل التدقيق يبقى حتى بعد حذف حساب المنفّذ، كما
--      في privileged_audit.
--      RLS مفعّلة: قراءة الصفوف الخاصة فقط (user_id = auth.uid()) لعميل
--      يقرأ سجله من محفظته؛ بلا سياسات كتابة إطلاقًا — الكتابة عبر دالة
--      المالك (SECURITY DEFINER) وحدها، فلا تعديل صامت للرصيد من أي عميل.
--   ② `owner_rewards_overview(p_limit, p_offset)` — كل المحافظ مع البريد
--      والاسم + مجاميع (عدد المحافظ، مجموع النقاط، عدد Pro، عدد صفوف
--      السجل)، مرتبة بالنقاط تنازليًا.
--   ③ `owner_grant_reward(p_user, p_amount, p_reason)` — منح/خصم بفرق:
--      ينشئ المحفظة إن غابت مبذورةً من profiles.points (لا من صفر — وإلا
--      محا نقاطًا ضبطها owner_set_user_points بلا صف محفظة)، يقفل الصف،
--      يرفض المحفظة المجمّدة، يرفض خصمًا يتجاوز الرصيد المتاح أو الكلي،
--      يحدّث المستوى عبر calc_membership_level() وشارة Pro كما في
--      approve_reward_report() تمامًا (is_pro عند 1000)، يزامن
--      profiles.points مع علم التجاوز ل trigger 008 كما في approve،
--      ويكتب صف سجل واحدًا + صف reward_activity_logs('owner_grant')
--      في نفس المعاملة — فلا تعديل رصيد بلا سجل أبدًا.
--   ④ `owner_rewards_ledger(p_user, p_limit, p_offset)` — قراءة السجل
--      للمالك (كل المستخدمين أو مستخدم واحد)، مع اسم المنفّذ والمستفيد.
--
-- الحراس: الثلاث كلها SECURITY DEFINER + `_owner_require()` (نمط 147/171)
-- — غير المالك 42501. والمنح يرفض الذات بـ 42501 كما في
-- owner_set_user_points (تعديل نقاط حسابك بنفسك ممنوع أصلًا في 008).
-- المنح لا يشترط تحققًا بخطوتين (owner_critical_ok) خلاف
-- owner_set_user_points: السجل نفسه هو أثر التدقيق لكل عملية، والصفحة
-- تعرض السبب والمنفّذ والرصيد بعد كل عملية؛ ولو أراد المالك لاحقًا
-- تشديدها فالبوابة سطر واحد.
-- حدود الحارس: مبلغ صفر مرفوض، و|المبلغ| > 100000 مرفوض (حماية من خطأ
-- كتابي — لا قاعدة كسب جديدة)، والسبب الفارغ مرفوض، والمستخدم الغائب P0002.
--
-- قابل لإعادة التشغيل. التراجع:
-- `migrations/_rollback/176_owner_rewards_management.down.sql` (يسقط
-- الدوال الثلاث + الجدول — والسجل التاريخي يضيع معه، فللطوارئ فقط).
-- ============================================================================

begin;

-- ── 0) الشروط المسبقة ────────────────────────────────────────────────────
do $$
begin
  if to_regprocedure('public._owner_require()') is null then
    raise exception '176 يتطلب public._owner_require() من الترحيل 119';
  end if;
  if to_regprocedure('public.calc_membership_level(integer)') is null then
    raise exception '176 يتطلب public.calc_membership_level(integer)';
  end if;
  if to_regclass('public.user_wallets') is null
     or to_regclass('public.profiles') is null
     or to_regclass('public.reward_activity_logs') is null then
    raise exception '176 يتطلب جداول user_wallets/profiles/reward_activity_logs';
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.user_wallets'::regclass and contype = 'u'
                    and pg_get_constraintdef(oid) like '%(user_id)%') then
    raise exception '176 يتطلب قيدًا فريدًا على user_wallets(user_id) لـ ON CONFLICT';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'user_wallets'
                    and column_name in ('total_points', 'available_points', 'pending_points',
                                        'membership_level', 'is_pro', 'pro_badge_earned_at',
                                        'is_frozen', 'updated_at')
                  group by table_name having count(*) = 8) then
    raise exception '176 يتطلب أعمدة المحفظة الثمانية في user_wallets';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'profiles'
                    and column_name = 'points') then
    raise exception '176 يتطلب العمود profiles.points';
  end if;
end $$;


-- ============================================================================
-- ① سجل النقاط — الدفتر الذي يُثبت كل تغيير رصيد
-- ============================================================================
create table if not exists public.rewards_ledger (
  id uuid primary key default gen_random_uuid(),
  -- ترتيب الإدراج الحقيقي: created_at وحده لا يكفي — منحتان في معاملة
  -- واحدة تحملان نفس now() فيرتبان عشوائيًا (ربط id عشوائي). seq هو
  -- المصدر الوحيد لترتيب «الأحدث أولًا» الحتمي.
  seq bigserial not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount integer not null check (amount <> 0),
  balance_after integer not null check (balance_after >= 0),
  reason text not null check (btrim(reason) <> ''),
  actor_id uuid not null,
  created_at timestamptz not null default now()
);

comment on table public.rewards_ledger is
  'سجل النقاط (176): صف واحد لكل منح/خصم — الفرق الموقَّع، والرصيد الكلي بعده، والسبب الإلزامي، والمالك المنفّذ. لا تعديل رصيد بلا صف هنا.';

create index if not exists rewards_ledger_user_created_idx
  on public.rewards_ledger (user_id, created_at desc);

alter table public.rewards_ledger enable row level security;

drop policy if exists rewards_ledger_select_own on public.rewards_ledger;
create policy rewards_ledger_select_own on public.rewards_ledger
  for select to authenticated using (user_id = auth.uid());


-- ============================================================================
-- ② كل المحافظ + المجاميع — للوحة المالك
-- ============================================================================
create or replace function public.owner_rewards_overview(p_limit integer default 100, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  perform public._owner_require();
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception 'الحد يجب أن يكون بين 1 و 200' using errcode = '22023';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'الإزاحة لا تكون سالبة' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'wallets', (select coalesce(jsonb_agg(to_jsonb(x) order by x.total_points desc, x.updated_at desc), '[]'::jsonb)
                  from (
                    select w.user_id,
                           p.email as user_email,
                           coalesce(p.full_name, p.email, 'مستخدم') as user_name,
                           coalesce(w.total_points, 0) as total_points,
                           coalesce(w.available_points, 0) as available_points,
                           coalesce(w.pending_points, 0) as pending_points,
                           w.membership_level,
                           coalesce(w.is_pro, false) as is_pro,
                           coalesce(w.is_frozen, false) as is_frozen,
                           w.updated_at
                      from public.user_wallets w
                      left join public.profiles p on p.id = w.user_id
                     order by w.total_points desc, w.updated_at desc
                     limit p_limit offset p_offset
                  ) x),
    'totals', jsonb_build_object(
      'wallets', (select count(*)::int from public.user_wallets),
      'total_points', (select coalesce(sum(total_points), 0)::int from public.user_wallets),
      'pro_wallets', (select count(*)::int from public.user_wallets where coalesce(is_pro, false)),
      'ledger_entries', (select count(*)::int from public.rewards_ledger)
    )
  );
end $$;

comment on function public.owner_rewards_overview(integer, integer) is
  'كل محافظ المكافآت للمالك (176): الصفوف مع البريد والاسم مرتبة بالنقاط تنازليًا + مجاميع (عدد المحافظ، مجموع النقاط، عدد Pro، عدد صفوف السجل).';


-- ============================================================================
-- ③ منح/خصم بفرق — يكتب صف سجل دائمًا
-- ============================================================================
create or replace function public.owner_grant_reward(p_user uuid, p_amount integer, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public'
as $$
declare
  v_wallet public.user_wallets%rowtype;
  v_profile_points integer;
  v_was_pro boolean;
  v_new_total integer;
  v_new_avail integer;
  v_level text;
  v_is_pro boolean;
  v_ledger_id uuid;
begin
  perform public._owner_require();
  if p_user is null then
    raise exception 'معرّف المستخدم مطلوب' using errcode = '22023';
  end if;
  if p_user = auth.uid() then
    raise exception 'لا يمكنك منح نقاط لحسابك بنفسك' using errcode = '42501';
  end if;
  if p_amount is null or p_amount = 0 then
    raise exception 'المبلغ عدد صحيح غير صفر' using errcode = '22023';
  end if;
  if abs(p_amount) > 100000 then
    raise exception 'المبلغ يتجاوز الحد المسموح (100000 نقطة)' using errcode = '22023';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'سبب المنح مطلوب' using errcode = '22023';
  end if;

  select points into v_profile_points from public.profiles where id = p_user;
  if v_profile_points is null and not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'المستخدم غير موجود' using errcode = 'P0002';
  end if;

  -- محفظة جديدة تُبذَر من نقاط الملف لا من صفر: owner_set_user_points()
  -- يضبط profiles.points بلا إنشاء صف محفظة، فبذرٌ من صفر كان سيمحو تلك
  -- النقاط عند أول منح. (approve_reward_report يبذر من صفر لأنه هو نفسه
  -- مصدر النقاط؛ وهنا المنح يأتي بعد نقاط قد تكون موجودة أصلًا.)
  insert into public.user_wallets (user_id, total_points, available_points, pending_points)
  values (p_user, coalesce(v_profile_points, 0), coalesce(v_profile_points, 0), 0)
  on conflict (user_id) do nothing;

  select * into v_wallet from public.user_wallets where user_id = p_user for update;
  if coalesce(v_wallet.is_frozen, false) then
    raise exception 'المحفظة مجمّدة — فكّ التجميد أولًا';
  end if;

  v_was_pro := coalesce(v_wallet.is_pro, false);
  v_new_total := coalesce(v_wallet.total_points, 0) + p_amount;
  v_new_avail := coalesce(v_wallet.available_points, 0) + p_amount;
  if v_new_total < 0 or v_new_avail < 0 then
    raise exception 'الخصم يتجاوز الرصيد المتاح' using errcode = '22023';
  end if;

  -- المستوى وشارة Pro كما في approve_reward_report() حرفيًا: المستوى من
  -- calc_membership_level()، وis_pro عند 1000 (لا 1001 — قاعدة الخادم الحيّة).
  v_level := public.calc_membership_level(v_new_total);
  v_is_pro := (v_new_total >= 1000);

  update public.user_wallets set
    total_points = v_new_total,
    available_points = v_new_avail,
    membership_level = v_level,
    is_pro = v_is_pro,
    pro_badge_earned_at = case when v_is_pro and not v_was_pro then now() else pro_badge_earned_at end,
    updated_at = now()
  where user_id = p_user;

  -- مزامنة profiles.points مع علم التجاوز ل trigger 008، كما في
  -- approve_reward_report() — وإلا رفض الحارس الكتابة.
  perform set_config('app.bypass_profile_points_guard', 'on', true);
  update public.profiles set points = v_new_total where id = p_user;

  -- الدفتر أولًا: لا تعديل رصيد بلا صف سجل — نفس المعاملة، ففشل الإدخال
  -- يتراجع عن الرصيد كله.
  insert into public.rewards_ledger (user_id, amount, balance_after, reason, actor_id)
  values (p_user, p_amount, v_new_total, btrim(p_reason), auth.uid())
  returning id into v_ledger_id;

  insert into public.reward_activity_logs (user_id, activity_type, details)
  values (p_user, 'owner_grant', jsonb_build_object(
    'amount', p_amount, 'reason', btrim(p_reason),
    'totalPoints', v_new_total, 'ledgerId', v_ledger_id));

  return jsonb_build_object(
    'user_id', p_user,
    'amount', p_amount,
    'total_points', v_new_total,
    'available_points', v_new_avail,
    'membership_level', v_level,
    'is_pro', v_is_pro,
    'ledger_id', v_ledger_id
  );
end $$;

comment on function public.owner_grant_reward(uuid, integer, text) is
  'منح/خصم نقاط بفرق من لوحة المالك (176): ينشئ المحفظة إن غابت، يرفض الذات (42501) والمحفظة المجمّدة والخصم فوق الرصيد، يزامن profiles.points والمستوى وشارة Pro كما في approve_reward_report()، ويكتب صف rewards_ledger + صف reward_activity_logs(owner_grant) في نفس المعاملة — بلا تعديل صامت أبدًا.';


-- ============================================================================
-- ④ قراءة السجل للمالك — الكل أو مستخدم واحد
-- ============================================================================
create or replace function public.owner_rewards_ledger(p_user uuid default null, p_limit integer default 100, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  perform public._owner_require();
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception 'الحد يجب أن يكون بين 1 و 200' using errcode = '22023';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'الإزاحة لا تكون سالبة' using errcode = '22023';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.seq desc), '[]'::jsonb)
            from (
              select l.seq,
                     l.id,
                     l.user_id,
                     coalesce(p.full_name, p.email, 'مستخدم') as user_name,
                     p.email as user_email,
                     l.amount,
                     l.balance_after,
                     l.reason,
                     l.actor_id,
                     coalesce(ap.full_name, ap.email, 'مالك') as actor_name,
                     l.created_at
                from public.rewards_ledger l
                left join public.profiles p on p.id = l.user_id
                left join public.profiles ap on ap.id = l.actor_id
               where p_user is null or l.user_id = p_user
               order by l.seq desc
               limit p_limit offset p_offset
            ) x);
end $$;

comment on function public.owner_rewards_ledger(uuid, integer, integer) is
  'سجل النقاط للمالك (176): كل الصفوف أو صفوف مستخدم واحد، مع اسم المستفيد واسم المنفّذ، مرتبة بالأحدث أولًا.';


-- ── الصلاحيات ────────────────────────────────────────────────────────────
-- الدوال الثلاث المعرَّضة للمالك كما في 147/171 (revoke من public/anon،
-- ومنح authenticated)؛ والجدول: SELECT لـ authenticated لتعمل سياسة
-- select_own من محفظة العميل، وبلا INSERT/UPDATE/DELETE مباشرة إطلاقًا —
-- الكتابة عبر دالة المالك وحدها.
do $$
declare f text;
begin
  foreach f in array array['public.owner_rewards_overview(integer,integer)',
                           'public.owner_grant_reward(uuid,integer,text)',
                           'public.owner_rewards_ledger(uuid,integer,integer)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  revoke all on table public.rewards_ledger from public, anon, authenticated;
  -- القراءة المباشرة للعميل عبر سياسة select_own وحدها تحتاج منح SELECT
  -- (السياسة وحدها لا تكفي)؛ والكتابة المباشرة ممنوعة إطلاقًا — عبر الدالة.
  grant select on table public.rewards_ledger to authenticated;
end $$;

-- ── التحقق ──────────────────────────────────────────────────────────────
do $$
declare v_missing text[];
begin
  select array_agg(x) into v_missing from (values
    ('public.owner_rewards_overview(integer,integer)'),
    ('public.owner_grant_reward(uuid,integer,text)'),
    ('public.owner_rewards_ledger(uuid,integer,integer)')
  ) as t(x)
  where to_regprocedure(t.x) is null;
  if v_missing is not null then
    raise exception '176: دوال مفقودة بعد التطبيق: %', v_missing;
  end if;
  if to_regclass('public.rewards_ledger') is null then
    raise exception '176: جدول rewards_ledger مفقود بعد التطبيق';
  end if;
  if not has_function_privilege('authenticated', 'public.owner_rewards_overview(integer,integer)', 'EXECUTE')
     or has_function_privilege('anon', 'public.owner_rewards_overview(integer,integer)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.owner_grant_reward(uuid,integer,text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.owner_grant_reward(uuid,integer,text)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.owner_rewards_ledger(uuid,integer,integer)', 'EXECUTE')
     or has_function_privilege('anon', 'public.owner_rewards_ledger(uuid,integer,integer)', 'EXECUTE') then
    raise exception '176: صلاحيات الدوال تغيّرت';
  end if;
  -- الدفتر يُكتب من المنح فعلًا (لا مجرد تعريف): نص الدالة يحوي الإدخال.
  if position('rewards_ledger' in pg_get_functiondef('public.owner_grant_reward(uuid,integer,text)'::regprocedure)) = 0 then
    raise exception '176: owner_grant_reward لا يكتب في rewards_ledger بعد';
  end if;
  raise notice 'OK 176: سجل النقاط + 3 دوال مالك جاهزة — بلا تغيير قواعد كسب';
end $$;

commit;
