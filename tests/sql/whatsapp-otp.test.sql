-- Executed regression test for migrations/20261205000400_whatsapp_otp_login.sql.
-- Self-contained: stubs auth.uid(), profiles, privileged_audit and
-- is_platform_staff() as they exist live, then applies the migration
-- and drives the three RPCs through Mahmoud's exact policy:
-- 3 requests, 2-min then 5-min cooldowns, 7-day lockout, support-only
-- unlock, 5 wrong-code attempts, hashed codes only.
--
-- Time travel is simulated by moving last_request_at / expires_at with
-- UPDATE — the RPCs read now(), so this is the honest way to test
-- cooldowns and expiry without waiting.
\set ON_ERROR_STOP on
\pset tuples_only on

CREATE SCHEMA IF NOT EXISTS auth;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

CREATE TABLE public.profiles (
  id                   uuid PRIMARY KEY,
  email                text,
  phone                text,
  whatsapp_phone       text,
  two_factor_enabled   boolean NOT NULL DEFAULT false,
  role                 text NOT NULL DEFAULT 'user'
);

CREATE TABLE public.privileged_audit (
  id              bigint generated always as identity primary key,
  at              timestamptz not null default now(),
  actor_id        uuid,
  actor_tier      text,
  action          text not null,
  target_user_id  uuid,
  old_value       jsonb,
  new_value       jsonb,
  context         text,
  step_up         boolean,
  source          text not null check (source in ('session', 'system')),
  user_agent      text
);

-- Simplified mirror of the live is_platform_staff(): admin/support roles.
CREATE OR REPLACE FUNCTION public.is_platform_staff()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.role IN ('admin', 'support')
  );
$$;

-- Stubs for the owner-settings migration (20261207142000): live shapes.
CREATE TABLE public.advanced_settings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key          text NOT NULL UNIQUE,
  value        jsonb NOT NULL,
  description  text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.platform_authority (
  user_id     uuid PRIMARY KEY,
  level       text NOT NULL CHECK (level IN ('owner', 'elevated_admin')),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  note        text
);

\echo '--- applying migrations/20261205000400_whatsapp_otp_login.sql ---'
\i migrations/20261205000400_whatsapp_otp_login.sql

\echo '--- applying migrations/20261207142000_whatsapp_otp_owner_settings.sql ---'
\i migrations/20261207142000_whatsapp_otp_owner_settings.sql

\echo '--- applying migrations/20261208093000_whatsapp_otp_replay_token.sql ---'
\i migrations/20261208093000_whatsapp_otp_replay_token.sql

INSERT INTO public.profiles (id, email, phone, role) VALUES
  ('11111111-1111-4111-8111-111111111111', 'user@example.com', '+201274000741', 'user'),
  ('22222222-2222-4222-8222-222222222222', 'support@example.com', '+201000000001', 'support'),
  ('33333333-3333-4333-8333-333333333333', 'owner@example.com', '+201111111111', 'platform_owner'),
  ('44444444-4444-4444-8444-444444444444', 'fake-owner@example.com', '+201222222222', 'platform_owner'),
  ('55555555-5555-4555-8555-555555555555', 'authority-no-role@example.com', '+201333333333', 'user');
INSERT INTO public.platform_authority (user_id, level) VALUES
  ('33333333-3333-4333-8333-333333333333', 'owner'),
  ('55555555-5555-4555-8555-555555555555', 'owner');

-- Helper: SHA-256 hex of a code, exactly as the Edge Function hashes it.
CREATE OR REPLACE FUNCTION test_code_hash(p_code text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(p_code::bytea), 'hex');
$$;

\echo ''
\echo '=== A) Request 1 allowed, next allowed in ~2 minutes ==='
SELECT 'A1 request_number=1: ' ||
  CASE WHEN (SELECT request_number FROM public.whatsapp_otp_request_slot('11111111-1111-4111-8111-111111111111', '+201274000741')) = 1
       THEN 'PASS' ELSE 'FAIL' END;
-- NOTE: the A2 check below calls request_slot a second time on purpose:
-- it must return cooldown (allowed=false) and must NOT consume a slot.
SELECT 'A2 immediate 2nd call is cooldown, not a slot: ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.whatsapp_otp_request_slot('11111111-1111-4111-8111-111111111111', '+201274000741')
    WHERE NOT allowed AND reason = 'cooldown' AND next_allowed_at > now()
  ) THEN 'PASS' ELSE 'FAIL' END;
SELECT 'A3 request_count still 1 after cooldown refusal: ' ||
  CASE WHEN (SELECT request_count FROM public.whatsapp_otp_request_cycles
             WHERE user_id = '11111111-1111-4111-8111-111111111111') = 1
       THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== B) After 2 minutes: request 2 allowed, next in ~5 minutes ==='
UPDATE public.whatsapp_otp_request_cycles
SET last_request_at = now() - interval '3 minutes'
WHERE user_id = '11111111-1111-4111-8111-111111111111';
SELECT 'B1 request_number=2: ' ||
  CASE WHEN (SELECT request_number FROM public.whatsapp_otp_request_slot('11111111-1111-4111-8111-111111111111', '+201274000741')) = 2
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'B2 immediate 3rd call is cooldown (5 min): ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.whatsapp_otp_request_slot('11111111-1111-4111-8111-111111111111', '+201274000741')
    WHERE NOT allowed AND reason = 'cooldown'
      AND next_allowed_at > now() + interval '4 minutes'
  ) THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== C) After 5 more minutes: request 3 allowed, 7-day lockout set ==='
UPDATE public.whatsapp_otp_request_cycles
SET last_request_at = now() - interval '6 minutes'
WHERE user_id = '11111111-1111-4111-8111-111111111111';
SELECT 'C1 request_number=3: ' ||
  CASE WHEN (SELECT request_number FROM public.whatsapp_otp_request_slot('11111111-1111-4111-8111-111111111111', '+201274000741')) = 3
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'C2 locked_until ~7 days: ' ||
  CASE WHEN (SELECT locked_until FROM public.whatsapp_otp_request_cycles
             WHERE user_id = '11111111-1111-4111-8111-111111111111')
            BETWEEN now() + interval '6 days 23 hours' AND now() + interval '7 days 1 hour'
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'C3 4th call is locked: ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.whatsapp_otp_request_slot('11111111-1111-4111-8111-111111111111', '+201274000741')
    WHERE NOT allowed AND reason = 'locked' AND locked_until > now()
  ) THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== D) Verify: correct code succeeds once, then no_code ==='
INSERT INTO public.whatsapp_otp_codes (user_id, phone_e164, code_hash, expires_at)
VALUES ('11111111-1111-4111-8111-111111111111', '+201274000741',
        test_code_hash('123456'), now() + interval '10 minutes');
SELECT 'D1 correct code verified: ' ||
  CASE WHEN (SELECT verified FROM public.whatsapp_otp_verify_code(
    '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('123456')))
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'D2 same code cannot be reused: ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.whatsapp_otp_verify_code(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('123456'))
    WHERE NOT verified AND reason = 'no_code'
  ) THEN 'PASS' ELSE 'FAIL' END;
SELECT 'D3 code stored as hash only (not plaintext): ' ||
  CASE WHEN NOT EXISTS (
    SELECT 1 FROM public.whatsapp_otp_codes WHERE code_hash = '123456'
  ) AND EXISTS (
    SELECT 1 FROM public.whatsapp_otp_codes WHERE length(code_hash) = 64
  ) THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== E) Wrong codes: 5 attempts invalidate the code ==='
INSERT INTO public.whatsapp_otp_codes (user_id, phone_e164, code_hash, expires_at)
VALUES ('11111111-1111-4111-8111-111111111111', '+201274000741',
        test_code_hash('654321'), now() + interval '10 minutes');
SELECT 'E1 wrong code 1: invalid, 4 remaining: ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.whatsapp_otp_verify_code(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('000000'))
    WHERE NOT verified AND reason = 'invalid' AND attempts_remaining = 4
  ) THEN 'PASS' ELSE 'FAIL' END;
SELECT 'E2 wrong codes 2-5: 5th invalidates (too_many_attempts): ' ||
  CASE WHEN (
    (SELECT reason FROM public.whatsapp_otp_verify_code(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('000001'))),
    (SELECT reason FROM public.whatsapp_otp_verify_code(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('000002'))),
    (SELECT reason FROM public.whatsapp_otp_verify_code(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('000003')))
  ) = ('invalid', 'invalid', 'invalid')
  AND EXISTS (
    SELECT 1 FROM public.whatsapp_otp_verify_code(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('000004'))
    WHERE NOT verified AND reason = 'too_many_attempts'
  ) THEN 'PASS' ELSE 'FAIL' END;
SELECT 'E3 invalidated code rejects even the correct code: ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.whatsapp_otp_verify_code(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('654321'))
    WHERE NOT verified AND reason = 'no_code'
  ) THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== F) Expired code ==='
INSERT INTO public.whatsapp_otp_codes (user_id, phone_e164, code_hash, expires_at)
VALUES ('11111111-1111-4111-8111-111111111111', '+201274000741',
        test_code_hash('999999'), now() - interval '1 minute');
SELECT 'F1 expired code rejected with reason expired: ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.whatsapp_otp_verify_code(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('999999'))
    WHERE NOT verified AND reason = 'expired'
  ) THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== G) Support unlock: staff only, audited, cycle reset ==='
-- Non-staff (the user himself) must be refused with 42501.
-- ON_ERROR_STOP would abort the file on the raw call, so it runs inside
-- a DO block that catches insufficient_privilege and reports PASS.
SET request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
DO $$
BEGIN
  PERFORM public.whatsapp_otp_support_unlock(
    '11111111-1111-4111-8111-111111111111', '+201274000741');
  RAISE EXCEPTION 'FAIL: non-staff unlock did not raise';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'G1 non-staff unlock refused: PASS';
END $$;

-- Staff unlocks: cycle reset + audit row.
SET request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
SELECT 'G2 staff unlock returns true: ' ||
  CASE WHEN public.whatsapp_otp_support_unlock(
    '11111111-1111-4111-8111-111111111111', '+201274000741')
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'G3 cycle reset (count 0, no lock): ' ||
  CASE WHEN (SELECT request_count FROM public.whatsapp_otp_request_cycles
             WHERE user_id = '11111111-1111-4111-8111-111111111111') = 0
       AND (SELECT locked_until FROM public.whatsapp_otp_request_cycles
             WHERE user_id = '11111111-1111-4111-8111-111111111111') IS NULL
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'G4 audit row in privileged_audit: ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.privileged_audit
    WHERE action = 'whatsapp_otp_lockout_lifted'
      AND target_user_id = '11111111-1111-4111-8111-111111111111'
      AND actor_id = '22222222-2222-4222-8222-222222222222'
  ) THEN 'PASS' ELSE 'FAIL' END;
SELECT 'G5 request allowed again after unlock: ' ||
  CASE WHEN (SELECT allowed FROM public.whatsapp_otp_request_slot(
    '11111111-1111-4111-8111-111111111111', '+201274000741'))
       THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== H) Lockout survives a successful verification (no auto-unlock) ==='
-- Re-lock the cycle (requests 2 and 3, moving time forward), verify a
-- code successfully, and confirm the lock is still in place.
UPDATE public.whatsapp_otp_request_cycles
SET last_request_at = now() - interval '3 minutes'
WHERE user_id = '11111111-1111-4111-8111-111111111111';
SELECT * FROM public.whatsapp_otp_request_slot('11111111-1111-4111-8111-111111111111', '+201274000741');
UPDATE public.whatsapp_otp_request_cycles
SET last_request_at = now() - interval '6 minutes'
WHERE user_id = '11111111-1111-4111-8111-111111111111';
SELECT * FROM public.whatsapp_otp_request_slot('11111111-1111-4111-8111-111111111111', '+201274000741');
INSERT INTO public.whatsapp_otp_codes (user_id, phone_e164, code_hash, expires_at)
VALUES ('11111111-1111-4111-8111-111111111111', '+201274000741',
        test_code_hash('112233'), now() + interval '10 minutes');
SELECT 'H1 code verifies while locked: ' ||
  CASE WHEN (SELECT verified FROM public.whatsapp_otp_verify_code(
    '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('112233')))
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'H2 lockout still in place after successful login: ' ||
  CASE WHEN EXISTS (
    SELECT 1 FROM public.whatsapp_otp_request_slot(
      '11111111-1111-4111-8111-111111111111', '+201274000741')
    WHERE NOT allowed AND reason = 'locked'
  ) THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== I) Owner settings (20261207142000): public RPC + is_owner ==='
SELECT 'I1 seed row exists, mode disabled: ' ||
  CASE WHEN (SELECT value->>'mode' FROM public.advanced_settings
             WHERE key = 'whatsapp_otp_login') = 'disabled'
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'I2 public RPC returns enabled=false/mode=disabled, only those two keys: ' ||
  CASE WHEN (SELECT v FROM public.get_public_whatsapp_otp_settings() AS v) =
            '{"enabled": false, "mode": "disabled"}'::jsonb
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'I3 public RPC never leaks template name or sender: ' ||
  CASE WHEN NOT EXISTS (
    SELECT 1 FROM jsonb_object_keys(public.get_public_whatsapp_otp_settings()) AS k
    WHERE k IN ('template_name', 'template_language', 'sender_pnid', 'sender_waba', 'sender_phone')
  ) THEN 'PASS' ELSE 'FAIL' END;
UPDATE public.advanced_settings
SET value = jsonb_set(value, '{mode}', '"owner_only"')
WHERE key = 'whatsapp_otp_login';
SELECT 'I4 mode owner_only -> enabled=true: ' ||
  CASE WHEN (SELECT v FROM public.get_public_whatsapp_otp_settings() AS v) =
            '{"enabled": true, "mode": "owner_only"}'::jsonb
       THEN 'PASS' ELSE 'FAIL' END;
UPDATE public.advanced_settings
SET value = jsonb_set(value, '{mode}', '"bogus"')
WHERE key = 'whatsapp_otp_login';
SELECT 'I5 unknown mode -> fail-closed disabled: ' ||
  CASE WHEN (SELECT v FROM public.get_public_whatsapp_otp_settings() AS v) =
            '{"enabled": false, "mode": "disabled"}'::jsonb
       THEN 'PASS' ELSE 'FAIL' END;
DELETE FROM public.advanced_settings WHERE key = 'whatsapp_otp_login';
SELECT 'I6 missing row -> fail-closed disabled: ' ||
  CASE WHEN (SELECT v FROM public.get_public_whatsapp_otp_settings() AS v) =
            '{"enabled": false, "mode": "disabled"}'::jsonb
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'I7 is_owner true for platform_owner + authority owner row: ' ||
  CASE WHEN public.whatsapp_otp_is_owner('33333333-3333-4333-8333-333333333333')
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'I8 is_owner false for support: ' ||
  CASE WHEN NOT public.whatsapp_otp_is_owner('22222222-2222-4222-8222-222222222222')
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'I9 is_owner false for platform_owner role WITHOUT authority row: ' ||
  CASE WHEN NOT public.whatsapp_otp_is_owner('44444444-4444-4444-8444-444444444444')
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'I10 is_owner false for authority row WITHOUT platform_owner role: ' ||
  CASE WHEN NOT public.whatsapp_otp_is_owner('55555555-5555-4555-8555-555555555555')
       THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo '=== J) Lost-response replay (20261208093000): same token, 120s, read-only ==='
-- A fresh verified row with a stored token, as the Edge stores it after
-- generateLink. The row id is fixed so J1 can assert code_id exactly.
INSERT INTO public.whatsapp_otp_codes (id, user_id, phone_e164, code_hash, expires_at)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', '+201274000741',
        test_code_hash('777777'), now() + interval '10 minutes');
SELECT 'J1 verify returns the consumed row id (code_id): ' ||
  CASE WHEN (SELECT code_id FROM public.whatsapp_otp_verify_code(
    '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('777777')))
    = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
       THEN 'PASS' ELSE 'FAIL' END;
-- Failure paths return no code_id.
SELECT 'J2 wrong code returns code_id NULL: ' ||
  CASE WHEN (SELECT code_id FROM public.whatsapp_otp_verify_code(
    '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('000000')))
    IS NULL
       THEN 'PASS' ELSE 'FAIL' END;
-- Simulate the Edge storing the token on the consumed row.
UPDATE public.whatsapp_otp_codes
SET magiclink_token_hash = 'tok-replay-test'
WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SELECT 'J3 replay returns the stored token for the same code: ' ||
  CASE WHEN (SELECT token_hash FROM public.whatsapp_otp_replay_verified_token(
    '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('777777'), 120))
    = 'tok-replay-test'
       THEN 'PASS' ELSE 'FAIL' END;
SELECT 'J4 replay with a wrong code hash returns no rows: ' ||
  CASE WHEN NOT EXISTS (
    SELECT 1 FROM public.whatsapp_otp_replay_verified_token(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('000000'), 120)
  ) THEN 'PASS' ELSE 'FAIL' END;
SELECT 'J5 replay is read-only (attempts/expires_at/cycle untouched): ' ||
  CASE WHEN (SELECT attempts FROM public.whatsapp_otp_codes
             WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0
       AND (SELECT expires_at FROM public.whatsapp_otp_codes
             WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') > now()
       AND (SELECT request_count FROM public.whatsapp_otp_request_cycles
             WHERE user_id = '11111111-1111-4111-8111-111111111111') = 3
       THEN 'PASS' ELSE 'FAIL' END;
-- After the window the same code falls back to the generic failure.
UPDATE public.whatsapp_otp_codes
SET verified_at = now() - interval '3 minutes'
WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SELECT 'J6 replay after 120s returns no rows: ' ||
  CASE WHEN NOT EXISTS (
    SELECT 1 FROM public.whatsapp_otp_replay_verified_token(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('777777'), 120)
  ) THEN 'PASS' ELSE 'FAIL' END;
-- A row verified before the migration (NULL token) is not replayable.
INSERT INTO public.whatsapp_otp_codes
  (user_id, phone_e164, code_hash, status, expires_at, verified_at, consumed_at)
VALUES ('11111111-1111-4111-8111-111111111111', '+201274000741',
        test_code_hash('888888'), 'verified', now() + interval '10 minutes', now(), now());
SELECT 'J7 verified row with NULL token returns no rows: ' ||
  CASE WHEN NOT EXISTS (
    SELECT 1 FROM public.whatsapp_otp_replay_verified_token(
      '11111111-1111-4111-8111-111111111111', '+201274000741', test_code_hash('888888'), 120)
  ) THEN 'PASS' ELSE 'FAIL' END;

\echo ''
\echo 'ALL whatsapp-otp SQL assertions executed — grep PASS/FAIL above.'
