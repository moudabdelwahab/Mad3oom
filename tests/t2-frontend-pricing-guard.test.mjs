/**
 * حارس T2-1: أسعار البيع في أسطح الواجهة من المصدر الوحيد
 * (assets/js/plan-pricing-model.js)، وصفر أسعار ملغاة أو وعد واتساب
 * للعملاء الجدد في أسطح الشراء. نص الاسترداد C11 خارج هذا الحارس
 * عمدًا (terms/company-dashboard/owner refunds) حتى قرار المالك.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PLAN_PRICES_EGP, SALE_PLAN_KEYS, UNAVAILABLE_PLAN_KEYS } from '../assets/js/plan-pricing-model.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const SURFACES = [
    'index.html', 'subscriptions.html', 'customer-subscriptions.html',
    'knowledgebase.html', 'comparison.html', 'about.html', 'roadmap.html',
    'payment.html', 'login.html', 'subscriptions-script.js',
    'assets/js/plan-pricing-model.js', 'assets/js/customer/my-subscription.js',
    'assets/js/company/company-onboarding.js',
    'assets/js/company/company-overview.js',
    'assets/js/company/company-routes.js',
    'assets/js/company/company-dashboard.js'
];
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
// أسعار ملغاة كقيم سعرية (لا ألوان #999 ولا 999px ولا أوقات)
const OLD_PRICES = /(?:data-(?:monthly|yearly)="(?:999|9999|1999|19999|1299|12999|2099|22999|1849|3949|13249|30099)"|>\s*(?:999|1,999|1,299|2,099|1,849|3,949|9,999|19,999|12,999|22,999)\s*(?:ج\.م|جنيه|<)|\b(?:999|1999|1299|2099)\s*ج\.م)/;

test('المصدر الوحيد: المتقدمة 1,599/15,990 والفائقة 2,599/25,990 جنيه', () => {
    assert.deepEqual(SALE_PLAN_KEYS, ['support', 'ultimate']);
    assert.deepEqual(PLAN_PRICES_EGP.support, { monthly: 1599, yearly: 15990 });
    assert.deepEqual(PLAN_PRICES_EGP.ultimate, { monthly: 2599, yearly: 25990 });
    assert.deepEqual(UNAVAILABLE_PLAN_KEYS, ['whatsapp', 'bundle', 'store']);
});

test('صفر أسعار ملغاة وعرض إطلاق في أسطح الشراء', () => {
    for (const f of SURFACES) {
        const src = read(f);
        assert.doesNotMatch(src, OLD_PRICES, `${f}: سعر ملغى ظاهر`);
        assert.doesNotMatch(src, /عرض الإطلاق|خصم \d+%/, `${f}: عرض إطلاق/خصم`);
        assert.doesNotMatch(src, /واتساب بيزنس مشمول|مشمول — حتى إشعار آخر/, `${f}: وعد واتساب للجدد`);
        assert.doesNotMatch(src, /class="old-price"|class="discount-badge"|class="plan-discount"|class="kb-old-price"/, `${f}: سعر قديم/خصم عرض`);
    }
});

test('الأسعار المعتمدة ظاهرة في بطاقات البيع', () => {
    for (const f of ['index.html', 'subscriptions.html', 'customer-subscriptions.html', 'knowledgebase.html']) {
        const src = read(f);
        assert.match(src, /1,599/, f);
        assert.match(src, /2,599/, f);
    }
    assert.match(read('subscriptions.html'), /غير متاح للعملاء الجدد حاليًا/);
    assert.match(read('assets/js/company/company-onboarding.js'), /غير متاح للعملاء الجدد حاليًا/);
    assert.match(read('assets/js/customer/my-subscription.js'), /snapshotPlanPrice\(current\?\.price_snapshot, cycle\)/);
    assert.doesNotMatch(read('assets/js/customer/my-subscription.js'), /snapshotPrice\(/);
});
