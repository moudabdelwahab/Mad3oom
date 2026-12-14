// Routing Middleware ضيّق جدًا: جذر ex.md3.in فقط يخدم صفحة بريد
// الموظفين. لا يمكن الاعتماد على rewrite في vercel.json هنا لأن
// الأسبقية للـfilesystem قبل rewrites، و/ يطابق index.html الحقيقي،
// بينما الـmiddleware يعمل قبل الكاش/التقديم. كل طلب آخر يمر بلا
// أي تغيير. بلا أي اعتماديات: ترويسة x-middleware-rewrite هي آلية
// الـrewrite نفسها التي يولّدها مساعد rewrite() في @vercel/functions،
// فلا حاجة لإضافة حزمة جديدة إلى موقع ثابت.
export const config = {
    matcher: '/',
};

export default function middleware(request) {
    const url = new URL(request.url);
    if (url.hostname === 'ex.md3.in' && url.pathname === '/') {
        const destination = new URL('/employee-mailbox.html', url);
        destination.search = url.search;
        return new Response(null, {
            headers: { 'x-middleware-rewrite': destination.toString() },
        });
    }
    return new Response(null, {
        headers: { 'x-middleware-next': '1' },
    });
}
