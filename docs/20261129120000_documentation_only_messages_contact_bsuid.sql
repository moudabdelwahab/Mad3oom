-- ============================================================================
-- 20261129120000_documentation_only_messages_contact_bsuid.sql
--
-- ⛔ توثيق فقط — DO NOT APPLY LIVE — لا يُطبَّق حياً أبداً ⛔
--
-- هذا الملف توثيق فقط، وليس ترحيلاً قابلاً للتطبيق: العمود
-- public.messages.contact_bsuid موجود حياً أصلاً، ولا يُسجَّل هذا الملف
-- في schema_migrations، ولا يُمرَّر عبر `supabase db push` ولا عبر أي
-- أداة ترحيل. إن طُبِّق خطأً فهو آمن نسبياً (add column if not exists +
-- تحديثات idempotent) لكنه بلا معنى — لا تطبّقه.
--
-- مصدر الحقيقة الوحيد: ترحيل ريبو الواتساب
--   supabase/migrations/20260903220000_messages_contact_bsuid.sql
-- (مودع في moudabdelwahab/whatsapp-mad3oom، ومطبَّق حياً من هناك).
-- لا يوجد أي تعريف لـ contact_bsuid في ترحيلات هذا الريبو — لهذا وُجد
-- هذا الملف: حتى لا يظن قارئ هذا الريبو أن العمود بلا مصدر، وحتى لا
-- يعيد أحد تعريفه بتعريف مختلف.
--
-- لماذا العمود موجود: أطلقت ميتا Business-Scoped User ID (BSUID) —
-- العميل الذي يفعّل username تُخفي ميتا رقمه، فيصل الويبهوك بلا `from`
-- وبلا `wa_id` حاملاً `from_user_id` و`contacts[].user_id` بصيغة
-- EG.1255031003415600. الـ BSUID ليس رقم هاتف، فلا يجوز تخزينه في
-- from_number/to_number.
--
-- من يستعمل العمود في هذا الريبو (قراءة/كتابة فقط، بلا تعريف):
--   • supabase/functions/whatsapp-graph-request/index.ts — يكتب
--     contact_bsuid عند حفظ الرسالة الصادرة لمستقبِل BSUID (ويترك
--     to_number فارغاً حينها)، ويقرأ payload.contact_bsuid.
--   • migrations/20261129050000_whatsapp_media_ingest.sql
--   • migrations/161_whatsapp_ticket_links.sql
--
-- نص ترحيل المصدر حرفياً أدناه (للتوثيق فقط — لا يُنفَّذ من هنا):
-- ============================================================================

-- ---------------------------------------------------------------------
-- هوية BSUID للطرف الآخر في المحادثة
--
-- أطلقت ميتا Business-Scoped User ID: العميل الذي يفعّل username تُخفي
-- ميتا رقمه، فيصل الويبهوك بلا `from` وبلا `wa_id` حاملاً `from_user_id`
-- و`contacts[].user_id` بصيغة EG.1255031003415600.
--
-- الـ BSUID **ليس رقم هاتف**، فلا يجوز تخزينه في from_number/to_number:
-- تلك أعمدة أرقام، وأي تطبيع (تجريد غير الأرقام) كان سيحوّله إلى رقم
-- وهمي. لذلك عمود مستقل صريح.
--
-- متوافق مع القديم بالكامل: العمود nullable وبلا default، وكل الصفوف
-- والاستعلامات القائمة تعمل دون تغيير.
-- ---------------------------------------------------------------------

alter table public.messages
  add column if not exists contact_bsuid text;

comment on column public.messages.contact_bsuid is
  'Business-Scoped User ID للطرف الآخر (EG.1255031003415600) حين تُخفي ميتا رقمه. ليس رقم هاتف ولا يُطبَّع كرقم.';

-- تجميع المحادثات والبحث بالهوية. جزئي لأن الغالبية العظمى من الصفوف
-- تبقى برقم هاتف و NULL هنا.
create index if not exists messages_user_contact_bsuid_idx
  on public.messages (user_id, contact_bsuid)
  where contact_bsuid is not null;

-- إصلاح الصفوف التي وصلت قبل هذا الدعم: الـ BSUID محفوظ أصلاً داخل
-- raw_data، فتُستعاد منه الهوية وتُصلَّح المحادثات المكسورة بأثر رجعي
-- بدل أن تبقى معلّقة على phone_number_id.
update public.messages
   set contact_bsuid = raw_data->>'from_user_id'
 where direction = 'inbound'
   and contact_bsuid is null
   and raw_data->>'from_user_id' is not null;

update public.messages
   set contact_bsuid = raw_data->>'to_user_id'
 where direction = 'outbound'
   and contact_bsuid is null
   and raw_data->>'to_user_id' is not null;
