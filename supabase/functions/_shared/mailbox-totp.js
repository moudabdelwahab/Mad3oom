/**
 * mailbox-totp.js — TOTP للموظفين، منسوخ من خوارزمية المنصة حرفيًا
 * (supabase/functions/verify-2fa/index.ts و generate-2fa-secret/index.ts):
 * HMAC-SHA1، خطوة 30 ثانية، نافذة ±1، WebCrypto، بلا اعتماديات.
 *
 * الفرق الوحيد: السر يُخزَّن في employee_mailbox_totp (service_role فقط
 * عبر RPCs)، لا في user_mfa_secrets؛ والسر يُعاد إلى دالة Edge وحدها —
 * لا يصل المتصفح أبدًا. لا تشفير إضافي هنا: السر مقروء من service_role
 * فقط (تقسية مستقبلية بـ Vault موثَّقة في التقرير، لا مخترَعة هنا).
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(base32) {
    const cleaned = String(base32 || '').replace(/=+$/, '').toUpperCase().replace(/\s+/g, '');
    let bits = '';
    for (const char of cleaned) {
        const val = BASE32_ALPHABET.indexOf(char);
        if (val === -1) continue;
        bits += val.toString(2).padStart(5, '0');
    }
    const bytes = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) {
        bytes.push(parseInt(bits.substring(i, i + 8), 2));
    }
    return new Uint8Array(bytes);
}

export function generateBase32Secret(byteLength = 20) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    let bits = '';
    for (const b of bytes) bits += b.toString(2).padStart(8, '0');
    let base32 = '';
    for (let i = 0; i + 5 <= bits.length; i += 5) {
        base32 += BASE32_ALPHABET[parseInt(bits.substring(i, i + 5), 2)];
    }
    const remainder = bits.length % 5;
    if (remainder !== 0) {
        const chunk = bits.substring(bits.length - remainder).padEnd(5, '0');
        base32 += BASE32_ALPHABET[parseInt(chunk, 2)];
    }
    return base32;
}

export async function generateTOTP(secretBytes, counter) {
    const buffer = new ArrayBuffer(8);
    const view = new DataView(buffer);
    view.setUint32(0, Math.floor(counter / 0x100000000));
    view.setUint32(4, counter % 0x100000000);
    const key = await crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', key, buffer));
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binCode =
        ((hmac[offset] & 0x7f) << 24) |
        ((hmac[offset + 1] & 0xff) << 16) |
        ((hmac[offset + 2] & 0xff) << 8) |
        (hmac[offset + 3] & 0xff);
    return (binCode % 1000000).toString().padStart(6, '0');
}

export function constantTimeEquals(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

/**
 * تحقق RFC 6238: الرمز 6 أرقام ضمن نافذة ±1 خطوة (30 ثانية).
 * @param {string} secret سر base32
 * @param {string} code الرمز المُدخَل
 * @param {number} [nowMs] للاختبار (افتراضيًا Date.now())
 */
export async function verifyTotp(secret, code, nowMs = Date.now()) {
    const clean = String(code || '').trim();
    if (!/^\d{6}$/.test(clean)) return false;
    const secretBytes = base32Decode(secret);
    if (!secretBytes.length) return false;
    const period = 30;
    const currentCounter = Math.floor(nowMs / 1000 / period);
    for (let errorWindow = -1; errorWindow <= 1; errorWindow++) {
        const otp = await generateTOTP(secretBytes, currentCounter + errorWindow);
        if (constantTimeEquals(otp, clean)) return true;
    }
    return false;
}

/** otpauth URL كما في generate-2fa-secret (issuer «Mad3oom» للصندوق). */
export function otpauthUrl(secret, label, issuer = 'Mad3oom') {
    return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}` +
        `?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
