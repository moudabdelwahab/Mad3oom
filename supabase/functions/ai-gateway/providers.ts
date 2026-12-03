// ============================================================================
// Provider Adapters — واجهة المزوّد الموحّدة (المشتركة بين ai-gateway ووظائف Hub).
// ----------------------------------------------------------------------------
//   ai-gateway (index.ts) كان يستدعي طبقة البروتوكولات مباشرةً (callProvider /
//   discoverModels) ويضمّ منطق فحص الاتصال داخل handleTest. هذه الوحدة تجمع
//   ذلك في عقد موحّد واحد يعمل عليه كل من ai-gateway ووظائف Hub:
//
//     ProviderAdapter = initialize / validateConfiguration / testConnection /
//                       listModels / generate / stream / normalizeError /
//                       extractUsage
//
//   القواعد:
//   • لا بروتوكول جديد هنا: التوليد والاكتشاف يفوضان لـ protocols.ts
//     (openai / anthropic / gemini / custom_http) والكتالوج في catalog.ts.
//     مزوّد جديد = صف في ai_provider_catalog، لا كود جديد.
//   • Meta Model API مزوّد متوافق مع OpenAI (نفس محوّل openai، رابط مختلف
//     وموديلات Muse) — لا محوّل بروتوكول جديد له.
//   • «Muse (personal agent)» منتج استهلاكي بلا واجهة برمجية عامة: يظهر
//     كتعريف بحالة unsupported، ولا يُنشأ له محوّل أبدًا.
//   • stream موجود فقط للبروتوكول المتوافق مع OpenAI؛ بروتوكول Anthropic
//     يرمي خطأ unsupported صريحًا بدل تنفيذ ناقص (لا قدرات مفروضة).
//   • لا مفاتيح في أي رسالة خطأ أو سجل هنا: normalizeError يمرّر فقط فئة
//     الفشل + رسالة البوابة المفهومة، بلا أجسام خام من المزوّد.
//   • هذا الملف بلا أي استيراد jsr: — يُستورَد في اختبارات Node عبر
//     --experimental-strip-types مع mocked fetch (انظر tests/).
// ============================================================================

import type { CatalogRow, IntegrationRow } from "./catalog.ts";
import {
    getCatalogRow, resolveBaseUrl, resolveDiscoveryProtocols, resolveProtocol,
} from "./catalog.ts";
import type { GenerateRequest, GenerateResult, ProtocolAdapter } from "./protocols.ts";
import {
    callProvider, chatEndpointFor, detectBotChallenge, discoverModels, maskUrl,
    readProviderError, resolveProtocolAdapter,
} from "./protocols.ts";
import type { DiscoveredModel } from "./capabilities.ts";
import { computeCost } from "./capabilities.ts";
import type { DiscoveryAttempt } from "./protocols.ts";

// ----------------------------------------------------------------------------
// تعريفات المزوّدين
// ----------------------------------------------------------------------------

export type ProviderStatus = "available" | "unsupported" | "waitlist";

export interface ProviderModel {
    id: string;
    label?: string;
    /** موديل معاينة (قد يتغيّر سعره/سلوكه) — يُعرض كذلك في الواجهة. */
    preview?: boolean;
}

export interface ProviderDefinition {
    id: string;
    label: string;
    labelAr: string;
    protocol: string;
    defaultBaseUrl: string;
    defaultModel: string | null;
    models: ProviderModel[];
    status: ProviderStatus;
    /** لماذا غير متاح — يُعرض حرفيًا في الواجهة عند status !== 'available'. */
    note?: string;
}

/**
 * Meta Model API — الواجهة الرسمية لموديلات Muse (بحث 2026-12-03، وثائق
 * Meta الرسمية dev.meta.ai): متوافقة مع OpenAI على https://api.meta.ai/v1،
 * مصادقة Bearer بمفتاح MODEL_API_KEY. الأسعار الرسمية (Standard لكل مليون
 * توكن): Spark ‏$1.25 دخل / $4.25 خرج؛ Wonder ‏$4 / $20؛ Ember ‏$0.10 / $0.50.
 * لا تستخدم موديلات Contributor (-contributor) لبيانات العملاء — تسمح
 * لميتا بالتدريب عليها.
 */
export const META_BASE_URL = "https://api.meta.ai/v1";
export const META_DEFAULT_MODEL = "muse-spark-1.3";
export const META_MODELS: ProviderModel[] = [
    { id: "muse-spark-1.3", label: "Muse Spark 1.3", },
    { id: "muse-wonder-1.0", label: "Muse Wonder 1.0", preview: true },
    { id: "muse-ember-1.0", label: "Muse Ember 1.0" },
];
export const META_DEFINITION: ProviderDefinition = {
    id: "meta",
    label: "Meta Model API (Muse models)",
    labelAr: "Meta Model API (موديلات Muse)",
    protocol: "openai",
    defaultBaseUrl: META_BASE_URL,
    defaultModel: META_DEFAULT_MODEL,
    models: META_MODELS,
    status: "available",
    note: "موديلات Muse عبر Meta Model API الرسمية (متوافقة مع OpenAI). "
        + "الوصول من مصر غير مؤكَّد حيًا بعد — يحتاج إنشاء مفتاح من dev.meta.ai.",
};

/** منتج «Muse» كوكيل شخصي (muse.ai / تطبيق Meta AI / واتساب): بلا واجهة عامة. */
export const MUSE_AGENT_DEFINITION: ProviderDefinition = {
    id: "muse-agent",
    label: "Muse (personal agent)",
    labelAr: "Muse (الوكيل الشخصي)",
    protocol: "openai",
    defaultBaseUrl: "",
    defaultModel: null,
    models: [],
    status: "unsupported",
    note: "Meta offers no public API for the Muse agent product; "
        + "its models are available via Meta Model API. "
        + "لا توجد واجهة برمجية عامة لمنتج «Muse» كوكيل شخصي؛ موديلاته متاحة عبر Meta Model API.",
};

/**
 * تعريف مزوّد من الكتالوج أو من الثوابت أعلاه.
 * - 'meta' بلا صف في الكتالوج: يُبنى صف اصطناعي من META_DEFINITION حتى يعمل
 *   المحوّل قبل تطبيق هجرة الكتالوج 165؛ صف الكتالوج (إن وُجد) يفوز دائمًا.
 * - 'muse-agent': تعريف unsupported دائمًا، بلا صف كتالوج وبلا محوّل.
 * - غيرهما: لا بد من صف في الكتالوج (وإلا خطأ «غير معرَّف»).
 */
export function getProviderDefinition(
    providerId: string,
    catalog?: Map<string, CatalogRow> | null,
): ProviderDefinition {
    if (providerId === "muse-agent") return MUSE_AGENT_DEFINITION;
    const row = catalog?.get(providerId);
    if (row) {
        return {
            id: row.id,
            label: row.label,
            labelAr: row.label_ar || row.label,
            protocol: row.protocols?.[0] || "openai",
            defaultBaseUrl: row.default_endpoints?.[row.protocols?.[0] || "openai"] || "",
            defaultModel: row.default_model || null,
            models: [],
            status: row.is_enabled ? "available" : "unsupported",
            note: row.is_enabled ? undefined : "المزوّد معطَّل في الكتالوج.",
        };
    }
    if (providerId === "meta") return META_DEFINITION;
    throw new Error(`المزوّد "${providerId}" غير معرَّف في كتالوج المزوّدين`);
}

/**
 * صف كتالوج فعلي للمزوّد: من الكتالوج إن وُجد، وإلا صف اصطناعي من تعريف Meta.
 * يُستخدم عندما يعمل المحوّل قبل تطبيق هجرة الكتالوج.
 */
export function resolveCatalogRowForProvider(
    providerId: string,
    catalog?: Map<string, CatalogRow> | null,
): CatalogRow {
    const row = catalog?.get(providerId);
    if (row) return row;
    if (providerId === "meta") {
        return {
            id: "meta",
            label: META_DEFINITION.label,
            kind: "ai_provider",
            protocols: ["openai"],
            default_endpoints: { openai: META_BASE_URL },
            endpoint_paths: {},
            auth_methods: ["api_key"],
            credential_fields: [{ key: "api_key", label: "API Key", type: "password", required: true }],
            models_discovery: { supported: true, protocol: "openai", path: "/models" },
            default_headers: {},
            requires_base_url: false,
            allows_base_url: true,
            is_enabled: true,
            default_model: META_DEFAULT_MODEL,
        } as CatalogRow;
    }
    throw new Error(`المزوّد "${providerId}" غير معرَّف في كتالوج المزوّدين`);
}

// ----------------------------------------------------------------------------
// تصنيف الأخطاء — فئات الفشل التي يفهمها Hub وواجهته
// ----------------------------------------------------------------------------

export type ProviderFailureCode =
    | "invalid_credentials"
    | "unsupported_model"
    | "permissions"
    | "quota"
    | "rate_limit"
    | "network"
    | "timeout"
    | "provider_down"
    | "unknown";

export interface NormalizedError {
    code: ProviderFailureCode;
    /** رسالة عربية مفهومة، بلا أي جزء من جسم المزوّد الخام. */
    message: string;
    /** هل إعادة المحاولة لاحقًا منطقية؟ */
    retryable: boolean;
}

const FAILURE_MESSAGES: Record<ProviderFailureCode, string> = {
    invalid_credentials: "المفتاح مرفوض — راجع المفتاح في إعدادات الربط.",
    unsupported_model: "الموديل غير مدعوم لدى هذا المزوّد — راجع اسم الموديل أو أعد مزامنة الموديلات.",
    permissions: "المفتاح لا يملك صلاحية هذا الإجراء أو الموديل — راجع صلاحيات المفتاح لدى المزوّد.",
    quota: "رصيد حسابك لدى المزوّد نفد — اشحن الرصيد، أو وجّه هذا الوضع لمزوّد آخر.",
    rate_limit: "تجاوزت حدّ المعدّل المسموح — انتظر قليلًا، أو عرّف مزوّدًا احتياطيًا.",
    network: "تعذّر الوصول إلى المزوّد — تحقّق من الشبكة ومن Base URL.",
    timeout: "انتهت مهلة الاتصال بالمزوّد دون رد — أعد المحاولة لاحقًا.",
    provider_down: "عطل مؤقت لدى المزوّد — أعد المحاولة، أو عرّف مزوّدًا احتياطيًا.",
    unknown: "خطأ غير معروف من المزوّد — أعد المحاولة، وإن تكرر راجع سجلات الخادم.",
};

/**
 * تصنيف خالص من (كود HTTP + نص تفصيلي مختصر) إلى فئة فشل.
 * ترتيب الفحوص مقصود: نص الرسالة قبل الرقم — بوابات تُرجع نفاد الرصيد
 * بكود 429، فالاعتماد على الرقم وحده يعطي نصيحة خاطئة تمامًا.
 * ملاحظة: لا يُمرَّر هنا جسم المزوّد الخام أبدًا — فقط كود ورسالة مختصرة
 * سبق تنقيتها (protocols.ts يقتطع التفصيل عند 300 محرفًا).
 */
export function classifyProviderError(status: number | null, detail: string): ProviderFailureCode {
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

/** يحوّل أي خطأ مرمي (Error / Response / نص) إلى خطأ مصنّف معقَّم. */
export function normalizeProviderError(err: unknown): NormalizedError {
    if (err && typeof err === "object" && "code" in (err as Record<string, unknown>)) {
        const e = err as { code?: unknown; message?: unknown };
        if (typeof e.code === "string" && e.code in FAILURE_MESSAGES) {
            const code = e.code as ProviderFailureCode;
            return { code, message: FAILURE_MESSAGES[code], retryable: code === "rate_limit" || code === "timeout" || code === "provider_down" || code === "network" };
        }
    }
    const name = (err as Error)?.name || "";
    const message = (err as Error)?.message || String(err ?? "");
    if (name === "AbortError" || /aborted|timeout/i.test(message)) {
        return { code: "timeout", message: FAILURE_MESSAGES.timeout, retryable: true };
    }
    // «كود N: ...» — الشكل الذي تنتجه readProviderError في protocols.ts.
    const statusMatch = message.match(/كود\s+(\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : null;
    const code = classifyProviderError(status, message);
    return {
        code,
        message: FAILURE_MESSAGES[code],
        retryable: code === "rate_limit" || code === "timeout" || code === "provider_down" || code === "network",
    };
}

// ----------------------------------------------------------------------------
// فحص الاتصال — منطق probe + ping، منقول من ai-gateway handleTest بلا تغيير
// سلوكي، ليُعاد استخدامه من Hub ووظائف أخرى. لا يكتب في قاعدة البيانات:
// المتصل هو من يحدّث last_tested_at / last_test_status / last_test_message.
// ----------------------------------------------------------------------------

export interface TestOutcome {
    ok: boolean;
    message: string;
    protocol: string;
    endpoint: string | null;
    method: string;
    attempts: DiscoveryAttempt[];
    latencyMs: number;
    failureCode?: ProviderFailureCode;
}

/**
 * فحص اتصال مزوّد: probe لقائمة الموديلات أولًا، ثم نداء توليد ping احتياطيًا.
 * resolveTestModel يُستدعى فقط إن فشل الـ probe (توفيرًا لاستعلام) — يُرجع
 * الموديل الذي سيُستخدم في نداء ping، أو null إن لم يوجد.
 */
export async function testProviderConnection(
    integration: IntegrationRow,
    catalogRow: CatalogRow,
    creds: Record<string, unknown>,
    resolveTestModel: () => Promise<string | null>,
): Promise<TestOutcome> {
    const protocol = resolveProtocol(integration, catalogRow);
    const discoveryProtocols = resolveDiscoveryProtocols(integration, catalogRow);
    const startedAt = Date.now();
    let ok = false;
    let message = "";
    let endpoint: string | null = null;
    let method = "";
    const attempts: DiscoveryAttempt[] = [];

    // (1) أرخص فحص وأدقّه: قائمة الموديلات، على كل بروتوكول يدعمه المزوّد.
    for (const p of discoveryProtocols) {
        const adapter = resolveProtocolAdapter(p);
        if (!adapter.probe) continue;
        method = "models";
        let url = "";
        let count = 0;
        try {
            const base = resolveBaseUrl(integration, catalogRow, p);
            const probe = adapter.probe(base, catalogRow, creds as Record<string, unknown>);
            url = probe.url;
            endpoint = maskUrl(url);
            const res = await fetch(url, probe.init);

            // res.ok وحده لا يكفي: مواقع الويب تُرجع صفحة SPA بكود 200 لأي
            // مسار غير معروف، فكان الفحص يعلن "متصل" وهو لم يلمس API إطلاقًا.
            const contentType = res.headers.get("content-type") || "";
            if (!res.ok) {
                message = `${catalogRow.label} رفض الاتّصال (${await readProviderError(res)})`;
            } else if (!/json/i.test(contentType)) {
                const body = await res.text().catch(() => "");
                const challenge = detectBotChallenge(body);
                message = challenge
                    ? `المضيف ردّ بصفحة تحقّق بشري (${challenge}) — يحجب الطلبات من الخوادم ويطلب كابتشا في متصفّح. `
                      + `الرابط والمفتاح ليسا السبب؛ يلزم استثناء عناوين خوادمك لدى المزوّد أو مضيف API للاتّصال من خادم إلى خادم.`
                    : `الرابط رجّع ${contentType || "محتوى غير معروف"} بدل JSON — هذا مسار موقع وليس واجهة API.`;
            } else {
                // قائمة فارغة ليست نجاحًا: المفتاح قد يكون مقبولًا، لكن الفحص
                // مهمته إثبات وجود موديل قابل للاستخدام — والقائمة الفارغة
                // تسقط إلى ping التوليد، ثم إلى «لا يوجد موديل» إن لم يوجد.
                const text = await res.text().catch(() => "");
                let ids: string[] | null = null;
                try {
                    const parsed = JSON.parse(text) as { data?: unknown };
                    if (Array.isArray(parsed?.data)) {
                        ids = parsed.data
                            .filter((d): d is { id: string } => !!d && typeof (d as { id?: unknown }).id === "string")
                            .map((d) => d.id);
                    }
                } catch {
                    ids = null;
                }
                if (ids !== null && ids.length === 0) {
                    message = `${catalogRow.label} ردّ بقائمة موديلات فارغة — لا موديلات متاحة للاختبار.`;
                } else {
                    ok = true;
                    count = ids?.length ?? 0;
                    message = `تم الاتّصال بنجاح مع ${catalogRow.label} عبر بروتوكول ${p}`;
                }
            }
        } catch (probeErr) {
            message = (probeErr as Error).message;
        }
        attempts.push({ protocol: p, endpoint, ok, count, error: ok ? undefined : message });
        if (ok) break;
    }

    // (2) بوابات كثيرة لا تعرض قائمة موديلات على أي مسار، فالفحص الصادق
    //     الوحيد المتبقي هو نداء توليد حقيقي بأقل تكلفة ممكنة.
    if (!ok) {
        method = "generate";
        const testModel = await resolveTestModel();
        if (!testModel) {
            message = message || "لا يوجد موديل للاختبار — أضِف موديلًا يدويًا من تبويب الموديلات أولًا.";
        } else {
            endpoint = chatEndpointFor(integration, catalogRow, protocol, testModel, creds as Record<string, unknown>);
            try {
                await callProvider(integration, catalogRow, protocol, creds as Record<string, unknown>, {
                    model: testModel,
                    messages: [{ role: "user", content: "ping" }],
                    max_tokens: 8,
                    temperature: 0,
                }, 30_000);
                ok = true;
                message = `تم الاتّصال بنجاح مع ${catalogRow.label} عبر نداء توليد بالموديل ${testModel}`;
            } catch (callErr) {
                const detail = (callErr as Error).message || "";
                // رد فارغ ما زال دليلًا على أن الـ API استُدعي وردّ JSON صالحًا
                if (/رد فارغ/.test(detail)) {
                    ok = true;
                    message = `تم الاتّصال بنجاح مع ${catalogRow.label} (رد قصير) بالموديل ${testModel}`;
                } else {
                    message = `${catalogRow.label} رفض النداء: ${detail}`;
                }
            }
            attempts.push({ protocol, endpoint, ok, count: 0, error: ok ? undefined : message });
        }
    }

    const failureCode = ok ? undefined : normalizeProviderError(new Error(message)).code;
    return { ok, message, protocol, endpoint, method, attempts, latencyMs: Date.now() - startedAt, failureCode };
}

// ----------------------------------------------------------------------------
// المحوّل الموحّد
// ----------------------------------------------------------------------------

export interface ProviderConfig {
    /** المفتاح — لا يُخزَّن هنا أبدًا؛ يُمرَّر لكل نداء ويُنسى بعده. */
    apiKey: string;
    /** اختياري: يتجاوز Base URL الافتراضي (من الكتالوج أو التعريف). */
    baseUrl?: string;
    /** اختياري: يتجاوز الموديل الافتراضي. */
    model?: string;
}

export interface BoundProvider {
    providerId: string;
    protocol: string;
    baseUrl: string;
    model: string | null;
}

export interface UsageSummary {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cost: number | null;
}

export interface ProviderAdapter {
    definition: ProviderDefinition;
    /** تحقق من الإعداد وربطه (بروتوكول + رابط + موديل) — يرمي عند أي نقص. */
    initialize(config: ProviderConfig): BoundProvider;
    /** أخطاء الإعداد (عربي) — فارغة تعني صالحًا. */
    validateConfiguration(config: ProviderConfig): string[];
    testConnection(config: ProviderConfig, testModel?: string | null): Promise<TestOutcome>;
    listModels(config: ProviderConfig): Promise<{ models: DiscoveredModel[]; protocol: string | null; endpoint: string | null; attempts: DiscoveryAttempt[] }>;
    generate(config: ProviderConfig, req: GenerateRequest): Promise<GenerateResult>;
    /** بثّ النص فقط للبروتوكول المتوافق مع OpenAI؛ غيره يرمي unsupported. */
    stream?(config: ProviderConfig, req: GenerateRequest): AsyncGenerator<string>;
    normalizeError(err: unknown): NormalizedError;
    extractUsage(result: GenerateResult, pricing?: { input: number | null; output: number | null }): UsageSummary;
}

/**
 * يبني محوّلًا لمزوّد من صف تكامل + صف كتالوج (أو تعريف Meta الاصطناعي).
 * المزوّد غير المتاح (muse-agent / معطَّل في الكتالوج) يرمي خطأً صريحًا —
 * لا محوّل وهمي لمزوّد لا يعمل.
 */
export function createProviderAdapter(
    providerId: string,
    integration: IntegrationRow,
    catalog?: Map<string, CatalogRow> | null,
): ProviderAdapter {
    const definition = getProviderDefinition(providerId, catalog);
    if (definition.status !== "available") {
        throw new Error(definition.note || `المزوّد "${definition.label}" غير متاح.`);
    }
    const catalogRow = resolveCatalogRowForProvider(providerId, catalog);
    const protocol = resolveProtocol(integration, catalogRow);
    const protocolAdapter: ProtocolAdapter = resolveProtocolAdapter(protocol);

    function credsOf(config: ProviderConfig): Record<string, unknown> {
        return { api_key: config.apiKey };
    }

    function effectiveBaseUrl(config: ProviderConfig): string {
        const override = (config.baseUrl || "").trim();
        if (override) return override.replace(/\/+$/, "");
        return resolveBaseUrl(integration, catalogRow, protocol);
    }

    function validateConfiguration(config: ProviderConfig): string[] {
        const errors: string[] = [];
        if (!config || typeof config.apiKey !== "string" || !config.apiKey.trim()) {
            errors.push("مفتاح API مطلوب — أدخل المفتاح في إعدادات الربط.");
        }
        if (config?.baseUrl) {
            try {
                const u = new URL(config.baseUrl);
                if (u.protocol !== "http:" && u.protocol !== "https:") errors.push("Base URL يجب أن يبدأ بـ http:// أو https://.");
            } catch {
                errors.push("Base URL ليس رابطًا صالحًا.");
            }
        }
        if (providerId === "meta" && config?.model) {
            const known = META_MODELS.map((m) => m.id);
            if (!known.includes(config.model)) {
                errors.push(`الموديل "${config.model}" غير معروف لدى Meta Model API — المتاح: ${known.join(", ")}.`);
            }
        }
        return errors;
    }

    function initialize(config: ProviderConfig): BoundProvider {
        const errors = validateConfiguration(config);
        if (errors.length) throw new Error(errors[0]);
        return {
            providerId,
            protocol,
            baseUrl: effectiveBaseUrl(config),
            model: (config.model || "").trim() || catalogRow.default_model || definition.defaultModel,
        };
    }

    async function testConnection(config: ProviderConfig, testModel?: string | null): Promise<TestOutcome> {
        const bound = initialize(config);
        const model = testModel ?? bound.model;
        // نسخة تكامل بالرابط الفعلي (تجاوز العميل أو الكتالوج) ليفحص ما سيُستخدم فعلًا.
        const probeIntegration: IntegrationRow = {
            ...integration,
            base_url: bound.baseUrl,
            base_urls: { ...(integration.base_urls || {}), [protocol]: bound.baseUrl },
        };
        return await testProviderConnection(probeIntegration, catalogRow, credsOf(config), async () => model);
    }

    async function listModels(config: ProviderConfig) {
        const bound = initialize(config);
        const probeIntegration: IntegrationRow = {
            ...integration,
            base_url: bound.baseUrl,
            base_urls: { ...(integration.base_urls || {}), [protocol]: bound.baseUrl },
        };
        const protocols = resolveDiscoveryProtocols(probeIntegration, catalogRow);
        const outcome = await discoverModels(probeIntegration, catalogRow, protocols, credsOf(config));
        return { models: outcome.models, protocol: outcome.protocol, endpoint: outcome.endpoint, attempts: outcome.attempts };
    }

    async function generate(config: ProviderConfig, req: GenerateRequest): Promise<GenerateResult> {
        const bound = initialize(config);
        const probeIntegration: IntegrationRow = {
            ...integration,
            base_url: bound.baseUrl,
            base_urls: { ...(integration.base_urls || {}), [protocol]: bound.baseUrl },
        };
        return await callProvider(probeIntegration, catalogRow, protocol, credsOf(config), {
            ...req,
            model: req.model || bound.model || "",
        });
    }

    async function* stream(config: ProviderConfig, req: GenerateRequest): AsyncGenerator<string> {
        if (protocol !== "openai") {
            throw new Error(`البثّ غير مدعوم للبروتوكول "${protocol}" في هذه النسخة — استخدم generate بدلًا منه.`);
        }
        const bound = initialize(config);
        const url = protocolAdapter.chatUrl(bound.baseUrl, catalogRow, { ...req, model: req.model || bound.model || "" }, credsOf(config));
        const res = await fetch(url, {
            method: "POST",
            headers: protocolAdapter.headers(credsOf(config), catalogRow),
            body: JSON.stringify({ ...protocolAdapter.buildBody({ ...req, model: req.model || bound.model || "" }) as Record<string, unknown>, stream: true }),
        });
        if (!res.ok || !res.body) {
            throw new Error(await readProviderError(res));
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split("\n");
                buffer = lines.pop() || "";
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed.startsWith("data:")) continue;
                    const payload = trimmed.slice(5).trim();
                    if (!payload || payload === "[DONE]") continue;
                    try {
                        const json = JSON.parse(payload);
                        const delta = json?.choices?.[0]?.delta?.content;
                        if (typeof delta === "string" && delta) yield delta;
                    } catch { /* سطر غير JSON يُتجاهل — البثّ متسامح */ }
                }
            }
        } finally {
            try { reader.releaseLock(); } catch { /* تجاهل */ }
        }
    }

    function extractUsage(result: GenerateResult, pricing?: { input: number | null; output: number | null }): UsageSummary {
        return {
            input_tokens: Number(result.input_tokens) || 0,
            output_tokens: Number(result.output_tokens) || 0,
            total_tokens: Number(result.total_tokens) || 0,
            cost: pricing ? computeCost(result.input_tokens, result.output_tokens, pricing.input, pricing.output) : null,
        };
    }

    const adapter: ProviderAdapter = {
        definition,
        initialize,
        validateConfiguration,
        testConnection,
        listModels,
        generate,
        normalizeError: normalizeProviderError,
        extractUsage,
    };
    if (protocol === "openai") adapter.stream = stream;
    return adapter;
}
