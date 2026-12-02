// ============================================================
// aqar-admin-proxy — وسيط إداري بين صفحة عقار في مدعوم ومشروع عقار
// ------------------------------------------------------------
// أين تعمل: **على مشروع مدعوم** (srnelrdpqkcntbgudyto) حيث تعيش
// الجلسة الإدارية. تقرأ مشروع عقار (ljresvbkdacagxzbzrut) بمفتاح
// الخدمة المخزّن سرًا على مشروع مدعوم (AQAR_URL +
// AQAR_SERVICE_ROLE_KEY) — لا تُقرأ قيمهما أبدًا خارج هذه الدالة،
// ولا يصل أي سرّ إلى المتصفح.
//
// لماذا توجد أصلًا:
//   سياسات RLS في مخطّط `aqar` مقيَّدة بالمالك، فحساب الأدمن يرى صفر
//   صفوف لو قرأ الجداول مباشرةً من المتصفّح. والبديل — سياسة «أدمن
//   يقرأ كل شيء» — كان سيفتح ثغرة دائمة في كل جدول. لذلك: المتصفّح
//   لا يقرأ جدول عقار واحدًا، وكل شيء يمرّ من هنا بمفتاح الخدمة،
//   بعد تحقق خادميّ أن المنادي أدمن مدعوم.
//
// المسار (POST JSON `{action, ...params}` + توكن الأدمن في الترويسة):
//   • `overview`        — شكل admin-api + `customers[]` + `consumption`
//                         + `billing` (الأقسام الأربعة والاستهلاك والفوترة).
//   • `provision`       — تزويد اعتماد Live لقناة (عبر RPC خدمة فقط).
//                         أدمن رئيسي فقط (البند 30، الجولة 2).
//   • `revoke`          — إبطال اعتماد Live لقناة (عبر RPC خدمة فقط).
//                         أدمن رئيسي فقط (البند 30، الجولة 2).
//   • `settings_get`    — إعدادات عقار لعميل + قنواته.
//   • `settings_update` — حفظ إعدادات عقار لعميل (تحقق خادميّ).
//   • `payment_report`  — بلاغ دفع من ضغطة زر `PAY_CONFIRM:<outbox_id>`
//                         (25): يُحلّ الصف إلى المستأجر/الدفعة ويُسجَّل
//                         بلاغ `detected` — لا تأكيد تلقائي أبدًا.
//   • `rent_status`     — ملخّص حالة الإيجار لمستأجر برقمه (26):
//                         يُردّ به الـ flow على المستأجر نصًا.
//   • `verify_code`     — التحقق من رمز رابط الواتساب الوارد من
//                         المستأجر (27): مرآة verifyTenantCode في
//                         aqar-api — حلّ المستأجر بالرقم (رابط صريح →
//                         رقم كامل → آخر-8 وحيد) ثم RPC
//                         verify_whatsapp_link_code بمفتاح الخدمة؛
//                         يُردّ به الـ flow على المستأجر نصًا.
//   • `request_verification_code` — طلب رمز تحقق لمستأجر من لوحة
//                         عقار (27، §5): ينادي whatsapp-dispatch
//                         على مشروع عقار بترويسة x-dispatch-secret
//                         (السرّ التشغيلي لا يغادر الخادم أبدًا).
//   • `inbox_forward`   — توجيه رسالة واتساب واردة من مستأجر إلى
//                         `aqar.tenant_messages` (1.1.1): يُدرج الصف
//                         أو يعيد المعرّف الموجود عند التكرار؛ رقم غير
//                         مربوط ⇒ `tenant_id = null` (محادثة «غير معروف»).
//   • `self_service`    — الخدمة الذاتية للمستأجر (1.1.1): نيّة الرصيد
//                         / الموعد / الحالة من النص، وردّ عربي من حالة
//                         الإيجار؛ بلا نيّة أو بلا مستأجر ⇒ لا رد.
//   • أفعال v2 (عقد docs/aqar-proxy-contract-v2.md — كلها خلف الحارس
//     نفسه، بلا نموذج صلاحيات جديد): `kpis` و`aging` (البند 5، الجولة 2)
//     و`apartment_detail` و`apartment_set_rate` (عمولة التحصيل % لكل
//     شقة — البند 7(ج)، الجولة 2) و`tenant_detail` و`payments` و`outbox`
//     (+ `outbox_retry` / `outbox_skip`) و`payment_confirm` /
//     `payment_reject` و`report_monthly` و`tenant_statement` و
//     `alerts_report` و`send_test` (يرسل فعلًا عبر whatsapp-graph-request
//     بتوكن المنادي). `receipt_upload` / `receipt_confirm` (بُني بقرار
//     محمود: النقل signed URL).
//   • أفعال لوحة تحكم إشعارات الدفع (عقد push-control، 2026-12-01 —
//     مالك الجلسة نفسه، بلا `platform_user_id` في الجسم):
//     `get_notification_overview` و`send_custom_push` (تمرير فقط إلى
//     whatsapp-dispatch — الردّ كما هو، ومنه 429) و`set_push_preference`
//     و`set_rule_enabled` و`set_automation_settings`.
// التفعيل/التعطيل وتبديل القالب لا يمران من هنا: الصفحة تنادي
// `aqar_set_enabled` و`integration_template_upsert` مباشرةً من
// المتصفح، وهما يفحصان الأدمن بنفسهما.
//
// سلسلة المصادقة لمسار الـ flow (25/26):
//   محرك wf-executor (بجلسة موظف مدعوم) ⇒ ينادي هذا البروكسي
//   بالـ JWT نفسه في الترويسة ⇒ البوابة تتحقق أن المنادي أدمن/دعم
//   مدعوم (`is_main_admin()` / `is_support_user()` بجلسة المنادي)
//   ⇒ البروكسي يقرأ/يكتب عقار بمفتاح الخدمة المخزّن خادميًا
//   (AQAR_URL + AQAR_SERVICE_ROLE_KEY) — لا مفتاح عقار يغادر
//   الخادم أبدًا، ولا external_integration يشير لمشروع عقار.
//   تشغيل بلا JWT (السرّ الداخلي) يُرفَض هنا بـ 403: عقدة
//   `action.aqar_proxy_call` تفشل مغلقًا قبل النداء أصلًا.
//
// verify_jwt = true عن قصد (طبقة أولى): البوابة ترفض الطلب بلا JWT
// قبل تنفيذ أي كود. وهي طبقة أولى لا وحيدة: أي مستخدم مدعوم مصادَق
// يملك JWT صالحًا، فالفحص الخادميّ في guard.ts هو الحارس الحقيقي.
//
// حدود صارمة:
//   • لا عميل خدمة قبل التفويض (عدا إدراج التدقيق عند الرفض — موثّق
//     في guard.ts)، وكل رفض 403 مقتضب ويُدقَّق.
//   • لا `national_id` ولا هواتف مستأجرين كاملة ولا `payload` خام
//     يصل المتصفح أبدًا — التقنيع خادميّ (آخر 4 محارف).
//   • مفتاح التزويد الكامل الذي يرجعه الـ RPC لا يُرجَع أبدًا —
//     آخر 4 محارف فقط.
//   • لا منطق dispatch هنا ولا نسخ لدوال whatsapp-dispatch —
//     البروكسي وسيط إداري فقط.
//   • النقر على رابط دفع ليس إثبات دفع أبدًا — لا مسار هنا يؤكد دفعة.
//
// الأسرار المطلوبة (على مشروع مدعوم):
//   AQAR_URL · AQAR_SERVICE_ROLE_KEY  (محقونة تلقائيًا SUPABASE_URL و
//   SUPABASE_ANON_KEY و SUPABASE_SERVICE_ROLE_KEY)
//   AQAR_ANON_KEY · DISPATCH_SECRET   (لطلب رمز التحقق فقط — ينادي
//   whatsapp-dispatch على مشروع عقار؛ غياب DISPATCH_SECRET يفشل
//   مغلقًا بـ service_not_configured، ولا يُقرأ أي سرّ أبدًا)
// ============================================================
// لا استيراد لأنواع Edge Runtime هنا عمدًا: esbuild لا يعرف تحميل
// ملفات `.d.ts`، والحزم المحلي شرط النشر عبر هذه الأدوات. الكائن
// العام `Deno` توفّره بيئة التشغيل (serve + env) كما في باقي دوال
// هذا المشروع التي تُحزَم بالطريقة نفسها.
import { CORS_HEADERS } from './_shared/cors.ts';
import {
  aqarServiceClient,
  json,
  mad3oomServiceClient,
  requireMad3oomAdmin,
  writeAudit,
} from './_shared/guard.ts';
import { mapProvisionReason } from './_shared/pure.ts';
import { buildOverview } from './_shared/overview.ts';
import {
  AqarFlowError,
  forwardInboxMessage,
  rentStatusForOwner,
  reportPaymentFromButton,
  resolvePlatformUserId,
  resolveTenantByPhoneSoft,
  selfServiceForOwner,
  verifyTenantCodeForOwner,
} from './_shared/aqar-flow.ts';
import {
  convertInboxMessageText,
  normalizeInboxMessageType,
  parseWaTimestamp,
} from './_shared/inbox.ts';
import { buildVerifyReplyText } from './_shared/verification-code.ts';
import {
  ProxyActionError,
  runV2Action,
  V2_ACTIONS,
} from './_shared/actions.ts';
import {
  PUSH_CONTROL_ACTIONS,
  resolveSessionOwnerId,
  runPushControlAction,
} from './_shared/push-control.ts';
import {
  customerChannels,
  resolveAqarOwnerId,
  sanitizeSettings,
  updateSettings,
} from './_shared/settings.ts';

const ACTIONS = new Set([
  'overview',
  'provision',
  'revoke',
  'settings_get',
  'settings_update',
  'payment_report',
  'rent_status',
  'verify_code',
  'request_verification_code',
  'inbox_forward',
  'self_service',
  ...V2_ACTIONS,
  ...PUSH_CONTROL_ACTIONS,
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

function nonEmptyStr(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

type Row = Record<string, unknown>;

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') {
    return json({ ok: false, error: 'method_not_allowed' }, 405);
  }

  let body: Row = {};
  try {
    body = (await req.json()) as Row;
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }
  const action = typeof body.action === 'string' ? body.action : '';
  if (!ACTIONS.has(action)) {
    return json({ ok: false, error: 'unknown_action' }, 404);
  }

  // البوابة أولًا — قبل قراءة أي معرّف بمعنى، وقبل أي عميل خدمة.
  // البند 30 (الجولة 2): التزويد/الإبطال أدمن رئيسي فقط؛ بقية الأفعال
  // تقبل الدعم أيضًا كما قبل.
  const ctx = await requireMad3oomAdmin(req, action, {
    mainAdminOnly: action === 'provision' || action === 'revoke',
  });
  if (ctx instanceof Response) return ctx;

  try {
    const mad3oom = mad3oomServiceClient();
    const aqar = aqarServiceClient();
    const mad3oomUrl = Deno.env.get('SUPABASE_URL')!;

    // ── overview ────────────────────────────────────────────────
    if (action === 'overview') {
      const data = await buildOverview({
        aqar,
        mad3oom,
        callerToken: ctx.token,
        mad3oomUrl,
      });
      return json({ ok: true, data });
    }

    // ── provision / revoke ──────────────────────────────────────
    if (action === 'provision' || action === 'revoke') {
      const platformUserId = body.platform_user_id;
      const phoneNumberId = body.phone_number_id;
      if (!isUuid(platformUserId)) {
        return json({ ok: false, error: 'معرّف العميل غير صالح' }, 400);
      }
      if (!nonEmptyStr(phoneNumberId)) {
        return json({ ok: false, error: 'معرّف الرقم مفقود' }, 400);
      }
      const channel = phoneNumberId.trim();

      if (action === 'provision') {
        const { data, error } = await mad3oom.rpc('aqar_provision_live_credential', {
          p_owner_user_id: platformUserId,
          p_phone_number_id: channel,
        });
        if (error) {
          console.error('aqar-admin-proxy: provision RPC failed:', error.message);
          return json({ ok: false, error: 'تعذّر التزويد' }, 500);
        }
        const row = (Array.isArray(data) ? data[0] : data) as Row | undefined;
        // ⚠️ الـ RPC يرجع `api_key` الكامل عند الإنشاء — لا يُرجَع أبدًا.
        // ما يخرج: النتيجة وآخر 4 محارف ومعرّف العميل فقط.
        return json({
          ok: true,
          data: {
            result: mapProvisionReason(row?.reason, row?.provisioned),
            key_last4: typeof row?.key_last4 === 'string' ? row.key_last4 : null,
            client_id: typeof row?.client_id === 'string' ? row.client_id : null,
            phone_number_id: typeof row?.phone_number_id === 'string' ? row.phone_number_id : channel,
          },
        });
      }

      const { data, error } = await mad3oom.rpc('aqar_revoke_live_credential', {
        p_owner_user_id: platformUserId,
        p_phone_number_id: channel,
      });
      if (error) {
        console.error('aqar-admin-proxy: revoke RPC failed:', error.message);
        return json({ ok: false, error: 'تعذّر الإبطال' }, 500);
      }
      const revoked = typeof data === 'number' ? data : 0;
      return json({ ok: true, data: { revoked_keys: revoked, phone_number_id: channel } });
    }

    // ── أفعال لوحة تحكم إشعارات الدفع ─────────────────────────────
    // مالك الجلسة نفسه (بلا platform_user_id في الجسم): يُحلّ من
    // `ctx.userId` قبل أي قراءة/كتابة. `send_custom_push` يُمرَّر رده
    // كما هو (الحالة والجسم — ومنه 429) بلا تغليف `{ok, data}`؛ بقية
    // الأفعال تُغلَّف كما هي عادة البروكسي.
    if (PUSH_CONTROL_ACTIONS.has(action)) {
      const ownerId = await resolveSessionOwnerId(aqar, ctx);
      const result = await runPushControlAction(action, { aqar, ctx, ownerId, body });
      if (action === 'send_custom_push') return json(result.body, result.status);
      return json({ ok: true, data: result.body }, result.status);
    }

    // ── أفعال v2 ──────────────────────────────────────────────────
    // كلها خلف الحارس نفسه؛ المعرّف الهدف يُترجَم لمالك عقار بعد
    // التفويض، ولا يُقبل معرّف عقار مباشرةً من المتصفح.
    if (V2_ACTIONS.has(action)) {
      const platformUserId = body.platform_user_id;
      if (!isUuid(platformUserId)) {
        return json({ ok: false, error: 'معرّف العميل غير صالح' }, 400);
      }
      const ownerId = await resolveAqarOwnerId(aqar, platformUserId);
      if (!ownerId) {
        return json({ ok: false, error: 'العميل غير مربوط بتطبيق عقار بعد' }, 400);
      }
      const data = await runV2Action(action, {
        aqar,
        mad3oom,
        ctx,
        mad3oomUrl,
        platformUserId,
        ownerId,
        body,
      });
      return json({ ok: true, data });
    }

    // ── payment_report / rent_status (مسار الردّ الآلي 25/26) ────────
    // المنادي أدمن مدعوم موثَّق فوق (requireMad3oomAdmin)؛ المالك هنا
    // مالك عقار يُحلّ من الحمولة نفسها (payment_report) أو من
    // platform_user_id (rent_status) — لا يُقبل مالك من المتصل مباشرةً.
    if (action === 'payment_report' || action === 'rent_status') {
      try {
        if (action === 'payment_report') {
          const buttonPayload =
            typeof body.button_payload === 'string' && body.button_payload.trim()
              ? body.button_payload.trim()
              : typeof body.outbox_id === 'string' && body.outbox_id.trim()
              ? `PAY_CONFIRM:${body.outbox_id.trim()}`
              : '';
          if (!buttonPayload) {
            return json({ ok: false, error: 'حمولة الزر مطلوبة (PAY_CONFIRM:<outbox_id>)' }, 400);
          }
          const result = await reportPaymentFromButton(
            aqar,
            buttonPayload,
            typeof body.note === 'string' ? body.note : undefined,
          );
          const platformUserId = await resolvePlatformUserId(aqar, result.aqar_owner_id).catch(() => null);
          await writeAudit({
            actor_user_id: ctx.userId,
            actor_email: ctx.email,
            target_user_id: platformUserId,
            action: 'aqar.flow.payment_reported',
            new_state: {
              payment_record_id: result.payment_record_id,
              amount: result.amount,
              period: result.period,
              status: result.status,
              duplicate: result.duplicate,
            },
            outcome: 'success',
          });
          return json({ ok: true, data: result });
        }

        // rent_status
        const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
        if (!phone) {
          return json({ ok: false, error: 'رقم هاتف المستأجر مطلوب' }, 400);
        }
        const platformUserId = body.platform_user_id;
        if (!isUuid(platformUserId)) {
          return json({ ok: false, error: 'معرّف العميل غير صالح' }, 400);
        }
        const result = await rentStatusForOwner(
          aqar,
          (platformId: string) => resolveAqarOwnerId(aqar, platformId),
          platformUserId,
          phone,
        );
        await writeAudit({
          actor_user_id: ctx.userId,
          actor_email: ctx.email,
          target_user_id: platformUserId,
          action: 'aqar.flow.rent_status_read',
          new_state: {
            apartment_number: result.apartment_number,
            rent_status: result.rent_status,
            amount_due: result.amount_due,
          },
          outcome: 'success',
        });
        return json({ ok: true, data: result });
      } catch (err) {
        if (err instanceof AqarFlowError) {
          return json({ ok: false, error: err.message, code: err.code }, err.status);
        }
        throw err;
      }
    }

    // ── verify_code / request_verification_code (رمز الواتساب 27) ─────
    // verify_code: المنادي أدمن مدعوم موثَّق فوق؛ المالك يُحلّ من
    // platform_user_id — لا يُقبل owner_id من المتصل مباشرةً أبدًا.
    // request_verification_code: المنادي أدمن مدعوم من لوحة عقار؛
    // السرّ التشغيلي (DISPATCH_SECRET) لا يغادر الخادم، وغيابه يفشل
    // مغلقًا بـ service_not_configured.
    if (action === 'verify_code') {
      try {
        const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
        if (!phone) {
          return json({ ok: false, error: 'رقم هاتف المستأجر مطلوب' }, 400);
        }
        const code = typeof body.code === 'string' ? body.code : '';
        if (!code.trim()) {
          return json({ ok: false, error: 'نص الرد بالرمز مطلوب' }, 400);
        }
        const platformUserId = body.platform_user_id;
        if (!isUuid(platformUserId)) {
          return json({ ok: false, error: 'معرّف العميل غير صالح' }, 400);
        }
        const ownerId = await resolveAqarOwnerId(aqar, platformUserId);
        if (!ownerId) {
          return json({ ok: false, error: 'العميل غير مربوط بتطبيق عقار بعد' }, 400);
        }
        const result = await verifyTenantCodeForOwner(aqar, ownerId, phone, code);
        const replyText = buildVerifyReplyText(result.result, result.attempts_left);
        await writeAudit({
          actor_user_id: ctx.userId,
          actor_email: ctx.email,
          target_user_id: platformUserId,
          action: result.verified ? 'aqar.flow.code_verified' : 'aqar.flow.code_verify_failed',
          // بلا رمز ولا هاش ولا رقم كامل — نتيجة التحقق وحدها.
          new_state: { verify_result: result.result },
          outcome: 'success',
        });
        return json({
          ok: true,
          data: {
            verified: result.verified,
            result: result.result,
            reason: result.reason,
            attempts_left: result.attempts_left,
            tenant_name: result.tenant_name,
            reply_text: replyText,
          },
        });
      } catch (err) {
        if (err instanceof AqarFlowError) {
          return json({ ok: false, error: err.message, code: err.code }, err.status);
        }
        throw err;
      }
    }

    // ── inbox_forward / self_service (صندوق ردود المستأجرين 1.1.1) ──
    // المنادي أدمن مدعوم موثَّق فوق؛ المالك يُحلّ من platform_user_id —
    // لا يُقبل owner_id من المتصل مباشرةً أبدًا. التوجيه كتابة فقط
    // (لا رد للمستأجر من هنا)؛ والخدمة الذاتية تُعيد نص الرد فيرسله
    // الـ flow بعقدة send_whatsapp.
    if (action === 'inbox_forward' || action === 'self_service') {
      try {
        const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
        if (!phone) {
          return json({ ok: false, error: 'رقم هاتف المستأجر مطلوب' }, 400);
        }
        const platformUserId = body.platform_user_id;
        if (!isUuid(platformUserId)) {
          return json({ ok: false, error: 'معرّف العميل غير صالح' }, 400);
        }
        const ownerId = await resolveAqarOwnerId(aqar, platformUserId);
        if (!ownerId) {
          return json({ ok: false, error: 'العميل غير مربوط بتطبيق عقار بعد' }, 400);
        }

        if (action === 'inbox_forward') {
          const waMessageId = typeof body.wa_message_id === 'string' ? body.wa_message_id.trim() : '';
          if (!waMessageId) {
            return json({ ok: false, error: 'معرّف رسالة واتساب مطلوب' }, 400);
          }
          const messageType = normalizeInboxMessageType(body.message_type);
          const messageText = convertInboxMessageText(
            messageType,
            typeof body.message_text === 'string' ? body.message_text : null,
          );
          const waTimestamp = parseWaTimestamp(body.wa_timestamp);
          const tenant = await resolveTenantByPhoneSoft(aqar, ownerId, phone);
          const result = await forwardInboxMessage(aqar, ownerId, {
            tenantId: tenant ? tenant.id : null,
            waMessageId,
            messageType,
            messageText,
            fromNumber: phone,
            waTimestamp,
          });
          await writeAudit({
            actor_user_id: ctx.userId,
            actor_email: ctx.email,
            target_user_id: platformUserId,
            action: 'aqar.flow.inbox_forwarded',
            // بلا نص رسالة ولا رقم كامل — المستأجر والنوع وحدها.
            new_state: { tenant_id: tenant ? tenant.id : null, message_type: messageType },
            outcome: 'success',
          });
          return json({
            ok: true,
            data: {
              forwarded: result.forwarded,
              message_id: result.message_id,
              tenant_id: tenant ? tenant.id : null,
            },
          });
        }

        // self_service
        const text = typeof body.text === 'string' ? body.text : '';
        const result = await selfServiceForOwner(aqar, ownerId, phone, text);
        await writeAudit({
          actor_user_id: ctx.userId,
          actor_email: ctx.email,
          target_user_id: platformUserId,
          action: 'aqar.flow.self_service_reply',
          // النيّة وحدها — بلا نص رسالة ولا مبلغ.
          new_state: { intent: result.intent },
          outcome: 'success',
        });
        return json({
          ok: true,
          data: {
            intent: result.intent,
            reply_text: result.reply_text,
            tenant_name: result.tenant_name,
            tenant_id: result.tenant_id,
          },
        });
      } catch (err) {
        if (err instanceof AqarFlowError) {
          return json({ ok: false, error: err.message, code: err.code }, err.status);
        }
        throw err;
      }
    }

    if (action === 'request_verification_code') {
      const platformUserId = body.platform_user_id;
      if (!isUuid(platformUserId)) {
        return json({ ok: false, error: 'معرّف العميل غير صالح' }, 400);
      }
      const tenantId = body.tenant_id;
      if (!isUuid(tenantId)) {
        return json({ ok: false, error: 'معرّف المستأجر غير صالح' }, 400);
      }
      const ownerId = await resolveAqarOwnerId(aqar, platformUserId);
      if (!ownerId) {
        return json({ ok: false, error: 'العميل غير مربوط بتطبيق عقار بعد' }, 400);
      }
      // الأسرار من بيئة Supabase حصرًا — لا تُقرأ قيمها أبدًا خارج هذا
      // الموضع، ولا تصل المتصفح. غياب أيٍّ منها ⇒ فشل مغلق 503.
      const aqarUrl = (Deno.env.get('AQAR_URL') ?? '').replace(/\/+$/, '');
      const dispatchSecret = Deno.env.get('DISPATCH_SECRET') ?? '';
      const aqarAnonKey = Deno.env.get('AQAR_ANON_KEY') ?? '';
      if (!aqarUrl || !dispatchSecret || !aqarAnonKey) {
        throw new Error('إعدادات طلب رمز التحقق غير مكتملة');
      }
      const dispatchRes = await fetch(`${aqarUrl}/functions/v1/whatsapp-dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // الحارس الفعلي — يقرؤه gate.ts في dispatch.
          'x-dispatch-secret': dispatchSecret,
          // لاجتياز بوابة Supabase فقط (verify_jwt = true على dispatch).
          // المفتاح عام، وgate.ts لا يقرؤه، فهو ليس تفويضًا بل تذكرة
          // دخول للبوابة — كما في aqar-auth تمامًا.
          Authorization: `Bearer ${aqarAnonKey}`,
          apikey: aqarAnonKey,
        },
        body: JSON.stringify({
          action: 'send_verification_code',
          owner_id: ownerId,
          tenant_id: tenantId,
        }),
      });
      const dispatchData = (await dispatchRes.json().catch(() => ({}))) as Row;
      if (!dispatchRes.ok || dispatchData?.ok !== true || dispatchData?.sent !== true) {
        console.error(
          'aqar-admin-proxy: request_verification_code فشل عند dispatch:',
          dispatchRes.status,
          typeof dispatchData?.error === 'string' ? dispatchData.error : '',
        );
        return json({ ok: false, error: 'تعذّر طلب رمز التحقق' }, 502);
      }
      await writeAudit({
        actor_user_id: ctx.userId,
        actor_email: ctx.email,
        target_user_id: platformUserId,
        action: 'aqar.flow.code_requested',
        new_state: { tenant_id: tenantId },
        outcome: 'success',
      });
      return json({
        ok: true,
        data: {
          sent: true,
          tenant_id: tenantId,
          code_expires_at: typeof dispatchData.code_expires_at === 'string'
            ? dispatchData.code_expires_at
            : null,
          message_id: typeof dispatchData.message_id === 'string' ? dispatchData.message_id : null,
        },
      });
    }

    // ── settings_get / settings_update ──────────────────────────
    const platformUserId = body.platform_user_id;
    if (!isUuid(platformUserId)) {
      return json({ ok: false, error: 'معرّف العميل غير صالح' }, 400);
    }
    const channels = await customerChannels(mad3oom, platformUserId);

    if (action === 'settings_get') {
      const ownerId = await resolveAqarOwnerId(aqar, platformUserId);
      let settings = null;
      if (ownerId) {
        const { data, error } = await aqar
          .from('integration_settings')
          .select('send_mode, default_recipient, selected_phone_number_id, collection_phone, enabled, whatsapp_phone_number, provider, link_source')
          .eq('owner_id', ownerId)
          .maybeSingle();
        if (error) throw new Error(`تعذّرت قراءة الإعدادات: ${error.message}`);
        settings = sanitizeSettings((data ?? null) as Row | null);
      }
      return json({ ok: true, data: { settings, channels } });
    }

    // settings_update
    const ownerId = await resolveAqarOwnerId(aqar, platformUserId);
    if (!ownerId) {
      return json({ ok: false, error: 'العميل غير مربوط بتطبيق عقار بعد' }, 400);
    }
    const result = await updateSettings(aqar, ownerId, body.patch ?? {}, channels);
    if (!result.ok) {
      return json({ ok: false, error: result.errors.join(' — ') }, 400);
    }
    await writeAudit({
      actor_user_id: ctx.userId,
      actor_email: ctx.email,
      target_user_id: platformUserId,
      action: 'aqar.settings.updated',
      new_state: result.settings,
      outcome: 'success',
    });
    return json({ ok: true, data: { settings: result.settings } });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'خطأ غير متوقّع';
    console.error(`aqar-admin-proxy: فشل ${action}:`, message);
    if (err instanceof ProxyActionError) {
      const body: Record<string, unknown> = { ok: false, error: message };
      if (err.reason) body.reason = err.reason;
      return json(body, err.status);
    }
    if (message.includes('غير مكتملة')) {
      return json({ ok: false, error: 'service_not_configured' }, 503);
    }
    return json({ ok: false, error: 'internal_error' }, 500);
  }
});
