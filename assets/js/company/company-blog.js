/**
 * company-blog.js — قسم «المدونة» داخل لوحة الشركة.
 *
 * قراءة فقط، وداخل القسم نفسه: الفهرس والبحث والتصفية والترقيم وفتح
 * المقال والمقالات المرتبطة كلها تُرسم هنا، بلا مغادرة اللوحة إلى أي
 * صفحة خارجية. طبقة البيانات والتنسيق مشتركة مع سطح المدونة العام:
 *   assets/js/blog/blog-data.js   جلب الفهرس والمقال والمرتبط (قراءة فقط)
 *   assets/js/blog/blog-model.js  تنسيق التاريخ والمتن الآمن والترقيم
 *
 * لا دوال تحرير هنا إطلاقًا: هذا قسم قراءة، والتحرير ليس من وظيفة لوحة
 * الشركة. العدّاد الوحيد المكتوب هو عدّاد المشاهدة عبر RPC القائم.
 */

import { fetchFeed, fetchPost, fetchRelated, fetchCategories, fetchTags, countView }
    from '/assets/js/blog/blog-data.js';
import {
    PAGE_SIZE, paginationState, formatDate, readingMinutes,
    deriveExcerpt, renderArticleHtml, formatCount, safeUrl
} from '/assets/js/blog/blog-model.js';
import { escapeHtml, renderState, renderSkeletonLines }
    from '/assets/js/customer/portal-ui.js';

let container = null;

/* حالة الفهرس تبقى بعد فتح مقال والعودة: القارئ يرجع لما كان يتصفّحه،
   لا إلى أول صفحة بلا تصفية. */
const state = { query: '', category: null, tag: null, page: 1 };
let categories = [];
let tags = [];
let lastFeed = null;          // { rows, total } لآخر فهرس ناجح
let lastFeedKey = '';         // معاملات ذلك الفهرس — العودة لا تعرض نتيجة تصفية أخرى
let requestToken = 0;         // ردّ نداء قديم لا يدوس على نتيجة أحدث
const countedSlugs = new Set(); // مشاهدة واحدة لكل مقال في الجلسة

export function initCompanyBlog() {
    container = document.getElementById('companyBlog');
}

/**
 * يرسم القسم ويحمّل الفهرس. يرجع true عند نجاح التحميل الأساسي
 * (الفهرس)، وfalse عند فشله — فشل التصنيفات أو الوسوم وحده لا يُسقط
 * القسم، بل يُخفي أداة التصفية الخاصة به.
 */
export async function loadCompanyBlog() {
    if (!container) return false;

    renderListShell();
    renderSkeletonLines(resultsBox(), 4);

    const [feed, cats, tagList] = await Promise.all([
        fetchFeed(feedParams()),
        fetchCategories(),
        fetchTags()
    ]);

    if (cats.ok) categories = cats.data || [];
    if (tagList.ok) tags = tagList.data || [];
    paintCategoryOptions();
    paintTagChips();

    if (!feed.ok) {
        paintFeedError();
        return false;
    }

    lastFeed = feed.data;
    lastFeedKey = JSON.stringify(feedParams());
    paintFeed();
    return true;
}

/* ── هيكل الفهرس ────────────────────────────────────────────────────────── */

function feedParams() {
    return {
        query: state.query || null,
        category: state.category,
        tag: state.tag,
        limit: PAGE_SIZE,
        offset: (state.page - 1) * PAGE_SIZE
    };
}

function resultsBox() {
    return document.getElementById('companyBlogResults');
}

function renderListShell() {
    container.innerHTML = `
        <section class="panel" aria-labelledby="companyBlogHeading">
            <div class="panel-header">
                <div>
                    <h2 class="panel-title" id="companyBlogHeading">المدونة</h2>
                    <p class="panel-subtitle">مقالات فريق مدعوم، تُقرأ هنا داخل اللوحة</p>
                </div>
            </div>
            <div class="form-grid">
                <div class="form-field">
                    <label for="companyBlogSearch">ابحث في المقالات</label>
                    <input type="search" id="companyBlogSearch" class="form-control"
                           placeholder="ابحث بعنوان أو موضوع…"
                           value="${escapeHtml(state.query)}">
                </div>
                <div class="form-field">
                    <label for="companyBlogCategory">التصنيف</label>
                    <select id="companyBlogCategory" class="form-control">
                        <option value="">كل التصنيفات</option>
                    </select>
                </div>
            </div>
            <div id="companyBlogTags" class="scope-chips" hidden></div>
            <div id="companyBlogResults" aria-live="polite"></div>
            <nav id="companyBlogPagination" class="company-actions"
                 aria-label="صفحات المقالات"></nav>
        </section>`;

    const search = document.getElementById('companyBlogSearch');
    let debounce;
    search?.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
            state.query = search.value.trim();
            state.page = 1;
            refreshFeed();
        }, 300);
    });

    document.getElementById('companyBlogCategory')?.addEventListener('change', (event) => {
        state.category = event.target.value || null;
        state.page = 1;
        refreshFeed();
    });

    /* تفويض واحد على الحاوية الطازجة: البطاقات والترقيم والوسوم تُعاد
       رسمها، فربط كل زر على حدة كان سيضيع مع أول إعادة رسم. */
    container.querySelector('.panel')?.addEventListener('click', onListClick);
}

function onListClick(event) {
    const openBtn = event.target.closest('[data-open-slug]');
    if (openBtn) { openPost(openBtn.dataset.openSlug); return; }

    const tagBtn = event.target.closest('[data-blog-tag]');
    if (tagBtn) {
        const value = tagBtn.dataset.blogTag || null;
        state.tag = state.tag === value ? null : value;
        state.page = 1;
        paintTagChips();
        refreshFeed();
        return;
    }

    const pageBtn = event.target.closest('[data-blog-page]');
    if (pageBtn && !pageBtn.disabled) {
        const target = Number(pageBtn.dataset.blogPage) || 1;
        if (target === state.page) return;
        state.page = target;
        refreshFeed();
        return;
    }

    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn) return;
    if (actionBtn.dataset.action === 'retry-feed') refreshFeed();
    if (actionBtn.dataset.action === 'clear-filters') {
        state.query = '';
        state.category = null;
        state.tag = null;
        state.page = 1;
        renderListShell();
        paintCategoryOptions();
        paintTagChips();
        refreshFeed();
    }
}

function paintCategoryOptions() {
    const select = document.getElementById('companyBlogCategory');
    if (!select) return;
    /* تصنيف بلا مقالات طريق مسدود، فلا يُعرض في التصفية. */
    const withPosts = categories.filter(c => Number(c.post_count) > 0);
    select.innerHTML = '<option value="">كل التصنيفات</option>' + withPosts.map(c => `
        <option value="${escapeHtml(c.slug)}"${state.category === c.slug ? ' selected' : ''}>
            ${escapeHtml(c.name)} (${Number(c.post_count)})
        </option>`).join('');
    select.disabled = withPosts.length === 0;
}

function paintTagChips() {
    const box = document.getElementById('companyBlogTags');
    if (!box) return;
    if (!tags.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = tags.map(t => `
        <button type="button" class="btn ${state.tag === t.tag ? 'btn-primary' : 'btn-secondary'}"
                data-blog-tag="${escapeHtml(t.tag)}"
                aria-pressed="${state.tag === t.tag ? 'true' : 'false'}">
            #${escapeHtml(t.tag)}
        </button>`).join('');
}

/* ── الفهرس ─────────────────────────────────────────────────────────────── */

async function refreshFeed() {
    const box = resultsBox();
    if (!box) return;
    renderSkeletonLines(box, 4);
    paintPagination(0);

    const token = ++requestToken;
    const result = await fetchFeed(feedParams());
    if (token !== requestToken || !resultsBox()) return;

    if (!result.ok) { paintFeedError(); return; }
    lastFeed = result.data;
    lastFeedKey = JSON.stringify(feedParams());
    paintFeed();
}

function paintFeedError() {
    const box = resultsBox();
    if (!box) return;
    renderState(box, {
        variant: 'error',
        title: 'تعذّر تحميل المقالات',
        text: 'تحقق من اتصالك ثم حاول مرة أخرى.',
        action: { label: 'إعادة المحاولة', act: 'retry-feed' }
    });
    paintPagination(0);
}

function paintFeed() {
    const box = resultsBox();
    if (!box || !lastFeed) return;
    const { rows, total } = lastFeed;

    if (!rows.length) {
        const filtered = Boolean(state.query || state.category || state.tag);
        renderState(box, {
            variant: 'empty',
            title: filtered ? 'لا توجد مقالات مطابقة' : 'لا توجد مقالات منشورة بعد',
            text: filtered ? 'جرّب كلمة أخرى أو ألغِ التصفية.' : '',
            action: filtered ? { label: 'عرض كل المقالات', act: 'clear-filters' } : undefined
        });
        paintPagination(0);
        return;
    }

    box.innerHTML = `
        <p class="company-sub-dates">${escapeHtml(
            total === 1 ? 'مقال واحد' : `${total} مقالًا`)}</p>
        <ul class="company-sub-list">
            ${rows.map(post => cardHtml(post)).join('')}
        </ul>`;
    paintPagination(total);
}

function cardHtml(post) {
    const cover = safeUrl(post.cover_url);
    const excerpt = post.excerpt || deriveExcerpt(post.subtitle, 150);
    const meta = [
        formatDate(post.published_at),
        `${post.reading_minutes || 1} دقيقة قراءة`
    ];
    if (post.view_count > 0) meta.push(`${formatCount(post.view_count)} قراءة`);

    return `
        <li class="company-sub">
            ${cover ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(post.cover_alt || '')}"
                            loading="lazy"
                            style="width:96px;height:64px;object-fit:cover;border-radius:8px;flex:none">` : ''}
            <div class="company-sub-main">
                ${post.category_name
                    ? `<span class="pill">${escapeHtml(post.category_name)}</span>` : ''}
                <p class="company-sub-plan">${escapeHtml(post.title || '')}</p>
                ${excerpt ? `<p class="company-sub-dates">${escapeHtml(excerpt)}</p>` : ''}
                <p class="company-sub-dates">${escapeHtml(meta.join(' · '))}</p>
            </div>
            <div class="company-sub-side">
                <button type="button" class="btn btn-secondary"
                        data-open-slug="${escapeHtml(post.slug)}">قراءة المقال</button>
            </div>
        </li>`;
}

function paintPagination(total) {
    const nav = document.getElementById('companyBlogPagination');
    if (!nav) return;
    const paging = paginationState(total, state.page);
    if (paging.pages <= 1) { nav.innerHTML = ''; return; }

    const button = (label, target, { disabled = false, current = false } = {}) => `
        <button type="button" class="btn ${current ? 'btn-primary' : 'btn-secondary'}"
                data-blog-page="${target}"${disabled ? ' disabled' : ''}
                ${current ? 'aria-current="page"' : ''}>${escapeHtml(label)}</button>`;

    nav.innerHTML = [
        button('السابق', paging.page - 1, { disabled: !paging.hasPrev }),
        ...paging.window.map(n => button(String(n), n, { current: n === paging.page })),
        button('التالي', paging.page + 1, { disabled: !paging.hasNext })
    ].join('');
}

/* ── المقال الكامل ──────────────────────────────────────────────────────── */

async function openPost(slug) {
    if (!slug || !container) return;
    const token = ++requestToken;

    container.innerHTML = `
        <section class="panel" aria-labelledby="companyBlogArticleHeading">
            <div class="company-form-actions">
                <button type="button" class="btn btn-secondary" data-blog-back>
                    العودة إلى قائمة المقالات
                </button>
            </div>
            <div id="companyBlogArticle"></div>
        </section>`;
    container.querySelector('[data-blog-back]')
        ?.addEventListener('click', backToList);
    container.scrollIntoView({ block: 'start' });

    const box = document.getElementById('companyBlogArticle');
    renderSkeletonLines(box, 6);

    const result = await fetchPost(slug);
    if (token !== requestToken || !document.getElementById('companyBlogArticle')) return;

    if (!result.ok) {
        renderState(box, {
            variant: 'error',
            title: 'تعذّر تحميل المقال',
            text: 'تحقق من اتصالك ثم حاول مرة أخرى.',
            action: { label: 'إعادة المحاولة', act: 'retry-post' }
        });
        box.querySelector('[data-action="retry-post"]')
            ?.addEventListener('click', () => openPost(slug));
        return;
    }

    const post = result.data;
    if (!post) {
        renderState(box, {
            variant: 'empty',
            title: 'هذا المقال غير متاح',
            text: 'ربما أُزيل أو لم يُنشر بعد. عد إلى القائمة واختر مقالًا آخر.'
        });
        return;
    }

    if (!countedSlugs.has(slug)) {
        countedSlugs.add(slug);
        countView(slug);
    }

    paintArticle(box, post);
    loadRelated(post.slug);
}

function paintArticle(box, post) {
    const cover = safeUrl(post.cover_url);
    const minutes = post.reading_minutes || readingMinutes(post.content);
    const meta = [
        post.author_name || 'فريق مدعوم',
        formatDate(post.published_at),
        `${minutes} دقيقة قراءة`
    ];
    if (post.view_count > 0) meta.push(`${formatCount(post.view_count)} قراءة`);
    const postTags = Array.isArray(post.tags) ? post.tags : [];

    box.innerHTML = `
        ${post.category?.name
            ? `<span class="pill">${escapeHtml(post.category.name)}</span>` : ''}
        <h2 class="panel-title" id="companyBlogArticleHeading">${escapeHtml(post.title || '')}</h2>
        ${post.subtitle
            ? `<p class="panel-subtitle">${escapeHtml(post.subtitle)}</p>` : ''}
        <p class="company-sub-dates">${escapeHtml(meta.join(' · '))}</p>
        ${post.author_title
            ? `<p class="company-sub-dates">${escapeHtml(post.author_title)}</p>` : ''}
        ${cover ? `<img src="${escapeHtml(cover)}"
                        alt="${escapeHtml(post.cover_alt || post.title || '')}"
                        loading="lazy"
                        style="max-width:100%;height:auto;border-radius:8px">` : ''}
        <div class="company-blog-body">${renderArticleHtml(post.content)}</div>
        ${postTags.length ? `
        <div class="scope-chips">
            ${postTags.map(tag => `
                <button type="button" class="btn btn-secondary" data-blog-tag-open="${escapeHtml(tag)}">
                    #${escapeHtml(tag)}
                </button>`).join('')}
        </div>` : ''}
        <div id="companyBlogRelated"></div>`;

    /* وسم داخل المقال يقود إلى فهرس مصفّى به — داخل القسم نفسه. */
    box.querySelectorAll('[data-blog-tag-open]').forEach(btn => {
        btn.addEventListener('click', () => {
            state.tag = btn.dataset.blogTagOpen || null;
            state.page = 1;
            backToList();
        });
    });
}

async function loadRelated(slug) {
    const box = document.getElementById('companyBlogRelated');
    if (!box) return;

    const result = await fetchRelated(slug, 3);
    /* المرتبط إضافة لا أساس: فشله أو فراغه يُخفي القسم بصمت بدل أن
       يضع رسالة خطأ تحت مقال قُرئ بنجاح. */
    if (!result.ok || !result.data?.length) return;
    if (!document.getElementById('companyBlogRelated')) return;

    box.innerHTML = `
        <h3 class="panel-title">مقالات مرتبطة</h3>
        <ul class="company-sub-list">
            ${result.data.map(post => cardHtml(post)).join('')}
        </ul>`;
    box.querySelectorAll('[data-open-slug]').forEach(btn => {
        btn.addEventListener('click', () => openPost(btn.dataset.openSlug));
    });
}

/** العودة ترسم الفهرس من آخر نتيجة ناجحة إن وُجدت، بلا رحلة شبكة. */
function backToList() {
    renderListShell();
    paintCategoryOptions();
    paintTagChips();
    if (lastFeed && lastFeedKey === JSON.stringify(feedParams())) paintFeed();
    else refreshFeed();
    container.scrollIntoView({ block: 'start' });
}
