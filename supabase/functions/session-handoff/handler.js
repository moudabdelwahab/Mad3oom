/**
 * handler.js — منطق session-handoff بلا Deno (التبعيات تُحقن؛ مُختبَر في
 * tests/session-handoff-r2.test.mjs).
 *
 * الغرض (R-2 من إغلاق P0-1): استبدال تسليم access+refresh tokens في URL
 * hash من login.html إلى https://wa.mad3oom.com بكود تفويض قصير العمر
 * أحادي الاستخدام يُستبدل عبر هذه الدالة الخادمية HTTPS. لا توكنات في
 * URLs أو سجل المتصفح أو logs: الرابط يحمل الكود العشوائي فقط، والتوكنات
 * تسافر في أجسام POST مشفّرة النقل، وتُخزَّن مشفّرة AES-GCM حتى الاستبدال.
 *
 * العقد:
 *   POST { action:'issue', destination, refresh_token, expires_in? }
 *     Authorization: Bearer <access_token>  (يُتحقق منه خادميًا)
 *     Origin: أصل صفحة الدخول (mad3oom.com أو company.md3.in)
 *     ← 200 { success:true, code, expires_in:60 }
 *   POST { action:'redeem', code, destination }
 *     Origin: https://wa.mad3oom.com حصرًا (الوجهة المربوطة بالكود)
 *     ← 200 { success:true, access_token, refresh_token, expires_in,
 *             token_type:'bearer' }  — مرة واحدة فقط
 *
 * الضمانات:
 * - الكود 32 بايت عشوائيًا؛ يُخزَّن SHA-256 hash فقط (code_hash).
 * - TTL 60 ثانية؛ الاستهلاك ذرّي: UPDATE مشروط بـ used_at IS NULL
 *   و expires_at > now() — طلبان متزامنان، واحد فقط يحدّث صفًا، والآخر
 *   يرى صفر صفوف فيُرفض (قفل صف Postgres + إعادة فحص الشرط).
 * - مربوط بالوجهة الدقيقة (origin + URL كامل كما أُصدر) وبسياق الجلسة
 *   (user_id + session_id من التوكن المُتحقق منه)؛ عند الاستبدال يُعاد
 *   التحقق من access_token حيًّا (جلسة مُلغاة/مستخدم مختلف ← رفض).
 * - payload الجلسة مشفّر AES-GCM-256 بمفتاح مشتق HKDF-SHA256 من سر خادمي
 *   قائم (SUPABASE_SERVICE_ROLE_KEY، يُحقن كـ deps.encryptionSecret) مع
 *   فصل نطاق (salt/info خاصان بهذه الدالة) و AAD = code_hash|origin،
 *   فلا سر جديد مطلوب، وتسريب قراءة للقاعدة وحده لا يكشف توكنات.
 *   يُمسح payload_ciphertext في نفس UPDATE الاستهلاك.
 * - rate limiting عبر جدول oauth_rate_limit_hits القائم (نفس نمط
 *   oauth-token/_shared/rate-limit.ts)؛ المعرفات مهشّشة (لا IP خام).
 * - لا يُسجَّل الكود ولا التوكنات ولا payload في أي log؛ الأحداث رموز فقط.
 *
 * يتطلب جدول public.session_handoff_codes (SQL في README.md — لم يُطبَّق؛
 * النشر وترتيبه قرار مالك منفصل، وعميل login.html خلف علم معطّل حتى ذلك).
 */

export const HANDOFF_TTL_SECONDS = 60;
export const HANDOFF_DESTINATION_ORIGINS = new Set(['https://wa.mad3oom.com']);

// أصول صفحات الدخول المسموح لها طلب الإصدار: المنصة ونطاقات الشركات على
// md3.in (نفس منطق TENANT_ROOT/PLATFORM_LABELS في login.html). الإصدار
// يتطلب أصلًا حيازة access+refresh للجلسة نفسها، فهذا دفاع إضافي لا الأساس.
const PLATFORM_LABELS = new Set(['www', 'acc', 'aqar', 'emp', 'muajjer', 'social', 'stage', 'wa', 'sie', 'ex']);

const CODE_RE = /^[A-Za-z0-9_-]{43}$/; // 32 بايت base64url بلا حشو
const RATE_WINDOW_SECONDS = 600;
const RATE_LIMITS = {
    issuePerUser: 10,
    issuePerIp: 30,
    redeemPerIp: 30,
    redeemPerCode: 5,
};

const ok = (body) => ({ status: 200, body: { success: true, ...body } });
const fail = (status, error) => ({ status, body: { success: false, error } });

function nowOf(deps) {
    return deps.now instanceof Date ? deps.now : new Date();
}
function logOf(deps) {
    return typeof deps.log === 'function' ? deps.log : () => {};
}

/** أول مدخل في x-forwarded-for، أو 'unknown' (لا يُخزَّن خامًا أبدًا). */
export function clientIpFromHeader(value) {
    const first = String(value || '').split(',')[0].trim();
    return first || 'unknown';
}

/** هل هذا أصل صفحة دخول مسموح له طلب إصدار كود؟ */
export function isAllowedIssueOrigin(origin) {
    if (typeof origin !== 'string' || !origin) return false;
    let u;
    try { u = new URL(origin); } catch { return false; }
    if (u.protocol !== 'https:' || u.origin !== origin) return false;
    if (u.hostname === 'mad3oom.com') return true;
    if (u.hostname.endsWith('.md3.in')) {
        const label = u.hostname.slice(0, -'.md3.in'.length);
        return !!label && !label.includes('.') && !PLATFORM_LABELS.has(label);
    }
    return false;
}

/**
 * الوجهة الدقيقة المسموحة: https، أصلها في قائمة التسليم المثبتة فقط،
 * بلا userinfo ولا fragment (الـfragment سيحمل الكود وحده). يعيد URL أو null.
 */
export function parseHandoffDestination(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    if (/[\\\u0000-\u001F\u007F\s]/.test(raw)) return null;
    let u;
    try { u = new URL(raw); } catch { return null; }
    if (u.username || u.password) return null;
    if (u.protocol !== 'https:' || !HANDOFF_DESTINATION_ORIGINS.has(u.origin)) return null;
    if (u.hash) return null;
    return u;
}

/** أصل CORS المسموح انعكاسه، أو null (لا انعكاس لأصول غريبة، لا '*'). */
export function allowedCorsOrigin(origin) {
    if (typeof origin !== 'string' || !origin) return null;
    if (HANDOFF_DESTINATION_ORIGINS.has(origin)) return origin;
    if (isAllowedIssueOrigin(origin)) return origin;
    return null;
}

// ── ترميز/تشفير (WebCrypto: Deno و Node) ────────────────────────────────

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes) {
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
function base64UrlToBytes(value) {
    const b64 = String(value).replaceAll('-', '+').replaceAll('_', '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export async function sha256Hex(value) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(String(value ?? '')));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** كود عشوائي 32 بايت بصيغة base64url (43 حرفًا). */
export function randomHandoffCode() {
    return bytesToBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

async function deriveKey(secret) {
    const material = await globalThis.crypto.subtle.importKey(
        'raw', encoder.encode(String(secret || '')), 'HKDF', false, ['deriveKey'],
    );
    return globalThis.crypto.subtle.deriveKey(
        {
            name: 'HKDF', hash: 'SHA-256',
            salt: encoder.encode('mad3oom-session-handoff-v1'),
            info: encoder.encode('payload-encryption'),
        },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    );
}

async function encryptPayload(secret, aad, plaintext) {
    const key = await deriveKey(secret);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const cipher = await globalThis.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(aad) },
        key, encoder.encode(plaintext),
    );
    return `${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipher))}`;
}

async function decryptPayload(secret, aad, stored) {
    const [ivPart, cipherPart] = String(stored || '').split('.');
    if (!ivPart || !cipherPart) throw new Error('bad payload format');
    const key = await deriveKey(secret);
    const plain = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64UrlToBytes(ivPart), additionalData: encoder.encode(aad) },
        key, base64UrlToBytes(cipherPart),
    );
    return decoder.decode(plain);
}

/** session_id (sid) من JWT مُتحقق منه أصلًا عبر verifyAccessToken — قراءة فقط. */
function sessionIdFromJwt(jwt) {
    try {
        const part = String(jwt || '').split('.')[1];
        if (!part) return null;
        const claims = JSON.parse(decoder.decode(base64UrlToBytes(part)));
        return typeof claims.sid === 'string' && claims.sid ? claims.sid : null;
    } catch {
        return null;
    }
}

// ── rate limiting عبر oauth_rate_limit_hits القائم ─────────────────────
// نفس نمط oauth-token: عدّ داخل النافذة ثم إدراج hit. سباق العدّ مقبول
// لحد المعدل (ليس آلية الاستهلاك الأحادي — ذاك UPDATE المشروط أدناه).

async function checkRateLimit(db, endpoint, identifier, maxPerWindow, now) {
    const windowStart = new Date(now.getTime() - RATE_WINDOW_SECONDS * 1000).toISOString();
    const { count, error } = await db
        .from('oauth_rate_limit_hits')
        .select('id', { count: 'exact', head: true })
        .eq('endpoint', endpoint)
        .eq('identifier', identifier)
        .gte('created_at', windowStart);
    if (error) return false; // فشل مغلق: لا إصدار/استبدال بلا حد معدل عامل
    if ((count ?? 0) >= maxPerWindow) return false;
    const { error: insertError } = await db
        .from('oauth_rate_limit_hits')
        .insert({ endpoint, identifier, created_at: now.toISOString() });
    return !insertError;
}

// ── الإصدار ─────────────────────────────────────────────────────────────

async function handleIssue(payload, deps, now) {
    const log = logOf(deps);
    if (!isAllowedIssueOrigin(deps.origin)) {
        log({ event: 'handoff_issue_bad_origin' });
        return fail(403, 'invalid_origin');
    }
    const dest = parseHandoffDestination(payload?.destination);
    if (!dest) {
        log({ event: 'handoff_issue_bad_destination' });
        return fail(400, 'invalid_destination');
    }
    const accessToken = String(deps.accessToken || '');
    const refreshToken = typeof payload?.refresh_token === 'string' ? payload.refresh_token : '';
    if (!accessToken || !refreshToken) return fail(401, 'invalid_session');

    // التحقق الخادمي من الجلسة: التوكن المقدَّم يجب أن يكون حيًّا لصاحبه.
    const verified = await deps.verifyAccessToken(accessToken).catch(() => null);
    if (!verified?.userId) {
        log({ event: 'handoff_issue_bad_session' });
        return fail(401, 'invalid_session');
    }

    const ipId = await sha256Hex(deps.clientIp || 'unknown');
    if (!await checkRateLimit(deps.db, 'session-handoff:issue:user', verified.userId, RATE_LIMITS.issuePerUser, now)
        || !await checkRateLimit(deps.db, 'session-handoff:issue:ip', ipId, RATE_LIMITS.issuePerIp, now)) {
        log({ event: 'handoff_issue_rate_limited' });
        return fail(429, 'rate_limited');
    }

    const code = randomHandoffCode();
    const codeHash = await sha256Hex(code);
    const expiresAt = new Date(now.getTime() + HANDOFF_TTL_SECONDS * 1000);
    const payloadJson = JSON.stringify({
        v: 1,
        user_id: verified.userId,
        session_id: sessionIdFromJwt(accessToken),
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: Number.isFinite(payload?.expires_in) ? payload.expires_in : 3600,
        destination_origin: dest.origin,
        destination_url: dest.href,
        issued_at: now.toISOString(),
        expires_at: expiresAt.toISOString(),
    });
    const ciphertext = await encryptPayload(
        deps.encryptionSecret, `${codeHash}|${dest.origin}`, payloadJson,
    );

    const { error } = await deps.db.from('session_handoff_codes').insert({
        code_hash: codeHash,
        user_id: verified.userId,
        destination_origin: dest.origin,
        destination_url: dest.href,
        payload_ciphertext: ciphertext,
        expires_at: expiresAt.toISOString(),
        created_at: now.toISOString(),
    });
    if (error) {
        log({ event: 'handoff_issue_store_failed' });
        return fail(500, 'handoff_failed');
    }
    log({ event: 'handoff_issued' });
    return ok({ code, expires_in: HANDOFF_TTL_SECONDS });
}

// ── الاستبدال ───────────────────────────────────────────────────────────

async function handleRedeem(payload, deps, now) {
    const log = logOf(deps);
    const code = typeof payload?.code === 'string' ? payload.code : '';
    // رد عام واحد لكل فشل استبدال: لا تمييز بين مجهول/منتهٍ/مستعمل/وجهة
    // خاطئة حتى لا يصير endpoint أوراكل تخمين.
    const invalid = () => fail(400, 'invalid_code');
    if (!CODE_RE.test(code)) return invalid();

    const codeHash = await sha256Hex(code);
    const ipId = await sha256Hex(deps.clientIp || 'unknown');
    if (!await checkRateLimit(deps.db, 'session-handoff:redeem:ip', ipId, RATE_LIMITS.redeemPerIp, now)
        || !await checkRateLimit(deps.db, 'session-handoff:redeem:code', codeHash, RATE_LIMITS.redeemPerCode, now)) {
        log({ event: 'handoff_redeem_rate_limited' });
        return fail(429, 'rate_limited');
    }

    const { data: row, error } = await deps.db
        .from('session_handoff_codes')
        .select('id, user_id, destination_origin, destination_url, payload_ciphertext, expires_at, used_at')
        .eq('code_hash', codeHash)
        .maybeSingle();
    if (error || !row) { log({ event: 'handoff_redeem_unknown' }); return invalid(); }
    if (row.used_at) { log({ event: 'handoff_redeem_replay' }); return invalid(); }
    if (new Date(row.expires_at).getTime() <= now.getTime()) {
        log({ event: 'handoff_redeem_expired' });
        return invalid();
    }
    // ربط الوجهة الدقيقة: Origin الطلب والوجهة المعلنة يجب أن يطابقا ما
    // أُصدر الكود له حرفيًا. فشل الربط لا يستهلك الكود (لا سرقة ولا حرق).
    if (deps.origin !== row.destination_origin || payload?.destination !== row.destination_url) {
        log({ event: 'handoff_redeem_destination_mismatch' });
        return invalid();
    }
    if (!row.payload_ciphertext) { log({ event: 'handoff_redeem_no_payload' }); return invalid(); }

    // الاستهلاك الذرّي: تحديث مشروط بعدم الاستعمال وعدم الانتهاء، مع مسح
    // الـpayload المشفّر في نفس العملية. متزامنان ← صف واحد يحدّث مرة.
    const { data: claimed, error: claimError } = await deps.db
        .from('session_handoff_codes')
        .update({ used_at: now.toISOString(), payload_ciphertext: null })
        .eq('code_hash', codeHash)
        .is('used_at', null)
        .gt('expires_at', now.toISOString())
        .select('id');
    if (claimError || !Array.isArray(claimed) || claimed.length !== 1) {
        log({ event: 'handoff_redeem_claim_lost' });
        return invalid();
    }

    // من هنا الكود مستهلَك مهما حدث (فشل مغلق، لا إعادة محاولة بنفس الكود).
    let session;
    try {
        session = JSON.parse(await decryptPayload(
            deps.encryptionSecret, `${codeHash}|${row.destination_origin}`, row.payload_ciphertext,
        ));
    } catch {
        log({ event: 'handoff_redeem_decrypt_failed' });
        return invalid();
    }
    if (session?.v !== 1
        || session.user_id !== row.user_id
        || session.destination_origin !== row.destination_origin
        || session.destination_url !== row.destination_url
        || !session.access_token || !session.refresh_token) {
        log({ event: 'handoff_redeem_payload_mismatch' });
        return invalid();
    }

    // إعادة تحقق حيّة: جلسة أُلغيت/حُظرت بعد الإصدار لا تُسلَّم.
    const verified = await deps.verifyAccessToken(session.access_token).catch(() => null);
    if (!verified?.userId || verified.userId !== row.user_id) {
        log({ event: 'handoff_redeem_session_dead' });
        return invalid();
    }

    log({ event: 'handoff_redeemed' });
    return ok({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: session.expires_in,
        token_type: 'bearer',
    });
}

/**
 * @param {Record<string, any>} payload جسم JSON
 * @param {{ db: any, verifyAccessToken: (jwt: string) => Promise<{userId: string}|null>,
 *           encryptionSecret: string, origin?: string, accessToken?: string,
 *           clientIp?: string, now?: Date, log?: Function }} deps
 */
export async function handleSessionHandoff(payload, deps) {
    const now = nowOf(deps);
    if (!deps?.db || typeof deps.verifyAccessToken !== 'function' || !deps.encryptionSecret) {
        logOf(deps || {})({ event: 'handoff_misconfigured' });
        return fail(500, 'handoff_failed');
    }
    if (payload?.action === 'issue') return handleIssue(payload, deps, now);
    if (payload?.action === 'redeem') return handleRedeem(payload, deps, now);
    return fail(400, 'invalid_action');
}
