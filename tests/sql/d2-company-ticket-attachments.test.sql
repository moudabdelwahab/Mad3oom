-- اختبار تنفيذي لـ migrations/20261223230000_company_ticket_attachments.sql (D2)
--
-- ما يثبته (بيانات اصطناعية، Postgres محلي معزول):
--   • BUCKET-LIMITS: ‏tickets صار بحدّ 10485760 وقائمة mime المعتمدة بلا
--     svg/html/zip (إنفاذ الرفع نفسه عند واجهة Supabase Storage، لا هنا).
--   • DEPTH3-COMPANY-ALLOWED: وكيل شركة يرفع كائنًا وصفًا بمسار
--     <uid>/<ticket_id>/<file> (يرضي سياسة 098 كما هي).
--   • DEPTH2-COMPANY-STORAGE-REJECTED: كائن عمق 2 من وكيل شركة مرفوض
--     (42501)، وأشكال اليتيم (عمق 4/مجلد غيره/تذكرة وهمية) مرفوضة
--     بتشديد D2 لسياستي 030/098؛ مصفوفة الصلاحيات الكاملة في
--     d2-attachment-view-permission.test.sql.
--   • CROSS-COMPANY-SELECT-DENIED: وكيل شركة أخرى لا يرى الصف ولا الكائن.
--   • REPLY-OTHER-TICKET-REJECTED / FILEPATH-OTHER-TICKET-REJECTED: الربط.
--   • OVERSIZE / ZERO-SIZE / WRONG-MIME (svg/zip/html): قيود CHECK.
--   • CUSTOMER-DEPTH2-ALLOWED / STAFF-DEPTH2-ALLOWED: المسارات القائمة باقية،
--     والطاقم نفسه ملزم بالربط (STAFF-FILEPATH-OTHER-REJECTED).
--   • LINK-ROW-051-ALIVE: صف رابط text/html بلا file_path (دالة 051) يمرّ
--     قبل الترحيل وبعده — لا كسر للفواتير.
--   • PRECHECK-ABORT: صف مخالف قائم يُجهض إعادة التطبيق (يظهر ERROR متوقع
--     من psql أثناء هذا القسم وحده) ولا يتغير شيء.
--   • RE-APPLY idempotent، وROLLBACK-GUARD ثم ROLLBACK-RESTORES.
--
-- النمط كما في باقي tests/sql: ننمذج ما يعتمد عليه الترحيل فقط —
-- auth.uid() كما في Supabase، ودوال الوصول بصيغ مبسطة موثقة (عضوية شركة
-- من جدول stub؛ الصيغ الحية أغنى صلاحياتٍ لكن بواباتها نفسها هنا).
\set ON_ERROR_STOP on
\pset tuples_only on

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid; $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
END $$;

-- ── جداول بصيغة الإنتاج (134) + stubs ──────────────────────────────────────
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text DEFAULT 'user');
CREATE TABLE public.tickets (id uuid PRIMARY KEY, user_id uuid NOT NULL, company_id uuid, scope text DEFAULT 'company');
CREATE TABLE public.ticket_replies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ticket_id uuid NOT NULL, user_id uuid NOT NULL, message text NOT NULL DEFAULT '', is_internal boolean DEFAULT false);
CREATE TABLE public.ticket_attachments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ticket_id uuid NOT NULL, reply_id uuid, file_url text NOT NULL, file_name text, file_size bigint, mime_type text, uploaded_by uuid, created_at timestamptz DEFAULT now() NOT NULL, file_path text);
CREATE TABLE public.stub_company_members (user_id uuid, company_id uuid);
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid);
CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$ SELECT (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1]; $$;

-- دوال وصول مبسطة (بوابات الإنتاج نفسها: عضوية/مالك/طاقم)
CREATE OR REPLACE FUNCTION public._company_permissions_on() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.company_permissions', true),'on') = 'on'; $$;
CREATE OR REPLACE FUNCTION public._company_ticket_access(p_ticket uuid, p_perm text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.tickets t JOIN public.stub_company_members m
                  ON m.company_id = t.company_id
                 WHERE t.id = p_ticket AND m.user_id = auth.uid()); $$;
CREATE OR REPLACE FUNCTION public.can_access_ticket(p_ticket uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.tickets t WHERE t.id = p_ticket AND t.user_id = auth.uid()); $$;
CREATE OR REPLACE FUNCTION public.is_platform_staff() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','support')); $$;
CREATE OR REPLACE FUNCTION public.ticket_in_my_scope(p_ticket uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.tickets t JOIN public.stub_company_members m
                  ON m.company_id = t.company_id
                 WHERE t.id = p_ticket AND m.user_id = auth.uid()); $$;
-- storage_ticket_id حرفيًا من 028
CREATE OR REPLACE FUNCTION public.storage_ticket_id(p_name text) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE AS $$
declare parts text[]; v uuid;
begin
  parts := string_to_array(coalesce(p_name,''), '/');
  if array_length(parts,1) >= 3 then
    begin v := parts[2]::uuid; return v; exception when others then null; end;
  end if;
  if array_length(parts,1) >= 2 then
    begin v := parts[1]::uuid; return v; exception when others then null; end;
  end if;
  return null;
end $$;

-- ── سياسات ما قبل D2 حرفيًا (028/035/098) ──────────────────────────────────
ALTER TABLE public.ticket_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_team_select ON public.ticket_attachments FOR SELECT
  USING ((SELECT public._company_permissions_on()) AND public._company_ticket_access(ticket_id, 'view'));
CREATE POLICY company_team_insert ON public.ticket_attachments FOR INSERT
  WITH CHECK ((SELECT public._company_permissions_on()) AND uploaded_by = auth.uid()
              AND public._company_ticket_access(ticket_id, 'reply'));
CREATE POLICY "Owner can view own ticket attachments" ON public.ticket_attachments
  FOR SELECT USING (public.can_access_ticket(ticket_id));
CREATE POLICY "Owner can upload attachments to own ticket" ON public.ticket_attachments
  FOR INSERT WITH CHECK (public.can_access_ticket(ticket_id));
CREATE POLICY "Staff can view all attachments" ON public.ticket_attachments
  FOR SELECT USING (public.is_platform_staff());
CREATE POLICY "Staff can upload attachments" ON public.ticket_attachments
  FOR INSERT WITH CHECK (public.is_platform_staff());
CREATE POLICY "Company scope can view ticket attachments" ON public.ticket_attachments
  FOR SELECT USING (public.ticket_in_my_scope(ticket_id));
CREATE POLICY "Company scope can attach to scoped tickets" ON public.ticket_attachments
  FOR INSERT WITH CHECK (public.ticket_in_my_scope(ticket_id));
CREATE POLICY company_team_ticket_files ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'tickets' AND (SELECT public._company_permissions_on())
         AND public._company_ticket_access(public.storage_ticket_id(name), 'view'));
CREATE POLICY company_team_ticket_upload ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'tickets' AND (SELECT public._company_permissions_on())
              AND (storage.foldername(name))[1] = auth.uid()::text
              AND public._company_ticket_access(public.storage_ticket_id(name), 'reply'));
CREATE POLICY "tickets_read_own_or_staff" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'tickets' AND (public.is_platform_staff()
         OR (storage.foldername(name))[1] = auth.uid()::text
         OR public.can_access_ticket(public.storage_ticket_id(name))));

GRANT USAGE ON SCHEMA public, storage, auth TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT SELECT, INSERT ON storage.objects TO authenticated;
GRANT SELECT ON storage.buckets TO authenticated;

-- ── بذرة اصطناعية ──────────────────────────────────────────────────────────
-- agentA=1111.. شركة A ‏(aaaa..) تذكرة tA ‏(a1a1..)؛ agentB=2222.. شركة B تذكرة tB؛
-- customer=3333.. مالك tA؛ staff=4444..
INSERT INTO public.profiles VALUES
  ('11111111-1111-1111-1111-111111111111','user'),
  ('22222222-2222-2222-2222-222222222222','user'),
  ('33333333-3333-3333-3333-333333333333','user'),
  ('44444444-4444-4444-4444-444444444444','support');
INSERT INTO public.stub_company_members VALUES
  ('11111111-1111-1111-1111-111111111111','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  ('22222222-2222-2222-2222-222222222222','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
INSERT INTO public.tickets VALUES
  ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','33333333-3333-3333-3333-333333333333','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','company'),
  ('b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1','33333333-3333-3333-3333-333333333333','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','company');
INSERT INTO public.ticket_replies (id, ticket_id, user_id) VALUES
  ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2','a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','11111111-1111-1111-1111-111111111111'),
  ('b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2','b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1','22222222-2222-2222-2222-222222222222');
INSERT INTO storage.buckets VALUES ('tickets','tickets',false,NULL,NULL);
-- صف رابط 051 قائم قبل الترحيل (text/html بلا file_path) + صف عمق2 قديم
INSERT INTO public.ticket_attachments (ticket_id, reply_id, file_url, file_name, mime_type, uploaded_by)
VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2','https://example.invalid/inv','فاتورة 1','text/html','44444444-4444-4444-4444-444444444444');
INSERT INTO public.ticket_attachments (ticket_id, file_url, file_name, file_size, mime_type, uploaded_by, file_path)
VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','https://example.invalid/old.png','old.png',1234,'image/png','33333333-3333-3333-3333-333333333333','a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/old.png');

-- ── تطبيق الترحيل ──────────────────────────────────────────────────────────
\i migrations/20261223230000_company_ticket_attachments.sql

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='tickets'
                  AND file_size_limit = 10485760
                  AND allowed_mime_types @> ARRAY['image/png','image/jpeg','image/webp','application/pdf','text/plain','text/csv']
                  AND NOT (allowed_mime_types && ARRAY['image/svg+xml','text/html','application/zip','application/x-msdownload'])
                  AND array_length(allowed_mime_types,1) = 12) THEN
    RAISE EXCEPTION 'FAIL BUCKET-LIMITS'; END IF;
  RAISE NOTICE 'PASS BUCKET-LIMITS';
END $$;

-- مساعد: تبديل الهوية
CREATE OR REPLACE FUNCTION public.stub_as(p_uid text) RETURNS void
LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', p_uid, false); $$;

SET ROLE authenticated;
SELECT public.stub_as('11111111-1111-1111-1111-111111111111');
-- DEPTH3: كائن + صف
INSERT INTO storage.objects (bucket_id, name) VALUES
  ('tickets','11111111-1111-1111-1111-111111111111/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/shot.png');
INSERT INTO public.ticket_attachments (ticket_id, reply_id, file_url, file_name, file_size, mime_type, uploaded_by, file_path)
VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2','x','shot.png',2048,'image/png','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/shot.png');
DO $$ BEGIN RAISE NOTICE 'PASS DEPTH3-COMPANY-ALLOWED'; END $$;

-- DEPTH2 كائن شركة مرفوض (098)
DO $$ BEGIN
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES
      ('tickets','a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/depth2.png');
    RAISE EXCEPTION 'FAIL DEPTH2-COMPANY-STORAGE-REJECTED: قُبل';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS DEPTH2-COMPANY-STORAGE-REJECTED';
  END;
END $$;

-- REPLY من تذكرة أخرى
DO $$ BEGIN
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, reply_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2','x',10,'image/png','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/x.png');
    RAISE EXCEPTION 'FAIL REPLY-OTHER-TICKET-REJECTED: قُبل';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS REPLY-OTHER-TICKET-REJECTED';
  END;
END $$;

-- FILEPATH لتذكرة أخرى (عمق2 وعمق3)
DO $$ BEGIN
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',10,'image/png','11111111-1111-1111-1111-111111111111','b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1/x.png');
    RAISE EXCEPTION 'FAIL FILEPATH-OTHER-TICKET-REJECTED: قُبل عمق2';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',10,'image/png','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1/x.png');
    RAISE EXCEPTION 'FAIL FILEPATH-OTHER-TICKET-REJECTED: قُبل عمق3';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS FILEPATH-OTHER-TICKET-REJECTED';
  END;
END $$;

-- OVERSIZE / ZERO / WRONG-MIME (CHECK)
DO $$ BEGIN
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',10485761,'image/png','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/big.png');
    RAISE EXCEPTION 'FAIL OVERSIZE-REJECTED: قُبل';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS OVERSIZE-REJECTED'; END;
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',0,'image/png','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/z.png');
    RAISE EXCEPTION 'FAIL ZERO-SIZE-REJECTED: قُبل';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS ZERO-SIZE-REJECTED'; END;
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',10,'image/svg+xml','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/x.svg');
    RAISE EXCEPTION 'FAIL WRONG-MIME-REJECTED: قُبل svg';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',10,'application/zip','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/x.zip');
    RAISE EXCEPTION 'FAIL WRONG-MIME-REJECTED: قُبل zip';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS WRONG-MIME-REJECTED'; END;
END $$;

-- CROSS-COMPANY: agentB لا يرى صف/كائن شركة A
SELECT public.stub_as('22222222-2222-2222-2222-222222222222');
DO $$ DECLARE n int; m int; BEGIN
  SELECT count(*) INTO n FROM public.ticket_attachments
   WHERE ticket_id = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
  SELECT count(*) INTO m FROM storage.objects
   WHERE name LIKE '%a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1%';
  IF n <> 0 OR m <> 0 THEN RAISE EXCEPTION 'FAIL CROSS-COMPANY-SELECT-DENIED rows=% objs=%', n, m; END IF;
  RAISE NOTICE 'PASS CROSS-COMPANY-SELECT-DENIED';
END $$;

-- أشكال يتيم مرفوضة لوكيل الشركة المخوّل نفسه: عمق 4 ومجلد غيره ووهمي
SELECT public.stub_as('11111111-1111-1111-1111-111111111111');
DO $$ BEGIN
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES
      ('tickets','11111111-1111-1111-1111-111111111111/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/sub/deep.png');
    RAISE EXCEPTION 'FAIL ORPHAN-DEPTH4-REJECTED: قُبل';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES
      ('tickets','22222222-2222-2222-2222-222222222222/a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/other.png');
    RAISE EXCEPTION 'FAIL ORPHAN-OTHER-FOLDER-REJECTED: قُبل';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES
      ('tickets','11111111-1111-1111-1111-111111111111/99999999-9999-4999-8999-999999999999/fake.png');
    RAISE EXCEPTION 'FAIL ORPHAN-FAKE-TICKET-REJECTED: قُبل';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS ORPHAN-PATH-SHAPES-REJECTED depth4/other-folder/fake-ticket';
  END;
END $$;

-- CUSTOMER عمق2 باقٍ (كائن + صف) + ردّ أخرى مرفوض له أيضًا
SELECT public.stub_as('33333333-3333-3333-3333-333333333333');
INSERT INTO storage.objects (bucket_id, name) VALUES
  ('tickets','a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/cust-obj.png');
DO $$ BEGIN RAISE NOTICE 'PASS CUSTOMER-DEPTH2-OBJECT-ALLOWED'; END $$;
INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',10,'application/pdf','33333333-3333-3333-3333-333333333333','a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/doc.pdf');
DO $$ BEGIN
  RAISE NOTICE 'PASS CUSTOMER-DEPTH2-ALLOWED';
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, reply_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2','x',10,'application/pdf','33333333-3333-3333-3333-333333333333','a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/doc2.pdf');
    RAISE EXCEPTION 'FAIL CUSTOMER-REPLY-OTHER-REJECTED: قُبل';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS CUSTOMER-REPLY-OTHER-REJECTED';
  END;
END $$;

-- STAFF عمق2 باقٍ (كائن + صف) + مسار أخرى مرفوض
SELECT public.stub_as('44444444-4444-4444-4444-444444444444');
INSERT INTO storage.objects (bucket_id, name) VALUES
  ('tickets','a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/staff-obj.png');
DO $$ BEGIN RAISE NOTICE 'PASS STAFF-DEPTH2-OBJECT-ALLOWED'; END $$;
INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',10,'text/plain','44444444-4444-4444-4444-444444444444','a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1/note.txt');
DO $$ BEGIN
  RAISE NOTICE 'PASS STAFF-DEPTH2-ALLOWED';
  BEGIN
    INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
    VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',10,'text/plain','44444444-4444-4444-4444-444444444444','b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1/note.txt');
    RAISE EXCEPTION 'FAIL STAFF-FILEPATH-OTHER-REJECTED: قُبل';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS STAFF-FILEPATH-OTHER-REJECTED';
  END;
END $$;
RESET ROLE;

-- LINK-ROW 051 بعد الترحيل (كاتب موثوق، بلا file_path)
INSERT INTO public.ticket_attachments (ticket_id, reply_id, file_url, mime_type, uploaded_by)
VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2','https://example.invalid/inv2','text/html','44444444-4444-4444-4444-444444444444');
DO $$ BEGIN RAISE NOTICE 'PASS LINK-ROW-051-ALIVE'; END $$;

-- RE-APPLY idempotent
\i migrations/20261223230000_company_ticket_attachments.sql
DO $$ BEGIN RAISE NOTICE 'PASS RE-APPLY-IDEMPOTENT'; END $$;

-- ROLLBACK-GUARD: بلا ضبط صريح يُجهض ولا يتغير شيء (ERROR متوقع هنا)
\set ON_ERROR_STOP off
\i migrations/_rollback/20261223230000_company_ticket_attachments_rollback.sql
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='ticket_attachments'
                  AND policyname='company_team_insert' AND with_check LIKE '%_ticket_attachment_binding_ok%') THEN
    RAISE EXCEPTION 'FAIL ROLLBACK-GUARD'; END IF;
  RAISE NOTICE 'PASS ROLLBACK-GUARD';
END $$;

-- ROLLBACK فعلي ثم إثبات الاستعادة
SET app.allow_d2_attachments_rollback = 'on';
\i migrations/_rollback/20261223230000_company_ticket_attachments_rollback.sql
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname='_ticket_attachment_binding_ok') THEN
    RAISE EXCEPTION 'FAIL ROLLBACK-RESTORES: الدالة باقية'; END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname LIKE 'ticket_attachments_%_chk') THEN
    RAISE EXCEPTION 'FAIL ROLLBACK-RESTORES: قيود باقية'; END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='tickets'
                  AND file_size_limit IS NULL AND allowed_mime_types IS NULL) THEN
    RAISE EXCEPTION 'FAIL ROLLBACK-RESTORES: bucket'; END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE tablename='ticket_attachments'
              AND with_check LIKE '%_ticket_attachment_binding_ok%') THEN
    RAISE EXCEPTION 'FAIL ROLLBACK-RESTORES: سياسة مشددة باقية'; END IF;
  -- سياستا رفع التخزين عادتا لصيغتي 030/098 (بلا تشديد عمق/صلاحية D2)
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
                  AND policyname='Allow authenticated uploads'
                  AND with_check LIKE '%foldername%'
                  AND with_check NOT LIKE '%_company_ticket_access%') THEN
    RAISE EXCEPTION 'FAIL ROLLBACK-RESTORES: سياسة 030 لم تُستعد'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
                  AND policyname='company_team_ticket_upload'
                  AND with_check LIKE '%_company_ticket_access%'
                  AND with_check NOT LIKE '%array_length%') THEN
    RAISE EXCEPTION 'FAIL ROLLBACK-RESTORES: سياسة 098 لم تُستعد'; END IF;
  RAISE NOTICE 'PASS ROLLBACK-RESTORES';
END $$;

-- بعد التراجع: سلوك ما قبل D2 عاد (طاقم يدرج مسار تذكرة أخرى — يُحذف فورًا)
SET ROLE authenticated;
SELECT public.stub_as('44444444-4444-4444-4444-444444444444');
INSERT INTO public.ticket_attachments (ticket_id, file_url, file_size, mime_type, uploaded_by, file_path)
VALUES ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1','x',99999999,'image/svg+xml','44444444-4444-4444-4444-444444444444','b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1/legacy.svg');
RESET ROLE;
DO $$ BEGIN RAISE NOTICE 'PASS ROLLBACK-BEHAVIOR-RESTORED'; END $$;

-- PRECHECK-ABORT: الصف المخالف أعلاه قائم الآن ⇒ إعادة التطبيق تُجهض
-- (ERROR متوقع) ويبقى bucket بلا حدّ (لم يُطبق شيء جزئيًا)
\set ON_ERROR_STOP off
\i migrations/20261223230000_company_ticket_attachments.sql
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='tickets' AND file_size_limit IS NULL) THEN
    RAISE EXCEPTION 'FAIL PRECHECK-ABORT: طُبق جزئيًا'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname='_ticket_attachment_binding_ok') THEN
    RAISE EXCEPTION 'FAIL PRECHECK-ABORT: أُنشئت الدالة'; END IF;
  RAISE NOTICE 'PASS PRECHECK-ABORT';
END $$;

-- تنظيف الصف المخالف ثم إعادة تطبيق ناجحة أخيرة
DELETE FROM public.ticket_attachments WHERE file_path LIKE 'b1b1b1b1%/legacy.svg';
\i migrations/20261223230000_company_ticket_attachments.sql
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='tickets' AND file_size_limit = 10485760) THEN
    RAISE EXCEPTION 'FAIL REAPPLY-AFTER-CLEANUP'; END IF;
  RAISE NOTICE 'PASS REAPPLY-AFTER-CLEANUP';
END $$;

DO $$ BEGIN RAISE NOTICE 'ALL PASS d2-company-ticket-attachments'; END $$;
