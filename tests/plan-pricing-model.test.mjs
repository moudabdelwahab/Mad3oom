import test from 'node:test';
import assert from 'node:assert/strict';
import {
    SALE_PLAN_KEYS, PLAN_LABELS, PLAN_PRICES_EGP, UNAVAILABLE_PLAN_KEYS,
    isSalePlanKey, planPriceEgp, snapshotPrice, snapshotPlanPrice, snapshotPaidAmount,
    formatMoney, discountPercent, yearlySavingPercent,
    walletView, resetText, cycleProgress
} from '../assets/js/plan-pricing-model.js';

test('الخطط المعروضة للبيع: المتقدمة والفائقة فقط (الواتساب مخفي)', () => {
    assert.deepEqual(SALE_PLAN_KEYS, ['support', 'ultimate']);
    assert.equal(PLAN_LABELS.support, 'الخطة المتقدمة');
    assert.equal(PLAN_LABELS.ultimate, 'الخطة الفائقة');
});

test('أسعار البيع المعتمدة من المصدر الوحيد في الواجهة', () => {
    assert.deepEqual(PLAN_PRICES_EGP, {
        support: { monthly: 1599, yearly: 15990 },
        ultimate: { monthly: 2599, yearly: 25990 }
    });
    assert.deepEqual(planPriceEgp('support', 'monthly'), { amount: 1599, currency: 'EGP' });
    assert.deepEqual(planPriceEgp('ultimate', 'yearly'), { amount: 25990, currency: 'EGP' });
    for (const key of UNAVAILABLE_PLAN_KEYS) {
        assert.equal(isSalePlanKey(key), false, key);
        assert.equal(planPriceEgp(key, 'monthly'), null, key);
    }
});

test('سعر الاشتراك القائم من price_snapshot فقط', () => {
    assert.deepEqual(snapshotPrice({ amount: 999, currency: 'EGP' }), { amount: 999, currency: 'EGP' });
    assert.deepEqual(snapshotPrice({ amount: 0, trial: true }), { amount: 0, currency: 'EGP' });
    assert.equal(snapshotPrice(null), null);
    assert.equal(snapshotPrice({}), null);
    assert.equal(snapshotPrice({ list_price: 2599 }), null);
});

test('D3: سعر الباقة من list_price والمحصَّل من amount — لا خلط بينهما', () => {
    // ترقية: المحصَّل فرق، وسعر الباقة كامل
    const upgrade = { source: 'upgrade', amount: 500, list_price: 2599, paid_total: 2099, currency: 'EGP' };
    assert.deepEqual(snapshotPlanPrice(upgrade, 'monthly'), { amount: 2599, currency: 'EGP' });
    assert.deepEqual(snapshotPaidAmount(upgrade), { amount: 500, currency: 'EGP' });
    // خفض/تجربة/منح: المحصَّل صفر، وسعر الباقة لا يظهر صفرًا
    const downgrade = { source: 'downgrade', amount: 0, list_price: 1599, currency: 'EGP' };
    assert.deepEqual(snapshotPlanPrice(downgrade, 'monthly'), { amount: 1599, currency: 'EGP' });
    assert.deepEqual(snapshotPaidAmount(downgrade), { amount: 0, currency: 'EGP' });
    const trial = { source: 'trial', trial: true, amount: 0, list_price: 2599, plan_price_monthly: 2599, currency: 'EGP' };
    assert.deepEqual(snapshotPlanPrice(trial), { amount: 2599, currency: 'EGP' });
    assert.deepEqual(snapshotPaidAmount(trial), { amount: 0, currency: 'EGP' });
    // سنوي من plan_price_yearly، وتاريخي شراء بلا list_price بسعره وقتها
    assert.deepEqual(
        snapshotPlanPrice({ source: 'purchase', amount: 25990, plan_price_monthly: 2599, plan_price_yearly: 25990 }, 'yearly'),
        { amount: 25990, currency: 'EGP' });
    assert.deepEqual(snapshotPlanPrice({ amount: 999, currency: 'EGP' }, 'monthly'),
        { amount: 999, currency: 'EGP' });
    // ترقية تاريخية بـto_price، ومنح بلا سعر موثّق لا يُخترع
    assert.deepEqual(snapshotPlanPrice({ amount: 500, to_price: 1999 }, 'monthly'),
        { amount: 1999, currency: 'EGP' });
    assert.equal(snapshotPlanPrice({ source: 'grant', amount: 0 }), null);
    assert.equal(snapshotPlanPrice(null), null);
    assert.equal(snapshotPaidAmount({ list_price: 2599 }), null);
});

test('تنسيق المبالغ بالجنيه', () => {
    assert.equal(formatMoney(1599, 'EGP'), '1,599 ج.م');
    assert.equal(formatMoney(25990, 'EGP'), '25,990 ج.م');
    assert.equal(formatMoney(12.5, 'EGP'), '12.5 ج.م');
    assert.equal(formatMoney(null), '—');
});

test('الخصومات', () => {
    assert.equal(discountPercent(2000, 1500), 25);
    assert.equal(discountPercent(1599, 1599), null);
    assert.equal(yearlySavingPercent(1599, 15990), 17);
    assert.equal(yearlySavingPercent(2599, 25990), 17);
});

const NOW = new Date('2026-10-05T10:00:00Z');
test('محفظة المجانية', () => {
    const v = walletView({ plan_key: 'free', plan_name_ar: 'الخطة المجانية', is_free: true, unlimited: false, monthly_limit: 20, used: 17, remaining: 3, resets_at: '2026-10-31T22:00:00Z' }, NOW);
    assert.equal(v.headline, 'متبقي 3 من 20 تذكرة');
    assert.equal(v.percent, 85);
    assert.equal(v.tone, 'warn');
    assert.equal(v.daysToReset, 27);
});

test('محفظة نفد رصيدها', () => {
    const v = walletView({ plan_key: 'free', unlimited: false, monthly_limit: 20, used: 20, remaining: 0 }, NOW);
    assert.equal(v.tone, 'empty');
    assert.match(v.sub, /نفد رصيد/);
});

test('محفظة بلا حد', () => {
    const v = walletView({ plan_key: 'ultimate', plan_name_ar: 'الخطة الفائقة', unlimited: true, monthly_limit: null, used: 140, remaining: null }, NOW);
    assert.equal(v.headline, 'تذاكر غير محدودة');
    assert.equal(v.remaining, null);
    assert.equal(v.tone, 'ok');
    assert.equal(walletView(null), null);
});

test('نص التجديد ومدة الدورة', () => {
    assert.equal(resetText(0), 'يتجدد الرصيد اليوم');
    assert.equal(resetText(1), 'يتجدد الرصيد بكرة');
    assert.equal(resetText(5), 'يتجدد الرصيد خلال 5 أيام');
    assert.equal(resetText(26), 'يتجدد الرصيد خلال 26 يوم');
    const p = cycleProgress('2026-10-01T00:00:00Z', '2026-10-31T00:00:00Z', NOW);
    assert.equal(p.totalDays, 30);
    assert.equal(p.daysLeft, 26);
});

import { planFeatureRows, nextPlanKey, subscriptionStatus } from '../assets/js/plan-pricing-model.js';

test('مزايا كل خطة', () => {
    const free = planFeatureRows('free');
    assert.equal(free[0].value, '20 تذكرة');
    assert.equal(free.find(r => r.label === 'نطاق فرعي مجاني').included, false);
    assert.ok(!free.some(r => r.label === 'واتساب بيزنس'), 'الواتساب مش بيظهر لغير المشتركين فيه');
    assert.equal(planFeatureRows('support')[0].value, '300 تذكرة');
    assert.equal(planFeatureRows('ultimate')[0].value, 'غير محدودة');
    assert.ok(planFeatureRows('bundle').some(r => r.label === 'واتساب بيزنس' && r.included));
    // الإطلاق المختصر: واتساب غير متاح للجدد، والحق القائم محفوظ لنهاية مدته
    const ultimateWa = planFeatureRows('ultimate').find(r => r.label === 'واتساب بيزنس');
    assert.ok(ultimateWa);
    assert.equal(ultimateWa.included, false, 'واتساب لا يظهر ميزة مشمولة في الفائقة للجدد');
    assert.match(ultimateWa.value || '', /غير متاح للعملاء الجدد حاليًا/);
    assert.match(ultimateWa.value || '', /الحقوق القائمة محفوظة/);
    assert.equal(planFeatureRows('unknown')[0].value, '20 تذكرة');
});

test('الخطة التالية للترقية', () => {
    assert.equal(nextPlanKey('free'), 'support');
    assert.equal(nextPlanKey('support'), 'ultimate');
    assert.equal(nextPlanKey('ultimate'), null);
});

test('حالة الاشتراك', () => {
    const now = new Date('2026-10-05T10:00:00Z');
    assert.equal(subscriptionStatus(null).label, 'مجاني');
    assert.equal(subscriptionStatus({ status: 'active', end_date: '2026-11-01T00:00:00Z' }, now).label, 'نشط');
    assert.equal(subscriptionStatus({ status: 'active', end_date: '2026-10-08T00:00:00Z' }, now).label, 'ينتهي خلال 3 أيام');
    assert.equal(subscriptionStatus({ status: 'active', end_date: '2026-10-06T00:00:00Z' }, now).label, 'ينتهي خلال يوم');
    assert.equal(subscriptionStatus({ status: 'pending' }, now).label, 'قيد المراجعة');
});
