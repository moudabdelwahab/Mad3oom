-- ============================================================================
-- 181_company_customization_phase0.down.sql — تراجع المرحلة 0.
-- يرفض التدمير الصامت: إن وُجد أي ربط صريح شركة<->نطاق (company_id غير
-- NULL) يرفض التراجع حتى يُفكّ الربط بقرار صريح أولًا (نمط 177 down).
-- إصلاح logo_url (قصّ/فارغ->NULL) لا يُعكَس: كان تطبيعًا لا فقد بيانات.
-- ملاحظة ترتيب: شغّل 182 down قبل هذا إن كان 182 مطبقًا (دوال 182 تعتمد
-- على customization_resolve_tenant وعمود company_id).
-- ============================================================================

begin;

do $$
declare
  v_linked int;
begin
  if to_regclass('public.subdomain_requests') is null then
    raise notice '181 down: subdomain_requests غائب، لا شيء للتراجع';
    return;
  end if;
  if exists (select 1 from information_schema.columns
              where table_schema = 'public'
                and table_name = 'subdomain_requests'
                and column_name = 'company_id') then
    execute 'select count(*) from public.subdomain_requests where company_id is not null'
      into v_linked;
    if v_linked > 0 then
      raise exception '181 down REFUSED: % نطاقًا مربوطًا بشركة صراحةً. '
        'فكّ الربط بقرار صريح قبل التراجع حتى لا يُفقد ربط المستأجر.', v_linked
        using errcode = '42501';
    end if;
  end if;
end $$;

drop function if exists public.customization_resolve_tenant(text);
drop index if exists public.subdomain_requests_one_active_per_company;
drop index if exists public.subdomain_requests_company_idx;
alter table public.subdomain_requests drop column if exists company_id;

commit;
