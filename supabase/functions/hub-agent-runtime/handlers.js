// ============================================================================
// hub-agent-runtime — handlers.js (منطق الخادم، بلا أي اعتماد على Deno).
// ----------------------------------------------------------------------------
//   كل إجراء يستقبل deps محقونة:
//     adminClient        عميل Supabase بـ service_role (أو بديل وهمي في الاختبارات)
//     caller             { userId, isAdmin } | null — يُحلّ في index.ts من JWT
//     isScheduler        true فقط عند نداء المجدول بسرّه (dispatch_claim)
//     nowMs / random / newId
//     resolveIntegration(provider) → صف external_integrations فعّال أو null
//     executeProvider(params)      → نداء مزوّد حقيقي أو وهمي في الاختبارات
//
//   يعيد كل معالج { status, json }. الأخطاء HubError تحمل status.
//
//   قواعد أمنية:
//   • التفويض owner-or-admin على كل صف (مالك المهمة/الجلسة أو إداري)؛
//     الغائب والممنوع يردّان 404 نفسه — لا يُستنتج وجود صف لا يخصّك.
//   • لا يُنفَّذ JS/SQL مولَّد من نموذج؛ لا eval؛ لا SQL نصي مُركَّب.
//   • انتحال الهوية مستحيل في A2A: المرسِل يجب أن يكون مشاركًا في الجلسة
//     أو مُسندًا للمهمة — وإلا 403.
//   • مراحل 166: الإجراءات التي تحتاج جداول/أعمدة/قيم CHECK من الهجرة 166
//     (ai_task_executions، حالات queued/waiting_for_*/cancelled/dead_letter،
//     أنواع رسائل A2A) تُرجع 400 صريح «تتطلب تطبيق الهجرة 166» إن لم تكن
//     مطبَّقة حيًا بعد — بلا فشل صامت وبلا تدهور خفي لضمانات المتانة.
// ============================================================================

import {
    TASK_STATUSES, normalizeTaskStatus, assertLegalTransition, isTerminalTaskStatus,
    validateA2AEnvelope, a2aContentFromPayload, planStrategy,
    isRetryableFailure, computeBackoffMs,
    clampExecuteOptions, validatePromptInput, filterPermittedMemory,
    HUB_PROVIDER_AGENTS, COORDINATOR_KEY,
    MAX_AGENTS_PER_TASK, MAX_DELEGATION_DEPTH, MAX_MEMORY_ITEMS_PER_CALL,
    MAX_MEMORY_ITEMS_LOADED, MAX_MEMORY_CHARS_EACH,
    STALE_EXECUTION_MS, DEFAULT_MAX_ATTEMPTS, MAX_ATTEMPTS_LIMIT,
} from "./runtime-core.js";

export const HUB_RUNTIME_ACTIONS = [
    "create_task", "list_tasks", "get_task", "update_task_status",
    "execute", "run_strategy", "cancel_task", "retry_task",
    "list_executions", "send_message", "list_messages",
    "list_approvals", "decide_approval", "dispatch_claim",
    "create_session",
];

/** كود يتطلب الهجرة 166 — يُستخدم في الرسالة فقط، لا يُكشَف للعميل كتفصيل. */
export const REQUIRES_MIGRATION_166 = "تتطلب هذه الميزة تطبيق الهجرة 166 (جداول/أعمدة التشغيل) — لم تُطبَّق حيًا بعد.";

export class HubError extends Error {
    constructor(status, message, extra) {
        super(message);
        this.status = status;
        if (extra) Object.assign(this, extra);
    }
}

function badRequest(message, extra) { return new HubError(400, message, extra); }
function notFound(message = "غير موجود أو ممنوع الوصول.") { return new HubError(404, message); }
function conflict(message, extra) { return new HubError(409, message, extra); }

/** خطأ قاعدة بيانات يعني أن مخطط 166 غير مطبَّق (جدول/عمود/CHECK مفقود). */
function isMissingSchemaError(error) {
    const code = error?.code || "";
    const message = String(error?.message || "");
    return code === "42P01" // undefined_table
        || code === "42703" // undefined_column
        || code === "23514" // check_violation (حالة/نوع جديد قبل 166)
        || /relation .* does not exist/i.test(message)
        || /column .* does not exist/i.test(message);
}

function toHubError(error) {
    if (error instanceof HubError) return error;
    if (isMissingSchemaError(error)) return badRequest(REQUIRES_MIGRATION_166);
    if (error?.code === "23505") return conflict("طلب مكرر — يوجد سجل بنفس المفتاح بالفعل.");
    // أخطاء خالصة (مثل assertLegalTransition) تحمل status/code رقميين
    // بلا أن تكون HubError — يُحترم status بدل تحويلها إلى 500.
    if (typeof error?.status === "number" && error.status >= 400 && error.status < 600) {
        return new HubError(error.status, error.message || "خطأ", error.code ? { code: error.code } : undefined);
    }
    return new HubError(500, "حدث خطأ غير متوقع: " + (error?.message || "سبب غير معروف"));
}

// ----------------------------------------------------------------------------
// مساعدات قاعدة البيانات (أدنى واجهة مشتركة — يعمل عليها البديل الوهمي أيضًا)
// ----------------------------------------------------------------------------

async function selectRows(db, table, cols, filters = []) {
    let q = db.from(table).select(cols);
    for (const [c, v] of filters) q = q.eq(c, v);
    const { data, error } = await q;
    if (error) throw toHubError(error);
    return data || [];
}

async function selectOne(db, table, cols, filters = []) {
    let q = db.from(table).select(cols);
    for (const [c, v] of filters) q = q.eq(c, v);
    const { data, error } = await q.maybeSingle();
    if (error) throw toHubError(error);
    return data || null;
}

async function insertRow(db, table, row) {
    const { data, error } = await db.from(table).insert(row).select().single();
    if (error) throw toHubError(error);
    return data;
}

async function updateWhere(db, table, patch, filters = []) {
    let q = db.from(table).update(patch);
    for (const [c, v] of filters) q = q.eq(c, v);
    const { data, error } = await q.select();
    if (error) throw toHubError(error);
    return data || [];
}

function canAccess(ownerId, caller) {
    return !!caller && (caller.isAdmin || caller.userId === ownerId);
}

function requireCaller(deps) {
    if (!deps.caller?.userId) throw new HubError(401, "Unauthorized — يلزم JWT مستخدم صالح.");
    return deps.caller;
}

function nowIso(deps) {
    return new Date(deps.nowMs()).toISOString();
}

async function audit(db, deps, fields) {
    try {
        await db.from("ai_agent_activity").insert({
            owner_id: fields.owner_id ?? null,
            session_id: fields.session_id ?? null,
            agent_id: fields.agent_id ?? null,
            agent_key: fields.agent_key ?? null,
            action: fields.action,
            details: fields.details || {},
        });
    } catch { /* التدقيق best-effort — لا يُفشل الطلب أبدًا */ }
}

async function loadTaskOr404(db, caller, taskId) {
    const task = await selectOne(db, "ai_tasks", "*", [["id", taskId]]);
    if (!task || !canAccess(task.owner_id, caller)) throw notFound("المهمة غير موجودة أو ممنوع الوصول.");
    return task;
}

async function loadSessionOr404(db, caller, sessionId) {
    const session = await selectOne(db, "ai_collaboration_sessions", "*", [["id", sessionId]]);
    if (!session || !canAccess(session.owner_id, caller)) throw notFound("الجلسة غير موجودة أو ممنوع الوصول.");
    return session;
}

/** انتقال حالة عبر آلة الحالات (مع حدث تدقيق) — للانتقالات التي يطلبها المستخدم. */
async function transitionTask(db, deps, task, to, extra = {}) {
    assertLegalTransition(task.status, to);
    const updated = await updateWhere(db, "ai_tasks",
        { status: to, updated_at: nowIso(deps), ...extra }, [["id", task.id]]);
    if (!updated.length) throw notFound("المهمة غير موجودة أو ممنوع الوصول.");
    await audit(db, deps, {
        owner_id: task.owner_id, session_id: task.session_id,
        action: "task.transition", details: { task_id: task.id, from: task.status, to },
    });
    return updated[0];
}

/** إعادة ضبط داخلية لإعادة المحاولة (المجدول/الفشل القابل لإعادة المحاولة) — ليست انتقال مستخدم. */
async function resetTaskForRetry(db, deps, task, delayMs) {
    const updated = await updateWhere(db, "ai_tasks", {
        status: "pending",
        claimed_at: null,
        claimed_by: null,
        next_attempt_at: new Date(deps.nowMs() + delayMs).toISOString(),
        updated_at: nowIso(deps),
    }, [["id", task.id]]);
    return updated[0] || task;
}

// ----------------------------------------------------------------------------
// حلّ الوكيل والمزوّد
// ----------------------------------------------------------------------------

/**
 * يحلّ مرجع وكيل إلى { agent_id, agent_key, provider, coordinator, row }.
 * الترتيب: agent_id → صف ai_agents؛ agent_key → slug في ai_agents، ثم مفاتيح
 * Hub (chatgpt/muse/claude → مزوّد)، ثم orchestrator (منسّق محلي بلا مزوّد).
 * صف ai_agents بلا مزوّد (مثل Hermes) لا يُنفَّذ عبر هذا الـ runtime — مساره
 * agent-manager/chat؛ يُقبل كهوية/إسناد فقط.
 */
async function resolveAgent(db, ref) {
    if (!ref || (!ref.agent_id && !ref.agent_key)) return null;
    if (ref.agent_id) {
        const row = await selectOne(db, "ai_agents", "*", [["id", ref.agent_id]]);
        if (!row) throw notFound("الوكيل غير موجود.");
        if (row.enabled === false) throw badRequest(`الوكيل «${row.name || row.slug}» معطَّل.`);
        const provider = typeof row.settings?.provider === "string" ? row.settings.provider : null;
        return { agent_id: row.id, agent_key: row.slug, provider, coordinator: false, row };
    }
    const key = String(ref.agent_key);
    const row = await selectOne(db, "ai_agents", "*", [["slug", key]]);
    if (row) {
        if (row.enabled === false) throw badRequest(`الوكيل «${row.name || row.slug}» معطَّل.`);
        const provider = typeof row.settings?.provider === "string" ? row.settings.provider : null;
        return { agent_id: row.id, agent_key: row.slug, provider, coordinator: false, row };
    }
    if (key === COORDINATOR_KEY) {
        return { agent_id: null, agent_key: key, provider: null, coordinator: true, row: null };
    }
    if (HUB_PROVIDER_AGENTS[key]) {
        return { agent_id: null, agent_key: key, provider: HUB_PROVIDER_AGENTS[key], coordinator: false, row: null };
    }
    throw notFound("الوكيل غير موجود.");
}

async function firstAssignee(db, taskId) {
    const rows = await selectRows(db, "ai_task_assignments", "*", [["task_id", taskId]]);
    if (!rows.length) return null;
    const a = rows[0];
    return { agent_id: a.agent_id || null, agent_key: a.agent_key || null, role: a.role || "assignee" };
}

// ----------------------------------------------------------------------------
// خطوة تنفيذ واحدة (تُستخدم من execute و run_strategy و dispatch_claim)
// ----------------------------------------------------------------------------

function buildPromptMessages(body) {
    if (Array.isArray(body?.messages) && body.messages.length) return body.messages;
    return [{ role: "user", content: String(body?.prompt || "") }];
}

async function loadPermittedMemoryContext(db, deps, task, agent, memoryIds) {
    const ids = (Array.isArray(memoryIds) ? memoryIds : []).filter((x) => typeof x === "string").slice(0, MAX_MEMORY_ITEMS_PER_CALL);
    if (!ids.length) return { context: "", loaded: [], denied: 0 };
    const items = [];
    const permissions = [];
    for (const id of ids) {
        const item = await selectOne(db, "ai_shared_memory", "*", [["id", id]]);
        if (!item || item.owner_id !== task.owner_id) continue; // بلا منح لغير المالك أبدًا
        items.push(item);
        const perms = await selectRows(db, "ai_memory_permissions", "*", [["memory_id", id]]);
        permissions.push(...perms);
    }
    const { allowed, denied } = filterPermittedMemory(items, permissions, agent.agent_id, agent.agent_key);
    const picked = allowed.slice(0, MAX_MEMORY_ITEMS_LOADED);
    const context = picked.length
        ? "\n\nالسياق المسموح من الذاكرة المشتركة (بأذونات صريحة فقط):\n"
            + picked.map((m) => `— ${m.title}: ${String(m.content || "").slice(0, MAX_MEMORY_CHARS_EACH)}`).join("\n")
        : "";
    return { context, loaded: picked.map((m) => m.id), denied };
}

/**
 * ينفذ خطوة مزوّد واحدة مع عدم التكرار والتسجيل الكامل.
 * لا يغيّر حالة المهمة النهائية — المتصل يقررها من النتيجة.
 */
async function executeStep(deps, ctx) {
    const { db, task, agent } = ctx;
    const startedMs = deps.nowMs();

    // (1) عدم التكرار: نفس المفتاح + نفس المهمة → نفس النتيجة، بلا نداء مزوّد.
    if (ctx.idempotencyKey) {
        const existing = await selectOne(db, "ai_task_executions", "*",
            [["task_id", task.id], ["idempotency_key", ctx.idempotencyKey]]);
        if (existing) {
            if (existing.status === "completed") {
                return {
                    deduped: true, execution: existing, ok: true,
                    text: existing.output_text || "",
                    usage: {
                        input_tokens: existing.input_tokens || 0,
                        output_tokens: existing.output_tokens || 0,
                        total_tokens: existing.total_tokens || 0,
                        cost: existing.cost ?? null,
                    },
                    latency_ms: existing.latency_ms || 0,
                    failureCode: null, retryable: false,
                };
            }
            if (existing.status === "running") {
                throw conflict("يوجد تنفيذ جارٍ بنفس مفتاح عدم التكرار.", { execution_id: existing.id });
            }
            return {
                deduped: true, execution: existing, ok: false,
                text: "", error: existing.error_message || "فشل تنفيذ سابق بنفس المفتاح.",
                failureCode: existing.error_code || "unknown", retryable: !!existing.retryable,
            };
        }
    }

    // (2) سجل التنفيذ (running) قبل أي نداء — حتى الانقطاع يُرى في السجل.
    const execution = await insertRow(db, "ai_task_executions", {
        task_id: task.id,
        owner_id: task.owner_id,
        idempotency_key: ctx.idempotencyKey || null,
        agent_id: agent.agent_id || null,
        agent_key: agent.agent_key || null,
        provider: ctx.provider,
        model: ctx.model || null,
        integration_id: ctx.integrationId || null,
        status: "running",
        input_text: (ctx.messages.find((m) => m.role === "user")?.content || "").slice(0, 2000),
        started_at: new Date(startedMs).toISOString(),
    });

    // (3) الذاكرة المسموحة فقط (deny-by-default) تُلحَق كسياق نظام.
    const mem = await loadPermittedMemoryContext(db, deps, task, agent, ctx.memoryIds);
    const messages = ctx.messages.slice();
    const systemText = [ctx.system || "", mem.context].filter(Boolean).join("\n");
    if (systemText) messages.unshift({ role: "system", content: systemText });

    // (4) نداء المزوّد عبر المحوّل الموحّد (deps.executeProvider).
    let result;
    try {
        result = await deps.executeProvider({
            provider: ctx.provider,
            integrationId: ctx.integrationId,
            model: ctx.model || null,
            messages,
            maxTokens: ctx.maxTokens,
            temperature: ctx.temperature,
            timeoutMs: ctx.timeoutMs,
        });
    } catch (err) {
        const code = typeof err?.code === "string" && err.code ? err.code : "unknown";
        const retryable = err?.retryable === true ? true : isRetryableFailure(code);
        const message = String(err?.message || "فشل نداء المزوّد").slice(0, 500);
        await updateWhere(db, "ai_task_executions", {
            status: "failed", error_code: code, error_message: message,
            retryable, latency_ms: deps.nowMs() - startedMs,
            finished_at: nowIso(deps),
        }, [["id", execution.id]]);
        await audit(db, deps, {
            owner_id: task.owner_id, session_id: task.session_id,
            agent_id: agent.agent_id, agent_key: agent.agent_key,
            action: "task.execution_failed",
            details: { task_id: task.id, execution_id: execution.id, failure_code: code, retryable },
        });
        return { deduped: false, execution, ok: false, text: "", error: message, failureCode: code, retryable, memoryLoaded: mem.loaded, memoryDenied: mem.denied };
    }

    // (5) نجاح: حفظ الناتج + الاستخدام + رسالة إكمال في الجلسة (best-effort).
    const latencyMs = result.latency_ms ?? (deps.nowMs() - startedMs);
    const finished = await updateWhere(db, "ai_task_executions", {
        status: "completed",
        output_text: String(result.text || "").slice(0, 20000),
        input_tokens: result.input_tokens || 0,
        output_tokens: result.output_tokens || 0,
        total_tokens: result.total_tokens || 0,
        cost: result.cost ?? null,
        latency_ms: latencyMs,
        finished_at: nowIso(deps),
    }, [["id", execution.id]]);
    if (ctx.sessionId) {
        try {
            await insertRow(db, "ai_messages", {
                session_id: ctx.sessionId,
                sender_kind: "agent",
                sender_agent_id: agent.agent_id || null,
                sender_agent_key: agent.agent_key || null,
                message_type: "completion",
                task_id: task.id,
                content: String(result.text || "").slice(0, 4000) || "اكتمل التنفيذ بلا نص.",
            });
        } catch { /* رسالة الإكمال best-effort */ }
    }
    return {
        deduped: false, execution: finished[0] || execution, ok: true,
        text: String(result.text || ""),
        usage: {
            input_tokens: result.input_tokens || 0,
            output_tokens: result.output_tokens || 0,
            total_tokens: result.total_tokens || 0,
            cost: result.cost ?? null,
        },
        latency_ms: latencyMs, failureCode: null, retryable: false,
        model: result.model || ctx.model || null, provider: ctx.provider,
        memoryLoaded: mem.loaded, memoryDenied: mem.denied,
    };
}

/** يطبّق نتيجة خطوة على المهمة (نجاح/فشل/إعادة محاولة/رسالة ميتة). */
async function applyStepOutcome(db, deps, task, step) {
    const attempts = (task.attempts || 0) + 1;
    if (step.ok) {
        const updated = await updateWhere(db, "ai_tasks", {
            status: "completed",
            output: (step.text || "").slice(0, 20000),
            attempts,
            finished_at: nowIso(deps),
            last_execution_id: step.execution.id,
            error_code: null,
            error_message: null,
            updated_at: nowIso(deps),
        }, [["id", task.id]]);
        return updated[0];
    }
    const maxAttempts = task.max_attempts || DEFAULT_MAX_ATTEMPTS;
    if (!step.retryable) {
        const updated = await updateWhere(db, "ai_tasks", {
            status: "failed",
            attempts,
            finished_at: nowIso(deps),
            last_execution_id: step.execution.id,
            error_code: step.failureCode || "unknown",
            error_message: (step.error || "").slice(0, 500),
            updated_at: nowIso(deps),
        }, [["id", task.id]]);
        return updated[0];
    }
    if (attempts >= maxAttempts) {
        const updated = await updateWhere(db, "ai_tasks", {
            status: "dead_letter",
            attempts,
            finished_at: nowIso(deps),
            last_execution_id: step.execution.id,
            error_code: step.failureCode || "unknown",
            error_message: (step.error || "").slice(0, 500),
            dead_letter_reason: `استُنفدت المحاولات (${attempts}/${maxAttempts}) — آخر خطأ: ${(step.error || "").slice(0, 200)}`,
            updated_at: nowIso(deps),
        }, [["id", task.id]]);
        return updated[0];
    }
    // قابل لإعادة المحاولة ومحاولات باقية → يعود pending مع موعد التراجع.
    const delay = computeBackoffMs(attempts, deps.random);
    const updated = await updateWhere(db, "ai_tasks", {
        status: "pending",
        attempts,
        next_attempt_at: new Date(deps.nowMs() + delay).toISOString(),
        last_execution_id: step.execution.id,
        error_code: step.failureCode || "unknown",
        error_message: (step.error || "").slice(0, 500),
        claimed_at: null,
        claimed_by: null,
        updated_at: nowIso(deps),
    }, [["id", task.id]]);
    return updated[0];
}

/** ينقل المهمة إلى running عبر queued (انتقالان صريحان، لا قفز). */
async function moveTaskToRunning(db, deps, task) {
    let current = task;
    const norm = normalizeTaskStatus(task.status);
    if (norm === "pending") {
        current = await transitionTask(db, deps, current, "queued");
    }
    if (normalizeTaskStatus(current.status) !== "running") {
        current = await transitionTask(db, deps, current, "running", { started_at: nowIso(deps) });
    }
    return current;
}

async function resolveExecutionTarget(db, deps, task, body) {
    // الوكيل: صريح في الطلب، وإلا أول مُسند للمهمة.
    let agentRef = null;
    if (body.agent_id || body.agent_key) agentRef = { agent_id: body.agent_id || null, agent_key: body.agent_key || null };
    else {
        const assignee = await firstAssignee(db, task.id);
        if (assignee) agentRef = assignee;
    }
    if (!agentRef) throw badRequest("لا وكيل محددًا لهذه المهمة — أسند وكيلًا أولًا أو مرّر agent_id/agent_key.");
    const agent = await resolveAgent(db, agentRef);
    if (!agent) throw badRequest("تعذّر حلّ الوكيل.");
    if (agent.coordinator) {
        throw badRequest("المنسّق المحلي ينسّق فقط ولا ينفذ عبر مزوّد — اختر وكيلًا بمزوّد (ChatGPT/Muse/Claude) أو أسند مهمة عبر agent-manager لوكيل Hermes.");
    }
    let provider = agent.provider || null;
    if (!provider && body.provider) provider = String(body.provider);
    if (!provider && agent.row?.type === "hermes") {
        throw badRequest("وكيل Hermes يُنفَّذ عبر agent-manager/chat وليس عبر runtime المزوّدين — لا مزوّد AI مرتبط بهذا الصف.");
    }
    if (!provider) throw badRequest("هذا الوكيل بلا مزوّد مرتبط — حدّد provider أو integration_id.");
    const integrationId = body.integration_id
        ? String(body.integration_id)
        : (await deps.resolveIntegration(provider))?.id || null;
    if (!integrationId) {
        throw badRequest(`لا يوجد تكامل فعّال للمزوّد «${provider}» — كوّن التكامل من تبويب التكاملات أولًا.`);
    }
    return { agent, provider, integrationId };
}

// ----------------------------------------------------------------------------
// الإجراءات
// ----------------------------------------------------------------------------

async function handleCreateSession(deps, body) {
    const caller = requireCaller(deps);
    const title = String(body?.title || "").trim();
    if (!title) throw badRequest("title مطلوب للجلسة.");
    if (title.length > 200) throw badRequest("عنوان الجلسة يتجاوز 200 محرف.");
    const mode = ["direct", "parallel", "debate", "sequential", "autonomous"].includes(body?.mode) ? body.mode : "direct";
    const session = await insertRow(deps.adminClient, "ai_collaboration_sessions", {
        owner_id: caller.userId,
        title,
        objective: typeof body?.objective === "string" ? body.objective.slice(0, 2000) : null,
        mode,
        status: "open",
    });
    // المنسّق مشارك دائمًا حتى يستطيع إرسال A2A؛ والمشاركون المذكورون يُضافون.
    const participants = [{ agent_id: null, agent_key: COORDINATOR_KEY, role: "coordinator" }];
    for (const ref of (Array.isArray(body?.agents) ? body.agents : [])) {
        try {
            const agent = await resolveAgent(deps.adminClient, ref);
            participants.push({ agent_id: agent.agent_id || null, agent_key: agent.agent_key || null, role: "participant" });
        } catch { /* وكيل غير صالح في الجلسة يُتجاهل — يُسجَّل في الرد */ }
    }
    for (const p of participants) {
        try {
            await insertRow(deps.adminClient, "ai_session_participants", {
                session_id: session.id, agent_id: p.agent_id, agent_key: p.agent_key, role: p.role, status: "active",
            });
        } catch (e) {
            if (e?.status !== 409) throw e;
        }
    }
    await audit(deps.adminClient, deps, {
        owner_id: caller.userId, session_id: session.id,
        action: "session.created", details: { session_id: session.id, title },
    });
    return { status: 200, json: { session } };
}

async function handleCreateTask(deps, body) {
    const caller = requireCaller(deps);
    const title = String(body?.title || "").trim();
    if (!title) throw badRequest("title مطلوب.");
    if (title.length > 120) throw badRequest("العنوان يتجاوز 120 محرفًا.");
    const description = String(body?.description || "").slice(0, 2000);
    const priority = ["low", "medium", "high"].includes(body?.priority) ? body.priority : "medium";
    const strategy = body?.strategy ? String(body.strategy) : "direct";
    if (!["direct", "sequential", "parallel", "coordinator", "review"].includes(strategy)) {
        throw badRequest(`الاستراتيجية «${strategy}» غير معروفة.`);
    }
    const maxAttempts = Math.min(Math.max(1, Number(body?.max_attempts) || DEFAULT_MAX_ATTEMPTS), MAX_ATTEMPTS_LIMIT);
    const agents = Array.isArray(body?.agents) ? body.agents : [];
    if (agents.length > MAX_AGENTS_PER_TASK) throw badRequest(`عدد الوكلاء يتجاوز الحد ${MAX_AGENTS_PER_TASK}.`);
    const sessionId = body?.session_id ? String(body.session_id) : null;
    if (sessionId) await loadSessionOr404(deps.adminClient, caller, sessionId);

    // عدم تكرار الإنشاء: نفس المفتاح لنفس المالك → نفس المهمة.
    const idempotencyKey = typeof body?.idempotency_key === "string" && body.idempotency_key.trim()
        ? body.idempotency_key.trim().slice(0, 128) : null;
    if (idempotencyKey) {
        const existing = await selectOne(deps.adminClient, "ai_tasks", "*",
            [["owner_id", caller.userId], ["idempotency_key", idempotencyKey]]);
        if (existing) return { status: 200, json: { task: existing, deduped: true } };
    }

    const resolvedAgents = [];
    for (const ref of agents) {
        const agent = await resolveAgent(deps.adminClient, ref);
        resolvedAgents.push({ ...ref, resolved: agent, role: ref.role || "assignee" });
    }

    const task = await insertRow(deps.adminClient, "ai_tasks", {
        owner_id: caller.userId,
        session_id: sessionId,
        title,
        description: description || null,
        priority,
        status: "pending",
        strategy,
        idempotency_key: idempotencyKey,
        delegation_depth: 0,
        max_agents: MAX_AGENTS_PER_TASK,
        max_attempts: maxAttempts,
        attempts: 0,
        deadline: body?.deadline ? String(body.deadline) : null,
    });

    for (const a of resolvedAgents) {
        try {
            await insertRow(deps.adminClient, "ai_task_assignments", {
                task_id: task.id,
                agent_id: a.resolved.agent_id || null,
                agent_key: a.resolved.agent_key || null,
                role: ["assignee", "collaborator", "reviewer"].includes(a.role) ? a.role : "assignee",
            });
        } catch (e) {
            if (e?.status !== 409) throw e; // تكرار الإسناد يُتجاهل
        }
    }
    if (sessionId) {
        // المنسّق مشارك دائمًا في جلسة المهمة حتى يستطيع إرسال A2A نيابة عنها.
        const participants = [{ agent_id: null, agent_key: COORDINATOR_KEY, role: "coordinator" }];
        for (const a of resolvedAgents) {
            participants.push({ agent_id: a.resolved.agent_id || null, agent_key: a.resolved.agent_key || null, role: "participant" });
        }
        for (const p of participants) {
            try {
                await insertRow(deps.adminClient, "ai_session_participants", {
                    session_id: sessionId, agent_id: p.agent_id, agent_key: p.agent_key, role: p.role, status: "active",
                });
            } catch (e) {
                if (e?.status !== 409) throw e;
            }
        }
    }
    await audit(deps.adminClient, deps, {
        owner_id: caller.userId, session_id: sessionId,
        action: "task.created", details: { task_id: task.id, strategy, agents: resolvedAgents.length },
    });
    return { status: 200, json: { task, deduped: false } };
}

async function handleListTasks(deps, body) {
    const caller = requireCaller(deps);
    const db = deps.adminClient;
    let rows = await selectRows(db, "ai_tasks", "*");
    if (!caller.isAdmin) rows = rows.filter((t) => t.owner_id === caller.userId);
    if (body?.owner_id && caller.isAdmin) rows = rows.filter((t) => t.owner_id === body.owner_id);
    if (body?.status) rows = rows.filter((t) => normalizeTaskStatus(t.status) === body.status || t.status === body.status);
    if (body?.session_id) rows = rows.filter((t) => t.session_id === body.session_id);
    rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    const limit = Math.min(Math.max(1, Number(body?.limit) || 50), 100);
    return { status: 200, json: { tasks: rows.slice(0, limit), total: rows.length } };
}

async function handleGetTask(deps, body) {
    const caller = requireCaller(deps);
    const taskId = String(body?.task_id || "");
    if (!taskId) throw badRequest("task_id مطلوب.");
    const task = await loadTaskOr404(deps.adminClient, caller, taskId);
    let executions = [];
    try {
        executions = await selectRows(deps.adminClient, "ai_task_executions", "*", [["task_id", taskId]]);
        executions.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    } catch (e) {
        if (!isMissingSchemaError(e)) throw e; // بلا جدول تنفيذات: تُرجَع المهمة بلا سجل
    }
    const assignments = await selectRows(deps.adminClient, "ai_task_assignments", "*", [["task_id", taskId]]);
    return { status: 200, json: { task, executions: executions.slice(0, 10), assignments } };
}

async function handleUpdateTaskStatus(deps, body) {
    const caller = requireCaller(deps);
    const taskId = String(body?.task_id || "");
    const to = String(body?.to || "");
    if (!taskId || !to) throw badRequest("task_id و to مطلوبان.");
    if (!TASK_STATUSES.includes(to)) throw badRequest(`الحالة «${to}» غير معروفة.`);
    const task = await loadTaskOr404(deps.adminClient, caller, taskId);
    const from = normalizeTaskStatus(task.status);
    if ((from === "failed" || from === "dead_letter") && to === "pending") {
        throw badRequest("إعادة المحاولة من failed/dead_letter تتم عبر retry_task فقط — لا انتقال مباشر.");
    }
    if (from === "failed" && to === "dead_letter") {
        throw badRequest("dead_letter انتقال تلقائي عند استنفاد المحاولات — لا يُفرَض يدويًا.");
    }
    try {
        const updated = await transitionTask(deps.adminClient, deps, task, to);
        return { status: 200, json: { task: updated } };
    } catch (e) {
        if (e?.code === "illegal_transition") {
            await audit(deps.adminClient, deps, {
                owner_id: task.owner_id, session_id: task.session_id,
                action: "task.illegal_transition",
                details: { task_id: task.id, from: task.status, to },
            });
        }
        throw e;
    }
}

async function handleExecute(deps, body) {
    const caller = requireCaller(deps);
    const promptErrors = validatePromptInput(body);
    if (promptErrors.length) throw badRequest(promptErrors[0]);
    const taskId = String(body?.task_id || "");
    if (!taskId) throw badRequest("task_id مطلوب.");
    const task = await loadTaskOr404(deps.adminClient, caller, taskId);
    const norm = normalizeTaskStatus(task.status);
    if (isTerminalTaskStatus(task.status)) throw badRequest(`المهمة في حالة نهائية («${norm}») — لا تنفيذ جديد؛ استخدم retry_task للفاشلة.`);
    if (norm === "running") {
        throw conflict("المهمة قيد التنفيذ بالفعل — انتظر اكتمالها أو ألغِها عبر cancel_task.");
    }
    const target = await resolveExecutionTarget(deps.adminClient, deps, task, body);
    const opts = clampExecuteOptions(body);
    const running = await moveTaskToRunning(deps.adminClient, deps, task);
    const step = await executeStep(deps, {
        db: deps.adminClient, task: running, agent: target.agent,
        provider: target.provider, integrationId: target.integrationId,
        messages: buildPromptMessages(body),
        system: typeof body?.system === "string" ? body.system : "",
        model: typeof body?.model === "string" ? body.model : null,
        idempotencyKey: typeof body?.idempotency_key === "string" && body.idempotency_key.trim()
            ? body.idempotency_key.trim().slice(0, 128) : `exec:${task.id}:${deps.nowMs()}`,
        maxTokens: opts.max_tokens, temperature: opts.temperature, timeoutMs: opts.timeout_ms,
        memoryIds: body?.memory_ids, sessionId: task.session_id,
    });
    if (step.deduped && step.ok) {
        return { status: 200, json: { execution_id: step.execution.id, task_id: task.id, status: running.status, reply: step.text, usage: step.usage, latency_ms: step.latency_ms, model: step.model, provider: step.provider, deduped: true } };
    }
    if (step.deduped && !step.ok) {
        return { status: 502, json: { error: step.error, failure_code: step.failureCode, retryable: step.retryable, execution_id: step.execution.id, task_id: task.id, status: running.status, deduped: true } };
    }
    const finalTask = await applyStepOutcome(deps.adminClient, deps, running, step);
    await audit(deps.adminClient, deps, {
        owner_id: task.owner_id, session_id: task.session_id,
        agent_id: target.agent.agent_id, agent_key: target.agent.agent_key,
        action: step.ok ? "task.executed" : "task.execution_failed",
        details: { task_id: task.id, execution_id: step.execution.id, status: finalTask.status },
    });
    if (step.ok) {
        return { status: 200, json: { execution_id: step.execution.id, task_id: task.id, status: finalTask.status, reply: step.text, usage: step.usage, latency_ms: step.latency_ms, model: step.model, provider: step.provider, deduped: false, memory_loaded: step.memoryLoaded || [], memory_denied: step.memoryDenied || 0 } };
    }
    return { status: 502, json: { error: step.error, failure_code: step.failureCode, retryable: step.retryable, execution_id: step.execution.id, task_id: task.id, status: finalTask.status, deduped: false } };
}

async function handleRunStrategy(deps, body) {
    const caller = requireCaller(deps);
    const taskId = String(body?.task_id || "");
    if (!taskId) throw badRequest("task_id مطلوب.");
    const task = await loadTaskOr404(deps.adminClient, caller, taskId);
    const norm = normalizeTaskStatus(task.status);
    if (isTerminalTaskStatus(task.status)) throw badRequest(`المهمة في حالة نهائية («${norm}») — لا استراتيجية جديدة.`);
    if (norm === "running") throw conflict("المهمة قيد التنفيذ بالفعل.");
    // الاستراتيجية والوكلاء: من الطلب أولًا، وإلا من المهمة المخزنة
    // (استراتيجيتها + إسناداتها) — بلا strategy مجهولة «» عند إغفالها.
    const strategy = String(body?.strategy || task.strategy || "direct");
    let agentRefs = Array.isArray(body?.agents) ? body.agents : [];
    if (!agentRefs.length) {
        const assignments = await selectRows(deps.adminClient, "ai_task_assignments", "*", [["task_id", task.id]]);
        agentRefs = assignments.map((a) => ({ agent_id: a.agent_id || null, agent_key: a.agent_key || null, role: a.role || "assignee" }));
    }
    const plan = planStrategy(strategy, agentRefs);
    if (!plan.ok) throw badRequest(plan.error);
    const promptErrors = validatePromptInput(body);
    if (promptErrors.length) throw badRequest(promptErrors[0]);
    const opts = clampExecuteOptions(body);
    const baseMessages = buildPromptMessages(body);
    const system = typeof body?.system === "string" ? body.system : "";
    let running = await moveTaskToRunning(deps.adminClient, deps, task);

    // عمق التفويض: استراتيجية المنسّق تفويض بمستوى واحد.
    if (strategy === "coordinator" && (task.delegation_depth || 0) + 1 > MAX_DELEGATION_DEPTH) {
        throw badRequest(`عمق التفويض الحالي (${task.delegation_depth}) بلغ الحد ${MAX_DELEGATION_DEPTH} — لا تفويض إضافي.`);
    }
    if (strategy === "coordinator") {
        await updateWhere(deps.adminClient, "ai_tasks",
            { delegation_depth: (task.delegation_depth || 0) + 1, updated_at: nowIso(deps) }, [["id", task.id]]);
    }

    const stepKey = (n) => `strategy:${task.id}:${strategy}:${running.attempts || 0}:${n}`;
    const stepsOut = [];
    let coordinatorContext = "";
    let priorOutputs = [];

    const runOne = async (agentRef, messages, keySuffix, kind) => {
        const agent = await resolveAgent(deps.adminClient, agentRef);
        if (!agent) throw badRequest("تعذّر حلّ وكيل في الاستراتيجية.");
        if (agent.coordinator) {
            // المنسّق المحلي بلا مزوّد: التخطيط المحلي غير منفَّذ — يُسجَّل
            // كخطوة متخطاة بسياق المهمة نفسها، بلا نداء مزوّد وهمي.
            await audit(deps.adminClient, deps, {
                owner_id: task.owner_id, session_id: task.session_id,
                action: "strategy.coordinate_skipped",
                details: { task_id: task.id, reason: "local orchestrator has no provider — planning stub" },
            });
            return { skipped: true, kind, agent: agent.agent_key, text: "", ok: true };
        }
        const target = await resolveExecutionTarget(deps.adminClient, deps, running, {
            agent_id: agent.agent_id, agent_key: agent.agent_key, provider: body.provider, integration_id: body.integration_id,
        });
        const step = await executeStep(deps, {
            db: deps.adminClient, task: running, agent: target.agent,
            provider: target.provider, integrationId: target.integrationId,
            messages, system,
            model: typeof body?.model === "string" ? body.model : null,
            idempotencyKey: stepKey(keySuffix),
            maxTokens: opts.max_tokens, temperature: opts.temperature, timeoutMs: opts.timeout_ms,
            memoryIds: body?.memory_ids, sessionId: task.session_id,
        });
        return { ...step, kind, agent: agent.agent_key };
    };

    const contextMessages = () => {
        if (!priorOutputs.length) return baseMessages;
        const prior = priorOutputs.map((o, i) => `ناتج الخطوة ${i + 1}:\n${String(o).slice(0, 2000)}`).join("\n\n");
        return [...baseMessages, { role: "user", content: `نتائج الخطوات السابقة (ابنِ عليها ولا تعِدها):\n${prior}` }];
    };

    // خطوة قد ترمي (وكيل غير موجود، تكامل مفقود) — تُحوَّل إلى خطوة فاشلة
    // بدل ترك المهمة عالقة في running بلا نتيجة.
    const safeRunOne = async (...args) => {
        try {
            return await runOne(...args);
        } catch (e) {
            return {
                ok: false, kind: args[3] || "execute", agent: args[0]?.agent_key || null,
                error: String(e?.message || "فشلت الخطوة"),
                failureCode: typeof e?.code === "string" ? e.code : "unknown",
                retryable: e?.retryable === true,
                execution: { id: null },
            };
        }
    };

    if (strategy === "parallel") {
        const settled = await Promise.allSettled(
            plan.steps[0].agents.map((a, i) => safeRunOne(a, baseMessages, `parallel-${i}`, "execute")),
        );
        for (const s of settled) {
            if (s.status === "fulfilled") stepsOut.push(s.value);
            else stepsOut.push({ ok: false, error: String(s.reason?.message || s.reason), kind: "execute" });
        }
        const failed = stepsOut.find((s) => !s.ok);
        if (failed) {
            const finalTask = await applyStepOutcome(deps.adminClient, deps, running, {
                ok: false, error: failed.error || "فشل أحد الوكلاء المتوازيين.",
                failureCode: failed.failureCode || "unknown", retryable: !!failed.retryable,
                execution: failed.execution || { id: null },
            });
            return { status: 502, json: { error: "فشل التنفيذ المتوازي — اكتمل بعض الوكلاء وبقيت نتائجهم محفوظة.", failure_code: failed.failureCode || "unknown", task_id: task.id, status: finalTask.status, steps: stepsOut.map((s) => ({ kind: s.kind, agent: s.agent, ok: s.ok, execution_id: s.execution?.id || null })) } };
        }
        const combined = stepsOut.map((s) => s.text || "").join("\n\n---\n\n");
        const finalTask = await applyStepOutcome(deps.adminClient, deps, running, {
            ok: true, text: combined, execution: stepsOut[0].execution,
        });
        return { status: 200, json: { task_id: task.id, status: finalTask.status, strategy, reply: combined, steps: stepsOut.map((s) => ({ kind: s.kind, agent: s.agent, ok: true, execution_id: s.execution?.id || null })) } };
    }

    // direct / sequential / coordinator / review — خطوات متتابعة.
    for (let i = 0; i < plan.steps.length; i++) {
        const st = plan.steps[i];
        if (st.kind === "await-approval") break;
        if (st.kind === "coordinate") {
            const coord = await safeRunOne(st.agent, [
                { role: "user", content: `خطط لتنفيذ هذه المهمة في خطوات قصيرة قابلة للتنفيذ، ثم أعد الخطة كنص:\n${baseMessages.map((m) => m.content).join("\n")}` },
            ], "coordinate", "coordinate");
            stepsOut.push(coord);
            if (!coord.ok) {
                const finalTask = await applyStepOutcome(deps.adminClient, deps, running, coord);
                return { status: 502, json: { error: coord.error, failure_code: coord.failureCode, task_id: task.id, status: finalTask.status, strategy, steps: stepsOut.map((s) => ({ kind: s.kind, agent: s.agent, ok: s.ok })) } };
            }
            if (coord.ok && !coord.skipped && coord.text) coordinatorContext = coord.text.slice(0, 2000);
            if (coord.ok && coord.skipped) coordinatorContext = `${task.title}\n${task.description || ""}`.slice(0, 2000);
            continue;
        }
        if (st.kind === "review") {
            const workerOutput = priorOutputs[priorOutputs.length - 1] || "";
            const reviewMessages = [
                { role: "user", content: `راجع ناتج العامل أدناه على المهمة «${task.title}» — اذكر الملاحظات والعيوب والاقتراحات. القرار النهائي بشري ولن يُتخذ من نصك:\n\n${String(workerOutput).slice(0, 4000)}` },
            ];
            const rev = await safeRunOne(st.agent, reviewMessages, "review", "review");
            stepsOut.push(rev);
            if (!rev.ok) {
                const finalTask = await applyStepOutcome(deps.adminClient, deps, running, rev);
                return { status: 502, json: { error: rev.error, failure_code: rev.failureCode, task_id: task.id, status: finalTask.status, strategy, steps: stepsOut.map((s) => ({ kind: s.kind, agent: s.agent, ok: s.ok })) } };
            }
            priorOutputs.push(rev.text || "");
            continue;
        }
        const messages = coordinatorContext
            ? [...contextMessages(), { role: "user", content: `خطة المنسّق:\n${coordinatorContext}` }]
            : contextMessages();
        const one = await safeRunOne(st.agent, messages, `step-${i}`, "execute");
        stepsOut.push(one);
        if (!one.ok) {
            const finalTask = await applyStepOutcome(deps.adminClient, deps, running, one);
            return { status: 502, json: { error: one.error, failure_code: one.failureCode, retryable: one.retryable, task_id: task.id, status: finalTask.status, strategy, steps: stepsOut.map((s) => ({ kind: s.kind, agent: s.agent, ok: s.ok, execution_id: s.execution?.id || null })) } };
        }
        if (one.text) priorOutputs.push(one.text);
    }

    if (strategy === "review") {
        // المراجعة تنتهي دائمًا بموافقة بشرية — لا اكتمال من تحليل نص حر.
        const reviewer = plan.steps.find((s) => s.kind === "review")?.agent;
        const approval = await insertRow(deps.adminClient, "ai_approval_requests", {
            owner_id: task.owner_id,
            session_id: task.session_id || null,
            task_id: task.id,
            requesting_agent_id: null,
            requesting_agent_key: reviewer?.agent_key || null,
            action_kind: "other",
            proposed_action: `اعتماد ناتج المهمة «${task.title}» بعد مراجعة ${reviewer?.agent_key || "المراجع"}.`,
            risk: "medium",
            status: "pending",
        });
        const finalTask = await transitionTask(deps.adminClient, deps, running, "waiting_for_approval");
        await audit(deps.adminClient, deps, {
            owner_id: task.owner_id, session_id: task.session_id,
            action: "strategy.review_awaiting_approval",
            details: { task_id: task.id, approval_id: approval.id },
        });
        return { status: 200, json: { task_id: task.id, status: finalTask.status, strategy, approval_id: approval.id, steps: stepsOut.map((s) => ({ kind: s.kind, agent: s.agent, ok: s.ok, execution_id: s.execution?.id || null })) } };
    }

    const combined = priorOutputs.join("\n\n---\n\n");
    const lastExecution = [...stepsOut].reverse().find((s) => s.execution)?.execution || { id: null };
    const finalTask = await applyStepOutcome(deps.adminClient, deps, running, {
        ok: true, text: combined, execution: lastExecution,
    });
    return { status: 200, json: { task_id: task.id, status: finalTask.status, strategy, reply: combined, steps: stepsOut.map((s) => ({ kind: s.kind, agent: s.agent, ok: s.ok, skipped: !!s.skipped, execution_id: s.execution?.id || null })) } };
}

async function handleCancelTask(deps, body) {
    const caller = requireCaller(deps);
    const taskId = String(body?.task_id || "");
    if (!taskId) throw badRequest("task_id مطلوب.");
    const task = await loadTaskOr404(deps.adminClient, caller, taskId);
    if (isTerminalTaskStatus(task.status)) throw badRequest(`المهمة في حالة نهائية («${normalizeTaskStatus(task.status)}») — لا إلغاء.`);
    const updated = await transitionTask(deps.adminClient, deps, task, "cancelled", {
        cancel_requested_at: nowIso(deps), finished_at: nowIso(deps),
    });
    // إلغاء التنفيذات الجارية (best-effort — نداء المزوّد الجاري لا يُجهَض).
    try {
        const runningExecs = await selectRows(deps.adminClient, "ai_task_executions", "*",
            [["task_id", taskId], ["status", "running"]]);
        for (const ex of runningExecs) {
            await updateWhere(deps.adminClient, "ai_task_executions",
                { status: "cancelled", finished_at: nowIso(deps) }, [["id", ex.id]]);
        }
    } catch { /* بلا جدول تنفيذات — لا شيء لإلغائه */ }
    return { status: 200, json: { task: updated, note: "أُلغيت المهمة؛ أي نداء مزوّد جارٍ قد يكمل في الخلفية لكن نتيجته لن تُطبَّق." } };
}

async function handleRetryTask(deps, body) {
    const caller = requireCaller(deps);
    const taskId = String(body?.task_id || "");
    if (!taskId) throw badRequest("task_id مطلوب.");
    const task = await loadTaskOr404(deps.adminClient, caller, taskId);
    const norm = normalizeTaskStatus(task.status);
    if (norm !== "failed" && norm !== "dead_letter") {
        throw badRequest(`إعادة المحاولة اليدوية متاحة فقط من failed/dead_letter — الحالة الحالية «${norm}».`);
    }
    const updated = await updateWhere(deps.adminClient, "ai_tasks", {
        status: "pending",
        attempts: task.attempts || 0,
        next_attempt_at: nowIso(deps),
        error_code: null,
        error_message: null,
        dead_letter_reason: null,
        cancel_requested_at: null,
        finished_at: null,
        updated_at: nowIso(deps),
    }, [["id", task.id]]);
    await audit(deps.adminClient, deps, {
        owner_id: task.owner_id, session_id: task.session_id,
        action: "task.manual_retry", details: { task_id: task.id, from: norm },
    });
    const nextKey = `retry:${task.id}:attempt:${(task.attempts || 0) + 1}`;
    return { status: 200, json: { task: updated[0], next_idempotency_key: nextKey, note: "أُعيدت المهمة إلى pending — التنفيذ التالي يستخدم مفتاح عدم تكرار جديد." } };
}

async function handleListExecutions(deps, body) {
    const caller = requireCaller(deps);
    const taskId = String(body?.task_id || "");
    if (!taskId) throw badRequest("task_id مطلوب.");
    const task = await loadTaskOr404(deps.adminClient, caller, taskId);
    const rows = await selectRows(deps.adminClient, "ai_task_executions", "*", [["task_id", taskId]]);
    rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    return { status: 200, json: { task_id: task.id, executions: rows.slice(0, 50) } };
}

async function handleSendMessage(deps, body) {
    const caller = requireCaller(deps);
    const db = deps.adminClient;
    const sessionId = String(body?.session_id || body?.conversation_id || "");
    if (!sessionId) throw badRequest("session_id (معرّف الجلسة/المحادثة) مطلوب.");
    const session = await loadSessionOr404(db, caller, sessionId);

    const envelopeErrors = validateA2AEnvelope({ ...body, session_id: sessionId });
    if (envelopeErrors.length) throw badRequest(envelopeErrors[0]);

    const senderId = body.sender_agent_id ? String(body.sender_agent_id) : null;
    const senderKey = body.sender_agent_key ? String(body.sender_agent_key) : null;
    const recipientId = body.recipient_agent_id ? String(body.recipient_agent_id) : null;
    const recipientKey = body.recipient_agent_key ? String(body.recipient_agent_key) : null;
    const taskId = body.task_id ? String(body.task_id) : null;
    const correlationId = typeof body.correlation_id === "string" && body.correlation_id.trim()
        ? body.correlation_id.trim().slice(0, 128) : null;
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};

    // (1) منع الانتحال: المرسِل يجب أن يكون مشاركًا في الجلسة أو مُسندًا للمهمة.
    const participants = await selectRows(db, "ai_session_participants", "*", [["session_id", sessionId]]);
    const isParticipant = (id, key) => participants.some((p) =>
        (id && p.agent_id === id) || (key && p.agent_key === key));
    let senderOk = isParticipant(senderId, senderKey);
    let task = null;
    if (taskId) {
        task = await loadTaskOr404(db, caller, taskId);
        if (!senderOk) {
            const assignments = await selectRows(db, "ai_task_assignments", "*", [["task_id", taskId]]);
            senderOk = assignments.some((a) =>
                (senderId && a.agent_id === senderId) || (senderKey && a.agent_key === senderKey));
        }
    }
    if (!senderOk) {
        await audit(db, deps, {
            owner_id: session.owner_id, session_id: sessionId,
            agent_id: senderId, agent_key: senderKey,
            action: "a2a.impersonation_rejected",
            details: { message_type: body.message_type, task_id: taskId },
        });
        throw new HubError(403, "المرسِل ليس مشاركًا في هذه الجلسة ولا مُسندًا للمهمة — لا يمكن الإرسال باسم وكيل آخر.");
    }
    // المستلم أيضًا يجب أن يكون مشاركًا/مُسندًا (أو المنسّق).
    const recipientOk = isParticipant(recipientId, recipientKey)
        || recipientKey === COORDINATOR_KEY
        || (taskId && (await selectRows(db, "ai_task_assignments", "*", [["task_id", taskId]]))
            .some((a) => (recipientId && a.agent_id === recipientId) || (recipientKey && a.agent_key === recipientKey)));
    if (!recipientOk) throw badRequest("المستلم ليس مشاركًا في هذه الجلسة ولا مُسندًا للمهمة.");

    // (2) التفويض: عمق محدود، ويُحسَب على المهمة.
    if (body.message_type === "agent.delegation") {
        if (!task) throw badRequest("التفويض يتطلب task_id.");
        const depth = task.delegation_depth || 0;
        if (depth >= MAX_DELEGATION_DEPTH) {
            throw badRequest(`عمق التفويض بلغ الحد ${MAX_DELEGATION_DEPTH} — لا تفويض متسلسل إضافي.`);
        }
        const bumped = await updateWhere(db, "ai_tasks",
            { delegation_depth: depth + 1, updated_at: nowIso(deps) },
            [["id", task.id], ["delegation_depth", depth]]);
        if (!bumped.length) throw conflict("تغيّر عمق التفويض أثناء الإرسال — أعد المحاولة.");
        task = bumped[0];
    }

    // (3) عدم تكرار التسليم: نفس (task, correlation_id, type) → نفس الرسالة.
    if (correlationId && taskId) {
        const existing = await selectOne(db, "ai_messages", "*",
            [["task_id", taskId], ["correlation_id", correlationId], ["message_type", body.message_type]]);
        if (existing) {
            return { status: 200, json: { message: toEnvelope(existing), deduped: true } };
        }
    }

    const inserted = await insertRow(db, "ai_messages", {
        session_id: sessionId,
        sender_kind: "agent",
        sender_agent_id: senderId,
        sender_agent_key: senderKey,
        message_type: body.message_type,
        task_id: taskId,
        content: a2aContentFromPayload(payload),
        recipient_agent_id: recipientId,
        recipient_agent_key: recipientKey,
        correlation_id: correlationId,
        payload,
        status: "sent",
    });
    await audit(db, deps, {
        owner_id: session.owner_id, session_id: sessionId,
        agent_id: senderId, agent_key: senderKey,
        action: "a2a.message_sent",
        details: { message_id: inserted.id, message_type: body.message_type, task_id: taskId, correlation_id: correlationId },
    });
    return { status: 200, json: { message: toEnvelope(inserted), deduped: false } };
}

function toEnvelope(row) {
    return {
        message_id: row.id,
        conversation_id: row.session_id,
        task_id: row.task_id || null,
        sender_agent_id: row.sender_agent_id || null,
        sender_agent_key: row.sender_agent_key || null,
        recipient_agent_id: row.recipient_agent_id || null,
        recipient_agent_key: row.recipient_agent_key || null,
        message_type: row.message_type,
        payload: row.payload || {},
        correlation_id: row.correlation_id || null,
        created_at: row.created_at,
        status: row.status || "sent",
    };
}

async function handleListMessages(deps, body) {
    const caller = requireCaller(deps);
    const db = deps.adminClient;
    const sessionId = body?.session_id ? String(body.session_id) : null;
    const taskId = body?.task_id ? String(body.task_id) : null;
    if (!sessionId && !taskId) throw badRequest("session_id أو task_id مطلوب.");
    let rows;
    if (sessionId) {
        await loadSessionOr404(db, caller, sessionId);
        rows = await selectRows(db, "ai_messages", "*", [["session_id", sessionId]]);
    } else {
        const task = await loadTaskOr404(db, caller, taskId);
        rows = await selectRows(db, "ai_messages", "*", [["task_id", task.id]]);
    }
    if (taskId && sessionId) rows = rows.filter((r) => r.task_id === taskId);
    rows.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
    return { status: 200, json: { messages: rows.slice(0, 100).map(toEnvelope) } };
}

async function handleListApprovals(deps, body) {
    const caller = requireCaller(deps);
    let rows = await selectRows(deps.adminClient, "ai_approval_requests", "*");
    if (!caller.isAdmin) rows = rows.filter((r) => r.owner_id === caller.userId);
    if (body?.status) rows = rows.filter((r) => r.status === body.status);
    if (body?.task_id) rows = rows.filter((r) => r.task_id === body.task_id);
    rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    return { status: 200, json: { approvals: rows.slice(0, 50) } };
}

async function handleDecideApproval(deps, body) {
    const caller = requireCaller(deps);
    const approvalId = String(body?.approval_id || "");
    const decision = String(body?.decision || "");
    if (!approvalId) throw badRequest("approval_id مطلوب.");
    if (!["approved", "rejected"].includes(decision)) throw badRequest("decision يجب أن يكون approved أو rejected.");
    const approval = await selectOne(deps.adminClient, "ai_approval_requests", "*", [["id", approvalId]]);
    if (!approval || !canAccess(approval.owner_id, caller)) throw notFound("طلب الموافقة غير موجود أو ممنوع الوصول.");
    if (approval.status !== "pending") throw badRequest(`طلب الموافقة محسوم بالفعل («${approval.status}»).`);
    const updated = await updateWhere(deps.adminClient, "ai_approval_requests", {
        status: decision, decided_by: caller.userId, decided_at: nowIso(deps),
    }, [["id", approvalId]]);
    let taskNote = null;
    if (approval.task_id) {
        try {
            const task = await loadTaskOr404(deps.adminClient, caller, approval.task_id);
            const norm = normalizeTaskStatus(task.status);
            if (norm === "waiting_for_approval") {
                if (decision === "approved") {
                    await transitionTask(deps.adminClient, deps, task, "completed", { finished_at: nowIso(deps) });
                    taskNote = "اكتملت المهمة باعتماد الإنسان.";
                } else {
                    await transitionTask(deps.adminClient, deps, task, "failed", {
                        error_code: "approval_rejected", error_message: "رفض الإنسان اعتماد الناتج.", finished_at: nowIso(deps),
                    });
                    taskNote = "فشلت المهمة برفض الإنسان.";
                }
            } else {
                taskNote = `المهمة ليست في waiting_for_approval (حالتها «${norm}») — سُجّل القرار وحده.`;
            }
        } catch (e) {
            taskNote = "تعذّر تحديث المهمة المرتبطة: " + (e?.message || "");
        }
    }
    await audit(deps.adminClient, deps, {
        owner_id: approval.owner_id, session_id: approval.session_id,
        action: "approval.decided",
        details: { approval_id: approval.id, decision, task_id: approval.task_id },
    });
    return { status: 200, json: { approval: updated[0], task_note: taskNote } };
}

// ----------------------------------------------------------------------------
// الموزّع الدائم (dispatch_claim) — يُنادى من pg_cron كل دقيقة
// ----------------------------------------------------------------------------

async function sweepStaleExecutions(db, deps) {
    const swept = [];
    let running;
    try {
        running = await selectRows(db, "ai_tasks", "*", [["status", "running"]]);
    } catch (e) {
        if (isMissingSchemaError(e)) return swept;
        throw e;
    }
    const staleBefore = deps.nowMs() - STALE_EXECUTION_MS;
    for (const task of running) {
        const claimedAt = task.claimed_at ? Date.parse(task.claimed_at) : 0;
        if (!task.claimed_at || claimedAt >= staleBefore) continue;
        const attempts = (task.attempts || 0) + 1;
        const maxAttempts = task.max_attempts || DEFAULT_MAX_ATTEMPTS;
        if (attempts >= maxAttempts) {
            await updateWhere(db, "ai_tasks", {
                status: "dead_letter", attempts,
                dead_letter_reason: "تنفيذ عالق تجاوز 10 دقائق بلا تحديث واستُنفدت المحاولات.",
                finished_at: nowIso(deps), updated_at: nowIso(deps),
            }, [["id", task.id], ["status", "running"]]);
            swept.push({ task_id: task.id, outcome: "dead_letter" });
        } else {
            await resetTaskForRetry(db, deps, task, computeBackoffMs(attempts, deps.random));
            swept.push({ task_id: task.id, outcome: "requeued" });
        }
        await audit(db, deps, {
            owner_id: task.owner_id, session_id: task.session_id,
            action: "dispatcher.stale_swept",
            details: { task_id: task.id, attempts },
        });
    }
    return swept;
}

async function handleDispatchClaim(deps, body) {
    if (!deps.isScheduler) {
        throw new HubError(403, "dispatch_claim للمجدول فقط (x-scheduler-secret) — لا يُنادى من مستخدم.");
    }
    const db = deps.adminClient;
    const swept = await sweepStaleExecutions(db, deps);

    // مرشحون: pending وموعد إعادة المحاولة حلّ (أو بلا موعد)، الأقدم أولًا.
    const candidates = await selectRows(db, "ai_tasks", "*", [["status", "pending"]]);
    candidates.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
    const nowMs = deps.nowMs();
    const due = candidates.filter((t) => !t.next_attempt_at || Date.parse(t.next_attempt_at) <= nowMs).slice(0, 5);
    const skipped = [];

    for (const candidate of due) {
        // المطالبة الذرية: UPDATE ... WHERE id AND status='pending' RETURNING.
        // الفائز واحد فقط؛ الخاسر يرى صفر صفوف ويجرّب المرشح التالي.
        // (اختيار advisory lock مرفوض: قفل على مستوى الجلسة يتسرب عند
        // انقطاع الاتصال، بينما UPDATE شرطي ذري في جملة واحدة بلا دورة حياة.)
        const claimed = await updateWhere(db, "ai_tasks", {
            status: "running", claimed_at: nowIso(deps), claimed_by: "hub-dispatcher",
            started_at: nowIso(deps), updated_at: nowIso(deps),
        }, [["id", candidate.id], ["status", "pending"]]);
        if (!claimed.length) continue;
        const task = claimed[0];

        let target;
        try {
            target = await resolveExecutionTarget(db, deps, task, {});
        } catch (e) {
            // بلا وكيل/تكامل قابل للحل: تُعاد pending بلا عقوبة محاولة.
            await updateWhere(db, "ai_tasks", {
                status: "pending", claimed_at: null, claimed_by: null,
                error_code: "no_agent_or_integration",
                error_message: String(e?.message || "").slice(0, 500),
                updated_at: nowIso(deps),
            }, [["id", task.id]]);
            skipped.push({ task_id: task.id, reason: String(e?.message || "") });
            continue;
        }
        const opts = clampExecuteOptions({});
        const step = await executeStep(deps, {
            db, task, agent: target.agent,
            provider: target.provider, integrationId: target.integrationId,
            messages: [{ role: "user", content: `${task.title}\n${task.description || ""}`.slice(0, 8000) }],
            system: "",
            model: null,
            idempotencyKey: `dispatch:${task.id}:attempt:${(task.attempts || 0) + 1}`,
            maxTokens: opts.max_tokens, temperature: opts.temperature, timeoutMs: opts.timeout_ms,
            memoryIds: null, sessionId: task.session_id,
        });
        if (step.deduped) {
            // تنفيذ سابق بنفس مفتاح المحاولة — يُعاد pending بلا نداء جديد.
            await updateWhere(db, "ai_tasks", {
                status: "pending", claimed_at: null, claimed_by: null, updated_at: nowIso(deps),
            }, [["id", task.id]]);
            return { status: 200, json: { claimed: false, deduped: true, task_id: task.id, swept, skipped } };
        }
        const finalTask = await applyStepOutcome(db, deps, task, step);
        return {
            status: 200,
            json: {
                claimed: true, task_id: task.id, execution_id: step.execution.id,
                status: finalTask.status, ok: step.ok,
                error: step.ok ? null : step.error, failure_code: step.failureCode || null,
                swept, skipped,
            },
        };
    }
    return { status: 200, json: { claimed: false, swept, skipped, note: "لا مهام pending مستحقة الآن." } };
}

// ----------------------------------------------------------------------------
// الموجّه
// ----------------------------------------------------------------------------

export async function handleHubRuntime(deps, body) {
    try {
        const action = body?.action;
        if (!action || !HUB_RUNTIME_ACTIONS.includes(action)) {
            throw badRequest("action غير معروف. المتاح: " + HUB_RUNTIME_ACTIONS.join(" | "));
        }
        switch (action) {
            case "create_task": return await handleCreateTask(deps, body);
            case "list_tasks": return await handleListTasks(deps, body);
            case "get_task": return await handleGetTask(deps, body);
            case "update_task_status": return await handleUpdateTaskStatus(deps, body);
            case "execute": return await handleExecute(deps, body);
            case "run_strategy": return await handleRunStrategy(deps, body);
            case "cancel_task": return await handleCancelTask(deps, body);
            case "retry_task": return await handleRetryTask(deps, body);
            case "list_executions": return await handleListExecutions(deps, body);
            case "send_message": return await handleSendMessage(deps, body);
            case "list_messages": return await handleListMessages(deps, body);
            case "list_approvals": return await handleListApprovals(deps, body);
            case "decide_approval": return await handleDecideApproval(deps, body);
            case "dispatch_claim": return await handleDispatchClaim(deps, body);
            case "create_session": return await handleCreateSession(deps, body);
            default: throw badRequest("action غير معروف.");
        }
    } catch (e) {
        const err = toHubError(e);
        return { status: err.status || 500, json: { error: err.message, ...(err.execution_id ? { execution_id: err.execution_id } : {}) } };
    }
}
