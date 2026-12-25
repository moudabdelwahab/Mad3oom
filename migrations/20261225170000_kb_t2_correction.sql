-- ============================================================================
-- 20261225170000_kb_t2_correction.sql — تصحيح KB (E3) بعد T2 / الإطلاق المختصر
-- PREPARED ONLY — NOT APPLIED. لا تطبيق إنتاجي ولا تسجيل في schema_migrations
-- إلا بموافقة مالك مستقلة صريحة، وبعد تعريف الصفوف الحية (عامل آخر) ومطابقتها.
--
-- يصحّح 3 صفوف فقط من بذرة 172 (004 أسعار/واتساب/شاملة/متجر، 005 بوابة وهمية
-- + وعد ساعة، 006 وعد ساعة). المعتمد: المتقدمة 1,599/15,990 والفائقة
-- 2,599/25,990 ج.م؛ لا بيع/تفعيل جديد لواتساب/Bundle/Store/Pi وحقوق القائم
-- محفوظة لنهاية فترته؛ دفع يدوي بإثبات ومراجعة الأحد–الخميس 09:00–18:00 مصر.
--
-- علاقته بتحضير E3 السابق (parts/E3-kb-migration.sql، 2026-12-22): هذا الملف
-- يحلّ محلّه ولا يُطبَّقان معًا. فرقان مقصودان: (1) صياغة E3 السابقة «واتساب
-- ضمن الفائقة بطلب تفعيل وموافقة إدارة» تجاوزها الإطلاق المختصر — النص هنا
-- يغلق البيع/التفعيل الجديد صراحة؛ (2) الحارس هنا مطابقة حرفية كاملة
-- (title/category/excerpt/content/status/is_internal) بدل علامات جزئية.
-- إن كان E3 السابق طُبّق حيًا فعلًا فهذا الملف سيوقف (انحراف) قصدًا، ويحتاج
-- مسارًا منفصلًا بقرار مالك — لا يُعدَّل الحارس لتجاوزه.
--
-- الأمان: معاملة واحدة؛ snapshot قبل أي تحديث في
-- public.kb_t2_snapshot_20261225 (RLS بلا سياسات)؛ كل صف: جديد حرفيًا = تخطٍّ
-- بشرط وجود snapshot له، قديم حرفيًا = snapshot ثم تحديث، غير ذلك (غياب/
-- انحراف/حالة مختلفة) = استثناء يوقف الكل بلا تغيير جزئي (idempotent).
-- فحص محظورات + إثبات أسعار/ساعات داخل نفس المعاملة على الصفوف الثلاثة.
-- لا حذف، لا صفوف أخرى، لا suggested_questions، لا C11/استرداد.
-- التراجع: migrations/_rollback/20261225170000_kb_t2_correction_rollback.sql
-- ============================================================================

begin;

create table if not exists public.kb_t2_snapshot_20261225 (
  id           uuid primary key,
  title        text not null,
  category     text not null,
  excerpt      text,
  content      text not null,
  status       text not null,
  is_internal  boolean not null,
  captured_at  timestamptz not null default now()
);
alter table public.kb_t2_snapshot_20261225 enable row level security;
-- بلا سياسات قصدًا: service_role/المالك فقط.
comment on table public.kb_t2_snapshot_20261225 is
  'KB T2 correction 20261225170000: نسخة صفوف knowledge_base قبل التصحيح — للتراجع فقط، تُحذف بعد نافذة التراجع بموافقة مستقلة.';

do $$
declare
  v_row public.knowledge_base%rowtype;
  v_snap public.kb_t2_snapshot_20261225%rowtype;
  v_old_excerpt text; v_old_content text;
  v_new_excerpt text; v_new_content text;
begin

  -- ── 004: ما هي باقات مدعوم وأسعارها؟ ──
  v_old_excerpt := 'الأسعار بالجنيه المصري: مجانية 0، المتقدمة 999، الفائقة 1999 شهريًا.';
  v_old_content := $old$- مدعوم بيقدّم خطط دعم بالجنيه المصري، وكل الخطط المدفوعة متاحة بدورة شهرية أو سنوية.
- الخطة المجانية: 0 ج.م — 20 تذكرة دعم شهريًا.
- الخطة المتقدمة: 999 ج.م شهريًا / 9,999 ج.م سنويًا — 300 تذكرة دعم شهريًا.
- الخطة الفائقة: 1,999 ج.م شهريًا / 19,999 ج.م سنويًا — تذاكر دعم غير محدودة.
- واتساب بيزنس: 1,299 ج.م شهريًا / 12,999 ج.م سنويًا.
- الباقة الشاملة: 2,099 ج.م شهريًا / 22,999 ج.م سنويًا.
- المتاجر الإلكترونية: مش باقة منفصلة — مدمجة في الخطة الفائقة (1,999 ج.م شهريًا / 19,999 ج.م سنويًا)، بلا سعر مستقل.
- رصيد التذاكر الشهري بيتجدد أول كل شهر، وتقدر تشوف المتبقي من أيقونة المحفظة في حسابك أو من صفحة «اشتراكي».
- السعر الحالي والعروض النشطة تظهر دائمًا في صفحة الاشتراكات.$old$;
  v_new_excerpt := 'الأسعار بالجنيه المصري: مجانية 0، المتقدمة 1,599، الفائقة 2,599 شهريًا.';
  v_new_content := $new$- مدعوم بيقدّم خطط دعم بالجنيه المصري، والخطط المدفوعة المتاحة للاشتراك الجديد حاليًا هي المتقدمة والفائقة، بدورة شهرية أو سنوية.
- الخطة المجانية: 0 ج.م — 20 تذكرة دعم شهريًا.
- الخطة المتقدمة: 1,599 ج.م شهريًا / 15,990 ج.م سنويًا — 300 تذكرة دعم شهريًا.
- الخطة الفائقة: 2,599 ج.م شهريًا / 25,990 ج.م سنويًا — تذاكر دعم غير محدودة.
- واتساب بيزنس والباقة الشاملة وباقة المتاجر مش متاحة للبيع أو التفعيل الجديد حاليًا، ومفيش لها سعر للاشتراك الجديد. الاشتراكات القائمة عليها حقوقها محفوظة لحد نهاية فترتها المدفوعة.
- رصيد التذاكر الشهري بيتجدد أول كل شهر، وتقدر تشوف المتبقي من أيقونة المحفظة في حسابك أو من صفحة «اشتراكي».
- الأسعار الحالية وتفاصيل كل خطة تظهر دائمًا في صفحة الاشتراكات.$new$;
  select * into v_row from public.knowledge_base where id = 'a1720004-0004-4004-8004-000000000004' for update;
  if not found then
    raise exception 'KB-T2: صف 004 غير موجود — توقّف بلا تغيير';
  elsif v_row.title <> 'ما هي باقات مدعوم وأسعارها؟' or v_row.category <> 'الاشتراكات والباقات'
        or v_row.status <> 'published' or v_row.is_internal is distinct from false then
    raise exception 'KB-T2: هوية/حالة صف 004 مختلفة عن بذرة 172 — انحراف، توقّف بلا تغيير';
  elsif v_row.excerpt = v_new_excerpt and v_row.content = v_new_content then
    select * into v_snap from public.kb_t2_snapshot_20261225 where id = v_row.id;
    if not found or v_snap.excerpt <> v_old_excerpt or v_snap.content <> v_old_content then
      raise exception 'KB-T2: صف 004 بالجديد لكن snapshot القديم غائب/مختلف — توقّف (لا تراجع مضمون)';
    end if;
    raise notice 'KB-T2: صف 004 أصلًا بالجديد وsnapshot سليم — تخطٍّ';
  elsif v_row.excerpt = v_old_excerpt and v_row.content = v_old_content then
    insert into public.kb_t2_snapshot_20261225
      (id, title, category, excerpt, content, status, is_internal)
    values (v_row.id, v_row.title, v_row.category, v_row.excerpt,
            v_row.content, v_row.status, v_row.is_internal)
    on conflict (id) do nothing;
    select * into v_snap from public.kb_t2_snapshot_20261225 where id = v_row.id;
    if v_snap.excerpt <> v_old_excerpt or v_snap.content <> v_old_content
       or v_snap.title <> v_row.title or v_snap.category <> v_row.category then
      raise exception 'KB-T2: snapshot قائم لصف 004 مختلف عن القديم المتوقع — توقّف بلا تغيير';
    end if;
    update public.knowledge_base
       set excerpt = v_new_excerpt, content = v_new_content
     where id = v_row.id;
    raise notice 'KB-T2: صف 004 حُدّث بعد snapshot';
  else
    raise exception 'KB-T2: محتوى صف 004 لا يطابق قديم 172 ولا الجديد حرفيًا — انحراف حي، توقّف بلا تغيير جزئي';
  end if;

  -- ── 005: إيه طرق الدفع المتاحة؟ ──
  v_old_excerpt := 'تحويل بنكي ومحفظة كاش وإنستاباي، مع إثبات تحويل ومراجعة خلال ساعة.';
  v_old_content := $old$- عند إرسال طلب الاشتراك لازم تختار وسيلة دفع، والمتاح:
- تحويل بنكي
- محفظة كاش
- إنستاباي
- بوابة دفع إلكترونية (داخلية)
- الأسعار بالجنيه المصري. نقبل التحويل البنكي وإنستاباي ومحافظ الكاش.
- التحويل البنكي والمحفظة وإنستاباي كلها تحويلات خارجية: بتتطلب إرفاق صورة أو ملف PDF كإثبات تحويل (حتى 8 ميجابايت)، وهدف أول رد على تذكرة الطلب بيبقى ساعة واحدة.$old$;
  v_new_excerpt := 'تحويل بنكي ومحفظة كاش وإنستاباي، مع إثبات تحويل ومراجعة يدوية.';
  v_new_content := $new$- الدفع في مدعوم يدوي بالكامل: عند إرسال طلب الاشتراك بتختار وسيلة تحويل، والمتاح:
- تحويل بنكي
- محفظة كاش
- إنستاباي
- لا توجد بوابة دفع إلكترونية في مدعوم حاليًا، ومفيش دفع بالبطاقة داخل المنصة.
- الأسعار بالجنيه المصري، وبيانات التحويل (الحساب/المحفظة) بتظهر لك في صفحة الاشتراكات وقت إنشاء الطلب.
- كل وسائل الدفع تحويلات خارجية: لازم ترفق صورة أو ملف PDF كإثبات تحويل (حتى 8 ميجابايت) مع الطلب، والإثبات شرط أساسي لمراجعة الطلب.
- طلبك بيتراجع يدويًا من فريق الدعم خلال ساعات العمل: الأحد إلى الخميس، 9 صباحًا إلى 6 مساءً (بتوقيت مصر)، والتفعيل بيتم بعد تأكيد المراجعة — مفيش تفعيل تلقائي.$new$;
  select * into v_row from public.knowledge_base where id = 'a1720005-0005-4005-8005-000000000005' for update;
  if not found then
    raise exception 'KB-T2: صف 005 غير موجود — توقّف بلا تغيير';
  elsif v_row.title <> 'إيه طرق الدفع المتاحة؟' or v_row.category <> 'الفوترة والمدفوعات'
        or v_row.status <> 'published' or v_row.is_internal is distinct from false then
    raise exception 'KB-T2: هوية/حالة صف 005 مختلفة عن بذرة 172 — انحراف، توقّف بلا تغيير';
  elsif v_row.excerpt = v_new_excerpt and v_row.content = v_new_content then
    select * into v_snap from public.kb_t2_snapshot_20261225 where id = v_row.id;
    if not found or v_snap.excerpt <> v_old_excerpt or v_snap.content <> v_old_content then
      raise exception 'KB-T2: صف 005 بالجديد لكن snapshot القديم غائب/مختلف — توقّف (لا تراجع مضمون)';
    end if;
    raise notice 'KB-T2: صف 005 أصلًا بالجديد وsnapshot سليم — تخطٍّ';
  elsif v_row.excerpt = v_old_excerpt and v_row.content = v_old_content then
    insert into public.kb_t2_snapshot_20261225
      (id, title, category, excerpt, content, status, is_internal)
    values (v_row.id, v_row.title, v_row.category, v_row.excerpt,
            v_row.content, v_row.status, v_row.is_internal)
    on conflict (id) do nothing;
    select * into v_snap from public.kb_t2_snapshot_20261225 where id = v_row.id;
    if v_snap.excerpt <> v_old_excerpt or v_snap.content <> v_old_content
       or v_snap.title <> v_row.title or v_snap.category <> v_row.category then
      raise exception 'KB-T2: snapshot قائم لصف 005 مختلف عن القديم المتوقع — توقّف بلا تغيير';
    end if;
    update public.knowledge_base
       set excerpt = v_new_excerpt, content = v_new_content
     where id = v_row.id;
    raise notice 'KB-T2: صف 005 حُدّث بعد snapshot';
  else
    raise exception 'KB-T2: محتوى صف 005 لا يطابق قديم 172 ولا الجديد حرفيًا — انحراف حي، توقّف بلا تغيير جزئي';
  end if;

  -- ── 006: إزاي أدفع بالتحويل البنكي؟ ──
  v_old_excerpt := 'حوّل خارج المنصة، أرفق إثبات التحويل مع الطلب، وتابع من التذكرة.';
  v_old_content := $old$- من صفحة الاشتراكات اختر الخطة والدورة (شهرية أو سنوية) واضغط «اشترك الآن».
- اختر وسيلة الدفع: تحويل بنكي (أو محفظة كاش أو إنستاباي).
- نفّذ التحويل خارج المنصة، ثم أرفق صورة أو ملف PDF كإثبات تحويل (إلزامي، حتى 8 ميجابايت)، واكتب مرجع التحويل لو متوفر.
- طلبك بيتفتح له تذكرة بعنوان زي «طلب اشتراك - …» — تابع منها الطلب زي أي تذكرة.
- هدف أول رد على تذكرة الطلب ساعة واحدة كحد أقصى، والتفعيل يتم بعد مراجعة فريق الدعم وتأكيده.
- لو الطلب اتأكد أو اترفض، حالة التذكرة بتوصل لـ«مكتملة» أو «مرفوضة».$old$;
  v_new_excerpt := 'حوّل خارج المنصة، أرفق إثبات التحويل مع الطلب، وتابع من التذكرة.';
  v_new_content := $new$- من صفحة الاشتراكات اختر الخطة والدورة (شهرية أو سنوية) واضغط «اشترك الآن».
- اختر وسيلة الدفع: تحويل بنكي (أو محفظة كاش أو إنستاباي). الدفع يدوي، ومفيش بوابة دفع إلكترونية في مدعوم حاليًا.
- نفّذ التحويل خارج المنصة، ثم أرفق صورة أو ملف PDF كإثبات تحويل (إلزامي، حتى 8 ميجابايت)، واكتب مرجع التحويل لو متوفر.
- طلبك بيتفتح له تذكرة بعنوان زي «طلب اشتراك - …» — تابع منها الطلب زي أي تذكرة.
- المراجعة يدوية وبتتم خلال ساعات العمل: الأحد إلى الخميس، 9 صباحًا إلى 6 مساءً (بتوقيت مصر)، والتفعيل بيتم بعد مراجعة فريق الدعم وتأكيده — مفيش تفعيل تلقائي.
- لو الطلب اتأكد أو اترفض، حالة التذكرة بتوصل لـ«مكتملة» أو «مرفوضة».$new$;
  select * into v_row from public.knowledge_base where id = 'a1720006-0006-4006-8006-000000000006' for update;
  if not found then
    raise exception 'KB-T2: صف 006 غير موجود — توقّف بلا تغيير';
  elsif v_row.title <> 'إزاي أدفع بالتحويل البنكي؟' or v_row.category <> 'الفوترة والمدفوعات'
        or v_row.status <> 'published' or v_row.is_internal is distinct from false then
    raise exception 'KB-T2: هوية/حالة صف 006 مختلفة عن بذرة 172 — انحراف، توقّف بلا تغيير';
  elsif v_row.excerpt = v_new_excerpt and v_row.content = v_new_content then
    select * into v_snap from public.kb_t2_snapshot_20261225 where id = v_row.id;
    if not found or v_snap.excerpt <> v_old_excerpt or v_snap.content <> v_old_content then
      raise exception 'KB-T2: صف 006 بالجديد لكن snapshot القديم غائب/مختلف — توقّف (لا تراجع مضمون)';
    end if;
    raise notice 'KB-T2: صف 006 أصلًا بالجديد وsnapshot سليم — تخطٍّ';
  elsif v_row.excerpt = v_old_excerpt and v_row.content = v_old_content then
    insert into public.kb_t2_snapshot_20261225
      (id, title, category, excerpt, content, status, is_internal)
    values (v_row.id, v_row.title, v_row.category, v_row.excerpt,
            v_row.content, v_row.status, v_row.is_internal)
    on conflict (id) do nothing;
    select * into v_snap from public.kb_t2_snapshot_20261225 where id = v_row.id;
    if v_snap.excerpt <> v_old_excerpt or v_snap.content <> v_old_content
       or v_snap.title <> v_row.title or v_snap.category <> v_row.category then
      raise exception 'KB-T2: snapshot قائم لصف 006 مختلف عن القديم المتوقع — توقّف بلا تغيير';
    end if;
    update public.knowledge_base
       set excerpt = v_new_excerpt, content = v_new_content
     where id = v_row.id;
    raise notice 'KB-T2: صف 006 حُدّث بعد snapshot';
  else
    raise exception 'KB-T2: محتوى صف 006 لا يطابق قديم 172 ولا الجديد حرفيًا — انحراف حي، توقّف بلا تغيير جزئي';
  end if;

end $$;

-- ── فحص محظورات + إثبات معتمد داخل نفس المعاملة (فشل = تراجع كامل) ──
do $$
declare v_bad integer; v_other integer; v_ok integer;
begin
  select count(*) into v_bad
    from public.knowledge_base
   where id in ('a1720004-0004-4004-8004-000000000004',
                'a1720005-0005-4005-8005-000000000005',
                'a1720006-0006-4006-8006-000000000006')
     and ((coalesce(excerpt,'') || ' ' || content) ~
         '(^|[^0-9,])(999|9,999|9999|1,999|1999|19,999|19999|1,299|1299|12,999|12999|2,099|2099|22,999|22999)([^0-9]|$)'
      or (coalesce(excerpt,'') || ' ' || content) ~
         '(بوابة دفع إلكترونية \(داخلية\)|ساعة واحدة|مراجعة خلال ساعة|واتساب بيزنس:|الباقة الشاملة:|المتاجر الإلكترونية:|ضمن الخطة الفائقة|طلب تفعيل|عرض الإطلاق)');
  if v_bad <> 0 then
    raise exception 'KB-T2: بقيت % صفوف مستهدفة بمحتوى محظور بعد التحديث', v_bad;
  end if;

  select count(*) into v_ok from public.knowledge_base
   where (id = 'a1720004-0004-4004-8004-000000000004'
          and content like '%1,599 ج.م شهريًا / 15,990%'
          and content like '%2,599 ج.م شهريًا / 25,990%'
          and content like '%مش متاحة للبيع أو التفعيل الجديد%')
      or (id in ('a1720005-0005-4005-8005-000000000005',
                 'a1720006-0006-4006-8006-000000000006')
          and content like '%الأحد إلى الخميس، 9 صباحًا إلى 6 مساءً%'
          and content like '%مفيش تفعيل تلقائي%');
  if v_ok <> 3 then
    raise exception 'KB-T2: إثبات الأسعار/الساعات/الإغلاق ناقص (%/3) — تراجع كامل', v_ok;
  end if;

  -- تنبيه فقط (خارج نطاق هذا الملف): صفوف منشورة أخرى بمحظورات تحتاج مسارًا منفصلًا.
  select count(*) into v_other
    from public.knowledge_base
   where status = 'published' and is_internal = false
     and id not in ('a1720004-0004-4004-8004-000000000004',
                    'a1720005-0005-4005-8005-000000000005',
                    'a1720006-0006-4006-8006-000000000006')
     and (coalesce(excerpt,'') || ' ' || content) ~
         '(1,999|19,999|1,299|12,999|2,099|22,999|بوابة دفع إلكترونية \(داخلية\)|ساعة واحدة)';
  if v_other > 0 then
    raise notice 'KB-T2 تحذير: % صفوف KB منشورة أخرى تحمل محظورات — خارج هذا الترحيل، تحتاج قرارًا/مسارًا منفصلًا', v_other;
  end if;
  raise notice 'OK KB-T2: الصفوف الثلاثة نظيفة وبالأسعار/الساعات المعتمدة';
end $$;

commit;
