# mailbox-api

واجهة صندوق الموظف (لوحة، قائمة، قراءة، إرسال، تغيير كلمة المرور، خروج،
تنزيل مرفق).

## التفويض

كل طلب برأس `Authorization: Bearer <session_token>` (رمز الجلسة من
`mailbox-login` / `mailbox-invite-accept`) — يُهشّ SHA-256 ثم
`employee_mailbox_validate_session`؛ غير صالح ← 401 `invalid_session`.
كل إجراء مقيَّد بخادم الطرف ببريد الجلسة وحده؛ لا بريد يؤخذ من جسم
العميل أبدًا.

## الإجراءات (POST `{action, ...}`)

| action | الحمولة | النجاح |
|---|---|---|
| `dashboard` | `{}` | `{success, unread, inbox_total, sent_total, spam_total, spam_unread, starred_total, starred_unread, low_priority_total, low_priority_unread, archive_total, archive_unread, snoozed_total, snoozed_unread, trash_total, trash_unread, needs_reply_total, needs_reply_unread, received_today, replied_today, avg_reply_minutes, follow_ups:[{thread_key,other_party,subject,days_waiting,last_outbound_at}], categories:[{id,name,color,total,unread}], recent:[…]}` — العدّادات من `employee_mailbox_counts` (السبام والأرشيف مستثنيان من الوارد)؛ إحصاءات اليوم بتوقيت القاهرة |
| `list` | `{folder:'inbox'│'sent'│'spam'│'starred'│'low_priority'│'category'│'archive'│'snoozed'│'trash'│'needs_reply', category_id?, query?, unread_only?, starred_only?, has_attachment?, sender?, date_from?, date_to?, sort:'newest'│'oldest', new_replies_only?, needs_reply_only?, limit?, offset?}` | `{success, threads:[{thread_key, subject, other_party, count, unread_count, has_new_reply, latest:{…, has_attachments, is_spam, is_starred, is_low_priority, is_archived, category_id, category_name, category_color}}], total, limit, offset}` — صف لكل محادثة (موضوع مطبَّع + طرف آخر)؛ بحث خادم الطرف في الموضوع والمرسل والمستلم و`text_body`؛ `html_body` لا يُبحَث. `direction` القديم (`inbound`/`outbound`) يُترجَم لمجلد `inbox`/`sent` |
| `thread` | `{message_id}` | `{success, thread_key, subject, other_party, messages:[{…كاملة مع التسميات…}]}` — زمنيًا (الأقدم أولًا) + تعليم وارد المحادثة كمقروء؛ غير المملوك ← 404 |
| `read` | `{id}` | `{success, email:{…}, label:{is_spam,is_starred,is_low_priority,is_archived,category_id,snoozed_until,needs_reply,is_trashed,internal_note,is_pinned,is_phishing_reported,ticket_id,opened_at}}` — الوارد غير المقروء يُعلَّم مقروءًا؛ غير المملوك ← 404؛ `opened_at` أول فتح للصادر (Resend) أو null |
| `list_categories` | `{}` | `{success, categories:[{id,name,color,created_at}]}` |
| `create_category` | `{name, color}` | `{success, category:{…}}` — مكرر ← 409 `already_exists`؛ التصنيف 21 ← 400 `category_limit` |
| `rename_category` | `{category_id, name}` | `{success, category:{…}}` — غير مملوك ← 404 |
| `delete_category` | `{category_id}` | `{success}` — قواعد التصنيف تُحذف معه، وتسميات رسائله تصير بلا تصنيف |
| `list_rules` | `{}` | `{success, rules:[{id,match_type,match_value,category_id,category_name,category_color,conditions,actions,created_at}]}` |
| `create_rule` | `{match_type:'sender'│'domain', match_value, category_id}` أو متقدمة `{conditions:[{field,op,value}], actions:{category_id?,mark_important?,mark_spam?,mark_low_priority?}}` | `{success, rule:{…}, backfilled:<n>}` — البسيطة تعبّئ الوارد المطابق بلا تصنيف؛ المتقدمة بلا تعبئة رجعية؛ القاعدة تُطبَّق على الوارد الجديد بمشغّل القاعدة لا هنا؛ أول مطابقة تفوز |
| `delete_rule` | `{rule_id}` | `{success}` |
| `set_label` | `{id, is_spam?, is_starred?, is_low_priority?, is_archived?, snoozed_until?, clear_snooze?, needs_reply?, is_trashed?, internal_note?, clear_note?, is_pinned?, category_id?, clear_category?}` | `{success, label:{…}}` — غير مملوك ← 404؛ تصنيف صندوق آخر ← 400 `invalid_category` |
| `bulk_label` | `{message_ids[], bulk_action:'mark_read'│'spam'│'unspam'│'star'│'unstar'│'low_priority'│'clear_low'│'move_to_category'│'archive'│'unarchive'│'snooze'│'unsnooze'│'mark_needs_reply'│'clear_needs_reply'│'trash'│'restore'│'delete_forever'│'pin'│'unpin', category_id?, snoozed_until?}` | `{success, updated:<n>}` — رسائل الآخر تُتجاهَل؛ `mark_read` للوارد المملوك وحده؛ الأرشيف علم لا حذف (يُستثنى من الوارد والعدّادات ويعود بـ `unarchive`)؛ `delete_forever` يحذف صف التسميات وحده ويلزم `is_trashed` |
| `list_drafts` | `{}` | `{success, drafts:[{draft_key,to_email,subject,body,updated_at}]}` — الأحدث أولًا |
| `save_draft` | `{draft_key:'new'│'reply:<message_id>', to_email?, subject?, body?}` | `{success, draft:{…}}` — upsert؛ مفتاح رد لرسالة غير مملوكة ← 400 `invalid_draft_key` |
| `get_draft` | `{draft_key}` | `{success, draft:{…}}` — غير موجود ← 404 |
| `delete_draft` | `{draft_key}` | `{success}` — تُحذف عند الإرسال أو التجاهل الصريح |
| `send` | `{to, cc?, bcc?, subject, text, html?, attachments?:[{filename, content (base64), content_type?}]}` | `{success, id:<resend id>, mailbox_id:<row id>}` — المرسل بريد الجلسة (مع اسم العرض)؛ التوقيع يُلحَق تلقائيًا عند ضبطه؛ المرفقات 5MB لكل ملف و10 كحد أقصى، وتُسجَّل ميتاداتا فقط؛ الإرسال الناجح يمسح «يحتاج رد» في المحادثة؛ فشل المزوّد ← 400 `send_failed` بلا تفصيله |
| `list_templates` | `{}` | `{success, templates:[{id,title,body,created_at,updated_at}]}` |
| `create_template` | `{title, body}` | `{success, template:{…}}` — مكرر ← 409 `already_exists`؛ القالب 21 ← 400 `template_limit` |
| `update_template` | `{template_id, title, body}` | `{success, template:{…}}` |
| `delete_template` | `{template_id}` | `{success}` |
| `get_settings` | `{}` | `{success, settings:{signature,follow_up_days,theme,language,font_size,notify_new_mail,notify_browser,dnd_enabled,dnd_start,dnd_end,confirm_before_send,track_opens,ooo_enabled,ooo_message,ooo_start,ooo_end}}` |
| `set_settings` | `{signature?, follow_up_days?, theme?, language?, font_size?, notify_new_mail?, notify_browser?, dnd_enabled?, dnd_start?, dnd_end?, confirm_before_send?, track_opens?, ooo_enabled?, ooo_message?, ooo_start?, ooo_end?}` | `{success, settings:{…}}` — الحقول الغائبة تُبقَى كما هي؛ `track_opens` يتحكم في العرض فقط (التتبع على مستوى النطاق) |
| `schedule_send` | `{to, cc?, bcc?, subject, text, html?, send_at}` | `{success, scheduled:{id,status:'pending',…}}` — موعد ماضٍ ← 400 `invalid_send_at`؛ الإرسال الفعلي للموزّع `mailbox-scheduled-dispatch` (كل دقيقة، خطوة تطبيق منفصلة) |
| `list_scheduled` | `{}` | `{success, scheduled:[{id,to_email,subject,send_at,status,created_at,sent_at,error_message}]}` |
| `cancel_scheduled` | `{scheduled_id}` | `{success, status:'cancelled'}` — غير `pending` ← 400 `not_pending` |
| `suggest_recipients` | `{prefix}` | `{success, suggestions:[{email,count}]}` — من سجل الإرسال الخاص وحده (to فقط)؛ حرفان على الأقل |
| `list_mailbox_addresses` | `{}` | `{success, addresses:[{email,display_name}]}` — الصناديق النشطة (بلا كلمات مرور أو جلسات) |
| `convert_to_ticket` | `{id}` | `{success, ticket_id, already:false}` — مالك التذكرة `created_by` الصندوق، و`scope='mad3oom_support'`، و`source='employee_mailbox'`؛ تكرار التحويل يعيد التذكرة نفسها (`already:true`)؛ بلا مالك ← 400 `no_ticket_owner` |
| `get_follow_ups` | `{}` | `{success, follow_ups:[{thread_key,other_party,subject,days_waiting,last_outbound_at}]}` — صادر بلا رد وارد وعمره ≥ `follow_up_days` (افتراضي 3) |
| `forward` | `{id, to, note?}` | `{success, id:<resend id>, mailbox_id:<row id>}` — المستلم صندوق نشط أو `support@mad3oom.com` فقط؛ الملاحظة فوق الأصل المقتبس؛ يُسجَّل صادرًا |
| `list_blocklist` | `{}` | `{success, blocklist:[{id,sender,created_at}]}` |
| `add_blocklist` | `{sender}` | `{success, blocklist:{…}}` — مكرر ← 409 `already_exists`؛ الحظر يتغلّب على القواعد (سبام فقط، بلا تصنيف) |
| `remove_blocklist` | `{blocklist_id}` | `{success}` |
| `list_vip_senders` | `{}` | `{success, vip_senders:[{id,sender,created_at}]}` |
| `add_vip_sender` | `{sender}` | `{success, vip_sender:{…}}` — مكرر ← 409 `already_exists`؛ VIP يُنجَّم عند الوصول ويُخطَر حتى في DND |
| `remove_vip_sender` | `{vip_id}` | `{success}` |
| `report_phishing` | `{id}` | `{success, reported:true, already?}` — يعلّم سبامًا وتصيّدًا ويسجّل صف البلاغ؛ مكرر يعيد `already:true` |
| `totp_setup` | `{}` | `{success, otpauth_url}` — سر جديد 20 بايت base32 يُخزَّن (مغلق)؛ الرابط يُعرَض كرمز QR؛ السر نفسه لا يُعاد خامًا |
| `totp_confirm` | `{code}` | `{success, enabled:true}` — رمز خاطئ ← 400 `invalid_code` |
| `totp_disable` | `{}` | `{success, enabled:false}` |
| `list_sessions` | `{}` | `{success, sessions:[{id,created_at,last_used_at,expires_at,is_current}]}` — بلا جهاز/IP (الجدول الأساسي بلا هذين العمودين) |
| `revoke_session` | `{session_id}` | `{success}` — غير مملوك ← 404 |
| `revoke_all_sessions` | `{}` | `{success, revoked:<n>}` — تسجيل خروج في كل مكان (تشمل الجلسة الحالية) |
| `list_saved_searches` | `{}` | `{success, saved_searches:[{id,name,query,created_at}]}` |
| `create_saved_search` | `{name, query:{…}}` | `{success, saved_search:{…}}` — مكرر ← 409 `already_exists` |
| `delete_saved_search` | `{saved_search_id}` | `{success}` |
| `export_mailbox` | `{}` | `{success, messages:[…], labels:[…], count, capped}` — حد 1000 صف؛ تنزيل JSON من الواجهة |
| `change_password` | `{current_password, new_password}` | `{success}` — خاطئة ← 401؛ نفس الحالية ← 400 `same_password`؛ ضعيفة ← 400 `weak_password` |
| `logout` | `{}` | `{success}` |
| `download_attachment` | `{provider_message_id, attachment_id}` | `{success, download_url, filename, expires_at}` — غير المملوك/غير الموجود ← 404 |

## النشر

**`verify_jwt=false` عند النشر** — التفويض جلسة موظف لا JWT من Supabase
Auth:

```bash
supabase functions deploy mailbox-api --project-ref srnelrdpqkcntbgudyto --no-verify-jwt
```

الإرسال عبر Resend (`RESEND_API_KEY`) بمفتاح عدم تكرار؛ رابط المرفق من
نقطة نهاية Resend نفسها التي يستعملها `get-attachment-url`. المنطق في
`handler.js` (مُختبَر في `tests/employee-mailbox.test.mjs`)؛ الترحيل
`migrations/20261206150000_employee_mailbox.sql` + ترقية التصنيفات
والقواعد والتسميات `migrations/20261207030000_employee_mailbox_upgrade.sql`
(التصنيفات والقواعد والتسميات لكل صندوق بريد على حدة؛ قواعد المرسل
يطبّقها مشغّل `AFTER INSERT` على `mailbox_emails` عند الوصول — لا
الواجهة ولا هذه الدالة — فيعمل حتى والموظف غير متصل؛ والحظر قبل
القواعد، وVIP ينجّم، وOOO يُعلَّم `ooo_pending` للموزّع).

الإرسال المجدول وردود OOO وتطهير السلة ليست هنا — في
`mailbox-scheduled-dispatch` (مهمة كل دقيقة، خطوة تطبيق منفصلة).
إيصالات الفتح في `mailbox-open-webhook` (حدث Resend `email.opened`).
