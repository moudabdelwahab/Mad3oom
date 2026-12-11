-- تراجع 20261211150000_status_errors_monitoring: إسقاط الدوال الجديدة
-- وإعادة owner_service_status() إلى نسخة 171 حرفيًا.
begin;
drop function if exists public.admin_set_site_error_group_status(text, text, text);
drop function if exists public.admin_site_error_groups(text, text, text, text, int, int, int);
create or replace function public.owner_service_status()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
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
    ) x),
    'error_signal', (select coalesce(jsonb_agg(jsonb_build_object(
        'service_id', x.service_id,
        'service_key', x.service_key,
        'errors_1h', x.errors_1h,
        'errors_24h', x.errors_24h,
        'latest_message', x.latest_message,
        'latest_at', x.latest_at
      ) order by x.errors_24h desc, x.latest_at desc), '[]'::jsonb)
      from (
        select s.id as service_id,
               s.service_key as service_key,
               count(*) filter (where e.created_at >= now() - interval '1 hour')::int as errors_1h,
               count(*)::int as errors_24h,
               (array_agg(e.message order by e.created_at desc, e.id desc))[1] as latest_message,
               max(e.created_at) as latest_at
          from public.site_errors e
          join public.services s
            on s.service_key = public._site_error_service_key(e.file_name, e.page_url)
         where e.created_at >= now() - interval '24 hours'
           and not public._site_error_is_noise(e.message, e.file_name)
         group by s.id, s.service_key
        having count(*) > 0
      ) x),
    'recent_errors', (select coalesce(jsonb_agg(jsonb_build_object(
        'fingerprint', g.fingerprint,
        'message', g.message,
        'type', g.type,
        'service_key', g.service_key,
        'count', g.count,
        'first_seen', g.first_seen,
        'last_seen', g.last_seen,
        'page_url', g.page_url,
        'file_name', g.file_name
      ) order by g.last_seen desc), '[]'::jsonb)
      from (
        select public._site_error_fingerprint(e.message) as fingerprint,
               (array_agg(e.message order by e.created_at desc, e.id desc))[1] as message,
               (array_agg(e.type order by e.created_at desc, e.id desc))[1] as type,
               public._site_error_service_key(
                 (array_agg(e.file_name order by e.created_at desc, e.id desc))[1],
                 (array_agg(e.page_url order by e.created_at desc, e.id desc))[1]) as service_key,
               count(*)::int as count,
               min(e.created_at) as first_seen,
               max(e.created_at) as last_seen,
               (array_agg(e.page_url order by e.created_at desc, e.id desc))[1] as page_url,
               (array_agg(e.file_name order by e.created_at desc, e.id desc))[1] as file_name
          from public.site_errors e
         where e.created_at >= now() - interval '24 hours'
           and not public._site_error_is_noise(e.message, e.file_name)
         group by public._site_error_fingerprint(e.message)
         order by max(e.created_at) desc
         limit 10
      ) g));
end $$;

drop function if exists public._site_error_group_key(text, text, text, text);
drop function if exists public._site_error_component_key(text, text, text);
drop function if exists public._site_error_source_key(text, text);
revoke all on function public.owner_service_status() from public, anon;
grant execute on function public.owner_service_status() to authenticated;
commit;
