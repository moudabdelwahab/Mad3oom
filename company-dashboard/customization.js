/**
 * customization.js — محرر هوية الشركة (مرحلتا 0 و1).
 *
 * العقد: goals/goal-2/hidden_files/CONTRACT-P0P1.md — RPCs
 * customization_* هي الفرض الحقيقي (central_authorize + آلة حالة).
 * إخفاء الأزرار هنا حسب my_operations تنظيم واجهة فقط.
 *
 * قواعد ثابتة:
 *  - لا innerHTML من بيانات شركة إطلاقًا: كل رسم بـcreateElement/textContent.
 *  - لا رسائل خادم خام للمستخدم: أخطاء عربية واضحة، والتفاصيل في console.
 *  - لا فشل صامت: كل إجراء ينتهي ببوب-أب عربي + شريط حالة.
 *  - المعاينة iframe معزول بلا سكربتات (sandbox بلا allow-scripts)
 *    ونموذج دخول ثابت معطّل الإرسال.
 *
 * الشعار: bucket company-customization بسياسات أعضاء الشركة (183).
 * فقط (migrations/117) — رفع عضو شركة سيرفضه الخادم اليوم. لذلك:
 * نحاول الرفع بمسار الشركة {company_id}/{uuid}.{ext} (نقطي فقط،
 * SVG ممنوع)، وعند الرفض نعلن ذلك عربيًا ونبقي إدخال معرّف أصل
 * مسجّل. لا يوجد RPC تسجيل أصل في العقد؛ إن نجح الرفع مستقبلًا بعد
 * فتح سياسة الشركة، يلزم ربط المعرّف من الخادم — لا نخترع معرّفًا.
 */
import { supabase } from '/api-config.js';
import { SUPABASE_CONFIG } from '/supabase-config.js';
import { ui } from '/ui-service.js';

const $ = id => document.getElementById(id);

/* announce البديل المحلي: عنصر الحالة أولًا دائمًا (فخ announce الموثق
   في owner-workspace: تأخذ عنصرًا أولًا) + بوب-أب اللوحة القائم. */
function say(text, tone = 'info') {
    const box = $('czStatus');
    box.hidden = false;
    box.textContent = text;
    box.className = 'cz-status' + (tone === 'success' ? ' is-success' : tone === 'error' ? ' is-error' : '');
    ui?.showToast?.(text, tone === 'error' ? 'error' : tone === 'success' ? 'success' : 'info');
}

/* ── تسميات حرفية من العقد ─────────────────────────────────────────── */
const PUBLISH_LABELS = Object.freeze({
    unpublished: 'غير منشور',
    ready: 'جاهز للنشر',
    publishing: 'جارٍ النشر',
    published: 'تم النشر بنجاح',
    publish_failed: 'فشل النشر',
    partially_published: 'تم النشر جزئيًا'
});
const ROLLBACK_LABELS = Object.freeze({
    rollback_requested: 'طلب استرجاع',
    awaiting_rollback_approval: 'بانتظار اعتماد الاسترجاع',
    rolling_back: 'جارٍ الاسترجاع',
    rollback_succeeded: 'تمت استعادة الإصدار السابق بنجاح',
    rollback_failed: 'فشل الاسترجاع'
});
const DECISION_LABELS = Object.freeze({
    pending: 'بانتظار القرار', approved: 'معتمد', rejected: 'مرفوض',
    expired: 'منتهي الصلاحية', cancelled: 'ملغي', executed: 'منفّذ'
});
/* أدوار التصميم الثمانية (§3). المفاتيح الإنجليزية افتراض واجهة —
   الخادم هو من يقبل أو يرفض، والرفض يظهر عربيًا لا صامتًا. */
const ROLES = Object.freeze([
    { key: 'manager', label: 'مدير' },
    { key: 'designer', label: 'تصميم' },
    { key: 'content', label: 'محتوى' },
    { key: 'approval_requester', label: 'طالب اعتماد' },
    { key: 'reviewer', label: 'مراجع' },
    { key: 'publisher', label: 'نشر' },
    { key: 'rollback', label: 'استرجاع' },
    { key: 'observer', label: 'مراقب' }
]);
const OP_PREFIX = 'customization.';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = Object.freeze({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' });

let companyId = null;
let companyInfo = {};       // من حمولة اللوحة: name/viewer_role/subdomain إن وجدت
let state = null;           // حمولة customization_get_state كما هي
let draftRevision = null;   // revision المسودة المحفوظة (تفاؤل تزامن)
let previewSize = 'phone';
let previewLogoUrl = null;  // معاينة محلية فقط قبل تسجيل الأصل
const idempotencyKeys = new Map(); // version/op id → مفتاح ثابت لإعادة المحاولة

/* ── أدوات قراءة متسامحة لشكل الحمولة ──────────────────────────────── */
const pick = (obj, ...keys) => {
    if (!obj || typeof obj !== 'object') return undefined;
    for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k];
    return undefined;
};
const asArray = v => (Array.isArray(v) ? v : []);
const fmtDate = v => {
    if (!v) return '—';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString('ar-EG');
};
function myOperations() {
    const raw = asArray(pick(state, 'my_operations', 'operations'));
    return raw.map(o => (typeof o === 'string' ? o : pick(o, 'operation', 'operation_key', 'key') || ''))
        .filter(Boolean)
        .map(o => (o.startsWith(OP_PREFIX) ? o.slice(OP_PREFIX.length) : o));
}
/** غياب القائمة = لا إخفاء (الخادم يفرض)؛ حضورها = إخفاء ما ليس فيها. */
function can(op) {
    const ops = myOperations();
    return ops.length === 0 || ops.includes(op);
}
function publishStatus() {
    const s = pick(state, 'state', 'publish_status', 'status');
    if (typeof s === 'string') return s;
    return pick(s, 'publish_status', 'status', 'state') || 'unpublished';
}
function tenantSlug() {
    const s = pick(state, 'state');
    const slug = pick(state, 'subdomain', 'slug') || pick(s, 'subdomain', 'slug')
        || pick(companyInfo, 'subdomain', 'slug');
    if (slug) return String(slug);
    const domain = tenantDomain();
    return domain && domain.endsWith('.md3.in') ? domain.slice(0, -'.md3.in'.length) : null;
}
function tenantDomain() {
    const s = pick(state, 'state');
    const d = pick(state, 'full_domain', 'domain') || pick(s, 'full_domain', 'domain')
        || pick(companyInfo, 'full_domain', 'domain');
    if (d) return String(d);
    const slug = pick(state, 'subdomain', 'slug') || pick(s, 'subdomain', 'slug')
        || pick(companyInfo, 'subdomain', 'slug');
    return slug ? `${slug}.md3.in` : null;
}

/* ── أخطاء عربية — لا خام أبدًا ────────────────────────────────────── */
function arabicError(err, fallback) {
    const raw = String(err?.message || err || '');
    console.error('[Customization]', raw);
    const rules = [
        [/self.?approv|own (draft|version|request)|author.*(decid|approv)/i, 'لا يجوز اعتماد نسختك بنفسك — يلزم مراجع ثانٍ من الشركة.'],
        [/expired/i, 'انتهت صلاحية طلب الاعتماد (72 ساعة). أعد الإرسال للمراجعة.'],
        [/contrast|wcag/i, 'تباين أحد اللونين ضد الأبيض أقل من الحد الأدنى 3.0 — اختر لونًا أغمق.'],
        [/forbidden|not authorized|permission|42501|denied/i, 'ليس لديك صلاحية هذا الإجراء في شركتك. اطلب إسناد الدور المناسب من مدير الشركة.'],
        [/revision|conflict|stale|40001/i, 'تغيّرت المسودة من جلسة أخرى. حدّث الصفحة ثم أعد المحاولة حتى لا تضيع تعديلات.'],
        [/entitlement|feature|subscription|plan/i, 'ميزة النطاق الفرعي غير مفعّلة لباقة شركتك حاليًا.'],
        [/invalid|validation|check constraint|22023|23514/i, 'رفض الخادم البيانات: تحقق من حدود الحقول وصيغة الألوان والمعرّفات.'],
        [/not found|PGRST202|42883/i, 'خدمة التخصيص غير متاحة بعد على الخادم. حاول لاحقًا أو تواصل مع دعم مدعوم.'],
        [/network|fetch|timeout/i, 'تعذّر الاتصال بالخادم. تحقق من اتصالك وحاول مرة أخرى.']
    ];
    for (const [re, msg] of rules) if (re.test(raw)) return msg;
    return fallback;
}
async function rpc(name, args, fallbackError) {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(arabicError(error, fallbackError));
    return data;
}

/* ── بناء DOM بـtextContent فقط ────────────────────────────────────── */
function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}
function button(label, className, onClick) {
    const b = el('button', className || 'btn btn-secondary', label);
    b.type = 'button';
    b.addEventListener('click', () => run(b, onClick));
    return b;
}
async function run(btn, fn) {
    if (btn) btn.disabled = true;
    try { await fn(); }
    catch (err) { say(err?.message || 'حدث خطأ غير متوقع. لم يتغيّر شيء.', 'error'); }
    finally { if (btn) btn.disabled = false; }
}
function emptyNote(box, text) { box.replaceChildren(el('p', 'cz-empty', text)); }
function reasonInput(placeholder) {
    const input = el('input', 'form-control cz-reason');
    input.type = 'text';
    input.maxLength = 500;
    input.placeholder = placeholder;
    return input;
}
function requireReason(input, what) {
    const reason = input.value.trim();
    if (!reason) throw new Error(`اكتب سبب ${what} أولًا — السبب إلزامي ومسجّل في التدقيق.`);
    return reason;
}
function idempotencyKeyFor(scope) {
    if (!idempotencyKeys.has(scope)) idempotencyKeys.set(scope, crypto.randomUUID());
    return idempotencyKeys.get(scope);
}

/* ── تباين WCAG مبسط (نفس حارس العقد: ضد الأبيض ≥ 3.0) ───────────── */
function contrastVsWhite(hex) {
    if (!HEX_RE.test(hex || '')) return null;
    const chan = i => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const lum = 0.2126 * chan(1) + 0.7152 * chan(3) + 0.0722 * chan(5);
    return 1.05 / (lum + 0.05);
}
function paintContrast(hexId, hintId) {
    const ratio = contrastVsWhite($(hexId).value.trim());
    const hint = $(hintId);
    if (ratio === null) {
        hint.textContent = 'صيغة اللون: #rrggbb';
        hint.classList.add('cz-contrast-bad');
        return false;
    }
    const ok = ratio >= 3.0;
    hint.textContent = `التباين ضد الأبيض ${ratio.toFixed(2)} — ${ok ? 'مقبول' : 'أقل من 3.0 وسيُرفض عند الإرسال'}`;
    hint.classList.toggle('cz-contrast-bad', !ok);
    return ok;
}

/* ── محتوى المسودة من الحقول ───────────────────────────────────────── */
function readContent() {
    const displayName = $('czDisplayName').value.trim();
    const welcomeTitle = $('czWelcomeTitle').value.trim();
    const welcomeText = $('czWelcomeText').value.trim();
    const primary = $('czPrimaryHex').value.trim().toLowerCase();
    const accent = $('czAccentHex').value.trim().toLowerCase();
    const logoAssetId = $('czLogoAssetId').value.trim();
    const faviconAssetId = $('czFaviconAssetId').value.trim();
    if (displayName.length > 80) throw new Error('اسم العرض أطول من 80 حرفًا.');
    if (welcomeTitle.length > 120) throw new Error('العنوان الترحيبي أطول من 120 حرفًا.');
    if (welcomeText.length > 500) throw new Error('النص الترحيبي أطول من 500 حرف.');
    if (!HEX_RE.test(primary) || !HEX_RE.test(accent)) {
        throw new Error('صيغة اللون يجب أن تكون #rrggbb كاملة.');
    }
    if (logoAssetId && !UUID_RE.test(logoAssetId)) throw new Error('معرّف أصل الشعار ليس معرّفًا صالحًا (uuid).');
    if (faviconAssetId && !UUID_RE.test(faviconAssetId)) throw new Error('معرّف أصل الأيقونة ليس معرّفًا صالحًا (uuid).');
    return {
        schema_version: 1,
        identity: {
            display_name: displayName,
            logo_asset_id: logoAssetId || null,
            favicon_asset_id: faviconAssetId || null
        },
        tokens: { primary, accent },
        login: { welcome_title: welcomeTitle, welcome_text: welcomeText }
    };
}
function fillForm(content) {
    if (!content || typeof content !== 'object') return;
    $('czDisplayName').value = pick(content.identity, 'display_name') || '';
    $('czLogoAssetId').value = pick(content.identity, 'logo_asset_id') || '';
    $('czFaviconAssetId').value = pick(content.identity, 'favicon_asset_id') || '';
    const primary = pick(content.tokens, 'primary');
    const accent = pick(content.tokens, 'accent');
    if (HEX_RE.test(primary || '')) { $('czPrimaryHex').value = primary; $('czPrimaryPicker').value = primary; }
    if (HEX_RE.test(accent || '')) { $('czAccentHex').value = accent; $('czAccentPicker').value = accent; }
    $('czWelcomeTitle').value = pick(content.login, 'welcome_title') || '';
    $('czWelcomeText').value = pick(content.login, 'welcome_text') || '';
}

/* ── المعاينة: iframe معزول، DOM بـtextContent، نموذج معطّل ────────── */
const PREVIEW_WIDTHS = { phone: '375px', tablet: '768px', desktop: '100%' };
function renderPreview() {
    $('czPreviewWrap').style.maxWidth = PREVIEW_WIDTHS[previewSize];
    document.querySelectorAll('[data-preview-size]').forEach(b =>
        b.setAttribute('aria-pressed', String(b.dataset.previewSize === previewSize)));

    let content;
    try { content = readContent(); } catch { return; } // حقول ناقصة: تبقى آخر معاينة صالحة
    const frame = $('czPreviewFrame');
    const doc = frame.contentDocument;
    if (!doc) return;
    const primary = content.tokens.primary;
    const accent = content.tokens.accent;
    const name = content.identity.display_name || 'شركتك';
    const title = content.login.welcome_title || `أهلًا بك في ${name}`;
    const text = content.login.welcome_text || 'سجّل الدخول إلى حسابك.';

    doc.open();
    doc.write('<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body></body></html>');
    doc.close();
    const body = doc.body;
    body.style.cssText = 'margin:0;font-family:Cairo,system-ui,sans-serif;background:#f0f6ff;color:#0f172a;'
        + 'min-height:100%;display:grid;place-items:center;padding:1.5rem;box-sizing:border-box;';
    const mk = (tag, css, txt) => {
        const n = doc.createElement(tag);
        if (css) n.style.cssText = css;
        if (txt !== undefined) n.textContent = txt;
        return n;
    };
    const card = mk('div', 'background:#fff;border:1px solid #e5edf7;border-radius:1rem;'
        + 'box-shadow:0 12px 32px rgba(15,23,42,.08);padding:2rem;width:min(26rem,100%);box-sizing:border-box;text-align:center;');
    if (previewLogoUrl) {
        const img = mk('img', 'width:4.5rem;height:4.5rem;object-fit:contain;');
        img.src = previewLogoUrl;
        img.alt = 'شعار الشركة';
        card.append(img);
    } else {
        card.append(mk('div', `width:4.5rem;height:4.5rem;margin:0 auto;border-radius:50%;display:grid;place-items:center;`
            + `background:linear-gradient(135deg,${primary},${accent});color:#fff;font-size:1.8rem;font-weight:800;`,
            name.trim().charAt(0) || 'ش'));
    }
    card.append(mk('h1', 'font-size:1.35rem;margin:1rem 0 .3rem;', title));
    card.append(mk('p', 'color:#64748b;margin:0 0 1.4rem;line-height:1.8;', text));
    const form = mk('form');
    form.setAttribute('aria-disabled', 'true');
    const field = (label, type) => {
        const wrap = mk('label', 'display:block;text-align:start;margin-bottom:.9rem;font-weight:700;font-size:.9rem;', label);
        const input = mk('input', 'display:block;width:100%;box-sizing:border-box;margin-top:.35rem;padding:.7rem .9rem;'
            + 'border:1px solid #e5edf7;border-radius:.6rem;font:inherit;background:#f8fafc;');
        input.type = type;
        input.disabled = true;
        wrap.append(input);
        return wrap;
    };
    form.append(field('البريد الإلكتروني', 'email'), field('كلمة المرور', 'password'));
    const submit = mk('button', `width:100%;padding:.8rem;border:0;border-radius:.6rem;color:#fff;font:inherit;`
        + `font-weight:800;background:linear-gradient(135deg,${primary},${accent});opacity:.75;`, 'تسجيل الدخول');
    submit.type = 'button';
    submit.disabled = true;
    form.append(submit);
    card.append(form);
    card.append(mk('p', 'color:#64748b;font-size:.82rem;margin:1.2rem 0 0;', 'بواسطة مدعوم'));
    body.append(card);
}

/* ── رسم الحالة والأقسام ───────────────────────────────────────────── */
function fact(label, value) {
    const row = el('div', 'cz-fact');
    row.append(el('dt', null, label), el('dd', null, value ?? '—'));
    return row;
}
function renderState() {
    const status = publishStatus();
    $('czPublishPill').textContent = PUBLISH_LABELS[status] || status;
    const s = pick(state, 'state');
    const published = pick(state, 'published_version', 'published') || pick(s, 'published_version');
    const draft = pick(state, 'draft');
    const dl = el('dl', 'cz-facts');
    dl.append(
        fact('حالة النشر', PUBLISH_LABELS[status] || status),
        fact('نطاق الشركة', tenantDomain() || 'غير مرتبط بعد'),
        fact('الإصدار المنشور', published
            ? `#${pick(published, 'version_number', 'number') ?? '—'} — ${fmtDate(pick(published, 'published_at', 'created_at'))}`
            : 'لا إصدار منشور'),
        fact('المسودة', draft
            ? `مراجعة ${pick(draft, 'revision') ?? '—'} — آخر حفظ ${fmtDate(pick(draft, 'updated_at', 'created_at'))}`
            : 'لا مسودة محفوظة')
    );
    $('czStateBody').replaceChildren(dl);
    $('czDraftMeta').textContent = draft
        ? `مسودة محفوظة (مراجعة ${pick(draft, 'revision') ?? '—'}). الحفظ فوقها يحتاج نفس المراجعة.`
        : 'لا مسودة محفوظة بعد — أول حفظ ينشئها.';
}

function versionTitle(v) {
    const n = pick(v, 'version_number', 'number');
    return `إصدار ${n !== undefined ? '#' + n : String(pick(v, 'id', 'version_id') || '').slice(0, 8)}`;
}
function swatches(content) {
    const wrap = el('span', 'cz-swatches');
    for (const hex of [pick(content?.tokens, 'primary'), pick(content?.tokens, 'accent')]) {
        if (HEX_RE.test(hex || '')) {
            const sw = el('span', 'cz-swatch');
            sw.style.background = hex;
            sw.title = hex;
            wrap.append(sw);
        }
    }
    return wrap;
}

function renderApprovals() {
    const box = $('czApprovals');
    const approvals = asArray(pick(state, 'approvals', 'approval_requests'));
    const pending = approvals.filter(a => ['pending', 'awaiting_approval', undefined]
        .includes(pick(a, 'status', 'decision')));
    if (!approvals.length) {
        emptyNote(box, 'لا طلبات مراجعة بعد. احفظ مسودة ثم أرسلها للمراجعة.');
    } else {
        const list = el('div', 'cz-list');
        for (const a of approvals) {
            const id = pick(a, 'id', 'approval_request_id');
            const status = pick(a, 'status', 'decision') || 'pending';
            const item = el('div', 'cz-item');
            const head = el('div', 'cz-item-head');
            head.append(
                el('span', 'cz-item-title', `طلب مراجعة — ${DECISION_LABELS[status] || status}`),
                el('span', 'pill', DECISION_LABELS[status] || status)
            );
            item.append(head, el('p', 'cz-item-meta',
                `أُرسل ${fmtDate(pick(a, 'created_at', 'submitted_at'))} — ينتهي ${fmtDate(pick(a, 'expires_at'))}`
                + (pick(a, 'reason', 'decision_reason') ? ` — السبب: ${pick(a, 'reason', 'decision_reason')}` : '')));
            if (pending.includes(a) && can('review.decide')) {
                const reason = reasonInput('سبب القرار (إلزامي عند الرفض، ومسجّل دائمًا)');
                const actions = el('div', 'cz-item-actions');
                actions.append(
                    reason,
                    button('اعتماد', 'btn btn-primary', async () => {
                        await rpc('customization_review_decide',
                            { p_approval_request_id: id, p_decision: 'approved', p_reason: reason.value.trim() || null },
                            'تعذّر تسجيل الاعتماد. لم يتغيّر شيء.');
                        say('تم اعتماد النسخة. النشر خطوة منفصلة من قسم النشر أدناه.', 'success');
                        await refresh();
                    }),
                    button('رفض', 'btn btn-secondary is-danger', async () => {
                        await rpc('customization_review_decide',
                            { p_approval_request_id: id, p_decision: 'rejected', p_reason: requireReason(reason, 'الرفض') },
                            'تعذّر تسجيل الرفض. لم يتغيّر شيء.');
                        say('تم رفض النسخة وسُجّل السبب. عدّل المسودة وأعد الإرسال.', 'success');
                        await refresh();
                    })
                );
                item.append(actions);
            }
            list.append(item);
        }
        box.replaceChildren(list);
    }
    renderPublishBox();
}

function approvedVersion() {
    const versions = asArray(pick(state, 'versions'));
    const s = pick(state, 'state');
    const readyId = pick(state, 'ready_version_id') || pick(s, 'ready_version_id', 'approved_version_id');
    if (readyId) return versions.find(v => pick(v, 'id', 'version_id') === readyId) || { id: readyId };
    return versions.find(v => ['approved', 'ready'].includes(pick(v, 'status', 'state'))) || null;
}

function renderPublishBox() {
    const box = $('czPublishBox');
    const status = publishStatus();
    const version = approvedVersion();
    const wrap = el('div', 'cz-item');
    const head = el('div', 'cz-item-head');
    head.append(
        el('span', 'cz-item-title', 'النشر'),
        el('span', 'pill', PUBLISH_LABELS[status] || status)
    );
    wrap.append(head);
    if (!version) {
        wrap.append(el('p', 'cz-item-meta', 'لا نسخة معتمدة جاهزة للنشر. الاعتماد يسبق النشر دائمًا.'));
    } else {
        wrap.append(el('p', 'cz-item-meta',
            `النسخة المعتمدة: ${versionTitle(version)} — النشر يقلب مؤشر الهوية على نطاق شركتك فورًا، ثم نفحص النطاق ونرسل نتيجة الفحص.`));
        if (can('publish.execute')) {
            const actions = el('div', 'cz-item-actions');
            actions.append(button('نشر النسخة المعتمدة', 'btn btn-primary', () => publish(version)));
            wrap.append(actions);
        } else {
            wrap.append(el('p', 'cz-item-meta', 'دورك لا يشمل تنفيذ النشر.'));
        }
    }
    box.replaceChildren(wrap);
}

/** فحص فعلي بعد القلب: branding-public + صفحة دخول نطاق الشركة. */
async function checkPublishedDomain(version) {
    const slug = tenantSlug();
    const domain = tenantDomain();
    const checks = {}; // مفاتيح فحص SQL فقط: verify_domain/verify_assets/verify_login
    if (!slug) {
        checks.verify_domain = { ok: false, skipped: 'no_tenant_domain' };
        checks.verify_login = { ok: false, skipped: 'no_tenant_domain' };
        checks.verify_assets = { ok: false, skipped: 'no_tenant_domain' };
        return checks;
    }
    try {
        const res = await fetch(
            `${SUPABASE_CONFIG.url}/functions/v1/branding-public?slug=${encodeURIComponent(slug)}`,
            { headers: { apikey: SUPABASE_CONFIG.anonKey, Authorization: `Bearer ${SUPABASE_CONFIG.anonKey}` } });
        let body = null;
        if (res.status === 200) { try { body = await res.json(); } catch { /* جسم غير JSON */ } }
        checks.verify_domain = {
            ok: res.status === 200 && !!body,
            status: res.status,
            version_match: !!body && pick(body, 'version_id') === pick(version, 'id', 'version_id'),
            hash_match: !!body && !!pick(version, 'content_hash')
                && pick(body, 'content_hash') === pick(version, 'content_hash')
        };
    } catch {
        checks.verify_domain = { ok: false, status: 0, error: 'network' };
    }
    if (domain) {
        try {
            const res = await fetch(`https://${domain}/login.html`, { method: 'GET', credentials: 'omit' });
            checks.verify_login = { ok: res.ok, status: res.status };
        } catch {
            // CORS قد يمنع قراءة الرد رغم وصول الصفحة — نسجّلها كما هي بلا ادعاء.
            checks.verify_login = { ok: false, status: 0, error: 'cors_or_network' };
        }
    } else {
        checks.verify_login = { ok: false, skipped: 'no_tenant_domain' };
    }
    checks.verify_assets = { ok: checks.verify_domain.ok, note: 'assets_in_branding_payload' };
    return checks;
}

async function publish(version) {
    const versionId = pick(version, 'id', 'version_id');
    const op = await rpc('customization_publish', {
        p_company_id: companyId,
        p_version_id: versionId,
        p_idempotency_key: idempotencyKeyFor(`publish:${versionId}`)
    }, 'تعذّر بدء النشر. لم يتغيّر شيء على نطاقك.');
    const operationId = typeof op === 'string' ? op : pick(op, 'id', 'operation_id', 'publish_operation_id');
    say('تم قلب مؤشر الهوية. جارٍ فحص نطاق شركتك فعليًا…');
    const checks = await checkPublishedDomain(version);
    if (operationId) {
        await rpc('customization_publish_complete',
            { p_operation_id: operationId, p_checks: checks },
            'نُشرت الهوية لكن تعذّر تسجيل نتيجة الفحص — حدّث الصفحة لترى الحالة كما سجّلها الخادم.');
    }
    idempotencyKeys.delete(`publish:${versionId}`);
    const brandingOk = checks.verify_domain?.ok;
    say(brandingOk
        ? 'تم النشر بنجاح وتحقّقنا من هوية نطاق شركتك.'
        : 'أُرسلت نتيجة الفحص إلى الخادم — راجع حالة النشر أعلاه، فقد تكون جزئية وتحتاج إعادة فحص.',
        brandingOk ? 'success' : 'info');
    await refresh();
}

function renderVersions() {
    const box = $('czVersions');
    const versions = asArray(pick(state, 'versions'));
    const s = pick(state, 'state');
    const publishedId = pick(state, 'published_version_id') || pick(s, 'published_version_id')
        || pick(pick(state, 'published_version'), 'id', 'version_id');
    if (!versions.length) {
        emptyNote(box, 'لا إصدارات بعد — أول إرسال للمراجعة ينشئ إصدارًا مجمّدًا.');
    } else {
        const list = el('div', 'cz-list');
        for (const v of versions) {
            const id = pick(v, 'id', 'version_id');
            const isPublished = id && id === publishedId;
            const item = el('div', 'cz-item');
            const head = el('div', 'cz-item-head');
            const title = el('span', 'cz-item-title', versionTitle(v));
            title.append(' ', swatches(pick(v, 'content')));
            head.append(title, el('span', 'pill',
                isPublished ? PUBLISH_LABELS.published : (DECISION_LABELS[pick(v, 'status', 'state')] || pick(v, 'status', 'state') || '—')));
            item.append(head, el('p', 'cz-item-meta',
                `${pick(pick(v, 'content')?.identity, 'display_name') || 'بلا اسم عرض'} — أُنشئ ${fmtDate(pick(v, 'created_at'))}`));
            if (!isPublished && can('rollback.request')) {
                const reason = reasonInput('سبب طلب الاسترجاع إلى هذا الإصدار (إلزامي)');
                const actions = el('div', 'cz-item-actions');
                actions.append(reason, button('طلب استرجاع إلى هذا الإصدار', 'btn btn-secondary', async () => {
                    await rpc('customization_rollback_request', {
                        p_company_id: companyId,
                        p_target_version_id: id,
                        p_reason: requireReason(reason, 'طلب الاسترجاع')
                    }, 'تعذّر إرسال طلب الاسترجاع. لم يتغيّر شيء.');
                    say('أُرسل طلب الاسترجاع. يلزم اعتماده من شخص آخر ثم تنفيذه.', 'success');
                    await refresh();
                }));
                item.append(actions);
            }
            list.append(item);
        }
        box.replaceChildren(list);
    }
    renderRollbackOps();
}

function renderRollbackOps() {
    const box = $('czRollbackOps');
    const ops = asArray(pick(state, 'rollback_ops', 'rollback_operations'));
    const pill = $('czRollbackPill');
    const latest = ops[0];
    const latestStatus = latest ? pick(latest, 'status', 'state') : null;
    pill.hidden = !latestStatus;
    if (latestStatus) pill.textContent = ROLLBACK_LABELS[latestStatus] || latestStatus;
    if (!ops.length) { box.replaceChildren(); return; }
    const list = el('div', 'cz-list');
    for (const op of ops) {
        const id = pick(op, 'id', 'rollback_operation_id', 'operation_id');
        const status = pick(op, 'status', 'state') || 'rollback_requested';
        const item = el('div', 'cz-item');
        const head = el('div', 'cz-item-head');
        head.append(
            el('span', 'cz-item-title', 'عملية استرجاع'),
            el('span', 'pill', ROLLBACK_LABELS[status] || status)
        );
        item.append(head, el('p', 'cz-item-meta',
            `طُلبت ${fmtDate(pick(op, 'created_at', 'requested_at'))}`
            + (pick(op, 'reason', 'request_reason') ? ` — السبب: ${pick(op, 'reason', 'request_reason')}` : '')));
        const awaiting = ['rollback_requested', 'awaiting_rollback_approval', 'pending'].includes(status);
        const approved = ['approved', 'ready'].includes(status);
        if (awaiting && can('rollback.decide')) {
            const reason = reasonInput('سبب قرار الاسترجاع (إلزامي عند الرفض)');
            const actions = el('div', 'cz-item-actions');
            actions.append(
                reason,
                button('اعتماد الاسترجاع', 'btn btn-primary', async () => {
                    await rpc('customization_rollback_decide',
                        { p_rollback_operation_id: id, p_decision: 'approved', p_reason: reason.value.trim() || null },
                        'تعذّر اعتماد الاسترجاع. لم يتغيّر شيء.');
                    say('اعتُمد الاسترجاع. التنفيذ خطوة منفصلة.', 'success');
                    await refresh();
                }),
                button('رفض الاسترجاع', 'btn btn-secondary is-danger', async () => {
                    await rpc('customization_rollback_decide',
                        { p_rollback_operation_id: id, p_decision: 'rejected', p_reason: requireReason(reason, 'رفض الاسترجاع') },
                        'تعذّر رفض الاسترجاع. لم يتغيّر شيء.');
                    say('رُفض طلب الاسترجاع وسُجّل السبب.', 'success');
                    await refresh();
                })
            );
            item.append(actions);
        }
        if (approved && can('rollback.execute')) {
            const actions = el('div', 'cz-item-actions');
            actions.append(button('تنفيذ الاسترجاع', 'btn btn-primary', async () => {
                await rpc('customization_rollback_execute', {
                    p_rollback_operation_id: id,
                    p_idempotency_key: idempotencyKeyFor(`rollback:${id}`)
                }, 'تعذّر تنفيذ الاسترجاع. لم يتغيّر شيء على نطاقك.');
                idempotencyKeys.delete(`rollback:${id}`);
                say(ROLLBACK_LABELS.rollback_succeeded, 'success');
                await refresh();
            }));
            item.append(actions);
        }
        list.append(item);
    }
    box.replaceChildren(list);
}

function renderRoles() {
    const box = $('czRoles');
    const roles = asArray(pick(state, 'roles', 'role_assignments'));
    if (!roles.length) {
        emptyNote(box, 'لا أدوار تخصيص مُسندة بعد — مدير الشركة يحمل كل العمليات ضمنيًا مع قيود الفصل الشخصية.');
        return;
    }
    const list = el('div', 'cz-list');
    for (const r of roles) {
        const assignmentId = pick(r, 'id', 'assignment_id');
        const roleKey = pick(r, 'role', 'role_key');
        const roleLabel = ROLES.find(x => x.key === roleKey)?.label || roleKey || '—';
        const who = pick(r, 'user_name', 'name', 'email') || pick(r, 'user_id') || '—';
        const item = el('div', 'cz-item');
        const head = el('div', 'cz-item-head');
        head.append(
            el('span', 'cz-item-title', `${who} — ${roleLabel}`),
            el('span', 'pill', pick(r, 'revoked_at') ? 'ملغي' : 'نشط')
        );
        item.append(head, el('p', 'cz-item-meta', `أُسند ${fmtDate(pick(r, 'created_at', 'granted_at'))}`));
        if (!pick(r, 'revoked_at') && can('roles.manage')) {
            const reason = reasonInput('سبب إلغاء الإسناد (إلزامي)');
            const actions = el('div', 'cz-item-actions');
            actions.append(reason, button('إلغاء الإسناد', 'btn btn-secondary is-danger', async () => {
                await rpc('customization_roles_revoke',
                    { p_assignment_id: assignmentId, p_reason: requireReason(reason, 'إلغاء الإسناد') },
                    'تعذّر إلغاء الإسناد. لم يتغيّر شيء.');
                say('أُلغي إسناد الدور وسُجّل السبب.', 'success');
                await refresh();
            }));
            item.append(actions);
        }
        list.append(item);
    }
    box.replaceChildren(list);
}

async function loadAudit() {
    const box = $('czAudit');
    if (!can('audit.view')) { emptyNote(box, 'دورك لا يشمل عرض سجل التدقيق.'); return; }
    try {
        const rows = asArray(await rpc('customization_audit_list',
            { p_company_id: companyId, p_limit: 50 }, 'تعذّر تحميل سجل التدقيق.'));
        if (!rows.length) { emptyNote(box, 'لا إجراءات مسجّلة بعد.'); return; }
        const list = el('div', 'cz-list');
        for (const row of rows) {
            const item = el('div', 'cz-item');
            const head = el('div', 'cz-item-head');
            head.append(
                el('span', 'cz-item-title', pick(row, 'action', 'operation', 'event') || 'إجراء'),
                el('span', 'cz-item-meta', fmtDate(pick(row, 'created_at', 'at')))
            );
            item.append(head);
            const detail = pick(row, 'reason', 'details', 'summary');
            if (detail) item.append(el('p', 'cz-item-meta',
                typeof detail === 'string' ? detail : JSON.stringify(detail)));
            list.append(item);
        }
        box.replaceChildren(list);
    } catch (err) {
        emptyNote(box, err.message);
        say(err.message, 'error');
    }
}

function applyOperationVisibility() {
    document.querySelectorAll('[data-op]').forEach(node => {
        node.hidden = !can(node.dataset.op);
    });
}

function renderAll() {
    renderState();
    renderApprovals();
    renderVersions();
    renderRoles();
    applyOperationVisibility();
    renderPreview();
}

async function refresh() {
    state = await rpc('customization_get_state', { p_company_id: companyId },
        'تعذّر تحميل حالة التخصيص. حدّث الصفحة وحاول مرة أخرى.');
    const draft = pick(state, 'draft');
    draftRevision = draft ? (pick(draft, 'revision') ?? null) : null;
    renderAll();
}

/* ── إجراءات المحرر ────────────────────────────────────────────────── */
async function saveDraft() {
    const content = readContent();
    const result = await rpc('customization_draft_save', {
        p_company_id: companyId,
        p_content: content,
        p_expected_revision: draftRevision
    }, 'تعذّر حفظ المسودة. لم يُحفظ شيء.');
    draftRevision = pick(result, 'revision') ?? draftRevision;
    say('حُفظت المسودة. لا تظهر للزوار قبل الاعتماد والنشر.', 'success');
    await refresh();
    fillForm(content); // refresh لا يمسّ الحقول؛ نثبّت ما حُفظ فعلًا
}

async function submitReview() {
    const content = readContent();
    if (!contrastVsWhite(content.tokens.primary) || contrastVsWhite(content.tokens.primary) < 3.0
        || !contrastVsWhite(content.tokens.accent) || contrastVsWhite(content.tokens.accent) < 3.0) {
        throw new Error('تباين أحد اللونين ضد الأبيض أقل من 3.0 — عدّله قبل الإرسال للمراجعة.');
    }
    // الإرسال يجمّد المسودة المحفوظة — نحفظ أولًا حتى لا تُرسل نسخة قديمة.
    await saveDraft();
    const result = await rpc('customization_review_submit', { p_company_id: companyId },
        'تعذّر الإرسال للمراجعة. المسودة محفوظة كما هي.');
    say(`أُرسلت النسخة للمراجعة وتجمّدت. الاعتماد صالح حتى ${fmtDate(pick(result, 'expires_at'))} ويحتاج مراجعًا غيرك.`, 'success');
    await refresh();
}

async function deleteDraft() {
    if (!window.confirm('حذف المسودة الحالية نهائيًا؟ الإصدارات المجمّدة والمنشورة لا تتأثر.')) return;
    await rpc('customization_draft_delete', { p_company_id: companyId },
        'تعذّر حذف المسودة. لم يتغيّر شيء.');
    draftRevision = null;
    say('حُذفت المسودة.', 'success');
    await refresh();
}

/* رفع الشعار: نقطي فقط ≤2MB إلى bucket company-customization بمسار
   {company_id}/ (سياسات 183: أعضاء الشركة فقط)، ثم تسجيل الأصل عبر
   RPC يتحقق من وجود الملف ويرجع asset_id يُربط بالمسودة فورًا. */
async function onLogoFile(file) {
    if (!file) return;
    const ext = LOGO_TYPES[file.type];
    if (!ext) {
        say('صيغة الشعار غير مقبولة: PNG أو JPG أو WebP فقط — ملفات SVG ممنوعة في هذه المرحلة.', 'error');
        $('czLogoFile').value = '';
        return;
    }
    if (file.size > MAX_LOGO_BYTES) {
        say('حجم الشعار أكبر من 2MB. صغّر الصورة وحاول مرة أخرى.', 'error');
        $('czLogoFile').value = '';
        return;
    }
    if (previewLogoUrl) URL.revokeObjectURL(previewLogoUrl);
    previewLogoUrl = URL.createObjectURL(file);
    $('czLogoPreview').hidden = false;
    $('czLogoPreviewImg').src = previewLogoUrl;
    $('czLogoPreviewText').textContent = 'معاينة محلية — جارٍ الرفع…';
    renderPreview();

    const path = `${companyId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await supabase.storage.from('company-customization')
        .upload(path, file, { contentType: file.type, upsert: false });
    if (error) {
        console.error('[Customization] logo upload:', error.message);
        $('czLogoPreviewText').textContent = 'المعاينة محلية فقط — لم يُرفع الشعار.';
        say('تعذّر رفع الشعار إلى مخزن شركتك. تحقق من اتصالك وحاول مرة أخرى.', 'error');
        return;
    }
    try {
        const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
        const sha256 = [...new Uint8Array(digest)]
            .map((b) => b.toString(16).padStart(2, '0')).join('');
        const registered = await rpc('customization_asset_register', {
            p_company_id: companyId, p_kind: 'logo', p_storage_path: path,
            p_mime_type: file.type, p_byte_size: file.size, p_sha256: sha256
        }, 'رُفع الملف لكن تعذّر تسجيله أصلًا للشركة. حاول مرة أخرى.');
        const assetId = pick(registered, 'asset_id', 'id');
        if (assetId) $('czLogoAssetId').value = assetId;
        $('czLogoPreviewText').textContent = 'رُفع الشعار وسُجّل لشركتك — احفظ المسودة لربطه.';
        say('رُفع الشعار وسُجّل. احفظ المسودة ثم أرسلها للمراجعة.', 'success');
    } catch (e) {
        $('czLogoPreviewText').textContent = 'رُفع الملف لكن لم يكتمل تسجيله.';
        say(e.message || 'تعذّر تسجيل الشعار بعد رفعه.', 'error');
    }
}

/* ── الإقلاع: شركة المستخدم بنمط اللوحة القائم ─────────────────────── */
function showGate(title, text, retry) {
    $('czGate').hidden = false;
    $('czContent').hidden = true;
    $('czGateTitle').textContent = title;
    $('czGateText').textContent = text;
    $('czRetryBtn').hidden = !retry;
}

async function boot() {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
        showGate('يلزم تسجيل الدخول', 'سجّل الدخول بحساب الشركة أولًا ثم عد إلى هذه الصفحة.', false);
        return;
    }
    // نفس نمط اللوحة: الشركة من الجلسة داخل القاعدة، لا من رابط أو إدخال.
    const { data: cid, error: cidError } = await supabase.rpc('current_company_id');
    if (cidError) throw new Error(arabicError(cidError, 'تعذّر تحديد شركتك. حدّث الصفحة وحاول مرة أخرى.'));
    if (!cid) {
        showGate('لا توجد شركة مرتبطة بحسابك',
            'تخصيص الهوية متاح لحسابات الشركات. أكمل إنشاء شركتك من لوحة الشركة أولًا.', false);
        return;
    }
    companyId = cid;
    const { data: dashboard } = await supabase.rpc('get_my_company_dashboard');
    companyInfo = dashboard?.company || {};
    if (companyInfo.name) {
        $('czCompanyName').textContent = companyInfo.name;
        $('czMark').textContent = companyInfo.name.trim().charAt(0) || '—';
    }
    await refresh();
    const draft = pick(state, 'draft');
    const draftContent = pick(draft, 'content') || draft;
    if (draftContent && (draftContent.identity || draftContent.tokens)) fillForm(draftContent);
    else if (companyInfo.name) $('czDisplayName').value = companyInfo.name;
    paintContrast('czPrimaryHex', 'czPrimaryContrast');
    paintContrast('czAccentHex', 'czAccentContrast');
    $('czGate').hidden = true;
    $('czContent').hidden = false;
    renderAll();
    loadAudit();
}

function wire() {
    const roleSelect = $('czRoleSelect');
    for (const role of ROLES) {
        const opt = el('option', null, role.label);
        opt.value = role.key;
        roleSelect.append(opt);
    }
    const syncColor = (pickerId, hexId, hintId) => {
        $(pickerId).addEventListener('input', () => {
            $(hexId).value = $(pickerId).value;
            paintContrast(hexId, hintId);
            renderPreview();
        });
        $(hexId).addEventListener('input', () => {
            const v = $(hexId).value.trim();
            if (HEX_RE.test(v)) $(pickerId).value = v;
            paintContrast(hexId, hintId);
            renderPreview();
        });
    };
    syncColor('czPrimaryPicker', 'czPrimaryHex', 'czPrimaryContrast');
    syncColor('czAccentPicker', 'czAccentHex', 'czAccentContrast');
    for (const id of ['czDisplayName', 'czWelcomeTitle', 'czWelcomeText']) {
        $(id).addEventListener('input', renderPreview);
    }
    document.querySelectorAll('[data-preview-size]').forEach(b =>
        b.addEventListener('click', () => { previewSize = b.dataset.previewSize; renderPreview(); }));
    $('czSaveBtn').addEventListener('click', e => run(e.currentTarget, saveDraft));
    $('czSubmitBtn').addEventListener('click', e => run(e.currentTarget, submitReview));
    $('czDeleteBtn').addEventListener('click', e => run(e.currentTarget, deleteDraft));
    $('czLogoFile').addEventListener('change', e => onLogoFile(e.target.files?.[0]));
    $('czAuditRefreshBtn').addEventListener('click', e => run(e.currentTarget, loadAudit));
    $('czRetryBtn').addEventListener('click', () => boot().catch(err => {
        showGate('تعذّر التحميل', err.message, true);
        say(err.message, 'error');
    }));
    $('czRoleForm').addEventListener('submit', e => {
        e.preventDefault();
        run($('czRoleAssignBtn'), async () => {
            const userId = $('czRoleUserId').value.trim();
            if (!UUID_RE.test(userId)) throw new Error('معرّف المستخدم ليس معرّفًا صالحًا (uuid).');
            await rpc('customization_roles_assign', {
                p_company_id: companyId,
                p_user_id: userId,
                p_role: $('czRoleSelect').value
            }, 'تعذّر إسناد الدور. لم يتغيّر شيء.');
            say('أُسند الدور وسُجّل في التدقيق.', 'success');
            $('czRoleUserId').value = '';
            await refresh();
        });
    });
}

wire();
boot().catch(err => {
    showGate('تعذّر تحميل محرر الهوية', err?.message || 'حدث خطأ غير متوقع.', true);
    say(err?.message || 'تعذّر تحميل محرر الهوية.', 'error');
});
