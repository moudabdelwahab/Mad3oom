/**
 * agent-hub-phase2-providers-probe.mts — عقد محوّل المزوّد (Phase 2) ضد fetch وهمي.
 *
 * يُشغَّل من tests/agent-hub-phase2.test.mjs في عملية فرعية بعلم
 * --experimental-strip-types (نفس نمط tests/helpers/mcp-http-probe.mts):
 * الملف المُختبَر مكتوب بـTypeScript لأنه يعمل في Deno داخل الإنتاج، بينما
 * مُشغّل اختبارات المستودع يقتصر على .mjs. الفحص الفعلي يجري هنا على ما
 * تطبعه العملية الفرعية، لا داخلها.
 *
 * بلا أي نداء حيّ: لا مفاتيح حقيقية (قيم 'sk-test-…' وهمية)، لا شبكة —
 * globalThis.fetch يُستبدَل بوهمي لكل سيناريو.
 */
import {
    createProviderAdapter,
    getProviderDefinition,
    classifyProviderError,
    normalizeProviderError,
    testProviderConnection,
    resolveCatalogRowForProvider,
    META_BASE_URL,
    META_DEFAULT_MODEL,
    META_DEFINITION,
    MUSE_AGENT_DEFINITION,
} from "../../supabase/functions/ai-gateway/providers.ts";
import type { CatalogRow, IntegrationRow } from "../../supabase/functions/ai-gateway/catalog.ts";

const checks: Record<string, boolean> = {};
const values: Record<string, unknown> = {};
function check(name: string, cond: unknown) {
    checks[name] = cond === true;
    if (cond !== true) values[name] = String(cond);
}

/* ── كتالوج وهمي (يحاكي الصفوف الحية — بلا صف meta عمدًا) ─────────── */
function fakeCatalog(): Map<string, CatalogRow> {
    const rows: CatalogRow[] = [
        {
            id: "openai", label: "OpenAI", kind: "ai_provider", protocols: ["openai"],
            default_endpoints: { openai: "https://api.openai.com/v1" },
            endpoint_paths: {}, auth_methods: ["api_key"], credential_fields: [],
            models_discovery: { supported: true, protocol: "openai", path: "/models" },
            default_headers: {}, requires_base_url: false, allows_base_url: true,
            is_enabled: true, default_model: "gpt-4o-mini",
        } as CatalogRow,
        {
            id: "claude", label: "Anthropic (Claude)", kind: "ai_provider", protocols: ["anthropic"],
            default_endpoints: { anthropic: "https://api.anthropic.com" },
            endpoint_paths: {}, auth_methods: ["api_key"], credential_fields: [],
            models_discovery: { supported: true, protocol: "anthropic", path: "/v1/models" },
            default_headers: {}, requires_base_url: false, allows_base_url: true,
            is_enabled: true, default_model: "claude-3-5-haiku-20241022",
        } as CatalogRow,
    ];
    return new Map(rows.map((r) => [r.id, r]));
}

function fakeIntegration(provider: string, baseUrl?: string): IntegrationRow {
    return {
        id: "int-test-1", provider, display_name: "test", protocol: null,
        base_url: baseUrl || null, base_urls: null, credentials_encrypted: null,
        credentials_meta: {}, capabilities_override: {}, is_active: true, priority: 10,
    } as IntegrationRow;
}

/* ── fetch وهمي ─────────────────────────────────────────────────────── */
type Route = (url: string, init: unknown) => Response | Promise<Response> | null;
let route: Route = () => null;

function mockResponse(status: number, body: unknown, contentType = "application/json"): Response {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { "content-type": contentType } });
}

function sseResponse(chunks: string[]): Response {
    const enc = new TextEncoder();
    const stream = new ReadableStream({
        start(c) {
            for (const ch of chunks) c.enqueue(enc.encode(ch));
            c.close();
        },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const realFetch = globalThis.fetch;
async function withFetch(r: Route, fn: () => Promise<void>) {
    route = r;
    globalThis.fetch = (async (url: unknown, init?: unknown) => {
        const res = await route(String(url), init);
        if (res) return res;
        throw new Error(`mock fetch: no route for ${String(url)}`);
    }) as typeof fetch;
    try {
        await fn();
    } finally {
        globalThis.fetch = realFetch;
        route = () => null;
    }
}

/* ── 1) تعريفات المزوّدين ─────────────────────────────────────────── */
check("meta: base_url الرسمي https://api.meta.ai/v1", META_BASE_URL === "https://api.meta.ai/v1");
check("meta: الموديل الافتراضي muse-spark-1.3", META_DEFAULT_MODEL === "muse-spark-1.3");
check("meta: الموديلات الثلاثة بالترتيب الصحيح",
    JSON.stringify(META_DEFINITION.models.map((m) => m.id)) === JSON.stringify(["muse-spark-1.3", "muse-wonder-1.0", "muse-ember-1.0"]));
check("meta: wonder معاينة وspark ليس كذلك",
    META_DEFINITION.models.find((m) => m.id === "muse-wonder-1.0")?.preview === true
    && META_DEFINITION.models.find((m) => m.id === "muse-spark-1.3")?.preview !== true);
check("meta: بلا صف كتالوج — الصف الاصطناعي من التعريف يعمل",
    resolveCatalogRowForProvider("meta", fakeCatalog()).default_endpoints.openai === "https://api.meta.ai/v1"
    && resolveCatalogRowForProvider("meta", fakeCatalog()).default_model === "muse-spark-1.3");
check("meta: تعريف الكتالوج (إن وُجد) يفوز على الاصطناعي", (() => {
    const cat = fakeCatalog();
    const row = { ...resolveCatalogRowForProvider("meta", cat), default_endpoints: { openai: "https://custom.example/v1" } } as CatalogRow;
    cat.set("meta", row);
    return resolveCatalogRowForProvider("meta", cat).default_endpoints.openai === "https://custom.example/v1";
})());
check("muse-agent: تعريف unsupported مع ملاحظة عدم وجود API",
    MUSE_AGENT_DEFINITION.status === "unsupported"
    && /no public API/i.test(MUSE_AGENT_DEFINITION.note || ""));
check("muse-agent: getProviderDefinition يعيده دائمًا unsupported",
    getProviderDefinition("muse-agent", fakeCatalog()).status === "unsupported");
check("muse-agent: createProviderAdapter يرمي ولا يبني محوّلًا وهميًا", (() => {
    try {
        createProviderAdapter("muse-agent", fakeIntegration("muse-agent"), fakeCatalog());
        return "لم يرمِ";
    } catch (e) {
        return /no public API/i.test((e as Error).message);
    }
})());
check("unknown provider: يرمي «غير معرَّف» بدل محوّل افتراضي", (() => {
    try {
        createProviderAdapter("nope", fakeIntegration("nope"), fakeCatalog());
        return "لم يرمِ";
    } catch (e) {
        return /غير معرَّف/.test((e as Error).message);
    }
})());

/* ── 2) عقد المحوّل: الطرق الثماني ─────────────────────────────────── */
for (const pid of ["openai", "claude", "meta"]) {
    const adapter = createProviderAdapter(pid, fakeIntegration(pid === "claude" ? "claude" : pid === "meta" ? "meta" : "openai"), fakeCatalog());
    const methods = ["initialize", "validateConfiguration", "testConnection", "listModels", "generate", "normalizeError", "extractUsage"];
    check(`${pid}: الطرق السبع موجودة`, methods.every((m) => typeof (adapter as unknown as Record<string, unknown>)[m] === "function"));
    check(`${pid}: stream ${pid === "claude" ? "غير مرفق (anthropic غير مدعوم)" : "مرفق (openai-compatible)"}`,
        pid === "claude" ? adapter.stream === undefined : typeof adapter.stream === "function");
}

/* ── 3) validateConfiguration / initialize ────────────────────────── */
{
    const openai = createProviderAdapter("openai", fakeIntegration("openai"), fakeCatalog());
    check("validate: مفتاح فارغ مرفوض", openai.validateConfiguration({ apiKey: "  " }).length === 1);
    check("validate: base_url غير صالح مرفوض", openai.validateConfiguration({ apiKey: "sk-test-12345678", baseUrl: "notaurl" }).length === 1);
    check("validate: base_url ftp مرفوض", openai.validateConfiguration({ apiKey: "sk-test-12345678", baseUrl: "ftp://x.example" }).length === 1);
    check("validate: إعداد صالح بلا أخطاء", openai.validateConfiguration({ apiKey: "sk-test-12345678" }).length === 0);
    check("initialize: يرمي عند مفتاح مفقود", (() => {
        try { openai.initialize({ apiKey: "" }); return "لم يرمِ"; } catch { return true; }
    })());
    check("initialize: يربط البروتوكول والرابط والموديل", (() => {
        const b = openai.initialize({ apiKey: "sk-test-12345678" });
        return b.providerId === "openai" && b.protocol === "openai" && b.baseUrl === "https://api.openai.com/v1" && b.model === "gpt-4o-mini";
    })());
    const meta = createProviderAdapter("meta", fakeIntegration("meta"), fakeCatalog());
    check("validate(meta): موديل غير معروف مرفوض مع قائمة المتاح", (() => {
        const errs = meta.validateConfiguration({ apiKey: "sk-test-12345678", model: "gpt-4o" });
        return errs.length === 1 && errs[0].includes("muse-spark-1.3");
    })());
    check("validate(meta): موديلات Muse الثلاثة مقبولة", ["muse-spark-1.3", "muse-wonder-1.0", "muse-ember-1.0"]
        .every((m) => meta.validateConfiguration({ apiKey: "sk-test-12345678", model: m }).length === 0));
    check("initialize(meta): رابط Meta + الموديل الافتراضي", (() => {
        const b = meta.initialize({ apiKey: "sk-test-12345678" });
        return b.baseUrl === "https://api.meta.ai/v1" && b.model === "muse-spark-1.3";
    })());
}

/* ── 4) تصنيف الأخطاء ─────────────────────────────────────────────── */
const classifyCases: Array<[number | null, string, string]> = [
    [401, "Incorrect API key provided", "invalid_credentials"],
    [403, "Incorrect API key provided", "invalid_credentials"],
    [403, "permission denied for model", "permissions"],
    [404, "The model `gpt-x` does not exist", "unsupported_model"],
    [null, "model_not_found", "unsupported_model"],
    [402, "payment required", "quota"],
    [429, "insufficient_quota: you exceeded your quota", "quota"],
    [429, "rate limit exceeded", "rate_limit"],
    [500, "internal server error", "provider_down"],
    [503, "service unavailable", "provider_down"],
    [null, "fetch failed", "network"],
    [null, "timeout of 30000ms exceeded", "timeout"],
    [null, "something odd", "unknown"],
];
for (const [status, detail, expected] of classifyCases) {
    check(`classify: ${status}/${detail.slice(0, 24)} → ${expected}`, classifyProviderError(status, detail) === expected);
}
check("normalize: AbortError → timeout قابل لإعادة المحاولة", (() => {
    const n = normalizeProviderError(Object.assign(new Error("aborted"), { name: "AbortError" }));
    return n.code === "timeout" && n.retryable === true;
})());
check("normalize: رسالته عربية ثابتة بلا نص خام من المزوّد", (() => {
    const n = normalizeProviderError(new Error("كود 401: Incorrect API key sk-test-SECRET"));
    return n.code === "invalid_credentials" && !n.message.includes("sk-test-SECRET") && !n.message.includes("Incorrect");
})());

/* ── 5) extractUsage ──────────────────────────────────────────────── */
{
    const openai = createProviderAdapter("openai", fakeIntegration("openai"), fakeCatalog());
    // computeCost: الأسعار بالدولار لكل توكن (لا لكل مليون) — 100×0.000002 + 50×0.000008.
    const u = openai.extractUsage({ text: "hi", input_tokens: 100, output_tokens: 50, total_tokens: 150, tool_calls: [] }, { input: 0.000002, output: 0.000008 });
    check("extractUsage: توكنات + تكلفة محسوبة", u.input_tokens === 100 && u.output_tokens === 50 && u.total_tokens === 150 && Math.abs((u.cost || 0) - 0.0006) < 1e-12);
    const u2 = openai.extractUsage({ text: "hi", input_tokens: 1, output_tokens: 2, total_tokens: 3, tool_calls: [] });
    check("extractUsage: بلا أسعار → cost null", u2.cost === null);
}

/* ── 6) testConnection / listModels / generate ضد fetch وهمي ─────── */
async function runNetworkChecks() {
    const catalog = fakeCatalog();

    // نجاح probe عبر /models (OpenAI)
    await withFetch(async (url) => {
        if (url === "https://api.openai.com/v1/models") return mockResponse(200, { data: [{ id: "gpt-4o-mini" }] });
        return null;
    }, async () => {
        const adapter = createProviderAdapter("openai", fakeIntegration("openai"), catalog);
        const out = await adapter.testConnection({ apiKey: "sk-test-12345678" });
        check("test(openai): probe /models ناجح → ok + method models", out.ok === true && out.method === "models");
        check("test(openai): الرسالة لا تحوي المفتاح", !out.message.includes("sk-test-12345678"));
        const listed = await adapter.listModels({ apiKey: "sk-test-12345678" });
        check("listModels(openai): يعيد موديلات القائمة", listed.models.some((m) => m.model_id === "gpt-4o-mini"));
    });

    // Meta: probe + قائمة موديلات Muse الثلاثة
    await withFetch(async (url) => {
        if (url === "https://api.meta.ai/v1/models") return mockResponse(200, { data: [{ id: "muse-spark-1.3" }, { id: "muse-wonder-1.0" }, { id: "muse-ember-1.0" }] });
        return null;
    }, async () => {
        const adapter = createProviderAdapter("meta", fakeIntegration("meta"), catalog);
        const out = await adapter.testConnection({ apiKey: "sk-test-12345678" });
        check("test(meta): probe ناجح على https://api.meta.ai/v1", out.ok === true && (out.endpoint || "").startsWith("https://api.meta.ai/v1"));
        const listed = await adapter.listModels({ apiKey: "sk-test-12345678" });
        check("listModels(meta): موديلات Muse الثلاثة", JSON.stringify(listed.models.map((m) => m.model_id).sort()) === JSON.stringify(["muse-ember-1.0", "muse-spark-1.3", "muse-wonder-1.0"]));
    });

    // 401 → invalid_credentials، ولا نجاح كاذب
    await withFetch(async (url) => {
        if (url === "https://api.openai.com/v1/models") return mockResponse(401, { error: { message: "Incorrect API key provided" } });
        if (url === "https://api.openai.com/v1/chat/completions") return mockResponse(401, { error: { message: "Incorrect API key provided" } });
        return null;
    }, async () => {
        const adapter = createProviderAdapter("openai", fakeIntegration("openai"), catalog);
        const out = await adapter.testConnection({ apiKey: "sk-test-WRONG" }, "gpt-4o-mini");
        check("test(openai/401): فشل + failureCode invalid_credentials", out.ok === false && out.failureCode === "invalid_credentials");
        check("test(openai/401): الرسالة لا تحوي المفتاح الخاطئ", !out.message.includes("sk-test-WRONG"));
    });

    // 429 بنص رصيد → quota (لا rate_limit) — ترتيب الفحص بالنص قبل الرقم
    await withFetch(async (url) => {
        if (url === "https://api.openai.com/v1/models") return mockResponse(429, { error: { message: "insufficient_quota: you exceeded your current quota" } });
        if (url === "https://api.openai.com/v1/chat/completions") return mockResponse(429, { error: { message: "insufficient_quota" } });
        return null;
    }, async () => {
        const out = await testProviderConnection(fakeIntegration("openai"), catalog.get("openai")!, { api_key: "sk-test-12345678" }, async () => "gpt-4o-mini");
        check("test(429+quota): يصنَّف quota لا rate_limit", out.ok === false && out.failureCode === "quota");
    });

    // 404 موديل في ping الاحتياطي → unsupported_model
    await withFetch(async (url) => {
        if (url === "https://api.openai.com/v1/models") return mockResponse(404, { error: { message: "not found" } });
        if (url === "https://api.openai.com/v1/chat/completions") return mockResponse(404, { error: { message: "The model `gpt-nope` does not exist" } });
        return null;
    }, async () => {
        const out = await testProviderConnection(fakeIntegration("openai"), catalog.get("openai")!, { api_key: "sk-test-12345678" }, async () => "gpt-nope");
        check("test(404 model): يصنَّف unsupported_model", out.ok === false && out.failureCode === "unsupported_model");
    });

    // عطل شبكة كامل → network
    await withFetch(async () => { throw new TypeError("fetch failed"); }, async () => {
        const out = await testProviderConnection(fakeIntegration("openai"), catalog.get("openai")!, { api_key: "sk-test-12345678" }, async () => "gpt-4o-mini");
        check("test(network): فشل fetch → network", out.ok === false && out.failureCode === "network");
    });

    // رد HTML (صفحة SPA) على probe ثم على ping → فشل، لا نجاح كاذب من 200
    await withFetch(async () => mockResponse(200, "<html><body>SPA</body></html>", "text/html"), async () => {
        const out = await testProviderConnection(fakeIntegration("openai"), catalog.get("openai")!, { api_key: "sk-test-12345678" }, async () => "gpt-4o-mini");
        check("test(html): رد HTML لا يُحسب اتصالًا", out.ok === false);
    });

    // probe يفشل (404) ثم ping ينجح → ok بطريقة generate
    await withFetch(async (url, init) => {
        if (url === "https://api.openai.com/v1/models") return mockResponse(404, { error: { message: "not found" } });
        if (url === "https://api.openai.com/v1/chat/completions") {
            const body = JSON.parse(String((init as { body?: string }).body || "{}"));
            if (body.messages?.[0]?.content === "ping" && body.max_tokens === 8) {
                return mockResponse(200, { choices: [{ message: { content: "pong" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } });
            }
        }
        return null;
    }, async () => {
        const out = await testProviderConnection(fakeIntegration("openai"), catalog.get("openai")!, { api_key: "sk-test-12345678" }, async () => "gpt-4o-mini");
        check("test(ping fallback): probe فاشل + ping ناجح → ok بطريقة generate", out.ok === true && out.method === "generate");
    });

    // generate عبر Claude (anthropic) — جسم messages ورأس x-api-key
    await withFetch(async (url, init) => {
        if (url === "https://api.anthropic.com/v1/messages") {
            const headers = (init as { headers?: Record<string, string> }).headers || {};
            const body = JSON.parse(String((init as { body?: string }).body || "{}"));
            if (headers["x-api-key"] === "sk-test-12345678" && headers["anthropic-version"] === "2023-06-01" && body.model === "claude-3-5-haiku-20241022") {
                return mockResponse(200, { content: [{ type: "text", text: "أهلًا" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 2 } });
            }
        }
        return null;
    }, async () => {
        const adapter = createProviderAdapter("claude", fakeIntegration("claude"), catalog);
        const res = await adapter.generate({ apiKey: "sk-test-12345678" }, { model: "claude-3-5-haiku-20241022", messages: [{ role: "user", content: "مرحبًا" }] });
        check("generate(claude): نص + توكنات عبر Messages API", res.text === "أهلًا" && res.input_tokens === 5 && res.output_tokens === 2);
    });

    // generate عبر Meta (openai-compatible) — Bearer + chat/completions
    await withFetch(async (url, init) => {
        if (url === "https://api.meta.ai/v1/chat/completions") {
            const headers = (init as { headers?: Record<string, string> }).headers || {};
            const body = JSON.parse(String((init as { body?: string }).body || "{}"));
            if (headers.Authorization === "Bearer sk-test-12345678" && body.model === "muse-spark-1.3") {
                return mockResponse(200, { choices: [{ message: { content: "hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } });
            }
        }
        return null;
    }, async () => {
        const adapter = createProviderAdapter("meta", fakeIntegration("meta"), catalog);
        const res = await adapter.generate({ apiKey: "sk-test-12345678" }, { model: "muse-spark-1.3", messages: [{ role: "user", content: "hi" }] });
        check("generate(meta): نص عبر chat/completions المتوافقة", res.text === "hello" && res.total_tokens === 5);
    });

    // stream عبر OpenAI — تجميع دلتا SSE
    await withFetch(async (url) => {
        if (url === "https://api.openai.com/v1/chat/completions") {
            return sseResponse([
                `data: {"choices":[{"delta":{"content":"hel"}}]}\n\n`,
                `data: {"choices":[{"delta":{"content":"lo"}}]}\n\n`,
                `data: [DONE]\n\n`,
            ]);
        }
        return null;
    }, async () => {
        const adapter = createProviderAdapter("openai", fakeIntegration("openai"), catalog);
        let text = "";
        for await (const delta of adapter.stream!({ apiKey: "sk-test-12345678" }, { model: "gpt-4o-mini", messages: [{ role: "user", content: "hi" }] })) {
            text += delta;
        }
        check("stream(openai): دلتا SSE تُجمَّع بالنص الكامل", text === "hello");
    });

    // stream عبر Meta — نفس المسار المتوافق
    await withFetch(async (url) => {
        if (url === "https://api.meta.ai/v1/chat/completions") {
            return sseResponse([`data: {"choices":[{"delta":{"content":"ok"}}]}\n\n`, `data: [DONE]\n\n`]);
        }
        return null;
    }, async () => {
        const adapter = createProviderAdapter("meta", fakeIntegration("meta"), catalog);
        let text = "";
        for await (const delta of adapter.stream!({ apiKey: "sk-test-12345678" }, { model: "muse-spark-1.3", messages: [{ role: "user", content: "hi" }] })) {
            text += delta;
        }
        check("stream(meta): بثّ متوافق مع OpenAI", text === "ok");
    });

    // بلا موديل للاختبار ولا probe — الفرعان:
    // (أ) probe فشل بخطأ صريح (404): خطأ الـprobe هو المُبلَّغ، بلا ping.
    await withFetch(async (url) => {
        if (url === "https://api.openai.com/v1/models") return mockResponse(404, { error: { message: "not found" } });
        return null;
    }, async () => {
        const out = await testProviderConnection(fakeIntegration("openai"), catalog.get("openai")!, { api_key: "sk-test-12345678" }, async () => null);
        check("test(no model + probe 404): خطأ الـprobe يُبلَّغ بلا ping", out.ok === false && out.failureCode === "unsupported_model" && /404/.test(out.message) && out.method === "generate");
    });
    // (ب) probe بلا موديلات وبلا خطأ (قائمة فارغة): ليست نجاحًا — تسقط إلى
    // ping التوليد، ثم إلى رسالة القائمة الفارغة إن لم يوجد موديل.
    await withFetch(async (url) => {
        if (url === "https://api.openai.com/v1/models") return mockResponse(200, { data: [] });
        return null;
    }, async () => {
        const out = await testProviderConnection(fakeIntegration("openai"), catalog.get("openai")!, { api_key: "sk-test-12345678" }, async () => null);
        check("test(no model + قائمة فارغة): ليست نجاحًا كاذبًا", out.ok === false && /قائمة موديلات فارغة/.test(out.message) && out.method === "generate");
    });
}

await runNetworkChecks();

console.log(JSON.stringify({ checks, values }));
