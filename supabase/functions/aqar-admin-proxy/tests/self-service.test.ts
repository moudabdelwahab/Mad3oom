// tests/self-service.test.ts — اختبارات الخدمة الذاتية للمستأجر عبر واتساب — خالصة
// ------------------------------------------------------------
// مرآة حرفية لاختبارات المرجع في ريبو التطبيق
// (`supabase/functions/whatsapp-dispatch/tests/self-service.test.ts`):
// نفس الحالات والنصوص حرفيًا. أي تغيير نص هنا يجب أن يطابق المرجع
// أو يُحدَّث معًا — النصوص معتمَدة كما هي حتى يقرر محمود غير ذلك.
// النيّة: الرصيد / موعد الدفع / حالة الإيجار — مع استبعاد رمز التحقق
// (6 أرقام) وبلاغ الدفع (PAY_CONFIRM:) من مسار الخدمة الذاتية.
// الردود: عربية، تذكر يوم الاستحقاق دائمًا، ولا تذكر العمولة أبدًا.
// ============================================================
import { assertEquals, assertMatch, assertNotMatch } from 'jsr:@std/assert@1';
import {
  buildSelfServiceReply,
  detectSelfServiceIntent,
  normalizeArabicText,
  type SelfServiceRentStatus,
} from '../_shared/self-service.ts';

const UNPAID: SelfServiceRentStatus = {
  tenant_name: 'أحمد محمد',
  apartment_number: '12',
  monthly_rent: 5000,
  amount_paid: 0,
  amount_remaining: 5000,
  is_paid: false,
  is_partially_paid: false,
  due_day: 5,
  rent_status: 'pending',
};

const PARTIAL: SelfServiceRentStatus = {
  ...UNPAID,
  amount_paid: 2000,
  amount_remaining: 3000,
  is_partially_paid: true,
};

const OVERDUE: SelfServiceRentStatus = { ...UNPAID, rent_status: 'overdue' };

const PAID: SelfServiceRentStatus = {
  ...UNPAID,
  amount_paid: 5000,
  amount_remaining: 0,
  is_paid: true,
  rent_status: 'paid',
};

Deno.test('التوحيد: تشكيل وأشكال الألف والتاء المربوطة تُدمَج', () => {
  assertEquals(normalizeArabicText('الرصِيد؟'), 'الرصيد؟');
  assertEquals(normalizeArabicText('كم المتبقّي عليَّا؟'), 'كم المتبقي عليا؟');
  assertEquals(normalizeArabicText('  موعد   الدفع  '), 'موعد الدفع');
  assertEquals(normalizeArabicText(null), '');
});

Deno.test('النيّة: الرصيد — صيغ المستأجر الشائعة', () => {
  assertEquals(detectSelfServiceIntent('كم الرصيد؟'), 'balance');
  assertEquals(detectSelfServiceIntent('المتبقي عليا كام؟'), 'balance');
  assertEquals(detectSelfServiceIntent('عليا كام الشهر ده؟'), 'balance');
  assertEquals(detectSelfServiceIntent('الايجار كام؟'), 'balance');
  assertEquals(detectSelfServiceIntent('باقي عليا ايه؟'), 'balance');
  assertEquals(detectSelfServiceIntent('ايه المستحق عليا؟'), 'balance');
  assertEquals(detectSelfServiceIntent('عايز اعرف حسابي'), 'balance');
});

Deno.test('النيّة: موعد الدفع', () => {
  assertEquals(detectSelfServiceIntent('موعد الدفع امتى؟'), 'due_date');
  assertEquals(detectSelfServiceIntent('امتى ادفع الايجار؟'), 'due_date');
  assertEquals(detectSelfServiceIntent('يوم الاستحقاق امتى؟'), 'due_date');
  assertEquals(detectSelfServiceIntent('تاريخ الاستحقاق؟'), 'due_date');
});

Deno.test('النيّة: حالة الإيجار', () => {
  assertEquals(detectSelfServiceIntent('حاله الايجار ايه؟'), 'rent_status');
  assertEquals(detectSelfServiceIntent('الايجار اتدفع ولا لسه؟'), 'rent_status');
  assertEquals(detectSelfServiceIntent('انا سددت الشهر ده؟'), 'rent_status');
});

Deno.test('النيّة: 6 أرقام = رمز تحقق لا خدمة ذاتية', () => {
  assertEquals(detectSelfServiceIntent('123456'), null);
  assertEquals(detectSelfServiceIntent('الرمز 123456'), null);
  assertEquals(detectSelfServiceIntent('كم الرصيد؟ 123456'), null);
});

Deno.test('النيّة: PAY_CONFIRM = بلاغ دفع لا خدمة ذاتية', () => {
  assertEquals(detectSelfServiceIntent('PAY_CONFIRM:abc-123'), null);
  assertEquals(detectSelfServiceIntent('pay_confirm:abc-123'), null);
});

Deno.test('النيّة: رسالة عامة بلا نيّة = null — تذهب للمسار العادي', () => {
  assertEquals(detectSelfServiceIntent('السلام عليكم'), null);
  assertEquals(detectSelfServiceIntent('شكرًا'), null);
  assertEquals(detectSelfServiceIntent(''), null);
  assertEquals(detectSelfServiceIntent(null), null);
});

Deno.test('النيّة: الرصيد والموعد معًا — الرصيد يفوز وردّه يذكر الموعد أصلًا', () => {
  assertEquals(detectSelfServiceIntent('كم المتبقي وموعد الدفع امتى؟'), 'balance');
  const reply = buildSelfServiceReply('balance', UNPAID);
  assertMatch(reply, /يوم الاستحقاق 5/);
});

Deno.test('الرد: رصيد غير مسدَّد يذكر المبلغ والحالة والموعد', () => {
  assertEquals(
    buildSelfServiceReply('balance', UNPAID),
    'أهلًا أحمد محمد، إيجار شقة 12 بمبلغ 5000 ج.م مستحق، ويوم الاستحقاق 5 من كل شهر.',
  );
  assertEquals(
    buildSelfServiceReply('balance', OVERDUE),
    'أهلًا أحمد محمد، إيجار شقة 12 بمبلغ 5000 ج.م متأخر، ويوم الاستحقاق 5 من كل شهر.',
  );
});

Deno.test('الرد: رصيد جزئي يفصّل المدفوع والمتبقّي', () => {
  assertEquals(
    buildSelfServiceReply('balance', PARTIAL),
    'أهلًا أحمد محمد، إيجار شقة 12 بمبلغ 5000 ج.م — دُفع منه 2000 ج.م وتبقّى 3000 ج.م، ويوم الاستحقاق 5 من كل شهر.',
  );
});

Deno.test('الرد: موعد الدفع يذكر المتبقّي؛ والمسدَّد يذكر الشهر القادم', () => {
  assertEquals(
    buildSelfServiceReply('due_date', UNPAID),
    'أهلًا أحمد محمد، موعد استحقاق إيجار شقة 12 يوم 5 من كل شهر — والمتبقّي عليك 5000 ج.م.',
  );
  assertEquals(
    buildSelfServiceReply('due_date', PAID),
    'أهلًا أحمد محمد، إيجار شقة 12 مسدَّد بالكامل لهذا الشهر ✅ — وموعد الاستحقاق القادم يوم 5 من الشهر القادم.',
  );
});

Deno.test('الرد: مسدَّد بالكامل — شكرًا بلا مبلغ متبقٍّ', () => {
  assertEquals(
    buildSelfServiceReply('balance', PAID),
    'أهلًا أحمد محمد، إيجار شقة 12 مسدَّد بالكامل لهذا الشهر ✅ — شكرًا لالتزامك.',
  );
  assertEquals(
    buildSelfServiceReply('rent_status', PAID),
    'أهلًا أحمد محمد، إيجار شقة 12 مسدَّد بالكامل لهذا الشهر ✅ — شكرًا لالتزامك.',
  );
});

Deno.test('الرد: حالة الإيجار جزئيًا تذكر المدفوع والمتبقّي والحالة', () => {
  assertEquals(
    buildSelfServiceReply('rent_status', PARTIAL),
    'أهلًا أحمد محمد، إيجار شقة 12 بمبلغ 5000 ج.م — دُفع منه 2000 ج.م وتبقّى 3000 ج.م (مستحق)، ويوم الاستحقاق 5 من كل شهر.',
  );
});

Deno.test('الرد: لا عمولة في أي رد — العمولة داخلية لا تصل للمستأجر', () => {
  for (const intent of ['balance', 'due_date', 'rent_status'] as const) {
    for (const status of [UNPAID, PARTIAL, OVERDUE, PAID]) {
      assertNotMatch(buildSelfServiceReply(intent, status), /عمول/);
    }
  }
});

Deno.test('الرد: المبلغ يُنسَّق بلا كسور زائدة', () => {
  assertMatch(buildSelfServiceReply('balance', { ...UNPAID, monthly_rent: 7500.5, amount_remaining: 7500.5 }), /7500\.5 ج\.م/);
});
