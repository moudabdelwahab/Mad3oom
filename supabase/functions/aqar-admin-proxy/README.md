# aqar-admin-proxy — وسيط إداري بين صفحة عقار في مدعوم ومشروع عقار

تعمل على مشروع مدعوم. تقرأ مشروع عقار بمفتاح الخدمة المخزّن سرًا
على مشروع مدعوم (`AQAR_URL` + `AQAR_SERVICE_ROLE_KEY`) — لا تُقرأ
قيمهما أبدًا خارج الدالة، ولا يصل أي سرّ إلى المتصفح.

## العقد (المصدر الحاكم: `utils/aqar-admin.js` في ريبو الواتساب)

`POST {action, ...params}` + توكن أدمن مدعوم في الترويسة.
الردّ `{ok:true, data}` أو `{ok:false, error, reason}`.

| الإجراء | المعاملات | الردّ (`data`) |
|---|---|---|
| `overview` | — | شكل admin-api (`system_status`/`services`/`rates`/`tables`…) + `customers[]` (الشقق/المستأجرون/المدفوعات/الصحّة لكل مالك) + `consumption` (30 يومًا لكل قناة) + `billing` (وضع الفوترة + وسيلة دفع Meta لكل قناة) + `health` (مؤشر صحة الـ dispatch: `status` الصريحة (operational/degraded/down/unknown) + عمق الطابور + آخر إرسال ناجح + آخر خطأ مختصر ومنظَّف + مرسل/متخطّى/فاشل آخر 30 يومًا + `due_apartments` + `all_paid` + `next_due_date` — المتعذّر ⇒ `null` مع سبب صريح في `health.notes`) |
| `provision` | `platform_user_id`, `phone_number_id` | `{result: provisioned\|already_active\|not_owned\|store_failed\|error, key_last4, client_id, phone_number_id}` — مفتاح التزويد الكامل لا يُرجَع أبدًا — **أدمن رئيسي فقط** (البند 30، الجولة 2: `is_main_admin()` وحدها، والدعم لا يكفي) |
| `revoke` | `platform_user_id`, `phone_number_id` | `{revoked_keys, phone_number_id}` — **أدمن رئيسي فقط** (البند 30، الجولة 2) |
| `settings_get` | `platform_user_id` | `{settings, channels}` — الإعدادات مقتصرة على الحقول التي تقرؤها الصفحة |
| `settings_update` | `platform_user_id`, `patch` | `{settings}` — تحقق خادميّ قبل الحفظ، وتدقيق في `aqar_admin_audit_log` |
| `payment_report` (25) | `button_payload` (`PAY_CONFIRM:<outbox_id>`) أو `outbox_id`، و`note` اختياري | `{duplicate, payment_record_id, amount, currency, period, status:'detected', tenant_name, apartment_number, phone_masked, requires_owner_confirmation:true, reply_text}` — بلاغ `detected` فقط، لا تأكيد تلقائي أبدًا؛ ضغطة ثانية تُعيد البلاغ نفسه (`duplicate:true`) |
| `rent_status` (26) | `phone` + `platform_user_id` (مالك رقم الواتساب على مدعوم) | `{tenant_name, phone_masked, apartment_number, address, monthly_rent, collection_rate, collected_amount, due_day, next_due_at, rent_status, rent_status_label, is_paid, amount_due, summary, reply_text}` — ملخّص جاهز للرد الآلي |

التفعيل/التعطيل وتبديل القالب **لا** يمران من هنا: الصفحة تنادي
`aqar_set_enabled` و`integration_template_upsert` مباشرةً، وهما
يفحصان الأدمن بنفسهما.

الحمولة تُحلّ من صف `automation_outbox` وحده (المالك + `tenant_phone`
من الحمولة، أو `entity_id` إن كان الكيان مستأجرًا)؛ أي غموض (مستأجران
على آخر 8 أرقام، شقة مفقودة، حمولة بلا هاتف) ⇒ خطأ صريح 422 لا تخمين.
المبلغ من `collected_amount` في الحمولة وإلا من صيغة التحصيل
(الإيجار × نسبة التحصيل، الافتراضي 100). المطابقة على آخر 8 أرقام
والملخّص والصياغة مرايا حرفية لـ aqar-api في ريبو التطبيق
(`getRentStatus` / `reportPayment`).

## مسار الردّ الآلي (25/26/28)

عقدة `action.aqar_proxy_call` في wf-executor (لا `action.api_request`
العامة — تبقى معطّلة بلا handler): تستدعي أحد الفعلين أعلاه بـ JWT
جلسة موظف مدعوم، وتعيد مخرجات `aqar.*` (منها `aqar.reply_text`)
لعقدة `send_whatsapp` التالية. تشغيل بلا JWT (السرّ الداخلي) يفشل
مغلقًا قبل النداء. نافذة الـ 24 ساعة (28) تُفحص خادميًا في
wf-executor قبل أي نص حر — نفس قاعدة ويبهوك الواتساب (آخر واردة في
`messages` خلال 24 ساعة)؛ خارج النافذة: قالب البديل (`fallback_template`
في إعداد العقدة) أو تخطٍّ مسجل (`whatsapp.skipped`)، ورفض 131047
المتبقي يُعاد بقالب البديل مرة واحدة — لا خطأ ميتا خام أبدًا.

نصوص الردود المقترحة للمستأجر (تحتاج موافقة محمود قبل الاستخدام الحي):
- بلاغ دفع جديد: «تم تسجيل بلاغك بتحويل مبلغ {amount} ج.م عن شقة {n}، وسيراجعه المالك ويؤكّده. شكرًا لك.»
- ضغطة مكررة: «بلاغك مسجَّل بالفعل وسيراجعه المالك ويؤكّده — لا حاجة لإعادة الضغط.»
- حالة إيجار: ملخّص aqar-api نفسه — «إيجار شقة {n} مسدَّد بالكامل. شكرًا لالتزامك.» أو «إيجار شقة {n} بمبلغ {due} ج.م مستحق/متأخر، ويوم الاستحقاق {d} من كل شهر.»

## أفعال v2 (عقد `docs/aqar-proxy-contract-v2.md` في ريبو الواتساب)

كلها خلف حارس v1 نفسه (أدمن مدعوم فقط)؛ الاستثناء الوحيد (البند 30،
الجولة 2): `provision` و`revoke` أدمن رئيسي فقط.

| الإجراء | المعاملات | الردّ (`data`) |
|---|---|---|
| `kpis` | `platform_user_id`, `period` (7d/30d/90d/12m/all — افتراضي 30d) | `{total_apartments, occupied_apartments, total_tenants, collected_amount, due_amount, overdue_count, collection_rate: null, achievement_rate, sent_30d, failed_30d}` — `due_amount` = إيجار الشقق غير المدفوعة؛ `overdue_count` = غير مدفوعة وتجاوزت يوم استحقاق هذا الشهر (بتقويم القاهرة)؛ `achievement_rate` = المحصَّل ÷ المستحق (نسبة مئوية بمنزلة عشرية واحدة؛ `null` عند المستحق صفر — البند 7(د))؛ `collection_rate` يبقى `null` لأن العمولة قيمة لكل شقة (في `apartment_detail`) لا إجماليًا مجمَّعًا؛ `sent_30d`/`failed_30d` يغطيان نافذة الفترة المطلوبة (الاسمان تاريخيان من العقد)؛ `12m` = 365 يومًا و`all` = كل الفترات بلا نافذة |
| `apartment_detail` | `platform_user_id`, `apartment_id` | الشقة + `collection_rate` (عمولة التحصيل % لهذه الشقة — البند 7) + `tenants[]` (مقنّعة) + `payments[]` (آخر 10) — **لا حالة ربط واتساب في `tenants[]` بعد**: الفعل لا يقرأ ربطًا (لا جدول `tenant_whatsapp_links` حيًا في مشروع عقار) فالصفحة تعرض «—» حتى متابعة منفصلة |
| `apartment_set_rate` | `platform_user_id`, `apartment_id`, `collection_rate` (0–100، رقم أو نصّ رقمي) | `{id, apartment_id, collection_rate, monthly_rent, commission_amount}` — يكتب عمولة التحصيل % للشقة (مالكها فقط) في `aqar.apartments.collection_rate` (`numeric(5,2)`، قيد 0–100)؛ `commission_amount` = الإيجار × النسبة ÷ 100 للعرض فقط؛ التغيير يُدقَّق (`aqar.apartment.rate_updated` بالقيمة السابقة والجديدة) — البند 7(ج)، الجولة 2 |
| `tenant_detail` | `platform_user_id`, `tenant_id` | المستأجر + الشقة + `payments[]` (آخر 10) — بلا هاتف كامل ولا `national_id` |
| `payments` | `platform_user_id`, `page`, `per_page` (≤100)، `status` (اختياري) | `{rows, total, page, per_page}` |
| `outbox` | `platform_user_id`, `page`, `per_page`، `status` (اختياري: `pending` اسم مستعار لـ `queued`+`processing`) | `{rows, total, page, per_page, totals: {pending, sent, failed, skipped}}` — الصفوف بحالتها الحقيقية؛ المستلم مقنَّع من الحمولة خادميًا فقط |
| `outbox_retry` | `platform_user_id`, `outbox_id` | `{id, status: 'queued', retried: true}` — الفاشل/المتخطّى فقط، وبحد 3 محاولات |
| `outbox_skip` | `platform_user_id`, `outbox_id` | `{id, status: 'skipped', skipped: true}` — يُسجَّل السبب «تخطٍّ يدوي من الأدمن» + تدقيق |
| `payment_confirm` | `platform_user_id`, `payment_id`، `note` (اختياري) | `{id, status: 'confirmed', rent_status}` — التحديث مشروط بـ `detected`؛ الـ trigger الحيّ `payment_records_on_confirmed` يقلب الشقة `paid`؛ الملاحظة في التدقيق لا في الصف |
| `payment_reject` | `platform_user_id`, `payment_id`، `note` (اختياري) | `{id, status: 'rejected', rent_status}` — لا يغيّر `rent_status` |
| `report_monthly` | `platform_user_id`, `month` (YYYY-MM) | `{month, collected_amount, due_amount, collected_count, due_count, overdue[]}` — المحصَّل من المدفوعات المؤكدة بفترة الشهر؛ المستحق = إيجار كل الشقق |
| `tenant_statement` | `platform_user_id`, `tenant_id`، `month` (اختياري — الحالي بتقويم القاهرة) | `{tenant, apartment, month, opening_due, payments[], closing_due}` |
| `alerts_report` | `platform_user_id`, `period` (7d/30d/90d/12m/all — افتراضي 30d، نفس تحقق `kpis`) | `{by_event[], by_channel[], last_error}` — القناة من `request_payload.channel` لصفوف sent/failed (كما في الاستهلاك) |
| `aging` | `platform_user_id` | `{as_of, buckets: {'1_7': {count, amount_due}, '8_30': {…}, 'over_30': {…}}, total_overdue, total_amount_due}` — حزم تقادم الشقق غير المدفوعة بأيام مضت منذ أحدث يوم استحقاق (بتقويم القاهرة — البند 5): يوم الاستحقاق هذا الشهر إن مضى وإلا الشهر الماضي (31 يُثبَّت على أيام الشهر)؛ `amount_due` = إيجار الشقق المتأخرة في الحزمة. تعريف «متأخر» هنا أوسع من `overdue_count` في `kpis` (ذاك هذا الشهر فقط). **حدّ موثّق:** مع يوم استحقاق شهري لا تتجاوز المسافة من أحدث يوم استحقاق 30 يومًا أبدًا، فحزمة `over_30` تبقى صفرًا حتى تُضاف مرساة «متأخر منذ» (أول شهر غير مدفوع من سجل المدفوعات) — الحزمة في العقد لذلك الغرض |
| `send_test` | `platform_user_id`, `template_key`، `test_recipient` (اختياري) | `{sent, message_id, channel, template_key, recipient_masked, resolved_text, free_tier_used, free_tier_limit}` أو `{sent: false, skipped_reason}` — يرسل فقط لرقمٍ محادثتُه مفتوحة (24 ساعة) وضمن الـ 1,000 رسالة خدمة المجانية الشهرية للرقم؛ **لا مستلم افتراضي** (البند 14): غياب `test_recipient` ⇒ `skipped` صريح يسمّي المستلم المفقود، لا إرسال |
| `receipt_upload` | `platform_user_id`, `payment_id`، `file_name`، `content_type` (اختياري) | `{payment_id, upload_url, token, path, bucket, file_name, content_type, expires_in}` — يرفع المتصفح الملف مباشرة إلى `upload_url` (PUT) أو عبر `uploadToSignedUrl(path, token, file)`؛ `expires_in` هو `null` (الصلاحية افتراضية من التخزين) |
| `receipt_confirm` | `platform_user_id`, `payment_id`، `path` | `{payment_id, attachment_id, path, file_name, mime_type, size_bytes, stored: true}` — يتحقق أن الكائن رُفع فعلًا (موجود، ≤10MB، نوع مسموح) ثم يربطه بالدفعة؛ تأكيد ثانٍ يرجع الصف الموجود (`already_linked: true`) |

### انحرافات موثّقة عن العقد (مقصودة)

- حالة الطابور: العقد يكتب `pending` في مثال الرد؛ القيد الحيّ لا
  يعرف إلا `queued`/`processing`/`sent`/`failed`/`skipped` — الصفوف
  تُرجَع بحالتها الحقيقية و`pending` اسم مستعار في المرشّح
  والإجماليات فقط.
- `send_test` يرسل فعلًا عبر `whatsapp-graph-request` بتوكن المنادي
  نفسه (كما يفعل فحص الفوترة) — فالقالب يجب أن يكون لحساب المنادي
  (غير ذلك ⇒ `skipped` صريح لا إرسال من رقم آخر)؛ و`send_mode =
  disabled` ⇒ `skipped` صريح؛ و`resolved_text` محاولة best-effort
  (نص القالب غير مخزَّن في `integration_templates` — يُقرأ من Meta
  عبر `getTemplates`، و`null` عند التعذّر). **لا مستلم افتراضي
  (البند 14، الجولة 2):** غياب `test_recipient` ⇒ `skipped` صريح
  يسمّي المستلم المفقود («لا يوجد مستلم تجريبي — مرّر test_recipient
  في الطلب»)، ولا يُستخدم `collection_phone` مستلمًا أبدًا؛
  `collection_phone` يبقى متغيّر قالب فقط (يُحلّ في نص القالب إن
  وُجد في الإعدادات).
- `send_test` — حارسا محمود (2026-11-29): لا إرسال إلا (أ) لرقمٍ له
  محادثة مفتوحة مع الرقم المرسِل — آخر تفاعل وارد خلال 24 ساعة
  من `bot_user_states` (مرآة `checkConversationWindow` في ريبو
  الواتساب)؛ و(ب) ضمن الـ 1,000 رسالة خدمة المجانية الشهرية للرقم
  المرسِل — عدّاد مرآة `countOutboundServiceMessages` (صادر `text`/
  `media` مسلَّم منذ أول الشهر بتوقيت القاهرة). فشل أي تحقق ⇒
  `skipped` مغلق (لا إرسال). الرد الناجح يحمل `free_tier_used` و
  `free_tier_limit` (1000).
- `receipt_upload` / `receipt_confirm` — النقل signed URL بقرار محمود
  (2026-11-29)، لا base64. العقد كان يقبل الشكلين؛ التنفيذ اختار
  الرابط الموقَّع، فالفعل صار مرحلتين: إصدار ثم تأكيد (بدل فعل واحد
  يستقبل base64). المسار المعتمد هو ما تولّده `build_attachment_path`
  الحيّة (`<owner>/payment/<payment>/<uuid>-<name>`) — لا صيغة
  `receipts/<owner>/<payment>/<uuid>.<ext>` المختصرة؛ والباكت الحيّ
  اسمه `aqar-attachments` (بشرطات). التسجيل إدراج مباشر يعيد إنتاج
  `register_attachment` حرفيًا (نفس المسار ونفس الأعمدة و`kind =
  'receipt') لأن الدالة الحيّة تقرأ `auth.uid()` — وهو null تحت مفتاح
  الخدمة (لا `sub` في JWT الخدمة) فترفع «غير مصرّح»؛ و`aqar-files`
  تستدعيها بتوكن المستخدم نفسه الذي لا يملكه البروكسي. فحص الملكية
  (الدفعة تخص المالك) يتم في البروكسي قبل الإصدار والتأكيد، والرابط
  الموقَّع نفسه لا يُسجَّل في التدقيق (المسار فقط).
- صلاحية رابط الرفع: هذا الإصدار من supabase-js لا يضبطها (`deno
  check` يرفض `expiresIn` في `createSignedUploadUrl`) — `expires_in`
  يُرجَع `null` والصلاحية افتراضية من التخزين. الحماية الفعلية: مسار
  فريد لكل إصدار + `upsert: false` + التحقق من الوجود والحجم والنوع
  في التأكيد. كائن رُفع ولم يُؤكَّد يبقى ملفًا يتيمًا في الباكت (بلا صف)
  حتى التنظيف الدوري بمقارنة الباكت بالجدول (كما في `aqar-files`).
- عرض الإيصال بعد ربطه يحتاج رابط تنزيل موقَّعًا — فعل `receipt_download`
  مستقبلي غير مبني هنا (الصفحة تبنيه عند ربط الزر).
- أخطاء v2 تحمل `reason` حيث يسمّيه العقد (`TEMPLATE_NOT_ACTIVE`)؛
  أخطاء v1 كما هي.

## الحارس (ثلاث قواعد من admin-api، مكيفة لمدعوم)

1. لا عميل خدمة قبل التفويض — التفويض بـ `is_main_admin()` أو
   `is_support_user()` عبر عميل المنادي نفسه (نفس شريط
   `aqar_set_enabled`)، لا ببريد أدمن واحد ولا بسرّ إضافي.
   الاستثناء الوحيد الموثّق: إدراج صفّ تدقيق عند الرفض.
   **واستثناء الصلاحية (البند 30، الجولة 2):** `provision` و`revoke`
   أدمن رئيسي فقط — `is_main_admin()` وحدها؛ الدعم يُرفَض عليهما
   بـ403 ويُدقَّق كأي رفض.
2. الرفض 403 مقتضب (`{ok:false, error:'forbidden'}`) بلا تفاصيل.
3. كل رفض يُدقَّق في `public.aqar_admin_audit_log` على مدعوم
   (لا `aqar.admin_audit_log` على عقار — لأن الإجراءات المُدقَّقة
   إجراءات إدارية على مدعوم، والـ RPCs تدقّق في هذا الجدول نفسه).

`verify_jwt = true` على البوابة (طبقة أولى) — والفحص الخادميّ هنا
هو الحارس الحقيقي، لأن أي مستخدم مدعوم مصادَق يملك JWT صالحًا.

## التقنيع (لا حمولات خام للمتصفح أبدًا)

- هواتف المستأجرين آخر 4 أرقام فقط؛ `national_id` لا يُقرأ أصلًا.
- `automation_outbox.payload` يُقرأ منه العدد والحالة فقط.
- `automation_logs.request_payload` يُقرأ منه حقل `channel` فقط.
- `mad3oom_credentials.api_key_ciphertext` لا يُقرأ أصلًا.
- `free_remaining` حدّ أعلى مشتقّ من سجلات إرسال عقار وحدها
  (مرسَل هذا الشهر عبر الـ dispatch) — لا عدّاد ميتا نفسه.
- وسيلة دفع Meta تُفحَص عبر `validate-meta-billing` بتوكن المنادي
  نفسه؛ قناة يملكها مستخدم آخر تُرجَع `unknown` (لا يمكن فحصها
  بتوكن الأدمن).

## النشر (يتطلب «نفذ» منفصلًا من محمود)

نقطة نشر Supabase تقبل ملفًا خامًا واحدًا، فالاستيرادات النسبية
(`./_shared/...`) تفشل خادميًا. الوصفة المعتمدة:

1. الحزم محليًا:
   `deno run -A ~/workspace/tools/bundle-edge-function.ts supabase/functions/aqar-admin-proxy/index.ts supabase/functions/aqar-admin-proxy/dist/bundle.ts`
2. تجربة جافة أولًا:
   `deploy_function.py deploy aqar-admin-proxy .../dist/bundle.ts --dry-run`
   — يجب أن تعيد نفس الهاش (آخر تجربة جافة: `727926a3…ca31e9`،
   `verify_jwt: true`). أعد الحزم والتجربة الجافة إن تغيّر المصدر.
3. النشر الحقيقي (بكلمة محمود فقط) بنفس الملف المحزوم —
   يجب أن يعيد الهاش نفسه.

ملاحظة أدوات: الاستيرادات هنا من `https://esm.sh/...` عمدًا (لا
`jsr:`) لأن حازم esbuild المحلي لا يحلّ مواصفات `npm:` المتداخلة
داخل حزم jsr، ولا يعرف تحميل ملفات `.d.ts` (ولذلك لا استيراد
لأنواع Edge Runtime في `index.ts` — الكائن العام `Deno` توفّره
بيئة التشغيل). دوال أخرى في هذا الريبو (مثل `aqar-auth`) تستخدم
`jsr:` لأنها تُنشَر عبر Supabase CLI لا عبر هذه الأدوات.

## لوحة تحكم إشعارات الدفع (2026-12-01 — فرع، بلا نشر بعد)

خمسة أفعال جديدة، كلها خلف الحارس نفسه، وكلها بلا `platform_user_id`
في الجسم: المالك هو مالك الجلسة نفسها (`ctx.userId` ⇒
`platform_identities` ⇒ مالك عقار؛ بلا ربط ⇒ 400 قبل أي قراءة).

- `get_notification_overview` — نداء واحد يبني اللوحة كلها:
  `push_events[]` (12 حدثًا من قيد CHECK الحيّ، مفعَّل افتراضيًا،
  وآخر إرسال/حالة لكل حدث من سجلّ مالك الجلسة) + `whatsapp_rules[]`
  (كل القواعد مميزة بـ `rule_id` — بلا دمج بالاسم — مع `owner_id`
  زائدًا لأن القواعد لكل الملاك) + `digest` (جدول `0 7 * * *` UTC،
  والتفعيل من تفضيل `morning_digest`) + `settings` (إعدادات أتمتة
  مالك الجلسة) + `audience[]` (اتحاد مالكي `push_tokens` و
  `automation_settings` و`app_access` المفعَّل؛ الاسم من
  `owner_profiles` والبريد من Auth عبر Admin API) + `recent_push[]`
  و`recent_outbox[]` (آخر 10 لكل الملاك، مع `owner_id` في كل صفّ).
- `send_custom_push` — تمرير فقط إلى `whatsapp-dispatch` (لا إرسال
  هنا): `{owner_id: uuid|null, title ≤ 80, body ≤ 400}`، والردّ
  يُمرَّر كما هو (الحالة والجسم — ومنه 429 `rate_limited`) بلا
  تغليف. `sender_owner_id` هو مالك عقار المحلول من الجلسة لا `sub`
  الخام (ذاك معرّف مدعوم لا يصلح `owner_id` في سجلّ عقار).
  يحتاج `DISPATCH_SECRET` + `AQAR_ANON_KEY` في بيئة مدعوم — غيابهما
  ⇒ 503 مغلق، بلا إرسال.
- `set_push_preference` — upsert تفضيل مالك الجلسة (الحدث من قيد
  CHECK الحيّ؛ `custom_push` مقبول منذ ترحيل
  `20261201120000_custom_push_event.sql` — يُطبَّق حيًا قبل نشر
  البروكسي، ترتيب النشر: الترحيل ← الـ dispatch ← البروكسي).
- `set_rule_enabled` — يبدّل قاعدة مالك الجلسة؛ قاعدة مالك آخر ⇒
  403 صريح.
- `set_automation_settings` — upsert إعدادات مالك الجلسة؛ ساعات
  الهدوء زوج معًا أو null معًا (قيد قاعدة البيانات)، والسقف 0–1000.

ملاحظة: `deno.json` في مجلد الدالة (`nodeModulesDir: auto`) أُضيف
لأن `deno test` بفحص الأنواع كان يفشل في حلّ `npm:@types/node`
(مرجع من أنواع supabase-js) منذ أضاف `tests/push-control.test.ts`
سلسلة الاستيراد التنفيذية؛ `deno check index.ts` وحده كان نظيفًا.
الحازم esbuild لا يقرأ `deno.json`، فالنشر لا يتأثر.

## التحقق (قبل التسليم)

- `deno check index.ts` نظيف مباشرة في مجلد الدالة (لا تستورد أنواع
  Edge Runtime، فلا حاجة لنسخة `/tmp` هنا).
- `deno test`: 65/65 (46 أساس + 10 جديدة خالصة لـ push-control في
  `tests/pure.test.ts` + 9 جديدة لطبقة الأفعال بعميل مزيّف في
  `tests/push-control.test.ts`).
- لا سرّ في الـ diff ولا في الحزمة (أسماء متغيرات البيئة فقط).
- اختبارات Node الثابتة على الشجرة: 59/59 على الفرع، مطابقة للأساس
  59/59 (لا فشل؛ عدّاد الترحيلات يمرّ على هذا الأساس) + 17/17
  لمسار الـ flow في `tests/aqar-flow.test.mjs`.
- قيد حيّ موثّق (2026-12-01): `push_notifications_log.event` و
  `notification_preferences.event` يقبلان `custom_push` بعد ترحيل
  `20261201120000_custom_push_event.sql` — يُطبَّق حيًا قبل نشر
  البروكسي (ترتيب النشر: الترحيل ← الـ dispatch ← البروكسي)، وإلا
  رفض القيد (23514) الـ upsert وإدراج السجلّ.

## ما يبقى بعد النشر (اختبار حي في متصفح محمود)

فتح صفحة عقار: الأقسام الأربعة والاستهلاك تملأ بأرقام حقيقية؛
أزرار التفعيل/التعطيل والتزويد/الإبطال وحفظ الإعدادات — كلٌّ
بتأكيده العربي وتحديث الصفحة وسجلّ التدقيق؛ مؤشر دفع Meta ووضع
الفوترة لكل رقم؛ وحالة الصفر في الاستهلاك تُعرض صراحة لا كخطأ.
