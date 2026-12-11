/**
 * عقد ترحيلات تخصيص هوية الشركة — المرحلتان 0 و1 (CONTRACT-P0P1.md + DESIGN §4).
 * اختبارات ثابتة/عقدية: تقرأ ملفات الترحيل عند التشغيل وتفشل بوضوح إن غابت.
 * لا تثبت سلوك قاعدة حية — ذلك يحتاج تشغيل SQL على قاعدة محلية/حية.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const MIG_DIR = new URL('../migrations/', import.meta.url);
const names = existsSync(MIG_DIR) ? readdirSync(MIG_DIR) : [];
const find = (re) => names.filter((n) => re.test(n)).sort();
const readMig = (n) => readFileSync(new URL(n, MIG_DIR), 'utf8');

const up181 = find(/^181_.*(?<!\.down)\.sql$/);
const up182 = find(/^182_.*(?<!\.down)\.sql$/);
const down181 = find(/^181_.*\.down\.sql$/);
const down182 = find(/^182_.*\.down\.sql$/);
const sql181 = up181.map(readMig).join('\n');
const sql182 = up182.map(readMig).join('\n');
const sql = `${sql181}\n${sql182}`;
const low = sql.toLowerCase();

/** نافذة نص حول كل ظهور لعبارة، للتحقق من ارتباط قيمتين في نفس الإدخال/القيد. */
function windows(haystack, needle, radius = 500) {
  const out = [];
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    out.push(haystack.slice(Math.max(0, i - radius), i + needle.length + radius));
    i = haystack.indexOf(needle, i + needle.length);
  }
  return out;
}
const near = (needle, re, radius) => windows(low, needle.toLowerCase(), radius).some((w) => re.test(w));

test('migrations 181 and 182 exist, each with a down migration', () => {
  assert.equal(up181.length, 1, `expected exactly one migrations/181_*.sql, found: ${up181.join(', ') || 'none'}`);
  assert.equal(up182.length, 1, `expected exactly one migrations/182_*.sql, found: ${up182.join(', ') || 'none'}`);
  assert.equal(down181.length, 1, `expected exactly one migrations/181_*.down.sql, found: ${down181.join(', ') || 'none'}`);
  assert.equal(down182.length, 1, `expected exactly one migrations/182_*.down.sql, found: ${down182.join(', ') || 'none'}`);
});

test('down migrations actually undo customization objects', () => {
  for (const [label, files] of [['181 down', down181], ['182 down', down182]]) {
    assert.ok(files.length, `${label} missing`);
    const body = files.map(readMig).join('\n').toLowerCase();
    assert.match(body, /customization/, `${label} must reference customization objects`);
    assert.match(
      body,
      /drop\s+(table|function|trigger|policy|type|index)|delete\s+from\s+(public\.)?central_/,
      `${label} must drop/delete what its up migration created`,
    );
  }
});

test('core customization tables are created (DESIGN §4.1)', () => {
  const created = [...low.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)/g)].map((m) => m[1]);
  for (const t of [
    'company_customization_state',
    'company_customization_drafts',
    'company_customization_versions',
    'company_customization_approval_requests',
    'company_customization_publish_operations',
    'company_customization_rollback_operations',
    'company_customization_audit',
  ]) {
    assert.ok(created.includes(t), `missing table ${t}; created: ${created.join(', ') || 'none'}`);
  }
  assert.ok(
    created.some((t) => /customization.*role|role.*customization/.test(t)),
    `missing a customization role-assignments table; created: ${created.join(', ') || 'none'}`,
  );
});

test('RLS is enabled on every new customization table, with no anon policy', () => {
  const created = [...new Set(
    [...low.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?(company_customization_[a-z0-9_]+)/g)].map((m) => m[1]),
  )];
  assert.ok(created.length >= 7, `expected >=7 customization tables, found ${created.length}: ${created.join(', ')}`);
  for (const t of created) {
    assert.match(
      low,
      new RegExp(`alter\\s+table\\s+(?:only\\s+)?(?:public\\.)?${t}\\s+enable\\s+row\\s+level\\s+security`),
      `RLS not enabled on ${t}`,
    );
  }
  // anon بلا سياسات على جداول التخصيص (DESIGN §4.1)
  assert.doesNotMatch(
    low,
    /create\s+policy[^;]*on\s+(?:public\.)?company_customization_[a-z0-9_]+[^;]*\bto\s+anon\b/,
    'anon must have no policy on customization tables',
  );
  assert.doesNotMatch(
    low,
    /grant\s+[^;]*\bon\s+(?:table\s+)?(?:public\.)?company_customization_[a-z0-9_]+\s+to\s+anon\b/,
    'anon must have no table grant on customization tables',
  );
});

test('publish (6) and rollback (5) state values exist literally in the migrations', () => {
  for (const s of [
    'unpublished', 'ready', 'publishing', 'published', 'publish_failed', 'partially_published',
    'rollback_requested', 'awaiting_rollback_approval', 'rolling_back', 'rollback_succeeded', 'rollback_failed',
  ]) {
    assert.ok(low.includes(`'${s}'`), `state value '${s}' missing from migrations 181/182`);
  }
});

test('self-approval is blocked in SQL (constraint, trigger, or decide RPC)', () => {
  const decider = '(?:decided_by|reviewer_id|approver_id|approved_by|decider_id)';
  const author = '(?:submitted_by|author_id|created_by|requested_by|requester_id)';
  const patterns = [
    // قيد CHECK: المقرِّر <> المؤلّف/المرسِل (بأي ترتيب)
    new RegExp(`check\\s*\\([^)]*${decider}[^)]*<>[^)]*${author}`),
    new RegExp(`check\\s*\\([^)]*${author}[^)]*<>[^)]*${decider}`),
    // trigger/RPC: مقارنة auth.uid() أو NEW.decided_by بالمؤلّف ثم raise
    new RegExp(`(?:auth\\.uid\\(\\)|new\\.${decider}|p_decider)[\\s\\S]{0,300}?${author}[\\s\\S]{0,300}?raise\\s+exception`),
    new RegExp(`${author}[\\s\\S]{0,300}?(?:auth\\.uid\\(\\)|new\\.${decider})[\\s\\S]{0,300}?raise\\s+exception`),
    // صياغة صريحة لمنع الاعتماد الذاتي مع raise
    /(?:self[_ -]?approval|اعتماد ذاتي|لا يمكن[^;]{0,80}اعتماد[^;]{0,40}(?:نفسه|ذاتي))[\s\S]{0,300}?raise\s+exception/,
  ];
  assert.ok(
    patterns.some((re) => re.test(low)),
    'no SQL guard found preventing the author/submitter from approving their own version ' +
      '(expected a CHECK decider<>author, a trigger, or a decide RPC comparing auth.uid() to submitted_by/author and raising)',
  );
});

test('rollback approval is also not self-service in SQL', () => {
  // طلب الاسترجاع يُعتمد من غير الطالب (DESIGN §4.4)
  const patterns = [
    /rollback[\s\S]{0,1200}?(?:requested_by|requester_id)[\s\S]{0,400}?(?:<>|raise\s+exception)/,
    /(?:requested_by|requester_id)[\s\S]{0,400}?(?:<>|raise\s+exception)[\s\S]{0,1200}?rollback/,
  ];
  assert.ok(
    patterns.some((re) => re.test(low)),
    'no SQL guard found preventing the rollback requester from approving their own rollback request',
  );
});

test('auth.modify operation is seeded forbidden (never convertible by approval)', () => {
  assert.ok(low.includes('auth.modify'), "operation key 'auth.modify' missing from migrations 181/182");
  assert.ok(
    near('auth.modify', /'forbidden'/, 600),
    "'auth.modify' must be seeded with sensitivity/default_approval 'forbidden' in the same catalog entry",
  );
});

test("customization product is registered with enforcement_mode 'enforce'", () => {
  assert.ok(
    near("'customization'", /'enforce'/, 600) ||
      /update\s+(?:public\.)?central_products[\s\S]{0,300}?enforcement_mode\s*=\s*'enforce'[\s\S]{0,300}?product_id\s*=\s*'customization'/.test(low) ||
      /update\s+(?:public\.)?central_products[\s\S]{0,300}?product_id\s*=\s*'customization'[\s\S]{0,300}?enforcement_mode\s*=\s*'enforce'/.test(low),
    "central_products must contain product 'customization' with enforcement_mode 'enforce' (not monitor)",
  );
});

test('JSON v1 schema bounds and strict hex colors are enforced in SQL', () => {
  // حدود النصوص مرتبطة بحقولها
  assert.ok(near('display_name', /\b80\b/, 400), 'display_name limit 80 not enforced near the field in SQL');
  assert.ok(near('welcome_title', /\b120\b/, 400), 'welcome_title limit 120 not enforced near the field in SQL');
  assert.ok(near('welcome_text', /\b500\b/, 400), 'welcome_text limit 500 not enforced near the field in SQL');
  // ألوان hex صارمة #rrggbb
  assert.match(
    sql,
    /#\[0-9a-fA-F\]\{6\}|\^#\[0-9a-f\]\{6\}\$|#\[0-9a-f\]\{6\}/i,
    'strict #rrggbb hex validation regex missing in SQL',
  );
  assert.ok(near('primary', /#\[0-9a-f/i, 600) || near('tokens', /#\[0-9a-f/i, 600),
    'hex validation must apply to tokens.primary/accent');
  // schema_version = 1
  assert.match(low, /schema_version[\s\S]{0,120}?(?:=\s*1\b|in\s*\(\s*1\s*\))/, 'schema_version must be pinned to 1 in SQL');
  // وثيقة ≤ 256KiB
  assert.match(low, /262144|256\s*\*\s*1024/, 'document size cap 256KiB (262144) missing in SQL');
});

test('contrast guard >= 3.0 against white is enforced at submit in SQL', () => {
  assert.match(
    low,
    /contrast|تباين|luminance/,
    'no contrast/luminance guard found in SQL (contract: primary/accent vs white >= 3.0 at submit)',
  );
  assert.ok(near('contrast', /\b3(?:\.0)?\b/, 500) || near('luminance', /\b3(?:\.0)?\b/, 500),
    'contrast threshold 3.0 not found near the contrast guard');
});

test('audit table is append-only (no update/delete for app roles, guard present)', () => {
  const audit = 'company_customization_audit';
  assert.ok(low.includes(audit), `${audit} missing`);
  const revoke = new RegExp(`revoke\\s+[^;]*\\b(?:update|delete)\\b[^;]*on\\s+(?:table\\s+)?(?:public\\.)?${audit}`);
  const triggerGuard = new RegExp(
    `create\\s+trigger[^;]*on\\s+(?:public\\.)?${audit}[^;]*?(?:update|delete)`,
  );
  assert.ok(
    revoke.test(low) || triggerGuard.test(low),
    'audit append-only needs REVOKE UPDATE/DELETE and/or a trigger blocking UPDATE/DELETE on company_customization_audit',
  );
  assert.doesNotMatch(
    low,
    new RegExp(`grant\\s+[^;]*\\b(?:update|delete|all)\\b[^;]*on\\s+(?:table\\s+)?(?:public\\.)?${audit}\\s+to\\s+(?:authenticated|anon|public)\\b`),
    'UPDATE/DELETE/ALL must not be granted on the audit table to authenticated/anon/public',
  );
  assert.doesNotMatch(
    low,
    new RegExp(`create\\s+policy[^;]*on\\s+(?:public\\.)?${audit}[^;]*for\\s+(?:update|delete|all)\\b`),
    'no UPDATE/DELETE/ALL policy may exist on the audit table',
  );
});

test('contract RPCs exist as security definer functions gated by central_authorize', () => {
  const rpcs = [
    'customization_get_state', 'customization_draft_save', 'customization_draft_delete',
    'customization_review_submit', 'customization_review_decide', 'customization_publish',
    'customization_publish_complete', 'customization_rollback_request',
    'customization_rollback_decide', 'customization_rollback_execute',
    'customization_roles_assign', 'customization_roles_revoke', 'customization_audit_list',
    'customization_resolve_tenant', 'customization_public_branding',
  ];
  for (const fn of rpcs) {
    assert.match(
      low,
      new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+(?:public\\.)?${fn}\\s*\\(`),
      `RPC ${fn} not created in migrations 181/182`,
    );
  }
  assert.match(low, /security\s+definer/, 'RPCs must be security definer');
  assert.match(low, /central_authorize/, 'RPCs must check central_authorize');
});

test('approval requests expire after 72 hours and publish/rollback are idempotent', () => {
  assert.match(low, /72\s*hours|interval\s*'72|72\s*\*\s*interval/, 'approval expiry of 72 hours missing in SQL');
  assert.match(low, /idempotency_key/, 'idempotency_key missing in SQL');
  assert.match(
    low,
    /unique[^;]{0,200}idempotency|idempotency[^;]{0,200}unique/,
    'idempotency_key must be uniqueness-constrained',
  );
});

test('no free HTML/CSS/JS fields in the customization schema', () => {
  assert.doesNotMatch(
    low,
    /\b(?:custom_html|custom_css|custom_js|raw_html|html_content|css_content|js_content|script_content)\b/,
    'free HTML/CSS/JS storage is forbidden by the contract',
  );
});
