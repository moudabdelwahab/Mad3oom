// Static tests for the Aqar button → auto-reply path via the proxy
// (items 25/26/28 + template-contract item 13, Mad3oom side).
//
// The flow engine (wf-executor) and the proxy import jsr:/https:
// specifiers Node cannot resolve, so they are asserted against their
// source rather than executed — same pattern as remediation-static.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

// الكود التنفيذي بلا تعليقات: التعليقات تذكر أسماء محظورة بالشرح
// (مثل national_id) فلا تُفحص هنا.
const codeOnly = (src) =>
  src
    .split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
    .join('\n');

const WF = 'supabase/functions/wf-executor/index.ts';
const PROXY = 'supabase/functions/aqar-admin-proxy/index.ts';
const FLOW = 'supabase/functions/aqar-admin-proxy/_shared/aqar-flow.ts';
const PURE = 'supabase/functions/aqar-admin-proxy/_shared/pure.ts';
const MIG = 'migrations/163_aqar_flow_template_buttons.sql';

// ── (25) عقدة البروكسي في المنفّذ ───────────────────────────────────────
test('wf-executor: عقدة aqar_proxy_call مسجلة كـ action ولها handler', () => {
  const src = read(WF);
  assert.match(src, /"action\.aqar_proxy_call": \{ category: "action", run: h_aqar_proxy_call \}/);
  assert.match(src, /async function h_aqar_proxy_call/);
});

test('wf-executor: عقدة api_request العامة تبقى بلا handler ولا تُعاد', () => {
  const src = read(WF);
  assert.match(src, /"action\.api_request": \{ category: "api" \}/);
  assert.doesNotMatch(src, /"action\.api_request": \{[^}]*run:/);
  assert.doesNotMatch(src, /h_api_request/);
});

test('wf-executor: فعلا البروكسي فقط — لا فعل حر ولا رابط خارجي', () => {
  const src = read(WF);
  const handler = src.slice(src.indexOf('async function h_aqar_proxy_call'), src.indexOf('const NODE_REGISTRY'));
  assert.match(handler, /proxyAction !== "payment_report" && proxyAction !== "rent_status"/);
  assert.match(handler, /\/functions\/v1\/aqar-admin-proxy/);
  assert.doesNotMatch(handler, /external_integration|aqar-api|AQAR_URL/);
});

test('wf-executor: JWT المنادي يُمرَّر للبروكسي، والتشغيل الداخلي يفشل مغلقًا', () => {
  const src = read(WF);
  assert.match(src, /token: string \| null/);
  assert.match(src, /callerJwt: string \| null/);
  assert.match(src, /Authorization: ctx\.callerJwt/);
  assert.match(src, /يتطلب تشغيلًا بجلسة موظف مدعوم \(JWT\)/);
  assert.match(src, /executeRun\(\n?\s+db, workflow_id \|\| null, workflow_version_id \|\| null, workflow_version_number \?\? null,\n?\s+definition, trigger_payload \|\| \{\}, auth\.userId, !!dry_run, auth\.token \?\? null/);
});

// ── (25/26) فعلا البروكسي ──────────────────────────────────────────────
test('proxy: فعلا payment_report و rent_status مسجلان ومحروسان', () => {
  const src = read(PROXY);
  assert.match(src, /'payment_report',\n\s+'rent_status',/);
  // البوابة في main تقبل خيارًا ثالثًا (البند 30، الجولة 2: mainAdminOnly
  // للتزويد/الإبطال) — الفعلان هنا يمران من البوابة نفسها قبل التوزيع.
  assert.match(src, /requireMad3oomAdmin\(req, action(, \{[^}]*\})?\)/);
  assert.match(src, /reportPaymentFromButton\(/);
  assert.match(src, /rentStatusForOwner\(/);
  assert.match(src, /aqar\.flow\.payment_reported/);
  assert.match(src, /aqar\.flow\.rent_status_read/);
});

test('proxy flow: البلاغ detected فقط — لا تأكيد ولا مساس بحالة الإيجار', () => {
  const src = read(FLOW);
  assert.match(src, /status: 'detected',/);
  assert.match(src, /requires_owner_confirmation: true/);
  assert.match(src, /dedupeKey = `whatsapp:\$\{reference\}`/);
  assert.match(src, /dedupe_key: dedupeKey/);
  assert.match(src, /duplicate: true/);
  const code = codeOnly(src);
  assert.doesNotMatch(code, /confirmed_at:/);
  assert.doesNotMatch(code, /rent_status: 'paid'/);
});

test('proxy flow: حلّ الحمولة من صف outbox — هاتف الحمولة أو كيان المستأجر', () => {
  const src = read(FLOW);
  assert.match(src, /parseButtonPayload\(buttonPayload\)/);
  assert.match(src, /parsed\.kind !== 'PAY_CONFIRM'/);
  assert.match(src, /from\('automation_outbox'\)/);
  assert.match(src, /payload\.tenant_phone/);
  assert.match(src, /entity_type\) === 'tenant'/);
  assert.match(src, /unresolvable_outbox/);
});

test('proxy flow: لا national_id ولا هاتف كامل ولا حمولة خام تخرج', () => {
  const src = read(FLOW);
  const code = codeOnly(src);
  assert.doesNotMatch(code, /national_id/);
  assert.match(src, /phone_masked: maskPhone\(tenant\.phone\)/);
  // لا يُرجَع كائن الحمولة: كل return يبني حقولًا مقنَّعة صراحةً.
  assert.doesNotMatch(code, /return \{[^}]*\bpayload\b/);
});

test('proxy pure: حلّ الحمولة والمطابقة على آخر 8 أرقام وملخص الإيجار', () => {
  const src = read(PURE);
  assert.match(src, /export function parseButtonPayload/);
  assert.match(src, /export function normalizePhone/);
  assert.match(src, /export function phonesMatchLast8/);
  assert.match(src, /export function buildRentSummary/);
  assert.match(src, /مسدَّد بالكامل\. شكرًا لالتزامك\./);
});

test('proxy: لا سرّ عقار في الملفات — المفتاح خادمي بالاسم فقط', () => {
  for (const p of [PROXY, FLOW, PURE]) {
    const src = read(p);
    assert.doesNotMatch(src, /AQAR_SERVICE_ROLE_KEY['"]?\s*[:=]\s*['"][^'"]+['"]/);
    assert.doesNotMatch(src, /eyJ[A-Za-z0-9_-]{20,}/);
  }
  // اسم المتغير يُقرأ من البيئة في البوابة فقط — لا قيمة في أي ملف.
  assert.match(read('supabase/functions/aqar-admin-proxy/_shared/guard.ts'), /Deno\.env\.get\('AQAR_SERVICE_ROLE_KEY'\)/);
  assert.doesNotMatch(codeOnly(read(PROXY)), /external_integration/);
});

// ── (28) نافذة الـ 24 ساعة ────────────────────────────────────────────
test('wf-executor: فحص النافذة قبل أي نص حر — تخطٍّ مسجل أو قالب بديل', () => {
  const src = read(WF);
  assert.match(src, /async function isMessagingWindowOpen/);
  assert.match(src, /\.eq\("direction", "inbound"\)/);
  assert.match(src, /Date\.now\(\) - t < 24 \* 60 \* 60 \* 1000/);
  assert.match(src, /skipped: "window_closed"/);
  assert.match(src, /skipped: "window_closed_131047"/);
  assert.match(src, /131047/);
  assert.match(src, /fallbackTemplateUsed/);
  assert.match(src, /"whatsapp\.skipped": sent\.skipped/);
});

test('wf-executor: لا خطأ 131047 خام يصل إلى التشغيل', () => {
  const src = read(WF);
  // داخل فرع !res.ok: فحص 131047 أولًا، ويُرجَع تخطٍّ مسجل أو قالب
  // بديل — والرمي العام يأتي بعده فقط للأخطاء الأخرى.
  assert.match(
    src,
    /if \(code === 131047 \|\| code === "131047"\) \{[\s\S]*?skipped: "window_closed_131047"[\s\S]*?\}\n\s+throw new Error\(`فشل إرسال واتساب/,
  );
});

test('wf-executor: استطلاع الرضا لا يسجل نشاطًا كاذبًا عند التخطي', () => {
  const src = read(WF);
  assert.match(src, /if \(sent\.skipped\) \{\n\s+return \{ output: \{ "whatsapp\.skipped": sent\.skipped \} \};\n\s+\}/);
});

// ── (13) عقد القوالب — جانب مدعوم ─────────────────────────────────────
test('migration 163: عمود buttons + حارس payment_url + تحقق الأزرار', () => {
  const sql = read(MIG);
  assert.match(sql, /add column if not exists buttons jsonb not null default '\[\]'::jsonb/);
  assert.match(sql, /integration_template_validate_buttons/);
  assert.match(sql, /payment_url ممنوع في variable_map/);
  assert.match(sql, /jsonb_array_length\(p_buttons\) > 3/);
  assert.match(sql, /left\(v_url, 8\) <> 'https:\/\/'/);
});

test('migration 163: الدوال الثلاث تُدوَّن حرفيًا مع buttons وتُعاد منحها', () => {
  const sql = read(MIG);
  for (const fn of ['integration_template_upsert', 'integration_templates_for_client', 'integration_template_resolve']) {
    assert.match(sql, new RegExp(`drop function if exists public\\.${fn}`));
    assert.match(sql, new RegExp(`create function public\\.${fn}`));
    assert.match(sql, new RegExp(`grant execute on function public\\.${fn}`));
  }
  assert.match(sql, /p_buttons jsonb default '\[\]'::jsonb/);
  assert.match(sql, /buttons jsonb\n\)/);
  assert.match(sql, /v_tpl\.buttons/);
});

test('migration 163: صف عقدة aqar_proxy_call + حقلا قالب البديل', () => {
  const sql = read(MIG);
  assert.match(sql, /'action\.aqar_proxy_call'/);
  assert.match(sql, /"proxy_action", "type": "select"/);
  assert.match(sql, /"aqar\.reply_text"/);
  assert.match(sql, /fallback_template/);
  assert.match(sql, /fallback_template_language/);
  assert.match(sql, /is_active = true/);
  assert.ok(existsSync(path.join(ROOT, 'migrations/_rollback/163_aqar_flow_template_buttons.down.sql')));
  const down = read('migrations/_rollback/163_aqar_flow_template_buttons.down.sql');
  assert.match(down, /delete from public\.wf_node_types where key = 'action\.aqar_proxy_call'/);
  assert.match(down, /drop column if exists buttons/);
});

test('migration 163: لا سرّ ولا external_integration في الترحيل', () => {
  const sql = read(MIG);
  assert.doesNotMatch(sql, /external_integration/i);
  assert.doesNotMatch(sql, /AQAR_SERVICE_ROLE_KEY\s*=/);
});
