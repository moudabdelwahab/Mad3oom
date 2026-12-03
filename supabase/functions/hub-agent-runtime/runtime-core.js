// ============================================================================
// hub-agent-runtime — runtime-core.js (منطق خالص، بلا أي اعتماد على Deno أو
// Supabase أو الشبكة — يُختبَر مباشرة في Node عبر node --test).
// ----------------------------------------------------------------------------
//   يحوي: آلة حالات المهام + تحقق مغلف A2A + مخططات الاستراتيجيات الخمس +
//   تصنيف إعادة المحاولة + التراجع (backoff) + فلتر أذونات الذاكرة +
//   حدود التشغيل. أي قرار هنا خالص وقابل للاختبار بلا قاعدة بيانات.
//
//   قواعد ملزمة (من التفويض):
//   • لا تنفيذ لـ JS/SQL مولَّد من نموذج أبدًا — لا eval ولا Function ولا
//     SQL مُركَّب من نصوص؛ كل الاستعلامات عبر عميل Supabase بمعاملات.
//   • أدوات التنفيذ عبر قائمة سماح صريحة فقط — والقائمة فارغة افتراضيًا
//     (لا أدوات موجودة بعد)؛ أي طلب tools يُرفَض 400.
//   • لا ادعاء exactly-once: التنفيذ at-most-once + إعادة تشغيل آمنة عبر
//     مفاتيح عدم التكرار؛ تكرار التسليم ممكن عند انقطاع بين نجاح المزوّد
//     والحفظ، ويُكشَف عبر مفتاح عدم التكرار.
//   • 'unknown' ليس قابلًا لإعادة المحاولة تلقائيًا (محافظة ضد عواصف
//     إعادة المحاولة) — رغم أن جدول الوثائق القديم قال غير ذلك؛ الكود في
//     providers.ts هو المرجع (retryable = rate_limit/timeout/
//     provider_down/network فقط).
// ============================================================================

// ----------------------------------------------------------------------------
// 1) حالات المهام — آلة الحالات
// ----------------------------------------------------------------------------

/** الحالات القانونية (بعد الهجرة 166 التي توسّع CHECK في ai_tasks). */
export const TASK_STATUSES = [
    "pending", "queued", "running",
    "waiting_for_agent", "waiting_for_approval",
    "completed", "failed", "cancelled", "dead_letter",
];

/** حالات 164 القديمة → القانونية (تُطبَّع عند القراءة، لا تُكتب أبدًا). */
export const LEGACY_STATUS_MAP = {
    assigned: "queued",
    waiting: "waiting_for_agent",
    review: "waiting_for_approval",
    approval: "waiting_for_approval",
};

export function normalizeTaskStatus(status) {
    if (TASK_STATUSES.includes(status)) return status;
    return LEGACY_STATUS_MAP[status] || null;
}

export const TERMINAL_TASK_STATUSES = ["completed", "failed", "cancelled", "dead_letter"];

/**
 * الانتقالات القانونية الصريحة. أي انتقال خارج هذه الخريطة يُرفَض 400 مع
 * حدث تدقيق — بلا إكراه صامت. ملاحظتان مقصودتان:
 *  - failed/dead_letter → pending ليست هنا: العودة الوحيدة عبر إجراء
 *    retry_task الصريح (يصفّر الأخطاء ويولّد مفتاح عدم تكرار جديد).
 *  - failed → dead_letter انتقال تلقائي فقط (عند استنفاد المحاولات)،
 *    لا يُقبل من الواجهة عبر update_task_status.
 */
export const LEGAL_TRANSITIONS = {
    pending: ["queued", "cancelled"],
    queued: ["running", "cancelled"],
    running: ["waiting_for_agent", "waiting_for_approval", "completed", "failed", "cancelled"],
    waiting_for_agent: ["running", "failed", "cancelled"],
    waiting_for_approval: ["running", "completed", "failed", "cancelled"],
    completed: [],
    failed: ["dead_letter"],
    cancelled: [],
    dead_letter: [],
};

export function isLegalTransition(from, to) {
    const normFrom = normalizeTaskStatus(from);
    if (!normFrom || !TASK_STATUSES.includes(to)) return false;
    return (LEGAL_TRANSITIONS[normFrom] || []).includes(to);
}

export function assertLegalTransition(from, to) {
    if (isLegalTransition(from, to)) return true;
    const err = new Error(
        `الانتقال من «${from}» إلى «${to}» غير قانوني — استخدم الإجراء المناسب (retry_task لإعادة المحاولة، cancel_task للإلغاء).`,
    );
    err.code = "illegal_transition";
    err.status = 400;
    throw err;
}

export function isTerminalTaskStatus(status) {
    return TERMINAL_TASK_STATUSES.includes(normalizeTaskStatus(status));
}

// ----------------------------------------------------------------------------
// 2) رسائل وكيل-إلى-وكيل (A2A) — المغلف والتحقق
// ----------------------------------------------------------------------------

export const A2A_MESSAGE_TYPES = [
    "task.request", "task.accepted", "task.started", "task.completed", "task.failed",
    "agent.message", "agent.result", "agent.delegation",
];

/** حد حجم الحمولة (JSON نصًا) — رسائل أكبر تُرفَض قبل أي كتابة. */
export const MAX_MESSAGE_BYTES = 32768;
/** حد نص المحتوى المخزَّن في ai_messages.content. */
export const MAX_CONTENT_CHARS = 4000;
/** أقصى عمق تفويض متسلسل — بعده تُرفَض agent.delegation. */
export const MAX_DELEGATION_DEPTH = 3;
/** أقصى عدد وكلاء في مهمة واحدة. */
export const MAX_AGENTS_PER_TASK = 5;

export const A2A_MESSAGE_STATUSES = ["sent", "delivered", "failed"];

/**
 * تحقق خالص من مغلف A2A. يعيد قائمة أخطاء عربية (فارغة = صالح).
 * لا يتحقق من الهوية هنا — انتحال الهوية يُفحَص في handlers.js ضد
 * المشاركين/المُسندين في قاعدة البيانات.
 */
export function validateA2AEnvelope(input) {
    const errors = [];
    if (!input || typeof input !== "object") return ["المغلف مفقود أو غير صالح."];
    if (!input.session_id || typeof input.session_id !== "string") errors.push("session_id (معرّف الجلسة/المحادثة) مطلوب.");
    if (!A2A_MESSAGE_TYPES.includes(input.message_type)) {
        errors.push(`message_type غير معروف: «${input.message_type}» — المتاح: ${A2A_MESSAGE_TYPES.join("، ")}.`);
    }
    if (!input.sender_agent_id && !input.sender_agent_key) {
        errors.push("المرسِل مطلوب (sender_agent_id أو sender_agent_key) — لا رسائل بلا مرسِل موثَّق.");
    }
    if (!input.recipient_agent_id && !input.recipient_agent_key) {
        errors.push("المستلم مطلوب (recipient_agent_id أو recipient_agent_key).");
    }
    if (input.sender_agent_id && input.recipient_agent_id && input.sender_agent_id === input.recipient_agent_id) {
        errors.push("المرسِل والمستلم نفسهما — لا رسائل ذاتية.");
    }
    if (input.sender_agent_key && input.recipient_agent_key && input.sender_agent_key === input.recipient_agent_key) {
        errors.push("المرسِل والمستلم نفسهما — لا رسائل ذاتية.");
    }
    if (input.payload !== undefined && input.payload !== null && typeof input.payload !== "object") {
        errors.push("payload يجب أن يكون كائن JSON.");
    }
    const payloadText = JSON.stringify(input.payload ?? {});
    if (payloadText.length > MAX_MESSAGE_BYTES) {
        errors.push(`حجم الرسالة (${payloadText.length} محرفًا) يتجاوز الحد ${MAX_MESSAGE_BYTES} — قسّم الحمولة.`);
    }
    if (typeof input.correlation_id === "string" && input.correlation_id.length > 128) {
        errors.push("correlation_id أطول من 128 محرفًا.");
    }
    if (input.message_type === "agent.delegation" && !input.task_id) {
        errors.push("التفويض (agent.delegation) يتطلب task_id — لا تفويض بلا مهمة.");
    }
    return errors;
}

/** يبني نص المحتوى المخزَّن من الحمولة (بلا أسرار — الحمولة نفسها يفحصها المرسِل). */
export function a2aContentFromPayload(payload) {
    if (!payload || typeof payload !== "object") return "";
    if (typeof payload.text === "string" && payload.text.trim()) return payload.text.slice(0, MAX_CONTENT_CHARS);
    if (typeof payload.summary === "string" && payload.summary.trim()) return payload.summary.slice(0, MAX_CONTENT_CHARS);
    return JSON.stringify(payload).slice(0, MAX_CONTENT_CHARS);
}

// ----------------------------------------------------------------------------
// 3) الاستراتيجيات الخمس — مخطط خالص
// ----------------------------------------------------------------------------

export const STRATEGIES = ["direct", "sequential", "parallel", "coordinator", "review"];

/**
 * يخطط خطوات استراتيجية من قائمة وكلاء [{agent_id?, agent_key?, role?}].
 * يعيد { ok, steps, maxProviderCalls, endsIn } أو { ok:false, error }.
 *
 *  - direct: وكيل واحد ينفذ مرة واحدة.
 *  - sequential: الوكلاء بالترتيب، ناتج كل خطوة سياق للتي بعدها؛ أول فشل يوقف.
 *  - parallel: كل الوكلاء دفعة واحدة (Promise.allSettled)؛ اكتمال = نجاح الكل.
 *  - coordinator: الأول منسّق (role=coordinator) يخطط، ثم العمال بالترتيب
 *    بسياق خطة المنسّق؛ بلا تفويض متكرر غير محدود.
 *  - review: عامل ثم مراجِع؛ ينتهي دائمًا بـ waiting_for_approval + طلب
 *    موافقة بشري — لا اكتمال تلقائي من تحليل نص حر (لا نحلّل "موافق/رافض"
 *    من نص المزوّد أبدًا).
 */
export function planStrategy(strategy, agents) {
    if (!STRATEGIES.includes(strategy)) {
        return { ok: false, error: `الاستراتيجية «${strategy}» غير معروفة — المتاح: ${STRATEGIES.join("، ")}.` };
    }
    const list = Array.isArray(agents) ? agents : [];
    if (!list.length) return { ok: false, error: "الاستراتيجية تتطلب وكيلًا واحدًا على الأقل." };
    if (list.length > MAX_AGENTS_PER_TASK) {
        return { ok: false, error: `عدد الوكلاء (${list.length}) يتجاوز الحد ${MAX_AGENTS_PER_TASK} لكل مهمة.` };
    }
    for (const a of list) {
        if (!a || (!a.agent_id && !a.agent_key)) {
            return { ok: false, error: "كل وكيل في الاستراتيجية يحتاج agent_id أو agent_key." };
        }
    }

    if (strategy === "direct") {
        if (list.length !== 1) return { ok: false, error: "Direct تتطلب وكيلًا واحدًا بالضبط." };
        return { ok: true, steps: [{ kind: "execute", agent: list[0] }], maxProviderCalls: 1, endsIn: "completed|failed" };
    }
    if (strategy === "sequential") {
        if (list.length < 2) return { ok: false, error: "Sequential تتطلب وكيلين على الأقل." };
        return {
            ok: true,
            steps: list.map((a, i) => ({ kind: "execute", agent: a, step: i + 1, receivesPriorOutput: i > 0 })),
            maxProviderCalls: list.length,
            endsIn: "completed|failed",
        };
    }
    if (strategy === "parallel") {
        if (list.length < 2) return { ok: false, error: "Parallel تتطلب وكيلين على الأقل." };
        return {
            ok: true,
            steps: [{ kind: "execute-parallel", agents: list }],
            maxProviderCalls: list.length,
            endsIn: "completed|failed (completed فقط إن نجح الكل)",
        };
    }
    if (strategy === "coordinator") {
        if (list.length < 2) return { ok: false, error: "Coordinator تتطلب منسّقًا + عامل واحد على الأقل." };
        const [coordinator, ...workers] = list;
        if (coordinator.role !== "coordinator" && coordinator.agent_key !== "orchestrator") {
            return { ok: false, error: "Coordinator تتطلب أن يكون الوكيل الأول منسّقًا (role=coordinator أو orchestrator)." };
        }
        return {
            ok: true,
            steps: [
                { kind: "coordinate", agent: coordinator },
                ...workers.map((a, i) => ({ kind: "execute", agent: a, step: i + 1, withCoordinatorContext: true })),
            ],
            maxProviderCalls: list.length,
            endsIn: "completed|failed",
        };
    }
    // review
    if (list.length !== 2) return { ok: false, error: "Review تتطلب وكيلين بالضبط: عامل + مراجِع." };
    return {
        ok: true,
        steps: [
            { kind: "execute", agent: list[0], step: 1 },
            { kind: "review", agent: list[1], step: 2 },
            { kind: "await-approval", agent: null },
        ],
        maxProviderCalls: 2,
        endsIn: "waiting_for_approval",
    };
}

// ----------------------------------------------------------------------------
// 4) إعادة المحاولة — التصنيف والتراجع
// ----------------------------------------------------------------------------

/**
 * فئات الفشل القابلة لإعادة المحاولة تلقائيًا — مطابقة تمامًا لـ
 * normalizeProviderError في providers.ts (نفس المجموعة، لا زيادة).
 * كل ما عداها (invalid_credentials / permissions / unsupported_model /
 * quota / unknown) غير قابل — يعيد المحاولة البشرية فقط عبر retry_task.
 */
export const RETRYABLE_FAILURE_CODES = new Set(["rate_limit", "timeout", "provider_down", "network"]);

export function isRetryableFailure(code) {
    return RETRYABLE_FAILURE_CODES.has(code);
}

/** تراجع أسّي + jitter: ‎30s·2^(n-1)‎ بحد 10 دقائق + jitter حتى 5 ثوانٍ. */
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_CAP_MS = 600_000;
export const BACKOFF_JITTER_MS = 5_000;

export function computeBackoffMs(attempt, rand = Math.random) {
    const n = Math.max(1, Math.floor(attempt) || 1);
    const exp = Math.min(BACKOFF_BASE_MS * (2 ** (n - 1)), BACKOFF_CAP_MS);
    const jitter = Math.floor((typeof rand === "function" ? rand() : 0.5) * BACKOFF_JITTER_MS);
    return exp + jitter;
}

// ----------------------------------------------------------------------------
// 5) حدود التشغيل
// ----------------------------------------------------------------------------

export const DEFAULT_PROVIDER_TIMEOUT_MS = 60_000;
export const MAX_PROVIDER_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_TOKENS = 1024;
export const MAX_OUTPUT_TOKENS = 4096;
export const MAX_PROMPT_CHARS = 8000;
export const MAX_MEMORY_ITEMS_PER_CALL = 10;
export const MAX_MEMORY_ITEMS_LOADED = 3;
export const MAX_MEMORY_CHARS_EACH = 2000;
export const STALE_EXECUTION_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const MAX_ATTEMPTS_LIMIT = 5;

/** خريطة مفاتيح وكلاء Hub الظاهرين في الواجهة → مزوّد ai-gateway. */
export const HUB_PROVIDER_AGENTS = {
    chatgpt: "openai",
    muse: "meta",
    claude: "claude",
};

/** المنسّق المحلي: ينسّق فقط، بلا مزوّد — أي تنفيذ مزوّد باسمه يُرفَض. */
export const COORDINATOR_KEY = "orchestrator";

export function clampExecuteOptions(input) {
    const out = {};
    const maxTokens = Number(input?.max_tokens);
    out.max_tokens = Number.isFinite(maxTokens)
        ? Math.min(Math.max(1, Math.floor(maxTokens)), MAX_OUTPUT_TOKENS)
        : DEFAULT_MAX_TOKENS;
    const temp = Number(input?.temperature);
    out.temperature = Number.isFinite(temp) ? Math.min(Math.max(0, temp), 2) : 0.7;
    const timeout = Number(input?.timeout_ms);
    out.timeout_ms = Number.isFinite(timeout)
        ? Math.min(Math.max(1000, Math.floor(timeout)), MAX_PROVIDER_TIMEOUT_MS)
        : DEFAULT_PROVIDER_TIMEOUT_MS;
    return out;
}

export function validatePromptInput(body) {
    const errors = [];
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    if (!prompt && !messages.length) errors.push("prompt أو messages مطلوب — لا تنفيذ بلا مدخل.");
    if (prompt.length > MAX_PROMPT_CHARS) errors.push(`النص (${prompt.length} محرفًا) يتجاوز الحد ${MAX_PROMPT_CHARS}.`);
    if (messages.length > 50) errors.push("messages يتجاوز 50 رسالة.");
    for (const m of messages) {
        if (!m || typeof m.content !== "string" || !["user", "assistant", "system"].includes(m.role)) {
            errors.push("كل رسالة في messages تحتاج role (user/assistant/system) و content نصًا.");
            break;
        }
    }
    if (body?.tools !== undefined && body.tools !== null) {
        const tools = Array.isArray(body.tools) ? body.tools : [body.tools];
        if (tools.length) {
            errors.push("تنفيذ الأدوات غير مفعَّل — قائمة السماح فارغة في هذه النسخة (لا أدوات بعد).");
        }
    }
    return errors;
}

/** فلتر أذونات الذاكرة (deny-by-default): بلا منح صريح لا يُحمَّل شيء. */
export function filterPermittedMemory(memoryItems, permissions, agentId, agentKey) {
    const allowed = [];
    let denied = 0;
    for (const item of memoryItems || []) {
        const grant = (permissions || []).find((p) =>
            p.memory_id === item.id
            && p.can_read === true
            && ((agentId && p.agent_id === agentId) || (agentKey && p.agent_key === agentKey)));
        if (grant) allowed.push(item);
        else denied += 1;
    }
    return { allowed, denied };
}
