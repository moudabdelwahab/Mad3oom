/**
 * اختبارات الشريط الإعلاني (ads-ticker.js) وترحيل 180 — 2026-12-11.
 *
 * السياق: سُجّل فشل fetch واحد لطلب ads_settings من customer-dashboard
 * (2026-12-11 00:01). الطلب نفسه سليم الشكل حيًا (200)، والفشل عابر
 * شبكيًا، لكن: ① الجدول حيًا بلا أي سياسة RLS فالقراءة [] دائمًا وحفظ
 * الإدارة مرفوض — يصلحه ترحيل 180؛ ② console.error في ads-ticker كان
 * يلوّث site_errors عبر error-tracker رغم أن الشريط اختياري.
 * فحص نصي ثابت (لا تنفيذ لكود المتصفح هنا).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function read(path) {
    return readFileSync(new URL(path, import.meta.url), 'utf8');
}

const ticker = read('../ads-ticker.js');
const migration = read('../migrations/180_ads_settings_rls.sql');
const rollback = read('../migrations/_rollback/180_ads_settings_rls.down.sql');

test('ads-ticker: يطلب الأعمدة اللازمة فقط من ads_settings', () => {
    assert.match(ticker, /\.from\('ads_settings'\)\s*\n\s*\.select\('enabled,content,link'\)/);
    assert.doesNotMatch(ticker, /\.select\('\*'\)/);
});

test('ads-ticker: فشل الجلب لا يصل console.error (لا تلوث site_errors)', () => {
    assert.doesNotMatch(ticker, /console\.error\(/);
    assert.match(ticker, /console\.warn\('Ads ticker skipped:'/);
});

test('ads-ticker: محاولة ثانية واحدة بعد مهلة ثم عودة صامتة', () => {
    const fetches = ticker.match(/await fetchAdsSettings\(\)/g) || [];
    assert.equal(fetches.length, 2);
    assert.match(ticker, /setTimeout\(resolve, 1500\)/);
});

test('ads-ticker: لا يعرض إلا صفًا مفعّلًا بمحتوى، مع تنقية XSS قائمة', () => {
    assert.match(ticker, /ads\.enabled && ads\.content/);
    assert.match(ticker, /escapeHtml\(ads\.content\)/);
    assert.match(ticker, /sanitizeUrl\(ads\.link\)/);
});

test('180: قراءة عامة للمفعَّل فقط وكتابة وقراءة كاملة للإدارة', () => {
    assert.match(migration, /create policy ads_settings_public_read_enabled[\s\S]*?to anon, authenticated\s*\n\s*using \(enabled is true\)/);
    assert.match(migration, /create policy ads_settings_admin_read[\s\S]*?using \(public\.is_admin\(\)\)/);
    for (const op of ['insert', 'update', 'delete']) {
        assert.match(migration, new RegExp(`create policy ads_settings_admin_${op}`));
    }
    assert.match(migration, /alter table public\.ads_settings enable row level security/);
});

test('180: منح العميل مضيّقة ولا تغيير بيانات', () => {
    assert.match(migration, /revoke all on table public\.ads_settings from anon, authenticated/);
    assert.match(migration, /grant select on table public\.ads_settings to anon, authenticated/);
    assert.doesNotMatch(migration, /insert into public\.ads_settings|update public\.ads_settings|delete from public\.ads_settings/);
});

test('180-down: يسقط السياسات الخمس ويعيد المنح السابقة', () => {
    for (const name of ['public_read_enabled', 'admin_read', 'admin_insert', 'admin_update', 'admin_delete']) {
        assert.match(rollback, new RegExp(`drop policy if exists ads_settings_${name}`));
    }
    assert.match(rollback, /grant all on table public\.ads_settings to anon, authenticated/);
});
