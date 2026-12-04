/**
 * بديل اختباري (test double) لعميل Supabase.
 *
 * الهدف: تشغيل كود لوحة العميل الحقيقي بالكامل (customer-dashboard.js
 * والخدمات المستوردة منه) في متصفح فعلي، من غير أي اتصال بقاعدة بيانات
 * حقيقية. البديل ده بيقلّد الـquery builder اللي الخدمات بتستخدمه فعليًا
 * ويرجّع بيانات ثابتة من window.__FIXTURES__.
 *
 * ملاحظة: الملف ده اختباري فقط ولا يُستخدَم في الإنتاج.
 */

const FX = () => (window.__FIXTURES__ || {});

/**
 * سجل الكتابات. الاختبارات بتستخدمه عشان تتأكد إن الواجهة كتبت اللي
 * المفروض تكتبه — و**ما حاولتش** تكتب اللي مش مصرَّح لها بيه (مثلاً تعديل
 * تذكرة عميل من حساب الشركة).
 */
function record(op, table, row) {
    window.__WRITES__ = window.__WRITES__ || [];
    window.__WRITES__.push({ op, table, row });
}

/**
 * القيم الافتراضية للأعمدة كما هي في القاعدة.
 *
 * بدونها كان الصفّ المُدرَج من كود الإنتاج يفتقد أعمدة تضعها القاعدة تلقائيًا،
 * فتُسقطه فلاتر القراءة اللاحقة (مثلاً .eq('archived_by_customer', false))
 * ويبدو الإدراج وكأنه فشل. البديل الاختباري لازم يطابق عقد القاعدة هنا،
 * وإلا خبّأ أخطاء حقيقية أو اخترع أخطاء وهمية.
 */
const TABLE_DEFAULTS = {
    tickets:        { status: 'open', archived_by_customer: false, priority: 'medium' },
    ticket_replies: { is_internal: false },
    notifications:  { is_read: false }
};

/**
 * أعمدة NOT NULL بلا قيمة افتراضية كما هي في القاعدة. الإدراج الناقص يرجع
 * نفس خطأ Postgres (23502) بدل ما ينجح في الاختبار ويفشل في الإنتاج — وده
 * بالظبط اللي خبّى فشل رفع كل مرفقات التذاكر من 2026-09-09.
 */
const TABLE_REQUIRED = {
    ticket_attachments: ['ticket_id', 'file_url']
};

function resolveRows(table) {
    const rows = FX().tables?.[table];
    return Array.isArray(rows) ? rows.slice() : [];
}

/** query builder قابل للسلسلة (chainable) وقابل للانتظار (thenable). */
function builder(table, mode = 'select') {
    const state = {
        table, filters: [], notFilters: [], gtFilters: [], orFilters: [],
        single: false, maybeSingle: false, head: false, countMode: null, range: null
    };

    const run = () => {
        // قراءة فاشلة: tableErrors[table] = رسالة خطأ كما تصل من PostgREST
        const readFailure = FX().tableErrors?.[table];
        if (readFailure) return { data: null, error: { message: readFailure, code: 'P0001' }, count: null };

        let rows = resolveRows(table);
        for (const [col, value] of state.filters) {
            rows = rows.filter(r => {
                if (Array.isArray(value)) return value.includes(r[col]);
                return String(r[col]) === String(value);
            });
        }
        for (const [col, value] of state.notFilters) {
            rows = rows.filter(r => String(r[col]) !== String(value));
        }
        for (const [col, value] of state.gtFilters) {
            rows = rows.filter(r => {
                const a = Number(r[col]);
                const b = Number(value);
                if (Number.isFinite(a) && Number.isFinite(b)) return a > b;
                // تواريخ ISO: قارن زمنيًا لا رقميًا (Number('2026-…') = NaN).
                const da = Date.parse(r[col]);
                const db = Date.parse(value);
                if (Number.isFinite(da) && Number.isFinite(db)) return da > db;
                return String(r[col]) > String(value);
            });
        }
        for (const [col, op, value] of state.notFilters) {
            if (op === 'is' && value === null) rows = rows.filter(r => r[col] !== null && r[col] !== undefined);
            else rows = rows.filter(r => String(r[col]) !== String(value));
        }
        if (state.isNull) rows = rows.filter(r => r[state.isNull] === null || r[state.isNull] === undefined);
        // PostgREST ‎.or()‎: مجموعة شروط OR تُضاف AND مع باقي الفلاتر.
        // تُستخدم من owner/integrations.html (170) لإخفاء المنتهية على مستوى الاستعلام.
        if (state.orFilters.length) {
            const orMatch = (r, [col, op, value]) => {
                if (op === 'is' && value === 'null') return r[col] === null || r[col] === undefined;
                if (op === 'is' && value === 'not-null') return r[col] !== null && r[col] !== undefined;
                if (op === 'eq') return String(r[col]) === String(value);
                if (op === 'neq') return String(r[col]) !== String(value);
                if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
                    const a = Number(r[col]); const b = Number(value);
                    if (Number.isFinite(a) && Number.isFinite(b)) {
                        return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b;
                    }
                    const da = Date.parse(r[col]); const db = Date.parse(value);
                    if (Number.isFinite(da) && Number.isFinite(db)) {
                        return op === 'gt' ? da > db : op === 'gte' ? da >= db : op === 'lt' ? da < db : da <= db;
                    }
                    return op === 'gt' ? String(r[col]) > String(value) : op === 'gte' ? String(r[col]) >= String(value)
                        : op === 'lt' ? String(r[col]) < String(value) : String(r[col]) <= String(value);
                }
                return false;
            };
            rows = rows.filter(r => state.orFilters.some(c => orMatch(r, c)));
        }

        // العدّ قبل الترقيم: بيقلّد سلوك count:'exact' مع range في PostgREST
        const count = rows.length;

        if (state.range) rows = rows.slice(state.range[0], state.range[1] + 1);
        if (state.limit != null) rows = rows.slice(0, state.limit);

        if (state.head) return { data: null, error: null, count };
        if (state.single || state.maybeSingle) {
            return { data: rows[0] ?? null, error: null, count };
        }
        return { data: rows, error: null, count };
    };

    const api = {
        select(_cols, opts) {
            if (opts?.head) state.head = true;
            if (opts?.count) state.countMode = opts.count;
            return api;
        },
        insert(payload) {
            const row = Array.isArray(payload) ? payload[0] : payload;
            const missing = (TABLE_REQUIRED[table] || []).find(col => row?.[col] === undefined || row?.[col] === null);
            if (missing) {
                state.insertError = {
                    code: '23502',
                    message: `null value in column "${missing}" of relation "${table}" violates not-null constraint`
                };
                record('insert_rejected', table, row);
                return api;
            }
            state.inserted = {
                id: `new-${table}-${Date.now()}`,
                ticket_number: 9001,
                created_at: new Date().toISOString(),
                ...(TABLE_DEFAULTS[table] || {}),
                ...row
            };
            (FX().tables?.[table] || []).push(state.inserted);
            record('insert', table, row);
            return api;
        },
        update(patch) { state.patch = patch; record('update', table, patch); return api; },
        delete() { state.deleted = true; record('delete', table, null); return api; },
        upsert(payload, opts) {
            const row = Array.isArray(payload) ? payload[0] : payload;
            const rows = FX().tables?.[table];
            const keys = String(opts?.onConflict || 'id').split(',').map(k => k.trim());
            const existing = Array.isArray(rows)
                ? rows.find(r => keys.every(k => String(r[k]) === String(row[k])))
                : null;
            if (existing) {
                Object.assign(existing, row);
                state.inserted = existing;
            } else {
                return api.insert(payload);
            }
            return api;
        },
        eq(col, value) { state.filters.push([col, value]); return api; },
        neq(col, value) { state.notFilters.push([col, 'neq', value]); return api; },
        not(col, op, value) { state.notFilters.push([col, op, value]); return api; },
        gt(col, value) { state.gtFilters.push([col, value]); return api; },
        gte() { return api; },
        lte() { return api; },
        lt() { return api; },
        in(col, values) { state.filters.push([col, values]); return api; },
        is(col) { state.isNull = col; return api; },
        or(expr) {
            // 'col.op.value,col2.op2.value2' — القيم قد تحوي '.' (طوابع ISO)، فتُعاد ربطًا.
            for (const cond of String(expr || '').split(',')) {
                const parts = cond.split('.');
                if (parts.length < 3) continue;
                const [col, op, ...rest] = parts;
                state.orFilters.push([col, op, rest.join('.')]);
            }
            return api;
        },
        ilike() { return api; },
        order() { return api; },
        limit(n) { state.limit = n; return api; },
        range(from, to) { state.range = [from, to]; return api; },
        single() { state.single = true; return api; },
        maybeSingle() { state.maybeSingle = true; return api; },
        then(onFulfilled, onRejected) {
            let result;
            if (state.insertError) result = { data: null, error: state.insertError };
            else if (state.inserted) result = { data: state.inserted, error: null };
            else if (state.patch && FX().writeErrors?.[table]) {
                // رفض حارس في القاعدة (raise … errcode 42501) كما يصل من PostgREST
                result = { data: null, error: { code: '42501', message: FX().writeErrors[table] } };
            }
            else if (state.patch && FX().returnUpdatedRows === true) {
                // اختياري: update(...).eq(...).select() يعيد الصفوف المعدَّلة كما يفعل PostgREST، فتُختبر
                // الواجهات التي تعدّ «صفر صفوف = رفض RLS». الافتراضي القديم (data: null) باقٍ لبقية الاختبارات.
                const updated = (FX().updateDenied || []).includes(table) ? [] : run().data || [];
                const live = FX().tables?.[table] || [];
                updated.forEach(r => Object.assign(live.find(x => x.id === r.id) || r, state.patch));
                result = { data: updated.map(r => ({ ...r, ...state.patch })), error: null };
            }
            else if (state.patch || state.deleted) result = { data: null, error: null };
            else result = run();
            return Promise.resolve(result).then(onFulfilled, onRejected);
        }
    };
    return api;
}

/**
 * دوال RPC اللي ليها منطق فعلي في القاعدة.
 *
 * ليه هنا مش في الـfixtures؟ لأن الـfixtures بتتمرّر عبر addInitScript،
 * والتمرير ده بيتسلسل (serialize) — فأي دالة في الكائن بتضيع. تقليد العقد
 * هنا بيخلي الاختبار يمرّن نفس السلوك اللي القاعدة بتنفّذه.
 */
const RPC_IMPLEMENTATIONS = {
    // يطابق search_help_articles: بحث في العنوان/المقتطف/المتن مرتّب بالصلة
    search_help_articles(args) {
        const rows = resolveRows('knowledge_base');
        const term = String(args?.p_query || '').trim().toLowerCase();
        const category = args?.p_category || null;
        const limit = Math.min(Math.max(Number(args?.p_limit) || 20, 1), 50);
        const offset = Math.max(Number(args?.p_offset) || 0, 0);

        return rows
            .filter(a => !category || a.category === category)
            .map(a => {
                if (!term) return { ...a, relevance: 0 };
                const title = String(a.title || '').toLowerCase();
                const excerpt = String(a.excerpt || '').toLowerCase();
                const content = String(a.content || '').toLowerCase();
                if (title.includes(term)) return { ...a, relevance: 3 };
                if (excerpt.includes(term)) return { ...a, relevance: 2 };
                if (content.includes(term)) return { ...a, relevance: 1 };
                return null;
            })
            .filter(Boolean)
            .sort((x, y) => y.relevance - x.relevance || (y.view_count || 0) - (x.view_count || 0))
            .slice(offset, offset + limit);
    },

    increment_article_view(args) {
        const row = resolveRows('knowledge_base').find(a => a.id === args?.p_article_id);
        const live = (FX().tables?.knowledge_base || []).find(a => a.id === args?.p_article_id);
        if (live) live.view_count = (live.view_count || 0) + 1;
        void row;
        return null;
    }
};

export const supabase = {
    from: (table) => builder(table),
    rpc: async (name, args) => {
        // سجل النداءات: الاختبارات بتتأكد إن الإجراء نُفِّذ — والأهم إنه
        // **لم** يُنفَّذ حين لا يجب (الردّ لا يستدعي إعادة الفتح مثلاً).
        window.__RPC_CALLS__ = window.__RPC_CALLS__ || [];
        window.__RPC_CALLS__.push(name);
        window.__RPC_ARGS__ = window.__RPC_ARGS__ || [];
        window.__RPC_ARGS__.push([name, args ?? null]);

        // رفض القاعدة: rpcErrors[name] = رسالة raise exception كما تصل من PostgREST
        // أو كائن { message, code, details } لمحاكاة رمز الرفض في detail (105)
        const failure = FX().rpcErrors?.[name];
        if (failure) {
            return { data: null, error: typeof failure === 'object' ? { code: 'P0001', ...failure } : { message: failure, code: 'P0001' } };
        }

        // الـfixture لها الأولوية: أي اختبار عايز يجبر نتيجة بعينها يقدر
        const handler = FX().rpc?.[name];
        if (typeof handler === 'function') return { data: handler(args), error: null };
        if (handler !== undefined && handler !== null) return { data: handler, error: null };
        if (RPC_IMPLEMENTATIONS[name]) return { data: RPC_IMPLEMENTATIONS[name](args), error: null };
        return { data: null, error: null };
    },
    auth: {
        getUser: async () => ({ data: { user: FX().user || null } }),
        getSession: async () => ({ data: { session: FX().user ? { user: FX().user, access_token: 'test' } : null } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        updateUser: async () => ({ data: {}, error: null })
    },
    /**
     * Edge Functions. الردّ بيتقرا من fixtures.functions[name]:
     *   { data }                       → نجاح
     *   { error, status }              → فشل بنفس شكل FunctionsHttpError
     *                                     (الرسالة جوّه error.context.json())
     *   { body, status }               → فشل بجسم JSON كامل في error.context
     * كل نداء بيتسجّل في window.__INVOCATIONS__ عشان الاختبار يقدر يتأكد إن
     * النداء **لم** يحدث أصلًا في حالات الرفض.
     */
    functions: {
        invoke: async (name, options = {}) => {
            window.__INVOCATIONS__ = window.__INVOCATIONS__ || [];
            window.__INVOCATIONS__.push({ name, body: options.body });

            let spec = FX().functions?.[name];
            // byOp: ردّ لكل op (أو action) في جسم الطلب؛ { withToken, withoutToken } لخطوتي التأكيد
            if (spec && spec.byOp) {
                const b = options.body || {};
                spec = spec.byOp[b.op || b.action] || spec.byOp['*'] || null;
                if (spec && (spec.withToken || spec.withoutToken)) spec = b.confirmation_token ? spec.withToken : spec.withoutToken;
            }
            if (!spec) return { data: { success: true }, error: null };

            // spec.body: جسم الخطأ كاملًا (مثل { status: 'send_failed', error }) بدل { error } وحده
            if (spec.error || spec.body) {
                const status = spec.status || 400;
                return {
                    data: null,
                    error: {
                        name: 'FunctionsHttpError',
                        message: `Edge Function returned a non-2xx status code`,
                        context: new Response(JSON.stringify(spec.body || { error: spec.error }), { status })
                    }
                };
            }
            return { data: spec.data ?? { success: true }, error: null };
        }
    },
    channel: () => {
        const chan = { on: () => chan, subscribe: () => chan, unsubscribe: () => {} };
        return chan;
    },
    removeChannel: () => {},
    storage: {
        from: () => ({
            upload: async () => ({ error: null }),
            // توقيع افتراضي. قبل getPublicUrl عمدًا: اختبارات بتحقن نسختها
            // المُسجِّلة بعد سطر getPublicUrl، والمفتاح الأخير هو اللي بيكسب.
            createSignedUrl: async (p) => ({ data: { signedUrl: `/signed/${p}` }, error: null }),
            createSignedUrls: async (ps) => ({ data: ps.map(p => ({ path: p, signedUrl: `/signed/${p}` })), error: null }),
            getPublicUrl: (p) => ({ data: { publicUrl: `/uploads/${p}` } })
        })
    }
};

export function debugAuthError() {}
export async function supabaseRestFetch() { return new Response('[]', { status: 200 }); }
