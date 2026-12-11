-- تراجع 183: حذف RPC التسجيل وسياسات التخزين (الbucket وملفاته يبقيان
-- حتى لا تُفقد شعارات منشورة؛ حذف الbucket قرار منفصل بعد تفريغه).
begin;
drop function if exists public.customization_asset_register(uuid,text,text,text,integer,text);
drop policy if exists company_customization_assets_insert on storage.objects;
drop policy if exists company_customization_assets_update on storage.objects;
drop policy if exists company_customization_assets_delete on storage.objects;
drop function if exists public.customization_storage_member(text);
commit;
