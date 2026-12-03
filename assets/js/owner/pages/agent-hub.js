/**
 * agent-hub.js — مركز الوكلاء (Agent Hub) في لوحة المالك.
 *
 * جداول §15 موجودة على الخادم منذ الهجرة 164 (2026-12-03)، وهذه الصفحة
 * تعرض بيانات تجريبية موسومة في معظم أقسامها: المهام والذاكرة والموافقات
 * المحلية تُحفظ في localStorage فقط. الاستثناءات على الخادم (Phase 2):
 * تكاملات المزوّدين (hub_save + اختبار ai-gateway/test)، ومهام الخادم
 * (ai_tasks عبر hub-agent-runtime: إنشاء/تنفيذ/إلغاء/إعادة محاولة +
 * سجل تنفيذات)، ورسائل A2A (ai_messages)، وطلبات موافقة الخادم
 * (ai_approval_requests). التنفيذ الكامل يتطلب تطبيق الهجرة 166 حيًا؛
 * قبلها يرد الخادم 400 صريحًا. ووكيل Hermes الداخلي (hermes-agent)
 * يُنفَّذ عبر محوّل Hermes داخل hub-agent-runtime (فك تشفير المفتاح على
 * الخادم + POST /v1/chat/completions) — بعد تطبيق 166 أيضًا؛ وحالته
 * تُقرأ عبر إجراء hermes_status (فحص /health العام + has_key منطقي فقط).
 * مؤلّف مساحة التعاون (محادثة حية): رسالة إلى وكيل متاح فعلًا تُنشئ مهمة
 * خادم حقيقية (create_task + execute عبر hub-agent-runtime) ويُعرض ردها في
 * الخط الزمني؛ وغير المتاح يرد المنسّق برسالة نظام محلية صادقة.
 * ميمو (المساعد الداخلي) هدف مؤلّف أيضًا — بلا execute: رسالته تُدرج في
 * جلسة جسر (model_id 'muse-hub') وتُستطلع حتى 240 ثانية، ورده قد يفوّض
 * إلى Hermes (سياج ```delegate-hermes واحد، جولتان كحد أقصى لكل رسالة).
 * الاستثناءات على الخادم (Phase 3):
 * ذاكرة الخادم (CRUD + منح + فحص وصول عبر hub-agent-runtime)، وقرارات
 * الموافقة بسبب قرار وإلغاء وانتهاء، والاستخدام الحقيقي من
 * ai_usage_events، وحدود الميزانية، وسجل الأدوات. إنشاء الذاكرة والمنح
 * والميزانيات يتطلب تطبيق الهجرة 167 حيًا؛ قبلها يرد الخادم 400 صريحًا.
 * المراقبة (Phase 3 — Stage 7): سجل النشاط الحي من ai_agent_activity عبر
 * list_activity + أحداث أمان من نفس السجل + قائمة إعادة محاولة من مهام
 * الخادم + صحة مزوّدين من get_usage + سجل تنفيذ لكل مهمة عبر
 * list_executions؛ تأكيد قبل إلغاء مهمة أو حذف حد ميزانية.
 * لا يُرسَل أي رد وهمي باسم وكيل، ولا يُحفظ أي سر في المتصفح أبداً.
 *
 * إعادة الاستخدام: bootOwnerPage + openModal + announce + table + bars +
 * stateBlock + esc + supabase من assets/js/owner/owner-page.js، ونفس قشرة المالك.
 * بيانات الوكلاء الحقيقية مستقبلاً من agent-manager + ai_agents (لا استعلام
 * مباشر من الصفحة)، والاستخدام الحقيقي من ai_usage_events.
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
 *   عند تبدّل المستخدم تُمسح مفاتيح المركز السبعة ويُعاد البدء من البذور.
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
 */
const LS = {
    tasks: 'mad3oom-agent-hub-tasks-v1',
    memory: 'mad3oom-agent-hub-memory-v1',
    approvals: 'mad3oom-agent-hub-approvals-v1',
    audit: 'mad3oom-agent-hub-audit-v1',
    settings: 'mad3oom-agent-hub-settings-v1',
    drafts: 'mad3oom-agent-hub-drafts-v1',
    mode: 'mad3oom-agent-hub-mode-v1',
};
// علامة المالك — ليست ضمن LS عمداً: إعادة التعيين تمسح مفاتيح البيانات
// السبعة فقط، وتبقى العلامة للمستخدم الحالي.
const OWNER_KEY = 'mad3oom-agent-hub-owner-v1';
// مفتاحا جلسة ميمو — خارج كتلة LS عمدًا (الحارس يثبّت مفاتيحها السبعة):
// جلسة الجسر وجلسة التعاون مرجعان خادميان لمالك واحد، لا بيانات عرض،
// فيُمسحان عند تبدّل المالك فقط لا عند إعادة تعيين العرض.
const MIMO_SESSION_KEY = 'mad3oom-agent-hub-mimo-session-v1';
const MIMO_COLLAB_KEY = 'mad3oom-agent-hub-mimo-collab-session-v1';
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

/* ───────────────────────── بيانات العرض (موسومة تجريبي) ───────────────────────── */
const AGENTS = [
    {
        id: 'chatgpt', name: 'ChatGPT', provider: 'OpenAI', iconClass: '',
        role: 'الاستدلال والتحليل الاستراتيجي',
        model: 'GPT — عبر ai-gateway (غير مُكوَّن بعد)',
        status: 'demo', statusLabel: 'متصل (تجريبي)', statusTone: 'status-tone-warning',
        caps: ['التحليل', 'التخطيط', 'مراجعة الكود', 'البحث'],
        lastActivity: '— لا نشاط حي بعد', activity: 'في وضع العرض',
        note: 'مثال توضيحي فقط — ليس اتصالاً حياً بـ OpenAI.',
    },
    {
        id: 'muse', name: 'Meta Muse', provider: 'Meta', iconClass: 'hub-agent-icon--muse',
        role: 'البرمجة والتنفيذ',
        model: 'يتطلب تكامل Meta — غير متاح بعد',
        status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral',
        caps: ['البرمجة', 'التحليل', 'التنفيذ'],
        lastActivity: '—', activity: 'غير متصل',
        note: 'القدرات رهن التكاملات المتاحة. لا توجد نقطة نهاية مخترعة هنا.',
    },
    {
        id: 'claude', name: 'Claude', provider: 'Anthropic', iconClass: 'hub-agent-icon--claude',
        role: 'التوثيق وتحليل الكود',
        model: 'يتطلب تكامل Anthropic — غير متاح بعد',
        status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral',
        caps: ['الكتابة', 'الاستدلال', 'مراجعة الكود'],
        lastActivity: '—', activity: 'غير متصل',
        note: 'القدرات رهن التكاملات المتاحة. لا توجد نقطة نهاية مخترعة هنا.',
    },
    {
        id: 'hermes-agent', name: 'Hermes Agent', provider: 'Hermes', iconClass: 'hub-agent-icon--hermes',
        role: 'التنفيذ عبر وكيل Hermes الداخلي في مدعوم',
        model: 'hermes-agent — عبر hub-agent-runtime (بعد تطبيق 166)',
        status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral',
        caps: ['المحادثة', 'التنفيذ', 'التنسيق'],
        lastActivity: '—', activity: 'غير متصل',
        note: 'وكيل Hermes الداخلي — التنفيذ من الـ Hub بعد تطبيق الهجرة 166؛ المفتاح محفوظ مشفرًا على الخادم ولا يظهر هنا أبدًا.',
    },
    {
        id: 'mimo', name: 'ميمو — المساعد الداخلي', provider: 'داخلي (الجسر)', iconClass: '',
        role: 'المساعد الداخلي الشخصي — يجيب عبر جسر جلسات المالك',
        model: 'muse-hub — عبر جسر جلسات المالك (بلا مزوّد مباشر)',
        status: 'not-connected', statusLabel: 'غير متصل', statusTone: 'status-neutral',
        caps: ['المحادثة', 'التخطيط', 'التفويض إلى Hermes'],
        lastActivity: '—', activity: 'غير متصل',
        note: 'ميمو هو المساعد الداخلي الشخصي (صفحة محادثة المالك)، لا موديلات Meta «Muse» — يرد عبر الجسر خلال دقيقة أو دقيقتين عادةً.',
    },
    {
        id: 'orchestrator', name: 'Mad3oom Orchestrator', provider: 'داخلي', iconClass: 'hub-agent-icon--orchestrator',
        role: 'تنسيق الوكلاء والإشراف',
        model: 'منسّق محلي — يعمل داخل مدعوم',
        status: 'local', statusLabel: 'متاح (محلي)', statusTone: 'status-tone-success',
        caps: ['توجيه المهام', 'إدارة السياق', 'التقييم', 'الأذونات'],
        lastActivity: 'يعمل الآن', activity: 'يراقب الجلسة التجريبية',
        note: 'المنسّق الوحيد العامل فعلياً في هذه النسخة — محلياً فقط.',
    },
];
const AGENT_NAME = Object.fromEntries(AGENTS.map((a) => [a.id, a.name]));

const TASK_STATUSES = {
    pending: 'معلّقة', assigned: 'مُسندة', running: 'قيد التنفيذ', waiting: 'بانتظار وكيل',
    review: 'قيد المراجعة', approval: 'بانتظار الموافقة', completed: 'مكتملة', failed: 'فاشلة',
};
const TASK_STATUS_ORDER = ['pending', 'assigned', 'running', 'review', 'approval', 'completed'];
const PRIORITY_LABEL = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' };
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

const SEED_TASKS = [
    { id: 'TASK-101', title: 'مراجعة مسودة تصميم مركز الوكلاء', desc: 'مراجعة هيكل الصفحة وبطاقات الوكلاء واقتراح تحسينات.', agent: 'chatgpt', collaborators: ['claude'], priority: 'high', created: '2026-12-03', deadline: '2026-12-05', status: 'review', output: 'مسودة مراجعة تجريبية: البنية سليمة، وملاحظة واحدة على مكان بطاقات الحالة.', review: 'بانتظار مراجعة بشرية', demo: true },
    { id: 'TASK-102', title: 'كتابة وثيقة سياسات الموافقة', desc: 'صياغة قائمة العمليات الحساسة التي تتطلب موافقة بشرية.', agent: 'claude', collaborators: [], priority: 'medium', created: '2026-12-02', deadline: '', status: 'assigned', output: '', review: '—', demo: true },
    { id: 'TASK-103', title: 'تنفيذ مخطط تدفق التواصل', desc: 'بناء مخطط Human ← Orchestrator ← Router ← Agents.', agent: 'muse', collaborators: ['orchestrator'], priority: 'medium', created: '2026-12-02', deadline: '2026-12-04', status: 'waiting', output: '', review: '—', demo: true },
    { id: 'TASK-104', title: 'تلخيص قرارات جلسة المثال', desc: 'تلخيص ما اتفق عليه الوكلاء التجريبيون في جلسة المثال.', agent: 'orchestrator', collaborators: ['chatgpt'], priority: 'low', created: '2026-12-01', deadline: '', status: 'completed', output: 'ملخص تجريبي: اتفاق مبدئي على البنية + نقطة خلاف واحدة.', review: 'مقبول', demo: true },
];
const SEED_MESSAGES = [
    { id: 'm1', from: 'human', type: 'normal', taskId: '', at: '09:12', text: 'نراجع اليوم مسودة تصميم مركز الوكلاء. ChatGPT يبدأ بالتحليل، وClaude يراجع بعده.' },
    { id: 'm2', from: 'orchestrator', type: 'assignment', taskId: 'TASK-101', at: '09:12', text: 'تم إسناد TASK-101 إلى ChatGPT (تجريبي). المراجعة اللاحقة إلى Claude بعد اكتمال التحليل.' },
    { id: 'm3', from: 'chatgpt', type: 'normal', taskId: 'TASK-101', at: '09:14', text: 'البنية سليمة: بطاقات الوكلاء واضحة، والتنقّل الداخلي يغطي الأقسام المطلوبة. ملاحظة واحدة: بطاقات الحالة تستحق موضعاً أعلى في الصفحة.' },
    { id: 'm4', from: 'claude', type: 'review', taskId: 'TASK-101', at: '09:16', text: 'أوافق على التحليل، مع تحفظ: مثال «متصل (تجريبي)» قد يُقرأ كاتصال حي. أقترح شارة أوضح بجانب كل بطاقة.' },
    { id: 'm5', from: 'chatgpt', type: 'conflict', taskId: 'TASK-101', at: '09:17', text: 'أختلف مع نقل البطاقات للأعلى — الأولوية لمساحة التعاون، لا للحالة. نترك القرار للإنسان.' },
    { id: 'm6', from: 'orchestrator', type: 'approval', taskId: 'TASK-101', at: '09:18', text: 'نقطة خلاف مسجلة (TASK-101). أُنشئ طلب موافقة APR-201 — القرار النهائي بشري.' },
];
const SEED_MEMORY = [
    { id: 'mem-1', title: 'هوية مدعوم البصرية', cat: 'project', text: 'الأزرق الأساسي #0077CC من توكنز النظام، والواجهة عربية RTL افتراضياً.', agents: ['chatgpt', 'claude', 'orchestrator'], source: 'نظام التصميم', updated: '2026-12-02', demo: true },
    { id: 'mem-2', title: 'قرار: لا اتصال وهمي', cat: 'decisions', text: 'لا يُعرض أي وكيل تجريبي على أنه متصل فعلياً، ولا يُرسَل رد وهمي باسم وكيل.', agents: ['orchestrator'], source: 'قرار المالك', updated: '2026-12-03', demo: true },
    { id: 'mem-3', title: 'عقد Hermes عبر agent-manager', cat: 'docs', text: 'POST /v1/chat/completions بصيغة OpenAI، والنموذج الافتراضي hermes-agent. لا يوجد /logs ولا /control.', agents: ['orchestrator', 'muse'], source: 'فحص الكود', updated: '2026-12-03', demo: true },
    { id: 'mem-4', title: 'تفضيل: الموافقة قبل التنفيذ', cat: 'prefs', text: 'المنسّق يقترح فقط؛ التنفيذ الحساس بموافقة بشرية صريحة.', agents: ['orchestrator'], source: 'إعدادات المركز', updated: '2026-12-03', demo: true },
    { id: 'mem-5', title: 'سجل TASK-104', cat: 'history', text: 'تلخيص قرارات جلسة المثال — مكتمل ومقبول.', agents: ['chatgpt', 'orchestrator'], source: 'سجل المهام', updated: '2026-12-01', demo: true },
];
const MEM_CAT_LABEL = { project: 'سياق المشروع', conversation: 'سياق المحادثة', docs: 'وثائق تقنية', prefs: 'تفضيلات الوكلاء', decisions: 'قرارات واتفاقات', history: 'سجل المهام', kb: 'قاعدة المعرفة' };
/** تسميات Phase 3 لأنواع الذاكرة ومستويات الوصول (مطابقة governance-core.js). */
const MEMORY_TYPE_LABEL = { agent: 'وكيل', task: 'مهمة', conversation: 'محادثة', workspace: 'مساحة عمل', knowledge: 'معرفة' };
const MEMORY_LEVEL_LABEL = { private: 'خاص', agent_only: 'وكيل محدد', task_shared: 'مشترك في مهمة', workspace_shared: 'مشترك في مساحة عمل', owner_shared: 'مشترك مع المالك' };
const SEED_APPROVALS = [
    { id: 'APR-201', title: 'اعتماد موضع بطاقات الحالة', agent: 'orchestrator', action: 'تغيير واجهة: نقل بطاقات الحالة أعلى صفحة المركز', risk: 'low', riskLabel: 'منخفض', status: 'pending', demo: true },
    { id: 'APR-202', title: 'إرسال رسالة واتساب تجريبية للعميل', agent: 'chatgpt', action: 'رسالة خارجية إلى عميل تجريبي من جلسة المثال', risk: 'high', riskLabel: 'مرتفع', status: 'pending', demo: true },
    { id: 'APR-200', title: 'حفظ مسودة إعداد OpenAI', agent: 'human', action: 'حفظ إعداد تكامل (بلا أسرار) كمسودة محلية', risk: 'low', riskLabel: 'منخفض', status: 'approved', demo: true },
];
const INTEGRATIONS = [
    { id: 'openai', name: 'OpenAI', desc: 'ChatGPT عبر ai-gateway (كاتالوج المزوّدين).', status: 'not-configured', statusLabel: 'غير مُكوَّن', tone: 'status-neutral', note: 'يُكوَّن من صفحة التكاملات عبر external_integrations — لا مفتاح في الواجهة.' },
    { id: 'muse', name: 'Meta Model API (Muse models)', desc: 'موديلات Muse عبر Meta Model API (متوافقة مع OpenAI).', status: 'not-configured', statusLabel: 'غير مُكوَّن', tone: 'status-neutral', note: 'المفتاح يُرسَل مرة واحدة إلى الخادم ليُشفَّر هناك؛ منتج «Muse» كوكيل شخصي بلا واجهة برمجية عامة — الموديلات فقط هي المتاحة.' },
    { id: 'anthropic', name: 'Anthropic', desc: 'Claude عبر ai-gateway (كاتالوج المزوّدين).', status: 'not-configured', statusLabel: 'غير مُكوَّن', tone: 'status-neutral', note: 'يُكوَّن من صفحة التكاملات عبر external_integrations — لا مفتاح في الواجهة.' },
    { id: 'mcp', name: 'Custom MCP Servers', desc: 'خوادم MCP مخصصة — تُدار من mcp_servers.', status: 'pending', statusLabel: 'قيد الإعداد', tone: 'status-tone-warning', note: 'خوادم MCP في مدعوم قائمة (mcp_tools_catalog) لكن بلا أدوات خاصة بالوكلاء بعد.' },
    { id: 'future', name: 'مزوّدون مستقبليون', desc: 'مكان محجوز لمزوّدين جدد يُضافون لاحقاً.', status: 'unavailable', statusLabel: 'غير متاح', tone: 'status-neutral', note: 'يُضاف المزوّد الجديد إلى ai_provider_catalog أولاً.' },
];
const MODE_LABEL = { direct: 'تواصل مباشر', parallel: 'تنفيذ متوازٍ', debate: 'نقاش ومراجعة', sequential: 'سير عمل متسلسل', autonomous: 'تنسيق ذاتي' };

/* ── التحقق من شكل بيانات localStorage: JSON سليم بشكل خاطئ يعود للبديل، ولا يرمي أبداً ── */
const DEFAULT_SETTINGS = { approve_prod_code: true, approve_db: true, approve_external: true, approve_financial: true, autonomous_full: false };
function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function normalizeSettings(v) {
    const out = { ...DEFAULT_SETTINGS };
    if (isPlainObject(v)) for (const k of Object.keys(DEFAULT_SETTINGS)) if (typeof v[k] === 'boolean') out[k] = v[k];
    return out;
}
const isTaskArray = (v) => Array.isArray(v) && v.every((t) => isPlainObject(t) && typeof t.id === 'string' && typeof t.title === 'string' && typeof t.status === 'string');
const isMemoryArray = (v) => Array.isArray(v) && v.every((m) => isPlainObject(m) && typeof m.id === 'string' && typeof m.title === 'string' && typeof m.text === 'string');
const isApprovalArray = (v) => Array.isArray(v) && v.every((a) => isPlainObject(a) && typeof a.id === 'string' && typeof a.title === 'string' && typeof a.status === 'string');
const isAuditArray = (v) => Array.isArray(v) && v.every((e) => isPlainObject(e) && typeof e.at === 'string' && typeof e.action === 'string');
const isDraftsObject = (v) => isPlainObject(v) && Object.values(v).every((d) => isPlainObject(d));
const isValidMode = (v) => typeof v === 'string' && Object.prototype.hasOwnProperty.call(MODE_LABEL, v);

/* ───────────────────────── الحالة (محلية) ───────────────────────── */
let tasks = loadLS(LS.tasks, SEED_TASKS, isTaskArray);
let memory = loadLS(LS.memory, SEED_MEMORY, isMemoryArray);
let approvals = loadLS(LS.approvals, SEED_APPROVALS, isApprovalArray);
let audit = loadLS(LS.audit, [], isAuditArray);
let settings = normalizeSettings(loadLS(LS.settings, null, isPlainObject));
let drafts = loadLS(LS.drafts, {}, isDraftsObject);
let mode = 'direct';
try { const storedMode = localStorage.getItem(LS.mode); if (isValidMode(storedMode)) mode = storedMode; } catch (e) { /* تخزين غير متاح — الافتراضي */ }
let messages = deepCopy(SEED_MESSAGES);
let replyTo = null;
let memCat = '';
let msgSeq = 100;

const nowStamp = () => new Date().toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
const todayISO = () => new Date().toISOString().slice(0, 10);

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

function renderAgents() {
    $('agentCards').innerHTML = AGENTS.map(displayAgent).map((a) => `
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
                <button type="button" class="btn btn-primary btn-sm" data-agent-open="${esc(a.id)}">فتح مساحة العمل</button>
            </div>
        </article>`).join('') + agentDraftEntries(drafts).map(([key, d]) => `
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
    $('agentCards').querySelectorAll('[data-agent-config]').forEach((b) => b.addEventListener('click', () => openIntegrationWizard(b.dataset.agentConfig)));
    $('agentCards').querySelectorAll('[data-agent-open]').forEach((b) => b.addEventListener('click', () => {
        const agent = AGENTS.find((a) => a.id === b.dataset.agentOpen);
        $('composerAgent').value = agent.id;
        showSection('workspace');
        say(`فُتحت مساحة العمل — الرسائل موجَّهة إلى ${agent.name} (تجريبي، بلا اتصال حي).`);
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
    const a = AGENTS.find((x) => x.id === id);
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
            <p class="panel-subtitle">${esc(a.note)}</p>
            <p class="panel-subtitle">البيانات الحقيقية للوكيل (ai_agents) تُقرأ عبر agent-manager عند توفر الجداول — هذه البطاقة عرض أولي.</p>
        </div>`,
    });
}

/* ───────────────────────── دليل الوكلاء ───────────────────────── */
function agentTypeRow(a) {
    if (a.id === 'orchestrator') return { type: 'internal', typeLabel: 'داخلي', endpoint: 'محلي — داخل مدعوم', health: 'سليم (محلي)' };
    if (a.id === 'hermes-agent') return { type: 'internal', typeLabel: 'وكيل داخلي', endpoint: 'Hermes — عبر hub-agent-runtime', health: 'يُفحَص عبر hermes_status' };
    if (a.id === 'mimo') return { type: 'internal', typeLabel: 'داخلي', endpoint: 'جسر جلسات المالك — بلا مزوّد مباشر', health: 'يُفحَص عبر mimo_status' };
    if (a.id === 'chatgpt') return { type: 'api', typeLabel: 'API', endpoint: 'ai-gateway — غير مُكوَّن بعد', health: 'غير معروف — بلا اتصال' };
    return { type: 'api', typeLabel: 'API', endpoint: '— يتطلب إعداد تكامل', health: 'غير متاح' };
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
    const rows = AGENTS.map((a) => ({ ...displayAgent(a), ...agentTypeRow(a) })).concat(draftRows)
        .filter((r) => (!q || `${r.name} ${r.provider}`.includes(q)) && (!type || r.type === type));
    $('directoryTable').innerHTML = table(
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
        { empty: 'لا وكلاء مطابقون للبحث. جرّب كلمة أخرى أو ألغِ فلتر النوع.' },
    );
}

/* ───────────────────────── مساحة التعاون ───────────────────────── */
const MSG_TYPE_LABEL = { normal: 'رد عادي', assignment: 'إسناد مهمة', completion: 'إكمال مهمة', code: 'مقترح كود', review: 'مراجعة', conflict: 'خلاف', approval: 'طلب موافقة', system: 'إشعار نظام', delegation: 'ميمو → Hermes (تفويض)', 'delegation-result': 'Hermes → ميمو (نتيجة)', 'delegation-error': 'Hermes → ميمو (فشل)', followup: 'ميمو (متابعة)' };
function renderParticipants() {
    $('participantsList').innerHTML = AGENTS.map((a) => displayAgent(a)).map((a) => `
        <li class="hub-participant ${a.status === 'local' ? 'is-online' : ''} ${a.status === 'demo' ? 'is-demo' : ''}">
            <span class="hub-dot" aria-hidden="true"></span>
            <span><strong>${esc(a.name)}</strong> <small>${esc(a.role)} · ${esc(a.activity)}</small></span>
        </li>`).join('') + `
        <li class="hub-participant is-online">
            <span class="hub-dot" aria-hidden="true"></span>
            <span><strong>أنت (المالك)</strong> <small>مشرف الجلسة · متصل</small></span>
        </li>`;
}
function renderTimeline() {
    $('timeline').innerHTML = messages.map((m) => {
        const fromName = m.from === 'human' ? 'أنت (المالك)' : (AGENT_NAME[m.from] || m.from);
        return `<article class="hub-msg hub-msg--${esc(m.from)} ${m.type === 'conflict' ? 'hub-msg--conflict' : ''} ${m.type === 'approval' ? 'hub-msg--approval' : ''}">
            <div class="hub-msg-head">
                <strong>${esc(fromName)}</strong>
                <span class="pill status-neutral">${esc(MSG_TYPE_LABEL[m.type] || m.type)}</span>
                ${m.taskId ? `<span class="hub-msg-task">${esc(m.taskId)}</span>` : ''}
                <time>${esc(m.at)}</time>
            </div>
            <p>${esc(m.text)}</p>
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
function pushMessage(from, type, text, taskId = '') {
    const m = { id: `m${msgSeq++}`, from, type, taskId, at: nowStamp(), text };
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
 * - مزودون (chatgpt/muse/claude) → حي iff مؤشر خادم محفوظ في المسودات
 *   (drafts.<integration>.server.integration_id)؛ قيد موثق: المؤشر محلي
 *   للمتصفح — تكامل كُوِّن من متصفح آخر لن يظهر هنا.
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
function chatTargetAvailability(target, { hermesStatus, drafts, mimoStatus }) {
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
    const server = drafts && drafts[integrationId] ? drafts[integrationId].server : null;
    if (server && server.integration_id) return { live: true, reason: 'live' };
    return { live: false, reason: 'provider-not-configured' };
}
/** جسم مهمة خادم لرسالة محادثة: العنوان أول 120 محرفًا، الوصف النص الكامل. */
function buildChatTaskBody({ text, targetKey, nonce }) {
    return {
        title: String(text || '').slice(0, 120),
        description: String(text || ''),
        agents: [{ agent_key: targetKey, role: 'assignee' }],
        strategy: 'direct',
        priority: 'medium',
        idempotency_key: `chat:${nonce}`,
    };
}
/**
 * تعيين نتيجة execute إلى قرار عرض — دالة خالصة.
 * reply → رد حقيقي؛ waiting_for_approval أو خطأ يحوي «موافقة» → موافقة؛
 * غير ذلك → خطأ بنص الخادم حرفيًا. رد فارغ = خطأ، لا رسالة مزيّفة.
 */
function chatResultFromExecute({ data, error }) {
    if (error) {
        const msg = String(error);
        if (msg.includes('موافقة')) return { kind: 'approval', message: msg };
        return { kind: 'error', message: msg };
    }
    if (!data || typeof data !== 'object') return { kind: 'error', message: 'رد غير متوقع من الخادم.' };
    if (data.status === 'waiting_for_approval') return { kind: 'approval', message: 'المهمة بانتظار موافقة بشرية.', taskId: data.task_id || null };
    const reply = typeof data.reply === 'string' ? data.reply : '';
    if (!reply.trim()) return { kind: 'error', message: 'وصل رد فارغ من الخادم — لم تُعرض أي إجابة.', taskId: data.task_id || null };
    return { kind: 'reply', reply, taskId: data.task_id || null, status: data.status || null, usage: data.usage || null, latencyMs: data.latency_ms ?? null, model: data.model || null, provider: data.provider || null };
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
async function runChatSend({ text, targetKey, nonce, callRuntime, getAvailability, refreshHermes, refreshMimo, onMimoProgress, sb, getOwnerId, sleep }) {
    const runtime = callRuntime || callHubRuntime;
    const avail = getAvailability || ((t) => chatTargetAvailability(t, { hermesStatus, drafts, mimoStatus }));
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
    if (targetKey === 'mimo') {
        return runMimoLoop({ text, nonce, sb, callRuntime: runtime, sleep, getOwnerId, onProgress: onMimoProgress });
    }
    const body = buildChatTaskBody({ text, targetKey, nonce });
    const created = await runtime(buildRuntimeBody('create_task', body));
    if (created.error || !created.data?.task?.id) {
        return { kind: 'error', message: `تعذّر إنشاء مهمة الخادم: ${runtimeErrorNote(created.error) || 'خطأ غير معروف.'}` };
    }
    const taskId = created.data.task.id;
    const exec = await runtime(buildRuntimeBody('execute', { task_id: taskId, prompt: text }));
    const outcome = chatResultFromExecute({ data: exec.data, error: exec.error });
    return { ...outcome, taskId };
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
 * نجاح: الرد + طلب المتابعة؛ فشل: نص الخطأ حرفيًا بلا أي اختراع.
 */
function buildMimoRelayText({ reply, error } = {}) {
    if (typeof error === 'string' && error) return `[تفويض Hub — فشل Hermes]: ${error}`;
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
    for (const m of rows) {
        if (typeof m.content !== 'string' || !m.content.trim()) continue;
        if (m.content.startsWith('[تفويض Hub')) continue;
        if (m.role === 'user') pushMessage('human', 'normal', m.content);
        else if (m.role === 'assistant') pushMessage('mimo', 'normal', m.content);
        else continue;
        shown++;
    }
    return shown;
}
/** عرض أحداث حلقة ميمو في الخط الزمني — المتكلم والاتجاه موسومان دائمًا. */
function handleMimoEvent(ev, ctx = {}) {
    if (!ev || typeof ev !== 'object') return;
    const waiting = ctx.waiting || null;
    if (ev.kind === 'mimo-waiting') { if (waiting) waiting.text = 'بانتظار رد ميمو — الجسر يرد خلال دقيقة أو دقيقتين عادةً…'; }
    else if (ev.kind === 'mimo-reply') { if (ev.visible) pushMessage('mimo', 'normal', ev.visible, ev.taskId || ''); }
    else if (ev.kind === 'delegated') { pushMessage('mimo', 'delegation', `فوّض ميمو إلى Hermes: «${ev.prompt}»`, ev.taskId || ''); }
    else if (ev.kind === 'system-note') { if (ev.text) pushMessage('orchestrator', 'system', ev.text, ev.taskId || ''); }
    else if (ev.kind === 'hermes-reply') { pushMessage('hermes-agent', 'delegation-result', ev.reply, ev.taskId || ''); }
    else if (ev.kind === 'hermes-error') { pushMessage('hermes-agent', 'delegation-error', ev.error, ev.taskId || ''); }
    else if (ev.kind === 'mimo-followup') { if (ev.visible) pushMessage('mimo', 'followup', ev.visible, ev.taskId || ''); }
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
async function runMimoLoop({ text, nonce, sb, callRuntime, sleep, getOwnerId, onProgress, store, pollIntervalMs, pollMaxWaitMs, maxDelegationRounds, processedReplyIds } = {}) {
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
    let taskId = null;
    try {
        const created = await runtime({ action: 'create_task', ...buildMimoTaskBody({ text, nonce, sessionId: collabSessionId }) });
        if (created && !created.error && created.data && created.data.task && created.data.task.id) taskId = created.data.task.id;
    } catch (e) { taskId = null; }
    let userMsg = null;
    try {
        const inserted = await client.from('ai_session_messages')
            .insert({ session_id: session.id, role: 'user', content: text, model_id: 'muse-hub' })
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
        else emit({ kind: 'hermes-error', error: delegation.error, taskId: delegation.taskId || lastTaskId });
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
                ...(collabSessionId ? { session_id: collabSessionId } : {}),
                idempotency_key: `chat-followup:${nonce}-r${roundsUsed}`,
            });
            if (follow && !follow.error && follow.data && follow.data.task && follow.data.task.id) lastTaskId = follow.data.task.id;
        } catch (e) { /* مهمة المتابعة سجل فقط — فشلها لا يوقف الحلقة */ }
    }
}

/** حارس إرسال مزدوج — بلا إعادة محاولة تلقائية. */
let composerSending = false;
function sendComposer(e) {
    e.preventDefault();
    if (composerSending) return;
    const text = $('composerText').value.trim();
    if (!text) { say('اكتب رسالة أولاً.', 'error'); return; }
    const target = $('composerAgent').value;
    pushMessage('human', 'normal', (replyTo ? '↩ رد على رسالة سابقة: ' : '') + text);
    $('composerText').value = '';
    $('replyHint').hidden = true;
    replyTo = null;
    const targetAgent = AGENTS.find((a) => a.id === target);
    const localReply = () => {
        if (target === 'mimo') {
            pushMessage('orchestrator', 'system', 'ميمو غير متاح الآن — حساب المالك غير مفعّل لخدمة ميمو، أو تعذّر التحقق من التفعيل. الرسالة محفوظة محلياً فقط ولم تُرسَل لأي مزوّد.');
        } else if (!target || targetAgent?.status === 'not-connected') {
            pushMessage('orchestrator', 'system', targetAgent
                ? `استلم المنسّق رسالتك الموجَّهة إلى ${targetAgent.name}، لكنه غير متصل فعلياً — الرسالة محفوظة محلياً فقط ولم تُرسَل لأي مزوّد.`
                : 'استلم المنسّق رسالتك. لا يوجد وكيل متصل فعلياً للرد — الرسالة محفوظة محلياً فقط في جلسة العرض.');
        } else if (targetAgent?.status === 'demo') {
            pushMessage('orchestrator', 'system', 'استلم المنسّق رسالتك الموجَّهة إلى ChatGPT. الوكيل في وضع تجريبي بلا اتصال حي، فلا رد تلقائي — يمكنك متابعة النقاش كمثال توضيحي.');
        } else {
            pushMessage('orchestrator', 'system', 'استلم المنسّق رسالتك وسيوجّهها حسب نمط التعاون المختار.');
        }
    };
    // الأهداف المحلية تُرد فورًا كما كانت — بلا أي نداء خادم.
    const availability = chatTargetAvailability(target, { hermesStatus, drafts, mimoStatus });
    if (!availability.live && availability.reason !== 'hermes-unknown' && availability.reason !== 'mimo-unknown') { localReply(); return; }
    // هدف حي (أو Hermes/ميمو بحالة غير معروفة تُحدَّث أولًا) — إرسال حقيقي عبر الخادم.
    composerSending = true;
    const sendBtn = $('composerSend');
    if (sendBtn) sendBtn.disabled = true;
    const isMimo = target === 'mimo';
    const waiting = pushMessage('orchestrator', 'system', isMimo ? 'بانتظار رد ميمو — الجسر يرد خلال دقيقة أو دقيقتين عادةً…' : `جارٍ إرسال رسالتك إلى ${targetAgent?.name || target} عبر الخادم…`);
    runChatSend({ text, targetKey: target, nonce: `${Date.now()}-${msgSeq}`, onMimoProgress: isMimo ? (ev) => handleMimoEvent(ev, { waiting }) : undefined }).then(async (result) => {
        if (isMimo) {
            if (result.kind === 'done') {
                waiting.text = 'اكتملت محادثة ميمو.';
                say('وصل رد ميمو من الجسر.');
                await loadServerTasks();
            } else if (result.kind === 'timeout') {
                waiting.text = 'لم يصل رد ميمو بعد — الرسالة محفوظة في الجلسة وسيظهر الرد عند إعادة فتح الصفحة.';
                say('لم يصل رد ميمو بعد — الرسالة محفوظة في الجلسة وسيظهر الرد عند إعادة فتح الصفحة.', 'error');
            } else {
                waiting.text = `تعذّر: ${result.message || 'خطأ غير معروف.'}`;
                say(`تعذّر: ${result.message || 'خطأ غير معروف.'}`, 'error');
            }
            renderTimeline();
            return;
        }
        if (result.kind === 'local') {
            waiting.text = 'تعذّر التحقق من توفر الوكيل — الرسالة محفوظة محلياً فقط ولم تُرسَل لأي مزوّد.';
        } else if (result.kind === 'reply') {
            waiting.text = `وصل الرد من ${targetAgent?.name || target}${result.usage?.total_tokens != null ? ` (توكنات ${result.usage.total_tokens})` : ''}${result.latencyMs != null ? ` — ${result.latencyMs}ms` : ''}.`;
            pushMessage(target, 'normal', result.reply, result.taskId || '');
            say(`وصل رد ${targetAgent?.name || target} من الخادم.`);
            await loadServerTasks();
        } else if (result.kind === 'approval') {
            waiting.text = 'المهمة بانتظار موافقة بشرية — راجع طلبات موافقة الخادم.';
            say('المهمة بانتظار موافقة بشرية — راجع طلبات موافقة الخادم.');
            await loadServerApprovals(); await loadServerTasks();
        } else {
            waiting.text = `تعذّر التنفيذ: ${result.message}`;
            say(`تعذّر التنفيذ: ${result.message}`, 'error');
        }
        renderTimeline();
    }).catch((err) => {
        waiting.text = `تعذّر التنفيذ: ${err?.message || 'خطأ غير معروف.'}`;
        say(`تعذّر التنفيذ: ${err?.message || 'خطأ غير معروف.'}`, 'error');
        renderTimeline();
    }).finally(() => {
        composerSending = false;
        if (sendBtn) sendBtn.disabled = false;
    });
}

/* ───────────────────────── المهام ───────────────────────── */
function renderTasks() {
    const q = ($('taskSearch').value || '').trim();
    const status = $('taskStatusFilter').value || '';
    const agent = $('taskAgentFilter').value || '';
    const sort = $('taskSort').value || 'newest';
    let rows = tasks.filter((t) =>
        (!q || `${t.title} ${t.desc}`.includes(q)) &&
        (!status || t.status === status) &&
        (!agent || t.agent === agent || (t.collaborators || []).includes(agent)));
    rows = rows.slice().sort((a, b) => {
        if (sort === 'oldest') return String(a.created).localeCompare(String(b.created));
        if (sort === 'priority') return (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
        return String(b.created).localeCompare(String(a.created));
    });
    $('taskCount').textContent = `المعروض: ${rows.length} من ${tasks.length} مهمة (تجريبي).`;
    $('taskTable').innerHTML = table(
        ['المهمة', 'الوكيل المسند', 'متعاونون', 'الأولوية', 'أُنشئت', 'الموعد', 'الحالة', 'المراجعة', ''],
        rows,
        (t) => `<tr>
            <td><strong>${esc(t.title)}</strong><br><small>${esc(t.desc)}</small>${t.demo ? ' <span class="pill status-neutral">تجريبي</span>' : ''}</td>
            <td>${esc(AGENT_NAME[t.agent] || t.agent)}</td>
            <td>${esc((t.collaborators || []).map((c) => AGENT_NAME[c] || c).join('، ') || '—')}</td>
            <td>${esc(PRIORITY_LABEL[t.priority] || t.priority)}</td>
            <td>${esc(t.created)}</td>
            <td>${esc(t.deadline || '—')}</td>
            <td><span class="pill ${t.status === 'completed' ? 'status-tone-success' : t.status === 'failed' ? 'status-tone-danger' : 'status-neutral'}">${esc(TASK_STATUSES[t.status] || t.status)}</span></td>
            <td>${esc(t.review || '—')}</td>
            <td><button type="button" class="btn btn-outline btn-sm" data-task-details="${esc(t.id)}">التفاصيل</button></td>
        </tr>`,
        { empty: 'لا مهام مطابقة. جرّب إلغاء الفلاتر أو أنشئ مهمة جديدة.' },
    );
    $('taskTable').querySelectorAll('[data-task-details]').forEach((b) => b.addEventListener('click', () => openTaskDetails(b.dataset.taskDetails)));
    const active = tasks.filter((t) => !['completed', 'failed'].includes(t.status)).length;
    $('sessionActiveTasks').textContent = String(active);
}
function openTaskDetails(id) {
    const t = tasks.find((x) => x.id === id);
    if (!t) return;
    const next = TASK_STATUS_ORDER[TASK_STATUS_ORDER.indexOf(t.status) + 1];
    const modal = openModal({
        title: t.title,
        html: `<div class="hub-form-grid">
            <p><strong>المعرّف:</strong> ${esc(t.id)}</p>
            <p><strong>الوصف:</strong> ${esc(t.desc)}</p>
            <p><strong>الوكيل المسند:</strong> ${esc(AGENT_NAME[t.agent] || t.agent)}</p>
            <p><strong>متعاونون:</strong> ${esc((t.collaborators || []).map((c) => AGENT_NAME[c] || c).join('، ') || '—')}</p>
            <p><strong>الأولوية:</strong> ${esc(PRIORITY_LABEL[t.priority] || t.priority)}</p>
            <p><strong>الحالة:</strong> ${esc(TASK_STATUSES[t.status] || t.status)}</p>
            <p><strong>الناتج:</strong> ${esc(t.output || '— لا ناتج بعد')}</p>
            <p><strong>المراجعة:</strong> ${esc(t.review || '—')}</p>
            ${next ? `<button type="button" class="btn btn-primary btn-sm" id="taskAdvanceBtn">نقل إلى «${esc(TASK_STATUSES[next])}»</button>` : '<p class="panel-subtitle">المهمة في حالة نهائية.</p>'}
            <p class="panel-subtitle">تغيير الحالة يُحفظ محلياً في هذه النسخة التجريبية.</p>
        </div>`,
    });
    const adv = $('taskAdvanceBtn');
    if (adv) adv.addEventListener('click', () => {
        t.status = next;
        saveLS(LS.tasks, tasks);
        renderTasks();
        renderAnalyticsBars();
        say(`نُقلت المهمة ${t.id} إلى «${TASK_STATUSES[next]}» (محلياً).`);
        modal.close();
    });
}
function openNewTask() {
    const modal = openModal({
        title: 'مهمة جديدة',
        html: `<form class="hub-form-grid" id="newTaskForm" novalidate>
            <label>العنوان <input type="text" class="form-control" id="ntTitle" required maxlength="120" placeholder="عنوان المهمة"></label>
            <label>الوصف <textarea class="form-control" id="ntDesc" rows="3" maxlength="500" placeholder="ماذا يجب أن يفعل الوكيل؟"></textarea></label>
            <label>الوكيل المسند
                <select class="form-control" id="ntAgent">
                    ${AGENTS.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} — ${esc(a.statusLabel)}</option>`).join('')}
                </select></label>
            <label>الأولوية
                <select class="form-control" id="ntPriority">
                    <option value="high">عالية</option>
                    <option value="medium" selected>متوسطة</option>
                    <option value="low">منخفضة</option>
                </select></label>
            <label>الموعد (اختياري) <input type="date" class="form-control" id="ntDeadline"></label>
            <p class="panel-subtitle">تُحفظ المهمة محلياً في هذه النسخة التجريبية، وتُنقل إلى جدول ai_tasks عند توفره على الخادم.</p>
            <p class="hub-secret-note" id="ntError" hidden></p>
            <button type="submit" class="btn btn-primary">إنشاء المهمة</button>
        </form>`,
    });
    $('newTaskForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const title = $('ntTitle').value.trim();
        if (!title) {
            $('ntError').hidden = false;
            $('ntError').textContent = 'العنوان مطلوب.';
            return;
        }
        const id = `TASK-${200 + tasks.length}`;
        tasks.unshift({
            id, title, desc: $('ntDesc').value.trim(), agent: $('ntAgent').value,
            collaborators: [], priority: $('ntPriority').value, created: todayISO(),
            deadline: $('ntDeadline').value || '', status: 'pending', output: '', review: '—', demo: false,
        });
        saveLS(LS.tasks, tasks);
        renderTasks();
        renderAnalyticsBars();
        say(`أُنشئت المهمة ${id} (محلياً).`);
        modal.close();
    });
}

/* ───────────────────────── الذاكرة المشتركة ───────────────────────── */
function renderMemory() {
    const q = ($('memorySearch').value || '').trim();
    const items = memory.filter((m) =>
        (!memCat || m.cat === memCat) && (!q || `${m.title} ${m.text}`.includes(q)));
    $('memoryList').innerHTML = items.length ? items.map((m) => `
        <article class="hub-memory-item">
            <h3>${esc(m.title)} ${m.demo ? '<span class="pill status-neutral">تجريبي</span>' : ''}</h3>
            <p>${esc(m.text)}</p>
            <p class="hub-memory-meta">التصنيف: ${esc(MEM_CAT_LABEL[m.cat] || m.cat)} · المصدر: ${esc(m.source)} · آخر تحديث: ${esc(m.updated)}</p>
            <p class="hub-memory-meta">يصل إليه: ${esc((m.agents || []).map((a) => AGENT_NAME[a] || a).join('، ') || 'لا أحد')}</p>
            <div class="hub-memory-actions">
                <button type="button" class="btn btn-outline btn-sm" data-mem-edit="${esc(m.id)}">تعديل</button>
                <button type="button" class="btn btn-outline btn-sm" data-mem-del="${esc(m.id)}">حذف</button>
            </div>
        </article>`).join('') : stateBlock({ text: 'لا عناصر مطابقة في الذاكرة المشتركة.' });
    $('memoryList').querySelectorAll('[data-mem-edit]').forEach((b) => b.addEventListener('click', () => openMemoryForm(b.dataset.memEdit)));
    $('memoryList').querySelectorAll('[data-mem-del]').forEach((b) => b.addEventListener('click', () => {
        const item = memory.find((x) => x.id === b.dataset.memDel);
        const delModal = openModal({
            title: 'حذف عنصر من الذاكرة؟',
            html: `<p>سيُحذف «${esc(item?.title || '')}» من الذاكرة المشتركة المحلية. لا يمكن التراجع من هنا.</p>
                <div class="hub-approval-actions">
                    <button type="button" class="btn btn-danger btn-sm" id="memDelConfirm">حذف نهائياً</button>
                    <button type="button" class="btn btn-outline btn-sm" id="memDelCancel">إلغاء</button>
                </div>`,
        });
        $('memDelCancel').addEventListener('click', () => delModal.close());
        $('memDelConfirm').addEventListener('click', () => {
            memory = memory.filter((x) => x.id !== b.dataset.memDel);
            saveLS(LS.memory, memory);
            renderMemory();
            say('حُذف العنصر من الذاكرة المحلية.');
            delModal.close();
        });
    }));
}
function openMemoryForm(id) {
    const item = id ? memory.find((x) => x.id === id) : null;
    const modal = openModal({
        title: item ? 'تعديل عنصر في الذاكرة' : 'إضافة سياق جديد',
        html: `<form class="hub-form-grid" id="memForm" novalidate>
            <label>العنوان <input type="text" class="form-control" id="memTitle" required maxlength="120" value="${esc(item?.title || '')}"></label>
            <label>التصنيف
                <select class="form-control" id="memCatSel">
                    ${Object.entries(MEM_CAT_LABEL).map(([k, v]) => `<option value="${esc(k)}" ${item?.cat === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
                </select></label>
            <label>النص <textarea class="form-control" id="memText" rows="3" maxlength="1000">${esc(item?.text || '')}</textarea></label>
            <fieldset style="border:1px solid var(--color-border);border-radius:var(--r-md);padding:var(--sp-3)">
                <legend>الوكلاء المسموح لهم بالوصول</legend>
                ${AGENTS.map((a) => `<label style="display:flex;gap:.5rem;align-items:center;font-weight:400">
                    <input type="checkbox" value="${esc(a.id)}" ${item?.agents?.includes(a.id) ? 'checked' : ''}> ${esc(a.name)} — ${esc(a.statusLabel)}</label>`).join('')}
            </fieldset>
            <p class="panel-subtitle">الوصول صريح لكل عنصر: وكيل غير مذكور هنا لا يصل إلى هذا العنصر.</p>
            <p class="hub-secret-note" id="memError" hidden></p>
            <button type="submit" class="btn btn-primary">${item ? 'حفظ التعديل' : 'إضافة إلى الذاكرة'}</button>
        </form>`,
    });
    $('memForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const title = $('memTitle').value.trim();
        if (!title) {
            $('memError').hidden = false;
            $('memError').textContent = 'العنوان مطلوب.';
            return;
        }
        const agents = Array.from(document.querySelectorAll('#memForm input[type="checkbox"]:checked')).map((c) => c.value);
        if (item) {
            Object.assign(item, { title, cat: $('memCatSel').value, text: $('memText').value.trim(), agents, updated: todayISO() });
        } else {
            memory.unshift({ id: `mem-${Date.now()}`, title, cat: $('memCatSel').value, text: $('memText').value.trim(), agents, source: 'إدخال يدوي', updated: todayISO(), demo: false });
        }
        saveLS(LS.memory, memory);
        renderMemory();
        say(item ? 'حُفظ التعديل في الذاكرة المحلية.' : 'أُضيف العنصر إلى الذاكرة المحلية.');
        modal.close();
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

function renderIntegrations() {
    $('integrationCards').innerHTML = INTEGRATIONS.map((it) => {
        const draft = drafts[it.id];
        const server = draft?.server;
        return `<article class="hub-agent-card">
            <div class="hub-agent-head">
                <span class="hub-agent-icon" aria-hidden="true">${esc(it.name.slice(0, 1))}</span>
                <div>
                    <h3 class="hub-agent-name">${esc(it.name)}</h3>
                    <p class="hub-agent-provider">${esc(it.desc)}</p>
                </div>
                <span class="pill ${esc(it.tone)}" style="margin-inline-start:auto"><span class="pill-dot"></span>${esc(it.statusLabel)}</span>
            </div>
            <p class="hub-agent-meta">${esc(it.note)}</p>
            ${server ? `<p class="hub-agent-meta">مُكوَّن على الخادم — ${esc(hubTestStatusLabel(server))}${server.last_tested_at ? ` (${esc(server.last_tested_at)})` : ''}.</p>`
                : draft ? (isValidDraft(draft)
                    ? '<p class="hub-agent-meta">مسودة محفوظة محلياً (بلا أسرار) — بانتظار الحفظ على الخادم.</p>'
                    : '<p class="hub-agent-meta">مسودة محفوظة لكنها غير صالحة — افتح الإعداد لتصحيحها.</p>') : ''}
            <div class="hub-agent-actions">
                <button type="button" class="btn btn-primary btn-sm" data-integration-setup="${esc(it.id)}">${server ? 'تعديل الاتصال' : 'إعداد الاتصال'}</button>
                <button type="button" class="btn btn-outline btn-sm" data-integration-test="${esc(it.id)}" ${server ? '' : 'disabled title="احفظ الإعداد على الخادم أولاً"'}>اختبار الاتصال</button>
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
    const integration_id = draft?.server?.integration_id;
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
            ...draft.server,
            last_test_status: result.ok ? 'success' : 'failed',
            last_tested_at: new Date().toISOString(),
            last_test_message: result.message,
        },
    };
    saveLS(LS.drafts, drafts);
    renderIntegrations();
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
    renderIntegrations();
    say(`حُفظ إعداد ${name} على الخادم (المفتاح مُشفَّر هناك). الحالة: مُكوَّن — اختبر الاتصال من بطاقة التكامل.`);
    modal.close();
    return true;
}
function openIntegrationWizard(integrationId) {
    const it = INTEGRATIONS.find((x) => x.id === integrationId);
    const agent = AGENTS.find((a) => a.id === integrationId);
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

/* ───────────────────────── الموافقات ───────────────────────── */
function renderApprovals() {
    $('approvalList').innerHTML = approvals.map((a) => `
        <article class="hub-approval-item ${a.risk === 'high' ? 'hub-approval-item--high' : ''} ${a.status !== 'pending' ? 'hub-approval-item--decided' : ''}">
            <h3>${esc(a.title)} ${a.demo ? '<span class="pill status-neutral">تجريبي</span>' : ''}</h3>
            <p><strong>الوكيل الطالب:</strong> ${esc(a.agent === 'human' ? 'الإنسان' : (AGENT_NAME[a.agent] || a.agent))}</p>
            <p><strong>الإجراء المقترح:</strong> ${esc(a.action)}</p>
            <p><strong>مستوى الخطر:</strong> ${esc(a.riskLabel)} · <strong>الحالة:</strong> ${esc(a.status === 'pending' ? 'معلّقة' : a.status === 'approved' ? 'معتمَدة' : 'مرفوضة')}</p>
            ${a.status === 'pending' ? `<div class="hub-approval-actions">
                <button type="button" class="btn btn-success btn-sm" data-approval-decide="${esc(a.id)}" data-decision="approved">اعتماد</button>
                <button type="button" class="btn btn-danger btn-sm" data-approval-decide="${esc(a.id)}" data-decision="rejected">رفض</button>
            </div>` : ''}
        </article>`).join('') || stateBlock({ text: 'لا طلبات موافقة.' });
    $('approvalList').querySelectorAll('[data-approval-decide]').forEach((b) => b.addEventListener('click', () => {
        const item = approvals.find((x) => x.id === b.dataset.approvalDecide);
        if (!item) return;
        item.status = b.dataset.decision;
        audit.unshift({ at: nowStamp(), actor: 'المالك', action: `${b.dataset.decision === 'approved' ? 'اعتمد' : 'رفض'} طلب ${item.id} — ${item.title}`, demo: true });
        saveLS(LS.approvals, approvals);
        saveLS(LS.audit, audit);
        renderApprovals();
        renderAudit();
        $('sessionPendingApprovals').textContent = String(approvals.filter((x) => x.status === 'pending').length);
        say(`${b.dataset.decision === 'approved' ? 'اعتُمد' : 'رُفض'} الطلب ${item.id} وسُجِّل القرار في سجل التدقيق (محلياً).`);
    }));
    $('sessionPendingApprovals').textContent = String(approvals.filter((x) => x.status === 'pending').length);
}
function renderAudit() {
    $('auditTrail').innerHTML = audit.length ? table(
        ['الوقت', 'الفاعل', 'القرار'],
        audit,
        (e) => `<tr><td>${esc(e.at)}</td><td>${esc(e.actor)}</td><td>${esc(e.action)}</td></tr>`,
    ) : stateBlock({ text: 'لا قرارات موافقة مسجلة بعد في هذه النسخة.' });
}

/* ───────────────────────── التحليلات ───────────────────────── */
function renderAnalyticsBars() {
    const counts = Object.keys(TASK_STATUSES).map((s) => ({
        label: TASK_STATUSES[s],
        value: tasks.filter((t) => t.status === s).length,
        tone: s === 'completed' ? 'meter-fill--success' : s === 'failed' ? 'meter-fill--danger' : '',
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
    $('modeSelectedNote').innerHTML = `النمط الافتراضي الحالي: <strong>${esc(MODE_LABEL[m] || m)}</strong>. يُحفظ اختيارك محلياً في هذه النسخة التجريبية.`;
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
            <p class="panel-subtitle">التسجيل الحي يتطلب صفاً في ai_agents عبر agent-manager (صلاحية إدارية) — النموذج هنا يحفظ مسودة محلية فقط حتى تتوفر الواجهة.</p>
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
function openNewCollab() {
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
                ${AGENTS.map((a) => `<label style="display:flex;gap:.5rem;align-items:center;font-weight:400">
                    <input type="checkbox" value="${esc(a.id)}" ${a.id === 'orchestrator' || a.id === 'chatgpt' ? 'checked' : ''}> ${esc(a.name)} — ${esc(a.statusLabel)}</label>`).join('')}
            </fieldset>
            <p class="panel-subtitle">الجلسة تُفتح في مساحة التعاون كجلسة عرض محلية — بلا اتصال حي حتى يُكوَّن تكامل.</p>
            <p class="hub-secret-note" id="ncError" hidden></p>
            <button type="submit" class="btn btn-primary">فتح الجلسة</button>
        </form>`,
    });
    $('newCollabForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const goal = $('ncGoal').value.trim();
        if (!goal) {
            $('ncError').hidden = false;
            $('ncError').textContent = 'هدف الجلسة مطلوب.';
            return;
        }
        const chosen = Array.from(document.querySelectorAll('#newCollabForm input[type="checkbox"]:checked')).map((c) => c.value);
        applyMode($('ncMode').value, { silent: true });
        // حارس null: أي تغيير مستقبلي في ترتيب قائمة الجلسة في HTML يجب ألا يرمي.
        const goalDd = document.querySelector('.hub-session-list div dd');
        if (goalDd) goalDd.textContent = goal;
        $('sessionSummary').textContent = `جلسة جديدة (تجريبي): الهدف «${goal}» — النمط ${MODE_LABEL[mode]} — المشاركون: ${chosen.map((c) => AGENT_NAME[c] || c).join('، ') || 'لا أحد'}.`;
        messages = [{ id: 'm1', from: 'orchestrator', type: 'system', taskId: '', at: nowStamp(), text: `فُتحت جلسة تعاون جديدة (تجريبي): «${goal}» — النمط: ${MODE_LABEL[mode]}. لا يوجد وكيل متصل فعلياً؛ الرسائل هنا محلية فقط.` }];
        renderTimeline();
        say('فُتحت جلسة التعاون الجديدة في مساحة العمل (تجريبي).');
        modal.close();
        showSection('workspace');
    });
}

/* ───────────────────────── ربط الخادم: مهام/تنفيذ/A2A/موافقات (Phase 2) ───────────────────────── */
// عبر hub-agent-runtime مباشرةً بـ fetch مع JWT الجلسة — وليس
// supabase.functions.invoke، لأن invoke يخفي جسم JSON للأخطاء غير 2xx
// خلف FunctionsHttpError، فتضيع رسائل الخادم العربية. أي فشل هنا يُعرض
// كما هو بصراحة، ولا يُعرض نجاح لم يؤكده الخادم. التنفيذ الكامل يتطلب
// تطبيق الهجرة 166 حيًا؛ قبلها يرد الخادم 400 «تتطلب تطبيق الهجرة 166».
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
/** تسمية عربية لحالات مهام الخادم (بما فيها حالات 166 الجديدة). */
function runtimeTaskStatusLabel(status) {
    return {
        pending: "معلّقة", queued: "في الانتظار", running: "قيد التنفيذ",
        waiting_for_agent: "بانتظار وكيل", waiting_for_approval: "بانتظار موافقة",
        completed: "مكتملة", failed: "فاشلة", cancelled: "ملغاة", dead_letter: "رسالة ميتة",
        assigned: "مُسندة", waiting: "بانتظار وكيل", review: "قيد المراجعة", approval: "بانتظار الموافقة",
    }[status] || status;
}
/** معرّف UUID = مهمة خادم؛ TASK-xxx = مهمة تجريبية محلية. */
function isServerTaskId(id) {
    return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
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
    if (s.health && s.health.ok === true) return { status: "local", statusLabel: "متاح", statusTone: "status-tone-success", note: "الوكيل يعمل والمفتاح محفوظ على الخادم — التنفيذ من الـ Hub بعد تطبيق الهجرة 166." };
    return { status: "not-connected", statusLabel: "تعذّر الوصول", statusTone: "status-tone-warning", note: "صف Hermes موجود والمفتاح محفوظ، لكن فحص /health فشل — تحقق من تشغيل الوكيل." };
}

let hermesStatus = null; // آخر رد hermes_status (بلا أسرار أبدًا)
/**
 * عرض الوكيل مع تراكب حالة Hermes الحية — بذرة AGENTS لا تُعدَّل أبدًا:
 * الحالة الحية تراكب منفصل يُعاد اشتقاقه عند كل رسم، فيبقى تبدّل المستخدم
 * نظيفًا (يُصفَّر hermesStatus في applyOwnerIsolation) وتبقى قاعدة
 * «لا مسار يضع وكيلًا في حالة متصل» سليمة: لا إسناد statusLabel هنا إطلاقًا.
 */
function displayAgent(a) {
    if (a.id === "mimo" && mimoStatus) {
        const st = mimoCardStatus(mimoStatus);
        return {
            ...a,
            status: st.status, statusLabel: st.statusLabel, statusTone: st.statusTone, note: st.note,
            lastActivity: mimoStatus.available === true ? "يعمل الآن" : "—",
            activity: mimoStatus.available === true ? "يرد عبر الجسر" : "غير متصل",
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
}

let serverTasks = [];
let serverTasksAvailable = null; // null = لم يُفحص بعد، true/false = نتيجة الفحص
let serverApprovals = [];
let serverA2ASelected = null; // { task, assignments }

async function callHubRuntime(body) {
    let session = null;
    try { session = (await supabase.auth.getSession()).data?.session || null; } catch (e) { session = null; }
    if (!session?.access_token) return { data: null, error: "لا جلسة دخول — سجّل الدخول أولاً." };
    let res;
    try {
        res = await fetch(HUB_RUNTIME_URL(), {
            method: "POST",
            headers: { "Content-Type": "application/json", apikey: supabase.supabaseKey, Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify(body),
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
function runtimeErrorNote(error) {
    if (!error) return "";
    if (String(error).includes("167")) return "غير متاح — بانتظار تطبيق الهجرة 167 حيًا.";
    if (String(error).includes("166")) return "غير متاح — بانتظار تطبيق الهجرة 166 حيًا.";
    return String(error);
}

async function loadServerTasks() {
    const note = $("serverTaskNote");
    const { data, error } = await callHubRuntime(buildRuntimeBody("list_tasks", { limit: 50 }));
    if (error || !data) {
        serverTasksAvailable = false;
        serverTasks = [];
        if (note) note.textContent = `مهام الخادم غير متاحة الآن — ${runtimeErrorNote(error) || "تعذّر الوصول إلى hub-agent-runtime."} المهام التجريبية أعلاه ما زالت محلية فقط.`;
        renderServerTasks();
        return;
    }
    serverTasksAvailable = true;
    serverTasks = Array.isArray(data.tasks) ? data.tasks : [];
    if (note) note.textContent = `الخادم متاح — ${serverTasks.length} مهمة على الخادم (ai_tasks). التنفيذ عبر hub-agent-runtime.`;
    renderServerTasks();
    refreshServerA2ATaskOptions();
}
function renderServerTasks() {
    const list = $("serverTaskList");
    if (!list) return;
    if (!serverTasksAvailable) {
        list.innerHTML = stateBlock({ text: "مهام الخادم غير متاحة — تحقق من نشر hub-agent-runtime وتطبيق الهجرة 166." });
        return;
    }
    if (!serverTasks.length) {
        list.innerHTML = stateBlock({ text: "لا مهام على الخادم بعد — أنشئ أول مهمة من زر «مهمة جديدة على الخادم»." });
        return;
    }
    list.innerHTML = table(
        ["المهمة", "الاستراتيجية", "الحالة", "المحاولات", "آخر خطأ", ""],
        serverTasks,
        (t) => `<tr>
            <td><strong>${esc(t.title)}</strong><br><small>${esc(t.description || "")}</small></td>
            <td>${esc(t.strategy || "direct")}</td>
            <td><span class="pill ${t.status === "completed" ? "status-tone-success" : (t.status === "failed" || t.status === "dead_letter") ? "status-tone-danger" : "status-neutral"}">${esc(runtimeTaskStatusLabel(t.status))}</span></td>
            <td>${esc(String(t.attempts ?? 0))} / ${esc(String(t.max_attempts ?? 3))}</td>
            <td>${esc(t.error_message || "—")}</td>
            <td><button type="button" class="btn btn-outline btn-sm" data-server-task="${esc(t.id)}">التفاصيل والتنفيذ</button></td>
        </tr>`,
        { empty: "لا مهام على الخادم." },
    );
    list.querySelectorAll("[data-server-task]").forEach((b) => b.addEventListener("click", () => openServerTaskDetails(b.dataset.serverTask)));
    renderRetryQueue();
    renderExecutionHistoryOptions();
}
/* ── قائمة إعادة المحاولة (Stage 7): failed/dead_letter من مهام الخادم ── */
function renderRetryQueue() {
    const list = $("retryQueueList");
    if (!list) return;
    if (!serverTasksAvailable) {
        list.innerHTML = stateBlock({ text: "قائمة إعادة المحاولة غير متاحة — تحقق من نشر hub-agent-runtime وتطبيق الهجرة 166." });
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
                ${["chatgpt", "muse", "claude", "hermes-agent"].map((k) => `<label style="display:flex;gap:.5rem;align-items:center;font-weight:400">
                    <input type="checkbox" value="${esc(k)}" ${k === "chatgpt" ? "checked" : ""}> ${esc(AGENT_NAME[k] || k)}</label>`).join("")}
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
            <p class="panel-subtitle">تُنشأ المهمة في ai_tasks على الخادم (مالكها أنت). التنفيذ ينادي المزوّد عبر hub-agent-runtime بعد تطبيق الهجرة 166.</p>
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

/* ── موافقات الخادم ── */
async function loadServerApprovals() {
    const { data, error } = await callHubRuntime(buildRuntimeBody("list_approvals", { status: "pending" }));
    const list = $("serverApprovalList");
    if (!list) return;
    if (error || !data) {
        serverApprovals = [];
        list.innerHTML = stateBlock({ text: `طلبات موافقة الخادم غير متاحة — ${runtimeErrorNote(error) || "تعذّر الوصول."}` });
        return;
    }
    serverApprovals = Array.isArray(data.approvals) ? data.approvals : [];
    const note = $("serverApprovalNote");
    if (note) note.textContent = serverApprovals.length
        ? `${serverApprovals.length} طلب معلّق على الخادم — القرار بشري عبر hub-agent-runtime.`
        : "لا طلبات موافقة معلّقة على الخادم.";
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
    const list = $("serverMemoryList");
    if (!list) return;
    const { data, error } = await callHubRuntime(buildRuntimeBody("memory_list", { limit: 50 }));
    if (error || !data) {
        serverMemory = [];
        list.innerHTML = stateBlock({ text: `ذاكرة الخادم غير متاحة — ${runtimeErrorNote(error) || "تعذّر الوصول."}` });
        return;
    }
    serverMemory = Array.isArray(data.memory) ? data.memory : [];
    list.innerHTML = serverMemory.length ? serverMemory.map((m) => `
        <article class="hub-memory-item">
            <h3>${esc(m.title)} ${m.expired ? '<span class="pill status-neutral">منتهي</span>' : ''}</h3>
            <p>${esc(String(m.content || "").slice(0, 300))}</p>
            <p class="hub-memory-meta">النوع: ${esc(MEMORY_TYPE_LABEL[m.memory_type] || m.memory_type || "—")} · المستوى: ${esc(MEMORY_LEVEL_LABEL[m.access_level] || m.access_level || "—")} · التصنيف: ${esc(MEM_CAT_LABEL[m.category] || m.category || "—")} · المصدر: ${esc(m.source || "—")}</p>
            <div class="hub-memory-actions">
                <button type="button" class="btn btn-outline btn-sm" data-server-mem-access="${esc(m.id)}">إدارة الوصول</button>
                <button type="button" class="btn btn-outline btn-sm" data-server-mem-del="${esc(m.id)}">حذف</button>
            </div>
        </article>`).join("") : stateBlock({ text: "لا عناصر في ذاكرة الخادم." });
    list.querySelectorAll("[data-server-mem-access]").forEach((b) => b.addEventListener("click", () => openMemoryAccessModal(b.dataset.serverMemAccess)));
    list.querySelectorAll("[data-server-mem-del]").forEach((b) => b.addEventListener("click", async () => {
        const item = serverMemory.find((x) => x.id === b.dataset.serverMemDel);
        const delModal = openModal({
            title: "حذف عنصر من ذاكرة الخادم؟",
            html: `<p>سيُحذف «${esc(item?.title || "")}» نهائيًا من ai_shared_memory. لا يمكن التراجع.</p>
                <div class="hub-approval-actions">
                    <button type="button" class="btn btn-danger btn-sm" id="srvMemDelConfirm">حذف نهائياً</button>
                    <button type="button" class="btn btn-outline btn-sm" id="srvMemDelCancel">إلغاء</button>
                </div>`,
        });
        $("srvMemDelCancel").addEventListener("click", () => delModal.close());
        $("srvMemDelConfirm").addEventListener("click", async () => {
            const r = await callHubRuntime(buildRuntimeBody("memory_delete", { memory_id: b.dataset.serverMemDel }));
            if (r.error) { say(`تعذّر الحذف: ${runtimeErrorNote(r.error)}`, "error"); return; }
            say("حُذف العنصر من ذاكرة الخادم.");
            delModal.close();
            await loadServerMemory();
        });
    }));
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
            <p class="panel-subtitle">الافتراضي «خاص»: لا وكيل يصل إليه حتى تمنحه صراحةً من «إدارة الوصول». يتطلب تطبيق الهجرة 167 حيًا.</p>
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
                        ${AGENTS.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")}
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
        block.innerHTML = stateBlock({ text: `الاستخدام غير متاح — ${runtimeErrorNote(error) || "تعذّر الوصول."}` });
        return;
    }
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
    list.innerHTML = (data.persisted === false ? `<p class="panel-subtitle">${esc(data.note || "غير مطبَّقة بعد (الهجرة 167).")}</p>` : "")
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
// المركز السبعة فقط ويُعاد البدء من البذور.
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
        tasks = deepCopy(SEED_TASKS);
        memory = deepCopy(SEED_MEMORY);
        approvals = deepCopy(SEED_APPROVALS);
        audit = [];
        settings = { ...DEFAULT_SETTINGS };
        drafts = {};
        mode = 'direct';
        messages = deepCopy(SEED_MESSAGES);
        hermesStatus = null; // تراكب حالة Hermes الحية يُصفَّر مع تبدّل المستخدم
        mimoStatus = null; // تراكب حالة ميمو الحية يُصفَّر مع تبدّل المستخدم
        try { localStorage.setItem(OWNER_KEY, ownerId); } catch (e) { /* تجاهل */ }
        say('هذا المتصفح كان يحوي بيانات عرض لمستخدم آخر — مُسحت بيانات المركز المحلية وبدأت من البذرة التجريبية.');
    } else if (!storedOwner) {
        try { localStorage.setItem(OWNER_KEY, ownerId); } catch (e) { /* تجاهل */ }
    }
}

async function init() {
    const boot = await bootOwnerPage();
    if (!boot) return;
    applyOwnerIsolation(boot);
    renderAgents();
    renderDirectory();
    renderParticipants();
    renderTimeline();
    renderTasks();
    renderMemory();
    renderActivity();
    renderIntegrations();
    renderApprovals();
    renderAudit();
    renderAnalyticsBars();
    applyMode(mode, { silent: true });

    // ربط الخادم (Phase 2): مهام/موافقات/A2A — فشلها لا يسقط الصفحة أبدًا،
    // بل يُعرض كـ «غير متاح» مع السبب في اللوحات نفسها.
    loadServerTasks();
    loadServerApprovals();
    loadHermesStatus();
    loadMimoStatus().then((s) => { if (s) { renderAgents(); renderDirectory(); renderParticipants(); } });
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
    const newServerTaskBtn = $("newServerTaskBtn");
    if (newServerTaskBtn) newServerTaskBtn.addEventListener("click", openNewServerTask);
    const refreshServerTasksBtn = $("refreshServerTasksBtn");
    if (refreshServerTasksBtn) refreshServerTasksBtn.addEventListener("click", loadServerTasks);
    const refreshServerApprovalsBtn = $("refreshServerApprovalsBtn");
    if (refreshServerApprovalsBtn) refreshServerApprovalsBtn.addEventListener("click", loadServerApprovals);
    const refreshServerMemoryBtn = $("refreshServerMemoryBtn");
    if (refreshServerMemoryBtn) refreshServerMemoryBtn.addEventListener("click", loadServerMemory);
    const newServerMemoryBtn = $("newServerMemoryBtn");
    if (newServerMemoryBtn) newServerMemoryBtn.addEventListener("click", openServerMemoryForm);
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
    $('newTaskBtn').addEventListener('click', openNewTask);
    $('newMemoryBtn').addEventListener('click', () => openMemoryForm(null));
    $('newDiscussionBtn').addEventListener('click', openNewCollab);

    // أنماط التعاون
    document.querySelectorAll('[data-mode-select]').forEach((b) => b.addEventListener('click', () => applyMode(b.dataset.modeSelect)));

    // الفلاتر
    $('directorySearch').addEventListener('input', renderDirectory);
    $('directoryTypeFilter').addEventListener('change', renderDirectory);
    ['taskSearch', 'taskStatusFilter', 'taskAgentFilter', 'taskSort'].forEach((id) => $(id).addEventListener('input', renderTasks));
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
    $('mentionBtn').addEventListener('click', () => {
        const target = $('composerAgent').value;
        const name = target ? `@${AGENT_NAME[target] || target} ` : '@';
        $('composerText').value += name;
        $('composerText').focus();
    });
    $('attachBtn').addEventListener('click', () => say('المرفقات غير متاحة بعد في مركز الوكلاء.', 'error'));

    // إعادة تعيين بيانات العرض
    $('resetDemoBtn').addEventListener('click', () => {
        Object.values(LS).forEach((k) => { try { localStorage.removeItem(k); } catch (e) { /* تجاهل */ } });
        // نسخ عميقة: كائنات البذور لا تُشارك أبداً — تعديل المهمة في مكانها
        // كان يفسد البذرة نفسها فلا تعود بعد «إعادة التعيين».
        // drafts = {} تمسح أيضاً مسودات الوكلاء اليتيمة (draft-agent-*) لأنها
        // تعيش داخل drafts.
        tasks = deepCopy(SEED_TASKS);
        memory = deepCopy(SEED_MEMORY);
        approvals = deepCopy(SEED_APPROVALS);
        audit = [];
        settings = { ...DEFAULT_SETTINGS };
        drafts = {};
        messages = deepCopy(SEED_MESSAGES);
        mode = 'direct';
        renderAgents(); renderDirectory(); renderParticipants(); renderTimeline();
        renderTasks(); renderMemory(); renderActivity(); renderIntegrations();
        renderApprovals(); renderAudit(); renderAnalyticsBars();
        applyMode('direct', { silent: true });
        document.querySelectorAll('[data-setting]').forEach((c) => { c.checked = !!settings[c.dataset.setting]; });
        say('أُعيد تعيين بيانات العرض إلى البذرة التجريبية.');
    });
}

init().catch((err) => {
    console.error('[AgentHub]', err);
    say(`تعذّر تحميل مركز الوكلاء: ${err?.message || 'خطأ غير متوقع'}.`, 'error');
});
