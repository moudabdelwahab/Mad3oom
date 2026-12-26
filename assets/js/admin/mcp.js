/**
 * MCP Page Logic
 * --------------------------------------------------------
 * فورم ديناميكي حسب auth_type + واجهة إدارة الأدوات (تفعيل/تعطيل/بحث/مزامنة)
 * + معالجة رجوع OAuth (query params في الرابط بعد الـ redirect).
 */

import { initSidebar } from '/assets/js/admin/sidebar.js';
import { checkAdminAuth, updateAdminUI } from '/assets/js/admin/auth.js';
import {
    fetchServers, fetchServerById, createServer, updateServer, deleteServer,
    saveCredentials, startOAuth, testServer, syncTools, setToolEnabled, disconnectServer,
    fetchStats, fetchMcpActivity, MCP_STATUSES, MCP_TRANSPORTS, MCP_AUTH_TYPES,
    MCP_OAUTH_REDIRECT_URI,fetchMcpServerInfo, setMcpServerToolEnabled, fetchOAuthConfig,

    fetchApiTokens, fetchApiUsageLogs, createApiToken, regenerateApiTokenSecret,
    toggleApiToken, deleteApiToken, API_TOKEN_ALLOWED_SCOPES, API_TOKEN_DEFAULT_SCOPES,
    fetchExternalIntegrations, saveExternalIntegration, deleteExternalIntegration,
    testExternalIntegration, fetchDefaultAiProvider, saveDefaultAiProvider,
    fetchIntegrationModels, OPENAI_COMPATIBLE_PROVIDERS,
    INTEGRATION_PROVIDERS, INTEGRATION_PROVIDER_LABELS, INTEGRATION_CREDENTIAL_FIELDS, AI_INTEGRATION_PROVIDERS,
    MCP_CLIENT_CATALOG, MCP_CATALOG_CATEGORIES, invokeMcpTool, findConnectedServerForCatalogEntry,
} from '/mcp-service.js';

// قسم AI: وحدة مستقلة بالكامل. هذه الصفحة لوحة إدارة فقط — الـ runtime الحقيقي
// في Edge Functions (ai-gateway / ai-session)، فإضافة أي مزوّد جديد لاحقًا
// لا تتطلّب لمس هذا الملف ولا صفحة الإدارة.
import * as aiAdmin from '/assets/js/admin/ai/ai-admin.js';
import { testIntegration as aiGatewayTest } from '/assets/js/admin/ai/ai-service.js';
import { fetchProviderCatalog, isAiProvider, providerLabel } from '/assets/js/admin/ai/provider-registry.js';

import * as cmdk from '/assets/js/admin/command-palette.js';
import * as modalA11y from '/assets/js/admin/modal-a11y.js';

/** آخر تبويب رئيسي مفتوح — يعود المستخدم لنفس مكانه بعد التحديث. */
const DEV_TAB_STORAGE_KEY = 'mad3oom_dev_center_tab';

let mcpMarketCategory = 'all';
let mcpMarketSearchQuery = '';
let explorerSearchQuery = '';

/** عنوان ربط مدعوم كـ MCP Connector (OAuth) - نفس الرابط اللي يتضاف كـ Connector في Claude أو أي عميل MCP يدعم Streamable HTTP */
const MCP_CONNECTOR_URL = 'https://mad3oom.com/mcp';

let allServers = [];
let editingId = null;
let toolsModalServerId = null;
let toolsSearchQuery = '';

/* ====================  أيقونات SVG صغيرة (بديل الإيموجي)  ==================== */
function ic(inner) {
    return `<svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;flex-shrink:0">${inner}</svg>`;
}
const ICN = {
    link: ic('<path d="M10 13a5 5 0 0 0 7.07 0l1.93-1.93a5 5 0 0 0-7.07-7.07L10.5 5.5"></path><path d="M14 11a5 5 0 0 0-7.07 0L5 12.93a5 5 0 0 0 7.07 7.07L13.5 18.5"></path>'),
    gear: ic('<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>'),
    tools: ic('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path>'),
    clock: ic('<circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>'),
    tag: ic('<path d="M20.59 13.41L13.42 20.58a2 2 0 0 1-2.83 0L2 12.99V2h10.99l8.6 8.6a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line>'),
    alert: ic('<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>'),
    lock: ic('<rect x="3" y="11" width="18" height="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>'),
    key: ic('<circle cx="7.5" cy="15.5" r="5.5"></circle><path d="M21 2l-9.6 9.6"></path><path d="M15.5 7.5l3 3L22 7l-3-3"></path>'),
    ticket: ic('<path d="M3 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2z"></path><line x1="13" y1="5" x2="13" y2="19"></line>'),
    signal: ic('<circle cx="12" cy="12" r="2"></circle><path d="M16.24 7.76a6 6 0 0 1 0 8.48M7.76 16.24a6 6 0 0 1 0-8.48M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"></path>'),
    barChart: ic('<line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line>'),
    calendar: ic('<rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>'),
    cpu: ic('<rect x="6" y="6" width="12" height="12" rx="1"></rect><line x1="9" y1="1" x2="9" y2="4"></line><line x1="15" y1="1" x2="15" y2="4"></line><line x1="9" y1="20" x2="9" y2="23"></line><line x1="15" y1="20" x2="15" y2="23"></line><line x1="20" y1="9" x2="23" y2="9"></line><line x1="20" y1="15" x2="23" y2="15"></line><line x1="1" y1="9" x2="4" y2="9"></line><line x1="1" y1="15" x2="4" y2="15"></line>'),
    globe: ic('<circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 0 20 15.3 15.3 0 0 1 0-20z"></path>'),
    target: ic('<circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="6"></circle><circle cx="12" cy="12" r="2"></circle>'),
    eye: ic('<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"></path><circle cx="12" cy="12" r="3"></circle>'),
    zap: ic('<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>'),
    hourglass: ic('<path d="M6 2h12M6 22h12M8 2v4a4 4 0 0 0 8 0V2M8 22v-4a4 4 0 0 1 8 0v4"></path>'),
};

/* ====================  العرض - قائمة الخوادم  ==================== */

function statusBadge(status) {
    const map = {
        [MCP_STATUSES.CONNECTED]: { label: 'متصل', cls: 'st-connected' },
        [MCP_STATUSES.DISCONNECTED]: { label: 'غير متصل', cls: 'st-disconnected' },
        [MCP_STATUSES.ERROR]: { label: 'خطأ', cls: 'st-error' },
        [MCP_STATUSES.PENDING]: { label: 'بانتظار', cls: 'st-pending' },
    };
    const info = map[status] || map[MCP_STATUSES.PENDING];
    return `<span class="status-chip ${info.cls}"><span class="dot"></span>${info.label}</span>`;
}

function oauthConnectionBadge(server) {
    if (server.auth_type !== 'oauth2') return '';
    const expired = server.oauth_token_expires_at && new Date(server.oauth_token_expires_at) < new Date();
    if (expired) return '<span class="status-chip st-error"><span class="dot"></span>منتهي (Expired)</span>';
    if (server.status === MCP_STATUSES.CONNECTED) return '<span class="status-chip st-connected"><span class="dot"></span>متصل عبر OAuth</span>';
    return '<span class="status-chip st-disconnected"><span class="dot"></span>غير مرتبط بعد</span>';
}

function transportLabel(t) { return { stdio: 'stdio', sse: 'SSE', streamable_http: 'HTTP' }[t] || escapeHtml(t); }
function authTypeLabel(t) {
    return { none: 'بدون', api_key: 'API Key', bearer: 'Bearer Token', oauth2: 'OAuth 2.0', custom: 'Custom Headers' }[t] || escapeHtml(t);
}

function getFilters() {
    return {
        status: document.getElementById('filterStatus').value,
        transport: document.getElementById('filterTransport').value,
        search: document.getElementById('searchInput').value,
    };
}

async function loadServers() {
    const list = document.getElementById('serversList');
    list.innerHTML = loadingHtml();
    try {
        allServers = await fetchServers(getFilters());
        renderServers(allServers);
        updateDevTabCounts();
        await loadStats();
        await loadActivity();
        // البيانات مشتركة مع تبويب "MCP العميل" الجديد - نحدّثه كل ما يتغيّر allServers هنا
        if (document.getElementById('connectorGrid')) renderConnectorGrid();
        if (document.getElementById('toolExplorerList')) renderToolExplorer();
    } catch (err) {
        console.error('[MCP] loadServers failed:', err);
        list.innerHTML = errorHtml(err.message);
    }
}

function renderServers(servers) {
    const container = document.getElementById('serversList');
    if (!servers.length) { container.innerHTML = emptyHtml(); return; }

    container.innerHTML = servers.map((s) => {
        const toolCount = Array.isArray(s.tools) ? s.tools.length : 0;
        const enabledCount = Array.isArray(s.tools) ? s.tools.filter((t) => t.enabled).length : 0;
        const lastChecked = s.last_checked_at ? new Date(s.last_checked_at).toLocaleString('ar-EG') : 'لم يُختبر بعد';
        return `
        <div class="mcp-card ${s.status === MCP_STATUSES.CONNECTED ? 'is-connected' : ''}" data-id="${safeId(s.id)}">
            <div class="card-row">
                <div class="card-head">
                    <div class="card-icon">
                        <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>
                    </div>
                    <div class="card-title-wrap">
                        <div class="card-title">
                            ${escapeHtml(s.name)}
                            <span class="transport-chip">${transportLabel(s.transport)}</span>
                            <span class="transport-chip">${authTypeLabel(s.auth_type)}</span>
                            ${s.enabled ? '' : '<span class="disabled-chip">معطّل</span>'}
                        </div>
                        <div class="card-subtitle">${escapeHtml(s.description || '—')}</div>
                    </div>
                </div>
                <div class="card-actions-top">
                    ${s.auth_type === 'oauth2' ? oauthConnectionBadge(s) : statusBadge(s.status)}
                </div>
            </div>

            <div class="card-meta">
                ${s.url ? `<span title="عنوان الخادم">${ICN.link} <code dir="ltr">${escapeHtml(s.url)}</code></span>` : ''}
                ${s.command ? `<span title="أمر التشغيل">${ICN.gear} <code dir="ltr">${escapeHtml(s.command)}</code></span>` : ''}
                <span title="الأدوات المفعّلة/الإجمالي">${ICN.tools} ${enabledCount}/${toolCount} أداة مفعّلة</span>
                <span title="آخر فحص">${ICN.clock} ${lastChecked}</span>
                ${s.category ? `<span title="التصنيف">${ICN.tag} ${escapeHtml(s.category)}</span>` : ''}
            </div>
            ${s.last_error ? `<div class="card-error">${ICN.alert} ${escapeHtml(s.last_error)}</div>` : ''}

            <div class="card-actions">
                <button class="btn btn-test" data-mcp-action="test" data-mcp-id="${safeId(s.id)}">
                    <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>
                    اختبار الاتصال
                </button>
                <button class="btn btn-tools" data-mcp-action="open-tools" data-mcp-id="${safeId(s.id)}">
                    <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg>
                    الأدوات (${toolCount})
                </button>
                <button class="btn btn-edit" data-mcp-action="edit" data-mcp-id="${safeId(s.id)}">
                    <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                    تعديل
                </button>
                ${s.status === MCP_STATUSES.CONNECTED ? `<button class="btn btn-disconnect" data-mcp-action="disconnect" data-mcp-id="${safeId(s.id)}">فصل</button>` : ''}
                <button class="btn btn-delete" data-mcp-action="delete" data-mcp-id="${safeId(s.id)}">
                    <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                    حذف
                </button>
            </div>
        </div>`;
    }).join('');
}

/* ====================  MCP Client Marketplace (جديد)  ==================== */

function connectorIconSvg(iconPaths, fallbackInitial) {
    if (!iconPaths) return escapeHtml(fallbackInitial || '?');
    return `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${iconPaths}</svg>`;
}

function renderCategoryChips() {
    const container = document.getElementById('mcpCategoryChips');
    if (!container) return;
    container.innerHTML = MCP_CATALOG_CATEGORIES.map((c) => `
        <button type="button" class="mcp-chip ${mcpMarketCategory === c.key ? 'active' : ''}" data-cat="${safeId(c.key)}">${escapeHtml(c.label)}</button>
    `).join('');
    container.querySelectorAll('.mcp-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            mcpMarketCategory = btn.dataset.cat;
            renderConnectorGrid();
            renderCategoryChips();
        });
    });
}

async function loadMcpClientMarketplace() {
    renderCategoryChips();
    if (!allServers.length) await loadServers(); // loadServers نفسه بينادي renderConnectorGrid/renderToolExplorer في النهاية
    else { renderConnectorGrid(); renderToolExplorer(); }
}

function connectorStatusChip(server) {
    if (!server) return '<span class="status-chip st-disconnected"><span class="dot"></span>غير متصل</span>';
    return statusBadge(server.status);
}

function renderConnectorGrid() {
    const grid = document.getElementById('connectorGrid');
    if (!grid) return;

    // التجربة المبسّطة تعيش في وحدة معزولة (mcp-integrations.js) تملك رسم هذه
    // الشبكة وحدها. لو لم تُحمَّل الوحدة لأي سبب، يكمل العرض القديم أسفله كما
    // هو بالحرف — لا تعتمد هذه الصفحة على وجودها.
    if (typeof window.mcpIntegrations?.renderIntegrations === 'function') {
        // الزر يعيش في HTML مخفيًا ولا يُكشف إلا هنا: وجود الوحدة هو ما يجعل
        // له سلوكًا، فلا يظهر زر معطّل لو لم تُحمَّل.
        const addBtn = document.getElementById('mcpAddIntegrationBtn');
        if (addBtn && addBtn.hidden) {
            addBtn.hidden = false;
            addBtn.addEventListener('click', () => window.mcpIntegrations.openServicePicker());
        }
        window.mcpIntegrations.renderIntegrations(grid, {
            servers: allServers,
            search: mcpMarketSearchQuery,
            category: mcpMarketCategory,
            onChanged: loadServers,
        });
        return;
    }

    const q = mcpMarketSearchQuery.trim().toLowerCase();
    const catalogFiltered = MCP_CLIENT_CATALOG.filter((c) => {
        if (mcpMarketCategory !== 'all' && c.category !== mcpMarketCategory) return false;
        if (q && !(c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))) return false;
        return true;
    });

    // أي خادم مضاف يدويًا (من تبويب Servers) ولا يطابق أي عنصر كتالوج - نعرضه كبطاقة مخصّصة كمان
    const catalogUrls = new Set(MCP_CLIENT_CATALOG.map((c) => (c.url || '').trim().toLowerCase().replace(/\/+$/, '')));
    const extraServers = allServers.filter((s) => !catalogUrls.has((s.url || '').trim().toLowerCase().replace(/\/+$/, '')));

    if (!catalogFiltered.length && !extraServers.length) {
        grid.innerHTML = `<div class="state-block empty"><p>لا توجد نتائج مطابقة للبحث/التصنيف المحدد.</p></div>`;
        return;
    }

    const catalogCards = catalogFiltered.map((c) => {
        const server = c.isCustomBlank ? null : findConnectedServerForCatalogEntry(c, allServers);
        const isConnected = server && server.status === MCP_STATUSES.CONNECTED;
        const isOauthConnector = c.connector_type === 'oauth_connector';
        const toolCount = !isOauthConnector && server && Array.isArray(server.tools) ? server.tools.length : 0;

        const isOauthType = c.auth_type === 'oauth2';
        const readyForQuickLogin = isOauthType && server && server.auth_type === 'oauth2' && server.oauth_client_id && !isConnected;

        const manageButtons = isOauthConnector
            ? `<button class="btn btn-edit" data-mcp-action="edit" data-mcp-id="${safeId(server?.id)}">إدارة</button>`
            : `
                <button class="btn btn-tools" data-mcp-action="open-tools" data-mcp-id="${safeId(server?.id)}">الأدوات (${toolCount})</button>
                <button class="btn btn-edit" data-mcp-action="edit" data-mcp-id="${safeId(server?.id)}">إدارة</button>
              `;

        const actions = c.isCustomBlank
            ? `<button class="btn btn-primary" data-mcp-action="add">+ إضافة خادم مخصّص</button>`
            : server
                ? `
                    ${readyForQuickLogin ? `<button class="btn btn-primary" data-mcp-action="quick-oauth" data-mcp-id="${safeId(server.id)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><path d="M12 15v2.5"/></svg> تسجيل الدخول</button>` : ''}
                    ${manageButtons}
                    ${isConnected ? `<button class="btn btn-disconnect" data-mcp-action="disconnect" data-mcp-id="${safeId(server.id)}">فصل</button>` : ''}
                  `
                : isOauthType
                    ? `<button class="btn btn-primary" data-mcp-action="connect-catalog" data-mcp-key="${safeId(c.key)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><path d="M12 15v2.5"/></svg> ربط الحساب (تسجيل الدخول)</button>`
                    : `<button class="btn btn-primary" data-mcp-action="connect-catalog" data-mcp-key="${safeId(c.key)}">ربط (Connect)</button>`;

        const metaExtra = !server
            ? ''
            : isOauthConnector
                ? `<span title="OAuth Connector - REST فقط"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><path d="M12 15v2.5"/></svg> OAuth فقط (بدون أدوات MCP)</span>`
                : `<span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M14.7 6.3a4.5 4.5 0 0 0-6 6L3 18l3 3 5.7-5.7a4.5 4.5 0 0 0 6-6L14 13l-3-3Z"/></svg> ${toolCount} أداة</span>`;

        const docsUrl = sanitizeUrl(c.docs_url);

        return `
        <div class="connector-card ${isConnected ? 'is-connected' : ''}">
            <div class="connector-card-top">
                <div class="connector-icon" style="background:${safeColor(c.brandColor)}">${connectorIconSvg(c.icon, c.initial)}</div>
                <div class="connector-name-wrap">
                    <div class="connector-name">${escapeHtml(c.name)} ${!c.isCustomBlank ? `<span class="transport-chip">${isOauthConnector ? 'OAuth Connector' : 'MCP Server'}</span>` : ''}</div>
                    <div class="connector-desc">${escapeHtml(c.description)}</div>
                </div>
            </div>
            <div class="connector-meta-row">
                ${connectorStatusChip(server)}
                ${metaExtra}
            </div>
            ${!isConnected && !readyForQuickLogin && c.setup_note ? `<div class="connector-setup-note">${escapeHtml(c.setup_note)}${docsUrl ? `<br><a href="${escapeHtml(docsUrl)}" target="_blank" rel="noopener" class="connector-docs-link"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5Z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/></svg> خطوات الإعداد بالتفصيل <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5"/></svg></a>` : ''}</div>` : ''}
            <div class="connector-actions">${actions}</div>
        </div>`;
    }).join('');

    const extraCards = (mcpMarketCategory === 'all' || mcpMarketCategory === 'custom') ? extraServers.filter((s) => {
        if (!q) return true;
        return (s.name || '').toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q);
    }).map((s) => {
        const isConnected = s.status === MCP_STATUSES.CONNECTED;
        const isOauthConnector = s.connector_type === 'oauth_connector';
        const toolCount = !isOauthConnector && Array.isArray(s.tools) ? s.tools.length : 0;
        const metaExtra = isOauthConnector ? `<span title="OAuth Connector - REST فقط"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><path d="M12 15v2.5"/></svg> OAuth فقط (بدون أدوات MCP)</span>` : `<span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M14.7 6.3a4.5 4.5 0 0 0-6 6L3 18l3 3 5.7-5.7a4.5 4.5 0 0 0 6-6L14 13l-3-3Z"/></svg> ${toolCount} أداة</span>`;
        return `
        <div class="connector-card ${isConnected ? 'is-connected' : ''}">
            <div class="connector-card-top">
                <div class="connector-icon" style="background:#64748b">${connectorIconSvg('<rect x="2" y="3" width="20" height="8" rx="2"></rect><rect x="2" y="13" width="20" height="8" rx="2"></rect><line x1="6" y1="7" x2="6.01" y2="7"></line><line x1="6" y1="17" x2="6.01" y2="17"></line>', (s.name || '?').trim().charAt(0).toUpperCase())}</div>
                <div class="connector-name-wrap">
                    <div class="connector-name">${escapeHtml(s.name)} <span class="transport-chip">${isOauthConnector ? 'OAuth Connector' : 'MCP Server'}</span></div>
                    <div class="connector-desc">${escapeHtml(s.description || 'خادم مخصّص مُضاف يدويًا')}</div>
                </div>
            </div>
            <div class="connector-meta-row">${connectorStatusChip(s)}${metaExtra}</div>
            <div class="connector-actions">
                ${isOauthConnector ? '' : `<button class="btn btn-tools" data-mcp-action="open-tools" data-mcp-id="${safeId(s.id)}">الأدوات (${toolCount})</button>`}
                <button class="btn btn-edit" data-mcp-action="edit" data-mcp-id="${safeId(s.id)}">إدارة</button>
                ${isConnected ? `<button class="btn btn-disconnect" data-mcp-action="disconnect" data-mcp-id="${safeId(s.id)}">فصل</button>` : ''}
            </div>
        </div>`;
    }).join('') : '';

    grid.innerHTML = catalogCards + extraCards;
}

/** يفتح نفس مودال "إضافة خادم" الموجود بالفعل، ويملأ الحقول بقيم الكتالوج الافتراضية فقط - العملية الفعلية
 *  (createServer/saveCredentials/startOAuth) هي نفسها تمامًا بدون أي تعديل. */
window.mcpConnectCatalog = function (catalogKey) {
    const entry = MCP_CLIENT_CATALOG.find((c) => c.key === catalogKey);
    if (!entry) return;

    openModal(null);
    document.getElementById('modalTitle').textContent = `ربط ${entry.name}`;
    setValue('fName', entry.name);
    const connectorType = entry.connector_type === 'oauth_connector' ? 'oauth_connector' : 'mcp_server';
    const radio = document.querySelector(`input[name="connectorType"][value="${connectorType}"]`);
    if (radio) radio.checked = true;
    onConnectorTypeChange();
    setValue('fTransport', entry.transport || 'streamable_http');
    setValue('fUrl', entry.url || '');
    setValue('fCategory', entry.category || 'general');
    setValue('fDescription', entry.description || '');
    setValue('fAuthType', entry.auth_type || 'none');
    if (entry.auth_type === 'oauth2') {
        setValue('fOauthAuthorizeUrl', entry.oauth_authorize_url || '');
        setValue('fOauthTokenUrl', entry.oauth_token_url || '');
        setValue('fOauthScope', entry.oauth_scope || '');
    }
    // نعيد استدعاء نفس دوال إظهار/إخفاء الحقول الموجودة بالفعل عشان تعكس القيم الجديدة
    if (typeof onTransportChange === 'function') onTransportChange();
    if (typeof onAuthTypeChange === 'function') onAuthTypeChange();

    if (entry.needsManualUrl && !entry.url) {
        toast('هذا الموصل يحتاج رابط خادم خاص بإعدادك - راجع التوثيق قبل الحفظ', 'info');
    }

    setQuickConnectMode(true, entry);
};

/** لموصلات OAuth اللي عندها Client ID محفوظ بالفعل - يحوّل المتصفح مباشرة لصفحة تسجيل الدخول
 *  الحقيقية عند المزوّد، بنفس آلية startOAuth/mcp-oauth-start الموجودة (بدون أي تعديل بها). */
window.mcpQuickOAuthLogin = async function (serverId) {
    try {
        const { authorize_url } = await startOAuth(serverId);
        window.location.href = authorize_url;
    } catch (err) {
        toast(err.message || 'فشل بدء تسجيل الدخول', 'error');
    }
};

/* ====================  Tool Explorer (جديد) - تشغيل أي أداة مباشرة من الواجهة  ==================== */

function renderToolExplorer() {
    const list = document.getElementById('toolExplorerList');
    if (!list) return;

    const q = explorerSearchQuery.trim().toLowerCase();
    const rows = [];
    allServers.forEach((server) => {
        if (server.connector_type === 'oauth_connector') return; // OAuth Connector - بدون أدوات MCP بالتصميم
        if (server.status !== MCP_STATUSES.CONNECTED || !Array.isArray(server.tools)) return;
        server.tools.forEach((t) => {
            if (!t.enabled) return;
            if (q && !(t.name.toLowerCase().includes(q) || (server.name || '').toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q))) return;
            rows.push({ server, tool: t });
        });
    });

    if (!rows.length) {
        list.innerHTML = `<div class="tools-empty">لا توجد أدوات مفعّلة من موصلات متصلة بعد. اربط موصلًا من فوق وفعّل أدواته.</div>`;
        return;
    }

    list.innerHTML = rows.map(({ server, tool }, idx) => {
        // rowId معرّف DOM داخلي فقط: يُنقّى server.id واسم الأداة إلى
        // [A-Za-z0-9_] قبل الاستيفاء في السمات، والقيمة نفسها تعود عبر
        // dataset فيطابق getElementById(`panel_${rowId}`) إلخ.
        const rowId = `explorer_${idx}_${sanitizeId(server.id)}_${sanitizeId(tool.name)}`;
        return `
        <div class="tool-row" style="flex-direction:column;align-items:stretch;gap:0.5rem">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem">
                <div class="tool-info">
                    <div class="tool-name">${escapeHtml(tool.name)} <span class="transport-chip">${escapeHtml(server.name)}</span></div>
                    <div class="tool-desc">${escapeHtml(tool.description || '—')}</div>
                </div>
                <button class="btn btn-test" data-mcp-action="toggle-run-panel" data-mcp-row="${escapeHtml(rowId)}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="m7 4.5 13 7.5-13 7.5Z"/></svg> تشغيل</button>
            </div>
            <div class="tool-run-panel" id="panel_${escapeHtml(rowId)}">
                <label style="font-size:0.78rem;font-weight:700;color:var(--color-text-secondary)">المعاملات (JSON)</label>
                <textarea id="args_${escapeHtml(rowId)}" placeholder="{}">{}</textarea>
                <div style="display:flex;gap:0.5rem;margin-top:0.5rem">
                    <button class="btn btn-primary" data-mcp-action="run-tool" data-mcp-row="${escapeHtml(rowId)}" data-mcp-tool="${escapeHtml(tool.name)}">تشغيل الأداة</button>
                </div>
                <div id="result_${escapeHtml(rowId)}"></div>
            </div>
        </div>`;
    }).join('');
}

function sanitizeId(str) { return String(str).replace(/[^a-zA-Z0-9_]/g, '_'); }

window.mcpToggleRunPanel = function (rowId) {
    const panel = document.getElementById(`panel_${rowId}`);
    if (panel) panel.classList.toggle('open');
};

window.mcpRunTool = async function (rowId, toolName) {
    const textarea = document.getElementById(`args_${rowId}`);
    const resultBox = document.getElementById(`result_${rowId}`);
    let args = {};
    try {
        args = textarea.value.trim() ? JSON.parse(textarea.value) : {};
    } catch {
        resultBox.innerHTML = `<div class="tool-run-result error">المعاملات مش JSON صالح - تأكد من الصيغة.</div>`;
        return;
    }

    resultBox.innerHTML = `<div class="tool-run-result">جاري التنفيذ...</div>`;
    try {
        const res = await invokeMcpTool(toolName, args);
        resultBox.innerHTML = `<div class="tool-run-result success">${escapeHtml(JSON.stringify(res.result ?? res, null, 2))}</div>`;
    } catch (err) {
        resultBox.innerHTML = `<div class="tool-run-result error">${escapeHtml(err.message || 'فشل تنفيذ الأداة')}</div>`;
    }
};

/* ====================  الإحصائيات والنشاط  ==================== */

async function loadStats() {
    try {
        const s = await fetchStats();
        setText('statTotal', s.total);
        setText('statConnected', s.connected);
        setText('statError', s.error);
        setText('statTools', s.tools);
    } catch (e) { console.warn('[MCP] stats failed:', e); }
}

async function loadActivity() {
    const container = document.getElementById('activityList');
    if (!container) return;
    try {
        const log = await fetchMcpActivity(8);
        if (!log.length) { container.innerHTML = '<div class="activity-empty">لا يوجد نشاط مسجّل بعد</div>'; return; }
        container.innerHTML = log.map((a) => {
            const map = {
                created: { label: 'إضافة', cls: 'act-created' }, updated: { label: 'تعديل', cls: 'act-updated' },
                deleted: { label: 'حذف', cls: 'act-deleted' }, connected: { label: 'اتصال ناجح', cls: 'act-connected' },
                disconnected: { label: 'فصل', cls: 'act-disconnected' }, error: { label: 'خطأ', cls: 'act-error' },
                tested: { label: 'اختبار', cls: 'act-tested' },
            };
            const info = map[a.action] || { label: a.action, cls: '' };
            return `<div class="activity-item">
                <span class="activity-tag ${info.cls}">${escapeHtml(info.label)}</span>
                <span class="activity-name">${escapeHtml(a.details?.name || '—')}</span>
                ${a.details?.message ? `<span class="activity-msg">${escapeHtml(a.details.message)}</span>` : ''}
                <span class="activity-time">${new Date(a.created_at).toLocaleString('ar-EG')}</span>
            </div>`;
        }).join('');
    } catch (e) { console.warn('[MCP] activity failed:', e); }
}

/* ====================  الفورم الديناميكي (إضافة/تعديل)  ==================== */

function resetForm() {
    setValue('fName', ''); setValue('fTransport', 'streamable_http'); setValue('fUrl', '');
    setValue('fCommand', ''); setValue('fArgs', ''); setValue('fEnv', ''); setValue('fHeaders', '');
    setValue('fDescription', ''); setValue('fCategory', 'general');
    setValue('fAuthType', 'none');
    setValue('fApiKey', ''); setValue('fApiSecret', '');
    setValue('fBearerToken', '');
    setValue('fCustomConfig', '');
    setValue('fOauthClientId', ''); setValue('fOauthClientSecret', '');
    setValue('fOauthAuthorizeUrl', ''); setValue('fOauthTokenUrl', ''); setValue('fOauthScope', '');
    setValue('fOauthRedirectUri', MCP_OAUTH_REDIRECT_URI);
    document.getElementById('fEnabled').checked = true;
    document.getElementById('oauthStatusBadge').innerHTML = '';
    document.getElementById('oauthConnectBtn').disabled = false;
    const mcpRadio = document.querySelector('input[name="connectorType"][value="mcp_server"]');
    if (mcpRadio) mcpRadio.checked = true;
    onConnectorTypeChange();
    setQuickConnectMode(false);
}

function openModal(id = null) {
    editingId = id;
    const modal = document.getElementById('mcpModal');
    const title = document.getElementById('modalTitle');
    resetForm();
    clearError();

    if (id) {
        title.textContent = 'تعديل خادم MCP';
        const server = allServers.find((s) => s.id === id);
        if (server) fillForm(server);
    } else {
        title.textContent = 'إضافة خادم MCP جديد';
    }

    onTransportChange();
    onAuthTypeChange();
    modal.classList.add('open');
}

function closeModal() {
    document.getElementById('mcpModal').classList.remove('open');
    editingId = null;
    setQuickConnectMode(false);
}

/** وضع "ربط سريع" - بيتفعّل بس لما نيجي من كارت موصّل جاهز (Supabase/GitHub/...) في تبويب "العميل".
 *  بيخفي الحقول التقنية اللي القيمة بتاعتها متحددة مسبقًا من الكتالوج (نوع الموصل، نوع النقل، التصنيف،
 *  Headers/Env، وحتى قائمة "نوع المصادقة" نفسها) عشان الفورم يبان بسيط: بس الاسم + بيانات الاعتماد المطلوبة فعليًا. */
function setQuickConnectMode(active, entry = null) {
    const ids = ['connectorTypeRow', 'fTransportGroup', 'categoryGroup', 'headersGroup', 'envGroup', 'authTypeGroup'];
    ids.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('field-hidden', active);
    });

    const note = document.getElementById('quickConnectNote');
    if (!note) return;
    if (active && entry) {
        const stepsMap = {
            bearer: 'أدخل اسمًا ثم الصق الـ Bearer Token/Access Token بتاعك في الحقل بالأسفل واضغط "حفظ الخادم".',
            api_key: 'أدخل اسمًا ثم الصق API Key الخاص بيك بالأسفل واضغط "حفظ الخادم".',
            oauth2: 'لو عندك تطبيق OAuth مسجّل بالفعل عند المزوّد، الصق Client ID وClient Secret بالأسفل. لو لسه معملتوش، افتح رابط التوثيق تحت وسجّل تطبيق OAuth الأول.',
            none: 'اضغط "حفظ الخادم" مباشرة - مفيش بيانات اعتماد مطلوبة.',
            custom: 'الصق الترويسات (Headers) المطلوبة بصيغة JSON بالأسفل واضغط "حفظ الخادم".',
        };
        const docsUrl = sanitizeUrl(entry.docs_url);
        note.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5Z"/></svg> وضع الربط السريع مفعّل - الإعدادات التقنية غير الضرورية اتخفت تلقائيًا.<br>${stepsMap[entry.auth_type] || ''}${docsUrl ? ` <a href="${escapeHtml(docsUrl)}" target="_blank" rel="noopener">فتح التوثيق <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;flex:none"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5"/></svg></a>` : ''}`;
        note.style.display = 'block';
    } else {
        note.innerHTML = '';
        note.style.display = 'none';
    }
}

function fillForm(s) {
    setValue('fName', s.name); setValue('fTransport', s.transport); setValue('fUrl', s.url || '');
    setValue('fCommand', s.command || ''); setValue('fArgs', Array.isArray(s.args) ? s.args.join(' ') : '');
    setValue('fEnv', s.env ? JSON.stringify(s.env, null, 2) : '');
    setValue('fHeaders', s.headers ? JSON.stringify(s.headers, null, 2) : '');
    setValue('fDescription', s.description || ''); setValue('fCategory', s.category || 'general');
    document.getElementById('fEnabled').checked = s.enabled !== false;

    const connectorType = s.connector_type === 'oauth_connector' ? 'oauth_connector' : 'mcp_server';
    const radio = document.querySelector(`input[name="connectorType"][value="${connectorType}"]`);
    if (radio) radio.checked = true;
    onConnectorTypeChange();

    setValue('fAuthType', s.auth_type || 'none');
    // لا نملأ أي سر أبداً (api_key/secret/bearer/custom/client_secret) - فاضي = "سيبه زي ما هو"
    setValue('fOauthClientId', s.oauth_client_id || '');
    setValue('fOauthAuthorizeUrl', s.oauth_authorize_url || '');
    setValue('fOauthTokenUrl', s.oauth_token_url || '');
    setValue('fOauthScope', s.oauth_scope || '');
    setValue('fOauthRedirectUri', MCP_OAUTH_REDIRECT_URI);

    renderOauthStatusBadge(s);
}

function renderOauthStatusBadge(s) {
    const el = document.getElementById('oauthStatusBadge');
    if (!el) return;
    if (s.auth_type !== 'oauth2') { el.innerHTML = ''; return; }
    const expired = s.oauth_token_expires_at && new Date(s.oauth_token_expires_at) < new Date();
    if (expired) el.innerHTML = '<span class="status-chip st-error"><span class="dot"></span>منتهي - يحتاج إعادة ربط</span>';
    else if (s.status === MCP_STATUSES.CONNECTED) el.innerHTML = '<span class="status-chip st-connected"><span class="dot"></span>متصل</span>';
    else el.innerHTML = '<span class="status-chip st-disconnected"><span class="dot"></span>غير متصل بعد</span>';
}

/** إظهار/إخفاء حقول النقل (نفس السلوك القديم) */
function onTransportChange() {
    const t = document.getElementById('fTransport').value;
    document.getElementById('httpFields').style.display = t === 'stdio' ? 'none' : 'block';
    document.getElementById('stdioFields').style.display = t === 'stdio' ? 'block' : 'none';
}

/** خادم MCP: JSON-RPC كامل (initialize/tools/list/tools/call) - يحتاج نوع نقل.
 *  OAuth Connector: تسجيل دخول + REST فقط - نوع النقل مش له معنى فبيتخفي، وبيتثبّت
 *  transport='streamable_http' تلقائيًا في الحفظ (قيمة غير مستخدمة فعليًا لهذا النوع). */
function onConnectorTypeChange() {
    const type = document.querySelector('input[name="connectorType"]:checked')?.value || 'mcp_server';
    const isOauthConnector = type === 'oauth_connector';
    document.getElementById('fTransportGroup').style.display = isOauthConnector ? 'none' : 'block';
    document.getElementById('httpFields').style.display = isOauthConnector ? 'none' : (document.getElementById('fTransport').value === 'stdio' ? 'none' : 'block');
    document.getElementById('stdioFields').style.display = isOauthConnector ? 'none' : (document.getElementById('fTransport').value === 'stdio' ? 'block' : 'none');

    const hint = document.getElementById('connectorTypeHint');
    hint.textContent = isOauthConnector
        ? 'بعد نجاح تسجيل الدخول (OAuth) هيتم حفظ Access/Refresh Token بس - مفيش استدعاء لـ initialize أو tools/list. الأدوات لهذا النوع هتتاح لاحقًا عبر Adapters مخصّصة.'
        : 'خادم MCP حقيقي بيدعم initialize وtools/list وtools/call - الأدوات هتتحمّل تلقائيًا عند اختبار الاتصال.';
}

/** إظهار/إخفاء قسم المصادقة المناسب فقط - Dynamic Form */
function onAuthTypeChange() {
    const t = document.getElementById('fAuthType').value;
    const sections = { api_key: 'authSectionApiKey', bearer: 'authSectionBearer', custom: 'authSectionCustom', oauth2: 'authSectionOauth' };
    Object.entries(sections).forEach(([type, elId]) => {
        document.getElementById(elId).style.display = t === type ? 'block' : 'none';
    });
}

function collectBaseForm() {
    return {
        name: document.getElementById('fName').value,
        connector_type: document.querySelector('input[name="connectorType"]:checked')?.value || 'mcp_server',
        transport: document.getElementById('fTransport').value,
        url: document.getElementById('fUrl').value,
        command: document.getElementById('fCommand').value,
        args: document.getElementById('fArgs').value,
        env: document.getElementById('fEnv').value,
        headers: document.getElementById('fHeaders').value,
        description: document.getElementById('fDescription').value,
        category: document.getElementById('fCategory').value,
        enabled: document.getElementById('fEnabled').checked,
    };
}

function collectCredentialsPayload() {
    const authType = document.getElementById('fAuthType').value;
    const payload = { auth_type: authType };

    if (authType === 'api_key') {
        payload.api_key = document.getElementById('fApiKey').value;
        payload.api_secret = document.getElementById('fApiSecret').value;
    } else if (authType === 'bearer') {
        payload.bearer_token = document.getElementById('fBearerToken').value;
    } else if (authType === 'custom') {
        payload.custom_config = document.getElementById('fCustomConfig').value;
    } else if (authType === 'oauth2') {
        payload.oauth_client_id = document.getElementById('fOauthClientId').value;
        payload.oauth_client_secret = document.getElementById('fOauthClientSecret').value;
        payload.oauth_authorize_url = document.getElementById('fOauthAuthorizeUrl').value;
        payload.oauth_token_url = document.getElementById('fOauthTokenUrl').value;
        payload.oauth_scope = document.getElementById('fOauthScope').value;
    }
    return payload;
}

async function submitForm() {
    clearError();
    const btn = document.getElementById('saveBtn');
    btn.disabled = true;
    btn.textContent = 'جاري الحفظ...';

    try {
        const basePayload = collectBaseForm();
        let serverId = editingId;

        if (editingId) {
            await updateServer(editingId, basePayload);
        } else {
            const created = await createServer(basePayload);
            serverId = created.id;
        }

        await saveCredentials(serverId, collectCredentialsPayload());

        toast(editingId ? 'تم تحديث الخادم بنجاح' : 'تمت إضافة الخادم بنجاح', 'success');
        closeModal();
        await loadServers();
    } catch (err) {
        showError(err.message || 'حدث خطأ أثناء الحفظ');
    } finally {
        btn.disabled = false;
        btn.textContent = 'حفظ الخادم';
    }
}

/** ربط OAuth - يحفظ إعدادات التطبيق أولاً (لو تغيّرت) ثم يحوّل المتصفح لرابط الموافقة */
async function handleConnectOAuth() {
    if (!editingId) { showError('احفظ الخادم أولاً قبل الربط عبر OAuth'); return; }
    const btn = document.getElementById('oauthConnectBtn');
    btn.disabled = true;
    try {
        await saveCredentials(editingId, collectCredentialsPayload());
        const { authorize_url } = await startOAuth(editingId);
        window.location.href = authorize_url;
    } catch (err) {
        showError(err.message || 'فشل بدء ربط OAuth');
        btn.disabled = false;
    }
}

/* ====================  الإجراءات المعروضة على window  ==================== */

async function handleTest(id) {
    const card = document.querySelector(`.mcp-card[data-id="${CSS.escape(id)}"]`);
    if (card) card.classList.add('testing');
    try {
        toast('جاري اختبار الاتصال...', 'info');
        const result = await testServer(id);
        if (result.ok) {
            const extra = result.serverName ? ` • ${result.serverName}${result.serverVersion ? ' v' + result.serverVersion : ''}` : '';
            toast(`${result.message} • زمن الاستجابة ${result.latency ?? '—'} مللي ثانية${extra}`, 'success');
        } else {
            toast(result.message || 'فشل الاتصال', 'error');
        }
        await loadServers();
    } catch (err) {
        toast(err.message || 'فشل الاختبار', 'error');
    } finally {
        if (card) card.classList.remove('testing');
    }
}

/**
 * اختبار كل الخوادم المفعّلة دفعة واحدة بدل فتح كل بطاقة على حدة.
 * يُنفَّذ بالتتابع عمدًا — التوازي هنا يعني ضغطًا متزامنًا على عدة خوادم خارجية.
 */
async function handleTestAllServers() {
    const targets = allServers.filter((s) => s.enabled !== false);
    if (!targets.length) { toast('لا يوجد خادم مفعّل لاختباره', 'info'); return; }

    const btn = document.getElementById('testAllServersBtn');
    const originalHtml = btn?.innerHTML;
    if (btn) { btn.disabled = true; btn.textContent = `جاري اختبار ${targets.length}...`; }

    let ok = 0;
    for (const server of targets) {
        try {
            const result = await testServer(server.id);
            if (result.ok) ok++;
        } catch { /* نتيجة كل خادم تظهر في بطاقته بعد إعادة التحميل */ }
    }

    if (btn) { btn.disabled = false; btn.innerHTML = originalHtml; }
    toast(`اكتمل الاختبار: ${ok} من ${targets.length} متصل`, ok === targets.length ? 'success' : 'error');
    await loadServers();
}

async function handleDelete(id) {
    const server = allServers.find((s) => s.id === id);
    if (!confirm(`هل أنت متأكد من حذف خادم "${server?.name || ''}"؟ لا يمكن التراجع عن هذا الإجراء.`)) return;
    try {
        await deleteServer(id);
        toast('تم حذف الخادم', 'success');
        await loadServers();
    } catch (err) { toast(err.message || 'فشل الحذف', 'error'); }
}

async function handleDisconnect(id) {
    try {
        await disconnectServer(id);
        toast('تم فصل الخادم', 'success');
        await loadServers();
    } catch (err) { toast(err.message || 'فشل الفصل', 'error'); }
}

/* ====================  مودال إدارة الأدوات  ==================== */

function openToolsModal(serverId) {
    toolsModalServerId = serverId;
    toolsSearchQuery = '';
    document.getElementById('toolsSearchInput').value = '';
    renderToolsModal();
    document.getElementById('toolsModal').classList.add('open');
}

function closeToolsModal() {
    document.getElementById('toolsModal').classList.remove('open');
    toolsModalServerId = null;
}

function renderToolsModal() {
    const server = allServers.find((s) => s.id === toolsModalServerId);
    if (!server) return;

    document.getElementById('toolsModalTitle').textContent = `إدارة أدوات: ${server.name}`;

    const tools = (Array.isArray(server.tools) ? server.tools : []).filter((t) => {
        if (!toolsSearchQuery) return true;
        const q = toolsSearchQuery.toLowerCase();
        return t.name.toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q);
    });

    const list = document.getElementById('toolsList');
    if (!Array.isArray(server.tools) || server.tools.length === 0) {
        list.innerHTML = `<div class="tools-empty">مفيش أدوات مكتشفة بعد. اعمل "اختبار اتصال" أو "مزامنة الأدوات" أولاً.</div>`;
        return;
    }
    if (!tools.length) {
        list.innerHTML = `<div class="tools-empty">مفيش نتائج بحث مطابقة.</div>`;
        return;
    }

    list.innerHTML = tools.map((t) => `
        <div class="tool-row">
            <div class="tool-info">
                <div class="tool-name">${escapeHtml(t.name)}</div>
                <div class="tool-desc">${escapeHtml(t.description || '—')}</div>
            </div>
            <label class="toggle-switch">
                <input type="checkbox" ${t.enabled ? 'checked' : ''} data-mcp-change="toggle-tool" data-mcp-tool="${escapeHtml(t.name)}">
                <span class="toggle-slider"></span>
            </label>
        </div>
    `).join('');
}

async function handleToggleTool(toolName, enabled) {
    const server = allServers.find((s) => s.id === toolsModalServerId);
    if (!server) return;
    try {
        const updatedTools = await setToolEnabled(server.connection_id, toolName, enabled);
        server.tools = updatedTools;
        renderToolsModal();
        renderServers(allServers);
    } catch (err) {
        toast(err.message || 'فشل تحديث حالة الأداة', 'error');
        renderToolsModal();
    }
}

async function handleSyncTools() {
    if (!toolsModalServerId) return;
    const btn = document.getElementById('syncToolsBtn');
    btn.disabled = true;
    btn.textContent = 'جاري المزامنة...';
    try {
        const result = await syncTools(toolsModalServerId);
        await loadServers();
        if (result.ok) toast(`تمت المزامنة (${result.tools} أداة)`, 'success');
        else toast(result.message || 'فشلت المزامنة', 'error');
        renderToolsModal();
    } catch (err) {
        toast(err.message || 'فشلت المزامنة', 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = 'مزامنة الأدوات';
    }
}

/* ====================  رجوع OAuth (query params بعد الـ redirect)  ==================== */

function handleOauthReturn() {
    const params = new URLSearchParams(window.location.search);
    const oauthResult = params.get('oauth');
    if (!oauthResult) return;

    if (oauthResult === 'success') {
        // الـcallback يضع الحالة «متصل» ويعيد التوجيه، لكنه لا يجلب الأدوات —
        // فكان عدّاد الأدوات يبقى صفرًا حتى يضغط المستخدم «اختبار» يدويًا.
        // نكمل الخطوة هنا فور العودة، بلا أي تعديل في الـEdge Function.
        const returnedServerId = params.get('server_id');
        if (returnedServerId && typeof window.mcpIntegrations?.finishOAuthReturn === 'function') {
            window.mcpIntegrations
                .finishOAuthReturn(returnedServerId)
                .then(() => loadServers())
                .catch((err) => console.error('[MCP] tool discovery after OAuth failed:', err));
        } else {
            toast('تم الربط عبر OAuth بنجاح', 'success');
        }
    } else {
        toast(params.get('message') || 'فشل الربط عبر OAuth', 'error');
    }

    // تنظيف الرابط عشان ميتكررش عند أي refresh
    const cleanUrl = window.location.pathname;
    window.history.replaceState({}, document.title, cleanUrl);
}

/* ====================  مساعدات عامة  ==================== */

function loadingHtml() { return `<div class="state-block"><div class="spinner"></div><p>جاري تحميل خوادم MCP...</p></div>`; }
function emptyHtml() {
    return `<div class="state-block empty">
        <svg viewBox="0 0 24 24" width="56" height="56" stroke="var(--color-text-secondary)" stroke-width="1" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"></path></svg>
        <h3>لا توجد خوادم MCP مضافة</h3>
        <p>ابدأ بربط أول خادم Model Context Protocol للاستفادة من أدواته داخل المنصة.</p>
        <button class="btn btn-primary" data-mcp-action="add">+ إضافة أول خادم</button>
    </div>`;
}
function errorHtml(message) {
    return `<div class="state-block error">
        <svg viewBox="0 0 24 24" width="48" height="48" stroke="var(--color-danger)" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
        <h3>تعذّر تحميل البيانات</h3><p>${escapeHtml(message)}</p>
        <button class="btn btn-primary" data-mcp-action="reload">إعادة المحاولة</button>
    </div>`;
}
function toast(message, type = 'info') {
    // التنبيه هو آخر ما يبلّغ المستخدم بفشل عملية — فلا يجوز أن يفشل هو نفسه
    // لغياب حاويته. نُنشئها عند الحاجة بدل أن نرمي استثناءً داخل معالج خطأ.
    let container = document.getElementById('toastContainer');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toastContainer';
        container.className = 'toast-container';
        document.body.appendChild(container);
    }

    const el = document.createElement('div');
    el.className = `toast toast-${['success', 'error', 'info'].includes(type) ? type : 'info'}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.innerHTML = `<span>${escapeHtml(message)}</span>`;
    container.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));

    // رسائل الخطأ تحتاج وقتًا أطول للقراءة من رسائل النجاح
    const life = type === 'error' ? 7000 : 4000;
    setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, life);
}
function showError(msg) {
    const box = document.getElementById('formError');
    if (!box) { toast(msg, 'error'); return; }
    box.textContent = msg;
    box.style.display = 'block';
    box.setAttribute('role', 'alert');
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function clearError() {
    const box = document.getElementById('formError');
    if (!box) return;
    box.textContent = '';
    box.style.display = 'none';
}
function escapeHtml(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

// معرّفات حقيقية (خادم/مفتاح/تكامل/مفتاح كتالوج) داخل خصائص HTML:
// قائمة سماح صارمة، فأي قيمة خارج شكل المعرّف تصبح فارغة. القيم
// المعتمة التي يجب أن تعود حرفيًا (اسم أداة/model_id/scope) تبقى
// escapeHtml في خاصية مقتبسة.
function safeId(value) {
    const v = String(value ?? '');
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v) ? v : '';
}

// لون داخل style: escapeHtml يمنع كسر الخاصية لكنه لا يمنع حقن CSS
// (قيمة مثل red;position:fixed;inset:0). ألوان الكتالوج hex؛ نسمح
// أيضًا بـ rgb/hsl عددي بسيط، وأي شيء آخر يعود للرمادي الافتراضي.
function safeColor(value) {
    const v = String(value ?? '').trim();
    if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return v;
    if (/^(?:rgb|hsl)a?\(\s*\d{1,3}(?:\.\d+)?(?:deg|%)?\s*(?:,\s*\d{1,3}(?:\.\d+)?%?\s*){2}(?:,\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i.test(v)) return v;
    if (/^(?:rgb|hsl)a?\(\s*\d{1,3}(?:\.\d+)?(?:deg|%)?(?:\s+\d{1,3}(?:\.\d+)?%?){2}\s*(?:\/\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i.test(v)) return v;
    return '#64748b';
}

// تنقية روابط التوثيق (docs_url) قبل href: https لأي مضيف (http و//
// يُرقّيان) أو مسار داخلي فقط، وأي مخطط آخر يُرفض فيختفي الرابط.
// نسخة الفحص بلا محارف تحكم/مسافات تكشف التمويه مثل "java\tscript:"
// لأن المتصفح يتجاهل تلك المحارف داخل المخطط. عند القالب يُهرَّب الناتج
// بـ escapeHtml أيضًا (سياق سمة).
function sanitizeUrl(url) {
    // R-7أ: روابط توثيق MCP خارجية بطبيعتها (بذور الكتالوج: supabase.com
    // وgithub.com وdevelopers.notion.com وslack.com وdevelopers.google.com)
    // فيبقى أي مضيف، لكن https فقط: http و//host يُرقّيان إلى https
    // (// خارجي صريح لا داخلي)، وuserinfo والشرطة العكسية والمسافة
    // والاقتباس مرفوضة، والنسبي العاري و../ مرفوضان، والداخلي / أو ./ فقط.
    // العقد: ناتج مطبّع percent-encoded بلا اقتباس/مسافة/زاوية، ويُهرَّب
    // أيضًا عند المصرف بـescapeHtml (سياق سمة) فلا كسر سمة من الناتج وحده.
    if (!url || typeof url !== 'string') return '';
    const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!cleaned || /[\s\\"'<>`]/.test(cleaned)) return '';
    if ((cleaned.startsWith('/') && !cleaned.startsWith('//')) || cleaned.startsWith('./')) {
        return cleaned;
    }
    let parsed;
    try {
        parsed = new URL(cleaned.startsWith('//') ? `https:${cleaned}` : cleaned);
    } catch { return ''; }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
        || parsed.username || parsed.password) return '';
    parsed.protocol = 'https:';
    return parsed.href;
}

// أزرار القوالب الديناميكية: data-mcp-action + تفويض أحداث بدل onclick
// بقيم مضمّنة في JS string — كيانات HTML تُفكّ قبل تنفيذ JS، فالهروب
// وحده لا يحمي سلسلة onclick (اسم أداة مثل ');alert(1);// يخرج منها).
// القيم في data attributes مهربّة بـ escapeHtml (اقتباسات مضمّنة)،
// والمتصفح يعيدها عبر dataset كما هي حرفياً.
const MCP_CLICK_ACTIONS = {
    'add': () => window.mcpAdd?.(),
    'reload': () => window.mcpReload?.(),
    'add-token': () => window.mcpAddToken?.(),
    'add-integration': () => window.mcpAddIntegration?.(),
    'test': (el) => window.mcpTest?.(el.dataset.mcpId),
    'open-tools': (el) => window.mcpOpenTools?.(el.dataset.mcpId),
    'edit': (el) => window.mcpEdit?.(el.dataset.mcpId),
    'disconnect': (el) => window.mcpDisconnect?.(el.dataset.mcpId),
    'delete': (el) => window.mcpDelete?.(el.dataset.mcpId),
    'quick-oauth': (el) => window.mcpQuickOAuthLogin?.(el.dataset.mcpId),
    'connect-catalog': (el) => window.mcpConnectCatalog?.(el.dataset.mcpKey),
    'toggle-run-panel': (el) => window.mcpToggleRunPanel?.(el.dataset.mcpRow),
    'run-tool': (el) => window.mcpRunTool?.(el.dataset.mcpRow, el.dataset.mcpTool),
    'copy': (el) => window.mcpCopyText?.(el.dataset.mcpCopy ?? ''),
    'regen-token': (el) => window.mcpRegenToken?.(el.dataset.mcpId),
    'toggle-token': (el) => window.mcpToggleToken?.(el.dataset.mcpId, el.dataset.mcpActive === 'true'),
    'delete-token': (el) => window.mcpDeleteToken?.(el.dataset.mcpId),
    'test-integration': (el) => window.mcpTestIntegration?.(el.dataset.mcpId),
    'edit-integration': (el) => window.mcpEditIntegration?.(el.dataset.mcpId),
    'toggle-integration': (el) => window.mcpToggleIntegration?.(el.dataset.mcpId, el.dataset.mcpActive === 'true'),
    'delete-integration': (el) => window.mcpDeleteIntegration?.(el.dataset.mcpId),
};
document.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-mcp-action]');
    if (el) MCP_CLICK_ACTIONS[el.dataset.mcpAction]?.(el);
});
const MCP_CHANGE_ACTIONS = {
    'toggle-tool': (el) => window.mcpToggleTool?.(el.dataset.mcpTool, el.checked),
    'server-toggle-tool': (el) => window.mcpServerToggleTool?.(el.dataset.mcpTool, el.checked),
    'toggle-token-select': (el) => window.mcpToggleTokenSelect?.(el.dataset.mcpId, el.checked),
};
document.addEventListener('change', (e) => {
    const el = e.target.closest?.('[data-mcp-change]');
    if (el) MCP_CHANGE_ACTIONS[el.dataset.mcpChange]?.(el);
});
function setText(id, val) { const el = document.getElementById(id); if (el) el.textContent = val; }
function setValue(id, val) { const el = document.getElementById(id); if (el) el.value = val ?? ''; }
function debounce(fn, wait = 350) { let t; return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), wait); }; }

function copyRedirectUri() {
    navigator.clipboard.writeText(MCP_OAUTH_REDIRECT_URI).then(() => toast('تم نسخ الرابط', 'success'));
}

/* ============================================================
 *  تبويب رئيسي: خوادم MCP / مفاتيح API / External Integrations
 *  (منقول بالكامل من صفحة الإعدادات - مصدر واحد فقط لإدارة الـ API)
 * ============================================================ */

/* ── واجهة الـ Hub ثلاثي الأبعاد ────────────────────────────────────────────
 * الحالة الافتراضية هي "الـ Hub": ثلاثة كروت تنقلب عند التمرير لتعرض ما بداخل
 * كل قسم. النقر يدخل القسم، فيتحوّل الـ Hub إلى شريط تنقّل مضغوط.
 * السبب في عدم وضع محتوى القسم نفسه داخل الوجه الخلفي: الوجه المقلوب لا يصلح
 * لجداول وفورمات (لا يعمل باللمس، ويفقد التمرير، ويعود للقلب عند الخروج بالفأرة)،
 * فالوجه الخلفي يعرض محتويات القسم وأرقامه الحيّة، والدخول يفتحه بالكامل.
 * ────────────────────────────────────────────────────────────────────────── */

let activeDevTab = null; // null = نحن في الـ Hub

const DEV_SECTION_IDS = {
    mcpclient: 'devSectionMcpClient',
    api: 'devSectionApi',
    ai: 'devSectionAi',
};

function currentDevTab() { return activeDevTab || 'mcpclient'; }

/** العودة لمشهد الكروت. */
function showHub() {
    activeDevTab = null;
    Object.values(DEV_SECTION_IDS).forEach((id) => document.getElementById(id)?.classList.remove('active'));
    document.getElementById('devHub')?.removeAttribute('hidden');
    document.getElementById('devHubBar')?.setAttribute('hidden', '');
    try { localStorage.removeItem(DEV_TAB_STORAGE_KEY); } catch { /* تجاهل */ }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function switchDevTab(tab) {
    if (!DEV_SECTION_IDS[tab]) return;
    activeDevTab = tab;

    document.getElementById('devHub')?.setAttribute('hidden', '');
    document.getElementById('devHubBar')?.removeAttribute('hidden');
    document.querySelectorAll('.hub-chip').forEach((b) => b.classList.toggle('active', b.dataset.devtab === tab));

    Object.entries(DEV_SECTION_IDS).forEach(([key, id]) => {
        document.getElementById(id)?.classList.toggle('active', key === tab);
    });

    // العودة لآخر تبويب فرعي كان مفتوحًا في هذا القسم. القوائم تُشتقّ من
    // التبويبات الموجودة فعلًا في الصفحة، فإضافة تبويب رابع لاحقًا لا تحتاج
    // تعديل هنا — وهذا ما فات تبويب «التطبيقات المتصلة» حين أُضيف.
    const savedSub = readSubTabs()[tab];
    if (tab === 'mcpclient' && isKnownSubTab('.client-subtab', 'clientsubtab', savedSub)) switchClientSubTab(savedSub);
    if (tab === 'api' && isKnownSubTab('#devSectionApi .api-subtab', 'apisubtab', savedSub)) switchApiSubTab(savedSub);

    if (tab === 'mcpclient' && !mcpClientMarketLoadedOnce) { mcpClientMarketLoadedOnce = true; loadMcpClientMarketplace(); }
    if (tab === 'api') {
        if (!apiTokensLoadedOnce) { apiTokensLoadedOnce = true; loadApiTokensSection(); }
        if (!integrationsLoadedOnce) { integrationsLoadedOnce = true; loadIntegrationsSection(); }
    }
    // قسم AI يُحمَّل عند أول فتح فقط — لا نُثقل تحميل الصفحة الأولى بطلباته
    if (tab === 'ai') aiAdmin.mount().catch((err) => console.error('[AI] mount failed:', err));

    try { localStorage.setItem(DEV_TAB_STORAGE_KEY, tab); } catch { /* الوضع الخاص يمنع التخزين — تجاهل */ }
}

/**
 * الأرقام الحيّة على وجهي كل كارت وعلى شريط التنقّل.
 *
 * أرقام قسم AI تُقرأ من لقطة الوحدة مباشرة. كانت تُقرأ من نص عنصر في الصفحة
 * (devTabAiCount)، وهو مصدر هشّ: يعتمد على ترتيب الرسم، ويحوّل الواجهة إلى
 * مصدر بيانات لنفسها. وعدّادا وجه كارت AI الخلفي (hubAiProviders/hubAiModels)
 * لم يكونا يُملآن إطلاقًا، فكان الكارت يعرض صفرًا دائمًا مهما أُضيف من مزوّدين.
 */
function updateDevTabCounts() {
    const toolCount = allServers.reduce((sum, s) => sum + (Array.isArray(s.tools) ? s.tools.length : 0), 0);
    const apiTotal = allApiTokens.length + allIntegrations.length;

    const ai = aiAdmin.snapshot();
    const aiProviders = ai.integrations?.length || 0;
    const aiModels = ai.models?.length || 0;

    setText('devTabMcpCount', String(allServers.length));
    setText('devTabApiCount', String(apiTotal));
    setText('devTabAiCount', String(aiProviders));
    setText('devChipMcpCount', String(allServers.length));
    setText('devChipApiCount', String(apiTotal));
    setText('devChipAiCount', String(aiProviders));

    setText('hubMcpServers', String(allServers.length));
    setText('hubMcpTools', String(toolCount));
    setText('hubApiTokens', String(allApiTokens.length));
    setText('hubIntegrations', String(allIntegrations.length));
    setText('hubAiProviders', String(aiProviders));
    setText('hubAiModels', String(aiModels));
}

// وحدة AI تُحمَّل عند فتح تبويبها، فتُبلّغ الصفحة كي تُحدَّث أرقام الكروت
// والشريط. بدون هذا يبقى كارت AI صفرًا حتى إعادة تحميل الصفحة.
window.mcpOnAiDataChanged = updateDevTabCounts;

/**
 * ميلان المشهد مع حركة الفأرة. مقيّد بـ requestAnimationFrame بحيث لا يزيد
 * التحديث عن إطار واحد لكل رسم مهما تسارعت أحداث mousemove.
 */
function initHubParallax() {
    const hub = document.getElementById('devHub');
    const grid = document.getElementById('devHubGrid');
    if (!hub || !grid) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (window.matchMedia('(hover: none)').matches) return;

    let queued = false;
    let rx = 0;
    let ry = 0;

    hub.addEventListener('mousemove', (e) => {
        const rect = hub.getBoundingClientRect();
        ry = ((e.clientX - rect.left) / rect.width - 0.5) * 9;
        rx = (0.5 - (e.clientY - rect.top) / rect.height) * 6;
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
            grid.style.setProperty('--hub-rx', `${rx.toFixed(2)}deg`);
            grid.style.setProperty('--hub-ry', `${ry.toFixed(2)}deg`);
            queued = false;
        });
    });

    hub.addEventListener('mouseleave', () => {
        grid.style.setProperty('--hub-rx', '0deg');
        grid.style.setProperty('--hub-ry', '0deg');
    });
}

function initHub() {
    document.querySelectorAll('.hub-card').forEach((card) => {
        const tab = card.dataset.devtab;

        card.addEventListener('click', () => switchDevTab(tab));
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchDevTab(tab); }
        });

        // على الأجهزة اللمسية لا يوجد hover: أول لمسة تقلب الكارت، والثانية تدخل
        if (window.matchMedia('(hover: none)').matches) {
            card.addEventListener('touchstart', () => card.classList.add('is-flipped'), { passive: true });
        }
    });

    document.querySelectorAll('.hub-chip').forEach((chip) => {
        chip.addEventListener('click', () => switchDevTab(chip.dataset.devtab));
    });

    document.getElementById('devHubBack')?.addEventListener('click', showHub);
    initHubParallax();
}

/**
 * هل هذه القيمة تبويبًا فرعيًا موجودًا فعلًا في الصفحة؟
 * تُقرأ من أزرار الـ DOM نفسها لا من قائمة مكتوبة يدويًا، حتى لا يسقط أي
 * تبويب جديد من مسار الاستعادة كما سقط «التطبيقات المتصلة».
 */
function isKnownSubTab(selector, datasetKey, value) {
    if (!value) return false;
    return [...document.querySelectorAll(selector)].some((b) => b.dataset[datasetKey] === value);
}

/** تبويب فرعي داخل قسم API: داخلي (مفاتيح API) / خارجي (التكاملات الخارجية) */
function switchApiSubTab(subtab) {
    document.querySelectorAll('#devSectionApi .api-subtab').forEach((b) => b.classList.toggle('active', b.dataset.apisubtab === subtab));
    document.getElementById('apiSubsectionInternal')?.classList.toggle('active', subtab === 'internal');
    document.getElementById('apiSubsectionExternal')?.classList.toggle('active', subtab === 'external');
    rememberSubTab('api', subtab);
}

/** تبويب فرعي داخل قسم "MCP" المدمج: العميل (Marketplace/ربط سريع) / الخادم (خوادم مخصّصة + مدعوم كخادم MCP) */
function switchClientSubTab(subtab) {
    document.querySelectorAll('.client-subtab').forEach((b) => b.classList.toggle('active', b.dataset.clientsubtab === subtab));
    document.getElementById('clientSubsectionClient')?.classList.toggle('active', subtab === 'client');
    document.getElementById('clientSubsectionServer')?.classList.toggle('active', subtab === 'server');
    document.getElementById('clientSubsectionApps')?.classList.toggle('active', subtab === 'apps');
    rememberSubTab('mcpclient', subtab);

    if (subtab === 'server' && !mcpServerLoadedOnce) { mcpServerLoadedOnce = true; loadMcpServerSection(); }

    // التطبيقات المتصلة تُقرأ من الخادم عند أول فتح فقط، ثم تُحدَّث بعد كل
    // إجراء من داخل الوحدة نفسها. لو لم تُحمَّل الوحدة يبقى التبويب فارغًا
    // بلا خطأ، كما يفعل مسار التكاملات الاحتياطي.
    if (subtab === 'apps' && typeof window.mcpConnectedApps?.renderConnectedApps === 'function') {
        window.mcpConnectedApps.renderConnectedApps(document.getElementById('connectedAppsList'));
    }
}

let mcpClientMarketLoadedOnce = false;

let apiTokensLoadedOnce = false;
let integrationsLoadedOnce = false;
let allApiTokens = [];
let allIntegrations = [];
let pendingCreateApiTokenResult = null;

/* مفاتيح API: فلتر متصل/غير متصل + وضع التحديد المتعدد للحذف الجماعي */
let apiTokenFilter = 'all'; // 'all' | 'connected' | 'disconnected'
let tokenSelectModeActive = false;
let selectedTokenIds = new Set();

/* ====================  Mad3oom كـ MCP Server (Phase 3)  ==================== */

let mcpServerLoadedOnce = false;

/** خريطة تسميات فقط للعرض - أي مفتاح جديد في capabilities من الباك إند
 *  بيتعرض تلقائياً حتى لو مش موجود هنا (بيرجع اسم المفتاح نفسه كـ fallback) */
function capabilityLabel(key) {
    return { tools: 'Tools', resources: 'Resources', prompts: 'Prompts', streaming: 'Streaming', oauth: 'OAuth' }[key] || escapeHtml(key);
}

/** true → شارة "مدعومة" فعلية (أخضر). false → "Coming Soon" مميزة بصريًا بوضوح - مش بتتعرض كأنها شغالة */
function renderCapabilityBadge(key, supported) {
    return supported
        ? `<span class="status-chip st-connected"><span class="dot"></span>${capabilityLabel(key)}</span>`
        : `<span class="status-chip st-pending"><span class="dot"></span>${capabilityLabel(key)} — Coming Soon</span>`;
}

function authMethodLabel(m) {
    return { api_key_secret: 'API Key + Secret', bearer: 'Bearer Token' }[m] || m;
}

async function loadMcpServerSection() {
    const card = document.getElementById('mcpServerStatusCard');
    card.innerHTML = loadingHtml();
    try {
        const info = await fetchMcpServerInfo('status');
        renderMcpServerStatus(info);
        renderMcpServerTools(info.tools || []);
    } catch (err) {
        card.innerHTML = errorHtml(err.message);
    }
    await loadOAuthConfigSection();
}

/* ====================  إعدادات OAuth (Phase 4) - عرض تلقائي بالكامل  ==================== */

async function loadOAuthConfigSection() {
    const card = document.getElementById('oauthConfigCard');
    if (!card) return;
    card.innerHTML = loadingHtml();
    try {
        const cfg = await fetchOAuthConfig();
        renderOAuthConfig(cfg);
    } catch (err) {
        card.innerHTML = errorHtml(err.message || 'تعذّر تحميل إعدادات OAuth');
    }
}

function oauthStatusBadge(cfg) {
    return cfg.status === 'connected'
        ? '<span class="status-chip st-connected"><span class="dot"></span>مفعّل ويعمل (Active)</span>'
        : '<span class="status-chip st-error"><span class="dot"></span>غير متاح حاليًا</span>';
}

/** صف حقل بقيمة للقراءة فقط + زر نسخ - نفس نمط secret-reveal-box الموجود بالفعل، بدون تكرار CSS جديد */
function oauthCopyRow(label, value) {
    return `
        <div class="form-group full" style="margin-bottom:0.85rem">
            <label>${escapeHtml(label)}</label>
            <div class="oauth-field-row">
                <input type="text" class="reveal-field" readonly dir="ltr" value="${escapeHtml(value || '—')}">
                <button type="button" class="btn btn-secondary btn-copy" data-mcp-action="copy" data-mcp-copy="${escapeHtml(value || '')}">نسخ</button>
            </div>
        </div>`;
}

function renderOAuthConfig(cfg) {
    const card = document.getElementById('oauthConfigCard');
    const statusHtml = oauthStatusBadge(cfg);

    if (cfg.status !== 'connected') {
        card.innerHTML = `
            <div class="card-row">
                <div class="card-head">
                    <div class="card-icon">
                        <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                    </div>
                    <div class="card-title-wrap">
                        <div class="card-title">إعدادات OAuth 2.1 ${statusHtml}</div>
                        <div class="card-subtitle">لربط ChatGPT وأي عميل MCP آخر تلقائيًا</div>
                    </div>
                </div>
            </div>
            <div class="card-error">${ICN.alert} ${escapeHtml(cfg.error || 'تعذّر الاتصال بخدمات OAuth')}</div>
            ${oauthCopyRow('عنوان ربط MCP (استخدمه عند إضافة مدعوم كـ Connector في Claude أو أي عميل MCP)', MCP_CONNECTOR_URL)}
            ${oauthCopyRow('رابط اكتشاف OAuth (Discovery URL)', cfg.discovery_url)}
            ${oauthCopyRow('رابط بيانات المورد المحمي (Protected Resource Metadata URL)', cfg.protected_resource_metadata_url)}
        `;
        return;
    }

    card.innerHTML = `
        <div class="card-row">
            <div class="card-head">
                <div class="card-icon">
                    <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                </div>
                <div class="card-title-wrap">
                    <div class="card-title">إعدادات OAuth 2.1 (ChatGPT / عملاء MCP) ${statusHtml}</div>
                    <div class="card-subtitle">تُجلب تلقائيًا من الخادم في كل مرة - انسخ أي رابط تحتاجه مباشرة، بدون كتابة يدوية.</div>
                </div>
            </div>
        </div>
        <div style="margin-top:1rem">
            ${oauthCopyRow('عنوان ربط MCP (استخدمه عند إضافة مدعوم كـ Connector في Claude أو أي عميل MCP)', MCP_CONNECTOR_URL)}
            ${oauthCopyRow('Issuer', cfg.issuer)}
            ${oauthCopyRow('رابط التفويض (Authorization URL)', cfg.authorization_endpoint)}
            ${oauthCopyRow('رابط الحصول على التوكن (Token URL)', cfg.token_endpoint)}
            ${oauthCopyRow('رابط تسجيل العملاء تلقائيًا (Registration URL - DCR)', cfg.registration_endpoint)}
            ${oauthCopyRow('رابط اكتشاف OAuth (Discovery URL)', cfg.discovery_url)}
            ${oauthCopyRow('رابط بيانات المورد المحمي (Protected Resource Metadata URL)', cfg.protected_resource_metadata_url)}
        </div>
        <div class="card-meta" style="margin-top:0.25rem">
            <span title="طريقة PKCE المدعومة">${ICN.lock} PKCE المدعوم: ${escapeHtml((cfg.code_challenge_methods_supported || []).join(', ') || '—')}</span>
            <span title="طرق مصادقة عميل التوكن المدعومة">${ICN.key} مصادقة العميل: ${escapeHtml((cfg.token_endpoint_auth_methods_supported || []).join(', ') || '—')}</span>
        </div>
    `;
}

function renderMcpServerStatus(info) {
    const card = document.getElementById('mcpServerStatusCard');

    // Capabilities: بيانات-محورة بالكامل - أي مفتاح جديد يُضاف من الباك إند
    // مستقبلاً (resources/prompts/streaming حقيقية) بيتعرض تلقائياً هنا
    // بدون أي تعديل في هذا الملف.
    // 'oauth' مستبعد هنا عمدًا: العلم الثابت القادم من mcp-server-info قديم ولا يعكس التنفيذ
    // الفعلي - الحالة الحقيقية بتتعرض دلوقتي في قسم "إعدادات OAuth" المستقل تحت (loadOAuthConfigSection).
    const capBadges = Object.entries(info.capabilities || {})
        .filter(([k]) => k !== 'oauth')
        .map(([k, v]) => renderCapabilityBadge(k, v)).join(' ');

    const authBadges = (info.authentication_methods || [])
        .map((m) => `<span class="transport-chip">${escapeHtml(authMethodLabel(m))}</span>`).join(' ');

    // Resources معلوماتية فقط - مميّزة بشارة "Info Only" واضحة، ومش جوه capabilities
    const resourcesHtml = (info.resources_info || []).map((r) => `
        <div class="tool-row">
            <div class="tool-info">
                <div class="tool-name">${escapeHtml(r.name)} <span class="disabled-chip" style="background:#e0e7ff;color:#3730a3;">Info Only</span></div>
                <div class="tool-desc">${escapeHtml(r.description)}</div>
            </div>
        </div>`).join('');

    card.innerHTML = `
        <div class="card-row">
            <div class="card-head">
                <div class="card-icon">
                    <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2"></rect><rect x="2" y="14" width="20" height="8" rx="2"></rect></svg>
                </div>
                <div class="card-title-wrap">
                    <div class="card-title">
                        ${escapeHtml(info.server_info?.name || 'Mad3oom MCP Server')}
                        <span class="status-chip st-connected"><span class="dot"></span>Online</span>
                    </div>
                    <div class="card-subtitle">Version ${escapeHtml(info.server_info?.version || '—')}</div>
                </div>
            </div>
        </div>
        <div class="card-meta">
            <span title="Endpoint">${ICN.link} <code dir="ltr">${escapeHtml(info.endpoint)}</code>
                <button class="btn btn-secondary btn-copy" style="padding:2px 8px;font-size:0.72rem" data-mcp-action="copy" data-mcp-copy="${escapeHtml(info.endpoint)}">نسخ</button></span>
            <span title="Protocol Version">${ICN.signal} ${escapeHtml(info.protocol_version)}</span>
            <span title="Transport">${ICN.zap} ${escapeHtml(info.transport)}</span>
        </div>
        <div class="card-meta" style="margin-top:-0.5rem">${authBadges}</div>
        <div class="card-actions" style="border-top:none;flex-wrap:wrap;">${capBadges}</div>
        ${resourcesHtml ? `<div class="tools-list" style="margin-top:1rem">${resourcesHtml}</div>` : ''}
    `;
}

function renderMcpServerTools(tools) {
    const list = document.getElementById('mcpServerToolsList');
    if (!tools.length) { list.innerHTML = `<div class="tools-empty">لا توجد أدوات معرّفة.</div>`; return; }
    list.innerHTML = tools.map((t) => `
        <div class="tool-row">
            <div class="tool-info">
                <div class="tool-name">${escapeHtml(t.name)} <span class="transport-chip">${escapeHtml(t.scope)}</span></div>
                <div class="tool-desc">${escapeHtml(t.description || '—')}</div>
            </div>
            <label class="toggle-switch">
                <input type="checkbox" ${t.enabled ? 'checked' : ''} data-mcp-change="server-toggle-tool" data-mcp-tool="${escapeHtml(t.name)}">
                <span class="toggle-slider"></span>
            </label>
        </div>`).join('');
}

async function handleMcpServerToggleTool(toolName, enabled) {
    try {
        const result = await setMcpServerToolEnabled(toolName, enabled);
        renderMcpServerTools(result.tools || []);
        toast(enabled ? `تم تفعيل "${toolName}" لكل عملاء MCP` : `تم تعطيل "${toolName}" لكل عملاء MCP`, 'success');
    } catch (err) {
        toast(err.message || 'فشل تحديث حالة الأداة', 'error');
        loadMcpServerSection();
    }
}

async function handleTestMcpServer() {
    const btn = document.getElementById('testMcpServerBtn');
    btn.disabled = true; btn.textContent = 'جاري الاختبار...';
    try {
        await fetchMcpServerInfo('test');
        toast('الخادم شغال بشكل صحيح', 'success');
        await loadMcpServerSection();
    } catch (err) {
        toast(err.message || 'فشل الاختبار', 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'اختبار الاتصال';
    }
}

/* ====================  مفاتيح API  ==================== */

function credentialTypeLabel(t) {
    return { api_key_secret: `${ICN.key} API Key + Secret`, bearer: `${ICN.ticket} Bearer Token` }[t] || escapeHtml(t);
}

async function loadApiTokensSection() {
    const list = document.getElementById('apiTokensList');
    list.innerHTML = loadingHtml();
    try {
        allApiTokens = await fetchApiTokens();
        renderApiTokens();
        updateDevTabCounts();
        await loadApiUsageLog();
    } catch (err) {
        console.error('[MCP] loadApiTokensSection failed:', err);
        list.innerHTML = errorHtml(err.message);
    }
}

function updateTokenFilterCounts() {
    const connectedCount = allApiTokens.filter((t) => t.is_active).length;
    setText('filterCountAll', String(allApiTokens.length));
    setText('filterCountConnected', String(connectedCount));
    setText('filterCountDisconnected', String(allApiTokens.length - connectedCount));
}

function setTokenFilter(filter) {
    apiTokenFilter = filter;
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.tokenfilter === filter));
    renderApiTokens();
}

function getFilteredApiTokens() {
    if (apiTokenFilter === 'connected') return allApiTokens.filter((t) => t.is_active);
    if (apiTokenFilter === 'disconnected') return allApiTokens.filter((t) => !t.is_active);
    return allApiTokens;
}

function updateBulkDeleteToolbar() {
    const count = selectedTokenIds.size;
    setText('selectedTokensCount', String(count));
    const btn = document.getElementById('bulkDeleteTokensBtn');
    if (btn) btn.disabled = count === 0;
}

function setTokenSelectMode(active) {
    tokenSelectModeActive = active;
    if (!active) selectedTokenIds.clear();
    document.getElementById('selectToolbarActive').style.display = active ? 'flex' : 'none';
    document.getElementById('toggleSelectModeBtn').style.display = active ? 'none' : 'inline-flex';
    updateBulkDeleteToolbar();
    renderApiTokens();
}

function toggleTokenSelect(tokenId, checked) {
    if (checked) selectedTokenIds.add(tokenId); else selectedTokenIds.delete(tokenId);
    updateBulkDeleteToolbar();
    const card = document.querySelector(`.mcp-card[data-token-id="${CSS.escape(tokenId)}"]`);
    if (card) card.classList.toggle('selected', checked);
}

function selectAllVisibleTokens() {
    getFilteredApiTokens().forEach((t) => selectedTokenIds.add(t.id));
    updateBulkDeleteToolbar();
    document.querySelectorAll('#apiTokensList .mcp-card-select-cb').forEach((cb) => { cb.checked = true; cb.closest('.mcp-card')?.classList.add('selected'); });
}

function deselectAllTokens() {
    selectedTokenIds.clear();
    updateBulkDeleteToolbar();
    document.querySelectorAll('#apiTokensList .mcp-card-select-cb').forEach((cb) => { cb.checked = false; cb.closest('.mcp-card')?.classList.remove('selected'); });
}

async function handleBulkDeleteTokens() {
    const ids = Array.from(selectedTokenIds);
    if (!ids.length) return;
    if (!confirm(`حذف ${ids.length} مفتاح API نهائيًا؟ لا يمكن التراجع عن هذا الإجراء.`)) return;

    const btn = document.getElementById('bulkDeleteTokensBtn');
    btn.disabled = true; btn.textContent = 'جاري الحذف...';
    try {
        const results = await Promise.allSettled(ids.map((id) => deleteApiToken(id)));
        const failed = results.filter((r) => r.status === 'rejected').length;
        if (failed) toast(`تم الحذف مع فشل ${failed} من ${ids.length}`, 'error');
        else toast(`تم حذف ${ids.length} مفتاح بنجاح`, 'success');
        setTokenSelectMode(false);
        await loadApiTokensSection();
    } catch (err) {
        toast(err.message || 'فشل الحذف الجماعي', 'error');
    } finally {
        btn.textContent = 'حذف المحدد (0)';
    }
}

function renderApiTokens() {
    const list = document.getElementById('apiTokensList');
    updateTokenFilterCounts();

    if (!allApiTokens.length) {
        list.innerHTML = `<div class="state-block empty">
            <h3>لا توجد مفاتيح API بعد</h3>
            <p>ولّد أول مفتاح API للوصول إلى Ticket System وWhatsApp System من أنظمة خارجية.</p>
            <button class="btn btn-primary" data-mcp-action="add-token">+ توليد أول مفتاح</button>
        </div>`;
        return;
    }

    const filteredTokens = getFilteredApiTokens();
    if (!filteredTokens.length) {
        const label = apiTokenFilter === 'connected' ? 'متصلة' : 'غير متصلة';
        list.innerHTML = `<div class="state-block empty"><h3>لا توجد مفاتيح ${label}</h3></div>`;
        return;
    }

    list.innerHTML = filteredTokens.map((t) => {
        const scopesHtml = (t.scopes || []).map((s) => `<span class="transport-chip">${escapeHtml(s)}</span>`).join(' ');
        const keyLine = t.api_key && t.credential_type === 'api_key_secret'
            ? `<span title="API Key">${ICN.key} <code dir="ltr">${escapeHtml(t.api_key)}</code>
                 <button class="btn btn-secondary btn-copy" style="padding:2px 8px;font-size:0.72rem" data-mcp-action="copy" data-mcp-copy="${escapeHtml(t.api_key)}">نسخ</button></span>`
            : '';
        const secretHint = t.credential_type === 'bearer'
            ? `<span title="آخر 4 خانات">${ICN.ticket} ••••${escapeHtml(t.bearer_last_four || '----')}</span>`
            : `<span title="آخر 4 خانات">${ICN.lock} ••••${escapeHtml(t.secret_last_four || '----')}</span>`;
        const lastUsed = t.last_used_at ? new Date(t.last_used_at).toLocaleString('ar-EG') : 'لم يُستخدم بعد';
        const expiresChip = t.expires_at ? `<span title="ينتهي في">${ICN.hourglass} ${new Date(t.expires_at).toLocaleDateString('ar-EG')}</span>` : '';
        const groupNote = t.credential_group_id ? `<span title="مرتبط بمفتاح آخر ضمن نفس مجموعة الإنشاء">${ICN.link} مجموعة مزدوجة</span>` : '';

        const isSelected = selectedTokenIds.has(t.id);
        return `
        <div class="mcp-card ${t.is_active ? 'is-connected' : ''} ${tokenSelectModeActive ? 'select-mode' : ''} ${isSelected ? 'selected' : ''}" data-token-id="${safeId(t.id)}">
            <input type="checkbox" class="mcp-card-select-cb" ${isSelected ? 'checked' : ''} data-mcp-change="toggle-token-select" data-mcp-id="${safeId(t.id)}" aria-label="تحديد المفتاح">
            <div class="card-row">
                <div class="card-head">
                    <div class="card-icon">
                        <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 11-7.778 7.778 5.5 5.5 0 017.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3"></path></svg>
                    </div>
                    <div class="card-title-wrap">
                        <div class="card-title">
                            ${escapeHtml(t.name)}
                            <span class="credtype-chip">${credentialTypeLabel(t.credential_type)}</span>
                            ${t.is_active ? '' : '<span class="disabled-chip">معطّل</span>'}
                        </div>
                        <div class="card-subtitle">${escapeHtml(t.description || '—')}</div>
                    </div>
                </div>
                <div class="card-actions-top">${t.is_active ? statusBadge(MCP_STATUSES.CONNECTED) : statusBadge(MCP_STATUSES.DISCONNECTED)}</div>
            </div>
            <div class="card-meta">
                ${keyLine}
                ${secretHint}
                <span title="عدد مرات الاستخدام">${ICN.barChart} ${Number(t.usage_count) || 0} استدعاء</span>
                <span title="آخر استخدام">${ICN.clock} ${lastUsed}</span>
                ${expiresChip}
                ${groupNote}
                <span title="تاريخ الإنشاء">${ICN.calendar} ${new Date(t.created_at).toLocaleDateString('ar-EG')}</span>
            </div>
            <div class="card-meta" style="margin-top:-0.5rem">${scopesHtml}</div>
            <div class="card-actions">
                <button class="btn btn-test" data-mcp-action="regen-token" data-mcp-id="${safeId(t.id)}">
                    <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 11-2.12-9.36L23 10"></path></svg>
                    تجديد السر
                </button>
                <button class="btn ${t.is_active ? 'btn-disconnect' : 'btn-edit'}" data-mcp-action="toggle-token" data-mcp-id="${safeId(t.id)}" data-mcp-active="${t.is_active ? 'true' : 'false'}">
                    ${t.is_active ? 'تعطيل' : 'تفعيل'}
                </button>
                <button class="btn btn-delete" data-mcp-action="delete-token" data-mcp-id="${safeId(t.id)}">حذف</button>
            </div>
        </div>`;
    }).join('');
}

async function loadApiUsageLog() {
    const container = document.getElementById('apiUsageLogList');
    if (!container) return;
    try {
        const logs = await fetchApiUsageLogs(30);
        if (!logs.length) { container.innerHTML = '<div class="activity-empty">لا يوجد استخدام مسجّل بعد</div>'; return; }
        container.innerHTML = logs.map((l) => `
            <div class="activity-item">
                <span class="activity-tag act-tested">${escapeHtml(l.method || '-')}</span>
                <span class="activity-name">${escapeHtml(l.api_tokens?.name || '—')}</span>
                <span class="activity-msg"><code dir="ltr">${escapeHtml(l.endpoint || '-')}</code> • ${escapeHtml(String(l.status_code ?? '-'))}${l.ip_address ? ' • ' + escapeHtml(l.ip_address) : ''}</span>
                <span class="activity-time">${new Date(l.created_at).toLocaleString('ar-EG')}</span>
            </div>`).join('');
    } catch (err) { console.warn('[MCP] usage log failed:', err); }
}

function renderScopesGrid() {
    const grid = document.getElementById('scopesGrid');
    grid.innerHTML = API_TOKEN_ALLOWED_SCOPES.map((s) => `
        <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.82rem;font-weight:600;cursor:pointer">
            <input type="checkbox" class="scope-cb" value="${escapeHtml(s)}" ${API_TOKEN_DEFAULT_SCOPES.includes(s) ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--color-accent)">
            ${escapeHtml(s)}
        </label>`).join('');
}

function openApiTokenModal() {
    document.getElementById('tName').value = '';
    document.getElementById('tDescription').value = '';
    document.getElementById('tExpiresAt').value = '';
    document.querySelector('input[name="credType"][value="api_key_secret"]').checked = true;
    renderScopesGrid();
    document.getElementById('apiTokenFormError').style.display = 'none';
    document.getElementById('apiTokenModal').classList.add('open');
}
function closeApiTokenModal() { document.getElementById('apiTokenModal').classList.remove('open'); }

async function handleCreateApiToken() {
    const name = document.getElementById('tName').value.trim();
    const description = document.getElementById('tDescription').value.trim();
    const credential_type = document.querySelector('input[name="credType"]:checked').value;
    const scopes = Array.from(document.querySelectorAll('.scope-cb:checked')).map((cb) => cb.value);
    const expiresAtRaw = document.getElementById('tExpiresAt').value;
    const errBox = document.getElementById('apiTokenFormError');
    errBox.style.display = 'none';

    if (!name) { errBox.textContent = 'الاسم مطلوب'; errBox.style.display = 'block'; return; }
    if (!scopes.length) { errBox.textContent = 'اختر صلاحية واحدة على الأقل'; errBox.style.display = 'block'; return; }

    const btn = document.getElementById('confirmCreateApiTokenBtn');
    btn.disabled = true; btn.textContent = 'جاري التوليد...';
    try {
        const result = await createApiToken({
            name, description: description || undefined, credential_type, scopes,
            expires_at: expiresAtRaw ? new Date(expiresAtRaw).toISOString() : null,
        });
        closeApiTokenModal();
        showSecretReveal(result);
        toast('تم توليد المفتاح بنجاح', 'success');
        await loadApiTokensSection();
    } catch (err) {
        errBox.textContent = err.message || 'حدث خطأ أثناء التوليد';
        errBox.style.display = 'block';
    } finally {
        btn.disabled = false; btn.textContent = 'توليد';
    }
}

/** result شكله يختلف حسب credential_type - شوف تعليق create-api-token */
function showSecretReveal(result) {
    const box = document.getElementById('secretRevealContent');
    let html = '';

    const row = (label, value) => `
        <div class="form-group full" style="margin-bottom:0.85rem">
            <label>${escapeHtml(label)}</label>
            <div class="oauth-field-row">
                <input type="text" class="reveal-field" readonly dir="ltr" value="${escapeHtml(value)}">
                <button type="button" class="btn btn-secondary btn-copy" data-mcp-action="copy" data-mcp-copy="${escapeHtml(value)}">نسخ</button>
            </div>
        </div>`;

    if (result.credential_group_id) {
        html += `<h3>API Key + Secret</h3>${row('API Key', result.api_key_secret.token.api_key)}${row('API Secret', result.api_key_secret.secret)}`;
        html += `<h3 style="margin-top:1rem">Bearer Token</h3>${row('Bearer Token', result.bearer.bearer_token)}`;
    } else if (result.secret) {
        html += row('API Key', result.token.api_key) + row('API Secret', result.secret);
    } else if (result.bearer_token) {
        html += row('Bearer Token', result.bearer_token);
    }

    box.innerHTML = html;
    document.getElementById('apiSecretRevealModal').classList.add('open');
}

async function handleRegenToken(tokenId) {
    if (!confirm('تجديد السر سيُلغي صلاحية السر القديم فورًا. متابعة؟')) return;
    try {
        const result = await regenerateApiTokenSecret(tokenId);
        showSecretReveal(result);
        toast('تم تجديد السر بنجاح', 'success');
        await loadApiTokensSection();
    } catch (err) { toast(err.message || 'فشل التجديد', 'error'); }
}

async function handleToggleToken(tokenId, currentlyActive) {
    try {
        await toggleApiToken(tokenId, currentlyActive);
        toast(currentlyActive ? 'تم تعطيل المفتاح' : 'تم تفعيل المفتاح', 'success');
        await loadApiTokensSection();
    } catch (err) { toast(err.message || 'فشل تحديث الحالة', 'error'); }
}

async function handleDeleteToken(tokenId) {
    if (!confirm('حذف هذا المفتاح نهائيًا؟ لا يمكن التراجع عن هذا الإجراء.')) return;
    try {
        await deleteApiToken(tokenId);
        toast('تم حذف المفتاح', 'success');
        await loadApiTokensSection();
    } catch (err) { toast(err.message || 'فشل الحذف', 'error'); }
}

function copyText(value) {
    navigator.clipboard.writeText(value).then(() => toast('تم النسخ', 'success')).catch(() => toast('تعذّر النسخ', 'error'));
}

/* ====================  External Integrations  ==================== */

async function loadIntegrationsSection() {
    const grid = document.getElementById('integrationsGrid');
    grid.innerHTML = loadingHtml();
    try {
        allIntegrations = await fetchExternalIntegrations();
        renderIntegrations();
        updateDevTabCounts();
        await populateDefaultAiProviderSelect();
    } catch (err) {
        console.error('[MCP] loadIntegrationsSection failed:', err);
        grid.innerHTML = errorHtml(err.message);
    }
}

function renderIntegrations() {
    const grid = document.getElementById('integrationsGrid');
    if (!allIntegrations.length) {
        grid.innerHTML = `<div class="state-block empty">
            <h3>لا توجد تكاملات مضافة بعد</h3>
            <p>أضف مزوّد ذكاء اصطناعي أو بوت تيليجرام أو Webhook لاستخدامه داخل المنصة.</p>
            <button class="btn btn-primary" data-mcp-action="add-integration">+ إضافة تكامل جديد</button>
        </div>`;
        return;
    }

    // ترتيب العرض حسب priority (الأصغر أولاً) - نفس الترتيب اللي هيستخدمه AI Router مستقبلاً
    const sorted = [...allIntegrations].sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));

    grid.innerHTML = sorted.map((i) => {
        const testChip = i.last_test_status === 'success' ? '<span class="status-chip st-connected"><span class="dot"></span>آخر اختبار: نجح</span>'
            : i.last_test_status === 'failed' ? '<span class="status-chip st-error"><span class="dot"></span>آخر اختبار: فشل</span>'
            : '<span class="status-chip st-pending"><span class="dot"></span>لم يُختبر بعد</span>';

        const modelChip = i.credentials_meta?.model ? `<span title="الموديل الحالي">${ICN.cpu} <code dir="ltr">${escapeHtml(i.credentials_meta.model)}</code></span>` : '';
        const baseUrlChip = i.credentials_meta?.base_url ? `<span title="Base URL مخصّص">${ICN.globe} <code dir="ltr">${escapeHtml(i.credentials_meta.base_url)}</code></span>` : '';

        return `
        <div class="mcp-card ${i.is_active ? 'is-connected' : ''}" data-integration-id="${safeId(i.id)}">
            <div class="card-row">
                <div class="card-head">
                    <div class="card-icon">
                        <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"></path></svg>
                    </div>
                    <div class="card-title-wrap">
                        <div class="card-title">${escapeHtml(i.display_name)} ${i.is_active ? '' : '<span class="disabled-chip">معطّل</span>'}</div>
                        <div class="card-subtitle">${escapeHtml(INTEGRATION_PROVIDER_LABELS[i.provider] || i.provider)}</div>
                    </div>
                </div>
            </div>
            <div class="card-meta">
                ${testChip}
                <span title="الأولوية (الأصغر = أعلى أولوية عند وجود أكثر من مزود)">${ICN.target} أولوية: ${escapeHtml(String(i.priority ?? 100))}</span>
                ${modelChip}
                ${baseUrlChip}
            </div>
            ${i.last_test_message ? `<div class="card-meta" style="margin-top:-0.5rem">${escapeHtml(i.last_test_message)}</div>` : ''}
            <div class="card-actions">
                <button class="btn btn-test" data-mcp-action="test-integration" data-mcp-id="${safeId(i.id)}">اختبار الاتصال</button>
                <button class="btn btn-edit" data-mcp-action="edit-integration" data-mcp-id="${safeId(i.id)}">تعديل</button>
                <button class="btn ${i.is_active ? 'btn-disconnect' : 'btn-edit'}" data-mcp-action="toggle-integration" data-mcp-id="${safeId(i.id)}" data-mcp-active="${i.is_active ? 'true' : 'false'}">${i.is_active ? 'تعطيل' : 'تفعيل'}</button>
                <button class="btn btn-delete" data-mcp-action="delete-integration" data-mcp-id="${safeId(i.id)}">حذف</button>
            </div>
        </div>`;
    }).join('');
}

async function populateDefaultAiProviderSelect() {
    const select = document.getElementById('defaultAiProviderSelect');

    // القائمة كانت محصورة في الخمسة الأصليين لأن generate-ai-chat-reply كان
    // يعرفهم وحدهم. بعد توصيلها بالـ Gateway صار أي مزوّد AI في الكتالوج صالحًا،
    // فنقرأ النوع من الكتالوج ونرجع للقائمة القديمة فقط لو تعذّرت قراءته.
    let catalog = [];
    try { catalog = await fetchProviderCatalog(); } catch (err) { console.warn('[MCP] catalog unavailable:', err); }

    const isAi = (provider) => (catalog.length ? isAiProvider(catalog, provider) : AI_INTEGRATION_PROVIDERS.includes(provider));
    const labelOf = (provider) => (catalog.length ? providerLabel(catalog, provider) : (INTEGRATION_PROVIDER_LABELS[provider] || provider));

    const activeAi = allIntegrations.filter((i) => isAi(i.provider) && i.is_active);
    select.innerHTML = '<option value="">— بدون (الرد الآلي البسيط فقط) —</option>' +
        activeAi.map((i) => `<option value="${safeId(i.id)}">${escapeHtml(i.display_name)} (${escapeHtml(labelOf(i.provider))})</option>`).join('');
    try {
        const current = await fetchDefaultAiProvider();
        if (current) select.value = current;
    } catch (err) { console.warn('[MCP] fetchDefaultAiProvider failed:', err); }
}

/**
 * فورم بيانات الاعتماد الديناميكي + (جديد) Base URL اختياري للمزودين المتوافقين
 * مع OpenAI + اختيار الموديل: قائمة تُجلب تلقائيًا من الموديلات المكتشفة (external_integration_models)
 * لو فيه integrationId، مع fallback دايمًا لإدخال يدوي (زر "إدخال يدوي" / "رجوع لقائمة الموديلات").
 */
function renderIntegrationCredentialFields(provider, prefillMeta = {}, integrationId = null) {
    const container = document.getElementById('integrationCredentialFields');
    const fields = INTEGRATION_CREDENTIAL_FIELDS[provider] || [];

    let html = fields.map((f) => `
        <div class="form-group full">
            <label>${escapeHtml(f.label)}</label>
            <input type="${escapeHtml(f.type)}" id="cred-${safeId(f.key)}" placeholder="${escapeHtml(f.placeholder)}" dir="ltr">
        </div>`).join('') + (fields.length ? `<span class="hint">اترك الحقل فارغًا عند التعديل للإبقاء على القيمة الحالية.</span>` : '');

    if (OPENAI_COMPATIBLE_PROVIDERS.includes(provider)) {
        html += `
            <div class="form-group full">
                <label>Base URL (اختياري - لاستضافة ذاتية أو بروكسي متوافق مع OpenAI)</label>
                <input type="text" id="cred-meta-base-url" placeholder="https://api.example.com/v1" dir="ltr" value="${escapeHtml(prefillMeta.base_url || '')}">
                <span class="hint">اتركه فارغًا لاستخدام الرابط الرسمي للمزود.</span>
            </div>`;
    }

    if (AI_INTEGRATION_PROVIDERS.includes(provider)) {
        html += `
            <div class="form-group full">
                <label>
                    الموديل (اختياري)
                    <button type="button" id="modelManualToggleBtn" class="btn btn-secondary btn-copy" style="margin-inline-start:0.5rem; display:none; padding:0.2rem 0.6rem; font-size:0.72rem;">إدخال يدوي</button>
                </label>
                <select id="cred-meta-model-select" style="display:none"></select>
                <input type="text" id="cred-meta-model" placeholder="مثال: gpt-4o-mini" value="${escapeHtml(prefillMeta.model || '')}">
                <span class="hint" id="cred-meta-model-hint">${integrationId ? 'جاري تحميل الموديلات المكتشفة...' : 'هيظهر اختيار تلقائي للموديلات بعد أول اختبار اتصال ناجح لهذا التكامل.'}</span>
            </div>`;
    }

    container.innerHTML = html;

    if (AI_INTEGRATION_PROVIDERS.includes(provider) && integrationId) {
        loadModelChoicesForIntegration(integrationId, prefillMeta.model || '');
    }
}

/** يجلب الموديلات المكتشفة (external_integration_models) ويحوّل الحقل لقائمة اختيار مع فallback يدوي */
async function loadModelChoicesForIntegration(integrationId, currentModel) {
    const select = document.getElementById('cred-meta-model-select');
    const manualInput = document.getElementById('cred-meta-model');
    const hint = document.getElementById('cred-meta-model-hint');
    const toggleBtn = document.getElementById('modelManualToggleBtn');
    if (!select || !manualInput || !hint) return;

    try {
        const models = await fetchIntegrationModels(integrationId);
        if (!models.length) {
            hint.textContent = 'مفيش موديلات مكتشفة بعد - اعمل "اختبار الاتصال" أولاً لجلبها تلقائيًا، أو اكتب اسم الموديل يدويًا.';
            return;
        }

        select.innerHTML = '<option value="">— اختر من الموديلات المكتشفة —</option>' + models.map((m) => {
            const badges = [
                m.supports_vision ? `${ICN.eye} Vision` : '',
                m.supports_tools ? `${ICN.tools} Tools` : '',
                m.supports_streaming ? `${ICN.zap} Streaming` : '',
            ].filter(Boolean).join(' • ');
            const selected = m.model_id === currentModel ? 'selected' : '';
            return `<option value="${escapeHtml(m.model_id)}" ${selected}>${escapeHtml(m.display_name || m.model_id)}${badges ? ' — ' + badges : ''}</option>`;
        }).join('');

        const foundCurrent = models.some((m) => m.model_id === currentModel);
        select.style.display = 'block';
        manualInput.style.display = 'none';
        toggleBtn.style.display = 'inline-flex';
        toggleBtn.textContent = 'إدخال يدوي';
        hint.textContent = 'القائمة مبنية على الموديلات المكتشفة فعليًا من آخر اختبار اتصال ناجح.';
        if (foundCurrent) manualInput.value = currentModel;

        select.addEventListener('change', () => { manualInput.value = select.value; });

        toggleBtn.addEventListener('click', () => {
            const usingManual = manualInput.style.display !== 'none';
            if (usingManual) {
                manualInput.style.display = 'none';
                select.style.display = 'block';
                toggleBtn.textContent = 'إدخال يدوي';
            } else {
                manualInput.style.display = 'block';
                select.style.display = 'none';
                toggleBtn.textContent = 'رجوع لقائمة الموديلات المكتشفة';
            }
        });
    } catch (err) {
        console.warn('[MCP] loadModelChoicesForIntegration failed:', err);
        hint.textContent = 'تعذّر تحميل قائمة الموديلات - تقدر تكتب اسم الموديل يدويًا.';
    }
}

function openAddIntegrationModal() {
    document.getElementById('integrationModalTitle').textContent = 'إضافة تكامل جديد';
    document.getElementById('editIntegrationId').value = '';
    document.getElementById('integrationProvider').value = 'openai';
    document.getElementById('integrationProvider').disabled = false;
    document.getElementById('integrationDisplayName').value = '';
    document.getElementById('integrationPriority').value = 100;
    document.getElementById('integrationIsActive').checked = true;
    document.getElementById('integrationFormError').style.display = 'none';
    renderIntegrationCredentialFields('openai');
    document.getElementById('integrationModal').classList.add('open');
}

function openEditIntegrationModal(id) {
    const integ = allIntegrations.find((i) => i.id === id);
    if (!integ) return;

    // المزوّدون خارج القائمة القديمة (AgentRouter وأي مزوّد يُضاف للكتالوج لاحقًا)
    // يُحرَّرون من تبويب AI حيث الفورم مبني ديناميكيًا من الكتالوج.
    if (!INTEGRATION_PROVIDERS.includes(integ.provider)) {
        toast('هذا المزوّد يُدار من تبويب AI — جاري النقل إليه', 'info');
        switchDevTab('ai');
        return;
    }

    document.getElementById('integrationModalTitle').textContent = 'تعديل التكامل';
    document.getElementById('editIntegrationId').value = integ.id;
    document.getElementById('integrationProvider').value = integ.provider;
    document.getElementById('integrationProvider').disabled = true;
    document.getElementById('integrationDisplayName').value = integ.display_name;
    document.getElementById('integrationPriority').value = integ.priority ?? 100;
    document.getElementById('integrationIsActive').checked = integ.is_active;
    document.getElementById('integrationFormError').style.display = 'none';
    renderIntegrationCredentialFields(integ.provider, integ.credentials_meta || {}, integ.id);
    document.getElementById('integrationModal').classList.add('open');
}

function closeIntegrationModal() { document.getElementById('integrationModal').classList.remove('open'); }

async function handleSaveIntegration() {
    const id = document.getElementById('editIntegrationId').value || undefined;
    const provider = document.getElementById('integrationProvider').value;
    const display_name = document.getElementById('integrationDisplayName').value.trim();
    const is_active = document.getElementById('integrationIsActive').checked;
    const priorityRaw = document.getElementById('integrationPriority').value;
    const priority = priorityRaw !== '' ? Number(priorityRaw) : undefined;
    const errBox = document.getElementById('integrationFormError');
    errBox.style.display = 'none';

    if (!display_name) { errBox.textContent = 'اسم العرض مطلوب'; errBox.style.display = 'block'; return; }
    if (priority !== undefined && !Number.isFinite(priority)) { errBox.textContent = 'الأولوية لازم تكون رقم'; errBox.style.display = 'block'; return; }

    const fields = INTEGRATION_CREDENTIAL_FIELDS[provider] || [];
    const credentials = {};
    let hasAnyCred = false;
    fields.forEach((f) => {
        const el = document.getElementById(`cred-${f.key}`);
        if (el && el.value.trim()) { credentials[f.key] = el.value.trim(); hasAnyCred = true; }
    });

    if (!id && !hasAnyCred && provider !== 'custom') {
        errBox.textContent = 'بيانات الاعتماد مطلوبة عند إنشاء تكامل جديد';
        errBox.style.display = 'block';
        return;
    }

    const credentials_meta = {};
    const modelInput = document.getElementById('cred-meta-model');
    if (modelInput && modelInput.value.trim()) credentials_meta.model = modelInput.value.trim();
    const baseUrlInput = document.getElementById('cred-meta-base-url');
    if (baseUrlInput && baseUrlInput.value.trim()) credentials_meta.base_url = baseUrlInput.value.trim();

    const btn = document.getElementById('saveIntegrationBtn');
    btn.disabled = true; btn.textContent = 'جاري الحفظ...';
    try {
        await saveExternalIntegration({
            id, provider, display_name, is_active, priority,
            credentials: hasAnyCred ? credentials : undefined,
            credentials_meta,
        });
        closeIntegrationModal();
        toast(id ? 'تم تحديث التكامل' : 'تم إضافة التكامل بنجاح', 'success');
        await loadIntegrationsSection();
    } catch (err) {
        errBox.textContent = err.message || 'حدث خطأ أثناء الحفظ';
        errBox.style.display = 'block';
    } finally {
        btn.disabled = false; btn.textContent = 'حفظ';
    }
}

async function handleToggleIntegration(id, currentlyActive) {
    try {
        await saveExternalIntegration({ id, is_active: !currentlyActive });
        toast(currentlyActive ? 'تم تعطيل التكامل' : 'تم تفعيل التكامل', 'success');
        await loadIntegrationsSection();
    } catch (err) { toast(err.message || 'فشل تحديث الحالة', 'error'); }
}

async function handleDeleteIntegration(id) {
    if (!confirm('حذف هذا التكامل نهائيًا؟ أي ميزة تعتمد عليه (مثل رد الذكاء الاصطناعي) ستتوقف.')) return;
    try {
        await deleteExternalIntegration(id);
        toast('تم حذف التكامل', 'success');
        await loadIntegrationsSection();
    } catch (err) { toast(err.message || 'فشل الحذف', 'error'); }
}

async function handleTestIntegration(id) {
    const integ = allIntegrations.find((i) => i.id === id);

    // المزوّدون الجدد (خارج القائمة القديمة) يُختبرون عبر ai-gateway الذي يعرف
    // بروتوكولهم من الكتالوج — الدالة القديمة تعرف الثمانية الأصليين فقط.
    if (integ && !INTEGRATION_PROVIDERS.includes(integ.provider)) {
        try {
            toast('جاري اختبار الاتصال...', 'info');
            const result = await aiGatewayTest(id);
            toast(result.message, result.success ? 'success' : 'error');
            await loadIntegrationsSection();
        } catch (err) { toast(err.message || 'فشل الاختبار', 'error'); }
        return;
    }

    try {
        toast('جاري اختبار الاتصال...', 'info');
        const result = await testExternalIntegration(id);
        const modelsNote = Array.isArray(result.models) && result.models.length ? ` • تم اكتشاف ${result.models.length} موديل` : '';
        toast((result.message || '') + modelsNote, result.success ? 'success' : 'error');
        await loadIntegrationsSection();
    } catch (err) { toast(err.message || 'فشل الاختبار', 'error'); }
}

async function handleSaveDefaultAiProvider() {
    const value = document.getElementById('defaultAiProviderSelect').value;
    try {
        await saveDefaultAiProvider(value);
        toast('تم حفظ المزود الافتراضي للذكاء الاصطناعي', 'success');
    } catch (err) { toast(err.message || 'فشل الحفظ', 'error'); }
}

/* ============================================================
 *  لوحة الأوامر + التنقّل الموجَّه + الاختصارات
 * ============================================================ */

const SUBTAB_STORAGE_KEY = 'mad3oom_dev_center_subtabs';

/** التبويبات الفرعية المحفوظة لكل قسم — العودة للصفحة تعيدك لنفس المكان بالضبط. */
function readSubTabs() {
    try { return JSON.parse(localStorage.getItem(SUBTAB_STORAGE_KEY) || '{}'); } catch { return {}; }
}
function rememberSubTab(section, subtab) {
    try {
        const all = readSubTabs();
        all[section] = subtab;
        localStorage.setItem(SUBTAB_STORAGE_KEY, JSON.stringify(all));
    } catch { /* الوضع الخاص يمنع التخزين — تجاهل */ }
}

/**
 * يلفت النظر لعنصر بعد القفز إليه.
 * بدونه تفتح لوحة الأوامر القسم الصحيح ويبقى على المستخدم أن يدور بعينه على
 * العنصر وسط عشرات البطاقات — وهو نصف الغرض من البحث.
 */
function flash(selector, attempt = 0) {
    const el = document.querySelector(selector);
    if (!el) {
        // القسم قد يكون ما زال يُحمّل — نعاود المحاولة قليلًا ثم نستسلم بهدوء
        if (attempt < 12) setTimeout(() => flash(selector, attempt + 1), 250);
        return;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('is-flashed');
    void el.offsetWidth;                 // إعادة تشغيل الحركة لو كان مُبرَزًا بالفعل
    el.classList.add('is-flashed');
    setTimeout(() => el.classList.remove('is-flashed'), 2200);
}

/** انتقال موحّد: قسم رئيسي ← تبويب فرعي ← إبراز عنصر. */
async function goTo({ tab, clientSub, apiSub, aiSub, focus } = {}) {
    if (tab) switchDevTab(tab);
    if (clientSub) switchClientSubTab(clientSub);
    if (apiSub) switchApiSubTab(apiSub);
    if (aiSub) {
        await aiAdmin.ensureMounted();
        aiAdmin.switchSubTab(aiSub);
    }
    if (focus) flash(focus);
}

const CMDK_ICONS = {
    server: '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line></svg>',
    key: '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"></circle><path d="M21 2l-9.6 9.6"></path><path d="M15.5 7.5l3 3L22 7l-3-3"></path></svg>',
    plug: '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"></path></svg>',
    cpu: '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="1"></rect><line x1="9" y1="1" x2="9" y2="4"></line><line x1="15" y1="20" x2="15" y2="23"></line><line x1="20" y1="9" x2="23" y2="9"></line><line x1="1" y1="15" x2="4" y2="15"></line></svg>',
    tool: '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg>',
    bolt: '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>',
    layers: '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline></svg>',
};

/**
 * الفهرس يُبنى عند كل فتح للوحة من الحالة الحيّة في الذاكرة — بلا أي طلب شبكة،
 * فالفتح فوري ولا يعرض بيانات قديمة. أقسام لم تُفتح بعد تظهر بأوامر الانتقال
 * إليها فقط، لأن محتواها لم يُحمَّل أصلًا.
 */
function buildPaletteIndex() {
    const out = [];
    const ai = aiAdmin.snapshot();

    /* ── الأوامر ─────────────────────────────────────────────── */
    const actions = [
        { title: 'إضافة خادم MCP', keywords: 'server add new جديد', icon: CMDK_ICONS.server, run: () => { goTo({ tab: 'mcpclient', clientSub: 'server' }); openModal(); } },
        { title: 'اختبار كل خوادم MCP', keywords: 'test all فحص', icon: CMDK_ICONS.bolt, run: () => { goTo({ tab: 'mcpclient', clientSub: 'server' }); handleTestAllServers(); } },
        { title: 'توليد مفتاح API', keywords: 'token key new جديد', icon: CMDK_ICONS.key, run: () => { goTo({ tab: 'api', apiSub: 'internal' }); openApiTokenModal(); } },
        { title: 'إضافة تكامل خارجي', keywords: 'integration webhook telegram', icon: CMDK_ICONS.plug, run: () => { goTo({ tab: 'api', apiSub: 'external' }); openAddIntegrationModal(); } },
        { title: 'إضافة مزوّد ذكاء اصطناعي', keywords: 'ai provider add', icon: CMDK_ICONS.cpu, run: () => goTo({ tab: 'ai', aiSub: 'providers' }).then(() => document.getElementById('aiAddProviderBtn')?.click()) },
        { title: 'فتح بيئة التطوير', keywords: 'dev environment terminal code', icon: CMDK_ICONS.tool, run: () => goTo({ tab: 'ai', aiSub: 'dev' }) },
        { title: 'قواعد التوجيه والاحتياطي', keywords: 'routing fallback rules', icon: CMDK_ICONS.layers, run: () => goTo({ tab: 'ai', aiSub: 'routing' }) },
        { title: 'الاستخدام والتكلفة', keywords: 'usage cost tokens تكلفة', icon: CMDK_ICONS.layers, run: () => goTo({ tab: 'ai', aiSub: 'usage' }) },
        { title: 'مستكشف الأدوات', keywords: 'tools explorer run', icon: CMDK_ICONS.tool, run: () => goTo({ tab: 'mcpclient', clientSub: 'client', focus: '#toolExplorerList' }) },
        { title: 'مدعوم كخادم MCP', keywords: 'server outbound oauth', icon: CMDK_ICONS.server, run: () => goTo({ tab: 'mcpclient', clientSub: 'server' }) },
        { title: 'تحديث بيانات الصفحة', keywords: 'refresh reload تحديث', icon: CMDK_ICONS.bolt, run: () => { loadServers(); if (apiTokensLoadedOnce) loadApiTokensSection(); if (integrationsLoadedOnce) loadIntegrationsSection(); if (ai.mounted) aiAdmin.reload({ force: true }); } },
        { title: 'قراءة دليل الاستخدام', keywords: 'docs guide help توثيق', icon: CMDK_ICONS.layers, run: () => document.querySelector('.page-doc-btn')?.click() },
        { title: 'عرض اختصارات الكيبورد', keywords: 'shortcuts keyboard help', icon: CMDK_ICONS.bolt, run: () => openShortcutsHelp() },
        { title: 'العودة لواجهة الكروت', keywords: 'hub home back رئيسية', icon: CMDK_ICONS.layers, run: () => showHub() },
    ];
    for (const a of actions) out.push({ ...a, kind: 'action', group: 'أوامر' });

    /* ── خوادم MCP وأدواتها ──────────────────────────────────── */
    for (const s of allServers) {
        out.push({
            kind: 'entity', group: 'خوادم MCP', icon: CMDK_ICONS.server,
            title: s.name || s.id,
            subtitle: `${transportLabel(s.transport)} · ${Array.isArray(s.tools) ? s.tools.length : 0} أداة`,
            badge: s.status === MCP_STATUSES.CONNECTED ? 'متصل' : undefined,
            keywords: `${s.url || ''} ${s.transport || ''}`,
            boost: 40,
            run: () => goTo({ tab: 'mcpclient', clientSub: 'server', focus: `#serversList [data-id="${CSS.escape(s.id)}"]` }),
        });

        for (const t of (Array.isArray(s.tools) ? s.tools : [])) {
            out.push({
                kind: 'entity', group: 'أدوات', icon: CMDK_ICONS.tool,
                title: t.name,
                subtitle: `${s.name} · ${t.enabled ? 'مفعّلة' : 'معطّلة'}`,
                keywords: t.description || '',
                run: () => { goTo({ tab: 'mcpclient', clientSub: 'server' }); openToolsModal(s.id); },
            });
        }
    }

    /* ── مفاتيح API ──────────────────────────────────────────── */
    for (const t of allApiTokens) {
        out.push({
            kind: 'entity', group: 'مفاتيح API', icon: CMDK_ICONS.key,
            title: t.name || 'مفتاح بلا اسم',
            subtitle: t.description || credentialTypeLabel(t.credential_type),
            badge: t.is_active ? undefined : 'معطّل',
            boost: 20,
            run: () => goTo({ tab: 'api', apiSub: 'internal', focus: `#apiTokensList [data-token-id="${CSS.escape(t.id)}"]` }),
        });
    }

    /* ── التكاملات الخارجية ──────────────────────────────────── */
    for (const i of allIntegrations) {
        out.push({
            kind: 'entity', group: 'التكاملات الخارجية', icon: CMDK_ICONS.plug,
            title: i.display_name || i.provider,
            subtitle: i.provider,
            badge: i.is_active ? undefined : 'معطّل',
            boost: 20,
            // النطاق مهم: نفس السمة تُستخدم في شبكة مزوّدي AI أيضًا
            run: () => goTo({ tab: 'api', apiSub: 'external', focus: `#integrationsGrid [data-integration-id="${CSS.escape(i.id)}"]` }),
        });
    }

    /* ── مزوّدو الذكاء الاصطناعي وموديلاتهم ──────────────────── */
    for (const p of ai.integrations || []) {
        out.push({
            kind: 'entity', group: 'مزوّدو الذكاء الاصطناعي', icon: CMDK_ICONS.cpu,
            title: p.display_name || p.provider,
            subtitle: `${p.provider}${p.protocol ? ' · ' + p.protocol : ''}`,
            badge: p.last_test_status === 'success' ? 'متصل' : (p.is_active ? undefined : 'معطّل'),
            boost: 30,
            run: () => goTo({ tab: 'ai', aiSub: 'providers', focus: `#aiProvidersGrid [data-integration-id="${CSS.escape(p.id)}"]` }),
        });
    }

    const providerNameById = new Map((ai.integrations || []).map((p) => [p.id, p.display_name || p.provider]));
    for (const m of ai.models || []) {
        out.push({
            kind: 'entity', group: 'الموديلات', icon: CMDK_ICONS.cpu,
            title: m.display_name || m.model_id,
            subtitle: `${providerNameById.get(m.integration_id) || ''} · ${m.model_id}`,
            badge: m.is_default ? 'افتراضي' : (m.is_enabled ? undefined : 'معطّل'),
            keywords: m.category || '',
            run: () => goTo({ tab: 'ai', aiSub: 'models', focus: `[data-model-row-id="${CSS.escape(m.id)}"]` }),
        });
    }

    return out;
}

/**
 * الأقسام تُحمَّل عند أول فتح لتبويبها، فلو لم يفتح المستخدم تبويب API مثلًا
 * فمفاتيحه غير موجودة في الذاكرة — واللوحة تَعِد بالبحث في كل شيء. فتح اللوحة
 * يبدأ تحميل ما تبقّى في الخلفية، وعند وصوله يُعاد بناء الفهرس فورًا واللوحة
 * مفتوحة. التحميل يبقى كسولًا لأول رسم للصفحة، ويكتمل عند أول بحث حقيقي.
 */
function prefetchForPalette() {
    const jobs = [];

    if (!apiTokensLoadedOnce) { apiTokensLoadedOnce = true; jobs.push(loadApiTokensSection()); }
    if (!integrationsLoadedOnce) { integrationsLoadedOnce = true; jobs.push(loadIntegrationsSection()); }
    if (!aiAdmin.snapshot().mounted) jobs.push(aiAdmin.ensureMounted());

    if (!jobs.length) return;

    cmdk.setBusy(true);
    Promise.allSettled(jobs).then(() => {
        cmdk.setBusy(false);
        cmdk.refreshIndex();
        updateDevTabCounts();
    });
}

/* ── نافذة الاختصارات ─────────────────────────────────────── */

const SHORTCUTS = [
    ['Ctrl / Cmd + K', 'لوحة الأوامر — ابحث عن أي عنصر أو نفّذ أمرًا'],
    ['/', 'التركيز على حقل البحث في التبويب الحالي'],
    ['?', 'عرض هذه القائمة'],
    ['Esc', 'إغلاق النافذة المفتوحة، أو العودة لواجهة الكروت'],
    ['↑ ↓', 'التنقّل بين نتائج لوحة الأوامر'],
    ['Enter', 'فتح النتيجة المختارة'],
    ['Ctrl / Cmd + Enter', 'إرسال الرسالة في بيئة التطوير'],
];

function openShortcutsHelp() {
    let modal = document.getElementById('shortcutsModal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'shortcutsModal';
        modal.className = 'modal-overlay';
        modal.innerHTML = `
            <div class="mcp-modal" style="max-width:520px">
                <div class="mcp-modal-header">
                    <h3>اختصارات الكيبورد</h3>
                    <button class="modal-close" id="shortcutsModalClose" aria-label="إغلاق">&times;</button>
                </div>
                <div class="mcp-modal-body">
                    <div class="shortcut-rows">
                        ${SHORTCUTS.map(([k, d]) => `
                            <div class="shortcut-row">
                                <span class="shortcut-keys">${k.split(' + ').map((p) => `<kbd>${escapeHtml(p)}</kbd>`).join('<span class="shortcut-plus">+</span>')}</span>
                                <span class="shortcut-desc">${escapeHtml(d)}</span>
                            </div>`).join('')}
                    </div>
                </div>
            </div>`;
        document.body.appendChild(modal);
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('open'); });
        modal.querySelector('#shortcutsModalClose').addEventListener('click', () => modal.classList.remove('open'));
    }
    modal.classList.add('open');
}

/**
 * حقل البحث الظاهر فعلًا في التبويب الحالي.
 * الاختيار حسب اسم التبويب وحده كان يُركّز حقلًا مخفيًا: قسم AI فيه حقلا بحث
 * (مزوّدون وموديلات) يظهر أحدهما حسب التبويب الفرعي، فيبدو أن المفتاح لا يعمل.
 */
function focusVisibleSearch() {
    const candidates = ['mcpMarketSearch', 'explorerSearchInput', 'searchInput', 'aiProviderSearch', 'aiModelsSearch', 'toolsSearchInput'];
    for (const id of candidates) {
        const el = document.getElementById(id);
        if (el && el.offsetParent !== null) { el.focus(); el.select?.(); return true; }
    }
    return false;
}

/* ====================  التهيئة  ==================== */

document.addEventListener('DOMContentLoaded', async () => {
    const user = await checkAdminAuth();
    if (user) updateAdminUI(user);
    initSidebar();

    // مصدر واحد للتنبيهات في الصفحة كلها — وحدة AI تستخدم نفس الدالة
    window.mcpToast = toast;

    window.mcpAdd = () => openModal();
    window.mcpEdit = (id) => openModal(id);
    window.mcpDelete = handleDelete;
    window.mcpTest = handleTest;
    window.mcpDisconnect = handleDisconnect;
    window.mcpReload = loadServers;
    window.mcpCloseModal = closeModal;
    window.mcpSubmit = submitForm;
        window.mcpServerToggleTool = handleMcpServerToggleTool;

    window.mcpOnTransportChange = onTransportChange;
    window.mcpOnConnectorTypeChange = onConnectorTypeChange;
    window.mcpOnAuthTypeChange = onAuthTypeChange;
    window.mcpConnectOAuth = handleConnectOAuth;
    window.mcpCopyRedirectUri = copyRedirectUri;
    window.mcpOpenTools = openToolsModal;
    window.mcpCloseToolsModal = closeToolsModal;
    window.mcpToggleTool = handleToggleTool;
    window.mcpSyncTools = handleSyncTools;

    // مفاتيح API
    window.mcpAddToken = openApiTokenModal;
    window.mcpRegenToken = handleRegenToken;
    window.mcpToggleToken = handleToggleToken;
    window.mcpDeleteToken = handleDeleteToken;
    window.mcpCopyText = copyText;
    window.mcpToggleTokenSelect = toggleTokenSelect;

    // External Integrations
    window.mcpAddIntegration = openAddIntegrationModal;
    window.mcpEditIntegration = openEditIntegrationModal;
    window.mcpToggleIntegration = handleToggleIntegration;
    window.mcpDeleteIntegration = handleDeleteIntegration;
    window.mcpTestIntegration = handleTestIntegration;

    /**
     * ربط مُحصَّن. كل الأحداث كانت مربوطة بـ getElementById(...).addEventListener
     * مباشرة داخل هذا المعالج الواحد، فأي معرّف مفقود في الـ HTML كان يرمي
     * استثناءً يوقف بقية التهيئة: الصفحة تُرسم لكن نصف أزرارها ميت بلا رسالة.
     * الآن العنصر المفقود يُسجَّل في الكونسول والباقي يكمل عمله.
     */
    const on = (id, event, handler, opts) => {
        const el = document.getElementById(id);
        if (!el) { console.warn(`[mcp] عنصر مفقود في الصفحة: #${id} — تم تخطّي ربط "${event}"`); return null; }
        el.addEventListener(event, handler, opts);
        return el;
    };

    on('addBtn', 'click', () => openModal());
    on('refreshBtn', 'click', loadServers);
    on('testAllServersBtn', 'click', handleTestAllServers);
    on('saveBtn', 'click', submitForm);
    on('filterStatus', 'change', loadServers);
    on('filterTransport', 'change', loadServers);
    on('searchInput', 'input', debounce(loadServers, 400));
    on('fTransport', 'change', onTransportChange);
    on('fAuthType', 'change', onAuthTypeChange);

    on('mcpModal', 'click', (e) => { if (e.target.id === 'mcpModal') closeModal(); });
    on('modalClose', 'click', closeModal);

    on('toolsModal', 'click', (e) => { if (e.target.id === 'toolsModal') closeToolsModal(); });
    on('toolsModalClose', 'click', closeToolsModal);
    on('syncToolsBtn', 'click', handleSyncTools);
    on('testMcpServerBtn', 'click', handleTestMcpServer);
    on('toolsSearchInput', 'input', debounce((e) => {
        toolsSearchQuery = e.target.value;
        renderToolsModal();
    }, 250));

    document.addEventListener('keydown', (e) => {
        // لوحة الأوامر تتكفّل بمفاتيحها بنفسها وتوقف انتشارها
        if (cmdk.isPaletteOpen()) return;

        const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName) || e.target?.isContentEditable;

        if (e.key === 'Escape') {
            const anyModalOpen = !!document.querySelector('.modal-overlay.open');
            if (anyModalOpen) {
                closeModal(); closeToolsModal(); closeApiTokenModal(); closeIntegrationModal();
                document.getElementById('shortcutsModal')?.classList.remove('open');
                aiAdmin.closeAllModals();
            } else if (activeDevTab) {
                showHub();   // لا نغادر القسم إلا إذا لم يكن هناك ما يُغلق أولًا
            }
            return;
        }

        // Ctrl/Cmd+K: لوحة الأوامر. كانت تُدوّر بين التبويبات فقط، وهو أضعف
        // استعمال ممكن لأشهر اختصار في لوحات الإدارة — والتبويبات نفسها صارت
        // نتائج داخل اللوحة، فلم يُفقد شيء.
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            cmdk.open();
            return;
        }

        if (typing) return;

        if (e.key === '/') {
            if (focusVisibleSearch()) e.preventDefault();
        } else if (e.key === '?') {
            e.preventDefault();
            openShortcutsHelp();
        }
    });

    // Developer Center: كروت الـ Hub + شريط التنقّل + ميلان المشهد
    initHub();

    // تبويب فرعي: داخلي (مفاتيح API) / خارجي (التكاملات الخارجية)
    on('apiSubTabInternal', 'click', () => switchApiSubTab('internal'));
    on('apiSubTabExternal', 'click', () => switchApiSubTab('external'));

    // تبويب فرعي: العميل (Marketplace) / الخادم (خوادم مخصّصة) / التطبيقات
    // المتصلة (مدعوم كخادم) داخل قسم "MCP" المدمج
    on('clientSubTabClient', 'click', () => switchClientSubTab('client'));
    on('clientSubTabServer', 'click', () => switchClientSubTab('server'));
    on('clientSubTabApps', 'click', () => switchClientSubTab('apps'));

    // MCP Client Marketplace - أحداث البحث والتصنيفات ومستكشف الأدوات
    on('mcpMarketSearch', 'input', debounce((e) => {
        mcpMarketSearchQuery = e.target.value;
        renderConnectorGrid();
    }, 250));
    on('explorerSearchInput', 'input', debounce((e) => {
        explorerSearchQuery = e.target.value;
        renderToolExplorer();
    }, 250));

    // مفاتيح API - أحداث
    on('addTokenBtn', 'click', openApiTokenModal);
    on('refreshTokensBtn', 'click', loadApiTokensSection);
    on('cancelApiTokenBtn', 'click', closeApiTokenModal);
    on('apiTokenModalClose', 'click', closeApiTokenModal);
    on('confirmCreateApiTokenBtn', 'click', handleCreateApiToken);
    on('closeSecretRevealBtn', 'click', () => {
        document.getElementById('apiSecretRevealModal')?.classList.remove('open');
        const content = document.getElementById('secretRevealContent');
        if (content) content.innerHTML = '';
    });
    on('apiTokenModal', 'click', (e) => { if (e.target.id === 'apiTokenModal') closeApiTokenModal(); });

    // مفاتيح API - فلتر متصل/غير متصل + التحديد المتعدد والحذف الجماعي
    document.querySelectorAll('#tokenFilterPills .filter-pill').forEach((btn) => {
        btn.addEventListener('click', () => setTokenFilter(btn.dataset.tokenfilter));
    });
    on('toggleSelectModeBtn', 'click', () => setTokenSelectMode(true));
    on('cancelSelectModeBtn', 'click', () => setTokenSelectMode(false));
    on('selectAllTokensBtn', 'click', selectAllVisibleTokens);
    on('deselectAllTokensBtn', 'click', deselectAllTokens);
    on('bulkDeleteTokensBtn', 'click', handleBulkDeleteTokens);

    // External Integrations - أحداث
    on('addIntegrationBtn', 'click', openAddIntegrationModal);
    on('refreshIntegrationsBtn', 'click', loadIntegrationsSection);
    on('cancelIntegrationBtn', 'click', closeIntegrationModal);
    on('integrationModalClose', 'click', closeIntegrationModal);
    on('saveIntegrationBtn', 'click', handleSaveIntegration);
    on('integrationProvider', 'change', (e) => renderIntegrationCredentialFields(e.target.value));
    on('defaultAiProviderSelect', 'change', handleSaveDefaultAiProvider);
    on('integrationModal', 'click', (e) => { if (e.target.id === 'integrationModal') closeIntegrationModal(); });

    // قسم AI: أزرار النوافذ المنبثقة تعيش خارج جذر القسم، فتُربط مرة واحدة هنا
    aiAdmin.bindModalControls();

    // إدارة التركيز لكل النوافذ دفعة واحدة (مراقبة الصنف .open بدل تعديل كل موضع فتح)
    modalA11y.init();

    // لوحة الأوامر: الفهرس يُبنى عند كل فتح من الحالة الحيّة
    cmdk.init({ buildIndex: buildPaletteIndex, onOpen: prefetchForPalette });
    on('openPaletteBtn', 'click', () => cmdk.open());

    handleOauthReturn();
    await loadServers();
    mcpClientMarketLoadedOnce = true;
    await loadMcpClientMarketplace();
    updateDevTabCounts();

    // استعادة آخر تبويب كان مفتوحًا (بعد تحميل البيانات حتى لا يومض القسم فارغًا)
    let lastTab = null;
    try { lastTab = localStorage.getItem(DEV_TAB_STORAGE_KEY); } catch { /* تجاهل */ }
    if (lastTab && DEV_SECTION_IDS[lastTab]) switchDevTab(lastTab);
});

