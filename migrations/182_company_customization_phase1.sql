-- ============================================================================
-- 182_company_customization_phase1.sql
-- تخصيص هوية الشركة — المرحلة 1: شريحة عمودية كاملة
-- (مسودة -> معاينة -> اعتماد -> نشر -> استرجاع) فوق الحوكمة المركزية 177-179.
-- العقد: goals/goal-2/hidden_files/CONTRACT-P0P1.md + DESIGN §3/§4.
-- يتطلب 181 (company_id على subdomain_requests + customization_resolve_tenant).
--
-- مخطط JSON v1 فقط (لا HTML/CSS/JS حر نهائيًا):
--   {schema_version:1,
--    identity:{display_name, logo_asset_id, favicon_asset_id},
--    tokens:{primary, accent},               -- #rrggbb صارم + تباين >= 3.0
--    login:{welcome_title, welcome_text}}
--
-- قرارات تصميم داخل العقد (موثقة هنا لأن الواجهة/الاختبارات تعتمدها):
--   * حالات النشر الست على company_customization_state.publish_status
--     (unpublished/ready/publishing/published/publish_failed/
--      partially_published) وحالة الإصدار تعكس مرحلته
--     (in_review/ready/publishing/published/partially_published/
--      publish_failed/rejected/expired/superseded).
--   * حالات الاسترجاع الخمس على rollback_operations.status
--     (rollback_requested حدث الإنشاء، والحالة الابتدائية
--      awaiting_rollback_approval؛ + rollback_approved/rollback_rejected/
--      rollback_expired حالات وسيطة/نهائية إضافية موثقة).
--   * منع الاعتماد الذاتي أرضية لا تُطفأ: عمود forbid_self_approval بقيد
--     CHECK يفرض true + trigger + فحص RPC. سياستا الفصل الأخريان
--     (forbid_author_publish / forbid_decider_execute_rollback) قابلتان
--     للإطفاء من المدير عبر customization_settings_update (RPC إضافي على
--     العقد، عملية settings.manage) ومسجلتان تدقيقيًا.
--   * مفتاح قتل المنصة: state.platform_kill_switch يوقف الحمولة العامة
--     فقط (لا يحذف بيانات ولا يوقف التحرير)؛ يبدّله مالك المنصة وحده عبر
--     customization_platform_kill_switch (RPC إضافي).
--   * اعتماد بائت (stale approval): يُحفظ active_version_id لحظة الاعتماد
--     في approval_requests.active_version_id_at_approval؛ إن تغيّر المؤشر
--     قبل النشر يرفض customization_publish بهنت stale_approval ما لم
--     يُمرَّر p_confirm_stale=true صراحةً (يُسجَّل في التدقيق).
--   * إصدار واحد قيد المراجعة وواحد ready كحد أقصى (قيود فريدة جزئية)؛
--     اعتماد إصدار جديد بينما آخر ready يجعل القديم superseded تدقيقيًا
--     (لم يُنشر قط) بدل حبس الشركة بلا مسار إلغاء.
--   * الاستحقاق بمفتاح subdomain على الشركة (central_company_has_feature)
--     لعمليات الكتابة/النشر؛ view/preview/audit.view بلا ربط حتى لا تُحبس
--     الشركة عن الاطلاع عند انتهاء الباقة.
--   * مالك الشركة يحمل كل العمليات ضمنيًا كمدير (عدا forbidden) ولا يحجبه
--     تجاوز فردي؛ قيود الفصل الشخصية تسري عليه كغيره.
--   * كل RPC يفحص auth.uid() بنفسه قبل central_require لأن central_require
--     (178) يتجاوز الفحص عند غياب uid (مسارات service-role) — لا اعتماد
--     على ذلك التجاوز هنا. لا يُمرَّر subject_user_id أبدًا (مسار الذات).
-- ============================================================================

begin;

-- ── 0) متطلبات سابقة ─────────────────────────────────────────────────────────
do $$
declare
  v_missing text[] := '{}';
  v_fn text;
begin
  if to_regclass('public.companies') is null then v_missing := v_missing || 'table public.companies'; end if;
  if to_regclass('public.profiles') is null then v_missing := v_missing || 'table public.profiles'; end if;
  if to_regclass('public.company_staff') is null then v_missing := v_missing || 'table public.company_staff (086)'; end if;
  if to_regclass('public.central_products') is null then v_missing := v_missing || 'table public.central_products (177)'; end if;
  if to_regclass('public.central_operations') is null then v_missing := v_missing || 'table public.central_operations (177)'; end if;
  if to_regclass('public.permission_catalog') is null then v_missing := v_missing || 'table public.permission_catalog (121/177)'; end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'subdomain_requests'
                    and column_name = 'company_id') then
    v_missing := v_missing || 'subdomain_requests.company_id (181)';
  end if;
  foreach v_fn in array array[
    'public.central_authorize_internal(uuid,text,text,jsonb,boolean,uuid)',
    'public.central_require(text,text,jsonb)',
    'public.central_audit_write(text,text,text,uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,boolean,text)',
    'public.central_payload_hash(jsonb)',
    'public.central_is_owner_user(uuid)',
    'public.customization_resolve_tenant(text)'] loop
    if to_regprocedure(v_fn) is null then v_missing := v_missing || ('function ' || v_fn); end if;
  end loop;
  if array_length(v_missing, 1) is not null then
    raise exception '182 prerequisites missing: %', array_to_string(v_missing, ', ')
      using errcode = '42P01';
  end if;
end $$;

-- ============================================================================
-- 1) الجداول (DESIGN §4.1 + §3) — كلها company_id NOT NULL وFK مركّبة
--    تمنع الإشارة العابرة للشركات بنيويًا.
-- ============================================================================

-- ── 1.1 حالة الشركة ومؤشر المنشور ────────────────────────────────────────────
create table if not exists public.company_customization_state (
  company_id            uuid primary key
                          references public.companies(id) on delete cascade,
  active_version_id     uuid,
  publish_status        text not null default 'unpublished'
                          check (publish_status in
                            ('unpublished','ready','publishing','published',
                             'publish_failed','partially_published')),
  -- سياسات الفصل: منع الاعتماد الذاتي أرضية لا تُطفأ (قيد CHECK).
  forbid_self_approval  boolean not null default true
                          check (forbid_self_approval),
  forbid_author_publish boolean not null default true,
  forbid_decider_execute_rollback boolean not null default true,
  -- مفتاح قتل المنصة: يوقف الحمولة العامة فورًا دون حذف بيانات الشركة.
  platform_kill_switch  boolean not null default false,
  kill_switch_reason    text,
  kill_switch_by        uuid references public.profiles(id) on delete set null,
  kill_switch_at        timestamptz,
  lock_version          bigint not null default 0,
  active_publish_operation_id  uuid,
  active_rollback_operation_id uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
comment on table public.company_customization_state is
  '182: صف لكل شركة — مؤشر الإصدار المنشور + حالة النشر الست + سياسات الفصل '
  '+ مفتاح قتل المنصة. نقطة تزامن النشر/الاسترجاع (قفل صف + lock_version).';

-- ── 1.2 الإصدارات الثابتة ────────────────────────────────────────────────────
create table if not exists public.company_customization_versions (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  version_no        integer not null check (version_no > 0),
  schema_version    integer not null default 1 check (schema_version = 1),
  content           jsonb not null,
  content_hash      text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  origin            text not null check (origin in ('draft','rollback')),
  author_id         uuid not null references public.profiles(id),
  submitted_by      uuid not null references public.profiles(id),
  based_on_version_id  uuid,
  source_version_id    uuid,
  status            text not null default 'in_review'
                      check (status in
                        ('in_review','ready','publishing','published',
                         'partially_published','publish_failed','rejected',
                         'expired','superseded')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (company_id, version_no),
  unique (company_id, id),
  check (octet_length(content::text) <= 262144),
  foreign key (company_id, based_on_version_id)
    references public.company_customization_versions(company_id, id),
  foreign key (company_id, source_version_id)
    references public.company_customization_versions(company_id, id)
);
comment on table public.company_customization_versions is
  '182: لقطات immutable ببصمة sha256 على JSON قانوني (central_payload_hash). '
  'المحتوى لا يُعدَّل بعد الإنشاء (trigger) ولا يُحذف أبدًا.';
create index if not exists company_customization_versions_company_idx
  on public.company_customization_versions (company_id, created_at desc);
-- إصدار واحد قيد المراجعة وواحد جاهز للنشر كحد أقصى لكل شركة.
create unique index if not exists company_customization_one_in_review
  on public.company_customization_versions (company_id) where status = 'in_review';
create unique index if not exists company_customization_one_ready
  on public.company_customization_versions (company_id) where status = 'ready';

-- مؤشر المنشور لا يشير لإصدار شركة أخرى (FK مركّب بعد إنشاء الإصدارات).
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'company_customization_state_active_version_fk') then
    alter table public.company_customization_state
      add constraint company_customization_state_active_version_fk
      foreign key (company_id, active_version_id)
      references public.company_customization_versions(company_id, id);
  end if;
end $$;

-- ── 1.3 المسودة (واحدة نشطة لكل شركة في v1) ──────────────────────────────────
create table if not exists public.company_customization_drafts (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  content           jsonb not null default '{}'::jsonb,
  schema_version    integer not null default 1 check (schema_version = 1),
  revision          integer not null default 1 check (revision > 0),
  author_id         uuid not null references public.profiles(id),
  updated_by        uuid not null references public.profiles(id),
  based_on_version_id  uuid,
  submitted_version_id uuid,
  status            text not null default 'active'
                      check (status in ('active','submitted','discarded')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (company_id, id),
  check (octet_length(content::text) <= 262144),
  foreign key (company_id, based_on_version_id)
    references public.company_customization_versions(company_id, id),
  foreign key (company_id, submitted_version_id)
    references public.company_customization_versions(company_id, id)
);
comment on table public.company_customization_drafts is
  '182: مسودة قابلة للتعديل بقفل متفائل (revision). الإرسال يجمّدها إصدارًا؛ '
  'الحذف إلغاء ناعم (discarded) يبقى في التدقيق.';
create unique index if not exists company_customization_one_active_draft
  on public.company_customization_drafts (company_id) where status = 'active';

-- ── 1.4 طلبات الاعتماد (72 ساعة، منع اعتماد ذاتي) ────────────────────────────
create table if not exists public.company_customization_approval_requests (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  version_id        uuid not null,
  content_hash      text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  requested_by      uuid not null references public.profiles(id),
  status            text not null default 'pending'
                      check (status in ('pending','approved','rejected','expired','cancelled')),
  decided_by        uuid references public.profiles(id),
  decision_reason   text,
  decided_at        timestamptz,
  -- لقطة المؤشر لحظة الاعتماد — أساس رفض الاعتماد البائت عند النشر.
  active_version_id_at_approval uuid,
  expires_at        timestamptz not null default (now() + interval '72 hours'),
  created_at        timestamptz not null default now(),
  unique (company_id, id),
  check (status <> 'rejected' or nullif(btrim(coalesce(decision_reason, '')), '') is not null),
  -- منع الاعتماد الذاتي طبقة القيد: المقرِّر لا يكون الطالب أبدًا
  -- (المؤلّف/المرسِل يُفحصان بـ trigger + RPC لأنهما في جدول الإصدار).
  check (decided_by is null or decided_by <> requested_by),
  foreign key (company_id, version_id)
    references public.company_customization_versions(company_id, id)
);
comment on table public.company_customization_approval_requests is
  '182: اعتماد مجال على إصدار+بصمة، انتهاء 72 ساعة بلا تجديد تلقائي، '
  'الرفض يتطلب سببًا، والاعتماد لا ينشر.';
create unique index if not exists company_customization_one_pending_approval
  on public.company_customization_approval_requests (company_id) where status = 'pending';
create index if not exists company_customization_approvals_version_idx
  on public.company_customization_approval_requests (version_id, created_at desc);

-- ── 1.5 عمليات النشر وخطواتها ────────────────────────────────────────────────
create table if not exists public.company_customization_publish_operations (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  version_id        uuid not null,
  approval_request_id uuid not null,
  content_hash      text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  previous_version_id uuid,
  status            text not null default 'publishing'
                      check (status in
                        ('publishing','published','publish_failed','partially_published')),
  idempotency_key   text not null check (length(btrim(idempotency_key)) between 1 and 128),
  request_fingerprint text not null,
  requested_by      uuid not null references public.profiles(id),
  stale_confirmed   boolean not null default false,
  checks            jsonb not null default '{}'::jsonb,
  error_code        text,
  started_at        timestamptz not null default now(),
  finished_at       timestamptz,
  lease_expires_at  timestamptz not null default (now() + interval '15 minutes'),
  created_at        timestamptz not null default now(),
  unique (company_id, id),
  unique (company_id, idempotency_key),
  foreign key (company_id, version_id)
    references public.company_customization_versions(company_id, id),
  foreign key (company_id, approval_request_id)
    references public.company_customization_approval_requests(company_id, id),
  foreign key (company_id, previous_version_id)
    references public.company_customization_versions(company_id, id)
);
comment on table public.company_customization_publish_operations is
  '182: عملية نشر واحدة جارية لكل شركة؛ قلب المؤشر ذرّي داخل RPC النشر، '
  'وفحوص ما بعد القلب تُسجَّل عبر customization_publish_complete. '
  'فشل قبل القلب = publish_failed، فشل فحص بعده = partially_published.';
create unique index if not exists company_customization_one_publishing
  on public.company_customization_publish_operations (company_id) where status = 'publishing';
create index if not exists company_customization_publish_ops_company_idx
  on public.company_customization_publish_operations (company_id, created_at desc);

create table if not exists public.company_customization_publish_steps (
  company_id    uuid not null,
  operation_id  uuid not null,
  step_key      text not null
                  check (step_key in
                    ('validate','switch_pointer','verify_domain',
                     'verify_assets','verify_login')),
  status        text not null default 'pending'
                  check (status in ('pending','running','succeeded','failed','skipped')),
  attempts      integer not null default 0,
  detail        jsonb not null default '{}'::jsonb,
  updated_at    timestamptz not null default now(),
  primary key (operation_id, step_key),
  foreign key (company_id, operation_id)
    references public.company_customization_publish_operations(company_id, id)
    on delete cascade
);
comment on table public.company_customization_publish_steps is
  '182: خطوات النشر بالاسم وفحوصها؛ switch_pointer هي نقطة الالتزام.';

-- ── 1.6 عمليات الاسترجاع ─────────────────────────────────────────────────────
create table if not exists public.company_customization_rollback_operations (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  target_version_id uuid not null,
  target_content_hash text not null check (target_content_hash ~ '^[0-9a-f]{64}$'),
  from_version_id   uuid,
  result_version_id uuid,
  status            text not null default 'awaiting_rollback_approval'
                      check (status in
                        ('rollback_requested','awaiting_rollback_approval',
                         'rollback_approved','rolling_back','rollback_succeeded',
                         'rollback_failed','rollback_rejected','rollback_expired',
                         'rollback_cancelled')),
  requested_by      uuid not null references public.profiles(id),
  request_reason    text not null check (length(btrim(request_reason)) > 0),
  decided_by        uuid references public.profiles(id),
  decision_reason   text,
  decided_at        timestamptz,
  executed_by       uuid references public.profiles(id),
  idempotency_key   text check (idempotency_key is null
                                or length(btrim(idempotency_key)) between 1 and 128),
  request_fingerprint text,
  checks            jsonb not null default '{}'::jsonb,
  error_code        text,
  expires_at        timestamptz not null default (now() + interval '72 hours'),
  started_at        timestamptz,
  finished_at       timestamptz,
  created_at        timestamptz not null default now(),
  unique (company_id, id),
  -- منع الاعتماد الذاتي للاسترجاع طبقة القيد: المقرِّر لا يكون الطالب.
  check (decided_by is null or decided_by <> requested_by),
  check (status <> 'rollback_rejected'
         or nullif(btrim(coalesce(decision_reason, '')), '') is not null),
  foreign key (company_id, target_version_id)
    references public.company_customization_versions(company_id, id),
  foreign key (company_id, from_version_id)
    references public.company_customization_versions(company_id, id),
  foreign key (company_id, result_version_id)
    references public.company_customization_versions(company_id, id)
);
comment on table public.company_customization_rollback_operations is
  '182: طلب استرجاع (سبب إلزامي، لهدف سبق نشره) -> اعتماد غير الطالب -> '
  'تنفيذ ينسخ الهدف إصدارًا جديدًا origin=rollback ويقلب المؤشر إليه.';
create unique index if not exists company_customization_one_pending_rollback
  on public.company_customization_rollback_operations (company_id)
  where status in ('rollback_requested','awaiting_rollback_approval','rollback_approved');
create unique index if not exists company_customization_one_rolling_back
  on public.company_customization_rollback_operations (company_id)
  where status = 'rolling_back';
create unique index if not exists company_customization_rollback_idempotency
  on public.company_customization_rollback_operations (company_id, idempotency_key)
  where idempotency_key is not null;
create index if not exists company_customization_rollback_ops_company_idx
  on public.company_customization_rollback_operations (company_id, created_at desc);

-- مؤشرا العملية الجارية على state يشيران لعمليات نفس الشركة فقط.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'company_customization_state_publish_op_fk') then
    alter table public.company_customization_state
      add constraint company_customization_state_publish_op_fk
      foreign key (company_id, active_publish_operation_id)
      references public.company_customization_publish_operations(company_id, id);
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'company_customization_state_rollback_op_fk') then
    alter table public.company_customization_state
      add constraint company_customization_state_rollback_op_fk
      foreign key (company_id, active_rollback_operation_id)
      references public.company_customization_rollback_operations(company_id, id);
  end if;
end $$;

-- ── 1.7 الأصول ومراجع الإصدار ────────────────────────────────────────────────
-- SVG ممنوع في v1 (نقطي فقط — قرار معتمد): mime محصور png/jpeg/webp.
create table if not exists public.company_customization_assets (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  kind          text not null check (kind in ('logo','favicon')),
  bucket        text not null default 'company-customization',
  storage_path  text not null,
  public_url    text,
  mime_type     text not null check (mime_type in ('image/png','image/jpeg','image/webp')),
  byte_size     integer not null check (byte_size > 0 and byte_size <= 2097152),
  width         integer check (width is null or width > 0),
  height        integer check (height is null or height > 0),
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  status        text not null default 'quarantined'
                  check (status in ('quarantined','ready','rejected','deleted')),
  uploaded_by   uuid not null references public.profiles(id),
  created_at    timestamptz not null default now(),
  unique (company_id, id),
  unique (bucket, storage_path)
);
comment on table public.company_customization_assets is
  '182: أصول هوية نقطية فقط في v1 (لا SVG). مسار الرفع/الفحص خارج عقد '
  'المرحلة 1؛ المحتوى يشير للأصل بـ logo_asset_id/favicon_asset_id ويُتحقق '
  'عند الإرسال أنه أصل جاهز لنفس الشركة والنوع.';

create table if not exists public.company_customization_version_assets (
  company_id  uuid not null,
  version_id  uuid not null,
  asset_id    uuid not null,
  role        text not null check (role in ('identity.logo','identity.favicon')),
  primary key (version_id, role),
  foreign key (company_id, version_id)
    references public.company_customization_versions(company_id, id) on delete cascade,
  foreign key (company_id, asset_id)
    references public.company_customization_assets(company_id, id)
);
comment on table public.company_customization_version_assets is
  '182: مراجع أصول الإصدار بـ FK مركّبة — إشارة لأصل شركة أخرى مستحيلة بنيويًا.';

-- ── 1.8 التدقيق append-only ──────────────────────────────────────────────────
create table if not exists public.company_customization_audit (
  id            bigint generated always as identity primary key,
  company_id    uuid not null references public.companies(id) on delete cascade,
  actor_id      uuid references public.profiles(id) on delete set null,
  event_type    text not null,
  operation_key text,
  entity_type   text,
  entity_id     uuid,
  version_id    uuid,
  before_hash   text,
  after_hash    text,
  reason        text,
  context       jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);
comment on table public.company_customization_audit is
  '182: سجل مجال append-only (trigger + سحب صلاحيات) مع مرآة قرارات إلى '
  'central_audit_log في نفس المعاملة عبر _customization_audit.';
create index if not exists company_customization_audit_company_idx
  on public.company_customization_audit (company_id, created_at desc);

-- ── 1.9 رموز المعاينة (هاشات فقط) ────────────────────────────────────────────
create table if not exists public.company_customization_preview_tokens (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  draft_id    uuid,
  version_id  uuid,
  token_hash  text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by  uuid not null references public.profiles(id),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now(),
  check ((draft_id is null) <> (version_id is null)),
  foreign key (company_id, draft_id)
    references public.company_customization_drafts(company_id, id),
  foreign key (company_id, version_id)
    references public.company_customization_versions(company_id, id)
);
comment on table public.company_customization_preview_tokens is
  '182: رموز معاينة بهاش sha256 فقط، لا رموز صريحة. لا RPC إصدار في عقد '
  'المرحلة 1 (المعاينة داخل المحرر، لا ضيف خارجي) — الجدول جاهز بنيويًا.';

-- ── 1.10 أدوار التخصيص الثمانية (DESIGN §3) ──────────────────────────────────
create table if not exists public.customization_role_assignments (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  role_key      text not null
                  check (role_key in
                    ('company_manager','designer','content_editor',
                     'review_requester','reviewer','publisher',
                     'rollback_manager','observer')),
  granted_by    uuid not null references public.profiles(id),
  granted_at    timestamptz not null default now(),
  expires_at    timestamptz,
  revoked_at    timestamptz,
  revoked_by    uuid references public.profiles(id),
  revoke_cause  text,
  unique (company_id, id),
  check (expires_at is null or expires_at > granted_at),
  check ((revoked_at is null) = (revoke_cause is null))
);
comment on table public.customization_role_assignments is
  '182: إسناد دور تخصيص داخل شركة لمالكها أو موظف نشط فيها فقط. '
  'مالك الشركة مدير ضمنيًا ولا يُخزَّن إسناده.';
create unique index if not exists customization_role_assignments_one_active
  on public.customization_role_assignments (company_id, user_id, role_key)
  where revoked_at is null;
create index if not exists customization_role_assignments_user_idx
  on public.customization_role_assignments (user_id, company_id)
  where revoked_at is null;

create table if not exists public.customization_role_operations (
  role_key      text not null
                  check (role_key in
                    ('company_manager','designer','content_editor',
                     'review_requester','reviewer','publisher',
                     'rollback_manager','observer')),
  operation_id  uuid not null
                  references public.central_operations(id) on delete cascade,
  primary key (role_key, operation_id)
);
comment on table public.customization_role_operations is
  '182: حزم الأدوار الثمانية مزروعة بترحيل ومربوطة بـ central_operations؛ '
  'لا تُحرَّر من واجهة شركة.';

create table if not exists public.customization_user_operation_overrides (
  company_id    uuid not null references public.companies(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  operation_id  uuid not null
                  references public.central_operations(id) on delete cascade,
  allowed       boolean not null,
  updated_by    uuid not null references public.profiles(id),
  updated_at    timestamptz not null default now(),
  primary key (company_id, user_id, operation_id)
);
comment on table public.customization_user_operation_overrides is
  '182: تجاوز فردي يعلو حزمة الدور منحًا وحجبًا (نمط 098)؛ لا يمنح '
  'forbidden/معطّلة أبدًا (trigger) ولا يحجب مالك الشركة.';

create table if not exists public.customization_role_events (
  id            bigint generated always as identity primary key,
  company_id    uuid not null references public.companies(id) on delete cascade,
  actor_id      uuid references public.profiles(id) on delete set null,
  target_user_id uuid not null,
  role_key      text,
  action        text not null
                  check (action in ('granted','revoked','override_set','override_cleared')),
  reason        text,
  context       jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);
comment on table public.customization_role_events is
  '182: سجل إلحاقي لإسناد/إلغاء أدوار التخصيص وتجاوزاتها.';
create index if not exists customization_role_events_company_idx
  on public.customization_role_events (company_id, created_at desc);

-- ============================================================================
-- 2) بذرة الحوكمة المركزية: منتج customization (enforce) + 15 عملية
--    CUS-01..15 + مفاتيح كتالوج + سياسات اعتماد + ربط استحقاق subdomain
--    على الشركة + حزم الأدوار الثمانية.
--    الاعتماد المركزي direct عمدًا: اعتماد المجال (جداول الإصدارات) يغني
--    عنه، وفرع الشركة في central_authorize_internal لا يرجع
--    approval_required من السياسة أبدًا. لا عملية critical (Step-up مالك
--    منصة فقط)؛ auth.modify forbidden لا تُمنح حتى للمالك.
-- ============================================================================

insert into public.central_products
  (product_id, name, name_ar, description, status, enforcement_mode,
   check_point, entitlement_source)
values
  ('customization', 'Company Customization', 'تخصيص هوية الشركة',
   'Per-company identity customization (draft/review/publish/rollback) '
   'on the company md3.in domain. Phase 1 vertical slice (182).',
   'active', 'enforce', 'central_authorize', 'company_has_feature')
on conflict (product_id) do nothing;

-- مفاتيح كتالوج الصلاحيات (default_allowed=false؛ المنح عبر أدوار الشركة
-- أو تفويضات مركزية فقط). صيغة المفتاح تتبع قيد 177.
insert into public.permission_catalog
  (key, category, label_ar, description_ar, enforced_on, default_allowed,
   owner_step_up_default, sort_order)
values
  ('customization.view', 'customization', 'اطلاع تخصيص الهوية',
   'Central operation permission (CUS-01); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, false, 3000),
  ('customization.preview', 'customization', 'معاينة تخصيص الهوية',
   'Central operation permission (CUS-02); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, false, 3010),
  ('customization.draft.edit_identity', 'customization', 'تعديل مسودة الهوية والدخول',
   'Central operation permission (CUS-03); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, false, 3020),
  ('customization.draft.edit_content', 'customization', 'تعديل مسودة المحتوى',
   'Central operation permission (CUS-04); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, false, 3030),
  ('customization.draft.delete', 'customization', 'حذف مسودة التخصيص',
   'Central operation permission (CUS-05); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, true, 3040),
  ('customization.review.submit', 'customization', 'إرسال التخصيص للمراجعة',
   'Central operation permission (CUS-06); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, false, 3050),
  ('customization.review.decide', 'customization', 'اعتماد أو رفض التخصيص',
   'Central operation permission (CUS-07); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, true, 3060),
  ('customization.publish.execute', 'customization', 'نشر هوية الشركة',
   'Central operation permission (CUS-08); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, true, 3070),
  ('customization.rollback.request', 'customization', 'طلب استرجاع الهوية',
   'Central operation permission (CUS-09); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, false, 3080),
  ('customization.rollback.decide', 'customization', 'اعتماد أو رفض استرجاع الهوية',
   'Central operation permission (CUS-10); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, true, 3090),
  ('customization.rollback.execute', 'customization', 'تنفيذ استرجاع الهوية',
   'Central operation permission (CUS-11); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, true, 3100),
  ('customization.roles.manage', 'customization', 'إدارة أدوار التخصيص',
   'Central operation permission (CUS-12); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, true, 3110),
  ('customization.settings.manage', 'customization', 'إدارة سياسات فصل التخصيص',
   'Central operation permission (CUS-13); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, true, 3120),
  ('customization.audit.view', 'customization', 'اطلاع سجل تدقيق التخصيص',
   'Central operation permission (CUS-14); granted only via company customization roles or central delegations.',
   'central:authorize_product_access', false, false, 3130),
  ('customization.auth.modify', 'customization', 'تعديل منطق المصادقة والأمان (محظور)',
   'Central operation permission (CUS-15); FORBIDDEN — never grantable or approvable, not even for the platform owner.',
   'central:authorize_product_access', false, true, 3140)
on conflict (key) do nothing;

insert into public.central_operations
  (code, product_id, operation_key, permission_key, label_ar, sensitivity,
   default_approval, mandatory, requires_step_up, requires_entitlement, enabled)
values
  ('CUS-01', 'customization', 'customization.view',
   'customization.view', 'اطلاع مسودات وإصدارات وحالات التخصيص',
   'low', 'direct', false, false, false, true),
  ('CUS-02', 'customization', 'customization.preview',
   'customization.preview', 'معاينة التخصيص بكل الأحجام',
   'low', 'direct', false, false, false, true),
  ('CUS-03', 'customization', 'customization.draft.edit_identity',
   'customization.draft.edit_identity', 'تعديل مسودة الهوية وصفحة الدخول',
   'medium', 'direct', false, false, true, true),
  ('CUS-04', 'customization', 'customization.draft.edit_content',
   'customization.draft.edit_content', 'تعديل مسودة الصفحات والمحتوى',
   'medium', 'direct', false, false, true, true),
  ('CUS-05', 'customization', 'customization.draft.delete',
   'customization.draft.delete', 'حذف مسودة التخصيص',
   'high', 'direct', true, false, true, true),
  ('CUS-06', 'customization', 'customization.review.submit',
   'customization.review.submit', 'إرسال التخصيص للمراجعة وتجميده ببصمة',
   'medium', 'direct', false, false, true, true),
  ('CUS-07', 'customization', 'customization.review.decide',
   'customization.review.decide', 'اعتماد أو رفض إصدار التخصيص',
   'high', 'direct', true, false, true, true),
  ('CUS-08', 'customization', 'customization.publish.execute',
   'customization.publish.execute', 'نشر إصدار معتمد',
   'high', 'direct', true, false, true, true),
  ('CUS-09', 'customization', 'customization.rollback.request',
   'customization.rollback.request', 'طلب استرجاع إصدار سابق',
   'medium', 'direct', false, false, true, true),
  ('CUS-10', 'customization', 'customization.rollback.decide',
   'customization.rollback.decide', 'اعتماد أو رفض طلب الاسترجاع',
   'high', 'direct', true, false, true, true),
  ('CUS-11', 'customization', 'customization.rollback.execute',
   'customization.rollback.execute', 'تنفيذ استرجاع معتمد',
   'high', 'direct', true, false, true, true),
  ('CUS-12', 'customization', 'customization.roles.manage',
   'customization.roles.manage', 'إسناد وإلغاء أدوار التخصيص',
   'high', 'direct', true, false, true, true),
  ('CUS-13', 'customization', 'customization.settings.manage',
   'customization.settings.manage', 'ضبط سياسات الفصل داخل الشركة',
   'high', 'direct', true, false, true, true),
  ('CUS-14', 'customization', 'customization.audit.view',
   'customization.audit.view', 'اطلاع سجل تدقيق تخصيص الشركة',
   'medium', 'direct', false, false, false, true),
  ('CUS-15', 'customization', 'customization.auth.modify',
   'customization.auth.modify', 'تعديل منطق المصادقة والأمان — محظور نهائيًا',
   'forbidden', 'forbidden', true, false, false, true)
on conflict (product_id, operation_key) do nothing;

-- سياسات اعتماد مرآة للافتراضي (نمط 177): direct للكل، forbidden للمحظورة.
insert into public.central_approval_policies
  (product_id, operation_id, decision, requires_step_up, ttl_hours, version)
select o.product_id, o.id, o.default_approval, false, 72, 1
  from public.central_operations o
 where o.product_id = 'customization'
   and not exists (select 1 from public.central_approval_policies p
                    where p.operation_id = o.id and p.is_active);

-- ربط الاستحقاق: مفتاح subdomain القائم مقيَّمًا على الشركة
-- (central_company_has_feature) لعمليات الكتابة/النشر فقط.
insert into public.central_entitlement_bindings
  (operation_id, entitlement_key, entitlement_source, subject_kind,
   evaluation, binding_group, notes)
select o.id, 'subdomain', 'plan_features', 'company',
       'company_has_feature', 0,
       '182: company customization is gated by the existing subdomain '
       'feature key evaluated on the company (contract decision).'
  from public.central_operations o
 where o.product_id = 'customization'
   and o.requires_entitlement
   and not exists (select 1 from public.central_entitlement_bindings b
                    where b.operation_id = o.id
                      and b.entitlement_key = 'subdomain'
                      and b.binding_group = 0);

-- حزم الأدوار الثمانية (DESIGN §3): الجمع اتحاد؛ المعدِّل لا يرسل ولا
-- يعتمد ولا ينشر؛ المعتمِد لا يعدّل ولا ينشر؛ الناشر لا يعتمد.
insert into public.customization_role_operations (role_key, operation_id)
select v.role_key, o.id
  from (values
    ('company_manager', 'customization.view'),
    ('company_manager', 'customization.preview'),
    ('company_manager', 'customization.draft.edit_identity'),
    ('company_manager', 'customization.draft.edit_content'),
    ('company_manager', 'customization.draft.delete'),
    ('company_manager', 'customization.review.submit'),
    ('company_manager', 'customization.review.decide'),
    ('company_manager', 'customization.publish.execute'),
    ('company_manager', 'customization.rollback.request'),
    ('company_manager', 'customization.rollback.decide'),
    ('company_manager', 'customization.rollback.execute'),
    ('company_manager', 'customization.roles.manage'),
    ('company_manager', 'customization.settings.manage'),
    ('company_manager', 'customization.audit.view'),
    ('designer', 'customization.view'),
    ('designer', 'customization.preview'),
    ('designer', 'customization.draft.edit_identity'),
    ('designer', 'customization.draft.delete'),
    ('content_editor', 'customization.view'),
    ('content_editor', 'customization.preview'),
    ('content_editor', 'customization.draft.edit_content'),
    ('content_editor', 'customization.draft.delete'),
    ('review_requester', 'customization.view'),
    ('review_requester', 'customization.preview'),
    ('review_requester', 'customization.review.submit'),
    ('reviewer', 'customization.view'),
    ('reviewer', 'customization.preview'),
    ('reviewer', 'customization.review.decide'),
    ('reviewer', 'customization.rollback.decide'),
    ('reviewer', 'customization.audit.view'),
    ('publisher', 'customization.view'),
    ('publisher', 'customization.preview'),
    ('publisher', 'customization.publish.execute'),
    ('rollback_manager', 'customization.view'),
    ('rollback_manager', 'customization.preview'),
    ('rollback_manager', 'customization.rollback.request'),
    ('rollback_manager', 'customization.rollback.execute'),
    ('observer', 'customization.view'),
    ('observer', 'customization.preview')
  ) as v(role_key, operation_key)
  join public.central_operations o
    on o.product_id = 'customization' and o.operation_key = v.operation_key
on conflict (role_key, operation_id) do nothing;

-- ============================================================================
-- 3) دوال مساعدة داخلية (لا تنفيذ لأي دور تطبيق)
-- ============================================================================

-- عضوية قائمة: مالك الشركة أو company_staff نشط فيها.
create or replace function public._customization_is_member(
  p_company_id uuid, p_user_id uuid)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select p_company_id is not null and p_user_id is not null and (
    exists (select 1 from public.companies c
             where c.id = p_company_id and c.user_id = p_user_id)
    or exists (select 1 from public.company_staff s
                where s.company_id = p_company_id
                  and s.user_id = p_user_id
                  and s.revoked_at is null));
$$;
revoke all on function public._customization_is_member(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public._customization_is_company_owner(
  p_company_id uuid, p_user_id uuid)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.companies c
                  where c.id = p_company_id and c.user_id = p_user_id);
$$;
revoke all on function public._customization_is_company_owner(uuid, uuid)
  from public, anon, authenticated, service_role;

-- عمليات المستخدم الفعلية داخل شركة (بلا استحقاق — الاستحقاق خطوة
-- central_authorize): مالك الشركة = الكل عدا forbidden؛ غيره = اتحاد
-- حزم أدواره النشطة + تجاوز مانح - تجاوز حاجب. غير العضو = لا شيء.
create or replace function public._customization_my_operations(
  p_company_id uuid, p_user_id uuid)
returns text[]
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_ops text[];
begin
  -- حارس تسريب: مستخدم مسجل لا يقرأ عمليات غيره (سياسات RLS تمرر
  -- auth.uid() نفسه؛ مسار التوكن service-role بلا uid يمر كما هو).
  if auth.uid() is not null and p_user_id is distinct from auth.uid() then
    return '{}'::text[];
  end if;
  if not public._customization_is_member(p_company_id, p_user_id) then
    return '{}'::text[];
  end if;
  if public._customization_is_company_owner(p_company_id, p_user_id) then
    select coalesce(array_agg(o.operation_key order by o.operation_key), '{}')
      into v_ops
      from public.central_operations o
     where o.product_id = 'customization'
       and o.default_approval <> 'forbidden'
       and o.enabled;
    return v_ops;
  end if;
  select coalesce(array_agg(distinct op_key order by op_key), '{}')
    into v_ops
    from (
      select o.operation_key as op_key
        from public.customization_role_assignments a
        join public.customization_role_operations ro on ro.role_key = a.role_key
        join public.central_operations o on o.id = ro.operation_id
       where a.company_id = p_company_id and a.user_id = p_user_id
         and a.revoked_at is null
         and (a.expires_at is null or a.expires_at > now())
         and o.product_id = 'customization'
         and o.default_approval <> 'forbidden' and o.enabled
      union
      select o.operation_key
        from public.customization_user_operation_overrides ov
        join public.central_operations o on o.id = ov.operation_id
       where ov.company_id = p_company_id and ov.user_id = p_user_id
         and ov.allowed
         and o.product_id = 'customization'
         and o.default_approval <> 'forbidden' and o.enabled
    ) granted
   where op_key not in (
      select o.operation_key
        from public.customization_user_operation_overrides ov
        join public.central_operations o on o.id = ov.operation_id
       where ov.company_id = p_company_id and ov.user_id = p_user_id
         and not ov.allowed);
  return v_ops;
end $$;
revoke all on function public._customization_my_operations(uuid, uuid)
  from public, anon, service_role;
-- تنفيذ authenticated لازم لتقييم سياسات RLS؛ الحارس أعلاه يقيّده بعمليات
-- المستدعي نفسه فقط.
grant execute on function public._customization_my_operations(uuid, uuid)
  to authenticated;

-- بوابة فرع الشركة داخل central_authorize_internal: عضوية قائمة + منح
-- (دور نشط أو تجاوز مانح أو ملكية) بلا تجاوز حاجب. forbidden لا يمر أبدًا.
create or replace function public._customization_company_role_grant(
  p_actor uuid, p_company_id uuid, p_operation_id uuid)
returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_op_key text;
begin
  if p_actor is null or p_company_id is null or p_operation_id is null then
    return false;
  end if;
  select o.operation_key into v_op_key
    from public.central_operations o
   where o.id = p_operation_id
     and o.product_id = 'customization'
     and o.default_approval <> 'forbidden'
     and o.enabled;
  if v_op_key is null then
    return false;
  end if;
  return v_op_key = any(public._customization_my_operations(p_company_id, p_actor));
end $$;
revoke all on function public._customization_company_role_grant(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- فحص عملية داخل RPC: هوية صريحة أولًا (central_require يتجاوز عند غياب
-- uid — لا نعتمد عليه)، ثم نقطة الفرض المركزية الواحدة بموضوع شركة فقط.
create or replace function public._customization_require(
  p_company_id uuid, p_operation_key text,
  p_resource_kind text default null, p_resource_id text default null)
returns uuid
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null then
    raise exception 'يجب تسجيل الدخول لتنفيذ هذا الإجراء'
      using errcode = '42501', hint = 'not_authenticated';
  end if;
  if p_company_id is null
     or not exists (select 1 from public.companies c where c.id = p_company_id) then
    raise exception 'الشركة غير موجودة'
      using errcode = 'P0002', hint = 'company_not_found';
  end if;
  perform public.central_require('customization', p_operation_key,
    jsonb_build_object(
      'subject_company_id', p_company_id,
      'resource_kind', p_resource_kind,
      'resource_id', p_resource_id));
  return v_actor;
end $$;
revoke all on function public._customization_require(uuid, text, text, text)
  from public, anon, authenticated, service_role;

-- صف حالة كسول + قفل صف (نقطة تزامن النشر/الاسترجاع/الإرسال).
create or replace function public._customization_lock_state(p_company_id uuid)
returns public.company_customization_state
language plpgsql security definer set search_path to 'public' as $$
declare
  v_state public.company_customization_state;
begin
  insert into public.company_customization_state (company_id)
  values (p_company_id)
  on conflict (company_id) do nothing;
  select * into v_state
    from public.company_customization_state
   where company_id = p_company_id
   for update;
  return v_state;
end $$;
revoke all on function public._customization_lock_state(uuid)
  from public, anon, authenticated, service_role;

-- تدقيق المجال + مرآة central_audit_log في نفس المعاملة. فشل أيٍّ منهما
-- يُفشل العملية كلها (لا حدث بلا تدقيق).
create or replace function public._customization_audit(
  p_company_id uuid, p_actor uuid, p_event_type text, p_operation_key text,
  p_entity_type text, p_entity_id uuid, p_version_id uuid,
  p_before_hash text, p_after_hash text, p_reason text,
  p_context jsonb default '{}'::jsonb)
returns void
language plpgsql security definer set search_path to 'public' as $$
begin
  insert into public.company_customization_audit
    (company_id, actor_id, event_type, operation_key, entity_type, entity_id,
     version_id, before_hash, after_hash, reason, context)
  values
    (p_company_id, p_actor, p_event_type, p_operation_key, p_entity_type,
     p_entity_id, p_version_id, p_before_hash, p_after_hash, p_reason,
     coalesce(p_context, '{}'::jsonb));
  perform public.central_audit_write(
    p_event_type, 'customization', p_operation_key, p_actor,
    null, p_company_id, null, null, null, null, null, null,
    'allow', p_event_type,
    case when p_before_hash is null then null
         else jsonb_build_object('content_hash', p_before_hash) end,
    case when p_after_hash is null then null
         else jsonb_build_object('content_hash', p_after_hash) end,
    coalesce(p_context, '{}'::jsonb)
      || jsonb_build_object('entity_type', p_entity_type,
                            'entity_id', p_entity_id,
                            'version_id', p_version_id,
                            'reason', p_reason),
    false, 'governance');
end $$;
revoke all on function public._customization_audit(uuid,uuid,text,text,text,uuid,uuid,text,text,text,jsonb)
  from public, anon, authenticated, service_role;

-- انتهاء كسول لطلبات الاعتماد/الاسترجاع المعلّقة بعد 72 ساعة (يُستدعى
-- داخل RPCs تحت قفل state؛ لا اعتماد ولا رفض ضمني، ولا تجديد تلقائي).
create or replace function public._customization_expire_pending(p_company_id uuid)
returns void
language plpgsql security definer set search_path to 'public' as $$
declare
  r record;
begin
  for r in
    select a.id, a.version_id, a.content_hash
      from public.company_customization_approval_requests a
     where a.company_id = p_company_id
       and a.status = 'pending' and a.expires_at <= now()
     for update
  loop
    update public.company_customization_approval_requests
       set status = 'expired' where id = r.id;
    update public.company_customization_versions
       set status = 'expired', updated_at = now()
     where id = r.version_id and status = 'in_review';
    perform public._customization_audit(
      p_company_id, null, 'approval.expired', 'customization.review.decide',
      'approval_request', r.id, r.version_id, r.content_hash, r.content_hash,
      'انتهت مهلة الاعتماد (72 ساعة) دون قرار', '{}'::jsonb);
  end loop;
  for r in
    select rb.id, rb.target_version_id, rb.target_content_hash
      from public.company_customization_rollback_operations rb
     where rb.company_id = p_company_id
       and rb.status = 'awaiting_rollback_approval'
       and rb.expires_at <= now()
     for update
  loop
    update public.company_customization_rollback_operations
       set status = 'rollback_expired', error_code = 'approval_expired',
           finished_at = now()
     where id = r.id;
    perform public._customization_audit(
      p_company_id, null, 'rollback.expired', 'customization.rollback.decide',
      'rollback_operation', r.id, r.target_version_id,
      r.target_content_hash, r.target_content_hash,
      'انتهت مهلة اعتماد الاسترجاع (72 ساعة) دون قرار', '{}'::jsonb);
  end loop;
end $$;
revoke all on function public._customization_expire_pending(uuid)
  from public, anon, authenticated, service_role;

-- ── تحقق JSON v1: متساهل للمسودة، صارم عند الإرسال/النشر ─────────────────────
-- تباين WCAG مبسط: luminance نسبية وcontrast ضد الأبيض >= 3.0.
create or replace function public._customization_contrast_vs_white(p_hex text)
returns numeric
language plpgsql immutable set search_path to 'public' as $$
declare
  v_r numeric; v_g numeric; v_b numeric; v_l numeric;
  v_chan numeric;
  v_lin numeric[] := '{}';
  i int;
begin
  if p_hex is null or p_hex !~ '^#[0-9a-fA-F]{6}$' then
    return null;
  end if;
  for i in 0..2 loop
    v_chan := ('x' || substr(p_hex, 2 + i * 2, 2))::bit(8)::int / 255.0;
    if v_chan <= 0.03928 then
      v_lin := v_lin || (v_chan / 12.92);
    else
      v_lin := v_lin || power((v_chan + 0.055) / 1.055, 2.4);
    end if;
  end loop;
  v_r := v_lin[1]; v_g := v_lin[2]; v_b := v_lin[3];
  v_l := 0.2126 * v_r + 0.7152 * v_g + 0.0722 * v_b;
  return 1.05 / (v_l + 0.05);
end $$;
revoke all on function public._customization_contrast_vs_white(text)
  from public, anon, authenticated, service_role;

create or replace function public._customization_validate_content(
  p_company_id uuid, p_content jsonb, p_strict boolean)
returns void
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_key text;
  v_section jsonb;
  v_text text;
  v_asset_id uuid;
  v_contrast numeric;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then
    raise exception 'محتوى التخصيص يجب أن يكون كائن JSON'
      using errcode = '22023', hint = 'invalid_content';
  end if;
  if octet_length(p_content::text) > 262144 then
    raise exception 'وثيقة التخصيص تتجاوز الحد الأقصى 256KiB'
      using errcode = '22023', hint = 'content_too_large';
  end if;
  -- مفاتيح بيضاء عليا دائمًا (لا HTML/CSS/JS حر بأي اسم).
  for v_key in select jsonb_object_keys(p_content) loop
    if v_key not in ('schema_version','identity','tokens','login') then
      raise exception 'مفتاح غير مسموح في محتوى التخصيص: %', v_key
        using errcode = '22023', hint = 'unknown_key';
    end if;
  end loop;
  if p_content ? 'schema_version'
     and (p_content -> 'schema_version') is distinct from '1'::jsonb then
    raise exception 'إصدار مخطط التخصيص المدعوم هو schema_version = 1 فقط'
      using errcode = '22023', hint = 'unsupported_schema_version';
  end if;
  if p_strict and not (p_content ? 'schema_version') then
    raise exception 'schema_version مطلوب عند الإرسال للمراجعة'
      using errcode = '22023', hint = 'unsupported_schema_version';
  end if;

  -- identity: display_name <= 80، أصول شعار/أيقونة اختيارية.
  v_section := p_content -> 'identity';
  if v_section is not null and jsonb_typeof(v_section) <> 'object' then
    raise exception 'قسم identity يجب أن يكون كائنًا'
      using errcode = '22023', hint = 'invalid_content';
  end if;
  if v_section is not null then
    for v_key in select jsonb_object_keys(v_section) loop
      if v_key not in ('display_name','logo_asset_id','favicon_asset_id') then
        raise exception 'مفتاح غير مسموح في identity: %', v_key
          using errcode = '22023', hint = 'unknown_key';
      end if;
    end loop;
    if v_section ? 'display_name'
       and jsonb_typeof(v_section -> 'display_name') <> 'string' then
      raise exception 'display_name يجب أن يكون نصًا'
        using errcode = '22023', hint = 'invalid_content';
    end if;
    v_text := v_section ->> 'display_name';
    if v_text is not null and length(v_text) > 80 then
      raise exception 'اسم العرض display_name يتجاوز 80 حرفًا'
        using errcode = '22023', hint = 'display_name_too_long';
    end if;
    if p_strict and nullif(btrim(coalesce(v_text, '')), '') is null then
      raise exception 'اسم العرض display_name مطلوب عند الإرسال للمراجعة'
        using errcode = '22023', hint = 'display_name_required';
    end if;
    -- أصول: عند الصرامة يجب أن تكون أصلًا جاهزًا لنفس الشركة والنوع.
    foreach v_key in array array['logo_asset_id','favicon_asset_id'] loop
      if v_section ? v_key
         and jsonb_typeof(v_section -> v_key) not in ('string','null') then
        raise exception '% يجب أن يكون معرّف أصل أو null', v_key
          using errcode = '22023', hint = 'invalid_asset';
      end if;
      v_text := v_section ->> v_key;
      if v_text is not null then
        begin
          v_asset_id := v_text::uuid;
        exception when others then
          raise exception '% ليس معرّفًا صالحًا', v_key
            using errcode = '22023', hint = 'invalid_asset';
        end;
        if p_strict and not exists (
             select 1 from public.company_customization_assets a
              where a.id = v_asset_id and a.company_id = p_company_id
                and a.status = 'ready'
                and a.kind = case v_key when 'logo_asset_id' then 'logo'
                                        else 'favicon' end) then
          raise exception 'الأصل المشار إليه في % غير موجود أو غير جاهز لهذه الشركة', v_key
            using errcode = '22023', hint = 'invalid_asset';
        end if;
      end if;
    end loop;
  elsif p_strict then
    raise exception 'قسم identity مطلوب عند الإرسال للمراجعة'
      using errcode = '22023', hint = 'invalid_content';
  end if;

  -- tokens: primary/accent ألوان #rrggbb صارمة + تباين ضد الأبيض >= 3.0.
  v_section := p_content -> 'tokens';
  if v_section is not null and jsonb_typeof(v_section) <> 'object' then
    raise exception 'قسم tokens يجب أن يكون كائنًا'
      using errcode = '22023', hint = 'invalid_content';
  end if;
  if v_section is not null then
    for v_key in select jsonb_object_keys(v_section) loop
      if v_key not in ('primary','accent') then
        raise exception 'مفتاح غير مسموح في tokens: %', v_key
          using errcode = '22023', hint = 'unknown_key';
      end if;
    end loop;
    foreach v_key in array array['primary','accent'] loop
      v_text := v_section ->> v_key;
      if v_text is not null and v_text !~ '^#[0-9a-fA-F]{6}$' then
        raise exception 'لون tokens.% يجب أن يكون بصيغة #rrggbb صارمة', v_key
          using errcode = '22023', hint = 'invalid_color';
      end if;
      if p_strict then
        if v_text is null then
          raise exception 'لون tokens.% مطلوب عند الإرسال للمراجعة', v_key
            using errcode = '22023', hint = 'invalid_color';
        end if;
        v_contrast := public._customization_contrast_vs_white(v_text);
        if v_contrast is null or v_contrast < 3.0 then
          raise exception 'تباين لون tokens.% ضد الأبيض أقل من 3.0 (contrast guard)', v_key
            using errcode = '22023', hint = 'contrast_too_low',
                  detail = 'contrast=' || coalesce(round(v_contrast, 2)::text, 'null');
        end if;
      end if;
    end loop;
  elsif p_strict then
    raise exception 'قسم tokens مطلوب عند الإرسال للمراجعة'
      using errcode = '22023', hint = 'invalid_content';
  end if;

  -- login: welcome_title <= 120، welcome_text <= 500.
  v_section := p_content -> 'login';
  if v_section is not null and jsonb_typeof(v_section) <> 'object' then
    raise exception 'قسم login يجب أن يكون كائنًا'
      using errcode = '22023', hint = 'invalid_content';
  end if;
  if v_section is not null then
    for v_key in select jsonb_object_keys(v_section) loop
      if v_key not in ('welcome_title','welcome_text') then
        raise exception 'مفتاح غير مسموح في login: %', v_key
          using errcode = '22023', hint = 'unknown_key';
      end if;
    end loop;
    if v_section ? 'welcome_title'
       and jsonb_typeof(v_section -> 'welcome_title') <> 'string' then
      raise exception 'welcome_title يجب أن يكون نصًا'
        using errcode = '22023', hint = 'invalid_content';
    end if;
    if length(coalesce(v_section ->> 'welcome_title', '')) > 120 then
      raise exception 'عنوان الترحيب welcome_title يتجاوز 120 حرفًا'
        using errcode = '22023', hint = 'welcome_title_too_long';
    end if;
    if v_section ? 'welcome_text'
       and jsonb_typeof(v_section -> 'welcome_text') <> 'string' then
      raise exception 'welcome_text يجب أن يكون نصًا'
        using errcode = '22023', hint = 'invalid_content';
    end if;
    if length(coalesce(v_section ->> 'welcome_text', '')) > 500 then
      raise exception 'نص الترحيب welcome_text يتجاوز 500 حرف'
        using errcode = '22023', hint = 'welcome_text_too_long';
    end if;
  end if;

  -- أحرف تجاوز اتجاه النص (bidi overrides) ممنوعة في كل النصوص عند الصرامة.
  if p_strict and p_content::text ~ '[\u202a-\u202e\u2066-\u2069]' then
    raise exception 'يحتوي المحتوى على أحرف تحكم في اتجاه النص غير مسموحة'
      using errcode = '22023', hint = 'bidi_control_chars';
  end if;
end $$;
revoke all on function public._customization_validate_content(uuid, jsonb, boolean)
  from public, anon, authenticated, service_role;

-- ============================================================================
-- 4) حرّاس الجداول (triggers)
-- ============================================================================

create or replace function public._customization_touch_updated_at()
returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  new.updated_at := now();
  return new;
end $$;
revoke all on function public._customization_touch_updated_at()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_company_customization_state_touch
  on public.company_customization_state;
create trigger trg_company_customization_state_touch
  before update on public.company_customization_state
  for each row execute function public._customization_touch_updated_at();

drop trigger if exists trg_company_customization_drafts_touch
  on public.company_customization_drafts;
create trigger trg_company_customization_drafts_touch
  before update on public.company_customization_drafts
  for each row execute function public._customization_touch_updated_at();

-- ثبات الإصدار: المحتوى/البصمة/الهوية لا تتغير، والحذف ممنوع نهائيًا.
create or replace function public._customization_version_immutable()
returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'إصدارات التخصيص لا تُحذف أبدًا (التاريخ خطي)'
      using errcode = '42501', hint = 'version_immutable';
  end if;
  if new.company_id is distinct from old.company_id
     or new.version_no is distinct from old.version_no
     or new.schema_version is distinct from old.schema_version
     or new.content is distinct from old.content
     or new.content_hash is distinct from old.content_hash
     or new.origin is distinct from old.origin
     or new.author_id is distinct from old.author_id
     or new.submitted_by is distinct from old.submitted_by
     or new.based_on_version_id is distinct from old.based_on_version_id
     or new.source_version_id is distinct from old.source_version_id then
    raise exception 'إصدار التخصيص ثابت بعد إنشائه؛ أي تعديل مسودة وإصدار جديد'
      using errcode = '42501', hint = 'version_immutable';
  end if;
  return new;
end $$;
revoke all on function public._customization_version_immutable()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_company_customization_versions_immutable
  on public.company_customization_versions;
create trigger trg_company_customization_versions_immutable
  before update or delete on public.company_customization_versions
  for each row execute function public._customization_version_immutable();

-- منع الاعتماد الذاتي طبقة trigger: المقرِّر لا يكون مؤلّف الإصدار ولا
-- مرسِله (قيد الجدول يغطي الطالب، وRPC يعيد الفحص كله).
create or replace function public._customization_approval_self_guard()
returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare
  v_author uuid;
  v_submitter uuid;
begin
  if new.decided_by is not null then
    select v.author_id, v.submitted_by into v_author, v_submitter
      from public.company_customization_versions v
     where v.id = new.version_id and v.company_id = new.company_id;
    if new.decided_by = v_author or new.decided_by = v_submitter
       or new.decided_by = new.requested_by then
      raise exception 'منع الاعتماد الذاتي: لا يمكن للمؤلّف أو المرسِل اعتماد إصداره بنفسه (self-approval forbidden)'
        using errcode = '42501', hint = 'self_approval_forbidden';
    end if;
  end if;
  return new;
end $$;
revoke all on function public._customization_approval_self_guard()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_company_customization_approval_self_guard
  on public.company_customization_approval_requests;
create trigger trg_company_customization_approval_self_guard
  before insert or update on public.company_customization_approval_requests
  for each row execute function public._customization_approval_self_guard();

-- append-only للتدقيق وأحداث الأدوار (يمسك حتى service_role).
create or replace function public._customization_append_only_guard()
returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  raise exception 'سجل % إلحاقي فقط: التعديل والحذف ممنوعان', tg_table_name
    using errcode = '42501', hint = 'append_only';
end $$;
revoke all on function public._customization_append_only_guard()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_company_customization_audit_append_only
  on public.company_customization_audit;
create trigger trg_company_customization_audit_append_only
  before update or delete on public.company_customization_audit
  for each row execute function public._customization_append_only_guard();
drop trigger if exists trg_company_customization_audit_no_truncate
  on public.company_customization_audit;
create trigger trg_company_customization_audit_no_truncate
  before truncate on public.company_customization_audit
  for each statement execute function public._customization_append_only_guard();

drop trigger if exists trg_customization_role_events_append_only
  on public.customization_role_events;
create trigger trg_customization_role_events_append_only
  before update or delete on public.customization_role_events
  for each row execute function public._customization_append_only_guard();
drop trigger if exists trg_customization_role_events_no_truncate
  on public.customization_role_events;
create trigger trg_customization_role_events_no_truncate
  before truncate on public.customization_role_events
  for each statement execute function public._customization_append_only_guard();

-- أهلية إسناد الدور طبقة trigger: مالك الشركة أو موظف نشط فقط.
create or replace function public._customization_assignment_guard()
returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'INSERT'
     and not public._customization_is_member(new.company_id, new.user_id) then
    raise exception 'لا يُسند دور تخصيص إلا لمالك الشركة أو موظف نشط فيها'
      using errcode = '42501', hint = 'not_company_member';
  end if;
  if tg_op = 'UPDATE' and old.revoked_at is not null
     and new.revoked_at is null then
    raise exception 'إسناد دور ملغى لا يعود؛ أنشئ إسنادًا جديدًا'
      using errcode = '42501', hint = 'assignment_revoked';
  end if;
  return new;
end $$;
revoke all on function public._customization_assignment_guard()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_customization_role_assignments_guard
  on public.customization_role_assignments;
create trigger trg_customization_role_assignments_guard
  before insert or update on public.customization_role_assignments
  for each row execute function public._customization_assignment_guard();

-- التجاوز الفردي وحزم الأدوار لا تمنح forbidden/معطّلة أبدًا.
create or replace function public._customization_grant_guard()
returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare
  v_op public.central_operations;
begin
  select * into v_op from public.central_operations where id = new.operation_id;
  if v_op.id is null or v_op.product_id <> 'customization' then
    raise exception 'عملية التخصيص غير موجودة'
      using errcode = '22023', hint = 'operation_not_found';
  end if;
  if v_op.default_approval = 'forbidden' or not v_op.enabled then
    raise exception 'لا يمكن منح عملية محظورة أو معطّلة من عمليات التخصيص'
      using errcode = '42501', hint = 'forbidden_operation';
  end if;
  return new;
end $$;
revoke all on function public._customization_grant_guard()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_customization_overrides_guard
  on public.customization_user_operation_overrides;
create trigger trg_customization_overrides_guard
  before insert or update on public.customization_user_operation_overrides
  for each row execute function public._customization_grant_guard();

drop trigger if exists trg_customization_role_operations_guard
  on public.customization_role_operations;
create trigger trg_customization_role_operations_guard
  before insert or update on public.customization_role_operations
  for each row execute function public._customization_grant_guard();

-- ============================================================================
-- 5) RLS: anon بلا سياسات إطلاقًا؛ قراءة الأعضاء بشرط عملية view/audit؛
--    كل كتابة عبر RPC فقط (لا صلاحيات كتابة مباشرة لأي دور تطبيق).
-- ============================================================================

alter table public.company_customization_state enable row level security;
alter table public.company_customization_drafts enable row level security;
alter table public.company_customization_versions enable row level security;
alter table public.company_customization_approval_requests enable row level security;
alter table public.company_customization_publish_operations enable row level security;
alter table public.company_customization_publish_steps enable row level security;
alter table public.company_customization_rollback_operations enable row level security;
alter table public.company_customization_assets enable row level security;
alter table public.company_customization_version_assets enable row level security;
alter table public.company_customization_audit enable row level security;
alter table public.company_customization_preview_tokens enable row level security;
alter table public.customization_role_assignments enable row level security;
alter table public.customization_role_operations enable row level security;
alter table public.customization_user_operation_overrides enable row level security;
alter table public.customization_role_events enable row level security;

-- سحب كل شيء أولًا ثم منح قراءة مقيدة بالسياسات أدناه.
revoke all on table public.company_customization_state from public, anon, authenticated;
revoke all on table public.company_customization_drafts from public, anon, authenticated;
revoke all on table public.company_customization_versions from public, anon, authenticated;
revoke all on table public.company_customization_approval_requests from public, anon, authenticated;
revoke all on table public.company_customization_publish_operations from public, anon, authenticated;
revoke all on table public.company_customization_publish_steps from public, anon, authenticated;
revoke all on table public.company_customization_rollback_operations from public, anon, authenticated;
revoke all on table public.company_customization_assets from public, anon, authenticated;
revoke all on table public.company_customization_version_assets from public, anon, authenticated;
revoke all on table public.company_customization_audit from public, anon, authenticated;
revoke all on table public.company_customization_preview_tokens from public, anon, authenticated;
revoke all on table public.customization_role_assignments from public, anon, authenticated;
revoke all on table public.customization_role_operations from public, anon, authenticated;
revoke all on table public.customization_user_operation_overrides from public, anon, authenticated;
revoke all on table public.customization_role_events from public, anon, authenticated;
-- التدقيق append-only حتى من service_role مباشرة (الكتابة عبر RPC definer).
revoke insert, update, delete, truncate on table public.company_customization_audit from service_role;
revoke insert, update, delete, truncate on table public.customization_role_events from service_role;

grant select on table public.company_customization_state to authenticated;
grant select on table public.company_customization_drafts to authenticated;
grant select on table public.company_customization_versions to authenticated;
grant select on table public.company_customization_approval_requests to authenticated;
grant select on table public.company_customization_publish_operations to authenticated;
grant select on table public.company_customization_publish_steps to authenticated;
grant select on table public.company_customization_rollback_operations to authenticated;
grant select on table public.company_customization_assets to authenticated;
grant select on table public.company_customization_version_assets to authenticated;
grant select on table public.company_customization_audit to authenticated;
grant select on table public.customization_role_assignments to authenticated;
grant select on table public.customization_role_operations to authenticated;
grant select on table public.customization_user_operation_overrides to authenticated;
grant select on table public.customization_role_events to authenticated;
-- preview_tokens: لا منح قراءة إطلاقًا (هاشات رموز لا تخرج).

-- سياسات قراءة: عملية customization.view داخل نفس الشركة شرط.
drop policy if exists company_customization_state_read on public.company_customization_state;
create policy company_customization_state_read
  on public.company_customization_state for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_drafts_read on public.company_customization_drafts;
create policy company_customization_drafts_read
  on public.company_customization_drafts for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_versions_read on public.company_customization_versions;
create policy company_customization_versions_read
  on public.company_customization_versions for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_approvals_read on public.company_customization_approval_requests;
create policy company_customization_approvals_read
  on public.company_customization_approval_requests for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_publish_ops_read on public.company_customization_publish_operations;
create policy company_customization_publish_ops_read
  on public.company_customization_publish_operations for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_publish_steps_read on public.company_customization_publish_steps;
create policy company_customization_publish_steps_read
  on public.company_customization_publish_steps for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_rollback_ops_read on public.company_customization_rollback_operations;
create policy company_customization_rollback_ops_read
  on public.company_customization_rollback_operations for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_assets_read on public.company_customization_assets;
create policy company_customization_assets_read
  on public.company_customization_assets for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_version_assets_read on public.company_customization_version_assets;
create policy company_customization_version_assets_read
  on public.company_customization_version_assets for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists company_customization_audit_read on public.company_customization_audit;
create policy company_customization_audit_read
  on public.company_customization_audit for select to authenticated
  using ('customization.audit.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists customization_role_assignments_read on public.customization_role_assignments;
create policy customization_role_assignments_read
  on public.customization_role_assignments for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists customization_user_operation_overrides_read on public.customization_user_operation_overrides;
create policy customization_user_operation_overrides_read
  on public.customization_user_operation_overrides for select to authenticated
  using ('customization.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

drop policy if exists customization_role_events_read on public.customization_role_events;
create policy customization_role_events_read
  on public.customization_role_events for select to authenticated
  using ('customization.audit.view' = any(
           public._customization_my_operations(company_id, auth.uid())));

-- حزم الأدوار مرجع عام داخل التطبيق (لا بيانات شركة فيها).
drop policy if exists customization_role_operations_read on public.customization_role_operations;
create policy customization_role_operations_read
  on public.customization_role_operations for select to authenticated
  using (true);

-- ============================================================================
-- 6) فرع الشركة داخل central_authorize_internal
--    الدالة التالية نسخة حرفية من جسم 177 الحي مع ثلاثة تعديلات معلّمة
--    بـ [182] فقط:
--      أ) مسار «الموضوع هو الذات» لا ينطبق على منتج customization أبدًا.
--      ب) فرع company_role قبل خطوة التفويضات: إسناد نشط/تجاوز مانح/ملكية
--         بلا تجاوز حاجب + عضوية قائمة -> يمر لخطوة الاستحقاق؛ اعتماد
--         المجال يغني عن الاعتماد المركزي فلا approval_required ولا
--         step-up من السياسة لهذا الفرع؛ forbidden رفض صلب قبل الفرع.
--      ج) سبب السماح company_role وعلم company_role في سياق التدقيق.
--    فشل الفرع لا يرفض: يسقط لمسار التفويضات القائم (دعم طاقم المنصة
--    بنطاق شركة مثبّت)، ومالك المنصة بمساره السريع كما هو.
-- ============================================================================

create or replace function public.central_authorize_internal(
  p_actor uuid, p_product text, p_action text, p_context jsonb,
  p_via_token boolean default false, p_token_delegation_id uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_subject_user uuid := public.central_uuid_or_null(v_ctx ->> 'subject_user_id');
  v_subject_company uuid := public.central_uuid_or_null(v_ctx ->> 'subject_company_id');
  v_subject_channel text := nullif(v_ctx ->> 'subject_channel_id', '');
  v_subject_landlord uuid := public.central_uuid_or_null(v_ctx ->> 'subject_landlord_id');
  v_subject_connection text := nullif(v_ctx ->> 'subject_connection_id', '');
  v_resource_kind text := nullif(v_ctx ->> 'resource_kind', '');
  v_resource_id text := nullif(v_ctx ->> 'resource_id', '');
  v_product public.central_products;
  v_op public.central_operations;
  v_policy jsonb;
  v_ent jsonb;
  v_decision text; v_reason text; v_allowed boolean := false;
  v_delegation_id uuid; v_approval_required boolean := false;
  v_step_up_required boolean := false; v_hard boolean := false;
  v_match record; v_best_rank int := -1; v_any_delegation boolean := false;
  v_scope_ok boolean; v_existing_request uuid;
  v_company_role boolean := false;  -- [182] company customization branch
begin
  -- Step 1: identity (JWT only; body.user_id is never identity, D-11).
  if p_actor is null then
    v_decision := 'deny'; v_reason := 'identity_invalid'; v_hard := true;
  elsif coalesce(public.is_banned(p_actor), false) then
    v_decision := 'deny'; v_reason := 'account_banned'; v_hard := true;
  elsif p_actor = auth.uid() and not coalesce(public.account_is_active(), false) then
    -- account_is_active() evaluates the caller; for token re-checks the actor
    -- IS the caller, so this branch covers both paths.
    v_decision := 'deny'; v_reason := 'identity_invalid'; v_hard := true;
  end if;

  if v_decision is null then
    select * into v_product from public.central_products where product_id = p_product;
    select * into v_op from public.central_operations
     where product_id = p_product and operation_key = p_action;
    if v_product.product_id is null or v_op.id is null then
      v_decision := 'deny'; v_reason := 'operation_not_found'; v_hard := true;
    elsif v_product.status in ('suspended', 'no_own_auth_model', 'deprecated') then
      v_decision := 'deny'; v_reason := 'product_suspended'; v_hard := true;
    elsif v_op.default_approval = 'forbidden' then
      v_decision := 'deny'; v_reason := 'forbidden'; v_hard := true;
    elsif not v_op.enabled then
      v_decision := 'deny'; v_reason := 'operation_disabled'; v_hard := true;
    end if;
  end if;

  -- Step 2: owner fast path (no delegation rows). Critical ops still need a
  -- fresh step-up; forbidden/disabled/suspended already denied above.
  if v_decision is null and public.central_is_owner_user(p_actor) then
    v_policy := public.central_policy_resolve(v_op.id);
    if coalesce((v_policy ->> 'requires_step_up')::boolean, false)
       and v_op.sensitivity = 'critical'
       and not coalesce(public.step_up_fresh(), false) then
      v_decision := 'step_up_required'; v_reason := 'step_up_required';
      v_step_up_required := true;
    else
      v_decision := 'allow'; v_reason := 'owner'; v_allowed := true;
    end if;
  end if;

  -- Self-subject fast path: acting on your own account is governed by the
  -- existing product gates (RLS, entitlement, account gate); central
  -- delegations govern acting for OTHERS. Documented compatibility rule.
  -- [182] self-subject fast path never applies to customization:
  -- the subject is a company, and company roles govern (audit-2 §2.4.5).
  if v_decision is null and p_product <> 'customization'
     and v_subject_user is not null and v_subject_user = p_actor then
    v_decision := 'allow'; v_reason := 'self_subject'; v_allowed := true;
  end if;

  if v_decision is null then
    v_policy := public.central_policy_resolve(v_op.id);
    if (v_policy ->> 'decision') = 'forbidden' then
      v_decision := 'deny'; v_reason := 'forbidden'; v_hard := true;
    end if;
  end if;

  -- [182] Company branch (customization only), before delegations: an
  -- active company role assignment / granting override / company ownership,
  -- with no blocking override and live company membership, passes to the
  -- entitlement step. Domain approval (version tables) replaces central
  -- approval, so this branch never yields approval_required or step-up
  -- from policy (rank pinned to direct). Forbidden already hard-denied
  -- above. Branch failure falls through to delegations (platform support).
  if v_decision is null and p_product = 'customization'
     and v_subject_company is not null
     and public._customization_company_role_grant(
           p_actor, v_subject_company, v_op.id) then
    v_company_role := true;
    v_any_delegation := true;
    v_best_rank := 1;
  end if;

  -- Steps 3-5: live delegations + revocations + scope, most-restrictive wins.
  if v_decision is null and not v_company_role then
    for v_match in
      select d.id as delegation_id, d.approval_mode, d.ends_at, g.id as grant_id
        from public.central_delegations d
        join public.central_grants g on g.delegation_id = d.id and g.revoked_at is null
       where d.grantee_id = p_actor
         and d.product_id = p_product
         and g.operation_id = v_op.id
         and (p_token_delegation_id is null or d.id = p_token_delegation_id)
         and public.central_delegation_live(d.id)
         and not exists (select 1 from public.central_revocations r
                          where r.target_type = 'grant' and r.target_id = g.id
                            and r.revoked_at <= now())
       order by d.ends_at nulls last, d.created_at
    loop
      -- Scope match: every pinned scope dimension must equal the context
      -- subject; a pinned dimension with no context value mismatches.
      select (d.scope_company_id is null or d.scope_company_id = v_subject_company)
         and (d.scope_channel_id is null or d.scope_channel_id = v_subject_channel)
         and (d.scope_landlord_id is null or d.scope_landlord_id = v_subject_landlord)
         and (d.scope_connection_id is null or d.scope_connection_id = v_subject_connection)
         and (d.scope_resource_kind is null
              or (d.scope_resource_kind = v_resource_kind and d.scope_resource_id = v_resource_id))
         and public.central_scope_hash(public.central_delegation_scope(d.id)) = d.scope_hash
        into v_scope_ok
        from public.central_delegations d where d.id = v_match.delegation_id;
      if not coalesce(v_scope_ok, false) then
        continue;
      end if;
      v_any_delegation := true;
      declare
        v_rank int := (v_policy ->> 'rank')::int;
      begin
        if v_match.approval_mode = 'approval_required' then
          v_rank := greatest(v_rank, 2);  -- delegation may only tighten (§6)
        end if;
        if v_rank > v_best_rank then
          v_best_rank := v_rank;
          v_delegation_id := v_match.delegation_id;
        end if;
      end;
    end loop;

    if not v_any_delegation then
      v_decision := 'deny';
      -- Distinguish revoked/suspended from never-granted for the audit trail.
      if exists (select 1 from public.central_delegations d
                  join public.central_grants g on g.delegation_id = d.id
                 where d.grantee_id = p_actor and d.product_id = p_product
                   and g.operation_id = v_op.id
                   and (d.status in ('suspended','revoked') or g.revoked_at is not null
                        or exists (select 1 from public.central_revocations r
                                    where r.revoked_at <= now()
                                      and ((r.target_type = 'delegation' and r.target_id = d.id)
                                        or (r.target_type = 'grant' and r.target_id = g.id))))) then
        v_reason := 'revoked';
      else
        v_reason := 'grant_not_found';
      end if;
    end if;
  end if;

  -- Step 6: entitlement of the SUBJECT (grant never creates entitlement).
  if v_decision is null then
    v_ent := public.central_entitlement_check(v_op.id, v_subject_user,
                                              v_subject_company, v_subject_landlord);
    if not coalesce((v_ent ->> 'ok')::boolean, false) then
      v_decision := 'deny'; v_reason := 'entitlement_denied';
    end if;
  end if;

  -- Steps 7-8: approval policy + step-up.
  if v_decision is null then
    v_approval_required := v_best_rank >= 2;
    v_step_up_required := coalesce((v_policy ->> 'requires_step_up')::boolean, false)
                          and not v_company_role;  -- [182] no step-up for company branch
    if v_approval_required and not p_via_token then
      v_decision := 'approval_required'; v_reason := 'approval_required';
      select r.id into v_existing_request
        from public.central_approval_requests r
       where r.delegation_id = v_delegation_id and r.operation_id = v_op.id
         and r.status = 'pending' and r.expires_at > now()
         and (nullif(v_ctx ->> 'payload_hash', '') is null
              or r.payload_hash = v_ctx ->> 'payload_hash')
       order by r.created_at desc limit 1;
    elsif not v_approval_required and v_step_up_required
          and not coalesce(public.step_up_fresh(), false) then
      -- NOTE: step_up_fresh() (053) only ever returns true for the platform
      -- owner, so a non-owner critical DIRECT operation cannot pass today.
      -- That is the existing step-up model, surfaced honestly, not bypassed.
      v_decision := 'step_up_required'; v_reason := 'step_up_required';
    else
      v_decision := 'allow'; v_allowed := true;
      v_reason := case when v_company_role then 'company_role'
                       else 'granted' end;  -- [182]
    end if;
  end if;

  -- Monitor mode: would-be denies/approval/step-up become allowed+audited,
  -- except hard denies (identity, forbidden, suspended, unknown, disabled).
  if v_product.enforcement_mode = 'monitor' and not v_hard and not v_allowed then
    perform public.central_audit_write(
      'access.monitor', p_product, p_action, p_actor, v_subject_user,
      v_subject_company, v_subject_channel, null, v_delegation_id, v_existing_request,
      null, null, 'monitor_deny', v_reason, null, null,
      jsonb_build_object('would_decide', v_decision, 'context_keys',
                         (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(v_ctx) k)),
      false, 'ephemeral');
    return jsonb_build_object(
      'allowed', true, 'decision', 'monitor_deny', 'reason_code', v_reason,
      'delegation_id', v_delegation_id, 'approval_required', v_approval_required,
      'step_up_required', v_step_up_required, 'approval_request_id', v_existing_request,
      'enforcement_mode', 'monitor');
  end if;

  -- Step 9: audit every decision. If this insert fails the whole call fails
  -- (fail-closed) — there is deliberately no exception handler here.
  perform public.central_audit_write(
    case when v_allowed then 'operation.authorized'
         when v_decision = 'approval_required' then 'approval.required'
         else 'access.denied' end,
    p_product, p_action, p_actor, v_subject_user, v_subject_company,
    v_subject_channel, null, v_delegation_id, v_existing_request, null, null,
    case when v_allowed then 'allow'
         when v_decision = 'approval_required' then 'approval_required'
         else 'deny' end,
    v_reason, null, null,
    jsonb_build_object('via_token', p_via_token,
                       'company_role', v_company_role, 'context_keys',
                       (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(v_ctx) k)),
    coalesce(public.step_up_fresh(), false),
    public.central_retention_class(p_product, p_action, 'access'));

  return jsonb_build_object(
    'allowed', v_allowed, 'decision', v_decision, 'reason_code', v_reason,
    'delegation_id', v_delegation_id, 'approval_required', v_approval_required,
    'step_up_required', v_step_up_required, 'approval_request_id', v_existing_request,
    'company_role', v_company_role,  -- [182]
    'enforcement_mode', coalesce(v_product.enforcement_mode, 'enforce'));
end $$;
revoke all on function public.central_authorize_internal(uuid,text,text,jsonb,boolean,uuid)
  from public, anon, authenticated, service_role;

-- ============================================================================
-- 7) RPCs العقد (كلها security definer + central_authorize + آلة حالة)
--    أخطاء عربية واضحة مع hint رمزي ثابت للواجهة. لا subject_user_id أبدًا.
-- ============================================================================

-- ── 7.1 حالة الشركة كاملة للواجهة ────────────────────────────────────────────
create or replace function public.customization_get_state(p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_state public.company_customization_state;
begin
  v_actor := public._customization_require(
    p_company_id, 'customization.view', 'company', p_company_id::text);
  v_state := public._customization_lock_state(p_company_id);
  perform public._customization_expire_pending(p_company_id);
  select * into v_state from public.company_customization_state
   where company_id = p_company_id;

  return jsonb_build_object(
    'company', (select jsonb_build_object(
                    'id', c.id, 'company_name', c.company_name,
                    'owner_id', c.user_id, 'status', c.status)
                  from public.companies c where c.id = p_company_id),
    'is_owner', public._customization_is_company_owner(p_company_id, v_actor),
    'subdomain', (select jsonb_build_object(
                    'subdomain', r.subdomain, 'full_domain', r.full_domain,
                    'status', r.status, 'logo_url', r.logo_url)
                  from public.subdomain_requests r
                 where r.company_id = p_company_id
                   and r.deleted_at is null
                   and r.status in ('success','propagating')
                 order by (r.status = 'success') desc, r.created_at desc
                 limit 1),
    'state', jsonb_build_object(
      'company_id', v_state.company_id,
      'active_version_id', v_state.active_version_id,
      'publish_status', v_state.publish_status,
      'forbid_self_approval', v_state.forbid_self_approval,
      'forbid_author_publish', v_state.forbid_author_publish,
      'forbid_decider_execute_rollback', v_state.forbid_decider_execute_rollback,
      'platform_kill_switch', v_state.platform_kill_switch,
      'lock_version', v_state.lock_version,
      'active_publish_operation_id', v_state.active_publish_operation_id,
      'active_rollback_operation_id', v_state.active_rollback_operation_id,
      'updated_at', v_state.updated_at),
    'draft', (select to_jsonb(d) from public.company_customization_drafts d
               where d.company_id = p_company_id and d.status = 'active'),
    'versions', coalesce((
      select jsonb_agg(to_jsonb(v) order by v.version_no desc)
        from (select * from public.company_customization_versions
               where company_id = p_company_id
               order by version_no desc limit 20) v), '[]'::jsonb),
    'approvals', coalesce((
      select jsonb_agg(to_jsonb(a) order by a.created_at desc)
        from (select * from public.company_customization_approval_requests
               where company_id = p_company_id
               order by created_at desc limit 20) a), '[]'::jsonb),
    'publish_ops', coalesce((
      select jsonb_agg(to_jsonb(o) order by o.created_at desc)
        from (select * from public.company_customization_publish_operations
               where company_id = p_company_id
               order by created_at desc limit 10) o), '[]'::jsonb),
    'rollback_ops', coalesce((
      select jsonb_agg(to_jsonb(o) order by o.created_at desc)
        from (select * from public.company_customization_rollback_operations
               where company_id = p_company_id
               order by created_at desc limit 10) o), '[]'::jsonb),
    'my_operations', to_jsonb(
      public._customization_my_operations(p_company_id, v_actor)),
    'roles', coalesce((
      select jsonb_agg(jsonb_build_object(
               'assignment_id', a.id, 'user_id', a.user_id,
               'email', p.email, 'full_name', p.full_name,
               'role_key', a.role_key, 'granted_by', a.granted_by,
               'granted_at', a.granted_at, 'expires_at', a.expires_at)
             order by a.role_key, p.email)
        from public.customization_role_assignments a
        join public.profiles p on p.id = a.user_id
       where a.company_id = p_company_id and a.revoked_at is null),
      '[]'::jsonb),
    'role_bundles', coalesce((
      select jsonb_object_agg(role_key, ops)
        from (select ro.role_key,
                     jsonb_agg(o.operation_key order by o.operation_key) as ops
                from public.customization_role_operations ro
                join public.central_operations o on o.id = ro.operation_id
               group by ro.role_key) b), '{}'::jsonb),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', m.user_id, 'email', m.email,
               'full_name', m.full_name, 'kind', m.kind)
             order by m.kind, m.email)
        from (
          select c.user_id, p.email, p.full_name, 'owner' as kind
            from public.companies c
            join public.profiles p on p.id = c.user_id
           where c.id = p_company_id
          union all
          select s.user_id, p.email, p.full_name, 'staff'
            from public.company_staff s
            join public.profiles p on p.id = s.user_id
           where s.company_id = p_company_id and s.revoked_at is null
        ) m), '[]'::jsonb));
end $$;
comment on function public.customization_get_state(uuid) is
  '182: حالة تخصيص الشركة للواجهة {state,draft,versions,approvals,'
  'publish_ops,rollback_ops,my_operations,roles,role_bundles,members}.';
revoke all on function public.customization_get_state(uuid) from public, anon;
grant execute on function public.customization_get_state(uuid) to authenticated;

-- ── 7.2 حفظ المسودة (قفل متفائل) ─────────────────────────────────────────────
create or replace function public.customization_draft_save(
  p_company_id uuid, p_content jsonb, p_expected_revision integer default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_state public.company_customization_state;
  v_draft public.company_customization_drafts;
begin
  v_actor := public._customization_require(
    p_company_id, 'customization.draft.edit_identity',
    'company', p_company_id::text);
  perform public._customization_validate_content(p_company_id, p_content, false);
  v_state := public._customization_lock_state(p_company_id);

  select * into v_draft
    from public.company_customization_drafts
   where company_id = p_company_id and status = 'active'
   for update;

  if v_draft.id is null then
    if coalesce(p_expected_revision, 0) <> 0 then
      raise exception 'المسودة غير موجودة أو تغيّرت؛ أعد التحميل قبل الحفظ'
        using errcode = '40001', hint = 'stale_revision';
    end if;
    insert into public.company_customization_drafts
      (company_id, content, author_id, updated_by, based_on_version_id)
    values
      (p_company_id, p_content, v_actor, v_actor, v_state.active_version_id)
    returning * into v_draft;
    perform public._customization_audit(
      p_company_id, v_actor, 'draft.created',
      'customization.draft.edit_identity', 'draft', v_draft.id,
      v_state.active_version_id, null,
      public.central_payload_hash(p_content), null,
      jsonb_build_object('revision', v_draft.revision));
  else
    if p_expected_revision is null or p_expected_revision <> v_draft.revision then
      raise exception 'حفظ شخص آخر المسودة قبل لحظات؛ أعد التحميل ثم احفظ'
        using errcode = '40001', hint = 'stale_revision',
              detail = 'current_revision=' || v_draft.revision::text;
    end if;
    update public.company_customization_drafts
       set content = p_content, revision = revision + 1,
           updated_by = v_actor
     where id = v_draft.id
    returning * into v_draft;
    perform public._customization_audit(
      p_company_id, v_actor, 'draft.saved',
      'customization.draft.edit_identity', 'draft', v_draft.id,
      v_draft.based_on_version_id, null,
      public.central_payload_hash(p_content), null,
      jsonb_build_object('revision', v_draft.revision));
  end if;

  return jsonb_build_object(
    'draft_id', v_draft.id, 'revision', v_draft.revision,
    'updated_at', v_draft.updated_at);
end $$;
comment on function public.customization_draft_save(uuid, jsonb, integer) is
  '182: حفظ مسودة الهوية بقفل متفائل؛ p_expected_revision=0/null للإنشاء.';
revoke all on function public.customization_draft_save(uuid, jsonb, integer)
  from public, anon;
grant execute on function public.customization_draft_save(uuid, jsonb, integer)
  to authenticated;

-- ── 7.3 حذف المسودة ──────────────────────────────────────────────────────────
-- المدير/المالك يحذف أي مسودة؛ المصمم/محرر المحتوى مسودته هو فقط.
create or replace function public.customization_draft_delete(p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_draft public.company_customization_drafts;
  v_is_manager boolean;
begin
  v_actor := public._customization_require(
    p_company_id, 'customization.draft.delete', 'company', p_company_id::text);
  perform public._customization_lock_state(p_company_id);
  select * into v_draft
    from public.company_customization_drafts
   where company_id = p_company_id and status = 'active'
   for update;
  if v_draft.id is null then
    raise exception 'لا توجد مسودة نشطة لحذفها'
      using errcode = 'P0002', hint = 'draft_not_found';
  end if;
  v_is_manager := public._customization_is_company_owner(p_company_id, v_actor)
    or exists (select 1 from public.customization_role_assignments a
                where a.company_id = p_company_id and a.user_id = v_actor
                  and a.role_key = 'company_manager'
                  and a.revoked_at is null
                  and (a.expires_at is null or a.expires_at > now()));
  if not v_is_manager and v_draft.author_id <> v_actor then
    raise exception 'لا يمكنك حذف مسودة كتبها غيرك؛ حذف مسودات الغير للمدير فقط'
      using errcode = '42501', hint = 'not_draft_author';
  end if;
  update public.company_customization_drafts
     set status = 'discarded', updated_by = v_actor
   where id = v_draft.id;
  perform public._customization_audit(
    p_company_id, v_actor, 'draft.deleted', 'customization.draft.delete',
    'draft', v_draft.id, v_draft.based_on_version_id,
    public.central_payload_hash(v_draft.content), null, null, '{}'::jsonb);
  return jsonb_build_object('draft_id', v_draft.id, 'status', 'discarded');
end $$;
revoke all on function public.customization_draft_delete(uuid) from public, anon;
grant execute on function public.customization_draft_delete(uuid) to authenticated;

-- ── 7.4 الإرسال للمراجعة (تجميد إصدار ببصمة + تحقق صارم) ─────────────────────
create or replace function public.customization_review_submit(p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_state public.company_customization_state;
  v_draft public.company_customization_drafts;
  v_version public.company_customization_versions;
  v_approval public.company_customization_approval_requests;
  v_hash text;
  v_no integer;
  v_asset text;
begin
  v_actor := public._customization_require(
    p_company_id, 'customization.review.submit', 'company', p_company_id::text);
  v_state := public._customization_lock_state(p_company_id);
  perform public._customization_expire_pending(p_company_id);

  select * into v_draft
    from public.company_customization_drafts
   where company_id = p_company_id and status = 'active'
   for update;
  if v_draft.id is null then
    raise exception 'لا توجد مسودة نشطة لإرسالها للمراجعة'
      using errcode = 'P0002', hint = 'draft_not_found';
  end if;
  if exists (select 1 from public.company_customization_approval_requests a
              where a.company_id = p_company_id and a.status = 'pending') then
    raise exception 'يوجد إصدار قيد المراجعة بالفعل؛ انتظر قراره قبل إرسال آخر'
      using errcode = '40001', hint = 'review_in_progress';
  end if;

  -- التحقق الصارم عند الإرسال: مفاتيح بيضاء، حدود، hex، تباين >= 3.0، أصول.
  perform public._customization_validate_content(
    p_company_id, v_draft.content, true);
  v_hash := public.central_payload_hash(v_draft.content);

  select coalesce(max(version_no), 0) + 1 into v_no
    from public.company_customization_versions
   where company_id = p_company_id;

  insert into public.company_customization_versions
    (company_id, version_no, schema_version, content, content_hash, origin,
     author_id, submitted_by, based_on_version_id, status)
  values
    (p_company_id, v_no, 1, v_draft.content, v_hash, 'draft',
     v_draft.author_id, v_actor, v_draft.based_on_version_id, 'in_review')
  returning * into v_version;

  -- مراجع الأصول تُبنى خادميًا من المحتوى المجمّد (FK مركّبة).
  v_asset := v_draft.content -> 'identity' ->> 'logo_asset_id';
  if v_asset is not null then
    insert into public.company_customization_version_assets
      (company_id, version_id, asset_id, role)
    values (p_company_id, v_version.id, v_asset::uuid, 'identity.logo');
  end if;
  v_asset := v_draft.content -> 'identity' ->> 'favicon_asset_id';
  if v_asset is not null then
    insert into public.company_customization_version_assets
      (company_id, version_id, asset_id, role)
    values (p_company_id, v_version.id, v_asset::uuid, 'identity.favicon');
  end if;

  insert into public.company_customization_approval_requests
    (company_id, version_id, content_hash, requested_by, expires_at)
  values
    (p_company_id, v_version.id, v_hash, v_actor,
     now() + interval '72 hours')
  returning * into v_approval;

  update public.company_customization_drafts
     set status = 'submitted', submitted_version_id = v_version.id,
         updated_by = v_actor
   where id = v_draft.id;

  perform public._customization_audit(
    p_company_id, v_actor, 'review.submitted',
    'customization.review.submit', 'version', v_version.id, v_version.id,
    null, v_hash, null,
    jsonb_build_object('version_no', v_no,
                       'approval_request_id', v_approval.id,
                       'author_id', v_draft.author_id));

  return jsonb_build_object(
    'version_id', v_version.id, 'version_no', v_no,
    'content_hash', v_hash, 'approval_request_id', v_approval.id,
    'expires_at', v_approval.expires_at);
end $$;
comment on function public.customization_review_submit(uuid) is
  '182: تجميد المسودة إصدارًا ببصمة sha256 وفتح طلب اعتماد 72 ساعة؛ '
  'إصدار واحد قيد المراجعة كحد أقصى.';
revoke all on function public.customization_review_submit(uuid) from public, anon;
grant execute on function public.customization_review_submit(uuid) to authenticated;

-- ── 7.5 قرار المراجعة (منع اعتماد ذاتي بثلاث طبقات) ──────────────────────────
create or replace function public.customization_review_decide(
  p_approval_request_id uuid, p_decision text, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_approval public.company_customization_approval_requests;
  v_version public.company_customization_versions;
  v_state public.company_customization_state;
  v_old_ready public.company_customization_versions;
begin
  if p_decision not in ('approved','rejected') then
    raise exception 'قرار المراجعة يجب أن يكون approved أو rejected'
      using errcode = '22023', hint = 'invalid_decision';
  end if;
  select * into v_approval
    from public.company_customization_approval_requests
   where id = p_approval_request_id;
  if v_approval.id is null then
    raise exception 'طلب الاعتماد غير موجود'
      using errcode = 'P0002', hint = 'approval_not_found';
  end if;
  v_actor := public._customization_require(
    v_approval.company_id, 'customization.review.decide',
    'approval_request', p_approval_request_id::text);
  v_state := public._customization_lock_state(v_approval.company_id);
  perform public._customization_expire_pending(v_approval.company_id);

  select * into v_approval
    from public.company_customization_approval_requests
   where id = p_approval_request_id for update;
  select * into v_version
    from public.company_customization_versions
   where id = v_approval.version_id for update;

  if v_approval.status = 'expired' then
    raise exception 'انتهت مهلة هذا الطلب (72 ساعة)؛ يلزم إرسال جديد للمراجعة'
      using errcode = '40001', hint = 'approval_expired';
  end if;
  if v_approval.status <> 'pending' or v_version.status <> 'in_review' then
    raise exception 'طلب الاعتماد لم يعد معلّقًا؛ لا يمكن اتخاذ قرار عليه'
      using errcode = '40001', hint = 'approval_not_pending';
  end if;
  -- منع الاعتماد الذاتي (أرضية لا تُطفأ): المؤلّف والمرسِل والطالب.
  if v_actor = v_version.author_id or v_actor = v_version.submitted_by
     or v_actor = v_approval.requested_by then
    raise exception 'منع الاعتماد الذاتي: لا يمكن للمؤلّف أو المرسِل اعتماد إصداره بنفسه؛ يلزم مراجع ثانٍ'
      using errcode = '42501', hint = 'self_approval_forbidden';
  end if;
  if v_approval.content_hash <> v_version.content_hash then
    raise exception 'بصمة طلب الاعتماد لا تطابق بصمة الإصدار؛ أُوقف القرار'
      using errcode = '40001', hint = 'hash_mismatch';
  end if;
  if p_decision = 'rejected'
     and nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'رفض الإصدار يتطلب سببًا واضحًا'
      using errcode = '22023', hint = 'reason_required';
  end if;

  update public.company_customization_approval_requests
     set status = p_decision, decided_by = v_actor,
         decision_reason = nullif(btrim(coalesce(p_reason, '')), ''),
         decided_at = now(),
         active_version_id_at_approval = case
           when p_decision = 'approved' then v_state.active_version_id
           else active_version_id_at_approval end
   where id = v_approval.id
  returning * into v_approval;

  if p_decision = 'approved' then
    -- إصدار ready واحد كحد أقصى: السابق غير المنشور يصبح superseded.
    select * into v_old_ready
      from public.company_customization_versions
     where company_id = v_approval.company_id and status = 'ready'
       and id <> v_version.id
     for update;
    if v_old_ready.id is not null then
      update public.company_customization_versions
         set status = 'superseded', updated_at = now()
       where id = v_old_ready.id;
      perform public._customization_audit(
        v_approval.company_id, v_actor, 'version.superseded',
        'customization.review.decide', 'version', v_old_ready.id,
        v_old_ready.id, v_old_ready.content_hash, v_version.content_hash,
        'استُبدل باعتماد إصدار أحدث قبل نشره',
        jsonb_build_object('replaced_by_version_id', v_version.id));
    end if;
    update public.company_customization_versions
       set status = 'ready', updated_at = now()
     where id = v_version.id;
    if v_state.publish_status <> 'publishing' then
      update public.company_customization_state
         set publish_status = 'ready'
       where company_id = v_approval.company_id;
    end if;
  else
    update public.company_customization_versions
       set status = 'rejected', updated_at = now()
     where id = v_version.id;
    if v_state.publish_status not in ('publishing','ready') then
      update public.company_customization_state
         set publish_status = case
               when v_state.active_version_id is not null then 'published'
               else 'unpublished' end
       where company_id = v_approval.company_id;
    end if;
  end if;

  perform public._customization_audit(
    v_approval.company_id, v_actor,
    case when p_decision = 'approved' then 'approval.approved'
         else 'approval.rejected' end,
    'customization.review.decide', 'approval_request', v_approval.id,
    v_version.id, v_version.content_hash, v_version.content_hash,
    nullif(btrim(coalesce(p_reason, '')), ''),
    jsonb_build_object('author_id', v_version.author_id,
                       'submitted_by', v_version.submitted_by));

  return jsonb_build_object(
    'approval_request_id', v_approval.id, 'version_id', v_version.id,
    'decision', p_decision,
    'version_status', case when p_decision = 'approved' then 'ready'
                           else 'rejected' end,
    'decided_at', v_approval.decided_at);
end $$;
comment on function public.customization_review_decide(uuid, text, text) is
  '182: اعتماد/رفض إصدار؛ الاعتماد لا ينشر، ومنع الاعتماد الذاتي أرضية.';
revoke all on function public.customization_review_decide(uuid, text, text)
  from public, anon;
grant execute on function public.customization_review_decide(uuid, text, text)
  to authenticated;

-- ── 7.6 النشر (قلب مؤشر ذرّي + قفل + idempotency + اعتماد بائت) ──────────────
create or replace function public.customization_publish(
  p_company_id uuid, p_version_id uuid, p_idempotency_key text,
  p_confirm_stale boolean default false)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_state public.company_customization_state;
  v_version public.company_customization_versions;
  v_approval public.company_customization_approval_requests;
  v_op public.company_customization_publish_operations;
  v_existing public.company_customization_publish_operations;
  v_fingerprint text;
  v_stale boolean;
begin
  if nullif(btrim(coalesce(p_idempotency_key, '')), '') is null
     or length(p_idempotency_key) > 128 then
    raise exception 'مفتاح عدم التكرار idempotency_key مطلوب (حتى 128 حرفًا)'
      using errcode = '22023', hint = 'idempotency_key_required';
  end if;
  v_actor := public._customization_require(
    p_company_id, 'customization.publish.execute', 'version', p_version_id::text);
  v_state := public._customization_lock_state(p_company_id);
  perform public._customization_expire_pending(p_company_id);
  select * into v_state from public.company_customization_state
   where company_id = p_company_id for update;

  v_fingerprint := public.central_payload_hash(jsonb_build_object(
    'action', 'publish', 'company_id', p_company_id,
    'version_id', p_version_id));

  -- idempotency: نفس المفتاح ونفس الحمولة = نفس العملية؛ حمولة مختلفة رفض.
  select * into v_existing
    from public.company_customization_publish_operations
   where company_id = p_company_id
     and idempotency_key = p_idempotency_key;
  if v_existing.id is not null then
    if v_existing.request_fingerprint <> v_fingerprint then
      raise exception 'مفتاح عدم التكرار مستعمل لحمولة مختلفة؛ استعمل مفتاحًا جديدًا'
        using errcode = '40001', hint = 'idempotency_conflict';
    end if;
    return jsonb_build_object(
      'operation_id', v_existing.id, 'status', v_existing.status,
      'version_id', v_existing.version_id,
      'previous_version_id', v_existing.previous_version_id,
      'content_hash', v_existing.content_hash,
      'idempotent_replay', true);
  end if;

  select * into v_version
    from public.company_customization_versions
   where id = p_version_id and company_id = p_company_id
   for update;
  if v_version.id is null then
    raise exception 'الإصدار غير موجود لهذه الشركة'
      using errcode = 'P0002', hint = 'version_not_found';
  end if;
  if v_version.status = 'partially_published' then
    raise exception 'هذا الإصدار منشور جزئيًا؛ أكمل فحوص ما بعد النشر بدل إعادة النشر'
      using errcode = '40001', hint = 'use_publish_complete';
  end if;
  if v_version.status not in ('ready','publish_failed') then
    raise exception 'لا يُنشر إلا إصدار معتمد جاهز للنشر (ready)'
      using errcode = '40001', hint = 'version_not_ready',
            detail = 'status=' || v_version.status;
  end if;

  select * into v_approval
    from public.company_customization_approval_requests
   where company_id = p_company_id and version_id = p_version_id
     and status = 'approved'
   order by decided_at desc limit 1;
  if v_approval.id is null
     or v_approval.content_hash <> v_version.content_hash then
    raise exception 'لا يوجد اعتماد صالح على بصمة هذا الإصدار؛ النشر بلا اعتماد ممنوع'
      using errcode = '42501', hint = 'approval_required';
  end if;

  -- فصل المؤلّف عن الناشر (سياسة قابلة للإطفاء من المدير).
  if v_state.forbid_author_publish and v_actor = v_version.author_id then
    raise exception 'سياسة الشركة تمنع مؤلّف الإصدار من نشره بنفسه؛ يلزم مسؤول نشر آخر'
      using errcode = '42501', hint = 'author_publish_forbidden';
  end if;

  -- اعتماد بائت: تغيّر المؤشر المنشور منذ الاعتماد يوجب تأكيدًا صريحًا.
  v_stale := v_approval.active_version_id_at_approval
             is distinct from v_state.active_version_id;
  if v_stale and not coalesce(p_confirm_stale, false) then
    raise exception 'تغيّر الإصدار المنشور منذ اعتماد هذا الإصدار (اعتماد بائت)؛ راجع ثم أكّد النشر صراحةً'
      using errcode = '40001', hint = 'stale_approval',
            detail = 'active_version_id=' ||
                     coalesce(v_state.active_version_id::text, 'null');
  end if;

  -- قفل النشر: عملية جارية واحدة؛ العالقة بعد إيجارها والمؤشر مقلوب
  -- إليها تُختم partially_published (فحوص غير موثقة) وتحرر القفل.
  select * into v_existing
    from public.company_customization_publish_operations
   where company_id = p_company_id and status = 'publishing'
   for update;
  if v_existing.id is not null then
    if v_existing.lease_expires_at <= now()
       and v_state.active_version_id = v_existing.version_id then
      update public.company_customization_publish_operations
         set status = 'partially_published', finished_at = now(),
             error_code = 'lease_expired_unverified'
       where id = v_existing.id;
      update public.company_customization_versions
         set status = 'partially_published', updated_at = now()
       where id = v_existing.version_id and status = 'publishing';
      perform public._customization_audit(
        p_company_id, v_actor, 'publish.partially_published',
        'customization.publish.execute', 'publish_operation', v_existing.id,
        v_existing.version_id, v_existing.content_hash,
        v_existing.content_hash,
        'انتهى إيجار عملية نشر عالقة والمؤشر مقلوب إليها؛ فحوص غير موثقة',
        jsonb_build_object('reconciled', true));
      select * into v_state from public.company_customization_state
       where company_id = p_company_id for update;
    else
      raise exception 'يوجد نشر جارٍ لهذه الشركة؛ انتظر اكتماله قبل نشر آخر'
        using errcode = '40001', hint = 'publish_in_progress';
    end if;
  end if;
  if exists (select 1 from public.company_customization_rollback_operations rb
              where rb.company_id = p_company_id
                and rb.status = 'rolling_back') then
    raise exception 'يوجد استرجاع جارٍ لهذه الشركة؛ انتظر اكتماله قبل النشر'
      using errcode = '40001', hint = 'operation_in_progress';
  end if;

  -- إعادة تحقق صارم قبل القلب؛ فشله = publish_failed مسجل (لا استثناء
  -- يبتلع العملية) والمؤشر القديم سليم كاملًا.
  begin
    perform public._customization_validate_content(
      p_company_id, v_version.content, true);
    if public.central_payload_hash(v_version.content) <> v_version.content_hash then
      raise exception 'بصمة محتوى الإصدار لا تطابق بصمته المجمّدة'
        using errcode = '40001', hint = 'hash_mismatch';
    end if;
  exception when others then
    insert into public.company_customization_publish_operations
      (company_id, version_id, approval_request_id, content_hash,
       previous_version_id, status, idempotency_key, request_fingerprint,
       requested_by, stale_confirmed, error_code, finished_at)
    values
      (p_company_id, v_version.id, v_approval.id, v_version.content_hash,
       v_state.active_version_id, 'publish_failed', p_idempotency_key,
       v_fingerprint, v_actor, v_stale, 'validation_failed', now())
    returning * into v_op;
    insert into public.company_customization_publish_steps
      (company_id, operation_id, step_key, status, attempts, detail)
    values
      (p_company_id, v_op.id, 'validate', 'failed', 1,
       jsonb_build_object('error', sqlerrm));
    update public.company_customization_versions
       set status = 'publish_failed', updated_at = now()
     where id = v_version.id;
    update public.company_customization_state
       set publish_status = 'publish_failed',
           active_publish_operation_id = null
     where company_id = p_company_id;
    perform public._customization_audit(
      p_company_id, v_actor, 'publish.failed',
      'customization.publish.execute', 'publish_operation', v_op.id,
      v_version.id, v_version.content_hash, v_version.content_hash,
      sqlerrm, jsonb_build_object('phase', 'pre_switch'));
    return jsonb_build_object(
      'operation_id', v_op.id, 'status', 'publish_failed',
      'version_id', v_version.id,
      'previous_version_id', v_state.active_version_id,
      'content_hash', v_version.content_hash,
      'error_code', 'validation_failed');
  end;

  -- قلب المؤشر الذرّي (نقطة الالتزام) داخل هذه المعاملة.
  insert into public.company_customization_publish_operations
    (company_id, version_id, approval_request_id, content_hash,
     previous_version_id, status, idempotency_key, request_fingerprint,
     requested_by, stale_confirmed)
  values
    (p_company_id, v_version.id, v_approval.id, v_version.content_hash,
     v_state.active_version_id, 'publishing', p_idempotency_key,
     v_fingerprint, v_actor, v_stale)
  returning * into v_op;

  insert into public.company_customization_publish_steps
    (company_id, operation_id, step_key, status, attempts)
  values
    (p_company_id, v_op.id, 'validate', 'succeeded', 1),
    (p_company_id, v_op.id, 'switch_pointer', 'succeeded', 1),
    (p_company_id, v_op.id, 'verify_domain', 'pending', 0),
    (p_company_id, v_op.id, 'verify_assets', 'pending', 0),
    (p_company_id, v_op.id, 'verify_login', 'pending', 0);

  if v_state.active_version_id is not null
     and v_state.active_version_id <> v_version.id then
    update public.company_customization_versions
       set status = 'superseded', updated_at = now()
     where id = v_state.active_version_id
       and status in ('published','partially_published');
  end if;

  update public.company_customization_versions
     set status = 'publishing', updated_at = now()
   where id = v_version.id;

  update public.company_customization_state
     set active_version_id = v_version.id,
         publish_status = 'publishing',
         lock_version = lock_version + 1,
         active_publish_operation_id = v_op.id
   where company_id = p_company_id;

  perform public._customization_audit(
    p_company_id, v_actor, 'publish.started',
    'customization.publish.execute', 'publish_operation', v_op.id,
    v_version.id,
    (select content_hash from public.company_customization_versions
      where id = v_state.active_version_id),
    v_version.content_hash,
    case when v_stale then 'نشر بعد تأكيد صريح لاعتماد بائت' else null end,
    jsonb_build_object(
      'previous_version_id', v_state.active_version_id,
      'approval_request_id', v_approval.id,
      'stale_confirmed', v_stale,
      'idempotency_key', p_idempotency_key));

  return jsonb_build_object(
    'operation_id', v_op.id, 'status', 'publishing',
    'version_id', v_version.id,
    'previous_version_id', v_state.active_version_id,
    'content_hash', v_version.content_hash,
    'lease_expires_at', v_op.lease_expires_at);
end $$;
comment on function public.customization_publish(uuid, uuid, text, boolean) is
  '182: نشر إصدار معتمد بقلب مؤشر ذرّي وقفل نشر وidempotency؛ '
  'p_confirm_stale=true تأكيد صريح عند تغيّر المؤشر منذ الاعتماد.';
revoke all on function public.customization_publish(uuid, uuid, text, boolean)
  from public, anon;
grant execute on function public.customization_publish(uuid, uuid, text, boolean)
  to authenticated;

-- ── 7.7 إكمال فحوص ما بعد القلب ──────────────────────────────────────────────
-- p_checks: {"verify_domain":{"ok":true,"detail":...}, ...} أو قيم boolean.
-- كل الفحوص ناجحة = published؛ أي فشل بعد القلب = partially_published
-- (المحتوى الجديد حيّ) وقابل للاستكمال بإعادة النداء.
create or replace function public.customization_publish_complete(
  p_operation_id uuid, p_checks jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_op public.company_customization_publish_operations;
  v_state public.company_customization_state;
  v_key text;
  v_val jsonb;
  v_ok boolean;
  v_failed int;
  v_pending int;
  v_final text;
begin
  if p_checks is null or jsonb_typeof(p_checks) <> 'object' then
    raise exception 'نتائج الفحوص يجب أن تكون كائن JSON'
      using errcode = '22023', hint = 'invalid_checks';
  end if;
  select * into v_op
    from public.company_customization_publish_operations
   where id = p_operation_id;
  if v_op.id is null then
    raise exception 'عملية النشر غير موجودة'
      using errcode = 'P0002', hint = 'operation_not_found';
  end if;
  v_actor := public._customization_require(
    v_op.company_id, 'customization.publish.execute',
    'publish_operation', p_operation_id::text);
  v_state := public._customization_lock_state(v_op.company_id);
  select * into v_op
    from public.company_customization_publish_operations
   where id = p_operation_id for update;

  if v_op.status = 'published' then
    return jsonb_build_object(
      'operation_id', v_op.id, 'status', 'published',
      'version_id', v_op.version_id, 'content_hash', v_op.content_hash,
      'idempotent_replay', true);
  end if;
  if v_op.status = 'publish_failed' then
    raise exception 'عملية النشر فشلت قبل قلب المؤشر؛ أعد النشر من الإصدار الجاهز'
      using errcode = '40001', hint = 'publish_failed';
  end if;

  for v_key, v_val in select key, value from jsonb_each(p_checks) loop
    if v_key not in ('verify_domain','verify_assets','verify_login') then
      raise exception 'فحص غير معروف: %', v_key
        using errcode = '22023', hint = 'unknown_check';
    end if;
    if jsonb_typeof(v_val) = 'boolean' then
      v_ok := (v_val)::boolean;
    elsif jsonb_typeof(v_val) = 'object'
          and jsonb_typeof(v_val -> 'ok') = 'boolean' then
      v_ok := (v_val ->> 'ok')::boolean;
    else
      raise exception 'نتيجة الفحص % يجب أن تحمل ok منطقية', v_key
        using errcode = '22023', hint = 'invalid_checks';
    end if;
    update public.company_customization_publish_steps
       set status = case when v_ok then 'succeeded' else 'failed' end,
           attempts = attempts + 1,
           detail = case when jsonb_typeof(v_val) = 'object' then v_val
                         else jsonb_build_object('ok', v_ok) end,
           updated_at = now()
     where operation_id = v_op.id and step_key = v_key;
  end loop;

  select count(*) filter (where status = 'failed'),
         count(*) filter (where status in ('pending','running'))
    into v_failed, v_pending
    from public.company_customization_publish_steps
   where operation_id = v_op.id
     and step_key in ('verify_domain','verify_assets','verify_login');

  if v_pending > 0 and v_failed = 0 then
    v_final := 'publishing';
  elsif v_failed > 0 then
    v_final := 'partially_published';
  else
    v_final := 'published';
  end if;

  update public.company_customization_publish_operations
     set status = v_final,
         checks = checks || p_checks,
         error_code = case when v_final = 'partially_published'
                           then 'post_switch_checks_failed' else null end,
         finished_at = case when v_final = 'publishing' then null
                            else now() end
   where id = v_op.id
  returning * into v_op;

  if v_final <> 'publishing' then
    update public.company_customization_versions
       set status = v_final, updated_at = now()
     where id = v_op.version_id
       and status in ('publishing','partially_published');
    -- حالة الشركة تتبع العملية فقط إن كان مؤشرها ما زال على هذا الإصدار.
    update public.company_customization_state
       set publish_status = v_final,
           active_publish_operation_id = null
     where company_id = v_op.company_id
       and active_version_id = v_op.version_id;
    perform public._customization_audit(
      v_op.company_id, v_actor,
      case when v_final = 'published' then 'publish.succeeded'
           else 'publish.partially_published' end,
      'customization.publish.execute', 'publish_operation', v_op.id,
      v_op.version_id, v_op.content_hash, v_op.content_hash,
      case when v_final = 'partially_published'
           then 'فشل فحص أو أكثر بعد قلب المؤشر؛ المحتوى الجديد حيّ'
           else null end,
      jsonb_build_object('checks', p_checks));
  end if;

  return jsonb_build_object(
    'operation_id', v_op.id, 'status', v_final,
    'version_id', v_op.version_id, 'content_hash', v_op.content_hash,
    'checks', v_op.checks);
end $$;
comment on function public.customization_publish_complete(uuid, jsonb) is
  '182: تسجيل فحوص ما بعد قلب المؤشر وتحديد published/partially_published؛ '
  'قابل لإعادة النداء لاستكمال الجزئي.';
revoke all on function public.customization_publish_complete(uuid, jsonb)
  from public, anon;
grant execute on function public.customization_publish_complete(uuid, jsonb)
  to authenticated;

-- ── 7.8 طلب الاسترجاع ────────────────────────────────────────────────────────
create or replace function public.customization_rollback_request(
  p_company_id uuid, p_target_version_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_state public.company_customization_state;
  v_target public.company_customization_versions;
  v_op public.company_customization_rollback_operations;
begin
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'طلب الاسترجاع يتطلب سببًا واضحًا'
      using errcode = '22023', hint = 'reason_required';
  end if;
  v_actor := public._customization_require(
    p_company_id, 'customization.rollback.request',
    'version', p_target_version_id::text);
  v_state := public._customization_lock_state(p_company_id);
  perform public._customization_expire_pending(p_company_id);
  select * into v_state from public.company_customization_state
   where company_id = p_company_id for update;

  select * into v_target
    from public.company_customization_versions
   where id = p_target_version_id and company_id = p_company_id;
  if v_target.id is null then
    raise exception 'إصدار الاسترجاع المستهدف غير موجود لهذه الشركة'
      using errcode = 'P0002', hint = 'version_not_found';
  end if;
  if v_state.active_version_id is null then
    raise exception 'لا يوجد إصدار منشور حاليًا لاسترجاع ما قبله'
      using errcode = '40001', hint = 'nothing_published';
  end if;
  if v_target.id = v_state.active_version_id then
    raise exception 'الإصدار المستهدف هو المنشور حاليًا؛ لا استرجاع مطلوبًا'
      using errcode = '40001', hint = 'already_active';
  end if;
  -- الهدف سبق نشره فعلًا (لا مسودة/مرفوض/جاهز لم يُنشر).
  if v_target.status not in ('published','partially_published','superseded')
     and not exists (
       select 1 from public.company_customization_publish_operations o
        where o.company_id = p_company_id and o.version_id = v_target.id
          and o.status in ('published','partially_published')) then
    raise exception 'لا يُسترجع إلا إصدار سبق نشره فعلًا'
      using errcode = '40001', hint = 'target_never_published',
            detail = 'status=' || v_target.status;
  end if;
  if exists (select 1 from public.company_customization_rollback_operations rb
              where rb.company_id = p_company_id
                and rb.status in ('rollback_requested',
                                  'awaiting_rollback_approval',
                                  'rollback_approved','rolling_back')) then
    raise exception 'يوجد طلب استرجاع قائم لهذه الشركة؛ انتظر حسمه أولًا'
      using errcode = '40001', hint = 'rollback_in_progress';
  end if;
  if exists (select 1 from public.company_customization_publish_operations o
              where o.company_id = p_company_id and o.status = 'publishing') then
    raise exception 'يوجد نشر جارٍ لهذه الشركة؛ انتظر اكتماله قبل طلب الاسترجاع'
      using errcode = '40001', hint = 'publish_in_progress';
  end if;

  insert into public.company_customization_rollback_operations
    (company_id, target_version_id, target_content_hash, status,
     requested_by, request_reason, expires_at)
  values
    (p_company_id, v_target.id, v_target.content_hash,
     'awaiting_rollback_approval', v_actor, btrim(p_reason),
     now() + interval '72 hours')
  returning * into v_op;

  perform public._customization_audit(
    p_company_id, v_actor, 'rollback_requested',
    'customization.rollback.request', 'rollback_operation', v_op.id,
    v_target.id,
    (select content_hash from public.company_customization_versions
      where id = v_state.active_version_id),
    v_target.content_hash, btrim(p_reason),
    jsonb_build_object('from_version_id', v_state.active_version_id,
                       'target_version_no', v_target.version_no));

  return jsonb_build_object(
    'rollback_operation_id', v_op.id, 'status', v_op.status,
    'target_version_id', v_target.id,
    'target_content_hash', v_target.content_hash,
    'expires_at', v_op.expires_at);
end $$;
revoke all on function public.customization_rollback_request(uuid, uuid, text)
  from public, anon;
grant execute on function public.customization_rollback_request(uuid, uuid, text)
  to authenticated;

-- ── 7.9 قرار الاسترجاع (غير الطالب) ──────────────────────────────────────────
create or replace function public.customization_rollback_decide(
  p_rollback_operation_id uuid, p_decision text, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_op public.company_customization_rollback_operations;
begin
  if p_decision not in ('approved','rejected') then
    raise exception 'قرار الاسترجاع يجب أن يكون approved أو rejected'
      using errcode = '22023', hint = 'invalid_decision';
  end if;
  select * into v_op
    from public.company_customization_rollback_operations
   where id = p_rollback_operation_id;
  if v_op.id is null then
    raise exception 'عملية الاسترجاع غير موجودة'
      using errcode = 'P0002', hint = 'operation_not_found';
  end if;
  v_actor := public._customization_require(
    v_op.company_id, 'customization.rollback.decide',
    'rollback_operation', p_rollback_operation_id::text);
  perform public._customization_lock_state(v_op.company_id);
  perform public._customization_expire_pending(v_op.company_id);
  select * into v_op
    from public.company_customization_rollback_operations
   where id = p_rollback_operation_id for update;

  if v_op.status = 'rollback_expired' then
    raise exception 'انتهت مهلة اعتماد هذا الاسترجاع (72 ساعة)؛ يلزم طلب جديد'
      using errcode = '40001', hint = 'approval_expired';
  end if;
  if v_op.status <> 'awaiting_rollback_approval' then
    raise exception 'طلب الاسترجاع لم يعد بانتظار الاعتماد'
      using errcode = '40001', hint = 'rollback_not_pending',
            detail = 'status=' || v_op.status;
  end if;
  if v_actor = v_op.requested_by then
    raise exception 'منع الاعتماد الذاتي: طالب الاسترجاع لا يعتمد طلبه بنفسه؛ يلزم مراجع ثانٍ'
      using errcode = '42501', hint = 'self_approval_forbidden';
  end if;
  if p_decision = 'rejected'
     and nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'رفض الاسترجاع يتطلب سببًا واضحًا'
      using errcode = '22023', hint = 'reason_required';
  end if;

  update public.company_customization_rollback_operations
     set status = case when p_decision = 'approved' then 'rollback_approved'
                       else 'rollback_rejected' end,
         decided_by = v_actor,
         decision_reason = nullif(btrim(coalesce(p_reason, '')), ''),
         decided_at = now(),
         finished_at = case when p_decision = 'rejected' then now()
                            else null end
   where id = v_op.id
  returning * into v_op;

  perform public._customization_audit(
    v_op.company_id, v_actor,
    case when p_decision = 'approved' then 'rollback.approved'
         else 'rollback.rejected' end,
    'customization.rollback.decide', 'rollback_operation', v_op.id,
    v_op.target_version_id, v_op.target_content_hash,
    v_op.target_content_hash,
    nullif(btrim(coalesce(p_reason, '')), ''),
    jsonb_build_object('requested_by', v_op.requested_by));

  return jsonb_build_object(
    'rollback_operation_id', v_op.id, 'status', v_op.status,
    'decision', p_decision, 'decided_at', v_op.decided_at);
end $$;
revoke all on function public.customization_rollback_decide(uuid, text, text)
  from public, anon;
grant execute on function public.customization_rollback_decide(uuid, text, text)
  to authenticated;

-- ── 7.10 تنفيذ الاسترجاع (نسخ الهدف إصدارًا جديدًا + قلب مؤشر) ───────────────
create or replace function public.customization_rollback_execute(
  p_rollback_operation_id uuid, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_op public.company_customization_rollback_operations;
  v_state public.company_customization_state;
  v_target public.company_customization_versions;
  v_result public.company_customization_versions;
  v_fingerprint text;
  v_no integer;
begin
  if nullif(btrim(coalesce(p_idempotency_key, '')), '') is null
     or length(p_idempotency_key) > 128 then
    raise exception 'مفتاح عدم التكرار idempotency_key مطلوب (حتى 128 حرفًا)'
      using errcode = '22023', hint = 'idempotency_key_required';
  end if;
  select * into v_op
    from public.company_customization_rollback_operations
   where id = p_rollback_operation_id;
  if v_op.id is null then
    raise exception 'عملية الاسترجاع غير موجودة'
      using errcode = 'P0002', hint = 'operation_not_found';
  end if;
  v_actor := public._customization_require(
    v_op.company_id, 'customization.rollback.execute',
    'rollback_operation', p_rollback_operation_id::text);
  v_state := public._customization_lock_state(v_op.company_id);
  select * into v_op
    from public.company_customization_rollback_operations
   where id = p_rollback_operation_id for update;
  select * into v_state from public.company_customization_state
   where company_id = v_op.company_id for update;

  v_fingerprint := public.central_payload_hash(jsonb_build_object(
    'action', 'rollback_execute', 'rollback_operation_id', v_op.id,
    'target_version_id', v_op.target_version_id));

  if v_op.status = 'rollback_succeeded' then
    if v_op.idempotency_key = p_idempotency_key
       and v_op.request_fingerprint = v_fingerprint then
      return jsonb_build_object(
        'rollback_operation_id', v_op.id, 'status', 'rollback_succeeded',
        'result_version_id', v_op.result_version_id,
        'from_version_id', v_op.from_version_id,
        'idempotent_replay', true);
    end if;
    raise exception 'هذا الاسترجاع نُفّذ بالفعل؛ لا يُعاد تنفيذه'
      using errcode = '40001', hint = 'already_executed';
  end if;
  if v_op.status <> 'rollback_approved' then
    raise exception 'لا يُنفَّذ إلا استرجاع معتمد'
      using errcode = '40001', hint = 'rollback_not_approved',
            detail = 'status=' || v_op.status;
  end if;
  -- فصل معتمِد الاسترجاع عن منفّذه (سياسة قابلة للإطفاء من المدير).
  if v_state.forbid_decider_execute_rollback
     and v_actor = v_op.decided_by then
    raise exception 'سياسة الشركة تمنع معتمِد الاسترجاع من تنفيذه بنفسه؛ يلزم مسؤول استرجاع آخر'
      using errcode = '42501', hint = 'decider_execute_forbidden';
  end if;
  if exists (select 1 from public.company_customization_publish_operations o
              where o.company_id = v_op.company_id and o.status = 'publishing') then
    raise exception 'يوجد نشر جارٍ لهذه الشركة؛ انتظر اكتماله قبل الاسترجاع'
      using errcode = '40001', hint = 'publish_in_progress';
  end if;

  select * into v_target
    from public.company_customization_versions
   where id = v_op.target_version_id and company_id = v_op.company_id
   for update;
  if v_target.id is null
     or v_target.content_hash <> v_op.target_content_hash then
    update public.company_customization_rollback_operations
       set status = 'rollback_failed', error_code = 'target_changed',
           finished_at = now()
     where id = v_op.id;
    raise exception 'إصدار الاسترجاع المستهدف تغيّر أو اختفى؛ فشل الاسترجاع'
      using errcode = '40001', hint = 'rollback_failed';
  end if;
  if v_state.active_version_id = v_target.id then
    raise exception 'الإصدار المستهدف صار هو المنشور حاليًا؛ لا استرجاع مطلوبًا'
      using errcode = '40001', hint = 'already_active';
  end if;

  -- نسخ الهدف إصدارًا جديدًا (التاريخ خطي، لا يُحذف شيء) وقلب المؤشر.
  select coalesce(max(version_no), 0) + 1 into v_no
    from public.company_customization_versions
   where company_id = v_op.company_id;

  insert into public.company_customization_versions
    (company_id, version_no, schema_version, content, content_hash, origin,
     author_id, submitted_by, based_on_version_id, source_version_id, status)
  values
    (v_op.company_id, v_no, v_target.schema_version, v_target.content,
     v_target.content_hash, 'rollback',
     v_op.requested_by, v_op.requested_by,
     v_state.active_version_id, v_target.id, 'published')
  returning * into v_result;

  insert into public.company_customization_version_assets
    (company_id, version_id, asset_id, role)
  select company_id, v_result.id, asset_id, role
    from public.company_customization_version_assets
   where version_id = v_target.id
  on conflict (version_id, role) do nothing;

  if v_state.active_version_id is not null then
    update public.company_customization_versions
       set status = 'superseded', updated_at = now()
     where id = v_state.active_version_id
       and status in ('published','partially_published','publishing');
  end if;

  update public.company_customization_state
     set active_version_id = v_result.id,
         publish_status = 'published',
         lock_version = lock_version + 1,
         active_rollback_operation_id = null,
         active_publish_operation_id = null
   where company_id = v_op.company_id;

  update public.company_customization_rollback_operations
     set status = 'rollback_succeeded',
         from_version_id = v_state.active_version_id,
         result_version_id = v_result.id,
         executed_by = v_actor,
         idempotency_key = p_idempotency_key,
         request_fingerprint = v_fingerprint,
         started_at = coalesce(started_at, now()),
         finished_at = now()
   where id = v_op.id
  returning * into v_op;

  perform public._customization_audit(
    v_op.company_id, v_actor, 'rollback_succeeded',
    'customization.rollback.execute', 'rollback_operation', v_op.id,
    v_result.id,
    (select content_hash from public.company_customization_versions
      where id = v_state.active_version_id),
    v_result.content_hash, v_op.request_reason,
    jsonb_build_object('target_version_id', v_target.id,
                       'result_version_id', v_result.id,
                       'result_version_no', v_no,
                       'from_version_id', v_state.active_version_id,
                       'requested_by', v_op.requested_by,
                       'decided_by', v_op.decided_by));

  return jsonb_build_object(
    'rollback_operation_id', v_op.id, 'status', 'rollback_succeeded',
    'result_version_id', v_result.id, 'result_version_no', v_no,
    'from_version_id', v_state.active_version_id,
    'content_hash', v_result.content_hash);
end $$;
comment on function public.customization_rollback_execute(uuid, text) is
  '182: تنفيذ استرجاع معتمد بنسخ الهدف إصدارًا جديدًا وقلب المؤشر ذرّيًا؛ '
  'فحوص النطاق بعد الاسترجاع مرحلة لاحقة (لا RPC إكمال في العقد).';
revoke all on function public.customization_rollback_execute(uuid, text)
  from public, anon;
grant execute on function public.customization_rollback_execute(uuid, text)
  to authenticated;

-- ── 7.11 إسناد دور تخصيص ─────────────────────────────────────────────────────
-- لا منح ذات، لا منح فوق حزمة المانح، لا إسناد لغير عضو، والمالك ضمني.
create or replace function public.customization_roles_assign(
  p_company_id uuid, p_user_id uuid, p_role text,
  p_expires_at timestamptz default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_assignment public.customization_role_assignments;
  v_bundle text[];
  v_mine text[];
begin
  if p_role not in ('company_manager','designer','content_editor',
                    'review_requester','reviewer','publisher',
                    'rollback_manager','observer') then
    raise exception 'دور التخصيص غير معروف: %', p_role
      using errcode = '22023', hint = 'invalid_role';
  end if;
  v_actor := public._customization_require(
    p_company_id, 'customization.roles.manage', 'company', p_company_id::text);
  perform public._customization_lock_state(p_company_id);

  if p_user_id = v_actor then
    raise exception 'لا يمكن منح نفسك دور تخصيص جديدًا'
      using errcode = '42501', hint = 'self_grant_forbidden';
  end if;
  if public._customization_is_company_owner(p_company_id, p_user_id) then
    raise exception 'مالك الشركة يحمل كل عمليات التخصيص ضمنيًا كمدير؛ لا إسناد مطلوبًا'
      using errcode = '22023', hint = 'owner_implicit';
  end if;
  if not public._customization_is_member(p_company_id, p_user_id) then
    raise exception 'لا يُسند دور تخصيص إلا لموظف نشط في هذه الشركة'
      using errcode = '42501', hint = 'not_company_member';
  end if;
  if p_expires_at is not null and p_expires_at <= now() then
    raise exception 'تاريخ انتهاء الإسناد يجب أن يكون في المستقبل'
      using errcode = '22023', hint = 'invalid_expiry';
  end if;

  -- سقف الحزمة: لا يمنح فوق ما يحمله هو نفسه (المالك يحمل الكل).
  select coalesce(array_agg(o.operation_key), '{}') into v_bundle
    from public.customization_role_operations ro
    join public.central_operations o on o.id = ro.operation_id
   where ro.role_key = p_role;
  v_mine := public._customization_my_operations(p_company_id, v_actor);
  if exists (select 1 from unnest(v_bundle) b where b <> all(v_mine)) then
    raise exception 'لا يمكنك منح دور يحمل عمليات فوق حزمتك أنت'
      using errcode = '42501', hint = 'grant_above_bundle';
  end if;

  select * into v_assignment
    from public.customization_role_assignments
   where company_id = p_company_id and user_id = p_user_id
     and role_key = p_role and revoked_at is null;
  if v_assignment.id is not null then
    return jsonb_build_object(
      'assignment_id', v_assignment.id, 'role_key', p_role,
      'user_id', p_user_id, 'already_assigned', true);
  end if;

  insert into public.customization_role_assignments
    (company_id, user_id, role_key, granted_by, expires_at)
  values (p_company_id, p_user_id, p_role, v_actor, p_expires_at)
  returning * into v_assignment;

  insert into public.customization_role_events
    (company_id, actor_id, target_user_id, role_key, action, context)
  values (p_company_id, v_actor, p_user_id, p_role, 'granted',
          jsonb_build_object('assignment_id', v_assignment.id,
                             'expires_at', p_expires_at));
  perform public._customization_audit(
    p_company_id, v_actor, 'role.granted', 'customization.roles.manage',
    'role_assignment', v_assignment.id, null, null, null, null,
    jsonb_build_object('target_user_id', p_user_id, 'role_key', p_role,
                       'expires_at', p_expires_at));

  return jsonb_build_object(
    'assignment_id', v_assignment.id, 'role_key', p_role,
    'user_id', p_user_id, 'already_assigned', false);
end $$;
revoke all on function public.customization_roles_assign(uuid, uuid, text, timestamptz)
  from public, anon;
grant execute on function public.customization_roles_assign(uuid, uuid, text, timestamptz)
  to authenticated;

-- ── 7.12 إلغاء إسناد دور ─────────────────────────────────────────────────────
create or replace function public.customization_roles_revoke(
  p_assignment_id uuid, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_assignment public.customization_role_assignments;
  v_managers int;
begin
  select * into v_assignment
    from public.customization_role_assignments
   where id = p_assignment_id;
  if v_assignment.id is null then
    raise exception 'إسناد الدور غير موجود'
      using errcode = 'P0002', hint = 'assignment_not_found';
  end if;
  v_actor := public._customization_require(
    v_assignment.company_id, 'customization.roles.manage',
    'role_assignment', p_assignment_id::text);
  perform public._customization_lock_state(v_assignment.company_id);
  select * into v_assignment
    from public.customization_role_assignments
   where id = p_assignment_id for update;

  if v_assignment.revoked_at is not null then
    return jsonb_build_object(
      'assignment_id', v_assignment.id, 'already_revoked', true);
  end if;

  -- لا إلغاء آخر مدير مُسند (المالك مدير ضمني دائمًا ولا يُحتسب هنا).
  if v_assignment.role_key = 'company_manager' then
    select count(*) into v_managers
      from public.customization_role_assignments
     where company_id = v_assignment.company_id
       and role_key = 'company_manager' and revoked_at is null
       and (expires_at is null or expires_at > now());
    if v_managers <= 1 then
      raise exception 'لا يمكن إلغاء آخر مدير تخصيص مُسند للشركة'
        using errcode = '42501', hint = 'last_manager';
    end if;
  end if;

  update public.customization_role_assignments
     set revoked_at = now(), revoked_by = v_actor,
         revoke_cause = coalesce(nullif(btrim(coalesce(p_reason, '')), ''),
                                 'revoked_by_manager')
   where id = v_assignment.id
  returning * into v_assignment;

  insert into public.customization_role_events
    (company_id, actor_id, target_user_id, role_key, action, reason, context)
  values (v_assignment.company_id, v_actor, v_assignment.user_id,
          v_assignment.role_key, 'revoked',
          nullif(btrim(coalesce(p_reason, '')), ''),
          jsonb_build_object('assignment_id', v_assignment.id));
  perform public._customization_audit(
    v_assignment.company_id, v_actor, 'role.revoked',
    'customization.roles.manage', 'role_assignment', v_assignment.id,
    null, null, null, nullif(btrim(coalesce(p_reason, '')), ''),
    jsonb_build_object('target_user_id', v_assignment.user_id,
                       'role_key', v_assignment.role_key));

  return jsonb_build_object(
    'assignment_id', v_assignment.id, 'already_revoked', false,
    'revoked_at', v_assignment.revoked_at);
end $$;
revoke all on function public.customization_roles_revoke(uuid, text)
  from public, anon;
grant execute on function public.customization_roles_revoke(uuid, text)
  to authenticated;

-- ── 7.13 سجل تدقيق الشركة ────────────────────────────────────────────────────
create or replace function public.customization_audit_list(
  p_company_id uuid, p_limit integer default 50)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  perform public._customization_require(
    p_company_id, 'customization.audit.view', 'company', p_company_id::text);
  return coalesce((
    select jsonb_agg(row_data order by created_at desc, id desc)
      from (select to_jsonb(a) as row_data, a.created_at, a.id
              from public.company_customization_audit a
             where a.company_id = p_company_id
             order by a.created_at desc, a.id desc
             limit v_limit) s), '[]'::jsonb);
end $$;
comment on function public.customization_audit_list(uuid, integer) is
  '182: أحدث أحداث تدقيق تخصيص الشركة (مصفوفة jsonb، حد أقصى 200).';
revoke all on function public.customization_audit_list(uuid, integer)
  from public, anon;
grant execute on function public.customization_audit_list(uuid, integer)
  to authenticated;

-- ── 7.14 سياسات الفصل القابلة للضبط (إضافي على العقد) ────────────────────────
-- منع الاعتماد الذاتي أرضية لا تُطفأ ولا معامل لها هنا أصلًا.
create or replace function public.customization_settings_update(
  p_company_id uuid,
  p_forbid_author_publish boolean,
  p_forbid_decider_execute_rollback boolean)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_state public.company_customization_state;
begin
  v_actor := public._customization_require(
    p_company_id, 'customization.settings.manage',
    'company', p_company_id::text);
  v_state := public._customization_lock_state(p_company_id);
  update public.company_customization_state
     set forbid_author_publish = coalesce(p_forbid_author_publish,
                                          forbid_author_publish),
         forbid_decider_execute_rollback =
           coalesce(p_forbid_decider_execute_rollback,
                    forbid_decider_execute_rollback)
   where company_id = p_company_id
  returning * into v_state;
  perform public._customization_audit(
    p_company_id, v_actor, 'settings.updated',
    'customization.settings.manage', 'company', p_company_id, null,
    null, null, null,
    jsonb_build_object(
      'forbid_self_approval', true,
      'forbid_author_publish', v_state.forbid_author_publish,
      'forbid_decider_execute_rollback',
        v_state.forbid_decider_execute_rollback));
  return jsonb_build_object(
    'forbid_self_approval', true,
    'forbid_author_publish', v_state.forbid_author_publish,
    'forbid_decider_execute_rollback',
      v_state.forbid_decider_execute_rollback);
end $$;
revoke all on function public.customization_settings_update(uuid, boolean, boolean)
  from public, anon;
grant execute on function public.customization_settings_update(uuid, boolean, boolean)
  to authenticated;

-- ── 7.15 مفتاح قتل المنصة (مالك المنصة وحده، إضافي على العقد) ────────────────
create or replace function public.customization_platform_kill_switch(
  p_company_id uuid, p_enabled boolean, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := auth.uid();
  v_state public.company_customization_state;
begin
  if v_actor is null or not public.central_is_owner_user(v_actor) then
    raise exception 'مفتاح قتل المنصة بيد مالك المنصة وحده'
      using errcode = '42501', hint = 'platform_owner_only';
  end if;
  if not exists (select 1 from public.companies c where c.id = p_company_id) then
    raise exception 'الشركة غير موجودة'
      using errcode = 'P0002', hint = 'company_not_found';
  end if;
  v_state := public._customization_lock_state(p_company_id);
  update public.company_customization_state
     set platform_kill_switch = coalesce(p_enabled, platform_kill_switch),
         kill_switch_reason = case when p_enabled
                                   then nullif(btrim(coalesce(p_reason, '')), '')
                                   else null end,
         kill_switch_by = case when p_enabled then v_actor else null end,
         kill_switch_at = case when p_enabled then now() else null end
   where company_id = p_company_id
  returning * into v_state;
  perform public._customization_audit(
    p_company_id, v_actor,
    case when v_state.platform_kill_switch then 'platform.kill_switch_on'
         else 'platform.kill_switch_off' end,
    'customization.settings.manage', 'company', p_company_id,
    v_state.active_version_id, null, null,
    nullif(btrim(coalesce(p_reason, '')), ''), '{}'::jsonb);
  return jsonb_build_object(
    'company_id', p_company_id,
    'platform_kill_switch', v_state.platform_kill_switch);
end $$;
revoke all on function public.customization_platform_kill_switch(uuid, boolean, text)
  from public, anon;
grant execute on function public.customization_platform_kill_switch(uuid, boolean, text)
  to authenticated;

-- ── 7.16 الحمولة العامة (إسقاط منشور فقط، للدالة العامة) ──────────────────────
-- service_role فقط؛ anon لا يناديها مباشرة. مفتاح القتل أو شركة موقوفة
-- أو نطاق غير مربوط/غير ناجح أو لا منشور = NULL (هوية مدعوم الافتراضية).
create or replace function public.customization_public_branding(p_slug text)
returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_tenant jsonb;
  v_company_id uuid;
  v_state public.company_customization_state;
  v_version public.company_customization_versions;
  v_company_name text;
  v_company_status text;
  v_logo_url text;
  v_favicon_url text;
begin
  v_tenant := public.customization_resolve_tenant(p_slug);
  if v_tenant is null then
    return null;
  end if;
  v_company_id := (v_tenant ->> 'company_id')::uuid;
  if v_company_id is null then
    return null;
  end if;
  select c.company_name, c.status into v_company_name, v_company_status
    from public.companies c where c.id = v_company_id;
  if v_company_status = 'suspended' then
    return null;
  end if;
  select * into v_state
    from public.company_customization_state
   where company_id = v_company_id;
  if v_state.company_id is null or v_state.platform_kill_switch
     or v_state.active_version_id is null then
    return null;
  end if;
  select * into v_version
    from public.company_customization_versions
   where id = v_state.active_version_id and company_id = v_company_id;
  if v_version.id is null then
    return null;
  end if;

  select a.public_url into v_logo_url
    from public.company_customization_version_assets va
    join public.company_customization_assets a on a.id = va.asset_id
   where va.version_id = v_version.id and va.role = 'identity.logo'
     and a.status = 'ready';
  select a.public_url into v_favicon_url
    from public.company_customization_version_assets va
    join public.company_customization_assets a on a.id = va.asset_id
   where va.version_id = v_version.id and va.role = 'identity.favicon'
     and a.status = 'ready';

  return jsonb_build_object(
    'slug', v_tenant ->> 'subdomain',
    'company_name', coalesce(
      nullif(btrim(coalesce(
        v_version.content -> 'identity' ->> 'display_name', '')), ''),
      v_company_name),
    'version_id', v_version.id,
    'content_hash', v_version.content_hash,
    'identity', coalesce(v_version.content -> 'identity', '{}'::jsonb),
    'tokens', coalesce(v_version.content -> 'tokens', '{}'::jsonb),
    'login', coalesce(v_version.content -> 'login', '{}'::jsonb),
    -- شعار النطاق الحقيقي (logo_url) احتياطيًا حتى يصلح عيب التخمين.
    'logo_url', coalesce(v_logo_url, v_tenant ->> 'logo_url'),
    'favicon_url', v_favicon_url);
end $$;
comment on function public.customization_public_branding(text) is
  '182: إسقاط الإصدار المنشور فقط لنطاق شركة ناجح؛ NULL للافتراضي/القتل/'
  'غير المربوط. service_role فقط، لا user_id ولا مسودات.';
revoke all on function public.customization_public_branding(text)
  from public, anon, authenticated;
grant execute on function public.customization_public_branding(text)
  to service_role;

commit;
