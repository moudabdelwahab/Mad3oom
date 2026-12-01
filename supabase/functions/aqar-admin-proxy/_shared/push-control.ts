// =============================================================================
// _shared/push-control.ts — أفعال لوحة تحكم إشعارات الدفع (2026-12-01)
// =============================================================================
// خمسة أفعال خلف حارس `requireMad3oomAdmin` في index.ts — بلا نموذج
// صلاحيات جديد — لكن باختلاف مقصود عن أفعال v2: **لا `platform_user_id`
// في الجسم إطلاقًا**. المالك هنا هو مالك الجلسة نفسها: المنادي أدمن
// مدعوم (محمود)، فيُترجَم `ctx.userId` (مدعوم) إلى مالك عقار عبر
// `aqar.platform_identities` — كما تفعل v2 مع `platform_user_id`
// المُمرَّر — إلا أن المعرّف هنا يأتي من الجلسة لا من المتصفح، فلا
// يملك المنادي انتحال مالك آخر بتمرير معرّف في الجسم. بلا ربط ⇒ 400
// `owner_not_linked` (لا قراءة ولا كتابة).
//
// نطاق كل فعل:
//   • `get_notification_overview` — قراءة إدارية واسعة (لوحة محمود
//     لكل الملاك): التفضيلات وآخر إرسال لكل حدث وإعدادات الأتمتة
//     **للمالك صاحب الجلسة** (التوجّل يخصّ جهازه هو)؛ وقوائم القواعد
//     و`recent_push` و`recent_outbox` **لكل الملاك** (مع `owner_id`
//     في كل صفّ، فيعزوها العرض)؛ والجمهور اتحاد الملاك من ثلاثة
//     مصادر (انظر `mergeAudienceIds`).
//   • `send_custom_push` — تمرير فقط إلى `whatsapp-dispatch` (لا
//     إرسال هنا ولا نسخ لمنطق الإرسال): العنوان/النصّ والتحقق منهما
//     مرآة عقد الـ dispatch؛ والردّ يُمرَّر **كما هو** (الحالة
//     والجسم) — ومنه 429 `rate_limited` — بلا تغليف ولا إعادة صياغة.
//   • `set_push_preference` / `set_rule_enabled` /
//     `set_automation_settings` — كتابة على صفوف مالك الجلسة وحده؛
//     `set_rule_enabled` يرفض 403 قاعدةً تخصّ مالكًا آخر (لا صمتًا).
//
// انحراف موثّق واحد عن نصّ المهمة: `sender_owner_id` المُمرَّر إلى
// الـ dispatch هو **مالك عقار المحلول من الجلسة** (577a8785… لمحمود)
// لا `sub` الخام للـ JWT (dcd13822… — معرّف مدعوم). الـ `sub` الخام
// ليس معرّف `auth.users` على مشروع عقار، فلا يصلح `owner_id` في
// `push_notifications_log` (مفتاح خارجي) ولا يُطابِق
// `push_tokens.owner_id` — والـ dispatch يعدّ الحصة ويحلّ المستلمين
// في نطاق معرّفات عقار. إن قرر المنسّق غير ذلك فهو سطر واحد هنا.
// (تحقّق حيّ 2026-12-01: `platform_identities` تحمل الصفّين، و
// `app_access` تحمل المالكين أنفسهما — لا مالك جديد منه.)
//
// حدود:
//   • لا `national_id` ولا هواتف ولا `payload` خام يصل المتصفح —
//     آخر إرسال يُسجَّل حالته ووقته فقط، و`recent_outbox` يخرج
//     المستلم مقنَّعًا كما في `outbox` (آخر 4 أرقام)، وأخطاؤه
//     منظَّفة بـ `scrubErrorText`.
//   • عنوان/نصّ الإشعار المخصص من كتابة الأدمن نفسه، فيُرجَعان في
//     `recent_push` كما هما؛ التدقيق لا يسجّل نصّ الرسالة (عدد
//     المستلمين والمرسَل/الفاشل فقط).
//   • `custom_push` حدث قابل للتفضيل منذ ترحيل
//     `20261201120000_custom_push_event.sql` (يُطبَّق حيًا قبل نشر
//     البروكسي — ترتيب النشر: الترحيل ← الـ dispatch ← البروكسي).
// =============================================================================
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { dispatchCallConfig, writeAudit, type AdminContext } from './guard.ts';
import { ProxyActionError } from './actions.ts';
import { resolveAqarOwnerId } from './settings.ts';
import {
  buildAudienceRow,
  buildPushEventRows,
  DIGEST_SCHEDULE,
  DIGEST_TIMEZONE,
  displayValue,
  maskRecipientFromPayload,
  mergeAudienceIds,
  scrubErrorText,
  templateSnippet,
  validateAutomationSettingsPatch,
  validateCustomPush,
  validatePushPreference,
  type PushEventLastSent,
} from './pure.ts';

type Row = Record<string, unknown>;

export interface PushControlDeps {
  aqar: SupabaseClient<any, 'aqar', any>;
  ctx: AdminContext;
  /** مالك عقار المحلول من جلسة المنادي — يُحلّ في index.ts قبل النداء. */
  ownerId: string;
  body: Row;
  /** حقن fetch للاختبار فقط — الإنتاج يستخدم fetch العام. */
  fetchImpl?: typeof fetch;
  /** حقن إعدادات الـ dispatch للاختبار فقط — الإنتاج يقرؤها من بيئة الدالة. */
  dispatchConfig?: { url: string; secret: string; anonKey: string } | null;
}

export interface PushControlResult {
  status: number;
  body: Record<string, unknown>;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asRows(data: unknown): Row[] {
  return Array.isArray(data) ? (data as Row[]) : [];
}

/**
 * يحلّ مالك عقار الجلسة من `ctx.userId` (مدعوم) عبر
 * `platform_identities` — بلا ربط ⇒ 400 قبل أي قراءة/كتابة.
 */
export async function resolveSessionOwnerId(
  aqar: SupabaseClient<any, 'aqar', any>,
  ctx: AdminContext,
): Promise<string> {
  const ownerId = await resolveAqarOwnerId(aqar, ctx.userId);
  if (!ownerId) {
    throw new ProxyActionError(
      'owner_not_linked',
      400,
      'حساب الأدمن غير مربوط بتطبيق عقار بعد — لا توجد هوية عقار لهذه الجلسة',
    );
  }
  return ownerId;
}

async function auditPushMutation(
  deps: PushControlDeps,
  action: string,
  target: Record<string, unknown>,
): Promise<void> {
  await writeAudit({
    actor_user_id: deps.ctx.userId,
    actor_email: deps.ctx.email,
    target_user_id: deps.ctx.userId,
    action,
    new_state: target,
    outcome: 'success',
  });
}

// ─── get_notification_overview ───────────────────────────────────────────

async function getNotificationOverview(deps: PushControlDeps): Promise<PushControlResult> {
  const { aqar, ownerId } = deps;

  const [
    prefsRes,
    ownerLogRes,
    settingsRes,
    rulesRes,
    tokensRes,
    settingsOwnersRes,
    accessRes,
    profilesRes,
    recentPushRes,
    recentOutboxRes,
  ] = await Promise.all([
    aqar.from('notification_preferences').select('event, enabled').eq('owner_id', ownerId),
    aqar
      .from('push_notifications_log')
      .select('event, status, created_at')
      .eq('owner_id', ownerId)
      .order('created_at', { ascending: false })
      .limit(200),
    aqar
      .from('automation_settings')
      .select('reminder_time, timezone, quiet_hours_start, quiet_hours_end, monthly_reminder_cap')
      .eq('owner_id', ownerId)
      .maybeSingle(),
    aqar
      .from('automation_rules')
      .select('id, owner_id, name, event, enabled, message_template')
      .order('created_at', { ascending: true })
      .limit(1000),
    aqar
      .from('push_tokens')
      .select('owner_id, device_label, last_seen_at, is_active')
      .order('last_seen_at', { ascending: false })
      .limit(1000),
    aqar.from('automation_settings').select('owner_id'),
    aqar.from('app_access').select('user_id').eq('is_enabled', true),
    aqar.from('owner_profiles').select('owner_id, display_name'),
    aqar
      .from('push_notifications_log')
      .select('id, owner_id, event, title, body, status, error, created_at')
      .order('created_at', { ascending: false })
      .limit(10),
    aqar
      .from('automation_outbox')
      .select('id, owner_id, event, status, attempts, last_error, created_at, processed_at, payload')
      .order('created_at', { ascending: false })
      .limit(10),
  ]);

  const failed = [
    prefsRes,
    ownerLogRes,
    settingsRes,
    rulesRes,
    tokensRes,
    settingsOwnersRes,
    accessRes,
    profilesRes,
    recentPushRes,
    recentOutboxRes,
  ].find((r) => (r as { error?: unknown }).error);
  if (failed) {
    throw new ProxyActionError('overview_read_failed', 500, 'تعذّرت قراءة لوحة الإشعارات');
  }

  // آخر إرسال/حالة لكل حدث — من سجلّ مالك الجلسة (الأحدث أولًا،
  // فيُؤخذ أول ظهور لكل حدث). القواعد مكررة بالاسم عمدًا — لا دمج.
  const lastByEvent: Record<string, PushEventLastSent> = {};
  for (const row of asRows(ownerLogRes.data)) {
    const event = str(row.event);
    if (event && !lastByEvent[event]) {
      lastByEvent[event] = {
        last_sent_at: row.created_at ? str(row.created_at) : null,
        last_status: row.status ? str(row.status) : null,
      };
    }
  }
  const prefs = asRows(prefsRes.data).map((p) => ({ event: p.event, enabled: p.enabled }));
  const pushEvents = buildPushEventRows(prefs, lastByEvent);

  const digestPref = prefs.find((p) => str(p.event) === 'morning_digest');
  const digestEnabled = digestPref ? digestPref.enabled === true : true;
  const digestLast = asRows(ownerLogRes.data).find(
    (r) => str(r.event) === 'morning_digest' && str(r.status) === 'sent',
  );
  const digest = {
    schedule: DIGEST_SCHEDULE,
    timezone: DIGEST_TIMEZONE,
    enabled: digestEnabled,
    last_sent_at: digestLast?.created_at ? str(digestLast.created_at) : null,
  };

  const settingsRow = (settingsRes.data ?? null) as Row | null;
  const settings = {
    quiet_hours_start: settingsRow?.quiet_hours_start != null ? str(settingsRow.quiet_hours_start) : null,
    quiet_hours_end: settingsRow?.quiet_hours_end != null ? str(settingsRow.quiet_hours_end) : null,
    monthly_reminder_cap:
      typeof settingsRow?.monthly_reminder_cap === 'number' ? settingsRow.monthly_reminder_cap : null,
    reminder_time: settingsRow?.reminder_time != null ? str(settingsRow.reminder_time) : null,
    timezone: settingsRow?.timezone != null ? str(settingsRow.timezone) : null,
  };

  const whatsappRules = asRows(rulesRes.data).map((r) => ({
    rule_id: str(r.id),
    // حقل زائد عن عقد المهمة عمدًا: القواعد لكل الملاك، فيحتاج العرض
    // أن يعرف مالك كل قاعدة (التبديل مرفوض 403 لغير مالك الجلسة).
    owner_id: str(r.owner_id),
    name: displayValue(r.name),
    event: displayValue(r.event),
    template_snippet: templateSnippet(r.message_template),
    enabled: r.enabled === true,
  }));

  // الجمهور: اتحاد مالكي التوكنات + إعدادات الأتمتة + app_access
  // المفعَّل (حيًّا: المالكان أنفسهما في المصادر الثلاثة — لا جديد من
  // app_access؛ يبقى المصدر الثالث لأن مالكًا مفعَّلًا بلا توكن ولا
  // إعدادات يستحق الظهور في اللوحة).
  const tokenRows = asRows(tokensRes.data);
  const audienceIds = mergeAudienceIds(
    tokenRows.map((t) => str(t.owner_id)),
    asRows(settingsOwnersRes.data).map((r) => str(r.owner_id)),
    asRows(accessRes.data).map((r) => str(r.user_id)),
  );
  const profilesByOwner = new Map(
    asRows(profilesRes.data).map((p) => [str(p.owner_id), str(p.display_name) || null]),
  );
  const devicesByOwner = new Map<string, Array<{ device_label: string | null; last_seen_at: string | null; is_active: boolean }>>();
  for (const t of tokenRows) {
    const oid = str(t.owner_id);
    if (!oid) continue;
    if (!devicesByOwner.has(oid)) devicesByOwner.set(oid, []);
    devicesByOwner.get(oid)!.push({
      device_label: t.device_label != null ? str(t.device_label) : null,
      last_seen_at: t.last_seen_at != null ? str(t.last_seen_at) : null,
      is_active: t.is_active === true,
    });
  }
  // البريد من auth.users عبر Admin API بمفتاح الخدمة (لا PostgREST
  // هنا — auth مخطط آخر)؛ فشل بريد مالك لا يُسقط اللوحة كلها.
  const emails = new Map<string, string | null>();
  await Promise.all(
    audienceIds.map(async (oid) => {
      try {
        const { data } = await aqar.auth.admin.getUserById(oid);
        const email = (data?.user as Row | null)?.email;
        emails.set(oid, typeof email === 'string' ? email : null);
      } catch {
        emails.set(oid, null);
      }
    }),
  );
  const audience = audienceIds.map((oid) =>
    buildAudienceRow({
      owner_id: oid,
      display_name: profilesByOwner.get(oid) ?? null,
      email: emails.get(oid) ?? null,
      devices: devicesByOwner.get(oid) ?? [],
    }),
  );

  const recentPush = asRows(recentPushRes.data).map((r) => ({
    id: str(r.id),
    owner_id: str(r.owner_id),
    event: displayValue(r.event),
    title: str(r.title),
    body: str(r.body),
    status: displayValue(r.status),
    error: scrubErrorText(r.error) || null,
    created_at: r.created_at ? str(r.created_at) : null,
  }));

  const recentOutbox = asRows(recentOutboxRes.data).map((r) => ({
    id: str(r.id),
    owner_id: str(r.owner_id),
    event: displayValue(r.event),
    recipient_masked: maskRecipientFromPayload(r.payload),
    status: displayValue(r.status),
    attempts: typeof r.attempts === 'number' ? r.attempts : 0,
    created_at: r.created_at ? str(r.created_at) : null,
    processed_at: r.processed_at ? str(r.processed_at) : null,
    last_error: scrubErrorText(r.last_error) || null,
  }));

  return {
    status: 200,
    body: {
      push_events: pushEvents,
      whatsapp_rules: whatsappRules,
      digest,
      settings,
      audience,
      recent_push: recentPush,
      recent_outbox: recentOutbox,
    },
  };
}

// ─── send_custom_push (تمرير فقط — لا إرسال هنا) ─────────────────────────

async function sendCustomPush(deps: PushControlDeps): Promise<PushControlResult> {
  const check = validateCustomPush(deps.body);
  if (!check.ok) {
    throw new ProxyActionError('validation', 400, check.errors.join(' — '));
  }
  const cfg = deps.dispatchConfig !== undefined ? deps.dispatchConfig : dispatchCallConfig();
  if (!cfg) {
    throw new ProxyActionError(
      'dispatch_not_configured',
      503,
      'إعدادات الإرسال غير مكتملة (DISPATCH_SECRET أو AQAR_ANON_KEY)',
    );
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(cfg.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.anonKey}`,
        'x-dispatch-secret': cfg.secret,
      },
      body: JSON.stringify({
        action: 'send_custom_push',
        sender_owner_id: deps.ownerId,
        owner_id: check.owner_id,
        title: check.title,
        body: check.body,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ProxyActionError('dispatch_unreachable', 502, 'تعذّر الاتصال بخدمة الإرسال');
  }
  const payload = (await res.json().catch(() => null)) as Row | null;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ProxyActionError('dispatch_bad_response', 502, 'ردّ خدمة الإرسال غير صالح');
  }
  // يُمرَّر الردّ كما هو — الحالة والجسم — ومنه 429 rate_limited.
  if (res.ok && payload.ok === true) {
    const recipients = Array.isArray(payload.recipients) ? payload.recipients : [];
    await auditPushMutation(deps, 'aqar.push.custom_sent', {
      target_owner_id: check.owner_id,
      sent: typeof payload.sent === 'number' ? payload.sent : null,
      failed: typeof payload.failed === 'number' ? payload.failed : null,
      recipients_count: recipients.length,
    });
  }
  return { status: res.status, body: payload };
}

// ─── set_push_preference ─────────────────────────────────────────────────

async function setPushPreference(deps: PushControlDeps): Promise<PushControlResult> {
  const { aqar, ownerId } = deps;
  const check = validatePushPreference(deps.body);
  if (!check.ok) {
    throw new ProxyActionError('validation', 400, check.errors.join(' — '));
  }
  const { error } = await aqar
    .from('notification_preferences')
    .upsert(
      { owner_id: ownerId, event: check.event, enabled: check.enabled },
      { onConflict: 'owner_id,event' },
    );
  if (error) {
    throw new ProxyActionError('preference_save_failed', 500, 'تعذّر حفظ التفضيل');
  }
  await auditPushMutation(deps, 'aqar.push.preference_updated', {
    event: check.event,
    enabled: check.enabled,
  });
  return { status: 200, body: { event: check.event, enabled: check.enabled } };
}

// ─── set_rule_enabled ────────────────────────────────────────────────────

async function setRuleEnabled(deps: PushControlDeps): Promise<PushControlResult> {
  const { aqar, ownerId } = deps;
  const ruleId = str(deps.body.rule_id).trim();
  if (!ruleId) {
    throw new ProxyActionError('validation', 400, 'معرّف القاعدة مفقود');
  }
  if (typeof deps.body.enabled !== 'boolean') {
    throw new ProxyActionError('validation', 400, 'حقل التفعيل يجب أن يكون صحيحًا أو خاطئًا');
  }
  const enabled = deps.body.enabled;
  const { data, error } = await aqar
    .from('automation_rules')
    .select('id, owner_id, name, event, enabled')
    .eq('id', ruleId)
    .maybeSingle();
  if (error) {
    throw new ProxyActionError('rule_lookup_failed', 500, 'تعذّرت قراءة القاعدة');
  }
  if (!data) {
    throw new ProxyActionError('rule_not_found', 404, 'القاعدة غير موجودة');
  }
  const row = data as Row;
  if (str(row.owner_id) !== ownerId) {
    throw new ProxyActionError(
      'rule_not_owned',
      403,
      'القاعدة تخص مالكًا آخر — لا يمكن تعديلها من هذه الجلسة',
    );
  }
  const { error: updErr } = await aqar
    .from('automation_rules')
    .update({ enabled })
    .eq('id', ruleId)
    .eq('owner_id', ownerId);
  if (updErr) {
    throw new ProxyActionError('rule_update_failed', 500, 'تعذّر حفظ حالة القاعدة');
  }
  await auditPushMutation(deps, 'aqar.push.rule_updated', {
    rule_id: ruleId,
    event: str(row.event),
    enabled,
  });
  return {
    status: 200,
    body: {
      rule_id: ruleId,
      name: displayValue(row.name),
      event: displayValue(row.event),
      enabled,
    },
  };
}

// ─── set_automation_settings ─────────────────────────────────────────────

async function setAutomationSettings(deps: PushControlDeps): Promise<PushControlResult> {
  const { aqar, ownerId } = deps;
  const patch = deps.body;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ProxyActionError('validation', 400, 'بيانات الإعدادات مفقودة');
  }
  const { data: existing, error: readErr } = await aqar
    .from('automation_settings')
    .select('reminder_time, timezone, quiet_hours_start, quiet_hours_end, monthly_reminder_cap')
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (readErr) {
    throw new ProxyActionError('automation_settings_read_failed', 500, 'تعذّرت قراءة إعدادات الأتمتة');
  }
  const check = validateAutomationSettingsPatch(patch, (existing ?? {}) as Row);
  if (!check.ok) {
    throw new ProxyActionError('validation', 400, check.errors.join(' — '));
  }
  const update: Row = {};
  if (patch.quiet_hours_start !== undefined) update.quiet_hours_start = check.values.quiet_hours_start;
  if (patch.quiet_hours_end !== undefined) update.quiet_hours_end = check.values.quiet_hours_end;
  if (patch.monthly_reminder_cap !== undefined) update.monthly_reminder_cap = check.values.monthly_reminder_cap;
  if (patch.reminder_time !== undefined) update.reminder_time = check.values.reminder_time;
  if (Object.keys(update).length === 0) {
    throw new ProxyActionError('validation', 400, 'لا توجد حقول صالحة للحفظ');
  }
  const { data, error } = await aqar
    .from('automation_settings')
    .upsert({ owner_id: ownerId, ...update }, { onConflict: 'owner_id' })
    .select('quiet_hours_start, quiet_hours_end, monthly_reminder_cap, reminder_time, timezone')
    .single();
  if (error || !data) {
    throw new ProxyActionError('automation_settings_save_failed', 500, 'تعذّر حفظ إعدادات الأتمتة');
  }
  const row = data as Row;
  await auditPushMutation(deps, 'aqar.push.automation_settings_updated', {
    quiet_hours_start: row.quiet_hours_start ?? null,
    quiet_hours_end: row.quiet_hours_end ?? null,
    monthly_reminder_cap: row.monthly_reminder_cap ?? null,
    reminder_time: row.reminder_time ?? null,
  });
  return {
    status: 200,
    body: {
      quiet_hours_start: row.quiet_hours_start != null ? str(row.quiet_hours_start) : null,
      quiet_hours_end: row.quiet_hours_end != null ? str(row.quiet_hours_end) : null,
      monthly_reminder_cap: typeof row.monthly_reminder_cap === 'number' ? row.monthly_reminder_cap : null,
      reminder_time: row.reminder_time != null ? str(row.reminder_time) : null,
      timezone: row.timezone != null ? str(row.timezone) : null,
    },
  };
}

// ─── الموجه ─────────────────────────────────────────────────────────────

export const PUSH_CONTROL_ACTIONS = new Set([
  'get_notification_overview',
  'send_custom_push',
  'set_push_preference',
  'set_rule_enabled',
  'set_automation_settings',
]);

export async function runPushControlAction(
  action: string,
  deps: PushControlDeps,
): Promise<PushControlResult> {
  switch (action) {
    case 'get_notification_overview':
      return getNotificationOverview(deps);
    case 'send_custom_push':
      return sendCustomPush(deps);
    case 'set_push_preference':
      return setPushPreference(deps);
    case 'set_rule_enabled':
      return setRuleEnabled(deps);
    case 'set_automation_settings':
      return setAutomationSettings(deps);
    default:
      throw new ProxyActionError('unknown_action', 404, 'فعل غير معروف');
  }
}
