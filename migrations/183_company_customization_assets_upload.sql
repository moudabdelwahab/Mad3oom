-- ============================================================================
-- 183_company_customization_assets_upload.sql
-- إكمال مرحلة 1: رفع شعار/أيقونة الشركة من المحرر فعليًا.
-- فجوة وجدها عامل الواجهة: bucket subdomain-logos إدخاله is_admin() فقط
-- (117) ولا RPC تسجيل أصل، فرفع عضو الشركة كان سيُرفض دائمًا.
-- هنا: bucket company-customization (قراءة عامة — الشعار يظهر على صفحة
-- دخول عامة أصلًا؛ كتابة لأعضاء الشركة بمسار {company_id}/ فقط، نقطي
-- ≤2MB) + RPC تسجيل أصل يتحقق من وجود الملف فعليًا في التخزين ومن
-- عملية draft.edit_identity عبر الحوكمة المركزية.
-- ============================================================================

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('company-customization', 'company-customization', true, 2097152,
        array['image/png','image/jpeg','image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = 2097152,
      allowed_mime_types = array['image/png','image/jpeg','image/webp'];

-- عضوية شركة من مسار التخزين {company_id}/... (لتقييم سياسات storage)
create or replace function public.customization_storage_member(p_name text)
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select auth.uid() is not null
     and (storage.foldername(p_name))[1] ~ '^[0-9a-f-]{36}$'
     and public._customization_is_member(
           ((storage.foldername(p_name))[1])::uuid, auth.uid());
$$;
revoke all on function public.customization_storage_member(text) from public, anon;
grant execute on function public.customization_storage_member(text)
  to authenticated, service_role;

drop policy if exists company_customization_assets_insert on storage.objects;
create policy company_customization_assets_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'company-customization'
              and public.customization_storage_member(name));

drop policy if exists company_customization_assets_update on storage.objects;
create policy company_customization_assets_update on storage.objects
  for update to authenticated
  using (bucket_id = 'company-customization'
         and public.customization_storage_member(name))
  with check (bucket_id = 'company-customization'
              and public.customization_storage_member(name));

drop policy if exists company_customization_assets_delete on storage.objects;
create policy company_customization_assets_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'company-customization'
         and public.customization_storage_member(name));

-- تسجيل أصل مرفوع: يتحقق من العملية والمسار ووجود الملف، ويرجع asset_id
create or replace function public.customization_asset_register(
  p_company_id uuid, p_kind text, p_storage_path text,
  p_mime_type text, p_byte_size integer, p_sha256 text)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid;
  v_asset public.company_customization_assets;
begin
  v_actor := public._customization_require(
    p_company_id, 'customization.draft.edit_identity', 'asset', p_storage_path);
  if p_kind not in ('logo','favicon') then
    raise exception 'نوع الأصل غير صالح' using errcode='22023', hint='invalid_asset_kind';
  end if;
  if p_mime_type not in ('image/png','image/jpeg','image/webp') then
    raise exception 'صيغة الصورة غير مقبولة: PNG أو JPG أو WebP فقط'
      using errcode='22023', hint='invalid_asset_mime';
  end if;
  if p_byte_size is null or p_byte_size <= 0 or p_byte_size > 2097152 then
    raise exception 'حجم الصورة يجب أن يكون حتى 2MB'
      using errcode='22023', hint='invalid_asset_size';
  end if;
  if coalesce(p_sha256,'') !~ '^[0-9a-f]{64}$' then
    raise exception 'بصمة الملف غير صالحة' using errcode='22023', hint='invalid_asset_hash';
  end if;
  if p_storage_path is null
     or split_part(p_storage_path,'/',1) <> p_company_id::text
     or p_storage_path like '%..%' then
    raise exception 'مسار الملف يجب أن يكون داخل مجلد شركتك'
      using errcode='42501', hint='asset_path_forbidden';
  end if;
  if not exists (select 1 from storage.objects o
                  where o.bucket_id = 'company-customization'
                    and o.name = p_storage_path) then
    raise exception 'الملف غير موجود في مخزن الشركة — ارفعه أولًا'
      using errcode='P0002', hint='asset_not_uploaded';
  end if;

  insert into public.company_customization_assets
    (company_id, kind, bucket, storage_path, public_url, mime_type,
     byte_size, sha256, status, uploaded_by)
  values
    (p_company_id, p_kind, 'company-customization', p_storage_path,
     'https://srnelrdpqkcntbgudyto.supabase.co/storage/v1/object/public/company-customization/'
       || p_storage_path,
     p_mime_type, p_byte_size, p_sha256, 'ready', v_actor)
  on conflict (bucket, storage_path) do update
    set kind = excluded.kind, mime_type = excluded.mime_type,
        byte_size = excluded.byte_size, sha256 = excluded.sha256,
        status = 'ready', public_url = excluded.public_url
    where public.company_customization_assets.company_id = excluded.company_id
  returning * into v_asset;

  if v_asset.id is null then
    raise exception 'هذا المسار مسجل لشركة أخرى'
      using errcode='42501', hint='asset_path_forbidden';
  end if;

  perform public._customization_audit(
    p_company_id, v_actor, 'asset.registered',
    'customization.draft.edit_identity', 'asset', v_asset.id,
    null, null, p_sha256, null,
    jsonb_build_object('kind', p_kind, 'storage_path', p_storage_path));
  return jsonb_build_object('asset_id', v_asset.id, 'kind', v_asset.kind,
                            'public_url', v_asset.public_url, 'status', v_asset.status);
end $$;
revoke all on function public.customization_asset_register(uuid,text,text,text,integer,text)
  from public, anon;
grant execute on function public.customization_asset_register(uuid,text,text,text,integer,text)
  to authenticated;

commit;
