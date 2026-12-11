/** اتصال hub-agent-runtime: مهلة + إعادة محاولة للقراءة فقط + CORS/D-11. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pageJs = read('assets/js/owner/pages/agent-hub.js');
const indexTs = read('supabase/functions/hub-agent-runtime/index.ts');

function extractHelpers() {
    const start = pageJs.indexOf('const HUB_READ_ACTIONS');
    const end = pageJs.indexOf('async function callHubRuntime');
    assert.ok(start !== -1 && end > start, 'helpers missing');
    return new Function(`${pageJs.slice(start, end)}; return { isHubReadAction, hubRuntimeTimeoutMs };`)();
}
const { isHubReadAction, hubRuntimeTimeoutMs } = extractHelpers();

test('read actions are retryable, writes are not', () => {
    for (const a of ['list_tasks','get_task','hermes_status','list_activity','memory_list','get_usage','list_integrations'])
        assert.equal(isHubReadAction(a), true, a);
    for (const a of ['create_task','execute','run_strategy','send_message','decide_approval','create_session','dispatch_claim','memory_create','rename_agent',''])
        assert.equal(isHubReadAction(a), false, a);
});
test('client timeouts: execute longest, reads shortest', () => {
    assert.equal(hubRuntimeTimeoutMs('execute'), 170000);
    assert.equal(hubRuntimeTimeoutMs('list_tasks'), 30000);
    assert.equal(hubRuntimeTimeoutMs('create_task'), 60000);
});
test('callHubRuntime aborts, retries reads only, refreshes once on 401', () => {
    const fn = pageJs.slice(pageJs.indexOf('async function callHubRuntime'), pageJs.indexOf('function runtimeErrorNote'));
    assert.match(fn, /AbortController/);
    assert.match(fn, /const maxAttempts = readOnly \? 3 : 1;/);
    assert.match(fn, /res\.status === 401 && !refreshed/);
    assert.match(fn, /refreshSession\(\)/);
    assert.match(fn, /"x-request-id"/);
});
test('server CORS allows x-request-id and caches preflight', () => {
    assert.match(indexTs, /Access-Control-Allow-Headers": "[^"]*x-request-id/);
    assert.match(indexTs, /"Access-Control-Max-Age": "86400"/);
    assert.match(indexTs, /req\.method === "OPTIONS"/);
});
test('server never trusts body.user_id (D-11 parity with live v10)', () => {
    assert.ok(!indexTs.includes('body.user_id'));
    assert.match(indexTs, /internal: true, userId: null, isAdmin: false/);
    assert.ok(!/isAdmin: true/.test(indexTs));
});
