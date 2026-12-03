// ============================================================================
// hub-agent-runtime — hermes-adapter.js (محوّل وكيل Hermes الداخلي).
// ----------------------------------------------------------------------------
//   لماذا محوّل داخل الـ runtime بدل نداء agent-manager/chat عبر HTTP؟
//   (قرار موثّق — انظر HERMES_LINK_DECISION.md في مجلد الهدف.)
//   • agent-manager أدمن حصريًا بـ JWT مستخدم؛ الـ runtime يخدم أيضًا
//     dispatch_claim بلا JWT (service_role فقط)، فلا يوجد توكن صالح يُمرَّر.
//   • chat في agent-manager لا يسجل أي استخدام — يعيد خامًا بلا توكنات
//     ولا تكلفة ولا كتابة، فكان الـ runtime سيعيد تطبيع الاستجابة بنفسه.
//   • قفزة شبكية ثانية + مهلة وكيل افتراضية 10 ثوانٍ (أقصر من مهلة
//     الـ runtime 60 ثانية) — معظم نداءات النموذج كانت ستفشل بالمهلة.
//
//   يعيد executeHermes نفس شكل نتيجة executeProvider تمامًا:
//     { text, model, input_tokens, output_tokens, total_tokens,
//       cost: null, latency_ms, finish_reason, provider: "hermes" }
//   التكلفة null دائمًا — لا يوجد سعر موثّق لنموذج Hermes في سجلات
//   التسعير، ولا تُختلَق أسعار.
//
//   التكرار مع agent-manager محصور في 3 دوال خالصة صغيرة موثقة المصدر:
//   فك التشفير (decryptText)، افتراضيات النموذج (applyHermesModelDefaults)،
//   ومصنّف الأخطاء (classifyProviderError) — بلا تعديل على agent-manager
//   ولا ai-gateway، وبلا نسخة ثالثة من مسار محادثة.
//
//   الأمان: المفتاح يُفك تشفيره محليًا على الخادم فقط (AI_AGENTS_ENC_KEY،
//   AES-GCM) ويُرسَل في ترويسة Authorization إلى نقطة نهاية Hermes وحدها.
//   لا يُعاد المفتاح في أي رد، ولا يُسجَّل في أي سجل، ولا يغادر الخادم.
//   ملف JS خالص (globalThis.crypto + fetch) — يُختبَر بـ node --test
//   مثل handlers.js، بلا أي اعتماد على Deno.
// ============================================================================

export const HERMES_PROVIDER = "hermes";
export const HERMES_DEFAULT_MODEL = "hermes-agent";
export const HERMES_DEFAULT_SLUG = "hermes-agent";
export const HERMES_HEALTH_TIMEOUT_MS = 10_000;
export const HERMES_DEFAULT_TIMEOUT_MS = 60_000;

/** فئات الفشل القابلة لإعادة المحاولة — مطابقة تمامًا لـ
 *  RETRYABLE_FAILURE_CODES في runtime-core.js (نفس المجموعة، لا زيادة). */
export const RETRYABLE_HERMES_FAILURE_CODES = new Set(["rate_limit", "timeout", "provider_down", "network"]);

const FAILURE_MESSAGES = {
    quota: "نفد رصيد المزوّد — أضف رصيدًا أو انتظر.",
    rate_limit: "تجاوزت حدّ المعدّل لدى Hermes — أعد المحاولة لاحقًا.",
    permissions: "ممنوع — Hermes رفض الصلاحية المطلوبة.",
    invalid_credentials: "مفتاح Hermes مرفوض أو مفقود — تحقّق من المفتاح المحفوظ.",
    unsupported_model: "النموذج غير متاح لدى Hermes.",
    provider_down: "عطل مؤقت لدى Hermes — أعد المحاولة.",
    timeout: "انتهت مهلة الاتصال بـ Hermes دون رد — أعد المحاولة لاحقًا.",
    network: "تعذّر الوصول إلى Hermes — تحقّق من الشبكة ومن نقطة النهاية.",
    unknown: "خطأ غير معروف من Hermes — أعد المحاولة، وإن تكرر راجع سجلات الخادم.",
};

function hermesError(code, message, retryable) {
    const e = new Error(message);
    e.code = code;
    e.retryable = retryable === true ? true : RETRYABLE_HERMES_FAILURE_CODES.has(code);
    return e;
}

/** base64 → بايتات (Node: Buffer؛ Deno/المتصفح: atob). */
function base64ToBytes(s) {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "base64"));
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/**
 * فك تشفير مفتاح وكيل — نفس مخطط agent-manager حرفيًا (المصدر الوحيد:
 * decryptText في supabase/functions/agent-manager/index.ts):
 * SHA-256 من AI_AGENTS_ENC_KEY ← AES-GCM، IV 12 بايت في البداية، base64.
 */
export async function decryptHermesKey(encrypted, envKey) {
    if (!envKey) throw hermesError("invalid_credentials", "AI_AGENTS_ENC_KEY غير مضبوط — لا يمكن فك تشفير مفتاح Hermes.");
    if (!encrypted || typeof encrypted !== "string") {
        throw hermesError("invalid_credentials", "لا يوجد مفتاح API محفوظ لوكيل Hermes — أضفه من صفحة الوكلاء.");
    }
    try {
        const keyMaterial = await globalThis.crypto.subtle.digest(
            "SHA-256", new TextEncoder().encode(envKey));
        const key = await globalThis.crypto.subtle.importKey(
            "raw", keyMaterial, { name: "AES-GCM" }, false, ["decrypt"]);
        const combined = base64ToBytes(encrypted);
        const iv = combined.slice(0, 12);
        const data = combined.slice(12);
        const plainBuf = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
        return new TextDecoder().decode(plainBuf);
    } catch {
        throw hermesError("invalid_credentials", "فشل فك تشفير مفتاح Hermes — المفتاح المحفوظ تالف أو بمفتاح بيئة مختلف.");
    }
}

// ---------- مسارات Hermes (نفس قواعد agent-manager حرفيًا) ----------

function hermesSettingPath(agent, key, fallback) {
    const settings = agent?.settings && typeof agent.settings === "object" ? agent.settings : null;
    const raw = settings && typeof settings[key] === "string" ? settings[key].trim() : "";
    const path = raw || fallback;
    return path.startsWith("/") ? path : `/${path}`;
}

/** نقطة نهاية Hermes بلا "/" أخيرة. */
export function hermesBase(agent) {
    return String(agent?.endpoint || "").replace(/\/+$/, "");
}

/** مسار المحادثة: تجاوز من settings.chat_completions_path، وإلا /v1/chat/completions. */
export function hermesChatPath(agent) {
    return hermesSettingPath(agent, "chat_completions_path", "/v1/chat/completions");
}

/**
 * افتراضيات model/provider — نفس قواعد applyHermesModelDefaults في
 * agent-manager حرفيًا: لا model ولا provider → model "hermes-agent"
 * بلا provider؛ وأي قيمة مرسَلة تمرّ بلا أي مساس؛ والدخل لا يُعدَّل.
 */
export function applyHermesModelDefaults(body) {
    const out = { ...(body || {}) };
    const model = typeof out.model === "string" ? out.model.trim() : "";
    const provider = typeof out.provider === "string" ? out.provider.trim() : "";
    if (!model && !provider) {
        out.model = HERMES_DEFAULT_MODEL;
        delete out.provider;
    }
    return out;
}

/**
 * تصنيف خالص من (كود HTTP + نص تفصيلي مختصر) إلى فئة فشل — يطابق
 * classifyProviderError في ai-gateway/providers.ts حرفيًا (نفس ترتيب
 * الفحوص: نص الرسالة قبل الرقم). لا يُمرَّر هنا جسم خام أبدًا — فقط
 * كود ورسالة مختصرة سبق تنقيتها (300 محرفًا).
 */
export function classifyHermesError(status, detail) {
    const d = String(detail || "").toLowerCase();
    if (/insufficient|no credit|out of credit|balance|top up|billing|payment|quota exceeded|quota_exceeded/.test(d) || status === 402) {
        return "quota";
    }
    if (/rate.?limit|too many requests|429/.test(d) || status === 429) return "rate_limit";
    if (/permission|forbidden|not allowed|access denied|insufficient.*scope/.test(d)) return "permissions";
    if (status === 401 || status === 403 || /invalid.*(key|token|api|auth)|unauthorized|authentication|incorrect api key/.test(d)) {
        return "invalid_credentials";
    }
    if (status === 404 || /model.*not (found|exist)|unknown model|does not exist.*model|unsupported.*model|model_not_found/.test(d)) {
        return "unsupported_model";
    }
    if (status !== null && status >= 500) return "provider_down";
    if (/timeout|timed out|abort|deadline exceeded/.test(d)) return "timeout";
    if (/fetch failed|network|econnrefused|enotfound|dns|socket|connection/.test(d)) return "network";
    return "unknown";
}

/**
 * تطبيع استجابة OpenAI chat-completions: نص + استخدام + نموذج + سبب
 * الإنهاء. استجابة بلا choices[0].message تُرفَض (مشوَّهة) — لا نص
 * مختلَق ولا توكنات مختلَقة.
 */
export function normalizeHermesResponse(data, fallbackModel) {
    if (!data || typeof data !== "object" || !Array.isArray(data.choices) || !data.choices.length) {
        throw hermesError("unknown", "رد Hermes غير صالح (بلا choices).");
    }
    const choice = data.choices[0] || {};
    const message = choice.message || {};
    let text = "";
    if (typeof message.content === "string") text = message.content;
    else if (Array.isArray(message.content)) {
        text = message.content.filter((p) => p && p.type === "text" && typeof p.text === "string")
            .map((p) => p.text).join("");
    } else {
        throw hermesError("unknown", "رد Hermes غير صالح (بلا محتوى نصي).");
    }
    const usage = data.usage && typeof data.usage === "object" ? data.usage : {};
    const inputTokens = Number(usage.prompt_tokens) || 0;
    const outputTokens = Number(usage.completion_tokens) || 0;
    return {
        text,
        model: typeof data.model === "string" && data.model ? data.model : (fallbackModel || HERMES_DEFAULT_MODEL),
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: Number(usage.total_tokens) || (inputTokens + outputTokens),
        finish_reason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
    };
}

/** يقرأ صف وكيل Hermes من ai_agents (بالصف المحمَّل أولًا، وإلا بالمعرّف/الـ slug). */
async function resolveHermesAgentRow(adminClient, agent) {
    if (agent?.row && typeof agent.row === "object") return agent.row;
    let query = adminClient.from("ai_agents").select("*");
    if (agent?.agent_id) query = query.eq("id", agent.agent_id);
    else if (agent?.agent_key) query = query.eq("slug", agent.agent_key);
    else query = query.eq("slug", HERMES_DEFAULT_SLUG);
    const { data, error } = await query.maybeSingle();
    if (error) throw hermesError("unknown", "تعذّر قراءة صف وكيل Hermes.");
    if (!data) throw hermesError("unknown", "وكيل Hermes غير مسجّل في ai_agents.");
    return data;
}

/**
 * فحص صحة Hermes العام (GET /health بلا مصادقة — نفس ما يثبته
 * agent-manager/test_connection أصلًا): لا يرمي أبدًا؛ يعيد { ok, ... }.
 * بلا مفتاح في الطلب وبلا مفتاح في الرد.
 */
export async function checkHermesHealth({ agentRow, fetchImpl, timeoutMs } = {}) {
    const fetchFn = fetchImpl || globalThis.fetch;
    const base = hermesBase(agentRow);
    const url = agentRow?.health_endpoint
        ? String(agentRow.health_endpoint)
        : (base ? `${base}/health` : "");
    if (!url) return { ok: false, error: "وكيل Hermes بلا نقطة نهاية مُعدة." };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || HERMES_HEALTH_TIMEOUT_MS);
    const started = Date.now();
    try {
        const res = await fetchFn(url, { method: "GET", signal: controller.signal });
        const text = await res.text();
        let data = null;
        try { data = JSON.parse(text); } catch { data = null; }
        if (!res.ok) return { ok: false, error: `فحص الصحة رد بخطأ (${res.status}).`, latency_ms: Date.now() - started };
        return {
            ok: true,
            status: typeof data?.status === "string" ? data.status : "ok",
            version: typeof data?.version === "string" ? data.version : null,
            latency_ms: Date.now() - started,
        };
    } catch (err) {
        const aborted = err?.name === "AbortError" || /abort/i.test(String(err?.message || ""));
        return { ok: false, error: aborted ? "انتهت مهلة فحص الصحة." : "تعذّر الوصول إلى Hermes.", latency_ms: Date.now() - started };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * ينفّذ محادثة واحدة عبر Hermes ويعيد نفس شكل نتيجة executeProvider.
 * params: { adminClient, envKey, agent, model, messages, maxTokens,
 *           temperature, timeoutMs, fetchImpl? }
 * agent: الكائن المحلول من resolveExecutionTarget ({ agent_id, agent_key, row? }).
 * لا بث في v1 (الـ runtime تنفيذ غير متدفق أصلًا)؛ ولا run_* هنا.
 */
export async function executeHermes(params) {
    const startedMs = Date.now();
    const fetchFn = params.fetchImpl || globalThis.fetch;
    const row = await resolveHermesAgentRow(params.adminClient, params.agent);
    const base = hermesBase(row);
    if (!base) throw hermesError("unknown", "وكيل Hermes بلا endpoint مُعد — سجّل نقطة النهاية من صفحة الوكلاء.");
    const apiKey = await decryptHermesKey(row.api_key_encrypted, params.envKey);
    const url = `${base}${hermesChatPath(row)}`;
    const body = applyHermesModelDefaults({
        model: typeof params.model === "string" && params.model.trim() ? params.model.trim() : undefined,
        messages: params.messages,
        max_tokens: params.maxTokens,
        temperature: params.temperature,
        stream: false,
    });
    const timeoutMs = Number(params.timeoutMs) > 0 ? Number(params.timeoutMs) : HERMES_DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    let text = "";
    try {
        res = await fetchFn(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(body),
            signal: controller.signal,
        });
        text = await res.text();
    } catch (err) {
        const aborted = err?.name === "AbortError" || /abort/i.test(String(err?.message || ""));
        if (aborted) throw hermesError("timeout", FAILURE_MESSAGES.timeout);
        throw hermesError("network", FAILURE_MESSAGES.network);
    } finally {
        clearTimeout(timer);
    }
    const latencyMs = Date.now() - startedMs;
    if (!res.ok) {
        const code = classifyHermesError(res.status, text.slice(0, 300));
        throw hermesError(code, FAILURE_MESSAGES[code]);
    }
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        throw hermesError("unknown", "رد Hermes غير صالح (ليس JSON).");
    }
    const norm = normalizeHermesResponse(data, typeof params.model === "string" ? params.model : null);
    return {
        text: norm.text,
        model: norm.model,
        input_tokens: norm.input_tokens,
        output_tokens: norm.output_tokens,
        total_tokens: norm.total_tokens,
        cost: null,
        latency_ms: latencyMs,
        finish_reason: norm.finish_reason,
        provider: HERMES_PROVIDER,
    };
}
