// ============================================================
// _shared/cors.ts — ترويسات CORS لدالة aqar-admin-proxy
// ------------------------------------------------------------
// نفس ترويسات aqar-auth على هذا المشروع: المنشأ مفتوح لأن الصفحة
// تنادي الدالة من متصفح مالك مدعوم بمصادقة Bearer، والتفويض
// خادميّ بالكامل فلا يعتمد على المنشأ.
// ============================================================
export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
