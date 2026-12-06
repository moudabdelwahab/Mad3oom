/**
 * handler.js — منطق mailbox-admin بلا Deno (التبعيات تُحقن؛ مُختبَر في
 * tests/employee-mailbox.test.mjs).
 *
 * كل إجراء يتطلب JWT موظف منصة (is_platform_staff عبر callerHas — انظر
 * authorizeMailboxAdmin)؛ الدالة نفسها لا تتحقق من JWT، بل index.ts
 * يستدعي authorizeMailboxAdmin أولًا. قاعدة الخدمة (service_role) هي
 * التي تقرأ وتكتب: جداول employee_mailbox_* بلا سياسات RLS.
 *
 * إنشاء صندوق: بريد mad3oom.com فقط، ومحليّ [a-z0-9._-]، ودعوة أولية
 * 48 ساعة برابط ${siteOrigin}/employee-mailbox-invite.html?token=<خام>.
 * الرمز الخام لا يُخزَّن ولا يُسجَّل — المخزَّن SHA-256 hex وحده.
 */
import { parseAddress } from '../_shared/email.js';
export const MAILBOX_DOMAIN = 'mad3oom.com';
export const EMPLOYEE_LOCAL_RE = /^[a-z0-9._-]+$/;
const INVITE_TTL_MS = 48 * 3600 * 1000;

const ok = (body) => ({ status: 200, body: { success: true, ...body } });
const fail = (status, error) => ({ status, body: { error } });

function nowOf(deps) {
    return deps.now instanceof Date ? deps.now : new Date();
}

/**
 * تحقق JWT الأدمن. يُستدعى من index.ts قبل المعالج.
 * @returns {Promise<{ok:true, adminId:string|null}|{ok:false, status:number, error:string}>}
 */
export async function authorizeMailboxAdmin(authHeader, deps) {
    if (!authHeader) return { ok: false, status: 401, error: 'unauthorized' };
    const staff = await deps.callerHas('is_platform_staff', authHeader, deps.callerHasOptions || {});
    if (!staff) return { ok: false, status: 403, error: 'forbidden' };
    let adminId = null;
    try {
        if (typeof deps.getAdminId === 'function') adminId = await deps.getAdminId();
    } catch { adminId = null; }
    return { ok: true, adminId: typeof adminId === 'string' && adminId ? adminId : null };
}

/** بريد موظف صالح على mad3oom.com، أو null. */
export function normalizeEmployeeEmail(value) {
    const parsed = parseAddress(value);
    if (!parsed) return null;
    const [local, domain] = parsed.address.split('@');
    if (domain !== MAILBOX_DOMAIN || !EMPLOYEE_LOCAL_RE.test(local)) return null;
    return parsed.address;
}

function publicMailbox(row) {
    return { id: row.id, email: row.email, display_name: row.display_name ?? null,
             status: row.status, created_at: row.created_at, last_login_at: row.last_login_at ?? null };
}

/**
 * @param {Record<string, any>} payload
 * @param {{ db: any, crypto: { randomToken: () => string, sha256Hex: (s: string) => Promise<string> },
 *           siteOrigin?: string, now?: Date, log?: Function }} deps
 */
export async function handleMailboxAdmin(payload, deps) {
    const action = String(payload?.action || '');
    const db = deps.db;
    const log = deps.log || (() => {});
    const now = nowOf(deps);
    const siteOrigin = String(deps.siteOrigin || 'https://mad3oom.com').replace(/\/+$/, '');

    async function newInvite(mailboxId, kind, createdBy) {
        const raw = deps.crypto.randomToken();
        const tokenHash = await deps.crypto.sha256Hex(raw);
        const expiresAt = new Date(now.getTime() + INVITE_TTL_MS).toISOString();
        const { data, error } = await db.from('employee_mailbox_invites')
            .insert({ mailbox_id: mailboxId, token_hash: tokenHash, kind,
                      expires_at: expiresAt, created_by: createdBy || null })
            .select().single();
        if (error || !data) {
            log({ event: 'mailbox_admin_invite_failed', mailbox_id: mailboxId, kind });
            return null;
        }
        return { raw, row: data, expiresAt };
    }

    if (action === 'create') {
        const email = normalizeEmployeeEmail(payload?.email);
        if (!email) return fail(400, 'invalid_email');
        const displayName = typeof payload?.display_name === 'string'
            ? payload.display_name.trim().slice(0, 200) || null : null;
        const { data: existing } = await db.from('employee_mailboxes')
            .select('id').eq('email', email).maybeSingle();
        if (existing) return fail(409, 'already_exists');
        const { data: mailbox, error } = await db.from('employee_mailboxes')
            .insert({ email, display_name: displayName, status: 'invited',
                      created_by: deps.adminId || null })
            .select().single();
        if (error || !mailbox) {
            // سباق إنشاء مزدوج: قيد UNIQUE — نفس رد التكرار.
            if (String(error?.code) === '23505') return fail(409, 'already_exists');
            log({ event: 'mailbox_admin_create_failed', email });
            return fail(500, 'create_failed');
        }
        const invite = await newInvite(mailbox.id, 'initial', deps.adminId || null);
        if (!invite) return fail(500, 'invite_failed');
        return ok({ mailbox: publicMailbox(mailbox),
                    invite_url: `${siteOrigin}/employee-mailbox-invite.html?token=${invite.raw}`,
                    invite_expires_at: invite.expiresAt });
    }

    if (action === 'list') {
        const { data: boxes, error } = await db.from('employee_mailboxes')
            .select('id,email,display_name,status,created_at,last_login_at')
            .order('created_at', { ascending: false });
        if (error) return fail(500, 'list_failed');
        const { data: invites } = await db.from('employee_mailbox_invites')
            .select('id,mailbox_id,expires_at')
            .is('used_at', null).is('revoked_at', null).gt('expires_at', now.toISOString());
        const validByMailbox = new Map();
        for (const inv of invites || []) {
            if (!validByMailbox.has(inv.mailbox_id)) validByMailbox.set(inv.mailbox_id, inv);
        }
        return ok({ mailboxes: (boxes || []).map((row) => {
            const inv = validByMailbox.get(row.id);
            return { ...publicMailbox(row),
                     has_valid_invite: Boolean(inv),
                     invite_expires_at: inv?.expires_at ?? null,
                     invite_id: inv?.id ?? null };
        }) });
    }

    if (action === 'invite_regenerate') {
        const mailboxId = String(payload?.mailbox_id || '');
        if (!mailboxId) return fail(400, 'mailbox_id_required');
        const { data: mailbox } = await db.from('employee_mailboxes')
            .select('id,status').eq('id', mailboxId).maybeSingle();
        if (!mailbox) return fail(404, 'not_found');
        await db.from('employee_mailbox_invites')
            .update({ revoked_at: now.toISOString() })
            .eq('mailbox_id', mailboxId).is('used_at', null).is('revoked_at', null);
        const kind = mailbox.status === 'invited' ? 'initial' : 'reset';
        const invite = await newInvite(mailboxId, kind, deps.adminId || null);
        if (!invite) return fail(500, 'invite_failed');
        return ok({ invite_url: `${siteOrigin}/employee-mailbox-invite.html?token=${invite.raw}`,
                    invite_expires_at: invite.expiresAt, kind });
    }

    if (action === 'invite_revoke') {
        const inviteId = String(payload?.invite_id || '');
        if (!inviteId) return fail(400, 'invite_id_required');
        await db.from('employee_mailbox_invites')
            .update({ revoked_at: now.toISOString() })
            .eq('id', inviteId).is('used_at', null);
        return ok({});
    }

    if (action === 'disable') {
        const mailboxId = String(payload?.mailbox_id || '');
        if (!mailboxId) return fail(400, 'mailbox_id_required');
        const { data: updated } = await db.from('employee_mailboxes')
            .update({ status: 'disabled' }).eq('id', mailboxId).select().single();
        if (!updated) return fail(404, 'not_found');
        await db.from('employee_mailbox_sessions').delete().eq('mailbox_id', mailboxId);
        return ok({ status: 'disabled' });
    }

    if (action === 'enable') {
        const mailboxId = String(payload?.mailbox_id || '');
        if (!mailboxId) return fail(400, 'mailbox_id_required');
        const { data: mailbox } = await db.from('employee_mailboxes')
            .select('id,status').eq('id', mailboxId).maybeSingle();
        if (!mailbox) return fail(404, 'not_found');
        const { data: creds } = await db.from('employee_mailbox_credentials')
            .select('mailbox_id').eq('mailbox_id', mailboxId).maybeSingle();
        const status = creds ? 'active' : 'invited';
        await db.from('employee_mailboxes').update({ status }).eq('id', mailboxId);
        return ok({ status });
    }

    return fail(400, 'unknown_action');
}
