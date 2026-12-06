/**
 * handler.js — منطق mailbox-api بلا Deno (التبعيات تُحقن؛ مُختبَر في
 * tests/employee-mailbox.test.mjs).
 *
 * التفويض بجلسة موظف (رمز Bearer خام يُهشّ SHA-256 ثم
 * employee_mailbox_validate_session — انظر authenticateMailboxSession)،
 * وكل إجراء بعدها مقيَّد بخادم الطرف ببريد الجلسة وحده: لا بريد يؤخذ من
 * جسم العميل أبدًا، لا في القراءة ولا في الإرسال (from = بريد الجلسة).
 *
 * المرفقات: صف mailbox_emails يحمل ميتاداتا Resend ({id, filename, ...})
 * وprovider_message_id هو معرّف رسالة Resend المستلَمة؛ رابط التنزيل من
 * GET /emails/receiving/{id}/attachments/{attachment_id} — نفس نقطة
 * نهاية supabase/functions/get-attachment-url/index.ts.
 */
import { parseAddress } from '../_shared/email.js';
import { isValidPassword } from '../_shared/mailbox-crypto.js';

export const RESEND_RECEIVING_ATTACHMENT_URL =
    'https://api.resend.com/emails/receiving';
const MAX_TEXT_CHARS = 100000;
const MAX_SUBJECT_CHARS = 998;

const ok = (body) => ({ status: 200, body: { success: true, ...body } });
const fail = (status, error) => ({ status, body: { error } });

/**
 * تحقق رمز الجلسة Bearer. يُستدعى من index.ts قبل المعالج.
 * @returns {Promise<{ok:true, session:{mailbox_id:string,email:string,display_name:string|null,tokenHash:string}}|{ok:false,status:number,error:string}>}
 */
export async function authenticateMailboxSession(authHeader, deps) {
    const token = String(authHeader || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return { ok: false, status: 401, error: 'invalid_session' };
    const tokenHash = await deps.crypto.sha256Hex(token);
    const { data, error } = await deps.db.rpc('employee_mailbox_validate_session', { p_token_hash: tokenHash });
    if (error || !data?.valid) return { ok: false, status: 401, error: 'invalid_session' };
    return { ok: true,
             session: { mailbox_id: data.mailbox_id, email: data.email,
                        display_name: data.display_name ?? null, tokenHash } };
}

function senderHeader(session) {
    const name = String(session.display_name || '').replace(/[<>"\r\n]/g, '').trim();
    return name ? `${name} <${session.email}>` : session.email;
}

function summaryRow(row) {
    return { id: row.id, direction: row.direction, from_email: row.from_email,
             to_email: row.to_email, subject: row.subject ?? null, status: row.status,
             is_read: row.is_read, created_at: row.created_at,
             has_attachments: Array.isArray(row.attachments) && row.attachments.length > 0 };
}

function ownsRow(row, email) {
    return (row.direction === 'inbound' && row.to_email === email) ||
           (row.direction === 'outbound' && row.from_email === email);
}

/**
 * @param {Record<string, any>} payload
 * @param {{ mailbox_id: string, email: string, display_name: string|null, tokenHash: string }} session
 * @param {{ db: any, crypto: { randomToken: () => string, randomUuid: () => string, sha256Hex: (s: string) => Promise<string> },
 *           send: Function, resendApiKey?: string, fetchImpl?: typeof fetch, log?: Function }} deps
 */
export async function handleMailboxApi(payload, session, deps) {
    const action = String(payload?.action || '');
    const db = deps.db;
    const log = deps.log || (() => {});
    const mine = session.email;

    if (action === 'dashboard') {
        const unreadQ = await db.from('mailbox_emails')
            .select('id', { count: 'exact', head: true })
            .eq('direction', 'inbound').eq('to_email', mine).eq('is_read', false);
        const inboxQ = await db.from('mailbox_emails')
            .select('id', { count: 'exact', head: true })
            .eq('direction', 'inbound').eq('to_email', mine);
        const sentQ = await db.from('mailbox_emails')
            .select('id', { count: 'exact', head: true })
            .eq('direction', 'outbound').eq('from_email', mine);
        const inRecent = await db.from('mailbox_emails')
            .select('id,direction,from_email,to_email,subject,is_read,created_at')
            .eq('direction', 'inbound').eq('to_email', mine)
            .order('created_at', { ascending: false }).limit(5);
        const outRecent = await db.from('mailbox_emails')
            .select('id,direction,from_email,to_email,subject,is_read,created_at')
            .eq('direction', 'outbound').eq('from_email', mine)
            .order('created_at', { ascending: false }).limit(5);
        if (unreadQ.error || inboxQ.error || sentQ.error || inRecent.error || outRecent.error) {
            return fail(500, 'dashboard_failed');
        }
        const recent = [...(inRecent.data || []), ...(outRecent.data || [])]
            .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
            .slice(0, 5)
            .map((r) => ({ id: r.id, direction: r.direction, from_email: r.from_email,
                           to_email: r.to_email, subject: r.subject ?? null,
                           created_at: r.created_at, is_read: r.is_read }));
        return ok({ unread: unreadQ.count ?? 0, inbox_total: inboxQ.count ?? 0,
                    sent_total: sentQ.count ?? 0, recent });
    }

    if (action === 'list') {
        const direction = String(payload?.direction || '');
        if (direction !== 'inbound' && direction !== 'outbound') return fail(400, 'invalid_direction');
        const q = db.from('mailbox_emails')
            .select('id,direction,from_email,to_email,subject,status,is_read,created_at,attachments')
            .eq('direction', direction);
        if (direction === 'inbound') q.eq('to_email', mine);
        else q.eq('from_email', mine);
        const { data, error } = await q.order('created_at', { ascending: false }).limit(30);
        if (error) return fail(500, 'list_failed');
        return ok({ emails: (data || []).map(summaryRow) });
    }

    if (action === 'read') {
        const id = String(payload?.id || '');
        if (!id) return fail(400, 'id_required');
        const { data: row, error } = await db.from('mailbox_emails')
            .select('*').eq('id', id).maybeSingle();
        if (error) return fail(500, 'read_failed');
        if (!row || !ownsRow(row, mine)) return fail(404, 'not_found');
        if (row.direction === 'inbound' && row.is_read === false) {
            const { error: markError } = await db.from('mailbox_emails').update({ is_read: true })
                .eq('id', id).eq('direction', 'inbound').eq('to_email', mine);
            if (!markError) row.is_read = true;
            else log({ event: 'mailbox_api_mark_read_failed', id });
        }
        return ok({ email: row });
    }

    if (action === 'send') {
        const parsed = parseAddress(payload?.to);
        if (!parsed) return fail(400, 'invalid_recipient');
        const subject = typeof payload?.subject === 'string' ? payload.subject.trim() : '';
        if (!subject || subject.length > MAX_SUBJECT_CHARS) return fail(400, 'invalid_subject');
        const text = typeof payload?.text === 'string' ? payload.text.slice(0, MAX_TEXT_CHARS) : '';
        const html = typeof payload?.html === 'string' ? payload.html : '';
        if (!text && !html) return fail(400, 'missing_body');
        const from = senderHeader(session);
        let sent;
        try {
            sent = await deps.send({ from, to: parsed.address, subject,
                                     ...(html ? { html } : {}), ...(text ? { text } : {}),
                                     idempotencyKey: deps.crypto.randomUuid() });
        } catch {
            sent = { ok: false, code: 'network', status: 0, detail: 'send threw' };
        }
        const { data: logged, error: logError } = await db.from('mailbox_emails')
            .insert({ direction: 'outbound', from_email: mine, to_email: parsed.address,
                      subject, html_body: html || null, text_body: text || null,
                      status: sent.ok ? 'sent' : 'failed',
                      provider_message_id: sent.ok ? sent.id : null,
                      attachments: [], related_user_id: null, is_read: true,
                      ...(sent.ok ? {} : { error_message: String(sent.code || 'send_failed').slice(0, 300) }) })
            .select().single();
        if (logError || !logged) {
            log({ event: 'mailbox_api_send_log_failed', to: parsed.address });
            return fail(500, 'log_failed');
        }
        if (!sent.ok) {
            log({ event: 'mailbox_api_send_failed', code: sent.code, status: sent.status });
            return fail(400, 'send_failed');
        }
        return ok({ id: sent.id, mailbox_id: logged.id });
    }

    if (action === 'change_password') {
        if (!isValidPassword(payload?.new_password)) return fail(400, 'weak_password');
        const { data, error } = await db.rpc('employee_mailbox_change_password', {
            p_token_hash: session.tokenHash,
            p_current_password: payload?.current_password,
            p_new_password: payload?.new_password
        });
        if (error || !data) return fail(500, 'change_password_failed');
        if (!data.ok) {
            if (data.error === 'wrong_current_password') return fail(401, 'wrong_current_password');
            if (data.error === 'same_password') return fail(400, 'same_password');
            if (data.error === 'weak_password') return fail(400, 'weak_password');
            return fail(401, 'invalid_session');
        }
        return ok({});
    }

    if (action === 'logout') {
        const { error } = await db.rpc('employee_mailbox_revoke_session', { p_token_hash: session.tokenHash });
        if (error) return fail(500, 'logout_failed');
        return ok({});
    }

    if (action === 'download_attachment') {
        const providerMessageId = String(payload?.provider_message_id || '');
        const attachmentId = String(payload?.attachment_id || '');
        if (!providerMessageId || !attachmentId) return fail(400, 'attachment_required');
        const { data: row, error } = await db.from('mailbox_emails')
            .select('*').eq('provider_message_id', providerMessageId).maybeSingle();
        if (error) return fail(500, 'attachment_failed');
        const hasIt = row && ownsRow(row, mine) &&
            Array.isArray(row.attachments) &&
            row.attachments.some((a) => a && a.id === attachmentId);
        if (!hasIt) return fail(404, 'not_found');
        const apiKey = deps.resendApiKey || '';
        if (!apiKey) return fail(500, 'attachment_failed');
        const fetchImpl = deps.fetchImpl || globalThis.fetch;
        let res;
        try {
            res = await fetchImpl(
                `${RESEND_RECEIVING_ATTACHMENT_URL}/${encodeURIComponent(providerMessageId)}/attachments/${encodeURIComponent(attachmentId)}`,
                { headers: { Authorization: `Bearer ${apiKey}` } });
        } catch {
            return fail(400, 'attachment_fetch_failed');
        }
        if (!res.ok) return fail(400, 'attachment_fetch_failed');
        let body = null;
        try { body = await res.json(); } catch { /* بلا JSON */ }
        if (!body?.download_url) return fail(400, 'attachment_fetch_failed');
        return ok({ download_url: body.download_url, filename: body.filename ?? null,
                    expires_at: body.expires_at ?? null });
    }

    return fail(400, 'unknown_action');
}
