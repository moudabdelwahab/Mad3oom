// =============================================================================
// _shared/actions.ts — أفعال البروكسي v2 (عقد docs/aqar-proxy-contract-v2.md)
// =============================================================================
// كل فعل هنا خلف حارس `requireMad3oomAdmin` في index.ts — لا عميل خدمة
// قبل التفويض، وكل رفض 403 مقتضب ويُدقَّق. القواعد الملزمة:
//   • لا `national_id` ولا هواتف مستأجرين كاملة ولا `payload` خام
//     يصل المتصفح أبدًا — التقنيع خادميّ (آخر 4 أرقام)؛ وحمولة الطابور
//     يُستخرج منها المستلم المقنَّع وحده.
//   • `collection_rate` عمولة تحصيل مئوية من الإيجار (قرار البند 7،
//     2026-11-29: إيجار 2000 × 10% = 200؛ والمستحق نفسه هو الإيجار).
//     هي قيمة لكل شقة: `apartment_detail` يرجعها، و`apartment_set_rate`
//     يكتبها بعد تحقق 0–100 وتدقيق؛ أما `kpis` فيرجعها `null` لأن
//     الإجمالي المجمَّع غير معرَّف — لا يُحسب متوسط عمولات.
//   • النقر على رابط دفع ليس إثبات دفع أبدًا — التأكيد الوحيد هو
//     `payment_confirm` عبر trigger `on_payment_confirmed` الحيّ.
//   • `send_test` يرسل فعلًا عبر `whatsapp-graph-request` بتوكن المنادي
//     نفسه (كما يفعل فحص الفوترة) — فالقالب يجب أن يكون لحساب المنادي،
//     وإلا ردّت الدالة `not_connected`؛ نرفض مبكرًا برسالة صريحة.
//     وبأمر محمود (2026-11-29): لا إرسال تجريبي إلا لرقمٍ محادثتُه
//     مفتوحة (24 ساعة) وضمن الـ 1,000 رسالة خدمة المجانية الشهرية
//     لهذا الرقم — فشل أي تحقق ⇒ تخطٍّ مغلق (لا إرسال).
//   • حالة الطابور الحيّة `queued`/`processing`/`sent`/`failed`/
//     `skipped` — لا `pending` في قيد قاعدة البيانات؛ العقد يستخدم
//     `pending` اسمًا مستعارًا لـ `queued`+`processing` في المرشّح
//     والإجماليات، لكن الصفوف تُرجَع بحالتها الحقيقية.
//   • `receipt_upload` / `receipt_confirm`: النقل signed URL بقرار محمود
//     (2026-11-29) — لا base64. المسار المعتمد هو ما تولّده
//     `build_attachment_path` الحيّة، والتسجيل إدراج مباشر يعيد إنتاج
//     `register_attachment` (لا تُستدعى من مفتاح الخدمة — انظر README).
// =============================================================================
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { writeAudit, type AdminContext } from './guard.ts';
import { nextDueIso } from './overview.ts';
import {
  aggregateAging,
  buildTemplateComponents,
  cairoMonthStartIso,
  cairoToday,
  commissionAmount,
  currentMonthCairo,
  digitsOnly,
  displayValue,
  isOverdue,
  isReceiptExtension,
  isReceiptMime,
  isReceiptPathFor,
  isWindowOpen,
  maskPhone,
  maskRecipientFromPayload,
  normalizeEgyptPhone,
  parseCollectionRate,
  parseMonth,
  parseOutboxStatusFilter,
  parsePageParams,
  parsePaymentStatusFilter,
  parsePeriod,
  periodWindowStart,
  receiptDisplayName,
  resolveTemplateText,
  safeRate,
  scrubErrorText,
  splitReceiptPath,
  FREE_TIER_LIMIT,
  OUTBOX_RETRYABLE,
  OUTBOX_SKIPPABLE,
  RECEIPT_BUCKET,
  RECEIPT_EXTENSIONS,
  RECEIPT_KIND,
  RECEIPT_MAX_BYTES,
} from './pure.ts';

type Row = Record<string, unknown>;

export class ProxyActionError extends Error {
  code: string;
  status: number;
  reason: string | null;
  constructor(code: string, status: number, message: string, reason?: string | null) {
    super(message);
    this.name = 'ProxyActionError';
    this.code = code;
    this.status = status;
    this.reason = reason ?? null;
  }
}

export interface V2Deps {
  aqar: SupabaseClient<any, 'aqar', any>;
  mad3oom: SupabaseClient<any, 'public', any>;
  ctx: AdminContext;
  mad3oomUrl: string;
  platformUserId: string;
  ownerId: string;
  body: Row;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asRows(data: unknown): Row[] {
  return Array.isArray(data) ? (data as Row[]) : [];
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

function apartmentLabel(a: Row): string {
  const n = displayValue(a.apartment_number);
  return n === '—' ? 'شقة' : `شقة ${n}`;
}

async function auditMutation(
  deps: V2Deps,
  action: string,
  target: Record<string, unknown>,
  outcome: 'success' | 'error',
  reason?: string | null,
): Promise<void> {
  await writeAudit({
    actor_user_id: deps.ctx.userId,
    actor_email: deps.ctx.email,
    target_user_id: deps.platformUserId,
    action,
    new_state: target,
    reason: reason ?? null,
    outcome,
  });
}

/** قراءة مالك عقار من مدعوم — تُستخدم للتحقق من الملكية قبل أي كتابة. */
async function loadApartment(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  apartmentId: string,
): Promise<Row> {
  const { data, error } = await aqar
    .from('apartments')
    .select('id, apartment_number, floor, monthly_rent, due_day, rent_status, address, collection_rate')
    .eq('owner_id', ownerId)
    .eq('id', apartmentId)
    .maybeSingle();
  if (error) throw new ProxyActionError('apartment_lookup_failed', 500, 'تعذّرت قراءة الشقة');
  if (!data) throw new ProxyActionError('apartment_not_found', 404, 'الشقة غير موجودة لهذا المالك');
  return data as Row;
}

async function loadTenant(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  tenantId: string,
): Promise<Row> {
  const { data, error } = await aqar
    .from('tenants')
    .select('id, apartment_id, full_name, phone, reminders_enabled, contract_start_date, contract_end_date')
    .eq('owner_id', ownerId)
    .eq('id', tenantId)
    .maybeSingle();
  if (error) throw new ProxyActionError('tenant_lookup_failed', 500, 'تعذّر البحث عن المستأجر');
  if (!data) throw new ProxyActionError('tenant_not_found', 404, 'المستأجر غير موجود لهذا المالك');
  return data as Row;
}

function paymentRowOut(
  p: Row,
  apartmentsById: Map<string, Row>,
  tenantsById: Map<string, Row>,
): Record<string, unknown> {
  const apt = apartmentsById.get(str(p.apartment_id));
  const ten = tenantsById.get(str(p.tenant_id));
  return {
    id: str(p.id),
    apartment: apt ? apartmentLabel(apt) : '—',
    apartment_name: apt ? apartmentLabel(apt) : '—',
    tenant: ten ? displayValue(ten.full_name) : '—',
    tenant_name: ten ? displayValue(ten.full_name) : '—',
    amount: num(p.amount),
    currency: str(p.currency) || 'EGP',
    detected_at: p.detected_at ? str(p.detected_at) : null,
    created_at: p.detected_at ? str(p.detected_at) : null,
    confirmed: p.confirmed_at ? str(p.confirmed_at) : null,
    confirmation: p.confirmed_at ? str(p.confirmed_at) : null,
    source: displayValue(p.source),
    status: displayValue(p.status),
  };
}

// ─── kpis ────────────────────────────────────────────────────────────────

async function kpis(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const period = parsePeriod(body.period);
  if (!period) {
    throw new ProxyActionError('validation', 400, 'الفترة غير صالحة — القيم المسموحة: 7d أو 30d أو 90d أو 12m أو all');
  }
  // البند 1: `all` ⇒ بلا نافذة زمنية (كل الفترات)؛ `12m` ⇒ 365 يومًا.
  const windowStart = periodWindowStart(period);
  const todayCairo = cairoToday();

  let confirmedQuery = aqar.from('payment_records').select('amount').eq('owner_id', ownerId).eq('status', 'confirmed').limit(1000);
  if (windowStart) confirmedQuery = confirmedQuery.gte('confirmed_at', windowStart);
  const [apartmentRows, tenantRows, confirmedRows, sent30, failed30] = await Promise.all([
    aqar.from('apartments').select('id, monthly_rent, rent_status, due_day').eq('owner_id', ownerId).limit(1000),
    aqar.from('tenants').select('id, apartment_id').eq('owner_id', ownerId).limit(1000),
    confirmedQuery,
    countWhere(aqar, 'automation_outbox', (q) => {
      let query = q.eq('owner_id', ownerId).eq('status', 'sent');
      if (windowStart) query = query.gte('created_at', windowStart);
      return query;
    }),
    countWhere(aqar, 'automation_outbox', (q) => {
      let query = q.eq('owner_id', ownerId).eq('status', 'failed');
      if (windowStart) query = query.gte('created_at', windowStart);
      return query;
    }),
  ]);
  if (apartmentRows.error || tenantRows.error || confirmedRows.error) {
    throw new ProxyActionError('kpis_read_failed', 500, 'تعذّرت قراءة مؤشرات اللوحة');
  }
  const apartments = asRows(apartmentRows.data);
  const tenants = asRows(tenantRows.data);
  const confirmed = asRows(confirmedRows.data);

  const occupied = new Set(tenants.map((t) => str(t.apartment_id)).filter(Boolean));
  const dueApartments = apartments.filter((a) => str(a.rent_status) !== 'paid');
  const collectedAmount = confirmed.reduce((s, p) => s + (num(p.amount) ?? 0), 0);
  const dueAmount = dueApartments.reduce((s, a) => s + (num(a.monthly_rent) ?? 0), 0);
  const overdueCount = dueApartments.filter((a) => isOverdue(a.due_day, todayCairo)).length;

  return {
    total_apartments: apartments.length,
    occupied_apartments: occupied.size,
    total_tenants: tenants.length,
    collected_amount: Math.round(collectedAmount * 100) / 100,
    due_amount: Math.round(dueAmount * 100) / 100,
    overdue_count: overdueCount,
    // البند 7: إجمالي عمولة التحصيل غير معرَّف (عمولة لكل شقة على
    // حدة في `apartment_detail`) — يبقى null ولا يُحسب متوسط.
    collection_rate: null,
    // البند 7(د): معدل الإنجاز حقل منفصل — المحصَّل ÷ المستحق (نسبة
    // مئوية بمنزلة عشرية واحدة؛ null عند المستحق صفر). لا يمسّ عمود
    // العمولة إطلاقًا.
    achievement_rate: safeRate(collectedAmount, dueAmount),
    // أسماء الحقلين تاريخية من العقد (30d) — العدّادان يغطيان نافذة
    // الفترة المطلوبة نفسها، كما كان الحال مع 7d/90d.
    sent_30d: sent30,
    failed_30d: failed30,
  };
}

// ─── aging ───────────────────────────────────────────────────────────────
// البند 5 (الجولة 2): حزم تقادم المستحق — عدد الشقق المتأخرة وإجمالي
// إيجارها في كل حزمة، بأيام مضت منذ أحدث يوم استحقاق (بتقويم القاهرة).
// تعريف «متأخر» هنا أوسع من `overdue_count` في kpis (ذاك يحسب يوم
// استحقاق هذا الشهر فقط) — الأحدث هنا قد يكون الشهر الماضي. وحدّ
// موثّق: مع يوم استحقاق شهري لا تتجاوز المسافة 30 يومًا، فحزمة
// `over_30` تبقى صفرًا حتى تُضاف مرساة «متأخر منذ» (انظر pure.ts).

async function aging(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId } = deps;
  const todayCairo = cairoToday();
  const { data, error } = await aqar
    .from('apartments')
    .select('monthly_rent, rent_status, due_day')
    .eq('owner_id', ownerId)
    .limit(1000);
  if (error) throw new ProxyActionError('aging_read_failed', 500, 'تعذّرت قراءة تقادم المستحق');
  const result = aggregateAging(asRows(data), todayCairo);
  return {
    as_of: todayCairo.toISOString().slice(0, 10),
    buckets: result.buckets,
    total_overdue: result.total_overdue,
    total_amount_due: result.total_amount_due,
  };
}

// ─── apartment_detail / tenant_detail ────────────────────────────────────

async function apartmentDetail(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const apartmentId = str(body.apartment_id).trim();
  if (!apartmentId) throw new ProxyActionError('validation', 400, 'معرّف الشقة مفقود');
  const apartment = await loadApartment(aqar, ownerId, apartmentId);

  const [tenantRows, paymentRows] = await Promise.all([
    aqar.from('tenants').select('id, full_name, phone, reminders_enabled, contract_start_date, contract_end_date').eq('owner_id', ownerId).eq('apartment_id', apartmentId).limit(100),
    aqar.from('payment_records').select('id, apartment_id, tenant_id, amount, currency, status, source, detected_at, confirmed_at').eq('owner_id', ownerId).eq('apartment_id', apartmentId).order('detected_at', { ascending: false }).limit(10),
  ]);
  if (tenantRows.error || paymentRows.error) {
    throw new ProxyActionError('apartment_detail_failed', 500, 'تعذّرت قراءة تفاصيل الشقة');
  }
  const tenants = asRows(tenantRows.data);
  const payments = asRows(paymentRows.data);
  const tenantsById = new Map(tenants.map((t) => [str(t.id), t]));
  const apartmentsById = new Map([[str(apartment.id), apartment]]);

  return {
    id: str(apartment.id),
    name: apartmentLabel(apartment),
    label: apartmentLabel(apartment),
    apartment: apartmentLabel(apartment),
    location: displayValue(apartment.address),
    floor: num(apartment.floor),
    monthly_rent: num(apartment.monthly_rent),
    rent_status: displayValue(apartment.rent_status),
    status: displayValue(apartment.rent_status),
    // البند 7: عمولة التحصيل % لهذه الشقة (قرار محمود: العمود عمولة).
    collection_rate: num(apartment.collection_rate),
    tenants_count: tenants.length,
    next_due_at: nextDueIso(apartment.due_day),
    last_payment_at: payments[0]?.confirmed_at ?? payments[0]?.detected_at
      ? str(payments[0]?.confirmed_at ?? payments[0]?.detected_at)
      : null,
    tenants: tenants.map((t) => ({
      id: str(t.id),
      name: displayValue(t.full_name),
      tenant: displayValue(t.full_name),
      phone: maskPhone(t.phone),
      phone_masked: maskPhone(t.phone),
      rent_amount: num(apartment.monthly_rent),
      due_at: nextDueIso(apartment.due_day),
      payment_status: displayValue(apartment.rent_status),
      last_payment_at: null,
      notification_status: t.reminders_enabled === true ? 'مفعّلة' : 'متوقفة',
    })),
    payments: payments.map((p) => paymentRowOut(p, apartmentsById, tenantsById)),
  };
}

async function tenantDetail(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const tenantId = str(body.tenant_id).trim();
  if (!tenantId) throw new ProxyActionError('validation', 400, 'معرّف المستأجر مفقود');
  const tenant = await loadTenant(aqar, ownerId, tenantId);
  const apartment = await loadApartment(aqar, ownerId, str(tenant.apartment_id));

  const { data: paymentData, error: payErr } = await aqar
    .from('payment_records')
    .select('id, apartment_id, tenant_id, amount, currency, status, source, detected_at, confirmed_at')
    .eq('owner_id', ownerId)
    .eq('tenant_id', tenantId)
    .order('detected_at', { ascending: false })
    .limit(10);
  if (payErr) throw new ProxyActionError('tenant_detail_failed', 500, 'تعذّرت قراءة تفاصيل المستأجر');
  const payments = asRows(paymentData);
  const apartmentsById = new Map([[str(apartment.id), apartment]]);
  const tenantsById = new Map([[str(tenant.id), tenant]]);

  return {
    id: str(tenant.id),
    name: displayValue(tenant.full_name),
    tenant: displayValue(tenant.full_name),
    apartment: apartmentLabel(apartment),
    apartment_name: apartmentLabel(apartment),
    phone_masked: maskPhone(tenant.phone),
    rent_amount: num(apartment.monthly_rent),
    rent: num(apartment.monthly_rent),
    due_at: nextDueIso(apartment.due_day),
    due: nextDueIso(apartment.due_day),
    payment_status: displayValue(apartment.rent_status),
    last_payment_at: payments[0]?.confirmed_at ?? payments[0]?.detected_at
      ? str(payments[0]?.confirmed_at ?? payments[0]?.detected_at)
      : null,
    notification_status: tenant.reminders_enabled === true ? 'مفعّلة' : 'متوقفة',
    contract_start_date: tenant.contract_start_date ? str(tenant.contract_start_date) : null,
    contract_end_date: tenant.contract_end_date ? str(tenant.contract_end_date) : null,
    payments: payments.map((p) => paymentRowOut(p, apartmentsById, tenantsById)),
  };
}

// ─── apartment_set_rate (عمولة التحصيل لكل شقة — البند 7(ج)، الجولة 2) ───
// يكتب `aqar.apartments.collection_rate` للشقة (مالكها فقط — يثبتها
// `loadApartment` قبله) بعد تحقق 0–100 خالص؛ ويدقَّق في
// `aqar_admin_audit_log` بالقيمة السابقة والجديدة. العمود حيّ
// `numeric(5,2) NOT NULL` (القيد 0–100 في قاعدة البيانات أيضًا).

async function apartmentSetRate(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const apartmentId = str(body.apartment_id).trim();
  if (!apartmentId) throw new ProxyActionError('validation', 400, 'معرّف الشقة مفقود');
  const apartment = await loadApartment(aqar, ownerId, apartmentId);
  const check = parseCollectionRate(body.collection_rate ?? body.rate);
  if (!check.ok) throw new ProxyActionError('validation', 400, check.error);
  const previousRate = num(apartment.collection_rate);
  const { data: updated, error } = await aqar
    .from('apartments')
    .update({ collection_rate: check.rate })
    .eq('id', apartmentId)
    .eq('owner_id', ownerId)
    .select('id, monthly_rent, collection_rate')
    .maybeSingle();
  if (error) throw new ProxyActionError('apartment_rate_failed', 500, 'تعذّر حفظ عمولة التحصيل');
  if (!updated) throw new ProxyActionError('apartment_not_found', 404, 'الشقة غير موجودة لهذا المالك');
  const row = updated as Row;
  const monthlyRent = num(row.monthly_rent);
  await auditMutation(
    deps,
    'aqar.apartment.rate_updated',
    { apartment_id: apartmentId, previous_rate: previousRate, collection_rate: check.rate },
    'success',
  );
  return {
    id: str(row.id),
    apartment_id: apartmentId,
    collection_rate: check.rate,
    monthly_rent: monthlyRent,
    // قيمة العمولة للعرض فقط: إيجار × نسبة ÷ 100 (2000 × 10% = 200).
    commission_amount: commissionAmount(monthlyRent, check.rate),
  };
}

// ─── payments (قائمة بترقيم خادمي) ───────────────────────────────────────

async function paymentsList(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const { page, per_page } = parsePageParams(body);
  const filter = parsePaymentStatusFilter(body.status);
  if (!filter.ok) {
    throw new ProxyActionError('validation', 400, 'حالة الدفعة غير صالحة — القيم: detected أو confirmed أو rejected');
  }
  const from = (page - 1) * per_page;
  const to = from + per_page - 1;

  let countQuery = aqar.from('payment_records').select('*', { count: 'exact', head: true }).eq('owner_id', ownerId);
  let listQuery = aqar
    .from('payment_records')
    .select('id, apartment_id, tenant_id, amount, currency, status, source, detected_at, confirmed_at')
    .eq('owner_id', ownerId)
    .order('detected_at', { ascending: false })
    .range(from, to);
  if (filter.status) {
    countQuery = countQuery.eq('status', filter.status);
    listQuery = listQuery.eq('status', filter.status);
  }
  const [{ count, error: countErr }, { data, error }] = await Promise.all([countQuery, listQuery]);
  if (countErr || error) {
    throw new ProxyActionError('payments_read_failed', 500, 'تعذّرت قراءة المدفوعات');
  }
  const rows = asRows(data);
  const [apartmentRows, tenantRows] = await Promise.all([
    aqar.from('apartments').select('id, apartment_number').eq('owner_id', ownerId).limit(1000),
    aqar.from('tenants').select('id, full_name').eq('owner_id', ownerId).limit(1000),
  ]);
  const apartmentsById = new Map(asRows(apartmentRows.data).map((a) => [str(a.id), a]));
  const tenantsById = new Map(asRows(tenantRows.data).map((t) => [str(t.id), t]));
  return {
    rows: rows.map((p) => paymentRowOut(p, apartmentsById, tenantsById)),
    total: count ?? rows.length,
    page,
    per_page,
  };
}

// ─── outbox ──────────────────────────────────────────────────────────────

async function outboxList(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const { page, per_page } = parsePageParams(body);
  const filter = parseOutboxStatusFilter(body.status);
  if (!filter.ok) {
    throw new ProxyActionError('validation', 400, 'حالة الطابور غير صالحة — القيم: pending أو queued أو processing أو sent أو failed أو skipped');
  }
  const from = (page - 1) * per_page;
  const to = from + per_page - 1;

  const [pending, sent, failed, skipped] = await Promise.all([
    countWhere(aqar, 'automation_outbox', (q) => q.eq('owner_id', ownerId).in('status', ['queued', 'processing'])),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('owner_id', ownerId).eq('status', 'sent')),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('owner_id', ownerId).eq('status', 'failed')),
    countWhere(aqar, 'automation_outbox', (q) => q.eq('owner_id', ownerId).eq('status', 'skipped')),
  ]);
  let countQuery = aqar.from('automation_outbox').select('*', { count: 'exact', head: true }).eq('owner_id', ownerId);
  let listQuery = aqar
    .from('automation_outbox')
    .select('id, event, status, attempts, last_error, created_at, processed_at, payload')
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false })
    .range(from, to);
  if (filter.statuses) {
    countQuery = countQuery.in('status', filter.statuses);
    listQuery = listQuery.in('status', filter.statuses);
  }
  const [{ count, error: countErr }, { data, error }] = await Promise.all([countQuery, listQuery]);
  if (countErr || error) {
    throw new ProxyActionError('outbox_read_failed', 500, 'تعذّرت قراءة الطابور');
  }
  return {
    rows: asRows(data).map((r) => ({
      id: str(r.id),
      event: displayValue(r.event),
      recipient_masked: maskRecipientFromPayload(r.payload),
      status: displayValue(r.status),
      attempts: num(r.attempts) ?? 0,
      created_at: r.created_at ? str(r.created_at) : null,
      processed_at: r.processed_at ? str(r.processed_at) : null,
      last_error: scrubErrorText(r.last_error) || null,
    })),
    total: count ?? 0,
    page,
    per_page,
    totals: {
      pending: pending ?? 0,
      sent: sent ?? 0,
      failed: failed ?? 0,
      skipped: skipped ?? 0,
    },
  };
}

async function loadOutboxRow(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  outboxId: string,
): Promise<Row> {
  const { data, error } = await aqar
    .from('automation_outbox')
    .select('id, owner_id, event, status, attempts, last_error')
    .eq('owner_id', ownerId)
    .eq('id', outboxId)
    .maybeSingle();
  if (error) throw new ProxyActionError('outbox_lookup_failed', 500, 'تعذّرت قراءة صف الطابور');
  if (!data) throw new ProxyActionError('outbox_not_found', 404, 'صف الطابور غير موجود لهذا المالك');
  return data as Row;
}

async function outboxRetry(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const outboxId = str(body.outbox_id).trim();
  if (!outboxId) throw new ProxyActionError('validation', 400, 'معرّف صف الطابور مفقود');
  const row = await loadOutboxRow(aqar, ownerId, outboxId);
  const status = str(row.status);
  if (!(OUTBOX_RETRYABLE as readonly string[]).includes(status)) {
    throw new ProxyActionError(
      'validation',
      400,
      `لا يمكن إعادة محاولة صف بحالة «${status}» — الفاشل والمتخطّى فقط`,
    );
  }
  if ((num(row.attempts) ?? 0) >= 3) {
    throw new ProxyActionError('validation', 400, 'بلغ هذا الصف حد إعادة المحاولة (3 محاولات)');
  }
  const { error } = await aqar
    .from('automation_outbox')
    .update({ status: 'queued', scheduled_at: new Date().toISOString() })
    .eq('id', outboxId)
    .eq('owner_id', ownerId)
    .in('status', ['failed', 'skipped']);
  if (error) throw new ProxyActionError('outbox_retry_failed', 500, 'تعذّرت إعادة المحاولة');
  await auditMutation(deps, 'aqar.outbox.retried', { outbox_id: outboxId, event: str(row.event) }, 'success');
  return { id: outboxId, status: 'queued', retried: true };
}

async function outboxSkip(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const outboxId = str(body.outbox_id).trim();
  if (!outboxId) throw new ProxyActionError('validation', 400, 'معرّف صف الطابور مفقود');
  const row = await loadOutboxRow(aqar, ownerId, outboxId);
  const status = str(row.status);
  if (!(OUTBOX_SKIPPABLE as readonly string[]).includes(status)) {
    throw new ProxyActionError(
      'validation',
      400,
      `لا يمكن تخطّي صف بحالة «${status}» — المرسَل والمتخطّى أصلًا لا يُتخطَّيان`,
    );
  }
  const { error } = await aqar
    .from('automation_outbox')
    .update({ status: 'skipped', last_error: 'تخطٍّ يدوي من الأدمن' })
    .eq('id', outboxId)
    .eq('owner_id', ownerId)
    .in('status', ['queued', 'processing', 'failed']);
  if (error) throw new ProxyActionError('outbox_skip_failed', 500, 'تعذّر التخطّي');
  await auditMutation(deps, 'aqar.outbox.skipped', { outbox_id: outboxId, event: str(row.event) }, 'success');
  return { id: outboxId, status: 'skipped', skipped: true };
}

// ─── payment_confirm / payment_reject ────────────────────────────────────

async function loadPaymentRow(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  paymentId: string,
): Promise<Row> {
  const { data, error } = await aqar
    .from('payment_records')
    .select('id, owner_id, apartment_id, tenant_id, amount, status')
    .eq('owner_id', ownerId)
    .eq('id', paymentId)
    .maybeSingle();
  if (error) throw new ProxyActionError('payment_lookup_failed', 500, 'تعذّرت قراءة الدفعة');
  if (!data) throw new ProxyActionError('payment_not_found', 404, 'الدفعة غير موجودة لهذا المالك');
  return data as Row;
}

async function apartmentRentStatus(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  apartmentId: string,
): Promise<string | null> {
  if (!apartmentId) return null;
  const { data } = await aqar
    .from('apartments')
    .select('rent_status')
    .eq('owner_id', ownerId)
    .eq('id', apartmentId)
    .maybeSingle();
  return data ? str((data as Row).rent_status) || null : null;
}

async function paymentConfirm(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const paymentId = str(body.payment_id).trim();
  if (!paymentId) throw new ProxyActionError('validation', 400, 'معرّف الدفعة مفقود');
  const row = await loadPaymentRow(aqar, ownerId, paymentId);
  const status = str(row.status);
  const apartmentId = str(row.apartment_id);
  if (status === 'confirmed') {
    return {
      id: paymentId,
      status: 'confirmed',
      rent_status: await apartmentRentStatus(aqar, ownerId, apartmentId),
      already_confirmed: true,
    };
  }
  if (status === 'rejected') {
    throw new ProxyActionError('validation', 400, 'دفعة مرفوضة لا يمكن تأكيدها — راجعها أولًا');
  }
  // التحديث المشروط بحالة detected: سباق تأكيدين متزامنين يفوز فيه
  // واحد فقط؛ والـ trigger الحيّ `payment_records_on_confirmed` يقلب
  // الشقة `paid` (ويثبّت `confirmed_at` إن غاب).
  const { data: updated, error } = await aqar
    .from('payment_records')
    .update({ status: 'confirmed', confirmed_at: new Date().toISOString() })
    .eq('id', paymentId)
    .eq('owner_id', ownerId)
    .eq('status', 'detected')
    .select('id, status')
    .maybeSingle();
  if (error) throw new ProxyActionError('payment_confirm_failed', 500, 'تعذّر تأكيد الدفعة');
  if (!updated) {
    const current = await loadPaymentRow(aqar, ownerId, paymentId);
    return {
      id: paymentId,
      status: str(current.status),
      rent_status: await apartmentRentStatus(aqar, ownerId, apartmentId),
      already_confirmed: str(current.status) === 'confirmed',
    };
  }
  const note = str(body.note).trim();
  await auditMutation(
    deps,
    'aqar.payment.confirmed',
    { payment_id: paymentId, amount: num(row.amount), note: note || null },
    'success',
    note || null,
  );
  return {
    id: paymentId,
    status: 'confirmed',
    rent_status: await apartmentRentStatus(aqar, ownerId, apartmentId),
  };
}

async function paymentReject(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const paymentId = str(body.payment_id).trim();
  if (!paymentId) throw new ProxyActionError('validation', 400, 'معرّف الدفعة مفقود');
  const row = await loadPaymentRow(aqar, ownerId, paymentId);
  const status = str(row.status);
  const apartmentId = str(row.apartment_id);
  if (status === 'rejected') {
    return {
      id: paymentId,
      status: 'rejected',
      rent_status: await apartmentRentStatus(aqar, ownerId, apartmentId),
      already_rejected: true,
    };
  }
  if (status === 'confirmed') {
    throw new ProxyActionError('validation', 400, 'دفعة مؤكدة لا يمكن رفضها');
  }
  const { data: updated, error } = await aqar
    .from('payment_records')
    .update({ status: 'rejected' })
    .eq('id', paymentId)
    .eq('owner_id', ownerId)
    .eq('status', 'detected')
    .select('id, status')
    .maybeSingle();
  if (error) throw new ProxyActionError('payment_reject_failed', 500, 'تعذّر رفض الدفعة');
  if (!updated) {
    const current = await loadPaymentRow(aqar, ownerId, paymentId);
    return {
      id: paymentId,
      status: str(current.status),
      rent_status: await apartmentRentStatus(aqar, ownerId, apartmentId),
      already_rejected: str(current.status) === 'rejected',
    };
  }
  const note = str(body.note).trim();
  await auditMutation(
    deps,
    'aqar.payment.rejected',
    { payment_id: paymentId, amount: num(row.amount), note: note || null },
    'success',
    note || null,
  );
  return {
    id: paymentId,
    status: 'rejected',
    rent_status: await apartmentRentStatus(aqar, ownerId, apartmentId),
  };
}

// ─── report_monthly / tenant_statement / alerts_report ───────────────────

async function reportMonthly(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const month = parseMonth(body.month);
  if (!month) throw new ProxyActionError('validation', 400, 'الشهر غير صالح — الصيغة YYYY-MM (مثال: 2026-11)');
  const [apartmentRows, tenantRows, confirmedRows] = await Promise.all([
    aqar.from('apartments').select('id, apartment_number, monthly_rent, rent_status, due_day').eq('owner_id', ownerId).limit(1000),
    aqar.from('tenants').select('id, apartment_id, full_name').eq('owner_id', ownerId).limit(1000),
    aqar.from('payment_records').select('amount').eq('owner_id', ownerId).eq('status', 'confirmed').eq('period', month).limit(1000),
  ]);
  if (apartmentRows.error || tenantRows.error || confirmedRows.error) {
    throw new ProxyActionError('report_read_failed', 500, 'تعذّرت قراءة التقرير الشهري');
  }
  const apartments = asRows(apartmentRows.data);
  const tenants = asRows(tenantRows.data);
  const confirmed = asRows(confirmedRows.data);
  const firstTenantByApartment = new Map<string, Row>();
  for (const t of tenants) {
    const key = str(t.apartment_id);
    if (key && !firstTenantByApartment.has(key)) firstTenantByApartment.set(key, t);
  }
  const dueAmount = apartments.reduce((s, a) => s + (num(a.monthly_rent) ?? 0), 0);
  const collectedAmount = confirmed.reduce((s, p) => s + (num(p.amount) ?? 0), 0);
  return {
    month,
    collected_amount: Math.round(collectedAmount * 100) / 100,
    due_amount: Math.round(dueAmount * 100) / 100,
    collected_count: confirmed.length,
    due_count: apartments.length,
    // collection_rate عمولة لكل شقة — لا إجمالي هنا (انظر kpis).
    overdue: apartments
      .filter((a) => str(a.rent_status) !== 'paid')
      .map((a) => ({
        apartment: apartmentLabel(a),
        tenant: firstTenantByApartment.get(str(a.id))
          ? displayValue(firstTenantByApartment.get(str(a.id))!.full_name)
          : '—',
        amount: num(a.monthly_rent),
        due_at: nextDueIso(a.due_day),
      })),
  };
}

async function tenantStatement(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const tenantId = str(body.tenant_id).trim();
  if (!tenantId) throw new ProxyActionError('validation', 400, 'معرّف المستأجر مفقود');
  const month = parseMonth(body.month) ?? currentMonthCairo();
  if (body.month !== undefined && body.month !== null && body.month !== '' && !parseMonth(body.month)) {
    throw new ProxyActionError('validation', 400, 'الشهر غير صالح — الصيغة YYYY-MM (مثال: 2026-11)');
  }
  const tenant = await loadTenant(aqar, ownerId, tenantId);
  const apartment = await loadApartment(aqar, ownerId, str(tenant.apartment_id));
  const { data, error } = await aqar
    .from('payment_records')
    .select('id, amount, status, source, detected_at, confirmed_at')
    .eq('owner_id', ownerId)
    .eq('tenant_id', tenantId)
    .eq('period', month)
    .order('detected_at', { ascending: false });
  if (error) throw new ProxyActionError('statement_read_failed', 500, 'تعذّر قراءة كشف الحساب');
  const payments = asRows(data);
  const monthlyRent = num(apartment.monthly_rent);
  const paid = payments
    .filter((p) => str(p.status) === 'confirmed')
    .reduce((s, p) => s + (num(p.amount) ?? 0), 0);
  return {
    tenant: displayValue(tenant.full_name),
    tenant_name: displayValue(tenant.full_name),
    apartment: apartmentLabel(apartment),
    apartment_name: apartmentLabel(apartment),
    month,
    opening_due: monthlyRent,
    payments: payments.map((p) => ({
      id: str(p.id),
      amount: num(p.amount),
      detected_at: p.detected_at ? str(p.detected_at) : null,
      confirmed_at: p.confirmed_at ? str(p.confirmed_at) : null,
      status: displayValue(p.status),
      source: displayValue(p.source),
    })),
    closing_due: monthlyRent === null ? null : Math.max(0, Math.round((monthlyRent - paid) * 100) / 100),
  };
}

async function alertsReport(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const period = parsePeriod(body.period);
  if (!period) {
    throw new ProxyActionError('validation', 400, 'الفترة غير صالحة — القيم المسموحة: 7d أو 30d أو 90d أو 12m أو all');
  }
  const windowStart = periodWindowStart(period);
  let logQuery = aqar
    .from('automation_logs')
    .select('event, status, error, created_at, request_payload')
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false })
    .limit(2000);
  if (windowStart) logQuery = logQuery.gte('created_at', windowStart);
  const { data, error } = await logQuery;
  if (error) throw new ProxyActionError('alerts_read_failed', 500, 'تعذّر قراءة تقرير التنبيهات');
  const logs = asRows(data);
  const byEvent = new Map<string, { sent: number; failed: number; skipped: number }>();
  const byChannel = new Map<string, { sent: number; failed: number }>();
  let latestError: { at: string; message: string } | null = null;
  for (const l of logs) {
    const event = str(l.event) || '—';
    if (!byEvent.has(event)) byEvent.set(event, { sent: 0, failed: 0, skipped: 0 });
    const e = byEvent.get(event)!;
    if (l.status === 'sent') e.sent += 1;
    else if (l.status === 'failed') e.failed += 1;
    else if (l.status === 'skipped') e.skipped += 1;
    if (l.status === 'sent' || l.status === 'failed') {
      const channel = str(((l.request_payload ?? {}) as Row).channel);
      if (channel) {
        if (!byChannel.has(channel)) byChannel.set(channel, { sent: 0, failed: 0 });
        const c = byChannel.get(channel)!;
        if (l.status === 'sent') c.sent += 1;
        else c.failed += 1;
      }
    }
    if (l.status === 'failed') {
      const message = scrubErrorText(l.error);
      if (message && (!latestError || str(l.created_at) > latestError.at)) {
        latestError = { at: str(l.created_at), message };
      }
    }
  }
  if (!latestError) {
    const { data: obData } = await aqar
      .from('automation_outbox')
      .select('last_error, created_at')
      .eq('owner_id', ownerId)
      .eq('status', 'failed')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (obData) {
      const message = scrubErrorText((obData as Row).last_error);
      if (message) latestError = { at: str((obData as Row).created_at), message };
    }
  }
  return {
    by_event: [...byEvent.entries()].map(([event, c]) => ({ event, ...c })),
    by_channel: [...byChannel.entries()].map(([channel, c]) => ({ channel, ...c })),
    last_error: latestError ? latestError.message : null,
  };
}

// ─── send_test ───────────────────────────────────────────────────────────

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  if (typeof v === 'string' && v.trim()) {
    try {
      const parsed: unknown = JSON.parse(v);
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
      }
    } catch {
      // ليست JSON — تُعامل كقائمة مفصولة بفواصل.
    }
    return v.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

/** قيم متغيّرات القالب من بيانات المالك الحقيقية (أول مستأجر/شقة/دفعة). */
async function resolveTemplateValues(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  settings: Row,
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {};
  const { data: tenantData } = await aqar
    .from('tenants')
    .select('id, full_name, phone, apartment_id')
    .eq('owner_id', ownerId)
    .limit(100);
  const tenants = asRows(tenantData);
  const tenant = tenants[0] ?? null;
  if (tenant) {
    values.tenant_name = str(tenant.full_name) || null;
    values.tenant_phone_masked = maskPhone(tenant.phone);
    const { data: aptData } = await aqar
      .from('apartments')
      .select('id, apartment_number, monthly_rent, due_day')
      .eq('owner_id', ownerId)
      .eq('id', str(tenant.apartment_id))
      .maybeSingle();
    if (aptData) {
      const apt = aptData as Row;
      values.apartment_name = apartmentLabel(apt);
      values.rent_amount = num(apt.monthly_rent);
      values.due_date = nextDueIso(apt.due_day);
    }
    const { data: payData } = await aqar
      .from('payment_records')
      .select('amount, detected_at')
      .eq('owner_id', ownerId)
      .eq('tenant_id', str(tenant.id))
      .order('detected_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (payData) values.last_payment_at = str((payData as Row).detected_at) || null;
  }
  values.collection_phone = str(settings.collection_phone) || null;
  const { data: idnData } = await aqar
    .from('platform_identities')
    .select('email')
    .eq('app_user_id', ownerId)
    .maybeSingle();
  if (idnData) values.customer_name = str((idnData as Row).email) || null;
  return values;
}

/**
 * محاولة best-effort لقراءة نص جسم القالب من Meta (عبر `getTemplates`)
 * وحلّ متغيّراته — نص القالب غير مخزَّن في `integration_templates`.
 * أي تعذّر ⇒ null (الإرسال نفسه لا يتأثر).
 */
async function resolveTemplateBodyText(
  mad3oomUrl: string,
  callerToken: string,
  phoneNumberId: string,
  templateName: string,
  values: Record<string, unknown>,
): Promise<string | null> {
  try {
    const res = await fetch(`${mad3oomUrl}/functions/v1/whatsapp-graph-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${callerToken}` },
      body: JSON.stringify({
        operation: 'getTemplates',
        payload: { phone_number_id: phoneNumberId },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => null) as Row | null;
    const templates = asRows((body?.data as Row | null)?.data);
    const tpl = templates.find((t) => str(t.name) === templateName) as Row | undefined;
    if (!tpl) return null;
    const components = asRows(tpl.components);
    const bodyComp = components.find((c) => str(c.type) === 'BODY') as Row | undefined;
    const text = str(bodyComp?.text);
    if (!text) return null;
    return resolveTemplateText(text, values).text;
  } catch {
    return null;
  }
}

const GRAPH_SEND_ERROR_AR: Record<string, string> = {
  recipient_suppressed: 'المستلم في قائمة كبح واتساب (ألغى الاشتراك)',
  missing_marketing_consent: 'القالب تسويقي والمستلم بلا موافقة تسويق مسجَّلة',
  not_connected: 'لا يوجد تكامل واتساب مربوط بهذا الحساب',
  decryption_failed: 'تعذّر فك تشفير اعتماد واتساب',
};

async function sendTest(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, mad3oom, ctx, mad3oomUrl, platformUserId, ownerId, body } = deps;
  const templateKey = str(body.template_key).trim();
  if (!templateKey) {
    throw new ProxyActionError('validation', 400, 'مفتاح القالب مفقود للإرسال التجريبي');
  }

  // الإرسال يمرّ عبر whatsapp-graph-request بتوكن المنادي نفسه — فالقالب
  // يجب أن يكون لحساب المنادي؛ وإلا ردّت الدالة not_connected. نرفض
  // مبكرًا برسالة صريحة بدل أي إرسال من رقم لا يملكه المنادي.
  if (platformUserId !== ctx.userId) {
    return {
      sent: false,
      skipped_reason: 'الإرسال التجريبي متاح لقوالب حساب الأدمن المنادي فقط — قالب مالك آخر يحتاج جلسته',
    };
  }

  const { data: tplData, error: tplErr } = await mad3oom
    .from('integration_templates')
    .select('template_key, owner_user_id, channel, language, category, required_variables, optional_variables, body_variable_order, provider, provider_template_name, provider_language_code, status')
    .eq('owner_user_id', platformUserId)
    .eq('template_key', templateKey)
    .maybeSingle();
  if (tplErr) throw new ProxyActionError('template_lookup_failed', 500, 'تعذّرت قراءة القالب');
  if (!tplData) throw new ProxyActionError('template_not_found', 404, 'القالب غير موجود لهذا المالك');
  const tpl = tplData as Row;
  if (str(tpl.status) !== 'active') {
    throw new ProxyActionError(
      'template_not_active',
      403,
      'القالب غير نشط — فعّله أولًا قبل الإرسال التجريبي',
      'TEMPLATE_NOT_ACTIVE',
    );
  }

  const { data: settingsData } = await aqar
    .from('integration_settings')
    .select('send_mode, collection_phone, selected_phone_number_id')
    .eq('owner_id', ownerId)
    .maybeSingle();
  const settings = ((settingsData ?? {}) as Row);
  if (str(settings.send_mode) === 'disabled') {
    return {
      sent: false,
      skipped_reason: 'الإرسال معطّل في إعدادات هذا العميل (send_mode = disabled) — فعّل الإرسال أولًا',
    };
  }

  let recipient = normalizeEgyptPhone(body.test_recipient);
  if (
    body.test_recipient !== undefined && body.test_recipient !== null &&
    String(body.test_recipient).trim() !== '' && !recipient
  ) {
    throw new ProxyActionError('validation', 400, 'رقم المستلم التجريبي غير صالح');
  }
  // البند 14: لا مستلم افتراضي من الإعدادات — غياب test_recipient ⇒
  // تخطٍّ صريح يسمّي المستلم المفقود، لا إرسال. (`collection_phone`
  // يبقى متغيّر قالب فقط في resolveTemplateValues، لا مستلمًا.)
  if (!recipient) {
    return {
      sent: false,
      skipped_reason: 'لا يوجد مستلم تجريبي — مرّر test_recipient في الطلب (لا مستلم افتراضي من الإعدادات بعد البند 14)',
    };
  }

  const { data: igData } = await mad3oom
    .from('integrations')
    .select('metadata')
    .eq('user_id', platformUserId)
    .eq('provider', 'whatsapp');
  const pnids = asRows(igData)
    .map((r) => str(((r.metadata ?? {}) as Row).phone_number_id))
    .filter(Boolean);
  const selected = str(settings.selected_phone_number_id);
  const channel = str(tpl.channel);
  const fromNumber = [selected, channel].find((v) => v && pnids.includes(v)) ?? pnids[0] ?? null;
  if (!fromNumber) {
    return { sent: false, skipped_reason: 'لا يوجد رقم واتساب مربوط بهذا الحساب' };
  }

  // ── حارسا الإرسال التجريبي (بأمر محمود 2026-11-29): لا إرسال إلا
  // لرقمٍ محادثتُه مفتوحة (24 ساعة) وضمن الـ 1,000 رسالة خدمة المجانية
  // الشهرية لهذا الرقم — مرآة `checkConversationWindow` و
  // `countOutboundServiceMessages` في ريبو الواتساب. فشل أي تحقق ⇒
  // تخطٍّ مغلق (لا إرسال) لأن القاعدة استثناء لا يُثبَت بلا تحقق.
  const { data: stateData, error: stateErr } = await mad3oom
    .from('bot_user_states')
    .select('last_inbound_message_at, last_interaction')
    .eq('user_id', platformUserId)
    .eq('phone_number', digitsOnly(recipient))
    .maybeSingle();
  if (stateErr) {
    return { sent: false, skipped_reason: 'تعذّر التحقق من نافذة المحادثة (24 ساعة) — لم يُرسَل' };
  }
  const lastInteraction = str((stateData as Row | null)?.last_inbound_message_at) ||
    str((stateData as Row | null)?.last_interaction);
  if (!isWindowOpen(lastInteraction)) {
    return {
      sent: false,
      skipped_reason: 'لا توجد محادثة مفتوحة (24 ساعة) مع هذا الرقم — الإرسال التجريبي للمحادثات المفتوحة فقط',
    };
  }
  const { count: freeUsed, error: freeErr } = await mad3oom
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', platformUserId)
    .eq('waba_id', fromNumber)
    .eq('direction', 'outbound')
    .in('message_type', ['text', 'media'])
    .neq('status', 'failed')
    .in('delivery_status', ['sent', 'delivered', 'read'])
    .gte('created_at', cairoMonthStartIso());
  if (freeErr) {
    return { sent: false, skipped_reason: 'تعذّر التحقق من رصيد الرسائل المجانية (1,000 شهريًا) — لم يُرسَل' };
  }
  const freeUsedCount = freeUsed ?? 0;
  if (freeUsedCount >= FREE_TIER_LIMIT) {
    return {
      sent: false,
      skipped_reason: `استُنفدت الرسائل المجانية لهذا الرقم هذا الشهر (${freeUsedCount}/1000) — الإرسال التجريبي ضمن الـ 1,000 فقط`,
    };
  }

  const values = await resolveTemplateValues(aqar, ownerId, settings);
  const required = asStringArray(tpl.required_variables);
  const order = asStringArray(tpl.body_variable_order);
  const missing = required.filter((n) => values[n] === null || values[n] === undefined || values[n] === '');
  if (missing.length > 0) {
    return {
      sent: false,
      skipped_reason: `تعذّر حلّ متغيّر القالب: ${missing.join('، ')} — لا توجد بيانات له في حساب المالك`,
    };
  }
  const components = buildTemplateComponents(order.length > 0 ? order : required, values);
  const templateName = str(tpl.provider_template_name) || templateKey;
  const languageCode = str(tpl.provider_language_code) || str(tpl.language) || 'ar';

  let res: Response;
  try {
    res = await fetch(`${mad3oomUrl}/functions/v1/whatsapp-graph-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.token}` },
      body: JSON.stringify({
        operation: 'sendTemplate',
        payload: {
          to: recipient,
          templateName,
          languageCode,
          components,
          phone_number_id: fromNumber,
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    await auditMutation(deps, 'aqar.send_test', { template_key: templateKey, error: 'unreachable' }, 'error');
    throw new ProxyActionError('send_failed', 502, 'تعذّر الاتصال بخدمة إرسال واتساب');
  }
  const resBody = await res.json().catch(() => null) as Row | null;
  if (!res.ok || !resBody || resBody.success !== true) {
    const code = str(resBody?.error);
    const arabic = GRAPH_SEND_ERROR_AR[code] ??
      (scrubErrorText(str(resBody?.message) || code || `HTTP ${res.status}`) || 'خطأ غير معروف');
    await auditMutation(
      deps,
      'aqar.send_test',
      { template_key: templateKey, error: code || 'send_failed' },
      'error',
      arabic,
    );
    throw new ProxyActionError('send_failed', 502, `تعذّر الإرسال التجريبي: ${arabic}`);
  }
  const messageId = str(((resBody.data as Row | null)?.messages as Row[] | undefined)?.[0]?.id) || null;
  const resolvedText = await resolveTemplateBodyText(mad3oomUrl, ctx.token, fromNumber, templateName, values);
  await auditMutation(
    deps,
    'aqar.send_test',
    { template_key: templateKey, recipient_masked: maskPhone(recipient), message_id: messageId },
    'success',
  );
  return {
    sent: true,
    message_id: messageId,
    channel: 'whatsapp',
    template_key: templateKey,
    recipient_masked: maskPhone(recipient),
    resolved_text: resolvedText,
    free_tier_used: freeUsedCount,
    free_tier_limit: FREE_TIER_LIMIT,
  };
}

// ─── receipt_upload / receipt_confirm ────────────────────────────────────
// النقل signed URL بقرار محمود (2026-11-29) — لا base64.
// التدفق: (1) receipt_upload يتحقق من الدفعة والملف، يحسب المسار عبر
// `build_attachment_path` الحيّة، ويصدر رابط رفع موقّعًا (upsert: false).
// (2) receipt_confirm يتحقق أن الكائن رُفع فعلًا على ذلك المسار (موجود،
// حجمه ونوعه ضمن الحد) ثم يسجّل الصف في `aqar.attachments`.
// لماذا ليس `register_attachment`؟ الدالة الحيّة تقرأ `auth.uid()` —
// وهو null تحت مفتاح الخدمة (لا `sub` في JWT الخدمة) فترفع «غير مصرّح»؛
// و`aqar-files` تستدعيها بتوكن المستخدم نفسه الذي لا يملكه البروكسي.
// البديل هنا يعيد إنتاج سلوكها حرفيًا: نفس `build_attachment_path`
// للمسار، ونفس أعمدة الصف (kind='receipt')، مع فحص الملكية في البروكسي
// (الدفعة تخص المالك) بدل `auth.uid()`. المسار المعتمد:
// `<owner>/payment/<payment>/<uuid>-<name>` — لا صيغة `receipts/…`.

async function receiptUpload(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const paymentId = str(body.payment_id).trim();
  if (!paymentId) throw new ProxyActionError('validation', 400, 'معرّف الدفعة مفقود');
  const fileName = str(body.file_name).trim();
  if (!fileName) throw new ProxyActionError('validation', 400, 'اسم الملف مفقود');
  if (!isReceiptExtension(fileName)) {
    throw new ProxyActionError(
      'validation',
      400,
      `امتداد الملف غير مسموح للإيصالات — المسموح: ${RECEIPT_EXTENSIONS.join('، ')}`,
    );
  }
  const contentType = str(body.content_type).trim().toLowerCase();
  if (contentType && !isReceiptMime(contentType)) {
    throw new ProxyActionError('validation', 400, `نوع الملف غير مسموح للإيصالات: ${contentType}`);
  }

  await loadPaymentRow(aqar, ownerId, paymentId);

  const { data: pathData, error: pathErr } = await aqar.rpc('build_attachment_path', {
    p_owner_id: ownerId,
    p_entity_type: 'payment',
    p_entity_id: paymentId,
    p_file_name: fileName,
  });
  if (pathErr || typeof pathData !== 'string' || !pathData) {
    throw new ProxyActionError('receipt_path_failed', 500, 'تعذّر حساب مسار الإيصال');
  }
  const path = pathData as string;

  const { data: signed, error: signErr } = await aqar.storage
    .from(RECEIPT_BUCKET)
    .createSignedUploadUrl(path, { upsert: false });
  if (signErr || !signed?.signedUrl) {
    throw new ProxyActionError('receipt_url_failed', 500, 'تعذّر إصدار رابط الرفع');
  }
  await auditMutation(
    deps,
    'aqar.receipt_upload',
    { payment_id: paymentId, path },
    'success',
  );
  return {
    payment_id: paymentId,
    upload_url: signed.signedUrl,
    token: signed.token,
    path,
    bucket: RECEIPT_BUCKET,
    file_name: fileName,
    content_type: contentType || null,
    // هذا الإصدار من supabase-js لا يضبط صلاحية رابط الرفع — الصلاحية
    // افتراضية من التخزين؛ الحماية الفعلية هي المسار الفريد لكل إصدار
    // + upsert: false + التحقق في التأكيد. انظر README.
    expires_in: null,
  };
}

async function receiptConfirm(deps: V2Deps): Promise<Record<string, unknown>> {
  const { aqar, ownerId, body } = deps;
  const paymentId = str(body.payment_id).trim();
  if (!paymentId) throw new ProxyActionError('validation', 400, 'معرّف الدفعة مفقود');
  const path = str(body.path).trim();
  if (!path || !isReceiptPathFor(path, ownerId, paymentId)) {
    throw new ProxyActionError('validation', 400, 'مسار الإيصال غير صالح لهذه الدفعة');
  }

  await loadPaymentRow(aqar, ownerId, paymentId);

  const split = splitReceiptPath(path);
  if (!split) throw new ProxyActionError('validation', 400, 'مسار الإيصال غير صالح');
  const { data: listed, error: listErr } = await aqar.storage
    .from(RECEIPT_BUCKET)
    .list(split.dir, { limit: 10, search: split.fileName });
  if (listErr) throw new ProxyActionError('receipt_check_failed', 500, 'تعذّرت قراءة التخزين للتحقق من الإيصال');
  const obj = (Array.isArray(listed) ? listed : []).find((o) => (o as unknown as Row).name === split.fileName) as unknown as Row | undefined;
  if (!obj) {
    throw new ProxyActionError('receipt_not_uploaded', 404, 'الإيصال لم يُرفع بعد على هذا المسار — ارفعه أولًا ثم أكّد');
  }
  const meta = ((obj.metadata ?? {}) as Row);
  const sizeRaw = meta.size ?? meta.contentLength ?? null;
  const size = typeof sizeRaw === 'number' && Number.isFinite(sizeRaw) ? sizeRaw : null;
  const mime = str(meta.mimetype) || str(meta.mime_type) || str(meta.contentType);
  if (size === null || size > RECEIPT_MAX_BYTES) {
    throw new ProxyActionError('receipt_too_large', 413, `حجم الإيصال يتجاوز ${RECEIPT_MAX_BYTES / (1024 * 1024)}MB`);
  }
  if (!isReceiptMime(mime)) {
    throw new ProxyActionError('receipt_type_not_allowed', 415, `نوع الملف المرفوع غير مسموح للإيصالات: ${mime || 'غير معروف'}`);
  }

  // عدم تكرار: تأكيد ثانٍ لنفس المسار يرجع الصف الموجود بدل صف مكرر.
  const existingRow = async (): Promise<Row | null> => {
    const { data } = await aqar
      .from('attachments')
      .select('id, path, file_name, mime_type, size_bytes')
      .eq('owner_id', ownerId)
      .eq('bucket', RECEIPT_BUCKET)
      .eq('path', path)
      .maybeSingle();
    return (data as Row | null) ?? null;
  };
  const existing = await existingRow();
  if (existing) {
    return {
      payment_id: paymentId,
      attachment_id: str(existing.id),
      path,
      file_name: str(existing.file_name),
      mime_type: str(existing.mime_type),
      size_bytes: typeof existing.size_bytes === 'number' ? existing.size_bytes : null,
      stored: true,
      already_linked: true,
    };
  }

  const displayName = receiptDisplayName(path) ?? split.fileName;
  const { data: inserted, error: insErr } = await aqar
    .from('attachments')
    .insert({
      owner_id: ownerId,
      entity_type: 'payment',
      entity_id: paymentId,
      bucket: RECEIPT_BUCKET,
      path,
      file_name: displayName,
      mime_type: mime,
      size_bytes: size,
      kind: RECEIPT_KIND,
      caption: null,
    })
    .select('id')
    .single();
  if (insErr || !inserted) {
    // سباق تأكيدين متزامنين: أعد القراءة — إن وُجد الصف أرجعه.
    const raced = await existingRow();
    if (raced) {
      return {
        payment_id: paymentId,
        attachment_id: str(raced.id),
        path,
        file_name: str(raced.file_name),
        mime_type: str(raced.mime_type),
        size_bytes: typeof raced.size_bytes === 'number' ? raced.size_bytes : null,
        stored: true,
        already_linked: true,
      };
    }
    throw new ProxyActionError('receipt_link_failed', 500, 'تعذّر ربط الإيصال بالدفعة');
  }
  const attachmentId = str((inserted as Row).id);
  await auditMutation(
    deps,
    'aqar.receipt_confirm',
    { payment_id: paymentId, path, attachment_id: attachmentId },
    'success',
  );
  return {
    payment_id: paymentId,
    attachment_id: attachmentId,
    path,
    file_name: displayName,
    mime_type: mime,
    size_bytes: size,
    stored: true,
  };
}

// ─── الموجه ─────────────────────────────────────────────────────────────

export const V2_ACTIONS = new Set([
  'kpis',
  'aging',
  'apartment_detail',
  'apartment_set_rate',
  'tenant_detail',
  'payments',
  'outbox',
  'outbox_retry',
  'outbox_skip',
  'payment_confirm',
  'payment_reject',
  'report_monthly',
  'tenant_statement',
  'alerts_report',
  'send_test',
  'receipt_upload',
  'receipt_confirm',
]);

export async function runV2Action(action: string, deps: V2Deps): Promise<Record<string, unknown>> {
  switch (action) {
    case 'kpis':
      return kpis(deps);
    case 'aging':
      return aging(deps);
    case 'apartment_detail':
      return apartmentDetail(deps);
    case 'apartment_set_rate':
      return apartmentSetRate(deps);
    case 'tenant_detail':
      return tenantDetail(deps);
    case 'payments':
      return paymentsList(deps);
    case 'outbox':
      return outboxList(deps);
    case 'outbox_retry':
      return outboxRetry(deps);
    case 'outbox_skip':
      return outboxSkip(deps);
    case 'payment_confirm':
      return paymentConfirm(deps);
    case 'payment_reject':
      return paymentReject(deps);
    case 'report_monthly':
      return reportMonthly(deps);
    case 'tenant_statement':
      return tenantStatement(deps);
    case 'alerts_report':
      return alertsReport(deps);
    case 'send_test':
      return sendTest(deps);
    case 'receipt_upload':
      return receiptUpload(deps);
    case 'receipt_confirm':
      return receiptConfirm(deps);
    default:
      throw new ProxyActionError('unknown_action', 404, 'فعل غير معروف');
  }
}
