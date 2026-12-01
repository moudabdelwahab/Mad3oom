// =============================================================================
// _shared/guard.ts — بوابة كل طلب على aqar-admin-proxy
// =============================================================================
// يربط قرار التفويض بالتحقق الفعلي من Auth وبسجلّ التدقيق.
//
// ثلاث قواعد لا تُخرَق (من admin-api، مكيفة لمشروع مدعوم):
//   1. لا يُنشأ عميل خدمة قبل نجاح التفويض — ولا يُستخدم عميل الخدمة
//      لقراءة أي بيانات قبلها. الاستثناء الوحيد الموثّق: كتابة صفّ
//      التدقيق عند الرفض (كما في admin-api تمامًا) — إدراج فقط، بلا قراءة.
//   2. الرفض يُرَدّ عليه بـ403 مقتضبة بلا تفاصيل — والسبب يُسجَّل داخليًا.
//   3. كل محاولة مرفوضة تُكتب في سجلّ التدقيق: محاولة الوصول معلومة أمنية.
//
// اختلاف موثّق عن admin-api (لا تعارض خفيّ):
//   • admin-api يتحقق من بريد أدمن واحد عبر سرّ ADMIN_EMAIL على مشروع
//     عقار. هنا المنادي أدمن مدعوم، فيُتحقق منه بنموذج مدعوم نفسه:
//     `is_main_admin()` أو `is_support_user()` (دالتا SECURITY DEFINER
//     تستخدمان auth.uid() للمنادي) — وهو نفس شريط aqar_set_enabled.
//     لا يوجد مفهوم ADMIN_EMAIL على مدعوم، فلا سرّ إضافي يُضبط.
//     استثناء (البند 30، الجولة 2): `provision` و`revoke` أدمن رئيسي
//     فقط — `is_main_admin()` وحدها، والدعم لا يكفي لهما.
//   • التدقيق يُكتب في `public.aqar_admin_audit_log` على مشروع مدعوم
//     (لا `aqar.admin_audit_log` على عقار): الإجراءات المُدقَّقة هنا
//     إجراءات إدارية على مدعوم، والـ RPCs نفسها (التزويد/الإبطال/
//     التفعيل) تدقّق في هذا الجدول نفسه — فيبقى للصفحة سجلّ تدقيق
//     واحد تقرؤه. التزويد/الإبطال الناجحان لا يُدقَّقا هنا مرة ثانية
//     لأن الـ RPC يدقّقهما أصلًا؛ البروكسي يدقّق الرفض وتحديث الإعدادات
//     والأخطاء التي تمنع الـ RPC من العمل.
//   • verify_jwt = true على البوابة (طبقة أولى): طلب بلا JWT يُرفَض
//     بـ401 قبل تنفيذ أي كود. لكن أي مستخدم مدعوم مصادَق يملك JWT
//     صالحًا، فالفحص الخادميّ هنا هو الحارس الحقيقي.
// =============================================================================
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CORS_HEADERS } from './cors.ts';

export interface AdminContext {
  email: string;
  userId: string;
  /** توكن المنادي الخام — يُمرَّر كما هو إلى `validate-meta-billing` فقط. */
  token: string;
  ip: string;
  userAgent: string;
}

export type DenyReason = 'missing_token' | 'invalid_session' | 'not_admin';

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

/** يستخرج التوكن من `Bearer <token>`. أي شكل آخر = لا توكن. */
export function extractBearer(header: unknown): string {
  if (typeof header !== 'string') return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function clientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for') ?? '';
  return forwarded.split(',')[0].trim() || req.headers.get('cf-connecting-ip') || '';
}

/** عميل مشروع مدعوم بصلاحية الخدمة. يُنشأ بعد التفويض فقط. */
export function mad3oomServiceClient(): SupabaseClient<any, 'public', any> {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('إعدادات مشروع مدعوم غير مكتملة');
  return createClient<any, 'public', any>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * عميل مشروع عقار بصلاحية الخدمة (المخطط `aqar`). يُنشأ بعد التفويض فقط
 * ولا يخرج من هذه الدالة. يقرأ الأسرار من بيئة Supabase حصرًا —
 * لا تُقرأ قيم AQAR_URL / AQAR_SERVICE_ROLE_KEY أبدًا خارج الدالة.
 */
export function aqarServiceClient(): SupabaseClient<any, 'aqar', any> {
  const url = Deno.env.get('AQAR_URL');
  const key = Deno.env.get('AQAR_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('إعدادات مشروع عقار غير مكتملة');
  return createClient<any, 'aqar', any>(url, key, {
    db: { schema: 'aqar' },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * إعدادات نداء whatsapp-dispatch على مشروع عقار — تُقرأ هنا فقط، في
 * الملف الذي يملك قاعدة الأسرار، ويُمرَّر الناتج جاهزًا لمن يحتاجه.
 * السابقة في المشروع نفسه: `aqar-auth` يقرأ `AQAR_URL` و`AQAR_ANON_KEY`
 * من بيئة مدعوم للنداء نفسه؛ و`DISPATCH_SECRET` هو سرّ المشغّل العام
 * في الـ dispatch (كل المسارات) لا سرّ التزويد المحدود. غياب أيّ
 * منها ⇒ null، والمتصل يفشل مغلقًا بـ 503 بلا أي إرسال.
 * (البوابة على الـ dispatch `verify_jwt = true`، فالـ bearer مطلوب
 * مع `x-dispatch-secret` — كما يفعل `aqar-auth`.)
 */
export function dispatchCallConfig(): { url: string; secret: string; anonKey: string } | null {
  const base = (Deno.env.get('AQAR_URL') ?? '').replace(/\/+$/, '');
  const secret = Deno.env.get('DISPATCH_SECRET') ?? '';
  const anonKey = Deno.env.get('AQAR_ANON_KEY') ?? '';
  if (!base || !secret || !anonKey) return null;
  return { url: `${base}/functions/v1/whatsapp-dispatch`, secret, anonKey };
}

/**
 * يكتب صفًّا في سجلّ التدقيق على مدعوم. لا يرمي أبدًا: فشل التسجيل
 * يجب ألّا يحوّل رفضًا سليمًا إلى خطأ 500 يخفي ما جرى.
 */
export async function writeAudit(entry: {  actor_user_id?: string | null;
  actor_email?: string | null;
  target_user_id?: string | null;
  action: string;
  phone_number_id?: string | null;
  previous_state?: unknown;
  new_state?: unknown;
  reason?: string | null;
  outcome?: 'success' | 'denied' | 'error';
}): Promise<void> {
  try {
    await mad3oomServiceClient().from('aqar_admin_audit_log').insert({
      actor_user_id: entry.actor_user_id ?? null,
      actor_email: entry.actor_email ?? null,
      target_user_id: entry.target_user_id ?? null,
      action: entry.action,
      phone_number_id: entry.phone_number_id ?? null,
      previous_state: entry.previous_state ?? null,
      new_state: entry.new_state ?? null,
      reason: entry.reason ?? null,
      outcome: entry.outcome ?? 'success',
    });
  } catch (err) {
    console.error(
      'aqar-admin-proxy: تعذّرت كتابة سجلّ التدقيق:',
      err instanceof Error ? err.message : String(err),
    );
  }
}

async function auditDenial(
  reason: DenyReason,
  email: string | null,
  userId: string | null,
  action: string,
): Promise<void> {
  console.error(`aqar-admin-proxy: رفض الوصول (${reason}) على ${action}`);
  await writeAudit({
    actor_user_id: userId,
    actor_email: email || '(unknown)',
    action: 'aqar_admin_proxy.access_denied',
    reason: `${reason}:${action}`,
    outcome: 'denied',
  });
}

/**
 * البوابة. تُرجع سياق الأدمن عند النجاح، أو Response جاهزة عند الرفض.
 *
 * التحقق من الجلسة يتم بسؤال Auth (`getUser`) بمفتاح anon — لا فكّ JWT
 * يدويًا ولا ثقة بحمولته: التوقيع والانتهاء والإبطال كلها مسؤولية Auth
 * وحده. ثم يُفحص الأدمن باستدعاء `is_main_admin()` / `is_support_user()`
 * بعميل المنادي نفسه (auth.uid() = المنادي) — فلا يملك المنادي انتحال
 * هوية أدمن بتمرير معرّف في الجسم: كل معرّف هدف يأتي بعد التفويض.
 *
 * البند 30 (الجولة 2): مع `mainAdminOnly: true` لا يكفي الدعم —
 * التزويد/الإبطال أدمن رئيسي فقط (`is_main_admin()` وحدها)؛ بقية
 * الأفعال تقبل الأدمن الرئيسي أو الدعم كما قبل.
 */
export async function requireMad3oomAdmin(
  req: Request,
  action: string,
  opts: { mainAdminOnly?: boolean } = {},
): Promise<AdminContext | Response> {
  const authorization = req.headers.get('Authorization');
  const ip = clientIp(req);
  const userAgent = req.headers.get('user-agent') ?? '';

  const token = extractBearer(authorization);
  if (!token) {
    await auditDenial('missing_token', null, null, action);
    return json({ ok: false, error: 'forbidden' }, 403);
  }

  let email: string | null = null;
  let userId: string | null = null;
  try {
    const anon = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    const { data, error } = await anon.auth.getUser(token);
    if (error || !data?.user) {
      await auditDenial('invalid_session', null, null, action);
      return json({ ok: false, error: 'forbidden' }, 403);
    }
    email = data.user.email ?? null;
    userId = data.user.id;

    const { data: isMain, error: mainErr } = await anon.rpc('is_main_admin');
    if (mainErr) throw new Error('تعذّر فحص صلاحية الأدمن');
    if (isMain === true) {
      // أدمن رئيسي — يمرّ لكل الأفعال.
    } else if (opts.mainAdminOnly) {
      // البند 30: التزويد/الإبطال أدمن رئيسي فقط — الدعم لا يكفي.
      await auditDenial('not_admin', email, userId, action);
      return json({ ok: false, error: 'forbidden' }, 403);
    } else {
      const { data: isSupport, error: supportErr } = await anon.rpc('is_support_user');
      if (supportErr) throw new Error('تعذّر فحص صلاحية الأدمن');
      if (isSupport !== true) {
        await auditDenial('not_admin', email, userId, action);
        return json({ ok: false, error: 'forbidden' }, 403);
      }
    }
  } catch (err) {
    console.error(
      'aqar-admin-proxy: تعذّر التحقق من الأدمن:',
      err instanceof Error ? err.message : String(err),
    );
    return json({ ok: false, error: 'service_error' }, 503);
  }

  return { email: email ?? '', userId: userId ?? '', token, ip, userAgent };
}
