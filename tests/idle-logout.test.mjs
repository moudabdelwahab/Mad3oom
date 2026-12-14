/**
 * اختبارات مكوّن خمول الجلسة (assets/js/idle-logout.js).
 *
 * كلها بمؤقّتات وساعة وهمية محقونة — لا انتظار حقيقي ولا متصفح.
 * ساعتان و15 ثانية هنا قيم محقونة صغيرة (IDLE/COUNTDOWN) عشان
 * الاختبار يمشي بنفس المنطق دون زمن فعلي؛ الثوابت الحقيقية
 * مُختبَرة بذاتها في أول اختبار.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const {
    IDLE_MS,
    COUNTDOWN_MS,
    LAST_ACTIVITY_KEY,
    MAILBOX_SESSION_KEY,
    createIdleLogout,
    isExcludedPath,
    isMailboxPage,
    hasSupabaseSession,
    hasMailboxSession,
    performMailboxLogout,
} = await import('../assets/js/idle-logout.js');

const IDLE = 2 * 60 * 60 * 1000; // ساعتان (قيمة محقونة مطابقة للحقيقية)
const COUNTDOWN = 15 * 1000;

/** ساعة + مؤقّتات وهمية: advance(ms) يقدّم الزمن ويشغّل المستحق بالترتيب. */
function fakeClock(startAt = 1_000_000) {
    let current = startAt;
    let nextId = 1;
    const timers = new Map(); // id -> { fn, at, intervalMs|null }

    function schedule(fn, ms, intervalMs) {
        const id = nextId++;
        timers.set(id, { fn, at: current + ms, intervalMs });
        return id;
    }

    return {
        now: () => current,
        setTimeout: (fn, ms) => schedule(fn, ms, null),
        clearTimeout: (id) => timers.delete(id),
        setInterval: (fn, ms) => schedule(fn, ms, ms),
        clearInterval: (id) => timers.delete(id),
        /** قفزة زمن دون تشغيل مؤقّتات (محاكاة تبويب خلفية مجمّد). */
        jump(ms) { current += ms; },
        advance(ms) {
            const target = current + ms;
            for (;;) {
                let dueId = null;
                let dueAt = Infinity;
                for (const [id, t] of timers) {
                    if (t.at <= target && t.at < dueAt) { dueId = id; dueAt = t.at; }
                }
                if (dueId === null) break;
                const t = timers.get(dueId);
                current = t.at;
                if (t.intervalMs === null) timers.delete(dueId);
                else t.at = current + t.intervalMs;
                t.fn();
            }
            current = target;
        },
    };
}

function fakeStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        get length() { return map.size; },
        key: (i) => [...map.keys()][i] ?? null,
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
    };
}

function fakeView() {
    return {
        shown: 0,
        hidden: 0,
        updates: [],
        errors: [],
        callbacks: null,
        show(cb) { this.shown++; this.callbacks = cb; },
        update(remainingMs, totalMs) { this.updates.push([remainingMs, totalMs]); },
        showError(message) { this.errors.push(message); },
        hide() { this.hidden++; },
    };
}

const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

function setup(overrides = {}) {
    const clock = fakeClock();
    const view = fakeView();
    const storage = fakeStorage({ 'sb-testref-auth-token': '{"access_token":"x"}' });
    const state = { logouts: 0 };
    const controller = createIdleLogout({
        now: clock.now,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        setInterval: clock.setInterval,
        clearInterval: clock.clearInterval,
        idleMs: IDLE,
        countdownMs: COUNTDOWN,
        throttleMs: 0,
        storage,
        sessionStorage: fakeStorage(),
        pathname: '/owner-dashboard.html',
        view,
        performLogout: async () => { state.logouts++; },
        ...overrides,
    });
    return { clock, view, storage, state, controller };
}

test('الثوابت: ساعتان خمول و15 ثانية عدّاد', () => {
    assert.equal(IDLE_MS, 2 * 60 * 60 * 1000);
    assert.equal(COUNTDOWN_MS, 15 * 1000);
});

test('تظهر النافذة بعد ساعتين دون نشاط', () => {
    const { clock, view, controller } = setup();
    assert.equal(controller.start(), true);
    clock.advance(IDLE - 1000);
    assert.equal(view.shown, 0);
    clock.advance(1000);
    assert.equal(view.shown, 1);
    assert.equal(controller.isShowing(), true);
    // أول تحديث للعدّاد بكامل الـ15 ثانية
    assert.deepEqual(view.updates[0], [COUNTDOWN, COUNTDOWN]);
});

test('النشاط يصفّر المؤقّت فلا تظهر النافذة', () => {
    const { clock, view, controller } = setup();
    controller.start();
    clock.advance(IDLE - 1000);
    controller.handleActivity();
    clock.advance(IDLE - 1000);
    assert.equal(view.shown, 0);
    clock.advance(1000);
    assert.equal(view.shown, 1);
});

test('«البقاء» يغلق النافذة ويصفّر مؤقّت الخمول', () => {
    const { clock, view, storage, controller } = setup();
    controller.start();
    clock.advance(IDLE);
    assert.equal(view.shown, 1);
    view.callbacks.onStay();
    assert.equal(view.hidden, 1);
    assert.equal(controller.isShowing(), false);
    // آخر نشاط محدّث في التخزين (مزامنة التبويبات)
    assert.equal(Number(storage.getItem(LAST_ACTIVITY_KEY)), clock.now());
    clock.advance(IDLE - 1000);
    assert.equal(view.shown, 1);
    clock.advance(1000);
    assert.equal(view.shown, 2);
});

test('انتهاء 15 ثانية دون اختيار يستدعي الخروج', async () => {
    const { clock, view, state, controller } = setup();
    controller.start();
    clock.advance(IDLE);
    assert.equal(view.shown, 1);
    clock.advance(COUNTDOWN - 250);
    await flushMicrotasks();
    assert.equal(state.logouts, 0);
    clock.advance(250);
    await flushMicrotasks();
    assert.equal(state.logouts, 1);
});

test('زر «تسجيل الخروج» يستدعي الخروج فورًا', async () => {
    const { clock, view, state, controller } = setup();
    controller.start();
    clock.advance(IDLE);
    view.callbacks.onLogout();
    await flushMicrotasks();
    assert.equal(state.logouts, 1);
});

test('النشاط أثناء ظهور النافذة لا يغلقها تلقائيًا', async () => {
    const { clock, view, state, controller } = setup();
    controller.start();
    clock.advance(IDLE);
    controller.handleActivity();
    assert.equal(controller.isShowing(), true);
    assert.equal(view.hidden, 0);
    clock.advance(COUNTDOWN);
    await flushMicrotasks();
    assert.equal(state.logouts, 1);
});

test('showNow (زر التجربة) يطلق النافذة فورًا دون اكتمال الخمول', async () => {
    const { clock, view, state, controller } = setup();
    controller.start();
    clock.advance(60 * 1000); // دقيقة واحدة فقط
    controller.showNow();
    assert.equal(view.shown, 1);
    assert.deepEqual(view.updates[0], [COUNTDOWN, COUNTDOWN]);
    clock.advance(COUNTDOWN);
    await flushMicrotasks();
    assert.equal(state.logouts, 1);
});

test('لا تفعيل بلا جلسة Supabase', () => {
    const { clock, view, controller } = setup({
        storage: fakeStorage(),
        sessionStorage: fakeStorage(),
    });
    assert.equal(controller.start(), false);
    clock.advance(IDLE * 2);
    assert.equal(view.shown, 0);
});

test('لا تفعيل في صفحة الدخول والصفحات العامة', () => {
    for (const pathname of [
        '/login.html', '/2fa-verify.html', '/forgot-password.html',
        '/reset-password.html', '/telegram-otp.html', '/index.html',
        '/about.html', '/privacy.html', '/terms.html',
    ]) {
        const { clock, view, controller } = setup({ pathname });
        assert.equal(controller.start(), false, pathname);
        clock.advance(IDLE * 2);
        assert.equal(view.shown, 0, pathname);
    }
    assert.equal(isExcludedPath('/owner-dashboard.html'), false);
    assert.equal(isExcludedPath('/admin/dashboard.html'), false);
});

test('العودة من الخلفية بعد تجاوز ساعتين تظهر النافذة فورًا', () => {
    const { clock, view, controller } = setup();
    controller.start();
    // تبويب خلفية: الزمن يمر والمؤقّتات مجمّدة (jump دون advance)
    clock.jump(IDLE + 60 * 1000);
    assert.equal(view.shown, 0);
    controller.handleVisibilityReturn();
    assert.equal(view.shown, 1);
});

test('العودة من الخلفية قبل ساعتين لا تظهر وتعيد الجدولة', () => {
    const { clock, view, controller } = setup();
    controller.start();
    clock.jump(IDLE - 5000);
    controller.handleVisibilityReturn();
    assert.equal(view.shown, 0);
    clock.advance(5000);
    assert.equal(view.shown, 1);
});

test('نشاط في تبويب آخر يصفّر المؤقّت هنا', () => {
    const { clock, view, controller } = setup();
    controller.start();
    clock.advance(IDLE - 1000);
    controller.handleStorageEvent({
        key: LAST_ACTIVITY_KEY,
        newValue: String(clock.now()),
    });
    clock.advance(IDLE - 1000);
    assert.equal(view.shown, 0);
    clock.advance(1000);
    assert.equal(view.shown, 1);
});

test('«البقاء» في تبويب آخر يغلق النافذة الظاهرة هنا', () => {
    const { clock, view, controller } = setup();
    controller.start();
    clock.advance(IDLE);
    assert.equal(view.shown, 1);
    clock.advance(3000);
    controller.handleStorageEvent({
        key: LAST_ACTIVITY_KEY,
        newValue: String(clock.now()),
    });
    assert.equal(view.hidden, 1);
    assert.equal(controller.isShowing(), false);
});

test('فشل الخروج يعرض رسالة عربية داخل النافذة ويبقي الزرّين', async () => {
    let attempts = 0;
    const { clock, view, controller } = setup({
        performLogout: async () => {
            attempts++;
            if (attempts === 1) throw new Error('network');
        },
    });
    controller.start();
    clock.advance(IDLE + COUNTDOWN);
    await flushMicrotasks();
    assert.equal(attempts, 1);
    assert.equal(view.errors.length, 1);
    assert.match(view.errors[0], /تعذّر تسجيل الخروج/);
    assert.equal(controller.isShowing(), true);
    // إعادة المحاولة بالزر نفسه تنجح
    view.callbacks.onLogout();
    await flushMicrotasks();
    assert.equal(attempts, 2);
});

test('hasSupabaseSession يتعرف على مفاتيح sb-*-auth-token فقط', () => {
    assert.equal(hasSupabaseSession([fakeStorage({ 'sb-abc-auth-token': 'x' })]), true);
    assert.equal(hasSupabaseSession([fakeStorage(), fakeStorage({ 'sb-abc-auth-token': 'x' })]), true);
    assert.equal(hasSupabaseSession([fakeStorage({ 'sb-abc-auth-token': '' })]), false);
    assert.equal(hasSupabaseSession([fakeStorage({ other: 'x' })]), false);
    assert.equal(hasSupabaseSession([null, undefined]), false);
});

test('مسارات لوحات مشمولة لا تُستبعد رغم تشابه الأسماء مع صفحات عامة', () => {
    for (const pathname of [
        '/company-dashboard/index.html', // ليست /index.html العامة
        '/automation/index.html',
        '/portal/index.html',
        '/board.html', // مشمولة بقرار الجرد (تتطلب جلسة)
        '/knowledge-base.html', // مشمولة، عكس knowledgebase.html العامة
        '/request-subdomain.html', // مشمولة بقرار الجرد
        '/admin/subscriptions.html', // عكس /subscriptions.html العامة
        '/owner/subscriptions.html',
        '/admin/settings.html',
        '/owner/settings.html',
        '/tickets.html', // الجذر نفسه مشمول هنا
        '/admin/tickets.html',
        '/owner/tickets.html',
        '/customer-subscriptions.html',
        '/company-dashboard/', // مسار مجلد لوحة
    ]) {
        assert.equal(isExcludedPath(pathname), false, pathname);
        const { controller } = setup({ pathname });
        assert.equal(controller.start(), true, pathname);
    }
    assert.equal(isExcludedPath('/employee-mailbox.html'), false);
});

test('صفحات عامة ودخول تُستبعد بمسارها الكامل حتى لو حُمّل المكوّن فيها', () => {
    for (const pathname of [
        '/index.html',
        '/', // صفحة الهبوط نفسها
        '/login.html',
        '/subscriptions.html', // أسعار عامة، عكس admin/subscriptions
        '/knowledgebase.html',
        '/blog/index.html',
        '/blog/',
        '/portal/invite.html', // عكس portal/index.html المشمولة
        '/admin/oauth-consent.html',
        '/owner/security-approval.html',
        '/auth/callback/index.html',
        '/foo/login.html', // تدفق دخول أينما كان
        '/x/2fa-verify.html',
    ]) {
        assert.equal(isExcludedPath(pathname), true, pathname);
        const { clock, view, controller } = setup({ pathname });
        assert.equal(controller.start(), false, pathname);
        clock.advance(IDLE * 2);
        assert.equal(view.shown, 0, pathname);
    }
});

test('قائمة الاستبعاد مطابقة لجرد docs/idle-logout-pages.md كاملة', () => {
    const doc = readFileSync(
        new URL('../docs/idle-logout-pages.md', import.meta.url), 'utf8');
    const pathsIn = (section) => [...section.matchAll(/^- `([^`]+)`/gm)]
        .map((m) => m[1]);
    const included = pathsIn(doc.split('## مشمولة')[1].split('## مستبعدة')[0]);
    const excluded = pathsIn(doc.split('## مستبعدة')[1].split('## ملاحظات')[0]);
    assert.equal(included.length, 88);
    assert.equal(excluded.length, 42);
    for (const page of included) {
        assert.equal(isExcludedPath(`/${page}`), false, `مشمولة: ${page}`);
    }
    for (const page of excluded) {
        // owner/settings.html مؤجلة التحميل لعامل زر التجربة وهي
        // مشمولة فعليًا، فلا تُستبعد في المكوّن.
        const expected = page !== 'owner/settings.html';
        assert.equal(isExcludedPath(`/${page}`), expected, `مستبعدة: ${page}`);
    }
});

test('تفعيل بجلسة صندوق البريد وحدها في صفحته دون Supabase', async () => {
    const storage = fakeStorage({ [MAILBOX_SESSION_KEY]: 'mailbox-token' });
    const { clock, view, state, controller } = setup({
        pathname: '/employee-mailbox.html',
        storage,
        sessionStorage: fakeStorage(),
    });
    assert.equal(isMailboxPage('/employee-mailbox.html'), true);
    assert.equal(hasMailboxSession(storage), true);
    assert.equal(hasMailboxSession(fakeStorage()), false);
    assert.equal(controller.start(), true);
    clock.advance(IDLE);
    assert.equal(view.shown, 1);
    clock.advance(COUNTDOWN);
    await flushMicrotasks();
    assert.equal(state.logouts, 1);
});

test('جلسة صندوق البريد لا تفعّل خارج صفحته، وSupabase وحدها لا تفعّل داخلها', () => {
    const mailboxOnly = setup({
        pathname: '/owner-dashboard.html',
        storage: fakeStorage({ [MAILBOX_SESSION_KEY]: 'mailbox-token' }),
        sessionStorage: fakeStorage(),
    });
    assert.equal(mailboxOnly.controller.start(), false);

    const supabaseOnlyInMailbox = setup({
        pathname: '/employee-mailbox.html',
        // storage الافتراضي فيه جلسة Supabase فقط
    });
    assert.equal(supabaseOnlyInMailbox.controller.start(), false);
});

test('دخول صندوق البريد داخل الصفحة بعد تحميل بلا جلسة يفعّل عند أول نشاط', () => {
    const storage = fakeStorage();
    const { clock, view, controller } = setup({
        pathname: '/employee-mailbox.html',
        storage,
        sessionStorage: fakeStorage(),
    });
    assert.equal(controller.start(), false); // شاشة دخول الصندوق
    storage.setItem(MAILBOX_SESSION_KEY, 'mailbox-token'); // دخول داخل الصفحة
    controller.handleActivity();
    clock.advance(IDLE);
    assert.equal(view.shown, 1);
});

test('خروج صندوق البريد عبر زر الصفحة #logoutBtn، وبدونه مسح الجلسة وإعادة تحميل', () => {
    const storage = fakeStorage({ [MAILBOX_SESSION_KEY]: 'mailbox-token' });
    let clicks = 0;
    let reloads = 0;
    const result = performMailboxLogout({
        logoutButton: { click: () => { clicks++; } },
        storage,
        reload: () => { reloads++; },
    });
    assert.equal(result, 'page-button');
    assert.equal(clicks, 1);
    assert.equal(reloads, 0);
    // الزر نفسه يمسح الجلسة عبر مسار الصفحة، لا المكوّن مباشرة
    assert.equal(storage.getItem(MAILBOX_SESSION_KEY), 'mailbox-token');

    const fallback = performMailboxLogout({
        logoutButton: null,
        storage,
        reload: () => { reloads++; },
    });
    assert.equal(fallback, 'session-cleared');
    assert.equal(storage.getItem(MAILBOX_SESSION_KEY), null);
    assert.equal(reloads, 1);
});

test('خروج صندوق البريد من النافذة يغلقها، ودخول جديد داخل الصفحة يعيد التفعيل', async () => {
    const storage = fakeStorage({ [MAILBOX_SESSION_KEY]: 'mailbox-token' });
    let clicks = 0;
    const logoutButton = {
        click: () => { clicks++; storage.removeItem(MAILBOX_SESSION_KEY); },
    };
    const { clock, view, controller } = setup({
        pathname: '/employee-mailbox.html',
        storage,
        sessionStorage: fakeStorage(),
        performLogout: async () => performMailboxLogout({
            logoutButton,
            storage,
            reload: () => { throw new Error('لا إعادة تحميل مع وجود الزر'); },
        }),
    });
    assert.equal(controller.start(), true);
    clock.advance(IDLE + COUNTDOWN);
    await flushMicrotasks();
    assert.equal(clicks, 1);
    assert.equal(storage.getItem(MAILBOX_SESSION_KEY), null);
    // النافذة لا تحجب شاشة دخول الصندوق داخل الصفحة
    assert.equal(view.hidden, 1);
    assert.equal(controller.isShowing(), false);
    clock.advance(IDLE * 2);
    assert.equal(view.shown, 1);
    // دخول جديد داخل الصفحة نفسها: أول نشاط يعيد التفعيل
    storage.setItem(MAILBOX_SESSION_KEY, 'mailbox-token-2');
    controller.handleActivity();
    clock.advance(IDLE);
    assert.equal(view.shown, 2);
});

test('فشل خروج صندوق البريد يعرض الرسالة العربية ويبقي النافذة', async () => {
    const storage = fakeStorage({ [MAILBOX_SESSION_KEY]: 'mailbox-token' });
    const { clock, view, controller } = setup({
        pathname: '/employee-mailbox.html',
        storage,
        sessionStorage: fakeStorage(),
        performLogout: async () => performMailboxLogout({
            logoutButton: { click: () => { throw new Error('broken'); } },
            storage,
            reload: () => {},
        }),
    });
    controller.start();
    clock.advance(IDLE + COUNTDOWN);
    await flushMicrotasks();
    assert.equal(view.errors.length, 1);
    assert.match(view.errors[0], /تعذّر تسجيل الخروج/);
    assert.equal(controller.isShowing(), true);
});

test('destroy يوقف المؤقّتات والنافذة', () => {
    const { clock, view, controller } = setup();
    controller.start();
    controller.destroy();
    clock.advance(IDLE * 2);
    assert.equal(view.shown, 0);
});

test('جذر ex.md3.in صفحة بريد مشمولة، وجذر mad3oom.com يبقى مستبعدًا', async () => {
    assert.equal(isMailboxPage('/', 'ex.md3.in'), true);
    assert.equal(isMailboxPage('/', 'mad3oom.com'), false);
    assert.equal(isMailboxPage('/employee-mailbox.html', 'mad3oom.com'), true);
    assert.equal(isExcludedPath('/', 'ex.md3.in'), false);
    assert.equal(isExcludedPath('/', 'mad3oom.com'), true);

    // بدء بجلسة بريد على ex.md3.in/ وخروج بعد الخمول
    const onEx = setup({
        pathname: '/',
        hostname: 'ex.md3.in',
        storage: fakeStorage({ [MAILBOX_SESSION_KEY]: 'mailbox-token' }),
        sessionStorage: fakeStorage(),
    });
    assert.equal(onEx.controller.start(), true);
    onEx.clock.advance(IDLE);
    assert.equal(onEx.view.shown, 1);
    onEx.clock.advance(COUNTDOWN);
    await flushMicrotasks();
    assert.equal(onEx.state.logouts, 1);

    // جلسة Supabase وحدها لا تفعّل على ex (جلسته توكن البريد فقط)
    const supabaseOnlyOnEx = setup({ pathname: '/', hostname: 'ex.md3.in' });
    assert.equal(supabaseOnlyOnEx.controller.start(), false);

    // جذر mad3oom.com مستبعد حتى مع جلسة بريد
    const rootMain = setup({
        pathname: '/',
        hostname: 'mad3oom.com',
        storage: fakeStorage({ [MAILBOX_SESSION_KEY]: 'mailbox-token' }),
        sessionStorage: fakeStorage(),
    });
    assert.equal(rootMain.controller.start(), false);
});
