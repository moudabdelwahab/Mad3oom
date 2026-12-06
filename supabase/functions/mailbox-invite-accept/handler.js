/**
 * handler.js — منطق mailbox-invite-accept بلا Deno (التبعيات تُحقن؛ مُختبَر
 * في tests/employee-mailbox.test.mjs).
 *
 * دالة عامة (بلا رأس تفويض): الدعوة نفسها هي الاعتماد. الرمز الخام يُهشّ
 * SHA-256 قبل أي نداء قاعدة، ولا يُسجَّل أبدًا؛ القاعدة وحدها تقرر الصلاحية
 * (employee_mailbox_invite_info / employee_mailbox_accept_invite).
 */
import { isValidPassword } from '../_shared/mailbox-crypto.js';

const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

const ok = (body) => ({ status: 200, body: { success: true, ...body } });
const fail = (status, error) => ({ status, body: { error } });

function nowOf(deps) {
    return deps.now instanceof Date ? deps.now : new Date();
}

/**
 * @param {Record<string, any>} payload
 * @param {{ db: any, crypto: { randomToken: () => string, sha256Hex: (s: string) => Promise<string> },
 *           now?: Date, log?: Function }} deps
 */
export async function handleMailboxInviteAccept(payload, deps) {
    const action = String(payload?.action || '');
    const db = deps.db;
    const log = deps.log || (() => {});
    const now = nowOf(deps);

    if (action === 'info') {
        const token = typeof payload?.token === 'string' ? payload.token.trim() : '';
        if (!token) return ok({ valid: false });
        const tokenHash = await deps.crypto.sha256Hex(token);
        const { data, error } = await db.rpc('employee_mailbox_invite_info', { p_token_hash: tokenHash });
        if (error || !data) {
            log({ event: 'mailbox_invite_info_failed' });
            return fail(500, 'invite_info_failed');
        }
        if (!data.valid) return ok({ valid: false });
        return ok({ valid: true, email: data.email, display_name: data.display_name ?? null,
                    kind: data.kind, expires_at: data.expires_at });
    }

    if (action === 'accept') {
        const token = typeof payload?.token === 'string' ? payload.token.trim() : '';
        const password = payload?.password;
        if (!token) return fail(400, 'invalid_or_expired');
        if (!isValidPassword(password)) return fail(400, 'weak_password');
        const tokenHash = await deps.crypto.sha256Hex(token);
        const sessionRaw = deps.crypto.randomToken();
        const sessionHash = await deps.crypto.sha256Hex(sessionRaw);
        const sessionExpires = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
        const { data, error } = await db.rpc('employee_mailbox_accept_invite', {
            p_token_hash: tokenHash, p_password: password,
            p_session_token_hash: sessionHash, p_session_expires_at: sessionExpires
        });
        if (error || !data) {
            log({ event: 'mailbox_invite_accept_failed' });
            return fail(500, 'accept_failed');
        }
        if (!data.ok) {
            if (data.error === 'disabled') return fail(400, 'disabled');
            if (data.error === 'weak_password') return fail(400, 'weak_password');
            if (data.error === 'not_active') return fail(400, 'not_active');
            return fail(400, 'invalid_or_expired');
        }
        return ok({ session_token: sessionRaw, email: data.email,
                    display_name: data.display_name ?? null });
    }

    return fail(400, 'unknown_action');
}
