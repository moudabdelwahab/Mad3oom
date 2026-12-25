/**
 * T2-3 — MCP / bot / accounting / Pi surfaces at the reduced launch.
 * Adversarial: attempts to buy whatsapp/bundle/store/pi through each
 * surface must be rejected in the code path, approved EGP prices only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
    APPROVED_PLAN_PRICES as MCP_PRICES,
    assertPlanSellable as mcpAssertSellable,
    approvedPrice,
    sellablePlanCatalog,
} from '../supabase/functions/mcp/_shared/plan-sale-policy.js';
import { PLAN_TEXT, DISCOUNT_TEXT, CLOSED_PLAN_TEXT } from '../supabase/functions/chat-bot-reply/pricing-replies.js';
import { resolveInvoiceAmount } from '../supabase/functions/accounting-sync/invoice-policy.js';
import { PI_NEW_SALES_ENABLED, piNewPaymentAllowed, piAvailableForNewSale } from '../supabase/functions/pi-payments/sale-policy.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

const OLD_PRICE = /\b(999|1,999|1999|9,999|9999|19,999|19999|1,299|1299|12,999|12999|2,099|2099|22,999|22999|1,849|1849|3,949|3949)\b|15\$|20\$|30\$|25\$|55\$/;

test('MCP approved prices are support/ultimate EGP only', () => {
    assert.deepEqual({ ...MCP_PRICES.support }, { label: 'الخطة المتقدمة', monthly: 1599, yearly: 15990, currency: 'EGP' });
    assert.deepEqual({ ...MCP_PRICES.ultimate }, { label: 'الخطة الفائقة', monthly: 2599, yearly: 25990, currency: 'EGP' });
    assert.deepEqual(approvedPrice('support', 'monthly'), { amount: 1599, currency: 'EGP', label: 'الخطة المتقدمة' });
    assert.deepEqual(approvedPrice('ultimate', 'yearly'), { amount: 2599 * 10, currency: 'EGP', label: 'الخطة الفائقة' });
    assert.equal(approvedPrice('whatsapp', 'monthly'), null);
});

test('MCP adversarial: whatsapp/bundle/store/pi purchase attempts rejected', () => {
    for (const plan of ['whatsapp', 'bundle', 'store', 'pi']) {
        assert.throws(() => mcpAssertSellable(plan), /غير متاحة للعملاء الجدد/, plan);
    }
    assert.throws(() => mcpAssertSellable('enterprise'), /plan غير صالح/);
    assert.doesNotThrow(() => mcpAssertSellable('support'));
    assert.doesNotThrow(() => mcpAssertSellable('ultimate'));
});

test('MCP catalog drops closed plans and overrides stale DB prices', () => {
    const rows = [
        { key: 'support', price_monthly: 999, price_yearly: 9999, currency: 'EGP' },
        { key: 'ultimate', price_monthly: 1999, price_yearly: 19999, currency: 'EGP' },
        { key: 'whatsapp', price_monthly: 1299, price_yearly: 12999, currency: 'EGP' },
        { key: 'bundle', price_monthly: 2099, price_yearly: 22999, currency: 'EGP' },
        { key: 'store', price_monthly: null, price_yearly: null, currency: 'EGP' },
    ];
    const catalog = sellablePlanCatalog(rows);
    assert.deepEqual(catalog.map((r) => [r.key, r.price_monthly, r.price_yearly, r.currency]), [
        ['support', 1599, 15990, 'EGP'],
        ['ultimate', 2599, 25990, 'EGP'],
    ]);
});

test('MCP code path: sellable guard runs before any DB access in create/renew', () => {
    const src = read('supabase/functions/mcp/_shared/subscriptions-service.ts');
    const fn = src.slice(src.indexOf('async function createSubscriptionRequest'));
    assert.ok(fn.indexOf('assertPlanSellable(plan)') < fn.indexOf('const supabase = db()'));
    assert.match(src, /sellablePlanCatalog\(plans/);
    // Existing subscriptions stay readable/cancellable: no guard on list/get/cancel.
    assert.doesNotMatch(src.slice(src.indexOf('export async function listSubscriptions'), src.indexOf('export async function listSubscriptionPlans')), /assertPlanSellable/);
});

test('bot adversarial: whatsapp/bundle/store/pi get closed text, no price quoted', () => {
    for (const plan of ['whatsapp', 'bundle', 'store', 'pi']) {
        assert.equal(PLAN_TEXT[plan], CLOSED_PLAN_TEXT, plan);
        assert.doesNotMatch(PLAN_TEXT[plan], /\d/, plan);
        assert.match(PLAN_TEXT[plan], /غير متاحة للعملاء الجدد/);
        assert.match(PLAN_TEXT[plan], /محفوظ حتى نهاية مدته/);
    }
});

test('bot quotes only approved EGP prices, no USD, no launch offers', () => {
    const all = [...Object.values(PLAN_TEXT), DISCOUNT_TEXT].join('\n');
    assert.doesNotMatch(all, OLD_PRICE);
    assert.doesNotMatch(all, /USD|\$|دولار|24\/7|SLA/);
    assert.match(PLAN_TEXT.support, /1,599 ج\.م\/شهر/);
    assert.match(PLAN_TEXT.support, /15,990 ج\.م\/سنة/);
    assert.match(PLAN_TEXT.ultimate, /2,599 ج\.م\/شهر/);
    assert.match(PLAN_TEXT.ultimate, /25,990 ج\.م\/سنة/);
    assert.match(DISCOUNT_TEXT, /مفيش عروض أو خصومات إطلاق/);
});

test('bot code path: closed/ultimate/store/pi patterns routed, generic باقة not hijacked', () => {
    const src = read('supabase/functions/chat-bot-reply/index.ts');
    for (const route of ['PLAN_TEXT.whatsapp', 'PLAN_TEXT.bundle', 'PLAN_TEXT.store', 'PLAN_TEXT.pi', 'PLAN_TEXT.ultimate', 'PLAN_TEXT.support', 'DISCOUNT_TEXT']) {
        assert.ok(src.includes(route), route);
    }
    assert.doesNotMatch(src, /PLAN_BUNDLE_PATTERNS = \["باقه"/);
    assert.doesNotMatch(src, OLD_PRICE);
});

test('accounting: invoice from EGP snapshot matching the transfer, grandfathered amount kept', () => {
    assert.deepEqual(
        resolveInvoiceAmount({ plan: 'support', billing_cycle: 'monthly', price_snapshot: { amount: 1599, currency: 'EGP' } }, { price: 999, currency: 'USD' }),
        { amount: 1599, currency: 'EGP', source: 'price_snapshot' });
    // Existing subscriber's frozen amount wins over the new list price.
    assert.deepEqual(
        resolveInvoiceAmount({ plan: 'bundle', billing_cycle: 'yearly', price_snapshot: '{"amount":22999,"currency":"EGP"}' }, { price: 1, currency: 'USD' }),
        { amount: 22999, currency: 'EGP', source: 'price_snapshot' });
});

test('accounting adversarial: misaligned catalog / USD / closed plan without snapshot auto-issue stops', () => {
    assert.deepEqual(
        resolveInvoiceAmount({ plan: 'support', billing_cycle: 'monthly', price_snapshot: null }, { price: 999, currency: 'EGP' }),
        { skip: true, reason: 'catalog_misaligned' });
    assert.deepEqual(
        resolveInvoiceAmount({ plan: 'ultimate', billing_cycle: 'yearly', price_snapshot: null }, { price: 25990, currency: 'USD' }),
        { skip: true, reason: 'catalog_misaligned' });
    assert.deepEqual(
        resolveInvoiceAmount({ plan: 'whatsapp', billing_cycle: 'monthly', price_snapshot: null }, { price: 1299, currency: 'EGP' }),
        { skip: true, reason: 'no_snapshot_closed_plan' });
    assert.deepEqual(
        resolveInvoiceAmount({ plan: 'support', billing_cycle: 'monthly', price_snapshot: { amount: 15, currency: 'USD' } }, { price: 1599, currency: 'EGP' }),
        { skip: true, reason: 'snapshot_not_egp' });
    // Aligned catalog is the only catalog path that issues.
    assert.deepEqual(
        resolveInvoiceAmount({ plan: 'ultimate', billing_cycle: 'monthly', price_snapshot: null }, { price: 2599, currency: 'EGP' }),
        { amount: 2599, currency: 'EGP', source: 'catalog_aligned' });
});

test('accounting code path: no USD default, snapshot selected, skip reasons reported', () => {
    const src = read('supabase/functions/accounting-sync/index.ts');
    assert.doesNotMatch(src, /"USD"/);
    assert.match(src, /price_snapshot/);
    assert.match(src, /invoice_skip_reasons/);
    assert.match(src, /currency: resolved\.currency/);
});

test('Pi: new activation disabled, existing complete/settle/cancel preserved in code path', () => {
    assert.equal(PI_NEW_SALES_ENABLED, false);
    assert.equal(piNewPaymentAllowed(), false);
    assert.equal(piAvailableForNewSale(true, true), false);
    const src = read('supabase/functions/pi-payments/index.ts');
    const approve = src.slice(src.indexOf('if (action === "approve")'), src.indexOf('if (action === "settle")'));
    assert.ok(approve.indexOf('piNewPaymentAllowed()') < approve.indexOf('piFetch'), 'guard before any Pi call/charge');
    assert.match(src, /if \(action === "complete"\)/);
    assert.match(src, /if \(action === "settle"\)/);
    assert.match(src, /if \(action === "cancel"\)/);
    assert.doesNotMatch(src, /delete\(\)\.eq\("pi_payment_id"/);
});

test('subscription service: closed-plan sale shutoff before server calls, existing confirm untouched', () => {
    const src = read('whatsapp-subscription-service.js');
    assert.match(src, /export const SALE_PLANS = \['support', 'ultimate'\]/);
    const create = src.slice(src.indexOf('export async function createSubscriptionTicket'));
    assert.ok(create.indexOf('assertPlanSellable(plan)') < create.indexOf('supabase.auth.getUser()'));
    assert.match(src, /code: 'plan_not_for_sale'/);
    // Catalog surface filters closed plans and overrides stale prices.
    assert.match(src, /filter\(\(row\) => isPlanSellable\(row\.key\)\)/);
    assert.match(src, /price_monthly: APPROVED_PLAN_PRICES\[row\.key\]\.monthly/);
    // Confirming an existing pending request is not blocked by the shutoff.
    const confirm = src.slice(src.indexOf('export async function confirmPurchaseTicket'));
    assert.doesNotMatch(confirm, /assertPlanSellable/);
});

test('zero old prices across T2-3 files', () => {
    const files = [
        'supabase/functions/mcp/_shared/plan-sale-policy.js',
        'supabase/functions/mcp/_shared/subscriptions-service.ts',
        'supabase/functions/chat-bot-reply/pricing-replies.js',
        'supabase/functions/chat-bot-reply/index.ts',
        'supabase/functions/accounting-sync/invoice-policy.js',
        'supabase/functions/accounting-sync/index.ts',
        'supabase/functions/pi-payments/sale-policy.js',
        'supabase/functions/pi-payments/index.ts',
        'whatsapp-subscription-service.js',
    ];
    for (const f of files) assert.doesNotMatch(read(f), OLD_PRICE, f);
});
