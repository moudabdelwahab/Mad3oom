-- ============================================================================
-- 20261211150000_status_errors_monitoring.sql — مراقبة الحالة والأخطاء:
-- تجميع صحيح + تصنيف مكوّنات + تجميع خادمي لصفحة /admin/errors.html.
--
-- المشاكل المُثبتة حيًّا 2026-12-11 قبل هذا الترحيل:
--   ① بصمة 171 تحذف الأرقام والروابط من الرسالة وحدها، فتدمج كل
--      «HTTP 400:» في مجموعة واحدة مهما اختلف المصدر: خطأ
--      hub-agent-runtime واحد فقط في الجدول كله ظهر «×2» لأنه اندمج
--      مع HTTP 400 من rpc/eo_ingest_activity في آخر 24 ساعة.
--   ② error_signal/recent_errors لا يفلتران status='new'، فخطأ
--      محلول حديث كان سيُحتسب عطلًا نشطًا.
--   ③ أخطاء لوحة واتساب (wa.mad3oom.com، فشل استيراد supabase-js)
--      بلا ربط بأي خدمة، فتغيب عن error_signal وعن KPI الأخطاء
--      (المجموع كان 3 بينما الأخطاء غير الضجيج في 24 ساعة 4).
--   ④ صفحة الأخطاء تجمّع في المتصفح آخر 50 صفًّا فقط بمفتاح
--      type|status|message، فالعدّادات جزئية والدمج خاطئ كما في ①،
--      وحلّ مجموعة لا يمس إلا الصفوف المحمّلة.
--
-- ما يفعله:
--   • _site_error_source_key: مصدر موحَّد (host+path بلا query/hash)
--     من file_name وإلا page_url.
--   • _site_error_component_key: hub-agent-runtime / whatsapp-dashboard
--     / whatsapp-graph / auth / storage / realtime / main-api (rest/v1)
--     / edge-functions / email / cdn-assets / web-pages / other.
--   • _site_error_group_key: md5(type | رسالة موحَّدة بالأرقام كما هي
--     (HTTP 400 ≠ HTTP 502) بلا روابط | source_key).
--   • owner_service_status(): نفس عقد 171 + status='new' فقط +
--     تجميع بمفتاح المجموعة + component_signal (كل المكوّنات بما فيها
--     غير المربوطة بخدمة) + error_totals + generated_at، وrecent_errors
--     تحمل component_key/source_key.
--   • admin_site_error_groups(...): تجميع خادمي كامل (لا حدّ 50) مع
--     فلاتر حالة/نوع/بحث/مكوّن/فترة وترقيم، وعدّادات إجمالية.
--     البوابة is_admin() (تشمل مالك المنصة عبر owner_capability).
--   • admin_set_site_error_group_status(...): حل/أرشفة/إعادة فتح كل
--     صفوف المجموعة دفعة واحدة، ويعيد عدد الصفوف المتأثرة فعلًا.
-- بلا تغيير RLS ولا حذف أي سجل. قابل لإعادة التشغيل.
-- التراجع: migrations/_rollback/20261211150000_status_errors_monitoring.down.sql
-- ============================================================================

begin;

do $$
begin
  if to_regprocedure('public.owner_service_status()') is null
     or to_regprocedure('public._site_error_is_noise(text,text)') is null
     or to_regprocedure('public._site_error_service_key(text,text)') is null
     or to_regprocedure('public.is_admin()') is null then
    raise exception 'status_errors_monitoring يتطلب 171 وis_admin()';
  end if;
end $$;

-- ── مصدر موحَّد: host+path بلا query/hash (لا أسرار في مفاتيح التجميع) ──
create or replace function public._site_error_source_key(p_file_name text, p_page_url text)
returns text
language sql
immutable
set search_path to 'public'
as $$
  select left(coalesce(nullif(btrim(v_src), ''), 'unknown'), 200)
  from (
    select lower(regexp_replace(
             regexp_replace(coalesce(nullif(btrim(p_file_name), ''), coalesce(p_page_url, '')),
                            '^https?://', ''),
             '[?#].*$', '')) as v_src
  ) s;
$$;

comment on function public._site_error_source_key(text, text) is
  'داخلية: مصدر صف site_errors موحَّدًا (host+path من file_name وإلا page_url، بلا query/hash) — جزء من مفتاح التجميع حتى لا تندمج أخطاء مصادر مختلفة برسالة واحدة.';

-- ── تصنيف المكوّن ────────────────────────────────────────────────────────
create or replace function public._site_error_component_key(p_message text, p_file_name text, p_page_url text)
returns text
language sql
immutable
set search_path to 'public'
as $$
  select case
    when v_all like '%hub-agent-runtime%' then 'hub-agent-runtime'
    when v_all like '%graph.facebook.com%' or v_all like '%graph-video.facebook.com%' then 'whatsapp-graph'
    when v_page like '%wa.mad3oom.com%' or v_all like '%whatsapp integration%' then 'whatsapp-dashboard'
    when v_all like '%/auth/v1%' or v_all ~ '://auth\.' then 'auth'
    when v_all like '%/storage/v1%' then 'storage'
    when v_all like '%/realtime/v1%' then 'realtime'
    when v_all like '%/rest/v1%' then 'main-api'
    when v_all like '%/functions/v1%' then 'edge-functions'
    when v_all like '%api.resend.com%' or v_all like '%resend%' then 'email'
    when v_all like '%cdn.jsdelivr.net%' or v_all like '%unpkg.com%'
      or v_all like '%fonts.googleapis.com%' or v_all like '%fonts.gstatic.com%' then 'cdn-assets'
    when v_page like '%mad3oom.com%' then 'web-pages'
    else 'other'
  end
  from (select lower(coalesce(p_message, '') || ' ' || coalesce(p_file_name, '') || ' ' || coalesce(p_page_url, '')) as v_all,
               lower(coalesce(p_page_url, '')) as v_page) s;
$$;

comment on function public._site_error_component_key(text, text, text) is
  'داخلية: مكوّن صف site_errors (hub-agent-runtime/whatsapp-dashboard/whatsapp-graph/auth/storage/realtime/main-api/edge-functions/email/cdn-assets/web-pages/other) من الرسالة والمصدر والصفحة.';

-- ── مفتاح التجميع: النوع + الرسالة (بالأرقام) + المصدر ───────────────────
create or replace function public._site_error_group_key(p_type text, p_message text, p_file_name text, p_page_url text)
returns text
language sql
immutable
set search_path to 'public'
as $$
  select md5(coalesce(p_type, '') || '|' ||
             left(btrim(regexp_replace(regexp_replace(
               lower(coalesce(p_message, '')),
               'https?://\S+', '', 'g'),
               '\s+', ' ', 'g')), 500) || '|' ||
             public._site_error_source_key(p_file_name, p_page_url));
$$;

comment on function public._site_error_group_key(text, text, text, text) is
  'داخلية: مفتاح تجميع site_errors = md5(type|رسالة موحَّدة بلا روابط لكن بالأرقام كما هي|source_key) — HTTP 400 من hub لا يندمج مع HTTP 400 من مصدر آخر، ولا مع HTTP 502.';

-- ── owner_service_status(): عقد 171 مصحَّحًا وموسَّعًا ────────────────────
create or replace function public.owner_service_status()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  perform public._owner_require();
  return jsonb_build_object(
    'generated_at', now(),
    'services', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at, s.id), '[]'::jsonb)
                   from public.services s),
    'incidents', (select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc, i.id), '[]'::jsonb)
                    from public.incidents i),
    'report_summary', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (
      select r.service_id,
             s.name::text as service_name,
             r.incident_id,
             r.episode_key,
             count(*)          as report_count,
             min(r.created_at) as first_reported,
             max(r.created_at) as last_reported,
             jsonb_agg(
               jsonb_build_object(
                 'user_id',     r.user_id,
                 'name',        coalesce(pr.full_name, pr.email, 'عميل'),
                 'reported_at', r.created_at
               ) order by r.created_at
             ) as reporters
        from public.customer_service_reports r
        join public.services s  on s.id = r.service_id
        left join public.profiles pr on pr.id = r.user_id
       where r.status <> 'resolved'
       group by r.service_id, s.name, r.incident_id, r.episode_key
       order by count(*) desc, max(r.created_at) desc
    ) x),
    'error_totals', (select jsonb_build_object(
        'new_1h', count(*) filter (where e.created_at >= now() - interval '1 hour'),
        'new_24h', count(*),
        'groups_24h', count(distinct public._site_error_group_key(e.type, e.message, e.file_name, e.page_url))
      )
      from public.site_errors e
     where e.status = 'new'
       and e.created_at >= now() - interval '24 hours'
       and not public._site_error_is_noise(e.message, e.file_name)),
    'error_signal', (select coalesce(jsonb_agg(jsonb_build_object(
        'service_id', x.service_id,
        'service_key', x.service_key,
        'errors_1h', x.errors_1h,
        'errors_24h', x.errors_24h,
        'latest_message', x.latest_message,
        'latest_at', x.latest_at
      ) order by x.errors_24h desc, x.latest_at desc), '[]'::jsonb)
      from (
        select s.id as service_id,
               s.service_key as service_key,
               count(*) filter (where e.created_at >= now() - interval '1 hour')::int as errors_1h,
               count(*)::int as errors_24h,
               (array_agg(e.message order by e.created_at desc, e.id desc))[1] as latest_message,
               max(e.created_at) as latest_at
          from public.site_errors e
          join public.services s
            on s.service_key = public._site_error_service_key(e.file_name, e.page_url)
         where e.status = 'new'
           and e.created_at >= now() - interval '24 hours'
           and not public._site_error_is_noise(e.message, e.file_name)
         group by s.id, s.service_key
        having count(*) > 0
      ) x),
    'component_signal', (select coalesce(jsonb_agg(jsonb_build_object(
        'component_key', x.component_key,
        'errors_1h', x.errors_1h,
        'errors_24h', x.errors_24h,
        'groups_24h', x.groups_24h,
        'latest_message', x.latest_message,
        'latest_at', x.latest_at,
        'latest_page_url', x.latest_page_url,
        'latest_source_key', x.latest_source_key
      ) order by x.errors_1h desc, x.errors_24h desc, x.latest_at desc), '[]'::jsonb)
      from (
        select public._site_error_component_key(e.message, e.file_name, e.page_url) as component_key,
               count(*) filter (where e.created_at >= now() - interval '1 hour')::int as errors_1h,
               count(*)::int as errors_24h,
               count(distinct public._site_error_group_key(e.type, e.message, e.file_name, e.page_url))::int as groups_24h,
               (array_agg(e.message order by e.created_at desc, e.id desc))[1] as latest_message,
               max(e.created_at) as latest_at,
               (array_agg(e.page_url order by e.created_at desc, e.id desc))[1] as latest_page_url,
               (array_agg(public._site_error_source_key(e.file_name, e.page_url)
                          order by e.created_at desc, e.id desc))[1] as latest_source_key
          from public.site_errors e
         where e.status = 'new'
           and e.created_at >= now() - interval '24 hours'
           and not public._site_error_is_noise(e.message, e.file_name)
         group by 1
      ) x),
    'recent_errors', (select coalesce(jsonb_agg(jsonb_build_object(
        'fingerprint', g.fingerprint,
        'message', g.message,
        'type', g.type,
        'status', 'new',
        'service_key', g.service_key,
        'component_key', g.component_key,
        'source_key', g.source_key,
        'count', g.count,
        'first_seen', g.first_seen,
        'last_seen', g.last_seen,
        'page_url', g.page_url,
        'file_name', g.file_name
      ) order by g.last_seen desc), '[]'::jsonb)
      from (
        select public._site_error_group_key(e.type, e.message, e.file_name, e.page_url) as fingerprint,
               (array_agg(e.message order by e.created_at desc, e.id desc))[1] as message,
               (array_agg(e.type order by e.created_at desc, e.id desc))[1] as type,
               public._site_error_service_key(
                 (array_agg(e.file_name order by e.created_at desc, e.id desc))[1],
                 (array_agg(e.page_url order by e.created_at desc, e.id desc))[1]) as service_key,
               public._site_error_component_key(
                 (array_agg(e.message order by e.created_at desc, e.id desc))[1],
                 (array_agg(e.file_name order by e.created_at desc, e.id desc))[1],
                 (array_agg(e.page_url order by e.created_at desc, e.id desc))[1]) as component_key,
               public._site_error_source_key(
                 (array_agg(e.file_name order by e.created_at desc, e.id desc))[1],
                 (array_agg(e.page_url order by e.created_at desc, e.id desc))[1]) as source_key,
               count(*)::int as count,
               min(e.created_at) as first_seen,
               max(e.created_at) as last_seen,
               (array_agg(e.page_url order by e.created_at desc, e.id desc))[1] as page_url,
               (array_agg(e.file_name order by e.created_at desc, e.id desc))[1] as file_name
          from public.site_errors e
         where e.status = 'new'
           and e.created_at >= now() - interval '24 hours'
           and not public._site_error_is_noise(e.message, e.file_name)
         group by 1
         order by max(e.created_at) desc
         limit 10
      ) g));
end $$;

comment on function public.owner_service_status() is
  'حالة الخدمات للوحة المالك (147+171+مراقبة 2026-12-11): services/incidents/report_summary + error_signal وcomponent_signal وerror_totals وrecent_errors — أخطاء status=new غير الضجيج في 24 ساعة، مجمَّعة بالنوع والرسالة والمصدر، وgenerated_at لوقت التوليد.';

-- ── تجميع خادمي لصفحة الأخطاء ────────────────────────────────────────────
create or replace function public.admin_site_error_groups(
  p_status text default 'new',
  p_type text default null,
  p_search text default null,
  p_component text default null,
  p_since_hours int default null,
  p_limit int default 50,
  p_offset int default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_like text;
begin
  if not public.is_admin() then
    raise exception 'غير مصرّح بعرض أخطاء الموقع' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('new', 'resolved', 'archived') then
    raise exception 'حالة خطأ غير صالحة: %', p_status using errcode = '22023';
  end if;
  if p_type is not null and p_type not in ('js', 'network', 'promise', 'resource', 'console', 'unhandled') then
    raise exception 'نوع خطأ غير صالح: %', p_type using errcode = '22023';
  end if;
  v_like := case when v_search is null then null
                 else '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%' end;

  return (
    with filtered as (
      select e.*,
             public._site_error_group_key(e.type, e.message, e.file_name, e.page_url) as group_key,
             public._site_error_component_key(e.message, e.file_name, e.page_url) as component_key,
             public._site_error_source_key(e.file_name, e.page_url) as source_key
        from public.site_errors e
       where (p_status is null or e.status = p_status)
         and (p_type is null or e.type = p_type)
         and (p_since_hours is null or p_since_hours <= 0
              or e.created_at >= now() - make_interval(hours => p_since_hours))
         and (v_like is null
              or e.message ilike v_like escape '\'
              or coalesce(e.file_name, '') ilike v_like escape '\'
              or coalesce(e.page_url, '') ilike v_like escape '\'
              or coalesce(e.stack_trace, '') ilike v_like escape '\')
    ),
    grouped as (
      select group_key, status, type, component_key, source_key,
             count(*)::int as count,
             count(distinct user_id)::int as user_count,
             min(created_at) as first_seen,
             max(created_at) as last_seen,
             (array_agg(id order by created_at desc, id desc))[1] as latest_id,
             (array_agg(message order by created_at desc, id desc))[1] as message,
             (array_agg(file_name order by created_at desc, id desc))[1] as file_name,
             (array_agg(page_url order by created_at desc, id desc))[1] as page_url,
             (array_agg(stack_trace order by created_at desc, id desc))[1] as stack_trace,
             (array_agg(line_number order by created_at desc, id desc))[1] as line_number,
             (array_agg(column_number order by created_at desc, id desc))[1] as column_number,
             (array_agg(user_id order by created_at desc, id desc))[1] as latest_user_id
        from filtered
       where (p_component is null or component_key = p_component)
       group by group_key, status, type, component_key, source_key
    )
    select jsonb_build_object(
      'generated_at', now(),
      'total_groups', (select count(*) from grouped),
      'total_rows', (select coalesce(sum(count), 0) from grouped),
      'stats', (select jsonb_build_object(
          'total', count(*),
          'new', count(*) filter (where status = 'new'),
          'resolved', count(*) filter (where status = 'resolved'),
          'archived', count(*) filter (where status = 'archived'),
          'new_24h', count(*) filter (where status = 'new' and created_at >= now() - interval '24 hours'),
          'new_1h', count(*) filter (where status = 'new' and created_at >= now() - interval '1 hour')
        ) from public.site_errors),
      'groups', coalesce((select jsonb_agg(to_jsonb(g) order by g.last_seen desc, g.group_key)
                            from (select * from grouped
                                   order by last_seen desc, group_key
                                   limit v_limit offset v_offset) g), '[]'::jsonb)
    )
  );
end $$;

comment on function public.admin_site_error_groups(text, text, text, text, int, int, int) is
  'مجموعات أخطاء الموقع لصفحة /admin/errors.html: تجميع خادمي كامل بالنوع والرسالة والمصدر مع عدّ وأول/آخر ظهور وفلاتر وترقيم وعدّادات إجمالية. البوابة is_admin().';

-- ── تغيير حالة مجموعة كاملة ──────────────────────────────────────────────
create or replace function public.admin_set_site_error_group_status(
  p_group_key text,
  p_from_status text,
  p_to_status text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public'
as $$
declare v_count int;
begin
  if not public.is_admin() then
    raise exception 'غير مصرّح بتعديل أخطاء الموقع' using errcode = '42501';
  end if;
  if p_from_status not in ('new', 'resolved', 'archived')
     or p_to_status not in ('new', 'resolved', 'archived') then
    raise exception 'حالة خطأ غير صالحة' using errcode = '22023';
  end if;
  if p_group_key is null or p_group_key !~ '^[0-9a-f]{32}$' then
    raise exception 'مفتاح مجموعة غير صالح' using errcode = '22023';
  end if;
  update public.site_errors e
     set status = p_to_status
   where e.status = p_from_status
     and public._site_error_group_key(e.type, e.message, e.file_name, e.page_url) = p_group_key;
  get diagnostics v_count = row_count;
  return jsonb_build_object('updated', v_count, 'from_status', p_from_status, 'to_status', p_to_status);
end $$;

comment on function public.admin_set_site_error_group_status(text, text, text) is
  'حل/أرشفة/إعادة فتح كل صفوف مجموعة أخطاء واحدة (بمفتاح التجميع والحالة الحالية) ويعيد عدد الصفوف المتأثرة. البوابة is_admin(). لا حذف.';

-- ── الصلاحيات ────────────────────────────────────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public._site_error_source_key(text,text)',
    'public._site_error_component_key(text,text,text)',
    'public._site_error_group_key(text,text,text,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'public.owner_service_status()',
    'public.admin_site_error_groups(text,text,text,text,int,int,int)',
    'public.admin_set_site_error_group_status(text,text,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

do $$
begin
  -- إثبات التجميع: HTTP 400 من مصدرين مختلفين مفتاحان مختلفان،
  -- وHTTP 502 من نفس المصدر مختلف أيضًا، وتغيّر query لا يغيّر المفتاح.
  if public._site_error_group_key('network', 'HTTP 400: ', 'https://x.supabase.co/functions/v1/hub-agent-runtime', 'https://mad3oom.com/owner/agents.html')
     = public._site_error_group_key('network', 'HTTP 400: ', 'https://x.supabase.co/rest/v1/rpc/eo_ingest_activity', 'https://mad3oom.com/company-dashboard/') then
    raise exception 'مفتاح التجميع يدمج مصادر مختلفة';
  end if;
  if public._site_error_group_key('network', 'HTTP 400: ', 'https://x.supabase.co/functions/v1/hub-agent-runtime', null)
     = public._site_error_group_key('network', 'HTTP 502: ', 'https://x.supabase.co/functions/v1/hub-agent-runtime', null) then
    raise exception 'مفتاح التجميع يدمج أكواد HTTP مختلفة';
  end if;
  if public._site_error_group_key('network', 'Fetch failed: Failed to fetch', 'https://x.supabase.co/rest/v1/ads_settings?select=*&limit=1', null)
     <> public._site_error_group_key('network', 'Fetch failed: Failed to fetch', 'https://x.supabase.co/rest/v1/ads_settings?select=id', null) then
    raise exception 'مفتاح التجميع يتأثر بـ query string';
  end if;
  if public._site_error_component_key('HTTP 400: ', 'https://x.supabase.co/functions/v1/hub-agent-runtime', 'https://mad3oom.com/owner/agents.html') <> 'hub-agent-runtime'
     or public._site_error_component_key('[Console] [WhatsApp Integration] Failed to initialize Supabase', '/dashboard.html', 'https://wa.mad3oom.com/dashboard.html') <> 'whatsapp-dashboard'
     or public._site_error_component_key('Fetch failed: Failed to fetch', 'https://x.supabase.co/rest/v1/ads_settings?select=*', 'https://mad3oom.com/customer-dashboard.html') <> 'main-api' then
    raise exception 'تصنيف المكوّنات غير صحيح';
  end if;
  if has_function_privilege('anon', 'public.admin_site_error_groups(text,text,text,text,int,int,int)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public._site_error_group_key(text,text,text,text)', 'EXECUTE') then
    raise exception 'صلاحيات دوال المراقبة تغيّرت';
  end if;
  raise notice 'OK status_errors_monitoring: تجميع بالمصدر + مكوّنات + تجميع خادمي جاهز';
end $$;

commit;
