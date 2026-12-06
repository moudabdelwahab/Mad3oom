-- ============================================================================
-- 174_admin_platform_stats.sql — عدّادات لوحة إحصاءات الإدارة وأداء الفريق
-- عبر RPCs آمنة، بدل القراءة المباشرة المقصوصة بـ RLS.
--
-- السياق (audit #9): ‏admin/stats.html تعرض عدّادات المنصة كلها، لكن ثلاثة
-- مصادر لا تراها رتبة admin العادية كاملةً عبر RLS (تحقق حي 2026-12-06
-- من pg_policies):
--   • trusted_devices: ‏«Users can view own trusted devices» وحدها —
--     الأدمن يرى أجهزته هو فقط، فالعدّاد ناقص.
--   • chat_sessions: ‏own OR has_elevated_authority()‎ — والأخيرة تتطلب
--     صف platform_authority بمستوى elevated_admin (040)، فالأدمن العادي
--     يرى جلساته هو فقط.
--   • chat_messages: ‏has_elevated_authority() OR own OR own-session‎ —
--     نفس القيد، فعدّادا الرسائل وردود البوت ناقصان.
-- أمّا profiles فالأدمن يراها كاملةً أصلًا عبر «Support can view all
-- profiles» (is_support_user() ‎تشمل role='admin'‎، 040)، وtickets و
-- ticket_replies وbot_api_keys وuser_wallets وuser_reports وactivity_logs
-- كلها تسمح لـ admin عبر is_admin()‎ أو is_platform_staff()‎ — فتبقى
-- قراءتها المباشرة كما هي، بلا RPC.
-- وteam-performance.html تشارك العدّ نفسه: ردود الدعم في المحادثات
-- (chat_messages حيث is_admin_reply) تُحسب لكل موظف، فكانت ناقصة
-- للأدمن العادي بالسبب نفسه.
--
-- ما يفعله هذا الترحيل (بلا تغيير سياسة ولا جدول ولا قيد):
--
--   ① `admin_platform_stats()` — ‏SECURITY DEFINER، بوابة is_admin()‎
--      (018: raise 42501 لغير الإدارة) — تعيد jsonb بالمفاتيح الأربعة
--      التي تبني عليها الواجهة، لا تُعاد تسميتها:
--        trusted_devices, chat_sessions, chat_messages, bot_replies
--      (bot_replies = chat_messages حيث is_bot_reply، كما في stats.js).
--   ② `admin_team_chat_replies(p_since)` — ‏SECURITY DEFINER، نفس
--      البوابة — تعيد صفوف (sender_id, created_at) لردود الدعم
--      (is_admin_reply) منذ p_since، مرتبة تنازليًا — نفس الشكل الذي
--      كان يقرؤه team-performance.js مباشرةً، فيبقى الموديل
--      buildTeamPerformance بلا تغيير (يصفّي هو بالفترة).
--
-- الصلاحيات (نمط 147/171): revoke من public/anon، ومنح authenticated —
-- والبوابة داخل الدالة هي التي ترفض غير الإدارة، فلا يرى anon شيئًا
-- أصلًا (is_admin()‎ بلا جلسة = false).
-- ============================================================================

begin;

-- ── ① عدّادات المنصة ─────────────────────────────────────────────────────
create or replace function public.admin_platform_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not public.is_admin() then
    raise exception 'هذه الإحصاءات متاحة للإدارة فقط' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'trusted_devices', (select count(*)::int from public.trusted_devices),
    'chat_sessions', (select count(*)::int from public.chat_sessions),
    'chat_messages', (select count(*)::int from public.chat_messages),
    'bot_replies', (select count(*)::int from public.chat_messages where is_bot_reply = true)
  );
end $$;

comment on function public.admin_platform_stats() is
  'عدّادات المنصة الحقيقية للوحة إحصاءات الإدارة (174): الأجهزة الموثوقة والجلسات والرسائل وردود البوت — عبر SECURITY DEFINER لأن RLS تقصّها على الأدمن العادي (own/elevated فقط). بوابة is_admin()، وإلا 42501.';

-- ── ② ردود الدعم في المحادثات لأداء الفريق ──────────────────────────────
create or replace function public.admin_team_chat_replies(p_since timestamptz)
returns table(sender_id uuid, created_at timestamptz)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not public.is_admin() then
    raise exception 'هذه الإحصاءات متاحة للإدارة فقط' using errcode = '42501';
  end if;
  return query
    select m.sender_id, m.created_at
      from public.chat_messages m
     where m.is_admin_reply = true
       and (p_since is null or m.created_at >= p_since)
     order by m.created_at desc;
end $$;

comment on function public.admin_team_chat_replies(timestamptz) is
  'ردود الدعم في المحادثات (sender_id, created_at) منذ p_since، للوحة أداء الفريق (174): نفس شكل القراءة المباشرة السابقة، عبر SECURITY DEFINER لأن RLS تقصّ chat_messages على الأدمن العادي. بوابة is_admin()، وإلا 42501.';


-- ── الصلاحيات ────────────────────────────────────────────────────────────
-- الدالتان المعرَّضتان كما في 147/171 (revoke من public/anon، ومنح
-- authenticated)؛ والبوابة داخل كل دالة هي التي ترفض غير الإدارة.
do $$
declare f text;
begin
  foreach f in array array['public.admin_platform_stats()',
                           'public.admin_team_chat_replies(timestamptz)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ── التحقق ──────────────────────────────────────────────────────────────
do $$
declare v_missing text[];
begin
  select array_agg(x) into v_missing from (values
    ('public.admin_platform_stats()'),
    ('public.admin_team_chat_replies(timestamptz)')
  ) as t(x)
  where to_regprocedure(t.x) is null;
  if v_missing is not null then
    raise exception '174: دوال مفقودة بعد التطبيق: %', v_missing;
  end if;
  if not has_function_privilege('authenticated', 'public.admin_platform_stats()', 'EXECUTE')
     or has_function_privilege('anon', 'public.admin_platform_stats()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.admin_team_chat_replies(timestamptz)', 'EXECUTE')
     or has_function_privilege('anon', 'public.admin_team_chat_replies(timestamptz)', 'EXECUTE') then
    raise exception '174: صلاحيات الدوال تغيّرت';
  end if;
  -- البوابة فعلًا في جسم كل دالة (وإلا فالدالة مفتوحة لغير الإدارة):
  if position('is_admin()' in pg_get_functiondef('public.admin_platform_stats()'::regprocedure)) = 0
     or position('is_admin()' in pg_get_functiondef('public.admin_team_chat_replies(timestamptz)'::regprocedure)) = 0 then
    raise exception '174: دالة بلا بوابة is_admin()';
  end if;
  raise notice 'OK 174: admin_platform_stats + admin_team_chat_replies جاهزتان — بلا تغيير سياسات';
end $$;

commit;
