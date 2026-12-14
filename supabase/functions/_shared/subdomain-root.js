// النطاق الجذر لنطاقات الشركات الفرعية: company.md3.in
// قرار محمود 2026-12-11. لا يُقرأ من متغير بيئة حتى لا يرجع الإنشاء
// بصمت إلى mad3oom.com / mad3oom.online.
export const SUBDOMAIN_ROOT_DOMAIN = "md3.in";

// أسماء المنصة نفسها على md3.in (سجلات DNS حيّة: acc/aqar/emp/muajjer/
// social/stage/www) + ex لبريد الموظفين (ex.md3.in) + أسماء محجوزة
// تقليديًا. لا تُمنح لأي شركة.
export const RESERVED_SUBDOMAINS = new Set([
  "www", "api", "mail", "ftp", "admin", "app", "ns1", "ns2",
  "mad3oom", "support", "help", "blog", "status", "cdn", "assets",
  "mainnet", "testnet",
  // خدمات مدعوم القائمة على md3.in
  "acc", "aqar", "emp", "muajjer", "social", "stage", "wa", "sie", "ex",
]);

const NAME_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function validateSubdomainName(name) {
  if (!name || name.length < 2 || name.length > 63) {
    return "الاسم يجب أن يكون بين 2 و 63 حرف";
  }
  if (!NAME_REGEX.test(name)) {
    return "الاسم يجب أن يحتوي على حروف إنجليزية صغيرة وأرقام وشرطات فقط، ولا يبدأ أو ينتهي بشرطة";
  }
  if (RESERVED_SUBDOMAINS.has(name)) {
    return "هذا الاسم محجوز، اختر اسمًا آخر";
  }
  return null;
}

// منطقة Cloudflare الصحيحة لكل نطاق كامل. الإنشاء الجديد على md3.in
// يتطلب CLOUDFLARE_ZONE_ID_MD3_IN صراحةً (فشل مغلق: لا إنشاء في منطقة
// خاطئة لو السرّ غير مضبوط). النطاقات القديمة (.online/.com) تُدار من
// CLOUDFLARE_ZONE_ID_LEGACY أو السرّ القديم CLOUDFLARE_ZONE_ID إن وُجد.
export function cloudflareZoneIdForDomain(fullDomain, getEnv) {
  const host = String(fullDomain || "").trim().toLowerCase();
  if (host === SUBDOMAIN_ROOT_DOMAIN || host.endsWith(`.${SUBDOMAIN_ROOT_DOMAIN}`)) {
    return getEnv("CLOUDFLARE_ZONE_ID_MD3_IN") || null;
  }
  return getEnv("CLOUDFLARE_ZONE_ID_LEGACY") || getEnv("CLOUDFLARE_ZONE_ID") || null;
}
