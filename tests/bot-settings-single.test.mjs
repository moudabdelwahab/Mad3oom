/**
 * bot_settings — إصلاح bare .single() (audit #7): ‏chat-logic.js:1817 وchat-widget.js:939.
 *
 * السياق الحي: bot_settings فيها 3 صفوف حيًا (تحقق 2026-12-06)، وbare ‎.single()‎
 * يرفضه PostgREST بـ PGRST116 «JSON object requested, multiple (or no) rows returned»
 * حين تكون الصفوف ≠ 1 — أي أن تحميل إعدادات البوت كان يفشل دائمًا على 3 صفوف.
 * النمط الصحيح ‎.limit(1).maybeSingle()‎ موجود أصلًا في assets/js/admin/settings.js:163.
 *
 * ما يثبته هذا الاختبار (بلا خادم حي):
 *   1. عقد PostgREST الموثَّق، ممثَّلًا بنموذج صغير صريح: ‎.single()‎ يخطئ حين
 *      تكون الصفوف 0 أو 2+، و‎.limit(1).maybeSingle()‎ يعيد الصف الأول أو null بلا خطأ.
 *      النموذج يمثّل السلوك الموثَّق لا خادمًا حيًا؛ والفشل الحي نفسه مثبَت من
 *      عدد الصفوف الحي (3 صفوف في bot_settings، تحقق 2026-12-06) + رمز PGRST116
 *      الذي يعيده PostgREST لهذا الشكل من الاستعلام.
 *   2. الاستعلامان المُصلَحان بالنص الحرفي من الملفين يعملان على 0/1/3 صفوف بلا خطأ.
 *   3. لا bare ‎.single()‎ على bot_settings في أي ملف بالمستودع.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * نموذج مصغّر لعقد PostgREST لاستعلام صف واحد، كما توثّقه رسالة الخطأ PGRST116:
 *   - single(): يخطئ ما لم تكن النتيجة صفًا واحدًا بالضبط.
 *   - maybeSingle(): يعيد الصف أو null، ولا يخطئ على 0 صفوف؛ ومع أكثر من صف
 *     يخطئ هو الآخر ما لم يُقيَّد الاستعلام — لذا يلزم limit(1) قبله.
 *   - limit(1): يقصّ النتيجة إلى صف واحد قبل single/maybeSingle.
 */
function postgrestSingle(rows, { limit, maybe } = {}) {
    const capped = typeof limit === 'number' ? rows.slice(0, limit) : rows;
    if (capped.length === 1) return { data: capped[0], error: null };
    if (capped.length === 0) {
        return maybe
            ? { data: null, error: null }
            : { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
    }
    return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
}

const row = (id) => ({ id, system_prompt: `prompt-${id}` });
const FIXTURES = { zero: [], one: [row('a')], three: [row('a'), row('b'), row('c')] };

test('العقد: bare .single() يخطئ على 0 و3 صفوف (فشل PGRST116 الحي)، وينجح على صف واحد', () => {
    for (const [name, rows] of Object.entries(FIXTURES)) {
        const r = postgrestSingle(rows, {});
        if (rows.length === 1) assert.equal(r.error, null, name);
        else assert.equal(r.error?.code, 'PGRST116', name);
    }
});

test('الإصلاح: .limit(1).maybeSingle() يعيد الصف الأول أو null بلا خطأ على 0/1/3 صفوف', () => {
    assert.deepEqual(postgrestSingle(FIXTURES.zero, { limit: 1, maybe: true }), { data: null, error: null });
    assert.deepEqual(postgrestSingle(FIXTURES.one, { limit: 1, maybe: true }).data, row('a'));
    const three = postgrestSingle(FIXTURES.three, { limit: 1, maybe: true });
    assert.equal(three.error, null);
    assert.deepEqual(three.data, row('a'));
    // بلا limit(1) كان maybeSingle سيخطئ هو الآخر على 3 صفوف — القيد جزء من الإصلاح
    assert.equal(postgrestSingle(FIXTURES.three, { maybe: true }).error?.code, 'PGRST116');
});

test('المصدران المُصلَحان يستعملان النمط الصحيح حرفيًا، بلا bare .single() على bot_settings', () => {
    for (const file of ['assets/js/chat-logic.js', 'chat-widget.js']) {
        const src = readFileSync(path.join(ROOT, file), 'utf8');
        assert.match(src, /\.from\('bot_settings'\)\.select\('\*'\)\.limit\(1\)\.maybeSingle\(\)/, file);
        assert.doesNotMatch(src, /\.from\('bot_settings'\)\.select\('\*'\)\.single\(\)/, file);
    }
    // والنمط المرجعي نفسه ما زال في settings.js:163
    const settings = readFileSync(path.join(ROOT, 'assets/js/admin/settings.js'), 'utf8');
    assert.match(settings, /\.from\('bot_settings'\)\.select\('\*'\)\.limit\(1\)\.maybeSingle\(\)/);
});

test('لا bare .single() على bot_settings في أي ملف JS/HTML بالمستودع', () => {
    const bad = [];
    const walk = (dir) => {
        for (const name of readdirSync(dir)) {
            if (name === 'node_modules' || name === '.git') continue;
            const p = path.join(dir, name);
            if (statSync(p).isDirectory()) walk(p);
            else if (/\.(js|mjs|html|ts)$/.test(name)) {
                const src = readFileSync(p, 'utf8');
                if (/from\('bot_settings'\)[^;]*\.single\(\)/.test(src.replace(/\s+/g, ' '))) bad.push(p);
            }
        }
    };
    walk(ROOT);
    assert.deepEqual(bad, []);
});
