import { supabase } from '/api-config.js';
import { checkAdminAuth, updateAdminUI } from './auth.js';
import { initSidebar } from './sidebar.js';
import { fetchTicketStats, subscribeToTickets, subscribeToTicketReplies, updateTicketStatus, addTicketReply, fetchTicketReplies, closeTicketWithComment } from '/tickets-service.js';
import { impersonateUser } from './admin-utils.js';

// تهريب سياقي لكل حقل يتحكم فيه العميل قبل حقنه في innerHTML
// (نصًا وسمةً): يهرب & < > " ' ويتعامل مع null/undefined.
function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// سياسة URL صورة التذكرة R-7أ قبل إسنادها إلى src/href عبر خاصية DOM
// (لذلك لا تُهرَّب HTML هنا؛ الناتج مطبّع): تخزين Supabase أو فاتورة
// قديمة أو مسار داخلي فقط — التفاصيل في جسم الدالة.
function sanitizeUrl(url) {
    // R-7أ: مرفقات/صور التذاكر: المصادر المثبتة روابط Supabase Storage موقّعة/عامة
    // (tickets-service/storage-urls) ورابط فاتورة قديم mad3oom.com/.online/invoice.html
    // (migrations 005/051) ومسار داخلي. لا أي مضيف https بعد اليوم.
    // العقد: ناتج مطبّع (percent-encoded، بلا اقتباس/مسافة/زاوية) يُسند كخاصية
    // src/href فقط، لا يُحقن داخل HTML؛ التطبيع يجعله آمنًا حتى عند الإسناد.
    // أي مضيف آخر أو مخطط آخر أو userinfo أو منفذ غير قياسي يُرفض؛
    // //host خارجي صريح لا داخلي فيُرقّى https ويخضع لنفس القائمة،
    // وhttp يُرقّى https (لا مصدر http مشروع مثبت)، والشرطة العكسية
    // والمسافة والاقتباس مرفوضة في أي موضع فلا تجاوز /\evil.
    if (!url || typeof url !== 'string') return '';
    const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!cleaned || /[\s\\"'<>`]/.test(cleaned)) return '';
    if ((cleaned.startsWith('/') && !cleaned.startsWith('//')) || cleaned.startsWith('./')) {
        return cleaned; // مسار داخلي على نفس الأصل
    }
    let parsed;
    try {
        parsed = new URL(cleaned.startsWith('//') ? `https:${cleaned}` : cleaned);
    } catch { return ''; }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
        || parsed.username || parsed.password || parsed.port) return '';
    const isStorage = parsed.hostname === 'srnelrdpqkcntbgudyto.supabase.co'
        && parsed.pathname.startsWith('/storage/v1/object/');
    const isInvoice = (parsed.hostname === 'mad3oom.com' || parsed.hostname === 'mad3oom.online')
        && parsed.pathname === '/invoice.html';
    if (!isStorage && !isInvoice) return '';
    parsed.protocol = 'https:';
    return parsed.href;
}

let user = null;
let currentTicketId = null;
let repliesSubscription = null;

async function init() {
    initSidebar();
    user = await checkAdminAuth();
    if (!user) return;

    updateAdminUI(user);
    renderKpis(null);
    renderTickets();
    subscribeToTickets(() => renderTickets());
    setupModalEvents();
}

async function renderTickets() {
    const body = document.getElementById('admTicketsBody');
    if (!body) return;

    const { data: tickets } = await supabase
        .from('tickets')
        .select('*, profiles(full_name, email)')
        .order('created_at', { ascending: false })
        .limit(10); 

    body.innerHTML = tickets?.map(t => {
        // قائمة سماح لجزء الـclass: أي حالة خارج المعروفة تصبح unknown
        const statusClass = ['open', 'in-progress', 'resolved'].includes(t.status) ? t.status : 'unknown';
        return `
        <tr>
            <td>${escapeHtml(t.profiles?.full_name || 'مستخدم')}</td>
            <td>${escapeHtml(t.title)}</td>
            <td><span class="status-badge status-${statusClass}">${escapeHtml(t.status)}</span></td>
            <td>${new Date(t.created_at).toLocaleDateString('ar-EG')}</td>
            <td><button class="btn btn-primary btn-sm view-ticket-btn" data-id="${escapeHtml(t.id)}">عرض</button></td>
        </tr>
    `; }).join('') || '<tr><td colspan="5">لا توجد تذاكر</td></tr>';

    document.querySelectorAll('.view-ticket-btn').forEach(btn => {
        btn.onclick = () => openTicketModal(btn.dataset.id);
    });
    
    const stats = await fetchTicketStats();
    renderKpis(stats);
}

// بطاقات KPI بالنموذج المعتمد (Mad3oomStats، SVG فقط) من نفس عدّادات
// fetchTicketStats؛ معدل الحل نسبة حقيقية محسوبة منها، و«—» قبل وصول البيانات
// أو عند صفر إجمالي. لا سلسلة زمنية في هذه الصفحة فلا sparkline مختلق.
function renderKpis(stats) {
    const host = document.getElementById('admKpis');
    const S = window.Mad3oomStats;
    if (!host || !S) return;
    const fmt = (v) => stats ? Number(v).toLocaleString('en-US') : '—';
    const rate = stats && stats.total > 0 ? (stats.resolved / stats.total * 100) : null;
    host.innerHTML = [
        { label: 'إجمالي التذاكر', icon: 'ticket', color: '#1d6fe0', value: fmt(stats?.total) },
        { label: 'تذاكر مفتوحة', icon: 'clock', color: '#d97706', value: fmt(stats?.open) },
        { label: 'تذاكر مكتملة', icon: 'check', color: '#16a34a', value: fmt(stats?.resolved) },
        {
            label: 'معدل الحل', icon: 'target', color: '#0d9488',
            value: rate === null ? '—' : (rate % 1 ? rate.toFixed(1) : rate.toFixed(0)),
            unit: rate === null ? '' : '%',
        },
    ].map(c => S.kpiCard(c)).join('');
    // الحفاظ على معرّفات عناصر القيم القديمة على أرقام البطاقات الثلاث الأولى
    ['admTotal', 'admOpen', 'admResolved'].forEach((id, i) => {
        const el = host.querySelectorAll('.md-kpi-value .md-num')[i];
        if (el) el.id = id;
    });
}

async function openTicketModal(ticketId) {
    currentTicketId = ticketId;
    const modal = document.getElementById('ticketModal');
    
    const { data: ticket, error } = await supabase
        .from('tickets')
        .select('*, profiles(full_name, email)')
        .eq('id', ticketId)
        .single();

    if (error || !ticket) {
        alert('خطأ في جلب بيانات التذكرة');
        return;
    }

    document.getElementById('modalTicketTitle').innerText = ticket.title;
    document.getElementById('modalTicketDesc').innerText = ticket.description;
    document.getElementById('modalTicketNumber').innerText = `#${ticket.ticket_number}`;
    document.getElementById('modalTicketUser').innerText = ticket.profiles?.full_name || 'مستخدم';
    document.getElementById('modalTicketEmail').innerText = ticket.profiles?.email || '';
    document.getElementById('modalTicketDate').innerText = new Date(ticket.created_at).toLocaleString('ar-EG');
    
    const statusMap = { 'open': 'مفتوحة', 'in-progress': 'قيد التنفيذ', 'resolved': 'محلولة' };
    const statusEl = document.getElementById('modalTicketStatus');
    statusEl.innerText = statusMap[ticket.status] || ticket.status;
    // قائمة سماح لجزء الـclass: أي حالة خارج المعروفة تصبح unknown
    const statusClass = ['open', 'in-progress', 'resolved'].includes(ticket.status) ? ticket.status : 'unknown';
    statusEl.className = `detail-value status-badge status-${statusClass}`;

    const imgContainer = document.getElementById('modalTicketImageContainer');
    const safeImageUrl = sanitizeUrl(ticket.image_url);
    if (safeImageUrl) {
        imgContainer.style.display = 'block';
        document.getElementById('modalTicketImage').src = safeImageUrl;
        document.getElementById('modalTicketImageLink').href = safeImageUrl;
    } else {
        imgContainer.style.display = 'none';
    }

    document.getElementById('impersonateUserBtn').onclick = () => impersonateUser(ticket.user_id);
    
    const resolveBtn = document.getElementById('resolveTicketBtn');
    if (ticket.status === 'resolved') {
        resolveBtn.innerText = 'إعادة فتح التذكرة';
        resolveBtn.onclick = () => changeStatus('open');
    } else {
        resolveBtn.innerText = 'إغلاق التذكرة (تم الحل)';
        resolveBtn.onclick = () => showCloseModal();
    }

    loadReplies(ticketId);

    if (repliesSubscription) {
        repliesSubscription.unsubscribe();
    }
    repliesSubscription = subscribeToTicketReplies(ticketId, () => {
        loadReplies(ticketId);
    });

    modal.style.display = 'block';
}

async function loadReplies(ticketId) {
    const container = document.getElementById('ticketRepliesList');
    container.innerHTML = '<div style="text-align:center; padding:1rem; color:#999;">جاري تحميل الردود...</div>';
    
    try {
        const replies = await fetchTicketReplies(ticketId);
        if (!replies || replies.length === 0) {
            container.innerHTML = '<div style="text-align:center; padding:1rem; color:#999; font-size:0.8rem;">لا توجد ردود بعد.</div>';
            return;
        }

        container.innerHTML = replies.map(r => {
            const isAdmin = r.profiles?.role === 'admin';
            const typeClass = r.is_internal ? 'reply-internal' : (isAdmin ? 'reply-admin' : 'reply-user');
            const typeLabel = r.is_internal ? '<span class="internal-tag">ملاحظة داخلية</span>' : '';
            
            return `
                <div class="reply-item ${typeClass}">
                    <div class="reply-header">
                        <span style="font-weight:700;">${escapeHtml(r.profiles?.full_name || 'مستخدم')} ${typeLabel}</span>
                        <span>${new Date(r.created_at).toLocaleString('ar-EG', {hour:'2-digit', minute:'2-digit', day:'numeric', month:'short'})}</span>
                    </div>
                    <div class="reply-content">${escapeHtml(r.message)}</div>
                </div>
            `;
        }).join('');
        container.scrollTop = container.scrollHeight;
    } catch (err) {
        container.innerHTML = '<div style="color:red; text-align:center;">فشل تحميل الردود</div>';
    }
}

async function changeStatus(newStatus) {
    if (!currentTicketId) return;
    try {
        await updateTicketStatus(currentTicketId, newStatus);
        openTicketModal(currentTicketId);
        renderTickets();
    } catch (err) {
        alert('فشل تحديث الحالة');
    }
}

function showCloseModal() {
    const closeModal = document.getElementById('closeTicketModal');
    if (closeModal) {
        closeModal.style.display = 'block';
        document.getElementById('closeTicketComment').value = '';
    }
}

async function closeTicket() {
    if (!currentTicketId) return;
    const comment = document.getElementById('closeTicketComment').value.trim();
    try {
        await closeTicketWithComment(currentTicketId, comment);
        document.getElementById('closeTicketModal').style.display = 'none';
        openTicketModal(currentTicketId);
        renderTickets();
    } catch (err) {
        alert('فشل إغلاق التذكرة: ' + err.message);
    }
}

function setupModalEvents() {
    const modal = document.getElementById('ticketModal');
    const closeBtn = document.getElementById('closeModal');
    
    closeBtn.onclick = () => {
        modal.style.display = 'none';
        if (repliesSubscription) repliesSubscription.unsubscribe();
    };
    
    window.onclick = (event) => {
        if (event.target == modal) {
            modal.style.display = 'none';
            if (repliesSubscription) repliesSubscription.unsubscribe();
        }
    };

    document.getElementById('sendPublicReply').onclick = async () => {
        const text = document.getElementById('replyText').value.trim();
        if (!text) return;
        try {
            await addTicketReply(currentTicketId, text, false);
            document.getElementById('replyText').value = '';
            loadReplies(currentTicketId);
            renderTickets();
        } catch (err) {
            alert('فشل إرسال الرد');
        }
    };

    document.getElementById('sendInternalNote').onclick = async () => {
        const text = document.getElementById('replyText').value.trim();
        if (!text) return;
        try {
            await addTicketReply(currentTicketId, text, true);
            document.getElementById('replyText').value = '';
            loadReplies(currentTicketId);
        } catch (err) {
            alert('فشل إضافة الملاحظة');
        }
    };

    const closeTicketModal = document.getElementById('closeTicketModal');
    if (closeTicketModal) {
        document.getElementById('closeCloseTicketModal').onclick = () => closeTicketModal.style.display = 'none';
        document.getElementById('confirmCloseTicket').onclick = closeTicket;
        window.onclick = (event) => {
            if (event.target == closeTicketModal) closeTicketModal.style.display = 'none';
        };
    }
}

// impersonateUser مستوردة من admin-utils.js (تسجيل النشاط + التنقل في نداء
// واحد). كانت هنا نسخة محلية بنفس الاسم — وإعادة تعريف اسم مستورد خطأ
// SyntaxError يُسقط الوحدة كلها، فلم تكن هذه اللوحة تعمل أصلًا.

init();
