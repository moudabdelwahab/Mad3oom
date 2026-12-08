-- ══════════════════════════════════════════════════════════════════════
-- 20261208093000_whatsapp_otp_replay_token.sql — إعادة نفس توكن الدخول
-- عند ضياع رد التحقق (حادثة 2026-12-08)
-- ══════════════════════════════════════════════════════════════════════
-- السياق: كود OTP تحقّق من أول مرة، لكن رد التحقق لم يصل المتصفح
-- فعرضت الصفحة رسالة خطأ كاذبة — والكود مستهلَك فلا تعيد المحاولة
-- بنفس الكود شيئًا (whatsapp_otp_verify_code يرد 'no_code' لأنه لا
-- يجد صفًا pending). الحل: حافة whatsapp-otp-verify تخزّن التوكن
-- المولَّد على صف الكود نفسه، وعند 'no_code' تعيد التوكن المخزّن
-- نفسه — بلا generateLink جديد — إن كان الكود نفسه هو الذي وُثِّق
-- قبل أقل من 120 ثانية.
--
-- تصميم التخزين: عمود magiclink_token_hash على whatsapp_otp_codes
-- نفسه (لا جدول مستقل)، لأن التوكن 1:1 مع صف الكود، ودورة حياته
-- هي دورة حياة الصف بالضبط (قصير العمر، 120 ثانية)، ويخضع لنفس
-- قواعد الحماية بلا سطح جديد: RLS مفعّلة بلا منح لأي دور، ولا يقرأه
-- أو يكتبه إلا دوال SECURITY DEFINER وحافة service_role. جدول
-- مستقل كان سيضيف JOIN + RLS خاصة + تنظيفًا بلا أي فائدة.
--
-- نافذة الإعادة: 120 ثانية من verified_at (الثابت
-- OTP_REPLAY_WINDOW_SECONDS في core/policy.ts). بعدها يعود السلوك
-- الحالي: invalid_code عام. كود خاطئ ضد صف مستهلَك لا يجد صفًا
-- مطابقًا للهاش فيبقى invalid_code عامًا بلا زيادة عدّاد؛ لا تُحسب
-- محاولة جديدة، ولا يُمسّ whatsapp_otp_request_cycles، ولا تُمَدَّد
-- expires_at. لا أسرار في اللوجات — التوكن لا يُسجَّل أبدًا.
--
-- ملاحظات تقنية:
--   * تغيير نوع إرجاع whatsapp_otp_verify_code (عمود code_id جديد)
--     لا يقبله CREATE OR REPLACE — لذلك DROP ثم CREATE، مع إعادة
--     المنح والتعليق كما كانا. الدالة لا يستدعيها إلا حافة
--     whatsapp-otp-verify (واختبار tests/sql/whatsapp-otp.test.sql
--     الذي يختار أعمدة بالاسم، فالعمود الإضافي متوافق معه).
--   * code_id هو ما يمكّن الحافة من تخزين التوكن على الصف المستهلَك
--     نفسه بالضبط (لا مطابقة بالهاش قد تصيب صفًا أقدم بنفس الكود).
--   * صفوف وُثِّقت قبل هذا الترحيل تحمل magiclink_token_hash فارغًا
--     فلا تُعاد — تفشل بأمان نحو invalid_code العام.
--   * رقم الترحيل: timestamp (20261208093000) — لا تسلسلي 17x_/18x_
--     (مجمّدة في هذا الفرع، انظر الترحيل 20261205000400).
--   * لم يُطبَّق حيًا — ملفات فقط، بانتظار موافقة محمود المنفصلة.
-- ══════════════════════════════════════════════════════════════════════
begin;

-- ── عمود التوكن على صف الكود ──────────────────────────────────────────
alter table public.whatsapp_otp_codes
  add column if not exists magiclink_token_hash text;

comment on column public.whatsapp_otp_codes.magiclink_token_hash is
  'هاش التوكن السحري (hashed_token من generateLink) للكود الموثَّق — لإعادة نفس التوكن عند ضياع رد التحقق خلال 120 ثانية فقط. سرّ قصير العمر: لا يُسجَّل في اللوجات أبدًا، ولا يقرأه/يكتبه إلا دوال SECURITY DEFINER وحافة service_role (RLS بلا منح). صفوف ما قبل هذا الترحيل تحمل NULL فلا تُعاد.';

-- فهرس جزئي لبحث الإعادة: أحدث صف موثَّق لنفس (مستخدم، هاتف، هاش كود).
create index if not exists whatsapp_otp_codes_replay_idx
  on public.whatsapp_otp_codes (user_id, phone_e164, code_hash)
  where status = 'verified';

-- ── التحقق من الكود (ذرّي) — إعادة تعريف بعمود code_id ───────────────
-- DROP لازم لأن نوع الإرجاع تغيّر (عمود رابع)؛ CREATE OR REPLACE
-- ترفض تغيير نوع إرجاع دالة قائمة. المنطق مطابق للأصل حرفيًا عدا
-- إرجاع معرّف الصف المستهلَك عند النجاح (NULL في كل مسار فشل).
drop function if exists public.whatsapp_otp_verify_code(uuid, text, text);

create function public.whatsapp_otp_verify_code(
  p_user_id uuid,
  p_phone_e164 text,
  p_code_hash text
)
returns table (
  verified           boolean,
  reason             text,
  attempts_remaining int,
  code_id            uuid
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
    return query select false, 'no_code'::text, 0, null::uuid;
    return;
  end if;

  if v_code.expires_at <= v_now then
    update public.whatsapp_otp_codes set status = 'expired' where id = v_code.id;
    return query select false, 'expired'::text, 0, null::uuid;
    return;
  end if;

  if v_code.attempts >= v_code.max_attempts then
    update public.whatsapp_otp_codes set status = 'invalidated' where id = v_code.id;
    return query select false, 'too_many_attempts'::text, 0, null::uuid;
    return;
  end if;

  if v_code.code_hash <> p_code_hash then
    update public.whatsapp_otp_codes
    set attempts = attempts + 1,
        status = case when attempts + 1 >= max_attempts then 'invalidated' else status end
    where id = v_code.id;
    return query select false,
      case when v_code.attempts + 1 >= v_code.max_attempts then 'too_many_attempts'::text else 'invalid'::text end,
      greatest(v_code.max_attempts - (v_code.attempts + 1), 0),
      null::uuid;
    return;
  end if;

  -- نجاح: استخدام واحد — يُستهلَك فورًا ولا يُعاد استخدامه.
  update public.whatsapp_otp_codes
  set status = 'verified', verified_at = v_now, consumed_at = v_now
  where id = v_code.id;

  return query select true, 'ok'::text, 0, v_code.id;
end;
$function$;

revoke all on function public.whatsapp_otp_verify_code(uuid, text, text) from public, anon;
grant execute on function public.whatsapp_otp_verify_code(uuid, text, text) to authenticated, service_role;

comment on function public.whatsapp_otp_verify_code(uuid, text, text) is
  'التحقق من كود واتساب بمقارنة الهاش. 5 محاولات خاطئة تُبطِل الكود. النجاح لا يرفع قفل الطلبات. يُرجِع code_id (معرّف الصف المستهلَك) عند النجاح فقط، لتخزين توكن الدخول عليه لإعادة الرد عند ضياعه.';

-- ── إعادة التوكن المخزّن لصف موثَّق (قراءة فقط) ───────────────────────
-- تُستدعى من حافة whatsapp-otp-verify فقط، وعند 'no_code' فقط.
-- تُرجِع التوكن المخزّن إن وُجد صف 'verified' لنفس (مستخدم، هاتف،
-- هاش كود) وُثِّق خلال النافذة — وإلا صفر صفوف فترد الحافة
-- invalid_code العام. لا UPDATE إطلاقًا: لا عدّاد، لا دورة طلبات،
-- لا تمديد صلاحية. كود خاطئ لا يطابق أي هاش فيبقى عامًا بلا أثر.
create or replace function public.whatsapp_otp_replay_verified_token(
  p_user_id uuid,
  p_phone_e164 text,
  p_code_hash text,
  p_replay_window_seconds int default 120
)
returns table (
  token_hash text
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_window int := greatest(coalesce(p_replay_window_seconds, 120), 0);
begin
  return query
  select w.magiclink_token_hash
  from public.whatsapp_otp_codes w
  where w.user_id = p_user_id
    and w.phone_e164 = p_phone_e164
    and w.code_hash = p_code_hash
    and w.status = 'verified'
    and w.magiclink_token_hash is not null
    and w.verified_at > now() - (v_window * interval '1 second')
  order by w.verified_at desc
  limit 1;
end;
$function$;

revoke all on function public.whatsapp_otp_replay_verified_token(uuid, text, text, int) from public, anon;
grant execute on function public.whatsapp_otp_replay_verified_token(uuid, text, text, int) to authenticated, service_role;

comment on function public.whatsapp_otp_replay_verified_token(uuid, text, text, int) is
  'إعادة التوكن المخزّن لكود وُثِّق خلال نافذة الإعادة (افتراضيًا 120 ثانية) عند ضياع رد التحقق. قراءة فقط — بلا أي تعديل.';

commit;
