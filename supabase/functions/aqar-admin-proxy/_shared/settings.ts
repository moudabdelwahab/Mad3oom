// =============================================================================
// _shared/settings.ts — قراءة إعدادات عقار وتحديثها عبر البروكسي
// =============================================================================
// الإعدادات تعيش في `aqar.integration_settings` على مشروع عقار، مفتاحها
// `owner_id` (معرّف مستخدم عقار). المنادي يمرّر `platform_user_id`
// (مدعوم)، فيُترجَم عبر `aqar.platform_identities` — لا يثق البروكسي
// بأي معرّف عقار يأتي من المتصفح مباشرةً.
//
// الحقول المسموح حفظها هي ما تقرؤه الصفحة فقط (قائمة بيضاء صريحة)؛
// أي حقل آخر في الـ patch يُسقَط ولا يُكتَب. والتحقق خادميّ مرآة
// لـ `validateSettingsPatch` في `utils/aqar-admin.js` — تحقق المتصفح
// وحده لا يكفي، فالجسم يصل الخادم مباشرةً.
// =============================================================================
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { validateSettingsPatch } from './pure.ts';

export interface AqarSettings {
  send_mode: string | null;
  default_recipient: string | null;
  selected_phone_number_id: string | null;
  collection_phone: string | null;
  enabled: boolean | null;
  whatsapp_phone_number: string | null;
  provider: string | null;
  link_source: string | null;
}

/** يقتصر على الحقول التي تقرؤها الصفحة — لا شيء آخر يخرج. */
export function sanitizeSettings(row: Record<string, unknown> | null): AqarSettings | null {
  if (!row) return null;
  const s = (k: string): string | null => (typeof row[k] === 'string' ? (row[k] as string) : null);
  return {
    send_mode: s('send_mode'),
    default_recipient: s('default_recipient'),
    selected_phone_number_id: s('selected_phone_number_id'),
    collection_phone: s('collection_phone'),
    enabled: typeof row.enabled === 'boolean' ? (row.enabled as boolean) : null,
    whatsapp_phone_number: s('whatsapp_phone_number'),
    provider: s('provider'),
    link_source: s('link_source'),
  };
}

/**
 * يترجم `platform_user_id` (مدعوم) إلى `owner_id` على عقار عبر
 * `platform_identities`. لا هوية ⇒ null (عميل بلا ربط عقار بعد —
 * الإعدادات تُرجَع null لا خطأ).
 */
export async function resolveAqarOwnerId(
  aqar: SupabaseClient<any, 'aqar', any>,
  platformUserId: string,
): Promise<string | null> {
  const { data, error } = await aqar
    .from('platform_identities')
    .select('app_user_id')
    .eq('platform_user_id', platformUserId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as Record<string, unknown>;
  return typeof row.app_user_id === 'string' ? row.app_user_id : null;
}

export interface CustomerChannel {
  phone_number_id: string;
  phone_number: string;
  status: string;
}

/**
 * قنوات العميل من تكاملات مدعوم — نفس المصدر الذي تتحقق منه الصفحة
 * نفسها عند حفظ الإعدادات (احتياطيها `customer.channels`).
 */
export async function customerChannels(
  mad3oom: SupabaseClient<any, 'public', any>,
  platformUserId: string,
): Promise<CustomerChannel[]> {
  const { data, error } = await mad3oom
    .from('integrations')
    .select('metadata')
    .eq('user_id', platformUserId)
    .eq('provider', 'whatsapp');
  if (error || !data) return [];
  return (data as Array<Record<string, unknown>>)
    .map((r) => {
      const meta = (r.metadata ?? {}) as Record<string, unknown>;
      return {
        phone_number_id: typeof meta.phone_number_id === 'string' ? meta.phone_number_id : '',
        phone_number: typeof meta.phone_number === 'string' ? meta.phone_number : '',
        status: '',
      };
    })
    .filter((c) => c.phone_number_id !== '');
}

export type SettingsUpdateResult =
  | { ok: true; settings: AqarSettings | null }
  | { ok: false; errors: string[] };

/**
 * يحدّث إعدادات مالك عقار (إدراج عند الغياب). يكتب الحقول المقدَّمة
 * فقط — لا يمسّ سواها. `channels` للتحقق من الرقم المختار.
 */
export async function updateSettings(
  aqar: SupabaseClient<any, 'aqar', any>,
  ownerId: string,
  patch: unknown,
  channels: CustomerChannel[],
): Promise<SettingsUpdateResult> {
  const check = validateSettingsPatch(patch, channels);
  if (!check.ok) return { ok: false, errors: check.errors };
  const p = patch as Record<string, unknown>;
  const update: Record<string, unknown> = {};
  if (p.send_mode !== undefined) update.send_mode = p.send_mode;
  if (p.default_recipient !== undefined) update.default_recipient = p.default_recipient;
  if (p.selected_phone_number_id !== undefined) update.selected_phone_number_id = p.selected_phone_number_id;
  if (p.collection_phone !== undefined) update.collection_phone = p.collection_phone;
  if (p.enabled !== undefined) update.enabled = p.enabled;
  if (Object.keys(update).length === 0) {
    return { ok: false, errors: ['لا توجد حقول صالحة للحفظ'] };
  }
  const { data, error } = await aqar
    .from('integration_settings')
    .upsert({ owner_id: ownerId, ...update }, { onConflict: 'owner_id' })
    .select()
    .single();
  if (error) throw new Error(`تعذّر حفظ الإعدادات: ${error.message}`);
  return { ok: true, settings: sanitizeSettings(data as Record<string, unknown>) };
}
