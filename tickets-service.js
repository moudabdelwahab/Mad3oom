import { supabase } from './api-config.js';
import { toObjectPath, SIGNED_URL_TTL } from './storage-urls.js';
import { logActivity } from './activity-service.js';
import { trackEmpActivity } from '/assets/js/emp-activity.js';
import { createNotification } from './notifications-service.js';
import { platformAuthority, resetPlatformAuthority } from '/assets/js/platform-authority.js';

// ─── Auth cache ───────────────────────────────────────────────────────────────
// Avoids repeating getUser() on every service call. «هل هو إداري؟» لا يُشتق من profiles.role
// بل من مُسنَدات القاعدة (platform-authority.js) — المالك برتبة platform_owner إداري في سياقه.
let _cachedUser = null;

async function getCurrentUser() {
    if (_cachedUser) return _cachedUser;
    const { data: { user } } = await supabase.auth.getUser();
    _cachedUser = user;
    return user;
}

// Invalidate cache on auth state changes (login / logout)
supabase.auth.onAuthStateChange(() => {
    _cachedUser = null;
    resetPlatformAuthority();
});
// ─────────────────────────────────────────────────────────────────────────────

/**
 * جلب التذاكر
 *
 * بلا ترقيم يرجع مصفوفة كما كان (مسارات العميل تعرض تذاكره هو، وهي
 * محدودة بطبيعتها). مع pagination={page, pageSize} يرجع
 * ‏{tickets, total, page, pageSize}‏ بصفحة واحدة من الخادم بـ .range()
 * وعدد دقيق — ولا يُجلب كل الجدول أبدًا.
 */
export async function fetchUserTickets(filters = {}, pagination = null) {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');

    // is_admin() من القاعدة — نفس شرط RLS على tickets: الأدمن، أو مالك المنصة في سياقه
    const { isAdmin } = await platformAuthority();

    const page = pagination?.page ? Math.max(1, Math.floor(pagination.page)) : null;
    const pageSize = pagination?.pageSize ? Math.max(1, Math.min(100, Math.floor(pagination.pageSize))) : 20;

    let query = supabase
        .from('tickets')
        .select('*, profiles!tickets_user_profile_fk(full_name, email, role), last_updated_by_profile:profiles!tickets_last_updated_by_fkey(full_name)', page ? { count: 'exact' } : undefined)
        .order('created_at', { ascending: false });

    // إذا كان المستخدم عميلاً (أو لا يوجد بروفايل بعد)، نفلتر التذاكر الخاصة به فقط
    // ونستثني التذاكر التي قام بأرشفتها (حذفها من واجهته) بنفسه.
    // الأدمن يرى كل التذاكر دائماً بما فيها المؤرشفة من العميل، للمراجعة والتدقيق.
    if (!isAdmin) {
        query = query.eq('user_id', user.id).eq('archived_by_customer', false);
    }

    if (filters.status && filters.status !== 'all') {
        query = query.eq('status', filters.status);
    }

    if (filters.priority && filters.priority !== 'all') {
        query = query.eq('priority', filters.priority);
    }

    if (filters.search) {
        const term = filters.search.trim();
        const asNumber = Number(term);
        if (term && !Number.isNaN(asNumber) && /^\d+$/.test(term)) {
            query = query.or(`title.ilike.%${term}%,ticket_number.eq.${asNumber}`);
        } else if (term) {
            query = query.ilike('title', `%${term}%`);
        }
    }

    const { data, error, count } = page
        ? await query.range((page - 1) * pageSize, page * pageSize - 1)
        : await query;
    if (error) throw error;
    if (page) return { tickets: data || [], total: count ?? 0, page, pageSize };
    return data;
}

/**
 * تذاكر عملاء الشركة: التذاكر التي فتحها المستخدمون التابعون للحساب الحالي.
 *
 * ده المسار الثاني في لوحة الشركة (العميل ↔ الشركة)، ومنفصل تمامًا عن
 * fetchUserTickets() اللي بترجّع تذاكر الحساب نفسه مع مدعوم. الفصل بين
 * المسارين ليس تصفية واجهة: صفوف كل مسار مقيَّدة في القاعدة بـ
 * tickets_select_policy، فحساب الشركة لا يرى تذاكر شركة أخرى ولا عملاءها
 * مهما عُدِّل الطلب.
 *
 * مع pagination={page, pageSize} يرجع ‏{tickets, total, page, pageSize}‏
 * بصفحة واحدة من الخادم بـ .range()؛ بلا ترقيم يرجع مصفوفة كما كان.
 *
 * @returns {Promise<Array>} تذاكر التابعين، مرتّبة بالأحدث
 */
export async function fetchMemberTickets(pagination = null) {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');

    // التابعون لي وحدهم — profiles_select_policy بتحصر الرؤية في
    // (auth.uid() = id) أو (super_user_id = auth.uid())
    const { data: members, error: membersError } = await supabase
        .from('profiles')
        .select('id, full_name, email')
        .eq('super_user_id', user.id);

    if (membersError) throw membersError;
    if (!members || members.length === 0) return pagination?.page ? { tickets: [], total: 0, page: pagination.page, pageSize: pagination.pageSize || 20 } : [];

    const page = pagination?.page ? Math.max(1, Math.floor(pagination.page)) : null;
    const pageSize = pagination?.pageSize ? Math.max(1, Math.min(100, Math.floor(pagination.pageSize))) : 20;

    let memberQuery = supabase
        .from('tickets')
        .select('*, profiles!tickets_user_profile_fk(full_name, email, role), last_updated_by_profile:profiles!tickets_last_updated_by_fkey(full_name)', page ? { count: 'exact' } : undefined)
        .in('user_id', members.map(m => m.id))
        .order('created_at', { ascending: false });

    const { data, error, count } = page
        ? await memberQuery.range((page - 1) * pageSize, page * pageSize - 1)
        : await memberQuery;

    if (error) throw error;
    if (page) return { tickets: data || [], total: count ?? 0, page, pageSize };
    return data || [];
}

/**
 * إنشاء تذكرة جديدة
 *
 * ملاحظة: الأولوية لم تعد تُحدَّد من قبل العميل. يتم تخزينها بقيمة افتراضية
 * ('medium') عند الإنشاء، والإدارة فقط هي من تُحدّد/تُعدّل الأولوية الفعلية
 * لاحقاً عبر updateTicketPriority أدناه (من لوحة الإدارة).
 *
 * التصنيف (category) يُرسَل وقت الإنشاء فقط. العميل ممنوع من تعديله بعد كده
 * على مستوى قاعدة البيانات (trg_enforce_customer_ticket_update)، فمحاولة
 * تعديله بـUPDATE من واجهة العميل هترفض — الأدمن هو الوحيد اللي يقدر يغيّره
 * لاحقاً من لوحة الإدارة. القيم هنا نفس قيم فلتر التصنيف في admin/tickets.html.
 */
const TICKET_CATEGORIES = ['whatsapp', 'tickets', 'subscription', 'login', 'other'];

export async function createTicket({ title, description, priority, category = null, image_url = null }) {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');

    // التحقق من صحة المدخلات
    if (!title || !title.trim()) throw new Error('عنوان التذكرة مطلوب');
    if (!description || !description.trim()) throw new Error('وصف المشكلة مطلوب');

    // الأولوية أصبحت اختيارية من واجهة العميل: نستخدم قيمة افتراضية
    // إن لم تُرسَل قيمة صحيحة، بدلاً من رفض إنشاء التذكرة.
    const validPriorities = ['low', 'medium', 'high'];
    const finalPriority = validPriorities.includes(priority) ? priority : 'medium';

    const finalCategory = TICKET_CATEGORIES.includes(category) ? category : null;

    const { data, error } = await supabase
        .from('tickets')
        .insert({
            user_id: user.id,
            title: title.trim(),
            description: description.trim(),
            priority: finalPriority,
            ...(finalCategory ? { category: finalCategory } : {}),
            image_url,
            status: 'open'
        })
        .select()
        .single();

    if (error) {
        console.error('Error creating ticket:', error);
        throw new Error(error.message || 'فشل إنشاء التذكرة');
    }

    // محفظة التذاكر في الشريط العلوي تسمع الحدث وتحدّث الرصيد فورًا.
    try { window.dispatchEvent(new CustomEvent('mad3oom:tickets-changed')); } catch { /* بيئة بلا window */ }

    // إشعار للأدمن فقط عند إنشاء تذكرة جديدة من قبل العميل
    const { data: admins } = await supabase.from('profiles').select('id').eq('role', 'admin');
    if (admins) {
        for (const admin of admins) {
            await createNotification({
                userId: admin.id,
                title: 'تذكرة دعم جديدة',
                message: `قام العميل بفتح تذكرة جديدة: ${title}`,
                type: 'info',
                link: `admin/tickets.html?ticket=${data.id}`
            });
        }
    }

    await logActivity('ticket_create', { ticket_id: data.id });
    // نشاط موظف (emp_ops) — best-effort، وبلا أثر إن لم تكن الصفحة مهيأة.
    trackEmpActivity('ticket_open', { entityType: 'ticket', entityId: data.id });
    
    console.log('Ticket created successfully:', data.id);
    return data;
}

/**
 * جلب إحصائيات التذاكر
 */
export async function fetchTicketStats() {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');

    // is_admin() من القاعدة — نفس شرط RLS على tickets: الأدمن، أو مالك المنصة في سياقه
    const { isAdmin } = await platformAuthority();

    // عدّادات فقط (count دقيق بلا صفوف) — لا يُجلب الجدول كاملًا.
    // «المغلقة» حالة مستقلة (closed) لا مرادف لـ resolved.
    async function countByStatus(status) {
        let q = supabase.from('tickets').select('id', { count: 'exact', head: true });
        if (!isAdmin) q = q.eq('user_id', user.id).eq('archived_by_customer', false);
        if (status) q = q.eq('status', status);
        const { count, error } = await q;
        if (error) throw error;
        return count ?? 0;
    }

    const [total, open, inProgress, resolved, closed] = await Promise.all([
        countByStatus(null),
        countByStatus('open'),
        countByStatus('in-progress'),
        countByStatus('resolved'),
        countByStatus('closed'),
    ]);

    return { total, open, inProgress, resolved, closed };
}

/**
 * تحديث حالة التذكرة
 *
 * نتحقق من البيانات المُرجعة فعلياً (وليس فقط من غياب الخطأ)، لأن RLS
 * قد يرفض التحديث بصمت (error = null مع 0 صفوف متأثرة) لو الأدمن الحالي
 * خسر صلاحيته في نفس الجلسة أو لو التذكرة غير موجودة. الاعتماد على غياب
 * الخطأ فقط هنا قد يؤدي لإرسال إشعار "تم تغيير الحالة" بينما الحالة
 * الفعلية في قاعدة البيانات لم تتغير.
 *
 * كمان بنسجل last_updated_by/last_updated_at بهوية الموظف اللي نفّذ
 * التعديل، عشان يظهر اسمه في لوحة الإدارة (تتبع أي تعديل يتم على التذكرة).
 */
export async function updateTicketStatus(ticketId, status) {
    const currentUser = await getCurrentUser();

    const { data: updated, error } = await supabase
        .from('tickets')
        .update({
            status,
            last_updated_by: currentUser ? currentUser.id : null,
            last_updated_at: new Date().toISOString()
        })
        .eq('id', ticketId)
        .select('id')
        .maybeSingle();

    if (error) throw error;

    if (!updated) {
        throw new Error('لم يتم تحديث حالة التذكرة. قد لا تملك صلاحية هذا الإجراء أو أن التذكرة غير موجودة.');
    }

    // جلب بيانات التذكرة لإرسال إشعار للعميل
    //
    // ملاحظة مهمة (تم إصلاحها): كان هنا منطق قديم بيطابق عنوان التذكرة نصياً
    // (كلمات زي "شراء"/"اشتراك"/"واتساب") ولو لقى تطابق وكانت الحالة الجديدة
    // "resolved"، كان بينادي confirmPurchaseTicket() تلقائياً — حتى لو
    // التذكرة دي مش طلب اشتراك أصلاً (مثلاً تذكرة دعم عادية عنوانها "مشكلة في
    // تفعيل الاشتراك"). النتيجة إن حالة التذكرة كانت بتتحول لـ "confirmed"
    // بدل "resolved" من غير قصد، ومفيش أي صف في whatsapp_subscriptions
    // بيتغير أصلاً لإن الدالة دي بتدور بـ ticket_id ومش هتلاقي حاجة.
    //
    // التحقق الصحيح من كون التذكرة "طلب اشتراك" بقى بيتم فعلياً عبر join على
    // whatsapp_subscriptions.ticket_id (شوف admin/tickets.js -> showAdminTicketInPanel)،
    // وتأكيد/رفض الاشتراك بقى بيتم فقط من خلال زرار "تأكيد"/"رفض" الصريحين في
    // لوحة الإدارة، مش تلقائياً من مجرد تغيير الحالة لـ resolved. فالمنطق ده
    // اتشال خالص من هنا عشان منمنعش تعارض بين الحالتين.
    // إشعار العميل بتحديث حالة تذكرته — إجراء ثانوي (best-effort)؛ التحديث
    // الفعلي للحالة نجح بالفعل فوق (تم التحقق من `updated`)، فأي فشل شبكة
    // عابر هنا (مثلاً "Failed to fetch") ملهوش يمنع اكتمال الدالة بنجاح.
    try {
        const { data: ticket } = await supabase.from('tickets').select('*').eq('id', ticketId).single();
        if (ticket) {
            const statusMap = { 'open': 'مفتوحة', 'in-progress': 'قيد المعالجة', 'resolved': 'محلولة', 'confirmed': 'مؤكدة', 'rejected': 'مرفوضة' };
            // إشعار للعميل فقط عند تغيير حالة تذكرته من قبل الإدارة
            await createNotification({
                userId: ticket.user_id,
                title: 'تحديث حالة التذكرة',
                message: `تم تغيير حالة تذكرتك #${ticket.ticket_number} إلى ${statusMap[status] || status}`,
                type: 'info',
                link: `customer-dashboard.html?ticket=${ticket.id}`
            });
        }
    } catch (notifyErr) {
        console.error('Failed to send status-change notification (non-blocking):', notifyErr);
    }

    await logActivity('ticket_status_update', { ticket_id: ticketId, status });
    // نشاط موظف (emp_ops) — best-effort، وبلا أثر إن لم تكن الصفحة مهيأة.
    trackEmpActivity('ticket_status', { entityType: 'ticket', entityId: ticketId, metadata: { to: status } });
}

/**
 * تحديث أولوية التذكرة (للإدارة فقط)
 *
 * العميل لم يعد يختار أولوية تذكرته عند الإنشاء؛ الإدارة وحدها من تحدد
 * الأولوية الفعلية بعد مراجعة التذكرة. هذه الدالة تتحقق من البيانات
 * المُرجعة فعلياً (نفس منطق updateTicketStatus) لأن RLS قد يرفض التحديث
 * بصمت لو نُفذت الدالة من حساب غير مصرح له.
 *
 * ملاحظة مهمة: هذه الدالة وحدها لا تكفي لمنع العميل من تعديل الأولوية —
 * لازم يكون فيه RLS policy على جدول tickets يمنع أي مستخدم غير أدمن من
 * تحديث عمود priority. تأكد من ضبط الـ policy المناسبة في Supabase.
 *
 * كمان بنسجل last_updated_by/last_updated_at بهوية الموظف اللي غيّر
 * الأولوية.
 */
export async function updateTicketPriority(ticketId, priority) {
    const validPriorities = ['low', 'medium', 'high'];
    if (!validPriorities.includes(priority)) throw new Error('أولوية غير صحيحة');

    const currentUser = await getCurrentUser();

    const { data: updated, error } = await supabase
        .from('tickets')
        .update({
            priority,
            last_updated_by: currentUser ? currentUser.id : null,
            last_updated_at: new Date().toISOString()
        })
        .eq('id', ticketId)
        .select('id')
        .maybeSingle();

    if (error) throw error;

    if (!updated) {
        throw new Error('لم يتم تحديث أولوية التذكرة. قد لا تملك صلاحية هذا الإجراء أو أن التذكرة غير موجودة.');
    }

    await logActivity('ticket_priority_update', { ticket_id: ticketId, priority });
}

/**
 * تعيين التذكرة لموظف دعم معيّن (أو إلغاء التعيين لو agentId = null)
 * (للإدارة فقط - RLS يجب أن يمنع غير الأدمن من التعديل)
 */
export async function updateTicketAssignee(ticketId, agentId) {
    const currentUser = await getCurrentUser();

    const { data: updated, error } = await supabase
        .from('tickets')
        .update({
            assigned_to: agentId || null,
            last_updated_by: currentUser ? currentUser.id : null,
            last_updated_at: new Date().toISOString()
        })
        .eq('id', ticketId)
        .select('id')
        .maybeSingle();

    if (error) throw error;

    if (!updated) {
        throw new Error('لم يتم تحديث المسؤول عن التذكرة. قد لا تملك صلاحية هذا الإجراء أو أن التذكرة غير موجودة.');
    }

    if (agentId) {
        await createNotification({
            userId: agentId,
            title: 'تم تعيين تذكرة لك',
            message: 'تم تعيينك كمسؤول عن متابعة تذكرة دعم',
            type: 'info',
            link: `admin/tickets.html?ticket=${ticketId}`
        });
    }

    await logActivity('ticket_assignee_update', { ticket_id: ticketId, assigned_to: agentId });
    // نشاط موظف (emp_ops) — best-effort، وبلا أثر إن لم تكن الصفحة مهيأة.
    trackEmpActivity('ticket_assign', { entityType: 'ticket', entityId: ticketId, metadata: { assigned_to: agentId } });
}

/**
 * جلب قائمة موظفي الدعم (أدمن/دعم/مسؤول) الصالحين لتعيين التذاكر لهم
 */
export async function fetchSupportAgents() {
    const { data, error } = await supabase
        .from('profiles')
        .select('id, full_name, email, role')
        .in('role', ['admin', 'support'])
        .order('full_name', { ascending: true });

    if (error) throw error;
    return data || [];
}

/**
 * تحديث عدة تذاكر دفعة واحدة (إجراءات جماعية من لوحة الإدارة)
 * يُرجع عدد التذاكر التي تم تحديثها فعلياً.
 */
export async function bulkUpdateTicketStatus(ticketIds, status) {
    if (!ticketIds || ticketIds.length === 0) return 0;
    const currentUser = await getCurrentUser();

    const { data, error } = await supabase
        .from('tickets')
        .update({
            status,
            last_updated_by: currentUser ? currentUser.id : null,
            last_updated_at: new Date().toISOString()
        })
        .in('id', ticketIds)
        .select('id');

    if (error) throw error;
    await logActivity('ticket_bulk_status_update', { ticket_ids: ticketIds, status });
    return data ? data.length : 0;
}

/**
 * تعيين عدة تذاكر لموظف دعم دفعة واحدة
 */
export async function bulkUpdateTicketAssignee(ticketIds, agentId) {
    if (!ticketIds || ticketIds.length === 0) return 0;
    const currentUser = await getCurrentUser();

    const { data, error } = await supabase
        .from('tickets')
        .update({
            assigned_to: agentId || null,
            last_updated_by: currentUser ? currentUser.id : null,
            last_updated_at: new Date().toISOString()
        })
        .in('id', ticketIds)
        .select('id');

    if (error) throw error;
    await logActivity('ticket_bulk_assignee_update', { ticket_ids: ticketIds, assigned_to: agentId });
    return data ? data.length : 0;
}

/**
 * إغلاق التذكرة مع تعليق (للأدمن)
 */
export async function closeTicketWithComment(ticketId, comment) {
    // إضافة الرد أولاً
    if (comment) {
        await addTicketReply(ticketId, comment, false);
    }
    
    // ثم إغلاق التذكرة
    await updateTicketStatus(ticketId, 'resolved');
}

// Store active ticket channels to prevent duplicate subscriptions
const activeTicketChannels = new Map();

/**
 * الاشتراك في تحديثات التذاكر (Realtime)
 */
export function subscribeToTickets(callback) {
    const channelName = 'public:tickets';
    
    if (activeTicketChannels.has(channelName)) {
        console.log('[Tickets] Already subscribed to tickets channel');
        return activeTicketChannels.get(channelName);
    }

    const channel = supabase
        .channel(channelName)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, callback)
        .subscribe((status) => {
            if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
                activeTicketChannels.delete(channelName);
            }
        });
    
    activeTicketChannels.set(channelName, channel);
    return channel;
}

/**
 * الاشتراك في تحديثات الردود (Realtime)
 */
export function subscribeToTicketReplies(ticketId, callback) {
    return supabase
        .channel(`public:ticket_replies:ticket_id=eq.${ticketId}`)
        .on('postgres_changes', { 
            event: 'INSERT', 
            schema: 'public', 
            table: 'ticket_replies',
            filter: `ticket_id=eq.${ticketId}`
        }, callback)
        .subscribe();
}

/**
 * حذف تذكرة (من منظور العميل)
 *
 * ملاحظة مهمة: هذه الدالة لا تحذف الصف فعلياً من قاعدة البيانات.
 * بدلاً من ذلك، تقوم بأرشفتها (soft delete) عبر تعليم
 * archived_by_customer = true. هذا يخفي التذكرة من واجهة العميل
 * فقط، بينما تبقى التذكرة وسجل ردودها متاحة بالكامل للأدمن
 * للمراجعة والتدقيق ولحل أي نزاع مستقبلي.
 *
 * الحذف الفعلي للصف مسموح به فقط للأدمن (انظر RLS policy
 * "Admin can delete tickets")، وأي محاولة حذف فعلي (.delete())
 * من حساب عميل سترفضها قاعدة البيانات بصمت (0 صفوف متأثرة)
 * لعدم وجود policy تسمح بذلك لغير الأدمن.
 *
 * نتحقق هنا من البيانات المُرجعة فعلياً (وليس فقط من غياب الخطأ)
 * لأن RLS قد يرفض العملية بصمت (error = null مع 0 صفوف متأثرة)
 * إذا لم تكن الصلاحيات مضبوطة كما هو متوقع.
 */
export async function deleteTicket(ticketId) {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');

    const { data, error } = await supabase
        .from('tickets')
        .update({
            archived_by_customer: true,
            archived_at: new Date().toISOString()
        })
        .eq('id', ticketId)
        .eq('user_id', user.id) // طبقة حماية إضافية بجانب RLS: لا تسمح إلا بأرشفة تذاكر المستخدم الحالي
        .select('id')
        .maybeSingle();

    if (error) throw error;

    // لو data فاضية (null)، يبقى معنى ذلك أن الصف لم يتأثر فعلياً —
    // إما لأن التذكرة غير موجودة، أو لا تخص هذا المستخدم، أو رفضتها RLS بصمت.
    // في هذه الحالة لا نعتبر العملية ناجحة ولا نخفيها من الواجهة بدون تأكيد فعلي.
    if (!data) {
        throw new Error('لم يتم العثور على التذكرة أو لا يمكن أرشفتها. حاول تحديث الصفحة والمحاولة مرة أخرى.');
    }

    await logActivity('ticket_archive_by_customer', { ticket_id: ticketId });

    return data;
}

/**
 * إضافة رد على تذكرة
 */
export async function addTicketReply(ticketId, message, isInternal = false, { autoTransition = true } = {}) {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');

    // نرجع صف الرد المُدخل (id على الأقل) حتى يستطيع المستدعي ربط مرفقات
    // بالرد الذي أنشأه للتو. متوافق رجعيًا: المستدعون القائمون يتجاهلون القيمة.
    const { data: insertedReply, error } = await supabase
        .from('ticket_replies')
        .insert({
            ticket_id: ticketId,
            user_id: user.id,
            message: message,
            is_internal: isInternal
        })
        .select('id')
        .single();

    if (error) throw error;

    // هذا الجلب ثانوي (يُستخدم فقط للإشعارات والتحويل التلقائي للحالة تحت) —
    // الرد الفعلي اتحفظ بنجاح فوق بالفعل، فأي فشل شبكة هنا ملهوش يوقف الدالة.
    let ticket = null;
    try {
        const { data } = await supabase.from('tickets').select('*').eq('id', ticketId).single();
        ticket = data;
    } catch (fetchErr) {
        console.error('Failed to fetch ticket for reply side-effects (non-blocking):', fetchErr);
    }

    // إشعار للجهة المقابلة
    //
    // ملاحظة مهمة (تم إصلاحها): كان إرسال الإشعار هنا بيتم من غير try/catch،
    // فأي فشل شبكة عابر في طلب الإشعار (مثلاً "Failed to fetch") كان بيوقف
    // تنفيذ الدالة بالكامل قبل ما توصل لأي كود بعدها. تحديدًا closeTicketWithComment()
    // بتنادي addTicketReply() ثم updateTicketStatus('resolved') بعدها مباشرة — فلو
    // فشل الإشعار هنا، التذكرة كانت بتفضل من غير ما تتحول لـ"محلولة" خالص، مع إن
    // الرد نفسه كان بيتحفظ بنجاح في قاعدة البيانات. الإشعار إجراء ثانوي (best-effort)
    // ومش المفروض يمنع نجاح الإجراء الأساسي (إرسال الرد / إغلاق التذكرة).
    if (!isInternal && ticket) {
        try {
            if (ticket.user_id !== user.id) {
                // الرد من الأدمن -> إشعار للعميل
                await createNotification({
                    userId: ticket.user_id,
                    title: 'رد جديد على تذكرتك',
                    message: `هناك رد جديد من الإدارة على تذكرتك #${ticket.ticket_number}`,
                    type: 'success',
                    link: `customer-dashboard.html?ticket=${ticket.id}`
                });
            } else {
                // الرد من العميل -> إشعار للأدمن
                const { data: admins } = await supabase.from('profiles').select('id').eq('role', 'admin');
                if (admins) {
                    for (const admin of admins) {
                        await createNotification({
                            userId: admin.id,
                            title: 'رد جديد من عميل',
                            message: `قام العميل بالرد على التذكرة #${ticket.ticket_number}`,
                            type: 'info',
                            link: `admin/tickets.html?ticket=${ticket.id}`
                        });
                    }
                }
            }
        } catch (notifyErr) {
            console.error('Failed to send reply notification (non-blocking):', notifyErr);
        }
    }

    // تحديث حالة التذكرة إلى 'in-progress' إذا كانت 'open' والرد من الأدمن
    //
    // ملاحظة: كان هذا التحديث بيتم من غير أي فحص لقيمة error، فكان أي فشل
    // (زي عدم تطابق القيمة مع CHECK constraint، أو رفض RLS بصمت) بيمر من
    // غير ما حد يلاحظه — ولا تذكرة وحدة فعليًا كانت بتوصل لحالة "قيد
    // المعالجة" نتيجة كده. دلوقتي بنسجل أي فشل في الـ console على الأقل
    // (من غير ما نكسر إرسال الرد نفسه، لإن الرد اتبعت بنجاح بالفعل)، وكمان
    // بنسجل last_updated_by بهوية الأدمن اللي رد لإن الرد نفسه سبب التحول
    // التلقائي للحالة.
    // autoTransition=false لمسار «العميل ↔ الشركة»: صاحب الشركة لا يملك UPDATE
    // على تذكرة عميله عمدًا (منحه إياه كان سيسمح بتغيير user_id وتحويل مسار
    // التذكرة)، فالمحاولة هنا كانت طلبًا مرفوضًا مضمونًا بضجيج في الـconsole.
    if (autoTransition && ticket && ticket.user_id !== user.id) {
        try {
            const { error: statusUpdateError } = await supabase
                .from('tickets')
                .update({
                    status: 'in-progress',
                    last_updated_by: user.id,
                    last_updated_at: new Date().toISOString()
                })
                .eq('id', ticketId)
                .eq('status', 'open');

            if (statusUpdateError) {
                console.error('Failed to auto-transition ticket to in-progress:', statusUpdateError);
            }
        } catch (transitionErr) {
            console.error('Failed to auto-transition ticket to in-progress (non-blocking):', transitionErr);
        }
    }
    
    await logActivity('ticket_reply', { ticket_id: ticketId, is_internal: isInternal });
    // نشاط موظف (emp_ops) — best-effort، وبلا أثر إن لم تكن الصفحة مهيأة.
    trackEmpActivity('ticket_reply', { entityType: 'ticket', entityId: ticketId });

    return insertedReply;
}

/**
 * إعادة فتح تذكرة — إجراء صريح، لا أثر جانبي لردّ.
 *
 * يمرّ عبر دالة القاعدة reopen_ticket_in_my_scope (SECURITY DEFINER،
 * الترحيل 034) لا عبر UPDATE من العميل. السبب أمني: الحارس على tickets
 * يقيّد الأعمدة فقط حين المنادي هو صاحب التذكرة، فمنح UPDATE لمالك الشركة
 * كان سيسمح له بتغيير user_id وتحويل مسار التذكرة. الدالة تكتب الحالة وحدها.
 *
 * @returns {Promise<{status: string}>}
 */
export async function reopenTicket(ticketId) {
    const { data, error } = await supabase.rpc('reopen_ticket_in_my_scope', { p_ticket_id: ticketId });
    if (error) throw new Error(error.message || 'تعذّر إعادة فتح التذكرة');
    await logActivity('ticket_reopen', { ticket_id: ticketId });
    return data || { status: 'open' };
}

/** إغلاق تذكرة — نفس المبدأ: الحالة وحدها، عبر دالة القاعدة. */
export async function closeTicket(ticketId) {
    const { data, error } = await supabase.rpc('close_ticket_in_my_scope', { p_ticket_id: ticketId });
    if (error) throw new Error(error.message || 'تعذّر إغلاق التذكرة');
    await logActivity('ticket_close', { ticket_id: ticketId });
    return data || { status: 'resolved' };
}

/**
 * جلب ردود التذكرة
 */
export async function fetchTicketReplies(ticketId) {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');

    // is_platform_staff() من القاعدة — نفس شرط RLS على الملاحظات الداخلية: الأدمن والدعم، أو المالك في سياقه
    const { isStaff } = await platformAuthority();

    let query = supabase
        .from('ticket_replies')
        .select('*, profiles(full_name, role)')
        .eq('ticket_id', ticketId)
        .order('created_at', { ascending: true });

    // إذا كان المستخدم ليس موظف دعم/أدمن، نفلتر الملاحظات الداخلية
    if (!isStaff) {
        query = query.eq('is_internal', false);
    }

    const { data, error } = await query;

    if (error) throw error;
    return data;
}

/* ==================== الردود الجاهزة (Canned Responses) ==================== */

export async function fetchCannedResponses() {
    const { data, error } = await supabase
        .from('canned_responses')
        .select('*')
        .order('category', { ascending: true })
        .order('title', { ascending: true });
    if (error) throw error;
    return data || [];
}

export async function createCannedResponse({ title, content, category = null, shortcut = null }) {
    const user = await getCurrentUser();
    if (!title || !title.trim()) throw new Error('عنوان الرد الجاهز مطلوب');
    if (!content || !content.trim()) throw new Error('محتوى الرد مطلوب');

    const { data, error } = await supabase
        .from('canned_responses')
        .insert({
            title: title.trim(),
            content: content.trim(),
            category: category ? category.trim() : null,
            shortcut: shortcut ? shortcut.trim() : null,
            created_by: user ? user.id : null
        })
        .select()
        .single();

    if (error) throw error;
    await logActivity('canned_response_create', { canned_response_id: data.id });
    return data;
}

export async function updateCannedResponse(id, { title, content, category, shortcut }) {
    const { data, error } = await supabase
        .from('canned_responses')
        .update({
            title: title?.trim(),
            content: content?.trim(),
            category: category ? category.trim() : null,
            shortcut: shortcut ? shortcut.trim() : null,
            updated_at: new Date().toISOString()
        })
        .eq('id', id)
        .select()
        .single();
    if (error) throw error;
    return data;
}

export async function deleteCannedResponse(id) {
    const { error } = await supabase.from('canned_responses').delete().eq('id', id);
    if (error) throw error;
}

/* ==================== الوسوم (Tags) ==================== */

export async function fetchTags() {
    const { data, error } = await supabase.from('ticket_tags').select('*').order('name', { ascending: true });
    if (error) throw error;
    return data || [];
}

export async function createTag(name, color = '#4DA3FF') {
    const user = await getCurrentUser();
    if (!name || !name.trim()) throw new Error('اسم الوسم مطلوب');

    const { data, error } = await supabase
        .from('ticket_tags')
        .insert({ name: name.trim(), color, created_by: user ? user.id : null })
        .select()
        .single();
    if (error) throw error;
    return data;
}

export async function deleteTag(id) {
    const { error } = await supabase.from('ticket_tags').delete().eq('id', id);
    if (error) throw error;
}

export async function fetchTicketTags(ticketId) {
    const { data, error } = await supabase
        .from('ticket_tag_links')
        .select('tag_id, ticket_tags(id, name, color)')
        .eq('ticket_id', ticketId);
    if (error) throw error;
    return (data || []).map(r => r.ticket_tags).filter(Boolean);
}

/**
 * جلب كل الوسوم لكل التذاكر دفعة واحدة (لتفادي استدعاء منفصل لكل تذكرة عند العرض في القائمة)
 */
export async function fetchAllTicketTagLinks() {
    const { data, error } = await supabase
        .from('ticket_tag_links')
        .select('ticket_id, tag_id, ticket_tags(id, name, color)');
    if (error) throw error;
    return data || [];
}

export async function addTagToTicket(ticketId, tagId) {
    const { error } = await supabase.from('ticket_tag_links').insert({ ticket_id: ticketId, tag_id: tagId });
    if (error) throw error;
}

export async function removeTagFromTicket(ticketId, tagId) {
    const { error } = await supabase.from('ticket_tag_links').delete().eq('ticket_id', ticketId).eq('tag_id', tagId);
    if (error) throw error;
}

/* ==================== مرفقات متعددة ==================== */

/** حد حجم مرفق التذكرة الواحد (10MB) — يعكس حد الـbucket في القاعدة. */
export const TICKET_ATTACHMENT_MAX_BYTES = 10485760;

/**
 * الامتدادات المسموحة لمرفقات التذاكر وأنواع MIME المقبولة لكل امتداد.
 * SVG/HTML/ZIP والملفات التنفيذية مستبعدة عمدًا (قرار المالك 2026-12-22).
 * هذا حارس عميل للتجربة فقط — الإنفاذ الحقيقي في القاعدة (حد الـbucket
 * وسياسات RLS)، فلا يُعتمد عليه وحده أمنيًا.
 */
export const TICKET_ATTACHMENT_TYPES = Object.freeze({
    png: ['image/png'],
    jpg: ['image/jpeg'],
    jpeg: ['image/jpeg'],
    webp: ['image/webp'],
    pdf: ['application/pdf'],
    doc: ['application/msword'],
    docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    xls: ['application/vnd.ms-excel'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ppt: ['application/vnd.ms-powerpoint'],
    pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    txt: ['text/plain'],
    // بعض الأنظمة تُبلّغ CSV بنوع Excel القديم
    csv: ['text/csv', 'application/vnd.ms-excel']
});

/** قيمة accept لحقل اختيار الملفات — من نفس القائمة أعلاه، بلا نسخة ثانية. */
export const TICKET_ATTACHMENT_ACCEPT = Object.keys(TICKET_ATTACHMENT_TYPES)
    .map(ext => `.${ext}`).join(',');

/** نص تلميح عربي موحّد للواجهات: الحد والأنواع المسموحة. */
export const TICKET_ATTACHMENT_HINT =
    'الحد الأقصى 10 ميجابايت للملف الواحد. الأنواع المسموحة: PNG، JPG، JPEG، WEBP، PDF، DOC، DOCX، XLS، XLSX، PPT، PPTX، TXT، CSV.';

/**
 * فحص حجم/نوع ملف مرفق قبل الرفع. يرمي خطأ عربيًا واضحًا عند الرفض.
 * الامتداد إلزامي من القائمة؛ نوع MIME إن أبلغه المتصفح يجب أن يطابق
 * الامتداد (النوع الفارغ يُقبل اعتمادًا على الامتداد وحده).
 */
export function validateTicketAttachmentFile(file) {
    const name = String(file?.name || '');
    if (!file || typeof file.size !== 'number' || file.size <= 0) {
        throw new Error(`الملف «${name || 'غير معروف'}» فارغ أو غير صالح. اختر ملفًا آخر.`);
    }
    if (file.size > TICKET_ATTACHMENT_MAX_BYTES) {
        throw new Error(`الملف «${name}» أكبر من الحد المسموح (10 ميجابايت). اختر ملفًا أصغر.`);
    }
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
    const allowedMimes = TICKET_ATTACHMENT_TYPES[ext];
    if (!allowedMimes) {
        throw new Error(`نوع الملف «${name}» غير مسموح. ${TICKET_ATTACHMENT_HINT}`);
    }
    const mime = String(file.type || '').split(';')[0].trim().toLowerCase();
    if (mime && !allowedMimes.includes(mime)) {
        throw new Error(`نوع الملف «${name}» (${mime}) لا يطابق امتداده وغير مسموح. ${TICKET_ATTACHMENT_HINT}`);
    }
}

/**
 * توقيع روابط مرفقات التذاكر بتنزيل قسري: خيار download في
 * createSignedUrl(s) يجعل التخزين يقدّم الكائن بـ
 * Content-Disposition: attachment، فلا يُعرض محتوى مرفق مضلّل النوع
 * (تنفيذي/SVG/HTML أُعيدت تسميته) داخل المتصفح على أصل التخزين.
 * هذا تخفيف تقديم لا فحص محتوى — فحص magic-byte متابعة مجدولة موثقة.
 * التوقيع نفسه يمر بـRLS على storage.objects كما كان؛ وفشل أي عنصر
 * يعيد null له وحده بلا رجوع خام (نفس عقد storage-urls.js، وdownload
 * غير متاح في مساعداتها فالتوقيع هنا مباشرة لمرفقات التذاكر فقط).
 */
async function signedAttachmentUrl(path) {
    if (!path) return null;
    const { data, error } = await supabase.storage.from('tickets')
        .createSignedUrl(path, SIGNED_URL_TTL, { download: true });
    if (error) {
        console.warn(`[tickets-service] تعذّر توقيع مرفق tickets/${path}:`, error.message);
        return null;
    }
    return data?.signedUrl ?? null;
}

async function signedAttachmentUrls(values) {
    const paths = values.map(v => toObjectPath('tickets', v));
    const wanted = paths.filter(Boolean);
    if (wanted.length === 0) return paths.map(() => null);

    const { data, error } = await supabase.storage.from('tickets')
        .createSignedUrls(wanted, SIGNED_URL_TTL, { download: true });
    if (error) {
        console.warn('[tickets-service] تعذّر توقيع دفعة مرفقات:', error.message);
        return paths.map(() => null);
    }

    const byPath = new Map();
    (data ?? []).forEach((row, i) => {
        const key = row?.path ?? wanted[i];
        if (key) byPath.set(key, row?.signedUrl ?? null);
    });
    return paths.map(p => (p ? (byPath.get(p) ?? null) : null));
}

/**
 * رفع مرفق واحد للتذكرة (يُستدعى مرة لكل ملف عند اختيار عدة ملفات)
 * يخزن الملف في bucket "tickets" الموجود مسبقاً، ويربطه بصف في ticket_attachments.
 *
 * companyPath=true لمسار فريق الشركة: المسار بعمق 3
 * `${user.id}/${ticketId}/<file>` ليتوافق مع سياسة 098
 * (company_team_ticket_upload: foldername[1] = auth.uid() وفحص صلاحية
 * الرد على التذكرة في foldername[2] عبر storage_ticket_id) — بلا أي
 * تخفيف لسياسات RLS. المسار الافتراضي بعمق 2 كما كان للأدمن/العميل.
 */
export async function uploadTicketAttachment(ticketId, file, replyId = null, { companyPath = false } = {}) {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');

    validateTicketAttachmentFile(file);

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${safeName}`;
    const path = companyPath
        ? `${user.id}/${ticketId}/${fileName}`
        : `${ticketId}/${fileName}`;

    const { error: uploadError } = await supabase.storage.from('tickets').upload(path, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: TICKET_ATTACHMENT_TYPES[file.name.split('.').pop().toLowerCase()]?.[0] || undefined
    });
    if (uploadError) throw uploadError;

    // نخزّن **المسار** لا الرابط الموقَّع. المستودع خاص الآن، والرابط الموقَّع
    // ينتهي — فحفظه في القاعدة كان سيُنتج صفوفًا تحمل روابط ميتة بعد خمس دقائق.
    //
    // ومعه file_url بالشكل العام: العمود NOT NULL في القاعدة، وهو وسيلة الرجوع
    // في 030 (قلب المستودع عامًّا ثانيةً يُعيد كل الروابط). من غيره كان كل إدراج
    // يُرفض بـ23502 منذ 2026-09-09، فيفشل رفع أي مرفق — منه إثبات التحويل.
    // getPublicUrl حساب نصّي بلا نداء شبكة، ولا يجعل الملف متاحًا: العرض يمر
    // دائمًا بتوقيع file_path.
    const { data: { publicUrl } } = supabase.storage.from('tickets').getPublicUrl(path);

    const { data, error } = await supabase
        .from('ticket_attachments')
        .insert({
            ticket_id: ticketId,
            reply_id: replyId,
            file_url: publicUrl,
            file_path: path,
            file_name: file.name,
            file_size: file.size,
            mime_type: TICKET_ATTACHMENT_TYPES[file.name.split('.').pop().toLowerCase()]?.[0] || null,
            uploaded_by: user.id
        })
        .select()
        .single();

    if (error) {
        // تنظيف يتيم: الملف رُفع للتخزين لكن صفّه لم يُدخل، فلا نترك
        // كائنًا بلا صف يشير إليه. best-effort — فشل التنظيف لا يحجب
        // الخطأ الأصلي عن المستدعي.
        try {
            const { error: cleanupError } = await supabase.storage.from('tickets').remove([path]);
            if (cleanupError) {
                console.error('Failed to remove orphan ticket attachment object:', cleanupError);
            }
        } catch (cleanupErr) {
            console.error('Failed to remove orphan ticket attachment object:', cleanupErr);
        }
        throw error;
    }

    // الرد يحمل رابطًا صالحًا للعرض فورًا، بنفس اسم الحقل الذي تقرؤه الواجهات.
    return { ...data, file_url: await signedAttachmentUrl(data.file_path) };
}

/**
 * مرفقات التذكرة، وكل صف يحمل رابطًا **موقَّعًا قصير الأجل** في `file_url`.
 *
 * الحقل يحتفظ باسمه عمدًا: كل مستهلك قائم (لوحة العميل، لوحة الأدمن) يقرأ
 * `a.file_url`، فالتغيير كله محصور هنا ولا يمسّ موضع عرض واحدًا.
 *
 * الصفوف القديمة تحمل رابطًا عامًّا مطلقًا في `file_url` والجديدة تحمل المسار
 * في `file_path`؛ `toObjectPath` يفهم الشكلين، فلا يوجد «قبل وبعد» في العرض.
 *
 * عند فشل التوقيع لا رجوع خام للقيمة المخزنة (R-3): قيمة مثل
 * `javascript:…`/`data:…` في صف مكتوب مباشرة كانت تمرّ كما هي إلى href
 * في الواجهات (توقيعها يفشل حتمًا فيُعاد الخام)، ورابط التخزين العام كان
 * يعود للعرض رغم خصوصية المستودع. البديل null فيظهر الاسم نصًّا بلا رابط.
 *
 * الاستثناء الوحيد ضيّق ومثبت من الكود: صفوف فاتورة قديمة ليست تخزينًا
 * أصلًا (005: رابط عام `https://…/invoice.html?t=…` بلا file_path، و030
 * أبقتها كما هي) — تُبقى قيمتها فقط إن كانت http(s) مطلقة، بلا file_path،
 * وليست رابط تخزين tickets. أي شكل آخر عند فشل التوقيع يصبح null.
 */
export async function fetchTicketAttachments(ticketId) {
    const { data, error } = await supabase
        .from('ticket_attachments')
        .select('*')
        .eq('ticket_id', ticketId)
        .order('created_at', { ascending: true });
    if (error) throw error;

    const rows = data || [];
    if (rows.length === 0) return rows;

    const signed = await signedAttachmentUrls(rows.map(r => r.file_path || r.file_url));
    return rows.map((r, i) => {
        if (signed[i]) return { ...r, file_url: signed[i] };
        const stored = typeof r.file_url === 'string' ? r.file_url.trim() : '';
        const isInvoiceLink = !r.file_path
            && /^https?:\/\//i.test(stored)
            && !toObjectPath('tickets', stored);
        return { ...r, file_url: isInvoiceLink ? stored : null };
    });
}

/* ==================== سجل النشاط (Activity Timeline) ==================== */

export async function fetchTicketActivity(ticketId) {
    const { data, error } = await supabase
        .from('ticket_activity')
        .select('*, profiles(full_name, role)')
        .eq('ticket_id', ticketId)
        .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
}

/* ==================== تقييم العميل بعد الإغلاق ==================== */

export async function submitTicketRating(ticketId, rating, comment = '') {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');
    if (!rating || rating < 1 || rating > 5) throw new Error('التقييم يجب أن يكون بين 1 و 5');

    const { data, error } = await supabase
        .from('ticket_ratings')
        .insert({ ticket_id: ticketId, user_id: user.id, rating, comment: comment?.trim() || null })
        .select()
        .single();
    if (error) throw error;
    return data;
}

export async function fetchTicketRating(ticketId) {
    const { data, error } = await supabase
        .from('ticket_ratings')
        .select('*')
        .eq('ticket_id', ticketId)
        .maybeSingle();
    if (error) throw error;
    return data;
}

export async function fetchAllTicketRatings() {
    const { data, error } = await supabase.from('ticket_ratings').select('*');
    if (error) throw error;
    return data || [];
}

/* ==================== فلاتر بحث محفوظة ==================== */

export async function fetchSavedFilters() {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');
    const { data, error } = await supabase
        .from('saved_ticket_filters')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
}

export async function createSavedFilter(name, filters) {
    const user = await getCurrentUser();
    if (!user) throw new Error('User not authenticated');
    if (!name || !name.trim()) throw new Error('اسم الفلتر مطلوب');

    const { data, error } = await supabase
        .from('saved_ticket_filters')
        .insert({ user_id: user.id, name: name.trim(), filters })
        .select()
        .single();
    if (error) throw error;
    return data;
}

export async function deleteSavedFilter(id) {
    const { error } = await supabase.from('saved_ticket_filters').delete().eq('id', id);
    if (error) throw error;
}

/* ==================== لوحة الإحصائيات (Analytics) ==================== */

/**
 * يحسب مؤشرات أداء نظام التذاكر: متوسط زمن الحل، نسبة مخالفة SLA،
 * توزيع التذاكر حسب الموظف/التصنيف/الأولوية، ومتوسط تقييم رضا العملاء (CSAT).
 * الحساب يتم في الواجهة الأمامية من نفس البيانات المجلوبة أصلاً (allTickets)
 * تفادياً لاستدعاءات إضافية، وهذه الدالة تجلب فقط ما لا يتوفر أصلاً (التقييمات).
 */
export async function fetchTicketAnalyticsExtras() {
    const [ratings, agents] = await Promise.all([
        fetchAllTicketRatings(),
        fetchSupportAgents()
    ]);
    return { ratings, agents };
}
