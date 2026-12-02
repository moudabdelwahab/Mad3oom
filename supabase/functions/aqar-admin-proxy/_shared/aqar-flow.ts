// =============================================================================
// _shared/aqar-flow.ts — أفعال الردّ الآلي عبر البروكسي (25/26)
// =============================================================================
// مرآة خادمية لمنطق aqar-api في ريبو التطبيق
// (`supabase/functions/aqar-api/_shared/aqar-service.ts`) — نفس القواعد
// حرفيًا، لا نسخة ثانية من المنطق:
//
//   • مطابقة المستأجر برقمه على آخر 8 أرقام (normalizePhone +
//     phonesMatchLast8 في pure.ts) — تفاديًا لاختلاف صيغ الإدخال.
//   • المبلغ المستحق = الإيجار × نسبة التحصيل (الافتراضي 100 لا 0).
//   • بلاغ الدفع يُسجَّل بحالة `detected` فقط — لا يغيّر حالة الإيجار،
//     ولا تأكيد تلقائي أبدًا: التأكيد قرار المالك من داخل التطبيق.
//   • `app_access` يُفحص قبل أي عملية (مفعَّل وغير منتهٍ).
//
// ما يخرج من هنا مقنَّع: اسم المستأجر ورقم الشقة والمبالغ والملخّص
// فقط — لا `national_id` ولا هاتف كامل ولا `payload` خام ولا
// `spouse_name`. الهاتف الكامل يُحفَظ في `payment_records.sender_hint`
// داخل عقار فقط، كما يفعل aqar-api نفسه — ولا يغادر البروكسي أبدًا.
//
// حلّ `PAY_CONFIRM:<outbox_id>`:
//   صف `automation_outbox` يعطي المالك والحمولة؛ `tenant_phone` من
//   الحمولة (مفاتيح fieldCatalog في whatsapp-dispatch) يحلّ المستأجر،
//   وإن غاب وكان `entity_type='tenant'` يُستخدم `entity_id` مباشرةً.
//   أي غموض (مستأجران على آخر 8 أرقام، شقة مفقودة، حمولة بلا هاتف)
//   ⇒ خطأ صريح 422 لا تخمين. منع التكرار بـ dedupe_key
//   `whatsapp:PAY_CONFIRM:<outbox_id>` — ضغطة ثانية تُعيد البلاغ
//   نفسه (duplicate) ولا تُدرج صفًا ثانيًا.
// =============================================================================
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  buildRentSummary,
  maskPhone,
  normalizePhone,
  parseButtonPayload,
  phonesMatchLast8,
  RENT_STATUS_LABELS,
} from './pure.ts';
import { nextDueIso } from './overview.ts';
import {
  extractVerificationCode,
  mapVerifyResult,
  MAX_VERIFICATION_ATTEMPTS,
  type VerifyResultCode,
} from './verification-code.ts';
import {
  buildSelfServiceReply,
  detectSelfServiceIntent,
  type SelfServiceIntent,
  type SelfServiceRentStatus,
} from './self-service.ts';

type Row = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AqarFlowError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = 'AqarFlowError';
    this.code = code;
    this.status = status;
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** المستحق = الإيجار × نسبة التحصيل؛ صف بلا نسبة يعني تحصيلًا كاملًا (100). */
export function collectedAmount(apartment: Row): number {
  const rent = Number(apartment.monthly_rent) || 0;
  const rate =
    apartment.collection_rate === null || apartment.collection_rate === undefined
      ? 100
      : Number(apartment.collection_rate);
  return Math.round((rent * rate) / 100 * 100) / 100;
}

function currentPeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** تطبيق عقار مفعَّل لهذا المالك قبل أي عملية — كما في aqar-api. */
export async function assertAqarAppAccess(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
): Promise<void> {
  const { data, error } = await aqar
    .from('app_access')
    .select('is_enabled, expires_at')
    .eq('user_id', ownerId)
    .maybeSingle();
  if (error) throw new AqarFlowError('app_access_check_failed', 500, 'تعذّر فحص تفعيل تطبيق عقار');
  const enabled =
    (data as Row | null)?.is_enabled === true &&
    (!(data as Row | null)?.expires_at ||
      new Date(str((data as Row)?.expires_at)).getTime() > Date.now());
  if (!enabled) {
    throw new AqarFlowError('app_not_enabled', 403, 'تطبيق عقار غير مفعّل لهذا الحساب');
  }
}

interface TenantRow extends Row {
  id: string;
  full_name: string;
  phone: string;
  apartment_id: string;
}

/** مستأجر المالك برقم هاتفه (آخر 8 أرقام). صفر ⇒ 404، وأكثر من واحد ⇒ 422. */
export async function findTenantByPhone(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  phone: string,
): Promise<TenantRow> {
  const normalized = normalizePhone(phone);
  if (!normalized) {
    throw new AqarFlowError('invalid_phone', 400, 'رقم الهاتف مطلوب');
  }
  const { data, error } = await aqar
    .from('tenants')
    .select('id, full_name, phone, apartment_id')
    .eq('owner_id', ownerId);
  if (error) throw new AqarFlowError('tenant_lookup_failed', 500, 'تعذّر البحث عن المستأجر');
  const matches = ((data ?? []) as TenantRow[]).filter((t) => phonesMatchLast8(t.phone, phone));
  if (matches.length === 0) {
    throw new AqarFlowError('tenant_not_found', 404, 'لا يوجد مستأجر بهذا الرقم');
  }
  if (matches.length > 1) {
    throw new AqarFlowError(
      'ambiguous_tenant',
      422,
      'الرقم يطابق أكثر من مستأجر — يلزم تحقق يدوي قبل الرد',
    );
  }
  return matches[0];
}

async function getTenantById(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  tenantId: string,
): Promise<TenantRow> {
  const { data, error } = await aqar
    .from('tenants')
    .select('id, full_name, phone, apartment_id')
    .eq('owner_id', ownerId)
    .eq('id', tenantId)
    .maybeSingle();
  if (error) throw new AqarFlowError('tenant_lookup_failed', 500, 'تعذّر البحث عن المستأجر');
  if (!data) throw new AqarFlowError('tenant_not_found', 404, 'لا يوجد مستأجر بهذا الرقم');
  return data as TenantRow;
}

async function getApartment(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  apartmentId: string,
): Promise<Row> {
  const { data, error } = await aqar
    .from('apartments')
    .select('id, apartment_number, floor, address, monthly_rent, collection_rate, due_day, rent_status')
    .eq('owner_id', ownerId)
    .eq('id', apartmentId)
    .maybeSingle();
  if (error) throw new AqarFlowError('apartment_lookup_failed', 500, 'تعذّرت قراءة الشقة');
  if (!data) throw new AqarFlowError('apartment_not_found', 404, 'لا توجد شقة مرتبطة بهذا المستأجر');
  return data as Row;
}

/** معرّف مدعوم (platform_user_id) المقابل لمالك عقار — لهدف التدقيق. */
export async function resolvePlatformUserId(
  aqar: SupabaseClient<any, 'aqar', any>,
  aqarOwnerId: string,
): Promise<string | null> {
  const { data, error } = await aqar
    .from('platform_identities')
    .select('platform_user_id')
    .eq('app_user_id', aqarOwnerId)
    .maybeSingle();
  if (error || !data) return null;
  return str((data as Row).platform_user_id) || null;
}

export interface RentStatusResult {
  tenant_name: string;
  phone_masked: string;
  apartment_number: string;
  address: string;
  monthly_rent: number;
  collection_rate: number;
  collected_amount: number;
  due_day: number | null;
  next_due_at: string | null;
  rent_status: string;
  rent_status_label: string;
  is_paid: boolean;
  amount_due: number;
  summary: string;
  reply_text: string;
}

/**
 * ملخّص حالة الإيجار لمستأجر — مرآة `getRentStatus` في aqar-api.
 * `platformUserId` (مدعوم) يحلّ مالك عقار عبر `platform_identities`
 * (كما في settings.ts)؛ لا يُقبل هاتف وحده بلا مالك حتى لا يطابق
 * مستأجرًا عند مالك آخر.
 */
export async function rentStatusForOwner(
  aqar: SupabaseClient<any, 'aqar', any>,
  resolveAqarOwnerId: (platformUserId: string) => Promise<string | null>,
  platformUserId: string,
  phone: string,
): Promise<RentStatusResult> {
  const ownerId = await resolveAqarOwnerId(platformUserId);
  if (!ownerId) {
    throw new AqarFlowError('owner_not_linked', 400, 'العميل غير مربوط بتطبيق عقار بعد');
  }
  await assertAqarAppAccess(aqar, ownerId);
  const tenant = await findTenantByPhone(aqar, ownerId, phone);
  const apartment = await getApartment(aqar, ownerId, tenant.apartment_id);
  const due = collectedAmount(apartment);
  const status = str(apartment.rent_status);
  const isPaid = status === 'paid';
  const rate =
    apartment.collection_rate === null || apartment.collection_rate === undefined
      ? 100
      : Number(apartment.collection_rate);
  const summary = buildRentSummary({
    apartmentNumber: apartment.apartment_number,
    amountDue: due,
    dueDay: apartment.due_day,
    rentStatus: status,
  });
  return {
    tenant_name: str(tenant.full_name),
    phone_masked: maskPhone(tenant.phone),
    apartment_number: str(apartment.apartment_number),
    address: str(apartment.address),
    monthly_rent: Number(apartment.monthly_rent) || 0,
    collection_rate: rate,
    collected_amount: due,
    due_day: num(apartment.due_day),
    next_due_at: nextDueIso(apartment.due_day),
    rent_status: status,
    rent_status_label: RENT_STATUS_LABELS[status] ?? status,
    is_paid: isPaid,
    amount_due: isPaid ? 0 : due,
    summary,
    reply_text: summary,
  };
}

export interface PaymentReportResult {
  duplicate: boolean;
  payment_record_id: string;
  aqar_owner_id: string;
  amount: number;
  currency: string;
  period: string;
  status: 'detected';
  tenant_name: string;
  apartment_number: string;
  phone_masked: string;
  requires_owner_confirmation: true;
  reply_text: string;
}

/**
 * يسجّل بلاغ دفع من ضغطة زر `PAY_CONFIRM:<outbox_id>`.
 * الحمولة تُحلّ إلى المستأجر/الدفعة من صف `automation_outbox` وحده
 * (المالك + `tenant_phone` من الحمولة، أو `entity_id` إن كان الكيان
 * مستأجرًا) — لا يُقبل هاتف من المتصل بديلًا عن الحمولة حتى لا يسجَّل
 * بلاغ على مستأجر آخر بضغطة مزوَّرة. المبلغ من الحمولة
 * (`collected_amount`) وإلا من صيغة التحصيل. الحالة `detected`
 * دائمًا، ولا يُمسّ `rent_status` ولا `confirmed_at` — التأكيد قرار
 * المالك وحده من داخل التطبيق.
 */
export async function reportPaymentFromButton(
  aqar: SupabaseClient<any, 'aqar', any>,
  buttonPayload: string,
  note?: string,
): Promise<PaymentReportResult> {
  let parsed: { kind: string; ref: string };
  try {
    parsed = parseButtonPayload(buttonPayload);
  } catch {
    throw new AqarFlowError('invalid_button_payload', 400, 'حمولة الزر غير صالحة — الصيغة المتوقعة PAY_CONFIRM:<outbox_id>');
  }
  if (parsed.kind !== 'PAY_CONFIRM') {
    throw new AqarFlowError('unsupported_button_kind', 400, 'نوع الزر غير مدعوم لبلاغ دفع');
  }
  const outboxId = parsed.ref;
  if (!UUID_RE.test(outboxId)) {
    throw new AqarFlowError('invalid_outbox_id', 400, 'معرّف صف الإرسال غير صالح');
  }

  const { data: outbox, error: obErr } = await aqar
    .from('automation_outbox')
    .select('id, owner_id, event, entity_type, entity_id, payload, status')
    .eq('id', outboxId)
    .maybeSingle();
  if (obErr) throw new AqarFlowError('outbox_lookup_failed', 500, 'تعذّرت قراءة صف الإرسال');
  if (!outbox) throw new AqarFlowError('outbox_not_found', 404, 'صف الإرسال غير موجود');
  const row = outbox as Row;
  const ownerId = str(row.owner_id);
  if (!ownerId) throw new AqarFlowError('unresolvable_outbox', 422, 'صف الإرسال بلا مالك');

  await assertAqarAppAccess(aqar, ownerId);

  const payload = (row.payload ?? {}) as Row;
  let tenant: TenantRow;
  const tenantPhone = str(payload.tenant_phone);
  if (tenantPhone) {
    tenant = await findTenantByPhone(aqar, ownerId, tenantPhone);
  } else if (str(row.entity_type) === 'tenant' && str(row.entity_id)) {
    tenant = await getTenantById(aqar, ownerId, str(row.entity_id));
  } else {
    throw new AqarFlowError(
      'unresolvable_outbox',
      422,
      'حمولة الإرسال بلا رقم مستأجر ولا كيان مستأجر — يلزم تحقق يدوي',
    );
  }
  const apartment = await getApartment(aqar, ownerId, tenant.apartment_id);

  const payloadAmount = num(payload.collected_amount);
  const amount = payloadAmount !== null && payloadAmount > 0 ? payloadAmount : collectedAmount(apartment);
  const period = currentPeriod();
  const reference = `PAY_CONFIRM:${outboxId}`;
  const dedupeKey = `whatsapp:${reference}`;

  // منع التكرار: ضغطة ثانية على الزر نفسه تُعيد البلاغ نفسه.
  const { data: existing, error: exErr } = await aqar
    .from('payment_records')
    .select('id, amount, period, status')
    .eq('dedupe_key', dedupeKey)
    .maybeSingle();
  if (exErr) throw new AqarFlowError('duplicate_check_failed', 500, 'تعذّر فحص تكرار البلاغ');
  if (existing) {
    const ex = existing as Row;
    return {
      duplicate: true,
      payment_record_id: str(ex.id),
      aqar_owner_id: ownerId,
      amount: Number(ex.amount) || amount,
      currency: 'EGP',
      period: str(ex.period) || period,
      status: 'detected',
      tenant_name: str(tenant.full_name),
      apartment_number: str(apartment.apartment_number),
      phone_masked: maskPhone(tenant.phone),
      requires_owner_confirmation: true,
      reply_text: 'بلاغك مسجَّل بالفعل وسيراجعه المالك ويؤكّده — لا حاجة لإعادة الضغط.',
    };
  }

  const now = new Date().toISOString();
  const { data: inserted, error: insErr } = await aqar
    .from('payment_records')
    .insert({
      owner_id: ownerId,
      apartment_id: apartment.id,
      tenant_id: tenant.id,
      amount,
      currency: 'EGP',
      period,
      status: 'detected',
      source: 'notification',
      source_app: 'whatsapp:mad3oom',
      source_title: 'بلاغ تحويل من المستأجر عبر الواتساب',
      source_text: note ?? null,
      sender_hint: tenant.phone,
      reference,
      detected_at: now,
      dedupe_key: dedupeKey,
    })
    .select('id, amount, status, period')
    .single();
  if (insErr) {
    // سباق ضغطتين متزامنتين على القيد الفريد (إن وُجد) ⇒ أعد القراءة
    // بدل فشل البلاغ: الضغطة الثانية تُعامل كمكررة.
    const { data: raced } = await aqar
      .from('payment_records')
      .select('id, amount, period, status')
      .eq('dedupe_key', dedupeKey)
      .maybeSingle();
    if (raced) {
      const r = raced as Row;
      return {
        duplicate: true,
        payment_record_id: str(r.id),
        aqar_owner_id: ownerId,
        amount: Number(r.amount) || amount,
        currency: 'EGP',
        period: str(r.period) || period,
        status: 'detected',
        tenant_name: str(tenant.full_name),
        apartment_number: str(apartment.apartment_number),
        phone_masked: maskPhone(tenant.phone),
        requires_owner_confirmation: true,
        reply_text: 'بلاغك مسجَّل بالفعل وسيراجعه المالك ويؤكّده — لا حاجة لإعادة الضغط.',
      };
    }
    throw new AqarFlowError('payment_report_failed', 500, 'تعذّر تسجيل بلاغ الدفع');
  }
  const rec = inserted as Row;
  return {
    duplicate: false,
    payment_record_id: str(rec.id),
    aqar_owner_id: ownerId,
    amount: Number(rec.amount) || amount,
    currency: 'EGP',
    period: str(rec.period) || period,
    status: 'detected',
    tenant_name: str(tenant.full_name),
    apartment_number: str(apartment.apartment_number),
    phone_masked: maskPhone(tenant.phone),
    requires_owner_confirmation: true,
    reply_text: `تم تسجيل بلاغك بتحويل مبلغ ${Number(rec.amount) || amount} ج.م عن شقة ${str(apartment.apartment_number)}، وسيراجعه المالك ويؤكّده. شكرًا لك.`,
  };
}

// =============================================================================
// التحقق من رمز رابط الواتساب (البند 27 — مرآة verifyTenantCode)
// =============================================================================
// مرآة `verifyTenantCode` في `aqar-api/_shared/aqar-service.ts` — نفس
// القواعد حرفيًا، لا نسخة ثانية من المنطق. البروكسي لا ينادي aqar-api
// بـ HTTP (لا يملك مفتاحه) بل يستخدم مفتاح خدمة عقار المخزّن خادميًا
// (AQAR_URL + AQAR_SERVICE_ROLE_KEY) وينادي RPC عقار مباشرةً.
//
// الترتيب — كما في aqar-api تمامًا:
//   1. حلّ المستأجر بالرقم (رابط صريح → رقم كامل → آخر-8 وحيد؛
//      تصادم ⇒ AqarFlowError صريح 422، لا تخمين).
//   2. قراءة مسبقة لصف الرابط لتمييز أسباب `no_active_code` (منتهٍ /
//      مستنفَد المحاولات / لم يُطلَب) — انظر mapVerifyResult.
//   3. نداء `aqar.verify_whatsapp_link_code` (service_role فقط): هو
//      وحده من يقارن الهاش ويعدّ المحاولات ويضبط verified_at — لا
//      كتابة مباشرة على أعمدة التحقق هنا أبدًا.
//
// ما يخرج من هنا: `{verified, result, reason, attempts_left,
// tenant_id, tenant_name}` — بلا رمز ولا هاشه في أي رد. `verified=true`
// تشمل already_verified (موثَّق أصلًا).
//
// قيد سباق موثَّق (كما في aqar-api): القراءة المسبقة والـ RPC ليستا
// ذريتين — رمز ينتهي بينهما (نافذة ثوانٍ) قد يُصنَّف no_pending_code
// بدل expired. القبول أو الرفض نفسه صحيح دائمًا (الـ RPC يقفل الصف
// ويعيد الفحص)؛ التصنيف النصي فقط هو ما قد يختلف، وهو نص عرض لا قرار.
// =============================================================================

/**
 * حلّ مستأجر المالك برقم هاتفه — مرآة `getTenantByPhone` في aqar-api.
 *
 * الترتيب:
 *   1. الرابط الصريح (`tenant_whatsapp_links.phone_e164`) — مطابقة
 *      دقيقة بعد التطبيع. هذا هو الرقم الذي يراسل به المستأجر فعلًا.
 *   2. الرقم الكامل على `tenants.phone` — مطابقة دقيقة بعد التطبيع.
 *   3. مطابقة آخر 8 أرقام على `tenants.phone` — احتياط لمطابقة وحيدة
 *      فقط؛ وإن طابق آخر-8 أكثر من مستأجر فهو **تصادم**: لا يُختار
 *      أحد، ويُعاد خطأ 422 يطلب حسمًا بربط صريح. والرقم الكامل
 *      المطابق لأكثر من مستأجر تصادم مثله.
 *
 * تختلف عن `findTenantByPhone` (مسارا 25/26) بأنها تطبّق الطبقات
 * الثلاث كما في aqar-api، لا آخر-8 وحده — لأن رقمًا بلا رابط صريح
 * وبلا مطابقة كاملة لا يجوز أن يوثَّق على آخر-8 وحده.
 */
export async function resolveTenantByPhoneForVerify(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  phone: string,
): Promise<TenantRow> {
  const normalized = normalizePhone(phone);
  if (!normalized) {
    throw new AqarFlowError('invalid_phone', 400, 'رقم الهاتف مطلوب');
  }
  const [{ data: tenants, error }, { data: links, error: linksErr }] = await Promise.all([
    aqar.from('tenants').select('id, full_name, phone, apartment_id').eq('owner_id', ownerId),
    aqar.from('tenant_whatsapp_links').select('tenant_id, phone_e164').eq('owner_id', ownerId),
  ]);
  if (error) throw new AqarFlowError('tenant_lookup_failed', 500, 'تعذّر البحث عن المستأجر');
  if (linksErr) throw new AqarFlowError('tenant_lookup_failed', 500, 'تعذّر البحث عن المستأجر');

  const tenantRows = ((tenants ?? []) as TenantRow[]);
  const linkRows = ((links ?? []) as Array<{ tenant_id: string; phone_e164: string }>);

  // 1) الرابط الصريح — مطابقة دقيقة بعد التطبيع.
  const linkedRow = linkRows.find((l) => normalizePhone(l.phone_e164) === normalized);
  const linkedTenant = linkedRow ? tenantRows.find((t) => t.id === linkedRow.tenant_id) : undefined;
  if (linkedTenant) return linkedTenant;

  // 2) الرقم الكامل على حقل الهاتف العام — قبل أي احتياط بآخر-8.
  const fullMatches = tenantRows.filter((t) => normalizePhone(t.phone) === normalized);
  if (fullMatches.length > 1) {
    console.warn(
      `resolveTenantByPhoneForVerify: الرقم الكامل يطابق ${fullMatches.length} مستأجرين للمالك ${ownerId} — مبهم؛ يلزم ربط صريح`,
    );
    throw new AqarFlowError(
      'ambiguous_tenant',
      422,
      'الرقم يطابق أكثر من مستأجر — يلزم ربط صريح برقم الواتساب',
    );
  }
  if (fullMatches.length === 1) return fullMatches[0];

  // 3) آخر-8: احتياط لمطابقة وحيدة فقط، منخفضة الثقة — يُسجَّل كذلك.
  const suffix = normalized.slice(-8);
  const matches = tenantRows.filter((t) => normalizePhone(t.phone).slice(-8) === suffix);
  if (matches.length > 1) {
    console.warn(
      `resolveTenantByPhoneForVerify: تصادم آخر-8 أرقام للمالك ${ownerId} على الرقم ${normalized.slice(-4)} — ${matches.length} مستأجرين؛ يلزم ربط صريح`,
    );
    throw new AqarFlowError(
      'ambiguous_tenant',
      422,
      'الرقم يطابق أكثر من مستأجر — يلزم ربط صريح برقم الواتساب',
    );
  }
  if (matches[0]) {
    console.warn(
      `resolveTenantByPhoneForVerify: مطابقة آخر-8 منخفضة الثقة للمالك ${ownerId} على الرقم ${normalized.slice(-4)} — مستأجر ${matches[0].id}؛ يُفضَّل ربط صريح`,
    );
    return matches[0];
  }
  throw new AqarFlowError('tenant_not_found', 404, 'لا يوجد مستأجر بهذا الرقم');
}

export interface VerifyTenantCodeResult {
  verified: boolean;
  result: VerifyResultCode;
  reason: string;
  attempts_left: number | null;
  tenant_id: string;
  tenant_name: string;
}

export async function verifyTenantCodeForOwner(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  phone: string,
  code: string,
): Promise<VerifyTenantCodeResult> {
  await assertAqarAppAccess(aqar, ownerId);

  const tenant = await resolveTenantByPhoneForVerify(aqar, ownerId, phone);
  const tenantId = tenant.id;
  const tenantName = str(tenant.full_name);

  const { data: link, error: linkErr } = await aqar
    .from('tenant_whatsapp_links')
    .select('verification_code_hash, verification_code_expires_at, verification_attempts, verified_at')
    .eq('owner_id', ownerId)
    .eq('tenant_id', tenantId)
    .maybeSingle();
  if (linkErr) throw new AqarFlowError('link_lookup_failed', 500, 'تعذّرت قراءة رابط الواتساب');
  const linkRow = (link ?? null) as {
    verification_code_hash?: string | null;
    verification_code_expires_at?: string | null;
    verification_attempts?: number | null;
    verified_at?: string | null;
  } | null;

  const linkState = {
    hasCode: linkRow?.verification_code_hash != null,
    expiresAt: linkRow?.verification_code_expires_at ?? null,
    attempts: linkRow?.verification_attempts ?? 0,
  };

  if (linkRow?.verified_at) {
    return {
      verified: true,
      result: 'verified',
      reason: 'already_verified',
      attempts_left: null,
      tenant_id: tenantId,
      tenant_name: tenantName,
    };
  }
  if (!linkRow) {
    return {
      verified: false,
      result: 'no_pending_code',
      reason: 'no_link',
      attempts_left: null,
      tenant_id: tenantId,
      tenant_name: tenantName,
    };
  }

  // الاستخراج (أول 6 أرقام) خادميًا هنا — العقدة تمرّر النص الخام ولا
  // تستخرج شيئًا. نص بلا رمز لا ينادي RPC أصلًا — لا تُستهلك محاولة
  // على «أهلًا» أو صورة.
  const extracted = extractVerificationCode(code);
  if (!extracted) {
    return {
      verified: false,
      result: 'wrong_code',
      reason: 'no_code_in_reply',
      attempts_left: Math.max(0, MAX_VERIFICATION_ATTEMPTS - linkState.attempts),
      tenant_id: tenantId,
      tenant_name: tenantName,
    };
  }

  const { data, error } = await aqar.rpc('verify_whatsapp_link_code', {
    p_owner_id: ownerId,
    p_tenant_id: tenantId,
    p_code: extracted,
  });
  if (error) throw new AqarFlowError('verify_rpc_failed', 500, 'تعذّر التحقق من الرمز');
  const rpcRow = (Array.isArray(data) ? data[0] : data) as {
    verified?: boolean;
    reason?: string | null;
    attempts_left?: number | null;
  } | null;
  const mapped = mapVerifyResult(rpcRow, linkState);
  return {
    verified: mapped.verified,
    result: mapped.result,
    reason: mapped.reason,
    attempts_left: mapped.attemptsLeft,
    tenant_id: tenantId,
    tenant_name: tenantName,
  };
}

// =============================================================================
// توجيه ردود المستأجرين + الخدمة الذاتية (البند 1.1.1 — مرآة aqar-api)
// =============================================================================
// مرآة `getTenantByPhone` / `getRentStatus` في
// `aqar-api/_shared/aqar-service.ts` + قواعد `selfService.ts` في
// dispatch — نفس القواعد حرفيًا، لا نسخة ثانية من المنطق. البروكسي
// لا ينادي aqar-api بـ HTTP (لا يملك مفتاحه) بل يستخدم مفتاح خدمة
// عقار المخزّن خادميًا وينادي RPC عقار مباشرةً.
//
// حلّ الرقم ← مستأجر هنا «ناعم» عمدًا (يختلف عن `verify_code`):
// رقم غير مربوط أو مبهم لا يرمي خطأً — التوجيه يحفظ الرسالة بلا
// مستأجر (`tenant_id = null`، محادثة «غير معروف»)، والخدمة الذاتية
// ترد بـ `{intent: null, reply_text: null}` بلا رد (لا يُكشَف
// للمرسِل أن الرقم غير معروف).
// =============================================================================

/**
 * حلّ مستأجر المالك برقم هاتفه — بلا رمي: غير موجود أو مبهم ⇒ null.
 * الطبقات الثلاث كما في `resolveTenantByPhoneForVerify` (رابط صريح →
 * رقم كامل → آخر-8 وحيد)؛ التصادم يُسجَّل تحذيرًا ولا يُختار أحد.
 */
export async function resolveTenantByPhoneSoft(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  phone: string,
): Promise<TenantRow | null> {
  try {
    return await resolveTenantByPhoneForVerify(aqar, ownerId, phone);
  } catch (err) {
    if (err instanceof AqarFlowError && (err.code === 'tenant_not_found' || err.code === 'ambiguous_tenant')) {
      if (err.code === 'ambiguous_tenant') {
        console.warn(
          `resolveTenantByPhoneSoft: الرقم مبهم للمالك ${ownerId} — بلا مستأجر؛ يُحفَظ كغير معروف`,
        );
      }
      return null;
    }
    throw err;
  }
}

/**
 * حالة الإيجار الحالية لمستأجر — مرآة `getRentStatus` في aqar-api.
 * المستحق هو الإيجار الشهري كاملًا (القرار #7)؛ العمولة داخلية ولا
 * تصل للمستأجر أبدًا، فلا تُستخدم `collectedAmount` (إيجار × نسبة)
 * هنا. المدفوع = ما جُمع من الفترة الحالية بحالات confirmed/partial.
 */
export async function getSelfServiceRentStatus(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  tenantId: string,
): Promise<SelfServiceRentStatus> {
  await assertAqarAppAccess(aqar, ownerId);
  const tenant = await getTenantById(aqar, ownerId, tenantId);
  const apartment = await getApartment(aqar, ownerId, tenant.apartment_id);
  const due = Number(apartment.monthly_rent) || 0;
  const status = str(apartment.rent_status);
  const isPaid = status === 'paid';
  const period = currentPeriod();
  const { data: paidRows, error: paidErr } = await aqar
    .from('payment_records')
    .select('amount, status')
    .eq('owner_id', ownerId)
    .eq('apartment_id', apartment.id)
    .eq('period', period)
    .in('status', ['confirmed', 'partial']);
  if (paidErr) throw new AqarFlowError('rent_status_lookup_failed', 500, 'تعذّرت قراءة المدفوعات');
  const amountPaid = Math.round(
    (((paidRows as Array<{ amount: number | string }> | null) ?? [])
      .reduce((sum, r) => sum + (Number(r.amount) || 0), 0) * 100),
  ) / 100;
  const amountRemaining = Math.max(0, Math.round((due - amountPaid) * 100) / 100);
  return {
    tenant_name: str(tenant.full_name),
    apartment_number: str(apartment.apartment_number),
    monthly_rent: due,
    amount_paid: amountPaid,
    amount_remaining: isPaid ? 0 : amountRemaining,
    is_paid: isPaid,
    is_partially_paid: amountPaid > 0 && amountRemaining > 0,
    due_day: num(apartment.due_day) ?? 0,
    rent_status: status,
  };
}

export interface ForwardInboxMessageResult {
  forwarded: boolean;
  message_id: string;
}

/**
 * يدرج رسالة واردة في `aqar.tenant_messages` عبر RPC
 * `insert_tenant_message` (مفتاح الخدمة وحده يكتب). التكرار (إعادة
 * إرسال ميتا لنفس `wa_message_id`) يُكتشَف قبل الإدراج فيُعاد
 * المعرّف الموجود مع `forwarded: false` — لا صف ثانٍ أبدًا.
 */
export async function forwardInboxMessage(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  args: {
    tenantId: string | null;
    waMessageId: string;
    messageType: string;
    messageText: string | null;
    fromNumber: string;
    waTimestamp: string | null;
  },
): Promise<ForwardInboxMessageResult> {
  await assertAqarAppAccess(aqar, ownerId);
  const { data: existing, error: exErr } = await aqar
    .from('tenant_messages')
    .select('id')
    .eq('owner_id', ownerId)
    .eq('wa_message_id', args.waMessageId)
    .eq('direction', 'inbound')
    .maybeSingle();
  if (exErr) throw new AqarFlowError('inbox_duplicate_check_failed', 500, 'تعذّر فحص تكرار الرسالة');
  if (existing) {
    return { forwarded: false, message_id: str((existing as Row).id) };
  }
  const { data, error } = await aqar.rpc('insert_tenant_message', {
    p_owner_id: ownerId,
    p_tenant_id: args.tenantId,
    p_wa_message_id: args.waMessageId,
    p_direction: 'inbound',
    p_message_type: args.messageType,
    p_message_text: args.messageText,
    p_from_number: args.fromNumber,
    p_wa_timestamp: args.waTimestamp,
  });
  if (error) throw new AqarFlowError('inbox_forward_failed', 500, 'تعذّر توجيه الرسالة');
  const messageId = typeof data === 'string' ? data : str((data as Row | null)?.id);
  if (!messageId) throw new AqarFlowError('inbox_forward_failed', 500, 'تعذّر توجيه الرسالة');
  return { forwarded: true, message_id: messageId };
}

export interface SelfServiceResult {
  intent: SelfServiceIntent | null;
  reply_text: string | null;
  tenant_id: string | null;
  tenant_name: string | null;
}

/**
 * الخدمة الذاتية لمستأجر — مرآة `selfService.ts` في dispatch.
 * الترتيب: حلّ المستأجر (ناعم) → النيّة → حالة الإيجار → نص الرد.
 * مستأجر غير محلول أو نص بلا نيّة ⇒ `{intent: null, reply_text: null}`
 * بلا رد — لا يُكشَف للمرسِل أن الرقم غير معروف ولا تُبنى إجابة
 * من نص لا يحمل نيّة. قراءة فقط — بلا كتابة حالة.
 */
export async function selfServiceForOwner(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  phone: string,
  text: string,
): Promise<SelfServiceResult> {
  await assertAqarAppAccess(aqar, ownerId);
  const tenant = await resolveTenantByPhoneSoft(aqar, ownerId, phone);
  if (!tenant) {
    return { intent: null, reply_text: null, tenant_id: null, tenant_name: null };
  }
  const intent = detectSelfServiceIntent(text);
  if (!intent) {
    return { intent: null, reply_text: null, tenant_id: tenant.id, tenant_name: str(tenant.full_name) };
  }
  const status = await getSelfServiceRentStatus(aqar, ownerId, tenant.id);
  return {
    intent,
    reply_text: buildSelfServiceReply(intent, status),
    tenant_id: tenant.id,
    tenant_name: str(tenant.full_name),
  };
}
