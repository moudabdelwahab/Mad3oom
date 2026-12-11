/**
 * agent-hub.js — مركز الوكلاء (Agent Hub) في لوحة المالك — النسخة النهائية
 * ببيانات حقيقية فقط. لا بانر عرض، ولا بذور تجريبية، ولا أرقام مختلقة:
 * كل قسم يقرأ مصدره الحي، وكل قسم بلا بيانات حقيقية يعرض حالة فراغ أو
 * خطأ صادقة — ولا يعود إلى صفوف تجريبية أبدًا.
 *
 * مصادر الأقسام (كلها حية منذ الهجرات 164/165/166/167):
 * - الوكلاء: صفوف ai_agents الحقيقية عبر agent-manager (إجراء list) +
 *   المنسّق المحلي (يعمل داخل مدعوم، موسوم «محلي» بصراحة)؛ والحالة من
 *   التوفر الحقيقي فقط: hermes_status لـ hermes-agent، وmimo_status
 *   لميمو (muse-assistant)، وقائمة التكاملات المكوَّنة لمزوّد Meta.
 * - التكاملات: صفوف external_integrations الحقيقية عبر hub-agent-runtime
 *   (إجراء list_integrations — قراءة فقط، بلا أسرار إطلاقًا)؛ والمسودات
 *   المحلية في localStorage هي مسودات المستخدم نفسه فقط (بلا أسرار).
 * - المهام: ai_tasks عبر hub-agent-runtime (list_tasks) — إنشاء وتنفيذ
 *   وإلغاء وإعادة محاولة + سجل تنفيذات؛ بلا مهام محلية إطلاقًا.
 * - الذاكرة: ai_shared_memory عبر hub-agent-runtime (memory_list) — CRUD
 *   + منح + فحص وصول؛ بلا ذاكرة محلية إطلاقًا.
 * - الموافقات: ai_approval_requests عبر hub-agent-runtime (list_approvals
 *   + decide_approval)؛ وسجل تدقيق القرارات من ai_agent_activity
 *   (list_activity — أحداث approval.*) — بلا سجل محلي إطلاقًا.
 * - النشاط والأمان والتنفيذ: ai_agent_activity عبر list_activity +
 *   ai_task_executions عبر list_executions.
 * - الاستخدام والصحة والميزانية والأدوات: ai_usage_events عبر get_usage +
 *   حدود الميزانية + سجل الأدوات — كلها من الخادم.
 * - المحادثة (المؤلّف): رسالة إلى وكيل متاح فعلًا تُنشئ مهمة خادم حقيقية
 *   (create_task + execute عبر hub-agent-runtime) ويُعرض ردها في الخط
 *   الزمني؛ وغير المتاح يرد المنسّق برسالة نظام محلية صادقة. الخط الزمني
 *   نفسه يبدأ فارغًا، ويُضاف إليه تاريخ ميمو الحقيقي من جلسة الجسر.
 * - ميمو (المساعد الداخلي) هدف مؤلّف أيضًا — بلا execute: رسالته تُدرج في
 *   جلسة جسر (model_id 'muse-hub') وتُستطلع حتى 240 ثانية، ورده قد يفوّض
 *   إلى Hermes (سياج ```delegate-hermes واحد، جولتان كحد أقصى لكل رسالة).
 * - جلسة التعاون الجديدة تُنشأ على الخادم فعلًا (create_session) بالأوضاع
 *   الخمسة والمشاركين المختارين — بلا جلسة وهمية.
 * لا يُرسَل أي رد وهمي باسم وكيل، ولا يُحفظ أي سر في المتصفح أبداً.
 *
 * إعادة الاستخدام: bootOwnerPage + openModal + announce + table + bars +
 * stateBlock + esc + supabase من assets/js/owner/owner-page.js، ونفس قشرة المالك.
 */
import { bootOwnerPage, announce, esc, openModal, table, bars, stateBlock, supabase } from '/assets/js/owner/owner-page.js';

const $ = (id) => document.getElementById(id);
// say آمنة عند غياب #pageStatus: لا ترمي، بل تتجاهل بصمت (العنصر موجود في
// الصفحة، لكن أي تغيير مستقبلي في HTML يجب ألا يسقط الصفحة كلها).
const say = (text, tone = 'info') => { const el = $('pageStatus'); if (el) announce(el, text, tone); };

/**
 * دورة حياة المسودات المؤقتة (تخزين محلي فقط — ليست حداً أمنياً):
 * - المسودة تعيش في localStorage لهذا المتصفح والأصل (mad3oom.com) فقط،
 *   وتُربط بعلامة مالك (OWNER_KEY = معرّف مستخدم Supabase من bootOwnerPage)؛
 *   عند تبدّل المستخدم تُمسح مفاتيح المركز الثلاثة ويُعاد التحميل من الخادم.
 * - لا تحوي المسودة أي سر أبداً: #wzKey يُقرأ مرة واحدة في خطوة «بيانات
 *   الاعتماد» إلى نسخة العمل في الذاكرة فقط (draft._key)، ويُرسَل مرة واحدة
 *   عند الحفظ النهائي إلى الخادم عبر hub_save ثم يُمسح؛ والحقول المحفوظة
 *   {type, auth, endpoint, perms} فقط. بعد نجاح الحفظ على الخادم تُستبدَل
 *   المسودة بمؤشر خادم
 *   (server: {integration_id, provider, last_test_status, last_tested_at})
 *   — بيانات وصفية بلا أسرار، والخادم هو مصدر الحقيقة.
 * - التخزين المحلي ليس حداً أمنياً: التفويض الحقيقي على الخادم (RLS +
 *   manage-external-integration)؛ أي مستخدم يصل إلى هذا المتصفح يرى المسودات،
 *   ولهذا تُمسح عند تبدّل المستخدم ولا تُعتمد كسجل رسمي.
 * - إغلاق الـ wizard دون حفظ نهائي يتجاهل نسخة العمل؛ الحفظ النهائي وحده
 *   يكتب في drafts + localStorage.
 * - مفاتيح نظام العرض القديم (tasks/memory/approvals/audit) لم تعد تُقرأ
 *   إطلاقًا — dropLegacyDemoKeys يزيلها مرة واحدة عند التهيئة حتى لا تبقى
 *   بذور تجريبية عالقة في متصفحات زارت النسخة الأولى.
 */
const LS = {
    settings: 'mad3oom-agent-hub-settings-v1',
    drafts: 'mad3oom-agent-hub-drafts-v1',
    mode: 'mad3oom-agent-hub-mode-v1',
};
// مفاتيح نظام العرض القديم — تُزال عند التهيئة، ولا تُقرأ بعدها أبدًا.
const LEGACY_DEMO_KEYS = [
    'mad3oom-agent-hub-tasks-v1',
    'mad3oom-agent-hub-memory-v1',
    'mad3oom-agent-hub-approvals-v1',
    'mad3oom-agent-hub-audit-v1',
];
function dropLegacyDemoKeys(storage) {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return 0;
    let removed = 0;
    for (const k of LEGACY_DEMO_KEYS) {
        try { if (store.getItem(k) !== null) { store.removeItem(k); removed++; } } catch (e) { /* تجاهل */ }
    }
    return removed;
}
// علامة المالك — ليست ضمن LS عمداً: إعادة التعيين تمسح مفاتيح البيانات
// السبعة فقط، وتبقى العلامة للمستخدم الحالي.
const OWNER_KEY = 'mad3oom-agent-hub-owner-v1';
// مفتاحا جلسة ميمو — خارج كتلة LS عمدًا (الحارس يثبّت مفاتيحها السبعة):
// جلسة الجسر وجلسة التعاون مرجعان خادميان لمالك واحد، لا بيانات عرض،
// فيُمسحان عند تبدّل المالك فقط لا عند إعادة تعيين العرض.
const MIMO_SESSION_KEY = 'mad3oom-agent-hub-mimo-session-v1';
const MIMO_COLLAB_KEY = 'mad3oom-agent-hub-mimo-collab-session-v1';
// مفتاح جلسة مساحة العمل المشتركة — مرجع خادمي واحد لمالك واحد (جلسة
// ai_collaboration_sessions)، يُمسح عند تبدّل المالك فقط لا عند إعادة تعيين العرض.
const WORKSPACE_SESSION_KEY = 'mad3oom-agent-hub-workspace-session-v1';
// هوية المالك الحالية من bootOwnerPage (تُضبط في applyOwnerIsolation) —
// تُستخدم لفتح جلسة الجسر؛ والبديل supabase.auth.getSession (نمط callHubRuntime).
let hubOwnerId = null;
const deepCopy = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
function loadLS(key, fallback, validate) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return deepCopy(fallback);
        const parsed = JSON.parse(raw);
        if (validate && !validate(parsed)) return deepCopy(fallback);
        return parsed;
    } catch (e) { return deepCopy(fallback); }
}
function saveLS(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* مساحة ممتلئة أو وضع خاص — يبقى التغيير في الجلسة فقط */ }
}

/* ───────────────────────── الوكلاء الحقيقيون (بلا بذور) ─────────────────────────
 * المصدر الوحيد: صفوف ai_agents الحية عبر agent-manager (إجراء list) —
 * تُحمَّل في loadAgents وتُعيَّن في mapRealAgent. لا وكيل ساكن هنا إطلاقًا:
 * حتى المنسّق (ORCHESTRATOR_AGENT) ليس صفًا في ai_agents بل مكوّن محلي
 * يعمل داخل مدعوم، وموسوم «محلي» بصراحة في كل عرض.
 * مفتاح العرض (id): هو slug الصف، إلا muse-assistant فيُعرض بمفتاح 'mimo'
 * (هوية المساعد الداخلي المثبتة في المؤلّف والحلقة) مع الاحتفاظ بـ slug
 * الأصلي في الحقل slug لكل نداء خادم يحتاج مفتاح الوكيل الحقيقي.
 */
const ORCHESTRATOR_AGENT = {
    id: 'orchestrator', slug: 'orchestrator', name: 'المنسّق', provider: 'داخلي',
    iconClass: 'hub-agent-icon--orchestrator',
    role: 'تنسيق الوكلاء والإشراف',
    model: 'منسّق محلي — يعمل داخل مدعوم',
    status: 'local', statusLabel: 'متاح (محلي)', statusTone: 'status-tone-success',
    caps: ['توجيه المهام', 'إدارة السياق', 'التقييم', 'الأذونات'],
    lastActivity: 'يعمل الآن', activity: 'يراقب الجلسة',
    note: 'المنسّق المحلي — ينسّق فقط ولا ينفّذ عبر مزوّد؛ التنفيذ الحساس بموافقة بشرية.',
    endpoint: 'محلي — داخل مدعوم', connectionType: 'internal', enabled: true, rowStatus: null,
};
/** أهداف المزوّدين بلا صف ai_agents — تظهر في المؤلّف فقط عند توفر تكامل حي. */
const PROVIDER_TARGETS = [
    { id: 'chatgpt', name: 'ChatGPT', integration: 'openai' },
    { id: 'claude', name: 'Claude', integration: 'anthropic' },
];
/** الوصف الافتراضي لكل slug معروف — يُستخدم عند غياب description في الصف. */
const REAL_AGENT_DEFAULTS = {
    'hermes-agent': {
        role: 'التنفيذ عبر وكيل Hermes الداخلي في مدعوم',
        model: 'hermes-agent — عبر hub-agent-runtime',
        caps: ['المحادثة', 'التنفيذ', 'التنسيق'],
        note: 'وكيل Hermes الداخلي — التنفيذ من الـ Hub عبر hub-agent-runtime؛ المفتاح محفوظ مشفرًا على الخادم ولا يظهر هنا أبدًا.',
        iconClass: 'hub-agent-icon--hermes', provider: 'Hermes',
    },
    'muse-assistant': {
        role: 'المساعد الداخلي الشخصي — يجيب عبر جسر جلسات المالك',
        model: 'muse-hub — عبر جسر جلسات المالك (بلا مزوّد مباشر)',
        caps: ['المحادثة', 'التخطيط', 'التفويض إلى Hermes'],
        note: 'ميمو هو المساعد الداخلي الشخصي (صفحة محادثة المالك)، لا موديلات Meta «Muse» — يرد عبر الجسر خلال دقيقة أو دقيقتين عادةً.',
        iconClass: '', provider: 'داخلي (الجسر)',
    },
    'muse': {
        role: 'البرمجة والتنفيذ',
        model: 'يتطلب تكامل Meta — عبر ai-gateway',
        caps: ['البرمجة', 'التحليل', 'التنفيذ'],
        note: 'وكيل Meta Muse — التنفيذ عبر تكامل Meta في ai-gateway بعد تكوينه؛ بلا تكامل يبقى غير متصل.',
        iconClass: 'hub-agent-icon--muse', provider: 'Meta',
    },
};
/**
 * يعيّن صف ai_agents حقيقيًا إلى وكيل عرض — دالة خالصة قابلة للاختبار.
 * الحالة الافتراضية «غير متصل» دائمًا (أو «معطّل» عند enabled=false)؛
 * وتراكب التوفر الحي (hermes_status / mimo_status / تكامل المزوّد) يأتي
 * لاحقًا في displayAgent — لا تُعرض «متصل» هنا إطلاقًا.
 */
function mapRealAgent(row) {
    const r = row && typeof row === 'object' ? row : {};
    const slug = typeof r.slug === 'string' && r.slug ? r.slug : (typeof r.id === 'string' ? r.id : '');
    const id = slug === 'muse-assistant' ? 'mimo' : slug;
    const defs = REAL_AGENT_DEFAULTS[slug] || {};
    const enabled = r.enabled !== false;
    const name = id === 'mimo' ? 'ميمو — المساعد الداخلي' : (typeof r.name === 'string' && r.name ? r.name : (slug || 'وكيل بلا اسم'));
    return {
        id, slug, name,
        provider: defs.provider || (typeof r.type === 'string' && r.type ? r.type : '—'),
        iconClass: defs.iconClass || '',
        role: (typeof r.description === 'string' && r.description ? r.description : '') || defs.role || 'وكيل مسجّل في مدعوم',
        model: defs.model || `${slug || 'وكيل'} — عبر agent-manager`,
        status: 'not-connected',
        statusLabel: enabled ? 'غير متصل' : 'معطّل',
        statusTone: enabled ? 'status-neutral' : 'status-tone-warning',
        caps: defs.caps || [],
        lastActivity: '—',
        activity: enabled ? 'غير متصل' : 'معطّل',
        note: defs.note || '',
        endpoint: typeof r.endpoint === 'string' ? r.endpoint : '',
        connectionType: typeof r.connection_type === 'string' ? r.connection_type : 'http',
        enabled, rowStatus: typeof r.status === 'string' ? r.status : null,
    };
}
/** هل المزوّد حي في قائمة التكاملات الحقيقية (is_active)؟ — دالة خالصة. */
function integrationIsLive(integrations, providerId) {
    if (!Array.isArray(integrations) || !providerId) return false;
    return integrations.some((i) => i && i.provider === providerId && i.is_active === true);
}
// أسماء العرض لكل مفتاح وكيل/هدف — تُعاد بناؤها من الصفوف الحقيقية عند تحميلها.
let AGENT_NAME = {
    orchestrator: 'المنسّق',
    chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude',
    'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي',
    'muse-assistant': 'ميمو — المساعد الداخلي',
};
function rebuildAgentNames() {
    const next = {
        orchestrator: 'المنسّق',
        chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude',
        'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي',
        'muse-assistant': 'ميمو — المساعد الداخلي',
    };
    for (const a of realAgents) if (a && a.id) next[a.id] = a.name;
    AGENT_NAME = next;
}
/* ── إعادة تسمية الوكلاء — دوال خالصة ──
 * الاسم الجديد يُحفَظ على الخادم (rename_agent → عمود name في ai_agents)؛
 * والـ slug والمعرّف لا يُمسَّان أبدًا — لا هنا ولا على الخادم. بعد نجاح
 * الخادم تُحدَّث realAgents محليًا عبر renameAgentInList ثم rebuildAgentNames
 * فتظهر التسمية الجديدة في كل موضع يقرأ AGENT_NAME (بطاقات، دليل، مشاركون،
 * خط زمني، مؤلّف، سطر حالة النقاش، سجل النشاط).
 */
/** تحقق اسم وكيل جديد — 1–100 حرفًا بعد القصّ، بلا محارف تحكم. */
function validateAgentName(name) {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (!clean) return { ok: false, error: 'الاسم مطلوب — اكتب اسمًا غير فارغ.' };
    if (clean.length > 100) return { ok: false, error: 'الاسم طويل جدًا — 100 حرف كحد أقصى.' };
    if (/[\u0000-\u001F\u007F]/.test(clean)) return { ok: false, error: 'الاسم يحوي محارف غير مسموحة.' };
    return { ok: true, name: clean };
}
/** قائمة وكلاء جديدة بالاسم الجديد — نسخة جديدة، والـ slug والـ id كما هما. */
function renameAgentInList(agents, slug, newName) {
    return (Array.isArray(agents) ? agents : []).map((a) =>
        (a && a.slug === slug ? { ...a, name: newName } : a));
}
/** اسم العرض لمفتاح وكيل — من القائمة المسماة أولًا، ثم الافتراضي، ثم المفتاح نفسه. */
function agentDisplayName(key, agents, fallback) {
    const list = Array.isArray(agents) ? agents : [];
    const found = list.find((a) => a && (a.id === key || a.slug === key));
    if (found && found.name) return found.name;
    if (fallback && typeof fallback[key] === 'string' && fallback[key]) return fallback[key];
    return key;
}
/** نداء rename_agent — يعيد {ok, agent} أو {ok:false, error, notDeployed}.
 * notDeployed صحيح عندما يرد الخادم الحي «action غير معروف» (الدالة v7
 * بلا الإجراء الجديد حتى إعادة النشر بعد الدمج) — فتُظهر الواجهة خطأً
 * صادقًا بلا نجاح وهمي. */
async function renameAgentOnServer({ agentKey, newName, callRuntime } = {}) {
    const runtime = callRuntime || callHubRuntime;
    const r = await runtime(buildRuntimeBody('rename_agent', { agent_key: agentKey, name: newName }));
    if (r.error) {
        const msg = runtimeErrorNote(r.error) || 'خطأ غير معروف.';
        return { ok: false, error: msg, notDeployed: /action غير معروف/.test(msg) };
    }
    if (!r.data || !r.data.agent) return { ok: false, error: 'رد غير متوقع من الخادم.' };
    return { ok: true, agent: r.data.agent };
}
const MEM_CAT_LABEL = { project: 'سياق المشروع', conversation: 'سياق المحادثة', docs: 'وثائق تقنية', prefs: 'تفضيلات الوكلاء', decisions: 'قرارات واتفاقات', history: 'سجل المهام', kb: 'قاعدة المعرفة' };
/** تسميات Phase 3 لأنواع الذاكرة ومستويات الوصول (مطابقة governance-core.js). */
const MEMORY_TYPE_LABEL = { agent: 'وكيل', task: 'مهمة', conversation: 'محادثة', workspace: 'مساحة عمل', knowledge: 'معرفة' };
const MEMORY_LEVEL_LABEL = { private: 'خاص', agent_only: 'وكيل محدد', task_shared: 'مشترك في مهمة', workspace_shared: 'مشترك في مساحة عمل', owner_shared: 'مشترك مع المالك' };
/** كتالوج المزوّدين — الأسماء والأوصاف فقط؛ الحالة تُقرأ حيةً من الخادم
 *  (list_integrations) في renderIntegrations، لا تُخمَّن هنا. */
const INTEGRATIONS = [
    { id: 'openai', name: 'OpenAI', desc: 'ChatGPT عبر ai-gateway (كاتالوج المزوّدين).', note: 'يُكوَّن من صفحة التكاملات عبر external_integrations — لا مفتاح في الواجهة.' },
    { id: 'muse', name: 'Meta Model API (Muse models)', desc: 'موديلات Muse عبر Meta Model API (متوافقة مع OpenAI).', note: 'المفتاح يُرسَل مرة واحدة إلى الخادم ليُشفَّر هناك؛ منتج «Muse» كوكيل شخصي بلا واجهة برمجية عامة — الموديلات فقط هي المتاحة.' },
    { id: 'anthropic', name: 'Anthropic', desc: 'Claude عبر ai-gateway (كاتالوج المزوّدين).', note: 'يُكوَّن من صفحة التكاملات عبر external_integrations — لا مفتاح في الواجهة.' },
    { id: 'mcp', name: 'Custom MCP Servers', desc: 'خوادم MCP مخصصة — تُدار من mcp_servers.', note: 'خوادم MCP في مدعوم قائمة (mcp_tools_catalog) لكن بلا أدوات خاصة بالوكلاء بعد.' },
    { id: 'future', name: 'مزوّدون مستقبليون', desc: 'مكان محجوز لمزوّدين جدد يُضافون لاحقاً.', note: 'يُضاف المزوّد الجديد إلى ai_provider_catalog أولاً.' },
];
/** حالات مهام الخادم (ai_tasks) — تُستخدم في أشرطة التحليلات والفلاتر. */
const SERVER_TASK_STATUSES = ['pending', 'queued', 'running', 'waiting_for_agent', 'waiting_for_approval', 'completed', 'failed', 'cancelled', 'dead_letter'];
const PRIORITY_LABEL = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' };
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
const MODE_LABEL = { direct: 'تواصل مباشر', parallel: 'تنفيذ متوازٍ', debate: 'نقاش ومراجعة', sequential: 'سير عمل متسلسل', autonomous: 'تنسيق ذاتي' };

/* ── التحقق من شكل بيانات localStorage: JSON سليم بشكل خاطئ يعود للبديل، ولا يرمي أبداً ── */
const DEFAULT_SETTINGS = { approve_prod_code: true, approve_db: true, approve_external: true, approve_financial: true, autonomous_full: false };
function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function normalizeSettings(v) {
    const out = { ...DEFAULT_SETTINGS };
    if (isPlainObject(v)) for (const k of Object.keys(DEFAULT_SETTINGS)) if (typeof v[k] === 'boolean') out[k] = v[k];
    return out;
}
const isDraftsObject = (v) => isPlainObject(v) && Object.values(v).every((d) => isPlainObject(d));
const isValidMode = (v) => typeof v === 'string' && Object.prototype.hasOwnProperty.call(MODE_LABEL, v);

/* ───────────────────────── الحالة ───────────────────────── */
// محلي فقط: الإعدادات + مسودات المستخدم + النمط. كل شيء آخر مصدره الخادم.
let settings = normalizeSettings(loadLS(LS.settings, null, isPlainObject));
let drafts = loadLS(LS.drafts, {}, isDraftsObject);
let mode = 'direct';
try { const storedMode = localStorage.getItem(LS.mode); if (isValidMode(storedMode)) mode = storedMode; } catch (e) { /* تخزين غير متاح — الافتراضي */ }
// الخادم: وكلاء/تكاملات/مهام/ذاكرة/موافقات/نشاط — تُملأ من التحميلات أدناه.
// null = لم يُفحَص بعد؛ false = فشل الفحص (يُعرض الخطأ بصراحة).
let realAgents = [];
let agentsAvailable = null;
let agentsError = '';
let serverIntegrations = [];
let integrationsAvailable = null;
let integrationsError = '';
let lastUsageData = null;
let messages = [];
// جلسة مساحة العمل المشتركة — الخيط الواحد الذي تراه كل الأطراف على
// الخادم (ai_collaboration_sessions). null = لا جلسة مفتوحة بعد.
let workspaceSession = null;
let replyTo = null;
let memCat = '';
let msgSeq = 100;

const nowStamp = () => new Date().toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });

/* ───────────────────────── التنقّل الداخلي ───────────────────────── */
const SECTIONS = ['overview', 'directory', 'workspace', 'tasks', 'memory', 'activity', 'integrations', 'approvals', 'analytics', 'settings'];
function showSection(name) {
    if (!SECTIONS.includes(name)) name = 'overview';
    document.querySelectorAll('[data-hub-tab]').forEach((b) => b.classList.toggle('is-active', b.dataset.hubTab === name));
    document.querySelectorAll('[data-hub-section]').forEach((s) => { s.hidden = s.dataset.hubSection !== name; });
    if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
}
/* ───────────────────────── بطاقات الوكلاء ───────────────────────── */
function agentDraftEntries(draftMap) {
    return Object.entries(draftMap || {}).filter(([, v]) => v && v.kind === 'agent-draft');
}
function saveAgentDraft(draftMap, { key = null, name, provider, type }) {
    // لاحقة عشوائية: مفتاحان في نفس الميلي ثانية يجب ألا يتصادما ويُسقطا مسودة.
    const k = (typeof key === 'string' && key) || `draft-agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    draftMap[k] = { name, provider, type, kind: 'agent-draft' };
    return k;
}

/**
 * تحميل الوكلاء الحقيقيين من agent-manager (إجراء list) — صفوف ai_agents.
 * الحقن للاختبار فقط: callManager افتراضيًا callAgentManager. فشل التحميل
 * لا يسقط الصفحة: البطاقات تعرض الخطأ بصراحة، بلا أي صف بديل.
 */
async function loadAgents(callManager) {
    const call = callManager || callAgentManager;
    let res;
    try {
        res = await call('list', {});
    } catch (e) {
        res = { data: null, error: e?.message || 'خطأ غير معروف.' };
    }
    if (res.error || !res.data || !Array.isArray(res.data.agents)) {
        agentsAvailable = false;
        agentsError = res.error || 'تعذّر الوصول إلى agent-manager.';
        realAgents = [];
    } else {
        agentsAvailable = true;
        agentsError = '';
        realAgents = res.data.agents.map(mapRealAgent);
        rebuildAgentNames();
    }
    renderAgents();
    renderDirectory();
    renderParticipants();
    renderComposerTargets();
    renderFlowAgents();
    renderKpis();
}

function renderAgents() {
    const box = $('agentCards');
    if (!box) return;
    if (agentsAvailable === null) {
        box.innerHTML = '<div class="skeleton skeleton-card"></div>';
        return;
    }
    if (agentsAvailable === false) {
        box.innerHTML = stateBlock({ text: `تعذّر تحميل الوكلاء — ${agentsError} تحقق من نشر agent-manager وصلاحية الإدارة.` });
        return;
    }
    const cards = [ORCHESTRATOR_AGENT, ...realAgents].map(displayAgent).map((a) => `
        <article class="hub-agent-card" data-agent="${esc(a.id)}">
            <div class="hub-agent-head">
                <span class="hub-agent-icon ${esc(a.iconClass)}" aria-hidden="true">${esc(a.name.slice(0, 1))}</span>
                <div>
                    <h3 class="hub-agent-name">${esc(a.name)}</h3>
                    <p class="hub-agent-provider">${esc(a.provider)}</p>
                </div>
                <span class="pill ${esc(a.statusTone)}" style="margin-inline-start:auto"><span class="pill-dot"></span>${esc(a.statusLabel)}</span>
            </div>
            <p class="hub-agent-role"><strong>الدور:</strong> ${esc(a.role)}</p>
            <p class="hub-agent-meta">${esc(a.model)}</p>
            <ul class="hub-agent-caps">${a.caps.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
            <p class="hub-agent-meta">آخر نشاط: ${esc(a.lastActivity)} · ${esc(a.activity)}</p>
            <p class="hub-agent-meta">${esc(a.note)}</p>
            <div class="hub-agent-actions">
                <button type="button" class="btn btn-outline btn-sm" data-agent-config="${esc(a.id)}">تكوين</button>
                <button type="button" class="btn btn-outline btn-sm" data-agent-details="${esc(a.id)}">التفاصيل</button>
                ${a.id === 'orchestrator' ? '' : `<button type="button" class="btn btn-outline btn-sm" data-agent-rename="${esc(a.id)}">إعادة تسمية</button>`}
                <button type="button" class="btn btn-primary btn-sm" data-agent-open="${esc(a.id)}">فتح مساحة العمل</button>
            </div>
        </article>`).join('');
    const empty = realAgents.length === 0
        ? stateBlock({ text: 'لا وكلاء مسجلون بعد — سجّل أول وكيل من صفحة الوكلاء.' }) : '';
    box.innerHTML = cards + empty + agentDraftEntries(drafts).map(([key, d]) => `
        <article class="hub-agent-card" data-agent-draft="${esc(key)}">
            <div class="hub-agent-head">
                <span class="hub-agent-icon" aria-hidden="true">${esc((d.name || '?').slice(0, 1))}</span>
                <div>
                    <h3 class="hub-agent-name">${esc(d.name || 'وكيل بلا اسم')}</h3>
                    <p class="hub-agent-provider">${esc(d.provider || '—')}</p>
                </div>
                <span class="pill status-tone-warning" style="margin-inline-start:auto"><span class="pill-dot"></span>مسودة محلية</span>
            </div>
            <p class="hub-agent-role"><strong>نوع الاتصال:</strong> ${esc(d.type || '—')}</p>
            <p class="hub-agent-meta">مسودة محلية فقط — التسجيل الحي يتطلب صفاً في ai_agents عبر agent-manager.</p>
            <div class="hub-agent-actions">
                <button type="button" class="btn btn-outline btn-sm" data-agent-draft-edit="${esc(key)}">تعديل</button>
                <button type="button" class="btn btn-outline btn-sm" data-agent-draft-del="${esc(key)}">حذف</button>
            </div>
        </article>`).join('');
    $('agentCards').querySelectorAll('[data-agent-details]').forEach((b) => b.addEventListener('click', () => openAgentDetails(b.dataset.agentDetails)));
    $('agentCards').querySelectorAll('[data-agent-rename]').forEach((b) => b.addEventListener('click', () => openRenameAgentDialog(b.dataset.agentRename)));
    $('agentCards').querySelectorAll('[data-agent-config]').forEach((b) => b.addEventListener('click', () => openIntegrationWizard(b.dataset.agentConfig)));
    $('agentCards').querySelectorAll('[data-agent-open]').forEach((b) => b.addEventListener('click', () => {
        const agent = [ORCHESTRATOR_AGENT, ...realAgents].find((a) => a.id === b.dataset.agentOpen);
        if (!agent) return;
        $('composerAgent').value = agent.id;
        showSection('workspace');
        say(`فُتحت مساحة العمل — الرسائل موجَّهة إلى ${agent.name}.`);
    }));
    $('agentCards').querySelectorAll('[data-agent-draft-edit]').forEach((b) => b.addEventListener('click', () => openNewAgent(b.dataset.agentDraftEdit)));
    $('agentCards').querySelectorAll('[data-agent-draft-del]').forEach((b) => b.addEventListener('click', () => {
        delete drafts[b.dataset.agentDraftDel];
        saveLS(LS.drafts, drafts);
        renderAgents();
        renderDirectory();
        say('حُذفت مسودة الوكيل المحلية.');
    }));
}
function openAgentDetails(id) {
    const a = [ORCHESTRATOR_AGENT, ...realAgents].map(displayAgent).find((x) => x.id === id);
    if (!a) return;
    openModal({
        title: `${a.name} — التفاصيل`,
        html: `<div class="hub-form-grid">
            <p><strong>المزوّد:</strong> ${esc(a.provider)}</p>
            <p><strong>الدور:</strong> ${esc(a.role)}</p>
            <p><strong>النموذج/الاتصال:</strong> ${esc(a.model)}</p>
            <p><strong>الحالة:</strong> ${esc(a.statusLabel)}</p>
            <p><strong>القدرات:</strong> ${esc(a.caps.join('، '))}</p>
            <p><strong>آخر نشاط:</strong> ${esc(a.lastActivity)}</p>
            ${a.endpoint ? `<p><strong>نقطة النهاية:</strong> <span dir="ltr">${esc(a.endpoint)}</span></p>` : ''}
            <p class="panel-subtitle">${esc(a.note)}</p>
            <p class="panel-subtitle">مصدر البطاقة: صف ai_agents عبر agent-manager — والحالة من التوفر الحي فقط (hermes_status / mimo_status / تكامل المزوّد).</p>
        </div>`,
    });
}
/**
 * مودال إعادة تسمية وكيل — الاسم فقط، والـ slug لا يُعرض ولا يُعدَّل.
 * النجاح: يُحدَّث realAgents محليًا وتُعاد كل العروض (بطاقات/دليل/مشاركون/
 * مؤلّف/خط زمني/سطر النقاش) — والاسم الجديد يظهر فورًا لأنه يأتي من
 * AGENT_NAME المُعاد بناؤه. الفشل: نص خطأ داخل المودال نفسه (بلا say —
 * عدّاد مواقع say يبقى 64)؛ وإن ردّ الخادم «action غير معروف» فالرسالة
 * صريحة: الإجراء غير منشور بعد ويعمل بعد إعادة نشر hub-agent-runtime
 * عقب الدمج — لا نجاح وهمي أبدًا. المنسّق المحلي بلا زر (ليس صفًا).
 */
function openRenameAgentDialog(id) {
    const a = realAgents.find((x) => x.id === id || x.slug === id);
    if (!a) return;
    const modal = openModal({
        title: `إعادة تسمية «${a.name}»`,
        html: `<div class="hub-form-grid">
            <p class="panel-subtitle">الاسم الجديد يظهر في كل موضع يظهر فيه الوكيل (البطاقات، المشاركون، الخط الزمني، ذكاء الجلسة، سطر النقاش). المعرّف التقني <span dir="ltr">${esc(a.slug || a.id)}</span> لا يتغير أبدًا.</p>
            <label>الاسم الجديد
                <input type="text" class="form-control" id="renameAgentName" value="${esc(a.name)}" maxlength="100" autocomplete="off">
            </label>
            <p class="hub-secret-note" id="renameAgentError" hidden></p>
            <div class="hub-approval-actions">
                <button type="button" class="btn btn-primary btn-sm" id="renameAgentSave">حفظ الاسم</button>
                <button type="button" class="btn btn-outline btn-sm" id="renameAgentCancel">إلغاء</button>
            </div>
        </div>`,
    });
    $('renameAgentCancel').addEventListener('click', () => modal.close());
    $('renameAgentSave').addEventListener('click', async () => {
        const errEl = $('renameAgentError');
        const input = $('renameAgentName');
        const check = validateAgentName(input ? input.value : '');
        if (!check.ok) {
            if (errEl) { errEl.hidden = false; errEl.textContent = check.error; }
            return;
        }
        const res = await renameAgentOnServer({ agentKey: a.slug || a.id, newName: check.name });
        if (!res.ok) {
            if (errEl) {
                errEl.hidden = false;
                errEl.textContent = res.notDeployed
                    ? `تعذّرت إعادة التسمية: إجراء rename_agent غير منشور على الخادم بعد — أُعيد نشر hub-agent-runtime بعد الدمج ليعمل. (${res.error})`
                    : `تعذّرت إعادة التسمية: ${res.error}`;
            }
            return;
        }
        realAgents = renameAgentInList(realAgents, a.slug, res.agent.name);
        rebuildAgentNames();
        renderAgents();
        renderDirectory();
        renderParticipants();
        renderComposerTargets();
        renderFlowAgents();
        renderTimeline();
        renderDialogueStatus();
        renderSessionIntel();
        modal.close();
    });
}

/* ───────────────────────── دليل الوكلاء ───────────────────────── */
/** صف الدليل من حقول الوكيل المعيَّن نفسه — دالة خالصة (بلا نداءات). */
function agentTypeRow(a) {
    if (a.id === 'orchestrator') return { type: 'internal', typeLabel: 'داخلي', endpoint: 'محلي — داخل مدعوم', health: 'سليم (محلي)' };
    const typeByConnection = { http: 'API', cli: 'CLI', mcp: 'MCP', internal: 'داخلي' };
    const typeLabel = typeByConnection[a.connectionType] || 'API';
    return {
        type: typeLabel.toLowerCase(),
        typeLabel,
        endpoint: a.endpoint || (a.id === 'mimo' ? 'جسر جلسات المالك — بلا مزوّد مباشر' : '— يتطلب إعداد تكامل'),
        health: a.statusLabel || 'غير متصل',
    };
}
function renderDirectory() {
    const q = ($('directorySearch').value || '').trim();
    const type = $('directoryTypeFilter').value || '';
    const draftRows = agentDraftEntries(drafts).map(([key, d]) => ({
        id: key, name: d.name || 'وكيل بلا اسم', provider: d.provider || '—',
        type: d.type || 'api',
        typeLabel: ({ api: 'API', cli: 'CLI', mcp: 'MCP', internal: 'داخلي', browser: 'متصفح' })[d.type] || d.type || '—',
        endpoint: 'مسودة محلية — بلا نقطة نهاية', caps: [],
        statusTone: 'status-tone-warning', statusLabel: 'مسودة محلية',
    }));
    const box = $('directoryTable');
    if (!box) return;
    if (agentsAvailable === null) {
        box.innerHTML = '<div class="skeleton skeleton-card"></div>';
        return;
    }
    if (agentsAvailable === false) {
        box.innerHTML = stateBlock({ text: `تعذّر تحميل الوكلاء — ${agentsError} تحقق من نشر agent-manager وصلاحية الإدارة.` });
        return;
    }
    const rows = [ORCHESTRATOR_AGENT, ...realAgents].map((a) => ({ ...displayAgent(a), ...agentTypeRow(displayAgent(a)) })).concat(draftRows)
        .filter((r) => (!q || `${r.name} ${r.provider}`.includes(q)) && (!type || r.type === type));
    box.innerHTML = table(
        ['الوكيل', 'المزوّد', 'نوع الاتصال', 'نقطة النهاية', 'القدرات', 'الصلاحيات', 'الوصول للسياق', 'حدود التنفيذ', 'الحالة الصحية'],
        rows,
        (r) => `<tr>
            <td><strong>${esc(r.name)}</strong></td>
            <td>${esc(r.provider)}</td>
            <td>${esc(r.typeLabel)}</td>
            <td dir="ltr" style="text-align:right">${esc(r.endpoint)}</td>
            <td>${esc(r.caps.join('، '))}</td>
            <td>${r.id === 'orchestrator' ? 'توجيه ومراقبة فقط — بلا تنفيذ حساس' : 'بلا صلاحيات تنفيذ حتى التكوين'}</td>
            <td>${r.id === 'orchestrator' ? 'سياق الجلسة' : 'يُحدَّد عند التكوين'}</td>
            <td>${r.id === 'orchestrator' ? 'محلي' : '—'}</td>
            <td><span class="pill ${esc(r.statusTone)}">${esc(r.statusLabel)}</span></td>
        </tr>`,
        { empty: realAgents.length === 0 ? 'لا وكلاء مسجلون بعد — سجّل أول وكيل من صفحة الوكلاء.' : 'لا وكلاء مطابقون للبحث. جرّب كلمة أخرى أو ألغِ فلتر النوع.' },
    );
}

/* ───────────────────────── مساحة التعاون ───────────────────────── */
const MSG_TYPE_LABEL = { normal: 'رد عادي', assignment: 'إسناد مهمة', completion: 'إكمال مهمة', code: 'مقترح كود', review: 'مراجعة', conflict: 'خلاف', approval: 'طلب موافقة', system: 'إشعار نظام', error: 'خطأ تنفيذ', delegation: 'ميمو → Hermes (تفويض)', 'delegation-result': 'Hermes → ميمو (نتيجة)', 'delegation-error': 'Hermes → ميمو (فشل)', followup: 'ميمو (متابعة)' };
function renderParticipants() {
    $('participantsList').innerHTML = [ORCHESTRATOR_AGENT, ...realAgents].map((a) => displayAgent(a)).map((a) => `
        <li class="hub-participant ${a.status === 'local' ? 'is-online' : ''}">
            <span class="hub-dot" aria-hidden="true"></span>
            <span class="hub-participant-main"><strong>${esc(a.name)}</strong> <small>${esc(a.role)} · ${esc(a.activity)}</small></span>
            ${a.id === 'orchestrator' ? '' : `<button type="button" class="btn btn-outline btn-sm hub-rename-btn" data-participant-rename="${esc(a.id)}" title="إعادة تسمية الوكيل">تسمية</button>`}
        </li>`).join('') + `
        <li class="hub-participant is-online">
            <span class="hub-dot" aria-hidden="true"></span>
            <span><strong>أنت (المالك)</strong> <small>مشرف الجلسة · متصل</small></span>
        </li>`;
    $('participantsList').querySelectorAll('[data-participant-rename]').forEach((b) => b.addEventListener('click', () => openRenameAgentDialog(b.dataset.participantRename)));
}
function renderTimeline() {
    if (!messages.length) {
        $('timeline').innerHTML = stateBlock({ text: 'لا رسائل بعد في هذه الجلسة — اكتب رسالتك في المؤلّف أدناه، وسيرد الوكيل المتاح فعلًا من الخادم.' });
        return;
    }
    $('timeline').innerHTML = messages.map((m) => {
        const fromName = m.from === 'human' ? 'أنت (المالك)' : (AGENT_NAME[m.from] || m.from);
        return `<article class="hub-msg hub-msg--${esc(m.from)} ${m.type === 'conflict' ? 'hub-msg--conflict' : ''} ${m.type === 'approval' ? 'hub-msg--approval' : ''} ${m.type === 'error' || m.type === 'delegation-error' ? 'hub-msg--error' : ''}">
            <div class="hub-msg-head">
                <strong>${esc(fromName)}</strong>
                <span class="pill status-neutral">${esc(MSG_TYPE_LABEL[m.type] || m.type)}</span>
                ${m.taskId ? `<span class="hub-msg-task">${esc(m.taskId)}</span>` : ''}
                <time>${esc(m.at)}</time>
            </div>
            <p>${esc(m.text)}</p>
            ${m.detail ? `<details class="hub-msg-detail"><summary>تفاصيل تقنية</summary><p>${esc(m.detail)}</p></details>` : ''}
            <div class="hub-msg-actions">
                <button type="button" class="btn btn-outline btn-sm" data-reply="${esc(m.id)}" data-reply-from="${esc(m.from)}">رد على ${esc(fromName)}</button>
            </div>
        </article>`;
    }).join('');
    $('timeline').scrollTop = $('timeline').scrollHeight;
    $('timeline').querySelectorAll('[data-reply]').forEach((b) => b.addEventListener('click', () => {
        replyTo = b.dataset.reply;
        if (b.dataset.replyFrom !== 'human') $('composerAgent').value = b.dataset.replyFrom;
        const name = b.dataset.replyFrom === 'human' ? 'المالك' : (AGENT_NAME[b.dataset.replyFrom] || '');
        $('replyHint').hidden = false;
        $('replyHint').textContent = `ترد على رسالة من ${name} — ألغِ الرد من زر الإغلاق في الرسالة نفسها أو بإفراغ الحقل.`;
        $('composerText').focus();
    }));
}
function pushMessage(from, type, text, taskId = '', detail = '') {
    const m = { id: `m${msgSeq++}`, from, type, taskId, at: nowStamp(), text, ...(detail ? { detail } : {}) };
    messages.push(m);
    renderTimeline();
    return m;
}
/** خريطة وكيل المحادثة ← تكامل المزوّد (مطابقة HUB_PROVIDER_AGENTS في runtime-core.js). */
function chatAgentIntegrationId(target) {
    return { chatgpt: 'openai', muse: 'muse', claude: 'anthropic' }[target] || null;
}
/**
 * توفر هدف المحادثة للتنفيذ الحي — دالة خالصة (بلا نداءات).
 * - '' أو 'orchestrator' → محلي (المنسّق ينسّق فقط؛ الخادم يرفض تنفيذه عبر مزوّد).
 * - 'hermes-agent' → حي iff hermesCardStatus يقول 'local' (صحة + مفتاح)؛
 *   وhermesStatus null تعني «غير معروف» (يُحدَّث قبل القرار، لا يُفترَض).
 * - 'mimo' → حي iff mimoStatus.available===true (إجراء mimo_status)؛
 *   وmimoStatus null تعني «غير معروف» (يُحدَّث مرة واحدة قبل القرار).
 * - مزودون (chatgpt/muse/claude) → حي iff التكامل نشط في قائمة
 *   التكاملات الحقيقية (list_integrations) أو مؤشر خادم محفوظ في المسودات
 *   (drafts.<integration>.server.integration_id)؛ بلا أي منهما → غير مُكوَّن.
 */
/**
 * توفر ميمو للتنفيذ الحي — دالة خالصة (بلا نداءات).
 * mimoStatus null تعني «غير معروف» (يُحدَّث قبل القرار، لا يُفترَض)؛
 * available===true وحدها تعني حيًا — أي قيمة أخرى تعني غير متاح.
 */
function mimoAvailability(mimoStatus) {
    if (!mimoStatus || typeof mimoStatus !== 'object') return { live: false, reason: 'mimo-unknown' };
    if (mimoStatus.available === true) return { live: true, reason: 'live' };
    return { live: false, reason: 'mimo-unavailable' };
}
function chatTargetAvailability(target, { hermesStatus, drafts, mimoStatus, integrations }) {
    if (!target || target === 'orchestrator') return { live: false, reason: 'local-orchestrator' };
    if (target === 'mimo') return mimoAvailability(mimoStatus);
    if (target === 'hermes-agent') {
        if (!hermesStatus || typeof hermesStatus !== 'object') return { live: false, reason: 'hermes-unknown' };
        const st = hermesCardStatus(hermesStatus);
        if (st.status === 'local') return { live: true, reason: 'live' };
        if (hermesStatus.available === false) return { live: false, reason: 'hermes-unregistered' };
        if (!hermesStatus.agent || hermesStatus.agent.has_key !== true) return { live: false, reason: 'hermes-no-key' };
        return { live: false, reason: 'hermes-down' };
    }
    const integrationId = chatAgentIntegrationId(target);
    if (!integrationId) return { live: false, reason: 'local-unknown-target' };
    if (integrationIsLive(integrations, integrationId)) return { live: true, reason: 'live' };
    const server = drafts && drafts[integrationId] ? drafts[integrationId].server : null;
    if (server && server.integration_id) return { live: true, reason: 'live' };
    return { live: false, reason: 'provider-not-configured' };
}
/** جسم مهمة خادم لرسالة محادثة: العنوان أول 120 محرفًا، الوصف النص الكامل. */
function buildChatTaskBody({ text, targetKey, nonce, sessionId }) {
    return {
        title: String(text || '').slice(0, 120),
        description: String(text || ''),
        agents: [{ agent_key: targetKey, role: 'assignee' }],
        strategy: 'direct',
        priority: 'medium',
        ...(sessionId ? { session_id: sessionId } : {}),
        idempotency_key: `chat:${nonce}`,
    };
}
/* ───────────────────────── عرض أخطاء نظيف — لا نص خام كعنوان ─────────────────────────
 * المشكلة (موثقة في DIALOGUE_MODE_DECISION.md §1): نص خطأ المزوّد الخام يصل
 * إلى الخط الزمني عنوانًا — مثل `https://router.bynara.id/v1/chat/completions —
 * كود 403: telegram_required: Join the required Telegram group/channel and relink
 * at /settings to continue. — …` من تكامل ChatGPT عبر موجّه bynara. السلسلة:
 * ai-gateway يركّب النص الخام في رسالة الخطأ، وhub-runtime يسجّل الكود
 * 'unknown' (لا نمط لـ telegram_required في المصنّفين)، والواجهة تتجاهل
 * failure_code وتعرض النص حرفيًا. الحل هنا في الواجهة: تعيين النص الخام إلى
 * عنوان عربي قصير + إجراء مطلوب، والنص الخام يبقى تفصيلًا تقنيًا مطويًا فقط.
 * دالتان خالصتان قابلتان للاختبار.
 */
/** هل يبدو النص خرج مزوّد خامًا (URL أو «كود NNN» أو رمز snake_case)؟ */
function looksRawProviderError(text) {
    const s = typeof text === 'string' ? text : '';
    if (!s.trim()) return false;
    if (/https?:\/\//.test(s)) return true;
    if (/كود\s*\d{3}/.test(s)) return true;
    if (/[a-z]{3,}_[a-z]{2,}/.test(s)) return true;
    return false;
}
/**
 * تعيين خطأ تنفيذ إلى عرض نظيف — دالة خالصة.
 * يعيد {kind, headline, action, detail, mapped}: headline عنوان عربي قصير،
 * وaction ما يجب فعله، وdetail النص الخام (حتى 500 حرف) للتفاصيل المطوية.
 * الترتيب مقصود: الأنماط الأخصّ أولًا (telegram_required قبل 403 العام)؛
 * ونص عربي نظيف أصلًا (أخطاء البنية التحتية) يمرّ كما هو بلا تعيين.
 */
function describeProviderError(raw, { agentKey, failureCode } = {}) {
    const original = typeof raw === 'string' ? raw : (raw == null ? '' : String(raw));
    const detail = original.slice(0, 500);
    const low = original.toLowerCase();
    const code = typeof failureCode === 'string' ? failureCode : '';
    const agentName = (typeof AGENT_NAME !== 'undefined' && AGENT_NAME && AGENT_NAME[agentKey]) || agentKey || 'الوكيل';
    const telegramAction = 'انضمّ إلى مجموعة/قناة Telegram المطلوبة ثم أعد الربط من /settings في خدمة النماذج (خارج مدعوم)، أو بدّل مسار النموذج إلى المزوّد الرسمي.';
    if (/telegram_required/.test(low)) {
        return { kind: 'telegram_required', headline: `توقّف مسار ${agentName}: خدمة النماذج تطلب الانضمام إلى مجموعة/قناة Telegram وإعادة الربط.`, action: telegramAction, detail, mapped: true };
    }
    if (/insufficient_quota|credit_balance_exhausted|insufficient.*credit|quota exceeded|quota_exceeded|no credit|out of credit/.test(low) || code === 'quota') {
        return { kind: 'quota', headline: 'نفد رصيد المزوّد.', action: 'أضف رصيدًا من لوحة المزوّد ثم أعد المحاولة.', detail, mapped: true };
    }
    if (/rate.?limit|too many requests/.test(low) || /429/.test(low) || code === 'rate_limit') {
        return { kind: 'rate_limit', headline: 'تجاوز حدّ المعدّل لدى المزوّد.', action: 'انتظر قليلًا ثم أعد المحاولة.', detail, mapped: true };
    }
    if (/invalid.*(key|token|api|auth)|unauthorized|incorrect api key|authentication/.test(low) || code === 'invalid_credentials') {
        return { kind: 'invalid_credentials', headline: 'المفتاح مرفوض.', action: 'تحقّق من المفتاح المحفوظ في إعدادات الربط.', detail, mapped: true };
    }
    if (/forbidden|permission|not allowed|access denied/.test(low) || /403/.test(low) || code === 'permissions') {
        return { kind: 'permissions', headline: 'رفض المزوّد الطلب.', action: 'تحقّق من صلاحية المفتاح وإعدادات الربط.', detail, mapped: true };
    }
    if (/model.*not (found|exist)|unknown model|unsupported.*model|model_not_found/.test(low) || code === 'unsupported_model') {
        return { kind: 'unsupported_model', headline: 'النموذج غير متاح لدى المزوّد.', action: 'اختر نموذجًا آخر من إعدادات الوكيل.', detail, mapped: true };
    }
    if (/timeout|timed out|abort|deadline exceeded/.test(low) || code === 'timeout') {
        return { kind: 'timeout', headline: 'انتهت المهلة دون رد.', action: 'أعد المحاولة.', detail, mapped: true };
    }
    if (/fetch failed|network|econnrefused|enotfound|dns|socket|connection/.test(low) || code === 'network' || code === 'provider_down') {
        return { kind: 'network', headline: 'تعذّر الوصول إلى المزوّد.', action: 'تحقّق من الشبكة ونقطة النهاية ثم أعد المحاولة.', detail, mapped: true };
    }
    if (/budget_exceeded|تجاوز حد الميزانية/.test(original) || code === 'budget_exceeded') {
        return { kind: 'budget_exceeded', headline: 'تجاوز حد الميزانية.', action: 'ارفع الحد أو انتظر النافذة التالية.', detail, mapped: true };
    }
    if (looksRawProviderError(original)) {
        return { kind: 'unknown', headline: 'تعذّر التنفيذ — خطأ من المزوّد.', action: 'أعد المحاولة، وإن تكرر راجع سجل التنفيذ.', detail, mapped: true };
    }
    return { kind: 'passthrough', headline: original.slice(0, 200) || 'خطأ غير معروف.', action: '', detail, mapped: false };
}
/**
 * تعيين نتيجة execute إلى قرار عرض — دالة خالصة.
 * reply → رد حقيقي؛ waiting_for_approval أو خطأ يحوي «موافقة» → موافقة؛
 * غير ذلك → خطأ بعنوان نظيف (describeProviderError) + إجراء + تفصيل خام
 * مطوي — لا نص خام كعنوان أبدًا. رد فارغ = خطأ، لا رسالة مزيّفة.
 */
function chatResultFromExecute({ data, error }) {
    if (error) {
        const msg = String(error);
        if (msg.includes('موافقة')) return { kind: 'approval', message: msg };
        const mapped = describeProviderError(msg, { failureCode: data && typeof data.failure_code === 'string' ? data.failure_code : '' });
        return { kind: 'error', message: mapped.headline, action: mapped.action, detail: mapped.detail, failureCode: data && typeof data.failure_code === 'string' ? data.failure_code : '', errorKind: mapped.kind };
    }
    if (!data || typeof data !== 'object') return { kind: 'error', message: 'رد غير متوقع من الخادم.', action: '', detail: '', failureCode: '', errorKind: 'unknown' };
    if (data.status === 'waiting_for_approval') return { kind: 'approval', message: 'المهمة بانتظار موافقة بشرية.', taskId: data.task_id || null };
    const reply = typeof data.reply === 'string' ? data.reply : '';
    if (!reply.trim()) return { kind: 'error', message: 'وصل رد فارغ من الخادم — لم تُعرض أي إجابة.', action: '', detail: '', failureCode: '', errorKind: 'unknown', taskId: data.task_id || null };
    return { kind: 'reply', reply, taskId: data.task_id || null, status: data.status || null, usage: data.usage || null, latencyMs: data.latency_ms ?? null, model: data.model || null, provider: data.provider || null };
}
/* ───────────────────────── المحادثة المشتركة — خيط واحد على الخادم ─────────────────────────
 * جلسة تعاون حقيقية واحدة (ai_collaboration_sessions) خلف محادثة مساحة
 * العمل: كل رسالة مالك ووكلاء تُسجَّل فيها عبر send_message، فالخيط
 * واحد يراه الجميع — لا خيوط منفصلة لكل وكيل. الدوال هنا خالصة وقابلة
 * للاستخراج والاختبار؛ والنداءات في دوال الجلسة أدناه.
 */
/** مفاتيح الواجهة ← مفاتيح الخادم (mimo وحده بلا صف — مفتاحه muse-assistant). */
function sharedServerKey(key) {
    return key === 'mimo' ? 'muse-assistant' : key;
}
/** أهداف المروحة — كل من يمكنه التنفيذ الحي فعلًا؛ المنسّق ليس منفّذًا. */
const SHARED_FANOUT_KEYS = ['hermes-agent', 'mimo', 'chatgpt', 'muse', 'claude'];
/**
 * مجموعة مروحة «كل المشاركين» — دالة خالصة.
 * live: المتاحون فعلًا الآن؛ unavailable: الباقون مع سبب كل منهم (من
 * chatTargetAvailability نفسها التي تقرأها لوحة المشاركين — فلا تناقض
 * بين العرض والسلوك أبدًا).
 */
function sharedFanOutTargets({ hermesStatus, drafts, mimoStatus, integrations } = {}) {
    const live = [];
    const unavailable = [];
    for (const key of SHARED_FANOUT_KEYS) {
        const check = chatTargetAvailability(key, { hermesStatus, drafts, mimoStatus, integrations });
        if (check.live) live.push(key);
        else unavailable.push({ key, reason: check.reason });
    }
    return { live, unavailable };
}
/** تسميات أسباب عدم التوفر — لملاحظة صادقة تسمّي كل وكيل وسببه. */
const SHARED_UNAVAILABLE_REASON_LABEL = {
    'hermes-unknown': 'تعذّر التحقق من توفره',
    'hermes-unregistered': 'غير مسجّل في سجل الوكلاء',
    'hermes-no-key': 'بلا مفتاح محفوظ',
    'hermes-down': 'متعذّر الوصول إليه الآن',
    'mimo-unknown': 'تعذّر التحقق من التفعيل',
    'mimo-unavailable': 'حساب المالك غير مفعّل لخدمة ميمو',
    'provider-not-configured': 'غير مُكوَّن بعد',
    'local-orchestrator': 'المنسّق لا ينفّذ عبر مزوّد',
    'local-unknown-target': 'هدف غير معروف',
};
/**
 * ملاحظة «لا يوجد وكيل متاح» الصادقة — تسمّي كل وكيل وسببه؛ لا تظهر إلا
 * بعد فحص حقيقي وجد المجموعة فارغة (انظر القرار — بلا أي ادعاء كاذب).
 */
function sharedUnavailableNote(unavailable, names) {
    const labelMap = names || { 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي', chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' };
    const list = (Array.isArray(unavailable) ? unavailable : []).map(({ key, reason }) =>
        `${labelMap[key] || key}: ${SHARED_UNAVAILABLE_REASON_LABEL[reason] || reason || 'غير متاح'}`).join('؛ ');
    return `لا يوجد وكيل متاح للرد الآن — ${list || 'لم يُفحَص أي وكيل'}. لم تُرسَل الرسالة إلى أي وكيل.`;
}
/**
 * موجه التنفيذ بسياق الخيط المشترك — دالة خالصة.
 * آخر 10 رسائل ذات محتوى (بلا ملاحظات نظام) + الرسالة الجديدة؛ والخيط
 * الفارغ يعيد النص كما هو. النص المسجَّل في المغلفات هو نص المالك الأصلي
 * لا هذا الموجه الموسَّع.
 */
function buildThreadContextPrompt({ text, thread, limit, names } = {}) {
    const raw = String(text || '');
    const rows = (Array.isArray(thread) ? thread : []).filter((m) =>
        m && typeof m.text === 'string' && m.text.trim()
        && ['normal', 'delegation-result', 'followup'].includes(m.type));
    const take = rows.slice(-(typeof limit === 'number' ? limit : 10));
    if (!take.length) return raw;
    const labelMap = names || { human: 'أنت (المالك)', 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي', 'muse-assistant': 'ميمو — المساعد الداخلي', chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' };
    const lines = take.map((m) => `${labelMap[m.from] || m.from}: ${String(m.text).slice(0, 500)}`);
    return `سياق المحادثة المشتركة في مساحة التعاون (الرسائل السابقة — اقرأها قبل الرد، فالمشاركون الآخرون يرونها أيضًا):\n${lines.join('\n')}\n\nالرسالة الجديدة من المالك:\n${raw}`;
}
/** مغلف send_message لرسالة المالك — المرسل المنسّق نيابة عن المالك. */
function buildSharedOwnerEnvelope({ sessionId, recipientKey, text, nonce } = {}) {
    const serverKey = sharedServerKey(recipientKey);
    return {
        session_id: sessionId,
        sender_agent_key: 'orchestrator',
        recipient_agent_key: serverKey,
        message_type: 'agent.message',
        payload: { text: String(text || '') },
        correlation_id: `chat:${nonce}:${serverKey}`,
    };
}
/** مغلف send_message لرد وكيل — المرسل الوكيل، والمستلم المنسّق. */
function buildSharedReplyEnvelope({ sessionId, senderKey, taskId, text, nonce } = {}) {
    return {
        session_id: sessionId,
        sender_agent_key: sharedServerKey(senderKey),
        recipient_agent_key: 'orchestrator',
        message_type: 'agent.result',
        payload: { text: String(text || '') },
        ...(taskId ? { task_id: taskId } : {}),
        correlation_id: `chat:${nonce}:result`,
    };
}
/**
 * ترجمة مغلف list_messages إلى رسالة خط زمني — دالة خالصة.
 * المرسل orchestrator هو المالك (الـ Hub يرسل باسمه)؛ والنص من payload.text.
 */
function mapSessionEnvelopeToMessage(env) {
    if (!env || typeof env !== 'object') return null;
    const senderKey = env.sender_agent_key || '';
    const from = senderKey === 'orchestrator' ? 'human' : (senderKey === 'muse-assistant' ? 'mimo' : senderKey);
    const text = (env.payload && typeof env.payload.text === 'string' && env.payload.text)
        || (typeof env.content === 'string' ? env.content : '') || '';
    const type = env.message_type === 'agent.delegation' ? 'delegation' : 'normal';
    const at = typeof env.created_at === 'string' ? env.created_at.slice(0, 16).replace('T', ' ') : '';
    return { from, type, text, taskId: env.task_id || '', at };
}
/* ── تصدير المحادثة — دوال خالصة + تنزيل من الخيط الحقيقي ──
 * المصدر الوحيد هو list_messages للجلسة الحالية على الخادم (الخيط المشترك
 * نفسه الذي تراه كل الأطراف) — لا الحالة المحلية وحدها؛ وفشل list_messages
 * يعني لا ملف إطلاقًا بملاحظة صادقة. الملف يحمل معرّف الجلسة والتاريخ.
 */
/** اسم ملف التصدير — يعرّف الجلسة والتاريخ: agent-hub-session-<8>-<YYYYMMDD-HHmm>.md/json */
function conversationExportFilename(sessionId, format, now) {
    const d = now instanceof Date ? now : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const short = String(sessionId || 'session').slice(0, 8);
    return `agent-hub-session-${short}-${stamp}.${format === 'json' ? 'json' : 'md'}`;
}
/** تنسيق الخيط كـ Markdown — المتحدث + الوقت + الترتيب كما في الخيط. */
function buildConversationExportMarkdown({ sessionId, sessionTitle, messages, names } = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const labelMap = names || {};
    const lines = [];
    lines.push(`# ${sessionTitle || 'محادثة مساحة التعاون'}`);
    lines.push('');
    lines.push(`- معرّف الجلسة: ${sessionId || '—'}`);
    lines.push(`- عدد الرسائل: ${list.length}`);
    lines.push(`- صُدّرت: ${new Date().toISOString()}`);
    lines.push('');
    list.forEach((m, i) => {
        const speaker = m.from === 'human' ? 'أنت (المالك)' : (labelMap[m.from] || m.from || '—');
        lines.push(`## ${i + 1}. ${speaker}${m.at ? ` — ${m.at}` : ''}`);
        lines.push('');
        lines.push(String(m.text || ''));
        lines.push('');
    });
    if (!list.length) lines.push('_لا رسائل في هذه الجلسة بعد._');
    return lines.join('\n');
}
/** تنسيق الخيط كـ JSON — نفس الرسائل والترتيب، بهيكل آلي. */
function buildConversationExportJson({ sessionId, sessionTitle, messages, names } = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const labelMap = names || {};
    return JSON.stringify({
        session_id: sessionId || null,
        session_title: sessionTitle || 'محادثة مساحة التعاون',
        exported_at: new Date().toISOString(),
        message_count: list.length,
        messages: list.map((m, i) => ({
            index: i + 1,
            from: m.from || '',
            speaker: m.from === 'human' ? 'أنت (المالك)' : (labelMap[m.from] || m.from || ''),
            type: m.type || 'normal',
            task_id: m.taskId || null,
            at: m.at || '',
            text: m.text || '',
        })),
    }, null, 2);
}
/** تنزيل نص كملف من المتصفح — بلا خادم وسيط. */
function downloadTextFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
}
/**
 * تصدير خيط الجلسة الحالية من الخادم — يعيد {ok, filename, messageCount}
 * أو {ok:false, reason:'no-session'|'server', error}. بلا جلسة مفتوحة لا
 * ملف؛ وفشل list_messages لا ملف أيضًا (لا تصدير محلي صامت).
 */
async function exportWorkspaceConversation(format, { callRuntime } = {}) {
    const runtime = callRuntime || callHubRuntime;
    const session = (workspaceSession && workspaceSession.id) ? workspaceSession : workspaceSessionFromStore();
    if (!session || !session.id) return { ok: false, reason: 'no-session' };
    let rows;
    try {
        const r = await runtime(buildRuntimeBody('list_messages', { session_id: session.id }));
        if (r.error || !r.data) throw new Error(runtimeErrorNote(r.error) || 'تعذّر تحميل رسائل الجلسة.');
        rows = Array.isArray(r.data.messages) ? r.data.messages : [];
    } catch (e) {
        return { ok: false, reason: 'server', error: e?.message || 'خطأ غير معروف.' };
    }
    const mapped = rows.map(mapSessionEnvelopeToMessage)
        .filter((m) => m && m.text && String(m.text).trim())
        .map((m) => ({ from: m.from, type: m.type, taskId: m.taskId || '', at: m.at || '', text: m.text }));
    const meta = { sessionId: session.id, sessionTitle: session.title || 'محادثة مساحة التعاون', messages: mapped, names: AGENT_NAME };
    const fmt = format === 'json' ? 'json' : 'md';
    const filename = conversationExportFilename(session.id, fmt);
    const content = fmt === 'json' ? buildConversationExportJson(meta) : buildConversationExportMarkdown(meta);
    downloadTextFile(filename, content, fmt === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8');
    return { ok: true, filename, messageCount: mapped.length, format: fmt };
}
/** معالج زرّي التصدير — النتيجة ملاحظة نظام في الخط الزمني (بلا say). */
async function onExportConversation(format) {
    const res = await exportWorkspaceConversation(format);
    if (res.ok) {
        pushMessage('orchestrator', 'system', `صُدّرت المحادثة (${res.messageCount} رسالة) إلى ملف ${res.filename}.`);
    } else if (res.reason === 'no-session') {
        pushMessage('orchestrator', 'system', 'لا جلسة محادثة مفتوحة بعد — لا شيء لتصديره. ابدأ محادثة أولاً.');
    } else {
        pushMessage('orchestrator', 'system', `تعذّر تصدير المحادثة من الخادم: ${res.error || 'خطأ غير معروف.'} لم يُنزَّل أي ملف.`);
    }
    renderTimeline();
}
/** عدّادات لوحة «ذكاء الجلسة» — مقتصرة على مهام الجلسة وموافقاتها. */
function sessionIntelCounts({ tasks, approvals, sessionId } = {}) {
    const TERMINAL = ['completed', 'failed', 'cancelled', 'dead_letter'];
    const list = Array.isArray(tasks) ? tasks : [];
    const sessionTasks = sessionId ? list.filter((t) => t && t.session_id === sessionId) : list;
    const activeTasks = sessionTasks.filter((t) => !TERMINAL.includes(t.status)).length;
    const ids = new Set(sessionTasks.map((t) => t.id));
    const pendingApprovals = (Array.isArray(approvals) ? approvals : []).filter((a) =>
        a && a.status === 'pending' && (!sessionId || (a.task_id && ids.has(a.task_id)))).length;
    return { activeTasks, pendingApprovals };
}
/** عنوان جلسة مساحة العمل من أول رسالة (حتى 120 حرفًا). */
function workspaceSessionTitle(text) {
    const t = String(text || '').trim();
    return t ? t.slice(0, 120) : 'محادثة مساحة التعاون';
}
/**
 * إرسال رسالة محادثة إلى الخادم: create_task ثم execute — بلا عرض هنا.
 * الحقن للاختبار فقط: callRuntime افتراضيًا callHubRuntime، وgetAvailability
 * افتراضيًا chatTargetAvailability بالحالة الحية، وrefreshHermes افتراضيًا
 * loadHermesStatus وrefreshMimo افتراضيًا loadMimoStatus. يعيد
 * {kind:'local'|'reply'|'approval'|'error', ...}، ولا يعيد محاولة تلقائيًا
 * أبدًا. هدف 'mimo' يتفرع إلى runMimoLoop (يعيد 'done'|'timeout'|'error')
 * مع أحداثه عبر onMimoProgress.
 */
async function runChatSend({ text, targetKey, nonce, callRuntime, getAvailability, refreshHermes, refreshMimo, onMimoProgress, sb, getOwnerId, sleep, sessionId, thread }) {
    const runtime = callRuntime || callHubRuntime;
    const avail = getAvailability || ((t) => chatTargetAvailability(t, { hermesStatus, drafts, mimoStatus, integrations: serverIntegrations }));
    let check = avail(targetKey);
    if (!check.live && check.reason === 'hermes-unknown') {
        const refresh = refreshHermes || loadHermesStatus;
        try { await refresh(); } catch (e) { /* فشل التحديث = يبقى غير معروف */ }
        check = avail(targetKey);
    }
    if (!check.live && check.reason === 'mimo-unknown') {
        const refresh = refreshMimo || loadMimoStatus;
        try { await refresh(); } catch (e) { /* فشل التحديث = يبقى غير معروف */ }
        check = avail(targetKey);
    }
    if (!check.live) return { kind: 'local', reason: check.reason };
    // سياق الخيط المشترك في الموجه — ليرى الوكيل ما قاله الآخرون قبله
    // (execute لا يحقن سجل الجلسة). النص المسجَّل في المغلفات هو نص المالك
    // الأصلي لا هذا الموجه الموسَّع.
    const execText = buildThreadContextPrompt({ text, thread, names: AGENT_NAME });
    if (targetKey === 'mimo') {
        return runMimoLoop({ text, bridgeText: execText, nonce, sb, callRuntime: runtime, sleep, getOwnerId, onProgress: onMimoProgress, taskSessionId: sessionId });
    }
    const body = buildChatTaskBody({ text, targetKey, nonce, sessionId });
    const created = await runtime(buildRuntimeBody('create_task', body));
    if (created.error || !created.data?.task?.id) {
        return { kind: 'error', message: `تعذّر إنشاء مهمة الخادم: ${runtimeErrorNote(created.error) || 'خطأ غير معروف.'}` };
    }
    const taskId = created.data.task.id;
    const exec = await runtime(buildRuntimeBody('execute', { task_id: taskId, prompt: execText }));
    const outcome = chatResultFromExecute({ data: exec.data, error: exec.error });
    return { ...outcome, taskId };
}
/* ── جلسة مساحة العمل المشتركة: فتح/استئناف/تسجيل/لوحة الذكاء ──
 * الخيط الواحد على الخادم. الفشل في أي خطوة هنا صادق ومحلي — لا جلسة
 * وهمية ولا رسالة مزيّفة. كل التسجيلات best-effort بعد وصول الرد؛
 * والملاحظات النظامية محلية فقط لا تُسجَّل.
 */
/** قراءة جلسة مساحة العمل المحفوظة (JSON) — بلا رمي أبدًا. */
function workspaceSessionFromStore(store) {
    let raw = null;
    try { raw = store ? store.get(WORKSPACE_SESSION_KEY) : (typeof localStorage !== 'undefined' ? localStorage.getItem(WORKSPACE_SESSION_KEY) : null); } catch (e) { raw = null; }
    if (!raw) return null;
    try { const v = JSON.parse(raw); return v && typeof v.id === 'string' && v.id ? v : null; } catch (e) { return null; }
}
/** حفظ جلسة مساحة العمل محليًا (مرجع خادمي لمالك واحد). */
function saveWorkspaceSession(session, store) {
    if (!session || !session.id) return;
    try {
        const v = JSON.stringify({ id: session.id, title: session.title || '', mode: session.mode || 'direct', participants: session.participants || [] });
        if (store) store.set(WORKSPACE_SESSION_KEY, v); else if (typeof localStorage !== 'undefined') localStorage.setItem(WORKSPACE_SESSION_KEY, v);
    } catch (e) { /* تجاهل */ }
}
/** مسح مرجع جلسة مساحة العمل المحفوظ (جلسة منتهية/محذوفة على الخادم). */
function clearWorkspaceSession(store) {
    try { if (store) store.delete(WORKSPACE_SESSION_KEY); else if (typeof localStorage !== 'undefined') localStorage.removeItem(WORKSPACE_SESSION_KEY); } catch (e) { /* تجاهل */ }
}
/**
 * فتح جلسة مساحة العمل (أو إعادة استخدام المحفوظة): تُنشأ عبر
 * create_session بمشاركيها المتاحين فعلًا — المنسّق يضيفه الخادم.
 * الفشل يرمي — والمتصل يعرضه بصراحة بلا إرسال.
 */
async function ensureWorkspaceSession({ text, callRuntime, getAvailability, store } = {}) {
    if (workspaceSession && workspaceSession.id) return workspaceSession;
    const cached = workspaceSessionFromStore(store);
    if (cached) { workspaceSession = cached; return workspaceSession; }
    const runtime = callRuntime || callHubRuntime;
    const targets = getAvailability ? getAvailability() : sharedFanOutTargets({ hermesStatus, drafts, mimoStatus, integrations: serverIntegrations });
    const participantKeys = [...new Set((targets.live || []).map(sharedServerKey))];
    const title = workspaceSessionTitle(text);
    const res = await runtime(buildRuntimeBody('create_session', {
        title, mode: isValidMode(mode) ? mode : 'direct',
        agents: participantKeys.map((k) => ({ agent_key: k })),
    }));
    if (res.error || !res.data?.session?.id) throw new Error(`تعذّر فتح جلسة المحادثة المشتركة: ${runtimeErrorNote(res.error) || 'خطأ غير معروف.'}`);
    workspaceSession = { id: res.data.session.id, title, mode: res.data.session.mode || mode, participants: participantKeys };
    saveWorkspaceSession(workspaceSession, store);
    renderSessionIntel();
    return workspaceSession;
}
/**
 * تسجيل رسالة المالك في الخيط المشترك — مغلف agent.message واحد لكل وكيل
 * مستلم متاح. best-effort: يعيد {recorded, failed} ولا يرمي أبدًا.
 */
async function recordSharedOwnerMessage({ sessionId, recipientKeys, text, nonce, callRuntime } = {}) {
    const runtime = callRuntime || callHubRuntime;
    const recorded = [];
    const failed = [];
    for (const key of recipientKeys || []) {
        try {
            const r = await runtime(buildRuntimeBody('send_message', buildSharedOwnerEnvelope({ sessionId, recipientKey: key, text, nonce })));
            if (r && r.error) failed.push(key); else recorded.push(key);
        } catch (e) { failed.push(key); }
    }
    return { recorded, failed };
}
/**
 * تسجيل رد وكيل في الخيط المشترك — مغلف agent.result. best-effort صامت:
 * يعيد false عند الفشل بلا أي رمي.
 */
async function recordSharedReply({ sessionId, senderKey, taskId, text, nonce, callRuntime } = {}) {
    if (!sessionId || !text || !String(text).trim()) return false;
    const runtime = callRuntime || callHubRuntime;
    try {
        const r = await runtime(buildRuntimeBody('send_message', buildSharedReplyEnvelope({ sessionId, senderKey, taskId, text, nonce })));
        return Boolean(r && !r.error);
    } catch (e) { return false; }
}
/**
 * مروحة «كل المشاركين» — متسلسلة بالترتيب المعطى: كل هدف يُنفَّذ ثم يُعرض
 * نتيجته قبل الذي بعده (ليرى كل وكيل رد سابقه في السياق). فشل/رمي هدف لا
 * يوقف الباقين أبدًا — يُحوَّل إلى {kind:'error'} ويُتابَع.
 */
async function runSharedFanOut({ targets, sendOne, onResult } = {}) {
    const results = [];
    for (const key of targets || []) {
        let result;
        try { result = await sendOne(key); } catch (e) { result = { kind: 'error', message: e?.message || 'خطأ غير معروف.' }; }
        results.push({ key, result });
        if (typeof onResult === 'function') { try { await onResult(key, result); } catch (e) { /* مستمع النتيجة لا يوقف المروحة */ } }
    }
    return results;
}
/**
 * تحميل خيط الجلسة المشتركة عند الفتح — list_messages ثم ترجمة المغلفات.
 * جلسة محذوفة/منتهية على الخادم تُمسح محليًا ويُعاد 0 (جلسة جديدة عند
 * أول رسالة). ملاحظة الاستئناف محلية فقط لا تُسجَّل.
 */
async function loadWorkspaceHistory(callRuntime) {
    const cached = workspaceSessionFromStore();
    if (!cached || !cached.id) return 0;
    const runtime = callRuntime || callHubRuntime;
    let rows = null;
    try {
        const r = await runtime(buildRuntimeBody('list_messages', { session_id: cached.id }));
        if (r.error || !r.data) throw new Error(runtimeErrorNote(r.error) || 'تعذّر تحميل رسائل الجلسة.');
        rows = Array.isArray(r.data.messages) ? r.data.messages : [];
    } catch (e) { clearWorkspaceSession(); workspaceSession = null; return 0; }
    const mapped = rows.map(mapSessionEnvelopeToMessage).filter((m) => m && m.text && String(m.text).trim());
    messages = mapped.map((m) => ({ id: `m${msgSeq++}`, from: m.from, type: m.type, taskId: m.taskId || '', at: m.at || nowStamp(), text: m.text }));
    workspaceSession = cached;
    if (messages.length) pushMessage('orchestrator', 'system', `استؤنفت جلسة «${cached.title || 'محادثة مساحة التعاون'}» — ${messages.length} رسالة مشتركة في الخيط.`);
    renderTimeline();
    renderSessionIntel();
    return messages.length;
}
/**
 * لوحة «ذكاء الجلسة» من الجلسة الحقيقية: الهدف عنوانها، والمرحلة نمطها،
 * والمهام/الموافقات مقتصرة عليها، والسياق عدد رسائل الخيط. بلا جلسة
 * مفتوحة تبقى القيم «—» كما كانت.
 */
function renderSessionIntel() {
    const goalEl = $('sessionGoal'); const phaseEl = $('sessionPhase'); const ctxEl = $('sessionContext'); const sumEl = $('sessionSummary');
    const activeEl = $('sessionActiveTasks'); const pendingEl = $('sessionPendingApprovals');
    if (!workspaceSession || !workspaceSession.id) {
        if (goalEl) goalEl.textContent = 'لم يُحدَّد هدف بعد — أنشئ جلسة تعاون جديدة لتحديد الهدف.';
        if (phaseEl) phaseEl.textContent = '—';
        if (ctxEl) ctxEl.textContent = '—';
        if (sumEl) sumEl.textContent = 'لا جلسة تعاون مفتوحة بعد — ابدأ نقاشًا جديدًا من الزر أعلاه.';
        if (activeEl) activeEl.textContent = '—';
        if (pendingEl) pendingEl.textContent = '—';
        return;
    }
    const counts = sessionIntelCounts({ tasks: serverTasks, approvals: serverApprovals, sessionId: workspaceSession.id });
    if (goalEl) goalEl.textContent = workspaceSession.title || 'محادثة مساحة التعاون';
    if (phaseEl) phaseEl.textContent = MODE_LABEL[workspaceSession.mode] || '—';
    if (ctxEl) ctxEl.textContent = `${messages.filter((m) => m.type !== 'system').length} رسالة في الخيط المشترك`;
    if (sumEl) {
        const names = (workspaceSession.participants || []).map((k) => AGENT_NAME[sharedServerKey(k)] || AGENT_NAME[k] || k);
        sumEl.textContent = `جلسة «${workspaceSession.title || 'محادثة مساحة التعاون'}» — النمط ${MODE_LABEL[workspaceSession.mode] || '—'} — المشاركون: ${names.length ? names.join('، ') : 'المنسّق فقط'}.`;
    }
    if (activeEl) activeEl.textContent = String(counts.activeTasks);
    if (pendingEl) pendingEl.textContent = String(counts.pendingApprovals);
}
/* ───────────────────────── ميمو — المساعد الداخلي (الجسر) ─────────────────────────
 * ميمو ليس مزوّدًا في الـ runtime: لا execute له ولا محوّل ولا مفتاح.
 * الوصلة هي هذه الصفحة نفسها، بنمط muse-chat.js المثبت: جلسة جسر
 * (ai_sessions, model_id 'muse-hub') تُدرج فيها رسالة المستخدم وتُستطلع
 * حتى 240 ثانية، ومهمة خادم (ai_tasks) تسجّل المحادثة والتفويضات.
 * حلقة ميمو ↔ Hermes: رد ميمو قد يحوي سياج ```delegate-hermes واحدًا —
 * الـ Hub ينفذه عبر Hermes (create_task + execute) ثم يرحّل النتيجة إلى
 * ميمو كرسالة مستخدم، بحد جولتين لكل رسالة أصلية. ميمو لا يخترع رد Hermes
 * أبدًا؛ والفشل يُرحَّل بنص الخطأ حرفيًا. لا رد مزيّف هنا إطلاقًا.
 * الدوال هنا قابلة للاستخراج والاختبار (حقن sb + callRuntime + sleep).
 */
const MAX_MIMO_DELEGATION_ROUNDS = 2; // حد التفويض لكل رسالة أصلية من محمود
// معرّفات رسائل ميمو المعالَجة في هذه الصفحة — إعادة الاستطلاع/العرض لا
// تعيد تنفيذ تفويض أبدًا.
const mimoProcessedReplyIds = new Set();
let mimoStatus = null; // آخر رد mimo_status (بلا أسرار أبدًا)

/** حالة بطاقة ميمو من رد إجراء mimo_status — خالصة وقابلة للاختبار. */
function mimoCardStatus(s) {
    if (!s || typeof s !== 'object' || s.available !== true) return { status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral', note: 'ميمو غير متاح — تحقق من تفعيل حساب المالك لخدمة ميمو.' };
    return { status: 'local', statusLabel: 'متاح', statusTone: 'status-tone-success', note: 'ميمو متاح عبر الجسر — الرد خلال دقيقة أو دقيقتين عادةً.' };
}
/**
 * توجيه التفويض في رد ميمو — دالة خالصة.
 * سياج واحد ```delegate-hermes؛ الأول فقط إن وُجد أكثر من سياج؛ والسياج
 * الفارغ يُعامل كلا سياج. visible = النص بعد حذف السياج.
 */
function parseMimoDirective(text) {
    const src = typeof text === 'string' ? text : '';
    const fence = '```delegate-hermes';
    const open = src.indexOf(fence);
    if (open === -1) return null;
    const close = src.indexOf('```', open + fence.length);
    if (close === -1) return null;
    let prompt = src.slice(open + fence.length, close);
    if (prompt.startsWith('\n')) prompt = prompt.slice(1);
    prompt = prompt.trim();
    if (!prompt) return null;
    const visible = (src.slice(0, open) + src.slice(close + 3)).trim();
    return { prompt, visible };
}
/**
 * نص الترحيل إلى ميمو بعد التفويض — دالة خالصة.
 * نجاح: الرد + طلب المتابعة؛ فشل: العنوان النظيف المُعيَّن + الإجراء —
 * لا نص مزوّد خام في رسالة الجسر أبدًا (ميمو لا يحتاج URL ولا رمزًا إنجليزيًا).
 */
function buildMimoRelayText({ reply, error } = {}) {
    if (typeof error === 'string' && error) {
        const mapped = describeProviderError(error, { agentKey: 'hermes-agent' });
        return `[تفويض Hub — فشل Hermes]: ${mapped.headline}${mapped.action ? ` — ${mapped.action}` : ''}`;
    }
    return `[تفويض Hub — رد Hermes]: ${reply || ''}\nتابع: لخّص النتيجة لمحمود أو اطلب الخطوة التالية.`;
}
/** جسم مهمة محادثة ميمو: ميمو (muse-assistant) مُسند + Hermes متعاون منذ البداية. */
function buildMimoTaskBody({ text, nonce, sessionId }) {
    return {
        title: String(text || '').slice(0, 120),
        description: String(text || ''),
        agents: [{ agent_key: 'muse-assistant', role: 'assignee' }, { agent_key: 'hermes-agent', role: 'collaborator' }],
        strategy: 'direct',
        priority: 'medium',
        ...(sessionId ? { session_id: sessionId } : {}),
        idempotency_key: `chat:${nonce}`,
    };
}
/** جسم مهمة تنفيذ تفويض Hermes: Hermes وحده مُسندًا. */
function buildHermesDelegateTaskBody({ prompt, nonce, sessionId }) {
    return {
        title: String(prompt || '').slice(0, 120),
        description: String(prompt || ''),
        agents: [{ agent_key: 'hermes-agent', role: 'assignee' }],
        strategy: 'direct',
        priority: 'medium',
        ...(sessionId ? { session_id: sessionId } : {}),
        idempotency_key: `chat-delegate:${nonce}`,
    };
}
/** قراءة/كتابة مفتاح جلسة ميمو — localStorage مباشرة أو مخزن محقون (للاختبار). */
function mimoStoreGet(store, key) {
    try { return store ? store.get(key) : (typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null); } catch (e) { return null; }
}
function mimoStoreSet(store, key, value) {
    try { if (store) store.set(key, value); else if (typeof localStorage !== 'undefined') localStorage.setItem(key, value); } catch (e) { /* تجاهل */ }
}
/**
 * جلسة الجسر: أحدث جلسة نشطة model_id='muse-hub' للمالك، أو إنشاء واحدة.
 * المعرف يُحفظ في localStorage لإعادة الاستخدام بعد إعادة التحميل.
 * system_prompt موجز بسياق الـ Hub فقط — بلا تعليم التفويض (تعليم السياج
 * في نص الـ cron، يُطبَّق بأمر منفصل بعد الدمج).
 */
async function findOrCreateMimoSession(sb, ownerId, opts = {}) {
    const client = sb || supabase;
    const store = opts.store || null;
    const key = opts.sessionKey || MIMO_SESSION_KEY;
    const systemPrompt = opts.systemPrompt || 'أنت ميمو، المساعد الداخلي لمحمود في Agent Hub — تجيب من سياق هذه المحادثة، باختصار وبالعربية.';
    const cached = mimoStoreGet(store, key);
    if (cached) return { id: cached, cached: true };
    const { data, error } = await client.from('ai_sessions')
        .select('id, title, model_id, status, last_active_at, created_at')
        .eq('owner_id', ownerId)
        .eq('model_id', 'muse-hub')
        .eq('status', 'active')
        .order('last_active_at', { ascending: false })
        .limit(1)
        .maybeSingle();
    if (error) throw error;
    if (data && data.id) { mimoStoreSet(store, key, data.id); return data; }
    const created = await client.from('ai_sessions')
        .insert({
            owner_id: ownerId, title: 'Agent Hub — ميمو', mode: 'chat',
            model_id: 'muse-hub', status: 'active', system_prompt: systemPrompt,
        })
        .select('id, title, model_id, status, last_active_at, created_at')
        .single();
    if (created.error) throw created.error;
    if (!created.data || !created.data.id) throw new Error('تعذّر إنشاء جلسة ميمو — بلا معرّف.');
    mimoStoreSet(store, key, created.data.id);
    return created.data;
}
/**
 * جلسة التعاون للـ A2A (ai_collaboration_sessions): تُنشأ عبر الـ runtime
 * بالمشاركين muse-assistant + hermes-agent، ويُحفظ معرّفها. فشلها لا
 * يوقف الحلقة — التفويض يُنفَّذ بلا أظرف، مع ملاحظة صادقة.
 */
async function findOrCreateMimoCollabSession(callRuntime, opts = {}) {
    const runtime = callRuntime || callHubRuntime;
    const store = opts.store || null;
    const key = opts.sessionKey || MIMO_COLLAB_KEY;
    const cached = mimoStoreGet(store, key);
    if (cached) return { id: cached, cached: true };
    const { data, error } = await runtime({
        action: 'create_session',
        title: 'Agent Hub — ميمو↔Hermes',
        mode: 'direct',
        agents: [{ agent_key: 'muse-assistant' }, { agent_key: 'hermes-agent' }],
    });
    if (error || !data || !data.session || !data.session.id) throw new Error(`تعذّر إنشاء جلسة التعاون: ${runtimeErrorNote(error) || 'خطأ غير معروف.'}`);
    mimoStoreSet(store, key, data.session.id);
    return data.session;
}
/** أول رد مساعد بعد رسالة معينة في جلسة الجسر — بلا رد مزيّف، null إن لم يصل. */
async function findMimoReplyAfter(sb, sessionId, afterMessageId) {
    const { data, error } = await sb.from('ai_session_messages')
        .select('id, role, content, created_at')
        .eq('session_id', sessionId)
        .order('created_at', { ascending: true })
        .limit(100);
    if (error || !Array.isArray(data)) return null;
    const idx = data.findIndex((m) => m.id === afterMessageId);
    const rest = idx >= 0 ? data.slice(idx + 1) : data;
    return rest.find((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) || null;
}
/**
 * استطلاع رد ميمو كل 5 ثوانٍ حتى 240 ثانية — أول فحص فوري ثم فاصل.
 * يعيد الرد أو null عند المهلة؛ بلا رد مزيّف أبدًا.
 */
async function pollMimoReply(sb, sessionId, afterMessageId, { sleep, intervalMs, maxWaitMs } = {}) {
    const sleepFn = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const interval = typeof intervalMs === 'number' ? intervalMs : 5000;
    const maxWait = typeof maxWaitMs === 'number' ? maxWaitMs : 240000;
    const attempts = Math.max(1, Math.ceil(maxWait / interval));
    for (let i = 0; i < attempts; i++) {
        const reply = await findMimoReplyAfter(sb, sessionId, afterMessageId);
        if (reply) return reply;
        if (i < attempts - 1) await sleepFn(interval);
    }
    return null;
}
/** إغلاق مهمة Hub (pending→queued→running→completed) — best-effort، لا يحجب الرد أبدًا. */
async function completeHubTask(callRuntime, taskId) {
    if (!taskId) return false;
    const runtime = callRuntime || callHubRuntime;
    for (const to of ['queued', 'running', 'completed']) {
        try {
            const r = await runtime({ action: 'update_task_status', task_id: taskId, to });
            if (r && r.error) return false;
        } catch (e) { return false; }
    }
    return true;
}
/**
 * تنفيذ تفويض واحد إلى Hermes: ظرف agent.delegation ثم مهمة Hermes
 * (create_task + execute) ثم ظرف agent.result — كلها best-effort للأظرف،
 * والتنفيذ نفسه هو الأساس. يعيد {ok, reply|error, taskId, envelopeOk, envelopeNote}.
 */
async function delegateToHermes({ prompt, nonce, userMsgId, taskId, collabSessionId, callRuntime }) {
    const runtime = callRuntime || callHubRuntime;
    let envelopeOk = Boolean(collabSessionId && taskId);
    let envelopeNote = '';
    if (!envelopeOk) {
        envelopeNote = 'تعذّر تسجيل ظرف التفويض في جلسة التعاون (بلا جلسة أو مهمة) — نُفّذ Hermes مباشرةً دون ظرف مسجَّل.';
    } else {
        try {
            const d = await runtime({ action: 'send_message', session_id: collabSessionId, task_id: taskId, sender_agent_key: 'muse-assistant', recipient_agent_key: 'hermes-agent', message_type: 'agent.delegation', payload: { text: prompt }, correlation_id: `dlg:${userMsgId}` });
            if (d && d.error) { envelopeOk = false; envelopeNote = `تعذّر تسجيل ظرف التفويض: ${runtimeErrorNote(d.error)} — نُفّذ Hermes مباشرةً دون ظرف مسجَّل.`; }
        } catch (e) { envelopeOk = false; envelopeNote = `تعذّر تسجيل ظرف التفويض: ${e?.message || 'خطأ غير معروف.'} — نُفّذ Hermes مباشرةً دون ظرف مسجَّل.`; }
    }
    const created = await runtime({ action: 'create_task', ...buildHermesDelegateTaskBody({ prompt, nonce, sessionId: collabSessionId }) });
    if (!created || created.error || !created.data || !created.data.task || !created.data.task.id) {
        return { ok: false, error: `تعذّر إنشاء مهمة Hermes: ${runtimeErrorNote(created && created.error) || 'خطأ غير معروف.'}`, taskId: null, envelopeOk, envelopeNote };
    }
    const hermesTaskId = created.data.task.id;
    const exec = await runtime({ action: 'execute', task_id: hermesTaskId, prompt, idempotency_key: `exec-delegate:${nonce}` });
    const outcome = chatResultFromExecute({ data: exec && exec.data, error: exec && exec.error });
    if (outcome.kind === 'approval') {
        const error = 'تنفيذ Hermes بانتظار موافقة بشرية — لم يُنفَّذ بعد.';
        if (envelopeOk) { try { await runtime({ action: 'send_message', session_id: collabSessionId, task_id: taskId, sender_agent_key: 'hermes-agent', recipient_agent_key: 'muse-assistant', message_type: 'agent.result', payload: { text: error }, correlation_id: `dlg:${userMsgId}:result` }); } catch (e) { /* best-effort */ } }
        return { ok: false, error, taskId: hermesTaskId, envelopeOk, envelopeNote };
    }
    if (outcome.kind !== 'reply') {
        const error = outcome.message || 'تعذّر تنفيذ Hermes.';
        if (envelopeOk) { try { await runtime({ action: 'send_message', session_id: collabSessionId, task_id: taskId, sender_agent_key: 'hermes-agent', recipient_agent_key: 'muse-assistant', message_type: 'agent.result', payload: { text: error }, correlation_id: `dlg:${userMsgId}:result` }); } catch (e) { /* best-effort */ } }
        return { ok: false, error, taskId: hermesTaskId, envelopeOk, envelopeNote };
    }
    if (envelopeOk) { try { await runtime({ action: 'send_message', session_id: collabSessionId, task_id: taskId, sender_agent_key: 'hermes-agent', recipient_agent_key: 'muse-assistant', message_type: 'agent.result', payload: { text: outcome.reply }, correlation_id: `dlg:${userMsgId}:result` }); } catch (e) { /* best-effort */ } }
    return { ok: true, reply: outcome.reply, taskId: hermesTaskId, envelopeOk, envelopeNote };
}
/**
 * هوية المالك: hubOwnerId من bootOwnerPage أولًا، وإلا getSession
 * (النمط المثبت في callHubRuntime) — بلا مصدر هوية مخترع.
 */
async function getMimoOwnerId(supabaseClient) {
    if (hubOwnerId) return hubOwnerId;
    const client = supabaseClient || supabase;
    try {
        const { data } = await client.auth.getSession();
        const id = data && data.session && data.session.user ? data.session.user.id : null;
        if (typeof id === 'string' && id) { hubOwnerId = id; return id; }
    } catch (e) { /* بلا جلسة — يعيد null */ }
    return null;
}
/** يحدّث حالة ميمو من الخادم — فشلها لا يسقط الصفحة؛ البطاقة تبقى «غير متصل». */
async function loadMimoStatus(callRuntime) {
    const runtime = callRuntime || callHubRuntime;
    const { data, error } = await runtime(buildRuntimeBody('mimo_status', {}));
    if (error || !data) { mimoStatus = null; return null; }
    mimoStatus = data;
    return data;
}
/**
 * تاريخ ميمو عند الفتح: آخر 20 رسالة من جلسة الجسر المحفوظة (إن وُجدت) —
 * إنسان → human، مساعد → mimo. رسائل الترحيل ([تفويض Hub...) سباكة لا
 * محادثة فتُتخطى. فشلها صامت — لا يسقط الصفحة.
 */
async function loadMimoHistory(sb) {
    const client = sb || supabase;
    let sessionId = null;
    try { sessionId = typeof localStorage !== 'undefined' ? localStorage.getItem(MIMO_SESSION_KEY) : null; } catch (e) { sessionId = null; }
    if (!sessionId) return 0;
    let rows = null;
    try {
        const { data, error } = await client.from('ai_session_messages')
            .select('id, role, content, created_at')
            .eq('session_id', sessionId)
            .order('created_at', { ascending: false })
            .limit(20);
        if (error || !Array.isArray(data)) return 0;
        rows = data.slice().reverse();
    } catch (e) { return 0; }
    let shown = 0;
    // إسقاط المكرر مع الخيط المشترك: رد ميمو المسجَّل في جلسة مساحة العمل
    // لا يُعرض مرتين؛ ورسالة مالك أصلها الجسر تُعرض مرة واحدة. هذا يغطي
    // أيضًا ردًا متأخرًا وصل بعد مهلة والصفحة مغلقة.
    const seen = new Set(messages.filter((x) => x.from === 'human' || x.from === 'mimo').map((x) => String(x.text || '').trim()));
    for (const m of rows) {
        if (typeof m.content !== 'string' || !m.content.trim()) continue;
        if (m.content.startsWith('[تفويض Hub')) continue;
        if (seen.has(m.content.trim())) continue;
        if (m.role === 'user') pushMessage('human', 'normal', m.content);
        else if (m.role === 'assistant') pushMessage('mimo', 'normal', m.content);
        else continue;
        seen.add(m.content.trim());
        shown++;
    }
    return shown;
}
/** عرض أحداث حلقة ميمو في الخط الزمني — المتكلم والاتجاه موسومان دائمًا.
 * ctx.recordReply اختياري: يُنادى عند كل رد فعلي (ميمو/متابعة/Hermes) ليسجَّل
 * في خيط الجلسة المشتركة — best-effort، لا يحجب العرض أبدًا. */
function handleMimoEvent(ev, ctx = {}) {
    if (!ev || typeof ev !== 'object') return;
    const waiting = ctx.waiting || null;
    const record = typeof ctx.recordReply === 'function' ? ctx.recordReply : null;
    if (ev.kind === 'mimo-waiting') { if (waiting) waiting.text = 'بانتظار رد ميمو — الجسر يرد خلال دقيقة أو دقيقتين عادةً…'; }
    else if (ev.kind === 'mimo-reply') { if (ev.visible) pushMessage('mimo', 'normal', ev.visible, ev.taskId || ''); if (record && ev.visible) { try { record(ev); } catch (e) { /* تسجيل best-effort */ } } }
    else if (ev.kind === 'delegated') { pushMessage('mimo', 'delegation', `فوّض ميمو إلى Hermes: «${ev.prompt}»`, ev.taskId || ''); }
    else if (ev.kind === 'system-note') { if (ev.text) pushMessage('orchestrator', 'system', ev.text, ev.taskId || ''); }
    else if (ev.kind === 'hermes-reply') { pushMessage('hermes-agent', 'delegation-result', ev.reply, ev.taskId || ''); if (record && ev.reply) { try { record(ev); } catch (e) { /* تسجيل best-effort */ } } }
    else if (ev.kind === 'hermes-error') { const mapped = ev.headline ? { headline: ev.headline, action: ev.action || '', detail: ev.detail || '' } : describeProviderError(ev.error || '', { agentKey: 'hermes-agent' }); pushMessage('hermes-agent', 'delegation-error', mapped.action ? `${mapped.headline} — ${mapped.action}` : mapped.headline, ev.taskId || '', mapped.detail || ''); }
    else if (ev.kind === 'mimo-followup') { if (ev.visible) pushMessage('mimo', 'followup', ev.visible, ev.taskId || ''); if (record && ev.visible) { try { record(ev); } catch (e) { /* تسجيل best-effort */ } } }
    else if (ev.kind === 'timeout') { pushMessage('orchestrator', 'system', 'لم يصل رد ميمو بعد — الرسالة محفوظة في الجلسة وسيظهر الرد عند إعادة فتح الصفحة.', ev.taskId || ''); }
    else if (ev.kind === 'error') { pushMessage('orchestrator', 'system', `تعذّرت محادثة ميمو: ${ev.message || 'خطأ غير معروف.'}`, ev.taskId || ''); }
    renderTimeline();
}
/**
 * حلقة ميمو كاملة: مهمة ميمو → إدراج في الجسر → استطلاع الرد → إغلاق
 * المهمة → (توجيه تفويض؟ تنفيذ Hermes + ترحيل + متابعة، حتى جولتين).
 * أحداث عبر onProgress؛ والنتيجة {kind:'done'|'timeout'|'error', ...} —
 * بلا رد مزيّف أبدًا. الحقن للاختبار فقط: sb وcallRuntime وsleep
 * وgetOwnerId افتراضيًا من الصفحة نفسها.
 */
async function runMimoLoop({ text, bridgeText, nonce, sb, callRuntime, sleep, getOwnerId, onProgress, store, pollIntervalMs, pollMaxWaitMs, maxDelegationRounds, processedReplyIds, taskSessionId } = {}) {
    const client = sb || supabase;
    const runtime = callRuntime || callHubRuntime;
    const sleepFn = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const emit = (ev) => { try { if (typeof onProgress === 'function') onProgress(ev); } catch (e) { /* مستمع العرض لا يسقط الحلقة */ } };
    const processed = processedReplyIds instanceof Set ? processedReplyIds : mimoProcessedReplyIds;
    const maxRounds = typeof maxDelegationRounds === 'number' ? maxDelegationRounds : MAX_MIMO_DELEGATION_ROUNDS;
    const resolveOwner = getOwnerId || getMimoOwnerId;
    let ownerId = null;
    try { ownerId = await resolveOwner(); } catch (e) { ownerId = null; }
    if (!ownerId) {
        const message = 'تعذّر تحديد هوية المالك — سجّل الدخول أولاً.';
        emit({ kind: 'error', message });
        return { kind: 'error', message };
    }
    emit({ kind: 'mimo-waiting' });
    let session;
    try {
        session = await findOrCreateMimoSession(client, ownerId, { store });
    } catch (e) {
        const message = `تعذّر فتح جلسة ميمو: ${e?.message || 'خطأ غير معروف.'}`;
        emit({ kind: 'error', message });
        return { kind: 'error', message };
    }
    let collabSessionId = null;
    try {
        const collab = await findOrCreateMimoCollabSession(runtime, { store });
        collabSessionId = collab && collab.id ? collab.id : null;
    } catch (e) { collabSessionId = null; }
    // مهمة المحادثة تُربط بجلسة مساحة العمل المشتركة (لتظهر في مهام الجلسة)،
    // أما أظرف التفويض فتبقى في جلسة التعاون الخاصة بميمو↔Hermes.
    const chatSessionId = taskSessionId || collabSessionId;
    let taskId = null;
    try {
        const created = await runtime({ action: 'create_task', ...buildMimoTaskBody({ text, nonce, sessionId: chatSessionId }) });
        if (created && !created.error && created.data && created.data.task && created.data.task.id) taskId = created.data.task.id;
    } catch (e) { taskId = null; }
    let userMsg = null;
    try {
        const inserted = await client.from('ai_session_messages')
            .insert({ session_id: session.id, role: 'user', content: typeof bridgeText === 'string' ? bridgeText : text, model_id: 'muse-hub' })
            .select('id, role, content, created_at').single();
        if (!inserted || inserted.error) throw inserted ? inserted.error : new Error('بلا رد من قاعدة البيانات.');
        userMsg = inserted.data;
    } catch (e) {
        const message = `تعذّر إرسال رسالتك إلى ميمو: ${e?.message || e || 'خطأ غير معروف.'}`;
        emit({ kind: 'error', message, taskId });
        return { kind: 'error', message, taskId };
    }
    const userMsgId = userMsg && userMsg.id ? userMsg.id : null;
    let lastUserMsgId = userMsgId;
    let lastTaskId = taskId;
    let roundsUsed = 0;
    for (;;) {
        const reply = await pollMimoReply(client, session.id, lastUserMsgId, { sleep: sleepFn, intervalMs: pollIntervalMs, maxWaitMs: pollMaxWaitMs });
        if (!reply) {
            emit({ kind: 'timeout', taskId: lastTaskId });
            return { kind: 'timeout', taskId: lastTaskId };
        }
        if (processed.has(reply.id)) {
            emit({ kind: 'done', taskId: lastTaskId, duplicate: true });
            return { kind: 'done', taskId: lastTaskId, duplicate: true };
        }
        processed.add(reply.id);
        const directive = parseMimoDirective(reply.content || '');
        const visible = directive ? directive.visible : String(reply.content || '');
        const isFollowup = roundsUsed > 0;
        emit({ kind: isFollowup ? 'mimo-followup' : 'mimo-reply', reply: reply.content, visible, taskId: lastTaskId, directive: directive ? directive.prompt : null });
        if (lastTaskId) await completeHubTask(runtime, lastTaskId);
        if (!directive) {
            emit({ kind: 'done', taskId: lastTaskId });
            return { kind: 'done', taskId: lastTaskId };
        }
        if (roundsUsed >= maxRounds) {
            emit({ kind: 'system-note', text: 'وصل توجيه تفويض آخر من ميمو — تجاوزه الحد (جولتان لكل رسالة أصلية) فلم يُنفَّذ.', taskId: lastTaskId });
            emit({ kind: 'done', taskId: lastTaskId, capped: true });
            return { kind: 'done', taskId: lastTaskId, capped: true };
        }
        roundsUsed += 1;
        emit({ kind: 'delegated', prompt: directive.prompt, taskId: lastTaskId });
        const delegation = await delegateToHermes({ prompt: directive.prompt, nonce: `${nonce}-r${roundsUsed}`, userMsgId, taskId: lastTaskId, collabSessionId, callRuntime: runtime });
        if (!delegation.envelopeOk && delegation.envelopeNote) emit({ kind: 'system-note', text: delegation.envelopeNote, taskId: lastTaskId });
        if (delegation.ok) emit({ kind: 'hermes-reply', reply: delegation.reply, taskId: delegation.taskId || lastTaskId });
        else { const mapped = describeProviderError(delegation.error || '', { agentKey: 'hermes-agent' }); emit({ kind: 'hermes-error', error: delegation.error, headline: mapped.headline, action: mapped.action, detail: mapped.detail, taskId: delegation.taskId || lastTaskId }); }
        const relayText = buildMimoRelayText(delegation.ok ? { reply: delegation.reply } : { error: delegation.error });
        let relayMsg = null;
        try {
            const rel = await client.from('ai_session_messages')
                .insert({ session_id: session.id, role: 'user', content: relayText, model_id: 'muse-hub' })
                .select('id, role, content, created_at').single();
            if (!rel || rel.error) throw rel ? rel.error : new Error('بلا رد من قاعدة البيانات.');
            relayMsg = rel.data;
        } catch (e) {
            const message = `تعذّر ترحيل نتيجة Hermes إلى ميمو: ${e?.message || e || 'خطأ غير معروف.'}`;
            emit({ kind: 'error', message, taskId: lastTaskId });
            return { kind: 'error', message, taskId: lastTaskId };
        }
        lastUserMsgId = relayMsg && relayMsg.id ? relayMsg.id : lastUserMsgId;
        try {
            const follow = await runtime({
                action: 'create_task',
                title: String(text || '').slice(0, 120),
                description: `متابعة ميمو بعد تفويض Hermes — الرسالة الأصلية: ${text}`,
                agents: [{ agent_key: 'muse-assistant', role: 'assignee' }],
                strategy: 'direct', priority: 'medium',
                ...(chatSessionId ? { session_id: chatSessionId } : {}),
                idempotency_key: `chat-followup:${nonce}-r${roundsUsed}`,
            });
            if (follow && !follow.error && follow.data && follow.data.task && follow.data.task.id) lastTaskId = follow.data.task.id;
        } catch (e) { /* مهمة المتابعة سجل فقط — فشلها لا يوقف الحلقة */ }
    }
}

/** حارس إرسال مزدوج — بلا إعادة محاولة تلقائية. */
let composerSending = false;
/**
 * عرض نتيجة تنفيذ هدف محادثة واحد — تُستدعى من المؤلّف المفرد ومن المروحة.
 * ميمو: تحديث الانتظار + تنبيه + تحديث المهام (الردود نفسها وصلت عبر
 * أحداث الحلقة). غير ميمو: الرد يُدفع في الخط الزمني ويُسجَّل في الخيط
 * المشترك (best-effort)؛ والموافقة والخطأ كما كانا — بلا أي تغيير في النصوص.
 */
async function finishChatTarget({ result, target, targetAgent, waiting, sessionId, nonce }) {
    const isMimo = target === 'mimo';
    if (isMimo) {
        if (result.kind === 'done') {
            waiting.text = 'اكتملت محادثة ميمو.';
            say('وصل رد ميمو من الجسر.');
            await loadServerTasks();
        } else if (result.kind === 'timeout') {
            waiting.text = 'لم يصل رد ميمو بعد — الرسالة محفوظة في الجلسة وسيظهر الرد عند إعادة فتح الصفحة.';
            say('لم يصل رد ميمو بعد — الرسالة محفوظة في الجلسة وسيظهر الرد عند إعادة فتح الصفحة.', 'error');
        } else {
            // رسالة ميمو هنا نص بنية تحتية عربي نظيف أصلًا — يُعيَّن فقط إن
            // بدا خرج مزوّد خامًا، وإلا يمرّ كما هو (describeProviderError).
            const mapped = describeProviderError(result.message || 'خطأ غير معروف.', { agentKey: 'mimo' });
            waiting.text = `تعذّر: ${mapped.headline}${mapped.action ? ` — ${mapped.action}` : ''}`;
            pushMessage('mimo', 'error', mapped.action ? `${mapped.headline} — ${mapped.action}` : mapped.headline, '', mapped.mapped ? mapped.detail : '');
            say(`تعذّر: ${mapped.headline}`, 'error');
        }
        renderTimeline();
        return;
    }
    if (result.kind === 'local') {
        waiting.text = 'تعذّر التحقق من توفر الوكيل — الرسالة محفوظة محلياً فقط ولم تُرسَل لأي مزوّد.';
    } else if (result.kind === 'reply') {
        waiting.text = `وصل الرد من ${targetAgent?.name || target}${result.usage?.total_tokens != null ? ` (توكنات ${result.usage.total_tokens})` : ''}${result.latencyMs != null ? ` — ${result.latencyMs}ms` : ''}.`;
        pushMessage(target, 'normal', result.reply, result.taskId || '');
        void recordSharedReply({ sessionId, senderKey: target, taskId: result.taskId || '', text: result.reply, nonce }).catch(() => {});
        say(`وصل رد ${targetAgent?.name || target} من الخادم.`);
        await loadServerTasks();
    } else if (result.kind === 'approval') {
        waiting.text = 'المهمة بانتظار موافقة بشرية — راجع طلبات موافقة الخادم.';
        say('المهمة بانتظار موافقة بشرية — راجع طلبات موافقة الخادم.');
        await loadServerApprovals(); await loadServerTasks();
    } else {
        // الخطأ هنا عنوان نظيف مُعيَّن أصلًا في chatResultFromExecute —
        // لكن مسار فشل create_task في runChatSend يعيد نصًا خامًا، فنُعيّن
        // هنا دفاعيًا: العنوان النظيف يمرّ كما هو، والتفصيل الخام
        // المحفوظ أصلًا (result.detail) لا يُستبدَل أبدًا.
        const mapped = describeProviderError(result.message || 'تعذّر التنفيذ.', { agentKey: target });
        const headline = mapped.headline;
        const action = mapped.action || result.action || '';
        const detail = result.detail || (mapped.mapped ? mapped.detail : '');
        waiting.text = `تعذّر التنفيذ: ${headline}${action ? ` — ${action}` : ''}`;
        pushMessage(target, 'error', action ? `${headline} — ${action}` : headline, result.taskId || '', detail);
        say(`تعذّر التنفيذ: ${mapped.headline}`, 'error');
    }
    renderTimeline();
}
/* ───────────────────────── وضع النقاش المستمر ─────────────────────────
 * «ياخدو ويدو مع بعض لحد ما انا اقولهم يسكتو» — حلقة نقاش متبادلة بين
 * الوكلاء المتاحين حتى يوقفها المالك. التصميم الكامل في
 * DIALOGUE_MODE_DECISION.md §3. السائق في المتصفح (دور ميمو يحتاج عميل
 * Supabase في الصفحة واستطلاع الجسر؛ والموزّع لا يملك جلسة جسر)؛ وإغلاق
 * الصفحة يوقف الحلقة، والخيط المسجَّل يبقى ويُستأنف. بلا رد مزيّف أبدًا.
 */
const DIALOGUE_MAX_TURNS = 30; // حد أدوار خلفي ضد تكلفة هاربة — زر الإيقاف هو الأساس
const DIALOGUE_MAX_CONSECUTIVE_FAILURES = 3; // أدوار فاشلة متتالية → إيقاف مؤقت
let dialogueState = { running: false, stopRequested: false, turns: 0, rounds: 0, current: null, topic: '' };

function dialogueStoppedError() { const e = new Error('dialogue-stopped'); e.name = 'DialogueStopped'; return e; }
function isDialogueStoppedError(e) { return !!e && (e.name === 'DialogueStopped' || e.message === 'dialogue-stopped'); }

/**
 * موجه دور نقاش — دالة خالصة: سياق الخيط (آخر 10 رسائل ذات محتوى) +
 * تعليمة الرد على الوكيل السابق. مرآة لمرشّح buildThreadContextPrompt
 * (بلا إعادة هيكلة له — اختباراته تستخرجه منفردًا).
 */
function buildDialogueTurnPrompt({ topic, thread, speakerKey, prevKey, names } = {}) {
    const labelMap = names || { human: 'أنت (المالك)', 'hermes-agent': 'Hermes Agent', mimo: 'ميمو — المساعد الداخلي', 'muse-assistant': 'ميمو — المساعد الداخلي', chatgpt: 'ChatGPT', muse: 'Meta Muse', claude: 'Claude', orchestrator: 'المنسّق' };
    const rows = (Array.isArray(thread) ? thread : []).filter((m) =>
        m && typeof m.text === 'string' && m.text.trim() && ['normal', 'delegation-result', 'followup'].includes(m.type));
    const take = rows.slice(-10);
    const lines = take.map((m) => `${labelMap[m.from] || m.from}: ${String(m.text).slice(0, 500)}`);
    const speaker = labelMap[speakerKey] || speakerKey || 'الوكيل';
    const prev = prevKey ? (labelMap[prevKey] || prevKey) : '';
    const head = lines.length ? `سياق النقاش المشترك (اقرأه قبل الرد — المشاركون الآخرون يرونه أيضًا):\n${lines.join('\n')}\n\n` : '';
    const topicLine = `موضوع النقاش: ${String(topic || '').trim() || 'نقاش مفتوح'}.`;
    const instruction = prev
        ? `أنت ${speaker} — رد على آخر ما قاله ${prev}، واصل النقاش بفكرة جديدة أو سؤال، باختصار وبالعربية. لا تعيد الموضوع الأصلي حرفيًا.`
        : `أنت ${speaker} — ابدأ النقاش برأيك في الموضوع، باختصار وبالعربية.`;
    return `${head}${topicLine}\n${instruction}`;
}
/** التالي في التناوب بلا تخطٍّ — دالة خالصة (التخطّي داخل المحرك فقط). */
function dialogueNextSpeaker({ participants, lastKey } = {}) {
    const list = Array.isArray(participants) ? participants : [];
    if (!list.length) return null;
    const idx = list.indexOf(lastKey);
    return list[(idx + 1) % list.length];
}
/**
 * محرك النقاش المستمر — حلقة async بحقن كامل للاختبار.
 * sendOne(key, turnPrompt, thread, turnSleep) → {kind:'reply'|'approval'|
 * 'error'|'timeout'|'local'|'done', reply?, taskId?, message?, failureCode?}.
 * يُفحَص shouldStop قبل كل دور؛ وturnSleep يرمي DialogueStopped عند الطلب
 * فيُنهي حتى دور ميمو الجاري خلال فاصل استطلاع واحد (~5 ثوانٍ). دور Hermes
 * الجاري يُكمَل ثم تتوقف الحلقة قبل الدور التالي. يعيد
 * {turns, rounds, reason: 'stopped'|'capped'|'paused-all-failed'|
 * 'paused-consecutive-failures', skipped: []}.
 */
async function runDialogue({ topic, participants, sessionId, nonce, sendOne, getThread, sleep, shouldStop, onEvent, maxTurns, maxConsecutiveFailures } = {}) {
    const list = Array.isArray(participants) ? [...participants] : [];
    const cap = typeof maxTurns === 'number' ? maxTurns : DIALOGUE_MAX_TURNS;
    const maxFails = typeof maxConsecutiveFailures === 'number' ? maxConsecutiveFailures : DIALOGUE_MAX_CONSECUTIVE_FAILURES;
    const sleepFn = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const stop = typeof shouldStop === 'function' ? shouldStop : () => false;
    const emit = (ev) => { try { if (typeof onEvent === 'function') onEvent(ev); } catch (e) { /* مستمع العرض لا يسقط الحلقة */ } };
    const thread = typeof getThread === 'function' ? getThread : () => [];
    const turnSleep = async (ms) => { if (stop()) throw dialogueStoppedError(); await sleepFn(ms); if (stop()) throw dialogueStoppedError(); };
    const skipped = new Set();
    let turns = 0;
    let consecutiveFailures = 0;
    let lastKey = null;
    const roundsOf = (t) => Math.ceil(t / Math.max(1, list.length));
    const nextAlive = () => {
        if (!list.length) return null;
        const start = list.indexOf(lastKey);
        for (let i = 1; i <= list.length; i++) {
            const k = list[(start + i) % list.length];
            if (!skipped.has(k)) return k;
        }
        return null;
    };
    emit({ kind: 'dialogue-started', participants: list, topic });
    try {
        while (turns < cap) {
            if (stop()) return { turns, rounds: roundsOf(turns), reason: 'stopped', skipped: [...skipped] };
            const key = nextAlive();
            if (!key) return { turns, rounds: roundsOf(turns), reason: 'paused-all-failed', skipped: [...skipped] };
            const turnNo = turns + 1;
            const roundNo = Math.floor(turns / Math.max(1, list.length)) + 1;
            emit({ kind: 'turn-start', key, turn: turnNo, round: roundNo, maxTurns: cap });
            const prompt = buildDialogueTurnPrompt({ topic, thread: thread(), speakerKey: key, prevKey: lastKey });
            let result;
            try {
                result = await sendOne(key, prompt, thread(), turnSleep);
            } catch (e) {
                if (isDialogueStoppedError(e)) return { turns, rounds: roundNo, reason: 'stopped', skipped: [...skipped] };
                result = { kind: 'error', message: e?.message || 'خطأ غير معروف.' };
            }
            if (result && (result.kind === 'reply' || result.kind === 'done')) {
                // 'done' لميمو: الرد وصل عبر أحداث الحلقة وسُجِّل هناك — يُحتسَب الدور بلا دفع مكرر.
                turns += 1;
                consecutiveFailures = 0;
                lastKey = key;
                emit({ kind: 'turn-reply', key, reply: result.kind === 'reply' ? (result.reply || '') : '', taskId: result.taskId || '', turn: turns, round: roundNo });
            } else if (result && result.kind === 'approval') {
                skipped.add(key);
                emit({ kind: 'turn-skipped', key, reason: 'approval', turn: turnNo, round: roundNo });
            } else if (result && result.kind === 'local' && (result.reason === 'provider-not-configured' || result.reason === 'vanished')) {
                // مزوّد اختفى أثناء النقاش (حُذف تكامله — كما حُذف ChatGPT حيًا):
                // يُتخطّى دوره بلا عدّ فشل وبلا إيقاف الحلقة، والملاحظة الصادقة
                // في onEvent تسمّيه. لا رمي هنا أبدًا.
                skipped.add(key);
                emit({ kind: 'turn-skipped', key, reason: 'vanished', turn: turnNo, round: roundNo });
            } else {
                const raw = result && result.kind === 'timeout'
                    ? 'لم يصل رد الوكيل بعد — الرسالة محفوظة في الجلسة وسيظهر الرد عند إعادة فتح الصفحة.'
                    : result && result.kind === 'local'
                        ? 'تعذّر التحقق من توفر الوكيل.'
                        : ((result && result.message) || 'خطأ غير معروف.');
                const mapped = describeProviderError(raw, { agentKey: key, failureCode: result && result.failureCode });
                skipped.add(key);
                consecutiveFailures += 1;
                emit({ kind: 'turn-error', key, headline: mapped.headline, action: mapped.action, detail: mapped.detail, turn: turnNo, round: roundNo });
                if (consecutiveFailures >= maxFails) {
                    return { turns, rounds: roundNo, reason: 'paused-consecutive-failures', skipped: [...skipped] };
                }
            }
            // إيقاف المالك بعد تسجيل نتيجة الدور المكتمل — ردٌّ وصل فعلًا لا يُهدر.
            if (stop()) return { turns, rounds: roundsOf(turns), reason: 'stopped', skipped: [...skipped] };
        }
        return { turns, rounds: roundsOf(turns), reason: 'capped', skipped: [...skipped] };
    } catch (e) {
        if (isDialogueStoppedError(e)) return { turns, rounds: roundsOf(turns), reason: 'stopped', skipped: [...skipped] };
        throw e;
    }
}
/** سطر حالة النقاش + الأزرار + المؤلّف — المؤلّف مفتوح أثناء الجريان
 * لمشاركة المالك (انظر sendComposer: المداخلة تدخل الخيط المشترك ويقرأها
 * الدور التالي)؛ فزر الإرسال يُعطَّل فقط أثناء إرسال جارٍ فعلًا. */
function renderDialogueStatus() {
    const statusEl = $('dialogueStatus');
    const startBtn = $('dialogueStartBtn');
    const stopBtn = $('dialogueStopBtn');
    const joinBtn = $('dialogueJoinBtn');
    const joinHint = $('dialogueJoinHint');
    const sendBtn = $('composerSend');
    const textEl = $('composerText');
    const agentEl = $('composerAgent');
    if (startBtn) startBtn.hidden = dialogueState.running;
    if (stopBtn) stopBtn.hidden = !dialogueState.running;
    if (joinBtn) joinBtn.hidden = !dialogueState.running;
    if (joinHint) joinHint.hidden = !dialogueState.running;
    if (sendBtn) sendBtn.disabled = composerSending;
    if (textEl) textEl.disabled = false;
    if (agentEl) agentEl.disabled = false;
    if (!statusEl) return;
    if (!dialogueState.running && !dialogueState.topic) { statusEl.hidden = true; statusEl.textContent = ''; return; }
    statusEl.hidden = false;
    if (dialogueState.running) {
        const current = dialogueState.current ? (AGENT_NAME[dialogueState.current] || dialogueState.current) : '—';
        statusEl.textContent = `النقاش جارٍ — دور ${current} (الجولة ${dialogueState.rounds || 1}، الدور ${dialogueState.turns + 1}/${DIALOGUE_MAX_TURNS}) — رد ميمو يستغرق دقيقة أو دقيقتين. يمكنك المشاركة من المؤلّف أدناه وسيرد الوكيل التالي على رسالتك؛ وأوقف النقاش من زر «أوقف النقاش» في أي وقت.`;
    } else {
        statusEl.textContent = `توقف النقاش — ${dialogueState.turns} دورًا في ${dialogueState.rounds} جولة.`;
    }
}
/** إيقاف النقاش — يضبط العلم فقط؛ الحلقة تنهي نفسها عند حد الدور التالي. */
function stopDialogue() {
    if (!dialogueState.running) return;
    dialogueState.stopRequested = true;
    const statusEl = $('dialogueStatus');
    if (statusEl) { statusEl.hidden = false; statusEl.textContent = 'جارٍ إيقاف النقاش…'; }
}
/**
 * بدء النقاش: نص المؤلّف موضوعًا → جلسة مشتركة → مروحة المتاحين فعلًا →
 * حلقة تناوب حتى الإيقاف. المؤلّف مقفل أثناء الجريان.
 */
async function startDialogue() {
    if (dialogueState.running) { say('النقاش جارٍ بالفعل.'); return; }
    if (composerSending) { say('انتظر اكتمال الإرسال الحالي أولاً.', 'error'); return; }
    const topic = ($('composerText').value || '').trim();
    if (!topic) { say('اكتب موضوع النقاش أولاً.', 'error'); return; }
    try { if (!hermesStatus) await loadHermesStatus(); } catch (e) { /* يبقى غير معروف */ }
    try { if (!mimoStatus) await loadMimoStatus(); } catch (e) { /* يبقى غير معروف */ }
    let sessionId = workspaceSession && workspaceSession.id ? workspaceSession.id : null;
    if (!sessionId) {
        try {
            const s = await ensureWorkspaceSession({ text: topic });
            sessionId = s.id;
        } catch (err) {
            pushMessage('orchestrator', 'system', `${err?.message || 'تعذّر فتح جلسة المحادثة المشتركة.'} لم يبدأ النقاش.`);
            return;
        }
    }
    const fan = sharedFanOutTargets({ hermesStatus, drafts, mimoStatus, integrations: serverIntegrations });
    if (!fan.live.length) {
        pushMessage('orchestrator', 'system', sharedUnavailableNote(fan.unavailable, AGENT_NAME));
        renderTimeline();
        return;
    }
    const nonce = `${Date.now()}-${msgSeq}`;
    pushMessage('human', 'normal', `موضوع النقاش: ${topic}`);
    $('composerText').value = '';
    const rec = await recordSharedOwnerMessage({ sessionId, recipientKeys: fan.live, text: topic, nonce });
    if (!rec.recorded.length && rec.failed.length) {
        pushMessage('orchestrator', 'system', 'تعذّر تسجيل موضوع النقاش في الخيط المشترك — ستظهر الردود هنا، لكن الموضوع لن يُحفظ في سجل الجلسة.');
    }
    dialogueState = { running: true, stopRequested: false, turns: 0, rounds: 0, current: null, topic };
    renderDialogueStatus();
    say('بدأ النقاش — الوكلاء يتناوبون الرد حتى توقفهم.');
    const sendOne = async (key, prompt, thread, turnSleep) => {
        const isMimo = key === 'mimo';
        return runChatSend({
            text: prompt, targetKey: key, nonce: `${nonce}:${key}:${dialogueState.turns + 1}`, sessionId, thread,
            sleep: turnSleep,
            onMimoProgress: isMimo ? (ev) => handleMimoEvent(ev, { recordReply: (e) => {
                const entry = { 'mimo-reply': ['muse-assistant', e.visible], 'mimo-followup': ['muse-assistant', e.visible], 'hermes-reply': ['hermes-agent', e.reply] }[e.kind];
                if (!entry || !entry[1]) return;
                void recordSharedReply({ sessionId, senderKey: entry[0], taskId: e.taskId || '', text: entry[1], nonce: `${nonce}:dialogue:${e.kind}` }).catch(() => {});
            } }) : undefined,
        });
    };
    const getThread = () => messages.slice();
    const onEvent = (ev) => {
        if (!ev || typeof ev !== 'object') return;
        if (ev.kind === 'dialogue-started') {
            const names = (ev.participants || []).map((k) => AGENT_NAME[k] || k).join('، ');
            pushMessage('orchestrator', 'system', `بدأ النقاش حول «${topic}» — المشاركون: ${names || '—'}. يتناوبون الرد حتى توقفهم من زر «أوقف النقاش».`);
        } else if (ev.kind === 'turn-start') {
            dialogueState.current = ev.key;
            dialogueState.turns = ev.turn - 1;
            dialogueState.rounds = ev.round;
            renderDialogueStatus();
        } else if (ev.kind === 'turn-reply') {
            if (ev.reply) {
                pushMessage(ev.key, 'normal', ev.reply, ev.taskId || '');
                void recordSharedReply({ sessionId, senderKey: ev.key, taskId: ev.taskId || '', text: ev.reply, nonce: `${nonce}:dialogue:reply` }).catch(() => {});
            }
        } else if (ev.kind === 'turn-error') {
            pushMessage(ev.key, 'error', ev.action ? `${ev.headline} — ${ev.action}` : ev.headline, '', ev.detail || '');
        } else if (ev.kind === 'turn-skipped') {
            if (ev.reason === 'vanished') {
                pushMessage('orchestrator', 'system', `غادر ${(AGENT_NAME[ev.key] || ev.key)} النقاش — لم يعد مهيأً (حُذف تكامله) فتُخطّى دوره، ويتابع الباقون.`);
            } else {
                pushMessage('orchestrator', 'system', `تخطّى النقاش دور ${(AGENT_NAME[ev.key] || ev.key)} هذه الجولة (${ev.reason === 'approval' ? 'بانتظار موافقة بشرية' : 'تعذّر'}).`);
            }
        }
        renderTimeline();
    };
    let outcome;
    try {
        outcome = await runDialogue({
            topic, participants: fan.live, sessionId, nonce,
            sendOne, getThread,
            shouldStop: () => dialogueState.stopRequested,
            onEvent,
        });
    } catch (e) {
        pushMessage('orchestrator', 'system', `توقف النقاش بخطأ غير متوقع: ${e?.message || 'خطأ غير معروف.'}`);
        outcome = { turns: dialogueState.turns, rounds: dialogueState.rounds, reason: 'error', skipped: [] };
    }
    dialogueState.running = false;
    dialogueState.turns = outcome.turns;
    dialogueState.rounds = outcome.rounds;
    dialogueState.current = null;
    renderDialogueStatus();
    if (outcome.reason === 'stopped') {
        pushMessage('orchestrator', 'system', `أوقف المالك النقاش — ${outcome.turns} دورًا في ${outcome.rounds} جولة.`);
    } else if (outcome.reason === 'capped') {
        pushMessage('orchestrator', 'system', `وصل النقاش إلى حد الجولات (${DIALOGUE_MAX_TURNS} دورًا) فتوقف — ابدأ نقاشًا جديدًا للمتابعة.`);
        say('وصل النقاش إلى حد الجولات فتوقف.', 'error');
    } else if (outcome.reason === 'paused-all-failed' || outcome.reason === 'paused-consecutive-failures') {
        const names = (outcome.skipped || []).map((k) => AGENT_NAME[k] || k).join('، ');
        pushMessage('orchestrator', 'system', `توقف النقاش مؤقتًا — تعذّر الوكلاء المتاحون${names ? `: ${names}` : ''}. أصلح السبب ثم ابدأ نقاشًا جديدًا.`);
        say('توقف النقاش — تعذّر كل الوكلاء المتاحين.', 'error');
    }
    renderTimeline();
    await loadServerTasks();
}

/**
 * إرسال المؤلّف — الخيط المشترك الواحد.
 * - 'orchestrator' وحده: ملاحظة محلية صادقة (المنسّق لا ينفّذ عبر مزوّد).
 * - '' (كل المشاركين): مروحة متسلسلة على المتاحين فعلًا؛ والمجموعة الفارغة
 *   بعد فحص حقيقي تظهر ملاحظة تسمّي كل وكيل وسببه — وفقط عندها يجوز عبارة
 *   «لا يوجد وكيل متصل».
 * - هدف مفرد: فحص التوفر كما كان، ثم تسجيل رسالة المالك في الخيط، ثم
 *   التنفيذ، ثم تسجيل الرد. كل رسالة تنتمي إلى جلسة مساحة العمل — تُفتح
 *   عند أول رسالة إن لم تكن مفتوحة؛ وفشل فتحها يوقف الإرسال بملاحظة صادقة.
 */
async function sendComposer(e) {
    e.preventDefault();
    if (composerSending) return;
    // مشاركة المالك أثناء نقاش جارٍ (بدل قفل المؤلّف القديم): الرسالة تدخل
    // الخيط المشترك عبر send_message نفسه، والدور التالي يقرأها لأن
    // getThread() في الحلقة حيّ (messages.slice() عند بناء كل موجه).
    // لا يُلمَس عدّاد الأدوار/الجولات ولا علم الإيقاف؛ وإن كان دور ميمو
    // جاريًا فالرسالة تُسجَّل الآن ويقرأها الدور الذي بعده — لا تُسقَط
    // ولا تُرحَّل مكررة (تسجيل واحد هنا فقط، والحلقة لا تعيد دفع رسائل بشرية).
    if (dialogueState.running) {
        const text = $('composerText').value.trim();
        if (!text) { say('اكتب رسالة أولاً.', 'error'); return; }
        composerSending = true;
        const sendBtn = $('composerSend');
        if (sendBtn) sendBtn.disabled = true;
        try {
            pushMessage('human', 'normal', text);
            $('composerText').value = '';
            $('replyHint').hidden = true;
            replyTo = null;
            const sessionId = workspaceSession && workspaceSession.id ? workspaceSession.id : null;
            if (!sessionId) {
                pushMessage('orchestrator', 'system', 'لا جلسة نقاش مفتوحة لتسجيل مشاركتك — رسالتك ظاهرة هنا فقط، وسيقرأها الدور التالي من الخط الزمني.');
            } else {
                const fan = sharedFanOutTargets({ hermesStatus, drafts, mimoStatus, integrations: serverIntegrations });
                const nonce = `interject:${Date.now()}-${msgSeq}`;
                const rec = await recordSharedOwnerMessage({ sessionId, recipientKeys: fan.live, text, nonce });
                if (!rec.recorded.length && rec.failed.length) {
                    pushMessage('orchestrator', 'system', 'تعذّر تسجيل مشاركتك في الخيط المشترك على الخادم — ستظهر هنا، وسيقرأها الدور التالي من الخط الزمني المحلي فقط.');
                }
            }
            renderTimeline();
        } finally {
            composerSending = false;
            if (sendBtn) sendBtn.disabled = false;
            renderDialogueStatus();
        }
        return;
    }
    const text = $('composerText').value.trim();
    if (!text) { say('اكتب رسالة أولاً.', 'error'); return; }
    const target = $('composerAgent').value;
    const contextBase = messages.slice();
    pushMessage('human', 'normal', (replyTo ? '↩ رد على رسالة سابقة: ' : '') + text);
    $('composerText').value = '';
    $('replyHint').hidden = true;
    replyTo = null;
    const nonce = `${Date.now()}-${msgSeq}`;
    const targetAgent = [ORCHESTRATOR_AGENT, ...realAgents].find((a) => a.id === target)
        || (target ? { id: target, name: AGENT_NAME[target] || target } : null);
    // المنسّق وحده: لا تنفيذ ولا خادم — ملاحظة محلية صادقة لا تدّعي غياب الوكلاء.
    if (target === 'orchestrator') {
        pushMessage('orchestrator', 'system', 'المنسّق لا ينفّذ عبر مزوّد — رسالتك إلى المنسّق محفوظة محلياً فقط في هذه الجلسة ولم تُرسَل لأي وكيل.');
        return;
    }
    const localReply = () => {
        if (target === 'mimo') {
            pushMessage('orchestrator', 'system', 'ميمو غير متاح الآن — حساب المالك غير مفعّل لخدمة ميمو، أو تعذّر التحقق من التفعيل. الرسالة محفوظة محلياً فقط ولم تُرسَل لأي مزوّد.');
        } else {
            pushMessage('orchestrator', 'system', `استلم المنسّق رسالتك الموجَّهة إلى ${targetAgent?.name || target}، لكنه غير متصل فعلياً — الرسالة محفوظة محلياً فقط ولم تُرسَل لأي مزوّد.`);
        }
    };
    // تحديث التوفر قبل القرار (Hermes/ميمو عند «غير معروف») — كما في runChatSend.
    try { if (!hermesStatus) await loadHermesStatus(); } catch (err) { /* يبقى غير معروف */ }
    try { if (!mimoStatus) await loadMimoStatus(); } catch (err) { /* يبقى غير معروف */ }
    // جلسة الخيط المشترك أولًا — فشل فتحها يوقف الإرسال بصراحة.
    let sessionId = workspaceSession && workspaceSession.id ? workspaceSession.id : null;
    if (!sessionId) {
        try {
            const s = await ensureWorkspaceSession({ text });
            sessionId = s.id;
        } catch (err) {
            pushMessage('orchestrator', 'system', `${err?.message || 'تعذّر فتح جلسة المحادثة المشتركة.'} لم تُرسَل الرسالة إلى أي وكيل.`);
            return;
        }
    }
    const isAll = !target;
    // الهدف المفرد: فحص التوفر كما كان — قبل أي رسالة انتظار.
    if (!isAll) {
        const availability = chatTargetAvailability(target, { hermesStatus, drafts, mimoStatus, integrations: serverIntegrations });
        if (!availability.live && availability.reason !== 'hermes-unknown' && availability.reason !== 'mimo-unknown') { localReply(); return; }
    }
    composerSending = true;
    const sendBtn = $('composerSend');
    if (sendBtn) sendBtn.disabled = true;
    const waiting = pushMessage('orchestrator', 'system', isAll ? 'جارٍ إرسال رسالتك إلى المشاركين المتاحين عبر الخادم…' : (target === 'mimo' ? 'بانتظار رد ميمو — الجسر يرد خلال دقيقة أو دقيقتين عادةً…' : `جارٍ إرسال رسالتك إلى ${targetAgent?.name || target} عبر الخادم…`));
    // سياق الخيط لكل هدف: ما قبل رسالة المالك + الردود التي وصلت أثناء المروحة.
    const threadFor = () => [...contextBase, ...messages.slice(contextBase.length + 1)];
    const recordReplyFor = () => (ev) => {
        const entry = { 'mimo-reply': ['muse-assistant', ev.visible], 'mimo-followup': ['muse-assistant', ev.visible], 'hermes-reply': ['hermes-agent', ev.reply] }[ev.kind];
        if (!entry || !entry[1]) return;
        void recordSharedReply({ sessionId, senderKey: entry[0], taskId: ev.taskId || '', text: entry[1], nonce: `${nonce}:${ev.kind}` }).catch(() => {});
    };
    const sendOne = async (key) => {
        const name = AGENT_NAME[key] || key;
        waiting.text = `جارٍ إرسال رسالتك إلى ${name} عبر الخادم…`;
        const isMimo = key === 'mimo';
        return runChatSend({
            text, targetKey: key, nonce: `${nonce}:${key}`, sessionId, thread: threadFor(),
            onMimoProgress: isMimo ? (ev) => handleMimoEvent(ev, { waiting, recordReply: recordReplyFor() }) : undefined,
        });
    };
    try {
        if (isAll) {
            const fan = sharedFanOutTargets({ hermesStatus, drafts, mimoStatus, integrations: serverIntegrations });
            if (!fan.live.length) {
                waiting.text = sharedUnavailableNote(fan.unavailable, AGENT_NAME);
                renderTimeline();
                return;
            }
            const rec = await recordSharedOwnerMessage({ sessionId, recipientKeys: fan.live, text, nonce });
            if (!rec.recorded.length && rec.failed.length) {
                pushMessage('orchestrator', 'system', 'تعذّر تسجيل رسالتك في الخيط المشترك على الخادم — ستظهر الردود هنا، لكن الرسالة لن تُحفظ في سجل الجلسة.');
            }
            await runSharedFanOut({
                targets: fan.live,
                sendOne,
                onResult: async (key, result) => { await finishChatTarget({ result, target: key, targetAgent: { id: key, name: AGENT_NAME[key] || key }, waiting, sessionId, nonce: `${nonce}:${key}` }); },
            });
        } else {
            const rec = await recordSharedOwnerMessage({ sessionId, recipientKeys: [target], text, nonce });
            if (!rec.recorded.length && rec.failed.length) {
                pushMessage('orchestrator', 'system', 'تعذّر تسجيل رسالتك في الخيط المشترك على الخادم — سيظهر الرد هنا، لكن الرسالة لن تُحفظ في سجل الجلسة.');
            }
            const result = await sendOne(target);
            await finishChatTarget({ result, target, targetAgent, waiting, sessionId, nonce: `${nonce}:${target}` });
        }
    } catch (err) {
        const mapped = describeProviderError(err?.message || 'خطأ غير معروف.', {});
        waiting.text = `تعذّر التنفيذ: ${mapped.headline}${mapped.action ? ` — ${mapped.action}` : ''}`;
        say(`تعذّر التنفيذ: ${mapped.headline}`, 'error');
        renderTimeline();
    } finally {
        composerSending = false;
        if (sendBtn) sendBtn.disabled = false;
    }
}

/* ───────────────────────── المهام — ai_tasks على الخادم ─────────────────────────
 * القائمة الوحيدة للمهام هي مهام الخادم (list_tasks): لا مهام محلية،
 * ولا إنشاء محلي، ولا نقل حالة محلي — التفاصيل والتنفيذ من
 * openServerTaskDetails، والإنشاء من openNewServerTask.
 */
function renderTasks() {
    const box = $('taskTable');
    if (!box) return;
    if (!serverTasksAvailable) {
        $('taskCount').textContent = '';
        box.innerHTML = stateBlock({ text: serverTasksAvailable === false ? `مهام الخادم غير متاحة — ${serverTasksError} تحقق من نشر hub-agent-runtime.` : 'جارٍ تحميل المهام…' });
        renderSessionIntel();
        return;
    }
    const q = ($('taskSearch').value || '').trim();
    const status = $('taskStatusFilter').value || '';
    const sort = $('taskSort').value || 'newest';
    let rows = serverTasks.filter((t) =>
        (!q || `${t.title || ''} ${t.description || ''}`.includes(q)) &&
        (!status || t.status === status));
    rows = rows.slice().sort((a, b) => {
        if (sort === 'oldest') return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        if (sort === 'priority') return (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
        return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
    $('taskCount').textContent = `المعروض: ${rows.length} من ${serverTasks.length} مهمة على الخادم.`;
    box.innerHTML = table(
        ['المهمة', 'الاستراتيجية', 'الأولوية', 'أُنشئت', 'الحالة', 'المحاولات', 'آخر خطأ', ''],
        rows,
        (t) => `<tr>
            <td><strong>${esc(t.title)}</strong><br><small>${esc(t.description || '')}</small></td>
            <td>${esc(t.strategy || 'direct')}</td>
            <td>${esc(PRIORITY_LABEL[t.priority] || t.priority || '—')}</td>
            <td>${esc((t.created_at || '').slice(0, 10))}</td>
            <td><span class="pill ${t.status === 'completed' ? 'status-tone-success' : (t.status === 'failed' || t.status === 'dead_letter') ? 'status-tone-danger' : 'status-neutral'}">${esc(runtimeTaskStatusLabel(t.status))}</span></td>
            <td>${esc(String(t.attempts ?? 0))} / ${esc(String(t.max_attempts ?? 3))}</td>
            <td>${esc(t.error_message || '—')}</td>
            <td><button type="button" class="btn btn-outline btn-sm" data-server-task="${esc(t.id)}">التفاصيل والتنفيذ</button></td>
        </tr>`,
        { empty: 'لا مهام بعد — أنشئ أول مهمة من زر «مهمة جديدة».' },
    );
    box.querySelectorAll('[data-server-task]').forEach((b) => b.addEventListener('click', () => openServerTaskDetails(b.dataset.serverTask)));
    renderSessionIntel();
    renderAnalyticsBars();
    renderKpis();
}

/* ───────────────────────── الذاكرة المشتركة — ai_shared_memory على الخادم ─────────────────────────
 * القائمة الوحيدة للذاكرة هي ذاكرة الخادم (memory_list): لا ذاكرة محلية،
 * ولا إنشاء/تعديل محلي — الإنشاء من openServerMemoryForm، وإدارة الوصول
 * والحذف من openMemoryAccessModal وloadServerMemory. التصنيفات أعلاه
 * تُرشّح حقل category في صفوف الخادم.
 */
let serverMemoryAvailable = null; // null = لم تُفحَص بعد، true/false = نتيجة الفحص
let serverMemoryError = '';
function renderMemory() {
    const box = $('memoryList');
    if (!box) return;
    if (!serverMemoryAvailable) {
        box.innerHTML = stateBlock({ text: serverMemoryAvailable === false ? `ذاكرة الخادم غير متاحة — ${serverMemoryError}` : 'جارٍ تحميل الذاكرة…' });
        return;
    }
    const q = ($('memorySearch').value || '').trim();
    const items = serverMemory.filter((m) =>
        (!memCat || m.category === memCat) && (!q || `${m.title || ''} ${m.content || ''}`.includes(q)));
    box.innerHTML = items.length ? items.map((m) => `
        <article class="hub-memory-item">
            <h3>${esc(m.title)} ${m.expired ? '<span class="pill status-neutral">منتهي</span>' : ''}</h3>
            <p>${esc(String(m.content || '').slice(0, 300))}</p>
            <p class="hub-memory-meta">النوع: ${esc(MEMORY_TYPE_LABEL[m.memory_type] || m.memory_type || '—')} · المستوى: ${esc(MEMORY_LEVEL_LABEL[m.access_level] || m.access_level || '—')} · التصنيف: ${esc(MEM_CAT_LABEL[m.category] || m.category || '—')} · المصدر: ${esc(m.source || '—')}</p>
            <div class="hub-memory-actions">
                <button type="button" class="btn btn-outline btn-sm" data-server-mem-access="${esc(m.id)}">إدارة الوصول</button>
                <button type="button" class="btn btn-outline btn-sm" data-server-mem-del="${esc(m.id)}">حذف</button>
            </div>
        </article>`).join('') : stateBlock({ text: serverMemory.length ? 'لا عناصر مطابقة في الذاكرة المشتركة.' : 'لا عناصر في ذاكرة الخادم بعد — أضف أول عنصر من زر «إضافة سياق».' });
    box.querySelectorAll('[data-server-mem-access]').forEach((b) => b.addEventListener('click', () => openMemoryAccessModal(b.dataset.serverMemAccess)));
    box.querySelectorAll('[data-server-mem-del]').forEach((b) => b.addEventListener('click', () => confirmServerMemoryDelete(b.dataset.serverMemDel)));
}
/** تأكيد حذف عنصر من ذاكرة الخادم — مودال واحد يُستخدم من renderMemory. */
function confirmServerMemoryDelete(memoryId) {
    const item = serverMemory.find((x) => x.id === memoryId);
    const delModal = openModal({
        title: 'حذف عنصر من ذاكرة الخادم؟',
        html: `<p>سيُحذف «${esc(item?.title || '')}» نهائيًا من ai_shared_memory. لا يمكن التراجع.</p>
            <div class="hub-approval-actions">
                <button type="button" class="btn btn-danger btn-sm" id="srvMemDelConfirm">حذف نهائياً</button>
                <button type="button" class="btn btn-outline btn-sm" id="srvMemDelCancel">إلغاء</button>
            </div>`,
    });
    $('srvMemDelCancel').addEventListener('click', () => delModal.close());
    $('srvMemDelConfirm').addEventListener('click', async () => {
        const r = await callHubRuntime(buildRuntimeBody('memory_delete', { memory_id: memoryId }));
        if (r.error) { say(`تعذّر الحذف: ${runtimeErrorNote(r.error)}`, 'error'); return; }
        say('حُذف العنصر من ذاكرة الخادم.');
        delModal.close();
        await loadServerMemory();
    });
}

/* ───────────────────────── سجل النشاط الحي + أحداث الأمان + سجل التنفيذ (Phase 3 — Stage 7) ───────────────────────── */
// النشاط الحقيقي من ai_agent_activity عبر list_activity (عزل مالكين في
// الخادم) — بلا بذرة ساكنة. التفاصيل المعادة معرّفات وأكواد فقط، بلا محتوى
// مطالبات أو ذاكرة أو أسرار. أحداث الأمان = فلاتر عميل فوق نفس البيانات.
let serverActivity = [];
let serverActivityAvailable = null; // null = لم يُفحص بعد، true/false = نتيجة الفحص
const SECURITY_AUDIT_ACTIONS = new Set([
    'a2a.impersonation_rejected', 'approval.binding_rejected', 'tool.rejected',
    'memory.access_denied', 'memory.injection_pattern_seen', 'budget.exceeded',
    'task.illegal_transition', 'task.dead_letter', 'task.execution_failed',
]);
const ACTIVITY_ACTION_LABEL = {
    'task.created': 'إنشاء مهمة', 'task.transition': 'تغيير حالة مهمة', 'task.executed': 'اكتمال تنفيذ',
    'task.execution_failed': 'فشل تنفيذ', 'task.execution_blocked_budget': 'حظر تنفيذ (ميزانية)',
    'task.manual_retry': 'إعادة محاولة يدوية', 'task.dead_letter': 'رسالة ميتة (استنفاد محاولات)',
    'task.illegal_transition': 'انتقال حالة غير قانوني',
    'session.created': 'إنشاء جلسة تعاون',
    'a2a.message_sent': 'رسالة وكيل لوكيل', 'a2a.impersonation_rejected': 'رفض انتحال هوية',
    'strategy.coordinate_skipped': 'تخطي تنسيق (بلا مزوّد)', 'strategy.review_awaiting_approval': 'مراجعة بانتظار موافقة',
    'approval.requested': 'طلب موافقة', 'approval.decided': 'قرار موافقة', 'approval.cancelled': 'إلغاء موافقة',
    'approval.expired': 'انتهاء موافقة', 'approval.resumed': 'استئناف بعد اعتماد',
    'approval.binding_rejected': 'رفض ربط موافقة بالحمولة', 'approval.missing_skipped': 'تخطي الموزّع: فعل محمي بلا موافقة',
    'memory.created': 'إنشاء عنصر ذاكرة', 'memory.updated': 'تحديث عنصر ذاكرة', 'memory.deleted': 'حذف عنصر ذاكرة',
    'memory.granted': 'منح وصول لذاكرة', 'memory.revoked': 'إلغاء وصول لذاكرة', 'memory.expired': 'انتهاء عنصر ذاكرة',
    'memory.access_denied': 'رفض وصول لذاكرة', 'memory.injection_pattern_seen': 'نمط حقن في ذاكرة (عُومل كبيانات)',
    'tool.rejected': 'رفض أداة', 'budget.set': 'ضبط حد ميزانية', 'budget.deleted': 'حذف حد ميزانية',
    'budget.exceeded': 'تجاوز ميزانية', 'dispatcher.claimed': 'مطالبة موزّع بمهمة',
    'dispatcher.skipped': 'تخطي الموزّع لمهمة', 'dispatcher.stale_swept': 'كنس تنفيذ عالق',
};
function activityActionLabel(action) {
    return ACTIVITY_ACTION_LABEL[action] || action;
}
function activityAgentName(agentKey) {
    if (!agentKey) return 'الإنسان / النظام';
    return AGENT_NAME[agentKey] || agentKey;
}
function activityDetailText(e) {
    const d = e.details || {};
    const parts = [];
    if (d.task_id) parts.push(`مهمة ${String(d.task_id).slice(0, 8)}…`);
    if (d.execution_id) parts.push(`تنفيذ ${String(d.execution_id).slice(0, 8)}…`);
    if (d.failure_code) parts.push(`الكود: ${d.failure_code}`);
    if (d.reason) parts.push(String(d.reason).slice(0, 80));
    if (d.denied != null) parts.push(`مرفوض: ${d.denied}`);
    return parts.join(' · ');
}
async function loadServerActivity() {
    const { data, error } = await callHubRuntime(buildRuntimeBody('list_activity', { limit: 100 }));
    if (error || !data) {
        serverActivityAvailable = false;
        serverActivity = [];
    } else {
        serverActivityAvailable = true;
        serverActivity = Array.isArray(data.activity) ? data.activity : [];
    }
    renderActivity();
    renderAudit();
    renderSecurityEvents();
    renderExecutionHistoryOptions();
}
function renderActivity() {
    const q = ($('activitySearch').value || '').trim();
    const agent = $('activityAgentFilter').value || '';
    const box = $('activityTable');
    if (!box) return;
    if (!serverActivityAvailable) {
        box.innerHTML = stateBlock({ text: serverActivityAvailable === false ? 'سجل النشاط غير متاح — تحقق من نشر hub-agent-runtime (list_activity).' : 'جارٍ تحميل سجل النشاط…' });
        return;
    }
    const rows = serverActivity.filter((e) => {
        const label = activityActionLabel(e.action);
        const hay = `${label} ${e.action} ${activityAgentName(e.agent_key)} ${activityDetailText(e)}`;
        if (q && !hay.includes(q)) return false;
        if (agent === 'human') return !e.agent_key;
        if (agent) return e.agent_key === agent;
        return true;
    });
    if (!serverActivity.length) {
        box.innerHTML = stateBlock({ text: 'لا نشاط مسجل بعد — أول تنفيذ أو قرار أو رفض سيظهر هنا.' });
        return;
    }
    box.innerHTML = table(
        ['الوقت', 'الوكيل', 'الحدث'],
        rows,
        (e) => `<tr><td>${esc((e.created_at || '').slice(0, 19).replace('T', ' '))}</td><td>${esc(activityAgentName(e.agent_key))}</td><td>${esc(activityActionLabel(e.action))}${activityDetailText(e) ? ` <small>${esc(activityDetailText(e))}</small>` : ''}</td></tr>`,
        { empty: 'لا أحداث مطابقة.' },
    );
}
function renderSecurityEvents() {
    const list = $('securityEventList');
    if (!list) return;
    if (!serverActivityAvailable) {
        list.innerHTML = stateBlock({ text: 'أحداث الأمان غير متاحة — تحقق من نشر hub-agent-runtime (list_activity).' });
        return;
    }
    const rows = serverActivity.filter((e) => SECURITY_AUDIT_ACTIONS.has(e.action));
    if (!rows.length) {
        list.innerHTML = stateBlock({ text: 'لا أحداث أمان مسجلة — لا رفض انتحال ولا رفض أدوات ولا تجاوز ميزانية بعد.' });
        return;
    }
    list.innerHTML = table(
        ['الوقت', 'الوكيل', 'الحدث'],
        rows,
        (e) => `<tr><td>${esc((e.created_at || '').slice(0, 19).replace('T', ' '))}</td><td>${esc(activityAgentName(e.agent_key))}</td><td><strong>${esc(activityActionLabel(e.action))}</strong>${activityDetailText(e) ? ` <small>${esc(activityDetailText(e))}</small>` : ''}</td></tr>`,
        { empty: 'لا أحداث أمان.' },
    );
}
function renderExecutionHistoryOptions() {
    const sel = $('executionHistoryTask');
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = `<option value="">اختر مهمة خادم…</option>` + serverTasks.map((t) =>
        `<option value="${esc(t.id)}">${esc(t.title)} — ${esc(runtimeTaskStatusLabel(t.status))}</option>`).join('');
    if (serverTasks.some((t) => t.id === current)) { sel.value = current; } else { $('executionHistoryList').innerHTML = '<p class="panel-subtitle">لم تُختر مهمة بعد.</p>'; }
}
async function loadExecutionHistory() {
    const list = $('executionHistoryList');
    const sel = $('executionHistoryTask');
    if (!list || !sel) return;
    const taskId = sel.value;
    if (!taskId) {
        list.innerHTML = '<p class="panel-subtitle">لم تُختر مهمة بعد.</p>';
        return;
    }
    list.innerHTML = '<div class="skeleton skeleton-card"></div>';
    const { data, error } = await callHubRuntime(buildRuntimeBody('list_executions', { task_id: taskId }));
    if (error || !data) {
        list.innerHTML = stateBlock({ text: `سجل التنفيذ غير متاح — ${runtimeErrorNote(error) || 'تعذّر الوصول.'}` });
        return;
    }
    const executions = Array.isArray(data.executions) ? data.executions : [];
    if (!executions.length) {
        list.innerHTML = stateBlock({ text: 'لا تنفيذات مسجلة بعد لهذه المهمة.' });
        return;
    }
    list.innerHTML = executions.map((ex) => {
        const s = runtimeExecutionSummary(ex);
        return `<p><strong>${esc(s.status)}</strong> — ${esc(s.provider)} / ${esc(s.model)} — توكنات ${esc(s.tokens)} — ${esc(s.latency)}${s.error ? `<br><small>${esc(s.error)}</small>` : ''}</p>`;
    }).join('');
}

/* ───────────────────────── التكاملات ───────────────────────── */
// منطق الـ wizard الخالص (قابل للاختبار بلا DOM — يقرأ #wzKey مرة واحدة
// إلى الذاكرة فقط، في الخطوة 2).
function isValidHttpUrl(value) {
    try { const u = new URL(value); return u.protocol === 'http:' || u.protocol === 'https:'; } catch (e) { return false; }
}
function isValidDraft(d) {
    if (!d || typeof d !== 'object') return false;
    if (d.type !== undefined && !['api', 'mcp', 'cli'].includes(d.type)) return false;
    if (d.auth !== undefined && !['api-key', 'oauth', 'none'].includes(d.auth)) return false;
    if (d.endpoint !== undefined && d.endpoint !== '' && !isValidHttpUrl(d.endpoint)) return false;
    if (d.perms !== undefined && (typeof d.perms !== 'object' || d.perms === null)) return false;
    return true;
}
function sanitizeDraft(d) {
    return {
        type: ['api', 'mcp', 'cli'].includes(d?.type) ? d.type : 'api',
        auth: ['api-key', 'oauth', 'none'].includes(d?.auth) ? d.auth : 'api-key',
        endpoint: typeof d?.endpoint === 'string' ? d.endpoint.trim() : '',
        perms: {
            read: d?.perms?.read ?? true,
            write: !!d?.perms?.write,
            exec: !!d?.perms?.exec,
        },
    };
}

// ── حفظ Hub على الخادم (دوال خالصة، قابلة للاختبار بلا DOM) ─────────────
// السر لا يظهر هنا إطلاقاً إلا كوسيط يُمرَّر في جسم واحد إلى الخادم؛ هذه
// الدوال تبني الجسم وتقرأ الرد المعقَّم فقط — لا تخزين ولا تسجيل للسر.
/** هل تذهب هذه المسودة إلى الخادم (API بمفتاح) أم تبقى مسودة محلية؟ */
function isHubServerSave(draft) {
    if (!draft) return false;
    return (draft.type || 'api') === 'api' && (draft.auth || 'api-key') === 'api-key';
}
/** جسم hub_save: المسودة المعقَّمة + السر (مرة واحدة) + معرّف الربط عند التدوير. */
function buildHubSaveBody(integrationId, draft, secret) {
    const body = {
        action: 'hub_save',
        hub_integration_id: integrationId,
        draft: sanitizeDraft(draft),
        secret: typeof secret === 'string' ? secret : '',
    };
    const existing = draft?.server?.integration_id;
    if (existing) body.integration_id = existing;
    return body;
}
/** هل تحمل المسودة مؤشر خادم (حُفظت على الخادم من قبل)؟ */
function hasHubServerPointer(draft) {
    return !!(draft && draft.server && typeof draft.server.integration_id === 'string' && draft.server.integration_id);
}
/** يبني سجل المسودة بعد نجاح الحفظ على الخادم: وصفية + مؤشر خادم، بلا سر. */
function buildHubServerDraft(draft, serverInfo) {
    return {
        ...sanitizeDraft(draft),
        server: {
            integration_id: serverInfo.integration_id,
            provider: serverInfo.provider || '',
            last_test_status: 'not_tested',
            last_tested_at: null,
            last_test_message: '',
        },
    };
}
/** تسمية عربية لحالة الاختبار الأخيرة من الخادم — بلا أي نص خام من المزوّد. */
function hubTestStatusLabel(server) {
    if (!server) return 'لم يُختبر بعد';
    if (server.last_test_status === 'success') return 'آخر اختبار: ناجح';
    if (server.last_test_status === 'failed') return 'آخر اختبار: فاشل';
    return 'لم يُختبر بعد';
}
/** يقرأ رد ai-gateway/test بأمان: نجاح/رسالة/زمن فقط — بلا حقول خام. */
function readHubTestResult(data) {
    if (!data || typeof data !== 'object') return { ok: false, message: 'رد غير متوقع من الخادم.', latencyMs: null };
    return {
        ok: data.success === true,
        message: typeof data.message === 'string' && data.message ? data.message : (data.success === true ? 'تم الاتصال بنجاح.' : 'فشل الاختبار.'),
        latencyMs: typeof data.latency_ms === 'number' ? data.latency_ms : null,
    };
}
// يلتقط حقول الخطوة الحالية في نسخة العمل؛ يعيد رسالة خطأ أو null.
// لا يكتب حقلاً غير صالح أبداً؛ #wzKey يُقرأ إلى الذاكرة فقط في الخطوة 2.
function captureWizardStep(step, form, draft) {
    if (!form) return null;
    if (step === 0) {
        const type = form.querySelector('#wzType')?.value || 'api';
        if (!['api', 'mcp', 'cli'].includes(type)) return 'نوع التكامل غير صالح — اختر API أو MCP أو CLI.';
        if (draft.type && draft.type !== type) draft.endpoint = '';
        draft.type = type;
    }
    if (step === 1) {
        const auth = form.querySelector('#wzAuth')?.value || 'api-key';
        if (!['api-key', 'oauth', 'none'].includes(auth)) return 'طريقة المصادقة غير صالحة.';
        draft.auth = auth;
    }
    if (step === 2) {
        const endpoint = form.querySelector('#wzEndpoint')?.value.trim() || '';
        if (endpoint && !isValidHttpUrl(endpoint)) return 'نقطة النهاية ليست رابطاً صالحاً — استخدم http(s)://… أو اتركها فارغة.';
        draft.endpoint = endpoint;
        // المفتاح يُقرأ هنا مرة واحدة فقط، إلى نسخة العمل في الذاكرة (draft._key)
        // — لا يُكتب في localStorage أبدًا (sanitizeDraft يُسقطه)، ولا يُعرض
        // بعد إدخاله، ويُرسَل مرة واحدة عند الحفظ النهائي عبر hub_save.
        draft._key = form.querySelector('#wzKey')?.value || '';
    }
    if (step === 4) {
        draft.perms = {
            read: form.querySelector('#wzPermRead')?.checked || false,
            write: form.querySelector('#wzPermWrite')?.checked || false,
            exec: form.querySelector('#wzPermExec')?.checked || false,
        };
    }
    return null;
}

/**
 * تحميل التكاملات الحقيقية (list_integrations — قراءة فقط، بلا أسرار).
 * فشل التحميل لا يسقط الصفحة: البطاقات تعرض الخطأ بصراحة، والإعداد
 * من بطاقات الوكلاء يبقى متاحًا.
 */
async function loadIntegrations() {
    const { data, error } = await callHubRuntime(buildRuntimeBody("list_integrations", {}));
    if (error || !data) {
        integrationsAvailable = false;
        integrationsError = runtimeErrorNote(error) || "تعذّر الوصول إلى hub-agent-runtime.";
        serverIntegrations = [];
    } else {
        integrationsAvailable = true;
        integrationsError = '';
        serverIntegrations = Array.isArray(data.integrations) ? data.integrations : [];
    }
    renderIntegrations();
    renderComposerTargets();
    renderAgents();
    renderDirectory();
    renderParticipants();
    renderFlowAgents();
    renderKpis();
}
/** حالة بطاقة تكامل من الصف الحقيقي — دالة خالصة قابلة للاختبار. */
function integrationCardStatus(it, row) {
    if (it.id === 'future') return { statusLabel: 'غير متاح', tone: 'status-neutral' };
    if (it.id === 'mcp') return { statusLabel: 'يُدار من صفحة التكاملات', tone: 'status-neutral' };
    if (!row) return { statusLabel: 'غير مُكوَّن', tone: 'status-neutral' };
    if (!row.is_active) return { statusLabel: 'معطّل', tone: 'status-tone-warning' };
    return { statusLabel: 'مُكوَّن', tone: 'status-tone-success' };
}
function renderIntegrations() {
    const box = $('integrationCards');
    if (!box) return;
    if (integrationsAvailable === null) {
        box.innerHTML = '<div class="skeleton skeleton-card"></div>';
        return;
    }
    if (integrationsAvailable === false) {
        box.innerHTML = stateBlock({ text: `تعذّر تحميل التكاملات — ${integrationsError} الإعداد من بطاقات الوكلاء ما زال متاحًا.` });
        return;
    }
    box.innerHTML = INTEGRATIONS.map((it) => {
        const row = serverIntegrations.find((r) => r.provider === it.id) || null;
        const draft = drafts[it.id];
        const server = draft?.server;
        const st = integrationCardStatus(it, row);
        const configured = !!(row || server);
        const testLine = row
            ? `<p class="hub-agent-meta">مُكوَّن على الخادم — ${esc(hubTestStatusLabel(row))}${row.last_tested_at ? ` (${esc(row.last_tested_at)})` : ''}.</p>`
            : server ? `<p class="hub-agent-meta">مُكوَّن على الخادم — ${esc(hubTestStatusLabel(server))}${server.last_tested_at ? ` (${esc(server.last_tested_at)})` : ''}.</p>`
            : draft ? (isValidDraft(draft)
                ? '<p class="hub-agent-meta">مسودة محفوظة محلياً (بلا أسرار) — بانتظار الحفظ على الخادم.</p>'
                : '<p class="hub-agent-meta">مسودة محفوظة لكنها غير صالحة — افتح الإعداد لتصحيحها.</p>') : '';
        return `<article class="hub-agent-card">
            <div class="hub-agent-head">
                <span class="hub-agent-icon" aria-hidden="true">${esc(it.name.slice(0, 1))}</span>
                <div>
                    <h3 class="hub-agent-name">${esc(it.name)}</h3>
                    <p class="hub-agent-provider">${esc(it.desc)}</p>
                </div>
                <span class="pill ${esc(st.tone)}" style="margin-inline-start:auto"><span class="pill-dot"></span>${esc(st.statusLabel)}</span>
            </div>
            <p class="hub-agent-meta">${esc(it.note)}</p>
            ${testLine}
            <div class="hub-agent-actions">
                <button type="button" class="btn btn-primary btn-sm" data-integration-setup="${esc(it.id)}">${configured ? 'تعديل الاتصال' : 'إعداد الاتصال'}</button>
                <button type="button" class="btn btn-outline btn-sm" data-integration-test="${esc(it.id)}" ${configured ? '' : 'disabled title="احفظ الإعداد على الخادم أولاً"'}>اختبار الاتصال</button>
            </div>
        </article>`;
    }).join('');
    $('integrationCards').querySelectorAll('[data-integration-setup]').forEach((b) => b.addEventListener('click', () => openIntegrationWizard(b.dataset.integrationSetup)));
    $('integrationCards').querySelectorAll('[data-integration-test]').forEach((b) => b.addEventListener('click', () => testHubIntegration(b.dataset.integrationTest)));
}
/**
 * اختبار اتصال حقيقي عبر ai-gateway/test (فحص اعتماد المزوّد: probe لقائمة
 * الموديلات ثم ping توليد احتياطيًا). لا يُعرض نجاح قبل تأكيد الخادم، ولا
 * تُعرض أي استجابة خام من المزوّد — الرسالة المعقَّمة من البوابة فقط.
 * agent-manager/test_connection ليس بديلًا هنا: فحص وصول لوكيل Hermes فقط.
 */
async function testHubIntegration(integrationId) {
    const draft = drafts[integrationId];
    const row = serverIntegrations.find((r) => r.provider === integrationId);
    const integration_id = row?.id || draft?.server?.integration_id;
    if (!integration_id) {
        say('اختبار الاتصال يتطلب حفظ الإعداد على الخادم أولاً — افتح «إعداد الاتصال» واحفظ.', 'error');
        return;
    }
    say('جارٍ اختبار الاتصال مع المزوّد…');
    let data = null;
    let error = null;
    try {
        ({ data, error } = await supabase.functions.invoke('ai-gateway', { body: { action: 'test', integration_id } }));
    } catch (e) {
        error = e;
    }
    if (error) {
        say('تعذّر اختبار الاتصال: ' + (error.message || 'خطأ في الشبكة.'), 'error');
        return;
    }
    const result = readHubTestResult(data);
    // الحالة المعقَّمة فقط تُحفَظ محليًا (مؤشر خادم، بلا أسرار)؛ مصدر الحقيقة
    // هو صف external_integrations على الخادم (last_tested_at/status/message).
    drafts[integrationId] = {
        ...draft,
        server: {
            ...(draft?.server || {}),
            integration_id,
            provider: row?.provider || draft?.server?.provider || '',
            last_test_status: result.ok ? 'success' : 'failed',
            last_tested_at: new Date().toISOString(),
            last_test_message: result.message,
        },
    };
    saveLS(LS.drafts, drafts);
    await loadIntegrations();
    const outcomeMsg = result.ok
        ? `نجح اختبار الاتصال: ${result.message}${result.latencyMs !== null ? ` (${result.latencyMs}ms)` : ''}`
        : `فشل اختبار الاتصال: ${result.message}`;
    say(outcomeMsg, result.ok ? 'info' : 'error');
}
/**
 * الحفظ النهائي لتكامل API بمفتاح على الخادم (manage-external-integration hub_save).
 * السر (draft._key — ذاكرة فقط) يُرسَل مرة واحدة في جسم الطلب، ثم يُمسح من
 * نسخة العمل فورًا؛ لا يُكتب في localStorage أبدًا، ولا يُسجَّل في أي سجل.
 * يعيد true عند النجاح (المودال يُغلَق)، وfalse عند الفشل (المودال يبقى
 * مفتوحًا والخطأ معروض في #wzError، والمسودة في الذاكرة باقية لإعادة المحاولة
 * بعد إعادة إدخال المفتاح في خطوة «بيانات الاعتماد»).
 */
async function saveWizardToServer(integrationId, name, draft, body, modal) {
    const showError = (msg) => {
        const errEl = body.querySelector('#wzError');
        if (errEl) { errEl.hidden = false; errEl.textContent = msg; }
    };
    const secret = draft._key || '';
    if (!secret) {
        showError('أدخل مفتاح API في خطوة «بيانات الاعتماد» أولاً — المفتاح لا يُحفَظ في المتصفح، فيُعاد إدخاله عند كل حفظ.');
        return false;
    }
    let data = null;
    let error = null;
    try {
        ({ data, error } = await supabase.functions.invoke('manage-external-integration', {
            body: buildHubSaveBody(integrationId, draft, secret),
        }));
    } catch (e) {
        error = e;
    } finally {
        // نظافة فورية: السر لا يبقى في نسخة العمل بعد القراءة، نجح النداء أم فشل.
        draft._key = '';
    }
    if (error) {
        showError('تعذّر الحفظ على الخادم: ' + (error.message || 'خطأ في الشبكة.'));
        return false;
    }
    if (!data || !data.integration || !data.hub || !data.hub.integration_id) {
        showError('رد غير متوقع من الخادم — لم يُحفظ الإعداد. أعد المحاولة.');
        return false;
    }
    drafts[integrationId] = buildHubServerDraft(draft, data.hub);
    saveLS(LS.drafts, drafts);
    loadIntegrations(); // يعيد قراءة الصف الحقيقي من الخادم ويعيد الرسم.
    say(`حُفظ إعداد ${name} على الخادم (المفتاح مُشفَّر هناك). الحالة: مُكوَّن — اختبر الاتصال من بطاقة التكامل.`);
    modal.close();
    return true;
}
function openIntegrationWizard(integrationId) {
    const it = INTEGRATIONS.find((x) => x.id === integrationId);
    const agent = [ORCHESTRATOR_AGENT, ...realAgents].find((a) => a.id === integrationId);
    const name = it?.name || agent?.name || integrationId;
    const steps = ['النوع', 'المصادقة', 'بيانات الاعتماد', 'الاختبار', 'الأذونات', 'الحفظ'];
    let step = 0;
    // نسخة عمل عميقة: التعديلات الجزئية لا تمس المسودة المحفوظة إطلاقاً؛
    // الكتابة في drafts + localStorage تتم في الحفظ النهائي فقط.
    const draft = deepCopy(drafts[integrationId] || {});
    const modal = openModal({
        title: `إعداد الاتصال — ${name}`,
        wide: true,
        html: `<div id="wizardBody"></div>`,
    });
    const body = modal.body.querySelector('#wizardBody');
    function renderStep() {
        const stepHtml = `
            <div class="hub-wizard-steps">${steps.map((s, i) => `<span class="hub-wizard-step ${i === step ? 'is-active' : ''}">${i + 1}. ${esc(s)}</span>`).join('')}</div>
            <form class="hub-form-grid" id="wizardForm" novalidate>
                ${step === 0 ? `
                    <label>نوع التكامل
                        <select class="form-control" id="wzType">
                            <option value="api" ${!draft.type || draft.type === 'api' ? 'selected' : ''}>API — عبر ai-gateway</option>
                            <option value="mcp" ${draft.type === 'mcp' ? 'selected' : ''}>MCP — خادم مخصص</option>
                            <option value="cli" ${draft.type === 'cli' ? 'selected' : ''}>CLI — تنفيذ محلي</option>
                        </select></label>
                    <p class="panel-subtitle">النوع يحدد العقد المتوقع: API بصيغة OpenAI، أو MCP عبر mcp_servers، أو CLI بأمر تشغيل.</p>` : ''}
                ${step === 1 ? `
                    <label>طريقة المصادقة
                        <select class="form-control" id="wzAuth">
                            <option value="api-key" ${!draft.auth || draft.auth === 'api-key' ? 'selected' : ''}>مفتاح API</option>
                            <option value="oauth" ${draft.auth === 'oauth' ? 'selected' : ''}>OAuth</option>
                            <option value="none" ${draft.auth === 'none' ? 'selected' : ''}>بلا مصادقة (محلي فقط)</option>
                        </select></label>
                    <p class="panel-subtitle">OAuth يتطلب إعداد مزوّد الهوية أولاً — غير متاح في هذه النسخة.</p>` : ''}
                ${step === 2 ? `
                    <label>مفتاح API
                        <input type="password" class="form-control" id="wzKey" autocomplete="off" placeholder="يُدخل هنا ولا يُعرض بعد الحفظ أبداً"></label>
                    <p class="hub-secret-note">يُقرأ المفتاح مرة واحدة ويُرسَل إلى الخادم ليُشفَّر هناك — لا يُحفظ في المتصفح ولا في أي ملف أمامي، ولا يُعرض بعد إدخاله؛ إن عدت إلى هذه الخطوة أعد إدخاله.</p>
                    <label>نقطة النهاية (اختياري — تُترك فارغة لاستخدام الافتراضي الموثق)
                        <input type="url" class="form-control" id="wzEndpoint" dir="ltr" placeholder="https://…" value="${esc(draft.endpoint || '')}"></label>` : ''}
                ${step === 3 ? `
                    <p class="panel-subtitle">الاختبار الحقيقي يتم بعد الحفظ على الخادم، من زر «اختبار الاتصال» في بطاقة التكامل — عبر ai-gateway/test (فحص اعتماد المزوّد: probe للموديلات ثم ping توليد). فحص agent-manager/test_connection هو فحص وصول لوكيل Hermes فقط، وليس اختبار اعتماد مزوّد.</p>
                    <p class="state-block"><span class="state-title">النتيجة: لم يُختبر</span><br><span class="state-text">لا ندّعي نجاح اتصال لم يحدث. احفظ الإعداد على الخادم أولاً، ثم اختبر من البطاقة.</span></p>` : ''}
                ${step === 4 ? `
                    <fieldset style="border:1px solid var(--color-border);border-radius:var(--r-md);padding:var(--sp-3)">
                        <legend>الأذونات المطلوبة للوكيل</legend>
                        <label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" id="wzPermRead" ${draft.perms?.read ?? true ? 'checked' : ''}> قراءة السياق المشترك</label>
                        <label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" id="wzPermWrite" ${draft.perms?.write ? 'checked' : ''}> كتابة مسودات فقط (بلا تنفيذ)</label>
                        <label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" id="wzPermExec" ${draft.perms?.exec ? 'checked' : ''}> تنفيذ مهام — يتطلب موافقة بشرية لكل عملية حساسة</label>
                    </fieldset>
                    <p class="panel-subtitle">الوكيل لا يكتسب أي صلاحية بمجرد مشاركته في محادثة — الأذونات هنا صريحة وقابلة للسحب.</p>` : ''}
                ${step === 5 ? `
                    <p class="panel-subtitle">${isHubServerSave(draft)
                        ? 'الحفظ يرسل المفتاح مرة واحدة إلى الخادم (manage-external-integration hub_save) ليُشفَّر في external_integrations.credentials_encrypted. عند نجاح الحفظ تُستبدَل المسودة المحلية بمؤشر خادم، ويصبح التكامل «مُكوَّنًا» — اختبر الاتصال بعدها من بطاقة التكامل.'
                        : 'الحفظ في هذه النسخة: مسودة محلية بلا أسرار (النوع + طريقة المصادقة + نقطة النهاية + الأذونات فقط). المفتاح لا يُحفظ. الحالة تبقى «غير مُكوَّن» حتى الحفظ على الخادم.'}</p>` : ''}
                <p class="hub-secret-note" id="wzError" hidden></p>
                <div class="hub-approval-actions">
                    ${step > 0 ? '<button type="button" class="btn btn-outline btn-sm" id="wzBack">السابق</button>' : ''}
                    ${step < steps.length - 1 ? '<button type="submit" class="btn btn-primary btn-sm">التالي</button>' : `<button type="submit" class="btn btn-primary btn-sm">${isHubServerSave(draft) ? 'حفظ على الخادم (يُشفَّر المفتاح هناك)' : 'حفظ المسودة (بلا أسرار)'}</button>`}
                </div>
            </form>`;
        body.innerHTML = stepHtml;
        const form = body.querySelector('#wizardForm');
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            // إعداد غير صالح يوقف التقدّم بخطأ داخلي، ولا يُعرض أبداً كمُكوَّن.
            const err = captureWizardStep(step, form, draft);
            if (err) {
                const errEl = body.querySelector('#wzError');
                if (errEl) { errEl.hidden = false; errEl.textContent = err; }
                return;
            }
            if (step < steps.length - 1) { step += 1; renderStep(); return; }
            // الحفظ النهائي: API بمفتاح → الخادم (hub_save)؛ غيره → مسودة محلية.
            if (isHubServerSave(draft)) {
                const saved = await saveWizardToServer(integrationId, name, draft, body, modal);
                if (!saved) return; // الخطأ معروض داخل المودال؛ المسودة في الذاكرة باقية للمحاولة.
                return;
            }
            drafts[integrationId] = sanitizeDraft(draft);
            saveLS(LS.drafts, drafts);
            renderIntegrations();
            say(`حُفظت مسودة إعداد ${name} محلياً (بلا أسرار). الحالة: غير مُكوَّن حتى الحفظ على الخادم.`);
            modal.close();
        });
        const back = body.querySelector('#wzBack');
        if (back) back.addEventListener('click', () => {
            // «السابق» يلتقط حقول الخطوة الحالية أولاً — بلا فقدان بيانات.
            // خطأ التحقق هنا لا يحبس المستخدم في الخطوة؛ القيمة غير الصالحة
            // لا تُكتب أصلاً، فتبقى القيمة السابقة في المسودة.
            captureWizardStep(step, form, draft);
            step -= 1;
            renderStep();
        });
    }
    renderStep();
}

/* ───────────────────────── سجل تدقيق الموافقات — أحداث approval.* الحقيقية ─────────────────────────
 * المصدر: ai_agent_activity عبر list_activity (نفس سجل النشاط) — كل قرار
 * موافقة أو رفض أو إلغاء أو انتهاء يُسجَّل هناك مع الوقت والفاعل. بلا سجل
 * محلي إطلاقًا: إن لم تصل أحداث النشاط، يُعرض الخطأ بصراحة.
 */
const APPROVAL_AUDIT_ACTIONS = new Set(['approval.requested', 'approval.decided', 'approval.cancelled', 'approval.expired', 'approval.resumed', 'approval.binding_rejected']);
function renderAudit() {
    const box = $('auditTrail');
    if (!box) return;
    if (!serverActivityAvailable) {
        box.innerHTML = stateBlock({ text: serverActivityAvailable === false ? 'سجل التدقيق غير متاح — تحقق من نشر hub-agent-runtime (list_activity).' : 'جارٍ تحميل سجل التدقيق…' });
        return;
    }
    const rows = serverActivity.filter((e) => APPROVAL_AUDIT_ACTIONS.has(e.action));
    if (!rows.length) {
        box.innerHTML = stateBlock({ text: 'لا قرارات موافقة مسجلة بعد — أول طلب أو قرار سيظهر هنا.' });
        return;
    }
    box.innerHTML = table(
        ['الوقت', 'الوكيل', 'القرار'],
        rows,
        (e) => `<tr><td>${esc((e.created_at || '').slice(0, 19).replace('T', ' '))}</td><td>${esc(activityAgentName(e.agent_key))}</td><td>${esc(activityActionLabel(e.action))}${activityDetailText(e) ? ` <small>${esc(activityDetailText(e))}</small>` : ''}</td></tr>`,
        { empty: 'لا قرارات موافقة.' },
    );
}

/* ───────────────────────── التحليلات ───────────────────────── */
function renderAnalyticsBars() {
    const counts = SERVER_TASK_STATUSES.map((s) => ({
        label: runtimeTaskStatusLabel(s),
        value: serverTasks.filter((t) => t.status === s).length,
        tone: s === 'completed' ? 'meter-fill--success' : (s === 'failed' || s === 'dead_letter') ? 'meter-fill--danger' : '',
    }));
    $('analyticsBars').innerHTML = bars(counts);
}

/* ───────────────────────── أنماط التعاون + إعدادات ───────────────────────── */
function applyMode(m, { silent = false } = {}) {
    // قيمة خارج مفاتيح MODE_LABEL تُتجاهل: يبقى النمط السابق ولا تُحفظ.
    if (!Object.prototype.hasOwnProperty.call(MODE_LABEL, m)) return;
    mode = m;
    try { localStorage.setItem(LS.mode, m); } catch (e) { /* تجاهل */ }
    document.querySelectorAll('[data-mode-select]').forEach((b) => {
        b.closest('.hub-mode-card')?.classList.toggle('is-selected', b.dataset.modeSelect === m);
    });
    document.querySelectorAll('.hub-mode-card').forEach((c) => c.classList.toggle('is-selected', c.dataset.mode === m));
    $('modeSelectedNote').innerHTML = `النمط الافتراضي الحالي: <strong>${esc(MODE_LABEL[m] || m)}</strong>. يُحفظ اختيارك محلياً في هذا المتصفح.`;
    const sel = $('defaultModeSelect');
    if (sel) sel.value = m;
    if (!silent) say(`النمط الافتراضي الآن: ${MODE_LABEL[m] || m}.`);
}
function openNewAgent(editKey = null) {
    const existing = editKey ? drafts[editKey] : null;
    const modal = openModal({
        title: existing ? 'تعديل مسودة وكيل' : 'تسجيل وكيل جديد',
        html: `<form class="hub-form-grid" id="newAgentForm" novalidate>
            <label>اسم العرض <input type="text" class="form-control" id="naName" required maxlength="80" placeholder="مثال: وكيل المراجعة" value="${esc(existing?.name || '')}"></label>
            <label>المزوّد <input type="text" class="form-control" id="naProvider" maxlength="80" placeholder="مثال: OpenAI" value="${esc(existing?.provider || '')}"></label>
            <label>نوع الاتصال
                <select class="form-control" id="naType">
                    <option value="api" ${!existing || existing.type === 'api' ? 'selected' : ''}>API</option>
                    <option value="cli" ${existing?.type === 'cli' ? 'selected' : ''}>CLI</option>
                    <option value="mcp" ${existing?.type === 'mcp' ? 'selected' : ''}>MCP</option>
                    <option value="internal" ${existing?.type === 'internal' ? 'selected' : ''}>داخلي مخصص</option>
                    <option value="browser" ${existing?.type === 'browser' ? 'selected' : ''}>متصفح (حيثما يُسمح فقط)</option>
                </select></label>
            <p class="panel-subtitle">التسجيل الحي يتطلب صفاً في ai_agents عبر agent-manager (صلاحية إدارية) — من صفحة الوكلاء. النموذج هنا يحفظ مسودة محلية فقط حتى تُسجَّل.</p>
            <p class="hub-secret-note" id="naError" hidden></p>
            <button type="submit" class="btn btn-primary">حفظ كمسودة محلية</button>
        </form>`,
    });
    $('newAgentForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const name = $('naName').value.trim();
        if (!name) {
            $('naError').hidden = false;
            $('naError').textContent = 'اسم العرض مطلوب.';
            return;
        }
        // التعديل يحفظ تحت المفتاح نفسه — بلا مفاتيح مكررة.
        saveAgentDraft(drafts, { key: editKey, name, provider: $('naProvider').value.trim(), type: $('naType').value });
        saveLS(LS.drafts, drafts);
        renderAgents();
        renderDirectory();
        say(`حُفظت مسودة الوكيل «${name}» محلياً. التسجيل الحي يتطلب agent-manager.`);
        modal.close();
    });
}
/**
 * جلسة تعاون جديدة — تُنشأ على الخادم فعلًا (create_session) بالهدف والنمط
 * والمشاركين المختارين؛ فشل الإنشاء يُعرض في النموذج ولا تُفتح أي جلسة
 * وهمية. المنسّق مشارك دائمًا على الخادم (يضيفه create_session نفسه).
 */
function openNewCollab() {
    const participants = [ORCHESTRATOR_AGENT, ...realAgents].map(displayAgent);
    const modal = openModal({
        title: 'جلسة تعاون جديدة',
        html: `<form class="hub-form-grid" id="newCollabForm" novalidate>
            <label>هدف الجلسة <input type="text" class="form-control" id="ncGoal" required maxlength="200" placeholder="ماذا نريد أن ننجز؟"></label>
            <label>نمط التعاون
                <select class="form-control" id="ncMode">
                    ${Object.entries(MODE_LABEL).map(([k, v]) => `<option value="${esc(k)}" ${k === mode ? 'selected' : ''}>${esc(v)}</option>`).join('')}
                </select></label>
            <fieldset style="border:1px solid var(--color-border);border-radius:var(--r-md);padding:var(--sp-3)">
                <legend>الوكلاء المشاركون</legend>
                ${participants.length ? participants.map((a) => `<label style="display:flex;gap:.5rem;align-items:center;font-weight:400">
                    <input type="checkbox" value="${esc(a.id)}" ${a.id === 'orchestrator' ? 'checked' : ''}> ${esc(a.name)} — ${esc(a.statusLabel)}</label>`).join('')
                    : '<p class="panel-subtitle">لا وكلاء مسجلون بعد — المنسّق وحده مشارك.</p>'}
            </fieldset>
            <p class="panel-subtitle">تُنشأ الجلسة على الخادم عبر hub-agent-runtime — بلا جلسة وهمية؛ ورسائل الوكلاء فيها (A2A) تتطلب مهمة خادم مرتبطة بها.</p>
            <p class="hub-secret-note" id="ncError" hidden></p>
            <button type="submit" class="btn btn-primary">إنشاء الجلسة</button>
        </form>`,
    });
    $('newCollabForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const goal = $('ncGoal').value.trim();
        const errEl = $('ncError');
        const showErr = (m) => { errEl.hidden = false; errEl.textContent = m; };
        if (!goal) { showErr('هدف الجلسة مطلوب.'); return; }
        const chosen = Array.from(document.querySelectorAll('#newCollabForm input[type="checkbox"]:checked')).map((c) => c.value)
            .filter((k) => k !== 'orchestrator');
        applyMode($('ncMode').value, { silent: true });
        const s = await callHubRuntime(buildRuntimeBody('create_session', {
            title: goal, mode: $('ncMode').value,
            agents: chosen.map((k) => ({ agent_key: k === 'mimo' ? 'muse-assistant' : k })),
        }));
        if (s.error || !s.data?.session?.id) { showErr(`تعذّر إنشاء الجلسة: ${runtimeErrorNote(s.error)}`); return; }
        // الجلسة المنشأة من المعالج تصبح جلسة مساحة العمل — خيطها فارغ عند
        // الإنشاء فيظهر فراغ صادق، لا رسالة نظام مزيّفة كسجل.
        workspaceSession = { id: s.data.session.id, title: goal, mode: $('ncMode').value, participants: chosen };
        saveWorkspaceSession(workspaceSession);
        messages = [];
        renderTimeline();
        renderSessionIntel();
        say('فُتحت جلسة التعاون الجديدة على الخادم.');
        modal.close();
        showSection('workspace');
    });
}

/* ───────────────────────── ربط الخادم: مهام/تنفيذ/A2A/موافقات ───────────────────────── */
// عبر hub-agent-runtime مباشرةً بـ fetch مع JWT الجلسة — وليس
// supabase.functions.invoke، لأن invoke يخفي جسم JSON للأخطاء غير 2xx
// خلف FunctionsHttpError، فتضيع رسائل الخادم العربية. أي فشل هنا يُعرض
// كما هو بصراحة، ولا يُعرض نجاح لم يؤكده الخادم.
const HUB_RUNTIME_URL = () => `${supabase.supabaseUrl}/functions/v1/hub-agent-runtime`;

/** جسم طلب runtime: action + معاملات معرّفة فقط (بلا undefined). */
function buildRuntimeBody(action, params) {
    const body = { action };
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined) body[k] = v;
    return body;
}
/** يقرأ رد runtime بأمان: نجاح/رسالة/خطأ فقط — بلا حقول خام. */
function readRuntimeResult(data) {
    if (!data || typeof data !== "object") return { ok: false, message: "رد غير متوقع من الخادم.", error: "رد غير متوقع من الخادم." };
    if (typeof data.error === "string" && data.error) return { ok: false, message: data.error, error: data.error };
    return { ok: true, message: typeof data.message === "string" ? data.message : "", error: null };
}
/** تسمية عربية لحالات مهام الخادم. */
function runtimeTaskStatusLabel(status) {
    return {
        pending: "معلّقة", queued: "في الانتظار", running: "قيد التنفيذ",
        waiting_for_agent: "بانتظار وكيل", waiting_for_approval: "بانتظار موافقة",
        completed: "مكتملة", failed: "فاشلة", cancelled: "ملغاة", dead_letter: "رسالة ميتة",
        assigned: "مُسندة", waiting: "بانتظار وكيل", review: "قيد المراجعة", approval: "بانتظار الموافقة",
    }[status] || status;
}
/** جسم create_task من نموذج مهمة الخادم — تحقق شكلي فقط؛ الخادم يتحقق فعليًا. */
function buildCreateServerTaskBody({ title, description, agentKeys, strategy, priority, sessionTitle }) {
    const agents = (agentKeys || []).map((k, i) => ({
        agent_key: k,
        role: strategy === "coordinator" && i === 0 ? "coordinator" : (strategy === "review" && i === 1 ? "reviewer" : "assignee"),
    }));
    const body = {
        title: String(title || "").trim(),
        description: String(description || "").trim(),
        agents,
        strategy: strategy || "direct",
        priority: priority || "medium",
    };
    if (sessionTitle && String(sessionTitle).trim()) body.session_title = String(sessionTitle).trim();
    return body;
}
/** جسم send_message (A2A) من المنسّق إلى وكيل مشارك. */
function buildA2AMessageBody({ sessionId, taskId, recipientKey, text }) {
    return {
        session_id: sessionId,
        task_id: taskId || null,
        sender_agent_key: "orchestrator",
        recipient_agent_key: recipientKey,
        message_type: "agent.message",
        payload: { text: String(text || "").trim() },
        correlation_id: `ui-${Date.now()}`,
    };
}
/** حقول عرض معقَّمة لصف تنفيذ واحد (بلا نصوص خام طويلة). */
function runtimeExecutionSummary(ex) {
    if (!ex || typeof ex !== "object") return { status: "—", provider: "—", model: "—", tokens: "—", latency: "—", error: "" };
    return {
        status: ex.status || "—",
        provider: ex.provider || "—",
        model: ex.model || "—",
        tokens: `${Number(ex.input_tokens) || 0}+${Number(ex.output_tokens) || 0}`,
        latency: typeof ex.latency_ms === "number" ? `${ex.latency_ms}ms` : "—",
        error: typeof ex.error_message === "string" ? ex.error_message : "",
    };
}
/**
 * حالة بطاقة Hermes من رد إجراء hermes_status — خالصة وقابلة للاختبار.
 * «متاح» تعني: الصف موجود + المفتاح محفوظ + فحص /health ناجح. لا يُعرض
 * «متصل» أبدًا قبل نجاح الفحص؛ ولا يُكشَف أي سر في أي حالة.
 */
function hermesCardStatus(s) {
    if (!s || typeof s !== "object" || s.available === false) return { status: "not-connected", statusLabel: "غير متصل", statusTone: "status-neutral", note: "وكيل Hermes غير مسجّل في ai_agents — سجّله من صفحة الوكلاء أولاً." };
    if (!s.agent || s.agent.has_key !== true) return { status: "not-connected", statusLabel: "بلا مفتاح", statusTone: "status-tone-warning", note: "صف Hermes موجود بلا مفتاح محفوظ — أضف المفتاح من صفحة الوكلاء." };
    if (s.health && s.health.ok === true) return { status: "local", statusLabel: "متاح", statusTone: "status-tone-success", note: "الوكيل يعمل والمفتاح محفوظ على الخادم — التنفيذ من الـ Hub عبر hub-agent-runtime." };
    return { status: "not-connected", statusLabel: "تعذّر الوصول", statusTone: "status-tone-warning", note: "صف Hermes موجود والمفتاح محفوظ، لكن فحص /health فشل — تحقق من تشغيل الوكيل." };
}

let hermesStatus = null; // آخر رد hermes_status (بلا أسرار أبدًا)
/**
 * عرض الوكيل مع تراكب التوفر الحي — الكائن المُدخَل لا يُعدَّل أبدًا:
 * الحالة الحية تراكب منفصل يُعاد اشتقاقه عند كل رسم، فيبقى تبدّل المستخدم
 * نظيفًا (يُصفَّر hermesStatus/mimoStatus في applyOwnerIsolation) وتبقى
 * قاعدة «لا مسار يضع وكيلًا في حالة متصل» سليمة: لا إسناد statusLabel
 * هنا إطلاقًا. التراكبات: hermes-agent ← hermes_status، وmimo ←
 * mimo_status، وmuse ← تكامل Meta الحي (قائمة التكاملات أو مؤشر المسودة).
 */
function displayAgent(a) {
    if (!a || typeof a !== "object") return a;
    if (a.id === "mimo" && mimoStatus) {
        const st = mimoCardStatus(mimoStatus);
        return {
            ...a,
            status: st.status, statusLabel: st.statusLabel, statusTone: st.statusTone, note: st.note,
            lastActivity: mimoStatus.available === true ? "يعمل الآن" : "—",
            activity: mimoStatus.available === true ? "يرد عبر الجسر" : "غير متصل",
        };
    }
    if (a.id === "muse" && (integrationIsLive(serverIntegrations, "muse") || hasHubServerPointer(drafts && drafts["muse"]))) {
        return {
            ...a,
            status: "local", statusLabel: "متاح", statusTone: "status-tone-success",
            note: "تكامل Meta مُكوَّن على الخادم — التنفيذ عبر ai-gateway.",
            lastActivity: "يعمل الآن", activity: "يرد عبر المزوّد",
        };
    }
    if (a.id !== "hermes-agent" || !hermesStatus) return a;
    const st = hermesCardStatus(hermesStatus);
    return {
        ...a,
        status: st.status, statusLabel: st.statusLabel, statusTone: st.statusTone, note: st.note,
        lastActivity: hermesStatus.health && hermesStatus.health.ok === true ? "يعمل الآن" : "—",
        activity: hermesStatus.health && hermesStatus.health.ok === true ? "فحص الصحة ناجح" : "غير متصل",
    };
}
/** يحدّث حالة Hermes من الخادم — فشلها لا يسقط الصفحة؛ البطاقة تبقى «غير متصل». */
async function loadHermesStatus() {
    const { data, error } = await callHubRuntime(buildRuntimeBody("hermes_status", {}));
    if (error || !data) { hermesStatus = null; return; }
    hermesStatus = data;
    renderAgents();
    renderDirectory();
    renderParticipants();
    renderFlowAgents();
    renderKpis();
}

let serverTasks = [];
let serverTasksAvailable = null; // null = لم يُفحص بعد، true/false = نتيجة الفحص
let serverTasksError = '';
let serverApprovals = [];
let serverA2ASelected = null; // { task, assignments }

/** نداء agent-manager — نفس نمط callHubRuntime (fetch + JWT) لأن invoke
 *  يخفي جسم JSON للأخطاء غير 2xx. يعيد {data, error} فقط. */
const AGENT_MANAGER_URL = () => `${supabase.supabaseUrl}/functions/v1/agent-manager`;
async function callAgentManager(action, params) {
    let session = null;
    try { session = (await supabase.auth.getSession()).data?.session || null; } catch (e) { session = null; }
    if (!session?.access_token) return { data: null, error: "لا جلسة دخول — سجّل الدخول أولاً." };
    let res;
    try {
        res = await fetch(AGENT_MANAGER_URL(), {
            method: "POST",
            headers: { "Content-Type": "application/json", apikey: supabase.supabaseKey, Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({ action, ...(params || {}) }),
        });
    } catch (e) {
        return { data: null, error: "تعذّر الوصول إلى الخادم: " + (e?.message || "خطأ في الشبكة.") };
    }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) return { data, error: (data && typeof data.error === "string" && data.error) || `خطأ من الخادم (${res.status}).` };
    if (data && typeof data.error === "string" && data.error) return { data, error: data.error };
    return { data, error: null };
}

/* ── مؤشرات الأداء من المصادر الحقيقية نفسها — بلا أي رقم مختلق ── */
function liveAgentCount() {
    return [ORCHESTRATOR_AGENT, ...realAgents].map(displayAgent).filter((a) => a.status === 'local').length;
}
function renderKpis() {
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    const total = realAgents.length + 1; // الوكلاء الحقيقيون + المنسّق المحلي
    const live = liveAgentCount();
    const activeTasks = serverTasks.filter((t) => !['completed', 'failed', 'cancelled', 'dead_letter'].includes(t.status)).length;
    const doneTasks = serverTasks.filter((t) => t.status === 'completed').length;
    const failedTasks = serverTasks.filter((t) => t.status === 'failed' || t.status === 'dead_letter').length;
    const sessions = new Set(serverTasks.filter((t) => t.session_id && !['completed', 'failed', 'cancelled', 'dead_letter'].includes(t.status)).map((t) => t.session_id)).size;
    const pending = serverApprovals.length;
    const avgLatency = lastUsageData?.totals?.avg_latency_ms;
    set('kpiTotalAgents', agentsAvailable === false ? '—' : String(total));
    set('kpiConnectedAgents', agentsAvailable === false ? '—' : String(live));
    set('kpiActiveTasks', serverTasksAvailable === false ? '—' : String(activeTasks));
    set('kpiPendingApprovals', String(pending));
    set('anTotalAgents', agentsAvailable === false ? '—' : String(total));
    set('anConnectedAgents', agentsAvailable === false ? '—' : String(live));
    set('anActiveSessions', serverTasksAvailable === false ? '—' : String(sessions));
    set('anCompletedTasks', serverTasksAvailable === false ? '—' : String(doneTasks));
    set('anFailedTasks', serverTasksAvailable === false ? '—' : String(failedTasks));
    set('anAvgLatency', avgLatency == null ? '—' : `${avgLatency}ms`);
}
/** خيارات المؤلّف من الوكلاء الحقيقيين + المزوّدين الأحياء فقط. */
function composerTargets() {
    const targets = [{ value: '', label: 'كل المشاركين' }];
    for (const a of [ORCHESTRATOR_AGENT, ...realAgents].map(displayAgent)) {
        targets.push({ value: a.id, label: `${a.name} — ${a.statusLabel}` });
    }
    for (const p of PROVIDER_TARGETS) {
        if (integrationIsLive(serverIntegrations, p.integration) || hasHubServerPointer(drafts[p.integration])) {
            targets.push({ value: p.id, label: `${p.name} — متاح` });
        }
    }
    return targets;
}
function renderComposerTargets() {
    const sel = $('composerAgent');
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = composerTargets().map((t) =>
        `<option value="${esc(t.value)}">${esc(t.label)}</option>`).join('');
    if (composerTargets().some((t) => t.value === current)) sel.value = current;
}
/** عقد مخطط التدفق من الوكلاء الحقيقيين وحالاتهم الحية. */
function renderFlowAgents() {
    const box = $('hubFlowAgents');
    if (!box) return;
    if (agentsAvailable === null) {
        box.innerHTML = '<span class="hub-flow-node">جارٍ تحميل الوكلاء…</span>';
        return;
    }
    if (agentsAvailable === false) {
        box.innerHTML = `<span class="hub-flow-node hub-flow-node--off">تعذّر تحميل الوكلاء — ${esc(agentsError)}</span>`;
        return;
    }
    const agents = realAgents.map(displayAgent);
    if (!agents.length) {
        box.innerHTML = '<span class="hub-flow-node hub-flow-node--off">لا وكلاء مسجلون بعد</span>';
        return;
    }
    box.innerHTML = agents.map((a, i) => `${i > 0 ? '<span class="hub-flow-link hub-flow-link--off" aria-hidden="true">↔</span>' : ''}<span class="hub-flow-node ${a.status === 'local' ? '' : 'hub-flow-node--off'}">${esc(a.name)} <small>${esc(a.statusLabel)}</small></span>`).join('');
}
/** خيارات نماذج مهام الخادم: الوكلاء الحقيقيون + المزوّدون الأحياء. */
function serverTaskAgentOptions() {
    const opts = realAgents.map((a) => ({ key: a.slug || a.id, label: a.name }));
    for (const p of PROVIDER_TARGETS) {
        if (integrationIsLive(serverIntegrations, p.integration) || hasHubServerPointer(drafts[p.integration])) {
            opts.push({ key: p.id, label: p.name });
        }
    }
    return opts;
}

/** إجراءات قراءة خالصة: إعادة محاولتها بعد فشل شبكي آمنة (بلا أثر جانبي). */
const HUB_READ_ACTIONS = new Set([
    "list_tasks", "get_task", "list_executions", "list_messages",
    "list_approvals", "hermes_status", "mimo_status", "list_activity",
    "memory_list", "memory_get", "memory_search", "memory_list_permissions",
    "memory_check_access", "list_tools", "check_tool", "get_usage",
    "list_budgets", "list_integrations",
]);
function isHubReadAction(action) { return HUB_READ_ACTIONS.has(String(action || "")); }
/** مهلة العميل لكل إجراء: التنفيذ قد ينادي مزوّدًا حتى 120 ثانية على الخادم. */
function hubRuntimeTimeoutMs(action) {
    if (action === "execute" || action === "run_strategy") return 170000;
    if (isHubReadAction(action)) return 30000;
    return 60000;
}
async function callHubRuntime(body) {
    const action = String(body?.action || "");
    const readOnly = isHubReadAction(action);
    // محاولتان للقراءة (فشل شبكي عابر لا يُسقط القسم)، وواحدة للكتابة
    // حتى لا يتكرر إنشاء/تنفيذ/إرسال. 401 وحده يُعاد بعد تجديد الجلسة
    // لأن الطلب لم يُنفَّذ أصلًا عند رفض المصادقة.
    const maxAttempts = readOnly ? 3 : 1;
    let refreshed = false;
    let lastNetworkError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let session = null;
        try { session = (await supabase.auth.getSession()).data?.session || null; } catch (e) { session = null; }
        if (!session?.access_token) return { data: null, error: "لا جلسة دخول — سجّل الدخول أولاً." };
        const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), hubRuntimeTimeoutMs(action)) : null;
        let res;
        try {
            res = await fetch(HUB_RUNTIME_URL(), {
                method: "POST",
                headers: {
                    "Content-Type": "application/json", apikey: supabase.supabaseKey,
                    Authorization: `Bearer ${session.access_token}`,
                    "x-request-id": (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `ui-${Date.now()}-${attempt}`),
                },
                body: JSON.stringify(body),
                ...(controller ? { signal: controller.signal } : {}),
            });
        } catch (e) {
            lastNetworkError = e;
            if (attempt < maxAttempts) {
                await new Promise((r) => setTimeout(r, 800 * attempt));
                continue;
            }
            const timedOut = e?.name === "AbortError";
            return { data: null, error: timedOut
                ? `انتهت مهلة الاتصال بالخادم (${Math.round(hubRuntimeTimeoutMs(action) / 1000)} ثانية) — أعد المحاولة.`
                : "تعذّر الوصول إلى الخادم: " + (e?.message || "خطأ في الشبكة.") };
        } finally {
            if (timer) clearTimeout(timer);
        }
        let data = null;
        try { data = await res.json(); } catch (e) { data = null; }
        if (res.status === 401 && !refreshed && (attempt < maxAttempts || !readOnly)) {
            refreshed = true;
            try {
                const { data: refreshedData } = await supabase.auth.refreshSession();
                if (refreshedData?.session?.access_token) {
                    // إعادة واحدة بجلسة مجدَّدة — حتى للكتابة، فالطلب رُفض قبل التنفيذ.
                    if (!readOnly) { /* تُنفَّذ الحلقة مرة إضافية عبر attempt-- */ attempt--; }
                    continue;
                }
            } catch (e) { /* يسقط إلى خطأ 401 أدناه بصراحة */ }
        }
        if (!res.ok) return { data, error: (data && typeof data.error === "string" && data.error) || `خطأ من الخادم (${res.status}).` };
        if (data && typeof data.error === "string" && data.error) return { data, error: data.error };
        return { data, error: null };
    }
    return { data: null, error: "تعذّر الوصول إلى الخادم: " + (lastNetworkError?.message || "خطأ في الشبكة.") };
}
/** رسالة خطأ الخادم كما هي — بلا تفسيرات عن هجرات، فكل الهجرات مطبَّقة حيًا. */
function runtimeErrorNote(error) {
    if (!error) return "";
    return String(error);
}

async function loadServerTasks() {
    const { data, error } = await callHubRuntime(buildRuntimeBody("list_tasks", { limit: 50 }));
    if (error || !data) {
        serverTasksAvailable = false;
        serverTasksError = runtimeErrorNote(error) || "تعذّر الوصول إلى hub-agent-runtime.";
        serverTasks = [];
        renderTasks();
        renderRetryQueue();
        return;
    }
    serverTasksAvailable = true;
    serverTasksError = '';
    serverTasks = Array.isArray(data.tasks) ? data.tasks : [];
    renderTasks();
    renderRetryQueue();
    renderExecutionHistoryOptions();
    refreshServerA2ATaskOptions();
}
/* ── قائمة إعادة المحاولة (Stage 7): failed/dead_letter من مهام الخادم ── */
function renderRetryQueue() {
    const list = $("retryQueueList");
    if (!list) return;
    if (!serverTasksAvailable) {
        list.innerHTML = stateBlock({ text: "قائمة إعادة المحاولة غير متاحة — تحقق من نشر hub-agent-runtime." });
        return;
    }
    const queued = serverTasks.filter((t) => ["failed", "dead_letter"].includes(t.status));
    if (!queued.length) {
        list.innerHTML = stateBlock({ text: "لا مهام فاشلة أو رسائل ميتة — لا شيء بانتظار إعادة محاولة." });
        return;
    }
    list.innerHTML = table(
        ["المهمة", "الحالة", "المحاولات", "آخر خطأ", ""],
        queued,
        (t) => `<tr>
            <td><strong>${esc(t.title)}</strong></td>
            <td><span class="pill status-tone-danger">${esc(runtimeTaskStatusLabel(t.status))}</span></td>
            <td>${esc(String(t.attempts ?? 0))} / ${esc(String(t.max_attempts ?? 3))}</td>
            <td>${esc(t.error_message || t.dead_letter_reason || "—")}</td>
            <td><button type="button" class="btn btn-primary btn-sm" data-retry-task="${esc(t.id)}">إعادة المحاولة</button></td>
        </tr>`,
        { empty: "لا مهام في القائمة." },
    );
    list.querySelectorAll("[data-retry-task]").forEach((b) => b.addEventListener("click", async () => {
        say("جارٍ إعادة المهمة إلى pending…");
        const r = await callHubRuntime(buildRuntimeBody("retry_task", { task_id: b.dataset.retryTask }));
        if (r.error) { say(`تعذّرت إعادة المحاولة: ${runtimeErrorNote(r.error)}`, "error"); return; }
        say("أُعيدت المهمة إلى pending — شغّلها الآن من التفاصيل.");
        await loadServerTasks();
    }));
}
async function openServerTaskDetails(id) {
    const { data, error } = await callHubRuntime(buildRuntimeBody("get_task", { task_id: id }));
    if (error || !data?.task) { say(`تعذّر جلب المهمة: ${runtimeErrorNote(error) || "خطأ غير معروف."}`, "error"); return; }
    const t = data.task;
    const executions = Array.isArray(data.executions) ? data.executions : [];
    const canRun = ["pending", "queued", "waiting_for_agent", "waiting_for_approval"].includes(t.status);
    const canRetry = ["failed", "dead_letter"].includes(t.status);
    const canCancel = !["completed", "failed", "cancelled", "dead_letter"].includes(t.status);
    const modal = openModal({
        title: t.title,
        html: `<div class="hub-form-grid">
            <p><strong>المعرّف:</strong> ${esc(t.id)}</p>
            <p><strong>الوصف:</strong> ${esc(t.description || "—")}</p>
            <p><strong>الاستراتيجية:</strong> ${esc(t.strategy || "direct")} · <strong>الأولوية:</strong> ${esc(t.priority || "medium")}</p>
            <p><strong>الحالة:</strong> ${esc(runtimeTaskStatusLabel(t.status))} · <strong>المحاولات:</strong> ${esc(String(t.attempts ?? 0))} / ${esc(String(t.max_attempts ?? 3))}</p>
            <p><strong>الناتج:</strong> ${esc(t.output ? String(t.output).slice(0, 500) : "— لا ناتج بعد")}</p>
            <h4>سجل التنفيذ (${executions.length})</h4>
            ${executions.length ? executions.map((ex) => {
                const s = runtimeExecutionSummary(ex);
                return `<p><strong>${esc(s.status)}</strong> — ${esc(s.provider)} / ${esc(s.model)} — توكنات ${esc(s.tokens)} — ${esc(s.latency)}${s.error ? `<br><small>${esc(s.error)}</small>` : ""}</p>`;
            }).join("") : '<p class="panel-subtitle">لا تنفيذات مسجلة بعد لهذه المهمة.</p>'}
            <div class="hub-approval-actions">
                ${canRun ? '<button type="button" class="btn btn-primary btn-sm" id="srvRunBtn">تشغيل الآن</button>' : ""}
                ${canRetry ? '<button type="button" class="btn btn-primary btn-sm" id="srvRetryBtn">إعادة المحاولة</button>' : ""}
                ${canCancel ? '<button type="button" class="btn btn-outline btn-sm" id="srvCancelBtn">إلغاء المهمة</button>' : ""}
            </div>
            <p class="panel-subtitle">التنفيذ ينادي المزوّد عبر hub-agent-runtime وقد يستغرق حتى دقيقة؛ النتيجة تُحفظ في سجل التنفيذات أعلاه.</p>
        </div>`,
    });
    const runBtn = $("srvRunBtn");
    if (runBtn) runBtn.addEventListener("click", async () => {
        modal.close();
        await runServerTaskAction(id, "execute");
    });
    const retryBtn = $("srvRetryBtn");
    if (retryBtn) retryBtn.addEventListener("click", async () => {
        modal.close();
        say("جارٍ إعادة المهمة إلى pending…");
        const r = await callHubRuntime(buildRuntimeBody("retry_task", { task_id: id }));
        if (r.error) { say(`تعذّرت إعادة المحاولة: ${runtimeErrorNote(r.error)}`, "error"); return; }
        say("أُعيدت المهمة إلى pending — شغّلها الآن من التفاصيل.");
        await loadServerTasks();
    });
    const cancelBtn = $("srvCancelBtn");
    if (cancelBtn) cancelBtn.addEventListener("click", () => confirmCancelTask(id, modal));
}
function confirmCancelTask(id, detailsModal) {
    const modal = openModal({
        title: "تأكيد إلغاء المهمة",
        html: `<div class="hub-form-grid">
            <p>إلغاء المهمة حالة نهائية — لا يمكن استئنافها بعد الإلغاء. أي نداء مزوّد جارٍ قد يكمل في الخلفية لكن نتيجته لن تُطبَّق.</p>
            <div class="hub-approval-actions">
                <button type="button" class="btn btn-danger btn-sm" id="confirmCancelBtn">تأكيد الإلغاء</button>
                <button type="button" class="btn btn-outline btn-sm" id="abortCancelBtn">تراجع</button>
            </div>
        </div>`,
    });
    $("abortCancelBtn").addEventListener("click", () => modal.close());
    $("confirmCancelBtn").addEventListener("click", async () => {
        modal.close();
        if (detailsModal) detailsModal.close();
        const r = await callHubRuntime(buildRuntimeBody("cancel_task", { task_id: id }));
        if (r.error) { say(`تعذّر الإلغاء: ${runtimeErrorNote(r.error)}`, "error"); return; }
        say("أُلغيت المهمة.");
        await loadServerTasks();
    });
}
async function runServerTaskAction(id, kind) {
    const task = serverTasks.find((t) => t.id === id);
    say(kind === "execute" ? "جارٍ التنفيذ عبر hub-agent-runtime… قد يستغرق حتى دقيقة." : "جارٍ التنفيذ…");
    const body = task?.strategy && task.strategy !== "direct"
        ? buildRuntimeBody("run_strategy", { task_id: id, strategy: task.strategy, agents: await serverTaskAgents(id), prompt: `${task.title}\n${task.description || ""}` })
        : buildRuntimeBody("execute", { task_id: id, prompt: `${task?.title || ""}\n${task?.description || ""}` });
    const { data, error } = await callHubRuntime(body);
    if (error || !data) { say(`فشل التنفيذ: ${runtimeErrorNote(error) || "خطأ غير معروف."}`, "error"); await loadServerTasks(); return; }
    if (data.status === "completed" || data.reply) {
        say(`اكتمل التنفيذ — الحالة: ${runtimeTaskStatusLabel(data.status || "completed")}${data.usage ? ` (توكنات ${data.usage.total_tokens ?? "—"})` : ""}.`);
    } else if (data.status === "waiting_for_approval") {
        say("اكتملت المراجعة — المهمة الآن بانتظار موافقة بشرية (انظر طلبات موافقة الخادم).");
    } else {
        say(`انتهى التنفيذ بالحالة: ${runtimeTaskStatusLabel(data.status || "?")}.`, "error");
    }
    await loadServerTasks();
}
async function serverTaskAgents(id) {
    const { data } = await callHubRuntime(buildRuntimeBody("get_task", { task_id: id }));
    const assignments = Array.isArray(data?.assignments) ? data.assignments : [];
    return assignments.map((a) => ({ agent_id: a.agent_id || undefined, agent_key: a.agent_key || undefined, role: a.role || "assignee" }))
        .filter((a) => a.agent_id || a.agent_key);
}
function openNewServerTask() {
    const modal = openModal({
        title: "مهمة جديدة على الخادم",
        html: `<form class="hub-form-grid" id="newServerTaskForm" novalidate>
            <label>العنوان <input type="text" class="form-control" id="nstTitle" required maxlength="120" placeholder="عنوان المهمة"></label>
            <label>الوصف <textarea class="form-control" id="nstDesc" rows="3" maxlength="2000" placeholder="ماذا يجب أن يفعل الوكيل؟"></textarea></label>
            <fieldset style="border:1px solid var(--color-border);border-radius:var(--r-md);padding:var(--sp-3)">
                <legend>الوكلاء (اختر واحدًا لـ Direct، اثنين لـ Review، اثنين أو أكثر لغيرهما)</legend>
                ${serverTaskAgentOptions().length ? serverTaskAgentOptions().map((o, i) => `<label style="display:flex;gap:.5rem;align-items:center;font-weight:400">
                    <input type="checkbox" value="${esc(o.key)}" ${i === 0 ? "checked" : ""}> ${esc(o.label)}</label>`).join("")
                    : '<p class="panel-subtitle">لا وكلاء متاحون — سجّل وكيلاً من صفحة الوكلاء أو كوّن تكامل مزوّد أولاً.</p>'}
            </fieldset>
            <label>الاستراتيجية
                <select class="form-control" id="nstStrategy">
                    <option value="direct">مباشرة (وكيل واحد)</option>
                    <option value="sequential">متسلسلة</option>
                    <option value="parallel">متوازية</option>
                    <option value="coordinator">بمنسّق</option>
                    <option value="review">بمراجعة + موافقة بشرية</option>
                </select></label>
            <label>الأولوية
                <select class="form-control" id="nstPriority">
                    <option value="high">عالية</option>
                    <option value="medium" selected>متوسطة</option>
                    <option value="low">منخفضة</option>
                </select></label>
            <label>عنوان جلسة تعاون جديدة (اختياري — يلزم لرسائل A2A بين الوكلاء)
                <input type="text" class="form-control" id="nstSession" maxlength="200" placeholder="مثال: جلسة مراجعة التصميم"></label>
            <p class="panel-subtitle">تُنشأ المهمة في ai_tasks على الخادم (مالكها أنت). التنفيذ ينادي المزوّد عبر hub-agent-runtime.</p>
            <p class="hub-secret-note" id="nstError" hidden></p>
            <button type="submit" class="btn btn-primary">إنشاء على الخادم</button>
        </form>`,
    });
    $("newServerTaskForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = $("nstTitle").value.trim();
        const errEl = $("nstError");
        const showErr = (m) => { errEl.hidden = false; errEl.textContent = m; };
        if (!title) { showErr("العنوان مطلوب."); return; }
        const agentKeys = Array.from(document.querySelectorAll("#newServerTaskForm input[type='checkbox']:checked")).map((c) => c.value);
        const strategy = $("nstStrategy").value;
        if (strategy === "direct" && agentKeys.length !== 1) { showErr("Direct تتطلب وكيلًا واحدًا بالضبط."); return; }
        if (strategy === "review" && agentKeys.length !== 2) { showErr("Review تتطلب وكيلين بالضبط: عامل + مراجِع."); return; }
        if (["sequential", "parallel", "coordinator"].includes(strategy) && agentKeys.length < 2) { showErr("هذه الاستراتيجية تتطلب وكيلين على الأقل."); return; }
        const body = buildCreateServerTaskBody({
            title, description: $("nstDesc").value.trim(), agentKeys, strategy,
            priority: $("nstPriority").value, sessionTitle: $("nstSession").value.trim(),
        });
        // جلسة أولًا إن طُلبت، ثم المهمة مرتبطة بها.
        let sessionId = null;
        if (body.session_title) {
            const s = await callHubRuntime(buildRuntimeBody("create_session", {
                title: body.session_title, mode: strategy === "parallel" ? "parallel" : strategy === "sequential" ? "sequential" : "direct",
                agents: body.agents,
            }));
            if (s.error || !s.data?.session) { showErr(`تعذّر إنشاء الجلسة: ${runtimeErrorNote(s.error)}`); return; }
            sessionId = s.data.session.id;
        }
        const { data, error } = await callHubRuntime(buildRuntimeBody("create_task", { ...body, session_id: sessionId || undefined }));
        if (error || !data?.task) { showErr(`تعذّر إنشاء المهمة: ${runtimeErrorNote(error)}`); return; }
        say(`أُنشئت المهمة على الخادم${sessionId ? " مع جلسة تعاون" : ""} — شغّلها من «التفاصيل والتنفيذ».`);
        modal.close();
        await loadServerTasks();
    });
}

/* ── موافقات الخادم — القائمة الوحيدة للموافقات ── */
async function loadServerApprovals() {
    const { data, error } = await callHubRuntime(buildRuntimeBody("list_approvals", { status: "pending" }));
    const list = $("approvalList");
    if (!list) return;
    if (error || !data) {
        serverApprovals = [];
        list.innerHTML = stateBlock({ text: `طلبات موافقة الخادم غير متاحة — ${runtimeErrorNote(error) || "تعذّر الوصول."}` });
        renderSessionIntel();
        renderKpis();
        return;
    }
    serverApprovals = Array.isArray(data.approvals) ? data.approvals : [];
    renderSessionIntel();
    renderKpis();
    list.innerHTML = serverApprovals.length ? serverApprovals.map((a) => `
        <article class="hub-approval-item ${a.risk === "high" ? "hub-approval-item--high" : ""}">
            <h3>${esc(a.proposed_action || a.action_kind || "طلب موافقة")}</h3>
            <p><strong>الوكيل الطالب:</strong> ${esc(a.requesting_agent_key || a.requesting_agent_id || "—")}</p>
            <p><strong>نوع الإجراء:</strong> ${esc(a.action_kind)} · <strong>الخطر:</strong> ${esc(a.risk)}</p>
            <p class="hub-memory-meta">الحالة: ${esc(a.status)}${a.expires_at ? ` · ينتهي: ${esc(new Date(a.expires_at).toLocaleString("ar-EG"))}` : ""}${a.required_approver ? ` · المعتمِد المطلوب: ${esc(a.required_approver)}` : ""}${a.payload_hash ? ` · بصمة الحمولة: ${esc(String(a.payload_hash).slice(0, 12))}…` : ""}</p>
            ${a.explanation ? `<p>${esc(a.explanation)}</p>` : ""}
            <div class="hub-approval-actions">
                <button type="button" class="btn btn-success btn-sm" data-server-approval="${esc(a.id)}" data-decision="approved">اعتماد</button>
                <button type="button" class="btn btn-danger btn-sm" data-server-approval="${esc(a.id)}" data-decision="rejected">رفض</button>
                <button type="button" class="btn btn-outline btn-sm" data-server-approval-cancel="${esc(a.id)}">إلغاء الطلب</button>
            </div>
        </article>`).join("") : stateBlock({ text: "لا طلبات موافقة معلّقة على الخادم." });
    list.querySelectorAll("[data-server-approval]").forEach((b) => b.addEventListener("click", async () => {
        const decision = b.dataset.decision;
        // الرفض يتطلب سبب قرار (الخادم يرفض الرفض بلا سبب) — مودال قصير للسبب.
        let decisionReason = "";
        if (decision === "rejected") {
            const reasonModal = openModal({
                title: "سبب الرفض (مطلوب)",
                html: `<form class="hub-form-grid" id="rejectReasonForm" novalidate>
                    <label>لماذا تُرفَض الموافقة؟ <textarea class="form-control" id="rejectReasonText" rows="3" maxlength="500" required></textarea></label>
                    <p class="hub-secret-note" id="rejectReasonError" hidden></p>
                    <button type="submit" class="btn btn-danger">تأكيد الرفض</button>
                </form>`,
            });
            decisionReason = await new Promise((resolve) => {
                $("rejectReasonForm").addEventListener("submit", (e) => {
                    e.preventDefault();
                    const v = $("rejectReasonText").value.trim();
                    if (!v) { $("rejectReasonError").hidden = false; $("rejectReasonError").textContent = "سبب الرفض مطلوب."; return; }
                    reasonModal.close();
                    resolve(v);
                });
            });
        }
        const r = await callHubRuntime(buildRuntimeBody("decide_approval", { approval_id: b.dataset.serverApproval, decision, decision_reason: decisionReason || undefined }));
        if (r.error) { say(`تعذّر القرار: ${runtimeErrorNote(r.error)}`, "error"); return; }
        say(`${decision === "approved" ? "اعتُمد" : "رُفض"} الطلب على الخادم${r.data?.task_note ? ` — ${r.data.task_note}` : ""}.`);
        await loadServerApprovals();
        await loadServerTasks();
    }));
    list.querySelectorAll("[data-server-approval-cancel]").forEach((b) => b.addEventListener("click", async () => {
        const r = await callHubRuntime(buildRuntimeBody("cancel_approval", { approval_id: b.dataset.serverApprovalCancel, decision_reason: "ألغاه المالك من مركز الموافقات." }));
        if (r.error) { say(`تعذّر الإلغاء: ${runtimeErrorNote(r.error)}`, "error"); return; }
        say("أُلغي طلب الموافقة.");
        await loadServerApprovals();
    }));
}

/* ── ذاكرة الخادم (Phase 3): قائمة + إنشاء + منح/إلغاء ── */
let serverMemory = [];

async function loadServerMemory() {
    const { data, error } = await callHubRuntime(buildRuntimeBody("memory_list", { limit: 50 }));
    if (error || !data) {
        serverMemoryAvailable = false;
        serverMemoryError = runtimeErrorNote(error) || "تعذّر الوصول.";
        serverMemory = [];
    } else {
        serverMemoryAvailable = true;
        serverMemoryError = '';
        serverMemory = Array.isArray(data.memory) ? data.memory : [];
    }
    renderMemory();
}

function openServerMemoryForm() {
    const modal = openModal({
        title: "إضافة عنصر إلى ذاكرة الخادم",
        html: `<form class="hub-form-grid" id="srvMemForm" novalidate>
            <label>العنوان <input type="text" class="form-control" id="srvMemTitle" required maxlength="200"></label>
            <label>النوع
                <select class="form-control" id="srvMemType">
                    ${Object.entries(MEMORY_TYPE_LABEL).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join("")}
                </select></label>
            <label>مستوى الوصول
                <select class="form-control" id="srvMemLevel">
                    ${Object.entries(MEMORY_LEVEL_LABEL).map(([k, v]) => `<option value="${esc(k)}" ${k === "private" ? "selected" : ""}>${esc(v)}</option>`).join("")}
                </select></label>
            <label>النص <textarea class="form-control" id="srvMemText" rows="3" maxlength="20000" required></textarea></label>
            <label>ينتهي في (اختياري) <input type="datetime-local" class="form-control" id="srvMemExpires"></label>
            <p class="panel-subtitle">الافتراضي «خاص»: لا وكيل يصل إليه حتى تمنحه صراحةً من «إدارة الوصول».</p>
            <p class="hub-secret-note" id="srvMemError" hidden></p>
            <button type="submit" class="btn btn-primary">حفظ على الخادم</button>
        </form>`,
    });
    $("srvMemForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = $("srvMemTitle").value.trim();
        const content = $("srvMemText").value.trim();
        if (!title || !content) {
            $("srvMemError").hidden = false;
            $("srvMemError").textContent = "العنوان والنص مطلوبان.";
            return;
        }
        const expires = $("srvMemExpires").value ? new Date($("srvMemExpires").value).toISOString() : undefined;
        const r = await callHubRuntime(buildRuntimeBody("memory_create", {
            title, content, memory_type: $("srvMemType").value,
            access_level: $("srvMemLevel").value, expires_at: expires,
        }));
        if (r.error) { $("srvMemError").hidden = false; $("srvMemError").textContent = runtimeErrorNote(r.error); return; }
        say("أُضيف العنصر إلى ذاكرة الخادم.");
        modal.close();
        await loadServerMemory();
    });
}

async function openMemoryAccessModal(memoryId) {
    const item = serverMemory.find((x) => x.id === memoryId);
    const modal = openModal({
        title: `الوصول إلى «${item?.title || ""}»`,
        html: `<div id="memAccessBody"><div class="skeleton skeleton-card"></div></div>
            <form class="hub-form-grid" id="memGrantForm" novalidate>
                <label>الوكيل
                    <select class="form-control" id="memGrantAgent">
                        ${[ORCHESTRATOR_AGENT, ...realAgents].map((a) => `<option value="${esc(a.slug || a.id)}">${esc(a.name)}</option>`).join("")}
                    </select></label>
                <fieldset style="border:1px solid var(--color-border);border-radius:var(--r-md);padding:var(--sp-3)">
                    <legend>الصلاحيات الممنوحة</legend>
                    <label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" id="memGrantRead" checked> قراءة</label>
                    <label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" id="memGrantWrite"> كتابة</label>
                    <label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" id="memGrantDelete"> حذف</label>
                </fieldset>
                <p class="panel-subtitle">المنح إنسان فقط (أنت) — الوكيل لا يمنح نفسه أبدًا، ولا يُمنَح عبر رسالة. المشاركة في مهمة/مساحة عمل قراءة فقط ما لم يُمنَح كتابة صراحةً.</p>
                <p class="hub-secret-note" id="memGrantError" hidden></p>
                <button type="submit" class="btn btn-primary">منح الوصول</button>
            </form>`,
    });
    const renderPerms = async () => {
        const body = $("memAccessBody");
        if (!body) return;
        const { data, error } = await callHubRuntime(buildRuntimeBody("memory_list_permissions", { memory_id: memoryId }));
        if (error || !data) { body.innerHTML = stateBlock({ text: `تعذّر جلب الأذونات: ${runtimeErrorNote(error)}` }); return; }
        const perms = Array.isArray(data.permissions) ? data.permissions : [];
        body.innerHTML = perms.length ? perms.map((p) => `
            <p class="hub-memory-meta">${esc(AGENT_NAME[p.agent_key] || p.agent_key || p.agent_id || "—")} — قراءة: ${p.can_read ? "نعم" : "لا"} · كتابة: ${p.can_write ? "نعم" : "لا"} · حذف: ${p.can_delete ? "نعم" : "لا"}${p.expires_at ? ` · ينتهي: ${esc(new Date(p.expires_at).toLocaleString("ar-EG"))}` : ""}
            <button type="button" class="btn btn-outline btn-sm" data-mem-revoke="${esc(p.agent_key || p.agent_id || "")}">إلغاء المنح</button></p>`).join("") : `<p class="panel-subtitle">لا منح صريحة — الوصول حسب المستوى «${esc(MEMORY_LEVEL_LABEL[item?.access_level] || item?.access_level || "—")}» فقط.</p>`;
        body.querySelectorAll("[data-mem-revoke]").forEach((b) => b.addEventListener("click", async () => {
            const r = await callHubRuntime(buildRuntimeBody("memory_revoke", { memory_id: memoryId, agent_key: b.dataset.memRevoke }));
            if (r.error) { say(`تعذّر الإلغاء: ${runtimeErrorNote(r.error)}`, "error"); return; }
            say("أُلغي المنح.");
            await renderPerms();
            await loadServerMemory();
        }));
    };
    await renderPerms();
    $("memGrantForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const r = await callHubRuntime(buildRuntimeBody("memory_grant", {
            memory_id: memoryId, agent_key: $("memGrantAgent").value,
            can_read: $("memGrantRead").checked, can_write: $("memGrantWrite").checked,
            can_delete: $("memGrantDelete").checked,
        }));
        if (r.error) { $("memGrantError").hidden = false; $("memGrantError").textContent = runtimeErrorNote(r.error); return; }
        say("مُنح الوصول للوكيل.");
        await renderPerms();
    });
}

/* ── الاستخدام والميزانية والأدوات (Phase 3) ── */
async function loadServerUsage() {
    const block = $("serverUsageBlock");
    if (!block) return;
    const { data, error } = await callHubRuntime(buildRuntimeBody("get_usage", { days: 30 }));
    if (error || !data) {
        lastUsageData = null;
        block.innerHTML = stateBlock({ text: `الاستخدام غير متاح — ${runtimeErrorNote(error) || "تعذّر الوصول."}` });
        renderKpis();
        return;
    }
    lastUsageData = data;
    renderKpis();
    const t = data.totals || {};
    const providers = Object.entries(data.by_provider || {});
    block.innerHTML = `
        <div class="kpi-grid">
            <div class="kpi"><p class="kpi-label">طلبات (30 يومًا)</p><p class="kpi-value">${esc(String(t.requests ?? "—"))}</p></div>
            <div class="kpi"><p class="kpi-label">توكنات إجمالي</p><p class="kpi-value">${esc(String(t.total_tokens ?? "—"))}</p></div>
            <div class="kpi"><p class="kpi-label">التكلفة</p><p class="kpi-value">${t.cost == null ? "غير متاحة" : `$${esc(String(t.cost))}`}</p><p class="kpi-hint">${esc(data.cost_note || "")}</p></div>
            <div class="kpi"><p class="kpi-label">متوسط زمن الاستجابة</p><p class="kpi-value">${t.avg_latency_ms == null ? "—" : `${esc(String(t.avg_latency_ms))}ms`}</p></div>
            <div class="kpi"><p class="kpi-label">أخطاء</p><p class="kpi-value">${esc(String(t.errors ?? "—"))}</p></div>
        </div>
        ${providers.length ? table(["المزوّد", "طلبات", "توكنات", "تكلفة"], providers.map(([name, v]) => ({ name, ...v })), (r) => `<tr><td>${esc(r.name)}</td><td>${esc(String(r.requests))}</td><td>${esc(String(r.total_tokens))}</td><td>${r.cost == null ? "غير متاحة" : `$${esc(String(r.cost))}`}</td></tr>`) : stateBlock({ text: "لا نداءات مسجلة في النافذة." })}`;
    renderProviderHealth(data);
}
/* ── صحة المزوّدين (Stage 7): من get_usage نفسه — طلبات/أخطاء/زمن لكل مزوّد ── */
function renderProviderHealth(usageData) {
    const block = $("providerHealthBlock");
    if (!block) return;
    if (!usageData) {
        block.innerHTML = stateBlock({ text: "صحة المزوّدين غير متاحة — تحقق من نشر hub-agent-runtime (get_usage)." });
        return;
    }
    const providers = Object.entries(usageData.by_provider || {});
    if (!providers.length) {
        block.innerHTML = stateBlock({ text: "صحة المزوّدين غير متاحة — لا نداءات مسجلة في النافذة (30 يومًا). تفصيل أي فشل مستقبلي في ai_integration_logs." });
        return;
    }
    block.innerHTML = table(
        ["المزوّد", "طلبات", "أخطاء", "معدل الخطأ", "متوسط الزمن", "التكلفة"],
        providers.map(([name, v]) => ({ name, ...v })),
        (r) => {
            const rate = r.requests ? `${Math.round(((r.errors || 0) / r.requests) * 100)}%` : "—";
            return `<tr><td>${esc(r.name)}</td><td>${esc(String(r.requests))}</td><td>${esc(String(r.errors ?? 0))}</td><td>${esc(rate)}</td><td>${r.avg_latency_ms == null ? "—" : `${esc(String(r.avg_latency_ms))}ms`}</td><td>${r.cost == null ? "غير متاحة" : `$${esc(String(r.cost))}`}</td></tr>`;
        },
    ) + `<p class="panel-subtitle">فشل المزوّد يُسجَّل أيضًا في ai_integration_logs (حدث provider_call_failed) — التفصيل هناك إداري، بلا نقطة قراءة في الواجهة بعد.</p>`;
}

async function loadServerBudgets() {
    const list = $("budgetList");
    if (!list) return;
    const { data, error } = await callHubRuntime(buildRuntimeBody("list_budgets"));
    if (error || !data) {
        list.innerHTML = stateBlock({ text: `حدود الميزانية غير متاحة — ${runtimeErrorNote(error) || "تعذّر الوصول."}` });
        return;
    }
    const rows = Array.isArray(data.budgets) ? data.budgets : [];
    list.innerHTML = (data.persisted === false ? `<p class="panel-subtitle">${esc(data.note || "غير مطبَّقة بعد.")}</p>` : "")
        + (rows.length ? rows.map((b) => `
        <article class="hub-memory-item">
            <h3>${esc(b.scope_type)}${b.scope_id ? ` — ${esc(b.scope_id)}` : ""} · ${esc(b.period)}</h3>
            <p class="hub-memory-meta">توكنات: ${b.max_tokens ?? "—"} · تكلفة: ${b.max_cost ?? "—"} · طلبات: ${b.max_requests ?? "—"} · تفويضات: ${b.max_delegations ?? "—"} · متزامنة: ${b.max_concurrent_tasks ?? "—"}</p>
            <div class="hub-memory-actions"><button type="button" class="btn btn-outline btn-sm" data-budget-del="${esc(b.id)}">حذف الحد</button></div>
        </article>`).join("") : stateBlock({ text: "لا حدود مضبوطة — التنفيذ بلا حظر (الحدود اختيارية)." }));
    list.querySelectorAll("[data-budget-del]").forEach((b) => b.addEventListener("click", () => confirmDeleteBudget(b.dataset.budgetDel)));
}
function confirmDeleteBudget(budgetId) {
    const modal = openModal({
        title: "تأكيد حذف حد الميزانية",
        html: `<div class="hub-form-grid">
            <p>حذف الحد يرفع الحظر عن نطاقه فورًا — التنفيذ بعده بلا حد حتى يُضبط حد جديد. هذا إجراء حساس، أكّده صراحةً.</p>
            <div class="hub-approval-actions">
                <button type="button" class="btn btn-danger btn-sm" id="confirmBudgetDelBtn">تأكيد الحذف</button>
                <button type="button" class="btn btn-outline btn-sm" id="abortBudgetDelBtn">تراجع</button>
            </div>
        </div>`,
    });
    $("abortBudgetDelBtn").addEventListener("click", () => modal.close());
    $("confirmBudgetDelBtn").addEventListener("click", async () => {
        modal.close();
        const r = await callHubRuntime(buildRuntimeBody("delete_budget", { budget_id: budgetId }));
        if (r.error) { say(`تعذّر الحذف: ${runtimeErrorNote(r.error)}`, "error"); return; }
        say("حُذف حد الميزانية.");
        await loadServerBudgets();
    });
}

async function loadToolRegistry() {
    const list = $("toolRegistryList");
    if (!list) return;
    const { data, error } = await callHubRuntime(buildRuntimeBody("list_tools"));
    if (error || !data) {
        list.innerHTML = stateBlock({ text: `سجل الأدوات غير متاح — ${runtimeErrorNote(error) || "تعذّر الوصول."}` });
        return;
    }
    const tools = Array.isArray(data.tools) ? data.tools : [];
    list.innerHTML = (data.persisted === false ? `<p class="panel-subtitle">${esc(data.note || "تُعرَض البذرة الثابتة.")}</p>` : "")
        + (tools.length ? table(
            ["الأداة", "المخاطر", "موافقة؟", "مفعّلة؟", "متاحة للنماذج؟"],
            tools,
            (t) => `<tr><td>${esc(t.name)}<br><small class="panel-subtitle">${esc(t.description || "")}</small></td><td>${esc(t.risk_level)}</td><td>${t.approval_required ? "نعم" : "لا"}</td><td>${t.enabled ? "نعم" : "لا"}</td><td>لا</td></tr>`,
        ) : stateBlock({ text: "لا أدوات مسجلة." }));
}

/* ── رسائل A2A من الخادم (مساحة التعاون) ── */
function refreshServerA2ATaskOptions() {
    const sel = $("serverA2ATask");
    if (!sel) return;
    const withSession = serverTasks.filter((t) => t.session_id);
    const current = sel.value;
    sel.innerHTML = `<option value="">اختر مهمة خادم (بجلسة)…</option>` + withSession.map((t) =>
        `<option value="${esc(t.id)}">${esc(t.title)} — ${esc(runtimeTaskStatusLabel(t.status))}</option>`).join("");
    if (withSession.some((t) => t.id === current)) sel.value = current;
}
async function onServerA2ATaskChange() {
    const taskId = $("serverA2ATask").value;
    const recSel = $("serverA2ARecipient");
    const list = $("serverA2AList");
    serverA2ASelected = null;
    if (!taskId) {
        if (recSel) recSel.innerHTML = `<option value="">اختر المستلم…</option>`;
        if (list) list.innerHTML = `<p class="panel-subtitle">لم تُختر مهمة بعد.</p>`;
        return;
    }
    const { data, error } = await callHubRuntime(buildRuntimeBody("get_task", { task_id: taskId }));
    if (error || !data?.task) {
        if (list) list.innerHTML = stateBlock({ text: `تعذّر جلب المهمة: ${runtimeErrorNote(error)}` });
        return;
    }
    const assignments = Array.isArray(data.assignments) ? data.assignments : [];
    serverA2ASelected = { task: data.task, assignments };
    if (recSel) {
        recSel.innerHTML = `<option value="">اختر المستلم…</option>` + assignments
            .filter((a) => a.agent_key && a.agent_key !== "orchestrator")
            .map((a) => `<option value="${esc(a.agent_key)}">${esc(AGENT_NAME[a.agent_key] || a.agent_key)}</option>`).join("");
    }
    await loadServerA2AMessages();
}
async function loadServerA2AMessages() {
    const list = $("serverA2AList");
    if (!list) return;
    const sel = serverA2ASelected;
    if (!sel?.task?.session_id) {
        list.innerHTML = `<p class="panel-subtitle">هذه المهمة بلا جلسة مرتبطة — رسائل A2A تتطلب جلسة تعاون.</p>`;
        return;
    }
    const { data, error } = await callHubRuntime(buildRuntimeBody("list_messages", { session_id: sel.task.session_id, task_id: sel.task.id }));
    if (error || !data) {
        list.innerHTML = stateBlock({ text: `تعذّر جلب الرسائل: ${runtimeErrorNote(error)}` });
        return;
    }
    const messages = Array.isArray(data.messages) ? data.messages : [];
    list.innerHTML = messages.length ? messages.map((m) => `
        <article class="hub-msg hub-msg--${esc(m.sender_agent_key || "orchestrator")}">
            <div class="hub-msg-head">
                <strong>${esc(AGENT_NAME[m.sender_agent_key] || m.sender_agent_key || "وكيل")} ← ${esc(AGENT_NAME[m.recipient_agent_key] || m.recipient_agent_key || "—")}</strong>
                <span class="pill status-neutral">${esc(m.message_type)}</span>
                <time>${esc((m.created_at || "").slice(0, 19).replace("T", " "))}</time>
            </div>
            <p>${esc(typeof m.payload?.text === "string" ? m.payload.text : JSON.stringify(m.payload || {}))}</p>
            <p class="hub-memory-meta">correlation: ${esc(m.correlation_id || "—")} · الحالة: ${esc(m.status || "sent")}</p>
        </article>`).join("") : stateBlock({ text: "لا رسائل A2A بعد لهذه المهمة." });
}
async function sendServerA2A(e) {
    e.preventDefault();
    const sel = serverA2ASelected;
    const text = $("serverA2AText").value.trim();
    if (!sel?.task?.session_id) { say("اختر أولًا مهمة خادم مرتبطة بجلسة.", "error"); return; }
    const recipientKey = $("serverA2ARecipient").value;
    if (!recipientKey) { say("اختر المستلم من القائمة.", "error"); return; }
    if (!text) { say("اكتب رسالة أولاً.", "error"); return; }
    const body = buildA2AMessageBody({ sessionId: sel.task.session_id, taskId: sel.task.id, recipientKey, text });
    const { data, error } = await callHubRuntime(buildRuntimeBody("send_message", body));
    if (error || !data?.message) { say(`تعذّر إرسال الرسالة: ${runtimeErrorNote(error)}`, "error"); return; }
    $("serverA2AText").value = "";
    say(`أُرسلت الرسالة كمنسّق إلى ${AGENT_NAME[recipientKey] || recipientKey}${data.deduped ? " (مكررة — أُعيدت نفس الرسالة السابقة)." : "."}`);
    await loadServerA2AMessages();
}

/* ───────────────────────── التهيئة ───────────────────────── */
// عزل المستخدم: الهوية من bootOwnerPage (session.user.id من Supabase) —
// لا مصدر هوية مخترعاً. عند تبدّل المستخدم على نفس المتصفح تُمسح مفاتيح
// المركز المحلية فقط وتُصفَّر الحالة في الذاكرة؛ البيانات الحقيقية
// تُعاد قراءتها من الخادم للمالك الجديد.
function applyOwnerIsolation(boot) {
    const ownerId = boot?.session?.user?.id;
    if (typeof ownerId !== 'string' || !ownerId) return;
    hubOwnerId = ownerId;
    let storedOwner = null;
    try { storedOwner = localStorage.getItem(OWNER_KEY); } catch (e) { storedOwner = null; }
    if (storedOwner && storedOwner !== ownerId) {
        Object.values(LS).forEach((k) => { try { localStorage.removeItem(k); } catch (e) { /* تجاهل */ } });
        // جلسة ميمو وجلسة تعاونه مرجعان للمالك السابق — يُمسحان أيضًا
        // (المفتاحان حرفيًا هنا لأن حارس العزل يُنفَّذ في رمل بلا ثوابت الوحدة).
        try { localStorage.removeItem('mad3oom-agent-hub-mimo-session-v1'); localStorage.removeItem('mad3oom-agent-hub-mimo-collab-session-v1'); } catch (e) { /* تجاهل */ }
        settings = { ...DEFAULT_SETTINGS };
        drafts = {};
        mode = 'direct';
        messages = [];
        realAgents = [];
        agentsAvailable = null;
        serverTasks = [];
        serverTasksAvailable = null;
        serverMemory = [];
        serverMemoryAvailable = null;
        serverApprovals = [];
        serverActivity = [];
        serverActivityAvailable = null;
        serverIntegrations = [];
        integrationsAvailable = null;
        hermesStatus = null; // تراكب حالة Hermes الحية يُصفَّر مع تبدّل المستخدم
        mimoStatus = null; // تراكب حالة ميمو الحية يُصفَّر مع تبدّل المستخدم
        try { localStorage.setItem(OWNER_KEY, ownerId); } catch (e) { /* تجاهل */ }
        say('هذا المتصفح كان يحوي بيانات مستخدم آخر — مُسحت البيانات المحلية وستُعاد قراءة بياناتك من الخادم.');
    } else if (!storedOwner) {
        try { localStorage.setItem(OWNER_KEY, ownerId); } catch (e) { /* تجاهل */ }
    }
}

/**
 * سياق إقلاع مشترك يمرّره منسّق الصفحة الموحّدة (owner/agents.html) عند
 * أول تفعيل لتبويب المركز — فيُستخدم بلا إقلاع ثانٍ للقشرة. بلا سياق
 * تُبنى القشرة هنا كما كان (صفحة مستقلة).
 */
let sharedBoot = null;
export function setAgentHubBoot(boot) { sharedBoot = boot; }

export async function init() {
    const boot = sharedBoot || await bootOwnerPage();
    if (!boot) return;
    dropLegacyDemoKeys();
    applyOwnerIsolation(boot);
    renderAgents();
    renderDirectory();
    renderParticipants();
    renderTimeline();
    renderTasks();
    renderMemory();
    renderActivity();
    renderIntegrations();
    renderAudit();
    renderAnalyticsBars();
    applyMode(mode, { silent: true });

    // ربط الخادم: وكلاء/تكاملات/مهام/موافقات/ذاكرة/نشاط — فشل أي منها
    // لا يسقط الصفحة أبدًا، بل يُعرض كـ «غير متاح» مع السبب في اللوحات نفسها.
    loadAgents();
    loadIntegrations();
    loadServerTasks();
    loadServerApprovals();
    loadHermesStatus();
    loadMimoStatus().then((s) => { if (s) { renderAgents(); renderDirectory(); renderParticipants(); renderKpis(); } });
    // الخيط المشترك أولًا (مصدر الحقيقة الواحد) ثم تاريخ ميمو مع إسقاط المكرر.
    await loadWorkspaceHistory();
    loadMimoHistory();
    loadServerMemory();
    loadServerUsage();
    loadServerBudgets();
    loadToolRegistry();
    loadServerActivity();
    const refreshActivityBtn = $("refreshActivityBtn");
    if (refreshActivityBtn) refreshActivityBtn.addEventListener("click", loadServerActivity);
    const executionHistoryTask = $("executionHistoryTask");
    if (executionHistoryTask) executionHistoryTask.addEventListener("change", loadExecutionHistory);
    const refreshServerTasksBtn = $("refreshServerTasksBtn");
    if (refreshServerTasksBtn) refreshServerTasksBtn.addEventListener("click", loadServerTasks);
    const refreshServerApprovalsBtn = $("refreshServerApprovalsBtn");
    if (refreshServerApprovalsBtn) refreshServerApprovalsBtn.addEventListener("click", loadServerApprovals);
    const refreshServerMemoryBtn = $("refreshServerMemoryBtn");
    if (refreshServerMemoryBtn) refreshServerMemoryBtn.addEventListener("click", loadServerMemory);
    const refreshServerUsageBtn = $("refreshServerUsageBtn");
    if (refreshServerUsageBtn) refreshServerUsageBtn.addEventListener("click", loadServerUsage);
    const refreshToolsBtn = $("refreshToolsBtn");
    if (refreshToolsBtn) refreshToolsBtn.addEventListener("click", loadToolRegistry);
    const budgetForm = $("budgetForm");
    if (budgetForm) budgetForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const num = (id) => { const v = $(id).value.trim(); return v === "" ? undefined : Number(v); };
        const scopeType = $("budgetScope").value;
        const scopeId = $("budgetScopeId").value.trim();
        if (scopeType !== "owner" && !scopeId) {
            $("budgetError").hidden = false;
            $("budgetError").textContent = "معرّف النطاق مطلوب لغير نطاق المالك.";
            return;
        }
        const r = await callHubRuntime(buildRuntimeBody("set_budget", {
            scope_type: scopeType, scope_id: scopeId || undefined,
            period: $("budgetPeriod").value,
            max_tokens: num("budgetTokens"), max_cost: num("budgetCost"),
            max_requests: num("budgetRequests"), max_concurrent_tasks: num("budgetConcurrent"),
        }));
        if (r.error) { $("budgetError").hidden = false; $("budgetError").textContent = runtimeErrorNote(r.error); return; }
        $("budgetError").hidden = true;
        say("حُفظ حد الميزانية على الخادم.");
        await loadServerBudgets();
    });
    const serverA2ATask = $("serverA2ATask");
    if (serverA2ATask) serverA2ATask.addEventListener("change", onServerA2ATaskChange);
    const refreshServerA2ABtn = $("refreshServerA2ABtn");
    if (refreshServerA2ABtn) refreshServerA2ABtn.addEventListener("click", loadServerA2AMessages);
    const serverA2AForm = $("serverA2AForm");
    if (serverA2AForm) serverA2AForm.addEventListener("submit", sendServerA2A);

    // الإعدادات المحفوظة
    document.querySelectorAll('[data-setting]').forEach((c) => {
        c.checked = !!settings[c.dataset.setting];
        c.addEventListener('change', () => {
            settings[c.dataset.setting] = c.checked;
            saveLS(LS.settings, settings);
            // مفاتيح الموافقة مفروضة من الخادم منذ Phase 3 — الإيقاف هنا محلي فقط.
            if (c.dataset.setting.startsWith('approve_') && !c.checked) {
                say('حُفظ الإعداد محلياً — لكن الخادم ما زال يفرض الموافقة على هذا النوع قبل التنفيذ.', 'error');
            } else {
                say('حُفظ الإعداد محلياً.');
            }
        });
    });
    $('defaultModeSelect').value = mode;
    $('defaultModeSelect').addEventListener('change', (e) => applyMode(e.target.value));

    // التنقّل الداخلي
    document.querySelectorAll('[data-hub-tab]').forEach((b) => b.addEventListener('click', () => showSection(b.dataset.hubTab)));
    const hash = (location.hash || '').replace('#', '');
    if (SECTIONS.includes(hash)) showSection(hash);

    // الأزرار العلوية
    $('newAgentBtn').addEventListener('click', () => openNewAgent());
    $('newCollabBtn').addEventListener('click', openNewCollab);
    $('directoryNewBtn').addEventListener('click', () => openNewAgent());
    $('newTaskBtn').addEventListener('click', openNewServerTask);
    $('newMemoryBtn').addEventListener('click', openServerMemoryForm);
    $('newDiscussionBtn').addEventListener('click', openNewCollab);

    // أنماط التعاون
    document.querySelectorAll('[data-mode-select]').forEach((b) => b.addEventListener('click', () => applyMode(b.dataset.modeSelect)));

    // الفلاتر
    $('directorySearch').addEventListener('input', renderDirectory);
    $('directoryTypeFilter').addEventListener('change', renderDirectory);
    ['taskSearch', 'taskStatusFilter', 'taskSort'].forEach((id) => $(id).addEventListener('input', renderTasks));
    $('memorySearch').addEventListener('input', renderMemory);
    document.querySelectorAll('[data-mem-cat]').forEach((b) => b.addEventListener('click', () => {
        memCat = b.dataset.memCat;
        document.querySelectorAll('[data-mem-cat]').forEach((x) => x.classList.toggle('is-active', x === b));
        renderMemory();
    }));
    $('activitySearch').addEventListener('input', renderActivity);
    $('activityAgentFilter').addEventListener('change', renderActivity);

    // المؤلّف
    $('composerForm').addEventListener('submit', sendComposer);
    // وضع النقاش المستمر — المالك يبدأ ويوقف؛ الحلقة في المتصفح.
    $('dialogueStartBtn').addEventListener('click', () => { void startDialogue(); });
    $('dialogueStopBtn').addEventListener('click', () => { stopDialogue(); });
    // المشاركة في النقاش: تركيز المؤلّف (المفتوح أثناء الجريان) + التصدير من الخيط الحقيقي.
    $('dialogueJoinBtn').addEventListener('click', () => { const t = $('composerText'); if (t) t.focus(); });
    $('exportMdBtn').addEventListener('click', () => { void onExportConversation('md'); });
    $('exportJsonBtn').addEventListener('click', () => { void onExportConversation('json'); });
    $('mentionBtn').addEventListener('click', () => {
        const target = $('composerAgent').value;
        const name = target ? `@${AGENT_NAME[target] || target} ` : '@';
        $('composerText').value += name;
        $('composerText').focus();
    });
    $('attachBtn').addEventListener('click', () => say('المرفقات غير متاحة بعد في مركز الوكلاء.', 'error'));
}

// التشغيل الذاتي لصفحة المركز المستقلة فقط — في الصفحة الموحّدة
// (data-owner-page="agents") يستدعي المنسّق init() عند أول تفعيل للتبويب.
if (document.body?.dataset?.ownerPage === 'agent-hub') {
    init().catch((err) => {
        console.error('[AgentHub]', err);
        say(`تعذّر تحميل مركز الوكلاء: ${err?.message || 'خطأ غير متوقع'}.`, 'error');
    });
}

