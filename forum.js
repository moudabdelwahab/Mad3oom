import { SUPABASE_CONFIG } from './supabase-config.js';
import { requireAuth } from './auth-client.js';
import { initCustomerSidebar } from './assets/js/customer-sidebar.js';
import { initSidebar as initAdminSidebar } from './assets/js/admin/sidebar.js';
import { platformAuthority } from './assets/js/platform-authority.js';
// مكتبة تنقية HTML — ضرورية لأن محرر الموضوع/الرد (contenteditable) يولّد HTML حقيقي
// (Bold/Italic/Links/Code) لا يمكن تنظيفه بمجرد escape كامل بدون تكسير التنسيق المشروع.
// ملحوظة: لو المشروع يستخدم bundler (npm/vite/webpack) يُفضّل تثبيتها محليًا بـ
// `npm install dompurify` واستيرادها من 'dompurify' بدلاً من رابط CDN.
import DOMPurify from 'https://cdn.jsdelivr.net/npm/dompurify@3.1.6/dist/purify.es.mjs';

// إعدادات DOMPurify: تسمح فقط بعناصر التنسيق الأساسية المتوفرة في شريط أدوات
// المحرر (Bold, Italic, List, Link, Code) وتمنع أي عنصر/خاصية أخرى (script, onerror...).
const FORUM_SANITIZE_CONFIG = {
    ALLOWED_TAGS: ['b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'a', 'code', 'pre', 'br', 'p', 'span', 'img'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'src', 'alt'],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i
};

function sanitizeForumHtml(html) {
    return DOMPurify.sanitize(html || '', FORUM_SANITIZE_CONFIG);
}

/**
 * تنقية الروابط (URLs) قبل استخدامها في خصائص مثل src/href لمنع
 * بروتوكولات خطيرة مثل javascript:
 */
function sanitizeUrl(url) {
    // R-7أ: صور رمزية المنتدى: المصدر المثبت الوحيد رفع avatars إلى Supabase Storage
    // (account-service uploadAvatar/getPublicUrl) ومسار داخلي؛ لا صورة خارجية مثبتة.
    // الناتج مهرّب لسياق سمة HTML.
    // أي مضيف آخر أو مخطط آخر أو userinfo أو منفذ غير قياسي يُرفض؛
    // //host خارجي صريح لا داخلي فيُرقّى https ويخضع لنفس القائمة،
    // وhttp يُرقّى https (لا مصدر http مشروع مثبت)، والشرطة العكسية
    // والمسافة والاقتباس مرفوضة في أي موضع فلا تجاوز /\evil.
    if (!url || typeof url !== 'string') return '';
    const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!cleaned || /[\s\\"'<>`]/.test(cleaned)) return '';
    if ((cleaned.startsWith('/') && !cleaned.startsWith('//')) || cleaned.startsWith('./')) {
        return escapeHtml(cleaned); // مسار داخلي على نفس الأصل
    }
    let parsed;
    try {
        parsed = new URL(cleaned.startsWith('//') ? `https:${cleaned}` : cleaned);
    } catch { return ''; }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
        || parsed.username || parsed.password || parsed.port) return '';
    const isStorage = parsed.hostname === 'srnelrdpqkcntbgudyto.supabase.co'
        && parsed.pathname.startsWith('/storage/v1/object/');
    if (!isStorage) return '';
    parsed.protocol = 'https:';
    return escapeHtml(parsed.href);
}

// Initialize Supabase client
// Note: We use the global 'supabase' object provided by the CDN script
const supabaseClient = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);

let currentUser = null;
// إشراف المنتدى: سياسات forum_* ← is_admin() (117) — الأدمن، أو مالك المنصة في سياقه
let isForumAdmin = false;
let currentView = 'categories'; // categories, subforum, thread
let currentSubforumId = null;
let currentThreadId = null;

// --- DOM Elements ---
const forumContent = document.getElementById('forumContent');
const createThreadBtn = document.getElementById('createNewThread');
const threadModal = document.getElementById('threadModal');
const threadForm = document.getElementById('threadForm');
const closeModals = document.querySelectorAll('.close-modal');
const forumSearch = document.getElementById('forumSearch');
const forumFilter = document.getElementById('forumFilter');

// --- تفويض أحداث المنتدى ---
// كل إجراءات القوالب الديناميكية تمر عبر data-forum-action/data-forum-id
// بدل onclick بقيم مضمّنة في سلسلة JS: كيانات HTML (مثل &#39;) تُفكّ قبل
// تنفيذ JS، فالهروب وحده لا يحمي سلسلة onclick. القيم في data attributes
// مهربّة بـ escapeHtml، والمتصفح يعيدها عبر dataset كما هي حرفياً.
// مستمع click واحد على document، يُسجَّل مرة واحدة فقط (الحارس أدناه)،
// ويغطي المحتوى المعاد رسمه (forumContent وأزرار الأقسام في شريط الكتابة).
let forumDelegationRegistered = false;
function setupForumDelegation() {
    if (forumDelegationRegistered) return;
    forumDelegationRegistered = true;
    document.addEventListener('click', (e) => {
        const el = e.target.closest?.('[data-forum-action]');
        if (!el) return;
        const id = el.dataset.forumId;
        switch (el.dataset.forumAction) {
            case 'reload': location.reload(); break;
            case 'load-categories': e.preventDefault(); loadCategories(); break;
            case 'open-subforum': openSubforum(id); break;
            case 'open-thread': openThread(id); break;
            case 'edit-thread': editThread(id); break;
            case 'toggle-more-replies': toggleMoreReplies(id); break;
            case 'open-composer-subforum': openComposerWithSubforum(id); break;
            case 'toggle-like': toggleLike(id); break;
            case 'show-reply-box': showReplyBox(id); break;
            case 'cancel-reply-box': cancelReplyBox(id); break;
            case 'submit-nested-reply': submitNestedReply(id); break;
            case 'submit-reply': submitReply(); break;
        }
    });
}

function editThread(id) { console.log('Edit', id); }

// --- Initialization ---
async function init() {
    setupForumDelegation();
    try {
        console.log('Initializing Forum...');
        currentUser = await requireAuth();
        if (!currentUser) {
            console.log('User not authenticated');
            return;
        }

        isForumAdmin = (await platformAuthority()).isAdmin;

        // Load appropriate sidebar
        if (isForumAdmin) {
            initAdminSidebar();
        } else {
            initCustomerSidebar();
        }

        // تعبئة أفاتار المستخدم في شريط الكتابة العلوي وفي نافذة النشر
        // + تحميل أزرار اختيار القسم السريعة
        const composerAvatar = document.getElementById('composerAvatar');
        if (composerAvatar) composerAvatar.innerHTML = avatarHtml(currentUser.profile);
        const modalComposerAvatar = document.getElementById('modalComposerAvatar');
        if (modalComposerAvatar) modalComposerAvatar.innerHTML = avatarHtml(currentUser.profile);
        const modalComposerName = document.getElementById('modalComposerName');
        if (modalComposerName) modalComposerName.textContent = currentUser.profile?.full_name || 'مستخدم';
        loadComposerCategories();

        setupEventListeners();
        await loadCategories();
        setupRealtime();
        console.log('Forum Initialized Successfully');
    } catch (error) {
        console.error('Error initializing forum:', error);
        if (forumContent) {
            forumContent.innerHTML = `<div class="error-msg" style="padding: 2rem; text-align: center; color: var(--color-danger);">
                <p>حدث خطأ أثناء تحميل المنتدى: ${escapeHtml(error.message)}</p>
                <button data-forum-action="reload" class="btn btn-primary" style="margin-top: 1rem;">إعادة المحاولة</button>
            </div>`;
        }
    }
}

// --- Event Listeners ---
function setupEventListeners() {
    if (createThreadBtn) {
        createThreadBtn.addEventListener('click', (e) => {
            e.preventDefault();
            console.log('Create Thread Button Clicked');
            if (!currentUser) {
                alert('يرجى تسجيل الدخول أولاً');
                return;
            }
            loadSubforumsForModal();
            threadModal.classList.add('active'); updateThreadSubmitState();
        });
    }

    closeModals.forEach(btn => {
        btn.addEventListener('click', () => {
            threadModal.classList.remove('active');
        });
    });

    if (threadForm) {
        threadForm.addEventListener('submit', handleThreadSubmit);
    }

    const threadTitleInput = document.getElementById('threadTitle');
    const threadContentInput = document.getElementById('threadContent');
    if (threadTitleInput) threadTitleInput.addEventListener('input', updateThreadSubmitState);
    if (threadContentInput) threadContentInput.addEventListener('input', updateThreadSubmitState);

    if (forumSearch) {
        forumSearch.addEventListener('input', debounce(() => {
            const query = forumSearch.value.trim();
            if (query.length > 2) {
                searchForum(query);
            } else if (query.length === 0) {
                loadCategories();
            }
        }, 500));
    }

    if (forumFilter) {
        forumFilter.addEventListener('change', () => {
            if (currentView === 'subforum') {
                loadSubforumThreads(currentSubforumId);
            }
        });
    }

    // Rich Editor Toolbar
    const toolbarButtons = document.querySelectorAll('.editor-toolbar button[data-cmd]');
    toolbarButtons.forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const cmd = btn.getAttribute('data-cmd');
            document.execCommand(cmd, false, null);
        });
    });

    const codeBtn = document.getElementById('insertCode');
    if (codeBtn) {
        codeBtn.addEventListener('click', (e) => {
            e.preventDefault();
            const code = prompt('أدخل الكود هنا:');
            if (code) {
                document.execCommand('insertHTML', false, `<pre style="background: #f4f4f4; padding: 10px; border-radius: 5px; direction: ltr; text-align: left;"><code>${escapeHtml(code)}</code></pre>`);
            }
        });
    }

    const imgBtn = document.getElementById('uploadImg');
    if (imgBtn) {
        imgBtn.addEventListener('click', (e) => {
            e.preventDefault();
            const url = prompt('أدخل رابط الصورة:');
            if (url) {
                document.execCommand('insertImage', false, url);
            }
        });
    }
}

// --- Core Functions ---

/**
 * مجموعة أيقونات وألوان متنوعة بتتحدد بشكل ثابت (Hash) لكل قسم فرعي،
 * عشان كل قسم يبان بشخصية بصرية مختلفة بدل ما كل الأقسام تاخد نفس
 * الأيقونة الرمادية زي التصميم القديم.
 */
const SUBFORUM_ICONS = [
    `<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>`,
    `<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>`,
    `<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>`,
    `<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>`,
    `<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>`,
    `<path d="M12 2v4"/><path d="m6.41 6.41 2.83 2.83"/><path d="M2 12h4"/><path d="m6.41 17.59 2.83-2.83"/><path d="M12 18v4"/><path d="m14.76 14.76 2.83 2.83"/><path d="M18 12h4"/><path d="m14.76 9.24 2.83-2.83"/><circle cx="12" cy="12" r="4"/>`,
];
// ألوان ثابتة داخلية فقط: معرّف القسم يختار فهرسًا بالهاش ولا يدخل قيمة
// اللون نفسها، لذا --tile-color/background من subforumColor آمنان بالبناء.
const SUBFORUM_COLORS = ['#0077CC', '#22C58B', '#B45FE0', '#F5A623', '#FF6B6B', '#25D366'];

function hashString(str) {
    let hash = 0;
    for (const ch of String(str)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return hash;
}
function subforumIcon(id) { return SUBFORUM_ICONS[hashString(id) % SUBFORUM_ICONS.length]; }
function subforumColor(id) { return SUBFORUM_COLORS[hashString(id) % SUBFORUM_COLORS.length]; }

async function loadCategories() {
    currentView = 'categories';
    forumContent.innerHTML = '<div class="loading-spinner" style="padding: 3rem; text-align: center;">جاري تحميل الأقسام...</div>';

    const { data: categories, error } = await supabaseClient
        .from('forum_categories')
        .select(`
            *,
            forum_subforums (*)
        `)
        .order('display_order');

    if (error) throw error;

    renderHeroStats(categories);
    renderCategories(categories);
}

/**
 * يحسب إحصائيات المنتدى الإجمالية (من نفس بيانات الأقسام المجلوبة أصلاً،
 * بدون استعلام إضافي) ويعرضها كشرائح صغيرة داخل الهيدر.
 */
function renderHeroStats(categories) {
    const el = document.getElementById('forumHeroStats');
    if (!el) return;
    const allSubforums = categories.flatMap(c => c.forum_subforums || []);
    const totalThreads = allSubforums.reduce((sum, s) => sum + (s.threads_count || 0), 0);
    const totalPosts = allSubforums.reduce((sum, s) => sum + (s.posts_count || 0), 0);

    el.innerHTML = `
        <div class="forum-hero-stat"><strong>${categories.length}</strong><span>أقسام</span></div>
        <div class="forum-hero-stat"><strong>${allSubforums.length}</strong><span>أقسام فرعية</span></div>
        <div class="forum-hero-stat"><strong>${totalThreads}</strong><span>موضوع</span></div>
        <div class="forum-hero-stat"><strong>${totalPosts}</strong><span>مشاركة</span></div>
    `;
}

function renderCategories(categories) {
    let html = '';
    categories.forEach((cat, catIndex) => {
        html += `
            <section class="category-block">
                <div class="category-block-header">
                    <span class="category-index">${String(catIndex + 1).padStart(2, '0')}</span>
                    <h2>${escapeHtml(cat.name)}</h2>
                </div>
                <div class="subforum-grid">
                    ${cat.forum_subforums.map(sub => {
                        const color = subforumColor(sub.id);
                        return `
                        <div class="subforum-tile" data-forum-action="open-subforum" data-forum-id="${escapeHtml(sub.id)}" style="--tile-color:${color};">
                            <div class="subforum-tile-icon" style="background:${color}1F; color:${color};">
                                <svg viewBox="0 0 24 24" width="24" height="24" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round">${subforumIcon(sub.id)}</svg>
                            </div>
                            <h3>${escapeHtml(sub.name)}</h3>
                            <p>${escapeHtml(sub.description || '')}</p>
                            <div class="subforum-tile-footer">
                                <div class="subforum-tile-stats">
                                    <span><strong>${sub.threads_count || 0}</strong> موضوع</span>
                                    <span class="dot-sep">•</span>
                                    <span><strong>${sub.posts_count || 0}</strong> مشاركة</span>
                                </div>
                                <span class="subforum-tile-activity">${sub.last_activity_at ? timeAgo(sub.last_activity_at) : 'لا يوجد نشاط'}</span>
                            </div>
                        </div>`;
                    }).join('')}
                </div>
            </section>
        `;
    });
    forumContent.innerHTML = html || '<p class="empty-msg" style="text-align: center; padding: 2rem;">لا توجد أقسام متاحة حالياً.</p>';
}

async function openSubforum(subforumId) {
    currentView = 'subforum';
    currentSubforumId = subforumId;
    forumContent.innerHTML = '<div class="loading-spinner" style="text-align: center; padding: 3rem;">جاري تحميل المواضيع...</div>';

    const { data: subforum, error: subError } = await supabaseClient
        .from('forum_subforums')
        .select('*')
        .eq('id', subforumId)
        .single();

    if (subError) throw subError;

    loadSubforumThreads(subforumId, subforum.name);
}

async function loadSubforumThreads(subforumId, subforumName) {
    let query = supabaseClient
        .from('forum_threads')
        .select(`
            *,
            author:profiles(full_name, avatar_url)
        `)
        .eq('subforum_id', subforumId);

    // Apply Filters
    const filter = forumFilter.value;
    if (filter === 'popular') query = query.order('views_count', { ascending: false });
    else if (filter === 'unanswered') query = query.eq('replies_count', 0);
    else if (filter === 'activity') query = query.order('last_post_at', { ascending: false });
    else query = query.order('is_pinned', { ascending: false }).order('created_at', { ascending: false });

    const { data: threads, error } = await query;

    if (error) throw error;

    renderThreads(threads, subforumName);
}

function renderThreads(threads, subforumName) {
    let html = `
        <div class="breadcrumb-v2">
            <a href="#" data-forum-action="load-categories">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>
                الرئيسية
            </a>
            <span class="breadcrumb-sep">/</span>
            <span class="breadcrumb-current">${escapeHtml(subforumName)}</span>
        </div>
        <div class="thread-list-v2">
            ${threads.map(thread => {
                const tagsHtml = thread.tags && thread.tags.length > 0
                    ? `<div class="thread-row-tags">${thread.tags.map(t => `<span class="thread-tag-pill">#${escapeHtml(t)}</span>`).join('')}</div>`
                    : '';
                return `
                <div class="thread-row-v2 ${thread.is_pinned ? 'pinned' : ''}" data-forum-action="open-thread" data-forum-id="${escapeHtml(thread.id)}">
                    <div class="thread-row-avatar">
                        ${sanitizeUrl(thread.author?.avatar_url) ? `<img src="${sanitizeUrl(thread.author.avatar_url)}" alt="">` : escapeHtml(thread.author?.full_name?.charAt(0) || 'U')}
                    </div>
                    <div class="thread-row-body">
                        <h3 class="thread-row-title">
                            ${thread.is_pinned ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" class="pin-icon"><path d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z"/></svg>` : ''}
                            ${escapeHtml(thread.title)}
                        </h3>
                        <div class="thread-row-meta">
                            <span>${escapeHtml(thread.author?.full_name || 'مستخدم مجهول')}</span>
                            <span class="dot-sep">•</span>
                            <span>${timeAgo(thread.created_at)}</span>
                        </div>
                        ${tagsHtml}
                    </div>
                    <div class="thread-row-stats">
                        <div class="thread-stat-pill">
                            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                            ${thread.replies_count}
                        </div>
                        <div class="thread-stat-pill">
                            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                            ${thread.views_count}
                        </div>
                    </div>
                </div>`;
            }).join('')}
        </div>
    `;
    forumContent.innerHTML = html || '<p class="empty-msg" style="text-align: center; padding: 3rem;">لا توجد مواضيع في هذا القسم بعد.</p>';
}

async function handleThreadSubmit(e) {
    e.preventDefault();
    const title = document.getElementById('threadTitle').value;
    const subforumId = document.getElementById('threadSubforum').value;
    const content = sanitizeForumHtml(document.getElementById('threadContent').innerHTML);
    const tagsInput = document.getElementById('threadTags').value;
    const tags = tagsInput ? tagsInput.split(',').map(t => t.trim()).filter(t => t) : [];

    if (!content.trim() || content === '<br>') {
        alert('يرجى كتابة محتوى الموضوع');
        return;
    }

    const slug = slugify(title) + '-' + Math.random().toString(36).substr(2, 5);

    const { data, error } = await supabaseClient
        .from('forum_threads')
        .insert([{
            title,
            subforum_id: subforumId,
            author_id: currentUser.id,
            content,
            slug,
            tags
        }])
        .select()
        .single();

    if (error) {
        alert('خطأ في نشر الموضوع: ' + error.message);
    } else {
        threadModal.classList.remove('active');
        threadForm.reset();
        document.getElementById('threadContent').innerHTML = '';
        updateThreadSubmitState();
        openThread(data.id);
    }
}

/**
 * يفعّل زر "نشر" فقط لما يكون في عنوان ومحتوى فعلي — زي زرار "Post"
 * في فيسبوك اللي بيفضل رمادي لحد ما تكتب حاجة.
 */
function updateThreadSubmitState() {
    const submitBtn = document.getElementById('threadSubmitBtn');
    const title = document.getElementById('threadTitle');
    const content = document.getElementById('threadContent');
    if (!submitBtn || !title || !content) return;
    const hasContent = content.innerText.trim().length > 0;
    submitBtn.disabled = !(title.value.trim().length > 0 && hasContent);
}

async function openThread(threadId) {
    currentView = 'thread';
    currentThreadId = threadId;
    
    // Increment views
    await supabaseClient.rpc('increment_thread_views', { thread_id: threadId });

    const { data: thread, error } = await supabaseClient
        .from('forum_threads')
        .select(`
            *,
            author:profiles(full_name, avatar_url, role),
            replies:forum_replies(
                *,
                author:profiles(full_name, avatar_url, role)
            )
        `)
        .eq('id', threadId)
        .single();

    if (error) throw error;

    // نجيب كل الإعجابات على ردود الموضوع في استعلام واحد، ونحسب منها
    // عدد الإعجابات لكل رد + هل المستخدم الحالي معجب بيه (زي فيسبوك بالضبط)
    const replyIds = (thread.replies || []).map(r => r.id);
    const likesCountMap = new Map();
    const likedByMeSet = new Set();

    if (replyIds.length > 0) {
        const { data: likesRows, error: likesError } = await supabaseClient
            .from('forum_likes')
            .select('reply_id, user_id')
            .in('reply_id', replyIds);

        if (!likesError && likesRows) {
            likesRows.forEach(row => {
                likesCountMap.set(row.reply_id, (likesCountMap.get(row.reply_id) || 0) + 1);
                if (currentUser && row.user_id === currentUser.id) likedByMeSet.add(row.reply_id);
            });
        }
    }

    renderThreadDetail(thread, likesCountMap, likedByMeSet);
}

function renderThreadDetail(thread, likesCountMap, likedByMeSet) {
    let html = `
        <div class="breadcrumb" style="margin-bottom: 1.5rem; font-size: 0.95rem;">
            <a href="#" data-forum-action="load-categories" style="color: var(--color-accent); text-decoration: none;">الرئيسية</a> &raquo; <span style="color: var(--color-text-secondary);">${escapeHtml(thread.title)}</span>
        </div>
        <div class="thread-detail-container" style="display: flex; flex-direction: column; gap: 1.5rem;">
            <div class="post-item original-post" style="display: flex; background: var(--color-surface); border-radius: 1rem; border: 1px solid var(--color-border); overflow: hidden;">
                <div class="post-sidebar" style="width: 180px; background: var(--color-muted); padding: 1.5rem; display: flex; flex-direction: column; align-items: center; gap: 0.5rem; border-left: 1px solid var(--color-border);">
                    <div class="author-avatar-large" style="width: 80px; height: 80px; border-radius: 50%; background: var(--color-surface); display: flex; align-items: center; justify-content: center; font-size: 2rem; font-weight: 800; color: var(--color-primary); margin-bottom: 0.5rem; border: 3px solid var(--color-accent);">
                        ${sanitizeUrl(thread.author?.avatar_url) ? `<img src="${sanitizeUrl(thread.author.avatar_url)}" alt="" style="width:100%; height:100%; border-radius:50%; object-fit:cover;">` : escapeHtml(thread.author?.full_name?.charAt(0) || 'U')}
                    </div>
                    <div class="author-name" style="font-weight: 700; text-align: center;">${escapeHtml(thread.author?.full_name || 'مستخدم مجهول')}</div>
                    <div class="author-role" style="font-size: 0.75rem; background: var(--color-accent); color: white; padding: 2px 10px; border-radius: 1rem;">${escapeHtml(thread.author?.role || 'عضو')}</div>
                </div>
                <div class="post-content-wrapper" style="flex: 1; padding: 1.5rem; display: flex; flex-direction: column;">
                    <div class="post-header" style="display: flex; justify-content: space-between; border-bottom: 1px solid var(--color-border); padding-bottom: 0.5rem; margin-bottom: 1rem;">
                        <span class="post-date" style="font-size: 0.85rem; color: var(--color-text-secondary);">${formatDate(thread.created_at)}</span>
                        <div class="post-actions">
                            ${currentUser.id === thread.author_id || isForumAdmin ? `
                                <button data-forum-action="edit-thread" data-forum-id="${escapeHtml(thread.id)}" style="background:none; border:none; color:var(--color-accent); cursor:pointer; font-size:0.9rem;">تعديل</button>
                            ` : ''}
                        </div>
                    </div>
                    <div class="post-body">
                        <h2 style="margin-bottom: 1rem; color: var(--color-primary);">${escapeHtml(thread.title)}</h2>
                        <div class="content" style="line-height: 1.6; font-size: 1.05rem;">${sanitizeForumHtml(thread.content)}</div>
                    </div>
                </div>
            </div>

            ${renderCommentsSection(thread, likesCountMap, likedByMeSet)}
        </div>
    `;
    forumContent.innerHTML = html;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    handleComposerInput();
}

/* ============================================================
   نظام التعليقات بنمط فيسبوك
   ============================================================ */

/**
 * يبني شجرة التعليقات: كل رد مبني على parent_id، لكن العرض بيتم
 * بمستوى تعشيش واحد فقط بالظبط زي فيسبوك (أي رد على رد بيتحط
 * تحت التعليق الرئيسي مباشرة، مش متعشش أكتر من مستوى).
 */
function buildCommentTree(replies) {
    const list = replies || [];
    const byId = new Map(list.map(r => [r.id, r]));
    const topLevel = [];
    const childrenMap = new Map();

    function findRootId(reply) {
        let cur = reply;
        const seen = new Set();
        while (cur.parent_id && byId.has(cur.parent_id) && !seen.has(cur.id)) {
            seen.add(cur.id);
            cur = byId.get(cur.parent_id);
        }
        return cur.id;
    }

    list.forEach(r => {
        if (!r.parent_id || !byId.has(r.parent_id)) topLevel.push(r);
    });
    list.forEach(r => {
        if (r.parent_id && byId.has(r.parent_id)) {
            const rootId = findRootId(r);
            if (!childrenMap.has(rootId)) childrenMap.set(rootId, []);
            childrenMap.get(rootId).push(r);
        }
    });

    topLevel.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    childrenMap.forEach(arr => arr.sort((a, b) => new Date(a.created_at) - new Date(b.created_at)));

    return { topLevel, childrenMap };
}

function avatarHtml(profile) {
    const avatar = sanitizeUrl(profile?.avatar_url);
    if (avatar) return `<img src="${avatar}" alt="">`;
    return escapeHtml(profile?.full_name?.charAt(0) || 'U');
}

function renderComment(reply, likesCountMap, likedByMeSet) {
    const count = likesCountMap.get(reply.id) || 0;
    const liked = likedByMeSet.has(reply.id);
    const id = escapeHtml(reply.id);

    return `
    <div class="fb-comment" id="comment-${id}">
        <div class="fb-comment-avatar">${avatarHtml(reply.author)}</div>
        <div class="fb-comment-body">
            <div class="fb-comment-bubble">
                <div class="fb-comment-author">${escapeHtml(reply.author?.full_name || 'مستخدم مجهول')}</div>
                <div class="fb-comment-text">${sanitizeForumHtml(reply.content)}</div>
                <div class="fb-like-pill" id="like-pill-${id}" style="${count > 0 ? '' : 'display:none;'}">👍 <span class="like-pill-count">${count}</span></div>
            </div>
            <div class="fb-comment-actions">
                <button class="like-btn ${liked ? 'liked' : ''}" id="like-btn-${id}" data-count="${count}" data-forum-action="toggle-like" data-forum-id="${id}">إعجاب</button>
                <button data-forum-action="show-reply-box" data-forum-id="${id}">رد</button>
                <span class="fb-comment-time" title="${formatDate(reply.created_at)}">${timeAgo(reply.created_at)}</span>
            </div>
            <div class="fb-reply-box-container" id="reply-box-${id}"></div>
        </div>
    </div>`;
}

function renderRepliesForRoot(rootId, childrenMap, likesCountMap, likedByMeSet) {
    const children = childrenMap.get(rootId) || [];
    if (children.length === 0) return '';

    const visibleCount = 2;
    const visible = children.slice(0, visibleCount);
    const hidden = children.slice(visibleCount);

    let html = `<div class="fb-replies">`;
    html += visible.map(c => renderComment(c, likesCountMap, likedByMeSet)).join('');
    if (hidden.length > 0) {
        const chevron = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m18 15-6-6-6 6"/></svg>`;
        html += `<button class="fb-view-more" id="view-more-${escapeHtml(rootId)}" data-forum-action="toggle-more-replies" data-forum-id="${escapeHtml(rootId)}">${chevron} عرض ${hidden.length} ${hidden.length === 1 ? 'رد آخر' : 'ردود أخرى'}</button>`;
        html += `<div class="fb-replies" id="hidden-replies-${escapeHtml(rootId)}" style="display:none; padding-inline-end:0;">${hidden.map(c => renderComment(c, likesCountMap, likedByMeSet)).join('')}</div>`;
    }
    html += `</div>`;
    return html;
}

function renderCommentsSection(thread, likesCountMap, likedByMeSet) {
    const { topLevel, childrenMap } = buildCommentTree(thread.replies);
    const totalCount = thread.replies?.length || 0;

    const commentsHtml = topLevel.length
        ? topLevel.map(c => `
            <div class="fb-comment-thread">
                ${renderComment(c, likesCountMap, likedByMeSet)}
                ${renderRepliesForRoot(c.id, childrenMap, likesCountMap, likedByMeSet)}
            </div>`).join('')
        : '<p class="fb-empty-comments">لا توجد تعليقات بعد. كن أول من يعلق!</p>';

    return `
    <div class="fb-comments-wrap">
        <div class="fb-comments-header">التعليقات (${totalCount})</div>
        <div id="fbCommentsList" style="display:flex; flex-direction:column; gap:1rem;">
            ${commentsHtml}
        </div>
        <div class="fb-composer">
            <div class="fb-comment-avatar">${avatarHtml(currentUser.profile)}</div>
            <div class="fb-composer-input-wrap">
                <!-- oninput/onkeydown ثابتان حرفيًا بلا أي بيانات ديناميكية -->
                <div class="fb-composer-input" contenteditable="true" id="replyEditor" data-placeholder="اكتب تعليقاً..." oninput="window.forum.handleComposerInput()" onkeydown="window.forum.handleComposerKeydown(event)"></div>
                <button class="fb-send-btn" id="composerSendBtn" data-forum-action="submit-reply" title="إرسال">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" style="transform:scaleX(-1);"><path d="M2 21l21-9L2 3v7l15 2-15 2z"/></svg>
                </button>
            </div>
        </div>
    </div>`;
}

async function submitReply() {
    const editor = document.getElementById('replyEditor');
    const content = sanitizeForumHtml(editor.innerHTML);
    if (!content.trim() || content === '<br>') return;

    const { error } = await supabaseClient
        .from('forum_replies')
        .insert([{
            thread_id: currentThreadId,
            author_id: currentUser.id,
            content
        }]);

    if (error) {
        alert('خطأ في إرسال الرد: ' + error.message);
    } else {
        editor.innerHTML = '';
        openThread(currentThreadId); // Refresh
    }
}

/**
 * تبديل الإعجاب (Like/Unlike) على رد معين — نفس سلوك زر "إعجاب" في فيسبوك،
 * بتحديث فوري للواجهة (optimistic update) قبل تأكيد الحفظ في القاعدة،
 * مع التراجع عن التحديث لو فشل الطلب.
 */
async function toggleLike(replyId) {
    const btn = document.getElementById(`like-btn-${replyId}`);
    if (!btn || !currentUser) return;

    const pill = document.getElementById(`like-pill-${replyId}`);
    const countSpan = pill?.querySelector('.like-pill-count');
    const wasLiked = btn.classList.contains('liked');
    let count = parseInt(btn.dataset.count || '0', 10);

    const applyState = (isLiked, newCount) => {
        btn.classList.toggle('liked', isLiked);
        btn.dataset.count = String(newCount);
        if (pill) {
            if (newCount > 0) { pill.style.display = 'flex'; if (countSpan) countSpan.textContent = newCount; }
            else pill.style.display = 'none';
        }
    };

    // تحديث متفائل فوري
    applyState(!wasLiked, wasLiked ? Math.max(0, count - 1) : count + 1);

    try {
        if (wasLiked) {
            const { error } = await supabaseClient.from('forum_likes').delete().eq('reply_id', replyId).eq('user_id', currentUser.id);
            if (error) throw error;
        } else {
            const { error } = await supabaseClient.from('forum_likes').insert([{ reply_id: replyId, user_id: currentUser.id }]);
            if (error) throw error;
        }
    } catch (err) {
        console.error('Error toggling like:', err);
        // تراجع عن التحديث المتفائل عند فشل الطلب
        applyState(wasLiked, count);
    }
}

/**
 * يفتح صندوق رد مصغّر تحت أي تعليق (رئيسي أو فرعي) — بالضبط زي الضغط
 * على "رد" تحت تعليق في فيسبوك. يقفل أي صندوق رد آخر مفتوح قبل كده.
 */
function showReplyBox(parentId) {
    document.querySelectorAll('.fb-reply-box-container').forEach(el => {
        if (el.id !== `reply-box-${parentId}`) el.innerHTML = '';
    });

    const container = document.getElementById(`reply-box-${parentId}`);
    if (!container) return;

    if (container.innerHTML.trim()) {
        container.innerHTML = '';
        return;
    }

    // parentId في السمات مهربّ بـ escapeHtml؛ المتصفح يفك الكيانات فيصير
    // DOM id وdataset بالقيمة الأصلية، وgetElementById بالأسفل يبحث بها.
    const pid = escapeHtml(parentId);
    container.innerHTML = `
        <div class="fb-reply-box">
            <div class="fb-comment-avatar">${avatarHtml(currentUser.profile)}</div>
            <div class="fb-reply-input-wrap">
                <div class="fb-reply-input" contenteditable="true" data-placeholder="اكتب رداً..." id="reply-input-${pid}"></div>
            </div>
        </div>
        <div class="fb-reply-box-actions" style="padding-inline-start:2.9rem;">
            <button class="btn btn-secondary btn-sm" data-forum-action="cancel-reply-box" data-forum-id="${pid}">إلغاء</button>
            <button class="btn btn-primary btn-sm" data-forum-action="submit-nested-reply" data-forum-id="${pid}">رد</button>
        </div>`;

    const replyInput = document.getElementById(`reply-input-${parentId}`);
    // Enter للإرسال: مستمع مباشر يغلق على parentId بدل onkeydown مضمّن.
    replyInput?.addEventListener('keydown', (e) => handleReplyKeydown(e, parentId));
    replyInput?.focus();
}

function cancelReplyBox(parentId) {
    const container = document.getElementById(`reply-box-${parentId}`);
    if (container) container.innerHTML = '';
}

/**
 * إرسال رد متعشش على تعليق معين (parent_id) — بيحدّث الموضوع كامل بعد
 * الإرسال عشان يضمن دقة الترتيب والتعشيش وعداد الإعجابات.
 */
async function submitNestedReply(parentId) {
    const input = document.getElementById(`reply-input-${parentId}`);
    if (!input) return;
    const content = sanitizeForumHtml(input.innerHTML);
    if (!content.trim() || content === '<br>') return;

    const { error } = await supabaseClient
        .from('forum_replies')
        .insert([{
            thread_id: currentThreadId,
            author_id: currentUser.id,
            parent_id: parentId,
            content
        }]);

    if (error) {
        alert('خطأ في إرسال الرد: ' + error.message);
    } else {
        openThread(currentThreadId);
    }
}

function toggleMoreReplies(rootId) {
    const hiddenDiv = document.getElementById(`hidden-replies-${rootId}`);
    const btn = document.getElementById(`view-more-${rootId}`);
    if (hiddenDiv) hiddenDiv.style.display = 'flex';
    if (btn) btn.style.display = 'none';
}

function handleComposerInput() {
    const editor = document.getElementById('replyEditor');
    const btn = document.getElementById('composerSendBtn');
    if (!editor || !btn) return;
    btn.classList.toggle('active', editor.innerText.trim().length > 0);
}

function handleComposerKeydown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitReply();
    }
}

function handleReplyKeydown(e, parentId) {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitNestedReply(parentId);
    }
}

/**
 * تنسيق وقت نسبي بالعربية (منذ 5 دقائق، منذ ساعتين...) بنفس أسلوب فيسبوك
 * بدل عرض التاريخ الكامل مباشرة (التاريخ الكامل لسه متاح عبر title عند التحويم).
 */
function timeAgo(dateStr) {
    const diffMs = Date.now() - new Date(dateStr).getTime();
    const sec = Math.floor(diffMs / 1000);
    if (sec < 60) return 'الآن';

    const min = Math.floor(sec / 60);
    if (min < 60) return `منذ ${min} ${min === 1 ? 'دقيقة' : min === 2 ? 'دقيقتين' : min <= 10 ? 'دقائق' : 'دقيقة'}`;

    const hr = Math.floor(min / 60);
    if (hr < 24) return `منذ ${hr} ${hr === 1 ? 'ساعة' : hr === 2 ? 'ساعتين' : hr <= 10 ? 'ساعات' : 'ساعة'}`;

    const day = Math.floor(hr / 24);
    if (day < 30) return `منذ ${day} ${day === 1 ? 'يوم' : day === 2 ? 'يومين' : day <= 10 ? 'أيام' : 'يوم'}`;

    const month = Math.floor(day / 30);
    if (month < 12) return `منذ ${month} ${month === 1 ? 'شهر' : month === 2 ? 'شهرين' : month <= 10 ? 'أشهر' : 'شهر'}`;

    const year = Math.floor(month / 12);
    return `منذ ${year} ${year === 1 ? 'سنة' : year === 2 ? 'سنتين' : year <= 10 ? 'سنوات' : 'سنة'}`;
}

// --- Helpers ---

/**
 * يحمّل أزرار اختيار القسم السريعة في شريط الكتابة العلوي (أيقونة لكل قسم)
 * — نفس فكرة أيقونات "صورة/فيديو/شعور" في منشور فيسبوك، لكن هنا لاختيار
 * القسم المناسب للموضوع قبل فتح نافذة الكتابة.
 */
async function loadComposerCategories() {
    const container = document.getElementById('composerCategories');
    if (!container) return;

    const { data, error } = await supabaseClient
        .from('forum_subforums')
        .select('id, name')
        .order('display_order');

    if (error || !data) {
        container.innerHTML = '';
        return;
    }

    const chatIcon = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
    container.innerHTML = data.map(sub => `
        <button type="button" class="fb-category-pick" data-forum-action="open-composer-subforum" data-forum-id="${escapeHtml(sub.id)}">
            ${chatIcon}${escapeHtml(sub.name)}
        </button>`).join('') || '';
}

/**
 * يفتح نافذة إنشاء موضوع جديد مع تحديد القسم مسبقاً (من أيقونة القسم
 * في شريط الكتابة العلوي).
 */
async function openComposerWithSubforum(subforumId) {
    if (!currentUser) {
        alert('يرجى تسجيل الدخول أولاً');
        return;
    }
    await loadSubforumsForModal();
    const select = document.getElementById('threadSubforum');
    if (select) select.value = subforumId;
    threadModal.classList.add('active'); updateThreadSubmitState();
}

async function loadSubforumsForModal() {
    const select = document.getElementById('threadSubforum');
    if (!select) return;
    
    const { data, error } = await supabaseClient.from('forum_subforums').select('id, name');
    if (data) {
        select.innerHTML = data.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');
    }
}

function setupRealtime() {
    supabaseClient.channel('forum-changes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'forum_notifications', filter: `user_id=eq.${currentUser.id}` }, payload => {
            showNotification(payload.new);
        })
        .subscribe();
}

function showNotification(notif) {
    const toast = document.createElement('div');
    toast.style.cssText = 'position:fixed; bottom:20px; right:20px; background:var(--color-accent); color:white; padding:1rem 2rem; border-radius:10px; box-shadow:0 5px 15px rgba(0,0,0,0.2); z-index:10001; animation:slideIn 0.3s ease;';
    toast.innerText = 'لديك إشعار جديد في المنتدى';
    document.body.appendChild(toast);
    setTimeout(() => {
        toast.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

function debounce(func, wait) {
    let timeout;
    return function(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
}

function formatDate(dateStr) {
    const date = new Date(dateStr);
    return date.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function slugify(text) {
    return text.toString().toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^\w\u0621-\u064A-]+/g, '')
        .replace(/--+/g, '-')
        .replace(/^-+/, '')
        .replace(/-+$/, '');
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Expose functions to global window (المعالجات الثابتة المتبقية في القوالب
// مثل oninput/onkeydown للمحرر، وللتوافق مع أي استدعاء خارجي)
window.forum = {
    loadCategories,
    openSubforum,
    openThread,
    submitReply,
    editThread,
    toggleLike,
    showReplyBox,
    cancelReplyBox,
    submitNestedReply,
    toggleMoreReplies,
    handleComposerInput,
    handleComposerKeydown,
    handleReplyKeydown,
    openComposerWithSubforum
};

// Start initialization when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
