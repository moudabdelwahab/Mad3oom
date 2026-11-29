-- ============================================================================
-- 20261129100000_whatsapp_opt_keywords.sql — كلمات التوقف/البدء المخصصة
--   لكل رقم واتساب (صفحة إعدادات الكلمات).
--
-- السياق: امتداد لإصلاح الموافقة والكبح (20261129093000، م-1/م-2 في
-- تدقيق سياسات ميتا 2026-11-29). الكلمات الافتراضية (STOP/إلغاء/أوقف…
-- وSTART/اشتراك…) ثابتة في الكود — والمالك يضيف كلماته الخاصة لكل رقم
-- من صفحة «كلمات التوقف والبدء»؛ الويبهوك يدمج الافتراضية مع المخصصة
-- لذلك الرقم ثم يطابق كالمعتاد (رسالة كاملة بعد التطبيع).
--
-- ما يضيفه الترحيل (عقد مخطط — عامل ريبو الواتساب يبني عليه):
--   1. public.whatsapp_opt_keywords — صف لكل (مالك، رقم واتساب، نوع،
--      كلمة): kind في ('opt_out','opt_in')؛ keyword مخزَّنة بعد التطبيع
--      (normalizeOptText في الواجهة) وبطول 1..100 حرفاً وبلا مسافات
--      طرفية (يفرضه CHECK). المخصصة إضافة على الافتراضية لا بديل عنها.
--   2. قيد وحيد (user_id, phone_number_id, kind, keyword) يمنع تكرار
--      الكلمة نفسها للنوع نفسه على الرقم نفسه؛ وفهرس (phone_number_id,
--      kind) لمسار جلب الويبهوك.
--   3. RLS مفعّلة بسياسات مالك فقط (user_id = auth.uid())؛ الويبهوك
--      يقرأ بدور service_role فيتجاوز RLS، والواجهة تقرأ/تكتب بدور
--      authenticated عبر RLS مباشرةً (بلا Edge Function جديدة).
--
-- ما لا يفعله هذا الترحيل:
--   • لا يعدّل الترحيل 20261129093000 ولا أي جدول قائم.
--   • لا يفرض التطبيع العربي داخل القاعدة (توحيد الألف/التشكيل…):
--     التطبيع عند الكتابة في الواجهة، والويبهوك يعيد تطبيع الكلمات
--     المقروءة قبل المطابقة، فصف أُدخل بأي صيغة يظل مطابقاً.
--   • لا دالة SECURITY DEFINER هنا: جلب الويبهوك قراءة صفوف مفلترة
--     (user_id + phone_number_id) بدور service_role — أخف من دالة
--     مدموجة، ويحدث فقط حين لا تطابق الرسالة أي كلمة افتراضية.
--
-- قابل لإعادة التشغيل (IF NOT EXISTS / DROP POLICY IF EXISTS).
-- التراجع: DROP TABLE IF EXISTS public.whatsapp_opt_keywords.
-- لم يُطبَّق حياً. يُسجَّل في supabase_migrations.schema_migrations
-- عند التطبيق الحي — وتسجيله في حارس العدّ يحتاج قرار محمود الصريح
-- (الحارس يفشل بالتصميم على أي ترحيل جديد غير مسجَّل).
-- ============================================================================

begin;

-- ── 1) جدول الكلمات المخصصة ──────────────────────────────────────────────
create table if not exists public.whatsapp_opt_keywords (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  phone_number_id text not null,
  kind text not null check (kind in ('opt_out', 'opt_in')),
  keyword text not null
    check (char_length(keyword) between 1 and 100)
    check (keyword = btrim(keyword)),
  created_at timestamptz not null default now()
);

comment on table public.whatsapp_opt_keywords is
  'كلمات التوقف/البدء المخصصة لكل رقم واتساب (صفحة إعدادات الكلمات): إضافة على الكلمات الافتراضية الثابتة في الكود، لا بديل عنها. keyword مخزَّنة بعد التطبيع (normalizeOptText) وبطول 1..100.';

-- تكرار الكلمة نفسها للنوع نفسه على الرقم نفسه مرفوض؛ الكلمة نفسها
-- لنوع آخر مسموحة (تُرفَض أصلاً في الواجهة لتعارض المعنى — القيد هنا
-- شبكة أمان أخيرة لا بديل عن فحص الواجهة).
create unique index if not exists whatsapp_opt_keywords_unique
  on public.whatsapp_opt_keywords (user_id, phone_number_id, kind, keyword);

-- مسار جلب الويبهوك: كلمات رقم واحد لنوع واحد.
create index if not exists whatsapp_opt_keywords_phone_kind_idx
  on public.whatsapp_opt_keywords (phone_number_id, kind);

alter table public.whatsapp_opt_keywords enable row level security;

drop policy if exists whatsapp_opt_keywords_owner_select on public.whatsapp_opt_keywords;
create policy whatsapp_opt_keywords_owner_select on public.whatsapp_opt_keywords
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists whatsapp_opt_keywords_owner_insert on public.whatsapp_opt_keywords;
create policy whatsapp_opt_keywords_owner_insert on public.whatsapp_opt_keywords
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists whatsapp_opt_keywords_owner_update on public.whatsapp_opt_keywords;
create policy whatsapp_opt_keywords_owner_update on public.whatsapp_opt_keywords
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists whatsapp_opt_keywords_owner_delete on public.whatsapp_opt_keywords;
create policy whatsapp_opt_keywords_owner_delete on public.whatsapp_opt_keywords
  for delete to authenticated
  using (auth.uid() = user_id);

-- ── 2) فحص ذاتي: الجدول + الفهارس + السياسات ────────────────────────────
do $$
begin
  if to_regclass('public.whatsapp_opt_keywords') is null then
    raise exception '20261129100000: جدول whatsapp_opt_keywords غائب بعد الإنشاء';
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'whatsapp_opt_keywords'
                    and indexname = 'whatsapp_opt_keywords_unique') then
    raise exception '20261129100000: الفهرس الوحيد للكلمات غائب';
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'whatsapp_opt_keywords'
                    and indexname = 'whatsapp_opt_keywords_phone_kind_idx') then
    raise exception '20261129100000: فهرس (phone_number_id, kind) غائب';
  end if;
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'whatsapp_opt_keywords'
                    and policyname = 'whatsapp_opt_keywords_owner_select' and cmd = 'SELECT') then
    raise exception '20261129100000: سياسة قراءة المالك على الكلمات غائبة';
  end if;
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'whatsapp_opt_keywords'
                    and policyname = 'whatsapp_opt_keywords_owner_insert' and cmd = 'INSERT') then
    raise exception '20261129100000: سياسة إدراج المالك على الكلمات غائبة';
  end if;
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'whatsapp_opt_keywords'
                    and policyname = 'whatsapp_opt_keywords_owner_delete' and cmd = 'DELETE') then
    raise exception '20261129100000: سياسة حذف المالك على الكلمات غائبة';
  end if;
end $$;

commit;
