-- 20261215000000_employee_mailbox_list_snippet.sql
-- مقتطف الرسالة في قائمة بريد الموظف: إضافة snippet (أول 140 حرف من text_body
-- بمسافات مضغوطة) إلى كائن latest في employee_mailbox_list_emails.
-- الواجهة الجديدة على ex.md3.in تقرأ email.snippet أصلًا، والدالة الحالية
-- لا ترجعه فلا يظهر سطر المقتطف حيًا. تغيير واحد فقط عن تعريف
-- migrations/20261207030000_employee_mailbox_upgrade.sql (سطرا snippet).
-- قبل التطبيق: قارن التعريف الحي بـ fn-orig.sql؛ إن اختلف أعد توليد الملف منه.

CREATE OR REPLACE FUNCTION public.employee_mailbox_list_emails(
    p_token_hash text,
    p_folder text DEFAULT 'inbox',
    p_category_id uuid DEFAULT NULL,
    p_query text DEFAULT NULL,
    p_unread_only boolean DEFAULT false,
    p_starred_only boolean DEFAULT false,
    p_has_attachment boolean DEFAULT false,
    p_sender text DEFAULT NULL,
    p_date_from date DEFAULT NULL,
    p_date_to date DEFAULT NULL,
    p_sort text DEFAULT 'newest',
    p_limit integer DEFAULT 30,
    p_offset integer DEFAULT 0,
    p_new_replies_only boolean DEFAULT false,
    p_needs_reply_only boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mailbox_id uuid;
  v_email text;
  v_q text;
  v_sender text;
  v_limit integer;
  v_offset integer;
BEGIN
  v_mailbox_id := public.employee_mailbox_session_mailbox(p_token_hash);
  IF v_mailbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session');
  END IF;
  IF p_folder NOT IN ('inbox', 'sent', 'spam', 'starred', 'low_priority', 'category', 'archive',
                      'snoozed', 'trash', 'needs_reply') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_folder');
  END IF;
  IF p_folder = 'category' THEN
    IF p_category_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.employee_mailbox_categories
         WHERE id = p_category_id AND mailbox_id = v_mailbox_id) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_category');
    END IF;
  END IF;
  IF p_sort NOT IN ('newest', 'oldest') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_sort');
  END IF;
  SELECT email INTO v_email FROM public.employee_mailboxes WHERE id = v_mailbox_id;
  v_limit := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_offset := greatest(coalesce(p_offset, 0), 0);
  -- هروب أحرف ILIKE في مدخلات المستخدم (% _ \) حتى لا تتحول إلى أنماط.
  v_q := replace(replace(replace(coalesce(p_query, ''), '\', '\\'), '%', '\%'), '_', '\_');
  v_sender := replace(replace(replace(coalesce(p_sender, ''), '\', '\\'), '%', '\%'), '_', '\_');

  RETURN (
    WITH owned AS (
      SELECT m.*,
             coalesce(l.is_spam, false) AS is_spam,
             coalesce(l.is_starred, false) AS is_starred,
             coalesce(l.is_low_priority, false) AS is_low_priority,
             coalesce(l.is_archived, false) AS is_archived,
             coalesce(l.is_pinned, false) AS is_pinned,
             coalesce(l.needs_reply, false) AS needs_reply,
             coalesce(l.is_trashed, false) AS is_trashed,
             l.snoozed_until AS snoozed_until,
             (l.internal_note IS NOT NULL) AS has_note,
             l.ticket_id AS ticket_id,
             rr.opened_at AS opened_at,
             l.category_id AS label_category_id,
             c.name AS category_name, c.color AS category_color,
             public.employee_mailbox_thread_key(m.id, m.subject, m.direction, m.from_email, m.to_email) AS thread_key
        FROM public.mailbox_emails m
        LEFT JOIN public.employee_mailbox_labels l
               ON l.message_id = m.id AND l.mailbox_id = v_mailbox_id
        LEFT JOIN public.employee_mailbox_categories c
               ON c.id = l.category_id
        LEFT JOIN public.employee_mailbox_read_receipts rr
               ON rr.message_id = m.id AND rr.mailbox_id = v_mailbox_id
       WHERE ((m.direction = 'inbound' AND m.to_email = v_email)
           OR (m.direction = 'outbound' AND m.from_email = v_email))
    ),
    -- حقائق المحادثة الكاملة (بلا فلاتر المجلد/البحث): هل فيها صادر،
    -- وهل أحدث رسالة ظاهرة (بلا سبام ولا أرشيف) وارد غير مقروء.
    facts AS (
      SELECT thread_key,
             bool_or(direction = 'outbound') AS has_outbound,
             (array_agg(direction ORDER BY created_at DESC, id DESC))[1] = 'inbound' AS latest_is_inbound,
             NOT (array_agg(is_read ORDER BY created_at DESC, id DESC))[1] AS latest_unread
        FROM owned
       WHERE NOT is_spam AND NOT is_archived
       GROUP BY thread_key
    ),
    filtered AS (
      SELECT * FROM owned
       WHERE CASE p_folder
               WHEN 'inbox' THEN direction = 'inbound' AND NOT is_spam AND NOT is_archived
                 AND NOT is_trashed AND (snoozed_until IS NULL OR snoozed_until <= now())
               WHEN 'sent' THEN direction = 'outbound' AND NOT is_archived AND NOT is_trashed
               WHEN 'spam' THEN direction = 'inbound' AND is_spam AND NOT is_archived AND NOT is_trashed
               WHEN 'starred' THEN is_starred AND NOT is_archived AND NOT is_trashed
                 AND (snoozed_until IS NULL OR snoozed_until <= now())
               WHEN 'low_priority' THEN direction = 'inbound'
                 AND is_low_priority AND NOT is_spam AND NOT is_archived AND NOT is_trashed
                 AND (snoozed_until IS NULL OR snoozed_until <= now())
               WHEN 'category' THEN label_category_id = p_category_id
                 AND NOT is_spam AND NOT is_archived AND NOT is_trashed
                 AND (snoozed_until IS NULL OR snoozed_until <= now())
               WHEN 'archive' THEN is_archived AND NOT is_trashed
               WHEN 'snoozed' THEN direction = 'inbound' AND snoozed_until IS NOT NULL
                 AND snoozed_until > now() AND NOT is_trashed
               WHEN 'trash' THEN is_trashed
               WHEN 'needs_reply' THEN direction = 'inbound' AND needs_reply
                 AND NOT is_spam AND NOT is_archived AND NOT is_trashed
                 AND (snoozed_until IS NULL OR snoozed_until <= now())
             END
         AND (NOT p_unread_only OR (direction = 'inbound' AND NOT is_read))
         AND (NOT p_starred_only OR is_starred)
         AND (NOT p_needs_reply_only OR needs_reply)
         AND (NOT p_has_attachment OR
              CASE WHEN jsonb_typeof(attachments) = 'array'
                   THEN jsonb_array_length(attachments) ELSE 0 END > 0)
         AND (v_sender = '' OR from_email ILIKE '%' || v_sender || '%'
              OR to_email ILIKE '%' || v_sender || '%')
         AND (p_date_from IS NULL OR created_at::date >= p_date_from)
         AND (p_date_to IS NULL OR created_at::date <= p_date_to)
         AND (v_q = '' OR subject ILIKE '%' || v_q || '%'
              OR from_email ILIKE '%' || v_q || '%'
              OR to_email ILIKE '%' || v_q || '%'
              OR text_body ILIKE '%' || v_q || '%')
    ),
    ranked AS (
      SELECT *, row_number() OVER (
          PARTITION BY thread_key ORDER BY created_at DESC, id DESC) AS rn,
             count(*) OVER (PARTITION BY thread_key) AS thread_count,
             count(*) FILTER (WHERE direction = 'inbound' AND NOT is_read)
               OVER (PARTITION BY thread_key) AS thread_unread
        FROM filtered
    ),
    latest AS (
      SELECT r.* FROM ranked r
      LEFT JOIN facts f ON f.thread_key = r.thread_key
     WHERE r.rn = 1
       AND (NOT p_new_replies_only
            OR (coalesce(f.has_outbound, false) AND coalesce(f.latest_is_inbound, false)
                AND coalesce(f.latest_unread, false)))
    ),
    counted AS (SELECT count(*) AS n FROM latest),
    page AS (
      SELECT * FROM latest
       ORDER BY (CASE WHEN p_folder = 'inbox' AND p_sort = 'newest' THEN NOT is_pinned END) ASC NULLS LAST,
                (CASE WHEN p_sort = 'oldest' THEN created_at END) ASC NULLS LAST,
                created_at DESC, id DESC
       LIMIT v_limit OFFSET v_offset
    )
    SELECT jsonb_build_object('ok', true,
      'threads', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'thread_key', p.thread_key,
          'subject', p.subject,
          'other_party', CASE WHEN p.direction = 'inbound' THEN p.from_email ELSE p.to_email END,
          'count', p.thread_count,
          'unread_count', p.thread_unread,
          'has_new_reply', coalesce(f.has_outbound, false)
            AND coalesce(f.latest_is_inbound, false) AND coalesce(f.latest_unread, false),
          'latest', jsonb_build_object(
            'id', p.id, 'direction', p.direction, 'from_email', p.from_email,
            'to_email', p.to_email, 'subject', p.subject, 'status', p.status,
            'is_read', p.is_read, 'created_at', p.created_at,
            'has_attachments', CASE WHEN jsonb_typeof(p.attachments) = 'array'
                THEN jsonb_array_length(p.attachments) ELSE 0 END > 0,
            'is_spam', p.is_spam, 'is_starred', p.is_starred,
            'is_low_priority', p.is_low_priority, 'is_archived', p.is_archived,
            'is_pinned', p.is_pinned, 'needs_reply', p.needs_reply,
            'is_trashed', p.is_trashed, 'snoozed_until', p.snoozed_until,
            'has_note', p.has_note, 'ticket_id', p.ticket_id, 'opened_at', p.opened_at,
            'category_id', p.label_category_id, 'category_name', p.category_name,
            'category_color', p.category_color,
            'snippet', left(regexp_replace(coalesce(p.text_body, ''), '\s+', ' ', 'g'), 140)))
          ORDER BY (CASE WHEN p_folder = 'inbox' AND p_sort = 'newest' THEN NOT p.is_pinned END) ASC NULLS LAST,
                   (CASE WHEN p_sort = 'oldest' THEN p.created_at END) ASC NULLS LAST,
                   p.created_at DESC, p.id DESC)
        FROM page p LEFT JOIN facts f ON f.thread_key = p.thread_key), '[]'::jsonb),
      'total', (SELECT n FROM counted),
      'limit', v_limit, 'offset', v_offset)
  );
END $$;
