/**
 * company-tickets.js — مسارا التذاكر في لوحة الشركة.
 *
 * مساران مستقلان لا يختلطان:
 *
 *   ① «تذاكري مع مدعوم»  الشركة ↔ مدعوم
 *      tickets.user_id = حساب الشركة نفسه. الشركة تفتح وتتابع وتردّ.
 *      لا يراها عملاء الشركة إطلاقًا.
 *
 *   ② «تذاكر العملاء»     العميل ↔ الشركة
 *      tickets.user_id ∈ المستخدمين التابعين لهذا الحساب. الشركة تقرأ وتردّ
 *      ولا تفتح (التذكرة يفتحها عميلها).
 *
 * الفصل ليس تصفية واجهة: كل صف في كل مسار مقيَّد في القاعدة بـ
 * tickets_select_policy (وتُثبّته tests/sql/company-customer-tickets.test.sql).
 * الواجهة ترسم ما تسمح به القاعدة، ولا تتّكل على إخفاء.
 *
 * المسارَان يشتركان في **نفس** كود العرض عبر المصنع أدناه — لا نسختين من
 * منطق التذاكر — والاختلاف بينهما بيانات: مصدر القراءة، والنصوص، وهل
 * يُسمح بفتح تذكرة جديدة.
 *
 * وكلاهما فوق الوحدات المشتركة القائمة:
 *   tickets-service.js                        القراءة والردّ
 *   assets/js/customer/ticket-view-model.js   المجموعات والعدّ والإجراءات
 *   assets/js/customer/portal-ui.js           حالات التحميل/الفراغ/الخطأ
 */

import {
    fetchUserTickets, fetchMemberTickets, fetchTicketReplies, addTicketReply, reopenTicket, closeTicket,
    fetchTicketAttachments, uploadTicketAttachment, validateTicketAttachmentFile,
    TICKET_ATTACHMENT_ACCEPT, TICKET_ATTACHMENT_HINT
} from '/tickets-service.js';
import {
    TICKET_VIEWS, statusInfo, applyTicketView, countByView, availableActions
} from '/assets/js/customer/ticket-view-model.js';
import { escapeHtml, formatDate, timeAgo, renderState, renderSkeletonLines }
    from '/assets/js/customer/portal-ui.js';
import { ui } from '/ui-service.js';
import { renderTicketIntegrations } from '/assets/js/company/ticket-integrations.js';

/**
 * تعريف كل مسار. الفارق الحقيقي بين المسارين هو `load` — مصدر الصفوف —
 * وباقي الحقول نصوص وسلوك عرض.
 */
export const TICKET_STREAMS = Object.freeze({
    platform: {
        key: 'platform',
        containerId: 'companyTickets',
        title: 'تذاكري مع مدعوم',
        subtitle: 'التذاكر التي فتحتها شركتك لدى فريق مدعوم',
        emptyTitle: 'لا توجد تذاكر مع مدعوم',
        emptyText: 'افتح تذكرة من مركز الدعم عند الحاجة.',
        canCreate: true,
        // ردّي هنا ردّ صاحب التذكرة: محفّز القاعدة يعيد فتحها إن كانت محلولة
        autoTransition: true,
        showsCustomer: false,
        load: fetchUserTickets
    },
    customers: {
        key: 'customers',
        containerId: 'companyCustomerTickets',
        title: 'تذاكر العملاء',
        subtitle: 'التذاكر التي فتحها مستخدمو شركتك — تقرؤها وتردّ عليها',
        emptyTitle: 'لا توجد تذاكر من عملائك',
        emptyText: 'ستظهر هنا التذاكر التي يفتحها المستخدمون التابعون لشركتك.',
        canCreate: false,
        // الشركة لا تملك UPDATE على تذكرة عميلها عمدًا (منحه كان سيسمح
        // بتغيير user_id وتحويل مسار التذكرة)، فلا نحاول تغيير الحالة.
        autoTransition: false,
        // اسم العميل يظهر في القائمة: بدونه المسار غير مفهوم
        showsCustomer: true,
        load: fetchMemberTickets
    },
    // 095 (D8): بوابة عملاء الشركة — العميل يرى تذاكره هو مع شركته، ويفتح جديدة ويردّ
    // ويغلق ويعيد الفتح. القراءة هي نفسها fetchUserTickets (tickets.user_id = أنا)،
    // والقاعدة تحصر الصفوف فيه (tickets_select_policy).
    portal: {
        key: 'portal',
        containerId: 'portalTickets',
        title: 'تذاكري',
        subtitle: 'طلبات الدعم التي فتحتها لدى الشركة',
        emptyTitle: 'لا توجد تذاكر بعد',
        emptyText: 'افتح تذكرة عندما تحتاج مساعدة من فريق الشركة.',
        canCreate: true,
        autoTransition: true,
        showsCustomer: false,
        otherLabel: 'فريق الشركة',
        load: fetchUserTickets
    }
});

/**
 * ينشئ قسم تذاكر لمسار واحد. الحالة محصورة داخل المصنع، فالمساران لا
 * يتشاركان أي متغيّر — وده اللي بيمنع اختلاطهما في الواجهة.
 */
export function createTicketStream(stream, { userId, onNewTicket, keep = null } = {}) {
    const spec = TICKET_STREAMS[stream];
    if (!spec) throw new Error(`مسار تذاكر غير معروف: ${stream}`);

    let tickets = [];
    // 098: مصدر بديل (تذاكر نطاق الشركة للفريق) وأدوات الفريق (الحالة والإسناد) — configure() بعد قراءة الصلاحيات
    let source = null;
    let team = null;
    // 097: الصفوف تحمل نطاقها؛ المسار يعرض ما يخصه فقط (القاعدة تحرس الرؤية نفسها)
    const loadRows = async () => (((await (source || spec.load)()) || []).filter(t => (keep ? keep(t) : true)));
    let activeView = 'all';
    let searchTerm = '';
    let openTicketId = null;

    const el = (id) => document.getElementById(id);
    const container = () => el(spec.containerId);
    const uid = (suffix) => `${spec.key}Ticket${suffix}`;

    /**
     * هل يظهر منتقي المرفقات؟ بلا وضع فريق (مالك الشركة/عميل البوابة) الردّ
     * نفسه متاح أصلًا فيظهر معه. في وضع فريق 098 لا يظهر إلا بصلاحية
     * tickets.reply صراحة (team.canReply) — غيابها = لا منتقي (fail-closed)،
     * والقاعدة تنفّذ الصلاحية عند الرفع في كل الأحوال.
     */
    const canAttach = () => !team || team.canReply === true;

    /**
     * هل يظهر نموذج الرد نفسه؟ في وضع فريق 098 الرد العلني يشترط
     * tickets.reply (مع العرض قبلها في القاعدة) — صاحب العرض فقط
     * (view/view_assigned بلا reply) لا يرى نموذجًا سيُرفض عند إرساله،
     * بل تنبيهًا صريحًا. خارج وضع الفريق (مالك/بوابة) كما كان.
     * الإخفاء تجربة استخدام؛ الإنفاذ في RLS عند الرد والرفع معًا.
     */
    const canReplyForm = () => !team || team.canReply === true;

    /** يرجع true عند نجاح القراءة فقط — ملخّص النظرة العامة لا يعرض أصفارًا لقراءة فشلت. */
    async function load({ focusTicketId = null, search = null } = {}) {
        const box = container();
        if (!box) return false;
        if (search !== null) searchTerm = search;
        renderSkeletonLines(box, 4);

        try {
            tickets = await loadRows();
        } catch (err) {
            console.error(`[CompanyTickets:${spec.key}]`, err?.message || err);
            renderState(box, {
                variant: 'error',
                title: 'تعذّر تحميل التذاكر',
                text: 'تحقق من اتصالك ثم أعد المحاولة.',
                action: { label: 'إعادة المحاولة', retry: spec.key, variant: 'btn-primary' }
            });
            return false;
        }

        if (focusTicketId) openTicketId = focusTicketId;
        render();
        return true;
    }

    /** فتح تذكرة بعينها — يستدعيها موجّه الإشعارات. */
    async function open(ticketId) {
        openTicketId = ticketId;
        if (!tickets.length) { await load({ focusTicketId: ticketId }); return; }
        render();
    }

    /** هل هذه التذكرة ضمن هذا المسار؟ يمنع فتح تذكرة مسار في قسم الآخر. */
    function has(ticketId) {
        return tickets.some(t => String(t.id) === String(ticketId));
    }

    function render() {
        const box = container();
        if (!box) return;

        const counts = countByView(tickets, userId);
        const visible = applyTicketView(tickets, { view: activeView, search: searchTerm, userId });

        box.innerHTML = `
            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">${escapeHtml(spec.title)}</h2>
                        <p class="panel-subtitle">${escapeHtml(spec.subtitle)}</p>
                    </div>
                    ${spec.canCreate
                        ? '<button type="button" class="panel-link" data-stream-action="new">فتح تذكرة جديدة</button>'
                        : ''}
                </div>

                <div class="view-tabs" role="tablist">
                    ${TICKET_VIEWS.map(view => `
                        <button type="button" role="tab" class="view-tab"
                                aria-selected="${view.key === activeView}"
                                data-stream-view="${escapeHtml(view.key)}" title="${escapeHtml(view.hint)}">
                            ${escapeHtml(view.label)}
                            <span class="view-tab-count">${counts[view.key] || 0}</span>
                        </button>`).join('')}
                </div>

                <div class="form-field">
                    <label class="visually-hidden" for="${uid('Search')}">ابحث في التذاكر</label>
                    <input type="search" id="${uid('Search')}" class="form-control"
                           placeholder="ابحث بالعنوان أو رقم التذكرة…" value="${escapeHtml(searchTerm)}">
                </div>

                <div id="${uid('List')}"></div>
            </section>

            <section class="panel" id="${uid('Detail')}" ${openTicketId ? '' : 'hidden'}>
                <div id="${uid('DetailBody')}"></div>
            </section>`;

        renderList(visible);
        wire();
        if (openTicketId) renderDetail(openTicketId);
    }

    function renderList(visible) {
        const list = el(uid('List'));
        if (!list) return;

        if (!visible.length) {
            renderState(list, {
                variant: 'empty',
                title: searchTerm ? 'لا توجد تذاكر مطابقة' : spec.emptyTitle,
                text: searchTerm ? 'جرّب كلمة أخرى أو رقم التذكرة.' : spec.emptyText,
                action: (!searchTerm && spec.canCreate)
                    ? { label: 'فتح تذكرة', act: 'new-ticket', variant: 'btn-primary' }
                    : null
            });
            return;
        }

        list.innerHTML = `
            <ul class="company-sub-list">
                ${visible.map(ticket => {
                    const info = statusInfo(ticket.status);
                    const actions = availableActions(ticket, { userId });
                    const customer = spec.showsCustomer
                        ? (ticket.profiles?.full_name || ticket.profiles?.email || 'عميل')
                        : null;
                    return `
                    <li class="company-sub is-clickable" data-stream-ticket="${escapeHtml(ticket.id)}" tabindex="0" role="button">
                        <div class="company-sub-main">
                            <p class="company-sub-plan">#${escapeHtml(String(ticket.ticket_number ?? '—'))} — ${escapeHtml(ticket.title || 'بلا عنوان')}</p>
                            <p class="company-sub-dates">
                                ${customer ? `${escapeHtml(customer)} · ` : ''}${escapeHtml(formatDate(ticket.created_at))}
                                · آخر تحديث ${escapeHtml(timeAgo(ticket.last_updated_at || ticket.created_at))}
                            </p>
                        </div>
                        <div class="company-sub-side">
                            ${(spec.canCreate && actions.needsReply)
                                ? '<span class="pill status-tone-warning">بانتظار ردّك</span>' : ''}
                            <span class="pill ${escapeHtml(info.pill)}">${escapeHtml(info.label)}</span>
                        </div>
                    </li>`;
                }).join('')}
            </ul>`;
    }

    /** تحديث تبويبات العرض وأعدادها في مكانها — بلا إعادة بناء حقل البحث فيحافظ على التركيز. */
    function refreshTabs() {
        const box = container();
        if (!box) return;
        const counts = countByView(tickets, userId);
        box.querySelectorAll('[data-stream-view]').forEach(btn => {
            const key = btn.getAttribute('data-stream-view');
            btn.setAttribute('aria-selected', String(key === activeView));
            const count = btn.querySelector('.view-tab-count');
            if (count) count.textContent = String(counts[key] || 0);
        });
    }

    async function renderDetail(ticketId) {
        const ticket = tickets.find(t => String(t.id) === String(ticketId));
        const panel = el(uid('Detail'));
        const body = el(uid('DetailBody'));
        if (!ticket || !panel || !body) return;

        panel.hidden = false;
        const info = statusInfo(ticket.status);
        const actions = availableActions(ticket, { userId });

        // الردّ متاح على أي حالة، ولا يغيّرها. تغيير الحالة إجراءان صريحان.
        const customer = spec.showsCustomer
            ? (ticket.profiles?.full_name || ticket.profiles?.email || 'عميل')
            : null;

        body.innerHTML = `
            <div class="panel-header">
                <div>
                    <h2 class="panel-title">#${escapeHtml(String(ticket.ticket_number ?? '—'))} — ${escapeHtml(ticket.title || '')}</h2>
                    <p class="panel-subtitle">
                        <span class="pill ${escapeHtml(info.pill)}">${escapeHtml(info.label)}</span>
                        ${customer ? ` · العميل: ${escapeHtml(customer)}` : ''}
                        · فُتحت ${escapeHtml(formatDate(ticket.created_at))}
                    </p>
                </div>
                <button type="button" class="panel-link" data-stream-action="collapse">إغلاق التفاصيل</button>
            </div>

            <p class="company-notice">${escapeHtml(ticket.description || '')}</p>

            ${spec.showsCustomer ? `<div id="${uid('Integrations')}" hidden></div>` : ''}

            <div id="${uid('Replies')}"></div>

            <div id="${uid('Attachments')}"></div>

            ${canReplyForm() ? `
            <form id="${uid('ReplyForm')}" class="company-form">
                <div class="form-field is-full">
                    <label for="${uid('ReplyText')}">${spec.canCreate ? 'إضافة ردّ' : 'الردّ على العميل'}</label>
                    <textarea id="${uid('ReplyText')}" class="form-control" rows="3" required></textarea>
                    ${info.closed ? `
                    <p class="panel-subtitle">
                        التذكرة مغلقة. الردّ يُسجَّل ولا يعيد فتحها — استخدم زرّ «إعادة الفتح» لذلك.
                    </p>` : ''}
                    <p class="field-error" id="${uid('ReplyError')}" hidden></p>
                </div>

                ${canAttach() ? `
                <div class="form-field is-full">
                    <label for="${uid('AttachFiles')}">إرفاق ملفات مع الردّ (اختياري)</label>
                    <input type="file" id="${uid('AttachFiles')}" class="form-control" multiple
                           accept="${escapeHtml(TICKET_ATTACHMENT_ACCEPT)}">
                    <p class="panel-subtitle">${escapeHtml(TICKET_ATTACHMENT_HINT)}</p>
                    <p class="panel-subtitle" id="${uid('AttachStatus')}" role="status" aria-live="polite" hidden></p>
                </div>` : ''}

                <p class="field-error" id="${uid('StatusError')}" role="alert" hidden></p>

                <div class="company-form-actions">
                    <button type="submit" class="btn btn-primary" id="${uid('ReplyBtn')}">إرسال الردّ</button>
                    ${!team && actions.canReopen ? `
                    <button type="button" class="btn btn-secondary" id="${uid('ReopenBtn')}">إعادة الفتح</button>` : ''}
                    ${!team && actions.canClose ? `
                    <button type="button" class="btn btn-secondary" id="${uid('CloseBtn')}">إغلاق التذكرة</button>` : ''}
                </div>
            </form>` : `
            <p class="company-notice" id="${uid('ReplyViewOnly')}" role="status">
                صلاحيتك على هذه التذكرة للعرض فقط — لا يمكنك الرد عليها أو إرفاق ملفات بها.
            </p>`}
            ${team ? teamControlsHtml(ticket) : ''}`;

        await Promise.all([renderReplies(ticketId), renderAttachments(ticketId)]);
        // سياق ووكومرس/سلة/دفترة لتذاكر العملاء فقط؛ القاعدة تقرر من يراه
        if (spec.showsCustomer) renderTicketIntegrations(el(uid('Integrations')), ticketId);
        el(uid('ReplyForm'))?.addEventListener('submit', (e) => onReply(e, ticketId));
        el(uid('ReopenBtn'))?.addEventListener('click', () => onStatusAction(ticketId, 'reopen'));
        el(uid('CloseBtn'))?.addEventListener('click', () => onStatusAction(ticketId, 'close'));
        el(uid('TeamStatus'))?.addEventListener('change', (e) => onTeamChange(ticketId, 'status', e.target));
        el(uid('TeamAssign'))?.addEventListener('change', (e) => onTeamChange(ticketId, 'assign', e.target));
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    /** 098: أدوات الفريق — الحالة والإسناد بحسب الصلاحية (القاعدة تقرر عند التنفيذ). */
    function teamControlsHtml(ticket) {
        if (!team.canStatus && !team.canAssign) return '';
        return `
            <div class="company-form company-team-controls">
                ${team.canStatus ? `
                <label class="form-field">
                    <span>الحالة</span>
                    <select id="${uid('TeamStatus')}" class="form-control">
                        ${team.statusOptions.map(o => `
                        <option value="${escapeHtml(o.value)}"${o.value === ticket.status ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
                    </select>
                </label>` : ''}
                ${team.canAssign ? `
                <label class="form-field">
                    <span>مسندة إلى</span>
                    <select id="${uid('TeamAssign')}" class="form-control">
                        <option value="">بلا إسناد</option>
                        ${team.assignees.map(a => `
                        <option value="${escapeHtml(a.id)}"${String(a.id) === String(ticket.assigned_to || '') ? ' selected' : ''}>${escapeHtml(a.name)}</option>`).join('')}
                    </select>
                </label>` : ''}
                <p class="field-error" id="${uid('TeamError')}" role="alert" hidden></p>
            </div>`;
    }

    async function onTeamChange(ticketId, kind, select) {
        const error = el(uid('TeamError'));
        if (error) error.hidden = true;
        select.disabled = true;
        try {
            if (kind === 'status') await team.setStatus(ticketId, select.value);
            else await team.assign(ticketId, select.value || null);
            tickets = await loadRows();
            openTicketId = ticketId;
            render();
            ui?.showToast?.(kind === 'status' ? 'تم تحديث الحالة' : 'تم تحديث الإسناد', 'success');
        } catch (err) {
            select.disabled = false;
            if (error) {
                error.textContent = err?.message || 'تعذّر تنفيذ الإجراء. حاول مرة أخرى.';
                error.hidden = false;
            }
        }
    }

    /** حجم ملف بصيغة عربية مقروءة. */
    function attachmentSize(bytes) {
        const size = Number(bytes);
        if (!Number.isFinite(size) || size <= 0) return '';
        if (size < 1024) return `${size} بايت`;
        if (size < 1048576) return `${Math.round(size / 1024)} كيلوبايت`;
        return `${(size / 1048576).toFixed(1)} ميجابايت`;
    }

    /**
     * قائمة مرفقات التذكرة في التفاصيل. الروابط موقّعة قصيرة الأجل من
     * fetchTicketAttachments (وعند فشل التوقيع file_url = null فيظهر الاسم
     * نصًّا بلا رابط — لا رجوع خام أبدًا). لا نرسم رابطًا إلا http(s).
     */
    async function renderAttachments(ticketId) {
        const box = el(uid('Attachments'));
        if (!box) return;

        let attachments = [];
        try {
            attachments = (await fetchTicketAttachments(ticketId)) || [];
        } catch (err) {
            console.error(`[CompanyTickets:${spec.key}] attachments:`, err?.message || err);
            box.innerHTML = `
                <h3 class="panel-title">المرفقات</h3>
                <p class="field-error" role="alert">تعذّر تحميل المرفقات. حدّث الصفحة وحاول مرة أخرى.</p>`;
            return;
        }

        box.innerHTML = `
            <h3 class="panel-title">المرفقات</h3>
            ${attachments.length ? `
            <ul class="company-sub-list">
                ${attachments.map(a => {
                    const url = typeof a.file_url === 'string' && /^https?:\/\//i.test(a.file_url)
                        ? a.file_url : null;
                    const name = escapeHtml(a.file_name || 'ملف');
                    const meta = [attachmentSize(a.file_size), formatDate(a.created_at)]
                        .filter(Boolean).join(' · ');
                    return `
                    <li class="company-sub">
                        <div class="company-sub-main">
                            <p class="company-sub-plan">${url
                                ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${name}</a>`
                                : name}</p>
                            ${meta ? `<p class="company-sub-dates">${escapeHtml(meta)}</p>` : ''}
                        </div>
                    </li>`;
                }).join('')}
            </ul>` : '<p class="panel-subtitle">لا مرفقات على هذه التذكرة بعد.</p>'}`;
    }

    async function renderReplies(ticketId) {
        const box = el(uid('Replies'));
        if (!box) return;
        renderSkeletonLines(box, 2);

        let replies = [];
        try {
            replies = (await fetchTicketReplies(ticketId)) || [];
        } catch (err) {
            console.error(`[CompanyTickets:${spec.key}] replies:`, err?.message || err);
            renderState(box, { variant: 'error', title: 'تعذّر تحميل الردود', text: '' });
            return;
        }

        // الردود الداخلية محجوبة في القاعدة (الترحيل 033) — الفلترة هنا
        // احتياط عرض لا حماية.
        const visible = replies.filter(r => !r.is_internal);

        if (!visible.length) {
            renderState(box, { variant: 'empty', title: 'لا توجد ردود بعد', text: '' });
            return;
        }

        const ticket = tickets.find(t => String(t.id) === String(ticketId));
        box.innerHTML = `
            <div class="activity-timeline">
                ${visible.map(reply => `
                    <div class="activity-item">
                        <div>
                            <div class="activity-text">
                                <strong>${escapeHtml(authorLabel(reply, ticket))}</strong>
                                — ${escapeHtml(reply.message || '')}
                            </div>
                            <div class="activity-time">${escapeHtml(timeAgo(reply.created_at))}</div>
                        </div>
                    </div>`).join('')}
            </div>`;
    }

    /** من كتب الردّ، بمنطق المسار: في مسار العملاء «أنت» تعني الشركة. */
    function authorLabel(reply, ticket) {
        if (reply.user_id === userId) return 'أنت';
        if (spec.showsCustomer && ticket && reply.user_id === ticket.user_id) return 'العميل';
        return spec.otherLabel || 'فريق مدعوم';
    }

    async function onReply(event, ticketId) {
        event.preventDefault();
        // دفاع إضافي: النموذج مخفي أصلًا عن صاحب العرض فقط، ولو وصل
        // حدث إرسال بأي طريق فلا ردّ ولا رفع بلا tickets.reply.
        if (!canReplyForm()) return;
        const input = el(uid('ReplyText'));
        const error = el(uid('ReplyError'));
        const btn = el(uid('ReplyBtn'));
        const fileInput = canAttach() ? el(uid('AttachFiles')) : null;
        const attachStatus = el(uid('AttachStatus'));
        const files = fileInput ? [...(fileInput.files || [])] : [];
        const message = input.value.trim();

        error.hidden = true;
        if (attachStatus) attachStatus.hidden = true;
        if (message.length < 2) {
            error.textContent = 'اكتب ردًّا أولًا';
            error.hidden = false;
            return;
        }

        // فحص الملفات قبل إنشاء الرد: ملف مرفوض الحجم/النوع يوقف الإرسال
        // كله برسالة عربية، فلا يُحفظ ردّ ثم يفاجأ المستخدم بفشل مرفقاته
        // ولا يضطر لإعادة إرسال الرد نفسه.
        for (const file of files) {
            try {
                validateTicketAttachmentFile(file);
            } catch (err) {
                error.textContent = err?.message || 'أحد الملفات المختارة غير صالح.';
                error.hidden = false;
                return;
            }
        }

        const original = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'جارٍ الإرسال…';

        try {
            const reply = await addTicketReply(ticketId, message, false, { autoTransition: spec.autoTransition });
            input.value = '';

            // الرفع بعد الرد ومرتبط به (reply_id) وبمسار عمق 3 يوافق
            // سياسة 098 لفريق الشركة (و030 لغيره). متسلسل حتى يكون
            // التقدّم والخطأ لكل ملف واضحين باسمه.
            const failures = [];
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                if (attachStatus) {
                    attachStatus.textContent = `جارٍ رفع الملف ${i + 1} من ${files.length}: «${file.name}»…`;
                    attachStatus.hidden = false;
                }
                btn.textContent = `جارٍ رفع المرفقات (${i + 1}/${files.length})…`;
                try {
                    await uploadTicketAttachment(ticketId, file, reply?.id || null, { companyPath: true });
                } catch (err) {
                    failures.push(`تعذّر رفع «${file.name}»: ${err?.message || 'حاول مرة أخرى.'}`);
                }
            }

            // الحالة قد تتغيّر بالردّ (إعادة فتح)، فنعيد القراءة من المصدر
            tickets = await loadRows();
            render();

            if (failures.length) {
                // الردّ حُفظ فعلًا — نقول ذلك صراحة ونسمّي كل ملف فشل،
                // في موضعه بعد إعادة الرسم حتى لا تضيع الرسالة.
                const status = el(uid('AttachStatus'));
                const text = `تم إرسال الردّ، لكن ${failures.length} من ${files.length} مرفق لم يُرفع. ${failures.join(' ')}`;
                if (status) {
                    status.textContent = text;
                    status.hidden = false;
                }
                ui?.showToast?.(text, 'error');
            } else if (files.length) {
                ui?.showToast?.(`تم إرسال الردّ ورفع ${files.length} مرفق.`, 'success');
            }
        } catch (err) {
            // الفشل يظل رسالة في مكانه — بلا أي تحويل
            error.textContent = err?.message || 'تعذّر إرسال الردّ. حاول مرة أخرى.';
            error.hidden = false;
        } finally {
            btn.disabled = false;
            btn.textContent = original;
        }
    }

    /**
     * تغيير الحالة: إجراء صريح بتأكيد. لا يمرّ بالردّ ولا يتأثر به.
     * القرار الفعلي في القاعدة (reopen/close_ticket_in_my_scope)؛ لو رفضت،
     * الرسالة تُعرض في مكانها بلا أي تنقّل.
     */
    async function onStatusAction(ticketId, action) {
        const meta = action === 'reopen'
            ? {
                run: reopenTicket,
                title: 'إعادة فتح التذكرة؟',
                body: 'ستعود التذكرة إلى الحالة «مفتوحة» وتظهر مجددًا لدى الجهة المسؤولة.',
                confirmLabel: 'إعادة الفتح',
                done: 'تم إعادة فتح التذكرة'
              }
            : {
                run: closeTicket,
                title: 'إغلاق التذكرة؟',
                body: 'ستُعلَّم كـ«تم الحل». يمكن إعادة فتحها لاحقًا بزرّ «إعادة الفتح».',
                confirmLabel: 'إغلاق التذكرة',
                done: 'تم إغلاق التذكرة'
              };

        const confirmed = await confirmAction(meta);
        if (!confirmed) return;

        const btn = el(uid(action === 'reopen' ? 'ReopenBtn' : 'CloseBtn'));
        const error = el(uid('StatusError'));
        const original = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'جارٍ التنفيذ…'; }
        if (error) error.hidden = true;

        try {
            await meta.run(ticketId);
            tickets = await loadRows();
            render();
            ui?.showToast?.(meta.done, 'success');
        } catch (err) {
            if (btn) { btn.disabled = false; btn.textContent = original; }
            if (error) {
                error.textContent = err?.message || 'تعذّر تنفيذ الإجراء. حاول مرة أخرى.';
                error.hidden = false;
            }
        }
    }

    /** تأكيد الإجراءات الحساسة. يستخدم حوار المنصة إن وُجد. */
    async function confirmAction({ title, body, confirmLabel }) {
        if (typeof ui?.showConfirm === 'function') {
            return ui.showConfirm(title, body, { confirmLabel, cancelLabel: 'تراجع', type: 'info' });
        }
        return window.confirm(`${title}\n\n${body}`);
    }

    function wire() {
        const box = container();
        if (!box) return;

        box.querySelectorAll('[data-stream-view]').forEach(btn => {
            btn.addEventListener('click', () => {
                activeView = btn.getAttribute('data-stream-view');
                // القائمة فقط — لا يُعاد بناء حقل البحث فيضيع تركيز المستخدم
                refreshTabs();
                renderList(applyTicketView(tickets, { view: activeView, search: searchTerm, userId }));
                bindRows();
                // زر «فتح تذكرة» في حالة القائمة الفارغة يُربط هنا لأن wire() لا يُعاد تشغيله
                box.querySelector('[data-action="new-ticket"]')?.addEventListener('click', () => onNewTicket?.());
            });
        });

        const search = el(uid('Search'));
        search?.addEventListener('input', () => {
            searchTerm = search.value;
            renderList(applyTicketView(tickets, { view: activeView, search: searchTerm, userId }));
            bindRows();
        });

        box.querySelector('[data-stream-action="collapse"]')?.addEventListener('click', () => {
            openTicketId = null;
            render();
        });

        box.querySelectorAll('[data-stream-action="new"], [data-action="new-ticket"]').forEach(btn => {
            btn.addEventListener('click', () => onNewTicket?.());
        });

        bindRows();
    }

    function bindRows() {
        const box = container();
        box?.querySelectorAll('[data-stream-ticket]').forEach(row => {
            const openRow = () => {
                openTicketId = row.getAttribute('data-stream-ticket');
                render();
            };
            row.addEventListener('click', openRow);
            row.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRow(); }
            });
        });
    }

    // rows() تسمح للتقارير بقراءة نفس الصفوف المعروضة، بلا جلب ثانٍ
    /**
     * 098: مصدر الصفوف وأدوات الفريق بعد قراءة الصلاحيات من القاعدة.
     * team.canReply يعكس صلاحية tickets.reply: بدونه لا يظهر منتقي
     * المرفقات لأعضاء الفريق (انظر canAttach).
     */
    function configure({ load: loader = null, team: teamTools = null } = {}) {
        source = loader;
        team = teamTools;
    }

    return { key: spec.key, load, open, has, configure, rows: () => tickets.slice() };
}
