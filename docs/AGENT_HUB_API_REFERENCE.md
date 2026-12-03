# Agent Hub — Phase 2/3 API Reference (Stages 1 + 2 + 3 + 5-core + 6 + 7)

> **النطاق:** الواجهات التي بُنيت أو وُصلت في المرحلة 2 والمرحلة 3.
> كل الواجهات أدناه عربية الرسائل، وJSON حصرًا.
> **حالة النشر:** `hub_save` و`ai-gateway/test` (بكود المرحلة 2) **مستودع فقط —
> غير منشورة حيًا**. الحي اليوم: `ai-gateway` v31 و`manage-external-integration`
> v38 (كود ما قبل المرحلة 2 + إصلاح الأمان) و**`hub-agent-runtime` v3**
> (Stage 7 — انظر §3؛ dry-run `98dfd67f…` == المنشور). آخر تحديث: 2026-12-03.

## الاتفاقيات

- كل الدوال Edge Functions على مشروع Supabase `srnelrdpqkcntbgudyto`، تُستدعَى
  من الواجهة عبر `supabase.functions.invoke(name, { body })` مع JWT المستخدم —
  **ما عدا `hub-agent-runtime`** الذي تُستدعَى عبر `fetch` خام (انظر §3) لأن
  `invoke` يخفي أجسام أخطاء non-2xx.
- `manage-external-integration` لها `verify_jwt: true`؛ `ai-gateway` و
  `hub-agent-runtime` لهما `verify_jwt: false` مع مصادقة مخصصة داخل الكود
  (JWT مستخدم + استدعاء `is_admin` حيث يلزم؛ و`dispatch_claim` بسرّ الجدولة).
- **لا رد في هذه الواجهات يحمل سرًا أبدًا** — لا `credentials_encrypted` ولا قيمة
  مفتاح؛ `credentials_meta` تحمل قناع المفتاح (`key_mask`) فقط.
- رسائل الخطأ عربية؛ أكواد HTTP: `400` طلب غير صالح، `401` غير مصرَّح،
  `403` ممنوع، `404` غير موجود أو ممنوع الوصول (نفس الرد عمدًا فلا يُستنتج وجود صف)،
  `500` خطأ خادم.

---

## 1. `manage-external-integration` — إجراء `hub_save` **[Implemented — مستودع فقط]**

يحفظ مسودة Hub (`{type, auth, endpoint, perms}` + السر) كصف في
`external_integrations` — إنشاءً أو تدويرًا. السر يُشفَّر بـ AES-GCM
(`INTEGRATIONS_ENC_KEY`) قبل الحفظ ولا يعود في أي رد.

### 1.1 الطلب

```jsonc
POST /functions/v1/manage-external-integration
// Authorization: Bearer <user JWT>
{
  "action": "hub_save",
  "hub_integration_id": "openai",        // أو "anthropic" | "muse" — انظر §1.4
  "draft": {
    "type": "api",                        // "api" فقط في هذه النسخة
    "auth": "api-key",                    // "api-key" فقط في هذه النسخة
    "endpoint": "",                       // اختياري — http(s) صالح أو فارغ
    "perms": { "read": true, "write": false, "exec": false }
  },
  "secret": "sk-...",                     // المفتاح — مرة واحدة، لا يُخزَّن في المتصفح
  "integration_id": "int-…",              // اختياري — التدوير/التحديث؛ غيابه = إنشاء
  "display_name": "OpenAI — الإنتاج"      // اختياري — الافتراضي اسم العرض من Hub
}
```

### 1.2 الرد (نجاح)

```jsonc
{
  "integration": {
    "id": "int-…", "provider": "openai", "display_name": "…",
    "owner_id": "…", "owner_scope": "platform", "is_active": true,
    "priority": 10, "protocol": "openai", "base_url": null, "base_urls": null,
    "credentials_meta": { "key_mask": "sk-…5678", "hub_integration_id": "openai",
                          "hub_perms": { "read": true, "write": false, "exec": false } },
    "capabilities_override": {}, "last_tested_at": null, "last_test_status": null,
    "created_at": "…"
    // بلا credentials_encrypted أبدًا — RETURN_COLUMNS تستثنيه دائمًا
  },
  "hub": { "integration_id": "int-…", "provider": "openai", "status": "configured" }
}
```

### 1.3 الأخطاء

| الحالة | الكود | المعنى |
|---|---|---|
| `منتج «Muse» كوكيل شخصي بلا واجهة برمجية عامة…` | 400 | `hub_integration_id` = `muse-agent` مرفوض — الموديلات عبر `muse` (Meta Model API) |
| `التكامل "…" غير مدعوم في حفظ Hub بهذه النسخة.` | 400 | معرّف Hub غير معروف |
| `مسودة التكامل مفقودة أو غير صالحة.` | 400 | `draft` غائب/غير كائن |
| `نوع التكامل "…" لا يُحفَظ عبر Hub…` | 400 | `type` غير `api` (MCP/CLI تُدار من مساراتها) |
| `حفظ Hub في هذه النسخة يدعم مفتاح API فقط…` | 400 | `auth` غير `api-key` (OAuth/بلا مصادقة غير مدعومين بعد) |
| `مفتاح API مطلوب…` | 400 | `secret` فارغ |
| `نقطة النهاية ليست رابطًا صالحًا…` | 400 | `endpoint` ليس `http(s)://…` |
| `الربط الخارجي مش موجود أو ممنوع الوصول` | 404 | التدوير: الصف غائب أو لا يملكه المتصل (نفس الرد عمدًا) |
| `لا يمكن تغيير مزوّد ربط محفوظ…` | 400 | التدوير: المزوّد في الصف ≠ مزوّد الطلب — احذف وأنشئ جديدًا |
| خطأ `decideCreate` (إنشاء) | 403 | إنشاء تكامل منصة للإداري وحده |
| `فشل الإنشاء: …` / `فشل التحديث: …` | 500 | خطأ قاعدة بيانات |

### 1.4 تعيين معرّفات Hub إلى المزوّدين

| `hub_integration_id` | `provider` في الصف | الاسم المعروض |
|---|---|---|
| `openai` | `openai` | OpenAI |
| `anthropic` | `claude` | Anthropic (Claude) |
| `muse` | `meta` | Meta Model API (Muse models) |
| `muse-agent` | — (مرفوض 400) | Muse (personal agent) — unsupported |

`credentials_meta` تحمل دائمًا `hub_integration_id` + `hub_perms` (من `draft.perms`).
`protocol` يُترَك للخادم (أول بروتوكول في الكتالوج) — لا يُفرَض من الواجهة.
`owner_id` / `owner_scope` يُقرَّران من المتصل (`decideCreate`) — أي قيمة في الطلب
تُتجاهل. التدوير = نفس الإجراء مع `integration_id`؛ التعطيل/الحذف = إجراءا
`update` / `delete` العامان القائمان في الدالة نفسها.

### 1.5 ملاحظات أمنية

- **الدين التقني الموثَّق:** بعد إنشاء صف `telegram_bot` ما زالت الدالة تنسخ
  التوكن نصًا إلى `api_keys.telegram_token` (`mirrorTelegramToLegacyTable`) —
  لا يُحذف ولا يُغيَّر في هذه المرحلة.
- لا تدوير لمفتاح التشفير `INTEGRATIONS_ENC_KEY` نفسه (انظر قرار Vault في
  `AGENT_HUB_PHASE2_ARCHITECTURE.md` §7).

---

## 2. `ai-gateway` — إجراء `test` **[Implemented — مستودع فقط]**

يفحص اتصال تكامل محفوظ مع مزوّده: probe لـ `/models` أولًا، ثم ping توليد
احتياطي (`"ping"`، `max_tokens: 8`). يعمل لأي مزوّد في الكتالوج — بما فيه
`meta` — بلا كود خاص. يحفظ نتيجة الفحص في الصف (`last_tested_at` /
`last_test_status` / `last_test_message`) قبل الرد.

### 2.1 الطلب

```jsonc
POST /functions/v1/ai-gateway
// Authorization: Bearer <user JWT> — إداري فقط (is_admin)
{ "action": "test", "integration_id": "int-…" }
```

الموديل المستخدم في الـping (كسول — يُستعلَم فقط إن فشل الـprobe):
`credentials_meta.model` المحدَّد يدويًا، ثم موديل مفعَّل من
`external_integration_models` (الافتراضي أولًا)، ثم `default_model` في الكتالوج.

### 2.2 الرد (نجاح الاتصال)

```jsonc
{
  "success": true,
  "message": "تم الاتّصال بنجاح مع OpenAI عبر بروتوكول openai",
  "protocol": "openai",
  "endpoint": "https://api.openai.com/v1/models",   // مقنَّع — بلا مفاتيح
  "method": "models",                                 // أو "generate" (ping احتياطي)
  "attempts": [ { "protocol": "openai", "endpoint": "…", "ok": true, "count": 1 } ],
  "failure_code": null,
  "hint": null,
  "latency_ms": 320
}
```

### 2.3 الرد (فشل الاتصال — ما زال HTTP 200)

```jsonc
{
  "success": false,
  "message": "OpenAI رفض الاتّصال (…)",   // عربية، بلا جسم خام من المزوّد
  "protocol": "openai",
  "endpoint": "https://api.openai.com/v1/models",
  "method": "generate",
  "attempts": [ { "protocol": "openai", "endpoint": "…", "ok": false, "count": 0,
                  "error": "OpenAI رفض الاتّصال (…)" } ],
  "failure_code": "invalid_credentials",  // انظر §2.4 — حقل جديد في المرحلة 2
  "hint": "…",                            // تلميح عربي لإصلاح الرابط/المفتاح
  "latency_ms": 41
}
```

### 2.4 `failure_code` — فئات الفشل

| الكود | المعنى | إعادة المحاولة منطقية؟ |
|---|---|---|
| `invalid_credentials` | 401/403 أو «invalid key / unauthorized» | لا — راجع المفتاح |
| `permissions` | 403 بنص صلاحية، أو `insufficient scope` | لا — راجع صلاحيات المفتاح |
| `unsupported_model` | 404 أو «model not found / does not exist» | لا — راجع اسم الموديل أو أعد مزامنة الموديلات |
| `quota` | 402، أو نص رصيد (`insufficient_quota` / `out of credit` / `billing`) — حتى مع 429 | لا — اشحن الرصيد |
| `rate_limit` | 429 بنص حدّ معدل | نعم — انتظر قليلًا |
| `provider_down` | 5xx | نعم |
| `network` | فشل الوصول (fetch) | نعم |
| `timeout` | انتهاء مهلة الاتصال | نعم |
| `unknown` | أي خطأ آخر | نعم |
| `null` | (مع `success: true`) — لا فشل | — |

ترتيب التصنيف مقصود: **نص الرسالة قبل الرقم** — بوابات تُرجع نفاد الرصيد بكود
429. قائمة موديلات فارغة (`{data: []}`) ليست نجاحًا — تسقط إلى ping التوليد.

### 2.5 الأخطاء (HTTP)

| الحالة | الكود | المعنى |
|---|---|---|
| `integration_id مطلوب` | 400 | المعامل غائب |
| `التكامل غير موجود` | 404 | لا صف بهذا المعرف |
| غير إداري | 403 | `resolveCaller` + `is_admin` (الدالة بلا `verify_jwt` — المصادقة داخل الكود) |

---

## 3. `hub-agent-runtime` — Agent Runtime + A2A + تنسيق + موزّع + حوكمة Phase 3 + مراقبة Stage 7 **[Implemented — مستودع + منشور v3]**

دالة جديدة (انظر المعمارية §10–§16 + `AGENT_HUB_PHASE3_ARCHITECTURE.md`). نقطة واحدة `POST /functions/v1/hub-agent-runtime`
بجسم `{ action, ...params }` و36 إجراءً (15 من Phase 2 + 20 حوكمة Phase 3 + `list_activity` للمراقبة — Stage 7، انظر §3.1). المصادقة: JWT مستخدم في ترويسة
`Authorization: Bearer …` + `apikey`؛ التفويض owner-or-admin لكل مهمة/جلسة
(الغائب والممنوع يردّان 404 نفسه). تُستدعَى من الواجهة عبر `fetch` خام —
**لا** `supabase.functions.invoke` (يخفي جسم الخطأ). `verify_jwt: false`
مقصود (المجدول بلا JWT)؛ `dispatch_claim` يحتاج `x-scheduler-secret` فقط.
كل طلب يُسجَّل سطر JSON واحد (`request_id`/`action`/`status`/`latency_ms`)؛
ترويسة `x-request-id` اختيارية للارتباط (وإلا يُولَّد معرّف). خطأ 500 عام
بلا نص خام + `request_id` في الرد.

> ⚠️ **قبل تطبيق الهجرة 166 حيًا:** الإجراءات التي تحتاج جداول/أعمدة/قيم
> CHECK من 166 تردّ **400** «تتطلب تطبيق الهجرة 166» — بلا فشل صامت.
> **قبل تطبيق الهجرة 167 حيًا:** إجراءات الحوكمة الجديدة (ذاكرة/منح/
> ميزانيات وأعمدة الموافقات الجديدة) تردّ **400** «تتطلب تطبيق الهجرة 167»؛
> `memory_list` / `memory_search` / `get_usage` / `list_tools` تعمل جزئيًا
> (أعمدة 164 + بذرة أدوات ثابتة).
> الدالة المنشورة آمنة قبل 166/167؛ التنفيذ الكامل يحتاج تطبيقهما بأمر صريح.

### 3.1 الإجراءات — جدول سريع

| الإجراء | الغرض | المدخلات الأساسية | الرد (نجاح) |
|---|---|---|---|
| `create_task` | إنشاء مهمة + إسنادات | `title`, `strategy`, `agents[]`, `idempotency_key?` | `{ task, deduped }` — مفتاح مكرر يعيد المهمة نفسها |
| `list_tasks` | مهام المالك (أو الكل للإداري) | `status?`, `limit?` | `{ tasks[] }` — الحالات مطبَّعة (§10) |
| `get_task` | مهمة + تنفيذاتها + إسناداتها | `task_id` | `{ task, executions[], assignments[] }` |
| `update_task_status` | انتقال يدوي قانوني فقط | `task_id`, `to` | `{ task }` — غير قانوني → 400 + تدقيق |
| `execute` | تنفيذ مهمة بوكيل واحد | `task_id`, `prompt`/`messages`, `idempotency_key?`, `memory_ids?` | `{ status, reply, usage, execution_id, deduped, memory_loaded, memory_denied }` |
| `run_strategy` | تنفيذ باستراتيجية | `task_id`, `strategy?` (وإلا استراتيجية المهمة), `agents?` (وإلا إسناداتها), `prompt` | `{ status, reply?, steps[], approval_id? }` |
| `cancel_task` | إلغاء + إلغاء التنفيذات الجارية | `task_id` | `{ task }` |
| `retry_task` | إعادة محاولة يدوية من `failed`/`dead_letter` | `task_id` | `{ task, next_idempotency_key }` |
| `list_executions` | سجل تنفيذات مهمة | `task_id` | `{ executions[] }` |
| `send_message` | رسالة A2A بمغلف | `session_id`, `sender_agent_key`, `recipient_agent_key`, `message_type`, `payload`, `correlation_id?`, `task_id?` | `{ message, deduped }` |
| `list_messages` | رسائل جلسة | `session_id`, `limit?` | `{ messages[] }` |
| `list_approvals` | موافقات معلقة (المالك/الكل للإداري) | `status?` | `{ approvals[] }` |
| `decide_approval` | اعتماد/رفض بشري | `approval_id`, `decision: approved\|rejected`, `decision_reason` **(إلزامي عند الرفض)** | `{ approval, task_note }` — هوية وكيل → 403؛ `decided_by` من الجسم يُتجاهَل؛ منتهٍ → 410؛ محسوم → 400؛ المعتمِد المطلوب فقط (أو إداري)؛ اعتماد بوابة تنفيذ → المهمة `pending` (استئناف) |
| `dispatch_claim` | **للمجدول فقط** — مطالبة + تنفيذ مهمة واحدة | — (ترويسة `x-scheduler-secret`) | `{ claimed, task_id?, status?, swept[], skipped[] }` |
| `create_session` | إنشاء جلسة تعاون + مشاركين | `title`, `agents[]` | `{ session }` — المنسّق `orchestrator` مشارك دائمًا |
| `list_activity` **[Stage 7 — المراقبة]** | قراءة سجل التدقيق `ai_agent_activity` | `activity_action?` (بادئة فعل، مثال `task.`)، `task_id?`، `session_id?`، `agent_key?`، `limit?` (≤100) | `{ activity[], total }` — المالك يرى صفوفه فقط، الإداري يرى الكل؛ بلا هوية → 401 |
| `memory_create` **[Phase 3]** | إنشاء عنصر ذاكرة | `title`, `content`, `memory_type` (`agent`/`task`/`conversation`/`workspace`/`knowledge`)، `access_level` (افتراضي `private`)، `category`?، `source`?، `task_id`?، `session_id`?، `expires_at`?، `metadata`? | `{ memory }` — المالك فقط؛ نوع/مستوى غير معروف → 400 |
| `memory_list` **[Phase 3]** | عناصر المالك | `memory_type`?، `access_level`?، `limit`? (≤100) | `{ memory[] }` + علامة `expired` |
| `memory_get` **[Phase 3]** | عنصر واحد | `memory_id` | `{ memory }` — بلا إذن → 404 |
| `memory_update` **[Phase 3]** | تحديث عنصر | `memory_id` + `title`/`content`/`access_level`/`expires_at`/`metadata`/`task_id`/`session_id` | `{ memory }` — مالك العنصر أو إداري |
| `memory_delete` **[Phase 3]** | حذف عنصر | `memory_id` | `{ ok: true }` — مالك العنصر أو إداري |
| `memory_search` **[Phase 3]** | بحث نصي في ذاكرة المالك | `query`، `limit`? (≤50) | `{ results[], search: "keyword", embeddings: false }` |
| `memory_grant` **[Phase 3]** | منح وصول لوكيل | `memory_id`, `agent_key`, `can_read`?, `can_write`?, `can_delete`?, `can_share`?, `expires_at`? | `{ permission }` — **إنسان (مالك/إداري) فقط**؛ هوية وكيل → 403 |
| `memory_revoke` **[Phase 3]** | إلغاء منح | `memory_id`, `agent_key` | `{ ok: true }` — إنسان فقط |
| `memory_list_permissions` **[Phase 3]** | منح عنصر | `memory_id` | `{ permissions[] }` — مالك/إداري |
| `memory_check_access` **[Phase 3]** | حكم وصول | `memory_id`, `agent_key`? | `{ can_read, read_via, can_write, can_delete }` |
| `memory_expire` **[Phase 3]** | كنس منتهي | — | `{ expired_memories, expired_permissions }` — مالك/إداري |
| `request_approval` **[Phase 3]** | إنشاء طلب موافقة مربوط بالحمولة | `action_kind`, `payload`, `risk`?، `explanation`?، `required_approver`?، `expires_in_hours`? (≤168، افتراضي 24) | `{ approval }` — `payload_hash` = SHA-256 |
| `cancel_approval` **[Phase 3]** | إلغاء طلب | `approval_id` | `{ approval }` — من `pending` فقط → `cancelled` |
| `expire_approvals` **[Phase 3]** | كنس طلبات منتهية | — | `{ expired }` |
| `list_tools` **[Phase 3]** | سجل الأدوات | — | `{ tools[], persisted }` — قبل 167: البذرة الثابتة + `persisted: false` |
| `check_tool` **[Phase 3]** | حكم سياسة أداة | `tool_name`, `agent_key`?, `is_model_invoked`?, `approval_id`? | `{ allowed, reason, requiresApproval }` + تدقيق الرفض |
| `get_usage` **[Phase 3]** | تجميع الاستخدام | `window_days`? (افتراضي 30)، `provider`?، `model`?، `agent_key`? | `{ total, by_provider, by_model, cost_available, cost_note }` |
| `set_budget` **[Phase 3]** | إنشاء/تحديث حد ميزانية | `scope_type` (`owner`/`agent`/`task`/`provider`)، `scope_id`، `period` (`daily`/`monthly`/`per_task`)، `max_tokens`?، `max_cost`?، `max_requests`?، `max_delegations`?، `max_concurrent_tasks`? | `{ budget }` — مالك/إداري |
| `list_budgets` **[Phase 3]** | قائمة الحدود | `scope_type`?، `scope_id`?، `period`? | `{ budgets[] }` |
| `delete_budget` **[Phase 3]** | حذف حد | `budget_id` | `{ ok: true }` — مالك/إداري |

### 3.2 أمثلة

**تنفيذ:**
```json
// POST hub-agent-runtime
{ "action": "execute", "task_id": "<uuid>", "prompt": "لخّص هذا", "idempotency_key": "exec-k1" }
// → 200 { "status": "completed", "reply": "…", "usage": { "input_tokens": 10, "output_tokens": 5, "total_tokens": 15 }, "execution_id": "<uuid>", "deduped": false }
```

**فشل قابل لإعادة المحاولة:**
```json
// → 502 { "error": "تجاوزت حدّ المعدّل", "failure_code": "rate_limit", "retryable": true, "status": "pending" }
// المهمة تعود pending مع next_attempt_at بعد ~32.5s (تراجع 30s + jitter).
```

**رسالة A2A:**
```json
{ "action": "send_message", "session_id": "<uuid>", "sender_agent_key": "chatgpt",
  "recipient_agent_key": "claude", "message_type": "agent.delegation",
  "payload": { "text": "راجع هذا" }, "correlation_id": "corr-1", "task_id": "<uuid>" }
// → 200 { "message": { "message_id": "<uuid>", "conversation_id": "<uuid>", "status": "sent", … }, "deduped": false }
```

**بوابة موافقة Phase 3 (فعل محمي بلا موافقة):**
```json
// { "action": "execute", "task_id": "<uuid>", "prompt": "انشر هذا", "action_kind": "external_message" }
// → 403 { "error": "هذا الفعل يتطلب موافقة بشرية.", "code": "approval_required",
//         "approval_id": "<uuid>", "task_status": "waiting_for_approval" }
// بعد الاعتماد البشري: { "action": "decide_approval", "approval_id": "<uuid>", "decision": "approved" }
// → 200 { "status": "approved", "task_status": "pending" } — ثم يُعاد execute مع approval_id نفسه.
```

**تجاوز ميزانية Phase 3:**
```json
// → 429 { "error": "تجاوزت حدّ الميزانية…", "code": "budget_exceeded" } + تدقيق budget.exceeded.
// المهمة تفشل صراحةً (error_code budget_exceeded) — لا إسقاط صامت.
```

### 3.3 الأخطاء

| HTTP | متى | مثال |
|---|---|---|
| 400 | طلب غير صالح / انتقال غير قانوني / تجاوز حد (تفويض 3، وكلاء 5، حمولة 32KB) / يحتاج 166 أو 167 / رفض بلا سبب قرار / قرار باسم مقرِّر آخر | `الانتقال من «pending» إلى «completed» غير قانوني…` |
| 401 | بلا JWT صالح | `Unauthorized — يلزم JWT مستخدم صالح.` |
| 403 | انتحال A2A (مرسِل غير مشارك/مُسند)؛ أو `dispatch_claim` بلا سرّ الجدولة؛ أو هوية وكيل تقرر موافقة/تمنح ذاكرة؛ أو فعل محمي بلا موافقة معتمَدة | `المرسِل «intruder» ليس مشاركًا في الجلسة…` |
| 404 | مهمة/جلسة/موافقة غير موجودة **أو** تخص مالكًا آخر | `المهمة غير موجودة أو ممنوع الوصول.` |
| 409 | تنفيذ جارٍ بنفس مفتاح عدم التكرار؛ أو مهمة قيد التنفيذ؛ أو حمولة موافقة تغيّرت بعد الاعتماد | `تغيّرت حمولة الفعل بعد الاعتماد — الموافقة باطلة.` |
| 410 | قرار على موافقة منتهية | `انتهت صلاحية طلب الموافقة.` |
| 429 | تجاوز حد ميزانية (رموز/تكلفة/طلبات/مهام متزامنة) | `تجاوزت حدّ الميزانية…` |
| 502 | فشل المزوّد أثناء التنفيذ (مع `failure_code` + `retryable`) | `rate_limit` / `invalid_credentials` / `timeout` |
| 503 | `dispatch_claim` بلا `HUB_SCHEDULER_SECRET` مضبوط | `سرّ الجدولة غير مضبوط — dispatch_claim معطَّل.` |

### 3.4 الحالات وأنواع A2A (من 166)

الحالات: `pending, queued, running, waiting_for_agent, waiting_for_approval,
completed, failed, cancelled, dead_letter` (القديمة `assigned/waiting/review/
approval` تُطبَّع عند القراءة فقط). أنواع A2A: `task.request, task.accepted,
task.started, task.completed, task.failed, agent.message, agent.result,
agent.delegation`.

### 3.5 المراقبة — أحداث التدقيق والسجل المنظم (Stage 7)

**أحداث `ai_agent_activity`** (كلها best-effort — فشل الكتابة لا يُفشل الطلب؛
التفاصيل معرّفات وأكواد فقط — بلا محتوى مطالبات أو ذاكرة أو أسرار):

| الحدث | متى يُكتب |
|---|---|
| `task.created` / `task.transition` / `task.executed` / `task.execution_failed` / `task.execution_blocked_budget` / `task.manual_retry` | دورة حياة المهمة والتنفيذ (النجاح والفشل مرة واحدة لكلٍّ — بلا تكرار) |
| `task.dead_letter` | استنفاد المحاولات (من `execute`/`run_strategy`/`dispatch_claim` والكنس العالق) |
| `task.illegal_transition` | انتقال حالة غير قانوني مطلوب |
| `session.created` | إنشاء جلسة تعاون |
| `a2a.message_sent` / `a2a.impersonation_rejected` | رسالة A2A / رفض انتحال |
| `strategy.coordinate_skipped` / `strategy.review_awaiting_approval` | تخطي تنسيق / مراجعة بانتظار موافقة |
| `approval.requested` / `approval.decided` / `approval.cancelled` / `approval.expired` / `approval.resumed` / `approval.binding_rejected` / `approval.missing_skipped` | دورة حياة الموافقات وبوابتها |
| `memory.created` / `memory.updated` / `memory.deleted` / `memory.granted` / `memory.revoked` / `memory.expired` / `memory.injection_pattern_seen` | دورة حياة الذاكرة والمنح |
| `memory.access_denied` | رفض وصول لذاكرة أثناء التنفيذ — مجمَّع (عدد المرفوض/المحمَّل فقط) |
| `tool.rejected` / `budget.set` / `budget.deleted` / `budget.exceeded` | رفض أداة / ميزانية |
| `dispatcher.claimed` / `dispatcher.skipped` / `dispatcher.stale_swept` | مطالبة الموزّع / تخطيه لمهمة بلا وكيل / كنس عالق (التفاصيل تحمل `outcome: requeued\|dead_letter`) |

**سجل المزوّدين:** نجاح النداء في `ai_usage_events` (عبر `logUsage` — توكنات/
تكلفة/زمن)؛ فشل النداء في `ai_integration_logs` (حدث `provider_call_failed`،
`success: false`، التفصيل `code: message` مقتطع 500 حرف — بلا مفاتيح).
صحة المزوّدين في الواجهة = `get_usage` (طلبات/أخطاء/زمن لكل مزوّد).

**السجل المنظم (Edge Function logs):** سطر JSON واحد لكل طلب —
`{level, fn, request_id, action, status, latency_ms, task_id?}`؛ وأخطاء
غير المتوقعة سطر `level: error` بالرسالة مقتطعة فقط. لا احتفاظ تلقائي
لصفوف `ai_agent_activity` / `ai_integration_logs` — انظر دليل التشغيل
(`AGENT_HUB_OPERATIONS_RUNBOOK.md` §4).

---

## 4. واجهات محفوظة — لا تُستخدم من Hub (لكنها قائمة)

| الواجهة | الحالة | لماذا لا يستخدمها Hub |
|---|---|---|
| `test-integration-connection` (فحص + اكتشاف موديلات) | **Implemented** (حي v32) | فحص حقيقي، لكن **بلا فحص `is_admin`** — يعتمد على ظهور الصف في RLS. يبقى لـ `telegram_bot` / `webhook` والاكتشاف القديم؛ لا يُحذف ولا يُكرَّر |
| `agent-manager` إجراء `test_connection` | **Implemented** (حي v34) | فحص وصول لوكيل Hermes فقط — **ليس اختبار اعتماد مزوّد**؛ يُذكر في الواجهة بهذا التوضيح فقط |

---

## 5. ما هو خارج النطاق في هذه المرحلة

- **هجرة الكتالوج 165** (`migrations/165_agent_hub_meta_provider.sql`): ملف SQL
  فقط — يُضيف صف `meta` إلى `ai_provider_catalog` (`ON CONFLICT (id) DO NOTHING`).
  **لم تُطبَّق حيًا**؛ تُطبَّق بأمر صريح من المالك ثم تُسجَّل في
  `supabase_migrations.schema_migrations`. قبل تطبيقها يعمل محوّل `meta` من صف
  اصطناعي مبني من `META_DEFINITION` في `providers.ts`.
- **لا واجهة توليد/بثّ مكشوفة من Hub بعد** — `generate` / `stream` موجودتان في
  عقد `ProviderAdapter` وتُستخدمان داخل `ai-gateway` فقط.
- **لا إدارة مفاتيح Vault** — البقاء على AES-GCM البيئي (انظر المعمارية §7).
- **اتصال حي بأي مزوّد: Not verified** — لا مفتاح موجود؛ يحتاج مفتاحًا من المالك
  عبر المسار الآمن، ثم اختبار `ai-gateway/test` حيًا من بطاقة التكامل.
- **تنفيذ حي عبر `hub-agent-runtime`: Not verified** — الدالة منشورة **v3** لكن
  التنفيذ الكامل يحتاج تطبيق هجرتي 166 و167 حيًا (بأمر صريح) + مفتاح مزوّد حي +
  `HUB_SCHEDULER_SECRET` للموزّع؛ قبل ذلك يردّ 400 «تتطلب تطبيق الهجرة 166/167».
  وظيفة `pg_cron` للموزّع معلّقة في 166 فقط — لم تُنشأ حيًا.
- **سجل الأدوات (tool registry) — Phase 3 [Implemented في المستودع + المنشور v3]:**
  `ai_hub_tools` + بذرة 7 إجراءات خادم + `list_tools` / `check_tool` +
  محرك سياسة (`evaluateToolPolicy`)؛ قائمة السماح الافتراضية للنماذج فارغة
  (`model_invocable=false` للكل). **التنفيذ الفعلي لأدوات من النموذج: Not
  implemented** — أي `tools` في الطلب → 400. لا تنفيذ JS/SQL مولَّد من نموذج أبدًا.
- **الذاكرة — Phase 3 [Implemented في المستودع + المنشور v3]:** CRUD كامل +
  5 أنواع + 5 مستويات وصول + منح إنسان فقط + بحث نصي (بلا embeddings) +
  واجهة إدارة. انظر `AGENT_HUB_PHASE3_ARCHITECTURE.md` و
  `AGENT_HUB_PHASE3_IMPLEMENTATION.md`.
- **هجرة الحوكمة 167** (`migrations/167_agent_hub_phase3_governance.sql`):
  مسودة فرع فقط — **لم تُطبَّق حيًا**؛ تُطبَّق بأمر صريح من المالك ثم تُسجَّل في
  `supabase_migrations.schema_migrations`. قبل تطبيقها تردّ إجراءات الحوكمة
  400 (ما عدا `memory_list` / `memory_search` / `get_usage` / `list_tools` جزئيًا).
