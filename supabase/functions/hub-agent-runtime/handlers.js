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
    clampExecuteOptions, validatePromptInput,
    HUB_PROVIDER_AGENTS, COORDINATOR_KEY,
    MAX_AGENTS_PER_TASK, MAX_DELEGATION_DEPTH, MAX_MEMORY_ITEMS_PER_CALL,
    MAX_MEMORY_ITEMS_LOADED, MAX_MEMORY_CHARS_EACH,
    STALE_EXECUTION_MS, DEFAULT_MAX_ATTEMPTS, MAX_ATTEMPTS_LIMIT,
} from "./runtime-core.js";
import {
    MEMORY_TYPES, MEMORY_TYPE_CATEGORY, MEMORY_ACCESS_LEVELS,
    MEMORY_DATA_ONLY_MARKER, detectInstructionInjection,
    resolveMemoryAccess, resolveMemoryWriteAccess,
    APPROVAL_REQUIRED_KINDS,
    approvalTtlMs, buildActionPayload, approvalPayloadHash,
    verifyApprovalBindingAsync,
    TOOL_REGISTRY_SEED, evaluateToolPolicy,
    BUDGET_SCOPES, BUDGET_PERIODS, windowStartMs, checkBudgetLimits,
} from "./governance-core.js";
import { checkHermesHealth, HERMES_PROVIDER } from "./hermes-adapter.js";

export const HUB_RUNTIME_ACTIONS = [
    "create_task", "list_tasks", "get_task", "update_task_status",
    "execute", "run_strategy", "cancel_task", "retry_task",
    "list_executions", "send_message", "list_messages",
    "list_approvals", "decide_approval", "dispatch_claim",
    "create_session",
    // Hermes الداخلي: حالة الوكيل (فحص /health العام + has_key منطقي فقط).
    "hermes_status",
    // ميمو (المساعد الداخلي): هل المتصل مفعّل في muse_account_activations؟
    // قراءة فقط — بلا كتابة، وبلا أسرار في الرد.
    "mimo_status",
    // إعادة تسمية وكيل (الاسم فقط — slug/id لا يُمسَّان)؛ يتطلب إعادة نشر
    // الدالة بعد الدمج، وإلا ردّ الخادم الحي «action غير معروف».
    "rename_agent",
    // المراقبة (Phase 3 — Stage 7): قراءة سجل التدقيق (ai_agent_activity)
    // للمالك/الإداري فقط — بلا كتابة من هذا الإجراء.
    "list_activity",
    // Phase 3 — الحوكمة: ذاكرة + موافقات + أدوات + ميزانية.
    "memory_create", "memory_list", "memory_get", "memory_update", "memory_delete",
    "memory_search", "memory_grant", "memory_revoke", "memory_list_permissions",
    "memory_check_access", "memory_expire",
    "request_approval", "cancel_approval", "expire_approvals",
    "list_tools", "check_tool",
    "get_usage", "set_budget", "list_budgets", "delete_budget",
    // التكاملات المكوَّنة (قراءة فقط، بلا أسرار): بطاقات التكاملات في الـ Hub
    // + توفر المزوّدين في المؤلّف — النسخة النهائية ببيانات حقيقية.
    "list_integrations",
];

/** كود يتطلب الهجرة 166 — يُستخدم في الرسالة فقط، لا يُكشَف للعميل كتفصيل. */
export const REQUIRES_MIGRATION_166 = "تتطلب هذه الميزة تطبيق الهجرة 166 (جداول/أعمدة التشغيل) — لم تُطبَّق حيًا بعد.";

/** كود يتطلب الهجرة 167 (حوكمة Phase 3: أعمدة الذاكرة/الموافقات + سجل الأدوات + الميزانيات). */
export const REQUIRES_MIGRATION_167 = "تتطلب هذه الميزة تطبيق الهجرة 167 (حوكمة Phase 3: أعمدة الذاكرة/الموافقات + سجل الأدوات + حدود الميزانية) — لم تُطبَّق حيًا بعد.";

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
    // 500 عامدًا بلا نص خطأ خام: نص قاعدة البيانات/المزوّد قد يكشف تفاصيل
    // مخطط داخلية؛ التفصيل يبقى في سجل التنفيذات (error_message) والتدقيق
    // (failure_code) — لا يُعاد إلى العميل.
    return new HubError(500, "حدث خطأ غير متوقع — راجع سجلات الخادم.");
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

async function deleteRows(db, table, filters = []) {
    let q = db.from(table).delete();
    for (const [c, v] of filters) q = q.eq(c, v);
    const { data, error } = await q.select();
    if (error) throw toHubError(error);
    return data || [];
}

/** خطأ مخطط مفقود في مسار Phase 3 يُترجَم إلى 167 (لا 166). */
function toHubError167(error) {
    if (isMissingSchemaError(error)) return badRequest(REQUIRES_MIGRATION_167);
    return toHubError(error);
}

/** يحوّل خطأ كتابة حالة موافقة (expired/cancelled قبل 167) إلى رسالة 167. */
function toApprovalSchemaError(error) {
    if (isMissingSchemaError(error) || error?.code === "23514") return badRequest(REQUIRES_MIGRATION_167);
    return toHubError(error);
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
 * صف ai_agents من نوع hermes يُنفَّذ عبر محوّل Hermes داخل هذا الـ runtime
 * (hermes-adapter.js — فك تشفير المفتاح على الخادم + نداء /v1/chat/completions)؛
 * ويُقبل كهوية/إسناد أيضًا.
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

/**
 * يحمّل سياق الذاكرة المسموح فقط — إنفاذ مستويات الوصول (Phase 3).
 * القواعد: المالك وحده يرى عناصره (عزل بين مالكين: عنصر مالك آخر لا
 * يُحمَّل أبدًا)؛ الوكيل يصل فقط بمنح صريح سارٍ أو بمستوى مشاركة ينطبق
 * عليه (task_shared/workspace_shared/owner_shared)؛ private لا وكيل أبدًا.
 * المحتوى يُلحَق بوسم «بيانات فقط» — أي نص يحاول انتحال تعليمة يُسجَّل
 * في التدقيق ولا يغيّر أي سياسة (السياسة تُفحَص في الخادم قبل التنفيذ).
 */
async function loadPermittedMemoryContext(db, deps, task, agent, memoryIds) {
    const ids = (Array.isArray(memoryIds) ? memoryIds : []).filter((x) => typeof x === "string").slice(0, MAX_MEMORY_ITEMS_PER_CALL);
    if (!ids.length) return { context: "", loaded: [], denied: 0 };
    const assignments = await selectRows(db, "ai_task_assignments", "*", [["task_id", task.id]]);
    const sessionParticipants = task.session_id
        ? await selectRows(db, "ai_session_participants", "*", [["session_id", task.session_id]])
        : [];
    const ctx = {
        nowMs: deps.nowMs(),
        ownerScope: true, // المهمة للمالك نفسه؛ العنصر لمالك آخر مُستبعَد أدناه
        taskId: task.id, taskAssignments: assignments,
        sessionId: task.session_id, sessionParticipants,
    };
    const loaded = [];
    let denied = 0;
    for (const id of ids) {
        const item = await selectOne(db, "ai_shared_memory", "*", [["id", id]]);
        if (!item || item.owner_id !== task.owner_id) { denied += 1; continue; } // بلا منح لغير المالك أبدًا
        const perms = await selectRows(db, "ai_memory_permissions", "*", [["memory_id", id]]);
        const decision = resolveMemoryAccess(item, perms, agent, ctx);
        if (!decision.allowed) { denied += 1; continue; }
        loaded.push(item);
    }
    const picked = loaded.slice(0, MAX_MEMORY_ITEMS_LOADED);
    // حدّ حقن التعليمات: أي نص يحاول انتحال تعليمة يُدوَّن (بلا حظر — البيانات بيانات).
    for (const m of picked) {
        if (detectInstructionInjection(m.content || "") > 0 || detectInstructionInjection(m.title || "") > 0) {
            await audit(db, deps, {
                owner_id: task.owner_id, session_id: task.session_id,
                agent_id: agent.agent_id, agent_key: agent.agent_key,
                action: "memory.injection_pattern_seen",
                details: { memory_id: m.id, note: "نص ذاكرة يحوي نمط انتحال تعليمة — عُومل كبيانات فقط ولم يغيّر أي سياسة." },
            });
        }
    }
    const context = picked.length
        ? "\n\n" + MEMORY_DATA_ONLY_MARKER + "\nالسياق المسموح من الذاكرة المشتركة (بأذونات صريحة فقط):\n"
            + picked.map((m) => `— ${m.title}: ${String(m.content || "").slice(0, MAX_MEMORY_CHARS_EACH)}`).join("\n")
        : "";
    return { context, loaded: picked.map((m) => m.id), denied };
}

// ----------------------------------------------------------------------------
// Phase 3 — الميزانية والموافقات قبل التنفيذ
// ----------------------------------------------------------------------------

/** يجمع استخدام ai_usage_events (إعادة استخدام — لا جدول جديد) لنوافذ يوم/شهر/مهمة. */
async function computeUsageAggregates(db, deps, { ownerId, provider, taskId }) {
    const nowMs = deps.nowMs();
    const dayStart = new Date(windowStartMs("daily", nowMs)).toISOString();
    const monthStart = new Date(windowStartMs("monthly", nowMs)).toISOString();
    let events = [];
    try {
        events = await selectRows(db, "ai_usage_events", "*");
    } catch (e) {
        if (isMissingSchemaError(e)) events = [];
        else throw e;
    }
    const mine = events.filter((e) => !e.user_id || e.user_id === ownerId);
    const inWindow = (from) => mine.filter((e) => !e.created_at || e.created_at >= from);
    const sum = (rows) => ({
        tokens: rows.reduce((a, r) => a + (Number(r.total_tokens) || 0), 0),
        cost: rows.reduce((a, r) => a + (r.cost == null ? 0 : Number(r.cost) || 0), 0),
        requests: rows.length,
        costAvailable: rows.every((r) => r.cost != null),
    });
    const day = sum(inWindow(dayStart));
    const month = sum(inWindow(monthStart));
    let taskRows = [];
    try {
        taskRows = await selectRows(db, "ai_task_executions", "*", [["task_id", taskId]]);
    } catch (e) {
        if (!isMissingSchemaError(e)) throw e;
    }
    const taskTokens = taskRows.reduce((a, r) => a + (Number(r.total_tokens) || 0), 0);
    const taskCost = taskRows.reduce((a, r) => a + (r.cost == null ? 0 : Number(r.cost) || 0), 0);
    const runningTasks = (await selectRows(db, "ai_tasks", "*"))
        .filter((t) => t.owner_id === ownerId && normalizeTaskStatus(t.status) === "running").length;
    return {
        tokensDaily: day.tokens, tokensMonthly: month.tokens, tokensTask: taskTokens,
        costDaily: day.cost, costMonthly: month.cost, costTask: taskCost,
        requestsDaily: day.requests, requestsMonthly: month.requests, requestsTask: taskRows.length,
        runningTasks, costAvailable: day.costAvailable && month.costAvailable,
        provider, taskId,
    };
}

/** يطابق ميزانيات النطاق (مالك/وكيل/مهمة/مزوّد) — بلا صفوف 167 لا حظر. */
async function loadMatchingBudgets(db, deps, { ownerId, agentKey, taskId, provider }) {
    let rows = [];
    try {
        rows = await selectRows(db, "ai_hub_budgets", "*", [["owner_id", ownerId]]);
    } catch (e) {
        if (isMissingSchemaError(e)) return [];
        throw e;
    }
    return rows.filter((b) => {
        if (b.scope_type === "owner") return true;
        if (b.scope_type === "agent") return b.scope_id === agentKey;
        if (b.scope_type === "task") return b.scope_id === taskId;
        if (b.scope_type === "provider") return b.scope_id === provider;
        return false;
    });
}

/**
 * فحص الميزانية قبل نداء المزوّد — يعيد { ok, violated }؛ عند التجاوز
 * يُسجَّل حدث تدقيق ولا يُسقَط الطلب صامتًا (المتصل يحوّله إلى فشل صريح).
 */
async function checkBudgetForExecution(db, deps, ctx) {
    const budgets = await loadMatchingBudgets(db, deps, ctx);
    if (!budgets.length) return { ok: true, violated: [] };
    const usage = await computeUsageAggregates(db, deps, ctx);
    usage.delegationDepth = ctx.delegationDepth || 0;
    const result = checkBudgetLimits(usage, budgets);
    if (!result.ok) {
        await audit(db, deps, {
            owner_id: ctx.ownerId, session_id: ctx.sessionId || null,
            action: "budget.exceeded",
            details: { task_id: ctx.taskId, provider: ctx.provider, violated: result.violated },
        });
    }
    return result;
}

/** يبحث عن موافقة معتمَدة مطابقة لحمولة الفعل بالضبط (بصمة SHA-256). */
async function findApprovedApprovalForPayload(db, deps, payload) {
    const hash = await approvalPayloadHash(payload);
    const rows = await selectRows(db, "ai_approval_requests", "*");
    return rows.find((a) =>
        a.status === "approved" && a.payload_hash === hash
        && (!a.expires_at || Date.parse(a.expires_at) > deps.nowMs())) || null;
}

/**
 * بوابة الموافقة قبل التنفيذ: نوع إجراء محمي بلا موافقة معتمَدة مطابقة
 * → يُنشئ طلب موافقة مربوطًا بالحمولة، يعلّق المهمة waiting_for_approval،
 * ويعيد 403 صريحًا (لا تنفيذ ولا إسقاط صامت). مع approval_id صالح يُتابَع.
 */
async function requireApprovalIfGated(db, deps, { task, agent, provider, prompt, model, actionKind, approvalId }) {
    const kind = APPROVAL_REQUIRED_KINDS.includes(actionKind) ? actionKind : "other";
    if (!APPROVAL_REQUIRED_KINDS.includes(kind)) return { gated: false };
    const payload = buildActionPayload({
        taskId: task.id, agentKey: agent?.agent_key || null, provider,
        prompt, model, actionKind: kind,
    });
    if (approvalId) {
        const approval = await selectOne(db, "ai_approval_requests", "*", [["id", String(approvalId)]]);
        if (!approval || approval.owner_id !== task.owner_id) throw notFound("الموافقة غير موجودة أو ممنوع الوصول.");
        const check = await verifyApprovalBindingAsync(approval, payload, deps.nowMs());
        if (!check.ok) {
            await audit(db, deps, {
                owner_id: task.owner_id, session_id: task.session_id,
                action: "approval.binding_rejected",
                details: { task_id: task.id, approval_id: approval.id, reason: check.reason },
            });
            throw new HubError(409, "الموافقة غير صالحة لهذا الفعل: " + check.reason, { code: "approval_binding_invalid" });
        }
        return { gated: true, approval };
    }
    const existing = await findApprovedApprovalForPayload(db, deps, payload);
    if (existing) return { gated: true, approval: existing };
    // بلا موافقة: أنشئ طلبًا وعلّق المهمة — لا تنفيذ.
    const hash = await approvalPayloadHash(payload);
    let approval;
    try {
        approval = await insertRow(db, "ai_approval_requests", {
            owner_id: task.owner_id,
            session_id: task.session_id || null,
            task_id: task.id,
            requesting_agent_id: agent?.agent_id || null,
            requesting_agent_key: agent?.agent_key || null,
            action_kind: kind,
            proposed_action: `تنفيذ «${task.title}» عبر ${agent?.agent_key || "وكيل"} (${provider}).`,
            payload,
            payload_hash: hash,
            explanation: "فعل محمي (نوع الإجراء يتطلب موافقة بشرية) — أُنشئ الطلب تلقائيًا قبل التنفيذ.",
            risk: kind === "destructive" || kind === "financial" ? "high" : "medium",
            status: "pending",
            expires_at: new Date(deps.nowMs() + approvalTtlMs(24)).toISOString(),
        });
    } catch (e) { throw toHubError167(e); }
    await updateWhere(db, "ai_tasks", {
        status: "waiting_for_approval", updated_at: nowIso(deps),
    }, [["id", task.id]]);
    await audit(db, deps, {
        owner_id: task.owner_id, session_id: task.session_id,
        action: "approval.requested",
        details: { task_id: task.id, approval_id: approval.id, action_kind: kind },
    });
    throw new HubError(403, "هذا الفعل يتطلب موافقة بشرية — أُنشئ طلب موافقة وأُوقفت المهمة بانتظاره.", {
        code: "approval_required", approval_id: approval.id,
    });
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
    // رفض الوصول حدث أمني قابل للمراقبة: يُدوَّن مجمَّعًا (عدد فقط — بلا
    // محتوى ذاكرة وبلا معرّفات عناصر، فبعضها قد يخص مالكًا آخر).
    if (mem.denied > 0) {
        await audit(db, deps, {
            owner_id: task.owner_id, session_id: task.session_id,
            agent_id: agent.agent_id, agent_key: agent.agent_key,
            action: "memory.access_denied",
            details: { task_id: task.id, denied: mem.denied, loaded: mem.loaded.length },
        });
    }
    const messages = ctx.messages.slice();
    const systemText = [ctx.system || "", mem.context].filter(Boolean).join("\n");
    if (systemText) messages.unshift({ role: "system", content: systemText });

    // (3b) الميزانية قبل أي نداء مزوّد: تجاوز الحد يفشل الخطوة صراحة
    // (429 + حدث تدقيق) — لا نداء ولا إسقاط صامت.
    const budget = await checkBudgetForExecution(db, deps, {
        ownerId: task.owner_id, agentKey: agent.agent_key, taskId: task.id,
        provider: ctx.provider, sessionId: task.session_id,
        delegationDepth: task.delegation_depth || 0,
    });
    if (!budget.ok) {
        const v = budget.violated[0];
        const message = `تجاوز حد الميزانية (${v.kind}: ${v.used} من ${v.limit} — نطاق ${v.scope}/${v.period}). ارفع الحد أو انتظر النافذة التالية.`;
        await updateWhere(db, "ai_task_executions", {
            status: "failed", error_code: "budget_exceeded", error_message: message.slice(0, 500),
            retryable: false, latency_ms: deps.nowMs() - startedMs,
            finished_at: nowIso(deps),
        }, [["id", execution.id]]);
        await audit(db, deps, {
            owner_id: task.owner_id, session_id: task.session_id,
            agent_id: agent.agent_id, agent_key: agent.agent_key,
            action: "task.execution_blocked_budget",
            details: { task_id: task.id, execution_id: execution.id, violated: budget.violated },
        });
        return { deduped: false, execution, ok: false, text: "", error: message, failureCode: "budget_exceeded", retryable: false, memoryLoaded: mem.loaded, memoryDenied: mem.denied };
    }

    // (4) نداء التنفيذ: Hermes عبر محوّل Hermes داخل الـ runtime، وغيره عبر
    // المحوّل الموحّد (deps.executeProvider) — نفس شكل النتيجة تمامًا.
    let result;
    try {
        if (ctx.provider === HERMES_PROVIDER) {
            if (typeof deps.executeHermes !== "function") {
                throw badRequest("منفّذ Hermes غير مهيأ في هذا النشر — أعد نشر hub-agent-runtime.");
            }
            result = await deps.executeHermes({
                agent: ctx.agent,
                ownerId: task.owner_id,
                model: ctx.model || null,
                messages,
                maxTokens: ctx.maxTokens,
                temperature: ctx.temperature,
                timeoutMs: ctx.timeoutMs,
            });
        } else {
            result = await deps.executeProvider({
                provider: ctx.provider,
                integrationId: ctx.integrationId,
                ownerId: task.owner_id,
                model: ctx.model || null,
                messages,
                maxTokens: ctx.maxTokens,
                temperature: ctx.temperature,
                timeoutMs: ctx.timeoutMs,
            });
        }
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

/** يطبّق نتيجة خطوة على المهمة (نجاح/فشل/إعادة محاولة/رسالة ميتة).
 *  التدقيق هنا مركزي لكل المسارات (execute/run_strategy/dispatch_claim):
 *  نجاح → task.executed؛ رسالة ميتة → task.dead_letter؛ الفشل نفسه
 *  مدوَّن في executeStep (task.execution_failed) فلا يُكرَّر هنا. */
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
        await audit(db, deps, {
            owner_id: task.owner_id, session_id: task.session_id,
            action: "task.executed",
            details: { task_id: task.id, execution_id: step.execution?.id || null, status: "completed" },
        });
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
        await audit(db, deps, {
            owner_id: task.owner_id, session_id: task.session_id,
            action: "task.dead_letter",
            details: { task_id: task.id, execution_id: step.execution?.id || null, attempts, max_attempts: maxAttempts, failure_code: step.failureCode || "unknown" },
        });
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
    if (agent.row?.type === "hermes") {
        // وكيل Hermes يُنفَّذ عبر محوّل Hermes داخل الـ runtime (بلا تكامل
        // مزوّد) — integrationId null دائمًا؛ المفتاح يُفك على الخادم.
        return { agent, provider: HERMES_PROVIDER, integrationId: null };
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
    const actionKind = String(task.action_kind || body?.action_kind || "other");
    // (أ) بوابة الموافقة: فعل محمي بلا موافقة معتمَدة مطابقة → 403 + طلب موافقة.
    const promptText = (buildPromptMessages(body).find((m) => m.role === "user")?.content || "");
    await requireApprovalIfGated(deps.adminClient, deps, {
        task, agent: target.agent, provider: target.provider, prompt: promptText,
        model: typeof body?.model === "string" ? body.model : null,
        actionKind, approvalId: body?.approval_id || null,
    });
    // (ب) حد المهام المتزامنة: تجاوزه 429 صريح بلا تغيير حالة.
    const concurrentBudgets = await loadMatchingBudgets(deps.adminClient, deps, {
        ownerId: task.owner_id, agentKey: target.agent.agent_key, taskId: task.id, provider: target.provider,
    });
    if (concurrentBudgets.length) {
        const usage = await computeUsageAggregates(deps.adminClient, deps, {
            ownerId: task.owner_id, provider: target.provider, taskId: task.id,
        });
        const conc = checkBudgetLimits(usage, concurrentBudgets.filter((b) => b.max_concurrent_tasks != null));
        if (!conc.ok) {
            await audit(deps.adminClient, deps, {
                owner_id: task.owner_id, session_id: task.session_id,
                action: "budget.exceeded",
                details: { task_id: task.id, violated: conc.violated },
            });
            throw new HubError(429, "تجاوز حد المهام المتزامنة — انتظر اكتمال مهمة جارية أو ارفع الحد.", { code: "budget_exceeded" });
        }
    }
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
    // النتيجة النهائية يطبّقها applyStepOutcome مع تدقيقها المركزي
    // (task.executed / task.dead_letter)؛ والفشل مدوَّن في executeStep
    // (task.execution_failed) — لا تدقيق مكرر هنا.
    const finalTask = await applyStepOutcome(deps.adminClient, deps, running, step);
    if (step.ok) {
        return { status: 200, json: { execution_id: step.execution.id, task_id: task.id, status: finalTask.status, reply: step.text, usage: step.usage, latency_ms: step.latency_ms, model: step.model, provider: step.provider, deduped: false, memory_loaded: step.memoryLoaded || [], memory_denied: step.memoryDenied || 0 } };
    }
    // تجاوز الميزانية 429 صريح (لا 502) — بلا إسقاط صامت.
    const failStatus = step.failureCode === "budget_exceeded" ? 429 : 502;
    return { status: failStatus, json: { error: step.error, failure_code: step.failureCode, retryable: step.retryable, execution_id: step.execution.id, task_id: task.id, status: finalTask.status, deduped: false } };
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
    // بوابة الموافقة (نفس قاعدة execute): تُربَط بالوكيل الأول + الـ prompt.
    {
        const firstRef = agentRefs[0] || null;
        let gateAgent = null;
        let gateProvider = typeof body?.provider === "string" ? body.provider : null;
        try {
            if (firstRef) {
                gateAgent = await resolveAgent(deps.adminClient, firstRef);
                if (!gateProvider) gateProvider = gateAgent.provider || null;
            }
        } catch { /* وكيل أول غير قابل للحل — يُكشَف لاحقًا في الخطوات */ }
        const strategyPrompt = (baseMessages.find((m) => m.role === "user")?.content || "");
        await requireApprovalIfGated(deps.adminClient, deps, {
            task, agent: gateAgent, provider: gateProvider, prompt: strategyPrompt,
            model: typeof body?.model === "string" ? body.model : null,
            actionKind: String(task.action_kind || body?.action_kind || "other"),
            approvalId: body?.approval_id || null,
        });
    }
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

async function handleListActivity(deps, body) {
    const caller = requireCaller(deps);
    const db = deps.adminClient;
    let rows = await selectRows(db, "ai_agent_activity", "*");
    // عزل المالك: غير الإداري يرى صفوفه فقط (owner_id = هويته)؛ صفوف بلا
    // مالك (لا يكتبها هذا الـ runtime أصلًا) إدارية فقط. الإداري يرى الكل
    // ويمكنه التصفية بـ owner_id. التفاصيل المعادة آمنة أصلًا (معرّفات
    // وأكواد فقط — بلا محتوى مطالبات أو ذاكرة أو أسرار).
    if (!caller.isAdmin) rows = rows.filter((r) => r.owner_id === caller.userId);
    if (body?.owner_id && caller.isAdmin) rows = rows.filter((r) => r.owner_id === body.owner_id);
    if (body?.task_id) rows = rows.filter((r) => (r.details?.task_id || null) === body.task_id);
    if (body?.session_id) rows = rows.filter((r) => r.session_id === body.session_id);
    // ملاحظة: body.action هو اسم إجراء الموجّه (list_activity) — لا يُستخدم
    // كفلتر؛ فلتر بادئة فعل التدقيق يأتي في body.activity_action.
    if (body?.activity_action) rows = rows.filter((r) => String(r.action || "").startsWith(String(body.activity_action)));
    if (body?.agent_key) rows = rows.filter((r) => r.agent_key === body.agent_key);
    rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    const limit = Math.min(Math.max(1, Number(body?.limit) || 50), 100);
    const safe = rows.slice(0, limit).map((r) => ({
        id: r.id, action: r.action, agent_key: r.agent_key || null,
        session_id: r.session_id || null, details: r.details || {}, created_at: r.created_at,
    }));
    return { status: 200, json: { activity: safe, total: rows.length } };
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
    // انتهاء كسول: معلّق تجاوز expires_at يُوسَم expired (best-effort؛ قبل 167 يتجاهل).
    const nowMs = deps.nowMs();
    for (const r of rows) {
        if (r.status === "pending" && r.expires_at && Date.parse(r.expires_at) <= nowMs) {
            try {
                await updateWhere(deps.adminClient, "ai_approval_requests",
                    { status: "expired" }, [["id", r.id]]);
                r.status = "expired";
            } catch { /* قبل 167: حالة expired غير موجودة في CHECK — تبقى pending */ }
        }
    }
    return { status: 200, json: { approvals: rows.slice(0, 50) } };
}

/** يرفض أي قرار من هوية وكيل (بلا JWT بشري لا قرار أصلًا — دفاع إضافي). */
function assertHumanDecider(deps, body) {
    const caller = deps.caller || {};
    if (caller.agent_key || caller.agent_id) {
        throw new HubError(403, "الوكيل لا يعتمد أفعاله بنفسه — القرار بشري (JWT مستخدم) حصرًا.");
    }
    if (body?.decided_by && String(body.decided_by) !== caller.userId) {
        throw new HubError(400, "decided_by يُحدَّد من جلسة المقرِّر — لا يمكن القرار باسم آخر.");
    }
    return caller;
}

async function handleDecideApproval(deps, body) {
    const caller = requireCaller(deps);
    assertHumanDecider(deps, body);
    const approvalId = String(body?.approval_id || "");
    const decision = String(body?.decision || "");
    const decisionReason = String(body?.decision_reason || "").trim();
    if (!approvalId) throw badRequest("approval_id مطلوب.");
    if (!["approved", "rejected"].includes(decision)) throw badRequest("decision يجب أن يكون approved أو rejected.");
    if (decision === "rejected" && !decisionReason) throw badRequest("الرفض يتطلب decision_reason (سبب القرار).");
    const approval = await selectOne(deps.adminClient, "ai_approval_requests", "*", [["id", approvalId]]);
    // الوصول للقرار: مالك الطلب أو إداري أو المعتمِد المطلوب نفسه.
    if (!approval || (!canAccess(approval.owner_id, caller) && approval.required_approver !== caller.userId)) {
        throw notFound("طلب الموافقة غير موجود أو ممنوع الوصول.");
    }
    // المُعتمِد المطلوب: إن حُدّد required_approver فالقرار له (أو لإداري).
    if (approval.required_approver && approval.required_approver !== caller.userId && !caller.isAdmin) {
        throw new HubError(403, "هذا الطلب يتطلب معتمِدًا محددًا — لست المُعتمِد المطلوب.");
    }
    // انتهاء الصلاحية قبل القرار: يُوسَم expired ويُرفَض القرار.
    if (approval.status === "pending" && approval.expires_at && Date.parse(approval.expires_at) <= deps.nowMs()) {
        try {
            await updateWhere(deps.adminClient, "ai_approval_requests",
                { status: "expired" }, [["id", approvalId]]);
        } catch (e) { throw toApprovalSchemaError(e); }
        throw new HubError(410, "انتهت صلاحية طلب الموافقة قبل القرار — اطلب موافقة جديدة.");
    }
    if (approval.status !== "pending") throw badRequest(`طلب الموافقة محسوم بالفعل («${approval.status}»).`);
    let updated;
    try {
        updated = await updateWhere(deps.adminClient, "ai_approval_requests", {
            status: decision, decided_by: caller.userId, decided_at: nowIso(deps),
            decision_reason: decisionReason || null,
        }, [["id", approvalId]]);
    } catch (e) { throw toApprovalSchemaError(e); }
    let taskNote = null;
    if (approval.task_id) {
        try {
            const task = await loadTaskOr404(deps.adminClient, caller, approval.task_id);
            const norm = normalizeTaskStatus(task.status);
            if (norm === "waiting_for_approval") {
                if (decision === "approved") {
                    // استئناف لا إكمال: موافقة بوابة تنفيذ (payload مربوط) تعيد
                    // المهمة إلى pending لتنفَّذ بالموافقة نفسها؛ موافقة مراجعة
                    // ناتج (بلا payload) تُكمل المهمة كما في Phase 2.
                    if (approval.payload && approval.payload.task_id) {
                        const resumed = await updateWhere(deps.adminClient, "ai_tasks", {
                            status: "pending", next_attempt_at: nowIso(deps), updated_at: nowIso(deps),
                        }, [["id", task.id]]);
                        taskNote = "استؤنفت المهمة إلى pending — نفّذها من جديد مع approval_id نفسه (مربوط بالحمولة بالضبط).";
                        await audit(deps.adminClient, deps, {
                            owner_id: approval.owner_id, session_id: approval.session_id,
                            action: "approval.resumed",
                            details: { approval_id: approval.id, task_id: task.id, resumed_to: "pending" },
                        });
                    } else {
                        await transitionTask(deps.adminClient, deps, task, "completed", { finished_at: nowIso(deps) });
                        taskNote = "اكتملت المهمة باعتماد الإنسان.";
                    }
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
        details: { approval_id: approval.id, decision, decided_by: caller.userId, task_id: approval.task_id },
    });
    return { status: 200, json: { approval: updated[0], task_note: taskNote } };
}

/** إنشاء طلب موافقة صريح (بشري) — مربوط بحمولة إن قُدّمت، وله معتمِد وصلاحية. */
async function handleRequestApproval(deps, body) {
    const caller = requireCaller(deps);
    assertHumanDecider(deps, body);
    const actionKind = String(body?.action_kind || "other");
    if (!["prod_code", "db_change", "external_message", "financial", "destructive", "permission_change", "other"].includes(actionKind)) {
        throw badRequest(`action_kind غير معروف: «${actionKind}».`);
    }
    const proposedAction = String(body?.proposed_action || "").trim();
    if (!proposedAction) throw badRequest("proposed_action مطلوب.");
    const taskId = body?.task_id ? String(body.task_id) : null;
    if (taskId) await loadTaskOr404(deps.adminClient, caller, taskId);
    const risk = ["low", "medium", "high"].includes(body?.risk) ? body.risk : "medium";
    const payload = body?.payload && typeof body.payload === "object" ? body.payload : null;
    const payloadHash = payload ? await approvalPayloadHash(payload) : null;
    let approval;
    try {
        approval = await insertRow(deps.adminClient, "ai_approval_requests", {
            owner_id: caller.userId,
            session_id: body?.session_id ? String(body.session_id) : null,
            task_id: taskId,
            requesting_agent_id: body?.requesting_agent_id ? String(body.requesting_agent_id) : null,
            requesting_agent_key: body?.requesting_agent_key ? String(body.requesting_agent_key) : null,
            action_kind: actionKind,
            proposed_action: proposedAction.slice(0, 2000),
            payload: payload || {},
            payload_hash: payloadHash,
            explanation: typeof body?.explanation === "string" ? body.explanation.slice(0, 2000) : null,
            required_approver: body?.required_approver ? String(body.required_approver) : null,
            requested_by: caller.userId,
            risk,
            status: "pending",
            expires_at: new Date(deps.nowMs() + approvalTtlMs(body?.expires_in_hours)).toISOString(),
        });
    } catch (e) { throw toHubError167(e); }
    await audit(deps.adminClient, deps, {
        owner_id: caller.userId, session_id: body?.session_id || null,
        action: "approval.requested",
        details: { approval_id: approval.id, task_id: taskId, action_kind: actionKind },
    });
    return { status: 200, json: { approval } };
}

async function handleCancelApproval(deps, body) {
    const caller = requireCaller(deps);
    const approvalId = String(body?.approval_id || "");
    if (!approvalId) throw badRequest("approval_id مطلوب.");
    const approval = await selectOne(deps.adminClient, "ai_approval_requests", "*", [["id", approvalId]]);
    if (!approval || !canAccess(approval.owner_id, caller)) throw notFound("طلب الموافقة غير موجود أو ممنوع الوصول.");
    if (approval.status !== "pending") throw badRequest(`طلب الموافقة محسوم بالفعل («${approval.status}») — لا إلغاء.`);
    let updated;
    try {
        updated = await updateWhere(deps.adminClient, "ai_approval_requests", {
            status: "cancelled", decided_by: caller.userId, decided_at: nowIso(deps),
            decision_reason: String(body?.decision_reason || "ألغاه المالك.").slice(0, 500),
        }, [["id", approvalId]]);
    } catch (e) { throw toApprovalSchemaError(e); }
    await audit(deps.adminClient, deps, {
        owner_id: approval.owner_id, session_id: approval.session_id,
        action: "approval.cancelled",
        details: { approval_id: approval.id, task_id: approval.task_id },
    });
    return { status: 200, json: { approval: updated[0] } };
}

/** كنس انتهاء الموافقات المعلّقة (يُنادى يدويًا أو من المجدول لاحقًا). */
async function handleExpireApprovals(deps, body) {
    const caller = requireCaller(deps);
    let rows = await selectRows(deps.adminClient, "ai_approval_requests", "*");
    if (!caller.isAdmin) rows = rows.filter((r) => r.owner_id === caller.userId);
    const nowMs = deps.nowMs();
    const expired = [];
    for (const r of rows) {
        if (r.status !== "pending" || !r.expires_at || Date.parse(r.expires_at) > nowMs) continue;
        try {
            await updateWhere(deps.adminClient, "ai_approval_requests",
                { status: "expired" }, [["id", r.id]]);
            expired.push(r.id);
        } catch (e) {
            if (!isMissingSchemaError(e) && e?.code !== "23514") throw e;
            return { status: 400, json: { error: REQUIRES_MIGRATION_167 } };
        }
        await audit(deps.adminClient, deps, {
            owner_id: r.owner_id, session_id: r.session_id,
            action: "approval.expired",
            details: { approval_id: r.id, task_id: r.task_id },
        });
    }
    return { status: 200, json: { expired, count: expired.length } };
}

// ----------------------------------------------------------------------------
// Phase 3 — الذاكرة المشتركة (CRUD + بحث + منح + فحص وصول + انتهاء)
// ----------------------------------------------------------------------------

function normalizeMemoryRow(row) {
    if (!row) return row;
    return {
        ...row,
        memory_type: MEMORY_TYPES.includes(row.memory_type) ? row.memory_type : "knowledge",
        access_level: MEMORY_ACCESS_LEVELS.includes(row.access_level) ? row.access_level : "private",
    };
}

async function loadMemoryOr404(db, caller, memoryId) {
    const item = await selectOne(db, "ai_shared_memory", "*", [["id", memoryId]]);
    if (!item || !canAccess(item.owner_id, caller)) throw notFound("عنصر الذاكرة غير موجود أو ممنوع الوصول.");
    return normalizeMemoryRow(item);
}

function validateMemoryInput(body, isUpdate = false) {
    const errors = [];
    if (!isUpdate || body?.title !== undefined) {
        const title = String(body?.title || "").trim();
        if (!title) errors.push("title مطلوب.");
        if (title.length > 200) errors.push("العنوان يتجاوز 200 محرف.");
    }
    if (!isUpdate || body?.content !== undefined) {
        const content = String(body?.content || "");
        if (!content.trim()) errors.push("content مطلوب.");
        if (content.length > 20000) errors.push("النص يتجاوز 20000 محرف.");
    }
    if (body?.memory_type !== undefined && !MEMORY_TYPES.includes(body.memory_type)) {
        errors.push(`memory_type غير معروف: «${body.memory_type}» — المتاح: ${MEMORY_TYPES.join("، ")}.`);
    }
    if (body?.access_level !== undefined && !MEMORY_ACCESS_LEVELS.includes(body.access_level)) {
        errors.push(`access_level غير معروف: «${body.access_level}».`);
    }
    return errors;
}

async function handleMemoryCreate(deps, body) {
    const caller = requireCaller(deps);
    const errors = validateMemoryInput(body);
    if (errors.length) throw badRequest(errors[0]);
    const memoryType = body?.memory_type || "knowledge";
    const accessLevel = body?.access_level || "private";
    const category = body?.category || MEMORY_TYPE_CATEGORY[memoryType] || "kb";
    if (!["project", "conversation", "docs", "prefs", "decisions", "history", "kb"].includes(category)) {
        throw badRequest(`category غير معروفة: «${category}».`);
    }
    // ربط المهمة/الجلسة للمستويين task_shared/workspace_shared — يجب أن تكون للمالك.
    let taskId = body?.task_id ? String(body.task_id) : null;
    let sessionId = body?.session_id ? String(body.session_id) : null;
    if (taskId) await loadTaskOr404(deps.adminClient, caller, taskId);
    if (sessionId) await loadSessionOr404(deps.adminClient, caller, sessionId);
    if (accessLevel === "task_shared" && !taskId) throw badRequest("task_shared يتطلب task_id.");
    if (accessLevel === "workspace_shared" && !sessionId) throw badRequest("workspace_shared يتطلب session_id.");
    let item;
    try {
        item = await insertRow(deps.adminClient, "ai_shared_memory", {
            owner_id: caller.userId,
            title: String(body.title).trim(),
            category,
            content: String(body.content),
            source: typeof body?.source === "string" ? body.source.slice(0, 500) : "إدخال يدوي",
            memory_type: memoryType,
            task_id: taskId,
            session_id: sessionId,
            access_level: accessLevel,
            expires_at: body?.expires_at ? String(body.expires_at) : null,
            metadata: body?.metadata && typeof body.metadata === "object" ? body.metadata : {},
        });
    } catch (e) { throw toHubError167(e); }
    await audit(deps.adminClient, deps, {
        owner_id: caller.userId, action: "memory.created",
        details: { memory_id: item.id, memory_type: memoryType, access_level: accessLevel },
    });
    return { status: 200, json: { memory: normalizeMemoryRow(item) } };
}

async function handleMemoryList(deps, body) {
    const caller = requireCaller(deps);
    let rows = await selectRows(deps.adminClient, "ai_shared_memory", "*");
    if (!caller.isAdmin) rows = rows.filter((r) => r.owner_id === caller.userId);
    if (body?.owner_id && caller.isAdmin) rows = rows.filter((r) => r.owner_id === body.owner_id);
    if (body?.memory_type) rows = rows.filter((r) => (r.memory_type || "knowledge") === body.memory_type);
    if (body?.category) rows = rows.filter((r) => r.category === body.category);
    if (body?.access_level) rows = rows.filter((r) => (r.access_level || "private") === body.access_level);
    if (body?.task_id) rows = rows.filter((r) => r.task_id === body.task_id);
    if (body?.session_id) rows = rows.filter((r) => r.session_id === body.session_id);
    // المنتهية لا تُخفى صامتًا — تُوسَم في الرد ليراها المالك قبل الكنس.
    const nowMs = deps.nowMs();
    rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    const limit = Math.min(Math.max(1, Number(body?.limit) || 50), 100);
    return { status: 200, json: { memory: rows.slice(0, limit).map((r) => ({ ...normalizeMemoryRow(r), expired: !!(r.expires_at && Date.parse(r.expires_at) <= nowMs) })), total: rows.length } };
}

async function handleMemoryGet(deps, body) {
    const caller = requireCaller(deps);
    const id = String(body?.memory_id || "");
    if (!id) throw badRequest("memory_id مطلوب.");
    const item = await loadMemoryOr404(deps.adminClient, caller, id);
    const permissions = await selectRows(deps.adminClient, "ai_memory_permissions", "*", [["memory_id", id]]);
    return { status: 200, json: { memory: item, permissions } };
}

async function handleMemoryUpdate(deps, body) {
    const caller = requireCaller(deps);
    const id = String(body?.memory_id || "");
    if (!id) throw badRequest("memory_id مطلوب.");
    const item = await loadMemoryOr404(deps.adminClient, caller, id);
    const errors = validateMemoryInput(body, true);
    if (errors.length) throw badRequest(errors[0]);
    const patch = { updated_at: nowIso(deps) };
    if (body?.title !== undefined) patch.title = String(body.title).trim();
    if (body?.content !== undefined) patch.content = String(body.content);
    if (body?.category !== undefined) patch.category = String(body.category);
    if (body?.source !== undefined) patch.source = String(body.source).slice(0, 500);
    if (body?.memory_type !== undefined) patch.memory_type = body.memory_type;
    if (body?.access_level !== undefined) patch.access_level = body.access_level;
    if (body?.task_id !== undefined) patch.task_id = body.task_id ? String(body.task_id) : null;
    if (body?.session_id !== undefined) patch.session_id = body.session_id ? String(body.session_id) : null;
    if (body?.expires_at !== undefined) patch.expires_at = body.expires_at ? String(body.expires_at) : null;
    if (body?.metadata !== undefined && typeof body.metadata === "object") patch.metadata = body.metadata;
    if (patch.access_level === "task_shared" && !(patch.task_id ?? item.task_id)) {
        throw badRequest("task_shared يتطلب task_id.");
    }
    if (patch.access_level === "workspace_shared" && !(patch.session_id ?? item.session_id)) {
        throw badRequest("workspace_shared يتطلب session_id.");
    }
    let updated;
    try {
        updated = await updateWhere(deps.adminClient, "ai_shared_memory", patch, [["id", id]]);
    } catch (e) { throw toHubError167(e); }
    await audit(deps.adminClient, deps, {
        owner_id: item.owner_id, action: "memory.updated",
        details: { memory_id: id, fields: Object.keys(patch) },
    });
    return { status: 200, json: { memory: normalizeMemoryRow(updated[0]) } };
}

async function handleMemoryDelete(deps, body) {
    const caller = requireCaller(deps);
    const id = String(body?.memory_id || "");
    if (!id) throw badRequest("memory_id مطلوب.");
    const item = await loadMemoryOr404(deps.adminClient, caller, id);
    await deleteRows(deps.adminClient, "ai_shared_memory", [["id", id]]);
    await audit(deps.adminClient, deps, {
        owner_id: item.owner_id, action: "memory.deleted",
        details: { memory_id: id, title: item.title },
    });
    return { status: 200, json: { deleted: true, memory_id: id } };
}

/**
 * بحث نصي (كلمة مفتاحية) في عنوان/نص عناصر المالك — بلا embeddings:
 * pgvector غير مثبَّت حيًا (متاح 0.8.0 بلا تثبيت) وpg_trgm غير مثبَّت،
 * ولا نموذج تضمين/مفتاح مهيأ — البحث نصي صريح وموثَّق كقرار (انظر وثائق Phase 3).
 */
async function handleMemorySearch(deps, body) {
    const caller = requireCaller(deps);
    const q = String(body?.q || "").trim().toLowerCase();
    if (!q) throw badRequest("q (كلمة البحث) مطلوبة.");
    if (q.length > 200) throw badRequest("كلمة البحث تتجاوز 200 محرف.");
    let rows = await selectRows(deps.adminClient, "ai_shared_memory", "*");
    if (!caller.isAdmin) rows = rows.filter((r) => r.owner_id === caller.userId);
    const hits = rows.filter((r) =>
        String(r.title || "").toLowerCase().includes(q)
        || String(r.content || "").toLowerCase().includes(q));
    hits.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    return { status: 200, json: { memory: hits.slice(0, 50).map(normalizeMemoryRow), total: hits.length, search: "keyword", embeddings: false, note: "بحث نصي فقط — بلا تضمينات (pgvector غير مثبَّت حيًا)." } };
}

/**
 * منح وصول لوكيل — إنسان (مالك العنصر أو إداري) فقط.
 * الوكيل لا يمنح نفسه: لا إجراء منح عبر A2A، ولا منح من نص ذاكرة/مهمة،
 * ولا منح من هوية وكيل — أي محاولة من هوية وكيل تُرفَض 403 وتُدوَّن.
 */
async function handleMemoryGrant(deps, body) {
    const caller = requireCaller(deps);
    if (deps.caller?.agent_key || deps.caller?.agent_id) {
        throw new HubError(403, "الوكيل لا يمنح نفسه وصولًا — المنح إنسان (مالك أو إداري) فقط.");
    }
    const memoryId = String(body?.memory_id || "");
    const agentKey = body?.agent_key ? String(body.agent_key) : null;
    const agentId = body?.agent_id ? String(body.agent_id) : null;
    if (!memoryId) throw badRequest("memory_id مطلوب.");
    if (!agentKey && !agentId) throw badRequest("agent_id أو agent_key مطلوب للمنح.");
    const item = await loadMemoryOr404(deps.adminClient, caller, memoryId);
    // حلّ الوكيل: يجب أن يكون وكيلًا معروفًا (صف ai_agents أو مفتاح Hub).
    await resolveAgent(deps.adminClient, { agent_id: agentId, agent_key: agentKey });
    const grant = {
        memory_id: memoryId,
        agent_id: agentId,
        agent_key: agentKey,
        can_read: body?.can_read !== false,
        can_write: body?.can_write === true,
        can_delete: body?.can_delete === true,
        can_share: body?.can_share === true,
        expires_at: body?.expires_at ? String(body.expires_at) : null,
        granted_by: caller.userId,
    };
    let saved;
    try {
        // upsert يدوي (بلا onConflict في عميل supabase-js المُحقون): حدّث إن وُجد.
        const existing = await selectRows(deps.adminClient, "ai_memory_permissions", "*", [["memory_id", memoryId]]);
        const clash = existing.find((g) =>
            (agentId && g.agent_id === agentId) || (agentKey && g.agent_key === agentKey));
        if (clash) {
            saved = await updateWhere(deps.adminClient, "ai_memory_permissions", {
                can_read: grant.can_read, can_write: grant.can_write,
                can_delete: grant.can_delete, can_share: grant.can_share,
                expires_at: grant.expires_at, granted_by: caller.userId,
            }, [["id", clash.id]]);
            saved = saved[0];
        } else {
            saved = await insertRow(deps.adminClient, "ai_memory_permissions", grant);
        }
    } catch (e) { throw toHubError167(e); }
    await audit(deps.adminClient, deps, {
        owner_id: item.owner_id, action: "memory.granted",
        details: { memory_id: memoryId, agent_id: agentId, agent_key: agentKey, granted_by: caller.userId },
    });
    return { status: 200, json: { permission: saved } };
}

async function handleMemoryRevoke(deps, body) {
    const caller = requireCaller(deps);
    const memoryId = String(body?.memory_id || "");
    const agentKey = body?.agent_key ? String(body.agent_key) : null;
    const agentId = body?.agent_id ? String(body.agent_id) : null;
    if (!memoryId) throw badRequest("memory_id مطلوب.");
    if (!agentKey && !agentId) throw badRequest("agent_id أو agent_key مطلوب للإلغاء.");
    const item = await loadMemoryOr404(deps.adminClient, caller, memoryId);
    const rows = await selectRows(deps.adminClient, "ai_memory_permissions", "*", [["memory_id", memoryId]]);
    const target = rows.find((g) =>
        (agentId && g.agent_id === agentId) || (agentKey && g.agent_key === agentKey));
    if (!target) throw notFound("لا يوجد منح لهذا الوكيل على هذا العنصر.");
    await deleteRows(deps.adminClient, "ai_memory_permissions", [["id", target.id]]);
    await audit(deps.adminClient, deps, {
        owner_id: item.owner_id, action: "memory.revoked",
        details: { memory_id: memoryId, agent_id: agentId, agent_key: agentKey, revoked_by: caller.userId },
    });
    return { status: 200, json: { revoked: true, memory_id: memoryId } };
}

async function handleMemoryListPermissions(deps, body) {
    const caller = requireCaller(deps);
    const memoryId = String(body?.memory_id || "");
    if (!memoryId) throw badRequest("memory_id مطلوب.");
    await loadMemoryOr404(deps.adminClient, caller, memoryId);
    const rows = await selectRows(deps.adminClient, "ai_memory_permissions", "*", [["memory_id", memoryId]]);
    return { status: 200, json: { permissions: rows } };
}

/** فحص وصول صريح لوكيل إلى عنصر — الحقيقة من الخادم (للواجهة والاختبار). */
async function handleMemoryCheckAccess(deps, body) {
    const caller = requireCaller(deps);
    const memoryId = String(body?.memory_id || "");
    const agentKey = body?.agent_key ? String(body.agent_key) : null;
    const agentId = body?.agent_id ? String(body.agent_id) : null;
    if (!memoryId) throw badRequest("memory_id مطلوب.");
    if (!agentKey && !agentId) throw badRequest("agent_id أو agent_key مطلوب للفحص.");
    const item = await loadMemoryOr404(deps.adminClient, caller, memoryId);
    const agent = await resolveAgent(deps.adminClient, { agent_id: agentId, agent_key: agentKey });
    const perms = await selectRows(deps.adminClient, "ai_memory_permissions", "*", [["memory_id", memoryId]]);
    const assignments = item.task_id
        ? await selectRows(deps.adminClient, "ai_task_assignments", "*", [["task_id", item.task_id]]) : [];
    const participants = item.session_id
        ? await selectRows(deps.adminClient, "ai_session_participants", "*", [["session_id", item.session_id]]) : [];
    const read = resolveMemoryAccess(item, perms, agent, {
        nowMs: deps.nowMs(), ownerScope: true,
        taskId: item.task_id, taskAssignments: assignments,
        sessionId: item.session_id, sessionParticipants: participants,
    });
    const write = resolveMemoryWriteAccess(item, perms, agent, "write", { nowMs: deps.nowMs() });
    const del = resolveMemoryWriteAccess(item, perms, agent, "delete", { nowMs: deps.nowMs() });
    return { status: 200, json: { memory_id: memoryId, agent_key: agent.agent_key, access_level: item.access_level, can_read: read.allowed, read_via: read.via, read_reason: read.reason, can_write: write.allowed, can_delete: del.allowed } };
}

/** كنس المنتهية: عناصر تجاوزت expires_at + منح منتهية — بحذف صريح وتدقيق. */
async function handleMemoryExpire(deps, body) {
    const caller = requireCaller(deps);
    let rows = await selectRows(deps.adminClient, "ai_shared_memory", "*");
    if (!caller.isAdmin) rows = rows.filter((r) => r.owner_id === caller.userId);
    const nowMs = deps.nowMs();
    const expiredItems = [];
    for (const r of rows) {
        if (r.expires_at && Date.parse(r.expires_at) <= nowMs) {
            await deleteRows(deps.adminClient, "ai_shared_memory", [["id", r.id]]);
            expiredItems.push(r.id);
            await audit(deps.adminClient, deps, {
                owner_id: r.owner_id, action: "memory.expired",
                details: { memory_id: r.id, title: r.title },
            });
        }
    }
    // منح منتهية (لعناصر باقية): تُحذَف وحدها.
    let perms = await selectRows(deps.adminClient, "ai_memory_permissions", "*");
    let expiredGrants = 0;
    for (const g of perms) {
        if (!g.expires_at || Date.parse(g.expires_at) > nowMs) continue;
        const parent = await selectOne(deps.adminClient, "ai_shared_memory", "*", [["id", g.memory_id]]);
        if (!parent || !canAccess(parent.owner_id, caller)) continue;
        await deleteRows(deps.adminClient, "ai_memory_permissions", [["id", g.id]]);
        expiredGrants += 1;
    }
    return { status: 200, json: { expired_items: expiredItems, expired_grants: expiredGrants } };
}

// ----------------------------------------------------------------------------
// Phase 3 — سجل الأدوات + محرك السياسة (قراءة/فحص)
// ----------------------------------------------------------------------------

async function loadToolRegistry(db) {
    try {
        const rows = await selectRows(db, "ai_hub_tools", "*");
        if (rows.length) return { tools: rows, persisted: true };
    } catch (e) {
        if (!isMissingSchemaError(e)) throw e;
    }
    // قبل تطبيق 167: البذرة الثابتة نفسها (بلا استمرارية) — موثَّقة في الرد.
    return { tools: TOOL_REGISTRY_SEED, persisted: false };
}

async function handleListTools(deps, body) {
    requireCaller(deps);
    const { tools, persisted } = await loadToolRegistry(deps.adminClient);
    const visible = tools.filter((t) => body?.include_disabled === true || t.enabled !== false);
    return { status: 200, json: { tools: visible, persisted, note: persisted ? null : "سجل الأدوات غير مطبَّق حيًا بعد (الهجرة 167) — تُعرَض البذرة الثابتة." } };
}

/**
 * فحص سياسة أداة قبل التنفيذ — أي أداة خارج السجل تُرفَض وتُدوَّن.
 * isModelInvoked=true يعني الطلب جاء من نموذج (نص مولَّد) لا من إنسان.
 */
async function handleCheckTool(deps, body) {
    const caller = requireCaller(deps);
    const toolName = String(body?.tool_name || body?.tool || "");
    if (!toolName) throw badRequest("tool_name مطلوب.");
    const { tools } = await loadToolRegistry(deps.adminClient);
    const tool = tools.find((t) => t.name === toolName) || null;
    let agentNotAuthorized = false;
    if (body?.task_id && body?.agent_key) {
        try {
            const task = await loadTaskOr404(deps.adminClient, caller, String(body.task_id));
            const assignments = await selectRows(deps.adminClient, "ai_task_assignments", "*", [["task_id", task.id]]);
            agentNotAuthorized = !assignments.some((a) => a.agent_key === body.agent_key || (body.agent_id && a.agent_id === body.agent_id));
        } catch { agentNotAuthorized = true; }
    }
    const verdict = evaluateToolPolicy(tool, {
        isModelInvoked: body?.is_model_invoked === true,
        agentNotAuthorized,
        approval: body?.approval || null,
    });
    if (!verdict.allowed) {
        await audit(deps.adminClient, deps, {
            owner_id: caller.userId, action: "tool.rejected",
            details: { tool_name: toolName, reason: verdict.reason, is_model_invoked: body?.is_model_invoked === true },
        });
    }
    return { status: 200, json: { tool_name: toolName, allowed: verdict.allowed, reason: verdict.reason, requires_approval: verdict.requiresApproval, tool: tool ? { name: tool.name, risk_level: tool.risk_level, approval_required: tool.approval_required, enabled: tool.enabled, model_invocable: tool.model_invocable } : null } };
}

// ----------------------------------------------------------------------------
// Phase 3 — الاستخدام والميزانية (إعادة استخدام ai_usage_events)
// ----------------------------------------------------------------------------

async function handleGetUsage(deps, body) {
    const caller = requireCaller(deps);
    const scope = body?.scope || "owner";
    const windowDays = Math.min(Math.max(1, Number(body?.days) || 30), 365);
    const sinceMs = deps.nowMs() - windowDays * 24 * 60 * 60 * 1000;
    const sinceIso = new Date(sinceMs).toISOString();
    let events = await selectRows(deps.adminClient, "ai_usage_events", "*");
    if (!caller.isAdmin) events = events.filter((e) => !e.user_id || e.user_id === caller.userId);
    if (body?.provider) events = events.filter((e) => e.provider === body.provider);
    if (body?.model_id) events = events.filter((e) => e.model_id === body.model_id);
    if (body?.task_id) {
        const execs = await selectRows(deps.adminClient, "ai_task_executions", "*", [["task_id", String(body.task_id)]]);
        const ids = new Set(execs.map((x) => x.id));
        events = events.filter((e) => e.session_id === body.task_id || ids.has(e.request_id));
    }
    const windowed = events.filter((e) => !e.created_at || e.created_at >= sinceIso);
    const sumRows = (rows) => ({
        requests: rows.length,
        input_tokens: rows.reduce((a, r) => a + (Number(r.input_tokens) || 0), 0),
        output_tokens: rows.reduce((a, r) => a + (Number(r.output_tokens) || 0), 0),
        total_tokens: rows.reduce((a, r) => a + (Number(r.total_tokens) || 0), 0),
        // التكلفة فقط من الأسعار الموثَّقة في external_integration_models؛
        // بلا سعر يُرجَع cost=null مع cost_available=false — لا تُختلَق تكلفة.
        cost: rows.some((r) => r.cost == null) ? null : rows.reduce((a, r) => a + (Number(r.cost) || 0), 0),
        cost_available: rows.every((r) => r.cost != null),
        avg_latency_ms: rows.length
            ? Math.round(rows.reduce((a, r) => a + (Number(r.latency_ms) || 0), 0) / rows.length) : null,
        errors: rows.filter((r) => r.status === "error").length,
    });
    const byProvider = {};
    const byModel = {};
    for (const e of windowed) {
        (byProvider[e.provider || "unknown"] ||= []).push(e);
        (byModel[e.model_id || "unknown"] ||= []).push(e);
    }
    const totals = sumRows(windowed);
    return {
        status: 200,
        json: {
            scope, window_days: windowDays, totals,
            by_provider: Object.fromEntries(Object.entries(byProvider).map(([k, v]) => [k, sumRows(v)])),
            by_model: Object.fromEntries(Object.entries(byModel).map(([k, v]) => [k, sumRows(v)])),
            cost_note: totals.cost_available
                ? "التكلفة من أسعار external_integration_models الموثَّقة."
                : "التكلفة غير متاحة لبعض النداءات (بلا سعر موثَّق للموديل) — لم تُقدَّر.",
            source: "ai_usage_events",
        },
    };
}

async function handleSetBudget(deps, body) {
    const caller = requireCaller(deps);
    const scopeType = String(body?.scope_type || "");
    if (!BUDGET_SCOPES.includes(scopeType)) throw badRequest(`scope_type غير معروف — المتاح: ${BUDGET_SCOPES.join("، ")}.`);
    const period = String(body?.period || "monthly");
    if (!BUDGET_PERIODS.includes(period)) throw badRequest(`period غير معروف — المتاح: ${BUDGET_PERIODS.join("، ")}.`);
    const scopeId = body?.scope_id ? String(body.scope_id) : null;
    if (scopeType !== "owner" && !scopeId) throw badRequest("scope_id مطلوب لغير نطاق المالك.");
    const numOrNull = (v) => (v === undefined || v === null || v === "" ? null : Math.max(0, Number(v) || 0));
    const row = {
        owner_id: caller.userId,
        scope_type: scopeType,
        scope_id: scopeId,
        period,
        max_tokens: numOrNull(body?.max_tokens),
        max_cost: numOrNull(body?.max_cost),
        max_requests: numOrNull(body?.max_requests),
        max_delegations: numOrNull(body?.max_delegations),
        max_concurrent_tasks: numOrNull(body?.max_concurrent_tasks),
        updated_at: nowIso(deps),
    };
    if (Object.values([row.max_tokens, row.max_cost, row.max_requests, row.max_delegations, row.max_concurrent_tasks]).every((v) => v == null)) {
        throw badRequest("حد واحد على الأقل مطلوب (max_tokens/max_cost/max_requests/max_delegations/max_concurrent_tasks).");
    }
    let saved;
    try {
        const existing = await selectRows(deps.adminClient, "ai_hub_budgets", "*", [["owner_id", caller.userId]]);
        const clash = existing.find((b) => b.scope_type === scopeType && (b.scope_id || null) === scopeId && b.period === period);
        if (clash) {
            saved = await updateWhere(deps.adminClient, "ai_hub_budgets", row, [["id", clash.id]]);
            saved = saved[0];
        } else {
            saved = await insertRow(deps.adminClient, "ai_hub_budgets", row);
        }
    } catch (e) { throw toHubError167(e); }
    await audit(deps.adminClient, deps, {
        owner_id: caller.userId, action: "budget.set",
        details: { scope_type: scopeType, scope_id: scopeId, period },
    });
    return { status: 200, json: { budget: saved } };
}

async function handleListBudgets(deps, body) {
    const caller = requireCaller(deps);
    let rows = [];
    try {
        rows = await selectRows(deps.adminClient, "ai_hub_budgets", "*");
    } catch (e) {
        if (isMissingSchemaError(e)) return { status: 200, json: { budgets: [], persisted: false, note: REQUIRES_MIGRATION_167 } };
        throw e;
    }
    if (!caller.isAdmin) rows = rows.filter((r) => r.owner_id === caller.userId);
    if (body?.scope_type) rows = rows.filter((r) => r.scope_type === body.scope_type);
    return { status: 200, json: { budgets: rows, persisted: true } };
}

/**
 * list_integrations: التكاملات المكوَّنة على الخادم — قراءة فقط.
 * يُعاد provider وdisplay_name وis_active وآخر اختبار/استخدام فقط؛
 * عمود الاعتماد المشفّر لا يُقرأ إطلاقًا (ولا من الأعمدة المطلوبة) ولا
 * تُعاد أي أسرار أو مفاتيح. غير الإداري يرى تكاملاته فقط (owner_id)؛
 * والإداري يرى الكل. اختياريًا provider= لتصفية مزوّد واحد.
 */
async function handleListIntegrations(deps, body) {
    const caller = requireCaller(deps);
    const rows = await selectRows(
        deps.adminClient,
        "external_integrations",
        "id, owner_id, provider, display_name, protocol, is_active, priority, last_tested_at, last_test_status, last_test_message, last_used_at",
    );
    let visible = caller.isAdmin ? rows : rows.filter((r) => r.owner_id === caller.userId);
    if (typeof body?.provider === "string" && body.provider) {
        visible = visible.filter((r) => r.provider === body.provider);
    }
    return {
        status: 200,
        json: {
            integrations: visible.map((r) => ({
                id: r.id,
                provider: r.provider,
                display_name: r.display_name || r.provider,
                protocol: r.protocol || null,
                is_active: r.is_active === true,
                priority: typeof r.priority === "number" ? r.priority : null,
                last_tested_at: r.last_tested_at || null,
                last_test_status: r.last_test_status || null,
                last_test_message: typeof r.last_test_message === "string" ? r.last_test_message : null,
                last_used_at: r.last_used_at || null,
            })),
        },
    };
}

async function handleDeleteBudget(deps, body) {
    const caller = requireCaller(deps);
    const id = String(body?.budget_id || "");
    if (!id) throw badRequest("budget_id مطلوب.");
    const row = await selectOne(deps.adminClient, "ai_hub_budgets", "*", [["id", id]]);
    if (!row || !canAccess(row.owner_id, caller)) throw notFound("حد الميزانية غير موجود أو ممنوع الوصول.");
    await deleteRows(deps.adminClient, "ai_hub_budgets", [["id", id]]);
    await audit(deps.adminClient, deps, {
        owner_id: row.owner_id, action: "budget.deleted",
        details: { budget_id: id, scope_type: row.scope_type },
    });
    return { status: 200, json: { deleted: true, budget_id: id } };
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
            details: { task_id: task.id, attempts, outcome: attempts >= maxAttempts ? "dead_letter" : "requeued" },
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
            await audit(db, deps, {
                owner_id: task.owner_id, session_id: task.session_id,
                action: "dispatcher.skipped",
                details: { task_id: task.id, reason: "no_agent_or_integration" },
            });
            skipped.push({ task_id: task.id, reason: String(e?.message || "") });
            continue;
        }
        // الموزّع لا يتجاوز بوابة الموافقة أبدًا: فعل محمي بلا موافقة
        // معتمَدة مطابقة يُترَك pending ويُدوَّن — لا تنفيذ من المجدول.
        const dispatchKind = String(task.action_kind || "other");
        if (APPROVAL_REQUIRED_KINDS.includes(dispatchKind)) {
            const dispatchPayload = buildActionPayload({
                taskId: task.id, agentKey: target.agent.agent_key, provider: target.provider,
                prompt: `${task.title}\n${task.description || ""}`.slice(0, 8000),
                model: null, actionKind: dispatchKind,
            });
            const approved = await findApprovedApprovalForPayload(db, deps, dispatchPayload);
            if (!approved) {
                await updateWhere(db, "ai_tasks", {
                    status: "pending", claimed_at: null, claimed_by: null,
                    error_code: "approval_required",
                    error_message: "فعل محمي بلا موافقة بشرية معتمَدة — بانتظار الاعتماد.",
                    updated_at: nowIso(deps),
                }, [["id", task.id]]);
                await audit(db, deps, {
                    owner_id: task.owner_id, session_id: task.session_id,
                    action: "approval.missing_skipped",
                    details: { task_id: task.id, action_kind: dispatchKind },
                });
                skipped.push({ task_id: task.id, reason: "فعل محمي بلا موافقة معتمَدة." });
                continue;
            }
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
        await audit(db, deps, {
            owner_id: task.owner_id, session_id: task.session_id,
            action: "dispatcher.claimed",
            details: { task_id: task.id, execution_id: step.execution?.id || null, status: finalTask.status, ok: step.ok },
        });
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
// Hermes الداخلي — حالة الوكيل لبطاقة الواجهة
// ----------------------------------------------------------------------------

/**
 * hermes_status: صف وكيل Hermes + فحص /health العام + has_key منطقي فقط.
 * لا يُعاد المفتاح أبدًا (ولا مقنَّعًا) — has_key منطقي فقط. فشل فحص الصحة
 * بيانات في الرد (health.ok=false) لا خطأ 500 — الوكيل المتوقف حالة
 * تُعرَض، لا عطل خادم.
 */
async function handleHermesStatus(deps, body) {
    const caller = requireCaller(deps);
    const db = deps.adminClient;
    const row = await selectOne(db, "ai_agents", "*", [["slug", "hermes-agent"]]);
    if (!row) {
        return { status: 200, json: { available: false, agent: null, health: { ok: false, error: "وكيل Hermes غير مسجّل في ai_agents." }, note: "سجّل وكيل Hermes من صفحة الوكلاء أولاً." } };
    }
    const fetchFn = typeof deps.fetchImpl === "function" ? deps.fetchImpl : undefined;
    const health = await checkHermesHealth({ agentRow: row, fetchImpl: fetchFn });
    return {
        status: 200,
        json: {
            available: true,
            agent: {
                id: row.id, slug: row.slug, name: row.name || "Hermes Agent",
                status: row.status || null, enabled: row.enabled !== false,
                endpoint: row.endpoint || null, has_key: !!row.api_key_encrypted,
                version: row.version || null,
            },
            health,
            note: health.ok
                ? "الوكيل يعمل والمفتاح محفوظ على الخادم — التنفيذ من الـ Hub بعد تطبيق الهجرة 166."
                : "صف Hermes موجود، لكن فحص /health فشل — تحقق من تشغيل الوكيل.",
        },
    };
}

// ----------------------------------------------------------------------------
// ميمو — المساعد الداخلي: تفعيل حساب المالك لبطاقة الواجهة
// ----------------------------------------------------------------------------

/**
 * mimo_status: هل المتصل مفعّل لخدمة ميمو؟ قراءة فقط في
 * muse_account_activations (owner_id + active) — نفس فحص muse-bubble.js.
 * بلا كتابة وبلا أسرار؛ غياب الصف أو active=false تعني غير متاح.
 */
async function handleMimoStatus(deps, body) {
    const caller = requireCaller(deps);
    const db = deps.adminClient;
    const row = await selectOne(db, "muse_account_activations", "*", [["owner_id", caller.userId]]);
    const available = !!row && row.active === true;
    return { status: 200, json: { available, activated: available } };
}

// ----------------------------------------------------------------------------
// إعادة تسمية وكيل (rename_agent) — الاسم فقط، والـ slug والمعرّف لا يُمسَّان.
// ----------------------------------------------------------------------------

/**
 * rename_agent: يغيّر عمود name في ai_agents (موجود منذ الهجرة 134:
 * name text NOT NULL) — بلا أي هجرة جديدة. للمالك/الإداري فقط
 * (ai_agents بلا owner_id؛ والـ Hub صفحة مالك أصلًا)؛ والمنسّق المحلي
 * (orchestrator) ليس صفًا فلا يُعاد تسميته من هنا. يُسجَّل التدقيق
 * agent.renamed بالاسمين القديم والجديد. يتطلب إعادة نشر
 * hub-agent-runtime بعد الدمج — حتى ذلك الحين يرد الخادم الحي
 * «action غير معروف» فتُظهر الواجهة خطأً صادقًا بلا نجاح وهمي.
 */
async function handleRenameAgent(deps, body) {
    const caller = requireCaller(deps);
    if (!caller.isAdmin) throw new HubError(403, "إعادة تسمية الوكلاء للمالك فقط.");
    const agentKey = typeof body?.agent_key === "string" ? body.agent_key.trim() : "";
    const agentId = typeof body?.agent_id === "string" ? body.agent_id.trim() : "";
    if (!agentKey && !agentId) throw badRequest("agent_key أو agent_id مطلوب.");
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) throw badRequest("name مطلوب — اكتب اسمًا غير فارغ.");
    if (name.length > 100) throw badRequest("name طويل جدًا — 100 حرف كحد أقصى.");
    if (/[\u0000-\u001F\u007F]/.test(name)) throw badRequest("name يحوي محارف غير مسموحة.");
    const filters = agentId ? [["id", agentId]] : [["slug", agentKey]];
    const row = await selectOne(deps.adminClient, "ai_agents", "id, slug, name", filters);
    if (!row) throw notFound("الوكيل غير موجود.");
    if (row.name === name) {
        return { status: 200, json: { agent: { id: row.id, slug: row.slug, name: row.name }, unchanged: true } };
    }
    const updated = await updateWhere(deps.adminClient, "ai_agents", { name, updated_at: nowIso(deps) }, [["id", row.id]]);
    const agent = updated && updated[0] ? updated[0] : { ...row, name };
    await audit(deps.adminClient, deps, {
        owner_id: caller.userId, agent_id: row.id, agent_key: row.slug,
        action: "agent.renamed",
        details: { agent_id: row.id, slug: row.slug, old_name: row.name, new_name: name },
    });
    // يُعاد id/slug/name فقط — لا يُكشَف أي عمود آخر من الصف (ولا سيما المفاتيح).
    return { status: 200, json: { agent: { id: agent.id, slug: agent.slug, name: agent.name } } };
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
            case "request_approval": return await handleRequestApproval(deps, body);
            case "cancel_approval": return await handleCancelApproval(deps, body);
            case "expire_approvals": return await handleExpireApprovals(deps, body);
            case "memory_create": return await handleMemoryCreate(deps, body);
            case "memory_list": return await handleMemoryList(deps, body);
            case "memory_get": return await handleMemoryGet(deps, body);
            case "memory_update": return await handleMemoryUpdate(deps, body);
            case "memory_delete": return await handleMemoryDelete(deps, body);
            case "memory_search": return await handleMemorySearch(deps, body);
            case "memory_grant": return await handleMemoryGrant(deps, body);
            case "memory_revoke": return await handleMemoryRevoke(deps, body);
            case "memory_list_permissions": return await handleMemoryListPermissions(deps, body);
            case "memory_check_access": return await handleMemoryCheckAccess(deps, body);
            case "memory_expire": return await handleMemoryExpire(deps, body);
            case "list_tools": return await handleListTools(deps, body);
            case "check_tool": return await handleCheckTool(deps, body);
            case "get_usage": return await handleGetUsage(deps, body);
            case "set_budget": return await handleSetBudget(deps, body);
            case "list_budgets": return await handleListBudgets(deps, body);
            case "delete_budget": return await handleDeleteBudget(deps, body);
            case "list_integrations": return await handleListIntegrations(deps, body);
            case "dispatch_claim": return await handleDispatchClaim(deps, body);
            case "create_session": return await handleCreateSession(deps, body);
            case "list_activity": return await handleListActivity(deps, body);
            case "hermes_status": return await handleHermesStatus(deps, body);
            case "mimo_status": return await handleMimoStatus(deps, body);
            case "rename_agent": return await handleRenameAgent(deps, body);
            default: throw badRequest("action غير معروف.");
        }
    } catch (e) {
        const err = toHubError(e);
        return { status: err.status || 500, json: { error: err.message, ...(err.execution_id ? { execution_id: err.execution_id } : {}) } };
    }
}
