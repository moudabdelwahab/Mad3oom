/**
 * owner/agents.html — الصفحة الموحّدة للوكلاء في لوحة المالك.
 *
 * الأقسام الأربعة تبويبات داخل الصفحة نفسها (لا صفحات منفصلة):
 *   1. الوكلاء — إدارة الوكلاء (initAgentAdminPage من assets/js/admin/agent.js)
 *   2. شات الوكلاء — محادثة الوكلاء (assets/js/owner/pages/agent-chat.js)
 *   3. تفعيل الوكيل لحسابات تابعة (assets/js/owner/pages/muse-activations.js)
 *   4. مركز الوكلاء — Agent Hub (assets/js/owner/pages/agent-hub.js)
 *
 * القشرة تُبنى مرة واحدة هنا (bootOwnerPage + platformAuthority)، وكل قسم
 * يُهيَّأ كسولًا عند أول تفعيل لتبويبه — بسياق الإقلاع نفسه، بلا إقلاع ثانٍ
 * يعيد تركيب القائمة الجانبية. روابط الأقسام داخل الصفحة
 * (data-agents-tab-link) تفتح التبويب بدل التنقل لصفحة أخرى.
 *
 * التوجيه بالـ hash: ‏#agents / ‏#chat / ‏#activations / ‏#hub لتبويبات
 * الصفحة، وأسماء أقسام المركز الداخلية (‏#tasks مثلًا) تفتح تبويب المركز.
 * تبويب المركز نفسه يبدّل الـ hash عبر replaceState (بلا حدث hashchange)
 * فلا يتصادم الموجّهان.
 *
 * الصلاحية: إدارة الوكلاء وشات الوكلاء للأدمن فقط (رسالة بدل المحتوى،
 * والرفض الحقيقي في الدوال نفسها كما كان)؛ التفعيل والمركز للمالك في
 * سياقه بلا فحص أدمن إضافي، كما كان في صفحتيهما.
 */
import { bootOwnerPage, announce } from '/assets/js/owner/owner-page.js';
import { platformAuthority } from '/assets/js/platform-authority.js';
import { initAgentAdminPage } from '/assets/js/admin/agent.js';

const $ = (id) => document.getElementById(id);

/** تبويبات الصفحة الموحّدة — الترتيب = ترتيب الأزرار في الـ HTML. */
const TABS = ['agents', 'chat', 'activations', 'hub'];
/** أقسام مركز الوكلاء الداخلية: hash يخصّ المركز يفعّل تبويب المركز. */
const HUB_SECTIONS = ['overview', 'directory', 'workspace', 'tasks', 'memory', 'activity', 'integrations', 'approvals', 'analytics', 'settings'];

const sectionInited = new Set();
let isAdmin = false;
let boot = null;

const say = (text, tone = 'info') => announce($('pageStatus'), text, tone);

function tabFromHash() {
    const hash = (location.hash || '').replace(/^#/, '');
    if (TABS.includes(hash)) return hash;
    if (HUB_SECTIONS.includes(hash)) return 'hub';
    return 'agents';
}

/** تهيئة قسم عند أول تفعيل لتبويبه — مرة واحدة فقط طوال عمر الصفحة. */
async function initSection(tab) {
    if (sectionInited.has(tab)) return;
    sectionInited.add(tab);
    if (tab === 'agents') {
        if (!isAdmin) {
            $('agentPageRoot').innerHTML = `
            <div class="not-authorized">
                <p style="font-size:1.05rem; font-weight:700; color:var(--color-text);">هذه الصفحة متاحة للأدمن فقط</p>
                <p style="font-size:.85rem; margin-top:.4rem;">إدارة وكلاء الذكاء الاصطناعي تتطلب صلاحية أدمن.</p>
            </div>`;
            say('هذه الصفحة متاحة للأدمن فقط', 'error');
            return;
        }
        initAgentAdminPage();
        return;
    }
    if (tab === 'chat') {
        const { initAgentChatPage } = await import('/assets/js/owner/pages/agent-chat.js');
        await initAgentChatPage({ isAdmin });
        return;
    }
    if (tab === 'activations') {
        const { initMuseActivationsPage } = await import('/assets/js/owner/pages/muse-activations.js');
        await initMuseActivationsPage({ session: boot.session });
        return;
    }
    if (tab === 'hub') {
        const mod = await import('/assets/js/owner/pages/agent-hub.js');
        mod.setAgentHubBoot(boot);
        await mod.init();
        return;
    }
}

function activateTab(tab, { replaceHash = true } = {}) {
    if (!TABS.includes(tab)) tab = 'agents';
    document.querySelectorAll('.agents-page-tab').forEach((btn) => {
        const active = btn.dataset.agentsTab === tab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('.agents-page-section').forEach((section) => {
        section.hidden = section.id !== `agentsTab-${tab}`;
    });
    if (replaceHash) history.replaceState(null, '', `#${tab}`);
    initSection(tab).catch((err) => {
        console.error('[AgentsPage]', err);
        say(`تعذّر تحميل القسم: ${err?.message || 'خطأ غير متوقع'}.`, 'error');
    });
}

(async function init() {
    boot = await bootOwnerPage();
    if (!boot) return;
    ({ isAdmin } = await platformAuthority());
    document.querySelectorAll('.agents-page-tab').forEach((btn) => {
        btn.addEventListener('click', () => activateTab(btn.dataset.agentsTab));
    });
    // روابط الأقسام داخل الصفحة نفسها (مثل «أضف وكيلًا أولًا» في الشات):
    // تفتح التبويب بدل التنقل — بما فيها الروابط التي ينشئها JS الأقسام.
    document.addEventListener('click', (e) => {
        const link = e.target.closest('[data-agents-tab-link]');
        if (!link) return;
        e.preventDefault();
        activateTab(link.dataset.agentsTabLink);
    });
    // الرجوع/التقديم في المتصفح + كتابة hash يدويًا يعيدان اشتقاق التبويب.
    const onHash = () => activateTab(tabFromHash(), { replaceHash: false });
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    activateTab(tabFromHash(), { replaceHash: false });
})();
