-- ══════════════════════════════════════════════════════════════════════
-- 20261205000400_whatsapp_otp_login.sql — تسجيل الدخول عبر واتساب (OTP)
-- ══════════════════════════════════════════════════════════════════════
-- النطاق: دخول مستخدمي مدعوم برمز 6 أرقام يُرسَل على واتساب، بدل كلمة
-- المرور. دخول كلمة المرور وGoogle/GitHub/Pi يبقى كما هو.
--
-- سياسة محمود (2026-12-05) — منفَّذة حرفيًا هنا وفي دوال الحافة:
--   * 3 طلبات كود كحد أقصى لكل دورة لكل هاتف/مستخدم.
--   * الطلب 2 بعد دقيقتين من الطلب 1؛ الطلب 3 بعد 5 دقائق من الطلب 2.
--   * بعد الطلب 3: لا طلب كود جديد لمدة 7 أيام (قفل).
--   * رفع القفل بيد الدعم فقط (إجراء إداري صريح + سجل تدقيق)؛ لا رفع
--     تلقائي قبل 7 أيام، ولا رفع تلقائي عند نجاح الدخول.
--   * الجلسة المحفوظة (تذكّرني) لا يُطلب معها كود إطلاقًا — الكود لدخول
--     جديد بلا جلسة صالحة فقط (يُنفَّذ في login.html عبر
--     checkExistingSession() القائم).
--
-- أمان:
--   * الكود يُخزَّن هاش SHA-256 فقط — لا نص صريح في قاعدة البيانات
--     ولا في اللوجات إطلاقًا.
--   * كل الحدود (الطلبات/الانتظار/القفل/محاولات الإدخال) تُفرَض
--     server-side داخل دوال SECURITY DEFINER ذرية (قفل صف FOR UPDATE)،
--     لا في المتصفح.
--   * لا كشف عن وجود الحساب: الهاتف غير المرتبط بحساب يأخذ الرد العام
--     نفسه (تُنفَّذ في دالة الحافة، لا هنا).
--   * رقم المرسَل: 01274000741 / pnid 1517210478138493 — مسجَّل حاليًا
--     PENDING لدى Meta (133012). دالة الحافة تتحقق من التسجيل قبل حجز
--     أي طلب، فلا يُستهلَك طلب من الـ 3 بسبب عطل المرسَل.
--
-- افتراضات مسجَّلة (راجع OTP-WHATSAPP-LOGIN-REPORT.md):
--   * الكود صالح 10 دقائق، 6 أرقام، استخدام واحد.
--   * 5 محاولات إدخال خاطئة للكود الواحد ثم يُبطَل (لا تُحسَب من
--     ميزانية طلبات الكود الـ 3).
--   * رقم الترحيل: timestamp (20261205000400) — لا تسلسلي 170/171:
--     ملف 170_*.sql موجود في فرع غير مندمج لبناء آخر، واختبار
--     agent-hub-hybrid-phase1 يمنع أي ملف 17x_/18x_ في هذا الفرع
--     (تجميد نطاق Phase 1). التسجيل الحي يستخدم نسخ timestamp أصلًا.
--   * التسجيل الحي يستخدم نسخًا timestamp؛ يُسجَّل هذا الترحيل بوقته
--     عند التطبيق الحي.
-- ══════════════════════════════════════════════════════════════════════
begin;

-- ── جدول الأكواد: كود واحد = صف واحد ──────────────────────────────────
create table if not exists public.whatsapp_otp_codes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  phone_e164   text not null,
  code_hash    text not null,
  status       text not null default 'pending'
               check (status in ('pending', 'verified', 'expired', 'invalidated')),
  attempts     int not null default 0,
  max_attempts int not null default 5,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now(),
  verified_at  timestamptz,
  consumed_at  timestamptz
);

create index if not exists whatsapp_otp_codes_user_phone_idx
  on public.whatsapp_otp_codes (user_id, phone_e164, created_at desc);
create index if not exists whatsapp_otp_codes_pending_idx
  on public.whatsapp_otp_codes (user_id, phone_e164)
  where status = 'pending';

comment on table public.whatsapp_otp_codes is
  'أكواد دخول واتساب: الهاش فقط (SHA-256)، لا نص صريح إطلاقًا. كود واحد لكل صف، استخدام واحد.';

-- ── جدول دورات الطلبات: عدّاد الـ 3 طلبات + القفل 7 أيام ─────────────
create table if not exists public.whatsapp_otp_request_cycles (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null,
  phone_e164       text not null,
  cycle_started_at timestamptz not null default now(),
  last_request_at  timestamptz,
  request_count    int not null default 0,
  locked_until     timestamptz,
  locked_at        timestamptz,
  unlocked_by      uuid,
  unlocked_at      timestamptz,
  updated_at       timestamptz not null default now(),
  unique (user_id, phone_e164)
);

create index if not exists whatsapp_otp_cycles_locked_idx
  on public.whatsapp_otp_request_cycles (locked_until)
  where locked_until is not null;

comment on table public.whatsapp_otp_request_cycles is
  'دورة طلبات كود واتساب: 3 طلبات كحد أقصى، انتظار دقيقتين ثم 5 دقائق، ثم قفل 7 أيام يُرفَع بيد الدعم فقط.';

-- ── RLS: لا وصول مباشر إطلاقًا — الدوال SECURITY DEFINER وحدها ───────
alter table public.whatsapp_otp_codes enable row level security;
alter table public.whatsapp_otp_request_cycles enable row level security;
revoke all on table public.whatsapp_otp_codes from public, anon, authenticated;
revoke all on table public.whatsapp_otp_request_cycles from public, anon, authenticated;

-- ── حجز خانة طلب كود (ذرّي) ───────────────────────────────────────────
-- يُستدعى من دالة الحافة whatsapp-otp-request بدور service_role، بعد
-- التحقق من Turnstile ومن تسجيل المرسَل — أي قبل توليد الكود وقبل الإرسال.
-- يُرجِع allowed=false مع reason عند الانتظار أو القفل، ولا يستهلك خانة.
create or replace function public.whatsapp_otp_request_slot(
  p_user_id uuid,
  p_phone_e164 text
)
returns table (
  allowed         boolean,
  reason          text,
  request_number  int,
  next_allowed_at timestamptz,
  locked_until    timestamptz
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_row public.whatsapp_otp_request_cycles%rowtype;
  v_now timestamptz := now();
  v_cooldown interval;
begin
  -- صف واحد لكل (مستخدم، هاتف)؛ قفل الصف يمنع حجزين متزامنين.
  insert into public.whatsapp_otp_request_cycles (user_id, phone_e164)
  values (p_user_id, p_phone_e164)
  on conflict (user_id, phone_e164) do nothing;

  select * into v_row
  from public.whatsapp_otp_request_cycles
  where user_id = p_user_id and phone_e164 = p_phone_e164
  for update;

  -- قفل 7 أيام سارٍ: لا خانة، لا انتظار محسوب — الرسالة عند الدعم.
  if v_row.locked_until is not null and v_row.locked_until > v_now then
    return query select false, 'locked'::text, v_row.request_count,
      null::timestamptz, v_row.locked_until;
    return;
  end if;

  -- انتهى القفل (مرور 7 أيام): دورة جديدة من الصفر.
  if v_row.locked_until is not null and v_row.locked_until <= v_now then
    update public.whatsapp_otp_request_cycles
    set request_count = 0, locked_until = null, locked_at = null,
        cycle_started_at = v_now, last_request_at = null,
        unlocked_by = null, unlocked_at = null, updated_at = v_now
    where id = v_row.id;
    v_row.request_count := 0;
    v_row.locked_until := null;
    v_row.last_request_at := null;
  end if;

  -- دفاعيًا: عدّاد 3 بلا قفل مسجَّل (لا يجب أن يحدث) يُقفَل فورًا.
  if v_row.request_count >= 3 then
    update public.whatsapp_otp_request_cycles
    set locked_until = v_now + interval '7 days', locked_at = v_now, updated_at = v_now
    where id = v_row.id;
    return query select false, 'locked'::text, v_row.request_count,
      null::timestamptz, v_now + interval '7 days';
    return;
  end if;

  -- الانتظار بين الطلبات: 2 دقيقة بعد الأول، 5 دقائق بعد الثاني.
  if v_row.request_count = 1 then
    v_cooldown := interval '2 minutes';
  elsif v_row.request_count = 2 then
    v_cooldown := interval '5 minutes';
  else
    v_cooldown := interval '0 minutes';
  end if;

  if v_row.request_count > 0 and v_row.request_count < 3
     and v_row.last_request_at is not null
     and v_now < v_row.last_request_at + v_cooldown then
    return query select false, 'cooldown'::text, v_row.request_count,
      v_row.last_request_at + v_cooldown, null::timestamptz;
    return;
  end if;

  -- حجز الخانة: زيادة العدّاد فورًا (ذرّي) حتى لا يحجز طلبان الخانة نفسها.
  update public.whatsapp_otp_request_cycles
  set request_count = request_count + 1,
      last_request_at = v_now,
      cycle_started_at = case when request_count = 0 then v_now else cycle_started_at end,
      locked_until = case when request_count + 1 >= 3 then v_now + interval '7 days' else whatsapp_otp_request_cycles.locked_until end,
      locked_at = case when request_count + 1 >= 3 then v_now else locked_at end,
      updated_at = v_now
  where id = v_row.id
  returning whatsapp_otp_request_cycles.request_count, whatsapp_otp_request_cycles.locked_until
  into v_row.request_count, v_row.locked_until;

  return query select true, 'ok'::text, v_row.request_count,
    case when v_row.request_count = 1 then v_now + interval '2 minutes'
         when v_row.request_count = 2 then v_now + interval '5 minutes'
         else null end,
    v_row.locked_until;
end;
$function$;

revoke all on function public.whatsapp_otp_request_slot(uuid, text) from public, anon;
grant execute on function public.whatsapp_otp_request_slot(uuid, text) to authenticated, service_role;

comment on function public.whatsapp_otp_request_slot(uuid, text) is
  'حجز خانة طلب كود واتساب: 3 طلبات، انتظار 2 ثم 5 دقائق، قفل 7 أيام بعد الثالث. ذرّي بقفل الصف.';

-- ── التحقق من الكود (ذرّي) ─────────────────────────────────────────────
-- يُستدعى من دالة الحافة whatsapp-otp-verify بدور service_role.
-- يقارن الهاش فقط؛ لا يعيد الكود ولا يكشفه. نجاح التحقق لا يمسّ دورة
-- الطلبات إطلاقًا (لا رفع للقفل عند نجاح الدخول — أمر محمود).
create or replace function public.whatsapp_otp_verify_code(
  p_user_id uuid,
  p_phone_e164 text,
  p_code_hash text
)
returns table (
  verified           boolean,
  reason             text,
  attempts_remaining int
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_code public.whatsapp_otp_codes%rowtype;
  v_now timestamptz := now();
begin
  select * into v_code
  from public.whatsapp_otp_codes
  where user_id = p_user_id
    and phone_e164 = p_phone_e164
    and status = 'pending'
  order by created_at desc
  limit 1
  for update;

  if not found then
    return query select false, 'no_code'::text, 0;
    return;
  end if;

  if v_code.expires_at <= v_now then
    update public.whatsapp_otp_codes set status = 'expired' where id = v_code.id;
    return query select false, 'expired'::text, 0;
    return;
  end if;

  if v_code.attempts >= v_code.max_attempts then
    update public.whatsapp_otp_codes set status = 'invalidated' where id = v_code.id;
    return query select false, 'too_many_attempts'::text, 0;
    return;
  end if;

  if v_code.code_hash <> p_code_hash then
    update public.whatsapp_otp_codes
    set attempts = attempts + 1,
        status = case when attempts + 1 >= max_attempts then 'invalidated' else status end
    where id = v_code.id;
    return query select false,
      case when v_code.attempts + 1 >= v_code.max_attempts then 'too_many_attempts'::text else 'invalid'::text end,
      greatest(v_code.max_attempts - (v_code.attempts + 1), 0);
    return;
  end if;

  -- نجاح: استخدام واحد — يُستهلَك فورًا ولا يُعاد استخدامه.
  update public.whatsapp_otp_codes
  set status = 'verified', verified_at = v_now, consumed_at = v_now
  where id = v_code.id;

  return query select true, 'ok'::text, 0;
end;
$function$;

revoke all on function public.whatsapp_otp_verify_code(uuid, text, text) from public, anon;
grant execute on function public.whatsapp_otp_verify_code(uuid, text, text) to authenticated, service_role;

comment on function public.whatsapp_otp_verify_code(uuid, text, text) is
  'التحقق من كود واتساب بمقارنة الهاش. 5 محاولات خاطئة تُبطِل الكود. النجاح لا يرفع قفل الطلبات.';

-- ── رفع القفل بيد الدعم (إجراء إداري صريح + تدقيق) ────────────────────
-- يُستدعى من دالة الحافة whatsapp-otp-unlock بجلسة موظَّف موثَّقة
-- (لا service_role: يجب أن يكون auth.uid() هو الموظَّف نفسه).
-- الشرط: is_platform_staff() — أدوار admin/support أو سلطة المالك.
-- يسجَّل الرفع في privileged_audit (الجدول القائم، بلا جدول جديد).
create or replace function public.whatsapp_otp_support_unlock(
  p_user_id uuid,
  p_phone_e164 text
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_row public.whatsapp_otp_request_cycles%rowtype;
  v_actor uuid := auth.uid();
begin
  if v_actor is null then
    raise exception 'يلزم تسجيل دخول موظَّف' using errcode = '42501';
  end if;
  if not public.is_platform_staff() then
    raise exception 'صلاحية غير كافية لرفع قفل OTP' using errcode = '42501';
  end if;

  select * into v_row
  from public.whatsapp_otp_request_cycles
  where user_id = p_user_id and phone_e164 = p_phone_e164
  for update;

  if not found then
    return false;
  end if;

  update public.whatsapp_otp_request_cycles
  set request_count = 0, locked_until = null, locked_at = null,
      cycle_started_at = now(), last_request_at = null,
      unlocked_by = v_actor, unlocked_at = now(), updated_at = now()
  where id = v_row.id;

  insert into public.privileged_audit
    (actor_id, actor_tier, action, target_user_id, old_value, new_value,
     context, step_up, source)
  values (
    v_actor, 'support', 'whatsapp_otp_lockout_lifted', p_user_id,
    jsonb_build_object('locked_until', v_row.locked_until, 'request_count', v_row.request_count),
    jsonb_build_object('unlocked', true),
    'WhatsApp OTP 7-day lockout lifted by Support for phone ' || p_phone_e164,
    false, 'session'
  );

  return true;
end;
$function$;

revoke all on function public.whatsapp_otp_support_unlock(uuid, text) from public, anon, service_role;
grant execute on function public.whatsapp_otp_support_unlock(uuid, text) to authenticated;

comment on function public.whatsapp_otp_support_unlock(uuid, text) is
  'رفع قفل طلبات كود واتساب بيد الدعم فقط، مع تدقيق في privileged_audit. لا رفع تلقائي.';

commit;
