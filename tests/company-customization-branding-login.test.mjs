/**
 * عقد دالة branding-public وحقن الهوية في login.html (CONTRACT-P0P1.md).
 * يشمل حراسة عدم كسر المصادقة: Turnstile + 2FA/OTP + فحص ملكية النطاق.
 * ثابت/عقدي: يقرأ الملفات عند التشغيل ويفشل بوضوح إن غابت.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const stripComments = (s) => s
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

const FN = 'supabase/functions/branding-public/index.ts';
const fnExists = existsSync(new URL(`../${FN}`, import.meta.url));
const fn = fnExists ? read(FN) : '';
const fnCode = stripComments(fn);
const login = read('login.html');
const loginCode = stripComments(login);

test('branding-public edge function exists and serves published projection only', () => {
  assert.ok(fnExists, `${FN} missing`);
  assert.match(fnCode, /customization_public_branding/, 'function must read via customization_public_branding RPC');
  assert.match(fnCode, /slug/, 'function must accept ?slug=');
  for (const field of ['company_name', 'version_id', 'content_hash', 'identity', 'tokens', 'login', 'logo_url', 'favicon_url']) {
    assert.ok(fnCode.includes(field), `public projection field '${field}' missing from branding-public`);
  }
});

test('branding-public returns 204 when nothing is published and caches by content_hash ETag', () => {
  assert.ok(fnExists, `${FN} missing`);
  assert.match(fnCode, /\b204\b/, 'branding-public must return 204 when no published branding exists');
  assert.match(fnCode, /ETag/i, 'branding-public must set an ETag header');
  assert.match(fnCode, /content_hash/, 'ETag must derive from content_hash');
});

test('branding-public never exposes user identifiers', () => {
  assert.ok(fnExists, `${FN} missing`);
  for (const field of ['user_id', 'submitted_by', 'author_id', 'decided_by', 'created_by', 'requested_by']) {
    assert.ok(!fnCode.includes(field), `branding-public must not reference/return ${field}`);
  }
});

test('login.html still contains Turnstile (script, widget, pre-login verification)', () => {
  assert.match(login, /challenges\.cloudflare\.com\/turnstile/, 'Turnstile script missing from login.html');
  assert.match(login, /class="cf-turnstile"/, 'Turnstile widget missing from login.html');
  assert.match(loginCode, /verifyTurnstileBeforeLogin/, 'pre-login Turnstile verification call missing');
});

test('login.html still contains the 2FA / WhatsApp OTP second-factor choice', () => {
  assert.match(login, /id="login-step-2fa"/, '2FA step missing from login.html');
  assert.match(login, /id="verify-choice-totp"/, 'TOTP choice button missing from login.html');
  assert.match(login, /id="login-step-whatsapp-otp"/, 'WhatsApp OTP step missing from login.html');
  assert.match(login, /id="whatsapp-otp-send-btn"/, 'WhatsApp OTP send button missing from login.html');
  assert.match(loginCode, /resolveSecondFactors|resolveOtpMode/, 'second-factor resolution logic missing');
});

test('login.html still checks subdomain ownership and tenant host rules', () => {
  assert.match(loginCode, /checkSubdomainOwnership/, 'subdomain ownership check missing from login.html');
  assert.match(loginCode, /subdomain-auth-check/, 'subdomain-auth-check call missing from login.html');
  assert.match(loginCode, /TENANT_ROOT\s*=\s*'md3\.in'/, "TENANT_ROOT 'md3.in' missing from login.html");
  assert.match(loginCode, /PLATFORM_LABELS/, 'PLATFORM_LABELS guard missing from login.html');
});

test('login.html injects branding from branding-public only on a company tenant host', () => {
  assert.match(loginCode, /branding-public/, 'login.html does not call branding-public');
  const idx = loginCode.indexOf('branding-public');
  const before = loginCode.slice(Math.max(0, idx - 1200), idx);
  assert.match(
    before,
    /currentSubdomain|isSubdomain/,
    'branding fetch must be gated on the tenant-host check (currentSubdomain/isSubdomain) before the call',
  );
  assert.match(loginCode, /logo_url/, 'login.html must read the real logo_url from the public payload');
});

test('login branding injection is text-safe, hex-validated and falls back to defaults', () => {
  // نصوص الشركة لا تدخل innerHTML
  for (const line of loginCode.split('\n')) {
    if (/welcome|display_name|company_name|branding/i.test(line)) {
      assert.doesNotMatch(line, /innerHTML|insertAdjacentHTML|document\.write/, `branding data reaches HTML sink: ${line.trim().slice(0, 100)}`);
    }
  }
  assert.match(
    loginCode,
    /#\[0-9a-fA-F\]\{6\}/,
    'login.html must validate token colors as strict #rrggbb before applying them',
  );
  assert.match(login, /src="\/logo\.png"/, 'default Mad3oom logo fallback missing from login.html');
});
