-- ============================================================================
-- 20261129110000_whatsapp_project_members_email_text.sql — إصلاح 42804 في
--   قائمة أعضاء مشروع الواتساب.
--
-- الخطأ الحي: قسم «فريق مشروع الواتساب» (ProjectMembersSection في ريبو
--   الواتساب) يعرض «structure of query does not match function result type»
--   (42804) عند كل تحميل — حتى بصفر أعضاء — لأن
--   list_whatsapp_project_members ترفع الخطأ قبل إرجاع أي صف.
--
-- السبب الجذري (مُثبَت):
--   • الدالة — من 20261129010000 في ريبو الواتساب، مطبَّقة حياً كما هي
--     (التعريف الحي عبر pg_get_functiondef مطابق للملف حرفياً) — تعلن
--     RETURNS TABLE(..., email text, ...) لكن RETURN QUERY تختار u.email
--     من auth.users، ونوعه الحي character varying(255) (GoTrue).
--   • فحص RETURN QUERY في plpgsql يطابق أنواع الأعمدة تطابقاً تاماً:
--     varchar(255) ≠ text، فيرفع 42804 «Returned type character
--     varying(255) does not match expected type text in column 2».
--   • أُعيد إنتاج الخطأ على Postgres 16 محلي بنفس الشكل تماماً (جدول
--     auth.users وهمي بـ email varchar(255) + نفس جسم الدالة): فشل
--     بصفر صفوف وبصف واحد. والنسخة بـ u.email::text نجحت في الحالتين.
--   • my_whatsapp_project_access بريئة: استدعاؤها حياً
--     SELECT * FROM my_whatsapp_project_access() يرجع [] بلا خطأ،
--     وتعريفها الحي مطابق لملف 010000، ولا varchar في مخرجاتها.
--   • list_whatsapp_teams بريئة أيضاً: أعمدة RETURN QUERY الستة مطابقة
--     تماماً للمعلَن (uuid/text/uuid/timestamptz/bigint/jsonb) — وثُبت
--     محلياً على Postgres 16 نجاحها بصفر فرق وبفريق فيه عضو.
--
-- هل الخطأ جديد بعد 040000؟ لا — قديم منذ 010000: التعريف الحي مطابق
--   لملف 010000 ولم يمسّه أي ترحيل لاحق، و040000 لم يغيّر إلا إضافة
--   is_whatsapp_project_member_for_owner + سياستين على messages (منطقية
--   فقط، لا علاقة لها بهذا الخطأ). القائمة لم تعمل لأي مالك منذ إنشائها.
--
-- الإصلاح (سطر واحد، بلا تغيير توقيع ولا متصلين):
--   u.email → u.email::text في RETURN QUERY. CREATE OR REPLACE يحفظ
--   المنح (execute إلى authenticated كما في 010000).
--   لا يمسّ أي دالة أخرى ولا أي سياسة ولا أي جدول.
--
-- يعتمد على: public.list_whatsapp_project_members(uuid) +
--   public.is_whatsapp_project_owner(uuid) + جدول whatsapp_project_members
--   من 010000 (ريبو الواتساب، مطبَّق حياً).
-- قابل لإعادة التشغيل (CREATE OR REPLACE + فحوص شروط مسبقة).
-- التراجع: إعادة تطبيق تعريف 010000 الأصلي (u.email بلا صبّ) — يعيد الخطأ.
-- لم يُطبَّق حياً. يُطبَّق بعد 010000 ويُسجَّل في schema_migrations.
-- ============================================================================

begin;

-- ── 0) الشروط المسبقة ────────────────────────────────────────────────────
do $$
begin
  if to_regprocedure('public.list_whatsapp_project_members(uuid)') is null then
    raise exception '20261129110000 يتطلب public.list_whatsapp_project_members(uuid) من ترحيل الأعضاء 20261129010000 (ريبو الواتساب)';
  end if;
  if to_regprocedure('public.is_whatsapp_project_owner(uuid)') is null then
    raise exception '20261129110000 يتطلب public.is_whatsapp_project_owner(uuid) من ترحيل الأعضاء 20261129010000 (ريبو الواتساب)';
  end if;
  if to_regclass('public.whatsapp_project_members') is null then
    raise exception '20261129110000 يتطلب جدول public.whatsapp_project_members من ترحيل الأعضاء 20261129010000 (ريبو الواتساب)';
  end if;
end $$;

-- ── 1) الإصلاح: صبّ البريد إلى text — السطر الوحيد الذي تغيّر ────────────
create or replace function public.list_whatsapp_project_members(p_integration_id uuid)
    returns table (
        user_id     uuid,
        email       text,
        permissions text[],
        added_by    uuid,
        created_at  timestamptz
    )
    language plpgsql
    stable
    security definer
    set search_path = public
as $$
begin
    if not public.is_whatsapp_project_owner(p_integration_id) then
        raise exception 'ليس لديك صلاحية عرض أعضاء هذا المشروع';
    end if;

    return query
        select
            m.user_id,
            u.email::text,
            m.permissions,
            m.added_by,
            m.created_at
        from public.whatsapp_project_members m
        join auth.users u on u.id = m.user_id
        where m.integration_id = p_integration_id
        order by m.created_at;
end;
$$;

-- ── 2) فحص ذاتي: الدالة موجودة بالتعريف المصحَّح ────────────────────────
do $$
begin
  if to_regprocedure('public.list_whatsapp_project_members(uuid)') is null then
    raise exception '20261129110000: list_whatsapp_project_members غائبة بعد الإصلاح';
  end if;
  if pg_get_functiondef('public.list_whatsapp_project_members(uuid)'::regprocedure) not like '%u.email::text%' then
    raise exception '20261129110000: تعريف list_whatsapp_project_members بلا صبّ u.email::text بعد الإصلاح';
  end if;
  raise notice 'OK 20261129110000: list_whatsapp_project_members — u.email::text (إصلاح 42804)، بلا تغيير توقيع ولا منح ولا سياسات';
end $$;

commit;
