-- D2 review item 2 — مصفوفة صلاحية عرض المرفقات منفصلة عن الرد/الرفع/الحذف.
-- Postgres محلي معزول، بيانات اصطناعية. النموذج أمين لمنطق الإنتاج:
--   _company_ticket_row_access حرفيًا من 098 (العرض شرط سابق لأي فعل)،
--   can_access_ticket من 107، ticket_in_my_scope من 145 (مبسّطة: supervises =
--   super_user_id + مالك شركة التذكرة)، سياسات 028/030/035/097/098 كلها
--   (المسموحة والتقييدية)، ثم يُطبَّق ترحيل D2 نفسه.
-- افتراضات المصفوفة: company_permissions_enabled=on وcompany_isolation=on
-- (ويُختبر الإطفاء في آخر قسم). «توقيع رابط» = SELECT على storage.objects
-- (createSignedUrl يمر بـRLS التخزين؛ لا مسار توقيع آخر في العميل).
\set ON_ERROR_STOP on
\pset tuples_only on
CREATE SCHEMA IF NOT EXISTS auth; CREATE SCHEMA IF NOT EXISTS storage;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true),'')::uuid; $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
END $$;

CREATE TABLE public.profiles (id uuid PRIMARY KEY, super_user_id uuid);
CREATE TABLE public.companies (id uuid PRIMARY KEY, user_id uuid);
CREATE TABLE public.tickets (id uuid PRIMARY KEY, user_id uuid NOT NULL, company_id uuid,
  scope text DEFAULT 'company', assigned_to uuid);
CREATE TABLE public.ticket_replies (id uuid PRIMARY KEY, ticket_id uuid NOT NULL,
  user_id uuid NOT NULL, is_internal boolean DEFAULT false);
CREATE TABLE public.ticket_attachments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL, reply_id uuid, file_url text NOT NULL, file_name text,
  file_size bigint, mime_type text, uploaded_by uuid,
  created_at timestamptz DEFAULT now() NOT NULL, file_path text);
-- stub صلاحيات: دور + مفاتيح صريحة لكل فاعل في شركته
CREATE TABLE public.stub_staff (company_id uuid, user_id uuid, role text, perms text[]);
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean DEFAULT false,
  file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text, name text, owner uuid);
CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE
  AS $$ SELECT (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1]; $$;

-- مفاتيح
CREATE OR REPLACE FUNCTION public._company_permissions_on() RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('app.company_permissions', true),'on')='on'; $$;
CREATE OR REPLACE FUNCTION public._isolation_on() RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('app.isolation', true),'on')='on'; $$;
CREATE OR REPLACE FUNCTION public.is_platform_staff() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
CREATE OR REPLACE FUNCTION public.has_elevated_authority() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
CREATE OR REPLACE FUNCTION public.account_is_active() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
CREATE OR REPLACE FUNCTION public.preview_mode() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;

CREATE OR REPLACE FUNCTION public._company_staff_role_of(p_company uuid, p_user uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT role FROM public.stub_staff WHERE company_id=p_company AND user_id=p_user; $$;
-- 098 _company_perm: المدير الكل؛ غيره مفاتيحه الصريحة هنا
CREATE OR REPLACE FUNCTION public._company_perm(p_company uuid, p_user uuid, p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce((SELECT role='admin' OR p_key = ANY(perms) FROM public.stub_staff
                    WHERE company_id=p_company AND user_id=p_user), false); $$;
-- 098 حرفيًا: كل فعل يتطلب view/view_assigned أولًا
CREATE OR REPLACE FUNCTION public._company_ticket_row_access(p_company uuid, p_assigned_to uuid, p_action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select p_company is not null and auth.uid() is not null
     and public._company_permissions_on()
     and coalesce(public.account_is_active(), false)
     and not coalesce(public.preview_mode(), false)
     and (public._company_perm(p_company, auth.uid(), 'tickets.view')
          or (p_assigned_to = auth.uid() and public._company_perm(p_company, auth.uid(), 'tickets.view_assigned')))
     and (p_action = 'view' or public._company_perm(p_company, auth.uid(), 'tickets.' || p_action)); $$;
CREATE OR REPLACE FUNCTION public._company_ticket_access(p_ticket uuid, p_action text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select exists (select 1 from public.tickets t where t.id = p_ticket and t.scope = 'company'
                    and public._company_ticket_row_access(t.company_id, t.assigned_to, p_action)); $$;
CREATE OR REPLACE FUNCTION public._company_reply_visible(p_ticket uuid, p_author uuid, p_internal boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select exists (select 1 from public.tickets t where t.id = p_ticket and t.scope = 'company'
                    and public._company_ticket_row_access(t.company_id, t.assigned_to, 'view')
                    and (not coalesce(p_internal, false)
                         or (public._company_ticket_row_access(t.company_id, t.assigned_to, 'internal_notes')
                             and public._company_staff_role_of(t.company_id, p_author) is not null))); $$;
-- 097
CREATE OR REPLACE FUNCTION public._ticket_row_visible(p_user uuid, p_scope text, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select auth.uid() is not null and (p_user = auth.uid()
        or (p_scope = 'company' and public._company_staff_role_of(p_company, auth.uid()) is not null)); $$;
CREATE OR REPLACE FUNCTION public._ticket_id_visible(p_ticket uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select exists (select 1 from public.tickets t where t.id = p_ticket
                  and public._ticket_row_visible(t.user_id, t.scope, t.company_id)); $$;
-- 107 can_access_ticket
CREATE OR REPLACE FUNCTION public.can_access_ticket(p_ticket_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select p_ticket_id is not null and exists (select 1 from public.tickets t where t.id = p_ticket_id
       and (t.user_id = auth.uid() or public.is_platform_staff()
         or t.user_id in (select p.id from public.profiles p where p.super_user_id = auth.uid())))
  and (not public._isolation_on() or public._ticket_id_visible(p_ticket_id)); $$;
-- 145 ticket_in_my_scope (supervises مبسّطة كما في الترويسة)
CREATE OR REPLACE FUNCTION public.ticket_in_my_scope(p_ticket_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select auth.uid() is not null and exists (select 1 from public.tickets t where t.id = p_ticket_id
              and (t.user_id = auth.uid()
                   or (exists (select 1 from public.profiles p where p.id=t.user_id and p.super_user_id=auth.uid())
                       and (t.company_id is null or exists (select 1 from public.companies c
                              where c.id=t.company_id and c.user_id=auth.uid())))))
     and (not public._isolation_on() or public._ticket_id_visible(p_ticket_id)); $$;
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
-- 098 _attachment_reply_public + _ticket_object_allowed
CREATE OR REPLACE FUNCTION public._attachment_reply_public(p_reply uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select p_reply is null
      or not exists (select 1 from public.ticket_replies r where r.id = p_reply and coalesce(r.is_internal, false))
      or exists (select 1 from public.ticket_replies r
                  where r.id = p_reply and public._company_reply_visible(r.ticket_id, r.user_id, true)); $$;
CREATE OR REPLACE FUNCTION public._ticket_object_allowed(p_name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
declare v_ticket uuid;
begin
  if exists (select 1 from public.ticket_attachments a join public.ticket_replies r on r.id = a.reply_id
              where a.file_path = p_name and coalesce(r.is_internal, false)
                and not public._company_reply_visible(r.ticket_id, r.user_id, true))
     and not (coalesce(public.has_elevated_authority(), false) or coalesce(public.is_platform_staff(), false)) then
    return false;
  end if;
  if public._isolation_on() then
    v_ticket := public.storage_ticket_id(p_name);
    if v_ticket is not null and exists (select 1 from public.tickets t where t.id = v_ticket)
       and not public._ticket_id_visible(v_ticket) then
      return false;
    end if;
  end if;
  return true;
end $$;

-- السياسات المسموحة القائمة (028/030/035/098) + التقييدية (097)
ALTER TABLE public.ticket_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_team_select ON public.ticket_attachments FOR SELECT
  USING ((SELECT public._company_permissions_on()) AND public._company_ticket_access(ticket_id,'view'));
CREATE POLICY company_team_insert ON public.ticket_attachments FOR INSERT
  WITH CHECK ((SELECT public._company_permissions_on()) AND uploaded_by=auth.uid()
              AND public._company_ticket_access(ticket_id,'reply'));
CREATE POLICY "Owner can view own ticket attachments" ON public.ticket_attachments
  FOR SELECT USING (public.can_access_ticket(ticket_id));
CREATE POLICY "Owner can upload attachments to own ticket" ON public.ticket_attachments
  FOR INSERT WITH CHECK (public.can_access_ticket(ticket_id));
CREATE POLICY "Staff can view all attachments" ON public.ticket_attachments
  FOR SELECT USING (public.is_platform_staff());
CREATE POLICY "Staff can upload attachments" ON public.ticket_attachments
  FOR INSERT WITH CHECK (public.is_platform_staff());
CREATE POLICY "Staff can delete attachments" ON public.ticket_attachments
  FOR DELETE USING (public.is_platform_staff());
CREATE POLICY "Company scope can view ticket attachments" ON public.ticket_attachments
  FOR SELECT USING (public.ticket_in_my_scope(ticket_id));
CREATE POLICY "Company scope can attach to scoped tickets" ON public.ticket_attachments
  FOR INSERT WITH CHECK (public.ticket_in_my_scope(ticket_id));
CREATE POLICY tenant_isolation ON public.ticket_attachments AS RESTRICTIVE FOR ALL
  USING (NOT (SELECT public._isolation_on()) OR public._ticket_id_visible(ticket_id))
  WITH CHECK (NOT (SELECT public._isolation_on()) OR public._ticket_id_visible(ticket_id));
CREATE POLICY internal_reply_attachments ON public.ticket_attachments AS RESTRICTIVE FOR ALL
  USING (public._attachment_reply_public(reply_id) OR public.has_elevated_authority() OR public.is_platform_staff())
  WITH CHECK (public._attachment_reply_public(reply_id) OR public.has_elevated_authority() OR public.is_platform_staff());
CREATE POLICY company_team_ticket_files ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='tickets' AND (SELECT public._company_permissions_on())
         AND public._company_ticket_access(public.storage_ticket_id(name),'view'));
CREATE POLICY company_team_ticket_upload ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id='tickets' AND (SELECT public._company_permissions_on())
              AND (storage.foldername(name))[1]=auth.uid()::text
              AND public._company_ticket_access(public.storage_ticket_id(name),'reply'));
CREATE POLICY "tickets_read_own_or_staff" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='tickets' AND (public.is_platform_staff()
         OR (storage.foldername(name))[1]=auth.uid()::text
         OR public.can_access_ticket(public.storage_ticket_id(name))));
-- 030 قبل D2: رفع أي مسجَّل داخل مجلده هو — بلا فحص صلاحية/تذكرة
-- (فجوة اليتيم التي يغلقها ترحيل D2 أدناه بتشديد هذه السياسة نفسها)
CREATE POLICY "Allow authenticated uploads" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id='tickets' AND (public.is_platform_staff()
         OR (storage.foldername(name))[1]=auth.uid()::text
         OR public.can_access_ticket(public.storage_ticket_id(name))));
CREATE POLICY ticket_files_isolation ON storage.objects AS RESTRICTIVE FOR ALL
  USING (bucket_id<>'tickets' OR public._ticket_object_allowed(name))
  WITH CHECK (bucket_id<>'tickets' OR public._ticket_object_allowed(name));
GRANT USAGE ON SCHEMA public, storage, auth TO authenticated, anon;
GRANT SELECT, INSERT, DELETE ON public.ticket_attachments TO authenticated;
GRANT SELECT, INSERT, DELETE ON storage.objects TO authenticated;
GRANT SELECT ON storage.buckets TO authenticated;

-- بذرة: شركة A تذكرة TA لعميل C؛ فاعلون في A + غريب شركة B
-- owner=aa01 viewOnly=aa02 replyOnly=aa03 neither=aa04 viewReply=aa05
-- viewAssigned(مسندة له TA)=aa06 customer=cc01 crossB=bb01 (view+reply في B)
INSERT INTO public.companies VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','aa010000-0000-4000-8000-000000000001'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','bb000000-0000-4000-8000-000000000009');
INSERT INTO public.profiles VALUES
  ('aa010000-0000-4000-8000-000000000001',NULL),('aa020000-0000-4000-8000-000000000002',NULL),
  ('aa030000-0000-4000-8000-000000000003',NULL),('aa040000-0000-4000-8000-000000000004',NULL),
  ('aa050000-0000-4000-8000-000000000005',NULL),('aa060000-0000-4000-8000-000000000006',NULL),
  ('cc010000-0000-4000-8000-000000000007','aa010000-0000-4000-8000-000000000001'),
  ('bb010000-0000-4000-8000-000000000008',NULL);
INSERT INTO public.stub_staff VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','aa010000-0000-4000-8000-000000000001','admin','{}'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','aa020000-0000-4000-8000-000000000002','agent','{tickets.view}'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','aa030000-0000-4000-8000-000000000003','agent','{tickets.reply}'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','aa040000-0000-4000-8000-000000000004','agent','{}'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','aa050000-0000-4000-8000-000000000005','agent','{tickets.view,tickets.reply}'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','aa060000-0000-4000-8000-000000000006','agent','{tickets.view_assigned}'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','bb010000-0000-4000-8000-000000000008','agent','{tickets.view,tickets.reply}');
INSERT INTO public.tickets VALUES
  ('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1','cc010000-0000-4000-8000-000000000007',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','company','aa060000-0000-4000-8000-000000000006');
INSERT INTO public.ticket_replies VALUES
  ('a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2','a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1','aa050000-0000-4000-8000-000000000005',false),
  ('a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3','a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1','aa050000-0000-4000-8000-000000000005',true);
INSERT INTO storage.buckets VALUES ('tickets','tickets',false,NULL,NULL);
-- مرفقات قائمة: عميل عمق2 + زميل عمق3 + ملاحظة داخلية عمق3
INSERT INTO public.ticket_attachments (ticket_id,reply_id,file_url,file_name,file_size,mime_type,uploaded_by,file_path) VALUES
  ('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1',NULL,'x','cust.png',10,'image/png','cc010000-0000-4000-8000-000000000007','a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/cust.png'),
  ('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1','a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2','x','team.png',10,'image/png','aa050000-0000-4000-8000-000000000005','aa050000-0000-4000-8000-000000000005/a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/team.png'),
  ('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1','a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3','x','internal.png',10,'image/png','aa050000-0000-4000-8000-000000000005','aa050000-0000-4000-8000-000000000005/a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/internal.png');
INSERT INTO storage.objects (bucket_id,name) VALUES
  ('tickets','a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/cust.png'),
  ('tickets','aa050000-0000-4000-8000-000000000005/a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/team.png'),
  ('tickets','aa050000-0000-4000-8000-000000000005/a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/internal.png');

\i migrations/20261223230000_company_ticket_attachments.sql

-- مساعدات قياس (invoker: RLS بدور authenticated)
CREATE OR REPLACE FUNCTION public.stub_as(p text) RETURNS void LANGUAGE sql
  AS $$ SELECT set_config('request.jwt.claim.sub', p, false); $$;
CREATE OR REPLACE FUNCTION public.try_sql(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN 'ok';
EXCEPTION WHEN insufficient_privilege THEN RETURN 'denied'; END $$;
CREATE OR REPLACE FUNCTION public.del_count(p_sql text) RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int; BEGIN EXECUTE p_sql; GET DIAGNOSTICS n = ROW_COUNT; RETURN n; END $$;
GRANT EXECUTE ON FUNCTION public.stub_as(text), public.try_sql(text), public.del_count(text) TO authenticated;

-- قياس كل فاعل: list=صفوف علنية مرئية، sign=كائنات علنية مرئية،
-- upObj/upRow=رفع عمق3 بمجلده، delOwnRow/delOtherRow، delRegObj، orphanUp/Sign/Del
CREATE TEMP TABLE matrix(actor text, list_n int, sign_n int, up_obj text, up_row text,
  del_own_row int, del_other_row int, del_reg_obj int, orphan text);
GRANT SELECT, INSERT ON matrix TO authenticated;
CREATE OR REPLACE FUNCTION public.measure(p_actor text, p_uid text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE ta text := 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1'; ln int; sn int; onn int;
  uo text; ur text; dor int; dtr int; dro int; orph text; own_path text;
BEGIN
  PERFORM public.stub_as(p_uid);
  SELECT count(*) INTO ln FROM public.ticket_attachments
   WHERE ticket_id=ta::uuid AND file_name IN ('cust.png','team.png');
  SELECT count(*) INTO sn FROM storage.objects WHERE bucket_id='tickets'
   AND name IN (ta||'/cust.png','aa050000-0000-4000-8000-000000000005/'||ta||'/team.png');
  own_path := p_uid||'/'||ta||'/up-'||p_actor||'.png';
  uo := public.try_sql(format('INSERT INTO storage.objects(bucket_id,name) VALUES (%L,%L)','tickets',own_path));
  ur := public.try_sql(format(
    'INSERT INTO public.ticket_attachments(ticket_id,file_url,file_size,mime_type,uploaded_by,file_path)
     VALUES (%L,%L,10,%L,%L,%L)', ta,'x','image/png',p_uid,own_path));
  -- حذف صف: «own» = صف رفعه هو إن وُجد وإلا صف العميل؛ «other» = صف الفريق
  dor := public.del_count(format(
    'DELETE FROM public.ticket_attachments WHERE file_path=%L', own_path));
  dtr := public.del_count(format(
    'DELETE FROM public.ticket_attachments WHERE file_name=%L','team.png'));
  dro := public.del_count(format(
    'DELETE FROM storage.objects WHERE name=%L',
    'aa050000-0000-4000-8000-000000000005/'||ta||'/team.png'));
  -- يتيم: كائن بمجلده بلا صف (بعد محاولة الرفع أعلاه قد يوجد صف؛ اسم جديد)
  -- متسلسل عمدًا: ترتيب تقييم الدوال المتطايرة في تعبير واحد غير مضمون
  orph := public.try_sql(format('INSERT INTO storage.objects(bucket_id,name) VALUES (%L,%L)',
    'tickets', p_uid||'/'||ta||'/orphan-'||p_actor||'.png'));
  SELECT count(*) INTO onn FROM storage.objects
   WHERE name = p_uid||'/'||ta||'/orphan-'||p_actor||'.png';
  orph := orph || '/' || onn::text || '/' || public.del_count(
    format('DELETE FROM storage.objects WHERE name=%L',
           p_uid||'/'||ta||'/orphan-'||p_actor||'.png'))::text;
  INSERT INTO matrix VALUES (p_actor, ln, sn, uo, ur, dor, dtr, dro, orph);
END $$;
GRANT EXECUTE ON FUNCTION public.measure(text,text) TO authenticated;

SET ROLE authenticated;
SELECT public.measure('viewOnly','aa020000-0000-4000-8000-000000000002');
SELECT public.measure('replyOnly','aa030000-0000-4000-8000-000000000003');
SELECT public.measure('neither','aa040000-0000-4000-8000-000000000004');
SELECT public.measure('viewReply','aa050000-0000-4000-8000-000000000005');
SELECT public.measure('viewAssigned','aa060000-0000-4000-8000-000000000006');
SELECT public.measure('owner','aa010000-0000-4000-8000-000000000001');
SELECT public.measure('customer','cc010000-0000-4000-8000-000000000007');
SELECT public.measure('crossB','bb010000-0000-4000-8000-000000000008');
RESET ROLE;
SELECT * FROM matrix ORDER BY actor;

-- توقعات ما بعد إغلاق اليتيم في D2: الرفع عمق-3 يشترط صلاحية ردّ
-- (مع العرض قبلها) أو وصول مالك/نطاق — عرض فقط/ردّ فقط/بلا صلاحية/
-- عرض-مسندة كلها مرفوضة كائنًا ويتيمًا، والعرض/التوقيع كما كانا.
DO $$ DECLARE r record;
  exp jsonb := '{
   "viewOnly":    {"list_n":2,"sign_n":2,"up_obj":"denied","up_row":"denied","del_own_row":0,"del_other_row":0,"del_reg_obj":0,"orphan":"denied/0/0"},
   "replyOnly":   {"list_n":0,"sign_n":0,"up_obj":"denied","up_row":"denied","del_own_row":0,"del_other_row":0,"del_reg_obj":0,"orphan":"denied/0/0"},
   "neither":     {"list_n":0,"sign_n":0,"up_obj":"denied","up_row":"denied","del_own_row":0,"del_other_row":0,"del_reg_obj":0,"orphan":"denied/0/0"},
   "viewReply":   {"list_n":2,"sign_n":2,"up_obj":"ok","up_row":"ok","del_own_row":0,"del_other_row":0,"del_reg_obj":0,"orphan":"ok/1/1"},
   "viewAssigned":{"list_n":2,"sign_n":2,"up_obj":"denied","up_row":"denied","del_own_row":0,"del_other_row":0,"del_reg_obj":0,"orphan":"denied/0/0"},
   "owner":       {"list_n":2,"sign_n":2,"up_obj":"ok","up_row":"ok","del_own_row":0,"del_other_row":0,"del_reg_obj":0,"orphan":"ok/1/1"},
   "customer":    {"list_n":2,"sign_n":2,"up_obj":"ok","up_row":"ok","del_own_row":0,"del_other_row":0,"del_reg_obj":0,"orphan":"ok/1/1"},
   "crossB":      {"list_n":0,"sign_n":0,"up_obj":"denied","up_row":"denied","del_own_row":0,"del_other_row":0,"del_reg_obj":0,"orphan":"denied/0/0"}}'::jsonb;
BEGIN
  FOR r IN SELECT * FROM matrix LOOP
    IF to_jsonb(r) - 'actor' <> exp -> r.actor THEN
      RAISE EXCEPTION 'FAIL MATRIX % got % want %', r.actor, to_jsonb(r)-'actor', exp->r.actor;
    END IF;
    RAISE NOTICE 'PASS MATRIX %', r.actor;
  END LOOP;
END $$;

-- ملاحظة داخلية: viewOnly/customer/owner بلا internal_notes لا يرون صفها ولا كائنها
SET ROLE authenticated;
SELECT public.stub_as('aa020000-0000-4000-8000-000000000002');
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ticket_attachments WHERE file_name='internal.png') <> 0
     OR (SELECT count(*) FROM storage.objects WHERE name LIKE '%internal.png') <> 0 THEN
    RAISE EXCEPTION 'FAIL INTERNAL-HIDDEN viewOnly'; END IF;
  RAISE NOTICE 'PASS INTERNAL-HIDDEN viewOnly';
END $$;
SELECT public.stub_as('cc010000-0000-4000-8000-000000000007');
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ticket_attachments WHERE file_name='internal.png') <> 0 THEN
    RAISE EXCEPTION 'FAIL INTERNAL-HIDDEN customer'; END IF;
  RAISE NOTICE 'PASS INTERNAL-HIDDEN customer';
END $$;
-- يتيم تحت معرّف تذكرة وهمي مرفوض لأي مسجَّل ولو بمجلده هو
-- (كان مسموحًا بفرع مجلد 030 قبل تشديد D2)
SELECT public.stub_as('bb010000-0000-4000-8000-000000000008');
DO $$ BEGIN
  IF public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''bb010000-0000-4000-8000-000000000008/99999999-9999-4999-8999-999999999999/fake.png'')') <> 'denied' THEN
    RAISE EXCEPTION 'FAIL ORPHAN-FAKE-TICKET-DENIED: قُبل'; END IF;
  RAISE NOTICE 'PASS ORPHAN-FAKE-TICKET-DENIED cross-company own folder fake ticket';
END $$;
SELECT public.stub_as('aa040000-0000-4000-8000-000000000004');
DO $$ BEGIN
  IF public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''aa040000-0000-4000-8000-000000000004/99999999-9999-4999-8999-999999999999/fake.png'')') <> 'denied' THEN
    RAISE EXCEPTION 'FAIL ORPHAN-FAKE-TICKET-DENIED neither: قُبل'; END IF;
  RAISE NOTICE 'PASS ORPHAN-FAKE-TICKET-DENIED neither-permission own folder';
END $$;
-- أشكال مسار أخرى مرفوضة ولو لصاحب عرض+ردّ: عمق 4، مجلد غيره،
-- مقطع تذكرة غير UUID، اسم ملف .. — وعمق 2 للعميل/المالك باقٍ
SELECT public.stub_as('aa050000-0000-4000-8000-000000000005');
DO $$ BEGIN
  IF public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''aa050000-0000-4000-8000-000000000005/a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/sub/deep.png'')') <> 'denied'
     OR public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''aa020000-0000-4000-8000-000000000002/a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/other-folder.png'')') <> 'denied'
     OR public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''aa050000-0000-4000-8000-000000000005/not-a-uuid/x.png'')') <> 'denied'
     OR public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''aa050000-0000-4000-8000-000000000005/a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/..'')') <> 'denied' THEN
    RAISE EXCEPTION 'FAIL ORPHAN-PATH-SHAPES-DENIED'; END IF;
  RAISE NOTICE 'PASS ORPHAN-PATH-SHAPES-DENIED depth4/other-folder/non-uuid/dotdot';
END $$;
SELECT public.stub_as('cc010000-0000-4000-8000-000000000007');
DO $$ BEGIN
  IF public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/cust-depth2.png'')') <> 'ok' THEN
    RAISE EXCEPTION 'FAIL CUSTOMER-DEPTH2-OBJECT-ALLOWED'; END IF;
  IF public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''99999999-9999-4999-8999-999999999999/cust-fake.png'')') <> 'denied' THEN
    RAISE EXCEPTION 'FAIL CUSTOMER-DEPTH2-FAKE-DENIED: قُبل'; END IF;
  RAISE NOTICE 'PASS CUSTOMER-DEPTH2-OBJECT-ALLOWED + FAKE-DENIED';
END $$;
-- المفتاح مطفأ: فريق view+reply يفقد القائمة/التوقيع/الصف، والمالك والعميل كما هما
RESET ROLE; SET app.company_permissions='off'; SET ROLE authenticated;
SELECT public.stub_as('aa050000-0000-4000-8000-000000000005');
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ticket_attachments
       WHERE ticket_id='a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1' AND file_name IN ('cust.png','team.png')) <> 0 THEN
    RAISE EXCEPTION 'FAIL FLAG-OFF team list'; END IF;
  RAISE NOTICE 'PASS FLAG-OFF team list denied';
  IF public.try_sql('INSERT INTO storage.objects(bucket_id,name) VALUES (''tickets'','
      || '''aa050000-0000-4000-8000-000000000005/a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1/flagoff.png'')') <> 'denied' THEN
    RAISE EXCEPTION 'FAIL FLAG-OFF team upload: قُبل'; END IF;
  RAISE NOTICE 'PASS FLAG-OFF team upload denied';
END $$;
SELECT public.stub_as('aa010000-0000-4000-8000-000000000001');
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ticket_attachments
       WHERE ticket_id='a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1' AND file_name IN ('cust.png','team.png')) <> 2 THEN
    RAISE EXCEPTION 'FAIL FLAG-OFF owner list'; END IF;
  RAISE NOTICE 'PASS FLAG-OFF owner unaffected';
END $$;
RESET ROLE; RESET app.company_permissions;
DO $$ BEGIN RAISE NOTICE 'ALL PASS d2-attachment-view-permission'; END $$;
