// tests/inbox.test.ts — اختبارات تحويل رسالة واتساب واردة — خالصة
// ------------------------------------------------------------
// النوع يُطابَق على قائمة CHECK أو `unknown`؛ النص يُحوَّل حسب النوع؛
// الوقت epoch (ثوانٍ/ملّي) أو ISO ⇒ ISO، وغير الصالح ⇒ null.
// ============================================================
import { assertEquals } from 'jsr:@std/assert@1';
import {
  convertInboxMessageText,
  normalizeInboxMessageType,
  parseWaTimestamp,
} from '../_shared/inbox.ts';

Deno.test('normalizeInboxMessageType: الأنواع المسموحة تمرّ كما هي', () => {
  for (const t of ['text', 'interactive', 'button', 'image', 'audio', 'video', 'document', 'sticker', 'location', 'reaction']) {
    assertEquals(normalizeInboxMessageType(t), t);
  }
});

Deno.test('normalizeInboxMessageType: غير معروف أو غائب ⇒ unknown', () => {
  assertEquals(normalizeInboxMessageType('contacts'), 'unknown');
  assertEquals(normalizeInboxMessageType('order'), 'unknown');
  assertEquals(normalizeInboxMessageType(''), 'unknown');
  assertEquals(normalizeInboxMessageType(null), 'unknown');
  assertEquals(normalizeInboxMessageType(undefined), 'unknown');
  assertEquals(normalizeInboxMessageType(' TEXT '), 'text');
});

Deno.test('convertInboxMessageText: نص وزر يمرّان كما هما', () => {
  assertEquals(convertInboxMessageText('text', 'السلام عليكم'), 'السلام عليكم');
  assertEquals(convertInboxMessageText('interactive', 'تأكيد الدفع'), 'تأكيد الدفع');
  assertEquals(convertInboxMessageText('button', 'نعم'), 'نعم');
  assertEquals(convertInboxMessageText('text', '   '), null);
  assertEquals(convertInboxMessageText('text', null), null);
});

Deno.test('convertInboxMessageText: ميديا بلا كابشن ⇒ عنصر نائب', () => {
  assertEquals(convertInboxMessageText('image', ''), '[image]');
  assertEquals(convertInboxMessageText('audio', null), '[audio]');
  assertEquals(convertInboxMessageText('video', ''), '[video]');
  assertEquals(convertInboxMessageText('document', ''), '[document]');
  assertEquals(convertInboxMessageText('sticker', ''), '[sticker]');
  assertEquals(convertInboxMessageText('image', 'إيصال التحويل'), 'إيصال التحويل');
});

Deno.test('convertInboxMessageText: موقع وتفاعل وغير معروف', () => {
  assertEquals(convertInboxMessageText('location', ''), '[location]');
  assertEquals(convertInboxMessageText('reaction', '❤️'), '❤️');
  assertEquals(convertInboxMessageText('reaction', ''), '[reaction]');
  assertEquals(convertInboxMessageText('unknown', 'نص'), null);
});

Deno.test('parseWaTimestamp: ثوانٍ وملّي ثوانٍ وISO', () => {
  assertEquals(parseWaTimestamp(1764637200), '2025-12-02T01:00:00.000Z');
  assertEquals(parseWaTimestamp(1764637200000), '2025-12-02T01:00:00.000Z');
  assertEquals(parseWaTimestamp('1764637200'), '2025-12-02T01:00:00.000Z');
  assertEquals(parseWaTimestamp('2025-12-02T01:00:00.000Z'), '2025-12-02T01:00:00.000Z');
});

Deno.test('parseWaTimestamp: غير صالح ⇒ null', () => {
  assertEquals(parseWaTimestamp(null), null);
  assertEquals(parseWaTimestamp(''), null);
  assertEquals(parseWaTimestamp('ليس وقتًا'), null);
  assertEquals(parseWaTimestamp(42), null);
  assertEquals(parseWaTimestamp(NaN), null);
});
