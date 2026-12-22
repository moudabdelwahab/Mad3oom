-- ============================================================================
-- 20261223230000_company_ticket_attachments.sql  (Workstream D2 — مرفقات الشركة)
-- ترقيم timestamp عمدًا: الرقم 184 متنازع عليه بين B وD1، فلا يُستعمل هنا.
-- التراجع: migrations/_rollback/20261223230000_company_ticket_attachments_rollback.sql (يدوي فقط).
--
-- ما يفعله:
--   1) يربط صف المرفق بمساره وردّه في سياسات الإدخال الأربع القائمة
--      (company_team_insert ‏098، Owner ‏028، Staff ‏035، Company scope ‏035):
--      file_path إما <ticket_id>/<file> (عمق 2) أو
--      <uploaded_by>/<ticket_id>/<file> (عمق 3)، وreply_id إما NULL أو ردّ
--      من نفس التذكرة.
--   5) إغلاق رفع الكائنات اليتيمة بلا صلاحية (مراجعة ما قبل الدمج §2):
--      سياسة 030 («Allow authenticated uploads») كانت تسمح لأي مسجَّل
--      بالرفع داخل مجلده هو بلا فحص تذكرة/صلاحية، فتتجاوز عمليًا سياسة
--      098 (السياسات المسموحة تُجمع بـOR). تُستبدل هنا بصيغة مشددة:
--      طاقم المنصة كما كان؛ عمق 2 <ticket_id>/<file> لمن يصل التذكرة
--      (can_access_ticket — عميل/مالك)؛ عمق 3 <uid>/<ticket_id>/<file>
--      في مجلد الرافع نفسه وبشرط صلاحية ردّ فريق الشركة على تلك التذكرة
--      (_company_ticket_access 'reply'، وتتطلب العرض أولًا) أو وصول
--      مالك/نطاق شركة (can_access_ticket/ticket_in_my_scope). لا عمق
--      آخر ولا مقطع تذكرة غير UUID ولا اسم ملف فارغ/‏.. — فلا يتيم
--      لصاحب عرض فقط أو ردّ فقط أو بلا صلاحية أو من شركة أخرى أو تحت
--      معرّف تذكرة وهمي. وسياسة 098 تُشدَّد لعمق 3 الدقيق نفسه (كانت
--      تقبل عمقًا أعمق بمجلد الرافع) بلا إضعاف أي مسار مشروع.
--      ملحوظة متابعة مجدولة (توثيق فقط، خارج هذا الترحيل): فحص
--      magic-byte لمحتوى الملفات — لا فحص محتوى/مضاد فيروسات هنا؛
--      التخفيف الحالي قائمة الأنواع + تقديم المرفقات الموقعة بتنزيل
--      قسري (Content-Disposition: attachment في tickets-service.js).
--   2) حدّ حجم وأنواع على bucket ‏tickets: ‏10485760 بايت (10MB، كـ054)
--      وقائمة mime معتمدة من المالك 2026-12-22 (بلا svg/html/zip/تنفيذيات).
--   3) CHECK على الصف: file_size ‏(0, 10485760]، وmime ضمن القائمة.
--
-- استثناء مقصود وموثّق: صفوف الروابط بلا ملف (file_path IS NULL) معفاة من
-- CHECK الـmime — دالة 051 تُدخل مرفق فاتورة mime_type='text/html' بلا
-- file_path، و072 تحوّله لاحقًا إلى PDF بمسار <ticket_id>/invoice-*.pdf.
-- بلا هذا الاستثناء يكسر الـCHECK دالة 051 حيًا ويُجهض الترحيل على صفوفها.
-- الإعفاء لا يفتح ثغرة للمستخدمين: سياسات الإدخال تشترط file_path مطابقًا
-- للنمط، فلا يصنع صفَّ رابطٍ إلا كاتب موثوق (SECURITY DEFINER/service_role).
--
-- فحوص قبلية: أي صف قائم يخالف القيود الجديدة يُجهض الترحيل كله بعدّادات
-- صريحة (لا تطبيق جزئي صامت) — قرار المالك عندها: تنظيف أو تعديل القائمة.
-- ملحوظة: service_role والدوال SECURITY DEFINER تتجاوز RLS؛ الربط بالسياسات
-- يلزم مسارات المستخدمين، وCHECK الحجم/النوع يلزم الجميع.
-- ============================================================================

begin;

-- ── 0) فحوص قبلية: إجهاض بعدّادات عند أي مخالفة قائمة ─────────────────────
do $$
declare
  v_size  bigint;
  v_mime  bigint;
  v_path  bigint;
  v_reply bigint;
begin
  select count(*) into v_size from public.ticket_attachments
   where file_size is not null and (file_size <= 0 or file_size > 10485760);

  select count(*) into v_mime from public.ticket_attachments
   where file_path is not null and mime_type is not null
     and mime_type not in (
       'image/png','image/jpeg','image/webp','application/pdf',
       'application/msword',
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
       'application/vnd.ms-excel',
       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
       'application/vnd.ms-powerpoint',
       'application/vnd.openxmlformats-officedocument.presentationml.presentation',
       'text/plain','text/csv');

  select count(*) into v_path from public.ticket_attachments
   where file_path is not null
     and not (file_path ~ ('^' || ticket_id::text || '/[^/]+$')
              or (uploaded_by is not null
                  and file_path ~ ('^' || uploaded_by::text || '/' || ticket_id::text || '/[^/]+$')));

  select count(*) into v_reply from public.ticket_attachments a
   where a.reply_id is not null
     and not exists (select 1 from public.ticket_replies r
                      where r.id = a.reply_id and r.ticket_id = a.ticket_id);

  if v_size + v_mime + v_path + v_reply > 0 then
    raise exception
      'D2 attachments: صفوف قائمة تخالف القيود الجديدة — حجم:% نوع:% مسار:% ردّ من تذكرة أخرى:% — نظّفها أو عدّل القائمة بقرار مالك قبل التطبيق',
      v_size, v_mime, v_path, v_reply;
  end if;
end $$;

-- ── 1) دالة الربط الواحدة (مسار + ردّ) ─────────────────────────────────────
-- SECURITY DEFINER كي لا تحجب RLS على ticket_replies فحصَ الانتماء
-- (ردّ داخلي يرفق عليه صاحبه)، وترجع boolean فقط.
create or replace function public._ticket_attachment_binding_ok(
  p_ticket_id uuid, p_uploaded_by uuid, p_file_path text, p_reply_id uuid)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select p_file_path is not null
     and (p_file_path ~ ('^' || p_ticket_id::text || '/[^/]+$')
          or (p_uploaded_by is not null
              and p_file_path ~ ('^' || p_uploaded_by::text || '/' || p_ticket_id::text || '/[^/]+$')))
     and (p_reply_id is null
          or exists (select 1 from public.ticket_replies r
                      where r.id = p_reply_id and r.ticket_id = p_ticket_id));
$$;
revoke all on function public._ticket_attachment_binding_ok(uuid, uuid, text, uuid) from public;
grant execute on function public._ticket_attachment_binding_ok(uuid, uuid, text, uuid)
  to authenticated;

-- ── 2) تشديد سياسات الإدخال الأربع (نفس الأسماء والشروط + الربط) ──────────
drop policy if exists company_team_insert on public.ticket_attachments;
create policy company_team_insert on public.ticket_attachments for insert
  with check ((select public._company_permissions_on()) and uploaded_by = auth.uid()
              and public._company_ticket_access(ticket_id, 'reply')
              and public._ticket_attachment_binding_ok(ticket_id, uploaded_by, file_path, reply_id));

drop policy if exists "Owner can upload attachments to own ticket" on public.ticket_attachments;
create policy "Owner can upload attachments to own ticket" on public.ticket_attachments
  for insert with check (public.can_access_ticket(ticket_id)
              and public._ticket_attachment_binding_ok(ticket_id, uploaded_by, file_path, reply_id));

drop policy if exists "Staff can upload attachments" on public.ticket_attachments;
create policy "Staff can upload attachments" on public.ticket_attachments
  for insert with check (public.is_platform_staff()
              and public._ticket_attachment_binding_ok(ticket_id, uploaded_by, file_path, reply_id));

drop policy if exists "Company scope can attach to scoped tickets" on public.ticket_attachments;
create policy "Company scope can attach to scoped tickets" on public.ticket_attachments
  for insert with check (public.ticket_in_my_scope(ticket_id)
              and public._ticket_attachment_binding_ok(ticket_id, uploaded_by, file_path, reply_id));

-- ── 3) قيود الصف: حجم ونوع ────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'ticket_attachments_file_size_limit_chk'
                    and conrelid = 'public.ticket_attachments'::regclass) then
    alter table public.ticket_attachments
      add constraint ticket_attachments_file_size_limit_chk
      check (file_size is null or (file_size > 0 and file_size <= 10485760));
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'ticket_attachments_mime_allowlist_chk'
                    and conrelid = 'public.ticket_attachments'::regclass) then
    alter table public.ticket_attachments
      add constraint ticket_attachments_mime_allowlist_chk
      check (mime_type is null or file_path is null or mime_type in (
        'image/png','image/jpeg','image/webp','application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'text/plain','text/csv'));
  end if;
end $$;

-- ── 4) حدّ الحجم والأنواع على bucket ‏tickets ─────────────────────────────
do $$
declare v int;
begin
  update storage.buckets
     set file_size_limit = 10485760,
         allowed_mime_types = array[
           'image/png','image/jpeg','image/webp','application/pdf',
           'application/msword',
           'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
           'application/vnd.ms-excel',
           'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
           'application/vnd.ms-powerpoint',
           'application/vnd.openxmlformats-officedocument.presentationml.presentation',
           'text/plain','text/csv']
   where id = 'tickets';
  get diagnostics v = row_count;
  if v <> 1 then
    raise exception 'D2 attachments: bucket tickets غير موجود (صفوف محدّثة: %)', v;
  end if;
end $$;

-- ── 5) حذف يتيم ضيّق: كائن في مجلد الرافع نفسه بلا صف مرفق يشير إليه ────
-- يجعل تنظيف العميل عند فشل إدراج الصف فعّالًا دون فتح حذف عام:
-- لا يحذف إلا كائنًا عمق-3 في مجلد auth.uid() ولا صف ticket_attachments
-- يحمل file_path = اسمه. المرفقات المسجلة محصّنة.
drop policy if exists company_team_orphan_delete on storage.objects;
create policy company_team_orphan_delete on storage.objects for delete
  using (bucket_id = 'tickets'
         and (storage.foldername(name))[1] = auth.uid()::text
         and not exists (select 1 from public.ticket_attachments a
                          where a.file_path = storage.objects.name));

-- ── 6) إغلاق رفع اليتيم بلا صلاحية: تشديد سياستي رفع التخزين ────────────
-- 030 الأصلية: staff OR foldername[1]=uid OR can_access_ticket — فرع
-- المجلد وحده بلا أي فحص تذكرة، فيرفع أي مسجَّل كائنًا يتيمًا في مجلده
-- تحت أي معرّف (حقيقي لشركته بلا صلاحية ردّ، أو وهمي) ويوقّعه ويحذفه،
-- وإن عجز عن ربطه بصف. الصيغة أدناه تحذف فرع المجلد المجرد وتشترط
-- شكل المسار الدقيق + صلاحية التذكرة نفسها لكل عمق:
--   • طاقم المنصة: كما كان حرفيًا (عمق 2 للفاتورة/الأدمن وغيره).
--   • عمق 2 <ticket_id>/<file>: can_access_ticket فقط — مسار العميل/
--     المالك القائم؛ عضو فريق الشركة لا يرفع عمق 2 (مساره عمق 3).
--   • عمق 3 <uid>/<ticket_id>/<file>: مجلد الرافع نفسه + (صلاحية ردّ
--     فريق الشركة — وتشترط العرض قبلها في _company_ticket_row_access —
--     أو وصول مالك التذكرة أو نطاق الشركة، وهما مسارا مالك الشركة
--     وعميل البوابة في واجهة الشركة نفسها).
-- مقطع التذكرة UUID صريح قبل أي استعمال لـstorage_ticket_id (التي
-- ترجع للمقطع الأول عند فشل الثاني) فلا التباس، واسم الملف مقطع واحد
-- غير فارغ وليس . أو ...
drop policy if exists "Allow authenticated uploads" on storage.objects;
create policy "Allow authenticated uploads" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'tickets'
    and (
          public.is_platform_staff()
      or  (array_length(string_to_array(name, '/'), 1) = 2
           and (string_to_array(name, '/'))[1]
               ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
           and (string_to_array(name, '/'))[2] not in ('', '.', '..')
           and public.can_access_ticket(public.storage_ticket_id(name)))
      or  (array_length(string_to_array(name, '/'), 1) = 3
           and (storage.foldername(name))[1] = auth.uid()::text
           and (string_to_array(name, '/'))[2]
               ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
           and (string_to_array(name, '/'))[3] not in ('', '.', '..')
           and ((select public._company_permissions_on())
                and public._company_ticket_access(public.storage_ticket_id(name), 'reply')
                or public.can_access_ticket(public.storage_ticket_id(name))
                or public.ticket_in_my_scope(public.storage_ticket_id(name))))
    )
  );

-- 098 كما هي في شروطها، مضافًا إليها عمق 3 الدقيق وUUID التذكرة واسم
-- ملف صالح — كانت تقبل <uid>/<ticket>/sub/<file> يتيمًا لا يقبل الربط.
drop policy if exists company_team_ticket_upload on storage.objects;
create policy company_team_ticket_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'tickets' and (select public._company_permissions_on())
              and array_length(string_to_array(name, '/'), 1) = 3
              and (storage.foldername(name))[1] = auth.uid()::text
              and (string_to_array(name, '/'))[2]
                  ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
              and (string_to_array(name, '/'))[3] not in ('', '.', '..')
              and public._company_ticket_access(public.storage_ticket_id(name), 'reply'));

-- 6) نظافة منح بأقل صلاحية (تحقق حي قراءة-فقط 2026-12-22): anon و
--    authenticated يملكان TRUNCATE/TRIGGER/REFERENCES على ticket_attachments
--    وRLS لا ينطبق على TRUNCATE. تُسحب الثلاثة؛ SELECT/INSERT/UPDATE/DELETE
--    تبقى كما هي تحكمها السياسات. التراجع لا يعيدها عمدًا (نظافة دائمة).
revoke truncate, trigger, references on public.ticket_attachments from anon, authenticated;

commit;
