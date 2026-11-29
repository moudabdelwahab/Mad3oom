-- ============================================================================
-- 20261129040000_messages_project_member_access.sql — وصول الأعضاء الفرعيين
--   لمشروع الواتساب إلى جدول public.messages (قراءة + تحديث read_at).
--
-- السياق: ترحيلا الأعضاء/الفرق 20261129010000 و20261129030000 (ريبو
--   الواتساب، مطبقان ومسجلان حياً) أنشآ جدول whatsapp_project_members
--   والدالة public.is_whatsapp_project_member(uuid)، لكن سياسات RLS على
--   messages ما زالت تقصر على المالك وحده، فالعضو الفرعي لا يرى المحادثات
--   أصلاً حتى بعد إصلاح جلب القنوات في ريبو الواتساب. هذا الترحيل يسدّ
--   فجوة القراءة/التحديث فقط؛ لا يمسّ الكتابة ولا البوابة ولا أي جدول آخر.
--
-- الانجراف الموثَّق (تحققنا منه حياً 2026-11-29 بقراءة pg_policies على
--   srnelrdpqkcntbgudyto — لا يوجد أي ملف في هذا الريبو يعرّف هذه
--   السياسات، وجدول messages نفسه أُعيد إنشاؤه في
--   migrations/134_admin_fix_suggestions_wallet_workflows.sql:133 بلا أي
--   سياسات):
--   • gate_account_active — ALL، RESTRICTIVE، TO authenticated،
--     USING/WITH CHECK account_is_active().
--   • "Users can view own messages" — SELECT، TO public،
--     USING (auth.uid() = user_id).
--   • "Users can update own messages" — UPDATE، TO authenticated،
--     USING/WITH CHECK (auth.uid() = user_id).
--   • "Users can insert own messages" — INSERT، TO authenticated،
--     WITH CHECK (auth.uid() = user_id).
--
-- ⚠ انحراف عن صياغة التدقيق المقترحة — بعد مراجعة حية، الصياغة
--   المقترحة (EXISTS على integrations داخل نص السياسة نفسه) خاطئة
--   بصمت، فلم تُكتب كما اقتُرحت. الدليل الحي:
--   • RLS مفعَّل على integrations، وسياسة القراءة عليه للمالك وحده:
--     "Users can select own integrations" (TO public،
--     USING auth.uid() = user_id) + "Admins can view all integrations"
--     (TO public، USING is_admin()) — ولا سياسة قراءة للأعضاء.
--   • فحص integrations داخل نص سياسة messages يُنفَّذ بصلاحيات العضو
--     المستدعي وتحت RLS الخاص بـ integrations، فيُحجب صف تكامل المالك
--     عن العضو، فيصير EXISTS كاذباً دائماً، فيرى العضو صفر صفوف — بلا
--     أي خطأ يفضح الخلل. (أُثبت محلياً على Postgres 16 ببديل يحاكي
--     سياسات integrations الحية حرفياً: العضو رأى 0/1 قبل الإصلاح.)
--   • البديل المرفوض: سياسة SELECT للأعضاء على integrations كانت
--     ستكشف صف تكامل المالك كاملاً للعضو — ومنه access_token — وهذا
--     تسريب غير مقبول، فلا تُفتح integrations أبداً لهذا الغرض.
--   • التصميم الصحيح يتبع نمط قاعدة الكود نفسها: سياسة
--     whatsapp_project_members_member_select تستدعي
--     is_whatsapp_project_member داخل qual، والدالة SECURITY DEFINER
--     بمالك postgres فتتجاوز RLS في قراءاتها الداخلية. هنا بالمثل: كل
--     القراءة عبر الجداول تتم داخل دالة مساعدة SECURITY DEFINER جديدة،
--     والسياسة تستدعيها فقط — فلا يرى العضو أي صف تكامل، بل قيمة
--     منطقية (عضو أم لا) عن مشاريع المالك.
--
-- ما يضيفه الترحيل:
--   1. دالة مساعدة public.is_whatsapp_project_member_for_owner(uuid):
--      STABLE SECURITY DEFINER (مالكها postgres عند التطبيق، مثل
--      is_whatsapp_project_member تماماً)، تعيد true إن كان المستدعي
--      عضواً (أو مالكاً ضمناً) في أي تكامل واتساب يملكه p_owner_id.
--      المنح على نمط 042: revoke من public, anon ثم grant إلى
--      authenticated. الدالة لا تكشف أي بيانات — منطقية فقط.
--   2. messages_select_project_member — SELECT، TO authenticated:
--      USING (auth.uid() = user_id
--             OR is_whatsapp_project_member_for_owner(messages.user_id)).
--   3. messages_update_project_member — UPDATE، TO authenticated، بنفس
--      الشرط في USING وفي WITH CHECK، حتى يعمل تحديث read_at للعضو
--      (تحديث read_at يحتاج USING لرؤية الصف وWITH CHECK لقبول الصف
--      بعد التحديث — والشرطان متطابقان لأن التحديث لا يغيّر user_id).
--   • لا سياسة INSERT جديدة: العضو يُدرج باسمه (user_id = auth.uid())
--     فسياسة الإدراج الحالية تسمح له أصلاً.
--   • لا مساس بـ gate_account_active (البوابة التقييدية تبقى كما هي،
--     فالمحظور/غير المفعَّل يبقى محجوباً عن كل الصفوف حتى لو كان عضواً)
--     ولا بأي سياسة من سياسات المالك الأربع.
--   • سلوك المالك مطابق تماماً: فرع auth.uid() = user_id أولاً،
--     والدالة المساعدة تعتبر المالك عضواً ضمناً أصلاً.
--
-- قرار فرع الهاتف — لم يُضف (فجوة موثَّقة، لا حلّ صامت):
--   الفجوة: الردود المحفوظة من العميل كـ fallback تحمل user_id العضو لا
--   المالك، فالربط عبر integrations.user_id = messages.user_id لا يجعل
--   المالك يراها. فحصنا (قراءة فقط، 2026-11-29) هل يصلح ربط إضافي عبر
--   رقم الهاتف — والنتيجة: لا.
--   • integrations.phone موحَّد E.164: 4/4 أرقام، 15 حرفاً، تبدأ بـ '+'.
--   • أرقام messages بلا توحيد: from_number بلا '+' في 1198/1254 صفاً
--     (703 بطول 12 تبدأ بـ '2'، و261 بطول 15 تبدأ بـ '7'، و200 بطول
--     16 تبدأ بـ '1')، وto_number بلا أي صف يبدأ بـ '+' أصلاً.
--   • المطابقة الفعلية ضعيفة: مطابقة حرفية مع أي رقم تكامل 56/1254
--     صفاً فقط، وبعد تجريد غير الأرقام 60/1254 — أي أن رقم المشروع لا
--     يظهر في from/to في معظم الصفوف أصلاً.
--   • والحاسم: من 172 صفاً لا يملكها مالك تكامل واتساب (6 وارد + 166
--     صادر) لم يُنقَذ أي صف بالربط الهاتفي حتى بعد التجريد (0/172).
--   فرع OR هاتفي كان سيضيف مسار ربط ثانياً ومخاطرة تصادم أرقام بلا أي
--   صف يُنقَذ، فتُرك خارج السياستين. الفجوة تبقى قائمة: صفوف الـ fallback
--   المحفوظة باسم العضو يراها العضو نفسه (auth.uid() = user_id) ولا
--   يراها المالك. إصلاحها الحقيقي في الكاتب (الحفظ باسم المالك) أو في
--   عمود ربط صريح على messages — قرار لاحق لمحمود، لا يُرقَّع هنا.
--
-- حدّ متبقٍ موثَّق (بنفس شكل سياسة المالك، لا جديد فيه): عضو يستطيع
--   UPDATE يغيّر user_id لصفٍ يراه إلى معرّفه هو (WITH CHECK تمر عبر
--   فرع auth.uid() = user_id) — أي «يستملك» الصف باسمه، لا أن يقرأ صفوف
--   غيره أو يكتب باسمه. التطبيق لا يحدّث إلا read_at، فالخطر نظري؛
--   إغلاقه الكامل يحتاج قيداً على مستوى الأعمدة وهو خارج نطاق المهمة.
--
-- يعتمد على (تحققنا منها حياً قبل الكتابة):
--   • public.is_whatsapp_project_member(uuid) — SECURITY DEFINER،
--     STABLE، مالكها postgres، تتجاوز RLS داخله وتقرأ
--     whatsapp_project_members مباشرة بلا حلقة RLS، وتعتبر المالك
--     عضواً ضمناً (عبر is_whatsapp_project_owner، بالملكية نفسها).
--   • public.integrations بأعمدة id/user_id/provider/phone.
--   • public.whatsapp_project_members بأعمدة
--     id/integration_id/user_id/permissions/added_by/created_at،
--     وصفر صفوف حالياً (فلا عضو فعلي يستفيد حتى يُضاف أول عضو).
--
-- قابل لإعادة التشغيل (DROP POLICY IF EXISTS + CREATE OR REPLACE).
-- التراجع (بلا ملف منفصل — نطاق المهمة ملف واحد): DROP POLICY IF EXISTS
--   messages_select_project_member ON public.messages؛ وDROP POLICY IF
--   EXISTS messages_update_project_member ON public.messages؛ وDROP
--   FUNCTION IF EXISTS public.is_whatsapp_project_member_for_owner(uuid).
-- لم يُطبَّق حياً. يُطبَّق بعد 20261129030000 ويُسجَّل في
--   supabase_migrations.schema_migrations.
-- ============================================================================

begin;

-- ── 0) الشروط المسبقة ────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.messages') is null then
    raise exception '20261129040000 يتطلب جدول public.messages';
  end if;
  if to_regprocedure('public.is_whatsapp_project_member(uuid)') is null then
    raise exception '20261129040000 يتطلب public.is_whatsapp_project_member(uuid) من ترحيلي الأعضاء/الفرق 20261129010000 / 20261129030000 (ريبو الواتساب)';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'integrations'
                    and column_name = 'user_id') then
    raise exception '20261129040000 يتطلب العمود integrations.user_id الذي يربط الصف بالمالك';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'integrations'
                    and column_name = 'provider') then
    raise exception '20261129040000 يتطلب العمود integrations.provider الذي يقيّد الربط بواتساب';
  end if;
end $$;

-- ── 1) تأكيد RLS على messages (مفعَّل حياً أصلاً؛ no-op إن كان كذلك) ─────
alter table public.messages enable row level security;

-- ── 2) الدالة المساعدة: كل القراءة عبر الجداول تتم هنا، بصلاحيات
--    المالك (SECURITY DEFINER)، لأن سياسة messages وحدها لا تستطيع قراءة
--    integrations — RLS عليه للمالك وحده (انظر الترويسة). ───────────────
create or replace function public.is_whatsapp_project_member_for_owner(p_owner_id uuid)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.integrations i
    where i.provider = 'whatsapp'
      and i.user_id = p_owner_id
      and public.is_whatsapp_project_member(i.id)
  );
$function$;

comment on function public.is_whatsapp_project_member_for_owner(uuid) is
  'هل المستدعي عضو (أو مالك ضمناً) في أي مشروع واتساب يملكه p_owner_id؟ SECURITY DEFINER لأن RLS على integrations للمالك وحده، فلا يصح فحص العضوية من نص سياسة. تعيد منطقية فقط ولا تكشف أي صف.';

revoke execute on function public.is_whatsapp_project_member_for_owner(uuid) from public, anon;
grant execute on function public.is_whatsapp_project_member_for_owner(uuid) to authenticated;

-- ── 3) قراءة العضو: صفوفه + صفوف مشاريع الواتساب التي هو عضو فيها ──────
drop policy if exists messages_select_project_member on public.messages;
create policy messages_select_project_member on public.messages
  for select to authenticated
  using (
    auth.uid() = user_id
    or public.is_whatsapp_project_member_for_owner(messages.user_id)
  );

-- ── 4) تحديث العضو: نفس الشرط في USING وWITH CHECK (read_at يعمل) ──────
drop policy if exists messages_update_project_member on public.messages;
create policy messages_update_project_member on public.messages
  for update to authenticated
  using (
    auth.uid() = user_id
    or public.is_whatsapp_project_member_for_owner(messages.user_id)
  )
  with check (
    auth.uid() = user_id
    or public.is_whatsapp_project_member_for_owner(messages.user_id)
  );

-- ── 5) فحص ذاتي ضد الصيغة المخزَّنة في pg_policies (الاسم + الأمر فقط،
--    لا نص الشرط — لأن Postgres يعيد كتابة الشرط بأقواسه الخاصة)،
--    وضد خصائص الدالة المساعدة. ──────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'messages'
                    and policyname = 'messages_select_project_member'
                    and cmd = 'SELECT') then
    raise exception '20261129040000: سياسة messages_select_project_member غائبة بعد الإنشاء';
  end if;
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'messages'
                    and policyname = 'messages_update_project_member'
                    and cmd = 'UPDATE') then
    raise exception '20261129040000: سياسة messages_update_project_member غائبة بعد الإنشاء';
  end if;
  if to_regprocedure('public.is_whatsapp_project_member_for_owner(uuid)') is null then
    raise exception '20261129040000: الدالة المساعدة is_whatsapp_project_member_for_owner(uuid) غائبة بعد الإنشاء';
  end if;
  if not (select prosecdef from pg_proc
           where oid = 'public.is_whatsapp_project_member_for_owner(uuid)'::regprocedure) then
    raise exception '20261129040000: الدالة المساعدة فقدت SECURITY DEFINER';
  end if;
  raise notice 'OK 20261129040000: is_whatsapp_project_member_for_owner + messages_select_project_member (SELECT) + messages_update_project_member (UPDATE) — بلا مساس بـ gate_account_active ولا بسياسات المالك الأربع';
end $$;

commit;
