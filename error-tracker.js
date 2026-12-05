/**
 * Centralized Error Logging System - Frontend Tracker v2.3
 * Project: mad3oom.com
 * Author: Senior Full-Stack Engineer (Manus)
 *
 * IGNORE LIST — events below are NEVER sent to public.site_errors:
 *   1. Browser-extension errors (IGNORE_PATTERNS: extensions/, chrome-/
 *      moz-/safari-extension:, top.GLOBALS, originalPrompt).
 *   2. The tracker's own reporting requests: any URL/message mentioning
 *      'site_errors' (prevents a self-reporting loop).
 *   3. Facebook Pixel / facebook.com / connect.facebook.net requests
 *      (third-party tracking noise, e.g. HTTP 0 from the Pixel).
 *      Exception: graph.facebook.com / graph-video.facebook.com (the
 *      WhatsApp Graph API) is NOT noise — its failures are real service
 *      failures and are reported, matching migration 171.
 *   4. Failed loads of SAME-ORIGIN static assets with these extensions:
 *      .png .svg .css .js .woff2 (e.g. a missing logo.png — 'Failed to
 *      load resource'). Third-party (cross-origin) asset failures are
 *      still reported.
 *
 * NOT ignored (reported): Supabase (supabase.co) failures — failed
 * supabase.co fetches and console errors mentioning supabase.co are
 * real service failures and are now recorded. Only the site_errors
 * POST itself stays excluded (see #2 above).
 */

(function() {
    const PROJECT_REF = 'srnelrdpqkcntbgudyto';
    const SUPABASE_URL = `https://${PROJECT_REF}.supabase.co`;
    const SUPABASE_ANON_KEY = "sb_publishable_0pvB8_xD0txjdJBkYqXMyg__jKMw71W";

    const CONFIG = {
        PROJECT_ID: PROJECT_REF,
        API_URL: `${SUPABASE_URL}/rest/v1/site_errors`,
        API_KEY: SUPABASE_ANON_KEY,
        DEBOUNCE_MS: 500,
        MAX_ERRORS_PER_SESSION: 100,
        IGNORE_PATTERNS: [
            /extensions\//i,
            /chrome-extension:/i,
            /moz-extension:/i,
            /safari-extension:/i,
            /top\.GLOBALS/i,
            /originalPrompt/i,
            /site_errors/i
        ],
        // Known noise: third-party tracking requests that fail routinely.
        NOISE_URL_PATTERNS: [
            /facebook\.com/i,
            /connect\.facebook\.net/i,
            /fbpixel/i,
            /fbevents/i
        ],
        // Same-origin static-asset extensions whose failed loads are noise.
        STATIC_ASSET_EXTENSIONS: /\.(png|svg|css|js|woff2)$/i
    };

    // True when an error is known noise that must not reach site_errors.
    // `fileName` is the request/resource URL when known (fetch/XHR and
    // resource-load errors); `message` covers console.error text.
    // The static-asset rule applies ONLY to resource-load / network
    // failures — a genuine JS runtime error thrown from a same-origin
    // .js file must still be reported, so it is gated on the error type
    // (or a 'Failed to load resource' message).
    function isNoiseError(errorData) {
        const message = errorData.message || '';
        const fileName = errorData.file_name || '';
        const haystack = `${message} ${fileName}`;
        // WhatsApp Graph API failures are real service failures, not
        // Pixel noise — carve them out before the facebook.com rule
        // (mirrors the migration 171 noise predicate).
        if (/graph(-video)?\.facebook\.com/i.test(haystack)) return false;
        if (CONFIG.NOISE_URL_PATTERNS.some(pattern => pattern.test(haystack))) return true;
        const isResourceFailure = errorData.type === 'network' ||
            message.includes('Failed to load resource');
        if (isResourceFailure && fileName) {
            try {
                const url = new URL(fileName, window.location.href);
                if (url.origin === window.location.origin &&
                    CONFIG.STATIC_ASSET_EXTENSIONS.test(url.pathname)) {
                    return true;
                }
            } catch (e) {}
        }
        return false;
    }

    let errorCount = 0;
    let lastErrorTime = 0;

    async function reportError(errorData) {
        const now = Date.now();
        if (now - lastErrorTime < CONFIG.DEBOUNCE_MS) return;
        if (errorCount >= CONFIG.MAX_ERRORS_PER_SESSION) return;

        const searchString = `${errorData.message} ${errorData.file_name || ''} ${errorData.stack_trace || ''}`;
        if (CONFIG.IGNORE_PATTERNS.some(pattern => pattern.test(searchString))) return;
        if (isNoiseError(errorData)) return;

        errorCount++;
        lastErrorTime = now;

        try {
            let userId = null;
            try {
                // Improved User ID detection from Supabase Auth
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key && key.includes('auth-token')) {
                        const authData = JSON.parse(localStorage.getItem(key));
                        userId = authData.user?.id || authData.id;
                        if (userId) break;
                    }
                }
            } catch (e) {}

            const payload = {
                type: errorData.type || 'js',
                message: errorData.message || 'Unknown Error',
                file_name: errorData.file_name || window.location.pathname,
                line_number: errorData.line_number || null,
                column_number: errorData.column_number || null,
                stack_trace: errorData.stack_trace || null,
                user_id: userId,
                user_agent: navigator.userAgent,
                page_url: window.location.href,
                created_at: new Date().toISOString(),
                status: 'new'
            };

            await fetch(CONFIG.API_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'apikey': CONFIG.API_KEY,
                    'Authorization': `Bearer ${CONFIG.API_KEY}`,
                    'Prefer': 'return=minimal'
                },
                body: JSON.stringify(payload),
                keepalive: true
            });
        } catch (err) {
            // Silent fail
        }
    }

    // 1. Global JS Errors
    window.addEventListener('error', function(event) {
        if (event.error) {
            reportError({
                type: 'js',
                message: event.message,
                file_name: event.filename,
                line_number: event.lineno,
                column_number: event.colno,
                stack_trace: event.error.stack
            });
        } else {
            const target = event.target || event.srcElement;
            if (target instanceof HTMLElement && (target.src || target.href)) {
                reportError({
                    type: 'network',
                    message: `Failed to load resource: ${target.tagName} (${target.src || target.href})`,
                    file_name: target.src || target.href
                });
            }
        }
    }, true);

    // 2. Unhandled Promises
    window.addEventListener('unhandledrejection', function(event) {
        const reason = event.reason;
        reportError({
            type: 'promise',
            message: reason instanceof Error ? reason.message : String(reason),
            stack_trace: reason instanceof Error ? reason.stack : new Error().stack
        });
    });

    // 3. Console Errors
    const originalConsoleError = console.error;
    console.error = function(...args) {
        originalConsoleError.apply(console, args);
        
        const message = args.map(arg => {
            if (arg instanceof Error) return arg.message;
            if (typeof arg === 'object') {
                try { return JSON.stringify(arg); } catch(e) { return String(arg); }
            }
            return String(arg);
        }).join(' ');

        if (message.includes('site_errors')) return;

        const stack = args.find(arg => arg instanceof Error)?.stack || new Error().stack;

        reportError({
            type: 'js',
            message: `[Console] ${message}`,
            stack_trace: stack
        });
    };

    // 4. Fetch/XHR Errors
    const originalFetch = window.fetch;
    window.fetch = async function(...args) {
        try {
            const response = await originalFetch.apply(this, args);
            const url = typeof args[0] === 'string' ? args[0] : args[0].url;
            
            if (!response.ok && !url.includes('site_errors')) {
                reportError({
                    type: 'network',
                    message: `HTTP ${response.status}: ${response.statusText}`,
                    file_name: url,
                    stack_trace: `Method: ${args[1]?.method || 'GET'}`
                });
            }
            return response;
        } catch (err) {
            const url = typeof args[0] === 'string' ? args[0] : args[0].url;
            if (!url.includes('site_errors')) {
                reportError({
                    type: 'network',
                    message: `Fetch failed: ${err.message}`,
                    file_name: url,
                    stack_trace: err.stack
                });
            }
            throw err;
        }
    };

    if (window.location.hostname === 'localhost') {
        console.log('🚀 Error Tracker v2.2 Active');
    }
})();
