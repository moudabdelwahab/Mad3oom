-- ============================================================================
-- 163_aqar_flow_template_buttons.down.sql — تراجع 163.
--
-- يعيد الدوال الثلاث إلى تعريفها الحي قبل 163 (بلا buttons)، ويحذف
-- عمود buttons وصفّ عقدة aqar_proxy_call، ويعيد config_schema لعقدة
-- send_whatsapp إلى شكله الحي قبل 163. لا يمسّ أي صف قالب ولا أي
-- تشغيل flow — التراجع يعيد العقد وحدها. للطوارئ فقط.
-- ============================================================================

begin;

-- عقدة aqar_proxy_call تُحذف؛ send_whatsapp تعود لشكلها الحي قبل 163.
delete from public.wf_node_types where key = 'action.aqar_proxy_call';

update public.wf_node_types
set config_schema = '{
  "fields": [
    {"key": "to", "type": "variable_picker", "label": "الرقم (متغير)"},
    {"key": "message", "type": "textarea", "label": "نص الرسالة", "supports_variables": true},
    {"key": "template_name", "type": "text", "label": "قالب واتساب (اختياري)"}
  ]
}'::jsonb,
    updated_at = now()
where key = 'action.send_whatsapp';

-- الدوال الثلاث تعود لتوقيعها الحي قبل 163 (بلا buttons).
drop function if exists public.integration_template_upsert(
  text, uuid, text, text, text, text[], text[], text[], text, text, text, text, jsonb
);
create function public.integration_template_upsert(
  p_template_key text,
  p_owner_user_id uuid default null::uuid,
  p_channel text default 'whatsapp'::text,
  p_language text default 'ar'::text,
  p_category text default 'utility'::text,
  p_required_variables text[] default '{}'::text[],
  p_optional_variables text[] default '{}'::text[],
  p_body_variable_order text[] default '{}'::text[],
  p_provider_template_name text default null::text,
  p_provider_language_code text default null::text,
  p_status text default 'draft'::text,
  p_description text default null::text
)
returns integration_templates
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_row public.integration_templates;
begin
    if not public.is_admin() then
        raise exception 'access denied' using errcode = '42501';
    end if;

    insert into public.integration_templates as t (
        template_key, owner_user_id, channel, language, category,
        required_variables, optional_variables, body_variable_order,
        provider_template_name, provider_language_code, status, description
    ) values (
        lower(trim(p_template_key)), p_owner_user_id, p_channel, p_language, p_category,
        coalesce(p_required_variables, '{}'::text[]), coalesce(p_optional_variables, '{}'::text[]),
        coalesce(p_body_variable_order, '{}'::text[]),
        nullif(trim(p_provider_template_name), ''), nullif(trim(p_provider_language_code), ''),
        p_status, p_description
    )
    on conflict (template_key, channel, coalesce(owner_user_id, '00000000-0000-0000-0000-000000000000'::uuid))
    do update set
        language               = excluded.language,
        category               = excluded.category,
        required_variables     = excluded.required_variables,
        optional_variables     = excluded.optional_variables,
        body_variable_order    = excluded.body_variable_order,
        provider_template_name = excluded.provider_template_name,
        provider_language_code = excluded.provider_language_code,
        status                 = excluded.status,
        description            = coalesce(excluded.description, t.description),
        updated_at             = now()
    returning * into v_row;

    return v_row;
end;
$function$;

revoke all on function public.integration_template_upsert(
  text, uuid, text, text, text, text[], text[], text[], text, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.integration_template_upsert(
  text, uuid, text, text, text, text[], text[], text[], text, text, text, text
) to authenticated, service_role;

drop function if exists public.integration_templates_for_client(uuid);
create function public.integration_templates_for_client(p_client_id uuid)
returns table(
  template_key text, channel text, language text, category text,
  required_variables text[], optional_variables text[], status text, description text
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_client public.integration_clients%rowtype;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'access denied' using errcode = '42501';
    end if;

    select * into v_client from public.integration_clients c where c.id = p_client_id;
    if not found then return; end if;

    return query
    select t.template_key, t.channel, t.language, t.category,
           t.required_variables, t.optional_variables, t.status, t.description
      from public.integration_templates t
     where (t.owner_user_id = v_client.owner_user_id or t.owner_user_id is null)
       and (v_client.allowed_templates is null or v_client.allowed_templates ? t.template_key)
     order by t.template_key;
end;
$function$;

revoke all on function public.integration_templates_for_client(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.integration_templates_for_client(uuid) to service_role;

drop function if exists public.integration_template_resolve(uuid, text, text);
create function public.integration_template_resolve(
  p_client_id uuid, p_template_key text, p_channel text default 'whatsapp'::text
)
returns table(
  id uuid, template_key text, channel text, language text, category text,
  required_variables text[], optional_variables text[], body_variable_order text[],
  provider text, provider_template_name text, provider_language_code text,
  status text, allowed boolean, found boolean
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_client  public.integration_clients%rowtype;
    v_tpl     public.integration_templates%rowtype;
    v_allowed boolean;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'access denied' using errcode = '42501';
    end if;

    select * into v_client from public.integration_clients c where c.id = p_client_id;
    if not found then
        return query select null::uuid, null::text, null::text, null::text, null::text,
                            null::text[], null::text[], null::text[], null::text, null::text, null::text,
                            null::text, false, false;
        return;
    end if;

    select * into v_tpl
      from public.integration_templates t
     where t.template_key = lower(trim(p_template_key))
       and t.channel = p_channel
       and (t.owner_user_id = v_client.owner_user_id or t.owner_user_id is null)
     order by (t.owner_user_id is not null) desc
     limit 1;

    if not found then
        return query select null::uuid, null::text, null::text, null::text, null::text,
                            null::text[], null::text[], null::text[], null::text, null::text, null::text,
                            null::text, false, false;
        return;
    end if;

    v_allowed := v_client.allowed_templates is null
                 or v_client.allowed_templates ? v_tpl.template_key;

    return query select
        v_tpl.id, v_tpl.template_key, v_tpl.channel, v_tpl.language, v_tpl.category,
        v_tpl.required_variables, v_tpl.optional_variables, v_tpl.body_variable_order,
        v_tpl.provider, v_tpl.provider_template_name, v_tpl.provider_language_code,
        v_tpl.status, v_allowed, true;
end;
$function$;

revoke all on function public.integration_template_resolve(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.integration_template_resolve(uuid, text, text) to service_role;

drop function if exists public.integration_template_validate_buttons(jsonb, text[], text[]);
alter table public.integration_templates drop column if exists buttons;

commit;
