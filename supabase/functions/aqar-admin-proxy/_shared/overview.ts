// =============================================================================
// _shared/overview.ts — تجميع ردّ `overview` للبروكسي
// =============================================================================
// **قراءة بحتة.** لا INSERT ولا UPDATE ولا DELETE ولا استدعاء دالة تغيّر
// حالة — باستثناء قراءة عدّادات. وكل رقم مشتقّ من بيانات قائمة فعلًا —
// لا رقم مخترَع، ولا 🟢 افتراضية حيث لا قياس.
//
// الشكل متوافق مع admin-api في ريبو التطبيق (`_shared/overview.ts`):
// الحقول `system_status` / `services` / `rates` / `tables` / `users` /
// `access` / `transfers` / `watch_sources` / `whatsapp` / `send_mode` /
// `automations` بأسمائها كما هي — لا تُغيَّر. الامتدادات فوقه (الصفحة
// تتوقعها، وadmin-api يعيد عدّادات لا صفوفًا):
//   • `customers[]`: بلوك لكل مالك عقار (شقق/مستأجرون/مدفوعات/صحّة).
//   • `consumption`: مجمّعات 30 يومًا لكل قناة + إجماليات.
//   • `billing`: إدخال فوترة لكل قناة (وضع + وسيلة دفع Meta + المتبقي).
//   • `health`: مؤشر صحة الـ dispatch الحي (الحالة الصريحة + عمق
//     الطابور، آخر إرسال ناجح، آخر خطأ مختصر ومنظَّف، مرسل/متخطّى/
//     فاشل آخر 30 يومًا، الشقق المستحقة، كلها مدفوعة؟، تاريخ
//     الاستحقاق القادم) — كل قيمة متعذّرة ⇒ null مع سبب صريح في
//     `health.notes`. الخريطة: أخضر فقط عند مرسل 30 يومًا بلا فشل؛
//     أصفر «انتباه» عند 0 مرسل بلا فشل ولا عالق (الصفحة تميّز «لا
//     شيء مستحق» من due_apartments)؛ أحمر عند فشل أو عالق > 24
//     ساعة؛ unknown عند تعذّر قراءة أساسية.
//
// قواعد التقنيع (إلزامية — الحمولات الخام لا تصل المتصفح أبدًا):
//   • هواتف المستأجرين آخر 4 أرقام فقط (`maskPhone`)؛ `national_id`
//     لا يُقرأ أصلًا ولا يُرجَع.
//   • `automation_outbox.payload` يحوي هواتف وأرقامًا وطنية كاملة بنصّ
//     صريح — يُقرأ منه العدد والحالة فقط، ولا يُرجَع أي حقل منه.
//   • `automation_logs.request_payload` يُقرأ منه حقل `channel` فقط
//     لتجميع الاستهلاك، ثم يُسقَط.
//   • `mad3oom_credentials.api_key_ciphertext` لا يُقرأ أصلًا؛ الاعتماد
//     يُلخَّص عدّادًا وحالة فقط.
//   • قنوات واتساب مقنّعة (آخر 4 محارف) كما في admin-api.
//
// ملاحظات صدق موثّقة هنا لا في الصفحة:
//   • `free_remaining` حدّ أعلى مشتقّ من سجلات إرسال عقار وحدها (مرسَل
//     هذا الشهر عبر الـ dispatch) — لا عدّاد ميتا نفسه؛ إرسالات يدوية
//     أو مسارات أخرى من نفس الرقم لا تظهر فيه.
//   • وسيلة دفع Meta تُفحَص باستدعاء `validate-meta-billing` بتوكن
//     المنادي نفسه — والدالة تفحص تكاملات صاحب التوكن، فقناة يملكها
//     مستخدم آخر تُرجَع `unknown` (لا يمكن فحصها بتوكن الأدمن).
//   • مهمة cron تُقرأ بمحاولة من مخطط `cron` (غير مكشوف افتراضيًا في
//     PostgREST) — فإن تعذّرت فالقيمة null وتتسامح الصفحة مع غيابها.
// =============================================================================
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  cairoToday,
  dispatchHealthStatus,
  displayValue,
  failureRateStatus,
  freshnessStatus,
  maskIdentifier,
  maskPhone,
  metaPaymentMethodFromBillingCheck,
  normalizeMetaPaymentMethod,
  resolveBillingMode,
  safeRate,
  scrubErrorText,
  sendModeStatus,
  worstStatus,
  type HealthStatus,
} from './pure.ts';

const MONITORED_TABLES = [
  'apartments',
  'tenants',
  'automation_rules',
  'automation_outbox',
  'automation_logs',
  'whatsapp_channels',
  'payment_records',
  'payment_watch_sources',
  'app_access',
] as const;

const LOGS_WINDOW_DAYS = 30;
const LOGS_FETCH_LIMIT = 2000;
const BILLING_CHECK_TIMEOUT_MS = 10_000;

type Row = Record<string, unknown>;

function asRows(data: unknown): Row[] {
  return Array.isArray(data) ? (data as Row[]) : [];
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

async function countOf(db: SupabaseClient<any, any, any>, table: string): Promise<number | null> {
  const { count, error } = await db.from(table).select('*', { count: 'exact', head: true });
  if (error) return null;
  return count ?? 0;
}

async function countWhere(
  db: SupabaseClient<any, any, any>,
  table: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  apply: (q: any) => any,
): Promise<number | null> {
  const { count, error } = await apply(db.from(table).select('*', { count: 'exact', head: true }));
  if (error) return null;
  return count ?? 0;
}

function startOfTodayIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

function startOfMonthIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/** تاريخ الاستحقاق القادم من `due_day` (1–31) — بصيغة YYYY-MM-DD أو null. */
export function nextDueIso(dueDay: unknown, now: Date = new Date()): string | null {
  const d = typeof dueDay === 'number' ? dueDay : Number(dueDay);
  if (!Number.isFinite(d) || d < 1 || d > 31) return null;
  const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  let target = new Date(Date.UTC(y, m, Math.min(d, daysIn(y, m))));
  if (target.getTime() < Date.UTC(y, m, now.getUTCDate())) {
    const nm = m + 1;
    const ny = y + Math.floor(nm / 12);
    const nmm = nm % 12;
    target = new Date(Date.UTC(ny, nmm, Math.min(d, daysIn(ny, nmm))));
  }
  return target.toISOString().slice(0, 10);
}

interface BillingCheck {
  meta_payment_method: string;
  eligible: boolean | null;
  reason: string | null;
}

/**
 * يفحص وسيلة دفع Meta لقناة عبر `validate-meta-billing` الحية بتوكن
 * المنادي نفسه. أي تعذّر ⇒ `unknown` مع سبب موثق — لا تُخترَع الحالة.
 */
async function checkMetaBilling(
  mad3oomUrl: string,
  callerToken: string,
  phoneNumberId: string,
): Promise<BillingCheck> {
  const unknown = (reason: string): BillingCheck => ({
    meta_payment_method: 'unknown',
    eligible: null,
    reason,
  });
  try {
    const res = await fetch(`${mad3oomUrl}/functions/v1/validate-meta-billing`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${callerToken}`,
      },
      body: JSON.stringify({ phone_number_id: phoneNumberId }),
      signal: AbortSignal.timeout(BILLING_CHECK_TIMEOUT_MS),
    });
    const body = await res.json().catch(() => null) as Row | null;
    if (!res.ok || !body || typeof body !== 'object') {
      if (res.status === 404) return unknown('القناة ليست من حساب المنادي — لا يمكن فحصها بتوكنه');
      return unknown(`تعذّر فحص Meta (HTTP ${res.status})`);
    }
    const checks = (body.checks ?? {}) as Row;
    return {
      meta_payment_method: normalizeMetaPaymentMethod(
        metaPaymentMethodFromBillingCheck({
          hasPaymentMethod: typeof checks.hasPaymentMethod === 'boolean'
            ? checks.hasPaymentMethod
            : null,
        }),
      ),
      eligible: typeof body.eligible === 'boolean' ? body.eligible : null,
      reason: typeof body.reason === 'string' && body.reason ? body.reason : null,
    };
  } catch (err) {
    console.error('aqar-admin-proxy: تعذّر استدعاء validate-meta-billing:', err instanceof Error ? err.message : String(err));
    return unknown('تعذّر الاتصال بفحص Meta');
  }
}

export interface OverviewDeps {
  /** عميل خدمة عقار (مخطط `aqar`) — بعد التفويض فقط. */
  aqar: SupabaseClient<any, 'aqar', any>;
  /** عميل خدمة مدعوم — بعد التفويض فقط. */
  mad3oom: SupabaseClient<any, 'public', any>;
  /** توكن المنادي — لفحص فوترة Meta باسمه. */
  callerToken: string;
  /** رابط مشروع مدعوم العام. */
  mad3oomUrl: string;
}

export async function buildOverview(deps: OverviewDeps): Promise<Record<string, unknown>> {
  const { aqar, mad3oom, callerToken, mad3oomUrl } = deps;
  const todayIso = startOfTodayIso();
  const monthStartIso = startOfMonthIso();
  const windowStartIso = new Date(Date.now() - LOGS_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

  // ── المستخدمون (Auth على عقار) ────────────────────────────────────
  let users: { total: number; lastSignIn: string | null; list: unknown[] } = {
    total: 0,
    lastSignIn: null,
    list: [],
  };
  try {
    const { data } = await aqar.auth.admin.listUsers({ page: 1, perPage: 200 });
    const rows = data?.users ?? [];
    users = {
      total: rows.length,
      lastSignIn: rows
        .map((u) => u.last_sign_in_at ?? null)
        .filter(Boolean)
        .sort()
        .at(-1) ?? null,
      list: rows.map((u) => ({
        id: u.id,
        email: u.email ?? '',
        last_sign_in_at: u.last_sign_in_at ?? null,
        created_at: u.created_at ?? null,
      })),
    };
  } catch (err) {
    console.error('aqar-admin-proxy: تعذّرت قراءة المستخدمين:', err instanceof Error ? err.message : String(err));
  }

  // ── قراءات جماعية من عقار (صف واحد لكل جدول، ثم تجميع في الذاكرة) ──
  const [
    accessRows,
    identityRows,
    apartmentRows,
    tenantRows,
    paymentRows,
    watchSourceRows,
    channelRows,
    credentialRows,
    ruleRows,
    settingsRows,
    outboxRows,
    logRows,
  ] = await Promise.all([
    aqar.from('app_access').select('user_id, is_enabled'),
    aqar.from('platform_identities').select('app_user_id, platform_user_id, email'),
    aqar.from('apartments').select('id, owner_id, apartment_number, floor, monthly_rent, due_day, residents_count, rent_status, address, collection_rate'),
    aqar.from('tenants').select('id, owner_id, apartment_id, full_name, phone, reminders_enabled, contract_start_date, contract_end_date'),
    aqar.from('payment_records').select('id, owner_id, apartment_id, tenant_id, amount, currency, status, source, reference, detected_at, confirmed_at').order('detected_at', { ascending: false }).limit(500),
    aqar.from('payment_watch_sources').select('owner_id, package_name, label, enabled'),
    aqar.from('whatsapp_channels').select('owner_id, phone_number_id, phone_number, label, is_default, status, synced_at'),
    aqar.from('mad3oom_credentials').select('owner_id, phone_number_id, environment, api_key_last4, status'),
    aqar.from('automation_rules').select('id, owner_id, name, event, enabled'),
    aqar.from('integration_settings').select('owner_id, send_mode'),
    aqar.from('automation_outbox').select('id, owner_id, event, status, last_error, scheduled_at, created_at, processed_at').order('created_at', { ascending: false }).limit(5000),
    aqar.from('automation_logs').select('id, owner_id, outbox_id, rule_id, event, status, recipient, created_at, request_payload').order('created_at', { ascending: false }).limit(LOGS_FETCH_LIMIT),
  ]);

  const access = asRows(accessRows.data);
  const identities = asRows(identityRows.data);
  const apartments = asRows(apartmentRows.data);
  const tenants = asRows(tenantRows.data);
  const payments = asRows(paymentRows.data);
  const watchSources = asRows(watchSourceRows.data);
  const channels = asRows(channelRows.data);
  const credentials = asRows(credentialRows.data);
  const rules = asRows(ruleRows.data);
  const settings = asRows(settingsRows.data);
  const outbox = asRows(outboxRows.data);
  const logs = asRows(logRows.data);

  // ── تكاملات واتساب على مدعوم (وضع الفوترة لكل قناة) ───────────────
  const { data: integrationRows } = await mad3oom
    .from('integrations')
    .select('user_id, metadata')
    .eq('provider', 'whatsapp');
  const integrations = asRows(integrationRows);

  // ── عدّادات admin-api (نفس صيغها) ────────────────────────────────
  // العدّادات العامة بعدّ دقيق (`count: 'exact'`) كما في admin-api —
  // لا بإحصاء الصفوف المجلوبة (مقيّدة بسقف جلب).
  const [
    transfersTotal,
    transfersToday,
    transfersPending,
    transfersConfirmed,
    messagesSent,
    messagesFailed,
    messagesSkipped,
    outboxQueued,
    outboxProcessing,
    outboxSent,
    outboxFailed,
    outboxSkipped,
  ] = await Promise.all([
    countOf(aqar, 'payment_records'),
    countWhere(aqar, 'payment_records', (q) => q.gte('detected_at', todayIso)),
    countWhere(aqar, 'payment_records', (q) => q.eq('status', 'detected')),
    countWhere(aqar, 'payment_records', (q) => q.eq('status', 'confirmed')),
    countWhere(aqar, 'automation_logs', (q) => q.eq('status', 'sent')),
    countWhere(aqar, 'automation_logs', (q) => q.eq('status', 'failed')),
    countWhere(aqar, 'automation_logs', (q) => q.eq('status', 'skipped')),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('status', 'queued')),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('status', 'processing')),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('status', 'sent')),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('status', 'failed')),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('status', 'skipped')),
  ]);

  const accessEnabled = access.filter((r) => r.is_enabled === true).length;
  const transfers = {
    total: transfersTotal,
    today: transfersToday,
    pending: transfersPending,
    confirmed: transfersConfirmed,
    lastDetectedAt: payments[0]?.detected_at ? str(payments[0].detected_at) : null,
  };
  const watch = {
    total: watchSources.length,
    enabled: watchSources.filter((w) => w.enabled === true).length,
  };
  const messages = {
    sent: messagesSent,
    failed: messagesFailed,
    skipped: messagesSkipped,
    lastAt: logs[0]?.created_at ? str(logs[0].created_at) : null,
  };
  const sendModes = settings.map((s) => String(s.send_mode ?? 'disabled'));
  const activeSendMode = sendModes.find((m) => m !== 'disabled') ?? 'disabled';

  const automations = {
    rules: rules.length,
    enabledRules: rules.filter((r) => r.enabled === true).length,
    queued: outboxQueued,
    processing: outboxProcessing,
    sent: outboxSent,
    failed: outboxFailed,
    skipped: outboxSkipped,
  };

  const tables: Record<string, number | null> = {};
  for (const table of MONITORED_TABLES) {
    tables[table] = await countOf(aqar, table);
  }

  const messageTotal = (messages.sent ?? 0) + (messages.failed ?? 0);
  const outboxTotal = (automations.sent ?? 0) + (automations.failed ?? 0);

  const services: Record<string, HealthStatus> = {
    database: Object.values(tables).some((v) => v === null) ? 'degraded' : 'operational',
    authentication: users.total > 0 ? 'operational' : 'unknown',
    notification_listener: freshnessStatus(transfers.lastDetectedAt, {
      degradedAfterHours: 48,
      downAfterHours: 168,
    }),
    whatsapp: worstStatus([
      sendModeStatus(activeSendMode),
      failureRateStatus(messages.failed ?? 0, messageTotal, { degradedPercent: 10, downPercent: 50 }),
    ]),
    automation: failureRateStatus(automations.failed ?? 0, outboxTotal, {
      degradedPercent: 10,
      downPercent: 50,
    }),
    edge_functions: 'unknown',
  };

  // ── مؤشر صحة الـ dispatch (البند 9 من قائمة التحسينات) ─────────
  // كل قيمة محسوبة خادميًا من عقار؛ المتعذّر ⇒ null مع سبب صريح في
  // `notes`، ولا يُخترَع رقم أبدًا. الصفحة تعرضه بطاقة حالة صغيرة
  // (أخضر/أصفر/أحمر، و'unknown' عند null).
  const healthNotes: string[] = [];
  const queueQueued = outboxQueued;
  const queueProcessing = outboxProcessing;
  if (queueQueued === null || queueProcessing === null) {
    healthNotes.push('تعذّرت قراءة عمق الطابور');
  }

  let lastSuccessfulSendAt: string | null = null;
  let lastSendReadFailed = false;
  try {
    const { data, error } = await aqar
      .from('automation_outbox')
      .select('processed_at, created_at')
      .eq('status', 'sent')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      lastSendReadFailed = true;
    } else if (data) {
      const row = data as Row;
      lastSuccessfulSendAt = str(row.processed_at || row.created_at) || null;
    }
  } catch {
    lastSendReadFailed = true;
  }
  if (lastSendReadFailed) healthNotes.push('تعذّرت قراءة آخر إرسال ناجح');
  else if (!lastSuccessfulSendAt) healthNotes.push('لا إرسال ناجح مسجَّل بعد');

  let lastError: { at: string | null; message: string | null } | null = null;
  let lastErrorReadFailed = false;
  try {
    const [ob, lg] = await Promise.all([
      aqar.from('automation_outbox')
        .select('last_error, created_at')
        .eq('status', 'failed')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      aqar.from('automation_logs')
        .select('error, created_at')
        .eq('status', 'failed')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    if (ob.error || lg.error) lastErrorReadFailed = true;
    const candidates: Array<{ at: string; message: string }> = [];
    if (!ob.error && ob.data) {
      const row = ob.data as Row;
      const message = scrubErrorText(row.last_error);
      if (message) candidates.push({ at: str(row.created_at), message });
    }
    if (!lg.error && lg.data) {
      const row = lg.data as Row;
      const message = scrubErrorText(row.error);
      if (message) candidates.push({ at: str(row.created_at), message });
    }
    candidates.sort((a, b) => (a.at < b.at ? 1 : -1));
    lastError = candidates[0] ?? null;
  } catch {
    lastErrorReadFailed = true;
  }
  if (lastErrorReadFailed) healthNotes.push('تعذّرت قراءة آخر خطأ كاملًا');
  if (!lastError && !lastErrorReadFailed) healthNotes.push('لا أخطاء مسجَّلة');

  const [skippedLast30d, failedLast30d, sentLast30d] = await Promise.all([
    countWhere(aqar, 'automation_outbox', (q) => q.eq('status', 'skipped').gte('created_at', windowStartIso)),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('status', 'failed').gte('created_at', windowStartIso)),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('status', 'sent').gte('created_at', windowStartIso)),
  ]);
  if (skippedLast30d === null || failedLast30d === null || sentLast30d === null) {
    healthNotes.push('تعذّرت قراءة متخطّى/فاشل/مرسل آخر 30 يومًا');
  }

  // ── المستحقّات وتاريخ الاستحقاق القادم (البند 34) ───────────────
  // due_apartments = شقق rent_status <> 'paid' (حيًا 0 — كلها paid)؛
  // all_paid = كل الشقق paid ولا شقة مستحقة (null إن تعذّرت القراءة
  // أو لا شقق أصلًا)؛ next_due_date = أقرب استحقاق قادم بتقويم القاهرة.
  let dueApartments: number | null = null;
  let allPaid: boolean | null = null;
  let nextDueDate: string | null = null;
  let dueReadFailed = false;
  try {
    const { data, error } = await aqar
      .from('apartments')
      .select('rent_status, due_day')
      .limit(1000);
    if (error) {
      dueReadFailed = true;
    } else {
      const rows = asRows(data);
      dueApartments = rows.filter((r) => str(r.rent_status) !== 'paid').length;
      allPaid = rows.length > 0 ? dueApartments === 0 : null;
      const todayCairo = cairoToday();
      const candidates = rows
        .map((r) => nextDueIso(r.due_day, todayCairo))
        .filter((d): d is string => d !== null);
      candidates.sort();
      nextDueDate = candidates[0] ?? null;
      if (rows.length === 0) healthNotes.push('لا شقق مسجلة في عقار');
      else if (nextDueDate === null) healthNotes.push('تعذّر حساب تاريخ الاستحقاق القادم');
    }
  } catch {
    dueReadFailed = true;
  }
  if (dueReadFailed) healthNotes.push('تعذّرت قراءة الشقق المستحقة');

  // ── أقدم صف عالق في الطابور (لعتبة > 24 ساعة) ──────────────────
  // تعذّر القراءة ⇒ ملاحظة فقط (لا يُفرَض unknown): عمق الطابور نفسه
  // ظاهر للصفحة، فلا شيء مخفي عن الأدمن.
  let stuckOver24h = false;
  try {
    const { data, error } = await aqar
      .from('automation_outbox')
      .select('created_at')
      .in('status', ['queued', 'processing'])
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) {
      healthNotes.push('تعذّرت قراءة عمر أقدم صف عالق');
    } else if (data) {
      const ageMs = Date.now() - Date.parse(str((data as Row).created_at));
      stuckOver24h = Number.isFinite(ageMs) && ageMs > 24 * 60 * 60 * 1000;
    }
  } catch {
    healthNotes.push('تعذّرت قراءة عمر أقدم صف عالق');
  }

  // ── الحالة الصريحة (خريطة صادقة — البند 34) ────────────────────
  // أخضر فقط عند إرسال ناجح في 30 يومًا بلا فشل؛ أصفر «انتباه» عند
  // 0 مرسل بلا فشل ولا طابور عالق (الصفحة تميّز «لا شيء مستحق» عن
  // «مستحق بلا إرسال» من due_apartments)؛ أحمر عند فشل أو طابور
  // عالق > 24 ساعة؛ unknown عند تعذّر أي قراءة أساسية.
  const healthReadFailed =
    queueQueued === null || queueProcessing === null ||
    lastSendReadFailed || lastErrorReadFailed ||
    skippedLast30d === null || failedLast30d === null || sentLast30d === null ||
    dueReadFailed;
  const healthStatus = dispatchHealthStatus({
    readFailed: healthReadFailed,
    failed30d: failedLast30d,
    hasLastError: lastError !== null,
    stuckOver24h,
    sent30d: sentLast30d,
  });

  const health = {
    status: healthStatus,
    queue_depth: queueQueued !== null && queueProcessing !== null
      ? queueQueued + queueProcessing
      : null,
    queue_queued: queueQueued,
    queue_processing: queueProcessing,
    last_sent_at: lastSuccessfulSendAt,
    last_error: lastError ? lastError.message : null,
    last_error_at: lastError ? lastError.at : null,
    skipped_30d: skippedLast30d,
    failed_30d: failedLast30d,
    sent_30d: sentLast30d,
    due_apartments: dueApartments,
    all_paid: allPaid,
    next_due_date: nextDueDate,
    notes: healthNotes,
  };

  // ── مهمة cron (محاولة؛ مخطط cron غير مكشوف افتراضيًا) ─────────────
  let cron: { jobname: string; schedule: string; active: boolean } | null = null;
  try {
    const { data, error } = await aqar.schema('cron').from('job')
      .select('jobname, schedule, active')
      .eq('jobname', 'aqar-due-reminders')
      .maybeSingle();
    if (!error && data) {
      const row = data as Row;
      cron = {
        jobname: str(row.jobname),
        schedule: str(row.schedule),
        active: row.active === true,
      };
    }
  } catch {
    cron = null;
  }

  // ── العملاء: اتحاد كل مالك ظهر في أي جدول ─────────────────────────
  const platformByAppUser = new Map<string, string>();
  for (const idn of identities) {
    if (str(idn.app_user_id) && str(idn.platform_user_id)) {
      platformByAppUser.set(str(idn.app_user_id), str(idn.platform_user_id));
    }
  }
  const ownerIds = new Set<string>();
  for (const r of access) if (str(r.user_id)) ownerIds.add(str(r.user_id));
  for (const r of apartments) if (str(r.owner_id)) ownerIds.add(str(r.owner_id));
  for (const r of tenants) if (str(r.owner_id)) ownerIds.add(str(r.owner_id));
  for (const r of channels) if (str(r.owner_id)) ownerIds.add(str(r.owner_id));
  for (const idn of identities) if (str(idn.app_user_id)) ownerIds.add(str(idn.app_user_id));

  const apartmentsByOwner = new Map<string, Row[]>();
  for (const a of apartments) {
    const key = str(a.owner_id);
    if (!apartmentsByOwner.has(key)) apartmentsByOwner.set(key, []);
    apartmentsByOwner.get(key)!.push(a);
  }
  const tenantsByOwner = new Map<string, Row[]>();
  for (const t of tenants) {
    const key = str(t.owner_id);
    if (!tenantsByOwner.has(key)) tenantsByOwner.set(key, []);
    tenantsByOwner.get(key)!.push(t);
  }
  const tenantsByApartment = new Map<string, Row[]>();
  for (const t of tenants) {
    const key = str(t.apartment_id);
    if (!tenantsByApartment.has(key)) tenantsByApartment.set(key, []);
    tenantsByApartment.get(key)!.push(t);
  }
  const paymentsByOwner = new Map<string, Row[]>();
  for (const p of payments) {
    const key = str(p.owner_id);
    if (!paymentsByOwner.has(key)) paymentsByOwner.set(key, []);
    paymentsByOwner.get(key)!.push(p);
  }
  const paymentsByTenant = new Map<string, Row[]>();
  for (const p of payments) {
    const key = str(p.tenant_id);
    if (!paymentsByTenant.has(key)) paymentsByTenant.set(key, []);
    paymentsByTenant.get(key)!.push(p);
  }
  const paymentsByApartment = new Map<string, Row[]>();
  for (const p of payments) {
    const key = str(p.apartment_id);
    if (!paymentsByApartment.has(key)) paymentsByApartment.set(key, []);
    paymentsByApartment.get(key)!.push(p);
  }
  const watchByOwner = new Map<string, Row[]>();
  for (const w of watchSources) {
    const key = str(w.owner_id);
    if (!watchByOwner.has(key)) watchByOwner.set(key, []);
    watchByOwner.get(key)!.push(w);
  }
  const channelsByOwner = new Map<string, Row[]>();
  for (const c of channels) {
    const key = str(c.owner_id);
    if (!channelsByOwner.has(key)) channelsByOwner.set(key, []);
    channelsByOwner.get(key)!.push(c);
  }
  const credsByOwner = new Map<string, Row[]>();
  for (const c of credentials) {
    const key = str(c.owner_id);
    if (!credsByOwner.has(key)) credsByOwner.set(key, []);
    credsByOwner.get(key)!.push(c);
  }
  const rulesByOwner = new Map<string, Row[]>();
  for (const r of rules) {
    const key = str(r.owner_id);
    if (!rulesByOwner.has(key)) rulesByOwner.set(key, []);
    rulesByOwner.get(key)!.push(r);
  }
  const outboxByOwner = new Map<string, Row[]>();
  for (const o of outbox) {
    const key = str(o.owner_id);
    if (!outboxByOwner.has(key)) outboxByOwner.set(key, []);
    outboxByOwner.get(key)!.push(o);
  }
  const logsByOwner = new Map<string, Row[]>();
  for (const l of logs) {
    const key = str(l.owner_id);
    if (!logsByOwner.has(key)) logsByOwner.set(key, []);
    logsByOwner.get(key)!.push(l);
  }

  const apartmentName = (a: Row): string => {
    const n = displayValue(a.apartment_number);
    return n === '—' ? 'شقة' : `شقة ${n}`;
  };

  const customers = [...ownerIds].map((ownerId) => {
    const ownerApartments = apartmentsByOwner.get(ownerId) ?? [];
    const ownerTenants = tenantsByOwner.get(ownerId) ?? [];
    const ownerPayments = paymentsByOwner.get(ownerId) ?? [];
    const ownerChannels = channelsByOwner.get(ownerId) ?? [];
    const ownerCreds = credsByOwner.get(ownerId) ?? [];
    const ownerRules = rulesByOwner.get(ownerId) ?? [];
    const ownerOutbox = outboxByOwner.get(ownerId) ?? [];
    const ownerLogs = logsByOwner.get(ownerId) ?? [];

    const apartmentRowsOut = ownerApartments.map((a) => {
      const aPayments = paymentsByApartment.get(str(a.id)) ?? [];
      const lastPayment = aPayments[0]?.confirmed_at ?? aPayments[0]?.detected_at ?? null;
      return {
        id: str(a.id),
        name: apartmentName(a),
        label: apartmentName(a),
        apartment: apartmentName(a),
        location: displayValue(a.address),
        tenants_count: (tenantsByApartment.get(str(a.id)) ?? []).length,
        rent_status: displayValue(a.rent_status),
        monthly_rent: num(a.monthly_rent),
        last_payment_at: lastPayment ? str(lastPayment) : null,
        next_due_at: nextDueIso(a.due_day),
        status: displayValue(a.rent_status),
      };
    });

    const tenantRowsOut = ownerTenants.map((t) => {
      const apt = ownerApartments.find((a) => str(a.id) === str(t.apartment_id));
      const tPayments = paymentsByTenant.get(str(t.id)) ?? [];
      const lastPayment = tPayments[0]?.confirmed_at ?? tPayments[0]?.detected_at ?? null;
      return {
        id: str(t.id),
        name: displayValue(t.full_name),
        tenant: displayValue(t.full_name),
        apartment: apt ? apartmentName(apt) : '—',
        apartment_name: apt ? apartmentName(apt) : '—',
        phone: maskPhone(t.phone),
        rent_amount: apt ? num(apt.monthly_rent) : null,
        rent: apt ? num(apt.monthly_rent) : null,
        due: apt ? nextDueIso(apt.due_day) : null,
        due_at: apt ? nextDueIso(apt.due_day) : null,
        payment_status: apt ? displayValue(apt.rent_status) : '—',
        last_payment_at: lastPayment ? str(lastPayment) : null,
        notification_status: t.reminders_enabled === true ? 'مفعّلة' : 'متوقفة',
      };
    });

    const paymentRowsOut = ownerPayments.slice(0, 50).map((p) => {
      const apt = ownerApartments.find((a) => str(a.id) === str(p.apartment_id));
      const ten = ownerTenants.find((t) => str(t.id) === str(p.tenant_id));
      return {
        apartment: apt ? apartmentName(apt) : '—',
        apartment_name: apt ? apartmentName(apt) : '—',
        tenant: ten ? displayValue(ten.full_name) : '—',
        tenant_name: ten ? displayValue(ten.full_name) : '—',
        amount: num(p.amount),
        detected_at: p.detected_at ? str(p.detected_at) : null,
        created_at: p.detected_at ? str(p.detected_at) : null,
        confirmed: p.confirmed_at ? str(p.confirmed_at) : null,
        confirmation: p.confirmed_at ? str(p.confirmed_at) : null,
        source: displayValue(p.source),
        status: displayValue(p.status),
      };
    });

    const liveActive = ownerCreds.filter((c) => c.environment === 'live' && c.status === 'active').length;
    const testActive = ownerCreds.filter((c) => c.environment === 'test' && c.status === 'active').length;
    const credentialsSummary = liveActive === 0 && testActive === 0
      ? 'لا توجد اعتمادات فعّالة'
      : `Live: ${liveActive} فعّال • Test: ${testActive} فعّال`;

    const ownerOutboxSent = ownerOutbox.filter((o) => o.status === 'sent');
    const lastSentAt = ownerOutboxSent
      .map((o) => str(o.processed_at || o.created_at))
      .filter(Boolean)
      .sort()
      .at(-1) ?? null;

    return {
      platform_user_id: platformByAppUser.get(ownerId) ?? null,
      aqar_owner_id: ownerId,
      apartments: apartmentRowsOut,
      tenants: tenantRowsOut,
      payments: {
        records: paymentRowsOut,
        watch_sources: (watchByOwner.get(ownerId) ?? [])
          .filter((w) => w.enabled === true)
          .map((w) => displayValue(w.label || w.package_name)),
      },
      health: {
        outbox: {
          sent: ownerOutbox.filter((o) => o.status === 'sent').length,
          skipped: ownerOutbox.filter((o) => o.status === 'skipped').length,
          failed: ownerOutbox.filter((o) => o.status === 'failed').length,
          pending: ownerOutbox.filter((o) => o.status === 'queued' || o.status === 'processing').length,
          last_sent_at: lastSentAt,
        },
        logs: ownerLogs.slice(0, 10).map((l) => ({
          created_at: l.created_at ? str(l.created_at) : null,
          event: displayValue(l.event),
          status: displayValue(l.status),
          recipient: maskPhone(l.recipient),
        })),
        channels: ownerChannels.map((c) => ({
          phone_number_id_masked: maskIdentifier(c.phone_number_id),
          phone_number_masked: maskIdentifier(c.phone_number),
          label: displayValue(c.label),
          is_default: c.is_default === true,
          status: displayValue(c.status),
          synced_at: c.synced_at ? str(c.synced_at) : null,
        })),
        credentials: credentialsSummary,
        cron,
        rules: ownerRules.map((r) => ({
          name: displayValue(r.name),
          event: displayValue(r.event),
          enabled: r.enabled === true,
        })),
      },
    };
  });

  // ── الاستهلاك (30 يومًا): القناة من صفوف `sent`/`failed` فقط ───────
  // `request_payload` يُقرأ منه حقل `channel` وحده ثم يُسقَط — لا يصل
  // المتصفح أي حقل حمولة خام.
  const logsInWindow = logs.filter((l) => str(l.created_at) >= windowStartIso);
  const perChannel = new Map<string, { sent: number; failed: number }>();
  for (const l of logsInWindow) {
    if (l.status !== 'sent' && l.status !== 'failed') continue;
    const payload = (l.request_payload ?? {}) as Row;
    const channel = str(payload.channel);
    if (!channel) continue;
    if (!perChannel.has(channel)) perChannel.set(channel, { sent: 0, failed: 0 });
    const entry = perChannel.get(channel)!;
    if (l.status === 'sent') entry.sent += 1;
    else entry.failed += 1;
  }
  let sent30d = 0;
  let failed30d = 0;
  for (const e of perChannel.values()) {
    sent30d += e.sent;
    failed30d += e.failed;
  }

  // مرسَل هذا الشهر التقويمي لكل قناة (للمتبقي المجاني — حدّ أعلى).
  const sentThisMonth = new Map<string, number>();
  for (const l of logs) {
    if (l.status !== 'sent') continue;
    if (str(l.created_at) < monthStartIso) continue;
    const payload = (l.request_payload ?? {}) as Row;
    const channel = str(payload.channel);
    if (!channel) continue;
    sentThisMonth.set(channel, (sentThisMonth.get(channel) ?? 0) + 1);
  }

  // ── الفوترة: كل قنوات مدعوم + أي قناة ظهرت في السجلات ─────────────
  const channelIds = new Set<string>();
  const billingMethodByChannel = new Map<string, string>();
  for (const ig of integrations) {
    const meta = (ig.metadata ?? {}) as Row;
    const pnid = str(meta.phone_number_id);
    if (!pnid) continue;
    channelIds.add(pnid);
    billingMethodByChannel.set(pnid, str(meta.billing_method));
  }
  for (const id of perChannel.keys()) channelIds.add(id);
  for (const id of sentThisMonth.keys()) channelIds.add(id);

  const billingEntries = await Promise.all(
    [...channelIds].map(async (phoneNumberId) => {
      const mode = resolveBillingMode(billingMethodByChannel.get(phoneNumberId));
      const check = await checkMetaBilling(mad3oomUrl, callerToken, phoneNumberId);
      const sentMonth = sentThisMonth.get(phoneNumberId) ?? 0;
      return {
        phone_number_id: phoneNumberId,
        mode,
        meta_payment_method: check.meta_payment_method,
        meta_payment_method_reason: check.reason,
        eligible: check.eligible,
        // حدّ أعلى من سجلات عقار وحدها — لا عدّاد ميتا نفسه.
        free_remaining: Math.max(0, 1000 - sentMonth),
      };
    }),
  );

  const consumption = {
    per_channel: [...perChannel.entries()].map(([phone_number_id, e]) => ({
      phone_number_id,
      sent_30d: e.sent,
      failed_30d: e.failed,
      total_30d: e.sent + e.failed,
    })),
    totals: { sent_30d: sent30d, failed_30d: failed30d },
    billing: billingEntries,
  };

  const whatsappChannelsOut = channels.map((c) => ({
    phone_number_id_masked: maskIdentifier(c.phone_number_id),
    phone_number_masked: maskIdentifier(c.phone_number),
    label: displayValue(c.label),
    is_default: c.is_default === true,
    synced_at: c.synced_at ? str(c.synced_at) : null,
  }));

  return {
    generated_at: new Date().toISOString(),
    system_status: worstStatus(Object.values(services)),
    services,
    users: { total: users.total, last_sign_in_at: users.lastSignIn, list: users.list },
    access: { enabled: accessEnabled, total: access.length },
    transfers,
    watch_sources: watch,
    whatsapp: {
      channels: whatsappChannelsOut,
      default_channel: whatsappChannelsOut.find((c) => c.is_default) ?? null,
      messages,
    },
    send_mode: activeSendMode,
    automations,
    tables,
    rates: {
      whatsapp_success: safeRate(messages.sent ?? 0, messageTotal),
      automation_success: safeRate(automations.sent ?? 0, outboxTotal),
      transfer_confirmation: safeRate(transfers.confirmed ?? 0, transfers.total ?? 0),
    },
    not_measured_yet: [
      'زمن استجابة دوال الحافة',
      'أخطاء دوال الحافة التاريخية',
      'حالة خدمة الإشعارات على الجهاز نفسه',
      'الجلسات النشطة',
    ],
    customers,
    consumption,
    billing: billingEntries,
    health,
  };
}
