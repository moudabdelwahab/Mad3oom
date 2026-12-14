/**
 * idle-logout.js — مكوّن مشترك: تسجيل خروج تلقائي بعد خمول الجلسة.
 *
 * السلوك (طلب محمود): في كل اللوحات، بعد ساعتين دون نشاط تظهر نافذة
 * عربية منبثقة بعدّاد تنازلي 15 ثانية وشريط تقدّم وزرّي «البقاء»
 * و«تسجيل الخروج». «البقاء» يغلق ويصفّر مؤقّت الخمول. «تسجيل الخروج»
 * أو انتهاء العدّاد دون اختيار = خروج فعلي بمسار المنصة الحالي
 * (logout() من /auth-client.js) ثم صفحة الدخول. استثناء وحيد:
 * employee-mailbox.html جلستها توكن صندوق بريد مستقل بلا Supabase
 * Auth، فتفعيلها بتلك الجلسة وخروجها بزر الصفحة نفسه (#logoutBtn).
 * عنوانها الأساسي ex.md3.in/ (الجذر نفسه) مع بقاء المسار القديم
 * /employee-mailbox.html معرّفًا بها توافقًا رجعيًا.
 *
 * البنية: منطق أساسي قابل للاختبار بحقن الاعتماديات
 * (createIdleLogout) + bootstrap تلقائي في المتصفح فقط. استيراد هذا
 * الملف في Node (الاختبارات) آمن: لا window/document ولا استيراد
 * ديناميكي لـ /auth-client.js خارج المتصفح.
 *
 * الواجهة المكشوفة في المتصفح:
 *   window.Mad3oomIdleLogout = { showNow, reset, destroy }
 * showNow() يطلق النافذة فورًا بنفس العدّاد والزرّين (لزر التجربة
 * في إعدادات المالك) حتى لو لم يكتمل الخمول.
 */

/** ساعتان دون نشاط قبل ظهور النافذة. */
export const IDLE_MS = 2 * 60 * 60 * 1000;

/** عدّاد النافذة التنازلي قبل الخروج التلقائي: 15 ثانية. */
export const COUNTDOWN_MS = 15 * 1000;

/** مفتاح آخر نشاط في localStorage (مزامنة بسيطة بين التبويبات). */
export const LAST_ACTIVITY_KEY = 'mad3oom-last-activity';

/** أحداث تُعدّ نشاطًا وتصفّر مؤقّت الخمول. */
export const ACTIVITY_EVENTS = [
    'mousemove', 'mousedown', 'click', 'keydown',
    'touchstart', 'scroll', 'wheel',
];

/**
 * صفحات لا يعمل فيها المكوّن أبدًا (دخول/عامة/عابرة) حتى لو حُمّل
 * الملف فيها خطأً. المطابقة واعية بالمسار الكامل لا باسم الملف:
 * أسماء مثل index.html وsubscriptions.html وsettings.html و
 * tickets.html تتكرر بين الجذر العام ومجلدات اللوحات المشمولة
 * (company-dashboard/index.html وadmin/subscriptions.html
 * وadmin/settings.html وowner/settings.html وtickets.html الجذر
 * وadmin/tickets.html وowner/tickets.html كلها مشمولة)، فمطابقة
 * basename كانت تمنع التفعيل فيها خطأً. القائمة مطابقة لجرد
 * docs/idle-logout-pages.md (المستبعدة كلها عدا owner/settings.html
 * المؤجلة لتحميلها مع زر التجربة، وهي مشمولة فلا تُستبعد هنا)،
 * وknowledge-base.html وboard.html وrequest-subdomain.html مشمولة
 * بقرار الجرد (تتطلب جلسة) فليست هنا، بينما knowledgebase.html
 * العامة مستبعدة.
 */
export const EXCLUDED_PATHS = [
    '/2fa-verify.html',
    '/about.html',
    '/account-gate.html',
    '/admin/auth-consent.html',
    '/admin/oauth-consent.html',
    '/api-docs.html',
    '/assets/components/company-sidebar.html',
    '/assets/components/customer-sidebar.html',
    '/assets/components/owner-sidebar.html',
    '/assets/components/sidebar.html',
    '/auth/callback/index.html',
    '/blog/index.html',
    '/blog/post.html',
    '/chat-end.html',
    '/comparison.html',
    '/cookies.html',
    '/customer-security-settings.html',
    '/customer-settings-modal.html',
    '/data-deletion.html',
    '/developers.html',
    '/employee-mailbox-invite.html',
    '/fixes-report.html',
    '/footer.html',
    '/forgot-password.html',
    '/index.html',
    '/invoice.html',
    '/knowledgebase.html',
    '/leads.html',
    '/login.html',
    '/modules/profiles/index.html',
    '/nkczmzq8sv7cbrav95s9e9p9xd43o0.html',
    '/owner/security-approval.html',
    '/payment.html',
    '/portal/invite.html',
    '/privacy.html',
    '/reset-password.html',
    '/start.html',
    '/subscriptions.html',
    '/telegram-otp.html',
    '/terms.html',
    '/whatsapp-sender.html',
];

/**
 * صفحات تدفق الدخول تُستبعد باسم الملف أينما كانت (لا صفحة لوحة
 * مشمولة تحمل أيًّا من هذه الأسماء)، حمايةً إن نُقلت أو حُمّل
 * المكوّن فيها من مسار غير متوقع.
 */
export const AUTH_FLOW_PAGES = [
    'login.html',
    '2fa-verify.html',
    'forgot-password.html',
    'reset-password.html',
    'telegram-otp.html',
    'account-gate.html',
    'employee-mailbox-invite.html',
];

/**
 * تطبيع مسار للمطابقة: بلا query/hash، بحروف صغيرة، بشرطة بادئة،
 * ومسار مجلد (ينتهي بـ/) يُعامل كـ index.html داخله — فـ/ وحده
 * صفحة الهبوط المستبعدة، و/company-dashboard/ لوحة مشمولة.
 */
export function normalizePathname(pathname) {
    let path = String(pathname || '/').split(/[?#]/)[0].trim().toLowerCase();
    try { path = decodeURIComponent(path); } catch { /* مسار غير صالح الترميز: طابِق كما هو */ }
    if (!path.startsWith('/')) path = `/${path}`;
    path = path.replace(/\/{2,}/g, '/');
    if (path.endsWith('/')) path += 'index.html';
    return path;
}

/** هل هذا المسار صفحة دخول/عامة مستبعدة؟ جذر ex.md3.in صفحة بريد
 * مشمولة رغم أن تطبيعه /index.html المستبعد على باقي النطاقات. */
export function isExcludedPath(pathname, hostname) {
    if (isMailboxPage(pathname, hostname)) return false;
    const path = normalizePathname(pathname);
    if (EXCLUDED_PATHS.includes(path)) return true;
    return AUTH_FLOW_PAGES.includes(path.split('/').pop());
}

/**
 * هل توجد جلسة Supabase في أيٍّ من التخزينات المعطاة؟
 * مفاتيح الجلسة على صورة sb-<project-ref>-auth-token.
 */
export function hasSupabaseSession(storages) {
    for (const storage of storages || []) {
        if (!storage) continue;
        try {
            for (let i = 0; i < storage.length; i++) {
                const key = storage.key(i);
                if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
                    const value = storage.getItem(key);
                    if (value) return true;
                }
            }
        } catch {
            // تخزين محظور (وضع خاص/سياسات) — لا جلسة قابلة للإثبات هنا.
        }
    }
    return false;
}

/** مفتاح جلسة صندوق بريد الموظفين (توكن مستقل في localStorage). */
export const MAILBOX_SESSION_KEY = 'mad3oom-mailbox-session';

/** مسار صفحة صندوق بريد الموظفين (جلستها ليست Supabase Auth). */
export const MAILBOX_PAGE_PATH = '/employee-mailbox.html';

/** نطاق صندوق بريد الموظفين: جذره / هو الصفحة نفسها. */
export const MAILBOX_HOST = 'ex.md3.in';

/**
 * هل هذه صفحة صندوق بريد الموظفين؟ بالمسار القديم على أي نطاق
 * (توافق رجعي)، أو جذر ex.md3.in وحده — / على mad3oom.com يبقى
 * صفحة الهبوط المستبعدة.
 */
export function isMailboxPage(pathname, hostname) {
    const path = normalizePathname(pathname);
    if (path === MAILBOX_PAGE_PATH) return true;
    return String(hostname || '').trim().toLowerCase() === MAILBOX_HOST
        && path === '/index.html';
}

/** هل توجد جلسة صندوق بريد في التخزين المعطى؟ */
export function hasMailboxSession(storage) {
    try {
        return Boolean(storage?.getItem(MAILBOX_SESSION_KEY));
    } catch {
        return false;
    }
}

/**
 * خروج صندوق البريد بمسار الصفحة الحالي: نقر زر #logoutBtn إن وُجد
 * (يستدعي API الخروج ويمسح الجلسة ويعرض شاشة الدخول داخل الصفحة)،
 * وإلا مسح مفتاح الجلسة وإعادة تحميل الصفحة. يرمي عند الفشل فيعرض
 * المتحكّم رسالته العربية ويبقي الزرّين لإعادة المحاولة/البقاء.
 */
export function performMailboxLogout({ logoutButton = null, storage = null, reload = null } = {}) {
    if (logoutButton && typeof logoutButton.click === 'function') {
        logoutButton.click();
        return 'page-button';
    }
    if (!storage) throw new Error('mailbox session storage unavailable');
    storage.removeItem(MAILBOX_SESSION_KEY);
    if (reload) reload();
    return 'session-cleared';
}

/**
 * إنشاء متحكّم خمول بحقن الاعتماديات (للاختبارات وللمتصفح معًا).
 *
 * deps:
 *   now()                       ساعة (ms)
 *   setTimeout/clearTimeout     مؤقّت الخمول
 *   setInterval/clearInterval   عدّاد النافذة
 *   idleMs, countdownMs         قابلان للحقن في الاختبارات
 *   throttleMs                  حد أدنى بين تصفيرين بالنشاط
 *   storage                     localStorage-like لآخر نشاط + فحص الجلسة
 *   sessionStorage              تخزين ثانٍ لفحص الجلسة فقط
 *   pathname                    مسار الصفحة الحالي
 *   hostname                    نطاق الصفحة الحالي (لجذر ex.md3.in)
 *   view                        { show({onStay,onLogout}), update(remainingMs,totalMs),
 *                                 showError(message), hide() }
 *   performLogout()             خروج فعلي + توجيه؛ يرمي عند الفشل
 *
 * يعيد: { start, destroy, showNow, reset, stay, isShowing }
 * start() يعيد false دون تفعيل إن كانت الصفحة مستبعدة أو لا جلسة.
 */
export function createIdleLogout(deps = {}) {
    const now = deps.now || (() => Date.now());
    const setTimeoutFn = deps.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    const clearTimeoutFn = deps.clearTimeout || ((id) => clearTimeout(id));
    const setIntervalFn = deps.setInterval || ((fn, ms) => setInterval(fn, ms));
    const clearIntervalFn = deps.clearInterval || ((id) => clearInterval(id));
    const idleMs = deps.idleMs ?? IDLE_MS;
    const countdownMs = deps.countdownMs ?? COUNTDOWN_MS;
    const throttleMs = deps.throttleMs ?? 1000;
    const storage = deps.storage || null;
    const view = deps.view;
    const performLogout = deps.performLogout;

    let started = false;
    let destroyed = false;
    let showing = false;
    let loggingOut = false;
    let lastActivityAt = 0;
    let shownAt = 0;
    let countdownDeadline = 0;
    let idleTimer = null;
    let countdownTimer = null;
    let lastStartRetryAt = null;
    const mailboxPage = isMailboxPage(deps.pathname, deps.hostname);

    /**
     * جلسة صالحة لهذه الصفحة: صندوق البريد بتوكنه المستقل في صفحته
     * فقط (وجوده في localStorage لا يفعّل المكوّن في لوحة أخرى بلا
     * جلسة Supabase، وخروجه هناك لا يمسّ الصندوق)، وبقية الصفحات
     * بجلسة Supabase كما كانت.
     */
    function hasValidSession() {
        if (mailboxPage) return hasMailboxSession(storage);
        return hasSupabaseSession([storage, deps.sessionStorage]);
    }

    function readStoredActivity() {
        try {
            const raw = storage?.getItem(LAST_ACTIVITY_KEY);
            const value = raw == null ? NaN : Number(raw);
            return Number.isFinite(value) && value > 0 ? value : null;
        } catch {
            return null;
        }
    }

    function writeStoredActivity(ts) {
        try {
            storage?.setItem(LAST_ACTIVITY_KEY, String(ts));
        } catch {
            // التخزين ممتلئ/محظور: الخمول المحلي يظل يعمل بمؤقّته.
        }
    }

    function clearIdleTimer() {
        if (idleTimer !== null) {
            clearTimeoutFn(idleTimer);
            idleTimer = null;
        }
    }

    function clearCountdownTimer() {
        if (countdownTimer !== null) {
            clearIntervalFn(countdownTimer);
            countdownTimer = null;
        }
    }

    function scheduleIdle() {
        clearIdleTimer();
        const remaining = idleMs - (now() - lastActivityAt);
        idleTimer = setTimeoutFn(onIdleTimerFired, Math.max(0, remaining));
    }

    function onIdleTimerFired() {
        idleTimer = null;
        if (destroyed || showing) return;
        // نشاط في تبويب آخر قد لا يصلنا حدثه دائمًا: تحقق من التخزين
        // قبل الإظهار، وأعد الجدولة إن كان النشاط أحدث مما نعرف.
        const stored = readStoredActivity();
        if (stored && stored > lastActivityAt) lastActivityAt = stored;
        if (now() - lastActivityAt >= idleMs) {
            show();
        } else {
            scheduleIdle();
        }
    }

    function tickCountdown() {
        const remaining = countdownDeadline - now();
        if (remaining <= 0) {
            clearCountdownTimer();
            view?.update(0, countdownMs);
            void doLogout();
            return;
        }
        view?.update(remaining, countdownMs);
    }

    function show() {
        if (destroyed || showing) return;
        showing = true;
        loggingOut = false;
        shownAt = now();
        clearIdleTimer();
        countdownDeadline = shownAt + countdownMs;
        view?.show({ onStay: stay, onLogout: () => void doLogout() });
        view?.update(countdownMs, countdownMs);
        clearCountdownTimer();
        countdownTimer = setIntervalFn(tickCountdown, 250);
    }

    /** «البقاء»: إغلاق النافذة وتصفير مؤقّت الخمول (ومزامنة التبويبات). */
    function stay() {
        if (destroyed || loggingOut) return;
        showing = false;
        clearCountdownTimer();
        view?.hide();
        lastActivityAt = now();
        writeStoredActivity(lastActivityAt);
        scheduleIdle();
    }

    async function doLogout() {
        if (destroyed || loggingOut) return;
        loggingOut = true;
        clearCountdownTimer();
        try {
            await performLogout();
            // نجاح: performLogout يوجّه لصفحة الدخول. نظّف آخر نشاط
            // حتى لا يرث الدخول التالي قيمة قديمة.
            try { storage?.removeItem(LAST_ACTIVITY_KEY); } catch { /* تجاهل */ }
            if (mailboxPage) {
                // خروج الصندوق داخل الصفحة نفسها (شاشة دخول بلا
                // توجيه): أغلق النافذة حتى لا تحجب شاشة الدخول،
                // وأوقف التفعيل حتى دخول جديد داخل الصفحة يعيد
                // تشغيله عند أول نشاط (maybeStart).
                showing = false;
                started = false;
                loggingOut = false;
                view?.hide();
            }
        } catch (err) {
            // لا صمت: رسالة عربية داخل النافذة، والزرّان يبقيان
            // (إعادة محاولة الخروج أو البقاء). العدّاد متوقف حتى يقرر.
            loggingOut = false;
            view?.showError(
                'تعذّر تسجيل الخروج. تحقق من اتصالك ثم أعد المحاولة، أو اختر «البقاء» للمتابعة.'
            );
        }
    }

    /**
     * نشاط مستخدم في هذا التبويب. أثناء ظهور النافذة لا يغلقها
     * النشاط تلقائيًا — القرار بالزرّين أو انتهاء العدّاد فقط.
     */
    function handleActivity() {
        if (destroyed || showing) return;
        if (!started) {
            // دخول داخل الصفحة نفسها بعد تحميل بلا جلسة (صندوق
            // البريد يعرض شاشة دخوله في الصفحة ذاتها): أول نشاط بعد
            // ظهور الجلسة يفعّل المكوّن، بمحاولات مخنوقة زمنيًا.
            maybeStart();
            return;
        }
        const ts = now();
        if (ts - lastActivityAt < throttleMs) return;
        lastActivityAt = ts;
        writeStoredActivity(ts);
        scheduleIdle();
    }

    /**
     * عودة التبويب للظهور: مؤقّتات الخلفية قد تتجمد، فاحسب الخمول
     * من آخر نشاط فعلي (timestamp) لا من المؤقّت.
     */
    function handleVisibilityReturn() {
        if (destroyed) return;
        if (!started) {
            maybeStart();
            return;
        }
        if (showing) {
            // العدّاد أيضًا قد تجمّد في الخلفية: حدّثه فورًا،
            // وإن انتهى أثناء الغياب نفّذ الخروج الآن.
            if (!loggingOut) tickCountdown();
            return;
        }
        const stored = readStoredActivity();
        if (stored && stored > lastActivityAt) lastActivityAt = stored;
        if (now() - lastActivityAt >= idleMs) {
            show();
        } else {
            scheduleIdle();
        }
    }

    /**
     * حدث storage من تبويب آخر: نشاط هناك يصفّر هنا، وإن كانت
     * النافذة ظاهرة هنا واختار المستخدم «البقاء» (أو نشط) هناك
     * بعد ظهورها، تُغلق هنا.
     */
    function handleStorageEvent(event) {
        if (destroyed || !started) return;
        if (!event || event.key !== LAST_ACTIVITY_KEY) return;
        const ts = Number(event.newValue);
        if (!Number.isFinite(ts) || ts <= 0) return;
        if (showing) {
            if (ts > shownAt && !loggingOut) stay();
            return;
        }
        if (ts > lastActivityAt) {
            lastActivityAt = ts;
            scheduleIdle();
        }
    }

    /** إعادة محاولة التفعيل مخنوقة (مرة كل 5 ثوانٍ كحد أقصى). */
    function maybeStart() {
        const ts = now();
        if (lastStartRetryAt !== null && ts - lastStartRetryAt < 5000) return false;
        lastStartRetryAt = ts;
        return start();
    }

    function start() {
        if (started || destroyed) return started;
        if (isExcludedPath(deps.pathname, deps.hostname)) return false;
        if (!hasValidSession()) return false;
        started = true;
        // تحميل الصفحة نفسه نشاط: لا نرث قيمة قديمة من جلسة سابقة
        // فتظهر النافذة فور الدخول.
        lastActivityAt = now();
        writeStoredActivity(lastActivityAt);
        scheduleIdle();
        return true;
    }

    /** إطلاق النافذة فورًا (زر التجربة) حتى لو لم يكتمل الخمول. */
    function showNow() {
        if (destroyed) return;
        show();
    }

    /** تصفير مؤقّت الخمول يدويًا دون إظهار. */
    function reset() {
        if (destroyed || showing) return;
        lastActivityAt = now();
        writeStoredActivity(lastActivityAt);
        if (started) scheduleIdle();
    }

    function destroy() {
        destroyed = true;
        clearIdleTimer();
        clearCountdownTimer();
        if (showing) view?.hide();
        showing = false;
    }

    return {
        start,
        destroy,
        showNow,
        reset,
        stay,
        handleActivity,
        handleVisibilityReturn,
        handleStorageEvent,
        isShowing: () => showing,
    };
}

/* =====================================================================
   طبقة المتصفح: نافذة عربية RTL + خروج بمسار المنصة + bootstrap.
   لا تُنفَّذ في Node إطلاقًا.
   ===================================================================== */

function createDomView() {
    let overlay = null;
    let secondsEl = null;
    let barEl = null;
    let errorEl = null;
    let stayBtn = null;
    let logoutBtn = null;
    let callbacks = null;
    let previouslyFocused = null;

    function build() {
        overlay = document.createElement('div');
        overlay.setAttribute('dir', 'rtl');
        overlay.setAttribute('lang', 'ar');
        overlay.style.cssText = [
            'position:fixed', 'inset:0', 'z-index:2147483000',
            'display:flex', 'align-items:center', 'justify-content:center',
            'background:rgba(0,34,68,.55)', 'padding:16px',
            'font-family:inherit',
        ].join(';');

        const card = document.createElement('div');
        card.setAttribute('role', 'alertdialog');
        card.setAttribute('aria-modal', 'true');
        card.setAttribute('aria-labelledby', 'mad3oom-idle-title');
        card.setAttribute('aria-describedby', 'mad3oom-idle-text');
        card.style.cssText = [
            'background:var(--color-surface,#FFFFFF)',
            'color:var(--color-text,#333333)',
            'border:1px solid var(--color-border,#DDDDDD)',
            'border-radius:14px', 'max-width:420px', 'width:100%',
            'padding:28px 24px', 'text-align:center',
            'box-shadow:0 18px 50px rgba(0,34,68,.35)',
        ].join(';');

        const title = document.createElement('h2');
        title.id = 'mad3oom-idle-title';
        title.textContent = 'انتهت فترة عدم النشاط';
        title.style.cssText = [
            'margin:0 0 10px', 'font-size:22px',
            'color:var(--color-primary,#003366)',
        ].join(';');

        const text = document.createElement('p');
        text.id = 'mad3oom-idle-text';
        text.style.cssText = 'margin:0 0 18px;font-size:16px;line-height:1.7';
        text.append('سيتم تسجيل خروجك خلال ');
        secondsEl = document.createElement('span');
        secondsEl.setAttribute('aria-live', 'polite');
        secondsEl.style.cssText = 'font-weight:700;color:var(--color-danger,#D9534F)';
        secondsEl.textContent = '15';
        text.append(secondsEl, ' ثانية لعدم النشاط. هل تريد البقاء؟');

        const track = document.createElement('div');
        track.setAttribute('aria-hidden', 'true');
        track.style.cssText = [
            'height:8px', 'border-radius:999px', 'overflow:hidden',
            'background:var(--color-muted,#EEEEEE)', 'margin:0 0 20px',
        ].join(';');
        barEl = document.createElement('div');
        barEl.style.cssText = [
            'height:100%', 'width:100%', 'border-radius:999px',
            'background:var(--color-accent,#0077CC)',
            'transition:width .25s linear',
        ].join(';');
        track.appendChild(barEl);

        errorEl = document.createElement('p');
        errorEl.setAttribute('role', 'alert');
        errorEl.style.cssText = [
            'display:none', 'margin:0 0 16px', 'font-size:15px',
            'line-height:1.7', 'color:var(--color-danger,#D9534F)',
        ].join(';');

        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:12px;justify-content:center;flex-wrap:wrap';

        stayBtn = document.createElement('button');
        stayBtn.type = 'button';
        stayBtn.textContent = 'البقاء';
        stayBtn.style.cssText = [
            'background:var(--color-accent,#0077CC)', 'color:#FFFFFF',
            'border:none', 'border-radius:10px', 'padding:12px 32px',
            'font-size:16px', 'font-weight:700', 'cursor:pointer',
            'font-family:inherit',
        ].join(';');
        stayBtn.addEventListener('click', () => callbacks?.onStay());

        logoutBtn = document.createElement('button');
        logoutBtn.type = 'button';
        logoutBtn.textContent = 'تسجيل الخروج';
        logoutBtn.style.cssText = [
            'background:transparent',
            'color:var(--color-danger,#D9534F)',
            'border:1px solid var(--color-danger,#D9534F)',
            'border-radius:10px', 'padding:12px 32px',
            'font-size:16px', 'font-weight:700', 'cursor:pointer',
            'font-family:inherit',
        ].join(';');
        logoutBtn.addEventListener('click', () => callbacks?.onLogout());

        // حصر التركيز بين الزرّين ما دامت النافذة ظاهرة.
        card.addEventListener('keydown', (event) => {
            if (event.key !== 'Tab') return;
            const first = stayBtn;
            const last = logoutBtn;
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        });

        actions.append(stayBtn, logoutBtn);
        card.append(title, text, track, errorEl, actions);
        overlay.appendChild(card);
    }

    return {
        show(cb) {
            callbacks = cb;
            if (!overlay) build();
            errorEl.style.display = 'none';
            errorEl.textContent = '';
            logoutBtn.textContent = 'تسجيل الخروج';
            previouslyFocused = document.activeElement;
            document.body.appendChild(overlay);
            stayBtn.focus();
        },
        update(remainingMs, totalMs) {
            if (!overlay) return;
            const seconds = Math.ceil(remainingMs / 1000);
            secondsEl.textContent = String(seconds);
            const pct = totalMs > 0
                ? Math.max(0, Math.min(100, (remainingMs / totalMs) * 100))
                : 0;
            barEl.style.width = `${pct}%`;
            barEl.style.background = seconds <= 5
                ? 'var(--color-danger,#D9534F)'
                : 'var(--color-accent,#0077CC)';
        },
        showError(message) {
            if (!overlay) return;
            errorEl.textContent = message;
            errorEl.style.display = 'block';
            logoutBtn.textContent = 'إعادة محاولة تسجيل الخروج';
            logoutBtn.focus();
        },
        hide() {
            callbacks = null;
            overlay?.remove();
            if (previouslyFocused?.focus) previouslyFocused.focus();
            previouslyFocused = null;
        },
    };
}

/**
 * خروج فعلي بمسار المنصة الحالي ثم صفحة الدخول. يرمي عند الفشل.
 * صفحة صندوق البريد استثناء: خروجها بزر الصفحة نفسه (#logoutBtn)
 * أو مسح جلستها وإعادة التحميل — لا Supabase Auth هناك أصلًا.
 */
async function browserPerformLogout(pathname, hostname) {
    if (isMailboxPage(pathname, hostname)) {
        performMailboxLogout({
            logoutButton: document.getElementById('logoutBtn'),
            storage: window.localStorage,
            reload: () => window.location.reload(),
        });
        return;
    }
    const { logout } = await import('/auth-client.js');
    const result = await logout();
    // logout() ينظّف التخزين المحلي حتى لو فشل signOut على الخادم.
    // الفشل الحقيقي = بقاء جلسة محلية بعد المحاولة.
    if (result?.error
        && hasSupabaseSession([window.localStorage, window.sessionStorage])) {
        throw result.error instanceof Error
            ? result.error
            : new Error(String(result.error?.message || result.error));
    }
    window.location.href = '/login.html';
}

function bootstrapBrowser() {
    // حماية من التهيئة المزدوجة إن حُمّل الملف مرتين.
    if (window.Mad3oomIdleLogout) return;

    const controller = createIdleLogout({
        storage: window.localStorage,
        sessionStorage: window.sessionStorage,
        pathname: window.location.pathname,
        hostname: window.location.hostname,
        view: createDomView(),
        performLogout: () => browserPerformLogout(
            window.location.pathname, window.location.hostname),
    });

    const onActivity = () => controller.handleActivity();
    const onVisibility = () => {
        if (document.visibilityState === 'visible') {
            controller.handleVisibilityReturn();
        }
    };
    const onStorage = (event) => controller.handleStorageEvent(event);

    for (const eventName of ACTIVITY_EVENTS) {
        window.addEventListener(eventName, onActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('storage', onStorage);

    window.Mad3oomIdleLogout = {
        showNow: () => controller.showNow(),
        reset: () => controller.reset(),
        destroy: () => {
            for (const eventName of ACTIVITY_EVENTS) {
                window.removeEventListener(eventName, onActivity);
            }
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('storage', onStorage);
            controller.destroy();
            delete window.Mad3oomIdleLogout;
        },
    };

    // لا تفعيل لغير المسجّل ولا في صفحات الدخول/العامة (start يتحقق).
    // showNow يبقى متاحًا لزر التجربة حتى لو لم يبدأ المؤقّت.
    controller.start();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrapBrowser, { once: true });
    } else {
        bootstrapBrowser();
    }
}
