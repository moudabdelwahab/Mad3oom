// ============================================================================
// hub-agent-runtime — نقطة تشغيل الوكلاء (Agent Runtime) + A2A + التنسيق.
// ----------------------------------------------------------------------------
//   لماذا دالة جديدة بدل توسيع agent-manager؟ (قرار موثّق)
//   • agent-manager هرمسيّ التوجه: صفوف ai_agents + فحص /health + مسارات
//     /v1/chat/completions و /v1/runs ضد نقاط نهاية الوكيل + Northflank،
//     وبوابة إدارية حصرية (is_admin فقط).
//   • هذا الـ runtime مزوّد-التوجه ومهمة-التوجه: تنفيذ عبر محوّلات
//     ai-gateway الموحّدة (providers.ts — بلا طبقة محوّل مكررة)، وتفويض
//     owner-or-admin لكل مهمة/جلسة، وA2A، وتنسيق استراتيجيات، وموزّع دائم.
//     دمج النموذجين في ملف واحد كان سيخلط بوابتي تفويض ونموذجي تنفيذ.
//   • إعادة الاستخدام: providers.ts + catalog.ts + protocols.ts +
//     capabilities.ts + crypto.ts + usage.ts من ../ai-gateway — لا نسخة
//     ثانية من طبقة المزوّدين.
//
//   المصادقة (verify_jwt=false عمدًا — مثل ai-gateway):
//   • pg_cron لا يحمل JWT مستخدم؛ المجدول يُصادَق بسرّ x-scheduler-secret.
//     لذلك التحقق داخل الكود: JWT مستخدم صالح + is_admin لإجراءات
//     المستخدم، وسرّ المجدول (أو service_role داخلي) لـ dispatch_claim.
//     بلا سرّ مجدول مضبوط (HUB_SCHEDULER_SECRET) يفشل dispatch_claim
//     مغلقًا (503) — لا مطالبة بلا سرّ أبدًا.
//   • لا يُنفَّذ JS/SQL مولَّد من نموذج أبدًا؛ الأدوات عبر قائمة سماح
//     فارغة (أي tools تُرفَض 400). التنفيذ at-most-once + مفاتيح عدم
//     تكرار — لا ادعاء exactly-once.
//   • الإجراءات التي تحتاج مخطط 166 تُرجع 400 صريحًا حتى تُطبَّق الهجرة
//     (انظر handlers.js: REQUIRES_MIGRATION_166)؛ وإجراءات حوكمة Phase 3
//     (أعمدة الذاكرة/الموافقات، سجل الأدوات، الميزانيات) تُرجع 400 صريحًا
//     «تتطلب تطبيق الهجرة 167» حتى تُطبَّق (REQUIRES_MIGRATION_167).
// ============================================================================

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

import { handleHubRuntime } from "./handlers.js";
import { createProviderAdapter } from "../ai-gateway/providers.ts";
import { loadCatalog, getCatalogRow } from "../ai-gateway/catalog.ts";
import { decryptJson } from "../ai-gateway/crypto.ts";
import { logUsage, lookupModelPricing } from "../ai-gateway/usage.ts";
import { executeHermes as executeHermesAdapter } from "./hermes-adapter.js";

const CORS_HEADERS: Record<string, string> = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-scheduler-secret, x-request-id",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    // تخزين مؤقت لرد preflight يومًا كاملًا: يقلّل طلبات OPTIONS التي قد
    // تفشل شبكيًا قبل وصول POST أصلًا (حادثتا 2026-12-11). المتصفحات قد
    // تقيّد القيمة بسقفها الخاص — لا ضرر.
    "Access-Control-Max-Age": "86400",
};

function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SCHEDULER_SECRET = Deno.env.get("HUB_SCHEDULER_SECRET") || "";

const INTEGRATION_COLUMNS = "id, provider, display_name, protocol, base_url, base_urls, credentials_encrypted, credentials_meta, capabilities_override, is_active, priority";

interface Caller {
    internal: boolean;
    userId: string | null;
    isAdmin: boolean;
}

/** مثل ai-gateway: service_role = داخلي موثوق؛ غيره JWT مستخدم + is_admin. */
async function resolveCaller(req: Request, body: Record<string, any>): Promise<Caller | null> {
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) return null;
    if (SERVICE_ROLE_KEY && token === SERVICE_ROLE_KEY) {
        return { internal: true, userId: null, isAdmin: false }; // D-11 system actor
    }
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
        global: { headers: { Authorization: authHeader } },
    });
    const { data, error } = await userClient.auth.getUser();
    if (error || !data?.user) return null;
    const { data: isAdminData } = await userClient.rpc("is_admin");
    return { internal: false, userId: data.user.id, isAdmin: !!isAdminData };
}

/** مقارنة ثابتة الزمن تقريبًا لسرّ المجدول (بلا تسريب طول). */
function secretsEqual(a: string, b: string): boolean {
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

async function resolveIntegration(adminClient: any, provider: string) {
    const { data } = await adminClient
        .from("external_integrations")
        .select("id, provider, is_active, priority")
        .eq("provider", provider)
        .eq("is_active", true)
        .order("priority", { ascending: false })
        .limit(1)
        .maybeSingle();
    return data || null;
}

async function executeProviderReal(adminClient: any, params: {
    provider: string;
    integrationId: string;
    model: string | null;
    messages: { role: string; content: string }[];
    maxTokens: number;
    temperature: number;
    timeoutMs: number;
    sessionId?: string | null;
    userId?: string | null;
}) {
    const { data: integration } = await adminClient
        .from("external_integrations").select(INTEGRATION_COLUMNS).eq("id", params.integrationId).maybeSingle();
    if (!integration) {
        const e = new Error("التكامل غير موجود.") as Error & { code?: string; retryable?: boolean };
        e.code = "invalid_credentials"; e.retryable = false; throw e;
    }
    if (!integration.credentials_encrypted) {
        const e = new Error("لا توجد مفاتيح محفوظة لهذا التكامل.") as Error & { code?: string; retryable?: boolean };
        e.code = "invalid_credentials"; e.retryable = false; throw e;
    }
    const catalog = await loadCatalog(adminClient);
    const catalogRow = getCatalogRow(catalog, integration.provider);
    let creds: Record<string, any>;
    try {
        creds = await decryptJson(integration.credentials_encrypted);
    } catch {
        const e = new Error("فشل فك تشفير مفاتيح التكامل.") as Error & { code?: string; retryable?: boolean };
        e.code = "invalid_credentials"; e.retryable = false; throw e;
    }
    const apiKey = typeof creds.api_key === "string" ? creds.api_key : "";
    if (!apiKey) {
        const e = new Error("لا يوجد مفتاح API محفوظ لهذا التكامل.") as Error & { code?: string; retryable?: boolean };
        e.code = "invalid_credentials"; e.retryable = false; throw e;
    }
    const adapter = createProviderAdapter(integration.provider, integration, catalog);
    const startedAt = Date.now();
    let timer: number | undefined;
    const timeoutError = () => {
        const e = new Error("انتهت مهلة الاتصال بالمزوّد دون رد.") as Error & { code?: string; retryable?: boolean };
        e.code = "timeout"; e.retryable = true; return e;
    };
    const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeoutError()), params.timeoutMs);
    });
    let result;
    try {
        result = await Promise.race([
            adapter.generate({ apiKey }, {
                model: params.model || "",
                messages: params.messages as never,
                max_tokens: params.maxTokens,
                temperature: params.temperature,
            }),
            timeoutPromise,
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
    const latencyMs = Date.now() - startedAt;
    const modelId = result && typeof result === "object" && "model" in (result as object)
        ? String((result as { model?: string }).model || "")
        : (params.model || "");
    const pricing = await lookupModelPricing(adminClient, integration.id, modelId || null);
    const usage = adapter.extractUsage(result, pricing);
    await logUsage(adminClient, {
        integration_id: integration.id,
        provider: integration.provider,
        protocol: adapter.definition.protocol,
        model_id: modelId || null,
        mode: null,
        source: "hub-runtime",
        session_id: params.sessionId || null,
        request_id: crypto.randomUUID(),
        user_id: params.userId || null,
        status: "success",
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        total_tokens: usage.total_tokens,
        cost: usage.cost ?? 0,
        latency_ms: latencyMs,
        attempt: 1,
    });
    adminClient.from("external_integrations")
        .update({ last_used_at: new Date().toISOString() })
        .eq("id", integration.id).then(() => {});
    return {
        text: result.text,
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        total_tokens: usage.total_tokens,
        cost: usage.cost,
        latency_ms: latencyMs,
        finish_reason: result.finish_reason,
        model: modelId || null,
        provider: integration.provider,
        integration_id: integration.id,
    };
}

/** كتابة فشل مزوّد في ai_integration_logs (best-effort) — مصدر صحة المزوّدين
 *  مع ai_usage_events (النجاح). التفصيل كود + رسالة مقتطعة فقط: بلا مفاتيح
 *  وبلا محتوى مطالبات وبلا أسرار. النجاح لا يُكتب هنا (logUsage يغطيه). */
async function logIntegrationFailure(adminClient: any, params: {
    ownerId?: string | null; userId?: string | null; provider: string; error: any;
}) {
    try {
        const code = typeof params.error?.code === "string" && params.error.code ? params.error.code : "unknown";
        const detail = `${code}: ${String(params.error?.message || "فشل نداء المزوّد")}`.slice(0, 500);
        await adminClient.from("ai_integration_logs").insert({
            owner_id: params.ownerId || params.userId || null,
            provider: params.provider,
            event: "provider_call_failed",
            success: false,
            detail,
        });
    } catch { /* best-effort — فشل التدقيق لا يُفشل الطلب */ }
}

/**
 * تنفيذ Hermes عبر المحوّل داخل الـ runtime (hermes-adapter.js) — يفك
 * المفتاح على الخادم (AI_AGENTS_ENC_KEY) وينادي /v1/chat/completions.
 * النجاح يُسجَّل في ai_usage_events بنفس اتفاق المزوّدين (provider
 * "hermes"، integration_id null، source "hub-runtime")؛ والتكلفة null
 * دائمًا (بلا سعر موثّق — وlogUsage يحوّلها إلى 0 كاتفاق غياب التسعير).
 */
async function executeHermesReal(adminClient: any, params: {
    agent: any;
    ownerId: string;
    model: string | null;
    messages: { role: string; content: string }[];
    maxTokens: number;
    temperature: number;
    timeoutMs: number;
    sessionId?: string | null;
    userId?: string | null;
}) {
    const envKey = Deno.env.get("AI_AGENTS_ENC_KEY") || "";
    if (!envKey) {
        const e = new Error("AI_AGENTS_ENC_KEY غير مضبوط — لا يمكن فك تشفير مفتاح Hermes.") as Error & { code?: string; retryable?: boolean };
        e.code = "invalid_credentials"; e.retryable = false; throw e;
    }
    const result = await executeHermesAdapter({
        adminClient,
        envKey,
        agent: params.agent,
        model: params.model,
        messages: params.messages,
        maxTokens: params.maxTokens,
        temperature: params.temperature,
        timeoutMs: params.timeoutMs,
    });
    await logUsage(adminClient, {
        integration_id: null,
        provider: "hermes",
        protocol: "openai-chat-completions",
        model_id: result.model || params.model || "hermes-agent",
        mode: null,
        source: "hub-runtime",
        session_id: params.sessionId || null,
        request_id: crypto.randomUUID(),
        user_id: params.userId || null,
        status: "success",
        input_tokens: result.input_tokens,
        output_tokens: result.output_tokens,
        total_tokens: result.total_tokens,
        cost: null,
        latency_ms: result.latency_ms,
        attempt: 1,
    });
    return result;
}

Deno.serve(async (req: Request) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
    if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

    // سجل منظم: سطر JSON واحد لكل طلب (بلا أسرار وبلا محتوى مطالبات) —
    // معرّف الارتباط من الترويسة x-request-id أو مولَّد؛ يُعاد في 500.
    const requestId = req.headers.get("x-request-id") || crypto.randomUUID();
    const startedAt = Date.now();
    const logLine = (action: string, status: number, taskId?: string | null) => {
        console.log(JSON.stringify({
            level: "info", fn: "hub-agent-runtime", request_id: requestId,
            action: action || "", status, latency_ms: Date.now() - startedAt,
            ...(taskId ? { task_id: taskId } : {}),
        }));
    };
    const done = (body: unknown, status: number, action = "", taskId?: string | null) => {
        logLine(action, status, taskId);
        return jsonResponse(body, status);
    };

    try {
        let body: Record<string, any>;
        try { body = await req.json(); } catch { return done({ error: "Invalid JSON body" }, 400); }

        const action = String(body?.action || "");
        const taskId = typeof body?.task_id === "string" ? body.task_id : null;
        const adminClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

        // dispatch_claim: المجدول فقط — سرّ الترويسة أو service_role داخلي.
        if (action === "dispatch_claim") {
            const schedulerHeader = req.headers.get("x-scheduler-secret") || "";
            const caller = await resolveCaller(req, body);
            const viaSecret = SCHEDULER_SECRET !== "" && secretsEqual(schedulerHeader, SCHEDULER_SECRET);
            const viaInternal = !!caller?.internal;
            if (!viaSecret && !viaInternal) {
                if (!SCHEDULER_SECRET) {
                    return done({ error: "الموزّع غير مهيأ: HUB_SCHEDULER_SECRET غير مضبوط — لا مطالبة بلا سرّ." }, 503, action, taskId);
                }
                return done({ error: "dispatch_claim للمجدول فقط (x-scheduler-secret غير صالح)." }, 403, action, taskId);
            }
            const result = await handleHubRuntime({
                adminClient,
                caller: caller ? { userId: caller.userId, isAdmin: caller.isAdmin } : { userId: null, isAdmin: false }, // D-11 scheduler not admin
                isScheduler: true,
                nowMs: () => Date.now(),
                random: Math.random,
                newId: () => crypto.randomUUID(),
                resolveIntegration: (provider: string) => resolveIntegration(adminClient, provider),
                executeProvider: async (params: any) => {
                    try {
                        return await executeProviderReal(adminClient, { ...params, userId: caller?.userId || null });
                    } catch (e) {
                        await logIntegrationFailure(adminClient, { ownerId: params?.ownerId || null, userId: caller?.userId || null, provider: params?.provider || "unknown", error: e });
                        throw e;
                    }
                },
                executeHermes: async (params: any) => {
                    try {
                        return await executeHermesReal(adminClient, { ...params, sessionId: body.session_id || null, userId: caller?.userId || null });
                    } catch (e) {
                        await logIntegrationFailure(adminClient, { ownerId: params?.ownerId || null, userId: caller?.userId || null, provider: "hermes", error: e });
                        throw e;
                    }
                },
            }, body);
            return done(result.json, result.status, action, taskId);
        }

        const caller = await resolveCaller(req, body);
        if (!caller) return done({ error: "Unauthorized — يلزم JWT مستخدم صالح." }, 401, action, taskId);

        const result = await handleHubRuntime({
            adminClient,
            caller: { userId: caller.userId, isAdmin: caller.isAdmin },
            isScheduler: false,
            nowMs: () => Date.now(),
            random: Math.random,
            newId: () => crypto.randomUUID(),
            resolveIntegration: (provider: string) => resolveIntegration(adminClient, provider),
            executeProvider: async (params: any) => {
                try {
                    return await executeProviderReal(adminClient, {
                        ...params,
                        sessionId: body.session_id || null,
                        userId: caller.userId,
                    });
                } catch (e) {
                    await logIntegrationFailure(adminClient, { ownerId: params?.ownerId || null, userId: caller.userId, provider: params?.provider || "unknown", error: e });
                    throw e;
                }
            },
            executeHermes: async (params: any) => {
                try {
                    return await executeHermesReal(adminClient, {
                        ...params,
                        sessionId: body.session_id || null,
                        userId: caller.userId,
                    });
                } catch (e) {
                    await logIntegrationFailure(adminClient, { ownerId: params?.ownerId || null, userId: caller.userId, provider: "hermes", error: e });
                    throw e;
                }
            },
        }, body);
        return done(result.json, result.status, action, taskId);
    } catch (err) {
        // نص الخطأ الخام لا يُعاد إلى العميل (قد يكشف تفاصيل داخلية)؛
        // يُسجَّل مقتطعًا في سجلات الدالة فقط، مع معرّف الارتباط.
        console.error(JSON.stringify({
            level: "error", fn: "hub-agent-runtime", request_id: requestId,
            message: String((err as Error)?.message || err).slice(0, 500),
        }));
        return jsonResponse({ error: "حدث خطأ غير متوقع — راجع سجلات الخادم.", request_id: requestId }, 500);
    }
});
