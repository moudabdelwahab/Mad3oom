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
import { generateBase32Secret, otpauthUrl, verifyTotp } from '../_shared/mailbox-totp.js';

export const RESEND_RECEIVING_ATTACHMENT_URL =
    'https://api.resend.com/emails/receiving';
const MAX_TEXT_CHARS = 100000;
const MAX_SUBJECT_CHARS = 998;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // حد المشرف نفسه (5MB لكل ملف)
const ADMIN_ADDRESS = 'support@mad3oom.com';

/** هروب نص عادي داخل HTML (التوقيع والاقتباس). */
function escapeHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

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

function ownsRow(row, email) {
    return (row.direction === 'inbound' && row.to_email === email) ||
           (row.direction === 'outbound' && row.from_email === email);
}

/** ترجمة خطأ RPC إلى حالة HTTP (نمط change_password أدناه). */
function rpcErrorStatus(error) {
    if (error === 'invalid_session') return 401;
    if (error === 'not_found') return 404;
    if (error === 'already_exists') return 409;
    return 400;
}

/**
 * نداء RPC من ترحيل الترقية (20261207030000): يعيد {ok, ...} أو
 * {ok:false, error}؛ والخطأ التقني (بلا data) ← 500 باسم الدالة.
 * النجاح يعيد {success:true, ...} بلا حقل ok المكرر.
 */
async function callUpgradeRpc(db, name, args) {
    const { data, error } = await db.rpc(name, args);
    if (error || !data) return { status: 500, body: { error: `${name}_failed` } };
    if (!data.ok) return { status: rpcErrorStatus(data.error), body: { error: data.error } };
    const { ok: _ok, ...rest } = data;
    return { status: 200, body: { success: true, ...rest } };
}

const boolOrNull = (v) => (v === true ? true : v === false ? false : null);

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

    /**
     * إرسال واحد + تسجيل الصادر (يستعملها send وforward): from يُفرَض
     * من الجلسة، والمرفقات تُسجَّل ميتاداتا فقط ({filename, size}).
     */
    async function sendAndLog({ to, cc = [], bcc = [], subject, html, text, attachments = [] }) {
        const from = senderHeader(session);
        let sent;
        try {
            sent = await deps.send({ from, to, ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}),
                                     subject, ...(html ? { html } : {}), ...(text ? { text } : {}),
                                     ...(attachments.length ? { attachments } : {}),
                                     idempotencyKey: deps.crypto.randomUuid() });
        } catch {
            sent = { ok: false, code: 'network', status: 0, detail: 'send threw' };
        }
        const meta = attachments.map((a) => ({ filename: a.filename, size: a.size ?? null }));
        const { data: logged, error: logError } = await db.from('mailbox_emails')
            .insert({ direction: 'outbound', from_email: mine, to_email: to,
                      subject, html_body: html || null, text_body: text || null,
                      status: sent.ok ? 'sent' : 'failed',
                      provider_message_id: sent.ok ? sent.id : null,
                      attachments: meta, related_user_id: null, is_read: true,
                      ...(sent.ok ? {} : { error_message: String(sent.code || 'send_failed').slice(0, 300) }) })
            .select().single();
        if (logError || !logged) {
            log({ event: 'mailbox_api_send_log_failed', to });
            return fail(500, 'log_failed');
        }
        if (!sent.ok) {
            log({ event: 'mailbox_api_send_failed', code: sent.code, status: sent.status });
            return fail(400, 'send_failed');
        }
        return ok({ id: sent.id, mailbox_id: logged.id });
    }

    /** توقيع الموظف (أفضل جهد: فشل قراءة الإعدادات = إرسال بلا توقيع). */
    async function loadSignature() {
        const s = await callUpgradeRpc(db, 'employee_mailbox_get_settings', { p_token_hash: session.tokenHash });
        const sig = s.status === 200 ? String(s.body.settings?.signature || '') : '';
        return sig;
    }

    /** قائمة عناوين مفصولة بفواصل أو مصفوفة ⇒ مصفوفة عناوين صالحة أو null. */
    function parseAddressList(value) {
        const raw = Array.isArray(value) ? value : String(value || '').split(',');
        const out = [];
        for (const v of raw) {
            const p = parseAddress(v);
            if (!p) return null;
            out.push(p.address);
        }
        return out;
    }

    if (action === 'dashboard') {
        // العدّادات (لكل مجلد وتصنيف، والسبام مستثنًى من الوارد) من RPC
        // الترقية؛ والأحدث الخمس من استعلامات PostgREST كما قبل.
        const counts = await callUpgradeRpc(db, 'employee_mailbox_counts', { p_token_hash: session.tokenHash });
        if (counts.status !== 200) {
            if (counts.body.error === 'invalid_session') return fail(401, 'invalid_session');
            return fail(500, 'dashboard_failed');
        }
        const inRecent = await db.from('mailbox_emails')
            .select('id,direction,from_email,to_email,subject,is_read,created_at')
            .eq('direction', 'inbound').eq('to_email', mine)
            .order('created_at', { ascending: false }).limit(5);
        const outRecent = await db.from('mailbox_emails')
            .select('id,direction,from_email,to_email,subject,is_read,created_at')
            .eq('direction', 'outbound').eq('from_email', mine)
            .order('created_at', { ascending: false }).limit(5);
        if (inRecent.error || outRecent.error) {
            return fail(500, 'dashboard_failed');
        }
        const recent = [...(inRecent.data || []), ...(outRecent.data || [])]
            .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
            .slice(0, 5)
            .map((r) => ({ id: r.id, direction: r.direction, from_email: r.from_email,
                           to_email: r.to_email, subject: r.subject ?? null,
                           created_at: r.created_at, is_read: r.is_read }));
        // المتابعة محسوبة في الصفحة (بلا مهمة دفع): فشلها لا يكسر اللوحة.
        let followUps = [];
        const fu = await callUpgradeRpc(db, 'employee_mailbox_get_follow_ups', { p_token_hash: session.tokenHash });
        if (fu.status === 200) followUps = fu.body.follow_ups || [];
        return ok({ unread: counts.body.unread ?? 0, inbox_total: counts.body.inbox_total ?? 0,
                    sent_total: counts.body.sent_total ?? 0,
                    spam_total: counts.body.spam_total ?? 0, spam_unread: counts.body.spam_unread ?? 0,
                    starred_total: counts.body.starred_total ?? 0, starred_unread: counts.body.starred_unread ?? 0,
                    low_priority_total: counts.body.low_priority_total ?? 0,
                    low_priority_unread: counts.body.low_priority_unread ?? 0,
                    archive_total: counts.body.archive_total ?? 0,
                    archive_unread: counts.body.archive_unread ?? 0,
                    snoozed_total: counts.body.snoozed_total ?? 0,
                    snoozed_unread: counts.body.snoozed_unread ?? 0,
                    trash_total: counts.body.trash_total ?? 0,
                    trash_unread: counts.body.trash_unread ?? 0,
                    needs_reply_total: counts.body.needs_reply_total ?? 0,
                    needs_reply_unread: counts.body.needs_reply_unread ?? 0,
                    received_today: counts.body.received_today ?? 0,
                    replied_today: counts.body.replied_today ?? 0,
                    avg_reply_minutes: counts.body.avg_reply_minutes ?? null,
                    follow_ups: followUps,
                    categories: counts.body.categories || [], recent });
    }

    if (action === 'list') {
        // محادثات (صف لكل thread) + بحث + فلاتر + ترتيب + ترقيم — كلها في
        // RPC الترقية (بحث خادم الطرف في الموضوع والمرسل والمستلم
        // وtext_body؛ html_body لا يُبحَث). direction القديم يُترجَم
        // لمجلد للتوافق.
        let folder = String(payload?.folder || '');
        if (!folder) {
            const direction = String(payload?.direction || '');
            folder = direction === 'outbound' ? 'sent' : direction === 'inbound' ? 'inbox' : '';
        }
        if (!folder) return fail(400, 'invalid_folder');
        const listed = await callUpgradeRpc(db, 'employee_mailbox_list_emails', {
            p_token_hash: session.tokenHash,
            p_folder: folder,
            p_category_id: typeof payload?.category_id === 'string' ? payload.category_id : null,
            p_query: typeof payload?.query === 'string' ? payload.query : null,
            p_unread_only: payload?.unread_only === true,
            p_starred_only: payload?.starred_only === true,
            p_has_attachment: payload?.has_attachment === true,
            p_sender: typeof payload?.sender === 'string' ? payload.sender : null,
            p_date_from: typeof payload?.date_from === 'string' ? payload.date_from : null,
            p_date_to: typeof payload?.date_to === 'string' ? payload.date_to : null,
            p_sort: payload?.sort === 'oldest' ? 'oldest' : 'newest',
            p_limit: Number.isFinite(Number(payload?.limit)) ? Math.trunc(Number(payload.limit)) : 30,
            p_offset: Number.isFinite(Number(payload?.offset)) ? Math.trunc(Number(payload.offset)) : 0,
            p_new_replies_only: payload?.new_replies_only === true,
            p_needs_reply_only: payload?.needs_reply_only === true,
        });
        if (listed.status !== 200) return listed;
        return ok({ threads: listed.body.threads || [], total: listed.body.total ?? 0,
                    limit: listed.body.limit ?? 30, offset: listed.body.offset ?? 0 });
    }

    if (action === 'thread') {
        const id = String(payload?.message_id || payload?.id || '');
        if (!id) return fail(400, 'id_required');
        const thread = await callUpgradeRpc(db, 'employee_mailbox_get_thread', {
            p_token_hash: session.tokenHash, p_message_id: id,
        });
        if (thread.status !== 200) return thread;
        return ok({ thread_key: thread.body.thread_key, subject: thread.body.subject,
                    other_party: thread.body.other_party, messages: thread.body.messages || [] });
    }

    if (action === 'list_drafts') {
        return callUpgradeRpc(db, 'employee_mailbox_list_drafts', { p_token_hash: session.tokenHash });
    }

    if (action === 'save_draft') {
        const draftKey = String(payload?.draft_key || '');
        if (!draftKey) return fail(400, 'draft_key_required');
        if (draftKey !== 'new' && !draftKey.startsWith('reply:')) return fail(400, 'invalid_draft_key');
        const toEmail = typeof payload?.to_email === 'string' ? payload.to_email.trim() : '';
        if (toEmail && !parseAddress(toEmail)) return fail(400, 'invalid_to_email');
        return callUpgradeRpc(db, 'employee_mailbox_save_draft', {
            p_token_hash: session.tokenHash,
            p_draft_key: draftKey,
            p_to_email: typeof payload?.to_email === 'string' ? payload.to_email : null,
            p_subject: typeof payload?.subject === 'string' ? payload.subject : null,
            p_body: typeof payload?.body === 'string' ? payload.body : null,
        });
    }

    if (action === 'get_draft') {
        const draftKey = String(payload?.draft_key || '');
        if (!draftKey) return fail(400, 'draft_key_required');
        return callUpgradeRpc(db, 'employee_mailbox_get_draft', {
            p_token_hash: session.tokenHash, p_draft_key: draftKey,
        });
    }

    if (action === 'delete_draft') {
        const draftKey = String(payload?.draft_key || '');
        if (!draftKey) return fail(400, 'draft_key_required');
        return callUpgradeRpc(db, 'employee_mailbox_delete_draft', {
            p_token_hash: session.tokenHash, p_draft_key: draftKey,
        });
    }

    if (action === 'list_categories') {
        return callUpgradeRpc(db, 'employee_mailbox_list_categories', { p_token_hash: session.tokenHash });
    }

    if (action === 'create_category') {
        const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
        if (!name) return fail(400, 'invalid_name');
        return callUpgradeRpc(db, 'employee_mailbox_create_category', {
            p_token_hash: session.tokenHash,
            p_name: name,
            p_color: typeof payload?.color === 'string' ? payload.color : '#3b82f6',
        });
    }

    if (action === 'rename_category') {
        const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
        if (!name) return fail(400, 'invalid_name');
        return callUpgradeRpc(db, 'employee_mailbox_rename_category', {
            p_token_hash: session.tokenHash,
            p_category_id: typeof payload?.category_id === 'string' ? payload.category_id : null,
            p_name: name,
        });
    }

    if (action === 'delete_category') {
        return callUpgradeRpc(db, 'employee_mailbox_delete_category', {
            p_token_hash: session.tokenHash,
            p_category_id: typeof payload?.category_id === 'string' ? payload.category_id : null,
        });
    }

    if (action === 'list_rules') {
        return callUpgradeRpc(db, 'employee_mailbox_list_rules', { p_token_hash: session.tokenHash });
    }

    if (action === 'create_rule') {
        // وضع متقدم: شروط وأفعال JSON (التحقق العميق في RPC)؛ وإلا بسيط.
        if (Array.isArray(payload?.conditions)) {
            if (!payload.conditions.length || typeof payload?.actions !== 'object' || !payload.actions) {
                return fail(400, 'invalid_rule');
            }
            return callUpgradeRpc(db, 'employee_mailbox_create_rule', {
                p_token_hash: session.tokenHash,
                p_match_type: null,
                p_match_value: null,
                p_category_id: null,
                p_conditions: payload.conditions,
                p_actions: payload.actions,
            });
        }
        const matchType = String(payload?.match_type || '');
        if (matchType !== 'sender' && matchType !== 'domain') return fail(400, 'invalid_match_type');
        const matchValue = typeof payload?.match_value === 'string' ? payload.match_value.trim() : '';
        const domainRe = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
        if (matchType === 'sender' ? !parseAddress(matchValue) : !domainRe.test(matchValue)) {
            return fail(400, 'invalid_match_value');
        }
        return callUpgradeRpc(db, 'employee_mailbox_create_rule', {
            p_token_hash: session.tokenHash,
            p_match_type: matchType,
            p_match_value: matchValue,
            p_category_id: typeof payload?.category_id === 'string' ? payload.category_id : null,
        });
    }

    if (action === 'delete_rule') {
        return callUpgradeRpc(db, 'employee_mailbox_delete_rule', {
            p_token_hash: session.tokenHash,
            p_rule_id: typeof payload?.rule_id === 'string' ? payload.rule_id : null,
        });
    }

    if (action === 'set_label') {
        const id = String(payload?.id || '');
        if (!id) return fail(400, 'id_required');
        return callUpgradeRpc(db, 'employee_mailbox_set_label', {
            p_token_hash: session.tokenHash,
            p_message_id: id,
            p_is_spam: boolOrNull(payload?.is_spam),
            p_is_starred: boolOrNull(payload?.is_starred),
            p_is_low_priority: boolOrNull(payload?.is_low_priority),
            p_category_id: typeof payload?.category_id === 'string' ? payload.category_id : null,
            p_clear_category: payload?.clear_category === true,
            p_is_archived: boolOrNull(payload?.is_archived),
            p_snoozed_until: typeof payload?.snoozed_until === 'string' ? payload.snoozed_until : null,
            p_clear_snooze: payload?.clear_snooze === true,
            p_needs_reply: boolOrNull(payload?.needs_reply),
            p_is_trashed: boolOrNull(payload?.is_trashed),
            p_internal_note: typeof payload?.internal_note === 'string' ? payload.internal_note : null,
            p_clear_note: payload?.clear_note === true,
            p_is_pinned: boolOrNull(payload?.is_pinned),
        });
    }

    if (action === 'bulk_label') {
        const ids = Array.isArray(payload?.message_ids)
            ? payload.message_ids.map((v) => String(v)).filter(Boolean) : [];
        if (ids.length === 0) return fail(400, 'invalid_message_ids');
        const bulkAction = String(payload?.bulk_action || '');
        const allowed = ['mark_read', 'spam', 'unspam', 'star', 'unstar', 'low_priority', 'clear_low',
                         'move_to_category', 'archive', 'unarchive', 'snooze', 'unsnooze',
                         'mark_needs_reply', 'clear_needs_reply', 'trash', 'restore',
                         'delete_forever', 'pin', 'unpin'];
        if (!allowed.includes(bulkAction)) return fail(400, 'invalid_action');
        return callUpgradeRpc(db, 'employee_mailbox_bulk_label', {
            p_token_hash: session.tokenHash,
            p_message_ids: ids,
            p_action: bulkAction,
            p_category_id: typeof payload?.category_id === 'string' ? payload.category_id : null,
            p_snoozed_until: typeof payload?.snoozed_until === 'string' ? payload.snoozed_until : null,
        });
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
        // تسمية الرسالة (سبام/نجمة/غير هام/تصنيف/أرشيف/غفوة/سلة/ملاحظة/
        // تثبيت/تصيّد/تذكرة) من جدول التسميات؛ غياب الصف = كل الأعلام
        // مغلقة وبلا تصنيف. opened_at من إيصالات الفتح (أول فتح فقط).
        const { data: label } = await db.from('employee_mailbox_labels')
            .select('is_spam,is_starred,is_low_priority,is_archived,category_id,snoozed_until,needs_reply,is_trashed,internal_note,is_pinned,is_phishing_reported,ticket_id')
            .eq('mailbox_id', session.mailbox_id).eq('message_id', id).maybeSingle();
        let openedAt = null;
        if (row.direction === 'outbound') {
            const { data: receipt } = await db.from('employee_mailbox_read_receipts')
                .select('opened_at').eq('mailbox_id', session.mailbox_id).eq('message_id', id).maybeSingle();
            openedAt = receipt?.opened_at ?? null;
        }
        return ok({ email: row, label: label ? {
            is_spam: label.is_spam === true, is_starred: label.is_starred === true,
            is_low_priority: label.is_low_priority === true, is_archived: label.is_archived === true,
            category_id: label.category_id ?? null,
            snoozed_until: label.snoozed_until ?? null,
            needs_reply: label.needs_reply === true,
            is_trashed: label.is_trashed === true,
            internal_note: label.internal_note ?? null,
            is_pinned: label.is_pinned === true,
            is_phishing_reported: label.is_phishing_reported === true,
            ticket_id: label.ticket_id ?? null,
            opened_at: openedAt,
        } : { is_spam: false, is_starred: false, is_low_priority: false, is_archived: false, category_id: null,
              snoozed_until: null, needs_reply: false, is_trashed: false, internal_note: null,
              is_pinned: false, is_phishing_reported: false, ticket_id: null, opened_at: openedAt } });
    }

    if (action === 'send') {
        const parsed = parseAddress(payload?.to);
        if (!parsed) return fail(400, 'invalid_recipient');
        const cc = parseAddressList(payload?.cc);
        if (payload?.cc && cc === null) return fail(400, 'invalid_cc');
        const bcc = parseAddressList(payload?.bcc);
        if (payload?.bcc && bcc === null) return fail(400, 'invalid_bcc');
        const subject = typeof payload?.subject === 'string' ? payload.subject.trim() : '';
        if (!subject || subject.length > MAX_SUBJECT_CHARS) return fail(400, 'invalid_subject');
        let text = typeof payload?.text === 'string' ? payload.text.slice(0, MAX_TEXT_CHARS) : '';
        let html = typeof payload?.html === 'string' ? payload.html : '';
        if (!text && !html) return fail(400, 'missing_body');
        // مرفقات: base64 + حد 5MB لكل ملف (كحد المشرف) + 10 ملفات كحد أقصى.
        const attachments = [];
        if (Array.isArray(payload?.attachments)) {
            if (payload.attachments.length > 10) return fail(400, 'invalid_attachment');
            for (const a of payload.attachments) {
                const filename = String(a?.filename || '').trim();
                const content = String(a?.content || '');
                const approxBytes = Math.floor(content.length * 3 / 4);
                if (!filename || !content || approxBytes > MAX_ATTACHMENT_BYTES || approxBytes <= 0) {
                    return fail(400, 'invalid_attachment');
                }
                attachments.push({ filename, content, size: approxBytes,
                                   ...(a?.content_type ? { content_type: String(a.content_type) } : {}) });
            }
        }
        // التوقيع يُلحَق بالنص والـHTML فقط عند ضبطه.
        const signature = await loadSignature();
        if (signature) {
            if (text) text += `\n\n${signature}`;
            if (html) html += `<br><br>${escapeHtml(signature).replace(/\n/g, '<br>')}`;
            if (!text && !html) { /* لا يحدث: الجسم مطلوب أعلاه */ }
        }
        const result = await sendAndLog({ to: parsed.address, cc: cc || [], bcc: bcc || [],
                                          subject, html, text, attachments });
        if (result.status === 200) {
            // الرد في محادثة يمسح «يحتاج رد» عن واردها (أفضل جهد).
            await callUpgradeRpc(db, 'employee_mailbox_clear_needs_reply', {
                p_token_hash: session.tokenHash, p_subject: subject, p_other_party: parsed.address,
            });
        }
        return result;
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

    if (action === 'list_templates') {
        return callUpgradeRpc(db, 'employee_mailbox_list_templates', { p_token_hash: session.tokenHash });
    }

    if (action === 'create_template') {
        const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
        if (!title) return fail(400, 'invalid_title');
        return callUpgradeRpc(db, 'employee_mailbox_create_template', {
            p_token_hash: session.tokenHash, p_title: title,
            p_body: typeof payload?.body === 'string' ? payload.body : '',
        });
    }

    if (action === 'update_template') {
        const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
        if (!title) return fail(400, 'invalid_title');
        return callUpgradeRpc(db, 'employee_mailbox_update_template', {
            p_token_hash: session.tokenHash,
            p_template_id: typeof payload?.template_id === 'string' ? payload.template_id : null,
            p_title: title,
            p_body: typeof payload?.body === 'string' ? payload.body : '',
        });
    }

    if (action === 'delete_template') {
        return callUpgradeRpc(db, 'employee_mailbox_delete_template', {
            p_token_hash: session.tokenHash,
            p_template_id: typeof payload?.template_id === 'string' ? payload.template_id : null,
        });
    }

    if (action === 'get_settings') {
        return callUpgradeRpc(db, 'employee_mailbox_get_settings', { p_token_hash: session.tokenHash });
    }

    if (action === 'set_settings') {
        const theme = payload?.theme;
        if (theme !== undefined && theme !== null && theme !== 'light' && theme !== 'dark') return fail(400, 'invalid_settings');
        const language = payload?.language;
        if (language !== undefined && language !== null && language !== 'ar' && language !== 'en') return fail(400, 'invalid_settings');
        const fontSize = payload?.font_size;
        if (fontSize !== undefined && fontSize !== null && !['small', 'medium', 'large'].includes(fontSize)) return fail(400, 'invalid_settings');
        const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
        for (const k of ['dnd_start', 'dnd_end']) {
            if (payload?.[k] !== undefined && payload?.[k] !== null && !timeRe.test(String(payload[k]))) {
                return fail(400, 'invalid_settings');
            }
        }
        const numOrNull = (v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null);
        return callUpgradeRpc(db, 'employee_mailbox_set_settings', {
            p_token_hash: session.tokenHash,
            p_signature: typeof payload?.signature === 'string' ? payload.signature : null,
            p_follow_up_days: payload?.follow_up_days === undefined ? null : numOrNull(payload.follow_up_days),
            p_theme: theme ?? null,
            p_language: language ?? null,
            p_font_size: fontSize ?? null,
            p_notify_new_mail: typeof payload?.notify_new_mail === 'boolean' ? payload.notify_new_mail : null,
            p_notify_browser: typeof payload?.notify_browser === 'boolean' ? payload.notify_browser : null,
            p_dnd_enabled: typeof payload?.dnd_enabled === 'boolean' ? payload.dnd_enabled : null,
            p_dnd_start: payload?.dnd_start ?? null,
            p_dnd_end: payload?.dnd_end ?? null,
            p_confirm_before_send: typeof payload?.confirm_before_send === 'boolean' ? payload.confirm_before_send : null,
            p_track_opens: typeof payload?.track_opens === 'boolean' ? payload.track_opens : null,
            p_ooo_enabled: typeof payload?.ooo_enabled === 'boolean' ? payload.ooo_enabled : null,
            p_ooo_message: typeof payload?.ooo_message === 'string' ? payload.ooo_message : null,
            p_ooo_start: typeof payload?.ooo_start === 'string' ? payload.ooo_start : null,
            p_ooo_end: typeof payload?.ooo_end === 'string' ? payload.ooo_end : null,
        });
    }

    if (action === 'schedule_send') {
        const parsed = parseAddress(payload?.to);
        if (!parsed) return fail(400, 'invalid_recipient');
        const cc = parseAddressList(payload?.cc);
        if (payload?.cc && cc === null) return fail(400, 'invalid_cc');
        const bcc = parseAddressList(payload?.bcc);
        if (payload?.bcc && bcc === null) return fail(400, 'invalid_bcc');
        const subject = typeof payload?.subject === 'string' ? payload.subject.trim() : '';
        if (!subject || subject.length > MAX_SUBJECT_CHARS) return fail(400, 'invalid_subject');
        const text = typeof payload?.text === 'string' ? payload.text.slice(0, MAX_TEXT_CHARS) : '';
        const html = typeof payload?.html === 'string' ? payload.html : '';
        if (!text && !html) return fail(400, 'missing_body');
        if (!payload?.send_at) return fail(400, 'invalid_send_at');
        return callUpgradeRpc(db, 'employee_mailbox_schedule_send', {
            p_token_hash: session.tokenHash,
            p_to_email: parsed.address,
            p_cc: cc || [],
            p_bcc: bcc || [],
            p_subject: subject,
            p_body_html: html || null,
            p_body_text: text || null,
            p_send_at: String(payload.send_at),
        });
    }

    if (action === 'list_scheduled') {
        return callUpgradeRpc(db, 'employee_mailbox_list_scheduled', { p_token_hash: session.tokenHash });
    }

    if (action === 'cancel_scheduled') {
        return callUpgradeRpc(db, 'employee_mailbox_cancel_scheduled', {
            p_token_hash: session.tokenHash,
            p_scheduled_id: typeof payload?.scheduled_id === 'string' ? payload.scheduled_id : null,
        });
    }

    if (action === 'suggest_recipients') {
        const prefix = typeof payload?.prefix === 'string' ? payload.prefix : '';
        return callUpgradeRpc(db, 'employee_mailbox_suggest_recipients', {
            p_token_hash: session.tokenHash, p_prefix: prefix,
        });
    }

    if (action === 'list_mailbox_addresses') {
        return callUpgradeRpc(db, 'employee_mailbox_list_mailbox_addresses', { p_token_hash: session.tokenHash });
    }

    if (action === 'convert_to_ticket') {
        const id = String(payload?.id || payload?.message_id || '');
        if (!id) return fail(400, 'id_required');
        return callUpgradeRpc(db, 'employee_mailbox_convert_to_ticket', {
            p_token_hash: session.tokenHash, p_message_id: id,
        });
    }

    if (action === 'get_follow_ups') {
        return callUpgradeRpc(db, 'employee_mailbox_get_follow_ups', { p_token_hash: session.tokenHash });
    }

    if (action === 'forward') {
        const id = String(payload?.id || payload?.message_id || '');
        if (!id) return fail(400, 'id_required');
        const parsed = parseAddress(payload?.to);
        if (!parsed) return fail(400, 'invalid_recipient');
        // المستلم: صندوق موظف نشط أو الإدارة فقط — لا عناوين حرة.
        const allowed = await callUpgradeRpc(db, 'employee_mailbox_list_mailbox_addresses', { p_token_hash: session.tokenHash });
        if (allowed.status !== 200) return allowed;
        const addresses = (allowed.body.addresses || []).map((a) => String(a?.email || '').toLowerCase());
        if (parsed.address !== ADMIN_ADDRESS && !addresses.includes(parsed.address)) {
            return fail(400, 'invalid_forward_recipient');
        }
        const { data: row, error } = await db.from('mailbox_emails')
            .select('*').eq('id', id).maybeSingle();
        if (error) return fail(500, 'forward_failed');
        if (!row || !ownsRow(row, mine)) return fail(404, 'not_found');
        const note = typeof payload?.note === 'string' ? payload.note.trim() : '';
        const origSubject = String(row.subject || '(بلا موضوع)');
        const origText = String(row.text_body || row.html_body || '');
        const subject = `تحويل: ${origSubject}`.slice(0, MAX_SUBJECT_CHARS);
        const text = `${note ? `${note}\n\n` : ''}--- رسالة محوَّلة ---\nمن: ${row.from_email}\nإلى: ${row.to_email}\nالموضوع: ${origSubject}\n\n${origText}`.slice(0, MAX_TEXT_CHARS);
        const html = `${note ? `<p>${escapeHtml(note)}</p>` : ''}<blockquote><p><strong>من:</strong> ${escapeHtml(row.from_email)}<br><strong>إلى:</strong> ${escapeHtml(row.to_email)}<br><strong>الموضوع:</strong> ${escapeHtml(origSubject)}</p>${row.html_body || `<p>${escapeHtml(origText)}</p>`}</blockquote>`;
        const result = await sendAndLog({ to: parsed.address, subject, html, text });
        if (result.status === 200) {
            await callUpgradeRpc(db, 'employee_mailbox_clear_needs_reply', {
                p_token_hash: session.tokenHash, p_subject: origSubject, p_other_party: parsed.address,
            });
        }
        return result;
    }

    if (action === 'list_blocklist') {
        return callUpgradeRpc(db, 'employee_mailbox_list_blocklist', { p_token_hash: session.tokenHash });
    }

    if (action === 'add_blocklist') {
        const parsed = parseAddress(payload?.sender);
        if (!parsed) return fail(400, 'invalid_sender');
        return callUpgradeRpc(db, 'employee_mailbox_add_blocklist', {
            p_token_hash: session.tokenHash, p_sender: parsed.address,
        });
    }

    if (action === 'remove_blocklist') {
        return callUpgradeRpc(db, 'employee_mailbox_remove_blocklist', {
            p_token_hash: session.tokenHash,
            p_blocklist_id: typeof payload?.blocklist_id === 'string' ? payload.blocklist_id : null,
        });
    }

    if (action === 'list_vip_senders') {
        return callUpgradeRpc(db, 'employee_mailbox_list_vip_senders', { p_token_hash: session.tokenHash });
    }

    if (action === 'add_vip_sender') {
        const parsed = parseAddress(payload?.sender);
        if (!parsed) return fail(400, 'invalid_sender');
        return callUpgradeRpc(db, 'employee_mailbox_add_vip_sender', {
            p_token_hash: session.tokenHash, p_sender: parsed.address,
        });
    }

    if (action === 'remove_vip_sender') {
        return callUpgradeRpc(db, 'employee_mailbox_remove_vip_sender', {
            p_token_hash: session.tokenHash,
            p_vip_id: typeof payload?.vip_id === 'string' ? payload.vip_id : null,
        });
    }

    if (action === 'report_phishing') {
        const id = String(payload?.id || payload?.message_id || '');
        if (!id) return fail(400, 'id_required');
        return callUpgradeRpc(db, 'employee_mailbox_report_phishing', {
            p_token_hash: session.tokenHash, p_message_id: id,
        });
    }

    if (action === 'totp_setup') {
        // السر يُولَّد هنا ويُخزَّن عبر RPC (enabled=false)؛ والواجهة
        // تعرض رابط otpauth كرمز QR — السر نفسه لا يُعاد خامًا.
        const secret = generateBase32Secret(20);
        const stored = await callUpgradeRpc(db, 'employee_mailbox_totp_setup', {
            p_token_hash: session.tokenHash, p_secret: secret,
        });
        if (stored.status !== 200) return stored;
        return ok({ otpauth_url: otpauthUrl(secret, mine) });
    }

    if (action === 'totp_confirm') {
        const code = String(payload?.code || '').trim();
        if (!/^\d{6}$/.test(code)) return fail(400, 'invalid_code');
        const stored = await callUpgradeRpc(db, 'employee_mailbox_totp_secret', { p_token_hash: session.tokenHash });
        if (stored.status !== 200) return stored;
        if (!stored.body.secret) return fail(400, 'not_setup');
        if (!(await verifyTotp(stored.body.secret, code))) return fail(400, 'invalid_code');
        return callUpgradeRpc(db, 'employee_mailbox_totp_enable', { p_token_hash: session.tokenHash });
    }

    if (action === 'totp_disable') {
        return callUpgradeRpc(db, 'employee_mailbox_totp_disable', { p_token_hash: session.tokenHash });
    }

    if (action === 'list_sessions') {
        return callUpgradeRpc(db, 'employee_mailbox_list_sessions', { p_token_hash: session.tokenHash });
    }

    if (action === 'revoke_session') {
        return callUpgradeRpc(db, 'employee_mailbox_revoke_session_by_id', {
            p_token_hash: session.tokenHash,
            p_session_id: typeof payload?.session_id === 'string' ? payload.session_id : null,
        });
    }

    if (action === 'revoke_all_sessions') {
        return callUpgradeRpc(db, 'employee_mailbox_revoke_all_sessions', { p_token_hash: session.tokenHash });
    }

    if (action === 'list_saved_searches') {
        return callUpgradeRpc(db, 'employee_mailbox_list_saved_searches', { p_token_hash: session.tokenHash });
    }

    if (action === 'create_saved_search') {
        const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
        if (!name) return fail(400, 'invalid_name');
        if (typeof payload?.query !== 'object' || !payload.query) return fail(400, 'invalid_query');
        return callUpgradeRpc(db, 'employee_mailbox_create_saved_search', {
            p_token_hash: session.tokenHash, p_name: name, p_query: payload.query,
        });
    }

    if (action === 'delete_saved_search') {
        return callUpgradeRpc(db, 'employee_mailbox_delete_saved_search', {
            p_token_hash: session.tokenHash,
            p_saved_search_id: typeof payload?.saved_search_id === 'string' ? payload.saved_search_id : null,
        });
    }

    if (action === 'export_mailbox') {
        const inRows = await db.from('mailbox_emails')
            .select('id,direction,from_email,to_email,subject,text_body,is_read,created_at')
            .eq('direction', 'inbound').eq('to_email', mine)
            .order('created_at', { ascending: false }).limit(1000);
        const outRows = await db.from('mailbox_emails')
            .select('id,direction,from_email,to_email,subject,text_body,is_read,created_at')
            .eq('direction', 'outbound').eq('from_email', mine)
            .order('created_at', { ascending: false }).limit(1000);
        if (inRows.error || outRows.error) return fail(500, 'export_failed');
        const messages = [...(inRows.data || []), ...(outRows.data || [])]
            .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
            .slice(0, 1000);
        const { data: labels } = await db.from('employee_mailbox_labels')
            .select('message_id,is_spam,is_starred,is_low_priority,is_archived,is_trashed,category_id,needs_reply,is_pinned')
            .eq('mailbox_id', session.mailbox_id).limit(1000);
        return ok({ messages, labels: labels || [], count: messages.length, capped: messages.length >= 1000 });
    }

    return fail(400, 'unknown_action');
}
