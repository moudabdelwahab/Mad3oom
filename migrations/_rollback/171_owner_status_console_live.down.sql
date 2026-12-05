-- تراجع 171_owner_status_console_live.sql: يسقط الدوال الداخلية الثلاث
-- التي أنشأتها 171 ويعيد `owner_service_status` و`owner_set_service_status`
-- إلى نسختي 147 حرفيًا (ثلاث حالات فقط، وبلا مفتاحي error_signal
-- وrecent_errors).
--
-- الدالتان كانتا قائمتين قبل 171، فالتراجع يعيد تعريفهما بجسم 147 حرفيًا
-- (منسوخ من migrations/147_owner_no_redirect_rpcs.sql) لا إسقاطًا فقط.
-- والدوال الداخلية الثلاث جديدة كليًا في 171، فالتراجع إسقاط فقط.
-- لا سياسات ولا جداول ولا أعمدة في 171، فلا شيء آخر يُستعاد — وسياسات
-- site_errors تبقى كما هي (لم تمسّها 171 أصلًا).
-- بعد التراجع تعود لوحة الحالة إلى ثلاث حالات وبلا إشارة أخطاء — للطوارئ
-- فقط، ويُعاد تطبيق 171 فور زوال سبب التراجع.
drop function if exists public._site_error_is_noise(text, text);
drop function if exists public._site_error_service_key(text, text);
drop function if exists public._site_error_fingerprint(text);

-- استعادة owner_service_status إلى نسخة 147 الأصلية (بلا المفتاحين).
CREATE OR REPLACE FUNCTION public.owner_service_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  perform public._owner_require();
  return jsonb_build_object(
    'services', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at, s.id), '[]'::jsonb)
                   from public.services s),
    'incidents', (select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc, i.id), '[]'::jsonb)
                    from public.incidents i),
    'report_summary', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (
      select r.service_id,
             s.name::text as service_name,
             r.incident_id,
             r.episode_key,
             count(*)          as report_count,
             min(r.created_at) as first_reported,
             max(r.created_at) as last_reported,
             jsonb_agg(
               jsonb_build_object(
                 'user_id',     r.user_id,
                 'name',        coalesce(pr.full_name, pr.email, 'عميل'),
                 'reported_at', r.created_at
               ) order by r.created_at
             ) as reporters
        from public.customer_service_reports r
        join public.services s  on s.id = r.service_id
        left join public.profiles pr on pr.id = r.user_id
       where r.status <> 'resolved'
       group by r.service_id, s.name, r.incident_id, r.episode_key
       order by count(*) desc, max(r.created_at) desc
    ) x));
end $function$
;

comment on function public.owner_service_status() is
  'حالة الخدمات والحوادث وملخص بلاغات العملاء للوحة المالك (147). التجميع مطابق لـ get_service_report_summary() (014) — منسوخ لا مستدعًى لأن فحصها الحرفي للدور لا يمرّر المالك.';

-- استعادة owner_set_service_status إلى نسخة 147 الأصلية (ثلاث حالات فقط).
CREATE OR REPLACE FUNCTION public.owner_set_service_status(p_service uuid, p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_row public.services%rowtype;
begin
  perform public._owner_require();
  if p_service is null then
    raise exception 'معرّف الخدمة مطلوب' using errcode = '22023';
  end if;
  if p_status not in ('operational', 'degraded', 'down') then
    raise exception 'حالة خدمة غير صالحة: %' , p_status using errcode = '22023';
  end if;

  update public.services
     set status = p_status, last_checked = now()
   where id = p_service
   returning * into v_row;
  if v_row.id is null then
    raise exception 'الخدمة غير موجودة' using errcode = 'P0002';
  end if;

  insert into public.service_status_history (service_id, status, response_time)
  values (p_service, p_status, null);

  return to_jsonb(v_row);
end $function$
;

comment on function public.owner_set_service_status(uuid, text) is
  'تغيير حالة خدمة من لوحة المالك (147): تحديث services + إدخال service_status_history، كما في updateServiceStatus() في service-status.js. الحالات: operational/degraded/down.';

-- الصلاحيات كما في 147 للدالتين.
revoke all on function public.owner_service_status() from public, anon;
grant execute on function public.owner_service_status() to authenticated;
revoke all on function public.owner_set_service_status(uuid, text) from public, anon;
grant execute on function public.owner_set_service_status(uuid, text) to authenticated;

-- التحقق بعد التراجع: الدوال الداخلية الثلاث غير موجودة، ونسختا 147
-- مستعادتان (ثلاث حالات فقط، وبلا المفتاحين الجديدين).
do $$
begin
  if to_regprocedure('public._site_error_is_noise(text,text)') is not null
     or to_regprocedure('public._site_error_service_key(text,text)') is not null
     or to_regprocedure('public._site_error_fingerprint(text)') is not null then
    raise exception '171-down: بقيت دالة داخلية من 171 بعد التراجع';
  end if;
  if position('partial_outage' in pg_get_functiondef('public.owner_set_service_status(uuid,text)'::regprocedure)) <> 0
     or position('maintenance' in pg_get_functiondef('public.owner_set_service_status(uuid,text)'::regprocedure)) <> 0 then
    raise exception '171-down: owner_set_service_status ما زالت تقبل الحالات الخمس';
  end if;
  if position('error_signal' in pg_get_functiondef('public.owner_service_status()'::regprocedure)) <> 0
     or position('recent_errors' in pg_get_functiondef('public.owner_service_status()'::regprocedure)) <> 0 then
    raise exception '171-down: owner_service_status ما زالت تحمل مفتاحي 171';
  end if;
  raise notice 'OK 171-down: نسختا 147 مستعادتان، والدوال الداخلية الثلاث مسقَطة';
end $$;
