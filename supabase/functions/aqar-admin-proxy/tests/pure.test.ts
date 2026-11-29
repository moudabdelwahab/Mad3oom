// tests/pure.test.ts — اختبارات الدوال الخالصة في _shared/pure.ts
// ------------------------------------------------------------
// بلا Deno ولا شبكة ولا supabase-js: `deno test` مباشرة.
// مرآة لنمط admin-api/tests/authz.test.ts في ريبو التطبيق.
// ============================================================
import { assertEquals, assertThrows } from 'jsr:@std/assert@1';
import {
  buildButtonPayload,
  failureRateStatus,
  mapProvisionReason,
  maskIdentifier,
  maskPhone,
  metaPaymentMethodFromBillingCheck,
  normalizeMetaPaymentMethod,
  resolveBillingMode,
  resolvePaymentUrlTemplate,
  safeRate,
  scrubErrorText,
  sendModeStatus,
  validateSettingsPatch,
  worstStatus,
} from '../_shared/pure.ts';

Deno.test('safeRate: المقام صفر ⇒ null لا 0%', () => {
  assertEquals(safeRate(0, 0), null);
  assertEquals(safeRate(5, 0), null);
  assertEquals(safeRate(1, 2), 50);
  assertEquals(safeRate(1, 3), 33.3);
});

Deno.test('failureRateStatus: لا محاولات ⇒ unknown', () => {
  assertEquals(failureRateStatus(0, 0, { degradedPercent: 10, downPercent: 50 }), 'unknown');
  assertEquals(failureRateStatus(1, 100, { degradedPercent: 10, downPercent: 50 }), 'operational');
  assertEquals(failureRateStatus(15, 100, { degradedPercent: 10, downPercent: 50 }), 'degraded');
  assertEquals(failureRateStatus(60, 100, { degradedPercent: 10, downPercent: 50 }), 'down');
});

Deno.test('worstStatus: أسوأ حالة تسود، وunknown وحده يبقى unknown', () => {
  assertEquals(worstStatus([]), 'unknown');
  assertEquals(worstStatus(['unknown', 'unknown']), 'unknown');
  assertEquals(worstStatus(['operational', 'unknown']), 'degraded');
  assertEquals(worstStatus(['operational', 'degraded']), 'degraded');
  assertEquals(worstStatus(['degraded', 'down']), 'down');
});

Deno.test('sendModeStatus: التعطيل قرار إداري ⇒ unknown لا down', () => {
  assertEquals(sendModeStatus('disabled'), 'unknown');
  assertEquals(sendModeStatus('mad3oom_live'), 'operational');
  assertEquals(sendModeStatus('mad3oom_sandbox'), 'operational');
  assertEquals(sendModeStatus('bogus'), 'unknown');
});

Deno.test('maskIdentifier: آخر 4 محارف فقط', () => {
  assertEquals(maskIdentifier('1238938925967944'), '********7944');
  assertEquals(maskIdentifier(''), '');
  assertEquals(maskIdentifier('123'), '***');
});

Deno.test('maskPhone: آخر 4 أرقام بصيغة العرض', () => {
  assertEquals(maskPhone('+201099839696'), '••••9696');
  assertEquals(maskPhone(''), '—');
  assertEquals(maskPhone('12'), '••••');
});

Deno.test('resolveBillingMode: الغياب ⇒ wallet', () => {
  assertEquals(resolveBillingMode('meta'), 'meta');
  assertEquals(resolveBillingMode(undefined), 'wallet');
  assertEquals(resolveBillingMode('bogus'), 'wallet');
});

Deno.test('normalizeMetaPaymentMethod: not_added القديمة ⇒ missing', () => {
  assertEquals(normalizeMetaPaymentMethod('not_added'), 'missing');
  assertEquals(normalizeMetaPaymentMethod('added'), 'added');
  assertEquals(normalizeMetaPaymentMethod('bogus'), 'unknown');
});

Deno.test('metaPaymentMethodFromBillingCheck: null ⇒ unknown', () => {
  assertEquals(metaPaymentMethodFromBillingCheck({ hasPaymentMethod: true }), 'added');
  assertEquals(metaPaymentMethodFromBillingCheck({ hasPaymentMethod: false }), 'missing');
  assertEquals(metaPaymentMethodFromBillingCheck({ hasPaymentMethod: null }), 'unknown');
  assertEquals(metaPaymentMethodFromBillingCheck(null), 'unknown');
});

Deno.test('mapProvisionReason: created ⇒ provisioned', () => {
  assertEquals(mapProvisionReason('created', true), 'provisioned');
  assertEquals(mapProvisionReason('already_active', false), 'already_active');
  assertEquals(mapProvisionReason('not_owned', false), 'not_owned');
  assertEquals(mapProvisionReason('bogus', false), 'error');
});

Deno.test('validateSettingsPatch: يقبل الصحيح ويرفض المخالف', () => {
  const channels = [{ phone_number_id: '111' }, { phone_number_id: '222' }];
  assertEquals(
    validateSettingsPatch({
      send_mode: 'mad3oom_live',
      enabled: true,
      selected_phone_number_id: '111',
      collection_phone: '+201001234567',
      default_recipient: 'x',
    }, channels).ok,
    true,
  );
  assertEquals(
    validateSettingsPatch({ send_mode: 'bogus' }, channels).ok,
    false,
  );
  assertEquals(
    validateSettingsPatch({ selected_phone_number_id: '999' }, channels).ok,
    false,
  );
  assertEquals(
    validateSettingsPatch({ selected_phone_number_id: '' }, channels).ok,
    true,
  );
  assertEquals(
    validateSettingsPatch({ collection_phone: 'abc' }, channels).ok,
    false,
  );
  assertEquals(
    validateSettingsPatch({ default_recipient: 'x'.repeat(201) }, channels).ok,
    false,
  );
});

Deno.test('resolvePaymentUrlTemplate: يحلّ العناصر ويُبقي المجهول', () => {
  assertEquals(
    resolvePaymentUrlTemplate('https://pay.example.com/p/{payment_id}?t={tenant_id}', {
      payment_id: 'p-1',
      tenant_id: 't-2',
    }),
    'https://pay.example.com/p/p-1?t=t-2',
  );
  assertEquals(
    resolvePaymentUrlTemplate('https://x/{unknown}', { payment_id: 'p-1' }),
    'https://x/{unknown}',
  );
});

Deno.test('scrubErrorText: يقصّ ويستّر تسلسلات الأرقام الطويلة', () => {
  assertEquals(scrubErrorText(''), '');
  assertEquals(scrubErrorText('send_mode = disabled'), 'send_mode = disabled');
  assertEquals(scrubErrorText('bad recipient 201099839696 here'), 'bad recipient ••••9696 here');
  assertEquals(scrubErrorText('short 12345 here'), 'short 12345 here');
  assertEquals(scrubErrorText('x'.repeat(250), 200), `${'x'.repeat(200)}…`);
  assertEquals(scrubErrorText('x'.repeat(200), 200), 'x'.repeat(200));
});

Deno.test('buildButtonPayload: اتفاقية KIND:<ref>', () => {
  assertEquals(buildButtonPayload('PAY_CONFIRM', 'abc-123'), 'PAY_CONFIRM:abc-123');
  assertThrows(() => buildButtonPayload('pay', 'x'));
  assertThrows(() => buildButtonPayload('PAY_CONFIRM', 'a:b'));
});
