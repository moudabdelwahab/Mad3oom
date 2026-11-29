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
//   • أفعال v2 (عقد docs/aqar-proxy-contract-v2.md — كلها خلف الحارس
//     نفسه، بلا نموذج صلاحيات جديد): `kpis` و`aging` (البند 5، الجولة 2)
//     و`apartment_detail` و`apartment_set_rate` (عمولة التحصيل % لكل
//     شقة — البند 7(ج)، الجولة 2) و`tenant_detail` و`payments` و`outbox`
//     (+ `outbox_retry` / `outbox_skip`) و`payment_confirm` /
//     `payment_reject` و`report_monthly` و`tenant_statement` و
//     `alerts_report` و`send_test` (يرسل فعلًا عبر whatsapp-graph-request
//     بتوكن المنادي). `receipt_upload` / `receipt_confirm` (بُني بقرار
//     محمود: النقل signed URL).
// التفعيل/التعطيل وتبديل القالب لا يمران من هنا: الصفحة تنادي
// `aqar_set_enabled` و`integration_template_upsert` مباشرةً من
// المتصفح، وهما يفحصان الأدمن بنفسهما.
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
  ProxyActionError,
  runV2Action,
  V2_ACTIONS,
} from './_shared/actions.ts';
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
  ...V2_ACTIONS,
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
