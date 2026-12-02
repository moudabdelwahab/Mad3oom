// =============================================================================
// self-service.ts — الخدمة الذاتية للمستأجر عبر واتساب: الرصيد / موعد الدفع
// (البند 1.1.1 — المرحلة 1)، خالصة
// =============================================================================
// مرآة حرفية للمرجع التنفيذي في ريبو التطبيق
// (`supabase/functions/whatsapp-dispatch/_shared/selfService.ts`):
// نفس القواعد والنصوص حرفيًا، لا نسخة ثانية من المنطق. أي تغيير هنا
// يجب أن يطابق المرجع واختباراته (`tests/self-service.test.ts` هنا،
// و`self-service.test.ts` في dispatch) أو يُحدَّث معًا.
//
// أين يعمل هذا؟ ليس في whatsapp-dispatch: الرد الآلي على رسالة واردة
// يمرّ بمحرك الـ flow في مدعوم (`trigger.whatsapp_message_received`)،
// والعقدة هناك تنادي فعل بروكسي `self_service` في `aqar-admin-proxy`
// (هذا المستودع)، ومرآة `_shared/aqar-flow.ts` (`selfServiceForOwner`)
// تستدعي هاتين الدالتين بعد حلّ المستأجر وقراءة حالة الإيجار. الرد
// نفسه يُرسَل بعقدة `action.send_whatsapp` في الـ flow (تفصح نافذة
// 24 ساعة وتسقط على قالب بديل خارجها — الفحص في `wf-executor`، لا هنا).
//
// ما لا يفعله الرد أبدًا:
//   • لا يذكر العمولة إطلاقًا — داخلية بين المؤجر والمالك (القرار #7).
//   • لا يؤكد دفعًا — بلاغ الدفع مسار منفصل (`payment_report`) بحالة
//     `detected`، ولا تأكيد تلقائي أبدًا.
//   • لا يكشف حالة داخلية لرقم غير معروف: مستأجر غير محلول ⇒ لا رد.
// =============================================================================

/** نيّة الخدمة الذاتية في رسالة المستأجر. */
export type SelfServiceIntent = 'balance' | 'due_date' | 'rent_status';

/**
 * توحيد النص العربي للمطابقة: تشكيل يُحذف، وأشكال الألف والهاء/التاء
 * المربوطة والألف المقصورة تُدمَج — فيطابق «الرصيد» و«رصيدي» و«الرصيد؟»
 * و«كم المتبقي عليا؟» بالنمط نفسه.
 */
export function normalizeArabicText(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

const BALANCE_PATTERNS = [
  /رصيد/,
  /متبق/,
  /باقي/,
  /مستحق/,
  /كم علي/,
  /اللي علي/,
  /المبلغ المطلوب/,
  /عليا كام/,
  /علي كام/,
  /حسابي/,
  /الايجار كام/,
];

const DUE_DATE_PATTERNS = [
  /موعد الدفع/,
  /ميعاد الدفع/,
  /موعد الاستحقاق/,
  /ميعاد الاستحقاق/,
  /تاريخ الاستحقاق/,
  /يوم الاستحقاق/,
  /امتي (الدفع|ادفع|الاستحقاق)/,
  /متي (الدفع|ادفع|الاستحقاق)/,
  /الدفع امتي/,
  /ادفع امتي/,
];

const RENT_STATUS_PATTERNS = [
  /حاله الايجار/,
  /حاله الشقه/,
  /مسدد/,
  /مدفوع/,
  /اتدفع/,
  /سددت/,
  /دفعت الايجار/,
  /الايجار اتدفع/,
];

/** تتابع 6 أرقام = رمز تحقق محتمل — ليس خدمة ذاتية أبدًا. */
const SIX_DIGITS = /\d{6}/;

/**
 * يحدّد نيّة الخدمة الذاتية في نص رسالة واردة، أو null.
 *
 * الترتيب مقصود: رسالة تحوي 6 أرقام متتالية تُستبعَد أولًا (مسار التحقق
 * بالرمز)، ثم `PAY_CONFIRM:` (مسار بلاغ الدفع)، ثم تُفحَص النيّات.
 * رسالة تسأل عن الرصيد والموعد معًا تُصنَّف `balance` — وردّ الرصيد
 * يذكر يوم الاستحقاق أصلًا، فيجيب عن السؤالين.
 */
export function detectSelfServiceIntent(text: string | null | undefined): SelfServiceIntent | null {
  const raw = String(text ?? '');
  if (!raw.trim()) return null;
  if (SIX_DIGITS.test(raw)) return null;
  if (raw.trim().toUpperCase().startsWith('PAY_CONFIRM:')) return null;

  const normalized = normalizeArabicText(raw);
  if (BALANCE_PATTERNS.some(p => p.test(normalized))) return 'balance';
  if (DUE_DATE_PATTERNS.some(p => p.test(normalized))) return 'due_date';
  if (RENT_STATUS_PATTERNS.some(p => p.test(normalized))) return 'rent_status';
  return null;
}

/**
 * مدخلات بناء الرد — الحقول نفسها التي يعيدها `getRentStatus` في
 * `aqar-api/_shared/aqar-service.ts` (بلا عمولة: لا تصل للمستأجر أبدًا).
 */
export interface SelfServiceRentStatus {
  tenant_name: string;
  apartment_number: string;
  monthly_rent: number;
  amount_paid: number;
  amount_remaining: number;
  is_paid: boolean;
  is_partially_paid: boolean;
  due_day: number;
  rent_status: string;
}

/** تنسيق مبلغ بالجنيه بلا كسور زائدة (5000 لا 5000.00). */
function formatEgp(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/**
 * يبني نص الرد الآلي بالعربية من النيّة وحالة الإيجار.
 * كل الردود تذكر يوم الاستحقاق؛ وردّ الرصيد وحده يفصّل المدفوع والمتبقّي.
 */
export function buildSelfServiceReply(
  intent: SelfServiceIntent,
  status: SelfServiceRentStatus,
): string {
  const name = status.tenant_name;
  const apt = status.apartment_number;
  const rent = formatEgp(status.monthly_rent);
  const dueDay = status.due_day;

  if (status.is_paid) {
    if (intent === 'due_date') {
      return `أهلًا ${name}، إيجار شقة ${apt} مسدَّد بالكامل لهذا الشهر ✅ — وموعد الاستحقاق القادم يوم ${dueDay} من الشهر القادم.`;
    }
    return `أهلًا ${name}، إيجار شقة ${apt} مسدَّد بالكامل لهذا الشهر ✅ — شكرًا لالتزامك.`;
  }

  const remaining = formatEgp(status.amount_remaining);
  const overdue = status.rent_status === 'overdue' ? 'متأخر' : 'مستحق';

  if (intent === 'balance') {
    if (status.is_partially_paid) {
      const paid = formatEgp(status.amount_paid);
      return `أهلًا ${name}، إيجار شقة ${apt} بمبلغ ${rent} ج.م — دُفع منه ${paid} ج.م وتبقّى ${remaining} ج.م، ويوم الاستحقاق ${dueDay} من كل شهر.`;
    }
    return `أهلًا ${name}، إيجار شقة ${apt} بمبلغ ${rent} ج.م ${overdue}، ويوم الاستحقاق ${dueDay} من كل شهر.`;
  }

  if (intent === 'due_date') {
    return `أهلًا ${name}، موعد استحقاق إيجار شقة ${apt} يوم ${dueDay} من كل شهر — والمتبقّي عليك ${remaining} ج.م.`;
  }

  // rent_status
  if (status.is_partially_paid) {
    const paid = formatEgp(status.amount_paid);
    return `أهلًا ${name}، إيجار شقة ${apt} بمبلغ ${rent} ج.م — دُفع منه ${paid} ج.م وتبقّى ${remaining} ج.م (${overdue})، ويوم الاستحقاق ${dueDay} من كل شهر.`;
  }
  return `أهلًا ${name}، إيجار شقة ${apt} بمبلغ ${rent} ج.م ${overdue}، ويوم الاستحقاق ${dueDay} من كل شهر.`;
}
