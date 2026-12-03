// manage-external-integration — ترجمة مسودة Hub إلى حمولة خادم (خالص، بلا شبكة،
// مُختبَر في tests/agent-hub-phase2.test.mjs).
//
// لماذا ملف مستقل: الترجمة قرار خالص (لا أسرار فيه ولا وصول قاعدة) فيُختبَر
// مباشرةً في Node، بينما index.ts (Deno + jsr:) لا يُستورَد في Node.
// ونفس نمط authz.js: الدالة الخادم (index.ts) تستدعيه وتثق بنتيجته فقط.
//
// الخريطة (Hub → external_integrations):
//   integrationId في الواجهة  →  provider في الكتالوج
//     openai    → openai      (OpenAI عبر ai-gateway)
//     anthropic → claude      (Claude عبر ai-gateway)
//     muse      → meta        (موديلات Muse عبر Meta Model API؛ منتج «Muse»
//                              كوكيل شخصي بلا API، فلا يُترجَم إليه أبدًا)
//     mcp / cli / future → غير مدعوم في هذه النسخة (مساراتهما الخاصة)
//
//   draft.type  'api' فقط؛ 'mcp'/'cli' مرفوضان هنا.
//   draft.auth  'api-key' فقط؛ 'oauth'/'none' مرفوضان (مفتاح API مطلوب).
//   draft.endpoint → base_url (اختياري؛ فارغ = افتراضي الكتالوج).
//   draft.perms → credentials_meta.hub_perms {read,write,exec} (بيانات وصفية
//     فقط، بلا سر؛ لا عمود أذونات في ai_agent_connections اليوم، فتُحفَظ هنا
//     مؤقتًا حتى نموذج الأذونات الكامل في Phase 3).
//   secret → credentials.api_key (يُرسَل مرة واحدة من الـ wizard إلى الخادم،
//     يُشفَّر هناك، ولا يعود في أي رد ولا يُخزَّن في المتصفح).
//
// ما لا يفعله هذا الملف إطلاقًا: لا يقرأ سرًا من أي مكان، لا يشفّر، لا يكتب
// قاعدة، لا يقرر صلاحية (ذلك في authz.js: decideCreate/canModify)، ولا يقبل
// owner_id من الطلب (الخادم يقرره من المتصل).

/** ترجمة معرّف تكامل Hub إلى معرّف مزوّد الكتالوج (أو null إن غير مدعوم). */
export const HUB_PROVIDER_MAP = {
    openai: 'openai',
    anthropic: 'claude',
    muse: 'meta',
};

export const HUB_PROVIDER_DISPLAY_NAME = {
    openai: 'OpenAI',
    anthropic: 'Anthropic (Claude)',
    muse: 'Meta Model API (Muse models)',
};

/** هل هذا المعرّف منتج «Muse» كوكيل شخصي (بلا API) لا مزوّد موديلات؟ */
export function isMuseAgentProduct(hubIntegrationId) {
    return hubIntegrationId === 'muse-agent';
}

function isValidHttpUrl(value) {
    try {
        const u = new URL(value);
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
        return false;
    }
}

function cleanPerms(perms) {
    return {
        read: perms?.read ?? true,
        write: !!perms?.write,
        exec: !!perms?.exec,
    };
}

/**
 * يترجم مسودة Hub + سرًا إلى حمولة إنشاء/تحديث جاهزة لـ index.ts.
 * يُرجع { ok:true, payload } أو { ok:false, status, error }.
 *
 * payload:
 *   { provider, display_name, protocol?, base_url?, credentials:{api_key},
 *     credentials_meta:{ hub_integration_id, hub_perms },
 *     integration_id? }   // موجود فقط عند التدوير/التحديث (integration_id)
 */
export function mapHubDraftToServer({ hubIntegrationId, draft, secret, integrationId, displayName }) {
    if (isMuseAgentProduct(hubIntegrationId)) {
        return {
            ok: false,
            status: 400,
            error: 'منتج «Muse» كوكيل شخصي بلا واجهة برمجية عامة — موديلاته متاحة عبر Meta Model API (muse).',
        };
    }
    const provider = HUB_PROVIDER_MAP[hubIntegrationId];
    if (!provider) {
        return {
            ok: false,
            status: 400,
            error: `التكامل "${hubIntegrationId}" غير مدعوم في حفظ Hub بهذه النسخة.`,
        };
    }
    if (!draft || typeof draft !== 'object') {
        return { ok: false, status: 400, error: 'مسودة التكامل مفقودة أو غير صالحة.' };
    }
    if (draft.type !== undefined && draft.type !== 'api') {
        return {
            ok: false,
            status: 400,
            error: `نوع التكامل "${draft.type}" لا يُحفَظ عبر Hub في هذه النسخة — الأنواع MCP/CLI تُدار من مساراتها الخاصة.`,
        };
    }
    if (draft.auth !== undefined && draft.auth !== 'api-key') {
        return {
            ok: false,
            status: 400,
            error: 'حفظ Hub في هذه النسخة يدعم مفتاح API فقط — OAuth وبلا مصادقة غير مدعومين بعد.',
        };
    }
    if (typeof secret !== 'string' || !secret.trim()) {
        return { ok: false, status: 400, error: 'مفتاح API مطلوب — أدخل المفتاح ليُرسَل إلى الخادم ويُشفَّر هناك.' };
    }
    const endpoint = typeof draft.endpoint === 'string' ? draft.endpoint.trim() : '';
    if (endpoint && !isValidHttpUrl(endpoint)) {
        return { ok: false, status: 400, error: 'نقطة النهاية ليست رابطًا صالحًا — استخدم http(s)://… أو اتركها فارغة.' };
    }

    const payload = {
        provider,
        display_name: (displayName || '').trim() || HUB_PROVIDER_DISPLAY_NAME[hubIntegrationId],
        credentials: { api_key: secret },
        credentials_meta: {
            hub_integration_id: hubIntegrationId,
            hub_perms: cleanPerms(draft.perms),
        },
    };
    // protocol: يُترَك للخادم (أول بروتوكول في الكتالوج) — لا نفرضه من الواجهة.
    if (endpoint) payload.base_url = endpoint;
    if (integrationId) payload.integration_id = String(integrationId);
    return { ok: true, payload };
}

/**
 * يتحقق أن رد الخادم على حفظ Hub معقَّم: بلا حقل سرّ مشفّر وبلا قيمة سرّ
 * في أي مكان. يُستخدم في الاختبارات وفي أي وسيط مستقبلي يعيد تغليف الرد.
 * يُرجع true إن كان الرد نظيفًا.
 */
export function isSanitizedHubResponse(value, secretHint) {
    const text = JSON.stringify(value ?? {});
    if (/credentials_encrypted/.test(text)) return false;
    if (/api_key_encrypted/.test(text)) return false;
    if (secretHint && typeof secretHint === 'string' && secretHint.length >= 8 && text.includes(secretHint)) return false;
    return true;
}
