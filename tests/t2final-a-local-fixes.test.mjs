/**
 * T2-final Worker A — إصلاحات محلية: كتالوج MCP (لا واتساب/متجر في
 * الفائقة الجديدة + توحيد وصف المزايا مع الواجهة)، planFeatureRows،
 * invoice.html بلا افتراض USD، و'gateway' غير مقبولة لطلب جديد مع
 * بقاء تسمياتها التاريخية وتسمية Pi للعرض فقط.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    CLOSED_FEATURE_KEYS,
    PLAN_FEATURE_DESCRIPTIONS,
    sellablePlanCatalog,
    sellablePlanFeatures,
} from '../supabase/functions/mcp/_shared/plan-sale-policy.js';
import { planFeatureRows, PLAN_PRICES_EGP } from '../assets/js/plan-pricing-model.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('MCP catalog: DB text claiming WhatsApp/Store in ultimate never passes through', () => {
    const rows = [
        { id: 's1', key: 'support', name: 'Support + WhatsApp', name_ar: 'المتقدمة + واتساب',
          description: 'تشمل واتساب بيزنس والمتجر الإلكتروني', tagline: 'WhatsApp included',
          features: ['whatsapp_sender', 'store_support'],
          price_monthly: 999, price_yearly: 9999, currency: 'USD', sort_order: 1 },
        { id: 'u1', key: 'ultimate', name: 'Ultimate + Store', name_ar: 'الفائقة + المتاجر',
          description: 'واتساب بيزنس مشمول وباقة المتاجر مشمولة', tagline: 'Store included',
          features: ['whatsapp_campaigns', 'shopify_integration'],
          price_monthly: 1999, price_yearly: 19999, currency: 'USD', sort_order: 2 },
        { id: 'w1', key: 'whatsapp', price_monthly: 1299, price_yearly: 12999, currency: 'EGP' },
        { id: 'b1', key: 'bundle', price_monthly: 2099, price_yearly: 22999, currency: 'EGP' },
        { id: 'st1', key: 'store', price_monthly: null, price_yearly: null, currency: 'EGP' },
    ];
    const catalog = sellablePlanCatalog(rows);
    assert.deepEqual(catalog.map((r) => r.key), ['support', 'ultimate']);
    const blob = JSON.stringify(catalog);
    assert.doesNotMatch(blob, /whatsapp|store|shopify|واتساب|متجر|متاجر/i);
    assert.doesNotMatch(blob, /tagline|999|1999|USD/);
    assert.deepEqual(catalog.map((r) => [r.price_monthly, r.price_yearly, r.currency]),
        [[1599, 15990, 'EGP'], [2599, 25990, 'EGP']]);
    assert.equal(catalog[1].name_ar, 'الخطة الفائقة');
    assert.deepEqual(catalog[1].feature_descriptions, [...PLAN_FEATURE_DESCRIPTIONS.ultimate]);
});

test('MCP feature rows: whatsapp/store keys and disabled rows dropped from sale catalog', () => {
    const kept = sellablePlanFeatures([
        { feature_key: 'support_tickets', enabled: true },
        { feature_key: 'unlimited_tickets', enabled: true },
        { feature_key: 'whatsapp_sender', enabled: true },
        { feature_key: 'whatsapp_campaigns', enabled: true },
        { feature_key: 'store_support', enabled: true },
        { feature_key: 'shopify_integration', enabled: true },
        { feature_key: 'ecommerce_store', enabled: true },
        { feature_key: 'api_tokens', enabled: false },
        null,
    ]);
    assert.deepEqual(kept.map((f) => f.feature_key), ['support_tickets', 'unlimited_tickets']);
    const svc = read('supabase/functions/mcp/_shared/subscriptions-service.ts');
    assert.match(svc, /features: sellablePlanFeatures\(/);
});

test('MCP feature rows B2 adversarial: all 8 T2 closed keys dropped, incl. integrations_hub', () => {
    // القائمة الصريحة مرآة _t2_closed_feature_keys() في ترحيل T2 — أي
    // انحراف بينهما يعيد فتح مفتاح مغلق في كتالوج البيع.
    assert.deepEqual([...CLOSED_FEATURE_KEYS], [
        'whatsapp_sender', 'whatsapp_autoreply', 'whatsapp_campaigns',
        'whatsapp_wallet', 'integrations_hub', 'shopify_integration',
        'store_support', 'shopify_management',
    ]);
    const t2 = read('migrations/20261224010000_t2_price_snapshot_entitlements.sql');
    for (const key of CLOSED_FEATURE_KEYS) {
        assert.ok(t2.includes(`'${key}'`), `closed key ${key} missing from T2 migration list`);
    }
    const rows = [
        ...CLOSED_FEATURE_KEYS.map((feature_key) => ({ feature_key, enabled: true })),
        // صيغ عدائية: حالة أحرف/مسافات/مفرد integrations/مفاتيح مستقبلية
        { feature_key: 'INTEGRATIONS_HUB', enabled: true },
        { feature_key: ' integration_hub ', enabled: true },
        { feature_key: 'WhatsApp_Broadcast', enabled: true },
        { feature_key: 'ecommerce_checkout', enabled: true },
        { feature_key: 'storefront', enabled: true },
        // مشروعة تبقى، والمعطّلة تسقط مهما كانت
        { feature_key: 'support_tickets', enabled: true },
        { feature_key: 'api_tokens', enabled: true },
        { feature_key: 'advanced_stats', enabled: true },
        { feature_key: 'integrations_hub', enabled: false },
        { feature_key: '', enabled: true },
        { enabled: true },
        null,
    ];
    assert.deepEqual(
        sellablePlanFeatures(rows).map((f) => f.feature_key),
        ['support_tickets', 'api_tokens', 'advanced_stats'],
    );
});

test('feature descriptions unified: MCP text mirrors UI planFeatureRows labels, prices approved only', () => {
    for (const key of ['support', 'ultimate']) {
        const uiLabels = planFeatureRows(key).filter((r) => r.included).map((r) => r.label);
        const mcpLabels = PLAN_FEATURE_DESCRIPTIONS[key].map((d) => d.split(':')[0]);
        assert.deepEqual(mcpLabels, uiLabels, key);
        assert.doesNotMatch(PLAN_FEATURE_DESCRIPTIONS[key].join(' '), /واتساب|متجر|whatsapp|store/i);
    }
    assert.deepEqual(PLAN_PRICES_EGP.support, { monthly: 1599, yearly: 15990 });
    assert.deepEqual(PLAN_PRICES_EGP.ultimate, { monthly: 2599, yearly: 25990 });
});

test('planFeatureRows: WhatsApp not included for new ultimate; existing bundle/whatsapp holders keep it', () => {
    const ultimateWa = planFeatureRows('ultimate').find((r) => r.label === 'واتساب بيزنس');
    assert.ok(ultimateWa, 'row stays visible with its unavailable note');
    assert.equal(ultimateWa.included, false);
    assert.match(ultimateWa.value, /غير متاح للعملاء الجدد حاليًا/);
    assert.match(ultimateWa.value, /الحقوق القائمة محفوظة/);
    assert.ok(!planFeatureRows('support').some((r) => r.label === 'واتساب بيزنس' && r.included));
    assert.ok(planFeatureRows('bundle').some((r) => r.label === 'واتساب بيزنس' && r.included));
    assert.ok(planFeatureRows('whatsapp').some((r) => r.label === 'واتساب بيزنس' && r.included));
});

test('invoice.html: no USD/EGP default, undocumented currency is an unverified state, no conversion', () => {
    const src = read('invoice.html');
    assert.doesNotMatch(src, /currency \|\| 'USD'|currency \|\| "USD"|\|\| 'EGP'/);
    assert.match(src, /عملة غير موثّقة/);
    assert.match(src, /currencyOk \? 'verdict--ok' : 'verdict--bad'/);
    assert.doesNotMatch(src, /exchange|convert|fx_rate|سعر صرف/i);

    // سلوك الدالتين المستخرجتين من الصفحة نفسها
    const esc = (v) => String(v ?? '');
    const grab = (name) => {
        const start = src.indexOf(`function ${name}(`);
        assert.ok(start >= 0, name);
        return src.slice(start, src.indexOf('\n}\n', start) + 3);
    };
    const { documentedCurrency, money } = new Function('esc',
        `${grab('documentedCurrency')}\n${grab('money')}\nreturn { documentedCurrency, money };`)(esc);
    assert.equal(documentedCurrency('EGP'), 'EGP');
    assert.equal(documentedCurrency(' usd '), 'USD');
    for (const bad of [null, undefined, '', '  ', 'جنيه', 'EG', 'EGPX', 123]) {
        assert.equal(documentedCurrency(bad), null, String(bad));
        assert.match(money(1599, bad), /عملة غير موثّقة/);
        assert.doesNotMatch(money(1599, bad), /USD|ج\.م/);
    }
    assert.match(money(1599, 'EGP'), /1,599\.00 ج\.م/);
    assert.match(money(50, 'USD'), /50\.00 USD/); // موثّقة كما هي، بلا تحويل
    assert.equal(money('x', 'EGP'), '—');
});

test("gateway: not a new-purchase method anywhere; historical gateway/pi labels kept for display", () => {
    const svc = read('whatsapp-subscription-service.js');
    const methodsStart = svc.indexOf('export const PAYMENT_METHODS');
    const methodsBlock = svc.slice(methodsStart, svc.indexOf('];', methodsStart));
    assert.match(methodsBlock, /'bank_transfer'/);
    assert.match(methodsBlock, /'cash_wallet'/);
    assert.match(methodsBlock, /'instapay'/);
    assert.doesNotMatch(methodsBlock, /'gateway'|'pi'/);
    assert.match(svc, /export const EXTERNAL_PAYMENT_METHODS = \[\.\.\.PAYMENT_METHODS\];/);
    // التسميات التاريخية للعرض فقط (طلبات قديمة + تسوية Pi القائمة لا تُمَس)
    assert.match(svc, /gateway: 'بوابة دفع إلكترونية \(داخلية\) — غير متاحة حاليًا'/);
    assert.match(svc, /pi: 'Pi Network'/);
    // لا مسار عرض/تمرير gateway في واجهة الشراء العامة
    assert.doesNotMatch(read('subscriptions-script.js'), /'gateway'/);
    // الحارس يرفض gateway/pi/المجهول بدل تمريرها بلا إثبات
    const fnStart = svc.indexOf('export function assertValidProofFile');
    const fn = svc.slice(fnStart, svc.indexOf('\n}\n', fnStart) + 3)
        .replace('export function ', 'function ');
    const consts = svc.slice(svc.indexOf('export const PROOF_ALLOWED_EXTENSIONS'),
        svc.indexOf('const PROOF_MAX_SIZE_BYTES')).replaceAll('export const ', 'const ');
    const { assertValidProofFile } = new Function(
        'validateTicketAttachmentFile', 'EXTERNAL_PAYMENT_METHODS',
        `${consts}\nconst PROOF_MAX_SIZE_BYTES = 8 * 1024 * 1024;\n${fn}\nreturn { assertValidProofFile };`
    )(() => {}, ['bank_transfer', 'cash_wallet', 'instapay']);
    for (const bad of ['gateway', 'pi', 'card', '', null, undefined]) {
        assert.throws(() => assertValidProofFile(bad, null), /لا توجد بوابة دفع إلكترونية/, String(bad));
    }
    assert.throws(() => assertValidProofFile('bank_transfer', null), /يتطلب إرفاق إثبات تحويل/);
});
