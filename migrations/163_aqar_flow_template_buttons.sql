-- ============================================================================
-- 163_aqar_flow_template_buttons.sql — عقد القوالب: الأزرار + عقدة flow
-- البروكسي (25/26/28/13 — جانب مدعوم)
--
-- (13) عقد القوالب — جانب مدعوم:
--   • عمود `buttons jsonb` جديد على `public.integration_templates` يحمل
--     تعريف الأزرار (النوع + النص + حمولة الرد السريع أو الـ URL مع
--     متغيّر اللاحقة)، فيُرجَع في `GET /v1/templates` عبر
--     `integration_templates_for_client`، ويُقبل في
--     `POST /v1/messages/template` عبر `integration_template_resolve`.
--   • الحارس: `payment_url` ممنوع في `variable_map` — أي قالب يعلن
--     `payment_url` في required/optional variables يُرفَض عند الحفظ
--     (الـ resolver في عقار يرفضه فيوقف الإرسال؛ الرابط يعيش في
--     `template_contract.payment_url_template` فقط). ومتغيّر لاحقة
--     رابط الزر يجب أن يكون من متغيّرات القالب المعلَنة، وألا يكون
--     `payment_url` أبدًا.
--
-- الدوال الثلاث (`integration_template_upsert` /
-- `integration_templates_for_client` / `integration_template_resolve`)
-- منشورة حيًا بلا ملف ترحيل في الريبو (انحراف موثّق): تُدوَّن هنا
-- حرفيًا من لقطة `tests/fixtures/prod-shape/51_functions_b.sql`
-- مع إضافة `buttons` وحدها. أي اختلاف لاحق بين الملف والمنشور
-- يُكتشف بمقارنة التعريف الحي. تغيير التوقيع (عمود إرجاع/معامل
-- جديد) يتطلب DROP أولًا — فـ CREATE OR REPLACE وحدها كانت ستبقي
-- النسخة القديمة overload صامتًا.
--
-- (25/26) عقدة الـ flow:
--   • صف `wf_node_types` جديد `action.aqar_proxy_call` (فئة action،
--     نشط) — يظهر في باني الأتمتة؛ المنفّذ في wf-executor ينادي
--     aqar-admin-proxy بجلسة المنادي. عقدة `action.api_request`
--     العامة تبقى معطّلة (is_active=false، بلا handler) — لا تُمسّ.
-- (28) قالب البديل: حقلا `fallback_template` /
--   `fallback_template_language` يُضافان إلى config_schema لعقدة
--   `action.send_whatsapp` القائمة (المنفّذ يستخدمهما عند إغلاق
--   النافذة؛ غيابهما يعني تخطيًا مسجلًا).
--
-- بلا تطبيق حي هنا — يُطبَّق بكلمة محمود وحدها، ثم يُسجَّل في
-- schema_migrations كغيره.
-- ============================================================================

begin;

-- ── (13) عمود الأزرار ────────────────────────────────────────────────
alter table public.integration_templates
  add column if not exists buttons jsonb not null default '[]'::jsonb;

-- ── (13) التحقق من الأزرار + حارس payment_url ───────────────────────
-- مرآة SQL لـ validateTemplateButtons في
-- supabase/functions/aqar-admin-proxy/_shared/pure.ts (نفس القواعد
-- والحدود): 3 أزرار حدًا أقصى؛ نص 20 حرفًا (رد سريع) / 25 (رابط)؛
-- حمولة 1–200؛ رابط https ≤ 2000 بمتغيّر لاحقة واحد على الأكثر من
-- متغيّرات القالب المعلَنة؛ payment_url مرفوض اسمًا ومكانًا.
create or replace function public.integration_template_validate_buttons(
  p_buttons jsonb,
  p_required_variables text[],
  p_optional_variables text[]
)
returns void
language plpgsql
immutable
as $function$
declare
  v_btn jsonb;
  v_idx integer := 0;
  v_type text;
  v_text text;
  v_payload text;
  v_url text;
  v_placeholders text[];
begin
  if p_buttons is null then
    return;
  end if;
  if jsonb_typeof(p_buttons) <> 'array' then
    raise exception 'الأزرار يجب أن تكون قائمة' using errcode = '23514';
  end if;
  if jsonb_array_length(p_buttons) > 3 then
    raise exception 'القالب يقبل 3 أزرار حدًا أقصى' using errcode = '23514';
  end if;

  -- payment_url ممنوع في variable_map (الحارس): الـ resolver يرفضه
  -- فيوقف الإرسال.
  if 'payment_url' = any(coalesce(p_required_variables, '{}'::text[]))
     or 'payment_url' = any(coalesce(p_optional_variables, '{}'::text[])) then
    raise exception 'payment_url ممنوع في variable_map — الرابط يعيش في payment_url_template فقط'
      using errcode = '23514';
  end if;

  for v_btn in select * from jsonb_array_elements(p_buttons) loop
    v_idx := v_idx + 1;
    if jsonb_typeof(v_btn) <> 'object' then
      raise exception 'الزر %: يجب أن يكون كائنًا', v_idx using errcode = '23514';
    end if;
    v_type := v_btn ->> 'type';
    if v_type not in ('quick_reply', 'url') then
      raise exception 'الزر %: النوع يجب أن يكون quick_reply أو url', v_idx using errcode = '23514';
    end if;
    v_text := nullif(btrim(coalesce(v_btn ->> 'text', '')), '');
    if v_text is null then
      raise exception 'الزر %: النص مطلوب', v_idx using errcode = '23514';
    end if;
    if v_type = 'quick_reply' and char_length(v_text) > 20 then
      raise exception 'الزر %: النص أطول من 20 حرفًا', v_idx using errcode = '23514';
    end if;
    if v_type = 'url' and char_length(v_text) > 25 then
      raise exception 'الزر %: النص أطول من 25 حرفًا', v_idx using errcode = '23514';
    end if;
    if v_type = 'quick_reply' then
      v_payload := nullif(btrim(coalesce(v_btn ->> 'payload', '')), '');
      if v_payload is null then
        raise exception 'الزر %: حمولة الرد السريع مطلوبة', v_idx using errcode = '23514';
      end if;
      if char_length(v_payload) > 200 then
        raise exception 'الزر %: الحمولة أطول من 200 حرف', v_idx using errcode = '23514';
      end if;
    else
      v_url := nullif(btrim(coalesce(v_btn ->> 'url', '')), '');
      if v_url is null then
        raise exception 'الزر %: الرابط مطلوب', v_idx using errcode = '23514';
      end if;
      if left(v_url, 8) <> 'https://' then
        raise exception 'الزر %: الرابط يجب أن يبدأ بـ https://', v_idx using errcode = '23514';
      end if;
      if char_length(v_url) > 2000 then
        raise exception 'الزر %: الرابط أطول من 2000 حرف', v_idx using errcode = '23514';
      end if;
      select array_agg(m[1]) into v_placeholders
        from regexp_matches(v_url, '\{\{?\s*(\w+)\s*\}?\}', 'g') as m;
      if coalesce(array_length(v_placeholders, 1), 0) > 1 then
        raise exception 'الزر %: الرابط يقبل متغيّر لاحقة واحدًا فقط', v_idx using errcode = '23514';
      end if;
      if coalesce(array_length(v_placeholders, 1), 0) = 1 then
        if v_placeholders[1] = 'payment_url' then
          raise exception 'الزر %: payment_url ممنوع في variable_map — الرابط يعيش في payment_url_template فقط', v_idx using errcode = '23514';
        end if;
        if not (v_placeholders[1] = any(coalesce(p_required_variables, '{}'::text[]))
                or v_placeholders[1] = any(coalesce(p_optional_variables, '{}'::text[]))) then
          raise exception 'الزر %: متغيّر اللاحقة % ليس من متغيّرات القالب المعلَنة', v_idx, v_placeholders[1] using errcode = '23514';
        end if;
      end if;
    end if;
  end loop;
end;
$function$;

-- ── (13) upsert: تدوين حي حرفي + p_buttons ─────────────────────────
drop function if exists public.integration_template_upsert(
  text, uuid, text, text, text, text[], text[], text[], text, text, text, text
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
  p_description text default null::text,
  p_buttons jsonb default '[]'::jsonb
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

    perform public.integration_template_validate_buttons(
      coalesce(p_buttons, '[]'::jsonb),
      coalesce(p_required_variables, '{}'::text[]),
      coalesce(p_optional_variables, '{}'::text[])
    );

    insert into public.integration_templates as t (
        template_key, owner_user_id, channel, language, category,
        required_variables, optional_variables, body_variable_order,
        provider_template_name, provider_language_code, status, description,
        buttons
    ) values (
        lower(trim(p_template_key)), p_owner_user_id, p_channel, p_language, p_category,
        coalesce(p_required_variables, '{}'::text[]), coalesce(p_optional_variables, '{}'::text[]),
        coalesce(p_body_variable_order, '{}'::text[]),
        nullif(trim(p_provider_template_name), ''), nullif(trim(p_provider_language_code), ''),
        p_status, p_description,
        coalesce(p_buttons, '[]'::jsonb)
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
        buttons                = excluded.buttons,
        updated_at             = now()
    returning * into v_row;

    return v_row;
end;
$function$;

revoke all on function public.integration_template_upsert(
  text, uuid, text, text, text, text[], text[], text[], text, text, text, text, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.integration_template_upsert(
  text, uuid, text, text, text, text[], text[], text[], text, text, text, text, jsonb
) to authenticated, service_role;

-- ── (13) for_client (GET /v1/templates): تدوين حي حرفي + buttons ───
drop function if exists public.integration_templates_for_client(uuid);
create function public.integration_templates_for_client(p_client_id uuid)
returns table(
  template_key text, channel text, language text, category text,
  required_variables text[], optional_variables text[], status text,
  description text, buttons jsonb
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
           t.required_variables, t.optional_variables, t.status, t.description,
           t.buttons
      from public.integration_templates t
     where (t.owner_user_id = v_client.owner_user_id or t.owner_user_id is null)
       and (v_client.allowed_templates is null or v_client.allowed_templates ? t.template_key)
     order by t.template_key;
end;
$function$;

revoke all on function public.integration_templates_for_client(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.integration_templates_for_client(uuid) to service_role;

-- ── (13) resolve (POST /v1/messages/template): تدوين حي حرفي + buttons
drop function if exists public.integration_template_resolve(uuid, text, text);
create function public.integration_template_resolve(
  p_client_id uuid, p_template_key text, p_channel text default 'whatsapp'::text
)
returns table(
  id uuid, template_key text, channel text, language text, category text,
  required_variables text[], optional_variables text[], body_variable_order text[],
  provider text, provider_template_name text, provider_language_code text,
  status text, allowed boolean, found boolean, buttons jsonb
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
                            null::text, false, false, null::jsonb;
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
                            null::text, false, false, null::jsonb;
        return;
    end if;

    v_allowed := v_client.allowed_templates is null
                 or v_client.allowed_templates ? v_tpl.template_key;

    return query select
        v_tpl.id, v_tpl.template_key, v_tpl.channel, v_tpl.language, v_tpl.category,
        v_tpl.required_variables, v_tpl.optional_variables, v_tpl.body_variable_order,
        v_tpl.provider, v_tpl.provider_template_name, v_tpl.provider_language_code,
        v_tpl.status, v_allowed, true, v_tpl.buttons;
end;
$function$;

revoke all on function public.integration_template_resolve(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.integration_template_resolve(uuid, text, text) to service_role;

-- ── (25/26) عقدة aqar_proxy_call في باني الأتمتة ────────────────────
insert into public.wf_node_types (
  key, category, name_en, name_ar, description, icon, color,
  config_schema, output_vars, is_active, source, handler_type, handler_ref
) values (
  'action.aqar_proxy_call',
  'action',
  'Aqar proxy call',
  'استدعاء بروكسي عقار',
  'ينادي فعلًا من aqar-admin-proxy (بلاغ دفع أو حالة إيجار) بجلسة موظف مدعوم — النطاق محصور بالبروكسي، ولا يعيد تفعيل api_request العامة.',
  '🏠',
  '#1677FF',
  '{
    "fields": [
      {"key": "proxy_action", "type": "select", "label": "فعل البروكسي", "options": ["payment_report", "rent_status"]},
      {"key": "button_payload", "type": "text", "label": "حمولة الزر (مثال PAY_CONFIRM:<outbox_id>)", "supports_variables": true},
      {"key": "outbox_id", "type": "text", "label": "معرّف صف الإرسال (بديل عن الحمولة)", "supports_variables": true},
      {"key": "phone", "type": "variable_picker", "label": "رقم المستأجر (افتراضي {{message.from_number}})"},
      {"key": "platform_user_id", "type": "variable_picker", "label": "مالك رقم الواتساب (platform_user_id)"},
      {"key": "note", "type": "textarea", "label": "ملاحظة البلاغ (اختياري)", "supports_variables": true}
    ]
  }'::jsonb,
  '["aqar.reply_text", "aqar.status", "aqar.payment_record_id", "aqar.amount", "aqar.period", "aqar.duplicate", "aqar.tenant_name", "aqar.apartment_number", "aqar.rent_status", "aqar.amount_due", "aqar.is_paid", "aqar.summary"]'::jsonb,
  true,
  'core',
  null,
  null
)
on conflict (key) do update set
  category = excluded.category,
  name_en = excluded.name_en,
  name_ar = excluded.name_ar,
  description = excluded.description,
  config_schema = excluded.config_schema,
  output_vars = excluded.output_vars,
  is_active = true,
  updated_at = now();

-- ── (28) حقلا قالب البديل في عقدة send_whatsapp القائمة ─────────────
update public.wf_node_types
set config_schema = jsonb_set(
      config_schema,
      '{fields}',
      (config_schema -> 'fields') ||
      '[
        {"key": "fallback_template", "type": "text", "label": "قالب البديل عند إغلاق نافذة الـ 24 ساعة (اختياري)"},
        {"key": "fallback_template_language", "type": "text", "label": "لغة قالب البديل (افتراضي ar)"}
      ]'::jsonb
    ),
    updated_at = now()
where key = 'action.send_whatsapp'
  and not exists (
    select 1 from jsonb_array_elements(config_schema -> 'fields') f
    where f ->> 'key' = 'fallback_template'
  );

commit;
