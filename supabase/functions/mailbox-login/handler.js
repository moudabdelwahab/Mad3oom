/**
 * handler.js — منطق mailbox-login بلا Deno (التبعيات تُحقن؛ مُختبَر في
 * tests/employee-mailbox.test.mjs).
 *
 * دالة عامة: البريد المجهول وكلمة المرور الخاطئة لهما الرد نفسه
 * (401 invalid_credentials)؛ القفل يرد 429 too_many_attempts. عنوان IP
 * لا يُخزَّن ولا يُسجَّل خامًا أبدًا — يُهشّ SHA-256 (أو كلمة 'unknown')
 * قبل تمريره إلى RPCs.
 *
 * التدفق (ترحيل الترقية 20261207030000):
 * 1) كلمة المرور أولًا عبر employee_mailbox_verify_password (بلا جلسة):
 *    خاطئة/مجهول ← 401 نفسه؛ قفل ← 429.
 * 2) بلا TOTP ← إصدار الجلسة عبر employee_mailbox_issue_session.
 * 3) مع TOTP مفعّل ← تحدٍّ 5 دقائق عبر employee_mailbox_totp_challenge_create
 *    ويُعاد {totp_required:true, challenge_token} (الرمز الخام؛ الهاش
 *    وحده يُخزَّن)؛ ثم نداء ثانٍ {challenge_token, totp_code} يتحقق
 *    من التحدي (استعمال واحد) ومن الرمز (RFC 6238، ±1 خطوة) ثم
 *    يصدر الجلسة. صناديق بلا TOTP تسلك المسار القديم كما هي.
 */

import { verifyTotp } from '../_shared/mailbox-totp.js';

const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

const ok = (body) => ({ status: 200, body: { success: true, ...body } });
const fail = (status, error) => ({ status, body: { error } });

function nowOf(deps) {
    return deps.now instanceof Date ? deps.now : new Date();
}

/** أول مدخل في x-forwarded-for، أو 'unknown'. */
export function clientIpFromHeader(value) {
    const first = String(value || '').split(',')[0].trim();
    return first || 'unknown';
}

async function issueSession(deps, mailboxId, now) {
    const sessionRaw = deps.crypto.randomToken();
    const sessionHash = await deps.crypto.sha256Hex(sessionRaw);
    const sessionExpires = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    const ipHash = await deps.crypto.sha256Hex(deps.clientIp || 'unknown');
    const { data, error } = await deps.db.rpc('employee_mailbox_issue_session', {
        p_mailbox_id: mailboxId, p_token_hash: sessionHash,
        p_expires_at: sessionExpires, p_ip_hash: ipHash
    });
    if (error || !data) return fail(500, 'login_failed');
    if (!data.ok) return fail(401, 'invalid_credentials');
    return ok({ session_token: sessionRaw, email: data.email,
                display_name: data.display_name ?? null });
}

/**
 * @param {Record<string, any>} payload
 * @param {{ db: any, crypto: { randomToken: () => string, sha256Hex: (s: string) => Promise<string> },
 *           clientIp?: string, now?: Date, log?: Function }} deps
 */
export async function handleMailboxLogin(payload, deps) {
    const now = nowOf(deps);

    // ── الخطوة الثانية من TOTP: تحدٍّ + رمز ─────────────────────────────
    const challengeToken = String(payload?.challenge_token || '').trim();
    const totpCode = String(payload?.totp_code || '').trim();
    if (challengeToken || totpCode) {
        if (!challengeToken || !/^\d{6}$/.test(totpCode)) {
            return fail(401, 'invalid_totp');
        }
        const challengeHash = await deps.crypto.sha256Hex(challengeToken);
        const { data, error } = await deps.db.rpc('employee_mailbox_totp_challenge_verify', {
            p_token_hash: challengeHash
        });
        if (error || !data) {
            (deps.log || (() => {}))({ event: 'mailbox_login_totp_failed' });
            return fail(500, 'login_failed');
        }
        if (!data.ok || !data.secret) return fail(401, 'invalid_totp');
        if (!(await verifyTotp(data.secret, totpCode))) return fail(401, 'invalid_totp');
        return issueSession(deps, data.mailbox_id, now);
    }

    // ── الخطوة الأولى: البريد + كلمة المرور ─────────────────────────────
    const email = String(payload?.email || '').trim().toLowerCase();
    const password = payload?.password;
    if (!email || typeof password !== 'string' || !password) {
        return fail(401, 'invalid_credentials');
    }
    const ipHash = await deps.crypto.sha256Hex(deps.clientIp || 'unknown');
    const { data, error } = await deps.db.rpc('employee_mailbox_verify_password', {
        p_email: email, p_password: password, p_ip_hash: ipHash
    });
    if (error || !data) {
        (deps.log || (() => {}))({ event: 'mailbox_login_failed' });
        return fail(500, 'login_failed');
    }
    if (data.locked) return fail(429, 'too_many_attempts');
    if (!data.ok) return fail(401, 'invalid_credentials');
    if (data.totp_enabled) {
        const rawChallenge = deps.crypto.randomToken();
        const challengeHash = await deps.crypto.sha256Hex(rawChallenge);
        const created = await deps.db.rpc('employee_mailbox_totp_challenge_create', {
            p_mailbox_id: data.mailbox_id, p_token_hash: challengeHash
        });
        if (created.error || !created.data?.ok) {
            (deps.log || (() => {}))({ event: 'mailbox_login_challenge_failed' });
            return fail(500, 'login_failed');
        }
        return ok({ totp_required: true, challenge_token: rawChallenge });
    }
    return issueSession(deps, data.mailbox_id, now);
}
