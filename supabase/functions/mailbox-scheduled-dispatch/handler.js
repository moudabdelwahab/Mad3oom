/**
 * handler.js — mailbox-scheduled-dispatch: إرسال المجدول + ردود خارج
 * المكتب + تطهير السلة. بلا Deno (التبعيات تُحقن؛ مُختبَر في
 * tests/employee-mailbox.test.mjs).
 *
 * تُستدعى بمفتاح الخدمة (Bearer = SUPABASE_SERVICE_ROLE_KEY) من مهمة
 * مجدولة كل دقيقة — لا جدولة حية هنا؛ الجدولة خطوة تطبيق منفصلة
 * تحتاج موافقة محمود (انظر README).
 *
 * 1) المجدول: صفوف employee_mailbox_scheduled بحالة pending وsend_at
 *    مضى (50 كحد أقصى لكل تشغيل) — إرسال عبر Resend بمفتاح عدم تكرار
 *    ثابت `scheduled-<id>`، وتسجيل الصادر في mailbox_emails، ثم
 *    sent/failed. صف cancelled أو مرسَل لا يُلمَس.
 * 2) خارج المكتب: تسميات ooo_pending — يُرسَل الرد فقط إن كانت
 *    إعدادات الصندوق مفعّلة وداخل النافذة، والمرسل ليس الصندوق نفسه،
 *    ولم يُرسَل له رد خلال 7 أيام (employee_mailbox_ooo_sent)؛ والعلم
 *    يُمسَح في كل الحالات بعد المعالجة.
 * 3) السلة: employee_mailbox_purge_trash (تسميات مهملة >30 يومًا).
 */

const BATCH_LIMIT = 50;

function escapeHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function senderHeader(mailbox) {
    const name = String(mailbox.display_name || '').replace(/[<>"\r\n]/g, '').trim();
    return name ? `${name} <${mailbox.email}>` : mailbox.email;
}

export async function handleScheduledDispatch(deps) {
    const db = deps.db;
    const log = deps.log || (() => {});
    const nowIso = new Date().toISOString();
    const summary = { dispatched: { sent: 0, failed: 0 }, ooo: { sent: 0, skipped: 0 }, purged: 0 };

    // ── 1) المجدول المستحق ──────────────────────────────────────────────
    const { data: due, error: dueError } = await db.from('employee_mailbox_scheduled')
        .select('*').eq('status', 'pending').lte('send_at', nowIso)
        .order('send_at', { ascending: true }).limit(BATCH_LIMIT);
    if (dueError) {
        log({ event: 'dispatch_due_failed' });
        return { status: 500, body: { error: 'dispatch_failed' } };
    }
    for (const row of due || []) {
        const { data: mailbox } = await db.from('employee_mailboxes')
            .select('id,email,display_name').eq('id', row.mailbox_id).maybeSingle();
        if (!mailbox) {
            await db.from('employee_mailbox_scheduled').update({ status: 'failed', error_message: 'mailbox_not_found' })
                .eq('id', row.id);
            summary.dispatched.failed += 1;
            continue;
        }
        const { data: settings } = await db.from('employee_mailbox_settings')
            .select('signature').eq('mailbox_id', row.mailbox_id).maybeSingle();
        const signature = String(settings?.signature || '');
        let text = String(row.body_text || '');
        let html = String(row.body_html || '');
        if (signature) {
            if (text) text += `\n\n${signature}`;
            if (html) html += `<br><br>${escapeHtml(signature).replace(/\n/g, '<br>')}`;
        }
        let sent;
        try {
            sent = await deps.send({
                from: senderHeader(mailbox),
                to: row.to_email,
                ...(Array.isArray(row.cc) && row.cc.length ? { cc: row.cc } : {}),
                ...(Array.isArray(row.bcc) && row.bcc.length ? { bcc: row.bcc } : {}),
                subject: row.subject,
                ...(html ? { html } : {}),
                ...(text ? { text } : {}),
                idempotencyKey: `scheduled-${row.id}`,
            });
        } catch {
            sent = { ok: false, code: 'network' };
        }
        if (sent.ok) {
            await db.from('mailbox_emails').insert({
                direction: 'outbound', from_email: mailbox.email, to_email: row.to_email,
                subject: row.subject, html_body: html || null, text_body: text || null,
                status: 'sent', provider_message_id: sent.id, attachments: [],
                related_user_id: null, is_read: true,
            });
            await db.from('employee_mailbox_scheduled')
                .update({ status: 'sent', sent_at: nowIso }).eq('id', row.id);
            summary.dispatched.sent += 1;
        } else {
            await db.from('employee_mailbox_scheduled')
                .update({ status: 'failed', error_message: String(sent.code || 'send_failed').slice(0, 300) })
                .eq('id', row.id);
            summary.dispatched.failed += 1;
        }
    }

    // ── 2) ردود خارج المكتب المعلّقة ────────────────────────────────────
    const { data: pending } = await db.from('employee_mailbox_labels')
        .select('mailbox_id,message_id').eq('ooo_pending', true).limit(BATCH_LIMIT);
    for (const label of pending || []) {
        let sendIt = false;
        const { data: message } = await db.from('mailbox_emails')
            .select('id,from_email,subject').eq('id', label.message_id).maybeSingle();
        const { data: mailbox } = await db.from('employee_mailboxes')
            .select('id,email,display_name').eq('id', label.mailbox_id).maybeSingle();
        const { data: settings } = await db.from('employee_mailbox_settings')
            .select('ooo_enabled,ooo_message,ooo_start,ooo_end').eq('mailbox_id', label.mailbox_id).maybeSingle();
        const sender = String(message?.from_email || '').toLowerCase();
        if (message && mailbox && settings?.ooo_enabled && String(settings.ooo_message || '').trim()
            && sender && sender !== String(mailbox.email).toLowerCase()
            && (!settings.ooo_start || nowIso >= String(settings.ooo_start))
            && (!settings.ooo_end || nowIso <= String(settings.ooo_end))) {
            const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
            const { data: prior } = await db.from('employee_mailbox_ooo_sent')
                .select('id').eq('mailbox_id', label.mailbox_id).eq('sender', sender)
                .gte('sent_at', sevenDaysAgo).limit(1);
            if (!prior || prior.length === 0) sendIt = true;
        }
        if (sendIt) {
            const oooText = String(settings.ooo_message);
            let sent;
            try {
                sent = await deps.send({
                    from: senderHeader(mailbox), to: sender,
                    subject: `رد تلقائي: ${String(message.subject || '')}`.slice(0, 998),
                    text: oooText, html: `<p>${escapeHtml(oooText).replace(/\n/g, '<br>')}</p>`,
                    idempotencyKey: `ooo-${label.mailbox_id}-${label.message_id}`,
                });
            } catch {
                sent = { ok: false };
            }
            if (sent.ok) {
                await db.from('mailbox_emails').insert({
                    direction: 'outbound', from_email: mailbox.email, to_email: sender,
                    subject: `رد تلقائي: ${String(message.subject || '')}`.slice(0, 998),
                    html_body: `<p>${escapeHtml(oooText).replace(/\n/g, '<br>')}</p>`,
                    text_body: oooText, status: 'sent', provider_message_id: sent.id,
                    attachments: [], related_user_id: null, is_read: true,
                });
                const { data: existing } = await db.from('employee_mailbox_ooo_sent')
                    .select('id').eq('mailbox_id', label.mailbox_id).eq('sender', sender).limit(1);
                if (existing && existing.length) {
                    await db.from('employee_mailbox_ooo_sent').update({ sent_at: nowIso }).eq('id', existing[0].id);
                } else {
                    await db.from('employee_mailbox_ooo_sent')
                        .insert({ mailbox_id: label.mailbox_id, sender, sent_at: nowIso });
                }
                summary.ooo.sent += 1;
            } else {
                summary.ooo.skipped += 1;
            }
        } else {
            summary.ooo.skipped += 1;
        }
        await db.from('employee_mailbox_labels').update({ ooo_pending: false })
            .eq('mailbox_id', label.mailbox_id).eq('message_id', label.message_id);
    }

    // ── 3) تطهير السلة (>30 يومًا، صفوف التسميات وحده) ─────────────────
    const purged = await db.rpc('employee_mailbox_purge_trash', {});
    if (!purged.error && purged.data?.ok) summary.purged = purged.data.purged ?? 0;

    return { status: 200, body: { success: true, ...summary } };
}
