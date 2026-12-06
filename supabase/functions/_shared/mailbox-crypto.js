/**
 * mailbox-crypto.js — مساعدات رموز وكلمات مرور صناديق الموظفين (وحدة خالصة
 * بلا Deno، مُختبَرة في tests/employee-mailbox.test.mjs).
 *
 * الرموز (دعوة/جلسة): 32 بايت عشوائيًا بصيغة base64url؛ ما يُخزَّن في
 * القاعدة هو SHA-256 hex للرمز، والرمز الخام لا يظهر إلا في الاستجابة
 * الوحيدة التي يجب أن تحمله (invite_url / session_token).
 *
 * كلمة المرور: 8..72 بايت (octet_length) — bcrypt يقتطع ما بعد 72 بايتًا،
 * فأطول من ذلك مرفوض لا مقتطع صامتًا. الحد الأدنى 8 أحرف/بايتات.
 */

const textEncoder = new TextEncoder();

/** طول السلسلة بالبايت (UTF-8). */
export function passwordByteLength(value) {
    return textEncoder.encode(String(value ?? '')).length;
}

/** true إن كانت كلمة المرور ضمن 8..72 بايتًا. */
export function isValidPassword(value) {
    if (typeof value !== 'string') return false;
    const n = passwordByteLength(value);
    return n >= 8 && n <= 72;
}

const BYTES = new Uint8Array(32);

/** 32 بايتًا عشوائيًا بصيغة base64url (بلا حشو). */
export function randomToken() {
    globalThis.crypto.getRandomValues(BYTES);
    let binary = '';
    for (const b of BYTES) binary += String.fromCharCode(b);
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** SHA-256 hex لسلسلة (UTF-8). */
export async function sha256Hex(value) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(String(value ?? '')));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** UUID عشوائي (مفتاح عدم تكرار رسالة) — crypto.randomUUID حيث توفّر. */
export function randomUuid() {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
    const hex = [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
        .map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
