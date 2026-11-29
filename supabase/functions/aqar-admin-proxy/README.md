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
| `provision` | `platform_user_id`, `phone_number_id` | `{result: provisioned\|already_active\|not_owned\|store_failed\|error, key_last4, client_id, phone_number_id}` — مفتاح التزويد الكامل لا يُرجَع أبدًا |
| `revoke` | `platform_user_id`, `phone_number_id` | `{revoked_keys, phone_number_id}` |
| `settings_get` | `platform_user_id` | `{settings, channels}` — الإعدادات مقتصرة على الحقول التي تقرؤها الصفحة |
| `settings_update` | `platform_user_id`, `patch` | `{settings}` — تحقق خادميّ قبل الحفظ، وتدقيق في `aqar_admin_audit_log` |

التفعيل/التعطيل وتبديل القالب **لا** يمران من هنا: الصفحة تنادي
`aqar_set_enabled` و`integration_template_upsert` مباشرةً، وهما
يفحصان الأدمن بنفسهما.

## أفعال v2 (عقد `docs/aqar-proxy-contract-v2.md` في ريبو الواتساب)

كلها خلف حارس v1 نفسه (أدمن مدعوم فقط)؛ لا نموذج صلاحيات جديد
(البند 30: من يزوّد/يبطل Live — سؤال مفتوح لمحمود، لا يقرره البروكسي).

| الإجراء | المعاملات | الردّ (`data`) |
|---|---|---|
| `kpis` | `platform_user_id`, `period` (7d/30d/90d — افتراضي 30d) | `{total_apartments, occupied_apartments, total_tenants, collected_amount, due_amount, overdue_count, collection_rate: null, sent_30d, failed_30d}` — `due_amount` = إيجار الشقق غير المدفوعة؛ `overdue_count` = غير مدفوعة وتجاوزت يوم استحقاق هذا الشهر (بتقويم القاهرة) |
| `apartment_detail` | `platform_user_id`, `apartment_id` | الشقة + `tenants[]` (مقنّعة) + `payments[]` (آخر 10) |
| `tenant_detail` | `platform_user_id`, `tenant_id` | المستأجر + الشقة + `payments[]` (آخر 10) — بلا هاتف كامل ولا `national_id` |
| `payments` | `platform_user_id`, `page`, `per_page` (≤100)، `status` (اختياري) | `{rows, total, page, per_page}` |
| `outbox` | `platform_user_id`, `page`, `per_page`، `status` (اختياري: `pending` اسم مستعار لـ `queued`+`processing`) | `{rows, total, page, per_page, totals: {pending, sent, failed, skipped}}` — الصفوف بحالتها الحقيقية؛ المستلم مقنَّع من الحمولة خادميًا فقط |
| `outbox_retry` | `platform_user_id`, `outbox_id` | `{id, status: 'queued', retried: true}` — الفاشل/المتخطّى فقط، وبحد 3 محاولات |
| `outbox_skip` | `platform_user_id`, `outbox_id` | `{id, status: 'skipped', skipped: true}` — يُسجَّل السبب «تخطٍّ يدوي من الأدمن» + تدقيق |
| `payment_confirm` | `platform_user_id`, `payment_id`، `note` (اختياري) | `{id, status: 'confirmed', rent_status}` — التحديث مشروط بـ `detected`؛ الـ trigger الحيّ `payment_records_on_confirmed` يقلب الشقة `paid`؛ الملاحظة في التدقيق لا في الصف |
| `payment_reject` | `platform_user_id`, `payment_id`، `note` (اختياري) | `{id, status: 'rejected', rent_status}` — لا يغيّر `rent_status` |
| `report_monthly` | `platform_user_id`, `month` (YYYY-MM) | `{month, collected_amount, due_amount, collected_count, due_count, overdue[]}` — المحصَّل من المدفوعات المؤكدة بفترة الشهر؛ المستحق = إيجار كل الشقق |
| `tenant_statement` | `platform_user_id`, `tenant_id`، `month` (اختياري — الحالي بتقويم القاهرة) | `{tenant, apartment, month, opening_due, payments[], closing_due}` |
| `alerts_report` | `platform_user_id`, `period` (7d/30d/90d) | `{by_event[], by_channel[], last_error}` — القناة من `request_payload.channel` لصفوف sent/failed (كما في الاستهلاك) |
| `send_test` | `platform_user_id`, `template_key`، `test_recipient` (اختياري) | `{sent, message_id, channel, template_key, recipient_masked, resolved_text, free_tier_used, free_tier_limit}` أو `{sent: false, skipped_reason}` — يرسل فقط لرقمٍ محادثتُه مفتوحة (24 ساعة) وضمن الـ 1,000 رسالة خدمة المجانية الشهرية للرقم |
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
  عبر `getTemplates`، و`null` عند التعذّر). المستلم الافتراضي
  `collection_phone` (اختيار مؤقت بانتظار تأكيد محمود).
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

## التحقق (قبل التسليم)

- `deno check` نظيف (عبر نسخة في `/tmp` مع `deno.json` مؤقت
  `nodeModulesDir: auto` — لأن `deno check` داخل الريبو يفشل
  على كل الدوال التي تستورد أنواع Edge Runtime، ومنها `aqar-auth`
  نفسه؛ قيد أدوات سابق، لا خطأ في هذه الدالة).
- `deno test`: 26/26 على الدوال الخالصة (16 من v1 + 10 جديدة لأفعال v2).
- لا سرّ في الـ diff ولا في الحزمة (أسماء متغيرات البيئة فقط).
- اختبارات Node الثابتة على الشجرة: 58/59 — الفشل الوحيد هو
  اختبار عدّاد الترحيلات BY DESIGN (4 ترحيلات غير مسجلة)،
  مطابق للأساس.

## ما يبقى بعد النشر (اختبار حي في متصفح محمود)

فتح صفحة عقار: الأقسام الأربعة والاستهلاك تملأ بأرقام حقيقية؛
أزرار التفعيل/التعطيل والتزويد/الإبطال وحفظ الإعدادات — كلٌّ
بتأكيده العربي وتحديث الصفحة وسجلّ التدقيق؛ مؤشر دفع Meta ووضع
الفوترة لكل رقم؛ وحالة الصفر في الاستهلاك تُعرض صراحة لا كخطأ.
