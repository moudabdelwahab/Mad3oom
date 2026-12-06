/**
 * handler.js — منطق mailbox-login بلا Deno (التبعيات تُحقن؛ مُختبَر في
 * tests/employee-mailbox.test.mjs).
 *
 * دالة عامة: البريد المجهول وكلمة المرور الخاطئة لهما الرد نفسه
 * (401 invalid_credentials)؛ القفل يرد 429 too_many_attempts. عنوان IP
 * لا يُخزَّن ولا يُسجَّل خامًا أبدًا — يُهشّ SHA-256 (أو كلمة 'unknown')
 * قبل تمريره إلى employee_mailbox_login.
 */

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

/**
 * @param {Record<string, any>} payload
 * @param {{ db: any, crypto: { randomToken: () => string, sha256Hex: (s: string) => Promise<string> },
 *           clientIp?: string, now?: Date, log?: Function }} deps
 */
export async function handleMailboxLogin(payload, deps) {
    const email = String(payload?.email || '').trim().toLowerCase();
    const password = payload?.password;
    const now = nowOf(deps);
    if (!email || typeof password !== 'string' || !password) {
        return fail(401, 'invalid_credentials');
    }
    const sessionRaw = deps.crypto.randomToken();
    const sessionHash = await deps.crypto.sha256Hex(sessionRaw);
    const sessionExpires = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    const ipHash = await deps.crypto.sha256Hex(deps.clientIp || 'unknown');
    const { data, error } = await deps.db.rpc('employee_mailbox_login', {
        p_email: email, p_password: password,
        p_token_hash: sessionHash, p_expires_at: sessionExpires, p_ip_hash: ipHash
    });
    if (error || !data) {
        (deps.log || (() => {}))({ event: 'mailbox_login_failed' });
        return fail(500, 'login_failed');
    }
    if (data.locked) return fail(429, 'too_many_attempts');
    if (!data.ok) return fail(401, 'invalid_credentials');
    return ok({ session_token: sessionRaw, email: data.email,
                display_name: data.display_name ?? null });
}
