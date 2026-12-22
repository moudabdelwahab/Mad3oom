/**
 * T1 — Claims & Surface Corrections guard (C01–C10, C12–C20).
 *
 * يحرس الأسطح المعدّلة في T1 من عودة الادعاءات غير المثبتة:
 * دعم 24/7، ضمان SLA، شراكة Meta، Shopify كجاهز، رقم الدعم المحذوف
 * كقناة واتساب، تفعيل Pi التلقائي، وعد الساعة، عرض الإطلاق،
 * والنسخ الاحتياطي المنتظم. نقاط الاسترداد السبع (C11) خارج النطاق
 * ولم تُلمس. رقم المحفظة 01274000741 معتمد لاستقبال التحويلات فقط.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const SURFACES = [
    'index.html', 'about.html', 'comparison.html', 'roadmap.html',
    'cookies.html', 'privacy.html', 'subscriptions.html',
    'customer-subscriptions.html', 'knowledgebase.html', 'login.html', 'payment.html',
    'subscriptions-script.js', 'whatsapp-subscription-service.js',
    'assets/js/plan-pricing-model.js', 'assets/js/customer/my-subscription.js',
    'assets/js/company/company-dashboard.js',
    'assets/js/company/company-onboarding.js',
    'assets/js/company/company-overview.js',
    'assets/js/company/company-routes.js',
];

const BANNED = [
    '24/7',
    'ضمان وقت التشغيل',
    'Tech Provider',
    'شريك Meta',
    'شريكك التقني المعتمد',
    'خلال ساعة كحد أقصى',
    'عرض إطلاق',
    'أسعار الإطلاق',
    'بيتفعّل أول ما الدفعة تتأكد',
    'تواصل مع الدعم على واتساب 01274000741',
    '+201274000741',
];

test('T1: لا ادعاءات محظورة في الأسطح المعدّلة', () => {
    for (const file of SURFACES) {
        const text = read(file);
        for (const phrase of BANNED) {
            assert.ok(!text.includes(phrase), `${file} ما زال يحتوي: ${phrase}`);
        }
    }
});

test('T1: ساعات الدعم المؤكدة ظاهرة ولا وعد SLA نشط', () => {
    assert.ok(read('terms.html').includes('الأحد إلى الخميس'));
    assert.ok(read('knowledgebase.html').includes('أهداف زمن الرد غير مفعّلة حاليًا'));
    assert.ok(read('roadmap.html').includes('غير مفعّلة حاليًا'));
});

test('T1: Shopify وPi غير مسوّقين كمتاحين', () => {
    assert.ok(read('subscriptions.html').includes('تكامل Shopify غير متاح حاليًا'));
    assert.ok(read('subscriptions.html').includes('الدفع بـ Pi Network متوقف مؤقتًا'));
    assert.ok(read('login.html').includes('html:not([data-pi-mode]) .btn-pi'));
});

test('T1: رقم المحفظة باقٍ وجهة تحويل فقط لا قناة دعم واتساب', () => {
    assert.ok(read('subscriptions-script.js').includes('01274000741'));
    assert.ok(!read('knowledgebase.html').includes('01274000741'));
    assert.ok(!read('login.html').includes('01274000741'));
});
