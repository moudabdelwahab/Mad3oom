/**
 * company-community.js — «مجتمع مدعوم» داخل لوحة الشركة (قراءة فقط، v1).
 *
 * يعيد بناء قراءة المنتدى داخل اللوحة بلا مغادرتها: تصنيفات ومنتدياتها
 * الفرعية، مواضيع المنتدى الفرعي (الأحدث أولًا)، وفتح الموضوع بمتنه وردوده
 * وعدّادات الإعجاب، مع نداء عدّاد المشاهدات عند الفتح.
 *
 * مصدر أسماء الجداول والأعمدة هو سكربت صفحة المنتدى القائم؛ هذه الوحدة
 * مستقلة عنه ولا تستورده. لا كتابة هنا إطلاقًا في v1: لا رد، لا إعجاب،
 * لا موضوع جديد — القراءة بـ select فقط ونداء المشاهدة وحده.
 */

import { supabase } from '/api-config.js';
import { escapeHtml, renderState, renderSkeletonLines }
    from '/assets/js/customer/portal-ui.js';

const THREADS_LIMIT = 50;

let container = null;
let wiredContainer = null;
let categoriesCache = null;
let currentSubforum = null; // { id, name }
let currentThreadId = null;
let viewToken = 0;

export function initCompanyCommunity() {
    container = document.getElementById('companyCommunity');
    wire();
}

/**
 * يرسم القسم من أوله (قائمة التصنيفات).
 * يرجع true عند النجاح و false عند فشل التحميل الأساسي،
 * حتى يعيد المُحمِّل المحاولة عند الفتح التالي.
 */
export async function loadCompanyCommunity() {
    if (!container) container = document.getElementById('companyCommunity');
    if (!container) return false;
    wire();
    return loadCategories();
}

/* ── التوصيل ────────────────────────────────────────────────────────────── */

function wire() {
    if (!container || wiredContainer === container) return;
    wiredContainer = container;
    container.addEventListener('click', onClick);
    container.addEventListener('keydown', onKeydown);
}

function onClick(event) {
    const subforumRow = event.target.closest('[data-community-subforum]');
    if (subforumRow) {
        openSubforum(subforumRow.getAttribute('data-community-subforum'),
            subforumRow.getAttribute('data-community-subforum-name') || '');
        return;
    }
    const threadRow = event.target.closest('[data-community-thread]');
    if (threadRow) {
        openThread(threadRow.getAttribute('data-community-thread'));
        return;
    }
    const actionEl = event.target.closest('[data-community-action], [data-action]');
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-community-action')
        || actionEl.getAttribute('data-action');
    if (action === 'back-categories') backToCategories();
    else if (action === 'back-threads') backToThreads();
    else if (action === 'retry-categories') loadCategories();
    else if (action === 'retry-threads' && currentSubforum) {
        openSubforum(currentSubforum.id, currentSubforum.name);
    } else if (action === 'retry-thread' && currentThreadId) {
        openThread(currentThreadId);
    }
}

function onKeydown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('[data-community-subforum], [data-community-thread]');
    if (!row) return;
    event.preventDefault();
    row.click();
}

/* ── هيكل العرض ─────────────────────────────────────────────────────────── */

function shellHtml(subtitle) {
    return `
        <section class="panel" aria-labelledby="companyCommunityHeading">
            <div class="panel-header">
                <div>
                    <h2 class="panel-title" id="companyCommunityHeading">مجتمع مدعوم</h2>
                    <p class="panel-subtitle">${escapeHtml(subtitle)}</p>
                </div>
            </div>
            <div id="companyCommunityBody"></div>
        </section>`;
}

function bodyEl() {
    return container?.querySelector('#companyCommunityBody') || null;
}

function renderLoading(subtitle) {
    container.innerHTML = shellHtml(subtitle);
    const body = bodyEl();
    if (body) renderSkeletonLines(body, 4);
    return body;
}

const READ_ONLY_NOTE = 'التصفح والقراءة متاحان هنا الآن، والتفاعل (الرد والإعجاب ونشر المواضيع) قادم لاحقًا.';

function backButtonHtml(action, label) {
    return `
        <div class="company-form-actions">
            <button type="button" class="btn btn-secondary btn-sm"
                data-community-action="${escapeHtml(action)}">${escapeHtml(label)}</button>
        </div>`;
}

function count(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('ar-EG', {
        day: 'numeric', month: 'long', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
    });
}

function authorName(row) {
    return row?.author?.full_name || 'مستخدم مجهول';
}

/* ── التصنيفات والمنتديات الفرعية ───────────────────────────────────────── */

async function loadCategories() {
    const token = ++viewToken;
    currentSubforum = null;
    currentThreadId = null;
    renderLoading('تصنيفات المنتدى ومنتدياتها الفرعية');

    let categories;
    try {
        const { data, error } = await supabase
            .from('forum_categories')
            .select(`
                id, name, display_order,
                forum_subforums (
                    id, name, description, threads_count, posts_count,
                    last_activity_at, display_order
                )
            `)
            .order('display_order');
        if (error) throw error;
        categories = Array.isArray(data) ? data : [];
    } catch (err) {
        if (token !== viewToken) return false;
        console.error('company-community: categories load failed', err);
        const body = bodyEl();
        if (body) {
            renderState(body, {
                variant: 'error',
                title: 'تعذّر تحميل مجتمع مدعوم',
                text: 'تحقق من اتصالك ثم أعد المحاولة.',
                action: { label: 'إعادة المحاولة', act: 'retry-categories', variant: 'btn-primary' }
            });
        }
        return false;
    }

    if (token !== viewToken) return false;
    categoriesCache = categories;
    renderCategories(categories);
    return true;
}

function renderCategories(categories) {
    container.innerHTML = shellHtml('تصنيفات المنتدى ومنتدياتها الفرعية');
    const body = bodyEl();
    if (!body) return;

    if (!categories.length) {
        renderState(body, {
            variant: 'empty',
            title: 'لا توجد أقسام متاحة حاليًا',
            text: 'ستظهر أقسام المجتمع هنا فور إتاحتها.'
        });
        return;
    }

    body.innerHTML = `
        <p class="panel-subtitle">${escapeHtml(READ_ONLY_NOTE)}</p>
        ${categories.map(category => {
            const subforums = [...(category.forum_subforums || [])]
                .sort((a, b) => count(a.display_order) - count(b.display_order));
            return `
            <h3 class="panel-title">${escapeHtml(category.name || 'قسم')}</h3>
            ${subforums.length ? `
            <ul class="company-sub-list">
                ${subforums.map(sub => `
                <li class="company-sub is-clickable" tabindex="0" role="button"
                    data-community-subforum="${escapeHtml(sub.id)}"
                    data-community-subforum-name="${escapeHtml(sub.name || '')}"
                    aria-label="فتح منتدى ${escapeHtml(sub.name || '')}">
                    <div class="company-sub-main">
                        <p class="company-sub-plan">${escapeHtml(sub.name || 'منتدى')}</p>
                        ${sub.description
                            ? `<p class="company-sub-dates">${escapeHtml(sub.description)}</p>` : ''}
                        <p class="company-sub-dates">${escapeHtml(
                            sub.last_activity_at
                                ? `آخر نشاط: ${formatDate(sub.last_activity_at)}`
                                : 'لا يوجد نشاط بعد')}</p>
                    </div>
                    <div class="company-sub-side">
                        <span class="pill">${escapeHtml(`${count(sub.threads_count)} موضوع`)}</span>
                        <span class="pill">${escapeHtml(`${count(sub.posts_count)} مشاركة`)}</span>
                    </div>
                </li>`).join('')}
            </ul>` : `
            <p class="panel-subtitle">لا توجد منتديات فرعية في هذا القسم بعد.</p>`}`;
        }).join('')}`;
}

function backToCategories() {
    if (categoriesCache) {
        ++viewToken;
        currentSubforum = null;
        currentThreadId = null;
        renderCategories(categoriesCache);
    } else {
        loadCategories();
    }
}

/* ── مواضيع منتدى فرعي ──────────────────────────────────────────────────── */

async function openSubforum(subforumId, subforumName) {
    if (!subforumId) return false;
    const token = ++viewToken;
    currentSubforum = { id: subforumId, name: subforumName || 'المنتدى' };
    currentThreadId = null;
    renderLoading(`مواضيع «${currentSubforum.name}» — الأحدث أولًا`);

    let threads;
    try {
        const { data, error } = await supabase
            .from('forum_threads')
            .select(`
                id, title, subforum_id, author_id, tags, is_pinned,
                replies_count, views_count, created_at, last_post_at,
                author:profiles(full_name)
            `)
            .eq('subforum_id', subforumId)
            .order('created_at', { ascending: false })
            .limit(THREADS_LIMIT);
        if (error) throw error;
        threads = Array.isArray(data) ? data : [];
    } catch (err) {
        if (token !== viewToken) return false;
        console.error('company-community: threads load failed', err);
        const body = bodyEl();
        if (body) {
            renderState(body, {
                variant: 'error',
                title: 'تعذّر تحميل المواضيع',
                text: 'تحقق من اتصالك ثم أعد المحاولة.',
                action: { label: 'إعادة المحاولة', act: 'retry-threads', variant: 'btn-primary' }
            });
            body.innerHTML += backButtonHtml('back-categories', 'عودة إلى الأقسام');
        }
        return false;
    }

    // الإعجاب مسجّل على الردود لا على الموضوع نفسه، فيُحسب لكل موضوع من
    // ردوده. فشل هذا الحساب لا يُسقط القائمة: يظهر العدّاد «—» بدل رقم خاطئ.
    const likesByThread = await fetchLikesByThread(threads.map(t => t.id));
    if (token !== viewToken) return false;
    renderThreads(threads, likesByThread);
    return true;
}

/** خريطة thread_id ← عدد إعجابات ردوده، أو null عند تعذّر الحساب. */
async function fetchLikesByThread(threadIds) {
    if (!threadIds.length) return new Map();
    try {
        const { data: replies, error: repliesError } = await supabase
            .from('forum_replies')
            .select('id, thread_id')
            .in('thread_id', threadIds);
        if (repliesError) throw repliesError;
        const replyRows = Array.isArray(replies) ? replies : [];
        if (!replyRows.length) return new Map(threadIds.map(id => [id, 0]));

        const { data: likes, error: likesError } = await supabase
            .from('forum_likes')
            .select('reply_id')
            .in('reply_id', replyRows.map(r => r.id));
        if (likesError) throw likesError;

        const threadByReply = new Map(replyRows.map(r => [r.id, r.thread_id]));
        const totals = new Map(threadIds.map(id => [id, 0]));
        (Array.isArray(likes) ? likes : []).forEach(like => {
            const threadId = threadByReply.get(like.reply_id);
            if (threadId !== undefined) totals.set(threadId, totals.get(threadId) + 1);
        });
        return totals;
    } catch (err) {
        console.error('company-community: thread likes count failed', err);
        return null;
    }
}

function renderThreads(threads, likesByThread) {
    container.innerHTML = shellHtml(`مواضيع «${currentSubforum.name}» — الأحدث أولًا`);
    const body = bodyEl();
    if (!body) return;

    const back = backButtonHtml('back-categories', 'عودة إلى الأقسام');
    if (!threads.length) {
        renderState(body, {
            variant: 'empty',
            title: 'لا توجد مواضيع في هذا المنتدى بعد',
            text: 'ستظهر المواضيع هنا فور نشرها.'
        });
        body.innerHTML += back;
        return;
    }

    body.innerHTML = `
        ${back}
        <ul class="company-sub-list">
            ${threads.map(thread => {
                const tags = Array.isArray(thread.tags) ? thread.tags : [];
                const likes = likesByThread ? likesByThread.get(thread.id) ?? 0 : null;
                return `
                <li class="company-sub is-clickable" tabindex="0" role="button"
                    data-community-thread="${escapeHtml(thread.id)}"
                    aria-label="فتح موضوع ${escapeHtml(thread.title || '')}">
                    <div class="company-sub-main">
                        <p class="company-sub-plan">${escapeHtml(thread.title || 'موضوع بلا عنوان')}</p>
                        <p class="company-sub-dates">${escapeHtml(
                            `${authorName(thread)} — ${formatDate(thread.created_at)}`)}</p>
                        ${tags.length ? `<p class="company-sub-dates">${tags
                            .map(tag => `<span class="pill">#${escapeHtml(tag)}</span>`).join(' ')}</p>` : ''}
                    </div>
                    <div class="company-sub-side">
                        ${thread.is_pinned ? '<span class="pill">مثبّت</span>' : ''}
                        <span class="pill">${escapeHtml(`${count(thread.replies_count)} رد`)}</span>
                        <span class="pill">${escapeHtml(`${count(thread.views_count)} مشاهدة`)}</span>
                        <span class="pill">${escapeHtml(
                            likes === null ? 'الإعجابات: —' : `${likes} إعجاب`)}</span>
                    </div>
                </li>`;
            }).join('')}
        </ul>
        <p class="panel-subtitle">${escapeHtml(READ_ONLY_NOTE)}</p>`;
}

function backToThreads() {
    if (currentSubforum) openSubforum(currentSubforum.id, currentSubforum.name);
    else backToCategories();
}

/* ── فتح موضوع ──────────────────────────────────────────────────────────── */

async function openThread(threadId) {
    if (!threadId) return false;
    const token = ++viewToken;
    currentThreadId = threadId;
    renderLoading('جارٍ فتح الموضوع…');

    // عدّاد المشاهدات: يُنادى عند الفتح كما في صفحة المنتدى، وفشله
    // (صلاحيات غير مُتحققة لمستخدم الشركة) لا يمنع قراءة الموضوع.
    try {
        const { error: rpcError } = await supabase
            .rpc('increment_thread_views', { thread_id: threadId });
        if (rpcError) throw rpcError;
    } catch (err) {
        console.error('company-community: increment_thread_views failed', err);
    }
    if (token !== viewToken) return false;

    let thread;
    try {
        const { data, error } = await supabase
            .from('forum_threads')
            .select(`
                id, title, subforum_id, author_id, content, tags, is_pinned,
                replies_count, views_count, created_at, last_post_at,
                author:profiles(full_name, role),
                replies:forum_replies(
                    id, thread_id, author_id, parent_id, content, created_at,
                    author:profiles(full_name, role)
                )
            `)
            .eq('id', threadId)
            .single();
        if (error) throw error;
        thread = data;
    } catch (err) {
        if (token !== viewToken) return false;
        console.error('company-community: thread load failed', err);
        const body = bodyEl();
        if (body) {
            renderState(body, {
                variant: 'error',
                title: 'تعذّر فتح الموضوع',
                text: 'تحقق من اتصالك ثم أعد المحاولة.',
                action: { label: 'إعادة المحاولة', act: 'retry-thread', variant: 'btn-primary' }
            });
            body.innerHTML += backButtonHtml(
                currentSubforum ? 'back-threads' : 'back-categories',
                currentSubforum ? 'عودة إلى المواضيع' : 'عودة إلى الأقسام');
        }
        return false;
    }

    const replies = [...(thread.replies || [])]
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const likesByReply = await fetchLikesByReply(replies.map(r => r.id));
    if (token !== viewToken) return false;
    renderThread(thread, replies, likesByReply);
    return true;
}

/** خريطة reply_id ← عدد الإعجابات، أو null عند تعذّر الحساب. */
async function fetchLikesByReply(replyIds) {
    if (!replyIds.length) return new Map();
    try {
        const { data, error } = await supabase
            .from('forum_likes')
            .select('reply_id')
            .in('reply_id', replyIds);
        if (error) throw error;
        const totals = new Map(replyIds.map(id => [id, 0]));
        (Array.isArray(data) ? data : []).forEach(like => {
            if (totals.has(like.reply_id)) {
                totals.set(like.reply_id, totals.get(like.reply_id) + 1);
            }
        });
        return totals;
    } catch (err) {
        console.error('company-community: reply likes count failed', err);
        return null;
    }
}

function postHtml({ title, author, role, createdAt, content, metaPills }) {
    return `
        <article class="company-sub" style="align-items:flex-start;">
            <div class="company-sub-main">
                ${title ? `<p class="company-sub-plan">${escapeHtml(title)}</p>` : ''}
                <p class="company-sub-dates">${escapeHtml(
                    `${author} — ${formatDate(createdAt)}`)}</p>
                <p style="white-space:pre-wrap; overflow-wrap:anywhere;">${escapeHtml(content || '')}</p>
            </div>
            <div class="company-sub-side">
                ${role ? `<span class="pill">${escapeHtml(role)}</span>` : ''}
                ${metaPills}
            </div>
        </article>`;
}

function renderThread(thread, replies, likesByReply) {
    container.innerHTML = shellHtml('موضوع من مجتمع مدعوم');
    const body = bodyEl();
    if (!body) return;

    const totalLikes = likesByReply
        ? [...likesByReply.values()].reduce((sum, n) => sum + n, 0)
        : null;
    const tags = Array.isArray(thread.tags) ? thread.tags : [];
    const back = backButtonHtml(
        currentSubforum ? 'back-threads' : 'back-categories',
        currentSubforum ? 'عودة إلى المواضيع' : 'عودة إلى الأقسام');

    body.innerHTML = `
        ${back}
        ${postHtml({
            title: thread.title || 'موضوع بلا عنوان',
            author: authorName(thread),
            role: thread.author?.role || '',
            createdAt: thread.created_at,
            content: thread.content,
            metaPills: `
                ${thread.is_pinned ? '<span class="pill">مثبّت</span>' : ''}
                <span class="pill">${escapeHtml(`${count(thread.views_count)} مشاهدة`)}</span>
                <span class="pill">${escapeHtml(`${replies.length} رد`)}</span>
                <span class="pill">${escapeHtml(
                    totalLikes === null ? 'الإعجابات: —' : `${totalLikes} إعجاب`)}</span>
                ${tags.map(tag => `<span class="pill">#${escapeHtml(tag)}</span>`).join('')}`
        })}
        <h3 class="panel-title">الردود (${escapeHtml(String(replies.length))})</h3>
        ${replies.length ? `
        <div class="company-sub-list">
            ${replies.map(reply => {
                const likes = likesByReply ? likesByReply.get(reply.id) ?? 0 : null;
                return postHtml({
                    title: '',
                    author: authorName(reply),
                    role: reply.author?.role || '',
                    createdAt: reply.created_at,
                    content: reply.content,
                    metaPills: `
                        ${reply.parent_id ? '<span class="pill">رد على تعليق سابق</span>' : ''}
                        <span class="pill">${escapeHtml(
                            likes === null ? 'الإعجابات: —' : `${likes} إعجاب`)}</span>`
                });
            }).join('')}
        </div>` : `
        <p class="panel-subtitle">لا توجد ردود على هذا الموضوع بعد.</p>`}
        <p class="panel-subtitle">${escapeHtml(READ_ONLY_NOTE)}</p>
        ${back}`;
}
