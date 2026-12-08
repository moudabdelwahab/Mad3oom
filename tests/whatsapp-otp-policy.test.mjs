// Tests for the WhatsApp OTP policy module (pure logic, no Deno/DB).
// Run: node --test tests/whatsapp-otp-policy.test.mjs
// The module is TypeScript with no enums/namespaces, so Node >= 22.6
// type-stripping imports it directly.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OTP_CODE_TTL_MINUTES,
  OTP_MAX_REQUESTS,
  OTP_MAX_VERIFY_ATTEMPTS,
  OTP_LOCKOUT_DAYS,
  OTP_REPLAY_WINDOW_SECONDS,
  OTP_SUPPORT_WHATSAPP,
  OTP_DEFAULT_SENDER_PNID,
  buildTemplatePayload,
  cooldownMsAfter,
  filterUsableOtpTemplates,
  generateOtpCode,
  isCodeExpired,
  isWithinReplayWindow,
  isSenderProvisioned,
  isUsableOtpTemplate,
  lockoutMessage,
  cooldownMessage,
  normalizePhoneE164,
  resolveDefaultSender,
  resolveOtpMode,
  sha256Hex,
  SENDER_NOT_REGISTERED_MESSAGE,
  GENERIC_NO_ACCOUNT_MESSAGE,
} from "../supabase/functions/whatsapp-otp-request/core/policy.ts";

test("normalizePhoneE164 mirrors normalize_phone (migration 042)", () => {
  assert.equal(normalizePhoneE164("01274000741"), "+201274000741");
  assert.equal(normalizePhoneE164("+201274000741"), "+201274000741");
  assert.equal(normalizePhoneE164("00201274000741"), "+201274000741");
  assert.equal(normalizePhoneE164("201274000741"), "+201274000741");
  assert.equal(normalizePhoneE164("+20 127 400 0741"), "+201274000741");
  assert.equal(normalizePhoneE164("01012345678"), "+201012345678");
  assert.equal(normalizePhoneE164("123"), null);
  assert.equal(normalizePhoneE164(""), null);
  assert.equal(normalizePhoneE164("abc"), null);
  assert.equal(normalizePhoneE164(null), null);
  assert.equal(normalizePhoneE164(123), null);
});

test("generateOtpCode is always 6 digits, never leading-zero", () => {
  for (let i = 0; i < 200; i++) {
    const code = generateOtpCode();
    assert.match(code, /^[1-9]\d{5}$/, `bad code: ${code}`);
  }
});

test("sha256Hex matches the known SHA-256 vector for '123456'", async () => {
  assert.equal(
    await sha256Hex("123456"),
    "8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92",
  );
  const a = await sha256Hex("123456");
  const b = await sha256Hex("123457");
  assert.notEqual(a, b);
  assert.equal(a.length, 64);
});

test("cooldowns: 2 minutes after request 1, 5 minutes after request 2", () => {
  assert.equal(cooldownMsAfter(0), 0);
  assert.equal(cooldownMsAfter(1), 2 * 60 * 1000);
  assert.equal(cooldownMsAfter(2), 5 * 60 * 1000);
  assert.equal(cooldownMsAfter(3), 0);
});

test("policy constants match Mahmoud's spec", () => {
  assert.equal(OTP_MAX_REQUESTS, 3);
  assert.equal(OTP_LOCKOUT_DAYS, 7);
  assert.equal(OTP_CODE_TTL_MINUTES, 10);
  assert.equal(OTP_MAX_VERIFY_ATTEMPTS, 5);
  assert.equal(OTP_REPLAY_WINDOW_SECONDS, 120);
  assert.equal(OTP_SUPPORT_WHATSAPP, "01274000741");
});

test("isWithinReplayWindow: 120s from verified_at, boundary is exclusive", () => {
  const verifiedAt = "2026-12-08T09:00:00Z";
  assert.equal(isWithinReplayWindow(verifiedAt, "2026-12-08T09:01:59Z"), true);
  // Exactly at verified_at + 120s the window is over (strict >).
  assert.equal(isWithinReplayWindow(verifiedAt, "2026-12-08T09:02:00Z"), false);
  assert.equal(isWithinReplayWindow(verifiedAt, "2026-12-08T09:02:01Z"), false);
  assert.equal(isWithinReplayWindow(verifiedAt, "2026-12-08T09:00:00Z"), true);
  // A custom window is honoured.
  assert.equal(isWithinReplayWindow(verifiedAt, "2026-12-08T09:02:00Z", 121), true);
  assert.equal(isWithinReplayWindow(verifiedAt, "2026-12-08T09:02:01Z", 121), false);
});

test("isCodeExpired respects the expiry instant", () => {
  const now = new Date("2026-12-05T00:00:00Z");
  assert.equal(isCodeExpired("2026-12-04T23:59:59Z", now), true);
  assert.equal(isCodeExpired("2026-12-05T00:00:01Z", now), false);
});

test("lockout message names Support on 01274000741 and 7 days", () => {
  const msg = lockoutMessage("2026-12-12T00:00:00Z");
  assert.match(msg, /01274000741/);
  assert.match(msg, /7 أيام/);
  assert.match(msg, /الدعم/);
});

test("cooldown message states WhatsApp delivery", () => {
  assert.match(cooldownMessage(90), /هيوصلك الكود على واتساب/);
  assert.match(cooldownMessage(90), /دقيقة/);
});

test("isSenderProvisioned: only provisioned=true + CONNECTED passes", () => {
  assert.equal(
    isSenderProvisioned({ provisioned: true, number_status: "CONNECTED" }),
    true,
  );
  // The live sender state: PENDING / failed / provisioned=false.
  assert.equal(
    isSenderProvisioned({
      provisioned: false,
      number_status: "PENDING",
      registration_state: "failed",
    }),
    false,
  );
  assert.equal(
    isSenderProvisioned({ provisioned: true, number_status: "PENDING" }),
    false,
  );
  assert.equal(isSenderProvisioned(null), false);
  assert.equal(isSenderProvisioned({}), false);
});

test("buildTemplatePayload: AUTHENTICATION template, code exactly twice (body + button)", () => {
  const payload = buildTemplatePayload("+201274000741", "otp", "123456");
  assert.equal(payload.messaging_product, "whatsapp");
  assert.equal(payload.type, "template");
  assert.equal(payload.to, "+201274000741");
  const template = payload.template;
  assert.equal(template.name, "otp");
  assert.equal(template.language.code, "ar");
  assert.deepEqual(template.components, [
    { type: "body", parameters: [{ type: "text", text: "123456" }] },
    {
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [{ type: "text", text: "123456" }],
    },
  ]);
  // The code appears exactly twice in the serialized payload — body
  // parameter + button parameter (Kapso mirror of Meta docs: "this value
  // must appear twice in the payload"). Never as a button `text` field
  // (lesson 2388060: a code-as-button-text got the template rejected).
  const occurrences = JSON.stringify(payload).split("123456").length - 1;
  assert.equal(occurrences, 2);
  const button = template.components.find((c) => c.type === "button");
  assert.equal(button.sub_type, "url");
  assert.equal("text" in button, false);
  // Template name/language are parameters from settings, not constants.
  const other = buildTemplatePayload("+201012345678", "other_tpl", "654321", "en_US");
  assert.equal(other.template.name, "other_tpl");
  assert.equal(other.template.language.code, "en_US");
  assert.equal(JSON.stringify(other).split("654321").length - 1, 2);
});

test("resolveOtpMode: fail-closed — only the three known modes pass", () => {
  assert.deepEqual(resolveOtpMode({ mode: "disabled" }), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode({ mode: "owner_only" }), { mode: "owner_only", enabled: true });
  assert.deepEqual(resolveOtpMode({ mode: "customers_with_phone" }), { mode: "customers_with_phone", enabled: true });
  assert.deepEqual(resolveOtpMode(null), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode(undefined), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode({}), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode({ mode: "enabled" }), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode({ mode: 1 }), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode("owner_only"), { mode: "disabled", enabled: false });
});

test("isUsableOtpTemplate: APPROVED + AUTHENTICATION + same WABA only", () => {
  const good = { name: "otp", language: "ar", category: "AUTHENTICATION", status: "APPROVED", waba_account_id: "1619993289056910" };
  assert.equal(isUsableOtpTemplate(good, "1619993289056910"), true);
  assert.equal(isUsableOtpTemplate({ ...good, status: "PENDING" }, "1619993289056910"), false);
  assert.equal(isUsableOtpTemplate({ ...good, status: "REJECTED" }, "1619993289056910"), false);
  assert.equal(isUsableOtpTemplate({ ...good, category: "UTILITY" }, "1619993289056910"), false);
  assert.equal(isUsableOtpTemplate({ ...good, category: "MARKETING" }, "1619993289056910"), false);
  assert.equal(isUsableOtpTemplate({ ...good, waba_account_id: "1858167755423425" }, "1619993289056910"), false);
  assert.equal(isUsableOtpTemplate({ ...good, waba_account_id: undefined }, "1619993289056910"), false);
  assert.equal(isUsableOtpTemplate({ ...good, name: "" }, "1619993289056910"), false);
  assert.equal(isUsableOtpTemplate(null, "1619993289056910"), false);
  assert.deepEqual(filterUsableOtpTemplates([good, { ...good, status: "PENDING" }], "1619993289056910"), [good]);
});

test("resolveDefaultSender: saved-if-connected, else 01116198317, never PENDING", () => {
  const channels = [
    { phone_number_id: "1131354250058738", number_status: "CONNECTED", provisioned: true },
    { phone_number_id: "726350930561188", number_status: "CONNECTED", provisioned: true },
    { phone_number_id: "1517210478138493", number_status: "PENDING", provisioned: false },
  ];
  assert.equal(resolveDefaultSender(channels, "726350930561188"), "726350930561188");
  assert.equal(resolveDefaultSender(channels, null), OTP_DEFAULT_SENDER_PNID);
  assert.equal(resolveDefaultSender(channels, undefined), "1131354250058738");
  // A saved PENDING sender never wins — falls back to the default.
  assert.equal(resolveDefaultSender(channels, "1517210478138493"), "1131354250058738");
  assert.equal(resolveDefaultSender([], null), null);
  assert.equal(
    resolveDefaultSender([{ phone_number_id: "1517210478138493", number_status: "PENDING", provisioned: false }], null),
    null,
  );
  // Default sender itself disconnected → first connected channel.
  assert.equal(
    resolveDefaultSender(
      [
        { phone_number_id: "1131354250058738", number_status: "PENDING", provisioned: false },
        { phone_number_id: "726350930561188", number_status: "CONNECTED", provisioned: true },
      ],
      null,
    ),
    "726350930561188",
  );
});

test("user-facing messages never contain a code or a token", () => {
  for (const msg of [
    SENDER_NOT_REGISTERED_MESSAGE,
    GENERIC_NO_ACCOUNT_MESSAGE,
    lockoutMessage("2026-12-12T00:00:00Z"),
    cooldownMessage(120),
  ]) {
    assert.doesNotMatch(msg, /\b\d{6}\b/);
    assert.doesNotMatch(msg, /Bearer|token|secret/i);
  }
  // The generic no-account message must not reveal account existence.
  assert.doesNotMatch(GENERIC_NO_ACCOUNT_MESSAGE, /غير موجود|لا يوجد حساب/);
});
