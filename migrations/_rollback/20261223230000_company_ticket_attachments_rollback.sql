-- ============================================================================
-- تراجع يدوي عن 20261223230000_company_ticket_attachments.sql (D2 مرفقات).
-- ليس ترحيلًا: لا يُطبَّق ضمن أي تشغيل جماعي للترحيلات. الحارس أدناه يُجهض
-- ما لم يُضبط صراحة:  set app.allow_d2_attachments_rollback = 'on';
-- يعيد: السياسات الأربع بصيغها قبل D2 (098/028/035 حرفيًا)، bucket ‏tickets
-- إلى بلا حدّ حجم/أنواع (file_size_limit/allowed_mime_types = NULL، وهي
-- حالته في الترحيلات حتى 030 — القيمة الحية تُتحقق قبل أي تطبيق إنتاجي)،
-- ويسقط قيدَي CHECK ودالة الربط. لا يمسّ أي صف مرفق. سحب TRUNCATE/TRIGGER/REFERENCES
-- من anon/authenticated لا يُعاد عمدًا (نظافة منح دائمة بأقل صلاحية).
-- ============================================================================

begin;

do $$
begin
  if coalesce(current_setting('app.allow_d2_attachments_rollback', true), '') <> 'on' then
    raise exception 'D2 attachments rollback: تراجع يدوي فقط — اضبط app.allow_d2_attachments_rollback=on صراحة قبل التشغيل';
  end if;
end $$;

drop policy if exists company_team_insert on public.ticket_attachments;
create policy company_team_insert on public.ticket_attachments for insert
  with check ((select public._company_permissions_on()) and uploaded_by = auth.uid()
              and public._company_ticket_access(ticket_id, 'reply'));

drop policy if exists "Owner can upload attachments to own ticket" on public.ticket_attachments;
create policy "Owner can upload attachments to own ticket" on public.ticket_attachments
  for insert with check (public.can_access_ticket(ticket_id));

drop policy if exists "Staff can upload attachments" on public.ticket_attachments;
create policy "Staff can upload attachments" on public.ticket_attachments
  for insert with check (public.is_platform_staff());

drop policy if exists "Company scope can attach to scoped tickets" on public.ticket_attachments;
create policy "Company scope can attach to scoped tickets" on public.ticket_attachments
  for insert with check (public.ticket_in_my_scope(ticket_id));

alter table public.ticket_attachments
  drop constraint if exists ticket_attachments_file_size_limit_chk,
  drop constraint if exists ticket_attachments_mime_allowlist_chk;

update storage.buckets
   set file_size_limit = null, allowed_mime_types = null
 where id = 'tickets';

drop function if exists public._ticket_attachment_binding_ok(uuid, uuid, text, uuid);

drop policy if exists company_team_orphan_delete on storage.objects;

-- إعادة سياستي رفع التخزين لصيغتيهما قبل D2 حرفيًا (030 و098) —
-- بما فيه فرع مجلد الرافع بلا فحص صلاحية في 030 (ثغرة اليتيم تعود
-- بالتراجع، وهو مقصود كاستعادة أمينة لا كتوصية).
drop policy if exists "Allow authenticated uploads" on storage.objects;
create policy "Allow authenticated uploads" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'tickets'
    and (
          public.is_platform_staff()
      or  (storage.foldername(name))[1] = auth.uid()::text
      or  public.can_access_ticket(public.storage_ticket_id(name))
    )
  );
drop policy if exists company_team_ticket_upload on storage.objects;
create policy company_team_ticket_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'tickets' and (select public._company_permissions_on())
              and (storage.foldername(name))[1] = auth.uid()::text
              and public._company_ticket_access(public.storage_ticket_id(name), 'reply'));

commit;
