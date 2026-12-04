# Agent Hub — Phase 2 (Stages 1 + 2 + 3 + 5-core): المعمارية

> **الحالة:** أساس المرحلة 2 (Stage 1) + Agent Runtime وA2A والتنسيق والمتانة
> (Stages 2 و3 و5-core) مكتملة في المستودع على الفرع `agent-hub-phase2-phase3`
> (لم تُدمج في `main`)، **ولم تُنشر حيًا بعد** — ما عدا إصلاح الأمان في
> `manage-external-integration` (v38، انظر §5) ونشر `hub-agent-runtime` الجديد
> (انظر §17). التواريخ بتوقيت القاهرة (EET). آخر تحديث: 2026-12-03.

## 1. ما الذي بُني في هذه المرحلة

| الميزة | الحالة | الدليل |
|---|---|---|
| واجهة مزوّد موحّدة `ProviderAdapter` في `ai-gateway/providers.ts` | **Implemented** (مستودع فقط — غير منشور) | `tests/helpers/agent-hub-phase2-providers-probe.mts` — 60/60 |
| محوّل Meta Model API (متوافق مع OpenAI) + تعريف `muse-agent` كـ unsupported | **Implemented** (مستودع فقط) | الـprobe + `migrations/165_agent_hub_meta_provider.sql` (لم تُطبَّق حيًا) |
| إجراء `hub_save` في `manage-external-integration` (حفظ مسودة Hub كصف `external_integrations`) | **Implemented** (مستودع فقط — غير منشور) | `tests/agent-hub-phase2.test.mjs` — 16 اختبارًا |
| مسار حفظ الـwizard في `agent-hub.js` (السر يُرسَل مرة واحدة، لا localStorage) | **Implemented** (مستودع فقط) | `tests/agent-hub-announce.test.mjs` — 30/30 |
| اختبار الاتصال الحقيقي عبر `ai-gateway/test` من زر بطاقة التكامل | **Implemented** (مستودع فقط) | `tests/agent-hub-phase2.test.mjs` §4 |
| اتصال حي بأي مزوّد (OpenAI/Anthropic/Meta) | **Not verified** — لا مفتاح مزوّد موجود أصلًا؛ يحتاج مفتاحًا من المالك عبر المسار الآمن | — |
| نشر `ai-gateway` الجديد / `manage-external-integration` الجديد / هجرة 165 | **Not implemented** (لم يُطلَب في هذه المرحلة) | — |
| Agent Runtime `hub-agent-runtime` — تنفيذ مهام عبر محوّلات `ai-gateway` | **Implemented** (مستودع + منشور v1 — انظر §17) | `tests/agent-hub-phase2-runtime.test.mjs` — 31/31 |
| رسائل A2A بين الوكلاء (مغلف + تفويض ≤ 3 + منع انتحال) | **Implemented** (مستودع + منشور v1) | نفس الجناح — 31/31 |
| التنسيق: Direct / Sequential / Parallel / Coordinator / Review | **Implemented** (مستودع + منشور v1) | نفس الجناح — 31/31 |
| المتانة: مفاتيح عدم تكرار + مطالبة ذرية + تراجع + رسالة ميتة + موزّع | **Implemented** (مستودع + منشور v1) | نفس الجناح — 31/31 |
| واجهة Hub: مهام/مساحة عمل/موافقات خادم مربوطة بالـruntime | **Implemented** (مستودع فقط) | `tests/agent-hub-announce.test.mjs` — 30/30 |
| هجرة 166 (تنفيذات + حالات/أنواع جديدة + وظيفة جدولة معلّقة) | **Implemented** (مسودة فرع فقط — **لم تُطبَّق حيًا**) | فحوصات سلكية ثابتة في جناح الـruntime |
| تنفيذ حي عبر مزوّد حقيقي (يحتاج 166 + مفتاح مزوّد + `HUB_SCHEDULER_SECRET`) | **Not verified** | — |

## 2. واجهة المزوّد الموحّدة — `supabase/functions/ai-gateway/providers.ts`

### 2.1 لماذا وحدة جديدة بدل بوابة موازية

`ai-gateway` كان يملك أصلًا `catalog.ts` (الكتالوج) و`protocols.ts` (البروتوكولات:
openai / anthropic / gemini / custom_http) و`crypto.ts` و`usage.ts` — كلها مدفوعة
بجدول `ai_provider_catalog`. بناء بوابة ثانية كان تكرارًا محظورًا. القرار: **وحدة
تجميع فوق الطبقات القائمة** — لا بروتوكول جديد، لا كتالوج ثانٍ.

```
agent-hub.js ──hub_save──▶ manage-external-integration (تشفير + قرارات)
agent-hub.js ──test──────▶ ai-gateway/test ──▶ testProviderConnection (providers.ts)
                                                        │
providers.ts ──▶ catalog.ts (صف المزوّد) + protocols.ts (callProvider / discoverModels)
```

### 2.2 العقد `ProviderAdapter`

ثماني طرق — تُكيَّف مع المستودع، لا تُفرَض قدرات غير مدعومة:

| الطريقة | المعنى | ملاحظة |
|---|---|---|
| `initialize(config)` | يربط البروتوكول والرابط والموديل الافتراضي، ويرمي عند مفتاح مفقود | خالصة |
| `validateConfiguration(config)` | أخطاء عربية للإعداد (مفتاح فارغ، رابط غير صالح، موديل غير معروف) | خالصة |
| `testConnection(config, model?)` | probe لـ `/models` ثم ping توليد احتياطي | انظر §2.4 |
| `listModels(config)` | اكتشاف الموديلات عبر `discoverModels` | |
| `generate(config, request)` | توليد عبر `callProvider` | |
| `stream(config, request)` | بث SSE | **موجود فقط للبروتوكول المتوافق مع OpenAI**؛ Anthropic لا يُرفق — يرمي `unsupported` صريحًا بدل تنفيذ ناقص |
| `normalizeError(err)` | فئة فشل + رسالة عربية ثابتة، بلا جسم خام من المزوّد | انظر §2.5 |
| `extractUsage(result, pricing?)` | توكنات + تكلفة عبر `computeCost` | الأسعار بالدولار **لكل توكن** (لا لكل مليون) — عقد `capabilities.ts` القائم |

`createProviderAdapter(providerId, integration, catalog)` يبني المحوّل من صف
الكتالوج (أو صف اصطناعي لـ `meta` قبل هجرة 165)؛ يرمي لمزوّد غير معرَّف أو
غير مدعوم — لا محوّل افتراضي صامت.

### 2.3 Meta Model API و«Muse (personal agent)»

بحث رسمي (2026-12-03، وثائق Meta `dev.meta.ai`):

- **Meta Model API** — متوافقة مع OpenAI على `https://api.meta.ai/v1`، مصادقة
  Bearer بمفتاح `MODEL_API_KEY`. الموديلات: `muse-spark-1.3` (افتراضي)،
  `muse-wonder-1.0` (معاينة)، `muse-ember-1.0`. الأسعار الرسمية (Standard، لكل
  مليون توكن): Spark ‏$1.25 دخل / $4.25 خرج؛ Wonder ‏$4 / $20؛ Ember ‏$0.10 / $0.50.
  **لا تُستخدم موديلات Contributor (`-contributor`) لبيانات العملاء** — تسمح
  لميتا بالتدريب عليها.
- **مصر ليست على قائمة المناطق المقيَّدة الرسمية**، لكن إنشاء مفتاح/فوترة من
  مصر **غير مؤكَّد حيًا** — يحتاج محاولة فعلية من `dev.meta.ai`.
- **منتج «Muse» كوكيل شخصي (muse.ai / تطبيق Meta AI) بلا واجهة برمجية عامة.**
  يظهر في Hub كتعريف منفصل بحالة `unsupported` مع ملاحظة صريحة — ولا يُنشأ له
  محوّل أبدًا، ولا يُقبل مفتاحه في `hub_save` (يرفضه `mapHubDraftToServer` بكود 400).

المحوّل نفسه لا يضيف بروتوكولًا جديدًا: Meta تعمل على محوّل `openai` نفسه
(رابط + موديلات مختلفة). مزوّد جديد مستقبلًا = **صف في `ai_provider_catalog`**،
لا كود جديد — وهذا ما تفعله هجرة 165 لـ `meta` (لم تُطبَّق حيًا بعد).

### 2.4 اختبار الاتصال — `testProviderConnection`

نُقل من `handleTest` في `index.ts` دون تغيير سلوك، مع إضافة حقل `failure_code`
في الرد. الخطوات:

1. **Probe** لكل بروتوكول اكتشاف يدعمه المزوّد: `GET {base}/models`. `res.ok`
   وحده لا يكفي — صفحة SPA بكود 200 أو رد HTML لا يُحسب اتصالًا (كشف تحقّق
   بشري عبر `detectBotChallenge`).
2. **إصلاح في هذه المرحلة:** قائمة موديلات فارغة (`{data: []}`) كانت تُعلن
   نجاحًا كاذبًا (`ok: true, count: 0`). الآن: القائمة الفارغة تسقط إلى ping
   التوليد، ثم إلى رسالة «قائمة موديلات فارغة» إن لم يوجد موديل — لا نجاح قبل
   إثبات موديل قابل للاستخدام. (اكتُشف باختبار، لا ببلاغ حي.)
3. **Ping احتياطي** إن فشل الـprobe: نداء توليد حقيقي بأقل تكلفة (`"ping"`،
   `max_tokens: 8`). الموديل يُحلّ عبر callback كسول (`resolveTestModel`) —
   يُستعلَم فقط إن فشل الـprobe. بلا موديل: رسالة صريحة «لا يوجد موديل
   للاختبار» (أو خطأ الـprobe نفسه إن كان صريحًا — وهو أوضح).
4. الرد: `{ ok, message, protocol, endpoint (مقنَّع), method, attempts, latencyMs, failureCode }`.
   `endpoint` مقنَّع عبر `maskUrl`؛ الرسالة عربية ثابتة؛ **لا جسم خام من
   المزوّد في الرد أبدًا**.

### 2.5 فئات الفشل — `classifyProviderError` / `normalizeProviderError`

| الفئة | متى | قابلة لإعادة المحاولة؟ |
|---|---|---|
| `invalid_credentials` | 401/403 أو نص «invalid key / unauthorized» | لا |
| `permissions` | 403 بنص صلاحية، أو `insufficient scope` | لا |
| `unsupported_model` | 404 أو «model not found / does not exist» | لا |
| `quota` | 402، أو نص `insufficient_quota / out of credit / billing` — **حتى مع 429** | لا |
| `rate_limit` | 429 بنص حدّ معدل | نعم |
| `provider_down` | 5xx | نعم |
| `network` | فشل fetch | نعم |
| `timeout` | AbortError / انتهاء مهلة | نعم |
| `unknown` | أي شيء آخر | نعم |

**ترتيب الفحوص مقصود: نص الرسالة قبل الرقم** — بوابات تُرجع نفاد الرصيد بكود
429، فالاعتماد على الرقم وحده يعطي نصيحة خاطئة تمامًا. `normalizeError` لا
يمرّر أبدًا نص المزوّد الخام (قد يحوي أسرارًا) — فقط الفئة + رسالة عربية ثابتة.

## 3. تدفق بيانات الاعتماد — `hub_save`

### 3.1 لماذا توسيع `manage-external-integration` بدل دالة Hub جديدة

إعادة الاستخدام أولًا: الدالة تملك أصلًا تشفير AES-GCM (`INTEGRATIONS_ENC_KEY`)،
وقرارات التفويض (`authz.js`: `decideCreate` / `canModify`)، وقناع المفتاح،
ومنطق المرآة. دالة Hub جديدة كانت ستكرر كل ذلك أو تستدعيه — فالقرار: **إجراء
جديد `hub_save` داخل الدالة القائمة**، بملف تعيين خالص بجانبها.

### 3.2 التدفق (السر يعبر المتصفح مرة واحدة فقط)

```
wizard (agent-hub.js)                          manage-external-integration
─────────────────────                          ─────────────────────────
#wzKey يُقرأ مرة واحدة في الخطوة 2
  إلى draft._key (ذاكرة فقط)
        │
        ▼  (لا localStorage أبدًا — sanitizeDraft يسقط _key)
submit النهائي ──POST hub_save مرة واحدة──▶ mapHubDraftToServer
  { action, hub_integration_id,              (تعيين + تحقق: نوع api فقط،
    draft {type,auth,endpoint,perms},          مصادقة api-key فقط، سر غير فارغ،
    secret, integration_id? }                 رابط http(s) صالح، muse-agent مرفوض)
        │                                          │
        │                               إنشاء: decideCreate (إداري منصة وحده)
        │                               تدوير: canModify + رفض تغيير المزوّد
        │                                          │
        │                               encryptJson (AES-GCM) → credentials_encrypted
        │                                          │
        ◀── { integration (RETURN_COLUMNS فقط), ──┘
              hub: { integration_id, provider,
                     status: "configured" } }
        │
        ▼
draft._key = '' في finally (حتى عند الفشل)
المسودة المحفوظة = مؤشر خادم بلا سر
  { server: { integration_id, provider,
              last_test_status: "not_tested",
              last_tested_at: null } }
```

- **التدوير** = نفس الإجراء مع `integration_id` (مفتاح جديد يشفر فوق القديم).
- **التعطيل/الحذف** = إجراءا `update` / `delete` العامان القائمان (بلا كود جديد).
- **`owner_id` يُقرَّر من المتصل على الخادم** (`decideCreate` — منصة = إداري وحده)؛
  أي `owner_id` في الطلب يُتجاهل.
- **الردود لا تحمل السر أبدًا:** `RETURN_COLUMNS` تستثني `credentials_encrypted`
  دائمًا؛ `credentials_meta` تحمل قناع المفتاح (`key_mask`) + `hub_perms` فقط.
- **لا رجوع صامت لتخزين المتصفح للسر:** إن فشل الحفظ على الخادم يبقى المودال
  مفتوحًا مع رسالة خطأ، والمسودة المحلية تبقى بلا سر.
- **قراءة `#wzKey`:** مرة واحدة في الملف كله (داخل `captureWizardStep`، الخطوة 2).
  لا `FormData`، لا `getElementById('wzKey')`، لا `console.log` للسر.

### 3.3 ماذا في localStorage إذن؟

المسودة المحلية بعد نجاح الحفظ تحمل فقط `{type, auth, endpoint, perms}` +
مؤشر الخادم `{integration_id, provider, last_test_status, last_tested_at,
last_test_message}` — بيانات وصفية بلا أسرار. والخادم هو مصدر الحقيقة؛ التفويض
الحقيقي على الخادم (RLS + الدالة)، والتخزين المحلي ليس حدًا أمنيًا (يُمسح عند
تبدّل المستخدم).

## 4. اختبار الاتصال من الواجهة — لماذا `ai-gateway/test`

| البديل | الحكم | السبب |
|---|---|---|
| **`ai-gateway/test`** | **مُختار** | إداري فقط (`resolveCaller` + `is_admin`)؛ مدفوع بالكتالوج فيعمل لـ `meta` بلا كود؛ probe + ping احتياطي؛ فئات فشل؛ لا يرجع أجسامًا خامًا |
| `test-integration-connection` | محفوظ للقديم | فحص + اكتشاف موديلات حقيقي، لكن **بلا فحص `is_admin`** (يعتمد على ظهور الصف في RLS) — يبقى لـ `telegram_bot` / `webhook` والاكتشاف القديم؛ لا يُحذف ولا يُكرَّر |
| `agent-manager/test_connection` | **مرفوض كمزوّد** | فحص وصول لوكيل Hermes فقط — ليس اختبار اعتماد مزوّد؛ يُذكر في الواجهة بهذا التوضيح الصريح فقط |

سلوك الزر: معطَّل بلا مؤشر خادم («احفظ الإعداد على الخادم أولاً»)؛ عند
النقر يقول «جارٍ اختبار الاتصال…» ثم يحدّث **فقط** `last_test_*` المعقَّمة في
المؤشر المحلي — لا نجاح قبل تأكيد الخادم، ولا نص خام من المزوّد في الواجهة.

## 5. المنشور مقابل المستودع — تحقق 2026-12-03

طريقة التحقق: حزمة dry-run من مصدر المستودع (`deploy --dry-run`) مقابل
`ezbr_sha256` الحي، مع مطابقة محتوى الجسم بسطور مميزة (الهاش وحده لا يكفي —
انحراف المجمّع الخادم عبر الزمن يغيّر الهاش مع تطابق المحتوى).

| الدالة | المنشور (قبل هذه المرحلة) | `verify_jwt` | المحتوى مقابل المستودع | الحكم |
|---|---|---|---|---|
| agent-manager | v34 (2026-11-27) | true | يطابق (14/15 سطرًا مميزًا؛ الغائب أثر التفاف سطور) | متطابق |
| test-integration-connection | v32 (2026-07-07) | true | يطابق (12/15؛ انحراف إصدار supabase-js 2.110.0) | متطابق |
| ai-gateway | v31 (2026-08-12) | **false** | يطابق (15/15 فعليًا) | متطابق — `verify_jwt=false` مقصود: مصادقة مخصصة داخل الكود (`resolveCaller`: service-role = داخلي، وإلا JWT مستخدم + `is_admin`) |
| manage-external-integration | v37 (2026-08-10) | true | **انحراف: إصلاح الأمان غائب** (`canModify` 0×، `decideCreate` 0×) | **أُعيد نشره — انظر أدناه** |

### إصلاح الأمان (الخطوة الحرجة) — تم ونُشر

الالتزام `cc491cf4` (2026-10-14) أضاف `canModify` / `decideCreate`: بدونه كان
أي حساب مسجَّل يستطيع حذف/استبدال تكاملات المنصة بما فيها المفاتيح و`base_url`.
تحقَّقنا أن مصدر المستودع == الالتزام المُصلح تمامًا (`git diff cc491cf4 HEAD`
فارغ على الدليل)، ثم أُعيد النشر مع الحفاظ على `verify_jwt: true`:

- **v37 → v38، ACTIVE، `verify_jwt` true كما كان**، `ezbr_sha256` == هاش
  dry-run تمامًا.
- الجسم الحي بعد النشر: `canModify` 6×، `decideCreate` 4×، و`mirrorTelegramToLegacyTable`
  8× (دين تقني موثَّق — نسخة نصية من توكن Telegram إلى `api_keys.telegram_token`؛
  لا يُحذف ولا يُغيَّر في هذه المرحلة).

**الحالة الحية الآن:** `ai-gateway` ما زال v31 (قبل المرحلة 2)، و
`manage-external-integration` v38 (كود ما قبل المرحلة 2 + إصلاح الأمان).
`providers.ts` و`hub_save` و`هجرة 165` **مستودع فقط — غير منشورة وغير مطبَّقة**.

## 6. حقيقة سجل الهجرة 164

تعارض: المرحلة 7 أكّدت وجود السجل؛ جرد الخلفية زعم عدم وجوده. أُعيد الاستعلام
(قراءة فقط، عبر Supabase MCP، المشروع `srnelrdpqkcntbgudyto`):

```sql
SELECT version, name FROM supabase_migrations.schema_migrations
WHERE version = '20261202235218' OR name LIKE '%164%' OR version LIKE '164%'
ORDER BY version;
```

النتيجة: صف واحد بالضبط — `{version: "20261202235218", name: "164_agent_hub"}`،
وهو أحدث سجل. **الحقيقة: السجل موجود — المرحلة 7 كانت صحيحة، وزعم الجرد
خاطئ** (غالبًا استعلم `version LIKE '164%'` بينما الإصدارات طوابع زمنية).
الكتالوج الحي: 13 صفًا (openai, agentrouter, claude, gemini, openrouter, groq,
deepseek, together, mistral, xai, telegram_bot, webhook, custom) — **بلا صف `meta`**؛
وعمود `default_model` موجود.

## 7. قرار Vault — البقاء على مفاتيح AES-GCM البيئية في المرحلتين 2 و3

- التشفير الحالي: AES-GCM بمفتاح بيئي `INTEGRATIONS_ENC_KEY` (في
  `manage-external-integration` و`ai-gateway`) — يعمل حيًا، والمفاتيح
  المشفرة تُقرأ وتُكتب به.
- `supabase_vault` متاح حيًا (الإصدار 0.3.1، سر واحد مخزَّن) لكنه **غير
  مستخدَم**؛ لا تدوير مفاتيح موجود اليوم.
- **القرار: البقاء على AES-GCM البيئي في المرحلتين 2 و3.** الأسباب: (1) تغيير
  مخزن التشفير يعني إعادة تشفير كل المفاتيح الحية — بلا خطة ترحيل/استرداد
  آمنة مجرَّبة، أي خطأ يقفل كل التكاملات الحية؛ (2) Vault لا يضيف تدويرًا
  تلقائيًا بنفسه — الفجوة الحقيقية (لا تدوير) تبقى مع أي مخزن؛ (3) لا حاجة
  تشغيلية ملحّة اليوم (سر واحد في Vault، ولا طلب تدوير من المالك).
- **الفجوة الصريحة: لا تدوير مفاتيح موجود اليوم** — لا للمفتاح البيئي ولا
  لأسرار Vault. التدوير اليدوي للمفاتيح *المحفوظة* ممكن عبر `hub_save` مع
  `integration_id`، لكن تدوير مفتاح التشفير نفسه غير مخطط. نقل/إعادة تشفير
  الأسرار الحية **ممنوع بلا خطة ترحيل/استرداد آمنة + موافقة مسبقة من المالك**.

## 8. الاختبارات

اتفاقية المستودع: `tests/*.test.mjs` + `node --test`؛ فحوصات مصدر ثابتة +
تنفيذ دوال حقيقية مستخرجة مع وهميات؛ بلا نداءات حية وبلا أسرار في الاختبارات
(كل القيم `sk-test-…` وهمية).

| الجناح | العدد | النتيجة |
|---|---|---|
| `tests/helpers/agent-hub-phase2-providers-probe.mts` (عقد المحوّل، fetch وهمي) | 60 فحصًا | **60/60** |
| `tests/agent-hub-phase2-runtime.test.mjs` (runtime + A2A + تنسيق + متانة، قاعدة وهمية + مزوّد وهمي) | 31 اختبارًا | **31/31** |
| `tests/agent-hub-phase2.test.mjs` (تعيين Hub، دوال الواجهة الخالصة، الأسلاك) | 16 اختبارًا | **16/16** |
| `tests/agent-hub-announce.test.mjs` (أمان الإعلان + السر — مُحدَّث للمرحلة 2) | 30 اختبارًا | **30/30** |
| أجنحة مجاورة (لا انحدار): `manage-external-integration-authz` + `integrations-model` + `agent-manager-hermes` | 48 اختبارًا | **48/48** |

الإجمالي بعد هذه المرحلة: **77/77** عبر أجنحة Hub الثلاثة (31 + 30 + 16).

ملاحظات عن الاختبارات:

- ملفات TypeScript للدوال تُختبَر في Node عبر عملية فرعية بعلم
  `--experimental-strip-types` (نمط `mcp-http-probe.mts` القائم) — لأن
  `providers.ts` بلا أي استيراد `jsr:` عمدًا لهذا الغرض. `deno check` على
  `index.ts` / `agent-manager/index.ts` / `manage-external-integration/index.ts`
  يفشل بيئيًا لملفات لم تُمسّ أيضًا (`edge-runtime.d.ts` يحتاج `npm:openai`
  غير مثبَّت) — سابق، لا علاقة له بهذه المرحلة.
- فحص القائمة الفارغة (§2.4) وفشل `isHubServerSave(null)` كشفا خللين حقيقيين
  أثناء كتابة الاختبارات، وأُصلحا في الكود نفسه قبل الإبلاغ.
- الحزم: كلتا الدالتين تُحزَّمان نظيفًا عبر `bundle-local-only.ts`
  (esbuild، `external: ["jsr:*", "npm:*"]`) — الحزمة تحوي `testProviderConnection`
  و`hub_save` كما هو متوقع.

## 9. ما لم يُفعَل (صريحًا)

- **لا تطبيق حي لهجرة 165** — الملف موجود (`migrations/165_agent_hub_meta_provider.sql`،
  `ON CONFLICT (id) DO NOTHING`) ويحتاج أمرًا صريحًا من المالك + تسجيلًا يدويًا
  في `schema_migrations` بعد التطبيق.
- **لا دمج في `main`** — الفرع `agent-hub-phase2-phase3` فقط.
- **لا اختبار متصفح حي** للـwizard — الادعاء القديم «المرحلة 1 مُختبَرة بالمتصفح
  8/8» غير صحيح حسب السجل؛ الاختبار الحي للمالك ما زال معلَّقًا.
- **لا نشر لـ `ai-gateway` / `manage-external-integration` بكود المرحلة 2** —
  النشر الوحيد كان إصلاح الأمان (§5) + الدالة الجديدة `hub-agent-runtime` (§17).
- **لا تطبيق حي لهجرة 166** — الملف موجود (`migrations/166_agent_hub_runtime_orchestration.sql`)
  ويحتاج أمرًا صريحًا من المالك + تسجيلًا يدويًا في `schema_migrations` بعد
  التطبيق. قبلها يرد الـruntime المنشور 400 «تتطلب تطبيق الهجرة 166» على
  الإجراءات التي تحتاج جداولها — بلا فشل صامت.
- **لا وظيفة pg_cron حيّة للموزّع** — تعريفها معلّق في 166 فقط؛ لا تُنشأ إلا
  بعد نشر الدالة + ضبط `HUB_SCHEDULER_SECRET` + أمر صريح.
- **لم يُضبط `HUB_SCHEDULER_SECRET` حيًا** — بدونه يرفض `dispatch_claim` بـ 503
  (فشل مغلق مقصود).
- **لا تنفيذ حي عبر مزوّد حقيقي** — لا مفتاح مزوّد موجود؛ كل التنفيذات
  المُختبَرة وهمية حتمية.
- **لا تعديل لـ `owner-workspace.js` أو `owner-page.js`** — كما طُلب.
- **لا لمس لدليل `~/workspace/Mad3oom`** (فرع آخر غير ذي صلة).
- حدود معروفة: `test-integration-connection` بلا `is_admin` (موثَّق في §4)؛
  `ai_memory_permissions` يفرضه الـruntime في القراءة فقط (الحوكمة الكاملة
  لفريق C)؛ لا تدوير لمفتاح التشفير (انظر §7)؛ التخطيط المنسّق المحلي بلا
  مزوّد (يُسجَّل كتخطٍّ، لا يُدَّعى كتخطيط نموذج).

## 10. Agent Runtime — `hub-agent-runtime` (دالة جديدة، لا توسيع agent-manager)

**لماذا دالة جديدة:** `agent-manager` مركَّز على Hermes وإداري فقط؛ الـruntime
مركَّز على المهام، بمزوّدين عبر `ai-gateway`، وبتفويض owner-or-admin **لكل مهمة**.
يعيد استخدام `providers.ts` / `catalog.ts` / `protocols.ts` / `capabilities.ts` /
`crypto.ts` / `usage.ts` باستيرادات نسبية (`../ai-gateway/...`) — بلا طبقة
محوّلات مكررة. الملفات: `supabase/functions/hub-agent-runtime/index.ts`
(محوّل Deno رفيع: JWT + `is_admin` + سرّ الجدولة) و`handlers.js` (المنطق،
بلا اعتماد على Deno — يُختبَر في Node مباشرة) و`runtime-core.js` (منطق خالص).

**دورة التنفيذ** (`execute` / `run_strategy` / `dispatch_claim`):
مصادقة المتصل (JWT) ← تفويض owner-or-admin على المهمة (الغائب والممنوع 404
واحد — لا يُستنتج وجود صف لا يخصّك) ← تحقق من إعداد الوكيل ← حلّ المزوّد/
الموديل ← تحميل السياق المسموح فقط (§14) ← بناء الطلب ← تنفيذ عبر المحوّل
(`callProvider` + `logUsage` من `ai-gateway`) ← تطبيع النتيجة ← حفظ النتيجة
في `ai_task_executions` + `ai_tasks` ← ردّ آمن (بلا أسرار، بلا نصوص خام طويلة).

**لماذا `verify_jwt: false`:** على سابقة `ai-gateway` — المجدول `pg_cron` لا
يحمل JWT مستخدم؛ المصادقة داخل الكود (JWT مستخدم + `is_admin`؛ و`dispatch_claim`
يحتاج `x-scheduler-secret` أو نداء داخلي service-role). إن لم يُضبط
`HUB_SCHEDULER_SECRET` بيئيًا يفشل `dispatch_claim` مغلقًا (503).

**آلة الحالات** (قانونية، بلا إكراه صامت): `pending → queued → running →
waiting_for_agent / waiting_for_approval → completed / failed`، و`failed →
dead_letter` تلقائيًا عند استنفاد المحاولات، و`cancelled` من أي حالة غير نهائية.
الانتقال غير القانوني → 400 + حدث `task.illegal_transition` في التدقيق،
بلا تغيير للحالة. `failed/dead_letter → pending` يتم **فقط** عبر `retry_task`
— لا انتقال مباشر. الحالات القديمة من 164 تُطبَّع عند القراءة فقط
(`assigned→queued`، `waiting→waiting_for_agent`، `review/approval→
waiting_for_approval`) ولا تُكتب أبدًا.

**حدود صريحة:** لا تنفيذ JS/SQL مولَّد من نموذج (لا `eval`، لا SQL نصي
مُركَّب)؛ تنفيذ الأدوات بقائمة سماح **فارغة افتراضيًا** — أي `tools` في الطلب
→ 400 (لا أدوات موجودة بعد)؛ حدود الرموز/الحرارة/المهلة تُقصّ إلى
(4096 / 2 / 120s)؛ المنسّق المحلي `orchestrator` بلا مزوّد — أي تنفيذ
باسمه يُرفَض، وتخطيطه في استراتيجية المنسّق يُسجَّل كخطوة متخطاة بسياق
المهمة نفسها، بلا نداء مزوّد وهمي.

## 11. رسائل A2A بين الوكلاء

المغلف: `message_id, conversation_id (= session_id), task_id, sender_agent_id,
recipient_agent_id, message_type, payload, correlation_id, created_at, status`.
الأنواع: `task.request / task.accepted / task.started / task.completed /
task.failed` و`agent.message / agent.result / agent.delegation`. تُحفَظ في
`ai_messages` (محتوى نصي مقصوص 4000 حرف في `content` + `payload` JSONB)،
والمشاركون في `ai_session_participants`.

**الضوابط (خادمًا):** المرسِل يجب أن يكون مشاركًا في الجلسة أو مُسندًا
للمهمة — وإلا **403 + حدث `a2a.impersonation_rejected`**؛ المستلم كذلك؛
المرسِل والمستلم لا يكونان الوكيل نفسه؛ الحمولة ≤ 32KB JSON؛ عمق التفويض
≤ 3 (يُخزَّن في `ai_tasks.delegation_depth` ويُرفَض الرابع)؛ ≤ 5 وكلاء
لكل مهمة؛ عدم تكرار على `(task_id, correlation_id, message_type)` —
الطلب المكرر يعيد الرسالة نفسها بلا صف جديد.

## 12. محرك التنسيق — الاستراتيجيات الخمس

| الاستراتيجية | السلوك | الفشل |
|---|---|---|
| Direct | وكيل واحد، نداء واحد | فشل الخطوة = نتيجة المهمة (§13) |
| Sequential | الوكلاء بالترتيب، كل خطوة ترى نتائج السابقة في سياقها | أول فشل يوقف السلسلة |
| Parallel | الكل معًا (`Promise.allSettled`) | تكتمل فقط إن نجح الكل؛ وإلا `failed` مع بقاء نتائج الناجحين محفوظة |
| Coordinator | الأول `role=coordinator` يخطط، والعمال ينفذون بخطته (عمق تفويض +1) | فشل التخطيط يفشل الاستراتيجية قبل أي عامل |
| Review | عامل ثم مراجع، تنتهي **دائمًا** `waiting_for_approval` + صف في `ai_approval_requests` | لا اكتمال أبدًا من تحليل نص حر؛ القرار بشري عبر `decide_approval` |

كل استراتيجية قابلة للملاحظة (خطوات + تنفيذات موثّقة لكل خطوة) ومحدودة
(حد الوكلاء 5، حد التفويض 3، بلا تفويض متكرر غير محدود). خطوة ترمي
(وكيل غير موجود، تكامل مفقود) تتحول إلى خطوة فاشلة بدل ترك المهمة عالقة
في `running`.

## 13. المتانة (Stage 5-core) — عدم التكرار، المطالبة، التراجع، الرسالة الميتة

- **مفاتيح عدم التكرار:** `execute` و`create_task` و`send_message` وكل خطوة
  استراتيجية لها مفتاح؛ الطلب المكرر يعيد النتيجة نفسها بلا آثار جانبية
  مكررة (نداء مزوّد واحد مهما تكرر الطلب). التنفيذ الجاري بنفس المفتاح
  → 409. الفهارس الفريدة في 166 (`ai_tasks(owner_id, idempotency_key)`،
  `ai_task_executions(task_id, idempotency_key)`، `ai_messages(task_id,
  correlation_id, message_type)`) تجعل الضمان على مستوى قاعدة البيانات.
- **المطالبة الآمنة:** `UPDATE ... WHERE id AND status='pending' RETURNING`
  في جملة واحدة — الفائز واحد فقط. قفل استشاري (advisory lock) مرفوض:
  قفل على مستوى الجلسة يتسرب عند انقطاع الاتصال.
- **تصنيف إعادة المحاولة** مطابق لـ `providers.ts` `normalizeProviderError`
  تمامًا: قابلة — `rate_limit / timeout / provider_down / network` فقط؛
  غير قابلة — `invalid_credentials / permissions / unsupported_model /
  quota / unknown` (و`unknown` **ليست** قابلة — جدول المعمارية القديم كان
  مخطئًا؛ الكود مرجع). التراجع: `min(30s·2^(n-1), 10min) + jitter 0–5s`؛
  أقصى محاولات افتراضي 3 (1–5).
- **التنفيذ القديم:** عتبة 10 دقائق بلا تحديث (`claimed_at`)؛ يُعاد إلى
  الطابور مع تراجع، أو إلى `dead_letter` إن استُنفدت المحاولات.
- **لا ادعاء exactly-once:** الضمان at-most-once + إعادة تشغيل خاملة
  (idempotent replay) — لا أكثر.
- **الإلغاء وإعادة المحاولة اليدوية:** `cancel_task` من أي حالة غير نهائية
  (ويعلّم التنفيذات الجارية `cancelled`)؛ `retry_task` من `failed`/
  `dead_letter` فقط، بمفتاح عدم تكرار جديد `retry:<id>:attempt:<n>`.

## 14. الموزّع الدائم — `dispatch_claim` + pg_cron

على نمط وظيفة 21 القائمة (`net.http_post` كل دقيقة إلى دالة Edge مع سرّ
في الترويسة): الدالة تطالب بمهمة واحدة وتنفذها **متزامنًا** في كل نداء
(إنفاق محدود لكل جولة — لا حلقة مفتوحة). كل جولة: تكنيس التنفيذات القديمة
(§13) ← مطالبة أقدم مهمة `pending` مستحقة ← تنفيذها ← حفظ النتيجة.
مهمة بلا وكيل/تكامل قابل للحل تُعاد `pending` بلا عقوبة محاولة وتُسجَّل
في `skipped`.

تعريف وظيفة `pg_cron` **معلّق في الهجرة 166 فقط** — لا يُنشأ حيًا إلا بعد:
نشر الدالة + ضبط `HUB_SCHEDULER_SECRET` + أمر صريح. بلا علامة تبويب
مفتوحة، بلا بنية جديدة.

## 15. خطاف الذاكرة (الحد الأدنى — للـruntime فقط)

خطوة «تحميل السياق المسموح» في الـruntime تفحص `ai_memory_permissions`
(منح `agent_key`/`agent_id`) و**تمنع افتراضيًا**: بلا منح صريح لا يُحمَّل
شيء؛ والمنح المرفوض (`can_read=false`) يُستبعد ويُعَدّ في `memory_denied`.
تُحمَّل العناصر المسموحة فقط كرسالة `system` في نداء المزوّد (بحد 5 عناصر
و4000 حرف لكل عنصر). **الحوكمة الكاملة للذاكرة (CRUD + واجهة أذونات +
إنفاذ عام) من نطاق فريق C — لا نظام ذاكرة موازٍ هنا.**

## 16. ربط الواجهة — مهام/مساحة عمل/موافقات الخادم

`agent-hub.js` يستدعي `hub-agent-runtime` عبر `fetch` خام واحد مع JWT
الجلسة (لا `supabase.functions.invoke` — يخفي أجسام أخطاء non-2xx خلف
`FunctionsHttpError`). الأقسام: مهام خادم (إنشاء/تنفيذ/إلغاء/إعادة محاولة/
سجل تنفيذات)، عارض رسائل A2A + إرسال كمنسّق، موافقات خادم (اعتماد/رفض).
الفشل يُعرض كما هو بصراحة — بما فيه «تتطلب تطبيق الهجرة 166» قبل تطبيقها.
البيانات التجريبية تبقى موسومة تجريبية؛ لا نجاح يُدَّعى بلا تأكيد خادم.
بلا تعديل لـ `owner-workspace.js` أو `owner-page.js`.

## 17. الملفات

```
supabase/functions/ai-gateway/providers.ts            (جديد)
supabase/functions/ai-gateway/index.ts                (handleTest يفوّض + failure_code)
supabase/functions/ai-gateway/catalog.ts              (label_ar اختياري)
supabase/functions/ai-gateway/protocols.ts            (import type + إصلاح نوع مسبق في Gemini)
supabase/functions/ai-gateway/router.ts               (import type)
supabase/functions/manage-external-integration/index.ts      (hub_save + مساعدان مشتركان)
supabase/functions/manage-external-integration/hub-mapping.js (جديد — JS خالص)
supabase/functions/hub-agent-runtime/index.ts         (جديد — محوّل Deno رفيع)
supabase/functions/hub-agent-runtime/handlers.js      (جديد — المنطق، بلا Deno)
supabase/functions/hub-agent-runtime/runtime-core.js  (جديد — منطق خالص)
assets/js/owner/pages/agent-hub.js                    (مسار الحفظ على الخادم + الاختبار الحقيقي + ربط runtime)
owner/agents.html                                  (قسم «مركز الوكلاء» — لوحات مهام/مساحة عمل/موافقات الخادم)
migrations/165_agent_hub_meta_provider.sql            (جديد — لم تُطبَّق حيًا)
migrations/166_agent_hub_runtime_orchestration.sql    (جديد — مسودة فقط، لم تُطبَّق حيًا)
tests/agent-hub-phase2.test.mjs                       (جديد)
tests/agent-hub-phase2-runtime.test.mjs               (جديد — 31 اختبارًا)
tests/helpers/agent-hub-phase2-providers-probe.mts    (جديد)
tests/agent-hub-announce.test.mjs                     (مُحدَّث)
docs/AGENT_HUB_PHASE2_ARCHITECTURE.md                 (هذا الملف)
docs/AGENT_HUB_API_REFERENCE.md                       (مرجع الواجهات)
docs/AGENT_HUB_PHASE2_IMPLEMENTATION.md               (ما نُفِّذ فعلًا — حسب الحالة)
```
