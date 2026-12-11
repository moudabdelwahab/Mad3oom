/**
 * Error Management Service
 * Handles fetching, resolving, and archiving site errors.
 *
 * التجميع خادمي عبر admin_site_error_groups() (ترحيل
 * 20261211150000): عدّ كامل لا آخر 50 صفًّا، ومفتاح تجميع
 * النوع+الرسالة+المصدر. fetchErrors الخام باقٍ لعرض غير المجمَّع
 * وكاحتياطي لو غاب الـRPC.
 */
import { supabase } from './api-config.js';

export const errorService = {
    /**
     * مجموعات الأخطاء من الخادم مع فلاتر وترقيم وعدّادات إجمالية.
     * status/type/component بقيمة 'all'/null تعني بلا فلتر.
     */
    async fetchGroups({ status, type, search, component, sinceHours, limit = 50, offset = 0 } = {}) {
        const { data, error } = await supabase.rpc('admin_site_error_groups', {
            p_status: !status || status === 'all' ? null : status,
            p_type: !type || type === 'all' ? null : type,
            p_search: search?.trim() ? search.trim() : null,
            p_component: !component || component === 'all' ? null : component,
            p_since_hours: sinceHours ? Number(sinceHours) : null,
            p_limit: limit,
            p_offset: offset
        });
        if (error) throw error;
        return {
            groups: Array.isArray(data?.groups) ? data.groups : [],
            totalGroups: Number(data?.total_groups) || 0,
            totalRows: Number(data?.total_rows) || 0,
            stats: data?.stats || null,
            generatedAt: data?.generated_at || null
        };
    },

    /** حل/أرشفة/إعادة فتح كل صفوف مجموعة واحدة؛ يعيد عدد المتأثرة فعلًا. */
    async updateGroupStatus(groupKey, fromStatus, toStatus) {
        const { data, error } = await supabase.rpc('admin_set_site_error_group_status', {
            p_group_key: groupKey,
            p_from_status: fromStatus,
            p_to_status: toStatus
        });
        if (error) throw error;
        return Number(data?.updated) || 0;
    },

    /**
     * Fetch errors with filters (raw rows, ungrouped view / fallback)
     */
    async fetchErrors({ type, status, pageUrl, userId, search, limit = 50, offset = 0 }) {
        let query = supabase
            .from('site_errors')
            .select('*', { count: 'exact' })
            .order('created_at', { ascending: false })
            .range(offset, offset + limit - 1);

        if (type && type !== 'all') query = query.eq('type', type);
        if (status && status !== 'all') query = query.eq('status', status);
        if (pageUrl) query = query.ilike('page_url', `%${pageUrl}%`);
        if (userId) query = query.eq('user_id', userId);

        if (search?.trim()) {
            // أحرف لها معنى في صيغة or() عند PostgREST أو في LIKE:
            // تُحذف حتى لا ينكسر الاستعلام أو يتسع البحث بلا قصد.
            const term = search.trim().replace(/[,()"%_\\*]/g, ' ').replace(/\s+/g, ' ').trim();
            if (term) {
                query = query.or(
                    `message.ilike.%${term}%,stack_trace.ilike.%${term}%,` +
                    `page_url.ilike.%${term}%,file_name.ilike.%${term}%`);
            }
        }

        const { data, error, count } = await query;
        if (error) throw error;
        return { data, count };
    },

    /**
     * Update error status (Resolve/Archive) for a single row.
     * صفر صفوف متأثرة (RLS رفض صامت) خطأ صريح، لا «تم» كاذبة.
     */
    async updateStatus(errorId, status) {
        const { data, error } = await supabase
            .from('site_errors')
            .update({ status })
            .eq('id', errorId)
            .select();

        if (error) throw error;
        if (!data?.length) {
            throw new Error('لم يُحدَّث الخطأ — القاعدة لم تسمح بالتعديل أو الصف غير موجود.');
        }
        return data[0];
    },

    /**
     * Get accurate error counts by status (not limited to the
     * currently loaded page of results), used to power the
     * stats dashboard cards.
     */
    async getStats() {
        const countQuery = (filters = {}) => {
            let q = supabase.from('site_errors').select('*', { count: 'exact', head: true });
            Object.entries(filters).forEach(([key, val]) => { q = q.eq(key, val); });
            return q;
        };
        const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

        const [totalRes, newRes, resolvedRes, archivedRes, new24Res] = await Promise.all([
            countQuery(),
            countQuery({ status: 'new' }),
            countQuery({ status: 'resolved' }),
            countQuery({ status: 'archived' }),
            supabase.from('site_errors').select('*', { count: 'exact', head: true })
                .eq('status', 'new').gte('created_at', since24h)
        ]);

        const firstError = [totalRes, newRes, resolvedRes, archivedRes, new24Res].find(r => r.error);
        if (firstError) throw firstError.error;

        return {
            total: totalRes.count || 0,
            new: newRes.count || 0,
            resolved: resolvedRes.count || 0,
            archived: archivedRes.count || 0,
            new_24h: new24Res.count || 0
        };
    },

    /**
     * Subscribe to real-time error updates.
     * onStatus(status) يبلّغ حالة القناة الفعلية (SUBSCRIBED/
     * CHANNEL_ERROR/TIMED_OUT/CLOSED) حتى لا تدّعي الصفحة اتصالًا
     * غير قائم.
     */
    subscribeToErrors(onInsert, onUpdate, onStatus) {
        return supabase
            .channel('site_errors_realtime')
            .on('postgres_changes', {
                event: 'INSERT',
                schema: 'public',
                table: 'site_errors'
            }, payload => {
                if (onInsert) onInsert(payload.new);
            })
            .on('postgres_changes', {
                event: 'UPDATE',
                schema: 'public',
                table: 'site_errors'
            }, payload => {
                if (onUpdate) onUpdate(payload.new, payload.old);
            })
            .subscribe((status) => {
                if (onStatus) onStatus(status);
            });
    }
};
