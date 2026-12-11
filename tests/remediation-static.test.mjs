// Structural regression tests for the remediation pass.
//
// check-dns-status, sie-channel-telegram and the OAuth functions import from
// jsr:/npm:/https: specifiers that Node cannot resolve, so they are asserted
// against their source rather than executed. Each test pins one property the
// audit asked for, so a future edit that reintroduces the defect fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

// Strip `//` line comments and the env-var default, so the ".online must be
// gone" assertions look at executable code and not at the explanatory notes
// (which necessarily name both domains).
const codeOnly = (src) =>
  src
    .split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
    .join('\n')
    .replace(/\?\?\s*"https:\/\/mad3oom\.online"/g, '')
    .replace(/\?\?\s*"mad3oom\.online"/g, '');

function grepRepo(pattern) {
  try {
    return execFileSync('grep', [
      '-rIl', pattern, '.',
      '--exclude-dir=.git', '--exclude-dir=node_modules', '--exclude-dir=tests',
      '--exclude-dir=docs', '--exclude-dir=migrations',
      '--exclude=_AUDIT_NOTES.md', '--exclude=DOMAIN-MIGRATION.md',
    ], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  } catch {
    return []; // grep exits 1 on no match
  }
}

// ── Phase A: gemini-proxy removal ───────────────────────────────────────────

test('gemini-proxy source is gone', () => {
  assert.equal(existsSync(path.join(ROOT, 'supabase/functions/gemini-proxy')), false);
});

test('nothing in the repository calls gemini-proxy', () => {
  // What this guards is a *caller* coming back — code that would invoke the
  // retired function. Three kinds of match are not callers and are excluded
  // deliberately, because forcing them out would mean deleting the record of
  // why the function was retired:
  //
  //   - supabase/functions/_retired/ — the archived source, kept on purpose so
  //     the vulnerable version is reviewable. It is not deployed; that is the
  //     whole meaning of the directory.
  //   - Markdown — the audit, the precheck and the hardening plan all have to
  //     name the function to explain the finding.
  //   - drift-baseline.json — an inventory of what production still has. It
  //     records that gemini-proxy is deployed without repo source, which is a
  //     fact to track, not a call site.
  //
  // Everything else still fails, and in the remaining files a match inside a
  // comment is not a call either — the same rule codeOnly() already applies.
  const callers = grepRepo('gemini-proxy')
    .filter((f) => !f.includes('/_retired/'))
    .filter((f) => !f.endsWith('.md'))
    .filter((f) => f !== './drift-baseline.json')
    .filter((f) => codeOnly(read(f)).includes('gemini-proxy'));

  assert.deepEqual(callers, [],
    'a caller reappeared — it must be removed or repointed before deploying the deletion');
});

// ── Phase D: check-dns-status authorization ─────────────────────────────────

const dns = read('supabase/functions/check-dns-status/index.ts');

test('check-dns-status requires an authenticated caller', () => {
  assert.match(dns, /supabase\.auth\.getUser\(jwt\)/);
  assert.match(dns, /غير مصرح/);
});

test('check-dns-status authorizes against the specific record (admin or owner)', () => {
  // 117: is_admin() بجلسة المنادي (الأدمن، أو مالك المنصة في سياقه) بدل مقارنة الرتبة حرفيًا
  assert.match(dns, /const isAdmin = await callerHas\("is_admin", authHeader\)/);
  assert.match(dns, /const isOwner = row\.user_id === callerId/);
  assert.match(dns, /if \(!isAdmin && !isOwner\)/);
});

test('check-dns-status introduces no new role', () => {
  // لا مقارنة رتبة حرفية إطلاقًا: السلطة من مُسنَد القاعدة نفسه (117)
  const roles = [...dns.matchAll(/role\s*===\s*"([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(roles, []);
  assert.match(dns, /from "\.\.\/_shared\/caller-authority\.js"/);
});

test('check-dns-status still performs the real HTTPS verification', () => {
  assert.match(dns, /method: "HEAD"/);
  assert.match(dns, /isDomainResponding/);
});

test('check-dns-status guards the transition so polling cannot double-notify', () => {
  assert.match(dns, /\.eq\("status", "propagating"\)/,
    'the UPDATE must be conditional on the prior status');
  assert.match(dns, /updated && updated\.length > 0/,
    'the notification must depend on this request being the one that transitioned the row');
});

test('both check-dns-status callers send an Authorization header', () => {
  for (const page of ['subdomains/create-subdomain.html', 'subdomains/manage-subdomains.html']) {
    const src = read(page);
    const call = src.slice(src.indexOf('fetch(CHECK_DNS_FN_URL'));
    const block = call.slice(0, call.indexOf('});') + 3);
    assert.match(block, /Authorization/, `${page} must authenticate its check-dns-status call`);
  }
});

test('check-dns-status and its callers form one atomic deployment unit', () => {
  // The function requires a session; the callers must send one. If either side
  // ships alone, DNS propagation polling breaks. This test fails if they drift.
  const fnRequiresAuth = /supabase\.auth\.getUser\(jwt\)/.test(dns) && /غير مصرح/.test(dns);
  assert.ok(fnRequiresAuth, 'the function requires authentication');

  for (const page of ['subdomains/create-subdomain.html', 'subdomains/manage-subdomains.html']) {
    const src = read(page);
    const idx = src.indexOf('fetch(CHECK_DNS_FN_URL');
    assert.ok(idx !== -1, `${page} still calls check-dns-status`);
    const block = src.slice(idx, src.indexOf('});', idx) + 3);
    assert.match(block, /Authorization.*Bearer/s, `${page} must send a bearer token`);
    // …and the token must come from a real session, not a hard-coded value.
    const before = src.slice(Math.max(0, idx - 400), idx);
    assert.match(before, /await getAccessToken\(\)/, `${page} must take the token from the session`);
  }
});

test('every page that calls check-dns-status can actually obtain a session', () => {
  for (const page of ['subdomains/create-subdomain.html', 'subdomains/manage-subdomains.html']) {
    const src = read(page);
    const key = /SUPABASE_ANON_KEY\s*=\s*"([^"]+)"/.exec(src);
    assert.ok(key, `${page} defines a Supabase key`);
    assert.doesNotMatch(key[1], /^REPLACE_WITH/,
      `${page} ships a placeholder key, so getSession() can never work`);
    const [, payload] = key[1].split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    assert.equal(claims.role, 'anon', `${page} must use the public anon key, never a privileged one`);
  }
});

test('no page anywhere still ships a placeholder Supabase key', () => {
  assert.deepEqual(grepRepo('REPLACE_WITH_YOUR_SUPABASE_ANON_KEY'), []);
});

// ── Phase E: sie-channel-telegram GET authorization ─────────────────────────

const SIE_DIR = 'supabase/functions/sie-channel-telegram';
const sie = read(`${SIE_DIR}/index.ts`);

test('sie-channel-telegram has exactly one entrypoint, named as deployed', () => {
  const files = readdirSync(path.join(ROOT, SIE_DIR)).filter((f) => f.endsWith('.ts'));
  assert.deepEqual(files, ['index.ts'],
    'the deployed function entrypoint is index.ts; a stray index.remote.ts would not deploy');
});

test('sie-channel-telegram GET is admin-gated', () => {
  assert.match(sie, /if \(req\.method === 'GET'\) \{\s*\n\s*if \(!await isAdminCaller\(req\)\)/,
    'the admin check must be the first thing the GET branch does');
  assert.match(sie, /status: 401/);
});

test('sie-channel-telegram admin check reads a real session and the admin role', () => {
  assert.match(sie, /supabase\.auth\.getUser\(jwt\)/);
  // 117: is_admin() بجلسة المنادي بدل profile.role === 'admin'
  assert.match(sie, /callerHas\('is_admin', authHeader\)/);
});

test('autoRegisterWebhook is only reachable from the gated self-check', () => {
  const calls = [...sie.matchAll(/await autoRegisterWebhook\(/g)];
  assert.equal(calls.length, 1, 'exactly one call site');
  const idx = sie.indexOf('await autoRegisterWebhook(');
  const fnStart = sie.lastIndexOf('async function selfCheck', 0 + idx);
  assert.ok(fnStart !== -1 && fnStart < idx, 'its only call site is inside selfCheck()');
});

test('the Telegram POST webhook path is unchanged', () => {
  assert.match(sie, /if \(!BOT_TOKEN \|\| !WEBHOOK_SECRET\) \{/);
  assert.match(sie, /return new Response\('misconfigured', \{ status: 500 \}\)/);
  assert.match(sie, /await handleInbound\(\{/);
  assert.match(sie, /result\.status === 'unverified'/);
  // Telegram must still get a 200 on internal failure so it does not retry.
  assert.match(sie, /logger\.error\('the webhook threw'[\s\S]*?return new Response\('ok', \{ status: 200 \}\)/);
});

// ── Phase C: verify-2fa (structure; behaviour is covered by verify-2fa.test.mjs)

const twofa = read('supabase/functions/verify-2fa/index.ts');

test('verify-2fa never decodes the TOTP from the request body directly', () => {
  assert.match(twofa, /base32Decode\(secretToVerify\)/);
  assert.doesNotMatch(twofa, /base32Decode\(tempSecret\)/);
});

test('verify-2fa resolves identity from the body email, not a JWT claim', () => {
  // Fix 2 (2026-12-08): the function runs with verify_jwt=false before any
  // session exists, so there is no JWT to validate. Identity is the email
  // in the body, resolved server-side — the same no-disclosure shape as
  // the OTP functions' phone resolution (unknown email = wrong-code reply).
  assert.match(twofa, /profiles\?email=eq\.\$\{encodeURIComponent\(email\)\}/);
  assert.doesNotMatch(twofa, /auth\/v1\/user/, 'no JWT validation: no session exists yet');
  assert.doesNotMatch(twofa, /getAuthenticatedUserId/, 'the JWT resolver is gone');
  assert.doesNotMatch(twofa, /getUserIdFromJWT/, 'the unverified decoder should be gone');
});

test('verify-2fa scopes the secret lookup to the resolved user', () => {
  assert.match(twofa, /profiles\?id=eq\.\$\{userId\}/);
});

test('every verify-2fa caller passes the body email (else 400 Missing email)', () => {
  // The server contract changed 2026-12-08: identity is the body email.
  // Four call sites were missed in the first pass and would all have
  // failed closed with a misleading "wrong code" — pin each body here.
  assert.match(
    read('login.html'),
    /body: isTotp \? \{ email, code \} : \{ email, recoveryCode: code \}/,
    'login.html TOTP/recovery step must send the email from the password sign-in',
  );
  assert.match(
    read('2fa-verify.html'),
    /body: \{ code, tempSecret, email: user\.email \}/,
    '2fa-verify.html must send the email of the signed-in user',
  );
  assert.match(
    read('2fa-service.js'),
    /body: \{\s*code,\s*tempSecret,\s*email\s*\}/,
    '2fa-service.js verify2FACode must forward the email',
  );
  assert.match(
    read('assets/js/account/account-service.js'),
    /body: \{ code: String\(code\), tempSecret: secret, email \}/,
    'account-service.js confirmTwoFactorEnrollment must send the email',
  );
  assert.match(
    read('assets/js/account/account-settings.js'),
    /confirmTwoFactorEnrollment\(\{ userId: ctx\.userId, secret: pendingSecret, code, email: ctx\.email \}\)/,
    'account-settings.js must pass ctx.email to confirmTwoFactorEnrollment',
  );
});

// ── Phase B: the legacy plaintext WhatsApp path is now CLOSED ───────────────
//
// هذا الاختبار كان يثبّت الحالة القديمة عمدًا («Phase B ما زالت موقوفة»). نُفِّذت
// المرحلة الآن، فقُلب التأكيد ليثبّت الحالة الجديدة: لا مسار نصّي، ولا حتى
// قراءة للعمود. الشرط الذي علّقه TODO تحقّق وقيس على الإنتاج قبل الإزالة:
// كل صفوف integrations لمزوّد whatsapp لديها encrypted_access_token، وصفر صف
// نصّي فقط. وmigrations/032 يفرّغ العمود بعدها.

test('whatsapp-graph-request is mirrored so this assertion can actually run', () => {
  assert.ok(existsSync(path.join(ROOT, 'supabase/functions/whatsapp-graph-request/index.ts')),
    'a missing file must fail this test, not silently skip it');
});

test('the legacy plaintext token fallback is gone (Phase B executed)', () => {
  const src = read('supabase/functions/whatsapp-graph-request/index.ts');
  // السلوك، لا التعليق: لا إسناد من العمود النصّي، ولا علَم، ولا سجل له.
  assert.doesNotMatch(src, /accessToken = integration\.access_token;/,
    'the plaintext fallback assignment is still there');
  assert.doesNotMatch(src, /usedLegacyPlaintextToken/,
    'the legacy flag is still there');
  assert.doesNotMatch(src, /legacy_plaintext_token_used/,
    'the legacy warning log is still there');
  // ولا يُقرأ العمود أصلًا: اعتماد نرفض استعماله لا داعي لتحميله في الذاكرة.
  assert.doesNotMatch(src, /select\("encrypted_access_token, access_token/,
    'the plaintext column is still being selected');
  assert.match(src, /select\("encrypted_access_token, metadata"\)/);
  // والمشفَّر صار شرطًا لا تفضيلًا.
  assert.match(src, /if \(!integration \|\| !integration\.encrypted_access_token\)/);
});

test('pi-auth issues a one-time token and never a derived password', () => {
  const src = read('supabase/functions/pi-auth/index.ts');
  assert.match(src, /generateLink/, 'session must be issued via a one-time token');
  // شكل النداء لا الكلمة: التعليق في المصدر يذكر المسار المغلق بالاسم عمدًا.
  assert.doesNotMatch(src, /signInWithPassword\s*\(/, 'the derived-credential login path is back');
  assert.match(src, /crypto\.randomUUID\(\)/, 'passwords must be random, not derived');
  // لا اشتقاق من المعرّف في أي موضع
  assert.doesNotMatch(src, /Pi_\$\{piUid\}/, 'password is derived from the Pi identifier');
  assert.match(src, /updateUserById/, 'each exchange must invalidate the old credential');
});

// ── Phase F: domain migration readiness ─────────────────────────────────────

const ORIGIN_FILES = [
  'supabase/functions/oauth-discovery/index.ts',
  'supabase/functions/oauth-protected-resource/index.ts',
  'supabase/functions/oauth-authorize/index.ts',
  'supabase/functions/mcp-oauth-callback/index.ts',
  // أُضيفت في تحوّل 2026-09-16: ترويسة WWW-Authenticate في mcp/index.ts هي
  // أول ما يتبعه أي عميل، وكانت الدالة الخامسة المنسيّة في القائمة.
  'supabase/functions/mcp/index.ts',
];

test('every OAuth origin is read from one variable', () => {
  for (const f of ORIGIN_FILES) {
    assert.match(read(f), /Deno\.env\.get\("PUBLIC_SITE_ORIGIN"\)/, `${f} must read PUBLIC_SITE_ORIGIN`);
  }
});

// تحوّل 2026-09-16: قبله كان الثابت «الافتراضي يساوي الدومين القديم، فالنشر
// بلا أثر» — وكان صحيحًا ما دام التحوّل لم يحدث. بعد التحوّل صار الثابت
// المطلوب هو العكس: الافتراضي هو الدومين الرسمي، والمتغيّر يبقى مسار التراجع.
test('the default is the canonical domain', () => {
  for (const f of ORIGIN_FILES) {
    assert.match(read(f), /\?\?\s*"https:\/\/mad3oom\.com"/, `${f} must default to the canonical origin`);
  }
});

test('rollback stays one variable: no origin is hard-coded past the env read', () => {
  for (const f of ORIGIN_FILES) {
    assert.match(read(f), /Deno\.env\.get\("PUBLIC_SITE_ORIGIN"\)\s*\?\?/,
      `${f} must keep the env override, so rollback needs no redeploy`);
  }
});

// RFC 9728 §3.3: العميل يتحقق من تطابق resource مع المورد الذي يصل إليه.
// اشتقاقه من SUPABASE_URL كان يعطي العنوان الداخلي لا العنوان الذي يتصل به
// العميل، فيرفضه عميل صارم.
test('the protected-resource metadata advertises the public MCP endpoint', () => {
  const prm = read('supabase/functions/oauth-protected-resource/index.ts');
  assert.match(prm, /const resource = `\$\{PUBLIC_SITE_ORIGIN\}\/mcp`;/,
    'resource must be the public endpoint the client actually connects to');
  assert.doesNotMatch(codeOnly(prm), /SUPABASE_URL/,
    'resource must no longer be derived from the internal Supabase URL');
});

test('no OAuth function still hard-codes a .online URL', () => {
  for (const f of ORIGIN_FILES) {
    assert.doesNotMatch(codeOnly(read(f)), /mad3oom\.online/,
      `${f} has a .online literal in code outside the env default`);
  }
});

test('the OAuth issuer and the metadata endpoints move together', () => {
  const disc = read('supabase/functions/oauth-discovery/index.ts');
  assert.match(disc, /const issuer = PUBLIC_SITE_ORIGIN;/);
  for (const ep of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) {
    assert.match(disc, new RegExp(`${ep}: \\\`\\$\\{issuer\\}`), `${ep} must derive from the issuer`);
  }
  assert.match(disc, /service_documentation: issuer/);
});

test('the subdomain root domain is md3.in from the shared module', () => {
  // قرار محمود 2026-12-11: company.md3.in — لا متغير بيئة يعيد الجذر.
  assert.match(read('supabase/functions/_shared/subdomain-root.js'),
    /SUBDOMAIN_ROOT_DOMAIN = "md3\.in"/);
  for (const f of ['supabase/functions/create-subdomain/index.ts',
                   'supabase/functions/request-subdomain/index.ts',
                   'supabase/functions/manage-subdomain/index.ts']) {
    const src = read(f);
    assert.match(src, /_shared\/subdomain-root\.js/, f);
    assert.doesNotMatch(codeOnly(src), /mad3oom\.(online|com)/,
      `${f} still has a hard-coded tenant root literal in code`);
  }
});

test('the operational migration checklist is committed alongside the code', () => {
  const doc = read('docs/DOMAIN-MIGRATION.md');
  for (const marker of ['PUBLIC_SITE_ORIGIN', 'SUBDOMAIN_ROOT_DOMAIN', 'Cloudflare', 'Vercel',
                        'teha.mad3oom.online', 'admins.mad3oom.online']) {
    assert.ok(doc.includes(marker), `checklist must cover ${marker}`);
  }
});

// ── Deferred items must remain untouched ────────────────────────────────────

// The branch point. On a feature branch everything the branch added sits
// between BASE and HEAD, so that range witnesses "this checkout has changes".
// `git diff HEAD` compares the worktree to the last commit and is empty the
// moment anything is committed — it proves nothing, which is what the previous
// version of this test did.
const BASE = (() => {
  for (const ref of ['origin/main', 'main']) {
    try {
      return execFileSync('git', ['merge-base', 'HEAD', ref], { cwd: ROOT, encoding: 'utf8' }).trim();
    } catch { /* try the next ref */ }
  }
  throw new Error('cannot resolve the branch base; the deferred-files test cannot run');
})();

function changedSince(base, head = 'HEAD') {
  return execFileSync('git', ['diff', '--name-only', `${base}..${head}`], { cwd: ROOT, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
}

// send-ticket-email و landing-contact خرجا من القائمة مع ترحيل نطاق المرسل (112، 2026-10-21): كانا مؤجَّلين
// حتى «ترحيل نطاق مرسل Resend» وهذا هو؛ يمرّان الآن بـ supabase/functions/_shared/email.js، وتغطيهما
// tests/email-shared.test.mjs بدل شرط «بلا تعديل».
const DEFERRED = [
  'supabase/functions/check-subdomain-status/index.ts',
];

// The deferred files were ADDED by the audit commit as verbatim mirrors of what
// production runs. The invariant to protect is therefore "unchanged since the
// commit that mirrored it" — a range diff from the branch base would flag the
// original addition and prove nothing about later edits.
function addedIn(file) {
  const commits = execFileSync('git', ['log', '--diff-filter=A', '--format=%H', '--', file],
    { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  assert.ok(commits.length > 0, `${file} has an add commit`);
  return commits[0]; // most recent add
}

/**
 * A commit range that is non-empty in **every** checkout.
 *
 * The sanity assert below exists to prove changedSince() can return a
 * non-empty list — otherwise a green result means nothing, because a
 * predicate over an always-empty list passes for free.
 *
 * But BASE..HEAD is empty **by definition** on main: there merge-base(HEAD,
 * origin/main) *is* HEAD, so the range holds no commits. The assert was
 * written for a feature branch and used unconditionally, so every push-to-main
 * run failed on the sanity line alone — a red CI on each merge that said
 * nothing whatever about the invariant being guarded. The invariant itself
 * was never involved: it diffs from each file's own add commit, not from BASE.
 *
 * So: prefer the branch range when there is one, and fall back to the newest
 * commit's own diff, which is non-empty in any repository with history.
 */
function sanityWitness() {
  const onBranch = changedSince(BASE);
  if (onBranch.length > 0) return { range: `${BASE}..HEAD`, changed: onBranch };

  const previous = execFileSync('git', ['rev-parse', 'HEAD~1'], { cwd: ROOT, encoding: 'utf8' }).trim();
  return { range: `${previous}..HEAD`, changed: changedSince(previous) };
}

test('the deferred files are byte-unchanged since they were mirrored', () => {
  const witness = sanityWitness();
  assert.ok(witness.changed.length > 0,
    `sanity: ${witness.range} must report changes, otherwise the checks below are vacuous`);
  for (const f of DEFERRED) {
    const changed = changedSince(addedIn(f));
    assert.ok(!changed.includes(f),
      `${f} is on the deferred list and has been edited since it was mirrored`);
  }
});

test('that check would actually catch a modification to a deferred file', () => {
  // Negative control. Pick a commit range that DOES touch a deferred file and
  // confirm the same predicate rejects it, so a green result means something.
  const anyDeferredEverTouched = execFileSync(
    'git', ['log', '--format=%H', '--follow', '--', DEFERRED[0]],
    { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  assert.ok(anyDeferredEverTouched.length > 0, 'the deferred file exists in history');
  const introducing = anyDeferredEverTouched[anyDeferredEverTouched.length - 1];
  const changed = changedSince(`${introducing}^`, introducing);
  assert.ok(changed.includes(DEFERRED[0]),
    'the predicate flags a range that really does touch the deferred file');
});

test('admin-fix-webhook-subscription is still not mirrored (its token stays out of git)', () => {
  assert.equal(existsSync(path.join(ROOT, 'supabase/functions/admin-fix-webhook-subscription')), false);
  assert.deepEqual(grepRepo('mad3oom-wa-fix'), []);
});


// ── 2FA bypass closure (behaviour proven by tests/sql/2fa-trigger.test.sql
//    and tests/disable-2fa.test.mjs; these pin the wiring) ──────────────────

test('the 2FA trigger migration exists and is scoped to the three columns', () => {
  const sql = read('migrations/006_2fa_change_requires_challenge.sql');
  assert.match(sql, /IF auth\.uid\(\) IS NULL THEN\s*\n\s*RETURN NEW;/,
    'service_role and pg_cron must stay exempt');
  assert.match(sql, /COALESCE\(OLD\.two_factor_enabled, false\) = false/,
    'enrollment must stay unguarded');
  for (const col of ['two_factor_enabled', 'two_factor_secret', 'recovery_codes']) {
    assert.match(sql, new RegExp(`NEW\\.${col}\\s+IS DISTINCT FROM OLD\\.${col}`), col);
  }
  assert.match(sql, /BEFORE UPDATE ON public\.profiles/);
});

test('no browser code writes the 2FA columns directly any more', () => {
  for (const f of ['2fa-service.js', 'customer-settings-modal.js',
                   'customer-security-settings.html', 'admin-security-settings.html',
                   'assets/js/account/account-service.js']) {
    const src = read(f);
    assert.doesNotMatch(src, /two_factor_enabled:\s*false/, `${f} still disables 2FA directly`);
    assert.doesNotMatch(src, /two_factor_secret:\s*null/, `${f} still clears the secret directly`);
  }
});

test('every disable path goes through the disable-2fa function with proof', () => {
  assert.match(read('2fa-service.js'), /functions\.invoke\('disable-2fa'/);
  // The unified account module (customer, company and admin panels) is now the
  // only UI that disables 2FA, and it sends the proof the user typed.
  assert.match(read('assets/js/account/account-service.js'),
    /functions\.invoke\('disable-2fa', \{ body: proof \}\)/);
  // The old per-page copies no longer carry a 2FA path of their own.
  for (const page of ['customer-settings-modal.js', 'customer-security-settings.html',
                      'admin-security-settings.html']) {
    assert.doesNotMatch(read(page), /two_factor_enabled/, `${page} still has its own 2FA path`);
  }
});

test('disable-2fa refuses to act without a code and writes as the service role', () => {
  const src = read('supabase/functions/disable-2fa/index.ts');
  assert.match(src, /if \(!code && !recoveryCode\)/);
  assert.match(src, /auth\/v1\/user/, 'identity must come from GoTrue');
  assert.match(src, /Authorization: `Bearer \$\{SERVICE_ROLE_KEY\}`/);
  assert.match(src, /two_factor_enabled: false, two_factor_secret: null, recovery_codes: null/);
});
