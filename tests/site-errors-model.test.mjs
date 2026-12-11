/**
 * اختبارات منطق أخطاء الموقع (مراقبة 2026-12-11): التجميع بالمصدر،
 * تصنيف المكوّنات الثلاثة المُبلَّغة (hub/واتساب/ads_settings)،
 * توقيت القاهرة، والروابط الآمنة وإخفاء الرموز.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    classifyComponent, sourceKey, sourceLabel, groupErrors, groupKey,
    safeHref, redactSecrets, formatCairo, timeAgoAr
} from '../assets/js/site-errors-model.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const HUB = {
    id: 'h1', type: 'network', status: 'new', message: 'HTTP 400: ',
    file_name: 'https://srnelrdpqkcntbgudyto.supabase.co/functions/v1/hub-agent-runtime',
    page_url: 'https://mad3oom.com/owner/agents.html#workspace',
    created_at: '2026-12-11T12:31:24.758Z'
};
const EO = {
    id: 'e1', type: 'network', status: 'new', message: 'HTTP 400: ',
    file_name: 'https://srnelrdpqkcntbgudyto.supabase.co/rest/v1/rpc/eo_ingest_activity',
    page_url: 'https://mad3oom.com/company-dashboard/',
    created_at: '2026-12-10T22:19:12.153Z'
};
const WA = {
    id: 'w1', type: 'js', status: 'new',
    message: '[Console] [WhatsApp Integration] Failed to initialize Supabase: Failed to fetch dynamically imported module: https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm',
    file_name: '/dashboard.html',
    page_url: 'https://wa.mad3oom.com/dashboard.html',
    created_at: '2026-12-11T04:24:56.597Z'
};
const ADS = {
    id: 'a1', type: 'network', status: 'new', message: 'Fetch failed: Failed to fetch',
    file_name: 'https://srnelrdpqkcntbgudyto.supabase.co/rest/v1/ads_settings?select=*&limit=1',
    page_url: 'https://mad3oom.com/customer-dashboard.html',
    created_at: '2026-12-10T22:01:31.925Z'
};

test('الأخطاء الثلاثة المُبلَّغة تُصنَّف لمكوّناتها الصحيحة', () => {
    assert.equal(classifyComponent(HUB), 'hub-agent-runtime');
    assert.equal(classifyComponent(WA), 'whatsapp-dashboard');
    assert.equal(classifyComponent(ADS), 'main-api');
    assert.equal(classifyComponent(EO), 'main-api');
});

test('HTTP 400 من hub لا يندمج مع HTTP 400 من مصدر آخر (كان يظهر ×2)', () => {
    const groups = groupErrors([HUB, EO]);
    assert.equal(groups.length, 2);
    assert.ok(groups.every(g => g.count === 1));
});

test('نفس الخطأ من نفس المصدر يتجمع بعدّ وأول/آخر ظهور، وquery لا يفرّقه', () => {
    const again = { ...ADS, id: 'a2', created_at: '2026-12-11T01:00:00Z',
        file_name: 'https://srnelrdpqkcntbgudyto.supabase.co/rest/v1/ads_settings?select=id' };
    const groups = groupErrors([ADS, again]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].count, 2);
    assert.equal(groups[0].first_seen, ADS.created_at);
    assert.equal(groups[0].last_seen, again.created_at);
    assert.deepEqual(groups[0].ids.sort(), ['a1', 'a2']);
});

test('أكواد HTTP مختلفة من نفس المصدر لا تندمج', () => {
    assert.notEqual(groupKey(HUB), groupKey({ ...HUB, message: 'HTTP 502: ' }));
});

test('المصدر بلا query/hash، والعرض يختصر مضيف Supabase', () => {
    assert.equal(sourceKey(ADS), 'srnelrdpqkcntbgudyto.supabase.co/rest/v1/ads_settings');
    assert.equal(sourceLabel(ADS), '/rest/v1/ads_settings');
    assert.equal(sourceLabel(WA), '/dashboard.html');
});

test('رابط javascript: من إدراج anon لا يصبح href قابلًا للنقر', () => {
    assert.equal(safeHref('javascript:alert(1)'), null);
    assert.equal(safeHref('data:text/html,x'), null);
    assert.equal(safeHref('https://mad3oom.com/x'), 'https://mad3oom.com/x');
});

test('الرموز تُخفى من النص المعروض/المنسوخ', () => {
    const out = redactSecrets('GET /x?access_token=abc123&y=1 Bearer abcdefghijklmnop');
    assert.ok(!out.includes('abc123'));
    assert.ok(!out.includes('abcdefghijklmnop'));
});

test('الوقت بتوقيت القاهرة صراحة، والمستقبل لا يُعرض «منذ لحظات»', () => {
    // 12:31 UTC = 14:31 في القاهرة (UTC+2 شتاءً).
    assert.match(formatCairo(HUB.created_at), /14:31|٢:٣١/);
    const now = new Date('2026-12-11T12:36:00Z').getTime();
    assert.equal(timeAgoAr(HUB.created_at, now), 'منذ 4 دقائق');
    assert.match(timeAgoAr('2026-12-11T13:36:00Z', now), /المستقبل/);
});

test('الترحيل: تجميع خادمي وبوابة is_admin وبلا حذف سجلات', () => {
    const sql = fs.readFileSync(
        path.join(ROOT, 'migrations/20261211150000_status_errors_monitoring.sql'), 'utf8');
    assert.match(sql, /admin_site_error_groups/);
    assert.match(sql, /admin_set_site_error_group_status/);
    assert.match(sql, /component_signal/);
    assert.match(sql, /status = 'new'/);
    assert.doesNotMatch(sql, /delete\s+from\s+public\.site_errors/i);
    assert.ok(fs.existsSync(path.join(
        ROOT, 'migrations/_rollback/20261211150000_status_errors_monitoring.down.sql')));
});
