/**
 * core/identity.ts
 * ---------------------------------------------------------------------
 * هوية الطرف الآخر في المحادثة — منطق خالص بلا Deno وبلا شبكة، فيُختبر
 * بـ Node مباشرة (راجع tests/identity.test.ts).
 *
 * الخلفية:
 *
 *   أطلقت ميتا **BSUID** (Business-Scoped User ID). العميل الذي فعّل
 *   username تُخفي ميتا رقمه، فيصل الويبهوك **بلا `from` وبلا `wa_id`**
 *   ويحمل بدلهما `messages[].from_user_id` و`contacts[].user_id` بصيغة
 *   `EG.1255031003415600`.
 *
 *   الكود القديم كان يقرأ `msg.from` وحده ⇒ `from_number = null` ⇒ يسقط
 *   مفتاح المحادثة إلى `to_number` (وهو phone_number_id) ⇒ الرد يُرسَل إلى
 *   معرّف الرقم نفسه ⇒ خطأ ميتا 131026 Message undeliverable.
 *
 * قاعدتان تحكمان كل ما في هذا الملف:
 *
 *   1. **الرقم يظل الأساس.** وجود `from`/`wa_id` يعني السلوك القديم حرفياً،
 *      فلا يتغيّر شيء لأي عميل حالي.
 *   2. **الـ BSUID ليس رقم هاتف أبداً.** لا يُكتب في `from_number`، ولا
 *      يمرّ على أي تطبيع أرقام (`replace(/\D/g,'')` كان سيحوّل
 *      `EG.1255031003415600` إلى `1255031003415600` — رقم وهمي).
 */

/**
 * صيغة BSUID: رمز دولة من حرفين، نقطة، ثم معرّف أبجدي رقمي.
 * أمثلة: EG.1255031003415600 · US.13491208655302741918 · BR.1A2B3C4D5E6F
 *
 * الأرقام (بـ + أو بدونها) لا تطابق هذا النمط إطلاقاً، فلا لبس بين النوعين.
 */
const BSUID_PATTERN = /^[A-Za-z]{2}\.[A-Za-z0-9]+$/;

export function isBsuid(value: unknown): boolean {
  return typeof value === 'string' && BSUID_PATTERN.test(value.trim());
}

/** هوية الطرف الآخر: رقم، أو BSUID، أو كلاهما. */
export interface ContactIdentity {
  /** رقم الهاتف كما أرسلته ميتا، أو null إن أخفته. */
  phone: string | null;
  /** الـ BSUID، أو null إن لم ترسله ميتا. */
  bsuid: string | null;
}

/** هوية فارغة — لا رقم ولا BSUID (رسالة غير صالحة للرد). */
export const EMPTY_IDENTITY: ContactIdentity = { phone: null, bsuid: null };

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * يقرأ هوية المُرسِل من رسالة واردة.
 *
 * الترتيب مقصود: `from` أولاً دائماً حتى لا يتغيّر سلوك أي عميل حالي.
 * الـ BSUID يُقرأ في كل الأحوال (ميتا ترسله حتى مع وجود الرقم) ويُخزَّن
 * كهوية إضافية، لكنه لا يزيح الرقم من موضعه.
 *
 * `contacts` هو `value.contacts` من الويبهوك: حين تُخفي ميتا الرقم يأتي
 * الـ BSUID هناك في `user_id` كما يأتي في `from_user_id` على الرسالة.
 */
export function extractInboundIdentity(msg: any, contacts?: any[]): ContactIdentity {
  const phone = cleanString(msg?.from) ?? cleanString(msg?.wa_id);

  let bsuid = cleanString(msg?.from_user_id);
  if (!bsuid && Array.isArray(contacts)) {
    for (const contact of contacts) {
      const candidate = cleanString(contact?.user_id);
      if (candidate) { bsuid = candidate; break; }
    }
  }

  return {
    phone,
    // قيمة لا تطابق صيغة BSUID تُرفض بدل أن تُخزَّن كهوية زائفة.
    bsuid: bsuid && isBsuid(bsuid) ? bsuid : null,
  };
}

/**
 * يقرأ هوية المستقبِل من صدى التعايش (`message_echoes`).
 *
 * على الصدى يكون `from` هو رقم الأعمال نفسه، والعميل في `to` — وقد يصل
 * الـ BSUID بدلاً منه في `to_user_id` تماماً كما في المسار الوارد.
 */
export function extractEchoIdentity(msg: any): ContactIdentity {
  const phone = cleanString(msg?.to) ?? cleanString(msg?.recipient_id);
  const bsuid = cleanString(msg?.to_user_id) ?? cleanString(msg?.recipient_user_id);

  return {
    phone: phone && !isBsuid(phone) ? phone : null,
    // ميتا قد تضع BSUID في `to`/`recipient_id` نفسه بعد التحوّل الكامل،
    // فيُقبل من هناك أيضاً بدل أن يُعامَل كرقم.
    bsuid: isBsuid(bsuid) ? bsuid : (isBsuid(phone) ? phone : null),
  };
}

/**
 * مفتاح المحادثة: قيمة واحدة تُجمَّع عليها الرسائل ويُشتقّ منها المستقبِل.
 *
 * الرقم أولاً حتى تبقى محادثات العملاء الحاليين على مفاتيحها ولا تنقسم.
 * وإن لم يوجد رقم فالـ BSUID **كما هو** — لا تطبيع ولا تجريد رموز.
 */
export function conversationKey(identity: ContactIdentity): string | null {
  return identity.phone ?? identity.bsuid ?? null;
}

/** الحقل الذي ترسله ميتا للمستقبِل: `to` للرقم، `recipient` للـ BSUID. */
export interface RecipientField {
  to?: string;
  recipient?: string;
}

/**
 * يبني حقل المستقبِل لنداء `POST /{phone-number-id}/messages`.
 *
 * ميتا تقبل `to` (رقم) أو `recipient` (BSUID)، وأحدهما مطلوب على الأقل،
 * و`to` هو الأسبق حين يُرسَل الاثنان. نرسل واحداً فقط ليكون المقصود
 * صريحاً بلا اعتماد على أسبقية ضمنية.
 *
 * القيمة الفارغة تُعيد null: النداء لا يُطلق أصلاً بدل أن يُرسَل بمستقبِل
 * ناقص فتختار ميتا شيئاً غير مقصود — وهذا بالضبط ما أنتج 131026.
 */
export function buildRecipient(value: string | null | undefined): RecipientField | null {
  const clean = cleanString(value);
  if (!clean) return null;
  return isBsuid(clean) ? { recipient: clean } : { to: clean };
}
