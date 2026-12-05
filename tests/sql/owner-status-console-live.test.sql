-- ============================================================================
-- اختبار تنفيذي لـ migrations/171_owner_status_console_live.sql.
--
-- يثبّت الخصائص التي طُلبت صراحةً، كل واحدة تفشل إن انكسرت:
--
--   ① غير المالك يُرفض بـ 42501 في الدالتين (owner_service_status و
--      owner_set_service_status).
--   ② `owner_set_service_status()`: الحالات الخمس كلها تُقبل
--      (operational/degraded/partial_outage/down/maintenance)، وحالة غير
--      صالحة 22023، وخدمة مفقودة P0002، ومعرّف NULL ‏22023، ونجاح يحدّث
--      الخدمة ويُدخل صف سجل بـ response_time NULL.
--   ③ `owner_service_status()` → "error_signal": الربط بالخدمة
--      (/auth/v1→auth، و/rest/v1 و/functions/v1→core، و/storage/v1→
--      storage، وapi.resend.com→email، وgraph.facebook.com→null بلا
--      صف)، وعدّادا الساعة الأخيرة والـ24 ساعة، وآخر رسالة ووقتها،
--      واستبعاد الضجيج (فيسبوك وملف ثابت فاشل مثل logo.png)، واستبعاد
--      ما هو أقدم من 24 ساعة.
--   ④ `owner_service_status()` → "recent_errors": تجميع ببصمة الرسالة
--      (رسالتان تختلفان برقم فقط مجموعة واحدة بعدّاد 2)، وترتيب
--      last_seen تنازليًا، وحد 10، ونافذة 24 ساعة، واستبعاد الضجيج،
--      وظهور غير المربوط (graph.facebook.com) بـ service_key null.
--   ⑤ التراجع يسقط الدوال الداخلية الثلاث ويعيد الدالتين إلى نسختي 147
--      (ثلاث حالات فقط، وبلا مفتاحي error_signal وrecent_errors)، ثم
--      إعادة تطبيق 171 بعد التراجع تنجح.
--
-- النمط منسوخ من owner-no-redirect-147.test.sql: دور authenticated
-- حقيقي + ادعاء JWT عبر request.jwt.claim.sub، لأن postgres يتجاوز RLS.
-- والمتعاونون يُبذَرون بنسخ دنيا تحاكي توقيعاتها الحية: owner_capability
-- عبر test.is_owner، و_owner_require() يرفع 42501 بلا قدرة owner_only.
-- ودالتا 147 (owner_service_status وowner_set_service_status) منسوختان
-- حرفيًا من migrations/_rollback/171_owner_status_console_live.down.sql
-- (وهو نفسه جسم 147) لأن 171 يشترط وجودهما قبل التطبيق — لا تُنفَّذ
-- 147 كاملةً هنا، فهذا الاختبار يثبّت 171 وحدها.
-- وجداول services/service_status_history تحمل قيدَي CHECK بالحالات
-- الخمس كما في 014 (شرط مسبق في 171)، وsite_errors منسوخ من 134
-- بالأعمدة التي يقرؤها الترحيل وحدها.
--
-- لم تُنفَّذ محليًا إن غاب Postgres (run-sql-tests.sh يتخطاها بصوت عالٍ) —
-- تُنفَّذ في CI.
-- ============================================================================
\set ON_ERROR_STOP on
\pset tuples_only on

CREATE SCHEMA IF NOT EXISTS auth;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid; $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
GRANT USAGE ON SCHEMA auth, public TO authenticated, anon;

-- ── بذور الجداول (الأعمدة التي يقرؤها الترحيل وحدها) ────────────────────
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, email text, full_name text, role text DEFAULT 'user',
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, description text,
  status text DEFAULT 'operational' CHECK (status IN ('operational','degraded','partial_outage','down','maintenance')),
  response_time integer, service_key text,
  status_changed_at timestamptz, last_checked timestamptz,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.service_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), service_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('operational','degraded','partial_outage','down','maintenance')),
  response_time integer, created_at timestamptz DEFAULT now());
CREATE TABLE public.incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, description text,
  status text DEFAULT 'investigating', affected_services text[] DEFAULT '{}',
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  resolved_at timestamptz);
CREATE TABLE public.customer_service_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
  service_id uuid NOT NULL, incident_id uuid, episode_key text NOT NULL,
  status text NOT NULL DEFAULT 'open', source text NOT NULL DEFAULT 'customer_portal',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.site_errors (
  id uuid DEFAULT gen_random_uuid() NOT NULL, type text NOT NULL, message text NOT NULL,
  stack_trace text, page_url text, file_name text, line_number integer,
  column_number integer, user_id uuid, user_agent text,
  status text DEFAULT 'new'::text, created_at timestamp with time zone DEFAULT now());

-- ── بذور الدوال التي يعتمد عليها الترحيل (نسخ دنيا) ─────────────────────
CREATE OR REPLACE FUNCTION public.owner_capability(p_cap text) RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT current_setting('test.is_owner', true) = '1'; $$;
CREATE OR REPLACE FUNCTION public._owner_require() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
begin
  if not coalesce(public.owner_capability('owner_only'), false) then
    raise exception 'لوحة المالك في سياق «مالك المنصة» فقط' using errcode = '42501';
  end if;
end $$;

-- ── دالتا 147 حرفيًا (من ملف تراجع 171) — شرط مسبق لتطبيق 171 ───────────
CREATE OR REPLACE FUNCTION public.owner_service_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    ) x));
end $function$
;

CREATE OR REPLACE FUNCTION public.owner_set_service_status(p_service uuid, p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_row public.services%rowtype;
begin
  perform public._owner_require();
  if p_service is null then
    raise exception 'معرّف الخدمة مطلوب' using errcode = '22023';
  end if;
  if p_status not in ('operational', 'degraded', 'down') then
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
end $function$
;

-- ── تطبيق 171 ────────────────────────────────────────────────────────────
\i migrations/171_owner_status_console_live.sql

-- ── بذور البيانات ───────────────────────────────────────────────────────
DO $$
DECLARE
  v_owner uuid := '11111111-1111-4111-8111-111111111111';
  v_user1 uuid := '55555555-5555-4555-8555-555555555555';
BEGIN
  INSERT INTO public.profiles (id, full_name, email, role) VALUES
    (v_owner, 'مالك المنصة', 'owner@mad3oom.com', 'platform_owner'),
    (v_user1, 'عميل أول', 'user1@example.com', 'user');
  INSERT INTO public.services (id, name, service_key, status) VALUES
    ('a0000000-0000-4000-8000-000000000001', 'المنصة', 'core', 'operational'),
    ('a0000000-0000-4000-8000-000000000002', 'المصادقة', 'auth', 'operational'),
    ('a0000000-0000-4000-8000-000000000003', 'التخزين', 'storage', 'operational'),
    ('a0000000-0000-4000-8000-000000000004', 'البريد', 'email', 'operational'),
    ('a0000000-0000-4000-8000-000000000005', 'لوحة التحكم', 'dashboard', 'operational');
  -- أخطاء إشارة ③: auth ×2 (واحد في الساعة الأخيرة)، وcore ×3 (اثنان في
  -- الساعة الأخيرة) وواحد أقدم من 24 ساعة مستبعَد، وemail ×1، وstorage ×1
  -- (ملف ‎.png في file_name وحده لا يستبعِده — الرسالة ليست تحميل ملف
  -- فاشل)، وضجيج فيسبوك وlogo.png مستبعَدان، وواتساب (graph) غير مربوط.
  INSERT INTO public.site_errors (type, message, file_name, page_url, created_at) VALUES
    ('network', 'HTTP 500: Internal Server Error',
     'https://xyz.supabase.co/auth/v1/token?grant_type=password',
     'https://mad3oom.com/login.html', now() - interval '30 minutes'),
    ('network', 'HTTP 500: Internal Server Error',
     'https://xyz.supabase.co/auth/v1/user',
     'https://mad3oom.com/login.html', now() - interval '5 hours'),
    ('network', 'Failed to fetch',
     'https://xyz.supabase.co/rest/v1/tickets',
     'https://mad3oom.com/admin/tickets.html', now() - interval '20 minutes'),
    ('network', 'HTTP 502: Bad Gateway',
     'https://xyz.supabase.co/functions/v1/muse-chat-reply',
     'https://mad3oom.com/owner-dashboard.html', now() - interval '3 hours'),
    ('network', 'HTTP 503: Service Unavailable',
     'https://xyz.supabase.co/rest/v1/rpc/owner_service_status',
     'https://mad3oom.com/owner/status.html', now() - interval '50 minutes'),
    ('network', 'Failed to fetch',
     'https://xyz.supabase.co/rest/v1/tickets',
     'https://mad3oom.com/admin/tickets.html', now() - interval '26 hours'),
    ('network', 'HTTP 401: Unauthorized',
     'https://api.resend.com/emails',
     'https://mad3oom.com/', now() - interval '2 hours'),
    ('network', 'HTTP 403: Forbidden',
     'https://xyz.supabase.co/storage/v1/object/public/avatars/x.png',
     'https://mad3oom.com/', now() - interval '45 minutes'),
    ('network', 'Failed to load resource: https://connect.facebook.net/en_US/fbevents.js',
     'https://connect.facebook.net/en_US/fbevents.js',
     'https://mad3oom.com/', now() - interval '10 minutes'),
    ('network', 'Failed to load resource: the server responded with a status of 404 (Not Found) https://mad3oom.com/logo.png',
     'https://mad3oom.com/logo.png',
     'https://mad3oom.com/', now() - interval '15 minutes'),
    ('network', 'HTTP 400: (#133012) number already linked',
     'https://graph.facebook.com/v21.0/01274000741/messages',
     'https://mad3oom.com/', now() - interval '40 minutes');
END $$;

-- ① غير المالك يُرفض بـ 42501 في الدالتين.
DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
  PERFORM set_config('test.is_owner', '0', true);
  BEGIN PERFORM public.owner_service_status(); RAISE EXCEPTION 'FAIL ①: service_status not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '42501' THEN RAISE EXCEPTION 'FAIL ①: service_status wrong code %: expected 42501', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_set_service_status('a0000000-0000-4000-8000-000000000001', 'down'); RAISE EXCEPTION 'FAIL ①: set_service_status not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '42501' THEN RAISE EXCEPTION 'FAIL ①: set_service_status wrong code %: expected 42501', SQLSTATE; END IF; END;
  RAISE NOTICE 'PASS ① غير المالك يُرفض بـ 42501 في الدالتين';
END $$;

-- ② الحالات الخمس تُقبل، والحراس والنجاح والسجل.
DO $$
DECLARE r jsonb; v_hist int; v_st text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  -- كل حالة من الخمس تُقبل على خدمة لوحة التحكم (بلا أخطاء).
  FOREACH v_st IN ARRAY ARRAY['operational','degraded','partial_outage','down','maintenance'] LOOP
    r := public.owner_set_service_status('a0000000-0000-4000-8000-000000000005', v_st);
    IF (r ->> 'status') <> v_st THEN RAISE EXCEPTION 'FAIL ②: status % not accepted: %', v_st, r; END IF;
  END LOOP;
  SELECT count(*) INTO v_hist FROM public.service_status_history
    WHERE service_id = 'a0000000-0000-4000-8000-000000000005' AND response_time IS NULL;
  IF v_hist <> 5 THEN RAISE EXCEPTION 'FAIL ②: expected 5 history rows with NULL response_time, got %', v_hist; END IF;
  IF (SELECT status FROM public.services WHERE id = 'a0000000-0000-4000-8000-000000000005') <> 'maintenance' THEN RAISE EXCEPTION 'FAIL ②: services row not at last status'; END IF;
  BEGIN PERFORM public.owner_set_service_status('a0000000-0000-4000-8000-000000000001', 'broken'); RAISE EXCEPTION 'FAIL ②: bad status not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ②: bad status wrong code %: expected 22023', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_set_service_status('a0000000-0000-4000-8000-000000000099', 'down'); RAISE EXCEPTION 'FAIL ②: missing service not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> 'P0002' THEN RAISE EXCEPTION 'FAIL ②: missing service wrong code %: expected P0002', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_set_service_status(null, 'down'); RAISE EXCEPTION 'FAIL ②: null service not rejected';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ②: null service wrong code %: expected 22023', SQLSTATE; END IF; END;
  RAISE NOTICE 'PASS ② الحالات الخمس تُقبل + حراس + تحديث + 5 صفوف سجل بـ response_time NULL';
END $$;

-- ③ error_signal: الربط والعدّادان وآخر رسالة واستبعاد الضجيج والقديم.
DO $$
DECLARE r jsonb; v_sig jsonb; v_n int;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_service_status();
  IF NOT (r ? 'error_signal') OR NOT (r ? 'recent_errors') THEN RAISE EXCEPTION 'FAIL ③: 171 keys missing: %', r; END IF;
  IF jsonb_array_length(r -> 'error_signal') <> 4 THEN RAISE EXCEPTION 'FAIL ③: error_signal expected 4 services, got %', r -> 'error_signal'; END IF;
  -- core: 3 في 24 ساعة (اثنان في الساعة الأخيرة)، وآخر رسالة «Failed to fetch».
  SELECT x INTO v_sig FROM jsonb_array_elements(r -> 'error_signal') x WHERE (x ->> 'service_key') = 'core';
  IF v_sig IS NULL THEN RAISE EXCEPTION 'FAIL ③: core signal missing: %', r -> 'error_signal'; END IF;
  IF (v_sig ->> 'errors_1h') <> '2' OR (v_sig ->> 'errors_24h') <> '3' THEN RAISE EXCEPTION 'FAIL ③: core counts wrong: %', v_sig; END IF;
  IF (v_sig ->> 'latest_message') <> 'Failed to fetch' THEN RAISE EXCEPTION 'FAIL ③: core latest_message wrong: %', v_sig; END IF;
  IF (v_sig ->> 'service_id') <> 'a0000000-0000-4000-8000-000000000001' THEN RAISE EXCEPTION 'FAIL ③: core service_id wrong: %', v_sig; END IF;
  IF (v_sig ->> 'latest_at') IS NULL THEN RAISE EXCEPTION 'FAIL ③: core latest_at missing: %', v_sig; END IF;
  -- auth: 2 في 24 ساعة (واحد في الساعة الأخيرة).
  SELECT x INTO v_sig FROM jsonb_array_elements(r -> 'error_signal') x WHERE (x ->> 'service_key') = 'auth';
  IF v_sig IS NULL OR (v_sig ->> 'errors_1h') <> '1' OR (v_sig ->> 'errors_24h') <> '2' THEN RAISE EXCEPTION 'FAIL ③: auth counts wrong: %', v_sig; END IF;
  IF (v_sig ->> 'latest_message') <> 'HTTP 500: Internal Server Error' THEN RAISE EXCEPTION 'FAIL ③: auth latest_message wrong: %', v_sig; END IF;
  -- email: 1 في 24 ساعة، وصفر في الساعة الأخيرة.
  SELECT x INTO v_sig FROM jsonb_array_elements(r -> 'error_signal') x WHERE (x ->> 'service_key') = 'email';
  IF v_sig IS NULL OR (v_sig ->> 'errors_1h') <> '0' OR (v_sig ->> 'errors_24h') <> '1' THEN RAISE EXCEPTION 'FAIL ③: email counts wrong: %', v_sig; END IF;
  -- storage: 1 في 24 ساعة وفي الساعة الأخيرة (‎.png في file_name وحده لا يستبعِد).
  SELECT x INTO v_sig FROM jsonb_array_elements(r -> 'error_signal') x WHERE (x ->> 'service_key') = 'storage';
  IF v_sig IS NULL OR (v_sig ->> 'errors_1h') <> '1' OR (v_sig ->> 'errors_24h') <> '1' THEN RAISE EXCEPTION 'FAIL ③: storage counts wrong: %', v_sig; END IF;
  -- بلا صف بمفتاح null (واتساب graph غير مربوط لا يظهر هنا)، وبلا أثر لضجيج
  -- فيسبوك أو logo.png في أي رسالة أخيرة.
  SELECT count(*) INTO v_n FROM jsonb_array_elements(r -> 'error_signal') x WHERE (x ->> 'service_key') IS NULL;
  IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL ③: error_signal must not contain null service_key'; END IF;
  IF (r -> 'error_signal')::text LIKE '%facebook%' OR (r -> 'error_signal')::text LIKE '%logo.png%' THEN RAISE EXCEPTION 'FAIL ③: noise leaked into error_signal: %', r -> 'error_signal'; END IF;
  RAISE NOTICE 'PASS ③ error_signal: ربط core/auth/storage/email + عدّادا 1h/24h + آخر رسالة، بلا ضجيج ولا قديم ولا غير مربوط';
END $$;

-- ④ recent_errors: التجميع بالبصمة والترتيب والحد والنافذة والضجيج.
DO $$
DECLARE r jsonb; v_g jsonb; v_n int; v_first text; v_last text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  r := public.owner_service_status();
  -- رسالتا «HTTP 500» المتطابقتان مجموعة واحدة بعدّاد 2 (والبصمة نفسها
  -- رغم اختلاف الرابط والوقت).
  SELECT x INTO v_g FROM jsonb_array_elements(r -> 'recent_errors') x WHERE (x ->> 'message') = 'HTTP 500: Internal Server Error';
  IF v_g IS NULL THEN RAISE EXCEPTION 'FAIL ④: HTTP 500 group missing: %', r -> 'recent_errors'; END IF;
  IF (v_g ->> 'count') <> '2' THEN RAISE EXCEPTION 'FAIL ④: HTTP 500 group count expected 2, got %', v_g; END IF;
  IF (v_g ->> 'service_key') <> 'auth' THEN RAISE EXCEPTION 'FAIL ④: HTTP 500 group service_key expected auth, got %', v_g; END IF;
  IF (v_g ->> 'fingerprint') IS NULL OR length(v_g ->> 'fingerprint') <> 32 THEN RAISE EXCEPTION 'FAIL ④: fingerprint must be md5 hex: %', v_g; END IF;
  -- رسالتان تختلفان برقم فقط تتجمعان (التوحيد يحذف الأرقام).
  INSERT INTO public.site_errors (type, message, file_name, page_url, created_at) VALUES
    ('network', 'تعذر تحميل التذكرة 12345', 'https://xyz.supabase.co/rest/v1/tickets', 'https://mad3oom.com/', now() - interval '25 minutes'),
    ('network', 'تعذر تحميل التذكرة 67890', 'https://xyz.supabase.co/rest/v1/tickets', 'https://mad3oom.com/', now() - interval '5 minutes');
  r := public.owner_service_status();
  SELECT x INTO v_g FROM jsonb_array_elements(r -> 'recent_errors') x WHERE (x ->> 'message') = 'تعذر تحميل التذكرة 67890';
  IF v_g IS NULL OR (v_g ->> 'count') <> '2' THEN RAISE EXCEPTION 'FAIL ④: digit-only-different messages must group with count 2: %', v_g; END IF;
  IF (v_g ->> 'service_key') <> 'core' THEN RAISE EXCEPTION 'FAIL ④: grouped message service_key expected core, got %', v_g; END IF;
  -- واتساب (graph) يظهر في recent_errors بـ service_key null.
  SELECT x INTO v_g FROM jsonb_array_elements(r -> 'recent_errors') x WHERE (x ->> 'message') LIKE '%133012%';
  IF v_g IS NULL OR (v_g ->> 'service_key') IS NOT NULL THEN RAISE EXCEPTION 'FAIL ④: graph.facebook.com must appear unmapped (null service_key): %', v_g; END IF;
  -- الضجيج والقديم غائبان تمامًا من recent_errors.
  IF (r -> 'recent_errors')::text LIKE '%facebook.net%' OR (r -> 'recent_errors')::text LIKE '%logo.png%' THEN RAISE EXCEPTION 'FAIL ④: noise leaked into recent_errors'; END IF;
  SELECT count(*) INTO v_n FROM jsonb_array_elements(r -> 'recent_errors') x WHERE (x ->> 'message') = 'Failed to fetch' AND (x ->> 'count') <> '1';
  IF v_n <> 0 THEN RAISE EXCEPTION 'FAIL ④: 26h-old Failed to fetch must not inflate the group'; END IF;
  -- الترتيب last_seen تنازليًا.
  SELECT (x ->> 'last_seen') INTO v_first FROM jsonb_array_elements(r -> 'recent_errors') WITH ORDINALITY AS t(x, o) ORDER BY o LIMIT 1;
  SELECT (x ->> 'last_seen') INTO v_last FROM jsonb_array_elements(r -> 'recent_errors') WITH ORDINALITY AS t(x, o) ORDER BY o DESC LIMIT 1;
  IF v_first < v_last THEN RAISE EXCEPTION 'FAIL ④: recent_errors not ordered by last_seen desc'; END IF;
  RAISE NOTICE 'PASS ④ recent_errors: تجميع بالبصمة (مطابق + أرقام فقط) + ترتيب + غير مربوط null، بلا ضجيج ولا قديم';
END $$;

-- ④ب الحد 10: 12 رسالة مميزة في آخر 24 ساعة → 10 فقط، والأقدم غائبان.
DO $$
DECLARE r jsonb; v_n int; v_msgs text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  DELETE FROM public.site_errors;
  -- رسائل مميزة بحروف لا أرقام (التوحيد يحذف الأرقام فلا يميّز بها).
  INSERT INTO public.site_errors (type, message, file_name, page_url, created_at)
  SELECT 'network', 'فشل الاتصال بالخدمة ' || ch, 'https://xyz.supabase.co/rest/v1/tickets', 'https://mad3oom.com/', now() - (i || ' hours')::interval
    FROM unnest(ARRAY['أ','ب','ج','د','هـ','و','ز','ح','ط','ي','ك','ل']) WITH ORDINALITY AS t(ch, i);
  -- صف أقدم من 24 ساعة برسالة مميزة — يجب ألا يظهر.
  INSERT INTO public.site_errors (type, message, file_name, page_url, created_at) VALUES
    ('network', 'فشل الاتصال بالخدمة م', 'https://xyz.supabase.co/rest/v1/tickets', 'https://mad3oom.com/', now() - interval '25 hours');
  r := public.owner_service_status();
  IF jsonb_array_length(r -> 'recent_errors') <> 10 THEN RAISE EXCEPTION 'FAIL ④ب: recent_errors expected exactly 10, got %', r -> 'recent_errors'; END IF;
  v_msgs := (r -> 'recent_errors')::text;
  IF v_msgs LIKE '%الخدمة ك%' OR v_msgs LIKE '%الخدمة ل%' THEN RAISE EXCEPTION 'FAIL ④ب: oldest two groups must be cut by the limit'; END IF;
  IF v_msgs LIKE '%الخدمة م%' THEN RAISE EXCEPTION 'FAIL ④ب: 25h-old row must be outside the window'; END IF;
  IF (r -> 'error_signal')::text LIKE '%الخدمة م%' THEN RAISE EXCEPTION 'FAIL ④ب: 25h-old row leaked into error_signal'; END IF;
  -- آخر ظهور أولًا: أحدث مجموعة (أ) قبل الأقدم في المصفوفة.
  IF position('الخدمة أ' in v_msgs) > position('الخدمة ي' in v_msgs) THEN RAISE EXCEPTION 'FAIL ④ب: recent_errors not ordered newest first'; END IF;
  RAISE NOTICE 'PASS ④ب recent_errors: حد 10 + نافذة 24 ساعة + ترتيب الأحدث أولًا';
END $$;

-- ⑤ التراجع يعيد نسختي 147 ويسقط الدوال الداخلية، ثم إعادة تطبيق 171 تنجح.
\i migrations/_rollback/171_owner_status_console_live.down.sql
DO $$
DECLARE r jsonb;
BEGIN
  IF to_regprocedure('public._site_error_is_noise(text,text)') IS NOT NULL
     OR to_regprocedure('public._site_error_service_key(text,text)') IS NOT NULL
     OR to_regprocedure('public._site_error_fingerprint(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL ⑤: rollback left a 171 internal function behind';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  BEGIN PERFORM public.owner_set_service_status('a0000000-0000-4000-8000-000000000001', 'partial_outage'); RAISE EXCEPTION 'FAIL ⑤: rollback still accepts partial_outage';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ⑤: rollback partial_outage wrong code %: expected 22023', SQLSTATE; END IF; END;
  BEGIN PERFORM public.owner_set_service_status('a0000000-0000-4000-8000-000000000001', 'maintenance'); RAISE EXCEPTION 'FAIL ⑤: rollback still accepts maintenance';
    EXCEPTION WHEN OTHERS THEN IF SQLSTATE <> '22023' THEN RAISE EXCEPTION 'FAIL ⑤: rollback maintenance wrong code %: expected 22023', SQLSTATE; END IF; END;
  r := public.owner_service_status();
  IF (r ? 'error_signal') OR (r ? 'recent_errors') THEN RAISE EXCEPTION 'FAIL ⑤: rollback still returns 171 keys: %', r; END IF;
  IF jsonb_array_length(r -> 'services') <> 5 THEN RAISE EXCEPTION 'FAIL ⑤: rollback broke the 147 keys: %', r; END IF;
  RAISE NOTICE 'PASS ⑤ التراجع يعيد نسختي 147 (ثلاث حالات، بلا مفتاحي 171) ويسقط الدوال الداخلية';
END $$;

-- ⑤ب إعادة تطبيق 171 بعد التراجع تنجح.
\i migrations/171_owner_status_console_live.sql
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  PERFORM set_config('test.is_owner', '1', true);
  IF to_regprocedure('public._site_error_is_noise(text,text)') IS NULL
     OR to_regprocedure('public._site_error_service_key(text,text)') IS NULL
     OR to_regprocedure('public._site_error_fingerprint(text)') IS NULL THEN
    RAISE EXCEPTION 'FAIL ⑤ب: re-apply left a 171 internal function missing';
  END IF;
  r := public.owner_set_service_status('a0000000-0000-4000-8000-000000000001', 'partial_outage');
  IF (r ->> 'status') <> 'partial_outage' THEN RAISE EXCEPTION 'FAIL ⑤ب: re-apply did not restore five statuses: %', r; END IF;
  r := public.owner_service_status();
  IF NOT (r ? 'error_signal') OR NOT (r ? 'recent_errors') THEN RAISE EXCEPTION 'FAIL ⑤ب: re-apply did not restore 171 keys: %', r; END IF;
  RAISE NOTICE 'PASS ⑤ب إعادة تطبيق 171 بعد التراجع تنجح';
END $$;

SELECT 'ALL 171 TESTS PROVEN' AS result;
