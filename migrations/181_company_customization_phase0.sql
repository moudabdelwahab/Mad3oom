-- ============================================================================
-- 181_company_customization_phase0.sql
-- تخصيص هوية الشركة — المرحلة 0 (شرط مسبق): ربط النطاق بالشركة + حلّ المستأجر.
-- العقد: goals/goal-2/hidden_files/CONTRACT-P0P1.md + DESIGN §1.6/§7 مرحلة 0.
--
-- ما يفعله:
--   1) subdomain_requests.company_id (FK companies, nullable, ON DELETE SET NULL)
--      + فهرس + قيد فريد جزئي: نطاق نشط واحد لكل شركة.
--   2) customization_resolve_tenant(p_slug): حلّ خادمي slug -> شركة للنطاق
--      الناجح فقط (status='success' وغير محذوف). service_role فقط.
--   3) إصلاح بيانات شعار آمن SQLيًا: قصّ الفراغات وتحويل الفارغ إلى NULL.
--      لا حذف صفوف ولا إعادة كتابة روابط.
--
-- قرارات معتمدة (CONTRACT-P0P1): صفوف النطاق الحالية تبقى بلا شركة حتى ربط
-- صريح — لذلك لا تعبئة رجعية (backfill) هنا إطلاقًا، وcompany_id يبدأ NULL
-- لكل الصفوف القائمة. الربط الصريح خطوة لاحقة بقرار منفصل.
--
-- المخطط الفعلي المتحقق منه من الترحيلات (لا من الوثائق):
--   subdomain_requests (134): id, subdomain UNIQUE, full_domain, status
--     (pending/propagating/creating/approved/success/failed/suspended/
--      rejected/deleted — من دوال create/manage/request-subdomain),
--     user_id FK profiles, logo_url, deleted_at, suspended_at...
--     لا company_id قبل هذا الترحيل.
--   companies (134+016+118): id, user_id NOT NULL (المالك), company_name,
--     status, account_kind... لا قيد فريد على user_id.
--   company_staff (086): (company_id, user_id, role supervisor/agent,
--     revoked_at...) — المالك لا يُخزَّن.
-- ============================================================================

begin;

-- ── 0) متطلبات سابقة ─────────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.subdomain_requests') is null then
    raise exception '181 يتطلب جدول public.subdomain_requests' using errcode = '42P01';
  end if;
  if to_regclass('public.companies') is null then
    raise exception '181 يتطلب جدول public.companies' using errcode = '42P01';
  end if;
end $$;

-- ── 1) عمود الشركة على النطاق ────────────────────────────────────────────────
-- nullable عمدًا: الصفوف الحالية والصفوف التي تنشئها الدوال القائمة (لا تعرف
-- الشركة بعد) تبقى NULL، والقيد الفريد الجزئي أدناه يتجاهل NULL فلا يكسر
-- أي مسار قائم. ON DELETE SET NULL: حذف شركة لا يحذف سجل النطاق.
alter table public.subdomain_requests
  add column if not exists company_id uuid
    references public.companies(id) on delete set null;

comment on column public.subdomain_requests.company_id is
  '181: الشركة مالكة النطاق (ربط صريح فقط؛ NULL = غير مربوط بعد). '
  'مصدر الحلّ الموثوق slug->company_id لهوية الشركة (DESIGN §1.6).';

create index if not exists subdomain_requests_company_idx
  on public.subdomain_requests (company_id)
  where company_id is not null;

-- نطاق نشط واحد لكل شركة (audit-2 §1.3). «نشط» = success أو propagating
-- وغير محذوف. آمن على البيانات الحالية لأن company_id كله NULL عند الإنشاء،
-- وآمن على المسارات القائمة لأنها لا تكتب company_id أصلًا.
create unique index if not exists subdomain_requests_one_active_per_company
  on public.subdomain_requests (company_id)
  where company_id is not null
    and deleted_at is null
    and status in ('success', 'propagating');

-- ── 2) إصلاح بيانات الشعار (آمن، بلا حذف) ────────────────────────────────────
-- عيب الشعار الأصلي (DESIGN §1.1) كان في القراءة (login.html يخمّن المسار
-- ولا يقرأ logo_url) ويُصلح في الواجهة/الحمولة العامة. ما يمكن إصلاحه
-- SQLيًا بأمان هو تطبيع القيم الفارغة/المبطّنة بفراغات حتى لا تُعامل
-- كروابط صالحة. لا نعيد كتابة أي رابط فعلي ولا نخمّن مسارات تخزين.
update public.subdomain_requests
   set logo_url = nullif(btrim(logo_url), '')
 where logo_url is not null
   and logo_url is distinct from nullif(btrim(logo_url), '');

-- ── 3) حلّ المستأجر خادميًا ──────────────────────────────────────────────────
-- يرجع jsonb {company_id, subdomain, full_domain, logo_url} أو NULL.
-- النطاق «الناجح» فقط: status='success' وغير محذوف وغير موقوف — أي حالة
-- أخرى (pending/propagating/suspended/deleted/...) ترجع NULL فلا تُقدَّم
-- هوية شركة على نطاق غير مفعّل. company_id قد يكون NULL (صف غير مربوط
-- بعد): المستدعي يقرر (الحمولة العامة ترجع الافتراضي عندها).
-- لا user_id في الإخراج أبدًا (تسريب M-03 في check-subdomain-status لا
-- يُكرَّر هنا). التنفيذ لـ service_role فقط (الدوال)، لا anon/authenticated.
create or replace function public.customization_resolve_tenant(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select jsonb_build_object(
           'company_id',  r.company_id,
           'subdomain',   r.subdomain,
           'full_domain', r.full_domain,
           'logo_url',    nullif(btrim(coalesce(r.logo_url, '')), ''))
    from public.subdomain_requests r
   where lower(r.subdomain) = lower(btrim(coalesce(p_slug, '')))
     and r.status = 'success'
     and r.deleted_at is null
     and r.suspended_at is null
   limit 1;
$$;

comment on function public.customization_resolve_tenant(text) is
  '181: حلّ مستأجر خادمي slug->company للنطاق الناجح فقط؛ '
  '{company_id,subdomain,full_domain,logo_url} أو NULL. service_role فقط، لا user_id.';

revoke all on function public.customization_resolve_tenant(text)
  from public, anon, authenticated;
grant execute on function public.customization_resolve_tenant(text)
  to service_role;

commit;
