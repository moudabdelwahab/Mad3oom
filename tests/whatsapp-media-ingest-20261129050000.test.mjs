/**
 * استقبال ميديا واتساب (20261129050000) — فحوص ساكنة بلا DOM ولا شبكة:
 *   ① الترحيل: wa_insert_inbound_message موسَّعة بـ 4 بارامترات ميديا
 *      اختيارية، والنسخة القديمة مسحوبة، وbucket خاص whatsapp-media
 *      مع سياسة قراءة للمالك/فريق المنصة فقط
 *   ② whatsapp-graph-request: إرسال الميديا يحفظ media_id في raw_data
 *      واسم الملف في file_name حتى لا تنكسر الصورة الصادرة بعد التحديث
 * المنطق الخادمي (SQL) لم يُطبَّق لايف بعد — هذه الفحوص ساكنة على الملفات
 * فقط، والتطبيق الحي بأمر محمود.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const MIGRATION = read('migrations/20261129050000_whatsapp_media_ingest.sql');
const GRAPH_REQUEST = read('supabase/functions/whatsapp-graph-request/index.ts');

// ── ① الترحيل ─────────────────────────────────────────────────────────
test('① الترحيل: الدالة الموسَّعة بـ 4 بارامترات ميديا اختيارية', () => {
    for (const p of ['p_file_url text default null', 'p_file_name text default null',
        'p_mime_type text default null', 'p_file_size bigint default null']) {
        assert.match(MIGRATION, new RegExp(p.replace(/ /g, '\\s+')), `البارامتر ${p} غائب من الترحيل`);
    }
    assert.match(MIGRATION, /drop function if exists public\.wa_insert_inbound_message\(uuid, text, text, text, text, text, text, text, timestamptz, jsonb\)/,
        'سحب النسخة القديمة (10 بارامترات) غائب — توقيعان متوازيان يربكان PostgREST');
    assert.match(MIGRATION, /file_url, file_name, mime_type, file_size, attachment_type/,
        'الـ INSERT لا يحفظ حقول الميديا');
    assert.match(MIGRATION, /case when p_file_url is not null then p_message_type else null end/,
        'attachment_type لا يُملأ بنوع الرسالة عند وجود ميديا');
    assert.match(MIGRATION, /on conflict \(user_id, wa_message_id\) where direction = 'inbound' do nothing/,
        'قيد منع التكرار غائب من الـ INSERT الموسَّع');
});

test('① الترحيل: المنح كما في 063 — بلا تنفيذ لعميل', () => {
    assert.match(MIGRATION, /revoke all on function public\.wa_insert_inbound_message\(uuid, text, text, text, text, text, text, text, timestamptz, jsonb, text, text, text, bigint\)/,
        'سحب المنح عن التوقيع الجديد غائب');
    assert.match(MIGRATION, /grant execute on function public\.wa_insert_inbound_message\(uuid, text, text, text, text, text, text, text, timestamptz, jsonb, text, text, text, bigint\)\s+to service_role/,
        'منح التنفيذ لـ service_role غائب');
});

test('① الترحيل: bucket خاص whatsapp-media مع سياسة قراءة فقط', () => {
    assert.match(MIGRATION, /insert into storage\.buckets \(id, name, public, file_size_limit, allowed_mime_types\)/,
        'إنشاء الـ bucket غائب');
    assert.match(MIGRATION, /'whatsapp-media', 'whatsapp-media', false, 33554432/,
        'الـ bucket ليس خاصاً أو حد الحجم ليس 32MB');
    assert.match(MIGRATION, /create policy whatsapp_media_read_own_or_staff on storage\.objects for select to authenticated/,
        'سياسة القراءة غائبة');
    assert.match(MIGRATION, /is_platform_staff\(\) or \(storage\.foldername\(name\)\)\[1\] = \(auth\.uid\(\)\)::text/,
        'سياسة القراءة لا تقيد بالمالك أو فريق المنصة');
    assert.doesNotMatch(MIGRATION, /for insert to authenticated/,
        'سياسة رفع للعميل موجودة — الرفع من الويبهوك بدور service_role فقط');
    assert.match(MIGRATION, /raise exception '20261129050000: bucket whatsapp-media ناقص أو عام'/,
        'كتلة التحقق لا تفحص الـ bucket');
    assert.match(MIGRATION, /pronargs = 14/, 'كتلة التحقق لا تفحص التوقيع الموسَّع');
});

// ── ② الصادر ──────────────────────────────────────────────────────────
test('② الصادر: sendMedia يحفظ media_id في raw_data واسم الملف', () => {
    assert.match(GRAPH_REQUEST, /const isMediaSend = operation === "sendMedia"/,
        'تمييز إرسال الميديا غائب من كتلة الحفظ');
    assert.match(GRAPH_REQUEST, /media_id: payload\.mediaId/,
        'معرّف ميتا للميديا لا يُحفظ في raw_data — الصورة الصادرة تنكسر بعد التحديث');
    assert.match(GRAPH_REQUEST, /file_name: isMediaSend \? \(payload\.fileName \|\| null\) : null/,
        'اسم الملف لا يُحفظ في الصف الصادر');
    assert.doesNotMatch(GRAPH_REQUEST, /file_url: isMediaSend/,
        'file_url يُبنى من media_id — المعرّف ليس رابطاً ولا يجوز اختلاقه');
});
