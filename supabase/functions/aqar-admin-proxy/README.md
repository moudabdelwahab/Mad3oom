# aqar-admin-proxy — وسيط إداري بين صفحة عقار في مدعوم ومشروع عقار

تعمل على مشروع مدعوم. تقرأ مشروع عقار بمفتاح الخدمة المخزّن سرًا
على مشروع مدعوم (`AQAR_URL` + `AQAR_SERVICE_ROLE_KEY`) — لا تُقرأ
قيمهما أبدًا خارج الدالة، ولا يصل أي سرّ إلى المتصفح.

## العقد (المصدر الحاكم: `utils/aqar-admin.js` في ريبو الواتساب)

`POST {action, ...params}` + توكن أدمن مدعوم في الترويسة.
الردّ `{ok:true, data}` أو `{ok:false, error, reason}`.

| الإجراء | المعاملات | الردّ (`data`) |
|---|---|---|
| `overview` | — | شكل admin-api (`system_status`/`services`/`rates`/`tables`…) + `customers[]` (الشقق/المستأجرون/المدفوعات/الصحّة لكل مالك) + `consumption` (30 يومًا لكل قناة) + `billing` (وضع الفوترة + وسيلة دفع Meta لكل قناة) + `health` (مؤشر صحة الـ dispatch: عمق الطابور، آخر إرسال ناجح، آخر خطأ مختصر ومنظَّف، متخطّى/فاشل آخر 30 يومًا — المتعذّر ⇒ `null` مع سبب صريح في `health.notes`) |
| `provision` | `platform_user_id`, `phone_number_id` | `{result: provisioned\|already_active\|not_owned\|store_failed\|error, key_last4, client_id, phone_number_id}` — مفتاح التزويد الكامل لا يُرجَع أبدًا |
| `revoke` | `platform_user_id`, `phone_number_id` | `{revoked_keys, phone_number_id}` |
| `settings_get` | `platform_user_id` | `{settings, channels}` — الإعدادات مقتصرة على الحقول التي تقرؤها الصفحة |
| `settings_update` | `platform_user_id`, `patch` | `{settings}` — تحقق خادميّ قبل الحفظ، وتدقيق في `aqar_admin_audit_log` |

التفعيل/التعطيل وتبديل القالب **لا** يمران من هنا: الصفحة تنادي
`aqar_set_enabled` و`integration_template_upsert` مباشرةً، وهما
يفحصان الأدمن بنفسهما.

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
- `deno test`: 14/14 على الدوال الخالصة (منها تنظيف نص الخطأ).
- لا سرّ في الـ diff ولا في الحزمة (أسماء متغيرات البيئة فقط).
- اختبارات Node الثابتة على الشجرة: 58/59 — الفشل الوحيد هو
  اختبار عدّاد الترحيلات BY DESIGN (4 ترحيلات غير مسجلة)،
  مطابق للأساس.

## ما يبقى بعد النشر (اختبار حي في متصفح محمود)

فتح صفحة عقار: الأقسام الأربعة والاستهلاك تملأ بأرقام حقيقية؛
أزرار التفعيل/التعطيل والتزويد/الإبطال وحفظ الإعدادات — كلٌّ
بتأكيده العربي وتحديث الصفحة وسجلّ التدقيق؛ مؤشر دفع Meta ووضع
الفوترة لكل رقم؛ وحالة الصفر في الاستهلاك تُعرض صراحة لا كخطأ.
