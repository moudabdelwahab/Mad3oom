-- ============================================================================
-- 171_owner_status_console_live.sql — لوحة حالة المالك: الحالات الخمس +
-- إشارة الأخطاء + آخر الأخطاء.
--
-- السياق: لوحة حالة المالك (owner-status-console) تعرض خمس حالات للخدمة،
-- لكن `owner_set_service_status()` (147) كان يقبل ثلاثًا فقط
-- (operational/degraded/down) فيرفض partial_outage وmaintenance بـ 22023،
-- مع أن قيدَي CHECK على `services` و`service_status_history` (014)
-- يسمحان بالخمس أصلًا. هذا الترحيل يصلح الـRPC وحده — بلا تغيير قيد
-- ولا جدول ولا سياسة — ويضيف إلى `owner_service_status()` مفتاحين
-- جديدين يقرآن `site_errors` لربط أعطال الخدمات بالأخطاء الفعلية.
--
-- ما يفعله هذا الترحيل:
--
--   ① إعادة تعريف `owner_set_service_status(uuid, text)` ليقبل الحالات
--      الخمس: operational/degraded/partial_outage/down/maintenance.
--      كل شيء آخر مطابق لـ 147 حرفيًا: بوابة المالك، ورفض الخدمة
--      الغائبة/NULL بنفس رموز الأخطاء، وتحديث services + إدخال صف في
--      service_status_history بـ response_time NULL.
--   ② توسيع `owner_service_status()` بمفتاحين جديدين (العقد الذي تبني
--      عليه الواجهة — لا تُعاد تسمية المفاتيح):
--        • "error_signal": مصفوفة، صف لكل خدمة لديها أخطاء غير ضجيج
--          في آخر 24 ساعة: service_id, service_key, errors_1h,
--          errors_24h, latest_message, latest_at. تظهر فقط الخدمات
--          التي errors_24h > 0.
--        • "recent_errors": آخر ~10 مجموعات أخطاء غير ضجيج في آخر
--          24 ساعة، مجمَّعة ببصمة الرسالة: fingerprint, message, type,
--          service_key, count, first_seen, last_seen, page_url,
--          file_name. مرتبة بـ last_seen تنازليًا، بحد 10.
--   ③ ثلاث دوال داخلية (بلا منح لأي دور، كـ `_owner_company_has_feature`
--      في 147): تعريف الضجيج، وربط صف الخطأ بخدمة، وبصمة الرسالة.
--
-- ربط الأخطاء بالخدمات (file_name أولًا، وpage_url بديلًا — بلا حساسية
-- لحالة الأحرف). مفاتيح services الحيّة هي فقط: core, database, auth,
-- payments, email, storage, dashboard, notifications — فلا صف whatsapp
-- ولا sie، وأي ربط خارج هذه القائمة يبقى غير مربوط (service_key null)
-- لكنه يظهر في recent_errors:
--   • '/auth/v1' أو مضيف auth. ← 'auth'
--   • '/storage/v1' ← 'storage'
--   • '/rest/v1' ← 'core'
--   • '/functions/v1' ← 'core' (دوال Edge؛ بلا صف خدمة مستقل)
--   • '/realtime/v1' ← 'core'
--   • 'graph.facebook.com' أو 'graph-video.facebook.com' ← null
--     (واتساب بلا صف خدمة؛ يبقى في recent_errors غير مربوط)
--   • 'api.resend.com' أو 'resend' ← 'email'
--   • أي شيء آخر ← null
--
-- استبعاد الضجيج (يطبَّق على error_signal وrecent_errors معًا، عبر دالة
-- واحدة): صفوف تطابق رسالتها أو file_name ‏facebook.com أو
-- connect.facebook.net أو fbcdn (بكسل فيسبوك: خطأ HTTP 0)، أو رسالة
-- 'Failed to load resource' لملف ثابت same-origin
-- (.png/.jpg/.jpeg/.svg/.css/.js/.woff2 — ومنها logo.png). آخر الصفوف
-- الحيّة ضجيج من هذا النوع، فبلا الاستبعاد كانت ستُحتسب أعطالًا.
-- استثناء: مضيفا Graph API ‏(graph.facebook.com / graph-video.facebook.com)
-- ليسا ضجيجًا — خطأ Graph فشل واتساب حقيقي يبقى في recent_errors غير
-- مربوط (service_key null).
-- ملاحظة: same-origin لا يمكن تحديده من الصف وحده، فالامتداد الثابت +
-- نص الرسالة هما الوكيل العملي؛ ونداء API فاشل بلا امتداد ثابت لا
-- يُستبعَد (مثل فشل /rest/v1 — يبقى إشارة عطل حقيقية).
--
-- الأمان: بلا توسيع لـ RLS على `site_errors` — الإدراج من anon يبقى كما
-- هو، والقراءة المباشرة تبقى محصورة بالمالك/الإدارة (117). مسار القراءة
-- هنا هو الـRPC نفسه: SECURITY DEFINER + `_owner_require()`، كما في 147.
--
-- قابل لإعادة التشغيل. التراجع:
-- `migrations/_rollback/171_owner_status_console_live.down.sql` (إسقاط
-- الدوال الداخلية الثلاث + إعادة الدالتين إلى نسختي 147).
-- ============================================================================

begin;

-- ── 0) الشروط المسبقة ────────────────────────────────────────────────────
-- فشل واضح بدل تعريف دوال تستدعي ما لا وجود له، أو قبول حالات يرفضها
-- قيد CHECK وقت التشغيل.
do $$
begin
  if to_regprocedure('public._owner_require()') is null then
    raise exception '171 يتطلب public._owner_require() من الترحيل 119';
  end if;
  if to_regprocedure('public.owner_service_status()') is null then
    raise exception '171 يتطلب public.owner_service_status() من الترحيل 147';
  end if;
  if to_regprocedure('public.owner_set_service_status(uuid,text)') is null then
    raise exception '171 يتطلب public.owner_set_service_status(uuid,text) من الترحيل 147';
  end if;
  if to_regclass('public.services') is null
     or to_regclass('public.service_status_history') is null
     or to_regclass('public.site_errors') is null
     or to_regclass('public.incidents') is null
     or to_regclass('public.customer_service_reports') is null
     or to_regclass('public.profiles') is null then
    raise exception '171 يتطلب جداول الخدمات/السجل/الأخطاء/الحوادث/البلاغات/الملفات (001/014/134/147)';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'services'
                    and column_name = 'service_key') then
    raise exception '171 يتطلب العمود services.service_key من الترحيل 014';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'site_errors'
                    and column_name in ('message', 'file_name', 'page_url', 'type', 'created_at')
                  group by table_name having count(*) = 5) then
    raise exception '171 يتطلب أعمدة site_errors.message/file_name/page_url/type/created_at';
  end if;
  -- قيدا CHECK يسمحان بالحالات الخمس أصلًا (014) — وإلا فشل تحديث
  -- partial_outage/maintenance وقت التشغيل بخطأ قيد بدل قبول الـRPC.
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.services'::regclass and contype = 'c'
                    and pg_get_constraintdef(oid) like '%partial_outage%'
                    and pg_get_constraintdef(oid) like '%maintenance%') then
    raise exception '171 يتطلب أن يسمح قيد حالة services بالحالات الخمس (014)';
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.service_status_history'::regclass and contype = 'c'
                    and pg_get_constraintdef(oid) like '%partial_outage%'
                    and pg_get_constraintdef(oid) like '%maintenance%') then
    raise exception '171 يتطلب أن يسمح قيد حالة service_status_history بالحالات الخمس (014)';
  end if;
end $$;


-- ============================================================================
-- داخلية: هل صف الخطأ ضجيج لا يدل على عطل؟ — تُستخدم في المفتاحين معًا
-- ============================================================================
-- ضجيج فيسبوك: بكسل/SDK (facebook.com / connect.facebook.net / fbcdn)
-- في الرسالة أو اسم الملف — خطأ HTTP 0 أو تحميل فاشل، ولا يدل على عطل
-- في أي خدمة من خدماتنا.
-- استثناء: مضيفا Graph API ‏(graph.facebook.com / graph-video.facebook.com)
-- ليسا ضجيجًا — خطأ Graph فشل خدمة واتساب حقيقي، وربطه null في
-- _site_error_service_key ليبقى في recent_errors غير مربوط؛ فلو شمله
-- نمط facebook.com هنا لصار فرع الربط ميتًا لا يصل إليه أي صف أبدًا.
-- وملف ثابت فشل تحميله: رسالة 'Failed to load resource' + امتداد ثابت
-- (.png/.jpg/.jpeg/.svg/.css/.js/.woff2) في الرسالة أو اسم الملف —
-- ومنها logo.png. نداء API فاشل بلا امتداد ثابت لا يُستبعَد.
-- داخلية: لا تُمنح لأي دور.
create or replace function public._site_error_is_noise(p_message text, p_file_name text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select (v_src like '%facebook.com%'
          and v_src not like '%graph.facebook.com%'
          and v_src not like '%graph-video.facebook.com%')
      or v_src like '%connect.facebook.net%'
      or v_src like '%fbcdn%'
      or (v_src like '%failed to load resource%'
          and v_src ~ '\.(png|jpg|jpeg|svg|css|js|woff2)([?#]|$)')
  from (select lower(coalesce(p_message, '') || ' ' || coalesce(p_file_name, '')) as v_src) s;
$$;

comment on function public._site_error_is_noise(text, text) is
  'داخلية (171): هل صف site_errors ضجيج لا يدل على عطل — فيسبوك (facebook.com/connect.facebook.net/fbcdn، عدا مضيفَي Graph API ‏graph.facebook.com/graph-video.facebook.com فخطأ Graph فشل واتساب حقيقي) أو تحميل ملف ثابت فاشل (Failed to load resource + امتداد .png/.jpg/.jpeg/.svg/.css/.js/.woff2، ومنها logo.png). تُستخدم في error_signal وrecent_errors معًا.';


-- ============================================================================
-- داخلية: ربط صف خطأ بمفتاح خدمة — file_name أولًا، وpage_url بديلًا
-- ============================================================================
-- مفاتيح services الحيّة فقط (core/database/auth/payments/email/storage/
-- dashboard/notifications)؛ بلا whatsapp ولا sie — فأي ربط خارجها يعيد
-- null ويبقى الصف غير مربوط في recent_errors. ترتيب الفحص كما في
-- التصميم: auth ثم storage ثم مسارات Supabase إلى core، ثم فيسبوك
-- (null صريح)، ثم resend إلى email.
-- داخلية: لا تُمنح لأي دور.
create or replace function public._site_error_service_key(p_file_name text, p_page_url text)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select case
    when v_src like '%/auth/v1%' or v_src ~ '://auth\.' then 'auth'
    when v_src like '%/storage/v1%' then 'storage'
    when v_src like '%/rest/v1%' then 'core'
    when v_src like '%/functions/v1%' then 'core'
    when v_src like '%/realtime/v1%' then 'core'
    when v_src like '%graph.facebook.com%' or v_src like '%graph-video.facebook.com%' then null
    when v_src like '%api.resend.com%' or v_src like '%resend%' then 'email'
    else null
  end
  from (select lower(coalesce(p_file_name, '') || ' ' || coalesce(p_page_url, '')) as v_src) s;
$$;

comment on function public._site_error_service_key(text, text) is
  'داخلية (171): مفتاح الخدمة لصف site_errors من file_name (أولًا) وpage_url (بديلًا): /auth/v1 أو مضيف auth. ← auth، و/storage/v1 ← storage، و/rest/v1 و/functions/v1 و/realtime/v1 ← core، وgraph.facebook.com ← null (بلا صف خدمة)، وapi.resend.com/resend ← email، وغير ذلك null.';


-- ============================================================================
-- داخلية: بصمة رسالة خطأ — md5 لرسالة موحَّدة
-- ============================================================================
-- التوحيد: أحرف صغيرة، ثم حذف الروابط، ثم حذف الأرقام، ثم ضغط الفراغات،
-- ثم قص 500 حرف — فتتجمع الرسائل التي تختلف برقم أو رابط فقط (مثل
-- معرّف أو زمن) في مجموعة واحدة. بلا عمود بصمة في site_errors، فتُحسب
-- هنا في SQL.
-- داخلية: لا تُمنح لأي دور.
create or replace function public._site_error_fingerprint(p_message text)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select md5(left(btrim(regexp_replace(regexp_replace(regexp_replace(
    lower(coalesce(p_message, '')),
    'https?://\S+', '', 'g'),
    '[0-9]+', '', 'g'),
    '\s+', ' ', 'g')), 500));
$$;

comment on function public._site_error_fingerprint(text) is
  'داخلية (171): بصمة md5 لرسالة site_errors بعد توحيدها (أحرف صغيرة، حذف الروابط والأرقام، ضغط الفراغات، قص 500 حرف) — لتجميع الرسائل المتماثلة في recent_errors.';


-- ============================================================================
-- ① حالة الخدمات والحوادث وملخص البلاغات + إشارة الأخطاء + آخر الأخطاء
-- ============================================================================
-- نسخة 147 حرفيًا للمفاتيح الثلاثة الأولى (services/incidents/
-- report_summary — والتجميع منسوخ من get_service_report_summary() في 014
-- لا مستدعًى، كما في 147)، مع مفتاحين جديدين:
--   • error_signal: صف لكل خدمة لديها أخطاء غير ضجيج في آخر 24 ساعة
--     (errors_24h > 0 فقط)، مع عدّادي الساعة الأخيرة واليوم، وآخر رسالة
--     ووقتها. الربط عبر _site_error_service_key على services.service_key.
--   • recent_errors: آخر 10 مجموعات أخطاء غير ضجيج في آخر 24 ساعة،
--     مجمَّعة ببصمة _site_error_fingerprint، والرسالة/النوع/الرابط/
--     الملف من أحدث صف في المجموعة، وservice_key من ربط ذلك الصف.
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
         where e.created_at >= now() - interval '24 hours'
           and not public._site_error_is_noise(e.message, e.file_name)
         group by s.id, s.service_key
        having count(*) > 0
      ) x),
    'recent_errors', (select coalesce(jsonb_agg(jsonb_build_object(
        'fingerprint', g.fingerprint,
        'message', g.message,
        'type', g.type,
        'service_key', g.service_key,
        'count', g.count,
        'first_seen', g.first_seen,
        'last_seen', g.last_seen,
        'page_url', g.page_url,
        'file_name', g.file_name
      ) order by g.last_seen desc), '[]'::jsonb)
      from (
        select public._site_error_fingerprint(e.message) as fingerprint,
               (array_agg(e.message order by e.created_at desc, e.id desc))[1] as message,
               (array_agg(e.type order by e.created_at desc, e.id desc))[1] as type,
               public._site_error_service_key(
                 (array_agg(e.file_name order by e.created_at desc, e.id desc))[1],
                 (array_agg(e.page_url order by e.created_at desc, e.id desc))[1]) as service_key,
               count(*)::int as count,
               min(e.created_at) as first_seen,
               max(e.created_at) as last_seen,
               (array_agg(e.page_url order by e.created_at desc, e.id desc))[1] as page_url,
               (array_agg(e.file_name order by e.created_at desc, e.id desc))[1] as file_name
          from public.site_errors e
         where e.created_at >= now() - interval '24 hours'
           and not public._site_error_is_noise(e.message, e.file_name)
         group by public._site_error_fingerprint(e.message)
         order by max(e.created_at) desc
         limit 10
      ) g));
end $$;

comment on function public.owner_service_status() is
  'حالة الخدمات والحوادث وملخص بلاغات العملاء للوحة المالك (147 + 171): + مفتاحا error_signal (صف لكل خدمة لديها أخطاء غير ضجيج في آخر 24 ساعة) وrecent_errors (آخر 10 مجموعات أخطاء غير ضجيج في آخر 24 ساعة، ببصمة الرسالة). الضجيج: فيسبوك وملفات ثابتة فاشلة التحميل — بلا توسيع RLS على site_errors.';


-- ============================================================================
-- ② تغيير حالة خدمة + سجل الحالات — الحالات الخمس
-- ============================================================================
-- نسخة 147 حرفيًا عدا قائمة الحالات: كانت ثلاثًا
-- (operational/degraded/down) فصارت خمسًا بإضافة partial_outage
-- وmaintenance — وهما مسموحتان أصلًا في قيدَي CHECK (014)، فالإصلاح
-- في الـRPC وحده. البوابة والرموز والكتابتان كما هما: تحديث services
-- (status + last_checked) ثم إدخال صف في service_status_history
-- بـ response_time NULL.
create or replace function public.owner_set_service_status(p_service uuid, p_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public'
as $$
declare v_row public.services%rowtype;
begin
  perform public._owner_require();
  if p_service is null then
    raise exception 'معرّف الخدمة مطلوب' using errcode = '22023';
  end if;
  if p_status not in ('operational', 'degraded', 'partial_outage', 'down', 'maintenance') then
    raise exception 'حالة خدمة غير صالحة: %' , p_status using errcode = '22023';
  end if;

  update public.services
     set status = p_status, last_checked = now()
   where id = p_service
   returning * into v_row;
  if v_row.id is null then
    raise exception 'الخدمة غير موجودة' using errcode = 'P0002';
  end if;

  insert into public.service_status_history (service_id, status, response_time)
  values (p_service, p_status, null);

  return to_jsonb(v_row);
end $$;

comment on function public.owner_set_service_status(uuid, text) is
  'تغيير حالة خدمة من لوحة المالك (147 + 171): تحديث services + إدخال service_status_history، كما في updateServiceStatus() في service-status.js. الحالات الخمس: operational/degraded/partial_outage/down/maintenance.';


-- ── الصلاحيات ────────────────────────────────────────────────────────────
-- الدالتان المعرَّضتان للمالك كما في 147 (revoke من public/anon، ومنح
-- authenticated)؛ والدوال الداخلية الثلاث بلا منح إطلاقًا — كـ
-- _owner_company_has_feature في 147 (revoke من public/anon/authenticated).
do $$
declare f text;
begin
  foreach f in array array['public._site_error_is_noise(text,text)',
                           'public._site_error_service_key(text,text)',
                           'public._site_error_fingerprint(text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['public.owner_service_status()',
                           'public.owner_set_service_status(uuid,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ── التحقق ──────────────────────────────────────────────────────────────
do $$
declare v_missing text[];
begin
  select array_agg(x) into v_missing from (values
    ('public.owner_service_status()'),
    ('public.owner_set_service_status(uuid,text)'),
    ('public._site_error_is_noise(text,text)'),
    ('public._site_error_service_key(text,text)'),
    ('public._site_error_fingerprint(text)')
  ) as t(x)
  where to_regprocedure(t.x) is null;
  if v_missing is not null then
    raise exception '171: دوال مفقودة بعد التطبيق: %', v_missing;
  end if;
  if not has_function_privilege('authenticated', 'public.owner_service_status()', 'EXECUTE')
     or has_function_privilege('anon', 'public.owner_service_status()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public._site_error_is_noise(text,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public._site_error_service_key(text,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public._site_error_fingerprint(text)', 'EXECUTE') then
    raise exception '171: صلاحيات الدوال تغيّرت';
  end if;
  -- الحالات الخمس في جسم set_service_status فعلًا (وإلا فالإصلاح لم يُطبَّق):
  if position('partial_outage' in pg_get_functiondef('public.owner_set_service_status(uuid,text)'::regprocedure)) = 0
     or position('maintenance' in pg_get_functiondef('public.owner_set_service_status(uuid,text)'::regprocedure)) = 0 then
    raise exception '171: owner_set_service_status لا تقبل الحالات الخمس بعد';
  end if;
  -- المفتاحان الجديدان في جسم owner_service_status فعلًا:
  if position('error_signal' in pg_get_functiondef('public.owner_service_status()'::regprocedure)) = 0
     or position('recent_errors' in pg_get_functiondef('public.owner_service_status()'::regprocedure)) = 0 then
    raise exception '171: owner_service_status بلا مفتاحي error_signal/recent_errors';
  end if;
  raise notice 'OK 171: الحالات الخمس + error_signal وrecent_errors جاهزة — بلا تغيير سياسات';
end $$;

commit;
