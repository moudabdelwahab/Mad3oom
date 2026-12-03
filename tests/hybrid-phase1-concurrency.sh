#!/usr/bin/env bash
# hybrid-phase1-concurrency.sh — اختبار تزامن حقيقي لمنع الدائرة (§2.4، مانع 2).
# ----------------------------------------------------------------------------
# جلستان منفصلتان حقيقيتان (عمليتا psql مستقلتان — ليست محاكاة متتابعة):
#   A: تنشئ X→Y وتحتفظ بمعاملتها مفتوحة 8 ثوانٍ ثم commit.
#   B: تحاول Y→X أثناء فتح معاملة A — فيجب أن تُحجب على القفل الاستشاري
#      حتى commit A، ثم تفشل بـ check_violation (رسالة prevent_agent_cycle)،
#      وتبقى حافة واحدة فقط (X→Y).
#
# قبل إصلاح القفل الاستشاري كانت B تنجح مع A (سلسلة فارغة = لا صفوف تُقفل)
# فتُعتمَد الدائرة — مثبَت تنفيذًا 2026-12-03. بعد الإصلاح: B تفشل حتمًا.
#
# يُشغَّل من المشغّل (tests/hybrid-phase1-local-db.sh) بعد test-169 وقبل
# التراجع. يستخدم متغيرات البيئة التي يصدّرها المشغّل (بلا JWTs وبلا أسرار).
# الخروج 0 مع HYBRID-CONCURRENCY-PASS عند النجاح؛ وغير صفري عند أي فشل.
# ----------------------------------------------------------------------------
set -u
: "${PGBIN:?PGBIN is required}"
: "${PGHOST:?PGHOST is required}"
: "${PGPORT:?PGPORT is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGDATABASE:?PGDATABASE is required}"

X='a0000000-0000-0000-0000-000000000012'
Y='a0000000-0000-0000-0000-000000000013'
A_OWNER='11111111-1111-1111-1111-111111111111'
PSQL=("$PGBIN/psql" -v ON_ERROR_STOP=1 -X -q -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE")

# إعداد: وكيلان جديدان + تنظيف أي علاقة سابقة بينهما (لإعادة التشغيل المستقل).
"${PSQL[@]}" -tAc "insert into public.ai_agents (id, slug, name, type, status) values ('$X','cycle-x','Cycle X','sub_agent','stopped'),('$Y','cycle-y','Cycle Y','sub_agent','stopped') on conflict (id) do nothing;" >/dev/null
"${PSQL[@]}" -tAc "delete from public.ai_agent_relationships where (parent_agent_id='$X' and child_agent_id='$Y') or (parent_agent_id='$Y' and child_agent_id='$X');" >/dev/null

TMP="$(mktemp -d /tmp/hybrid-phase1-concurrency.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

# الجلسة A (خلفية): إدراج X→Y ثم انتظار 8 ثوانٍ داخل المعاملة ثم commit.
timeout 25 "${PGBIN}/psql" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 -X -q \
  -c "begin; insert into public.ai_agent_relationships (parent_agent_id, child_agent_id, owner_id, created_by) values ('$X','$Y','$A_OWNER','$A_OWNER'); select pg_sleep(8); commit;" \
  > "$TMP/A.log" 2>&1 &
PID_A=$!
sleep 2
# الجلسة B (أمامية): إدراج Y→X أثناء فتح معاملة A — يجب أن تُحجب ثم تفشل.
set +e
timeout 25 "${PGBIN}/psql" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 -X -q \
  -c "begin; insert into public.ai_agent_relationships (parent_agent_id, child_agent_id, owner_id, created_by) values ('$Y','$X','$A_OWNER','$A_OWNER'); commit;" \
  > "$TMP/B.log" 2>&1
B_EXIT=$?
wait "$PID_A"; A_EXIT=$?
set -e

if [ "$A_EXIT" -ne 0 ]; then
  echo 'CONCURRENCY-FAIL: session A (X->Y) failed unexpectedly:' >&2
  cat "$TMP/A.log" >&2
  exit 1
fi
if [ "$B_EXIT" -eq 0 ]; then
  echo 'CONCURRENCY-FAIL: session B (Y->X) SUCCEEDED while A was open — cycle committed (advisory lock missing?)' >&2
  exit 1
fi
if ! grep -q 'دائرة أبوة مرفوضة' "$TMP/B.log"; then
  echo 'CONCURRENCY-FAIL: session B failed, but NOT with the cycle error:' >&2
  cat "$TMP/B.log" >&2
  exit 1
fi

# الحالة النهائية: حافة واحدة فقط (X→Y نشطة)، ولا حافة Y→X.
N_XY="$("${PSQL[@]}" -tAc "select count(*) from public.ai_agent_relationships where parent_agent_id='$X' and child_agent_id='$Y' and status='active';")"
N_YX="$("${PSQL[@]}" -tAc "select count(*) from public.ai_agent_relationships where parent_agent_id='$Y' and child_agent_id='$X';")"
if [ "$N_XY" != "1" ] || [ "$N_YX" != "0" ]; then
  echo "CONCURRENCY-FAIL: final state wrong: X->Y=$N_XY (want 1), Y->X=$N_YX (want 0)" >&2
  exit 1
fi

echo 'HYBRID-CONCURRENCY-PASS'
