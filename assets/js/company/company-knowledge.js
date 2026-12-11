/**
 * company-knowledge.js — قاعدة المعرفة داخل لوحة الشركة.
 *
 * قسم أصلي في اللوحة: قائمة المقالات المنشورة وبحثها وتصفيتها بالتصنيف
 * وقراءة المقال كاملًا تتم كلها هنا، بلا أي تنقّل خارج اللوحة.
 *
 * كل القراءة عبر الوحدة المشتركة assets/js/customer/help-data.js (نفس
 * مصدر مقالات المساعدة في company-support.js)، وكل حالات العرض عبر
 * portal-ui.js. متن المقال يُعرض بـ renderArticleHtml المشترك — يهرب كل
 * نص ويبني الوسوم بنفسه، فلا يُحقن محتوى خام في صفحة فيها جلسة الشركة.
 * قراءة فقط: لا كتابة في أي جدول من هنا.
 */

import {
    fetchArticles, searchArticles, fetchArticle, fetchCategories, markArticleViewed
} from '/assets/js/customer/help-data.js';
import {
    escapeHtml, formatDate, renderState, renderSkeletonLines
} from '/assets/js/customer/portal-ui.js';
import { renderArticleHtml } from '/assets/js/customer/help-article-model.js';

const PAGE_SIZE = 12;

let container = null;
let wiredContainer = null; // مستمعا التفويض يُربطان مرة واحدة لكل حاوية

/* حالة القائمة الحالية — تُصفَّر مع كل تحميل أساسي للقسم. */
let term = '';
let category = null;
let items = [];
let total = null;      // معروف في التصفح فقط؛ البحث يرجع مصفوفة بلا مجموع
let hasMore = false;
let loadingMore = false;
let requestSeq = 0;    // يمنع نتيجة بحث قديم من الكتابة فوق نتيجة أحدث

export function initCompanyKnowledge() {
    container = document.getElementById('companyKnowledge');
}

/**
 * يرسم القسم ويحمّل صفحته الأولى.
 * يرجّع true عند النجاح، و false عند فشل التحميل الأساسي للمقالات
 * فيعيد المُحمِّل المحاولة عند إعادة فتح القسم.
 */
export async function loadCompanyKnowledge() {
    if (!container) container = document.getElementById('companyKnowledge');
    if (!container) return false;

    term = '';
    category = null;
    items = [];
    total = null;
    hasMore = false;
    loadingMore = false;

    container.innerHTML = `
        <section class="panel" aria-labelledby="companyKnowledgeHeading">
            <div class="panel-header">
                <div>
                    <h2 class="panel-title" id="companyKnowledgeHeading">قاعدة المعرفة</h2>
                    <p class="panel-subtitle">مقالات مساعدة منشورة، تُقرأ هنا داخل اللوحة</p>
                </div>
            </div>
            <div class="form-grid">
                <div class="form-field">
                    <label for="companyKnowledgeSearch">ابحث في قاعدة المعرفة</label>
                    <input type="search" id="companyKnowledgeSearch" class="form-control"
                        placeholder="ابحث في المقالات…" autocomplete="off">
                </div>
                <div class="form-field" id="companyKnowledgeCategoryField" hidden>
                    <label for="companyKnowledgeCategory">التصنيف</label>
                    <select id="companyKnowledgeCategory" class="form-control">
                        <option value="">كل التصنيفات</option>
                    </select>
                </div>
            </div>
            <div id="companyKnowledgeBody"></div>
        </section>`;

    const search = container.querySelector('#companyKnowledgeSearch');
    let debounce;
    search?.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
            term = search.value.trim();
            loadFirstPage();
        }, 250);
    });

    container.querySelector('#companyKnowledgeCategory')?.addEventListener('change', (event) => {
        category = event.target.value || null;
        loadFirstPage();
    });

    if (wiredContainer !== container) {
        container.addEventListener('click', onClick);
        container.addEventListener('keydown', onKeydown);
        wiredContainer = container;
    }

    /* التصنيفات مساعِدة: فشلها يخفي المصفاة فقط ولا يُفشل القسم. */
    const [, articlesOk] = await Promise.all([loadCategories(), loadFirstPage()]);
    return articlesOk;
}

function bodyEl() {
    return container?.querySelector('#companyKnowledgeBody') || null;
}

async function loadCategories() {
    const result = await fetchCategories();
    const field = container?.querySelector('#companyKnowledgeCategoryField');
    const select = container?.querySelector('#companyKnowledgeCategory');
    if (!field || !select) return;
    if (!result.ok || !Array.isArray(result.data) || !result.data.length) {
        field.hidden = true;
        return;
    }
    select.innerHTML = '<option value="">كل التصنيفات</option>' + result.data.map(({ category: name, count }) =>
        `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${escapeHtml(String(count))})</option>`
    ).join('');
    select.value = category || '';
    field.hidden = false;
}

/* ── القائمة: تصفح / بحث / ترقيم ────────────────────────────────────────── */

/** صفحة واحدة من المصدر المناسب: بحث عند وجود نص، وتصفح بدونه. */
async function fetchPage(offset) {
    if (term) {
        const result = await searchArticles(term, { category, limit: PAGE_SIZE, offset });
        if (!result.ok) return { ok: false, error: result.error };
        const page = Array.isArray(result.data) ? result.data : [];
        return { ok: true, page, total: null, hasMore: page.length >= PAGE_SIZE };
    }
    const result = await fetchArticles({ category, limit: PAGE_SIZE, offset });
    if (!result.ok) return { ok: false, error: result.error };
    const page = result.data?.items || [];
    const count = typeof result.data?.total === 'number' ? result.data.total : page.length;
    return { ok: true, page, total: count, hasMore: offset + page.length < count };
}

async function loadFirstPage() {
    const box = bodyEl();
    if (!box) return false;
    const seq = ++requestSeq;
    renderSkeletonLines(box, 4);

    const result = await fetchPage(0);
    if (seq !== requestSeq) return true; // وصلت نتيجة أحدث؛ لا نكتب فوقها

    if (!result.ok) {
        items = [];
        hasMore = false;
        renderState(box, {
            variant: 'error',
            title: term ? 'تعذّر تنفيذ البحث' : 'تعذّر تحميل المقالات',
            text: result.error || 'تحقق من اتصالك ثم أعد المحاولة.',
            action: { label: 'إعادة المحاولة', act: 'knowledge-retry', variant: 'btn-primary' }
        });
        return false;
    }

    items = result.page;
    total = result.total;
    hasMore = result.hasMore;
    renderList();
    return true;
}

async function loadMore() {
    if (loadingMore || !hasMore) return;
    const seq = requestSeq;
    loadingMore = true;
    renderList();

    const result = await fetchPage(items.length);
    loadingMore = false;
    if (seq !== requestSeq) return; // تغيّر البحث أو التصنيف أثناء التحميل

    if (!result.ok) {
        /* ما وصل فعلًا يبقى معروضًا؛ الخطأ على زر المزيد وحده. */
        hasMore = true;
        renderList(result.error || 'تعذّر تحميل المزيد. حاول مرة أخرى.');
        return;
    }

    items = items.concat(result.page);
    total = result.total;
    hasMore = result.hasMore && result.page.length > 0;
    renderList();
}

function articleRow(article) {
    const meta = [
        article.category || '',
        article.published_at ? `نُشر ${formatDate(article.published_at)}` : '',
        Number(article.view_count) > 0 ? `${article.view_count} قراءة` : ''
    ].filter(Boolean).join(' · ');
    return `
        <li class="company-sub is-clickable" data-knowledge-open="${escapeHtml(article.id)}"
            tabindex="0" role="button" aria-label="فتح مقال: ${escapeHtml(article.title || '')}">
            <div class="company-sub-main">
                <p class="company-sub-plan">${escapeHtml(article.title || '')}</p>
                ${article.excerpt ? `<p class="company-sub-dates">${escapeHtml(article.excerpt)}</p>` : ''}
                ${meta ? `<p class="company-sub-dates">${escapeHtml(meta)}</p>` : ''}
            </div>
            <div class="company-sub-side">
                <span class="pill">قراءة المقال</span>
            </div>
        </li>`;
}

function renderList(moreError = '') {
    const box = bodyEl();
    if (!box) return;

    if (!items.length) {
        renderState(box, {
            variant: 'empty',
            title: term
                ? 'لا توجد مقالات مطابقة لبحثك'
                : (category ? 'لا توجد مقالات في هذا التصنيف' : 'لا توجد مقالات منشورة بعد'),
            text: term
                ? 'جرّب كلمات أخرى أقصر، أو امسح البحث لتصفح كل المقالات.'
                : (category
                    ? 'جرّب تصنيفًا آخر، أو اعرض كل التصنيفات.'
                    : 'ستظهر المقالات هنا فور نشرها.')
        });
        return;
    }

    box.innerHTML = `
        ${term || category ? `<p class="panel-subtitle">${escapeHtml(
            term ? `نتائج البحث عن «${term}»` : `مقالات تصنيف «${category}»`
        )}${total !== null ? ` — ${escapeHtml(String(total))} مقال` : ''}</p>` : ''}
        <ul class="company-sub-list">${items.map(articleRow).join('')}</ul>
        ${moreError ? `<p class="company-notice company-notice--danger" role="alert">${escapeHtml(moreError)}</p>` : ''}
        ${hasMore ? `
        <div class="company-form-actions">
            <button type="button" class="btn btn-secondary" data-knowledge-action="more"
                ${loadingMore ? 'disabled' : ''}>${loadingMore ? 'جارٍ التحميل…' : 'عرض المزيد من المقالات'}</button>
        </div>` : ''}`;
}

/* ── المقال كاملًا داخل القسم ───────────────────────────────────────────── */

async function openArticle(id) {
    const box = bodyEl();
    if (!box || !id) return;
    const seq = ++requestSeq;
    renderSkeletonLines(box, 5);

    const result = await fetchArticle(id);
    if (seq !== requestSeq) return;

    if (!result.ok || !result.data) {
        renderState(box, {
            variant: 'error',
            title: 'تعذّر فتح المقال',
            text: result.error || 'ربما أُزيل المقال أو لم يعد منشورًا.',
            action: { label: 'العودة إلى قائمة المقالات', act: 'knowledge-back', variant: 'btn-primary' }
        });
        return;
    }

    const article = result.data;
    const meta = [
        article.category || '',
        article.published_at ? `نُشر ${formatDate(article.published_at)}` : '',
        Number(article.view_count) > 0 ? `${article.view_count} قراءة` : ''
    ].filter(Boolean).join(' · ');

    box.innerHTML = `
        <div class="company-form-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-knowledge-action="back">‹ العودة إلى قائمة المقالات</button>
        </div>
        <h3 class="panel-title">${escapeHtml(article.title || '')}</h3>
        ${meta ? `<p class="panel-subtitle">${escapeHtml(meta)}</p>` : ''}
        ${article.excerpt ? `<p>${escapeHtml(article.excerpt)}</p>` : ''}
        <div>${renderArticleHtml(article.content)}</div>
        <div class="company-form-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-knowledge-action="back">‹ العودة إلى قائمة المقالات</button>
        </div>`;

    /* عدّاد قراءة إحصائي عبر الدالة المحصورة في الوحدة المشتركة؛
       فشله لا يمنع القراءة ولا يُعرض على المستخدم. */
    markArticleViewed(article.id);
}

/* العودة تعيد رسم القائمة كما كانت — البحث والتصنيف والترقيم محفوظة. */
function backToList() {
    requestSeq++;
    renderList();
}

/* ── الأحداث ────────────────────────────────────────────────────────────── */

function onClick(event) {
    const open = event.target.closest('[data-knowledge-open]');
    if (open) {
        openArticle(open.getAttribute('data-knowledge-open'));
        return;
    }
    const action = event.target.closest('[data-knowledge-action]')?.getAttribute('data-knowledge-action')
        || event.target.closest('[data-action]')?.getAttribute('data-action');
    if (action === 'more') loadMore();
    else if (action === 'back' || action === 'knowledge-back') backToList();
    else if (action === 'knowledge-retry') loadFirstPage();
}

function onKeydown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const open = event.target.closest?.('[data-knowledge-open]');
    if (!open) return;
    event.preventDefault();
    openArticle(open.getAttribute('data-knowledge-open'));
}
