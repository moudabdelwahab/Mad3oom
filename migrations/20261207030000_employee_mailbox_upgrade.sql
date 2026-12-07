-- ============================================================================
-- 20261207030000_employee_mailbox_upgrade.sql — ترقية صناديق بريد الموظفين:
-- سبام/مهم/غير هام + تصنيفات وقواعد مرسلين لكل صندوق + بحث وفلاتر +
-- أرشيف + محادثات + رد جديد + مسودات + قوالب رد + نسخ/مخفية وإكمال
-- مستلمين + تأخير إرسال (تراجع 10 ثوانٍ) + غفوة + يحتاج رد + توقيع +
-- إرسال مجدول + تنبيه بريد جديد + تحويل لتذكرة + تحويل لزميل + سلة +
-- ملاحظة داخلية + تذكير متابعة + سجل المرسل + إحصاءات + معاينة مرفقات +
-- رد خارج المكتب + تثبيت + قائمة حظر + TOTP وجلسات + عرض مقسوم +
-- متغيرات قوالب + سحب لتصنيف + قواعد متقدمة + إبلاغ تصيّد + اختصارات
-- ووضع داكن + عمليات بحث محفوظة + طباعة/PDF + إعادة إرسال + تفضيلات
-- تنبيه وعدم إزعاج + إيصالات قراءة + تبديل لغة + مرسلون مميزون + رد
-- سريع من القائمة + تأكيد قبل الإرسال + تصدير الصندوق + حجم الخط.
--
-- خمسة عشر جدولًا جديدًا في public، كلها RLS مفعّلة بلا سياسات (خدمة/دوال
-- SECURITY DEFINER فقط — لا وصول PostgREST مباشر)، و52 دالة RPC مغلقة
-- على service_role (النداء من mailbox-api وحدها، ومن mailbox-login
-- لخطوتي TOTP)، وست دوال داخلية بلا منح، ومشغّل AFTER INSERT على
-- mailbox_emails يطبّق عند الوصول — بالترتيب: الحظر أولًا (سبام)، ثم
-- المميزون (نجمة)، ثم القواعد (البسيطة والمتقدمة — الأقدم يفوز)، ثم علم
-- الرد خارج المكتب — حتى والموظف غير متصل — لأن التطبيق في القاعدة لا
-- في الواجهة ولا في mailbox-api.
--
-- التصنيفات والقواعد والتسميات والمسودات والقوالب والإعدادات لكل صندوق
-- بريد على حدة (mailbox_id): تصنيف/قاعدة صندوق لا يؤثر في أي صندوق آخر
-- ولا في صندوق الأدمن. التسميات في جدول مستقل؛ لا عمود تسمية في
-- mailbox_emails إطلاقًا. المحادثات محسوبة من الموضوع المطبَّع + الطرف
-- الآخر (بلا عمود thread_id)؛ والأرشيف والسلة والغفوة أعلام في
-- التسميات لا حذف — حذف الصف من mailbox_emails ممنوع أبدًا (الصف
-- مشترك مع صندوق الأدمن).
--
-- ملاحظات الصياغة (نمط 20261206150000):
--   • pgcrypto غير مستعمل هنا؛ لا حاجة إلى extensions.*.
--   • المنح مشروط بوجود الدور (نمط 170): service_role موجود حيًا، وغيابه
--     على قاعدة خدش كان سيُفشل الترحيل — السلوك الحي مطابق للمنح المباشر.
--   • كل الدوال SET search_path = public؛ وكل RPC يتحقق من الجلسة من
--     p_token_hash داخل الدالة نفسها، ويقيّد كل شيء ببريد ذلك الصندوق.
--   • مشغّل الوصول لا يكسر استقبال البريد أبدًا: أي استثناء داخله
--     يُبتلَع ويعيد NEW (البريد يُحفَظ، والقاعدة تُفوَّت بصمت).
-- ============================================================================

-- ── الجداول ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.employee_mailbox_categories (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    name text NOT NULL,
    color text NOT NULL DEFAULT '#3b82f6',
    created_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_categories_name_unique UNIQUE (mailbox_id, name),
    CONSTRAINT employee_mailbox_categories_name_len CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
    CONSTRAINT employee_mailbox_categories_color_hex CHECK (color ~ '^#[0-9a-fA-F]{6}$')
);
CREATE INDEX IF NOT EXISTS employee_mailbox_categories_mailbox_idx
    ON public.employee_mailbox_categories (mailbox_id, created_at);

CREATE TABLE IF NOT EXISTS public.employee_mailbox_rules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    match_type text NOT NULL CHECK (match_type IN ('sender', 'domain')),
    match_value text,
    category_id uuid REFERENCES public.employee_mailbox_categories(id) ON DELETE CASCADE,
    -- القواعد المتقدمة: conditions مصفوفة {field, op, value} (AND بينها)،
    -- وactions كائن {category_id?, mark_important?, mark_spam?, mark_low_priority?}.
    -- قاعدة بسيطة = conditions فارغة + match_type/match_value + category_id.
    -- match_value NULL للقواعد المتقدمة (فلا تتصادم في القيد الفريد).
    conditions jsonb NOT NULL DEFAULT '[]'::jsonb,
    actions jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_rules_unique UNIQUE (mailbox_id, match_type, match_value)
);
CREATE INDEX IF NOT EXISTS employee_mailbox_rules_mailbox_idx
    ON public.employee_mailbox_rules (mailbox_id, created_at);

CREATE TABLE IF NOT EXISTS public.employee_mailbox_labels (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    message_id uuid NOT NULL REFERENCES public.mailbox_emails(id) ON DELETE CASCADE,
    is_spam boolean NOT NULL DEFAULT false,
    is_starred boolean NOT NULL DEFAULT false,
    is_low_priority boolean NOT NULL DEFAULT false,
    is_archived boolean NOT NULL DEFAULT false,
    category_id uuid REFERENCES public.employee_mailbox_categories(id) ON DELETE SET NULL,
    -- الغفوة: NULL = بلا غفوة؛ حتى يحين الوقت تُستثنَى الرسالة من الوارد.
    snoozed_until timestamptz,
    needs_reply boolean NOT NULL DEFAULT false,
    -- السلة: علم + وقت، لا حذف أبدًا لصف mailbox_emails (مشترك مع الأدمن).
    -- الحذف النهائي بعد 30 يومًا يحذف صف التسميات وحده (purge_trash).
    is_trashed boolean NOT NULL DEFAULT false,
    trashed_at timestamptz,
    internal_note text,
    -- ربط التذكرة المحوَّلة (employee_mailbox_convert_to_ticket) — NULL
    -- حتى التحويل؛ والتكرار يعيد التذكرة نفسها (بلا تذكرة ثانية).
    ticket_id uuid,
    is_pinned boolean NOT NULL DEFAULT false,
    is_phishing_reported boolean NOT NULL DEFAULT false,
    -- رد خارج المكتب: يعلّمه مشغّل الوصول؛ والمرسِل (cron) يرد ويمسحه.
    ooo_pending boolean NOT NULL DEFAULT false,
    updated_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_labels_unique UNIQUE (mailbox_id, message_id)
);
CREATE INDEX IF NOT EXISTS employee_mailbox_labels_message_idx
    ON public.employee_mailbox_labels (message_id);
CREATE INDEX IF NOT EXISTS employee_mailbox_labels_mailbox_spam_idx
    ON public.employee_mailbox_labels (mailbox_id, is_spam);
CREATE INDEX IF NOT EXISTS employee_mailbox_labels_mailbox_category_idx
    ON public.employee_mailbox_labels (mailbox_id, category_id);
CREATE INDEX IF NOT EXISTS employee_mailbox_labels_mailbox_archived_idx
    ON public.employee_mailbox_labels (mailbox_id, is_archived);
CREATE INDEX IF NOT EXISTS employee_mailbox_labels_mailbox_trashed_idx
    ON public.employee_mailbox_labels (mailbox_id, is_trashed, trashed_at);
CREATE INDEX IF NOT EXISTS employee_mailbox_labels_mailbox_pinned_idx
    ON public.employee_mailbox_labels (mailbox_id, is_pinned);

CREATE TABLE IF NOT EXISTS public.employee_mailbox_drafts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    draft_key text NOT NULL,
    to_email text,
    subject text,
    body text,
    updated_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_drafts_unique UNIQUE (mailbox_id, draft_key),
    CONSTRAINT employee_mailbox_drafts_key_len CHECK (char_length(draft_key) BETWEEN 1 AND 200)
);
CREATE INDEX IF NOT EXISTS employee_mailbox_drafts_mailbox_idx
    ON public.employee_mailbox_drafts (mailbox_id, updated_at DESC);

-- قوالب الرد المحفوظة (لكل صندوق؛ حد 20، يُفرَض في RPC الإنشاء).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    title text NOT NULL,
    body text NOT NULL,
    created_at timestamptz DEFAULT now() NOT NULL,
    updated_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_templates_title_unique UNIQUE (mailbox_id, title),
    CONSTRAINT employee_mailbox_templates_title_len CHECK (char_length(btrim(title)) BETWEEN 1 AND 100)
);
CREATE INDEX IF NOT EXISTS employee_mailbox_templates_mailbox_idx
    ON public.employee_mailbox_templates (mailbox_id, created_at);

-- إعدادات الصندوق (صف واحد لكل صندوق): توقيع، ومتابعة، وعرض، وتنبيهات،
-- ورد خارج المكتب، ولغة. لا تعديل على جدول employee_mailboxes نفسه.
CREATE TABLE IF NOT EXISTS public.employee_mailbox_settings (
    mailbox_id uuid PRIMARY KEY REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    signature text,
    follow_up_days integer NOT NULL DEFAULT 3 CHECK (follow_up_days BETWEEN 1 AND 30),
    theme text NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
    language text NOT NULL DEFAULT 'ar' CHECK (language IN ('ar', 'en')),
    font_size text NOT NULL DEFAULT 'medium' CHECK (font_size IN ('small', 'medium', 'large')),
    notify_new_mail boolean NOT NULL DEFAULT true,
    notify_browser boolean NOT NULL DEFAULT false,
    dnd_enabled boolean NOT NULL DEFAULT false,
    dnd_start time,
    dnd_end time,
    confirm_before_send boolean NOT NULL DEFAULT false,
    -- إيصالات القراءة: التتبع نفسه على مستوى النطاق في Resend (يُفعَّل من
    -- لوحة Resend)؛ وهذا العلم يتحكم في العرض فقط في الصندوق.
    track_opens boolean NOT NULL DEFAULT true,
    ooo_enabled boolean NOT NULL DEFAULT false,
    ooo_message text,
    ooo_start timestamptz,
    ooo_end timestamptz,
    updated_at timestamptz DEFAULT now() NOT NULL
);

-- الإرسال المجدول: صف بانتظار المرسِل (cron)؛ body_html/body_text كما
-- كُتبا وقت الجدولة (والتوقيع يُلحَق وقتها من الواجهة).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_scheduled (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    to_email text NOT NULL,
    cc jsonb NOT NULL DEFAULT '[]'::jsonb,
    bcc jsonb NOT NULL DEFAULT '[]'::jsonb,
    subject text NOT NULL,
    body_html text,
    body_text text,
    send_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
    created_at timestamptz DEFAULT now() NOT NULL,
    sent_at timestamptz,
    error_message text
);
CREATE INDEX IF NOT EXISTS employee_mailbox_scheduled_due_idx
    ON public.employee_mailbox_scheduled (status, send_at);
CREATE INDEX IF NOT EXISTS employee_mailbox_scheduled_mailbox_idx
    ON public.employee_mailbox_scheduled (mailbox_id, created_at DESC);

-- قائمة الحظر (مرسل → سبام تلقائيًا عند الوصول، قبل القواعد).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_blocklist (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    sender text NOT NULL,
    created_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_blocklist_unique UNIQUE (mailbox_id, sender)
);
CREATE INDEX IF NOT EXISTS employee_mailbox_blocklist_mailbox_idx
    ON public.employee_mailbox_blocklist (mailbox_id, sender);

-- مرسلون مميزون (نجمة تلقائية عند الوصول + تنبيه ذو أولوية حتى في DND).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_vip_senders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    sender text NOT NULL,
    created_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_vip_senders_unique UNIQUE (mailbox_id, sender)
);
CREATE INDEX IF NOT EXISTS employee_mailbox_vip_senders_mailbox_idx
    ON public.employee_mailbox_vip_senders (mailbox_id, sender);

-- رد خارج المكتب: رد واحد لكل مرسل كل 7 أيام (يُحدَّث sent_at عند كل رد).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_ooo_sent (
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    sender text NOT NULL,
    sent_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_ooo_sent_unique UNIQUE (mailbox_id, sender)
);

-- TOTP: السر مخزَّن نصًا يقرؤه service_role وحده عبر RPCs (لا PostgREST)؛
-- تشديد مستقبلي مقترح (Vault/تشفير) مسجَّل في التقرير، لا مخترَع هنا.
CREATE TABLE IF NOT EXISTS public.employee_mailbox_totp (
    mailbox_id uuid PRIMARY KEY REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    secret text NOT NULL,
    enabled boolean NOT NULL DEFAULT false,
    created_at timestamptz DEFAULT now() NOT NULL
);

-- تحديات TOTP عند الدخول (رمز عشوائي 5 دقائق، استعمال واحد).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_totp_challenges (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    used boolean NOT NULL DEFAULT false,
    created_at timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS employee_mailbox_totp_challenges_hash_idx
    ON public.employee_mailbox_totp_challenges (token_hash);

-- بلاغات التصيّد (للمراجعة الإدارية لاحقًا؛ والإجراء نفسه يضع العلم
-- والسبام فورًا من RPC).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_phishing_reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    message_id uuid NOT NULL REFERENCES public.mailbox_emails(id) ON DELETE CASCADE,
    reported_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_phishing_reports_unique UNIQUE (mailbox_id, message_id)
);

-- عمليات بحث محفوظة: query هو حالة الفلتر كاملة (JSON).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_saved_searches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    name text NOT NULL,
    query jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_saved_searches_name_unique UNIQUE (mailbox_id, name),
    CONSTRAINT employee_mailbox_saved_searches_name_len CHECK (char_length(btrim(name)) BETWEEN 1 AND 60)
);
CREATE INDEX IF NOT EXISTS employee_mailbox_saved_searches_mailbox_idx
    ON public.employee_mailbox_saved_searches (mailbox_id, created_at);

-- إيصالات قراءة الصادر (أول فتح فقط؛ من ويبهوك email.opened).
CREATE TABLE IF NOT EXISTS public.employee_mailbox_read_receipts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mailbox_id uuid NOT NULL REFERENCES public.employee_mailboxes(id) ON DELETE CASCADE,
    message_id uuid NOT NULL REFERENCES public.mailbox_emails(id) ON DELETE CASCADE,
    provider_message_id text,
    opened_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT employee_mailbox_read_receipts_unique UNIQUE (mailbox_id, message_id)
);
CREATE INDEX IF NOT EXISTS employee_mailbox_read_receipts_provider_idx
    ON public.employee_mailbox_read_receipts (provider_message_id);

ALTER TABLE public.employee_mailbox_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_scheduled ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_blocklist ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_vip_senders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_ooo_sent ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_totp ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_totp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_phishing_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_saved_searches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_mailbox_read_receipts ENABLE ROW LEVEL SECURITY;

-- ── مساعدان داخليان (بلا منح: تُستدعيان من دوال DEFINER فقط) ─────────────

-- معرّف صندوق الجلسة الصالحة، أو NULL (منتهية/مجهولة/معطَّل).
CREATE OR REPLACE FUNCTION public.employee_mailbox_session_mailbox(p_token_hash text)
RETURNS uuid
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.mailbox_id
    FROM public.employee_mailbox_sessions s
    JOIN public.employee_mailboxes m ON m.id = s.mailbox_id
   WHERE s.token_hash = p_token_hash
     AND s.expires_at > now()
     AND m.status = 'active'
   LIMIT 1;
$$;

-- عنوان المرسل موحَّدًا للمطابقة: صغير، بلا فراغات، وبلا اسم عرض
-- ("Name <a@b.com>" ← "a@b.com").
CREATE OR REPLACE FUNCTION public.employee_mailbox_sender_address(p_from text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT lower(btrim(coalesce(
    substring(p_from from '<([^<>]+)>'),
    p_from, '')));
$$;

-- تطبيع الموضوع لمفتاح المحادثة: إزالة بادئات الرد/التحويل المتكررة
-- (Re:/Fw:/Fwd:/رد:/إعادة توجيه: بأي حالة أحرف)، وتقليص الفراغات، وتصغير.
-- موضوع فارغ بعد التطبيع ← '' (بلا تجميع — انظر مفتاح المحادثة).
CREATE OR REPLACE FUNCTION public.employee_mailbox_normalize_subject(p_subject text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_s text;
BEGIN
  v_s := lower(btrim(coalesce(p_subject, '')));
  LOOP
    v_s := btrim(regexp_replace(v_s,
      '^((re|fw|fwd)\s*:|رد\s*:|إعادة توجيه\s*:)\s*', '', 'i'));
    EXIT WHEN NOT (v_s ~* '^((re|fw|fwd)\s*:|رد\s*:|إعادة توجيه\s*:)');
  END LOOP;
  RETURN regexp_replace(v_s, '\s+', ' ', 'g');
END $$;

-- مفتاح المحادثة = الموضوع المطبَّع + الطرف الآخر (الموظف نفسه مستثنًى:
-- الطرف الآخر هو المرسل للوارد والمستلم للصادر). موضوع فارغ ← مفتاح
-- فريد لكل رسالة (بلا تجميع). لا عمود thread_id في mailbox_emails أبدًا:
-- المفتاح محسوب لا مخزَّن.
CREATE OR REPLACE FUNCTION public.employee_mailbox_thread_key(
    p_message_id uuid, p_subject text, p_direction text, p_from_email text, p_to_email text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN public.employee_mailbox_normalize_subject(p_subject) = '' THEN
      'single:' || p_message_id::text
    ELSE
      public.employee_mailbox_normalize_subject(p_subject) || '|' ||
      CASE WHEN p_direction = 'inbound'
        THEN public.employee_mailbox_sender_address(p_from_email)
        ELSE lower(btrim(coalesce(p_to_email, ''))) END
  END;
$$;

-- مطابقة شرط واحد من قواعد متقدمة (حقل + عملية + قيمة) على رسالة واردة.
-- الحقول: sender (مطابقة تامة بلا حالة أحرف)، subject، from_domain،
-- has_attachment (القيمة 'true'/'false' مع equals). العمليات: contains
-- وequals وstarts_with. قيمة فارغة لا تطابق أبدًا.
CREATE OR REPLACE FUNCTION public.employee_mailbox_rule_condition_matches(
    p_field text, p_op text, p_value text,
    p_sender text, p_subject text, p_has_attachment boolean)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_field = 'sender' AND p_op = 'equals'
      THEN lower(p_sender) = lower(btrim(coalesce(p_value, '')))
    WHEN p_field = 'sender' AND p_op = 'contains'
      THEN p_sender ILIKE '%' || replace(replace(replace(btrim(coalesce(p_value, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    WHEN p_field = 'sender' AND p_op = 'starts_with'
      THEN p_sender ILIKE replace(replace(replace(btrim(coalesce(p_value, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    WHEN p_field = 'subject' AND p_op = 'contains'
      THEN coalesce(p_subject, '') ILIKE '%' || replace(replace(replace(btrim(coalesce(p_value, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    WHEN p_field = 'subject' AND p_op = 'equals'
      THEN lower(btrim(coalesce(p_subject, ''))) = lower(btrim(coalesce(p_value, '')))
    WHEN p_field = 'subject' AND p_op = 'starts_with'
      THEN coalesce(p_subject, '') ILIKE replace(replace(replace(btrim(coalesce(p_value, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    WHEN p_field = 'from_domain' AND p_op = 'equals'
      THEN lower(split_part(p_sender, '@', 2)) = lower(btrim(coalesce(p_value, '')))
    WHEN p_field = 'from_domain' AND p_op = 'contains'
      THEN lower(split_part(p_sender, '@', 2)) LIKE '%' || lower(btrim(coalesce(p_value, ''))) || '%'
    WHEN p_field = 'has_attachment' AND p_op = 'equals'
      THEN p_has_attachment = (lower(btrim(coalesce(p_value, ''))) = 'true')
    ELSE false
  END;
$$;

-- كل شروط قاعدة متقدمة (AND) مطابقة؟
CREATE OR REPLACE FUNCTION public.employee_mailbox_rule_conditions_match(
    p_conditions jsonb, p_sender text, p_subject text, p_has_attachment boolean)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT coalesce(bool_and(public.employee_mailbox_rule_condition_matches(
      c->>'field', c->>'op', c->>'value', p_sender, p_subject, p_has_attachment)), false)
    FROM jsonb_array_elements(coalesce(p_conditions, '[]'::jsonb)) c;
$$;

-- ── مشغّل الوصول: حظر، مميزون، قواعد، رد خارج المكتب ─────────────────────
-- الترتيب ثابت: الحظر أولًا (سبام) ثم المميزون (نجمة) ثم القواعد
-- (الأقدم يفوز — بسيطة كانت أو متقدمة) ثم علم OOO. أي استثناء يُبتلَع.

CREATE OR REPLACE FUNCTION public.employee_mailbox_apply_sender_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_sender text;
  v_has_attachment boolean;
  v_category_id uuid := NULL;
  v_spam boolean := false;
  v_star boolean := false;
  v_low boolean := false;
  v_ooo boolean := false;
  v_rule public.employee_mailbox_rules%ROWTYPE;
  v_matched boolean := false;
  v_act_cat uuid;
BEGIN
  IF NEW.direction <> 'inbound' THEN
    RETURN NEW;
  END IF;
  BEGIN
    SELECT id, email INTO v_mailbox_id, v_email
      FROM public.employee_mailboxes WHERE lower(email) = lower(NEW.to_email);
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;
    v_sender := public.employee_mailbox_sender_address(NEW.from_email);
    v_has_attachment := CASE WHEN jsonb_typeof(NEW.attachments) = 'array'
      THEN jsonb_array_length(NEW.attachments) ELSE 0 END > 0;
    -- 1) الحظر قبل كل شيء: مرسل محظور → سبام فقط، بلا تصنيف ولا نجمة
    --    ولا رد خارج المكتب — يخرج من هنا مباشرةً.
    IF EXISTS (SELECT 1 FROM public.employee_mailbox_blocklist
                WHERE mailbox_id = v_mailbox_id AND sender = v_sender) THEN
      INSERT INTO public.employee_mailbox_labels
          (mailbox_id, message_id, is_spam)
        VALUES (v_mailbox_id, NEW.id, true)
      ON CONFLICT (mailbox_id, message_id) DO UPDATE
        SET is_spam = true, updated_at = now();
      RETURN NEW;
    END IF;
    -- 2) المميزون: نجمة تلقائية.
    IF EXISTS (SELECT 1 FROM public.employee_mailbox_vip_senders
                WHERE mailbox_id = v_mailbox_id AND sender = v_sender) THEN
      v_star := true;
    END IF;
    -- 3) القواعد — الأقدم أولًا يفوز؛ قاعدة متقدمة = شروطها كلها (AND)،
    --    وقاعدة بسيطة = match_type/match_value. أول مطابقة توقف البحث.
    FOR v_rule IN
      SELECT * FROM public.employee_mailbox_rules
       WHERE mailbox_id = v_mailbox_id
       ORDER BY created_at ASC, id ASC
    LOOP
      IF jsonb_array_length(coalesce(v_rule.conditions, '[]'::jsonb)) > 0 THEN
        v_matched := public.employee_mailbox_rule_conditions_match(
          v_rule.conditions, v_sender, NEW.subject, v_has_attachment);
      ELSE
        v_matched := (v_rule.match_type = 'sender' AND v_rule.match_value = v_sender)
          OR (v_rule.match_type = 'domain' AND v_sender LIKE '%@' || v_rule.match_value);
      END IF;
      IF v_matched THEN
        v_act_cat := NULLIF(v_rule.actions->>'category_id', '')::uuid;
        IF v_act_cat IS NULL THEN
          v_act_cat := v_rule.category_id;
        END IF;
        IF v_act_cat IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.employee_mailbox_categories
             WHERE id = v_act_cat AND mailbox_id = v_mailbox_id) THEN
          v_category_id := v_act_cat;
        END IF;
        IF coalesce((v_rule.actions->>'mark_important')::boolean, false) THEN v_star := true; END IF;
        IF coalesce((v_rule.actions->>'mark_spam')::boolean, false) THEN v_spam := true; END IF;
        IF coalesce((v_rule.actions->>'mark_low_priority')::boolean, false) THEN v_low := true; END IF;
        EXIT;
      END IF;
    END LOOP;
    -- 4) رد خارج المكتب: مفعَّل + داخل النافذة + مرسل لم يُردَّ عليه في
    --    آخر 7 أيام + ليس بريد الموظف نفسه.
    IF v_sender <> lower(v_email) AND EXISTS (
        SELECT 1 FROM public.employee_mailbox_settings s
         WHERE s.mailbox_id = v_mailbox_id AND s.ooo_enabled
           AND (s.ooo_start IS NULL OR now() >= s.ooo_start)
           AND (s.ooo_end IS NULL OR now() <= s.ooo_end)
           AND nullif(btrim(coalesce(s.ooo_message, '')), '') IS NOT NULL)
       AND NOT EXISTS (
        SELECT 1 FROM public.employee_mailbox_ooo_sent o
         WHERE o.mailbox_id = v_mailbox_id AND o.sender = v_sender
           AND o.sent_at > now() - interval '7 days') THEN
      v_ooo := true;
    END IF;
    IF v_category_id IS NULL AND NOT v_spam AND NOT v_star AND NOT v_low AND NOT v_ooo THEN
      RETURN NEW;
    END IF;
    INSERT INTO public.employee_mailbox_labels
        (mailbox_id, message_id, category_id, is_spam, is_starred, is_low_priority, ooo_pending)
      VALUES (v_mailbox_id, NEW.id, v_category_id, v_spam, v_star, v_low, v_ooo)
    ON CONFLICT (mailbox_id, message_id) DO UPDATE
      SET category_id = CASE WHEN public.employee_mailbox_labels.category_id IS NULL
                             THEN EXCLUDED.category_id ELSE public.employee_mailbox_labels.category_id END,
          is_spam = public.employee_mailbox_labels.is_spam OR EXCLUDED.is_spam,
          is_starred = public.employee_mailbox_labels.is_starred OR EXCLUDED.is_starred,
          is_low_priority = public.employee_mailbox_labels.is_low_priority OR EXCLUDED.is_low_priority,
          ooo_pending = public.employee_mailbox_labels.ooo_pending OR EXCLUDED.ooo_pending,
          updated_at = now();
  EXCEPTION WHEN OTHERS THEN
    -- لا يكسر استقبال البريد أبدًا.
    RETURN NEW;
  END;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS employee_mailbox_apply_sender_rules_tg ON public.mailbox_emails;
CREATE TRIGGER employee_mailbox_apply_sender_rules_tg
  AFTER INSERT ON public.mailbox_emails
  FOR EACH ROW EXECUTE FUNCTION public.employee_mailbox_apply_sender_rules();

-- ── مساعد داخلي: upsert تسمية (NULL = أبقِ كما هو) ────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_upsert_label(
    p_mailbox_id uuid, p_message_id uuid,
    p_is_spam boolean, p_is_starred boolean, p_is_low_priority boolean,
    p_category_id uuid, p_category_mode text, p_is_archived boolean DEFAULT NULL,
    p_snoozed_until timestamptz DEFAULT NULL, p_clear_snooze boolean DEFAULT false,
    p_needs_reply boolean DEFAULT NULL,
    p_is_trashed boolean DEFAULT NULL,
    p_internal_note text DEFAULT NULL, p_clear_note boolean DEFAULT false,
    p_is_pinned boolean DEFAULT NULL,
    p_is_phishing_reported boolean DEFAULT NULL,
    p_ticket_id uuid DEFAULT NULL,
    p_ooo_pending boolean DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text;
  v_owned boolean;
BEGIN
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = p_mailbox_id;
  IF v_email IS NULL THEN
    RETURN false;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.mailbox_emails m
     WHERE m.id = p_message_id
       AND ((m.direction = 'inbound' AND m.to_email = v_email)
         OR (m.direction = 'outbound' AND m.from_email = v_email))
  ) INTO v_owned;
  IF NOT v_owned THEN
    RETURN false;
  END IF;
  INSERT INTO public.employee_mailbox_labels
      (mailbox_id, message_id, is_spam, is_starred, is_low_priority, is_archived, category_id,
       snoozed_until, needs_reply, is_trashed, trashed_at, internal_note,
       is_pinned, is_phishing_reported, ticket_id, ooo_pending)
    VALUES (p_mailbox_id, p_message_id,
            coalesce(p_is_spam, false), coalesce(p_is_starred, false),
            coalesce(p_is_low_priority, false), coalesce(p_is_archived, false),
            CASE WHEN p_category_mode = 'set' THEN p_category_id ELSE NULL END,
            CASE WHEN coalesce(p_clear_snooze, false) THEN NULL ELSE p_snoozed_until END,
            coalesce(p_needs_reply, false),
            coalesce(p_is_trashed, false),
            CASE WHEN coalesce(p_is_trashed, false) THEN now() ELSE NULL END,
            CASE WHEN coalesce(p_clear_note, false) THEN NULL ELSE p_internal_note END,
            coalesce(p_is_pinned, false),
            coalesce(p_is_phishing_reported, false),
            p_ticket_id,
            coalesce(p_ooo_pending, false))
  ON CONFLICT (mailbox_id, message_id) DO UPDATE SET
    is_spam = coalesce(p_is_spam, public.employee_mailbox_labels.is_spam),
    is_starred = coalesce(p_is_starred, public.employee_mailbox_labels.is_starred),
    is_low_priority = coalesce(p_is_low_priority, public.employee_mailbox_labels.is_low_priority),
    is_archived = coalesce(p_is_archived, public.employee_mailbox_labels.is_archived),
    category_id = CASE WHEN p_category_mode = 'set' THEN p_category_id
                       WHEN p_category_mode = 'clear' THEN NULL
                       ELSE public.employee_mailbox_labels.category_id END,
    snoozed_until = CASE WHEN coalesce(p_clear_snooze, false) THEN NULL
                         WHEN p_snoozed_until IS NOT NULL THEN p_snoozed_until
                         ELSE public.employee_mailbox_labels.snoozed_until END,
    needs_reply = coalesce(p_needs_reply, public.employee_mailbox_labels.needs_reply),
    is_trashed = coalesce(p_is_trashed, public.employee_mailbox_labels.is_trashed),
    trashed_at = CASE WHEN p_is_trashed THEN coalesce(public.employee_mailbox_labels.trashed_at, now())
                      WHEN p_is_trashed = false THEN NULL
                      ELSE public.employee_mailbox_labels.trashed_at END,
    internal_note = CASE WHEN coalesce(p_clear_note, false) THEN NULL
                         WHEN p_internal_note IS NOT NULL THEN p_internal_note
                         ELSE public.employee_mailbox_labels.internal_note END,
    is_pinned = coalesce(p_is_pinned, public.employee_mailbox_labels.is_pinned),
    is_phishing_reported = coalesce(p_is_phishing_reported, public.employee_mailbox_labels.is_phishing_reported),
    ticket_id = coalesce(p_ticket_id, public.employee_mailbox_labels.ticket_id),
    ooo_pending = coalesce(p_ooo_pending, public.employee_mailbox_labels.ooo_pending),
    updated_at = now();
  RETURN true;
END $$;

-- ── التصنيفات ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_categories(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'categories',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'color', c.color, 'created_at', c.created_at)
        ORDER BY c.created_at ASC)
      FROM public.employee_mailbox_categories c WHERE c.mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_create_category(
    p_token_hash text, p_name text, p_color text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_name text;
  v_color text;
  v_n integer;
  v_row public.employee_mailbox_categories%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_name := btrim(coalesce(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 60 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_name');
  END IF;
  v_color := coalesce(p_color, '#3b82f6');
  IF v_color !~ '^#[0-9a-fA-F]{6}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_color');
  END IF;
  SELECT count(*) INTO v_n FROM public.employee_mailbox_categories WHERE mailbox_id = v_mailbox_id;
  IF v_n >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'category_limit');
  END IF;
  BEGIN
    INSERT INTO public.employee_mailbox_categories (mailbox_id, name, color)
      VALUES (v_mailbox_id, v_name, v_color) RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_exists');
  END;
  RETURN jsonb_build_object('ok', true, 'category',
    jsonb_build_object('id', v_row.id, 'name', v_row.name, 'color', v_row.color,
                       'created_at', v_row.created_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_rename_category(
    p_token_hash text, p_category_id uuid, p_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_name text;
  v_row public.employee_mailbox_categories%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_name := btrim(coalesce(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 60 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_name');
  END IF;
  SELECT * INTO v_row FROM public.employee_mailbox_categories
   WHERE id = p_category_id AND mailbox_id = v_mailbox_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  BEGIN
    UPDATE public.employee_mailbox_categories SET name = v_name WHERE id = p_category_id
      RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_exists');
  END;
  RETURN jsonb_build_object('ok', true, 'category',
    jsonb_build_object('id', v_row.id, 'name', v_row.name, 'color', v_row.color,
                       'created_at', v_row.created_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_delete_category(
    p_token_hash text, p_category_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_n integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_categories
   WHERE id = p_category_id AND mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  -- قواعد التصنيف تُحذف معه (CASCADE)، وتسميات رسائله تصير بلا تصنيف (SET NULL).
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── قواعد المرسلين ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_rules(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'rules',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', r.id, 'match_type', r.match_type, 'match_value', r.match_value,
        'category_id', r.category_id, 'category_name', c.name,
        'category_color', c.color, 'conditions', coalesce(r.conditions, '[]'::jsonb),
        'actions', coalesce(r.actions, '{}'::jsonb), 'created_at', r.created_at)
        ORDER BY r.created_at ASC)
      FROM public.employee_mailbox_rules r
      LEFT JOIN public.employee_mailbox_categories c ON c.id = r.category_id
     WHERE r.mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

-- إنشاء قاعدة: بسيطة (مرسل/نطاق → تصنيف، مع تعبئة رجعية) أو متقدمة
-- (conditions مصفوفة AND + actions {category_id?, mark_important?,
-- mark_spam?, mark_low_priority?} — بلا تعبئة رجعية، تطبَّق على الوارد
-- الجديد فقط). قاعدة متقدمة بلا تصنيف مسموحة (actions أعلام فقط).
CREATE OR REPLACE FUNCTION public.employee_mailbox_create_rule(
    p_token_hash text, p_match_type text, p_match_value text, p_category_id uuid,
    p_conditions jsonb DEFAULT '[]'::jsonb, p_actions jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_value text;
  v_row public.employee_mailbox_rules%ROWTYPE;
  v_backfilled integer := 0;
  v_cond jsonb;
  v_act_cat uuid;
  v_has_action boolean := false;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF p_match_type NOT IN ('sender', 'domain') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_match_type');
  END IF;
  -- ── قاعدة متقدمة ──
  IF jsonb_array_length(coalesce(p_conditions, '[]'::jsonb)) > 0 THEN
    IF jsonb_array_length(p_conditions) > 5 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'too_many_conditions');
    END IF;
    FOR v_cond IN SELECT * FROM jsonb_array_elements(p_conditions) LOOP
      IF NOT (v_cond->>'field' IN ('sender', 'subject', 'from_domain', 'has_attachment'))
         OR NOT (v_cond->>'op' IN ('contains', 'equals', 'starts_with'))
         OR btrim(coalesce(v_cond->>'value', '')) = ''
         OR char_length(v_cond->>'value') > 200 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_condition');
      END IF;
    END LOOP;
    v_act_cat := NULLIF(coalesce(p_actions, '{}'::jsonb)->>'category_id', '')::uuid;
    IF v_act_cat IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.employee_mailbox_categories
                      WHERE id = v_act_cat AND mailbox_id = v_mailbox_id) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_category');
      END IF;
      v_has_action := true;
    END IF;
    IF coalesce((coalesce(p_actions, '{}'::jsonb)->>'mark_important')::boolean, false)
       OR coalesce((coalesce(p_actions, '{}'::jsonb)->>'mark_spam')::boolean, false)
       OR coalesce((coalesce(p_actions, '{}'::jsonb)->>'mark_low_priority')::boolean, false) THEN
      v_has_action := true;
    END IF;
    IF NOT v_has_action THEN
      RETURN jsonb_build_object('ok', false, 'error', 'no_actions');
    END IF;
    INSERT INTO public.employee_mailbox_rules
        (mailbox_id, match_type, match_value, category_id, conditions, actions)
      VALUES (v_mailbox_id, 'sender', NULL, v_act_cat, p_conditions, coalesce(p_actions, '{}'::jsonb))
      RETURNING * INTO v_row;
    RETURN jsonb_build_object('ok', true,
      'rule', jsonb_build_object('id', v_row.id, 'match_type', v_row.match_type,
        'match_value', v_row.match_value, 'category_id', v_row.category_id,
        'conditions', v_row.conditions, 'actions', v_row.actions,
        'created_at', v_row.created_at),
      'backfilled', 0);
  END IF;
  -- ── قاعدة بسيطة (كما قبل) ──
  v_value := lower(btrim(coalesce(p_match_value, '')));
  IF p_match_type = 'sender' THEN
    IF v_value !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_match_value');
    END IF;
  ELSE
    IF v_value !~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$' OR v_value LIKE '%@%' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_match_value');
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employee_mailbox_categories
                  WHERE id = p_category_id AND mailbox_id = v_mailbox_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_category');
  END IF;
  BEGIN
    INSERT INTO public.employee_mailbox_rules (mailbox_id, match_type, match_value, category_id)
      VALUES (v_mailbox_id, p_match_type, v_value, p_category_id) RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_exists');
  END;
  -- تعبئة رجعية في جملة واحدة: الوارد المطابق لهذا الصندوق بلا تصنيف بعد.
  INSERT INTO public.employee_mailbox_labels (mailbox_id, message_id, category_id)
    SELECT v_mailbox_id, m.id, p_category_id
      FROM public.mailbox_emails m
     WHERE m.direction = 'inbound'
       AND m.to_email = (SELECT email FROM public.employee_mailboxes WHERE id = v_mailbox_id)
       AND ((p_match_type = 'sender'
             AND public.employee_mailbox_sender_address(m.from_email) = v_value)
         OR (p_match_type = 'domain'
             AND public.employee_mailbox_sender_address(m.from_email) LIKE '%@' || v_value))
       AND NOT EXISTS (
             SELECT 1 FROM public.employee_mailbox_labels l
              WHERE l.mailbox_id = v_mailbox_id AND l.message_id = m.id
                AND l.category_id IS NOT NULL)
  ON CONFLICT (mailbox_id, message_id) DO UPDATE
    SET category_id = EXCLUDED.category_id, updated_at = now()
    WHERE public.employee_mailbox_labels.category_id IS NULL;
  GET DIAGNOSTICS v_backfilled = ROW_COUNT;
  RETURN jsonb_build_object('ok', true,
    'rule', jsonb_build_object('id', v_row.id, 'match_type', v_row.match_type,
      'match_value', v_row.match_value, 'category_id', v_row.category_id,
      'conditions', v_row.conditions, 'actions', v_row.actions,
      'created_at', v_row.created_at),
    'backfilled', v_backfilled);
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_delete_rule(
    p_token_hash text, p_rule_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_n integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_rules
   WHERE id = p_rule_id AND mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ── التسميات (سبام/مهم/غير هام/تصنيف) ─────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_set_label(
    p_token_hash text, p_message_id uuid,
    p_is_spam boolean DEFAULT NULL, p_is_starred boolean DEFAULT NULL,
    p_is_low_priority boolean DEFAULT NULL,
    p_category_id uuid DEFAULT NULL, p_clear_category boolean DEFAULT false,
    p_is_archived boolean DEFAULT NULL,
    p_snoozed_until timestamptz DEFAULT NULL, p_clear_snooze boolean DEFAULT false,
    p_needs_reply boolean DEFAULT NULL,
    p_is_trashed boolean DEFAULT NULL,
    p_internal_note text DEFAULT NULL, p_clear_note boolean DEFAULT false,
    p_is_pinned boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_mode text := 'keep';
  v_label public.employee_mailbox_labels%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF p_is_spam IS NULL AND p_is_starred IS NULL AND p_is_low_priority IS NULL
     AND p_is_archived IS NULL AND p_snoozed_until IS NULL
     AND NOT coalesce(p_clear_snooze, false)
     AND p_needs_reply IS NULL AND p_is_trashed IS NULL
     AND p_internal_note IS NULL AND NOT coalesce(p_clear_note, false)
     AND p_is_pinned IS NULL
     AND p_category_id IS NULL AND NOT coalesce(p_clear_category, false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_changes');
  END IF;
  IF p_clear_category THEN
    v_mode := 'clear';
  ELSIF p_category_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.employee_mailbox_categories
                    WHERE id = p_category_id AND mailbox_id = v_mailbox_id) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_category');
    END IF;
    v_mode := 'set';
  END IF;
  IF NOT public.employee_mailbox_upsert_label(v_mailbox_id, p_message_id,
      p_is_spam, p_is_starred, p_is_low_priority, p_category_id, v_mode, p_is_archived,
      p_snoozed_until, p_clear_snooze, p_needs_reply, p_is_trashed,
      p_internal_note, p_clear_note, p_is_pinned) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  SELECT * INTO v_label FROM public.employee_mailbox_labels
   WHERE mailbox_id = v_mailbox_id AND message_id = p_message_id;
  RETURN jsonb_build_object('ok', true, 'label',
    jsonb_build_object('message_id', v_label.message_id, 'is_spam', v_label.is_spam,
      'is_starred', v_label.is_starred, 'is_low_priority', v_label.is_low_priority,
      'is_archived', v_label.is_archived,
      'snoozed_until', v_label.snoozed_until,
      'needs_reply', v_label.needs_reply,
      'is_trashed', v_label.is_trashed, 'trashed_at', v_label.trashed_at,
      'internal_note', v_label.internal_note,
      'is_pinned', v_label.is_pinned,
      'is_phishing_reported', v_label.is_phishing_reported,
      'ticket_id', v_label.ticket_id,
      'category_id', v_label.category_id, 'updated_at', v_label.updated_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_bulk_label(
    p_token_hash text, p_message_ids uuid[], p_action text,
    p_category_id uuid DEFAULT NULL,
    p_snoozed_until timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_n integer := 0;
  v_id uuid;
  v_ok boolean;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF p_action NOT IN ('mark_read', 'spam', 'unspam', 'star', 'unstar',
                      'low_priority', 'clear_low', 'move_to_category',
                      'archive', 'unarchive', 'snooze', 'unsnooze',
                      'mark_needs_reply', 'clear_needs_reply',
                      'trash', 'restore', 'delete_forever',
                      'pin', 'unpin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;
  IF p_message_ids IS NULL OR array_length(p_message_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'empty_list');
  END IF;
  IF array_length(p_message_ids, 1) > 100 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many');
  END IF;
  IF p_action = 'move_to_category' THEN
    IF p_category_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.employee_mailbox_categories
         WHERE id = p_category_id AND mailbox_id = v_mailbox_id) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_category');
    END IF;
  END IF;
  IF p_action = 'snooze' AND p_snoozed_until IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_snooze_until');
  END IF;
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = v_mailbox_id;
  IF p_action = 'mark_read' THEN
    -- الوارد المملوك وحده؛ الصادر مقروء أصلًا.
    UPDATE public.mailbox_emails SET is_read = true
     WHERE id = ANY(p_message_ids) AND direction = 'inbound' AND to_email = v_email;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN jsonb_build_object('ok', true, 'updated', v_n);
  END IF;
  IF p_action = 'delete_forever' THEN
    -- يحذف صف التسميات وحده — صف mailbox_emails مشترك مع الأدمن فلا يُمسّ.
    DELETE FROM public.employee_mailbox_labels
     WHERE mailbox_id = v_mailbox_id AND message_id = ANY(p_message_ids)
       AND is_trashed;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN jsonb_build_object('ok', true, 'updated', v_n);
  END IF;
  FOREACH v_id IN ARRAY p_message_ids LOOP
    v_ok := public.employee_mailbox_upsert_label(v_mailbox_id, v_id,
      CASE WHEN p_action = 'spam' THEN true WHEN p_action = 'unspam' THEN false ELSE NULL END,
      CASE WHEN p_action = 'star' THEN true WHEN p_action = 'unstar' THEN false ELSE NULL END,
      CASE WHEN p_action = 'low_priority' THEN true WHEN p_action = 'clear_low' THEN false ELSE NULL END,
      CASE WHEN p_action = 'move_to_category' THEN p_category_id ELSE NULL END,
      CASE WHEN p_action = 'move_to_category' THEN 'set' ELSE 'keep' END,
      CASE WHEN p_action = 'archive' THEN true WHEN p_action = 'unarchive' THEN false ELSE NULL END,
      CASE WHEN p_action = 'snooze' THEN p_snoozed_until ELSE NULL END,
      p_action = 'unsnooze',
      CASE WHEN p_action = 'mark_needs_reply' THEN true WHEN p_action = 'clear_needs_reply' THEN false ELSE NULL END,
      CASE WHEN p_action = 'trash' THEN true WHEN p_action = 'restore' THEN false ELSE NULL END,
      NULL, false,
      CASE WHEN p_action = 'pin' THEN true WHEN p_action = 'unpin' THEN false ELSE NULL END);
    IF v_ok THEN v_n := v_n + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'updated', v_n);
END $$;

-- ── القائمة والعدّادات (بحث وفلاتر وترقيم صفحات) ──────────────────────────

-- القائمة: صف واحد لكل محادثة (thread)، لا لكل رسالة.
-- مفتاح المحادثة = الموضوع المطبَّع + الطرف الآخر (محسوب لا مخزَّن؛
-- بلا عمود thread_id في mailbox_emails). موضوع فارغ ← كل رسالة وحدها.
-- مجلد الوارد يستثني السبام والأرشيف؛ والأرشيف مجلد مستقل يحوي
-- المؤرشف وحده (كل المجلدات الأخرى تستثنيه). has_new_reply علامة
-- محسوبة: في المحادثة صادر من الموظف، وأحدث رسالة ظاهرة فيها وارد
-- غير مقروء — وتختفي بفتح المحادثة (تعليم الوارد كمقروء).
CREATE OR REPLACE FUNCTION public.employee_mailbox_list_emails(
    p_token_hash text,
    p_folder text DEFAULT 'inbox',
    p_category_id uuid DEFAULT NULL,
    p_query text DEFAULT NULL,
    p_unread_only boolean DEFAULT false,
    p_starred_only boolean DEFAULT false,
    p_has_attachment boolean DEFAULT false,
    p_sender text DEFAULT NULL,
    p_date_from date DEFAULT NULL,
    p_date_to date DEFAULT NULL,
    p_sort text DEFAULT 'newest',
    p_limit integer DEFAULT 30,
    p_offset integer DEFAULT 0,
    p_new_replies_only boolean DEFAULT false,
    p_needs_reply_only boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_q text;
  v_sender text;
  v_limit integer;
  v_offset integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF p_folder NOT IN ('inbox', 'sent', 'spam', 'starred', 'low_priority', 'category', 'archive',
                      'snoozed', 'trash', 'needs_reply') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_folder');
  END IF;
  IF p_folder = 'category' THEN
    IF p_category_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.employee_mailbox_categories
         WHERE id = p_category_id AND mailbox_id = v_mailbox_id) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_category');
    END IF;
  END IF;
  IF p_sort NOT IN ('newest', 'oldest') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_sort');
  END IF;
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = v_mailbox_id;
  v_limit := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_offset := greatest(coalesce(p_offset, 0), 0);
  -- هروب أحرف ILIKE في مدخلات المستخدم (% _ \) حتى لا تتحول إلى أنماط.
  v_q := replace(replace(replace(coalesce(p_query, ''), '\', '\\'), '%', '\%'), '_', '\_');
  v_sender := replace(replace(replace(coalesce(p_sender, ''), '\', '\\'), '%', '\%'), '_', '\_');

  RETURN (
    WITH owned AS (
      SELECT m.*,
             coalesce(l.is_spam, false) AS is_spam,
             coalesce(l.is_starred, false) AS is_starred,
             coalesce(l.is_low_priority, false) AS is_low_priority,
             coalesce(l.is_archived, false) AS is_archived,
             coalesce(l.is_pinned, false) AS is_pinned,
             coalesce(l.needs_reply, false) AS needs_reply,
             coalesce(l.is_trashed, false) AS is_trashed,
             l.snoozed_until AS snoozed_until,
             (l.internal_note IS NOT NULL) AS has_note,
             l.ticket_id AS ticket_id,
             rr.opened_at AS opened_at,
             l.category_id AS label_category_id,
             c.name AS category_name, c.color AS category_color,
             public.employee_mailbox_thread_key(m.id, m.subject, m.direction, m.from_email, m.to_email) AS thread_key
        FROM public.mailbox_emails m
        LEFT JOIN public.employee_mailbox_labels l
               ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
        LEFT JOIN public.employee_mailbox_categories c
               ON c.id = l.category_id
        LEFT JOIN public.employee_mailbox_read_receipts rr
               ON rr.message_id = m.id AND rr.mailbox_id = v_mailbox_id
       WHERE ((m.direction = 'inbound' AND m.to_email = v_email)
           OR (m.direction = 'outbound' AND m.from_email = v_email))
    ),
    -- حقائق المحادثة الكاملة (بلا فلاتر المجلد/البحث): هل فيها صادر،
    -- وهل أحدث رسالة ظاهرة (بلا سبام ولا أرشيف) وارد غير مقروء.
    facts AS (
      SELECT thread_key,
             bool_or(direction = 'outbound') AS has_outbound,
             (array_agg(direction ORDER BY created_at DESC, id DESC))[1] = 'inbound' AS latest_is_inbound,
             NOT (array_agg(is_read ORDER BY created_at DESC, id DESC))[1] AS latest_unread
        FROM owned
       WHERE NOT is_spam AND NOT is_archived
       GROUP BY thread_key
    ),
    filtered AS (
      SELECT * FROM owned
       WHERE CASE p_folder
               WHEN 'inbox' THEN direction = 'inbound' AND NOT is_spam AND NOT is_archived
                 AND NOT is_trashed AND (snoozed_until IS NULL OR snoozed_until <= now())
               WHEN 'sent' THEN direction = 'outbound' AND NOT is_archived AND NOT is_trashed
               WHEN 'spam' THEN direction = 'inbound' AND is_spam AND NOT is_archived AND NOT is_trashed
               WHEN 'starred' THEN is_starred AND NOT is_archived AND NOT is_trashed
                 AND (snoozed_until IS NULL OR snoozed_until <= now())
               WHEN 'low_priority' THEN direction = 'inbound'
                 AND is_low_priority AND NOT is_spam AND NOT is_archived AND NOT is_trashed
                 AND (snoozed_until IS NULL OR snoozed_until <= now())
               WHEN 'category' THEN label_category_id = p_category_id
                 AND NOT is_spam AND NOT is_archived AND NOT is_trashed
                 AND (snoozed_until IS NULL OR snoozed_until <= now())
               WHEN 'archive' THEN is_archived AND NOT is_trashed
               WHEN 'snoozed' THEN direction = 'inbound' AND snoozed_until IS NOT NULL
                 AND snoozed_until > now() AND NOT is_trashed
               WHEN 'trash' THEN is_trashed
               WHEN 'needs_reply' THEN direction = 'inbound' AND needs_reply
                 AND NOT is_spam AND NOT is_archived AND NOT is_trashed
                 AND (snoozed_until IS NULL OR snoozed_until <= now())
             END
         AND (NOT p_unread_only OR (direction = 'inbound' AND NOT is_read))
         AND (NOT p_starred_only OR is_starred)
         AND (NOT p_needs_reply_only OR needs_reply)
         AND (NOT p_has_attachment OR
              CASE WHEN jsonb_typeof(attachments) = 'array'
                   THEN jsonb_array_length(attachments) ELSE 0 END > 0)
         AND (v_sender = '' OR from_email ILIKE '%' || v_sender || '%'
              OR to_email ILIKE '%' || v_sender || '%')
         AND (p_date_from IS NULL OR created_at::date >= p_date_from)
         AND (p_date_to IS NULL OR created_at::date <= p_date_to)
         AND (v_q = '' OR subject ILIKE '%' || v_q || '%'
              OR from_email ILIKE '%' || v_q || '%'
              OR to_email ILIKE '%' || v_q || '%'
              OR text_body ILIKE '%' || v_q || '%')
    ),
    ranked AS (
      SELECT *, row_number() OVER (
          PARTITION BY thread_key ORDER BY created_at DESC, id DESC) AS rn,
             count(*) OVER (PARTITION BY thread_key) AS thread_count,
             count(*) FILTER (WHERE direction = 'inbound' AND NOT is_read)
               OVER (PARTITION BY thread_key) AS thread_unread
        FROM filtered
    ),
    latest AS (
      SELECT r.* FROM ranked r
      LEFT JOIN facts f ON f.thread_key = r.thread_key
     WHERE r.rn = 1
       AND (NOT p_new_replies_only
            OR (coalesce(f.has_outbound, false) AND coalesce(f.latest_is_inbound, false)
                AND coalesce(f.latest_unread, false)))
    ),
    counted AS (SELECT count(*) AS n FROM latest),
    page AS (
      SELECT * FROM latest
       ORDER BY (CASE WHEN p_folder = 'inbox' AND p_sort = 'newest' THEN NOT is_pinned END) ASC NULLS LAST,
                (CASE WHEN p_sort = 'oldest' THEN created_at END) ASC NULLS LAST,
                created_at DESC, id DESC
       LIMIT v_limit OFFSET v_offset
    )
    SELECT jsonb_build_object('ok', true,
      'threads', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'thread_key', p.thread_key,
          'subject', p.subject,
          'other_party', CASE WHEN p.direction = 'inbound' THEN p.from_email ELSE p.to_email END,
          'count', p.thread_count,
          'unread_count', p.thread_unread,
          'has_new_reply', coalesce(f.has_outbound, false)
            AND coalesce(f.latest_is_inbound, false) AND coalesce(f.latest_unread, false),
          'latest', jsonb_build_object(
            'id', p.id, 'direction', p.direction, 'from_email', p.from_email,
            'to_email', p.to_email, 'subject', p.subject, 'status', p.status,
            'is_read', p.is_read, 'created_at', p.created_at,
            'has_attachments', CASE WHEN jsonb_typeof(p.attachments) = 'array'
                THEN jsonb_array_length(p.attachments) ELSE 0 END > 0,
            'is_spam', p.is_spam, 'is_starred', p.is_starred,
            'is_low_priority', p.is_low_priority, 'is_archived', p.is_archived,
            'is_pinned', p.is_pinned, 'needs_reply', p.needs_reply,
            'is_trashed', p.is_trashed, 'snoozed_until', p.snoozed_until,
            'has_note', p.has_note, 'ticket_id', p.ticket_id, 'opened_at', p.opened_at,
            'category_id', p.label_category_id, 'category_name', p.category_name,
            'category_color', p.category_color))
          ORDER BY (CASE WHEN p_folder = 'inbox' AND p_sort = 'newest' THEN NOT p.is_pinned END) ASC NULLS LAST,
                   (CASE WHEN p_sort = 'oldest' THEN p.created_at END) ASC NULLS LAST,
                   p.created_at DESC, p.id DESC)
        FROM page p LEFT JOIN facts f ON f.thread_key = p.thread_key), '[]'::jsonb),
      'total', (SELECT n FROM counted),
      'limit', v_limit, 'offset', v_offset)
  );
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_counts(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_avg_reply_minutes numeric;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = v_mailbox_id;
  -- متوسط زمن الرد: من أول وارد في المحادثة إلى أول صادر بعده، على
  -- المحادثات التي رُدَّ عليها فقط (NULL إن لم يوجد أي رد بعد).
  WITH t AS (
    SELECT public.employee_mailbox_thread_key(
             m.id, m.subject, m.direction, m.from_email, m.to_email) AS thread_key,
           m.direction, m.created_at
      FROM public.mailbox_emails m
     WHERE ((m.direction = 'inbound' AND m.to_email = v_email)
         OR (m.direction = 'outbound' AND m.from_email = v_email))
  ),
  per_thread AS (
    SELECT thread_key, min(created_at) FILTER (WHERE direction = 'inbound') AS first_in
      FROM t GROUP BY thread_key
  ),
  replies AS (
    SELECT p.thread_key, p.first_in, min(t.created_at) AS first_out
      FROM per_thread p JOIN t ON t.thread_key = p.thread_key
     WHERE t.direction = 'outbound' AND t.created_at > p.first_in
     GROUP BY p.thread_key, p.first_in
  )
  SELECT round(avg(extract(epoch FROM (first_out - first_in)) / 60.0))
    INTO v_avg_reply_minutes FROM replies;
  RETURN jsonb_build_object('ok', true,
    'unread', (SELECT count(*) FROM public.mailbox_emails m
      LEFT JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email AND NOT m.is_read
        AND NOT coalesce(l.is_spam, false) AND NOT coalesce(l.is_archived, false)
        AND NOT coalesce(l.is_trashed, false)
        AND (l.snoozed_until IS NULL OR l.snoozed_until <= now())),
    'inbox_total', (SELECT count(*) FROM public.mailbox_emails m
      LEFT JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND NOT coalesce(l.is_spam, false) AND NOT coalesce(l.is_archived, false)
        AND NOT coalesce(l.is_trashed, false)
        AND (l.snoozed_until IS NULL OR l.snoozed_until <= now())),
    'sent_total', (SELECT count(*) FROM public.mailbox_emails m
      LEFT JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'outbound' AND m.from_email = v_email
        AND NOT coalesce(l.is_archived, false) AND NOT coalesce(l.is_trashed, false)),
    'spam_total', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email AND l.is_spam
        AND NOT l.is_archived AND NOT l.is_trashed),
    'spam_unread', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email AND l.is_spam
        AND NOT l.is_archived AND NOT l.is_trashed AND NOT m.is_read),
    'starred_total', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE ((m.direction = 'inbound' AND m.to_email = v_email)
          OR (m.direction = 'outbound' AND m.from_email = v_email))
        AND l.is_starred AND NOT l.is_archived AND NOT l.is_trashed
        AND (l.snoozed_until IS NULL OR l.snoozed_until <= now())),
    'starred_unread', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND l.is_starred AND NOT l.is_archived AND NOT l.is_trashed
        AND (l.snoozed_until IS NULL OR l.snoozed_until <= now()) AND NOT m.is_read),
    'low_priority_total', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND l.is_low_priority AND NOT l.is_spam AND NOT l.is_archived AND NOT l.is_trashed
        AND (l.snoozed_until IS NULL OR l.snoozed_until <= now())),
    'low_priority_unread', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND l.is_low_priority AND NOT l.is_spam AND NOT l.is_archived AND NOT l.is_trashed
        AND (l.snoozed_until IS NULL OR l.snoozed_until <= now()) AND NOT m.is_read),
    'archive_total', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE ((m.direction = 'inbound' AND m.to_email = v_email)
          OR (m.direction = 'outbound' AND m.from_email = v_email)) AND l.is_archived),
    'archive_unread', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND l.is_archived AND NOT m.is_read),
    'snoozed_total', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND l.snoozed_until IS NOT NULL AND l.snoozed_until > now() AND NOT l.is_trashed),
    'snoozed_unread', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND l.snoozed_until IS NOT NULL AND l.snoozed_until > now() AND NOT l.is_trashed
        AND NOT m.is_read),
    'trash_total', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE ((m.direction = 'inbound' AND m.to_email = v_email)
          OR (m.direction = 'outbound' AND m.from_email = v_email)) AND l.is_trashed),
    'trash_unread', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND l.is_trashed AND NOT m.is_read),
    'needs_reply_total', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email AND l.needs_reply
        AND NOT coalesce(l.is_spam, false) AND NOT coalesce(l.is_archived, false)
        AND NOT coalesce(l.is_trashed, false)
        AND (l.snoozed_until IS NULL OR l.snoozed_until <= now())),
    'needs_reply_unread', (SELECT count(*) FROM public.mailbox_emails m
      JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      WHERE m.direction = 'inbound' AND m.to_email = v_email AND l.needs_reply
        AND NOT coalesce(l.is_spam, false) AND NOT coalesce(l.is_archived, false)
        AND NOT coalesce(l.is_trashed, false)
        AND (l.snoozed_until IS NULL OR l.snoozed_until <= now()) AND NOT m.is_read),
    -- إحصاءات اليوم بتوقيت القاهرة (Africa/Cairo): استلام اليوم، وردود
    -- اليوم، ومتوسط زمن الرد بالدقائق (محادثات رُدَّ عليها فقط).
    'received_today', (SELECT count(*) FROM public.mailbox_emails m
      WHERE m.direction = 'inbound' AND m.to_email = v_email
        AND (m.created_at AT TIME ZONE 'Africa/Cairo')::date
          = (now() AT TIME ZONE 'Africa/Cairo')::date),
    'replied_today', (SELECT count(*) FROM public.mailbox_emails m
      WHERE m.direction = 'outbound' AND m.from_email = v_email
        AND (m.created_at AT TIME ZONE 'Africa/Cairo')::date
          = (now() AT TIME ZONE 'Africa/Cairo')::date),
    'avg_reply_minutes', v_avg_reply_minutes,
    'categories', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'color', c.color,
        'total', (SELECT count(*) FROM public.mailbox_emails m
          JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
          WHERE m.direction = 'inbound' AND m.to_email = v_email
            AND l.category_id = c.id AND NOT coalesce(l.is_spam, false)
            AND NOT coalesce(l.is_archived, false) AND NOT coalesce(l.is_trashed, false)
            AND (l.snoozed_until IS NULL OR l.snoozed_until <= now())),
        'unread', (SELECT count(*) FROM public.mailbox_emails m
          JOIN public.employee_mailbox_labels l ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
          WHERE m.direction = 'inbound' AND m.to_email = v_email
            AND l.category_id = c.id AND NOT coalesce(l.is_spam, false)
            AND NOT coalesce(l.is_archived, false) AND NOT coalesce(l.is_trashed, false)
            AND (l.snoozed_until IS NULL OR l.snoozed_until <= now()) AND NOT m.is_read))
        ORDER BY c.created_at ASC)
      FROM public.employee_mailbox_categories c WHERE c.mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

-- ── المحادثة الكاملة (عرض الردود مجمّعة) ────────────────────────────────
-- فتح محادثة يعلّم واردها غير المقروء كمقروء (فتختفي علامة «رد جديد»).
-- تُعاد الرسائل زمنيًا (الأقدم أولًا) مع تسميات كل رسالة.
CREATE OR REPLACE FUNCTION public.employee_mailbox_get_thread(
    p_token_hash text, p_message_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_key text;
  v_row public.mailbox_emails%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = v_mailbox_id;
  SELECT * INTO v_row FROM public.mailbox_emails WHERE id = p_message_id
    AND ((direction = 'inbound' AND to_email = v_email)
      OR (direction = 'outbound' AND from_email = v_email));
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  v_key := public.employee_mailbox_thread_key(
    v_row.id, v_row.subject, v_row.direction, v_row.from_email, v_row.to_email);
  -- تعليم الوارد غير المقروء في المحادثة كمقروء (بشرط الملكية).
  UPDATE public.mailbox_emails m SET is_read = true
   WHERE m.direction = 'inbound' AND m.to_email = v_email AND NOT m.is_read
     AND public.employee_mailbox_thread_key(
           m.id, m.subject, m.direction, m.from_email, m.to_email) = v_key;
  RETURN jsonb_build_object('ok', true,
    'thread_key', v_key,
    'subject', v_row.subject,
    'other_party', CASE WHEN v_row.direction = 'inbound' THEN v_row.from_email ELSE v_row.to_email END,
    'messages', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'direction', m.direction, 'from_email', m.from_email,
        'to_email', m.to_email, 'subject', m.subject, 'status', m.status,
        'is_read', true, 'created_at', m.created_at,
        'html_body', m.html_body, 'text_body', m.text_body,
        'provider_message_id', m.provider_message_id,
        'attachments', coalesce(m.attachments, '[]'::jsonb),
        'error_message', m.error_message,
        'is_spam', coalesce(l.is_spam, false), 'is_starred', coalesce(l.is_starred, false),
        'is_low_priority', coalesce(l.is_low_priority, false),
        'is_archived', coalesce(l.is_archived, false),
        'is_pinned', coalesce(l.is_pinned, false),
        'needs_reply', coalesce(l.needs_reply, false),
        'is_trashed', coalesce(l.is_trashed, false),
        'snoozed_until', l.snoozed_until,
        'internal_note', l.internal_note,
        'is_phishing_reported', coalesce(l.is_phishing_reported, false),
        'ticket_id', l.ticket_id,
        'opened_at', rr.opened_at,
        'category_id', l.category_id, 'category_name', c.name, 'category_color', c.color)
        ORDER BY m.created_at ASC, m.id ASC)
      FROM public.mailbox_emails m
      LEFT JOIN public.employee_mailbox_labels l
             ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
      LEFT JOIN public.employee_mailbox_categories c ON c.id = l.category_id
      LEFT JOIN public.employee_mailbox_read_receipts rr
             ON rr.message_id = m.id AND rr.mailbox_id = v_mailbox_id
     WHERE ((m.direction = 'inbound' AND m.to_email = v_email)
         OR (m.direction = 'outbound' AND m.from_email = v_email))
       AND public.employee_mailbox_thread_key(
             m.id, m.subject, m.direction, m.from_email, m.to_email) = v_key),
      '[]'::jsonb));
END $$;

-- ── المسودات (حفظ خادم الطرف — تنجو من تغيير الجهاز والمتصفح) ───────────
-- draft_key = 'new' لرسالة جديدة، أو 'reply:<message_id>' لرد.
CREATE OR REPLACE FUNCTION public.employee_mailbox_save_draft(
    p_token_hash text, p_draft_key text,
    p_to_email text, p_subject text, p_body text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_key text;
  v_row public.employee_mailbox_drafts%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_key := btrim(coalesce(p_draft_key, ''));
  IF v_key = '' OR char_length(v_key) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_draft_key');
  END IF;
  IF v_key LIKE 'reply:%' THEN
    -- مفتاح رد يشير لرسالة مملوكة؛ غير ذلك مرفوض (لا مفاتيح عشوائية).
    IF NOT EXISTS (SELECT 1 FROM public.mailbox_emails m
                    JOIN public.employee_mailboxes mb ON mb.id = v_mailbox_id
                   WHERE m.id = substring(v_key from 7)::uuid
                     AND ((m.direction = 'inbound' AND m.to_email = mb.email)
                       OR (m.direction = 'outbound' AND m.from_email = mb.email))) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_draft_key');
    END IF;
  ELSIF v_key <> 'new' AND v_key NOT LIKE 'reply:%' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_draft_key');
  END IF;
  INSERT INTO public.employee_mailbox_drafts (mailbox_id, draft_key, to_email, subject, body)
    VALUES (v_mailbox_id, v_key,
            nullif(btrim(coalesce(p_to_email, '')), ''),
            nullif(btrim(coalesce(p_subject, '')), ''),
            nullif(p_body, ''))
  ON CONFLICT (mailbox_id, draft_key) DO UPDATE SET
    to_email = EXCLUDED.to_email, subject = EXCLUDED.subject,
    body = EXCLUDED.body, updated_at = now()
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('ok', true, 'draft',
    jsonb_build_object('draft_key', v_row.draft_key, 'to_email', v_row.to_email,
      'subject', v_row.subject, 'body', v_row.body, 'updated_at', v_row.updated_at));
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('ok', false, 'error', 'invalid_draft_key');
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_get_draft(
    p_token_hash text, p_draft_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_row public.employee_mailbox_drafts%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  SELECT * INTO v_row FROM public.employee_mailbox_drafts
   WHERE mailbox_id = v_mailbox_id AND draft_key = btrim(coalesce(p_draft_key, ''));
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'draft',
    jsonb_build_object('draft_key', v_row.draft_key, 'to_email', v_row.to_email,
      'subject', v_row.subject, 'body', v_row.body, 'updated_at', v_row.updated_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_delete_draft(
    p_token_hash text, p_draft_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_n integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_drafts
   WHERE mailbox_id = v_mailbox_id AND draft_key = btrim(coalesce(p_draft_key, ''));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_drafts(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'drafts',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'draft_key', d.draft_key, 'to_email', d.to_email, 'subject', d.subject,
        'body', d.body, 'updated_at', d.updated_at)
        ORDER BY d.updated_at DESC)
      FROM public.employee_mailbox_drafts d WHERE d.mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

-- ── قوالب الرد ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_templates(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'templates',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'title', title, 'body', body,
        'created_at', created_at, 'updated_at', updated_at)
        ORDER BY created_at ASC)
      FROM public.employee_mailbox_templates WHERE mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_create_template(
    p_token_hash text, p_title text, p_body text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_title text;
  v_body text;
  v_row public.employee_mailbox_templates%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_title := btrim(coalesce(p_title, ''));
  v_body := coalesce(p_body, '');
  IF v_title = '' OR char_length(v_title) > 100 OR btrim(v_body) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_template');
  END IF;
  IF (SELECT count(*) FROM public.employee_mailbox_templates
       WHERE mailbox_id = v_mailbox_id) >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'template_limit');
  END IF;
  BEGIN
    INSERT INTO public.employee_mailbox_templates (mailbox_id, title, body)
      VALUES (v_mailbox_id, v_title, v_body) RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_exists');
  END;
  RETURN jsonb_build_object('ok', true, 'template',
    jsonb_build_object('id', v_row.id, 'title', v_row.title, 'body', v_row.body,
      'created_at', v_row.created_at, 'updated_at', v_row.updated_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_update_template(
    p_token_hash text, p_template_id uuid, p_title text, p_body text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_title text;
  v_row public.employee_mailbox_templates%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_title := btrim(coalesce(p_title, ''));
  IF v_title = '' OR char_length(v_title) > 100 OR btrim(coalesce(p_body, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_template');
  END IF;
  SELECT * INTO v_row FROM public.employee_mailbox_templates
   WHERE id = p_template_id AND mailbox_id = v_mailbox_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  BEGIN
    UPDATE public.employee_mailbox_templates
       SET title = v_title, body = p_body, updated_at = now()
     WHERE id = p_template_id RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_exists');
  END;
  RETURN jsonb_build_object('ok', true, 'template',
    jsonb_build_object('id', v_row.id, 'title', v_row.title, 'body', v_row.body,
      'created_at', v_row.created_at, 'updated_at', v_row.updated_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_delete_template(
    p_token_hash text, p_template_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_deleted integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_templates
   WHERE id = p_template_id AND mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'deleted', true);
END $$;

-- ── إعدادات الصندوق ──────────────────────────────────────────────────────
-- NULL = أبقِ القيمة الحالية؛ ونص فارغ '' يمسح حقلًا نصيًا (توقيع/رسالة OOO).

CREATE OR REPLACE FUNCTION public.employee_mailbox_get_settings(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_row public.employee_mailbox_settings%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  SELECT * INTO v_row FROM public.employee_mailbox_settings WHERE mailbox_id = v_mailbox_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'settings',
      jsonb_build_object('signature', NULL, 'follow_up_days', 3,
        'theme', 'light', 'language', 'ar', 'font_size', 'medium',
        'notify_new_mail', true, 'notify_browser', false,
        'dnd_enabled', false, 'dnd_start', NULL, 'dnd_end', NULL,
        'confirm_before_send', false, 'track_opens', true,
        'ooo_enabled', false, 'ooo_message', NULL, 'ooo_start', NULL, 'ooo_end', NULL));
  END IF;
  RETURN jsonb_build_object('ok', true, 'settings',
    jsonb_build_object('signature', v_row.signature, 'follow_up_days', v_row.follow_up_days,
      'theme', v_row.theme, 'language', v_row.language, 'font_size', v_row.font_size,
      'notify_new_mail', v_row.notify_new_mail, 'notify_browser', v_row.notify_browser,
      'dnd_enabled', v_row.dnd_enabled, 'dnd_start', v_row.dnd_start, 'dnd_end', v_row.dnd_end,
      'confirm_before_send', v_row.confirm_before_send, 'track_opens', v_row.track_opens,
      'ooo_enabled', v_row.ooo_enabled, 'ooo_message', v_row.ooo_message,
      'ooo_start', v_row.ooo_start, 'ooo_end', v_row.ooo_end));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_set_settings(
    p_token_hash text,
    p_signature text DEFAULT NULL,
    p_follow_up_days integer DEFAULT NULL,
    p_theme text DEFAULT NULL,
    p_language text DEFAULT NULL,
    p_font_size text DEFAULT NULL,
    p_notify_new_mail boolean DEFAULT NULL,
    p_notify_browser boolean DEFAULT NULL,
    p_dnd_enabled boolean DEFAULT NULL,
    p_dnd_start text DEFAULT NULL,
    p_dnd_end text DEFAULT NULL,
    p_confirm_before_send boolean DEFAULT NULL,
    p_track_opens boolean DEFAULT NULL,
    p_ooo_enabled boolean DEFAULT NULL,
    p_ooo_message text DEFAULT NULL,
    p_ooo_start timestamptz DEFAULT NULL,
    p_ooo_end timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_row public.employee_mailbox_settings%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF p_theme IS NOT NULL AND p_theme NOT IN ('light', 'dark') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_theme');
  END IF;
  IF p_language IS NOT NULL AND p_language NOT IN ('ar', 'en') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_language');
  END IF;
  IF p_font_size IS NOT NULL AND p_font_size NOT IN ('small', 'medium', 'large') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_font_size');
  END IF;
  IF p_follow_up_days IS NOT NULL AND (p_follow_up_days < 1 OR p_follow_up_days > 30) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_follow_up_days');
  END IF;
  IF p_dnd_start IS NOT NULL AND p_dnd_start !~ '^\d{2}:\d{2}(:\d{2})?$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_dnd_time');
  END IF;
  IF p_dnd_end IS NOT NULL AND p_dnd_end !~ '^\d{2}:\d{2}(:\d{2})?$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_dnd_time');
  END IF;
  INSERT INTO public.employee_mailbox_settings (mailbox_id)
    VALUES (v_mailbox_id)
  ON CONFLICT (mailbox_id) DO NOTHING;
  UPDATE public.employee_mailbox_settings SET
    signature = CASE WHEN p_signature IS NULL THEN signature
                     WHEN p_signature = '' THEN NULL ELSE p_signature END,
    follow_up_days = coalesce(p_follow_up_days, follow_up_days),
    theme = coalesce(p_theme, theme),
    language = coalesce(p_language, language),
    font_size = coalesce(p_font_size, font_size),
    notify_new_mail = coalesce(p_notify_new_mail, notify_new_mail),
    notify_browser = coalesce(p_notify_browser, notify_browser),
    dnd_enabled = coalesce(p_dnd_enabled, dnd_enabled),
    dnd_start = CASE WHEN p_dnd_start IS NULL THEN dnd_start
                     WHEN p_dnd_start = '' THEN NULL ELSE p_dnd_start::time END,
    dnd_end = CASE WHEN p_dnd_end IS NULL THEN dnd_end
                   WHEN p_dnd_end = '' THEN NULL ELSE p_dnd_end::time END,
    confirm_before_send = coalesce(p_confirm_before_send, confirm_before_send),
    track_opens = coalesce(p_track_opens, track_opens),
    ooo_enabled = coalesce(p_ooo_enabled, ooo_enabled),
    ooo_message = CASE WHEN p_ooo_message IS NULL THEN ooo_message
                       WHEN p_ooo_message = '' THEN NULL ELSE p_ooo_message END,
    ooo_start = coalesce(p_ooo_start, ooo_start),
    ooo_end = coalesce(p_ooo_end, ooo_end),
    updated_at = now()
   WHERE mailbox_id = v_mailbox_id
  RETURNING * INTO v_row;
  RETURN public.employee_mailbox_get_settings(p_token_hash);
END $$;

-- ── الإرسال المجدول ──────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_schedule_send(
    p_token_hash text, p_to_email text, p_cc jsonb, p_bcc jsonb,
    p_subject text, p_body_html text, p_body_text text, p_send_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_to text;
  v_addr text;
  v_row public.employee_mailbox_scheduled%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_to := lower(btrim(coalesce(p_to_email, '')));
  IF v_to !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_to_email');
  END IF;
  FOR v_addr IN SELECT * FROM jsonb_array_elements_text(coalesce(p_cc, '[]'::jsonb)) LOOP
    IF lower(btrim(v_addr)) !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_cc');
    END IF;
  END LOOP;
  FOR v_addr IN SELECT * FROM jsonb_array_elements_text(coalesce(p_bcc, '[]'::jsonb)) LOOP
    IF lower(btrim(v_addr)) !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_bcc');
    END IF;
  END LOOP;
  IF btrim(coalesce(p_subject, '')) = '' OR char_length(p_subject) > 998 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_subject');
  END IF;
  IF btrim(coalesce(p_body_text, '')) = '' AND btrim(coalesce(p_body_html, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'missing_body');
  END IF;
  IF p_send_at IS NULL OR p_send_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_send_at');
  END IF;
  INSERT INTO public.employee_mailbox_scheduled
      (mailbox_id, to_email, cc, bcc, subject, body_html, body_text, send_at)
    VALUES (v_mailbox_id, v_to, coalesce(p_cc, '[]'::jsonb), coalesce(p_bcc, '[]'::jsonb),
            p_subject, p_body_html, p_body_text, p_send_at)
    RETURNING * INTO v_row;
  RETURN jsonb_build_object('ok', true, 'scheduled',
    jsonb_build_object('id', v_row.id, 'to_email', v_row.to_email,
      'cc', v_row.cc, 'bcc', v_row.bcc, 'subject', v_row.subject,
      'send_at', v_row.send_at, 'status', v_row.status,
      'created_at', v_row.created_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_scheduled(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'scheduled',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'to_email', to_email, 'cc', cc, 'bcc', bcc,
        'subject', subject, 'send_at', send_at, 'status', status,
        'created_at', created_at, 'sent_at', sent_at, 'error_message', error_message)
        ORDER BY send_at ASC)
      FROM public.employee_mailbox_scheduled WHERE mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_cancel_scheduled(
    p_token_hash text, p_scheduled_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_status text;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  SELECT status INTO v_status FROM public.employee_mailbox_scheduled
   WHERE id = p_scheduled_id AND mailbox_id = v_mailbox_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF v_status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_pending');
  END IF;
  UPDATE public.employee_mailbox_scheduled SET status = 'cancelled'
   WHERE id = p_scheduled_id;
  RETURN jsonb_build_object('ok', true, 'cancelled', true);
END $$;

-- ── إكمال المستلمين + مسح «يحتاج رد» + عناوين التحويل ───────────────────
-- الاقتراحات من سجل الصادر (to_email) وحده: cc/bcc لا تُخزَّن في
-- mailbox_emails (بلا عمود لها)، فلا تظهر في الاقتراحات — قيد مسجَّل.

CREATE OR REPLACE FUNCTION public.employee_mailbox_suggest_recipients(
    p_token_hash text, p_prefix text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_prefix text;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_prefix := lower(btrim(coalesce(p_prefix, '')));
  IF char_length(v_prefix) < 2 THEN
    RETURN jsonb_build_object('ok', true, 'suggestions', '[]'::jsonb);
  END IF;
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = v_mailbox_id;
  RETURN jsonb_build_object('ok', true, 'suggestions',
    coalesce((SELECT jsonb_agg(jsonb_build_object('email', to_email, 'count', n)
          ORDER BY n DESC, to_email ASC)
      FROM (SELECT lower(to_email) AS to_email, count(*) AS n
              FROM public.mailbox_emails
             WHERE direction = 'outbound' AND from_email = v_email
               AND lower(to_email) LIKE v_prefix || '%'
             GROUP BY lower(to_email) ORDER BY n DESC, lower(to_email) ASC LIMIT 5) s),
      '[]'::jsonb));
END $$;

-- مسح «يحتاج رد» عن محادثة بعد رد الموظف فيها (يناديها mailbox-api
-- بعد نجاح الإرسال). موضوع فارغ = بلا محادثة، فلا شيء يُمسَح.
CREATE OR REPLACE FUNCTION public.employee_mailbox_clear_needs_reply(
    p_token_hash text, p_subject text, p_other_party text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_key text;
  v_n integer := 0;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF public.employee_mailbox_normalize_subject(p_subject) = '' THEN
    RETURN jsonb_build_object('ok', true, 'cleared', 0);
  END IF;
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = v_mailbox_id;
  v_key := public.employee_mailbox_thread_key(
    NULL, p_subject, 'inbound', p_other_party, v_email);
  UPDATE public.employee_mailbox_labels l SET needs_reply = false, updated_at = now()
   WHERE l.mailbox_id = v_mailbox_id AND l.needs_reply
     AND l.message_id IN (
       SELECT m.id FROM public.mailbox_emails m
        WHERE m.direction = 'inbound' AND m.to_email = v_email
          AND public.employee_mailbox_thread_key(
                m.id, m.subject, m.direction, m.from_email, m.to_email) = v_key);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'cleared', v_n);
END $$;

-- عناوين التحويل: الصناديق النشطة (عناوين وأسماء فقط — بلا كلمات مرور
-- أو جلسات)؛ وصندوق الموظف نفسه مستثنًى (لا تحويل للنفس).
CREATE OR REPLACE FUNCTION public.employee_mailbox_list_mailbox_addresses(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'addresses',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'email', email, 'display_name', display_name) ORDER BY email ASC)
      FROM public.employee_mailboxes
     WHERE status = 'active' AND id <> v_mailbox_id),
      '[]'::jsonb));
END $$;

-- ── تحويل لتذكرة ─────────────────────────────────────────────────────────
-- قيد حي موثَّق (قراءة 2026-12-07): tickets.user_id NOT NULL مع FK إلى
-- auth.users وprofiles، وscope CHECK ('company'|'mad3oom_support') مع
-- scope='company' ⟺ company_id NOT NULL. المرسل الخارجي ليس مستخدم
-- منصة، فالمالك هو created_by الصندوق (الأدمن المنشئ)؛ وscope دائمًا
-- 'mad3oom_support' (بلا company_id). source='employee_mailbox' و
-- source_ref=معرّف الرسالة، وcontact_info=بريد المرسل.
-- التكرار يعيد التذكرة نفسها (بلا تذكرة ثانية) عبر labels.ticket_id.

CREATE OR REPLACE FUNCTION public.employee_mailbox_convert_to_ticket(
    p_token_hash text, p_message_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox public.employee_mailboxes%ROWTYPE;
  v_msg public.mailbox_emails%ROWTYPE;
  v_label public.employee_mailbox_labels%ROWTYPE;
  v_ticket_id uuid;
  v_ticket_number bigint;
BEGIN
  v_mailbox.id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  SELECT * INTO v_mailbox FROM public.employee_mailboxes WHERE id = v_mailbox.id;
  SELECT * INTO v_msg FROM public.mailbox_emails WHERE id = p_message_id
    AND direction = 'inbound' AND to_email = v_mailbox.email;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  SELECT * INTO v_label FROM public.employee_mailbox_labels
   WHERE mailbox_id = v_mailbox.id AND message_id = p_message_id;
  IF v_label.ticket_id IS NOT NULL THEN
    SELECT ticket_number INTO v_ticket_number FROM public.tickets WHERE id = v_label.ticket_id;
    RETURN jsonb_build_object('ok', true, 'ticket_id', v_label.ticket_id,
      'ticket_number', v_ticket_number, 'already', true);
  END IF;
  IF v_mailbox.created_by IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_ticket_owner');
  END IF;
  BEGIN
    INSERT INTO public.tickets
        (user_id, title, description, status, priority, ticket_type,
         scope, company_id, source, source_ref, contact_info)
      VALUES (v_mailbox.created_by,
              left(coalesce(nullif(btrim(v_msg.subject), ''), '(بدون عنوان)'), 500),
              coalesce(nullif(btrim(v_msg.text_body), ''),
                       nullif(btrim(v_msg.subject), ''), '(بدون نص)'),
              'open', 'medium', 'problem',
              'mad3oom_support', NULL, 'employee_mailbox',
              p_message_id::text,
              public.employee_mailbox_sender_address(v_msg.from_email))
      RETURNING id, ticket_number INTO v_ticket_id, v_ticket_number;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_ticket_owner');
  END;
  PERFORM public.employee_mailbox_upsert_label(
    v_mailbox.id, p_message_id, NULL, NULL, NULL, NULL, 'keep', NULL,
    NULL, false, NULL, NULL, NULL, false, NULL, NULL, v_ticket_id, NULL);
  RETURN jsonb_build_object('ok', true, 'ticket_id', v_ticket_id,
    'ticket_number', v_ticket_number, 'already', false);
END $$;

-- ── تذكير المتابعة ───────────────────────────────────────────────────────
-- محادثات آخر رسالة فيها صادر من الموظف (بلا رد وارد بعدها) وعمر آخر
-- صادر >= follow_up_days من الإعدادات (افتراضي 3). محسوبة لا مخزَّنة.

CREATE OR REPLACE FUNCTION public.employee_mailbox_get_follow_ups(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_days integer := 3;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = v_mailbox_id;
  SELECT coalesce(follow_up_days, 3) INTO v_days
    FROM public.employee_mailbox_settings WHERE mailbox_id = v_mailbox_id;
  RETURN jsonb_build_object('ok', true, 'follow_ups',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'thread_key', thread_key, 'subject', subject, 'other_party', other_party,
        'sent_at', sent_at, 'days_waiting', days_waiting, 'latest_id', latest_id)
        ORDER BY days_waiting DESC, sent_at ASC)
      FROM (
        SELECT thread_key,
               (array_agg(subject ORDER BY created_at DESC, id DESC))[1] AS subject,
               (array_agg(CASE WHEN direction = 'inbound' THEN from_email ELSE to_email END
                 ORDER BY created_at DESC, id DESC))[1] AS other_party,
               max(created_at) AS sent_at,
               floor(extract(epoch FROM (now() - max(created_at))) / 86400)::integer AS days_waiting,
               (array_agg(id ORDER BY created_at DESC, id DESC))[1] AS latest_id
          FROM (
            SELECT m.*,
                   public.employee_mailbox_thread_key(m.id, m.subject, m.direction, m.from_email, m.to_email) AS thread_key
              FROM public.mailbox_emails m
             WHERE ((m.direction = 'inbound' AND m.to_email = v_email)
                 OR (m.direction = 'outbound' AND m.from_email = v_email))
          ) owned
         GROUP BY thread_key
        HAVING (array_agg(direction ORDER BY created_at DESC, id DESC))[1] = 'outbound'
           AND max(created_at) <= now() - (v_days || ' days')::interval
      ) f),
      '[]'::jsonb));
END $$;

-- ── تطهير السلة (للمرسِل فقط — بلا جلسة) ─────────────────────────────────
-- يحذف صفوف التسميات المسلة منذ أكثر من 30 يومًا؛ صف mailbox_emails
-- لا يُمسّ أبدًا. النداء من mailbox-scheduled-dispatch وحدها.

CREATE OR REPLACE FUNCTION public.employee_mailbox_purge_trash()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n integer;
BEGIN
  DELETE FROM public.employee_mailbox_labels
   WHERE is_trashed AND trashed_at < now() - interval '30 days';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'deleted', v_n);
END $$;

-- ── قائمة الحظر والمرسلون المميزون ───────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_blocklist(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'blocklist',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'sender', sender, 'created_at', created_at) ORDER BY created_at ASC)
      FROM public.employee_mailbox_blocklist WHERE mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_add_blocklist(
    p_token_hash text, p_sender text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_sender text;
  v_row public.employee_mailbox_blocklist%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_sender := lower(btrim(coalesce(p_sender, '')));
  IF v_sender !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_sender');
  END IF;
  BEGIN
    INSERT INTO public.employee_mailbox_blocklist (mailbox_id, sender)
      VALUES (v_mailbox_id, v_sender) RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_exists');
  END;
  RETURN jsonb_build_object('ok', true, 'blocklist',
    jsonb_build_object('id', v_row.id, 'sender', v_row.sender, 'created_at', v_row.created_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_remove_blocklist(
    p_token_hash text, p_blocklist_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_deleted integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_blocklist
   WHERE id = p_blocklist_id AND mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'deleted', true);
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_vip_senders(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'vip_senders',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'sender', sender, 'created_at', created_at) ORDER BY created_at ASC)
      FROM public.employee_mailbox_vip_senders WHERE mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_add_vip_sender(
    p_token_hash text, p_sender text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_sender text;
  v_row public.employee_mailbox_vip_senders%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_sender := lower(btrim(coalesce(p_sender, '')));
  IF v_sender !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_sender');
  END IF;
  BEGIN
    INSERT INTO public.employee_mailbox_vip_senders (mailbox_id, sender)
      VALUES (v_mailbox_id, v_sender) RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_exists');
  END;
  RETURN jsonb_build_object('ok', true, 'vip_sender',
    jsonb_build_object('id', v_row.id, 'sender', v_row.sender, 'created_at', v_row.created_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_remove_vip_sender(
    p_token_hash text, p_vip_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_deleted integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_vip_senders
   WHERE id = p_vip_id AND mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'deleted', true);
END $$;

-- ── الإبلاغ عن تصيّد ─────────────────────────────────────────────────────
-- يضع العلم + السبام + صف البلاغ (مرة واحدة لكل رسالة).

CREATE OR REPLACE FUNCTION public.employee_mailbox_report_phishing(
    p_token_hash text, p_message_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_already boolean := false;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF NOT public.employee_mailbox_upsert_label(v_mailbox_id, p_message_id,
      true, NULL, NULL, NULL, 'keep', NULL,
      NULL, false, NULL, NULL, NULL, false, NULL, true, NULL, NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.employee_mailbox_phishing_reports
                  WHERE mailbox_id = v_mailbox_id AND message_id = p_message_id)
    INTO v_already;
  INSERT INTO public.employee_mailbox_phishing_reports (mailbox_id, message_id)
    VALUES (v_mailbox_id, p_message_id)
  ON CONFLICT (mailbox_id, message_id) DO NOTHING;
  RETURN jsonb_build_object('ok', true, 'reported', true, 'already', v_already);
END $$;

-- ── TOTP (مصادقة ثنائية) ─────────────────────────────────────────────────
-- الخوارزمية في كود الدالة (supabase/functions/_shared/mailbox-totp.js —
-- منسوخة من verify-2fa في المنصة: HMAC-SHA1، خطوة 30 ثانية، نافذة ±1)؛
-- وRPCs هنا تخزّن السر وتتحقق من الجلسة/التحدي فقط. السر يُعاد إلى
-- دالة Edge وحدها (service_role) — لا يصل المتصفح أبدًا.
-- الدخول: mailbox-login ينادي verify_password أولًا (بلا إنشاء جلسة)؛
-- وإن كان TOTP مفعَّلًا ينشئ تحديًا 5 دقائق، وبعد التحقق من الرمز ينادي
-- employee_mailbox_login الأساسي لإصدار الجلسة. بلا TOTP يسلك المسار
-- القديم كما هو.

CREATE OR REPLACE FUNCTION public.employee_mailbox_totp_setup(
    p_token_hash text, p_secret text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF btrim(coalesce(p_secret, '')) !~ '^[A-Z2-7]{16,64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_secret');
  END IF;
  INSERT INTO public.employee_mailbox_totp (mailbox_id, secret, enabled)
    VALUES (v_mailbox_id, upper(btrim(p_secret)), false)
  ON CONFLICT (mailbox_id) DO UPDATE
    SET secret = EXCLUDED.secret, enabled = false, created_at = now();
  RETURN jsonb_build_object('ok', true, 'enabled', false);
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_totp_secret(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_row public.employee_mailbox_totp%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  SELECT * INTO v_row FROM public.employee_mailbox_totp WHERE mailbox_id = v_mailbox_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_setup');
  END IF;
  RETURN jsonb_build_object('ok', true, 'secret', v_row.secret, 'enabled', v_row.enabled);
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_totp_enable(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_n integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  UPDATE public.employee_mailbox_totp SET enabled = true WHERE mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_setup');
  END IF;
  RETURN jsonb_build_object('ok', true, 'enabled', true);
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_totp_disable(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_n integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  UPDATE public.employee_mailbox_totp SET enabled = false WHERE mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_setup');
  END IF;
  RETURN jsonb_build_object('ok', true, 'enabled', false);
END $$;

-- فحص كلمة المرور بلا إنشاء جلسة (لخطوة TOTP الأولى) — يطابق منطق
-- employee_mailbox_login الأساسي (قفل 5/15 دقيقة، bcrypt عبر
-- extensions.crypt، تسجيل المحاولة) لكنه يعيد mailbox_id + totp_enabled.
CREATE OR REPLACE FUNCTION public.employee_mailbox_verify_password(
    p_email text, p_password text, p_ip_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox public.employee_mailboxes%ROWTYPE;
  v_hash text;
  v_failed integer;
  v_ok boolean := false;
  v_totp boolean := false;
BEGIN
  SELECT * INTO v_mailbox FROM public.employee_mailboxes
   WHERE email = lower(btrim(coalesce(p_email, '')));
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  SELECT count(*) INTO v_failed
    FROM public.employee_mailbox_login_attempts
   WHERE mailbox_id = v_mailbox.id AND success = false
     AND attempted_at > now() - interval '15 minutes';
  IF v_failed >= 5 THEN
    RETURN jsonb_build_object('ok', false, 'locked', true);
  END IF;
  IF v_mailbox.status <> 'active' THEN
    INSERT INTO public.employee_mailbox_login_attempts (mailbox_id, success, ip_hash)
      VALUES (v_mailbox.id, false, p_ip_hash);
    RETURN jsonb_build_object('ok', false);
  END IF;
  SELECT password_hash INTO v_hash
    FROM public.employee_mailbox_credentials WHERE mailbox_id = v_mailbox.id;
  IF v_hash IS NOT NULL
     AND public.employee_mailbox_password_ok(p_password)
     AND extensions.crypt(p_password, v_hash) = v_hash THEN
    v_ok := true;
  END IF;
  INSERT INTO public.employee_mailbox_login_attempts (mailbox_id, success, ip_hash)
    VALUES (v_mailbox.id, v_ok, p_ip_hash);
  IF NOT v_ok THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  SELECT coalesce(enabled, false) INTO v_totp
    FROM public.employee_mailbox_totp WHERE mailbox_id = v_mailbox.id;
  RETURN jsonb_build_object('ok', true, 'mailbox_id', v_mailbox.id,
    'email', v_mailbox.email, 'display_name', v_mailbox.display_name,
    'totp_enabled', coalesce(v_totp, false));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_totp_challenge_create(
    p_mailbox_id uuid, p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.employee_mailboxes WHERE id = p_mailbox_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  INSERT INTO public.employee_mailbox_totp_challenges (mailbox_id, token_hash, expires_at)
    VALUES (p_mailbox_id, p_token_hash, now() + interval '5 minutes');
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_totp_challenge_verify(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ch public.employee_mailbox_totp_challenges%ROWTYPE;
  v_row public.employee_mailbox_totp%ROWTYPE;
BEGIN
  SELECT * INTO v_ch FROM public.employee_mailbox_totp_challenges
   WHERE token_hash = p_token_hash AND NOT used AND expires_at > now();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_challenge');
  END IF;
  UPDATE public.employee_mailbox_totp_challenges SET used = true WHERE id = v_ch.id;
  SELECT * INTO v_row FROM public.employee_mailbox_totp WHERE mailbox_id = v_ch.mailbox_id;
  IF NOT FOUND OR NOT v_row.enabled THEN
    RETURN jsonb_build_object('ok', false, 'error', 'totp_not_enabled');
  END IF;
  RETURN jsonb_build_object('ok', true, 'mailbox_id', v_ch.mailbox_id,
    'secret', v_row.secret);
END $$;

-- إصدار جلسة بعد تحقق كامل (كلمة مرور + TOTP إن وُجد) — يناديها
-- mailbox-login وحدها بعد verify_password وتحدٍّ موثَّق؛ لا تتحقق من
-- كلمة مرور هنا. بلا جلسة صادرة لا دخول.
CREATE OR REPLACE FUNCTION public.employee_mailbox_issue_session(
    p_mailbox_id uuid, p_token_hash text, p_expires_at timestamptz, p_ip_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox public.employee_mailboxes%ROWTYPE;
BEGIN
  SELECT * INTO v_mailbox FROM public.employee_mailboxes WHERE id = p_mailbox_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  IF v_mailbox.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_active');
  END IF;
  INSERT INTO public.employee_mailbox_sessions (mailbox_id, token_hash, expires_at)
    VALUES (p_mailbox_id, p_token_hash, p_expires_at);
  UPDATE public.employee_mailboxes SET last_login_at = now() WHERE id = p_mailbox_id;
  RETURN jsonb_build_object('ok', true, 'mailbox_id', v_mailbox.id,
    'email', v_mailbox.email, 'display_name', v_mailbox.display_name);
END $$;

-- ── الجلسات النشطة ───────────────────────────────────────────────────────
-- جدول employee_mailbox_sessions الأساسي بلا أعمدة جهاز/IP (created_at
-- وlast_used_at وexpires_at فقط) — فالصفحة تعرض هذه لا أكثر.

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_sessions(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'sessions',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'created_at', created_at, 'last_used_at', last_used_at,
        'expires_at', expires_at, 'is_current', (token_hash = p_token_hash))
        ORDER BY created_at DESC)
      FROM public.employee_mailbox_sessions WHERE mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_revoke_session_by_id(
    p_token_hash text, p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_deleted integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_sessions
   WHERE id = p_session_id AND mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'deleted', true);
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_revoke_all_sessions(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_n integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_sessions WHERE mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'revoked', v_n);
END $$;

-- ── عمليات بحث محفوظة ────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_saved_searches(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  RETURN jsonb_build_object('ok', true, 'saved_searches',
    coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'query', query, 'created_at', created_at)
        ORDER BY created_at ASC)
      FROM public.employee_mailbox_saved_searches WHERE mailbox_id = v_mailbox_id),
      '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_create_saved_search(
    p_token_hash text, p_name text, p_query jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_name text;
  v_row public.employee_mailbox_saved_searches%ROWTYPE;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  v_name := btrim(coalesce(p_name, ''));
  IF v_name = '' OR char_length(v_name) > 60 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_name');
  END IF;
  IF jsonb_typeof(coalesce(p_query, '{}'::jsonb)) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_query');
  END IF;
  BEGIN
    INSERT INTO public.employee_mailbox_saved_searches (mailbox_id, name, query)
      VALUES (v_mailbox_id, v_name, coalesce(p_query, '{}'::jsonb)) RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_exists');
  END;
  RETURN jsonb_build_object('ok', true, 'saved_search',
    jsonb_build_object('id', v_row.id, 'name', v_row.name, 'query', v_row.query,
      'created_at', v_row.created_at));
END $$;

CREATE OR REPLACE FUNCTION public.employee_mailbox_delete_saved_search(
    p_token_hash text, p_saved_search_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_deleted integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  DELETE FROM public.employee_mailbox_saved_searches
   WHERE id = p_saved_search_id AND mailbox_id = v_mailbox_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'deleted', true);
END $$;

-- ── المنح: mailbox-api وحدها (service_role) — بلا PostgREST مباشر ─────────
-- والمساعدات الداخلية بلا منح إطلاقًا (تُستدعى من دوال DEFINER فقط،
-- وتعمل بصلاحيات مالكها؛ وبلا REVOKE كان upsert_label قابلًا للنداء
-- المباشر بمعرّف صندوق عشوائي).

REVOKE ALL ON FUNCTION public.employee_mailbox_session_mailbox(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_sender_address(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_normalize_subject(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_thread_key(uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_rule_condition_matches(text, text, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_rule_conditions_match(jsonb, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_upsert_label(uuid, uuid, boolean, boolean, boolean, uuid, text, boolean, timestamptz, boolean, boolean, boolean, text, boolean, boolean, boolean, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_apply_sender_rules() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_categories(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_create_category(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_rename_category(text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_delete_category(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_rules(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_create_rule(text, text, text, uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_delete_rule(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_set_label(text, uuid, boolean, boolean, boolean, uuid, boolean, boolean, timestamptz, boolean, boolean, boolean, text, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_bulk_label(text, uuid[], text, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_emails(text, text, uuid, text, boolean, boolean, boolean, text, date, date, text, integer, integer, boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_counts(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_get_thread(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_save_draft(text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_get_draft(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_delete_draft(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_drafts(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_templates(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_create_template(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_update_template(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_delete_template(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_get_settings(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_set_settings(text, text, integer, text, text, text, boolean, boolean, boolean, text, text, boolean, boolean, boolean, text, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_schedule_send(text, text, jsonb, jsonb, text, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_scheduled(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_cancel_scheduled(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_suggest_recipients(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_clear_needs_reply(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_mailbox_addresses(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_convert_to_ticket(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_get_follow_ups(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_purge_trash() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_blocklist(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_add_blocklist(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_remove_blocklist(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_vip_senders(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_add_vip_sender(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_remove_vip_sender(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_report_phishing(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_totp_setup(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_totp_secret(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_totp_enable(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_totp_disable(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_verify_password(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_totp_challenge_create(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_totp_challenge_verify(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_issue_session(uuid, text, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_sessions(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_revoke_session_by_id(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_revoke_all_sessions(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_list_saved_searches(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_create_saved_search(text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_mailbox_delete_saved_search(text, uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_categories(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_create_category(text, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_rename_category(text, uuid, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_delete_category(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_rules(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_create_rule(text, text, text, uuid, jsonb, jsonb) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_delete_rule(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_set_label(text, uuid, boolean, boolean, boolean, uuid, boolean, boolean, timestamptz, boolean, boolean, boolean, text, boolean, boolean) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_bulk_label(text, uuid[], text, uuid, timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_emails(text, text, uuid, text, boolean, boolean, boolean, text, date, date, text, integer, integer, boolean, boolean) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_counts(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_get_thread(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_save_draft(text, text, text, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_get_draft(text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_delete_draft(text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_drafts(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_templates(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_create_template(text, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_update_template(text, uuid, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_delete_template(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_get_settings(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_set_settings(text, text, integer, text, text, text, boolean, boolean, boolean, text, text, boolean, boolean, boolean, text, timestamptz, timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_schedule_send(text, text, jsonb, jsonb, text, text, text, timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_scheduled(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_cancel_scheduled(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_suggest_recipients(text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_clear_needs_reply(text, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_mailbox_addresses(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_convert_to_ticket(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_get_follow_ups(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_purge_trash() TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_blocklist(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_add_blocklist(text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_remove_blocklist(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_vip_senders(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_add_vip_sender(text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_remove_vip_sender(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_report_phishing(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_totp_setup(text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_totp_secret(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_totp_enable(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_totp_disable(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_verify_password(text, text, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_totp_challenge_create(uuid, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_totp_challenge_verify(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_issue_session(uuid, text, timestamptz, text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_sessions(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_revoke_session_by_id(text, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_revoke_all_sessions(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_list_saved_searches(text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_create_saved_search(text, text, jsonb) TO service_role;
    GRANT EXECUTE ON FUNCTION public.employee_mailbox_delete_saved_search(text, uuid) TO service_role;
  END IF;
END $$;

COMMENT ON TABLE public.employee_mailbox_categories IS
  '20261207030000: تصنيفات بريد موظف (لكل صندوق) — RLS بلا سياسات (service_role / SECURITY DEFINER فقط).';
COMMENT ON TABLE public.employee_mailbox_rules IS
  '20261207030000: قواعد مرسلين (لكل صندوق) — يطبّقها مشغّل الوصول عند الإدراج.';
COMMENT ON TABLE public.employee_mailbox_labels IS
  '20261207030000: تسميات رسائل (سبام/مهم/غير هام/أرشيف/تصنيف) لكل صندوق — بلا أعمدة في mailbox_emails.';
COMMENT ON TABLE public.employee_mailbox_drafts IS
  '20261207030000: مسودات بريد موظف (لكل صندوق) — حفظ خادم الطرف، draft_key = new أو reply:<message_id>.';
COMMENT ON FUNCTION public.employee_mailbox_apply_sender_rules() IS
  '20261207030000: مشغّل AFTER INSERT على mailbox_emails — أقدم قاعدة مطابقة تفوز؛ لا يكسر الاستقبال أبدًا.';
COMMENT ON FUNCTION public.employee_mailbox_list_emails(text, text, uuid, text, boolean, boolean, boolean, text, date, date, text, integer, integer, boolean, boolean) IS
  '20261207030000: قائمة محادثات (صف لكل thread: موضوع مطبَّع + طرف آخر) — بحث خادم الطرف (الموضوع والمرسل والمستلم وtext_body عبر ILIKE؛ html_body لا يُبحَث) — مجلدات وفلاتر وترتيب وترقيم.';
COMMENT ON FUNCTION public.employee_mailbox_counts(text) IS
  '20261207030000: عدّادات لوحة الموظف لكل مجلد وتصنيف — السبام والأرشيف مستثنيان من عدّادات الوارد.';
COMMENT ON FUNCTION public.employee_mailbox_get_thread(text, uuid) IS
  '20261207030000: محادثة كاملة زمنيًا + تعليم واردها كمقروء (تختفي علامة رد جديد).';
COMMENT ON FUNCTION public.employee_mailbox_normalize_subject(text) IS
  '20261207030000: تطبيع الموضوع لمفتاح المحادثة (إزالة بادئات الرد/التحويل، تقليص الفراغات، تصغير).';
