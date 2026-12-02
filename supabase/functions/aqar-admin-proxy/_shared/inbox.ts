// =============================================================================
// inbox.ts — تحويل رسالة واتساب واردة إلى صف `aqar.tenant_messages` (خالص)
// =============================================================================
// يُستخدم في فعل بروكسي `inbox_forward`: العقدة في الـ flow تمرّر نوع
// الرسالة ونصها ووقتها خامًا من `{{message.*}}`، والتحويل هنا لا في
// العقدة — فالعقدة تمرّر، والبروكسي يطابق ويحوّل ويدرج.
//
// القواعد (مواصفة الـ flow §2.2 + قيد CHECK في هجرة 20261202000000):
//   • النوع يُطابَق على قائمة الأنواع المسموحة أو `unknown`.
//   • النص: `text` ← نصها؛ `interactive`/`button` ← العنوان كما مرّرته
//     العقدة؛ ميديا ← الكابشن أو `[image]` / `[audio]` / `[video]` /
//     `[document]` / `[sticker]` عند غيابه؛ `location` ← `[location]`؛
//     `reaction` ← نصها أو `[reaction]`؛ غيرها ← null.
//   • الوقت: epoch ميتا (ثوانٍ أو ملّي ثوانٍ) أو ISO — يُحوَّل إلى
//     ISO؛ غير صالح ⇒ null (العمود يقبل NULL).
//
// بلا نص رسالة كامل ولا رقم كامل يخرج من هنا — التحويل على النوع
// والنص والوقت فقط.
// =============================================================================

/** أنواع الرسائل المسموحة في قيد CHECK لجدول `aqar.tenant_messages`. */
export const INBOX_MESSAGE_TYPES = [
  'text',
  'interactive',
  'button',
  'image',
  'audio',
  'video',
  'document',
  'sticker',
  'location',
  'reaction',
  'unknown',
] as const;

export type InboxMessageType = (typeof INBOX_MESSAGE_TYPES)[number];

/**
 * يطابق نوع رسالة ميتا الخام على قائمة الأنواع المسموحة؛ أي نوع آخر
 * (أو غائب) ⇒ `unknown` — لا يُخترَع نوع ولا يُسقَط الصف.
 */
export function normalizeInboxMessageType(type: unknown): InboxMessageType {
  const t = typeof type === 'string' ? type.trim().toLowerCase() : '';
  if ((INBOX_MESSAGE_TYPES as readonly string[]).includes(t)) return t as InboxMessageType;
  return 'unknown';
}

const MEDIA_PLACEHOLDERS: Record<string, string> = {
  image: '[image]',
  audio: '[audio]',
  video: '[video]',
  document: '[document]',
  sticker: '[sticker]',
};

/**
 * يحوّل نص الرسالة حسب نوعها إلى ما يُعرض في المحادثة.
 * `text` هو `{{message.text}}` الخام من العقدة: نص الرسالة، أو عنوان
 * الزر/القائمة، أو كابشن الميديا — حسب النوع.
 */
export function convertInboxMessageText(type: InboxMessageType, text: unknown): string | null {
  const raw = typeof text === 'string' ? text.trim() : '';
  switch (type) {
    case 'text':
    case 'interactive':
    case 'button':
      return raw || null;
    case 'image':
    case 'audio':
    case 'video':
    case 'document':
    case 'sticker':
      return raw || MEDIA_PLACEHOLDERS[type];
    case 'location':
      return '[location]';
    case 'reaction':
      return raw || '[reaction]';
    case 'unknown':
    default:
      return null;
  }
}

/**
 * يحوّل وقت ميتا إلى ISO (timestamptz). يقبل epoch بالثواني (10 أرقام)
 * أو بالملّي ثوانٍ (13 رقمًا) أو سلسلة ISO؛ غير ذلك ⇒ null.
 */
export function parseWaTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : NaN;
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) return parseWaTimestamp(Number(trimmed));
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}
