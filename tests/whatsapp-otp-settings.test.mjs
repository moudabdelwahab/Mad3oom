// Tests for the WhatsApp OTP owner-settings model (pure logic, no DOM/DB).
// Run: node --test tests/whatsapp-otp-settings.test.mjs
// The model is the browser mirror of the pure helpers in
// supabase/functions/whatsapp-otp-request/core/policy.ts — both files are
// covered so a drift between them is caught by name.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OTP_SETTINGS_KEY,
  OTP_DEFAULT_SENDER_PNID,
  resolveOtpMode,
  resolveSecondFactors,
  isUsableOtpTemplate,
  filterUsableOtpTemplates,
  resolveDefaultSender,
  mapGraphTemplateToRow,
  validateOtpSettings,
} from "../assets/js/whatsapp-otp-settings-model.js";

const WABA = "1619993289056910";
const OTHER_WABA = "1858167755423425";

const goodTemplate = {
  name: "otp",
  language: "ar",
  category: "AUTHENTICATION",
  status: "APPROVED",
  waba_account_id: WABA,
};

test("disabled mode hides the option: public RPC shape is enabled=false/mode=disabled", () => {
  // The login gate keys off resolveOtpMode, the same shape
  // get_public_whatsapp_otp_settings() returns (enabled + mode only —
  // never a template name or sender).
  assert.deepEqual(resolveOtpMode({ mode: "disabled" }), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode(null), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode({}), { mode: "disabled", enabled: false });
  assert.deepEqual(resolveOtpMode({ mode: "owner_only" }), { mode: "owner_only", enabled: true });
  assert.deepEqual(resolveOtpMode({ mode: "customers_with_phone" }), { mode: "customers_with_phone", enabled: true });
  assert.equal(OTP_SETTINGS_KEY, "whatsapp_otp_login");
});

test("template list is built from whatsapp_templates rows only: APPROVED + AUTHENTICATION + same WABA", () => {
  const rows = [
    goodTemplate,
    { ...goodTemplate, name: "hello_world", category: "UTILITY" },
    { ...goodTemplate, name: "promo", category: "MARKETING" },
    { ...goodTemplate, name: "otp_pending", status: "PENDING" },
    { ...goodTemplate, name: "otp_other_waba", waba_account_id: OTHER_WABA },
  ];
  assert.deepEqual(filterUsableOtpTemplates(rows, WABA), [goodTemplate]);
  assert.equal(isUsableOtpTemplate({ ...goodTemplate, status: "REJECTED" }, WABA), false);
  assert.equal(isUsableOtpTemplate({ ...goodTemplate, waba_account_id: undefined }, WABA), false);
  assert.equal(isUsableOtpTemplate(null, WABA), false);
});

test("sender resolution: saved-if-connected, else 01116198317, never PENDING", () => {
  const channels = [
    { phone_number_id: "1131354250058738", number_status: "CONNECTED", provisioned: true },
    { phone_number_id: "726350930561188", number_status: "CONNECTED", provisioned: true },
    { phone_number_id: "1517210478138493", number_status: "PENDING", provisioned: false },
  ];
  assert.equal(resolveDefaultSender(channels, "726350930561188"), "726350930561188");
  assert.equal(resolveDefaultSender(channels, null), OTP_DEFAULT_SENDER_PNID);
  assert.equal(resolveDefaultSender(channels, "1517210478138493"), "1131354250058738");
  assert.equal(resolveDefaultSender([], null), null);
});

test("sync mapping writes existing whatsapp_templates columns only — never components", () => {
  const graphTpl = {
    id: "1193046266513414",
    name: "otp",
    language: "ar",
    category: "AUTHENTICATION",
    status: "APPROVED",
    components: [
      { type: "BODY", text: "*{{1}}* is your verification code." },
      { type: "BUTTON", sub_type: "url", text: "Copy code" },
    ],
  };
  const { row, buttonType } = mapGraphTemplateToRow(
    graphTpl,
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  );
  assert.equal("components" in row, false);
  assert.deepEqual(Object.keys(row).sort(), [
    "category",
    "integration_id",
    "language",
    "last_synced_at",
    "meta_template_id",
    "name",
    "status",
    "user_id",
  ]);
  assert.equal(row.meta_template_id, "1193046266513414");
  assert.equal(row.name, "otp");
  // Button type comes from the Graph response for display only.
  assert.equal(buttonType, "url");
  const noButton = mapGraphTemplateToRow({ ...graphTpl, components: [{ type: "BODY" }] }, "x", null);
  assert.equal(noButton.buttonType, null);
  assert.equal(noButton.row.user_id, null);
});

test("validateOtpSettings: disabled always saves; enabled needs connected sender + usable template", () => {
  const sender = { phone_number_id: "1131354250058738", waba_account_id: WABA, number_status: "CONNECTED", provisioned: true };
  const pendingSender = { ...sender, number_status: "PENDING", provisioned: false };
  assert.deepEqual(
    validateOtpSettings({ mode: "disabled", sender: null, template: null }),
    { ok: true, message: "" },
  );
  assert.equal(validateOtpSettings({ mode: "owner_only", sender: null, template: goodTemplate }).ok, false);
  assert.equal(validateOtpSettings({ mode: "owner_only", sender: pendingSender, template: goodTemplate }).ok, false);
  assert.equal(
    validateOtpSettings({ mode: "customers_with_phone", sender, template: { ...goodTemplate, status: "PENDING" } }).ok,
    false,
  );
  assert.equal(
    validateOtpSettings({ mode: "customers_with_phone", sender, template: { ...goodTemplate, waba_account_id: OTHER_WABA } }).ok,
    false,
  );
  assert.deepEqual(
    validateOtpSettings({ mode: "owner_only", sender, template: goodTemplate }),
    { ok: true, message: "" },
  );
  assert.equal(validateOtpSettings({ mode: "bogus", sender, template: goodTemplate }).ok, false);
});

// ── resolveSecondFactors: قرار عرض عاملي التحقق الثانيين بعد كلمة المرور ──
// (login.html فقط؛ الخادم هو السلطة عند كل طلب. لا زر واتساب مستقل إطلاقًا.)
test("resolveSecondFactors: العاملان معًا → خطوة اختيار", () => {
  const owner = { two_factor_enabled: true, role: "platform_owner", phone: "+201025998920" };
  assert.deepEqual(
    resolveSecondFactors(owner, { enabled: true, mode: "owner_only" }),
    { totp: true, whatsapp: true, step: "choice" },
  );
  assert.deepEqual(
    resolveSecondFactors({ ...owner, role: "user" }, { enabled: true, mode: "customers_with_phone" }),
    { totp: true, whatsapp: true, step: "choice" },
  );
});

test("resolveSecondFactors: owner_only لا يمنح واتساب لغير المالك", () => {
  assert.deepEqual(
    resolveSecondFactors(
      { two_factor_enabled: true, role: "user", phone: "+201025998920" },
      { enabled: true, mode: "owner_only" },
    ),
    { totp: true, whatsapp: false, step: "totp" },
  );
  assert.deepEqual(
    resolveSecondFactors(
      { two_factor_enabled: false, role: "platform_owner", phone: "+201025998920" },
      { enabled: true, mode: "owner_only" },
    ),
    { totp: false, whatsapp: true, step: "whatsapp" },
  );
});

test("resolveSecondFactors: عامل واحد فقط → خطوته مباشرةً بلا اختيار", () => {
  assert.deepEqual(
    resolveSecondFactors(
      { two_factor_enabled: true, role: "user", phone: null },
      { enabled: true, mode: "customers_with_phone" },
    ),
    { totp: true, whatsapp: false, step: "totp" },
  );
  assert.deepEqual(
    resolveSecondFactors(
      { two_factor_enabled: false, role: "user", phone: "+201025998920" },
      { enabled: true, mode: "customers_with_phone" },
    ),
    { totp: false, whatsapp: true, step: "whatsapp" },
  );
});

test("resolveSecondFactors: غياب الرقم أو الإلغاء أو فساد الإعدادات → بلا واتساب (fail-closed)", () => {
  const withPhone = { two_factor_enabled: false, role: "user", phone: "+201025998920" };
  // غياب الرقم (null / فارغ / مسافات)
  for (const phone of [null, "", "   "]) {
    assert.deepEqual(
      resolveSecondFactors({ ...withPhone, phone }, { enabled: true, mode: "customers_with_phone" }),
      { totp: false, whatsapp: false, step: "none" },
    );
  }
  // الوضع معطَّل أو الإعدادات غائبة/فاسدة
  for (const settings of [
    { enabled: false, mode: "disabled" },
    null,
    undefined,
    {},
    { enabled: true, mode: "bogus" },
  ]) {
    assert.deepEqual(
      resolveSecondFactors(withPhone, settings),
      { totp: false, whatsapp: false, step: "none" },
    );
  }
  // بلا أي عامل ثانٍ → دخول بكلمة المرور كما اليوم
  assert.deepEqual(
    resolveSecondFactors({ two_factor_enabled: false, role: "user", phone: null }, null),
    { totp: false, whatsapp: false, step: "none" },
  );
});
