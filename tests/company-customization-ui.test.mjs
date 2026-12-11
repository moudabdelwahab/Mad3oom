/**
 * عقد واجهة محرر تخصيص هوية الشركة (CONTRACT-P0P1.md §الواجهة + DESIGN §4.3/§4.4).
 * ثابت/عقدي: يقرأ company-dashboard/customization.* عند التشغيل ويفشل بوضوح إن غابت.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const list = (dir) => {
  const url = new URL(`../${dir}/`, import.meta.url);
  return existsSync(url) ? readdirSync(url).map((n) => `${dir}/${n}`) : [];
};

const uiFiles = [
  ...list('company-dashboard').filter((p) => /customization\.(html|js|css)$/.test(p)),
  ...list('assets/js/company').filter((p) => /customization.*\.js$/.test(p)),
  ...list('assets/css').filter((p) => /customization.*\.css$/.test(p)),
];
const html = uiFiles.filter((p) => p.endsWith('.html'));
const ui = uiFiles.map(read).join('\n');
/** كود الواجهة بلا تعليقات، حتى لا تُحسب كلمة في تعليق كاستخدام فعلي. */
const uiCode = ui
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

const PUBLISH_LABELS = {
  unpublished: 'غير منشور',
  ready: 'جاهز للنشر',
  publishing: 'جارٍ النشر',
  published: 'تم النشر بنجاح',
  publish_failed: 'فشل النشر',
  partially_published: 'تم النشر جزئيًا',
};
const ROLLBACK_LABELS = {
  rollback_requested: 'طلب استرجاع',
  awaiting_rollback_approval: 'بانتظار اعتماد الاسترجاع',
  rolling_back: 'جارٍ الاسترجاع',
  rollback_succeeded: 'تمت استعادة الإصدار السابق بنجاح',
  rollback_failed: 'فشل الاسترجاع',
};

test('customization editor page exists under company-dashboard', () => {
  assert.ok(
    html.includes('company-dashboard/customization.html'),
    `company-dashboard/customization.html missing; customization UI files found: ${uiFiles.join(', ') || 'none'}`,
  );
});

test('six publish states appear literally (Arabic label + English key) in the UI', () => {
  for (const [key, label] of Object.entries(PUBLISH_LABELS)) {
    assert.ok(ui.includes(label), `publish label «${label}» (${key}) missing from customization UI`);
    assert.ok(ui.includes(key), `publish state key '${key}' missing from customization UI`);
  }
});

test('five rollback states appear literally (Arabic label + English key) in the UI', () => {
  for (const [key, label] of Object.entries(ROLLBACK_LABELS)) {
    assert.ok(ui.includes(label), `rollback label «${label}» (${key}) missing from customization UI`);
    assert.ok(ui.includes(key), `rollback state key '${key}' missing from customization UI`);
  }
});

test('no free HTML injection: company data never reaches innerHTML/outerHTML/document.write', () => {
  assert.ok(uiFiles.length, 'customization UI files missing');
  // innerHTML مسموح فقط كمسح فارغ حرفي؛ أي إسناد آخر قد يحمل بيانات شركة.
  const assignments = [...uiCode.matchAll(/\.innerHTML\s*\+?=\s*([^;\n]+)/g)].map((m) => m[1].trim());
  for (const rhs of assignments) {
    assert.match(rhs, /^(''|""|``)$/, `innerHTML assigned a non-empty value in customization UI: ${rhs.slice(0, 80)}`);
  }
  assert.doesNotMatch(uiCode, /insertAdjacentHTML|outerHTML\s*\+?=/, 'insertAdjacentHTML/outerHTML assignment forbidden in customization UI');
  assert.doesNotMatch(uiCode, /document\.write|eval\s*\(|new\s+Function\s*\(/, 'document.write/eval/new Function forbidden in customization UI');
  assert.match(uiCode, /textContent/, 'editor must render company data via textContent');
});

test('no free HTML/CSS/JS editing surface in the editor', () => {
  assert.doesNotMatch(
    uiCode,
    /custom_html|custom_css|custom_js|raw_html|contenteditable/i,
    'free HTML/CSS/JS editing is forbidden by the contract',
  );
});

test('editor drives the full cycle through separate RPC-backed actions', () => {
  for (const rpc of [
    'customization_get_state', 'customization_draft_save', 'customization_review_submit',
    'customization_review_decide', 'customization_publish', 'customization_rollback_request',
    'customization_rollback_decide', 'customization_rollback_execute',
  ]) {
    assert.ok(uiCode.includes(rpc), `editor does not call RPC ${rpc}`);
  }
  for (const word of ['إرسال', 'اعتماد', 'رفض', 'نشر', 'استرجاع']) {
    assert.ok(ui.includes(word), `editor action label containing «${word}» missing`);
  }
});

test('preview covers phone, tablet and desktop frames', () => {
  for (const word of ['هاتف', 'لوحي', 'كمبيوتر']) {
    assert.ok(ui.includes(word), `preview device label «${word}» missing from customization UI`);
  }
});

test('company navigation links to the customization editor', () => {
  const navFiles = [
    'assets/components/company-sidebar.html',
    'assets/js/company-sidebar.js',
    'company-dashboard/index.html',
  ].filter((p) => existsSync(new URL(`../${p}`, import.meta.url)));
  const linked = navFiles.filter((p) => read(p).includes('customization.html'));
  assert.ok(
    linked.length,
    `no company nav file links to customization.html (checked: ${navFiles.join(', ')})`,
  );
});

test('editor surfaces Arabic errors instead of raw server errors', () => {
  assert.ok(uiFiles.length, 'customization UI files missing');
  assert.match(ui, /[\u0600-\u06FF]{3,}/, 'editor must contain Arabic UI/error text');
  assert.doesNotMatch(
    uiCode,
    /(?:textContent|innerText)\s*=\s*(?:err|error|e)\.message\b/,
    'raw server error.message must not be shown to the user',
  );
});
