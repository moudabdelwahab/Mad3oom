/**
 * agent-hub-hybrid-phase1.test.mjs — فحص ثابت (بلا شبكة، بلا DB) لمطابقة
 * ملفات Phase 1 للتصميم المعتمد (HYBRID_SUB_AGENTS_DESIGN_FINAL.md).
 *
 * ما يثبته: وجود الملفات + أسماؤها + محتواها الأساسي (الجداول، الدالة،
 * الـ trigger، الفهارس الجزئية، سياسات RLS، الـ12 صلاحية، ملفات التراجع)
 * + حدود النطاق المجمد (§19): بلا 172+ (170 صارت ترحيل حذف مفاتيح API
 * المعتمد، و171 صارت ترحيل لوحة حالة المالك الحيّة — كلاهما خارج Hybrid)، بلا تعديل ai_agents، بلا
 * Edge Functions/runtime/cron، بلا حذف سجلات مكررة، بلا تنفيذ أدوات.
 *
 * لا يغني عن الاختبارات التنفيذية (tests/sql/hybrid-phase1-*.test.sql
 * عبر tests/hybrid-phase1-local-db.sh) — بل يسبقها كفحص سريع.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

const M168 = 'migrations/168_agent_relationships.sql';
const M169 = 'migrations/169_agent_permissions.sql';
const R168 = 'migrations/_rollback/168_agent_relationships.down.sql';
const R169 = 'migrations/_rollback/169_agent_permissions.down.sql';

const PERMISSIONS_12 = [
  'agent.create_child', 'agent.read_child', 'agent.update_child',
  'agent.pause_child', 'agent.delete_child', 'agent.delegate',
  'agent.receive_delegation', 'agent.communicate',
  'agent.access_memory', 'agent.access_conversations',
  'agent.use_tools', 'agent.manage_budget',
];

test('Phase 1: migration + rollback files exist (repo naming NNN_name.sql)', () => {
  for (const f of [M168, M169, R168, R169]) assert.ok(exists(f), `missing ${f}`);
  // النطاق المجمّد لـ Phase 1 كان «بلا 170+»؛ 170 صارت ترحيل حذف مفاتيح API
  // المعتمد (خارج Hybrid)، و171 صارت ترحيل لوحة حالة المالك الحيّة
  // المعتمد (خارج Hybrid أيضًا) — فالحدّ الآن 172+. و174 ترحيل إحصاءات
  // الإدارة المعتمد (fix-dashboards-audit-1، المسار C — خارج Hybrid
  // أيضًا)، فالحدّ الآن 175+. و175 ترحيل محفظة المكافآت و176 ترحيل
  // إدارة مكافآت المالك المعتمدان (fix-dashboards-audit-1، المساران D وE
  // — خارج Hybrid أيضًا)، فالحدّ الآن 177+. و177–179 ترحيلات الحوكمة
  // المركزية المعتمدة (Central Access & Governance — خارج Hybrid أيضًا)،
  // فالحدّ الآن 180+. و180 ترحيل إغناء قراءات الحوكمة المعتمد
  // (إصلاح إنشاء التفويض 2026-12-11 — خارج Hybrid أيضًا)، فالحدّ الآن 181+.
  const migs = fs.readdirSync(path.join(ROOT, 'migrations'));
  assert.ok(!migs.some((m) => /^18[1-9]_/.test(m)), '181+ migration present');
});

test('168: relationships table is the single source of truth (§2.2, decision 5)', () => {
  const sql = read(M168);
  assert.match(sql, /create table if not exists public\.ai_agent_relationships/);
  assert.match(sql, /relationship_type text not null default 'independent'/);
  assert.match(sql, /check \(status in \('active', 'paused', 'suspended', 'ended'\)\)/);
  assert.match(sql, /unique \(parent_agent_id, child_agent_id\)/);
  assert.match(sql, /check \(parent_agent_id <> child_agent_id\)/);
  assert.match(sql, /idx_rel_one_active_parent/);
  assert.match(sql, /where status = 'active'/);
  assert.match(sql, /prevent_agent_cycle\(\)/);
  assert.match(sql, /trg_prevent_agent_cycle/);
  assert.match(sql, /before insert or update of parent_agent_id, child_agent_id, status/);
  // بلا عمود مرآة: لا ALTER على ai_agents إطلاقًا.
  assert.doesNotMatch(sql, /alter table public\.ai_agents/i);
});

test('168: team settings carry the caps (F1) + worker limit (D11)', () => {
  const sql = read(M168);
  assert.match(sql, /create table if not exists public\.ai_agent_team_settings/);
  assert.match(sql, /max_children integer check \(max_children is null or max_children between 1 and 10\)/);
  assert.match(sql, /direct_create_allowed boolean not null default false/);
  assert.match(sql, /max_concurrent_workers integer not null default 5 check \(max_concurrent_workers between 1 and 10\)/);
  assert.match(sql, /ai_session_participants_role_check/);
  assert.match(sql, /check \(role in \('participant', 'child', 'invitee', 'coordinator'\)\)/);
});

test('168: role CHECK covers every role the runtime writes (coordinator fix)', () => {
  const sql168 = read(M168);
  const handlers = read('supabase/functions/hub-agent-runtime/handlers.js');
  // الـ runtime يكتب دورين فقط في ai_session_participants: coordinator
  // (المنسّق — agent_key='orchestrator') و participant (الوكلاء).
  assert.match(handlers, /role: "coordinator"/);
  assert.match(handlers, /role: "participant"/);
  assert.match(sql168, /'coordinator'/);
  // القائمة الأربع كاملة — بلا coordinator كانت سترفض صفين حيّين.
  for (const r of ['participant', 'child', 'invitee', 'coordinator']) {
    assert.ok(sql168.includes(`'${r}'`), `role ${r} missing from CHECK`);
  }
  // البذر قبل 168 موصّل في المشغّل بين 167 و168.
  assert.ok(exists('tests/sql/hybrid-phase1-seed-participants.sql'), 'missing seed file');
  const runner = read('tests/hybrid-phase1-local-db.sh');
  const i167 = runner.indexOf('migration-167');
  const iSeed = runner.indexOf('seed-participants');
  const i168 = runner.indexOf('migration-168');
  assert.ok(i167 > -1 && iSeed > -1 && i168 > -1, 'seed wiring missing in runner');
  assert.ok(i167 < iSeed && iSeed < i168, 'seed must run after 167 and before 168');
  assert.match(runner, /reapply-coordinator verified/);
});

test('168: FK delete semantics — nullable + SET NULL + end-orphan trigger (blocker 1)', () => {
  const sql = read(M168);
  assert.match(sql, /parent_agent_id uuid references public\.ai_agents\(id\) on delete set null/);
  assert.match(sql, /child_agent_id uuid references public\.ai_agents\(id\) on delete set null/);
  assert.doesNotMatch(sql, /parent_agent_id uuid not null/);
  assert.doesNotMatch(sql, /child_agent_id uuid not null/);
  assert.match(sql, /trg_end_orphaned_relationship/);
  assert.match(sql, /end_orphaned_relationship\(\)/);
  assert.match(sql, /parent_deleted/);
  assert.match(sql, /child_deleted/);
  // التراجع يسقط الـ trigger والدالة الجديدين.
  const r168 = read(R168);
  assert.match(r168, /drop trigger if exists trg_end_orphaned_relationship/);
  assert.match(r168, /drop function if exists public\.end_orphaned_relationship\(\)/);
});

test('168: cycle guard serializes concurrent writers — advisory lock (blocker 2)', () => {
  const sql = read(M168);
  assert.match(sql, /pg_advisory_xact_lock\(168, 1\)/);
  assert.ok(exists('tests/hybrid-phase1-concurrency.sh'), 'missing concurrency test');
  const runner = read('tests/hybrid-phase1-local-db.sh');
  assert.match(runner, /hybrid-phase1-concurrency\.sh/);
  const conc = read('tests/hybrid-phase1-concurrency.sh');
  assert.match(conc, /pg_sleep/);
  assert.match(conc, /HYBRID-CONCURRENCY-PASS/);
});

test('Runner safety — mktemp paths + loopback only + no inherited env (blocker 3)', () => {
  const runner = read('tests/hybrid-phase1-local-db.sh');
  assert.match(runner, /mktemp -d \/tmp\/hybrid-phase1-pgdata\./);
  assert.match(runner, /mktemp \/tmp\/hybrid-phase1\./);
  assert.match(runner, /PGHOST="127\.0\.0\.1"/);
  assert.match(runner, /listen-address verified/);
  // بلا وراثة بيئة مع قيمة افتراضية مسار: PGHOST/PGPORT بلا أي ${...:- وPGDATA/
  // PGLOG بلا ${...:-/<مسار>. (ملاحظة: cleanup تستعمل ${PGDATA:-} و${PGLOG:-}
  // بلا قيمة افتراضية — مرجع دفاعي لمسار mktemp فقط، لا وراثة بيئة.)
  assert.doesNotMatch(runner, /\$\{PGHOST:-/);
  assert.doesNotMatch(runner, /\$\{PGDATA:-\//);
  assert.doesNotMatch(runner, /\$\{PGLOG:-\//);
  assert.doesNotMatch(runner, /\$\{PGPORT:-/);
  assert.ok(exists('tests/hybrid-phase1-runner-safety.sh'), 'missing runner safety test');
});

test('168: RLS is SELECT owner-or-admin only, no user write policy (§5)', () => {
  const sql = read(M168);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /Hub owners read relationships/);
  assert.match(sql, /Hub owners read team settings/);
  assert.match(sql, /for select to public using \(auth\.uid\(\) = owner_id or is_admin\(\)\)/);
  assert.doesNotMatch(sql, /create policy[^;]*for insert/i);
  assert.doesNotMatch(sql, /create policy[^;]*for update/i);
  assert.doesNotMatch(sql, /create policy[^;]*for delete/i);
});

test('169: the 12 permissions verbatim (§4) + F2 partial index + F12 default', () => {
  const sql = read(M169);
  assert.match(sql, /create table if not exists public\.ai_agent_permissions/);
  for (const p of PERMISSIONS_12) assert.ok(sql.includes(`'${p}'`), `missing permission ${p}`);
  assert.match(sql, /unique \(agent_id, scope_agent_id, permission\)/);
  assert.match(sql, /idx_perm_one_unscoped/);
  assert.match(sql, /where scope_agent_id is null/);
  assert.match(sql, /expires_at timestamptz default \(now\(\) \+ interval '90 days'\)/);
  assert.match(sql, /granted_by uuid not null references auth\.users\(id\)/);
  assert.match(sql, /Hub owners read permissions/);
  assert.doesNotMatch(sql, /create policy[^;]*for insert/i);
});

test('Rollback files drop only the new objects (§12)', () => {
  const r168 = read(R168);
  assert.match(r168, /drop trigger if exists trg_prevent_agent_cycle/);
  assert.match(r168, /drop function if exists public\.prevent_agent_cycle\(\)/);
  assert.match(r168, /drop trigger if exists trg_end_orphaned_relationship/);
  assert.match(r168, /drop function if exists public\.end_orphaned_relationship\(\)/);
  assert.match(r168, /drop table if exists public\.ai_agent_team_settings/);
  assert.match(r168, /drop table if exists public\.ai_agent_relationships/);
  assert.match(r168, /drop constraint if exists ai_session_participants_role_check/);
  const r169 = read(R169);
  assert.match(r169, /drop table if exists public\.ai_agent_permissions/);
  // التراجع لا يمس جداول 164–167 ولا ai_agents.
  for (const r of [r168, r169]) {
    assert.doesNotMatch(r, /drop table if exists public\.ai_agents/i);
    assert.doesNotMatch(r, /ai_tasks|ai_messages|ai_hub_budgets/);
  }
});

test('Frozen scope (§19): no runtime/Edge Function/cron/SIE/tool-execution change', () => {
  const sql168 = read(M168);
  const sql169 = read(M169);
  for (const sql of [sql168, sql169]) {
    assert.doesNotMatch(sql, /cron\.schedule|cron\.unschedule|pg_cron/i);
    assert.doesNotMatch(sql, /delete from supabase_migrations/i);
    // ملاحظة: أرقام السجلات المكررة (081655/081712/081733) مذكورة في ترويسة
    // 168 كتوثيق D9 فقط — والحذف ممنوع (يُفحص أعلاه: بلا DELETE).
    assert.doesNotMatch(sql, /sie/i);
  }
  // بلا ملفات هجرة 170+ وبلا تعديل على ملفات الـ runtime في هذا الفرع.
  assert.ok(!exists('migrations/170_workers.sql'));
  assert.ok(!exists('migrations/171_delegations.sql'));
});

test('Local test harness exists and takes credentials only via env (no JWTs in files)', () => {
  for (const f of [
    'tests/sql/hybrid-phase1-local-base.sql',
    'tests/sql/hybrid-phase1-local-grants.sql',
    'tests/sql/hybrid-phase1-seed-participants.sql',
    'tests/sql/hybrid-phase1-168.test.sql',
    'tests/sql/hybrid-phase1-169.test.sql',
    'tests/sql/hybrid-phase1-schema-verify.sql',
    'tests/hybrid-phase1-local-db.sh',
    'tests/hybrid-phase1-concurrency.sh',
    'tests/hybrid-phase1-runner-safety.sh',
  ]) assert.ok(exists(f), `missing ${f}`);
  const all = ['tests/sql/hybrid-phase1-local-base.sql',
    'tests/sql/hybrid-phase1-local-grants.sql',
    'tests/sql/hybrid-phase1-seed-participants.sql',
    'tests/sql/hybrid-phase1-168.test.sql',
    'tests/sql/hybrid-phase1-169.test.sql',
    'tests/sql/hybrid-phase1-schema-verify.sql',
    'tests/hybrid-phase1-local-db.sh',
    'tests/hybrid-phase1-concurrency.sh',
    'tests/hybrid-phase1-runner-safety.sh'].map(read).join('\n');
  assert.doesNotMatch(all, /HUB_TEST_USER_[AB]_JWT|eyJ[A-Za-z0-9_-]{10,}/);
  assert.match(all, /request\.jwt\.claim\.sub/);
});
