// [central-access worker C] Patched copy — see ../../PATCHES.md (edge/PATCHES.md) for exact change vs current file. Do not deploy without central_authorize RPC + transitional grants.
/**
 * caller-authority.js — سلطة المنادي تُسأل عنها القاعدة، لا تُشتق من رتبته في profiles.
 *
 * كانت دوال Edge تقرأ profiles.role بمفتاح الخدمة وتقارن بـ 'admin' (أو admin/support) حرفيًا. مالك المنصة
 * رتبته platform_owner دائمًا، فيُردّ هنا حتى وهو في سياق الإدارة — بينما القاعدة نفسها (is_admin() بعد 040)
 * تعدّه إداريًا في سياقَي owner/admin. فتختلف الطبقتان: الواجهة تفتح، والدالة ترفض.
 *
 * هنا يُسأل المُسنَد نفسه الذي تحرس به RLS بقية اللوحة، بجلسة المنادي (لا بمفتاح الخدمة):
 *   is_admin()           ← رتبة admin، أو المالك في سياق owner/admin
 *   is_platform_staff()  ← رتبة admin/support، أو المالك في سياق owner/admin
 * فقرار الدالة = قرار السياسة حرفيًا، والمالك خارج سياقه (عميل، شركة، معاينة، بلا سياق) مرفوض كغيره.
 *
 * وحدة خالصة بلا Deno ولا عميل Supabase (نداء REST واحد) — مُختبَرة في tests/caller-authority.test.mjs.
 * أي فشل (شبكة، مفتاح غائب، رد غير true) = لا سلطة: fail-closed.
 */

export const CALLER_PREDICATES = Object.freeze(['is_admin', 'is_platform_staff']);

const env = (name) => {
    try { return globalThis.Deno?.env?.get(name) || ''; } catch { return ''; }
};

/**
 * @param {'is_admin'|'is_platform_staff'} predicate
 * @param {string|null} authHeader  رأس Authorization كما وصل من المنادي («Bearer <jwt>»)
 * @param {{ supabaseUrl?: string, anonKey?: string, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<boolean>}
 */
export async function callerHas(predicate, authHeader, options = {}) {
    if (!CALLER_PREDICATES.includes(predicate)) {
        throw new Error(`مُسنَد غير معروف: ${predicate}`);
    }
    const token = String(authHeader || '').replace(/^Bearer\s+/i, '').trim();
    const supabaseUrl = options.supabaseUrl ?? env('SUPABASE_URL');
    const anonKey = options.anonKey ?? env('SUPABASE_ANON_KEY');
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (!token || !supabaseUrl || !anonKey || typeof fetchImpl !== 'function') return false;

    try {
        const res = await fetchImpl(`${String(supabaseUrl).replace(/\/+$/, '')}/rest/v1/rpc/${predicate}`, {
            method: 'POST',
            headers: {
                apikey: anonKey,
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: '{}'
        });
        if (!res.ok) return false;
        return (await res.json()) === true;
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------------------
// Central Access & Governance (REPORT-V2 §4.4/§11.1, worker C).
//
// requireProductAccess() asks the single SECURITY DEFINER RPC
// public.central_authorize(p_product, p_action, p_context) — the only
// decision source. Actor identity comes from the credential ONLY [D-11]:
//   * default: the caller's JWT (Authorization header); apikey = anon key.
//     The RPC derives the actor from auth.uid(); nothing in `context`
//     can name the actor (actor_* keys are stripped below).
//   * trusted server actor (API-token paths with no user JWT, e.g.
//     send-whatsapp / mcp): options.trustedActorUserId + service-role key.
//     The actor id is then sent as context.actor_user_id and the RPC MUST
//     honour it only when auth.role() = 'service_role' (contract for the
//     RPC worker — see PATCHES.md). A JWT, when present, always wins and
//     the trusted actor is ignored, so a user request can never upgrade
//     itself through this option.
// Fail-closed: missing token/config, network error, non-2xx, or a
// malformed decision row all return decision 'deny'. 'approval_required'
// is a distinct decision (allowed=false), never collapsed into allow.
// Context is allowlisted: subject/scope identifiers resolved server-side
// by the caller function; unknown keys are dropped, never forwarded.
// ---------------------------------------------------------------------------

export const CENTRAL_CONTEXT_KEYS = Object.freeze([
    'subject_user_id', 'subject_company_id',
    'scope_channel_id', 'scope_company_id',
    'campaign_id', 'mailbox_id', 'tool_name', 'token_source', 'payload_hash',
]);

const centralDeny = (reason_code) => ({
    allowed: false, decision: 'deny', reason_code,
    delegation_id: null, grant_id: null, approval_request_id: null,
});

/**
 * @param {string|null} authHeader  "Bearer <jwt>" as received, or null for
 *                                  trusted-actor (API token) paths.
 * @param {string} product          e.g. 'whatsapp' | 'mcp' | 'mailbox'
 * @param {string} action           operation_key, e.g. 'whatsapp.send_template'
 * @param {Record<string, unknown>} [context]  server-resolved subject/scope
 * @param {{ supabaseUrl?: string, anonKey?: string, serviceRoleKey?: string,
 *           trustedActorUserId?: string|null, actorKind?: string,
 *           fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{allowed:boolean, decision:'allow'|'deny'|'approval_required',
 *           reason_code:string|null, delegation_id:string|null,
 *           grant_id:string|null, approval_request_id:string|null}>}
 */
export async function requireProductAccess(authHeader, product, action, context = {}, options = {}) {
    if (!product || typeof product !== 'string' || !action || typeof action !== 'string') {
        return centralDeny('invalid_request');
    }
    const supabaseUrl = options.supabaseUrl ?? env('SUPABASE_URL');
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (!supabaseUrl || typeof fetchImpl !== 'function') return centralDeny('central_authorize_unavailable');

    const token = String(authHeader || '').replace(/^Bearer\s+/i, '').trim();
    const trustedActorUserId = !token && typeof options.trustedActorUserId === 'string' && options.trustedActorUserId
        ? options.trustedActorUserId : null;
    const serviceRoleKey = options.serviceRoleKey ?? env('SUPABASE_SERVICE_ROLE_KEY');
    const anonKey = options.anonKey ?? env('SUPABASE_ANON_KEY');

    let bearer; let apiKey;
    if (token) {
        if (!anonKey) return centralDeny('central_authorize_unavailable');
        bearer = token; apiKey = anonKey;
    } else if (trustedActorUserId) {
        if (!serviceRoleKey) return centralDeny('central_authorize_unavailable');
        bearer = serviceRoleKey; apiKey = serviceRoleKey;
    } else {
        return centralDeny('identity_invalid');
    }

    const safeContext = {};
    for (const key of CENTRAL_CONTEXT_KEYS) {
        const v = context?.[key];
        if (v !== undefined && v !== null && v !== '') safeContext[key] = v;
    }
    if (trustedActorUserId) {
        safeContext.actor_user_id = trustedActorUserId;
        safeContext.actor_kind = typeof options.actorKind === 'string' && options.actorKind
            ? options.actorKind : 'api_token';
    }

    try {
        const res = await fetchImpl(`${String(supabaseUrl).replace(/\/+$/, '')}/rest/v1/rpc/central_authorize`, {
            method: 'POST',
            headers: {
                apikey: apiKey,
                Authorization: `Bearer ${bearer}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ p_product: product, p_action: action, p_context: safeContext }),
        });
        if (!res.ok) return centralDeny('central_authorize_unavailable');
        const data = await res.json();
        const row = Array.isArray(data) ? data[0] : data;
        if (!row || typeof row !== 'object' || typeof row.decision !== 'string') {
            return centralDeny('central_authorize_unavailable');
        }
        const base = {
            delegation_id: row.delegation_id ?? null,
            grant_id: row.grant_id ?? null,
            approval_request_id: row.approval_request_id ?? null,
            reason_code: row.reason_code ?? null,
        };
        if (row.decision === 'allow' && row.allowed === true) {
            return { allowed: true, decision: 'allow', ...base };
        }
        if (row.decision === 'approval_required') {
            return { allowed: false, decision: 'approval_required',
                     ...base, reason_code: base.reason_code || 'approval_required' };
        }
        return { allowed: false, decision: 'deny',
                 ...base, reason_code: base.reason_code || 'grant_not_found' };
    } catch {
        return centralDeny('central_authorize_unavailable');
    }
}

/**
 * Response-ready gate: returns null when allowed, otherwise
 * { status: 403, body } — approval_required stays distinguishable via
 * body.error === 'approval_required' (vs 'central_access_denied').
 * Callers: `const gate = await centralAuthorizeOrThrow(...);
 *           if (gate) return json(gate.body, gate.status);`
 */
export async function centralAuthorizeOrThrow(authHeader, product, action, context = {}, options = {}) {
    const result = await requireProductAccess(authHeader, product, action, context, options);
    if (result.allowed) return null;
    return {
        status: 403,
        body: {
            error: result.decision === 'approval_required' ? 'approval_required' : 'central_access_denied',
            decision: result.decision,
            reason_code: result.reason_code,
            delegation_id: result.delegation_id,
            approval_request_id: result.approval_request_id,
            product, action,
        },
    };
}
