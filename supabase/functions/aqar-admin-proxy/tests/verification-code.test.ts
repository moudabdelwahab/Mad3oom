// tests/verification-code.test.ts — اختبارات منطق رمز الواتساب الخالص
// ------------------------------------------------------------
// بلا Deno ولا شبكة ولا supabase-js: `deno test` مباشرة.
// مرآة لقواعد aqar-api/_shared/verificationCode.ts — تُختبر القواعد
// المنسوخة حرفيًا هنا، لا عبر المستودعات.
// ============================================================
import { assertEquals } from 'jsr:@std/assert@1';
import {
  buildVerifyReplyText,
  extractVerificationCode,
  isSixDigitCode,
  mapVerifyResult,
  type VerifyLinkState,
} from '../_shared/verification-code.ts';

const NO_CODE: VerifyLinkState = { hasCode: false, expiresAt: null, attempts: 0 };
const ACTIVE: VerifyLinkState = {
  hasCode: true,
  expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  attempts: 1,
};
const EXPIRED: VerifyLinkState = {
  hasCode: true,
  expiresAt: new Date(Date.now() - 60 * 1000).toISOString(),
  attempts: 1,
};
const EXHAUSTED: VerifyLinkState = {
  hasCode: false,
  expiresAt: null,
  attempts: 5,
};

Deno.test('extractVerificationCode: رمز وحده', () => {
  assertEquals(extractVerificationCode('123456'), '123456');
});

Deno.test('extractVerificationCode: رمز داخل نص', () => {
  assertEquals(extractVerificationCode('الرمز 123456 شكرًا'), '123456');
});

Deno.test('extractVerificationCode: تتابع 7+ أرقام لا يُقطَّع', () => {
  assertEquals(extractVerificationCode('1234567'), null);
  assertEquals(extractVerificationCode('رقمي 01001234567'), null);
});

Deno.test('extractVerificationCode: نص بلا رمز ⇒ null', () => {
  assertEquals(extractVerificationCode('أهلًا'), null);
  assertEquals(extractVerificationCode(''), null);
  assertEquals(extractVerificationCode(null), null);
});

Deno.test('isSixDigitCode: 6 أرقام بالضبط فقط', () => {
  assertEquals(isSixDigitCode('123456'), true);
  assertEquals(isSixDigitCode('12345'), false);
  assertEquals(isSixDigitCode('1234567'), false);
  assertEquals(isSixDigitCode('12345a'), false);
});

Deno.test('mapVerifyResult: code ⇒ verified', () => {
  assertEquals(
    mapVerifyResult({ verified: true, reason: 'code', attempts_left: null }, ACTIVE),
    { verified: true, result: 'verified', reason: 'code', attemptsLeft: null },
  );
});

Deno.test('mapVerifyResult: already_verified ⇒ verified', () => {
  assertEquals(
    mapVerifyResult({ verified: true, reason: 'already_verified', attempts_left: null }, ACTIVE),
    { verified: true, result: 'verified', reason: 'already_verified', attemptsLeft: null },
  );
});

Deno.test('mapVerifyResult: wrong_code مع attempts_left من RPC', () => {
  assertEquals(
    mapVerifyResult({ verified: false, reason: 'wrong_code', attempts_left: 3 }, ACTIVE),
    { verified: false, result: 'wrong_code', reason: 'wrong_code', attemptsLeft: 3 },
  );
});

Deno.test('mapVerifyResult: wrong_code بلا attempts_left ⇒ احتياط من حالة الصف', () => {
  assertEquals(
    mapVerifyResult({ verified: false, reason: 'wrong_code', attempts_left: null }, ACTIVE),
    { verified: false, result: 'wrong_code', reason: 'wrong_code', attemptsLeft: 3 },
  );
});

Deno.test('mapVerifyResult: too_many_attempts من RPC ⇒ قفل', () => {
  assertEquals(
    mapVerifyResult({ verified: false, reason: 'too_many_attempts', attempts_left: 0 }, ACTIVE),
    { verified: false, result: 'too_many_attempts', reason: 'too_many_attempts', attemptsLeft: 0 },
  );
});

Deno.test('mapVerifyResult: no_active_code مع 5 محاولات ⇒ too_many_attempts', () => {
  assertEquals(
    mapVerifyResult({ verified: false, reason: 'no_active_code', attempts_left: null }, EXHAUSTED),
    { verified: false, result: 'too_many_attempts', reason: 'too_many_attempts', attemptsLeft: 0 },
  );
});

Deno.test('mapVerifyResult: no_active_code مع انتهاء ماضٍ ⇒ expired', () => {
  assertEquals(
    mapVerifyResult({ verified: false, reason: 'no_active_code', attempts_left: null }, EXPIRED),
    { verified: false, result: 'expired', reason: 'expired', attemptsLeft: null },
  );
});

Deno.test('mapVerifyResult: no_active_code بلا رمز ⇒ no_pending_code', () => {
  assertEquals(
    mapVerifyResult({ verified: false, reason: 'no_active_code', attempts_left: null }, NO_CODE),
    { verified: false, result: 'no_pending_code', reason: 'no_active_code', attemptsLeft: null },
  );
});

Deno.test('mapVerifyResult: no_link / RPC بلا سبب ⇒ no_pending_code', () => {
  assertEquals(
    mapVerifyResult({ verified: false, reason: 'no_link', attempts_left: null }, NO_CODE),
    { verified: false, result: 'no_pending_code', reason: 'no_link', attemptsLeft: null },
  );
  assertEquals(
    mapVerifyResult(null, NO_CODE),
    { verified: false, result: 'no_pending_code', reason: 'no_link', attemptsLeft: null },
  );
});

Deno.test('buildVerifyReplyText: نصوص §3 حرفيًا', () => {
  assertEquals(
    buildVerifyReplyText('verified', null),
    'تم توثيق رقم واتسابك بنجاح ✅ — ستصلك تذكيرات الإيجار على هذا الرقم.',
  );
  assertEquals(
    buildVerifyReplyText('wrong_code', 3),
    'الرمز غير صحيح. تبقّى لك 3 محاولات.',
  );
  assertEquals(
    buildVerifyReplyText('wrong_code', null),
    'الرمز غير صحيح، حاول مجددًا.',
  );
  assertEquals(
    buildVerifyReplyText('expired', null),
    'انتهت صلاحية الرمز (15 دقيقة). اطلب رمزًا جديدًا من مالك العقار.',
  );
  assertEquals(
    buildVerifyReplyText('too_many_attempts', 0),
    'تجاوزت عدد المحاولات المسموح. اطلب رمزًا جديدًا من مالك العقار.',
  );
});

Deno.test('buildVerifyReplyText: no_pending_code ⇒ لا رد تحقق', () => {
  assertEquals(buildVerifyReplyText('no_pending_code', null), null);
});
