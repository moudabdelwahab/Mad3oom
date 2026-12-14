import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SUBDOMAIN_ROOT_DOMAIN,
  RESERVED_SUBDOMAINS,
  validateSubdomainName,
  cloudflareZoneIdForDomain,
} from '../supabase/functions/_shared/subdomain-root.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('root domain for company subdomains is md3.in', () => {
  assert.equal(SUBDOMAIN_ROOT_DOMAIN, 'md3.in');
});

test('live platform labels on md3.in are reserved', () => {
  for (const label of ['www', 'acc', 'aqar', 'emp', 'muajjer', 'social', 'stage', 'wa', 'sie', 'ex', 'admin', 'support']) {
    assert.ok(RESERVED_SUBDOMAINS.has(label), label);
    assert.match(validateSubdomainName(label), /محجوز/);
  }
  assert.equal(validateSubdomainName('company'), null);
  assert.match(validateSubdomainName('-bad'), /حروف إنجليزية/);
});

test('cloudflare zone selection fails closed for md3.in without its secret', () => {
  const env = { CLOUDFLARE_ZONE_ID: 'legacy-zone' };
  const get = (k) => env[k];
  assert.equal(cloudflareZoneIdForDomain('company.md3.in', get), null);
  env.CLOUDFLARE_ZONE_ID_MD3_IN = 'md3-zone';
  assert.equal(cloudflareZoneIdForDomain('company.md3.in', get), 'md3-zone');
  assert.equal(cloudflareZoneIdForDomain('teha.mad3oom.online', get), 'legacy-zone');
  env.CLOUDFLARE_ZONE_ID_LEGACY = 'online-zone';
  assert.equal(cloudflareZoneIdForDomain('teha.mad3oom.online', get), 'online-zone');
});

test('edge functions and pages no longer create/display mad3oom.com/.online tenant domains', () => {
  const files = [
    'supabase/functions/create-subdomain/index.ts',
    'supabase/functions/request-subdomain/index.ts',
    'supabase/functions/manage-subdomain/index.ts',
    'subdomains/create-subdomain.html',
    'subdomains/manage-subdomains.html',
    'request-subdomain.html',
  ];
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, /\.mad3oom\.(com|online)/, f);
    assert.doesNotMatch(s, /SUBDOMAIN_ROOT_DOMAIN"\) \?\?/, f);
  }
  for (const f of files.slice(0, 3)) {
    assert.match(read(f), /_shared\/subdomain-root\.js/, f);
  }
  for (const f of files.slice(3)) {
    assert.match(read(f), /\.md3\.in/, f);
  }
});

test('login recognises tenant hosts on md3.in, not platform labels', () => {
  const s = read('login.html');
  assert.match(s, /TENANT_ROOT\s+= 'md3\.in'/);
  assert.match(s, /PLATFORM_LABELS\s+= \['www', 'acc', 'aqar', 'emp', 'muajjer', 'social', 'stage', 'wa', 'sie', 'ex'\]/);
  assert.doesNotMatch(s, /currentSubdomain\}\.\$\{ROOT_DOMAIN\}/);
});

test('public examples show company.md3.in', () => {
  for (const f of ['index.html', 'subscriptions.html']) {
    assert.match(read(f), /company\.md3\.in/, f);
    assert.doesNotMatch(read(f), /company\.mad3oom\.com/, f);
  }
  assert.match(read('supabase/functions/chat-bot-reply/index.ts'), /company\.md3\.in/);
});

test('ex is reserved for employee mailbox and login platform labels match reserved set', () => {
  assert.ok(RESERVED_SUBDOMAINS.has('ex'));
  assert.match(validateSubdomainName('ex'), /محجوز/);
  const m = read('login.html').match(/PLATFORM_LABELS\s+= \[([^\]]+)\]/);
  assert.ok(m, 'PLATFORM_LABELS not found in login.html');
  const labels = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.deepEqual(labels, ['www', 'acc', 'aqar', 'emp', 'muajjer', 'social', 'stage', 'wa', 'sie', 'ex']);
  for (const label of labels) {
    assert.ok(RESERVED_SUBDOMAINS.has(label), `${label} in login.html but not reserved`);
  }
});
