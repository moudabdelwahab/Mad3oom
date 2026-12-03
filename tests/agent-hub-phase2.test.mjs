/**
 * agent-hub-phase2.test.mjs — اختبارات أساس المرحلة 2 (الواجهة + الخادم).
 *
 * 1) عقد محوّل المزوّد (OpenAI/Anthropic/Meta) ضد fetch وهمي — عبر عملية
 *    فرعية تشغّل tests/helpers/agent-hub-phase2-providers-probe.mts
 *    (الملف المُختبَر TypeScript لأنه يعمل في Deno داخل الإنتاج؛ نفس نمط
 *    tests/mcp-http-client.test.mjs مع mcp-http-probe.mts).
 * 2) تعيين مسودة Hub إلى الخادم (hub-mapping.js — يُستورَد مباشرة، JS خالص).
 * 3) الدوال الخالصة في agent-hub.js (تُستخرج وتُنفَّذ — بلا DOM).
 * 4) فحوصات سلكية ثابتة: hub_save في الخادم، ai-gateway/test، بلا fetch خام.
 *
 * بلا أي نداء حيّ: لا مفاتيح حقيقية، لا شبكة، لا Supabase — كل الأسرار هنا
 * وهمية ('sk-test-…' وأمثالها). الاتصال الحي غير مُثبَت حتى يزوّد محمود
 * بمفتاح عبر المسار الآمن.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapHubDraftToServer, isSanitizedHubResponse, HUB_PROVIDER_MAP, HUB_PROVIDER_DISPLAY_NAME, isMuseAgentProduct } from '../supabase/functions/manage-external-integration/hub-mapping.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ── استخراج دوال خالصة من ملف مصدر (نفس أسلوب agent-hub-announce) ── */
function balancedArgs(src, openIdx) {
    let depth = 0;
    let inStr = null;
    let esc = false;
    for (let i = openIdx; i < src.length; i++) {
        const c = src[i];
        if (inStr) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === inStr) inStr = null;
            continue;
        }
        if (c === "'" || c === '"' || c === '`') { inStr = c; continue; }
        if (c === '(' || c === '{' || c === '[') depth++;
        if (c === ')' || c === '}' || c === ']') {
            depth--;
            if (depth === 0) return i;
        }
    }
    throw new Error('لم يُعثَر على قوس إغلاق مطابق');
}
function extractFunction(src, name) {
    const start = src.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, `الدالة ${name} غير موجودة`);
    const brace = src.indexOf('{', start);
    return src.slice(start, balancedArgs(src, brace) + 1);
}
/** يستخرج عدة دوال معًا ويقيّمها في نطاق واحد (للدوال التي تستدعي بعضها). */
function evalFns(src, names) {
    const body = names.map((n) => extractFunction(src, n)).join('\n');
    const fns = new Function(`${body}\nreturn { ${names.join(', ')} };`)();
    return fns;
}

/* ── (1) عقد محوّل المزوّد — العملية الفرعية ─────────────────────── */
const probeReport = JSON.parse(execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'tests/helpers/agent-hub-phase2-providers-probe.mts')],
    { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
));
const probeChecks = probeReport.checks;
const probeFailures = Object.entries(probeChecks).filter(([, v]) => v !== true).map(([k]) => k);

test('(1) عقد محوّل المزوّد: كل فحوصات الـprobe الـ60 تمر (fetch وهمي، بلا شبكة)', () => {
    assert.equal(probeFailures.length, 0, `فحوصات فاشلة في الـprobe: ${probeFailures.join(' | ')}`);
    assert.equal(Object.keys(probeChecks).length, 60, `عدد فحوصات الـprobe: ${Object.keys(probeChecks).length} (المتوقع 60)`);
});
test('(1) الـprobe يغطي المجموعات الأربع: تعريفات، عقد، تصنيف أخطاء، شبكة وهمية', () => {
    const names = Object.keys(probeChecks);
    for (const prefix of ['meta:', 'muse-agent:', 'openai:', 'claude:', 'validate', 'classify:', 'normalize:', 'extractUsage:', 'test(', 'listModels(', 'generate(', 'stream(']) {
        assert.ok(names.some((n) => n.startsWith(prefix)), `لا فحص يبدأ بـ ${prefix}`);
    }
});

/* ── (2) تعيين مسودة Hub إلى الخادم ───────────────────────────────── */
const goodDraft = { type: 'api', auth: 'api-key', endpoint: '', perms: { read: true, write: true, exec: false } };

test('(2) تعيين المسودات: openai/anthropic/muse إلى المزوّد الصحيح + بيانات اعتماد', () => {
    assert.equal(HUB_PROVIDER_MAP.openai, 'openai');
    assert.equal(HUB_PROVIDER_MAP.anthropic, 'claude');
    assert.equal(HUB_PROVIDER_MAP.muse, 'meta');
    assert.equal(HUB_PROVIDER_DISPLAY_NAME.muse, 'Meta Model API (Muse models)');
    for (const [hubId, provider] of [['openai', 'openai'], ['anthropic', 'claude'], ['muse', 'meta']]) {
        const r = mapHubDraftToServer({ hubIntegrationId: hubId, draft: goodDraft, secret: 'sk-test-12345678', displayName: '' });
        assert.equal(r.ok, true, `${hubId}: ${r.error || ''}`);
        assert.equal(r.payload.provider, provider);
        assert.deepEqual(r.payload.credentials, { api_key: 'sk-test-12345678' });
        assert.equal(r.payload.credentials_meta.hub_integration_id, hubId);
        assert.deepEqual(r.payload.credentials_meta.hub_perms, { read: true, write: true, exec: false });
        assert.equal(r.payload.display_name, HUB_PROVIDER_DISPLAY_NAME[hubId]);
    }
});

test('(2) تعيين المسودات: نقطة نهاية مخصصة تُمرَّر، والفارغة تُحذف', () => {
    const custom = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: { ...goodDraft, endpoint: 'https://proxy.example/v1' }, secret: 'sk-test-12345678' });
    assert.equal(custom.ok, true);
    assert.equal(custom.payload.base_url, 'https://proxy.example/v1');
    const empty = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: goodDraft, secret: 'sk-test-12345678' });
    assert.equal('base_url' in empty.payload, false);
});

test('(2) تعيين المسودات: التدوير يمرّر integration_id، والإنشاء لا يحمله', () => {
    const rot = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: goodDraft, secret: 'sk-test-ROTATED', integrationId: 'int-123' });
    assert.equal(rot.ok, true);
    assert.equal(rot.payload.integration_id, 'int-123');
    assert.deepEqual(rot.payload.credentials, { api_key: 'sk-test-ROTATED' });
    const fresh = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: goodDraft, secret: 'sk-test-12345678' });
    assert.equal('integration_id' in fresh.payload, false);
});

test('(2) تعيين المسودات: الرفض الصريح — وكيل Muse، mcp، oauth، سر فارغ، رابط سيئ', () => {
    assert.equal(isMuseAgentProduct('muse-agent'), true);
    assert.equal(isMuseAgentProduct('muse'), false);
    const museAgent = mapHubDraftToServer({ hubIntegrationId: 'muse-agent', draft: goodDraft, secret: 'sk-test-12345678' });
    assert.equal(museAgent.ok, false);
    assert.equal(museAgent.status, 400);
    assert.match(museAgent.error, /بلا واجهة برمجية عامة/);
    const unknown = mapHubDraftToServer({ hubIntegrationId: 'nope', draft: goodDraft, secret: 'sk-test-12345678' });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.status, 400);
    const mcp = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: { ...goodDraft, type: 'mcp' }, secret: 'sk-test-12345678' });
    assert.equal(mcp.ok, false);
    assert.match(mcp.error, /MCP\/CLI/);
    const oauth = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: { ...goodDraft, auth: 'oauth' }, secret: 'sk-test-12345678' });
    assert.equal(oauth.ok, false);
    assert.match(oauth.error, /مفتاح API فقط/);
    const noSecret = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: goodDraft, secret: '   ' });
    assert.equal(noSecret.ok, false);
    assert.match(noSecret.error, /مفتاح API مطلوب/);
    const badUrl = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: { ...goodDraft, endpoint: 'notaurl' }, secret: 'sk-test-12345678' });
    assert.equal(badUrl.ok, false);
    assert.match(badUrl.error, /ليست رابطًا صالحًا/);
    const ftp = mapHubDraftToServer({ hubIntegrationId: 'openai', draft: { ...goodDraft, endpoint: 'ftp://x.example' }, secret: 'sk-test-12345678' });
    assert.equal(ftp.ok, false);
});

test('(2) isSanitizedHubResponse: يكشف الحقل المشفَّر وقيمة السر، ويقبل النظيف', () => {
    assert.equal(isSanitizedHubResponse({ integration: { id: 'x', provider: 'openai', credentials_meta: { key_mask: 'sk-…5678' } }, hub: { integration_id: 'x', status: 'configured' } }, 'sk-test-12345678'), true);
    assert.equal(isSanitizedHubResponse({ integration: { credentials_encrypted: 'AAAA' } }, 'sk-test-12345678'), false);
    assert.equal(isSanitizedHubResponse({ integration: { id: 'x' }, note: 'sk-test-12345678 leaked' }, 'sk-test-12345678'), false);
    assert.equal(isSanitizedHubResponse({ error: 'فشل' }, ''), true);
    assert.equal(isSanitizedHubResponse(null, 'sk-test-12345678'), true);
});

/* ── (3) الدوال الخالصة في agent-hub.js ───────────────────────────── */
const hubFns = evalFns(read('assets/js/owner/pages/agent-hub.js'),
    ['sanitizeDraft', 'isHubServerSave', 'buildHubSaveBody', 'hasHubServerPointer', 'buildHubServerDraft', 'hubTestStatusLabel', 'readHubTestResult']);

test('(3) isHubServerSave: إلى الخادم لـ api+api-key فقط', () => {
    assert.equal(hubFns.isHubServerSave({ type: 'api', auth: 'api-key' }), true);
    assert.equal(hubFns.isHubServerSave({ type: 'api' }), true); // الافتراضيان api/api-key
    assert.equal(hubFns.isHubServerSave({}), true);
    assert.equal(hubFns.isHubServerSave({ type: 'mcp', auth: 'api-key' }), false);
    assert.equal(hubFns.isHubServerSave({ type: 'api', auth: 'oauth' }), false);
    assert.equal(hubFns.isHubServerSave({ type: 'api', auth: 'none' }), false);
    assert.equal(hubFns.isHubServerSave(null), false);
});

test('(3) buildHubSaveBody: جسم hub_save يحمل السر مرة واحدة، وبلا سر في المسودة', () => {
    const draft = { type: 'api', auth: 'api-key', endpoint: '', perms: { read: true, write: false, exec: false }, _key: 'sk-test-12345678' };
    const body = hubFns.buildHubSaveBody('openai', draft, 'sk-test-12345678');
    assert.equal(body.action, 'hub_save');
    assert.equal(body.hub_integration_id, 'openai');
    assert.equal(body.secret, 'sk-test-12345678');
    assert.equal('_key' in body.draft, false);
    assert.equal(JSON.stringify(body.draft).includes('sk-test-12345678'), false);
    assert.equal('integration_id' in body, false);
    // التدوير: مسودة بمؤشر خادم تحمل integration_id.
    const rotated = hubFns.buildHubSaveBody('openai', { ...draft, server: { integration_id: 'int-9', provider: 'openai' } }, 'sk-test-ROTATED');
    assert.equal(rotated.integration_id, 'int-9');
    assert.equal(rotated.secret, 'sk-test-ROTATED');
});

test('(3) buildHubServerDraft: مؤشر خادم بلا سر، وحالة اختبار «لم يُختبر»', () => {
    const draft = { type: 'api', auth: 'api-key', endpoint: '', perms: { read: true, write: false, exec: false }, _key: 'sk-test-12345678' };
    const saved = hubFns.buildHubServerDraft(draft, { integration_id: 'int-9', provider: 'openai' });
    assert.equal('_key' in saved, false);
    assert.equal(JSON.stringify(saved).includes('sk-test-12345678'), false);
    assert.deepEqual(saved.server, { integration_id: 'int-9', provider: 'openai', last_test_status: 'not_tested', last_tested_at: null, last_test_message: '' });
    assert.equal(hubFns.hasHubServerPointer(saved), true);
    assert.equal(hubFns.hasHubServerPointer({ type: 'api' }), false);
    assert.equal(hubFns.hasHubServerPointer({ server: { integration_id: '' } }), false);
});

test('(3) readHubTestResult: يقرأ نجاح/رسالة/زمن فقط، ويرفض الردود الغريبة', () => {
    assert.deepEqual(hubFns.readHubTestResult({ success: true, message: 'تم الاتصال بنجاح.', latency_ms: 320 }), { ok: true, message: 'تم الاتصال بنجاح.', latencyMs: 320 });
    assert.deepEqual(hubFns.readHubTestResult({ success: false, message: 'بيانات الاعتماد غير صالحة.', latency_ms: 41 }), { ok: false, message: 'بيانات الاعتماد غير صالحة.', latencyMs: 41 });
    assert.deepEqual(hubFns.readHubTestResult({ success: false }), { ok: false, message: 'فشل الاختبار.', latencyMs: null });
    assert.deepEqual(hubFns.readHubTestResult(null), { ok: false, message: 'رد غير متوقع من الخادم.', latencyMs: null });
    assert.deepEqual(hubFns.readHubTestResult('ok'), { ok: false, message: 'رد غير متوقع من الخادم.', latencyMs: null });
    // لا يمرّر حقولًا خامًا من المزوّد أبدًا — الرسالة فقط.
    const r = hubFns.readHubTestResult({ success: true, message: 'ok', raw: { secret: 'sk-test-12345678' } });
    assert.equal('raw' in r, false);
    assert.equal(hubFns.hubTestStatusLabel({ last_test_status: 'success' }), 'آخر اختبار: ناجح');
    assert.equal(hubFns.hubTestStatusLabel({ last_test_status: 'failed' }), 'آخر اختبار: فاشل');
    assert.equal(hubFns.hubTestStatusLabel(null), 'لم يُختبر بعد');
});

/* ── (4) فحوصات سلكية ثابتة ───────────────────────────────────────── */
test('(4) الخادم: hub_save موجود في الإجراءات، ويستخدم decideCreate/canModify', () => {
    const src = read('supabase/functions/manage-external-integration/index.ts');
    assert.match(src, /action\?: "create" \| "update" \| "delete" \| "hub_save"/);
    assert.match(src, /\["create", "update", "delete", "hub_save"\]\.includes\(action\)/);
    assert.match(src, /if \(action === "hub_save"\) \{/);
    const hubBlock = src.slice(src.indexOf('if (action === "hub_save")'), src.indexOf('if (action === "delete")'));
    assert.match(hubBlock, /mapHubDraftToServer\(/);
    assert.match(hubBlock, /decideCreate\(\{ isAdmin, callerId, requestedScope: "platform" \}\)/);
    assert.match(hubBlock, /canModify\(\{ isAdmin, callerId, row: existing \}\)/);
    assert.match(hubBlock, /existing\.provider !== payload\.provider/); // رفض تغيير المزوّد
    assert.match(hubBlock, /await encryptJson\(payload\.credentials\)/);
    assert.match(hubBlock, /status: "configured"/);
    // الرد لا يحمل السر المشفَّر: RETURN_COLUMNS بلا credentials_encrypted.
    const cols = src.slice(src.indexOf('const RETURN_COLUMNS'), src.indexOf('";', src.indexOf('const RETURN_COLUMNS')) + 1);
    assert.doesNotMatch(cols, /credentials_encrypted/);
    assert.doesNotMatch(hubBlock, /console\.log|console\.error/);
});

test('(4) الخادم: ai-gateway/test يفوّض إلى testProviderConnection ويعيد failure_code', () => {
    const src = read('supabase/functions/ai-gateway/index.ts');
    assert.match(src, /outcome = await testProviderConnection\(/);
    assert.match(src, /failure_code: outcome\.failureCode \|\| null/);
    assert.match(src, /import \{[^}]*testProviderConnection[^}]*\} from "\.\/providers\.ts"/);
});

test('(4) الواجهة: الاختبار عبر ai-gateway فقط — لا test-integration-connection ولا test_connection كمزوّد', () => {
    const src = read('assets/js/owner/pages/agent-hub.js');
    assert.doesNotMatch(src, /test-integration-connection/);
    const fn = extractFunction(src, 'testHubIntegration');
    assert.match(fn, /supabase\.functions\.invoke\('ai-gateway', \{ body: \{ action: 'test', integration_id \} \}\)/);
    assert.match(fn, /readHubTestResult\(data\)/);
    assert.doesNotMatch(fn, /test_connection/);
    const saver = src.slice(src.indexOf('async function saveWizardToServer'), src.indexOf('function openIntegrationWizard'));
    assert.match(saver, /supabase\.functions\.invoke\('manage-external-integration', \{/);
    assert.match(saver, /body: buildHubSaveBody\(integrationId, draft, secret\)/);
    assert.match(saver, /draft\._key = '';/);
});

test('(4) providers.ts: الواجهة الثمانية + ثوابت Meta + بلا توجيه مزوّد مُصلَّب', () => {
    const src = read('supabase/functions/ai-gateway/providers.ts');
    for (const m of ['initialize', 'validateConfiguration', 'testConnection', 'listModels', 'generate', 'stream', 'normalizeError', 'extractUsage']) {
        assert.match(src, new RegExp(`\\b${m}\\b`), `الطريقة ${m} غائبة من providers.ts`);
    }
    assert.match(src, /export const META_BASE_URL = "https:\/\/api\.meta\.ai\/v1"/);
    assert.match(src, /export const META_DEFAULT_MODEL = "muse-spark-1\.3"/);
    assert.match(src, /status: "unsupported"/);
    // التوجيه عبر طبقة البروتوكول لا عبر if على اسم المزوّد.
    assert.match(src, /const protocolAdapter: ProtocolAdapter = resolveProtocolAdapter\(protocol\)/);
    assert.doesNotMatch(src, /providerId === "openai" && /);
});

test('(4) الهجرة 165: صف meta فقط، ON CONFLICT DO NOTHING، بلا تطبيق حي', () => {
    const sql = read('migrations/165_agent_hub_meta_provider.sql');
    assert.match(sql, /INSERT INTO (public\.)?ai_provider_catalog/);
    assert.match(sql, /'meta'/);
    assert.match(sql, /muse-spark-1\.3/);
    assert.match(sql, /ON CONFLICT \(id\) DO NOTHING/);
    assert.doesNotMatch(sql, /INSERT INTO supabase_migrations/); // التسجيل يدوي بعد التطبيق الحي
});
