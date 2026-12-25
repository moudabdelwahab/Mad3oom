-- ============================================================================
-- تراجع 20261225170000_kb_t2_correction — PREPARED ONLY، طوارئ/بأمر مالك صريح.
-- يعيد الصفوف الثلاثة حرفيًا من public.kb_t2_snapshot_20261225. لا يحذف جدول
-- snapshot (تنظيف منفصل بعد نافذة التراجع وبموافقة مستقلة)، ولا يلمس صفًا آخر.
-- حارس انحراف: كل صف يجب أن يكون إما بالجديد حرفيًا (يُسترجع) أو بالقديم
-- حرفيًا أصلًا (تخطٍّ — تراجع مكرر آمن)؛ أي محتوى ثالث = استثناء بلا تغيير.
-- ملحوظة: الاسترجاع يعيد أسعارًا قديمة/وعودًا ملغاة عمدًا — لا يُشغَّل إلا
-- كتراجع طارئ موثّق، ومحفّز 013 سيحدّث updated_at (متوقع).
-- ============================================================================

begin;

do $$
declare
  v_row public.knowledge_base%rowtype;
  v_snap public.kb_t2_snapshot_20261225%rowtype;
  v_new_excerpt text; v_new_content text;
begin
  if to_regclass('public.kb_t2_snapshot_20261225') is null then
    raise exception 'KB-T2-rollback: جدول snapshot غير موجود — لا تراجع من هذا الملف';
  end if;

  -- ── 004 ──
  v_new_excerpt := 'الأسعار بالجنيه المصري: مجانية 0، المتقدمة 1,599، الفائقة 2,599 شهريًا.';
  v_new_content := $new$- مدعوم بيقدّم خطط دعم بالجنيه المصري، والخطط المدفوعة المتاحة للاشتراك الجديد حاليًا هي المتقدمة والفائقة، بدورة شهرية أو سنوية.
- الخطة المجانية: 0 ج.م — 20 تذكرة دعم شهريًا.
- الخطة المتقدمة: 1,599 ج.م شهريًا / 15,990 ج.م سنويًا — 300 تذكرة دعم شهريًا.
- الخطة الفائقة: 2,599 ج.م شهريًا / 25,990 ج.م سنويًا — تذاكر دعم غير محدودة.
- واتساب بيزنس والباقة الشاملة وباقة المتاجر مش متاحة للبيع أو التفعيل الجديد حاليًا، ومفيش لها سعر للاشتراك الجديد. الاشتراكات القائمة عليها حقوقها محفوظة لحد نهاية فترتها المدفوعة.
- رصيد التذاكر الشهري بيتجدد أول كل شهر، وتقدر تشوف المتبقي من أيقونة المحفظة في حسابك أو من صفحة «اشتراكي».
- الأسعار الحالية وتفاصيل كل خطة تظهر دائمًا في صفحة الاشتراكات.$new$;
  select * into v_snap from public.kb_t2_snapshot_20261225 where id = 'a1720004-0004-4004-8004-000000000004';
  if not found then
    raise exception 'KB-T2-rollback: snapshot صف 004 غائب — توقّف بلا تغيير';
  end if;
  select * into v_row from public.knowledge_base where id = 'a1720004-0004-4004-8004-000000000004' for update;
  if not found then
    raise exception 'KB-T2-rollback: صف 004 غير موجود — توقّف بلا تغيير';
  elsif v_row.excerpt = v_snap.excerpt and v_row.content = v_snap.content
        and v_row.title = v_snap.title and v_row.category = v_snap.category then
    raise notice 'KB-T2-rollback: صف 004 بالقديم أصلًا — تخطٍّ';
  elsif v_row.excerpt = v_new_excerpt and v_row.content = v_new_content then
    update public.knowledge_base
       set title = v_snap.title, category = v_snap.category,
           excerpt = v_snap.excerpt, content = v_snap.content,
           status = v_snap.status, is_internal = v_snap.is_internal
     where id = v_row.id;
    raise notice 'KB-T2-rollback: صف 004 استُرجع من snapshot';
  else
    raise exception 'KB-T2-rollback: محتوى صف 004 ثالث (لا جديد ولا snapshot) — انحراف، توقّف بلا تغيير';
  end if;

  -- ── 005 ──
  v_new_excerpt := 'تحويل بنكي ومحفظة كاش وإنستاباي، مع إثبات تحويل ومراجعة يدوية.';
  v_new_content := $new$- الدفع في مدعوم يدوي بالكامل: عند إرسال طلب الاشتراك بتختار وسيلة تحويل، والمتاح:
- تحويل بنكي
- محفظة كاش
- إنستاباي
- لا توجد بوابة دفع إلكترونية في مدعوم حاليًا، ومفيش دفع بالبطاقة داخل المنصة.
- الأسعار بالجنيه المصري، وبيانات التحويل (الحساب/المحفظة) بتظهر لك في صفحة الاشتراكات وقت إنشاء الطلب.
- كل وسائل الدفع تحويلات خارجية: لازم ترفق صورة أو ملف PDF كإثبات تحويل (حتى 8 ميجابايت) مع الطلب، والإثبات شرط أساسي لمراجعة الطلب.
- طلبك بيتراجع يدويًا من فريق الدعم خلال ساعات العمل: الأحد إلى الخميس، 9 صباحًا إلى 6 مساءً (بتوقيت مصر)، والتفعيل بيتم بعد تأكيد المراجعة — مفيش تفعيل تلقائي.$new$;
  select * into v_snap from public.kb_t2_snapshot_20261225 where id = 'a1720005-0005-4005-8005-000000000005';
  if not found then
    raise exception 'KB-T2-rollback: snapshot صف 005 غائب — توقّف بلا تغيير';
  end if;
  select * into v_row from public.knowledge_base where id = 'a1720005-0005-4005-8005-000000000005' for update;
  if not found then
    raise exception 'KB-T2-rollback: صف 005 غير موجود — توقّف بلا تغيير';
  elsif v_row.excerpt = v_snap.excerpt and v_row.content = v_snap.content
        and v_row.title = v_snap.title and v_row.category = v_snap.category then
    raise notice 'KB-T2-rollback: صف 005 بالقديم أصلًا — تخطٍّ';
  elsif v_row.excerpt = v_new_excerpt and v_row.content = v_new_content then
    update public.knowledge_base
       set title = v_snap.title, category = v_snap.category,
           excerpt = v_snap.excerpt, content = v_snap.content,
           status = v_snap.status, is_internal = v_snap.is_internal
     where id = v_row.id;
    raise notice 'KB-T2-rollback: صف 005 استُرجع من snapshot';
  else
    raise exception 'KB-T2-rollback: محتوى صف 005 ثالث (لا جديد ولا snapshot) — انحراف، توقّف بلا تغيير';
  end if;

  -- ── 006 ──
  v_new_excerpt := 'حوّل خارج المنصة، أرفق إثبات التحويل مع الطلب، وتابع من التذكرة.';
  v_new_content := $new$- من صفحة الاشتراكات اختر الخطة والدورة (شهرية أو سنوية) واضغط «اشترك الآن».
- اختر وسيلة الدفع: تحويل بنكي (أو محفظة كاش أو إنستاباي). الدفع يدوي، ومفيش بوابة دفع إلكترونية في مدعوم حاليًا.
- نفّذ التحويل خارج المنصة، ثم أرفق صورة أو ملف PDF كإثبات تحويل (إلزامي، حتى 8 ميجابايت)، واكتب مرجع التحويل لو متوفر.
- طلبك بيتفتح له تذكرة بعنوان زي «طلب اشتراك - …» — تابع منها الطلب زي أي تذكرة.
- المراجعة يدوية وبتتم خلال ساعات العمل: الأحد إلى الخميس، 9 صباحًا إلى 6 مساءً (بتوقيت مصر)، والتفعيل بيتم بعد مراجعة فريق الدعم وتأكيده — مفيش تفعيل تلقائي.
- لو الطلب اتأكد أو اترفض، حالة التذكرة بتوصل لـ«مكتملة» أو «مرفوضة».$new$;
  select * into v_snap from public.kb_t2_snapshot_20261225 where id = 'a1720006-0006-4006-8006-000000000006';
  if not found then
    raise exception 'KB-T2-rollback: snapshot صف 006 غائب — توقّف بلا تغيير';
  end if;
  select * into v_row from public.knowledge_base where id = 'a1720006-0006-4006-8006-000000000006' for update;
  if not found then
    raise exception 'KB-T2-rollback: صف 006 غير موجود — توقّف بلا تغيير';
  elsif v_row.excerpt = v_snap.excerpt and v_row.content = v_snap.content
        and v_row.title = v_snap.title and v_row.category = v_snap.category then
    raise notice 'KB-T2-rollback: صف 006 بالقديم أصلًا — تخطٍّ';
  elsif v_row.excerpt = v_new_excerpt and v_row.content = v_new_content then
    update public.knowledge_base
       set title = v_snap.title, category = v_snap.category,
           excerpt = v_snap.excerpt, content = v_snap.content,
           status = v_snap.status, is_internal = v_snap.is_internal
     where id = v_row.id;
    raise notice 'KB-T2-rollback: صف 006 استُرجع من snapshot';
  else
    raise exception 'KB-T2-rollback: محتوى صف 006 ثالث (لا جديد ولا snapshot) — انحراف، توقّف بلا تغيير';
  end if;

end $$;

commit;
