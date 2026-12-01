// tests/pure.test.ts — اختبارات الدوال الخالصة في _shared/pure.ts
// ------------------------------------------------------------
// بلا Deno ولا شبكة ولا supabase-js: `deno test` مباشرة.
// مرآة لنمط admin-api/tests/authz.test.ts في ريبو التطبيق.
// ============================================================
import { assertEquals, assertThrows } from 'jsr:@std/assert@1';
import {
  aggregateAging,
  agingBucket,
  buildButtonPayload,
  buildRentSummary,
  buildTemplateComponents,
  cairoMonthStartIso,
  cairoToday,
  commissionAmount,
  currentMonthCairo,
  daysPastDueDay,
  digitsOnly,
  dispatchHealthStatus,
  failureRateStatus,
  isOverdue,
  isReceiptExtension,
  isReceiptMime,
  isReceiptPathFor,
  isWindowOpen,
  mapProvisionReason,
  maskIdentifier,
  maskPhone,
  maskRecipientFromPayload,
  metaPaymentMethodFromBillingCheck,
  normalizeEgyptPhone,
  normalizeMetaPaymentMethod,
  normalizePhone,
  parseCollectionRate,
  parseButtonPayload,
  parseMonth,
  parseOutboxStatusFilter,
  parsePageParams,
  parsePaymentStatusFilter,
  parsePeriod,
  periodWindowStart,
  phonesMatchLast8,
  receiptDisplayName,
  receiptExtension,
  resolveBillingMode,
  resolvePaymentUrlTemplate,
  resolveTemplateText,
  safeRate,
  scrubErrorText,
  sendModeStatus,
  splitReceiptPath,
  validateSettingsPatch,
  validateTemplateButtons,
  worstStatus,
  buildAudienceRow,
  buildPushEventRows,
  isPushEvent,
  isUuid,
  mergeAudienceIds,
  parseTimeOfDay,
  templateSnippet,
  validateAutomationSettingsPatch,
  validateCustomPush,
  validatePushPreference,
  CUSTOM_PUSH_BODY_MAX,
  CUSTOM_PUSH_TITLE_MAX,
  DIGEST_SCHEDULE,
  DIGEST_TIMEZONE,
  PUSH_EVENTS,
  PUSH_EVENT_LABELS_AR,
  FREE_TIER_LIMIT,
  RECEIPT_BUCKET,
  RECEIPT_KIND,
  RECEIPT_MAX_BYTES,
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

Deno.test('dispatchHealthStatus: خريطة صادقة — أخضر فقط عند مرسل بلا فشل', () => {
  const base = {
    readFailed: false,
    failed30d: 0,
    hasLastError: false,
    stuckOver24h: false,
    sent30d: 0,
  };
  // تعذّر قراءة ⇒ unknown مهما كانت البقية
  assertEquals(dispatchHealthStatus({ ...base, readFailed: true, sent30d: 5 }), 'unknown');
  // فشل أو خطأ أو عالق > 24 ساعة ⇒ down
  assertEquals(dispatchHealthStatus({ ...base, failed30d: 1 }), 'down');
  assertEquals(dispatchHealthStatus({ ...base, hasLastError: true }), 'down');
  assertEquals(dispatchHealthStatus({ ...base, stuckOver24h: true }), 'down');
  // مرسل في 30 يومًا بلا فشل ⇒ operational
  assertEquals(dispatchHealthStatus({ ...base, sent30d: 4 }), 'operational');
  // 0 مرسل بلا فشل ولا عالق ⇒ degraded («انتباه» لا «معطّل»)
  assertEquals(dispatchHealthStatus(base), 'degraded');
  // مرسل مع فشل ⇒ down لا operational
  assertEquals(dispatchHealthStatus({ ...base, sent30d: 4, failed30d: 2 }), 'down');
});

Deno.test('cairoToday: تقويم القاهرة لا UTC', () => {
  // 29 نوفمبر 2026 23:30 بتوقيت القاهرة = 21:30 UTC — UTC ما زال 29،
  // والقاهرة أيضاً 29؛ والفارق يظهر بعد منتصف ليل القاهرة:
  // 30 نوفمبر 00:30 القاهرة = 29 نوفمبر 22:30 UTC.
  const afterMidnightCairo = new Date(Date.UTC(2026, 10, 29, 22, 30, 0));
  assertEquals(cairoToday(afterMidnightCairo).toISOString().slice(0, 10), '2026-11-30');
  const midday = new Date(Date.UTC(2026, 10, 29, 10, 0, 0));
  assertEquals(cairoToday(midday).toISOString().slice(0, 10), '2026-11-29');
});

// ─── أفعال v2 ────────────────────────────────────────────────────────────

Deno.test('parsePeriod: الغائب ⇒ 30d، والمخالف ⇒ null (و12m/all صالحتان — البند 1)', () => {
  assertEquals(parsePeriod(undefined), '30d');
  assertEquals(parsePeriod('7d'), '7d');
  assertEquals(parsePeriod('90d'), '90d');
  assertEquals(parsePeriod('12m'), '12m');
  assertEquals(parsePeriod('all'), 'all');
  assertEquals(parsePeriod('bogus'), null);
});

Deno.test('periodWindowStart: 12m ⇒ 365 يومًا، وall ⇒ null (بلا نافذة)', () => {
  const now = Date.UTC(2026, 10, 29, 12, 0, 0);
  assertEquals(periodWindowStart('7d', now), '2026-11-22T12:00:00.000Z');
  assertEquals(periodWindowStart('30d', now), '2026-10-30T12:00:00.000Z');
  assertEquals(periodWindowStart('12m', now), '2025-11-29T12:00:00.000Z');
  assertEquals(periodWindowStart('all', now), null);
});

Deno.test('parsePageParams: حدود الترقيم', () => {
  assertEquals(parsePageParams({}), { page: 1, per_page: 20 });
  assertEquals(parsePageParams({ page: 3, per_page: 5 }), { page: 3, per_page: 5 });
  assertEquals(parsePageParams({ page: -2, per_page: 500 }), { page: 1, per_page: 100 });
  assertEquals(parsePageParams({ page: 'x', per_page: 0 }), { page: 1, per_page: 20 });
});

Deno.test('parseMonth و currentMonthCairo', () => {
  assertEquals(parseMonth('2026-11'), '2026-11');
  assertEquals(parseMonth('2026-13'), null);
  assertEquals(parseMonth('2026-1'), null);
  assertEquals(parseMonth(202611), null);
  assertEquals(currentMonthCairo(new Date(Date.UTC(2026, 10, 29, 10, 0, 0))), '2026-11');
});

Deno.test('isOverdue: يوم الاستحقاق مضى في الشهر الحالي', () => {
  const today = new Date(Date.UTC(2026, 10, 29)); // 29 نوفمبر
  assertEquals(isOverdue(1, today), true);
  assertEquals(isOverdue(30, today), false);
  assertEquals(isOverdue(29, today), false); // اليوم نفسه ليس متأخرًا
  assertEquals(isOverdue('bogus', today), false);
  assertEquals(isOverdue(0, today), false);
});

Deno.test('normalizeEgyptPhone: محلي ودولي إلى E.164', () => {
  assertEquals(normalizeEgyptPhone('+201099839696'), '+201099839696');
  assertEquals(normalizeEgyptPhone('01099839696'), '+201099839696');
  assertEquals(normalizeEgyptPhone('1099839696'), '+201099839696');
  assertEquals(normalizeEgyptPhone('201099839696'), '+201099839696');
  assertEquals(normalizeEgyptPhone('00201099839696'), '+201099839696');
  assertEquals(normalizeEgyptPhone('abc'), null);
  assertEquals(normalizeEgyptPhone(''), null);
  assertEquals(normalizeEgyptPhone('123'), null);
});

Deno.test('parseOutboxStatusFilter: pending اسم مستعار لـ queued+processing', () => {
  assertEquals(parseOutboxStatusFilter(undefined), { ok: true, statuses: null });
  assertEquals(parseOutboxStatusFilter('pending'), { ok: true, statuses: ['queued', 'processing'] });
  assertEquals(parseOutboxStatusFilter('sent'), { ok: true, statuses: ['sent'] });
  assertEquals(parseOutboxStatusFilter('bogus'), { ok: false, statuses: null });
});

Deno.test('parsePaymentStatusFilter: partial مرفوض حيًا', () => {
  assertEquals(parsePaymentStatusFilter(undefined), { ok: true, status: null });
  assertEquals(parsePaymentStatusFilter('confirmed'), { ok: true, status: 'confirmed' });
  assertEquals(parsePaymentStatusFilter('partial'), { ok: false, status: null });
});

Deno.test('maskRecipientFromPayload: المستلم المقنَّع وحده من الحمولة', () => {
  assertEquals(maskRecipientFromPayload({ tenant_phone: '+201099839696' }), '••••9696');
  assertEquals(maskRecipientFromPayload({ recipient: '+201221234567', national_id: '12345678901234' }), '••••4567');
  assertEquals(maskRecipientFromPayload({}), null);
  assertEquals(maskRecipientFromPayload(null), null);
  assertEquals(maskRecipientFromPayload({ event: 'rent_due_today' }), null);
});

Deno.test('buildTemplateComponents: الغائب يُسقَط، وبلا قيم ⇒ []', () => {
  assertEquals(
    buildTemplateComponents(['tenant_name', 'collection_phone'], {
      tenant_name: 'أحمد',
      collection_phone: '+201001234567',
    }),
    [{
      type: 'body',
      parameters: [
        { type: 'text', text: 'أحمد' },
        { type: 'text', text: '+201001234567' },
      ],
    }],
  );
  assertEquals(
    buildTemplateComponents(['tenant_name', 'collection_phone'], { tenant_name: 'أحمد' }),
    [{ type: 'body', parameters: [{ type: 'text', text: 'أحمد' }] }],
  );
  assertEquals(buildTemplateComponents(['tenant_name'], {}), []);
});

Deno.test('resolveTemplateText: الغائب يُترك ويُسجَّل', () => {
  const r = resolveTemplateText('مرحباً {{tenant_name}} — إيجار {{rent_amount}}', {
    tenant_name: 'أحمد',
  });
  assertEquals(r.text, 'مرحباً أحمد — إيجار {{rent_amount}}');
  assertEquals(r.resolved, ['tenant_name']);
  assertEquals(r.unresolved, ['rent_amount']);
  assertEquals(resolveTemplateText('لا متغيرات', {}).text, 'لا متغيرات');
});

Deno.test('digitsOnly: يجرّد كل ما ليس رقمًا', () => {
  assertEquals(digitsOnly('+20 10 998-39696'), '201099839696');
  assertEquals(digitsOnly('01009983969'), '01009983969');
  assertEquals(digitsOnly(null), '');
  assertEquals(digitsOnly(''), '');
});

Deno.test('isWindowOpen: أقل من 24 ساعة مفتوحة، 24 فأكثر مغلقة', () => {
  const now = new Date('2026-11-29T12:00:00.000Z');
  assertEquals(isWindowOpen('2026-11-29T11:00:00.000Z', now), true);
  assertEquals(isWindowOpen('2026-11-28T12:00:01.000Z', now), true);
  assertEquals(isWindowOpen('2026-11-28T12:00:00.000Z', now), false);
  assertEquals(isWindowOpen('2026-11-28T11:00:00.000Z', now), false);
  assertEquals(isWindowOpen(null, now), false);
  assertEquals(isWindowOpen('not-a-date', now), false);
  assertEquals(isWindowOpen('', now), false);
});

Deno.test('cairoMonthStartIso: أول الشهر 00:00 بتوقيت القاهرة (شتاءً EET وصيفًا EEST)', () => {
  // نوفمبر — توقيت شتوي UTC+2
  assertEquals(
    cairoMonthStartIso(new Date('2026-11-29T12:00:00.000Z')),
    '2026-10-31T22:00:00.000Z',
  );
  // يوليو — توقيت صيفي UTC+3
  assertEquals(
    cairoMonthStartIso(new Date('2026-07-15T12:00:00.000Z')),
    '2026-06-30T21:00:00.000Z',
  );
  // أول الشهر نفسه ⇒ نفس البداية
  assertEquals(
    cairoMonthStartIso(new Date('2026-11-01T00:30:00.000Z')),
    '2026-10-31T22:00:00.000Z',
  );
});

Deno.test('FREE_TIER_LIMIT: حد الشريحة المجانية 1000', () => {
  assertEquals(FREE_TIER_LIMIT, 1000);
});

Deno.test('receiptExtension: امتداد صغير أو null', () => {
  assertEquals(receiptExtension('receipt.jpg'), 'jpg');
  assertEquals(receiptExtension('Eid.PDF'), 'pdf');
  assertEquals(receiptExtension('a.b.png'), 'png');
  assertEquals(receiptExtension('noext'), null);
  assertEquals(receiptExtension('.jpg'), null);
  assertEquals(receiptExtension('a.'), null);
  assertEquals(receiptExtension(''), null);
  assertEquals(receiptExtension(null), null);
  assertEquals(receiptExtension('archive.tar.gz'), 'gz');
});

Deno.test('isReceiptExtension / isReceiptMime: المسموح فقط', () => {
  for (const f of ['a.jpg', 'a.jpeg', 'a.png', 'a.webp', 'a.heic', 'a.pdf']) assertEquals(isReceiptExtension(f), true);
  assertEquals(isReceiptExtension('photo.HEIC'), true);
  for (const f of ['a.exe', 'a.zip', 'a', '']) assertEquals(isReceiptExtension(f), false);
  for (const m of ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf', 'IMAGE/PNG', 'IMAGE/HEIC']) assertEquals(isReceiptMime(m), true);
  for (const m of ['image/gif', 'text/plain', '']) assertEquals(isReceiptMime(m), false);
});

Deno.test('splitReceiptPath: تجزئة سليمة ورفض المشوَّه', () => {
  assertEquals(splitReceiptPath('o/payment/p/f.jpg'), { dir: 'o/payment/p', fileName: 'f.jpg' });
  assertEquals(splitReceiptPath('/o/payment/p/f.jpg'), null);
  assertEquals(splitReceiptPath('o/payment/p/'), null);
  assertEquals(splitReceiptPath('f.jpg'), null);
  assertEquals(splitReceiptPath(''), null);
  assertEquals(splitReceiptPath(null), null);
});

Deno.test('isReceiptPathFor: البادئة الصحيحة فقط، بلا تجوال', () => {
  const owner = '11111111-1111-1111-1111-111111111111';
  const pay = '22222222-2222-2222-2222-222222222222';
  const ok = `${owner}/payment/${pay}/550e8400-e29b-41d4-a716-446655440000-receipt.jpg`;
  assertEquals(isReceiptPathFor(ok, owner, pay), true);
  assertEquals(isReceiptPathFor(`${owner}/payment/${pay}/`, owner, pay), false);
  assertEquals(isReceiptPathFor(`00000000-0000-0000-0000-000000000000/payment/${pay}/x.jpg`, owner, pay), false);
  assertEquals(isReceiptPathFor(`${owner}/payment/33333333-3333-3333-3333-333333333333/x.jpg`, owner, pay), false);
  assertEquals(isReceiptPathFor(`${owner}/tenant/${pay}/x.jpg`, owner, pay), false);
  assertEquals(isReceiptPathFor(`${owner}/payment/${pay}/../x.jpg`, owner, pay), false);
  assertEquals(isReceiptPathFor(`${owner}\\payment\\${pay}\\x.jpg`, owner, pay), false);
  assertEquals(isReceiptPathFor(ok, '', pay), false);
});

Deno.test('receiptDisplayName: يحذف بادئة uuid- ويبقي الاسم', () => {
  const owner = '11111111-1111-1111-1111-111111111111';
  const pay = '22222222-2222-2222-2222-222222222222';
  assertEquals(
    receiptDisplayName(`${owner}/payment/${pay}/550e8400-e29b-41d4-a716-446655440000-receipt.jpg`),
    'receipt.jpg',
  );
  assertEquals(receiptDisplayName(`${owner}/payment/${pay}/plain.jpg`), 'plain.jpg');
  assertEquals(receiptDisplayName('no-slash'), null);
});

Deno.test('ثوابت الإيصالات: الباكت والنوع والحد', () => {
  assertEquals(RECEIPT_BUCKET, 'aqar-attachments');
  assertEquals(RECEIPT_KIND, 'receipt');
  assertEquals(RECEIPT_MAX_BYTES, 10 * 1024 * 1024);
});

// ─── تقادم المستحق (aging — البند 5، الجولة 2) ────────────────────────

Deno.test('daysPastDueDay: أيام منذ أحدث يوم استحقاق (هذا الشهر أو الماضي)', () => {
  const today = new Date(Date.UTC(2026, 10, 29)); // 29 نوفمبر
  assertEquals(daysPastDueDay(1, today), 28);
  assertEquals(daysPastDueDay(29, today), 0); // يوم الاستحقاق نفسه ليس متأخرًا
  assertEquals(daysPastDueDay(30, today), 30); // الأحدث 30 أكتوبر
  assertEquals(daysPastDueDay(15, today), 14); // الأحدث 15 نوفمبر (مضى هذا الشهر)
  assertEquals(daysPastDueDay(31, today), 29); // الأحدث 31 أكتوبر (30 نوفمبر لم يمضِ)
  assertEquals(daysPastDueDay('bogus', today), null);
  assertEquals(daysPastDueDay(0, today), null);
  assertEquals(daysPastDueDay(32, today), null);
  // أكثر من 30 يومًا من أحدث يوم استحقاق مستحيلة رياضيًا مع يوم شهري
  // (الحد 30 — انظر تعليق daysPastDueDay)؛ حزمة over_30 تُختبَر عبر
  // agingBucket مباشرةً أدناه لا عبر التاريخ.
  assertEquals(daysPastDueDay(1, new Date(Date.UTC(2026, 10, 5))), 4); // الأحدث 1 نوفمبر
  assertEquals(daysPastDueDay(15, new Date(Date.UTC(2026, 10, 5))), 21); // الأحدث 15 أكتوبر
  assertEquals(daysPastDueDay('bogus', today), null);
  assertEquals(daysPastDueDay(0, today), null);
  assertEquals(daysPastDueDay(32, today), null);
  // تثبيت 31 على أيام فبراير (2026 ليست كبيسة — 28 يومًا)
  assertEquals(daysPastDueDay(31, new Date(Date.UTC(2026, 1, 28))), 0);
  assertEquals(daysPastDueDay(31, new Date(Date.UTC(2026, 2, 5))), 5);
  // عبور السنة: 5 يناير 2027 ويوم 20 ⇒ الأحدث 20 ديسمبر 2026
  assertEquals(daysPastDueDay(20, new Date(Date.UTC(2027, 0, 5))), 16);
});

Deno.test('agingBucket: حدود الحزم 1–7 / 8–30 / أكثر من 30', () => {
  assertEquals(agingBucket(0), null);
  assertEquals(agingBucket(-3), null);
  assertEquals(agingBucket(1), '1_7');
  assertEquals(agingBucket(7), '1_7');
  assertEquals(agingBucket(8), '8_30');
  assertEquals(agingBucket(30), '8_30');
  assertEquals(agingBucket(31), 'over_30');
  assertEquals(agingBucket(90), 'over_30');
});

Deno.test('aggregateAging: يجمّع العدد والمبلغ لكل حزمة ويستبعد المدفوعة وغير المتأخرة', () => {
  const today = new Date(Date.UTC(2026, 10, 5)); // 5 نوفمبر
  const result = aggregateAging([
    { due_day: 1, monthly_rent: 7000, rent_status: 'unpaid' }, // 4 أيام ⇒ 1_7
    { due_day: 25, monthly_rent: 3000, rent_status: 'due' }, // 11 يومًا ⇒ 8_30
    { due_day: 3, monthly_rent: 5000, rent_status: 'unpaid' }, // يومان ⇒ 1_7
    { due_day: 1, monthly_rent: 4000, rent_status: 'paid' }, // مستبعدة — مدفوعة
    { due_day: 5, monthly_rent: 9000, rent_status: 'unpaid' }, // 0 أيام — مستبعدة
    { due_day: 'x', monthly_rent: 1000, rent_status: 'unpaid' }, // بلا يوم صالح — مستبعدة
    { due_day: 10, monthly_rent: null, rent_status: 'unpaid' }, // 26 يومًا ⇒ 8_30 بمبلغ 0
  ], today);
  assertEquals(result.buckets, {
    '1_7': { count: 2, amount_due: 12000 },
    '8_30': { count: 2, amount_due: 3000 },
    // over_30 صفر هنا بالضرورة: المسافة من أحدث يوم استحقاق شهري لا
    // تتجاوز 30 يومًا (انظر تعليق daysPastDueDay) — الحزمة موجودة في
    // العقد لمرساة «متأخر منذ» مستقبلية.
    'over_30': { count: 0, amount_due: 0 },
  });
  assertEquals(result.total_overdue, 4);
  assertEquals(result.total_amount_due, 15000);
  assertEquals(aggregateAging([], today), {
    buckets: {
      '1_7': { count: 0, amount_due: 0 },
      '8_30': { count: 0, amount_due: 0 },
      'over_30': { count: 0, amount_due: 0 },
    },
    total_overdue: 0,
    total_amount_due: 0,
  });
});

// ─── عمولة التحصيل لكل شقة (البند 7(ج)، الجولة 2) ─────────────────────

Deno.test('parseCollectionRate: 0–100 رقمًا أو نصًا، وتقريب لمنزلتين', () => {
  assertEquals(parseCollectionRate(10), { ok: true, rate: 10 });
  assertEquals(parseCollectionRate(0), { ok: true, rate: 0 });
  assertEquals(parseCollectionRate(100), { ok: true, rate: 100 });
  assertEquals(parseCollectionRate('10'), { ok: true, rate: 10 });
  assertEquals(parseCollectionRate(' 12.5 '), { ok: true, rate: 12.5 });
  assertEquals(parseCollectionRate(10.555), { ok: true, rate: 10.56 });
  assertEquals(parseCollectionRate(-1).ok, false);
  assertEquals(parseCollectionRate(100.01).ok, false);
  assertEquals(parseCollectionRate('x').ok, false);
  assertEquals(parseCollectionRate('').ok, false);
  assertEquals(parseCollectionRate(null).ok, false);
  assertEquals(parseCollectionRate(undefined).ok, false);
  assertEquals(parseCollectionRate(NaN).ok, false);
});

Deno.test('commissionAmount: إيجار × نسبة ÷ 100 — 2000 × 10% = 200', () => {
  assertEquals(commissionAmount(2000, 10), 200);
  assertEquals(commissionAmount(5000, 12.5), 625);
  assertEquals(commissionAmount(3333, 10), 333.3);
  assertEquals(commissionAmount(null, 10), null);
  assertEquals(commissionAmount(2000, null), null);
  assertEquals(commissionAmount('2000', 10), null);
});


Deno.test('parseButtonPayload: عكس buildButtonPayload', () => {
  assertEquals(parseButtonPayload('PAY_CONFIRM:abc-123'), { kind: 'PAY_CONFIRM', ref: 'abc-123' });
  assertThrows(() => parseButtonPayload('PAY_CONFIRM'));
  assertThrows(() => parseButtonPayload('PAY_CONFIRM:'));
  assertThrows(() => parseButtonPayload(':abc'));
  assertThrows(() => parseButtonPayload('pay:x'));
  assertThrows(() => parseButtonPayload('PAY_CONFIRM:a:b'));
});

Deno.test('normalizePhone + phonesMatchLast8: صيغ مختلفة لنفس الرقم', () => {
  assertEquals(normalizePhone('+201099839696'), '201099839696');
  assertEquals(normalizePhone('01099839696'), '201099839696');
  assertEquals(normalizePhone('00201099839696'), '201099839696');
  assertEquals(normalizePhone(''), '');
  assertEquals(phonesMatchLast8('01099839696', '+201099839696'), true);
  assertEquals(phonesMatchLast8('01099839696', '01111111111'), false);
  assertEquals(phonesMatchLast8('1234567', '1234567'), false);
});

Deno.test('buildRentSummary: نفس صياغة aqar-api', () => {
  assertEquals(
    buildRentSummary({ apartmentNumber: '12', amountDue: 5000, dueDay: 1, rentStatus: 'paid' }),
    'إيجار شقة 12 مسدَّد بالكامل. شكرًا لالتزامك.',
  );
  assertEquals(
    buildRentSummary({ apartmentNumber: '12', amountDue: 5000, dueDay: 1, rentStatus: 'pending' }),
    'إيجار شقة 12 بمبلغ 5000 ج.م مستحق، ويوم الاستحقاق 1 من كل شهر.',
  );
  assertEquals(
    buildRentSummary({ apartmentNumber: '12', amountDue: 4500, dueDay: 5, rentStatus: 'overdue' }),
    'إيجار شقة 12 بمبلغ 4500 ج.م متأخر، ويوم الاستحقاق 5 من كل شهر.',
  );
});

Deno.test('validateTemplateButtons: يقبل الصحيح ويرفض المخالف', () => {
  assertEquals(validateTemplateButtons(undefined).ok, true);
  assertEquals(validateTemplateButtons([]).ok, true);
  assertEquals(
    validateTemplateButtons([
      { type: 'quick_reply', text: 'تم التحويل', payload: 'PAY_CONFIRM:00000000-0000-0000-0000-000000000000' },
      { type: 'url', text: 'ادفع الآن', url: 'https://pay.example.com/p/{{payment_id}}' },
    ], ['payment_id']).ok,
    true,
  );
  assertEquals(
    validateTemplateButtons([
      { type: 'quick_reply', text: 'a' },
      { type: 'quick_reply', text: 'b' },
      { type: 'quick_reply', text: 'c' },
      { type: 'quick_reply', text: 'd' },
    ]).ok,
    false,
  );
  assertEquals(
    validateTemplateButtons([{ type: 'quick_reply', text: 'نص أطول من عشرين حرفًا بكثير جدًا', payload: 'X' }]).ok,
    false,
  );
  assertEquals(
    validateTemplateButtons([{ type: 'quick_reply', text: 'تم', payload: '' }]).ok,
    false,
  );
  assertEquals(
    validateTemplateButtons([{ type: 'url', text: 'ادفع', url: 'http://x.example.com/' }]).ok,
    false,
  );
  assertEquals(
    validateTemplateButtons(
      [{ type: 'url', text: 'ادفع', url: 'https://pay.example.com/{{payment_url}}' }],
      ['payment_url'],
    ).ok,
    false,
  );
  assertEquals(
    validateTemplateButtons(
      [{ type: 'url', text: 'ادفع', url: 'https://pay.example.com/{{unknown_var}}' }],
      ['payment_id'],
    ).ok,
    false,
  );
  assertEquals(validateTemplateButtons('not-an-array').ok, false);
  assertEquals(validateTemplateButtons([{ type: 'call', text: 'اتصل' }]).ok, false);
});

// ─── لوحة تحكم إشعارات الدفع (push-control — 2026-12-01) ────────────────

Deno.test('PUSH_EVENTS: 13 حدثًا من قيد CHECK الحيّ — ومنه morning_digest وtest_push وcustom_push آخرًا', () => {
  assertEquals(PUSH_EVENTS.length, 13);
  assertEquals(isPushEvent('morning_digest'), true);
  assertEquals(isPushEvent('test_push'), true);
  assertEquals(isPushEvent('payment_detected'), true);
  assertEquals(isPushEvent('custom_push'), true);
  assertEquals(isPushEvent('rent_due_today'), true);
  assertEquals(isPushEvent(''), false);
  assertEquals(isPushEvent(null), false);
  assertEquals(PUSH_EVENTS[PUSH_EVENTS.length - 1], 'custom_push');
  assertEquals(PUSH_EVENT_LABELS_AR['custom_push'], 'إشعار مخصص');
  for (const e of PUSH_EVENTS) {
    assertEquals(typeof PUSH_EVENT_LABELS_AR[e], 'string');
  }
  assertEquals(DIGEST_SCHEDULE, '0 7 * * *');
  assertEquals(DIGEST_TIMEZONE, 'UTC');
  assertEquals(CUSTOM_PUSH_TITLE_MAX, 80);
  assertEquals(CUSTOM_PUSH_BODY_MAX, 400);
});

Deno.test('custom_push: الحدث الـ13 في اللوحة — آخر الترتيب، تسميته «إشعار مخصص»، ويُقبل في set_push_preference', () => {
  assertEquals(PUSH_EVENTS.length, 13);
  assertEquals(PUSH_EVENTS[PUSH_EVENTS.length - 1], 'custom_push');
  assertEquals(PUSH_EVENT_LABELS_AR['custom_push'], 'إشعار مخصص');
  assertEquals(isPushEvent('custom_push'), true);
  assertEquals(validatePushPreference({ event: 'custom_push', enabled: true }).ok, true);
  assertEquals(validatePushPreference({ event: 'custom_push', enabled: false }).ok, true);
  const rows = buildPushEventRows([], {});
  const custom = rows.find((r) => r.event === 'custom_push')!;
  assertEquals(custom.label_ar, 'إشعار مخصص');
  assertEquals(custom.enabled, true);
  assertEquals(custom.last_sent_at, null);
  assertEquals(custom.last_status, null);
});

Deno.test('validateCustomPush: يقصّ الفراغات، ويقبل الحدود 80/400 حرفًا، ويرفض الفارغ والطويل ومالكًا غير UUID', () => {
  const ok = validateCustomPush({ owner_id: null, title: '  تنبيه  ', body: ' نص ' });
  assertEquals(ok.ok, true);
  if (ok.ok) {
    assertEquals(ok.title, 'تنبيه');
    assertEquals(ok.body, 'نص');
    assertEquals(ok.owner_id, null);
  }
  const all = validateCustomPush({ title: 't', body: 'b' });
  assertEquals(all.ok, true);
  if (all.ok) assertEquals(all.owner_id, null);
  const one = validateCustomPush({
    owner_id: '577a8785-3eed-48b4-b996-c6fa43736293',
    title: 't',
    body: 'b',
  });
  assertEquals(one.ok, true);
  if (one.ok) assertEquals(one.owner_id, '577a8785-3eed-48b4-b996-c6fa43736293');
  assertEquals(validateCustomPush({ title: 'x'.repeat(80), body: 'y'.repeat(400) }).ok, true);
  assertEquals(validateCustomPush({ title: 'x'.repeat(81), body: 'b' }).ok, false);
  assertEquals(validateCustomPush({ title: 't', body: 'y'.repeat(401) }).ok, false);
  assertEquals(validateCustomPush({ title: '   ', body: 'b' }).ok, false);
  assertEquals(validateCustomPush({ title: 't', body: '' }).ok, false);
  assertEquals(validateCustomPush({ title: 't', body: 'b', owner_id: 'not-a-uuid' }).ok, false);
  assertEquals(validateCustomPush(null).ok, false);
});

Deno.test('validatePushPreference: يقبل حدثًا معروفًا ومنطقيًا — ومنه custom_push — ويرفض غير المنطقي والمجهول', () => {
  assertEquals(validatePushPreference({ event: 'rent_due_today', enabled: false }), {
    ok: true,
    event: 'rent_due_today',
    enabled: false,
  });
  assertEquals(validatePushPreference({ event: 'morning_digest', enabled: true }).ok, true);
  assertEquals(validatePushPreference({ event: 'custom_push', enabled: true }), {
    ok: true,
    event: 'custom_push',
    enabled: true,
  });
  assertEquals(validatePushPreference({ event: 'custom_push', enabled: false }).ok, true);
  assertEquals(validatePushPreference({ event: 'no_such_event', enabled: true }).ok, false);
  assertEquals(validatePushPreference({ event: 'rent_due_today', enabled: 'false' }).ok, false);
  assertEquals(validatePushPreference({ event: 'rent_due_today' }).ok, false);
  assertEquals(validatePushPreference(null).ok, false);
});

Deno.test('parseTimeOfDay: HH:MM وHH:MM:SS إلى HH:MM:SS، ويرفض 24:00 و8:00 وثواني 60', () => {
  assertEquals(parseTimeOfDay('08:00'), '08:00:00');
  assertEquals(parseTimeOfDay('09:30:15'), '09:30:15');
  assertEquals(parseTimeOfDay('23:59'), '23:59:00');
  assertEquals(parseTimeOfDay('24:00'), null);
  assertEquals(parseTimeOfDay('8:00'), null);
  assertEquals(parseTimeOfDay('08:60'), null);
  assertEquals(parseTimeOfDay('08:00:60'), null);
  assertEquals(parseTimeOfDay(''), null);
  assertEquals(parseTimeOfDay(null), null);
});

Deno.test('validateAutomationSettingsPatch: زوج ساعات الهدوء معًا أو معًا null، والسقف 0–1000، والتطبيع HH:MM:SS', () => {
  const ok = validateAutomationSettingsPatch(
    { quiet_hours_start: '22:00', quiet_hours_end: '07:00', monthly_reminder_cap: 5, reminder_time: '08:00' },
    {},
  );
  assertEquals(ok.ok, true);
  if (ok.ok) {
    assertEquals(ok.values.quiet_hours_start, '22:00:00');
    assertEquals(ok.values.quiet_hours_end, '07:00:00');
    assertEquals(ok.values.monthly_reminder_cap, 5);
    assertEquals(ok.values.reminder_time, '08:00:00');
  }
  // بداية وحدها فوق صفّ بلا نهاية ⇒ مرفوض (قيد الزوج في قاعدة البيانات).
  assertEquals(
    validateAutomationSettingsPatch({ quiet_hours_start: '22:00' }, { quiet_hours_end: null }).ok,
    false,
  );
  // بداية وحدها فوق صفّ له نهاية ⇒ مقبول (المدموج زوج كامل).
  assertEquals(
    validateAutomationSettingsPatch({ quiet_hours_start: '23:00' }, { quiet_hours_end: '07:00:00' }).ok,
    true,
  );
  // مسح الزوج معًا (null/null) مقبول.
  const cleared = validateAutomationSettingsPatch(
    { quiet_hours_start: null, quiet_hours_end: null },
    { quiet_hours_start: '22:00:00', quiet_hours_end: '07:00:00' },
  );
  assertEquals(cleared.ok, true);
  if (cleared.ok) {
    assertEquals(cleared.values.quiet_hours_start, null);
    assertEquals(cleared.values.quiet_hours_end, null);
  }
  assertEquals(validateAutomationSettingsPatch({ monthly_reminder_cap: 0 }, {}).ok, true);
  assertEquals(validateAutomationSettingsPatch({ monthly_reminder_cap: 1000 }, {}).ok, true);
  assertEquals(validateAutomationSettingsPatch({ monthly_reminder_cap: 1001 }, {}).ok, false);
  assertEquals(validateAutomationSettingsPatch({ monthly_reminder_cap: -1 }, {}).ok, false);
  assertEquals(validateAutomationSettingsPatch({ monthly_reminder_cap: 1.5 }, {}).ok, false);
  assertEquals(validateAutomationSettingsPatch({ monthly_reminder_cap: '5' }, {}).ok, false);
  assertEquals(validateAutomationSettingsPatch({ reminder_time: '25:00' }, {}).ok, false);
  assertEquals(validateAutomationSettingsPatch({ reminder_time: '09:30:00' }, {}).ok, true);
  assertEquals(validateAutomationSettingsPatch(null, {}).ok, false);
});

Deno.test('templateSnippet: يطوي الفراغات ويقصّ عند 80 حرفًا مع …، والفارغ ⇒ —', () => {
  assertEquals(templateSnippet('نص قصير'), 'نص قصير');
  assertEquals(templateSnippet(''), '—');
  assertEquals(templateSnippet(null), '—');
  assertEquals(templateSnippet('  نص   بفراغات  '), 'نص بفراغات');
  const long = 'x'.repeat(100);
  const snipped = templateSnippet(long);
  assertEquals(snipped.length, 81);
  assertEquals(snipped.endsWith('…'), true);
  assertEquals(templateSnippet('x'.repeat(80)).endsWith('…'), false);
});

Deno.test('buildPushEventRows: بلا تفضيل ⇒ الكل مفعَّل، والتفضيل false يوقف حدثه، وآخر إرسال يُطابَق بالحدث', () => {
  const rows = buildPushEventRows(
    [{ event: 'rent_due_today', enabled: false }],
    {
      rent_due_today: { last_sent_at: '2026-12-01T07:00:00Z', last_status: 'sent' },
      morning_digest: { last_sent_at: '2026-12-01T07:00:00Z', last_status: 'sent' },
    },
  );
  assertEquals(rows.length, 13);
  assertEquals(rows[0].event, 'payment_detected');
  assertEquals(rows[0].channel, 'push');
  assertEquals(rows[0].enabled, true);
  assertEquals(rows[0].last_sent_at, null);
  assertEquals(rows[rows.length - 1].event, 'custom_push');
  assertEquals(rows[rows.length - 1].label_ar, 'إشعار مخصص');
  assertEquals(rows[rows.length - 1].enabled, true);
  assertEquals(rows[rows.length - 1].last_sent_at, null);
  assertEquals(rows[rows.length - 1].last_status, null);
  const due = rows.find((r) => r.event === 'rent_due_today')!;
  assertEquals(due.enabled, false);
  assertEquals(due.last_sent_at, '2026-12-01T07:00:00Z');
  assertEquals(due.last_status, 'sent');
  assertEquals(due.label_ar, 'إيجار مستحق اليوم');
  const digest = rows.find((r) => r.event === 'morning_digest')!;
  assertEquals(digest.enabled, true);
  assertEquals(digest.last_sent_at, '2026-12-01T07:00:00Z');
});

Deno.test('mergeAudienceIds + buildAudienceRow: اتحاد بلا تكرار، وtoken_count للفعّالة فقط', () => {
  assertEquals(
    mergeAudienceIds(['a', 'b'], ['b', 'c'], ['c', 'd']),
    ['a', 'b', 'c', 'd'],
  );
  assertEquals(mergeAudienceIds([], []), []);
  const withToken = buildAudienceRow({
    owner_id: 'o1',
    display_name: 'محمود',
    email: 'm@example.com',
    devices: [
      { device_label: 'أندرويد — CPH2699', last_seen_at: '2026-11-30T19:59:00Z', is_active: true },
      { device_label: 'قديم', last_seen_at: null, is_active: false },
    ],
  });
  assertEquals(withToken.token_count, 1);
  assertEquals(withToken.has_tokens, true);
  assertEquals(withToken.devices.length, 2);
  const noToken = buildAudienceRow({
    owner_id: 'o2',
    display_name: null,
    email: null,
    devices: [{ device_label: 'قديم', last_seen_at: null, is_active: false }],
  });
  assertEquals(noToken.token_count, 0);
  assertEquals(noToken.has_tokens, false);
  assertEquals(noToken.display_name, null);
});

Deno.test('isUuid: يقبل UUID ويردّ غيره', () => {
  assertEquals(isUuid('577a8785-3eed-48b4-b996-c6fa43736293'), true);
  assertEquals(isUuid('577A8785-3EED-48B4-B996-C6FA43736293'), true);
  assertEquals(isUuid('not-a-uuid'), false);
  assertEquals(isUuid(''), false);
  assertEquals(isUuid(null), false);
});
