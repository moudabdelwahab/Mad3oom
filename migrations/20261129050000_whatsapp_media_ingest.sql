-- ============================================================================
-- 20261129050000_whatsapp_media_ingest.sql
--   استقبال ميديا واتساب: (أ) توسيع wa_insert_inbound_message بحقول ميديا
--   اختيارية، (ب) bucket خاص whatsapp-media مع سياسة قراءة.
--
-- السياق: الويبهوك (ريبو الواتساب) كان يخزّن أي رسالة ميديا كنص "[image]"
-- بلا file_url، فعرض صندوق الوارد <img src=""> مكسوراً (159 رسالة صورة
-- حية بلا file_url). الويبهوك الجديد يحمّل الميديا من ميتا ويرفعها إلى
-- whatsapp-media ويمرّر file_url وfile_name وmime_type وfile_size للدالة —
-- وهذه الهجرة هي ما يجعل النداء الموسَّع يعمل.
--
-- ملاحظات:
--   • البارامترات الجديدة لها قيم افتراضية NULL: النداء القديم ذو الـ 10
--     بارامترات يستمر في العمل بلا تغيير (توافق رجعي)، والنسخة القديمة
--     من الدالة تُسحب ويحل محلها توقيع واحد موسَّع.
--   • الأعمدة file_url/file_name/file_size/mime_type/attachment_type
--     موجودة أصلاً في public.messages (من 134) — لا ALTER TABLE هنا.
--     attachment_type يُملأ بنوع الرسالة حين تُحفظ ميديا، وإلا يبقى NULL.
--   • الرفع يتم بدور service_role من الويبهوك فقط؛ service_role يتجاوز
--     RLS أصلاً فلا سياسة INSERT مطلوبة. سياسة القراءة للـ authenticated:
--     المالك (مجلده) أو فريق المنصة — نفس نمط chat-attachments.
--   • حد الحجم 32MB يغطي سقف ميتا للميديا (16MB لمعظم الأنواع) مع هامش؛
--     مستند أكبر من ذلك يُحفظ كرسالة بلا file_url (الويبهوك لا يكسر
--     الاستقبال). قائمة الأنواع مغلقة على ما ترسله ميتا فعلياً.
--   • الرابط الموقّع الذي يولّده الويبهوك صالح سنة؛ انتهاؤه لا يفقد
--     الملف — الـ media id يبقى في raw_data لإعادة التوليد.
--
-- التطبيق: ملفات فقط في هذه الخطوة — تُطبَّق لايف بأمر محمود بعد مراجعة
-- الملف، وقبل نشر الويبهوك الجديد أو معه (الويبهوك يعيد المحاولة بالعقد
-- القديم إن لم تُطبَّق بعد، فتُحفظ الرسالة بلا ميديا بدل ضياعها).
-- ============================================================================

-- ── (أ) توسيع wa_insert_inbound_message (063) ──────────────────────────────
-- CREATE OR REPLACE لا يغيّر قائمة البارامترات، فسحب النسخة القديمة أولاً.
drop function if exists public.wa_insert_inbound_message(uuid, text, text, text, text, text, text, text, timestamptz, jsonb);

create function public.wa_insert_inbound_message(
  p_user_id uuid,
  p_wa_message_id text,
  p_from_number text,
  p_to_number text,
  p_contact_bsuid text,
  p_message_text text,
  p_message_type text,
  p_waba_id text,
  p_timestamp timestamptz,
  p_raw_data jsonb,
  p_file_url text default null,
  p_file_name text default null,
  p_mime_type text default null,
  p_file_size bigint default null
)
returns uuid
language plpgsql
security invoker
set search_path to 'public'
as $$
declare
  v_id uuid;
  v_wamid text := nullif(btrim(p_wa_message_id), '');
begin
  insert into public.messages (user_id, from_number, to_number, contact_bsuid, message_text, message_type,
                               direction, status, waba_id, "timestamp", raw_data, wa_message_id,
                               file_url, file_name, mime_type, file_size, attachment_type)
  values (p_user_id, p_from_number, p_to_number, p_contact_bsuid, p_message_text, p_message_type,
          'inbound', 'received', p_waba_id, coalesce(p_timestamp, now()), p_raw_data, v_wamid,
          p_file_url, p_file_name, p_mime_type, p_file_size,
          case when p_file_url is not null then p_message_type else null end)
  on conflict (user_id, wa_message_id) where direction = 'inbound' do nothing
  returning id into v_id;
  -- NULL = نفس الرسالة اتخزّنت قبل كده (إعادة إرسال من ميتا). رسالة من غير
  -- معرّف مابتتعارضش أبدًا (NULL مش مساوي لـNULL) فبتتدرج زي الأول.
  return v_id;
end;
$$;

revoke all on function public.wa_insert_inbound_message(uuid, text, text, text, text, text, text, text, timestamptz, jsonb, text, text, text, bigint)
  from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.wa_insert_inbound_message(uuid, text, text, text, text, text, text, text, timestamptz, jsonb, text, text, text, bigint)
      to service_role;
  end if;
end $$;

-- ── (ب) bucket خاص whatsapp-media ──────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('whatsapp-media', 'whatsapp-media', false, 33554432, ARRAY[
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'video/mp4', 'video/3gpp', 'video/quicktime',
  'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr', 'audio/wav',
  'application/pdf', 'text/plain', 'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- قراءة: مالك المجلد (<uid>/…) أو فريق المنصة — نفس نمط
-- chat_attachments_read_own_or_staff. بلا INSERT/UPDATE/DELETE للعميل:
-- الرفع من الويبهوك بدور service_role فقط، والملفات لا تُعدَّل ولا تُحذف
-- من الواجهة.
drop policy if exists whatsapp_media_read_own_or_staff on storage.objects;
create policy whatsapp_media_read_own_or_staff on storage.objects for select to authenticated
  using (
    bucket_id = 'whatsapp-media'
    and (is_platform_staff() or (storage.foldername(name))[1] = (auth.uid())::text)
  );

-- ============================================================================
-- التحقق
-- ============================================================================
do $$
declare
  f constant text := 'public.wa_insert_inbound_message(uuid, text, text, text, text, text, text, text, timestamptz, jsonb, text, text, text, bigint)';
begin
  if not exists (select 1 from storage.buckets where id = 'whatsapp-media' and public = false) then
    raise exception '20261129050000: bucket whatsapp-media ناقص أو عام';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'wa_insert_inbound_message' and p.pronargs = 14) then
    raise exception '20261129050000: الدالة الموسَّعة ناقصة';
  end if;
  if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') then
    raise exception '20261129050000: الإدراج الذري متاح لعميل';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                  and policyname = 'whatsapp_media_read_own_or_staff') then
    raise exception '20261129050000: سياسة القراءة ناقصة';
  end if;
end $$;
