-- ============================================================================
-- 20261129093000_whatsapp_optin_suppression.sql — موافقة واتساب (opt-in)
--   وقائمة كبح إلغاء الاشتراك (suppression list).
--
-- السياق: تدقيق سياسات ميتا 2026-11-29
--   (~/workspace/whatsapp-meta-policy-audit/AUDIT-2026-11-29.md):
--   • م-1 — لا تسجيل موافقة (opt-in) قبل المراسلة، خصوصاً التسويقية.
--     نص السياسة: لا يجوز مراسلة أحد على واتساب إلا إن أعطى رقمه ووافق
--     على تلقّي رسائل لاحقة. الحملات كانت تُرسل لأرقام مستوردة عبر CSV
--     بلا أي قيد موافقة.
--   • م-2 — لا معالجة لطلبات إلغاء الاشتراك (STOP) ولا قائمة كبح.
--     نص السياسة: يجب احترام كل طلب حظر/إيقاف/إلغاء، ومنه إزالة الشخص
--     من قائمة جهات الاتصال. الويبهوك الوارد كان يخزّن رسالة الإلغاء
--     كنص عادٍ وقد يُشعل رداً آلياً.
--
-- ما يضيفه الترحيل (عقد مخطط ملزم — عامل ريبو الواتساب يبني عليه،
-- فلا تُغيَّر الأسماء):
--   1. public.normalize_whatsapp_phone(text) — تجريد الرقم إلى أرقام
--      فقط (regexp_replace، IMMUTABLE).
--   2. public.whatsapp_suppression_list — قائمة الكبح الدائمة: صف
--      status='suppressed' واحد نشط لكل (مالك، آخر 9 أرقام). إعادة
--      الاشتراك لا تحذف الصف بل تقلبه إلى 'resubscribed' (سجل تدقيق)،
--      فيسمح القيد الجزئي بكبح جديد للرقم نفسه.
--   3. public.whatsapp_contact_consents — سجل الموافقات: صف لكل
--      (مالك، آخر 9 أرقام، فئة)؛ الفئة 'all' تغطي كل الفئات.
--   4. RLS مفعّلة على الجدولين بسياسات مالك فقط (user_id = auth.uid())
--      للقراءة/الكتابة/التحديث/الحذف. دوال Edge Functions تعمل بدور
--      service_role الذي يتجاوز RLS، فالإنفاذ الخادم غير متأثر —
--      والسياسات هنا تحمي الوصول المباشر من العميل (anon/authenticated)
--      فقط.
--   5. public.is_whatsapp_suppressed(uuid, text) و
--      public.whatsapp_contact_has_consent(uuid, text, text) —
--      SECURITY DEFINER، STABLE، تعيدان منطقية فقط ولا تكشفان أي صف.
--
-- قاعدة المطابقة (نفس اتفاق الكود الحالي isBotPausedPhone في ريبو
-- الواتساب): الأرقام تُخزَّن أرقاماً فقط (بلا + وبلا مسافات — يفرضه
-- CHECK على phone_number)، والمطابقة دائماً بآخر 9 أرقام، فيسمح ذلك
-- بمطابقة الرقم نفسه عبر صيغه (+20، 0، 20...). الكاتب مسؤول عن تمرير
-- الرقم عبر normalize_whatsapp_phone قبل الإدراج؛ الفحص في الدالتين
-- يطبّق التطبيع داخلياً فلا يعتمد على صيغة المدخل.
--
-- ما لا يفعله هذا الترحيل (فجوات موثَّقة، لا حلول صامتة):
--   • لا يلتقط كلمات الإلغاء من الويبهوك الوارد — ذلك في ريبو
--     الواتساب (whatsapp-webhook)، وهو من يكتب في قائمة الكبح.
--   • لا يضيف عمود موافقة إلى أي جدول قائم ولا يمسّ أي جدول قائم.
--   • لا يفرض فحص نافذة الـ 24 ساعة — الإنفاذ في whatsapp-graph-request
--     يفحص الكبح لكل إرسال والموافقة لقوالب MARKETING فقط؛ الردود
--     الخدمية داخل نافذة فتحها العميل نفسه لا تحتاج opt-in مسبقاً.
--
-- قابل لإعادة التشغيل (IF NOT EXISTS / DROP POLICY IF EXISTS /
-- CREATE OR REPLACE). التراجع: DROP TABLE IF EXISTS
-- public.whatsapp_contact_consents؛ DROP TABLE IF EXISTS
-- public.whatsapp_suppression_list؛ DROP FUNCTION IF EXISTS
-- public.whatsapp_contact_has_consent(uuid, text, text)؛
-- DROP FUNCTION IF EXISTS public.is_whatsapp_suppressed(uuid, text)؛
-- DROP FUNCTION IF EXISTS public.normalize_whatsapp_phone(text).
-- لم يُطبَّق حياً. يُسجَّل في supabase_migrations.schema_migrations
-- عند التطبيق الحي.
-- ============================================================================

begin;

-- ── 1) تطبيع الرقم: أرقام فقط ────────────────────────────────────────────
create or replace function public.normalize_whatsapp_phone(p text)
returns text
language sql
immutable
set search_path to 'public'
as $function$
  select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g');
$function$;

comment on function public.normalize_whatsapp_phone(text) is
  'يجرّد رقم هاتف إلى أرقام فقط (بلا + وبلا مسافات وبلا شرطات). IMMUTABLE ليصحّ استعماله في الفهارس والدوال.';

revoke execute on function public.normalize_whatsapp_phone(text) from public, anon;
grant execute on function public.normalize_whatsapp_phone(text) to authenticated, service_role;

-- ── 2) قائمة الكبح: رقم واحد نشط لكل مالك ───────────────────────────────
create table if not exists public.whatsapp_suppression_list (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  phone_number text not null check (phone_number ~ '^[0-9]+$'),
  phone_number_id text null,
  waba_id text null,
  reason text null,
  source text not null default 'webhook',
  status text not null default 'suppressed'
    check (status in ('suppressed', 'resubscribed')),
  suppressed_at timestamptz not null default now(),
  resubscribed_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.whatsapp_suppression_list is
  'قائمة كبح واتساب الدائمة (م-2): رقم ألغى الاشتراك لا يُراسَل مجدداً من أي مسار. إعادة الاشتراك تقلب الصف إلى resubscribed ولا تحذفه (سجل تدقيق). المطابقة بآخر 9 أرقام.';

-- صف كبح نشط واحد لكل (مالك، آخر 9 أرقام)؛ الصفوف المعاد اشتراكها
-- خارج القيد الجزئي فيسمح بكبح جديد للرقم نفسه بعد إعادة الاشتراك.
create unique index if not exists whatsapp_suppression_list_active_unique
  on public.whatsapp_suppression_list (user_id, (right(phone_number, 9)))
  where status = 'suppressed';
create index if not exists whatsapp_suppression_list_phone_idx
  on public.whatsapp_suppression_list (user_id, (right(phone_number, 9)));

alter table public.whatsapp_suppression_list enable row level security;

drop policy if exists whatsapp_suppression_list_owner_select on public.whatsapp_suppression_list;
create policy whatsapp_suppression_list_owner_select on public.whatsapp_suppression_list
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists whatsapp_suppression_list_owner_insert on public.whatsapp_suppression_list;
create policy whatsapp_suppression_list_owner_insert on public.whatsapp_suppression_list
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists whatsapp_suppression_list_owner_update on public.whatsapp_suppression_list;
create policy whatsapp_suppression_list_owner_update on public.whatsapp_suppression_list
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists whatsapp_suppression_list_owner_delete on public.whatsapp_suppression_list;
create policy whatsapp_suppression_list_owner_delete on public.whatsapp_suppression_list
  for delete to authenticated
  using (auth.uid() = user_id);

-- ── 3) سجل الموافقات: صف لكل (مالك، آخر 9 أرقام، فئة) ─────────────────
create table if not exists public.whatsapp_contact_consents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  phone_number text not null check (phone_number ~ '^[0-9]+$'),
  category text not null default 'marketing'
    check (category in ('marketing', 'utility', 'all')),
  source text not null,
  consented_at timestamptz not null default now(),
  notes text null,
  created_at timestamptz not null default now()
);

comment on table public.whatsapp_contact_consents is
  'سجل موافقات واتساب (م-1): opt-in موثّق بتاريخه ومصدره وفئته لكل جهة اتصال. الفئة all تغطي كل الفئات عند الفحص.';

create unique index if not exists whatsapp_contact_consents_unique
  on public.whatsapp_contact_consents (user_id, (right(phone_number, 9)), category);

alter table public.whatsapp_contact_consents enable row level security;

drop policy if exists whatsapp_contact_consents_owner_select on public.whatsapp_contact_consents;
create policy whatsapp_contact_consents_owner_select on public.whatsapp_contact_consents
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists whatsapp_contact_consents_owner_insert on public.whatsapp_contact_consents;
create policy whatsapp_contact_consents_owner_insert on public.whatsapp_contact_consents
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists whatsapp_contact_consents_owner_update on public.whatsapp_contact_consents;
create policy whatsapp_contact_consents_owner_update on public.whatsapp_contact_consents
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists whatsapp_contact_consents_owner_delete on public.whatsapp_contact_consents;
create policy whatsapp_contact_consents_owner_delete on public.whatsapp_contact_consents
  for delete to authenticated
  using (auth.uid() = user_id);

-- ── 4) فحص الكبح: آخر 9 أرقام على الصفوف النشطة فقط ────────────────────
create or replace function public.is_whatsapp_suppressed(p_user_id uuid, p_phone text)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.whatsapp_suppression_list s
    where s.user_id = p_user_id
      and s.status = 'suppressed'
      and right(s.phone_number, 9) = right(public.normalize_whatsapp_phone(p_phone), 9)
  );
$function$;

comment on function public.is_whatsapp_suppressed(uuid, text) is
  'هل الرقم في قائمة كبح المالك؟ مطابقة بآخر 9 أرقام على صفوف status=suppressed فقط. SECURITY DEFINER لأن Edge Functions تستدعيها بدور service_role وتتجاوز RLS؛ تعيد منطقية فقط ولا تكشف أي صف.';

revoke execute on function public.is_whatsapp_suppressed(uuid, text) from public, anon;
grant execute on function public.is_whatsapp_suppressed(uuid, text) to authenticated, service_role;

-- ── 5) فحص الموافقة: صف للفئة المطلوبة أو لفئة all ─────────────────────
create or replace function public.whatsapp_contact_has_consent(p_user_id uuid, p_phone text, p_category text)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.whatsapp_contact_consents c
    where c.user_id = p_user_id
      and (c.category = p_category or c.category = 'all')
      and right(c.phone_number, 9) = right(public.normalize_whatsapp_phone(p_phone), 9)
  );
$function$;

comment on function public.whatsapp_contact_has_consent(uuid, text, text) is
  'هل للرقم موافقة موثقة لدى المالك للفئة المطلوبة أو لفئة all؟ مطابقة بآخر 9 أرقام. SECURITY DEFINER؛ تعيد منطقية فقط ولا تكشف أي صف.';

revoke execute on function public.whatsapp_contact_has_consent(uuid, text, text) from public, anon;
grant execute on function public.whatsapp_contact_has_consent(uuid, text, text) to authenticated, service_role;

-- ── 6) فحص ذاتي: الجداول + الفهارس + السياسات + خصائص الدوال ───────────
do $$
begin
  if to_regclass('public.whatsapp_suppression_list') is null then
    raise exception '20261129093000: جدول whatsapp_suppression_list غائب بعد الإنشاء';
  end if;
  if to_regclass('public.whatsapp_contact_consents') is null then
    raise exception '20261129093000: جدول whatsapp_contact_consents غائب بعد الإنشاء';
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'whatsapp_suppression_list'
                    and indexname = 'whatsapp_suppression_list_active_unique') then
    raise exception '20261129093000: الفهرس الوحيد الجزئي للكبح النشط غائب';
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'whatsapp_contact_consents'
                    and indexname = 'whatsapp_contact_consents_unique') then
    raise exception '20261129093000: الفهرس الوحيد للموافقات غائب';
  end if;
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'whatsapp_suppression_list'
                    and policyname = 'whatsapp_suppression_list_owner_select' and cmd = 'SELECT') then
    raise exception '20261129093000: سياسة قراءة المالك على قائمة الكبح غائبة';
  end if;
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'whatsapp_contact_consents'
                    and policyname = 'whatsapp_contact_consents_owner_select' and cmd = 'SELECT') then
    raise exception '20261129093000: سياسة قراءة المالك على الموافقات غائبة';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'is_whatsapp_suppressed'
                    and p.prosecdef and p.provolatile = 's') then
    raise exception '20261129093000: is_whatsapp_suppressed ليست STABLE SECURITY DEFINER';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'whatsapp_contact_has_consent'
                    and p.prosecdef and p.provolatile = 's') then
    raise exception '20261129093000: whatsapp_contact_has_consent ليست STABLE SECURITY DEFINER';
  end if;
end $$;

commit;
