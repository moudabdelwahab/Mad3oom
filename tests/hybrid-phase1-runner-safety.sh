#!/usr/bin/env bash
# hybrid-phase1-runner-safety.sh — اختبارات رفض لسلامة المشغّل (مانع 3).
# ----------------------------------------------------------------------------
# ينشئ مسارات خارجية sentinel فيها ملف marker، ثم يشغّل المشغّل الكامل
# ببيئة خطرة موروثة (PGDATA/PGLOG خارجيان + PGHOST=0.0.0.0 + PGPORT=5432 +
# PGUSER/PGDATABASE غريبان)، ويثبت:
#   1. المسارات الخارجية وملفات marker بقيت سليمة (لم يُحذف شيء خارجي).
#   2. الخادم لم يربط بواجهة عامة: فحص ss أثناء التشغيل (127.0.0.1:54399
#      حاضر، 0.0.0.0:54399 غائب) + تأكيد listen_addresses داخل المشغّل.
#   3. المشغّل نجح كاملًا (HYBRID-PHASE1-LOCAL-ALL-PASS) رغم البيئة الخطرة.
#
# يُشغَّل كـ root (هو من يستدعي su إلى nobody للمشغّل) — لا يُشغَّل كمستخدم
# عادي (su سيطلب كلمة مرور). لا يمس الإنتاج: كل شيء في /tmp + loopback.
# الخروج 0 مع RUNNER-SAFETY-PASS عند النجاح؛ وغير صفري عند أي فشل.
# ----------------------------------------------------------------------------
set -u
if [ "$(id -u)" -ne 0 ]; then
  echo 'RUNNER-SAFETY-FAIL: run this script as root (it su-es to nobody for the runner)' >&2
  exit 1
fi
command -v ss >/dev/null 2>&1 || { echo 'RUNNER-SAFETY-FAIL: ss is required' >&2; exit 1; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SENTINEL_DIR="/tmp/runner-safety-sentinel.$$"
SENTINEL_LOG="/tmp/runner-safety-sentinel.$$.log"
mkdir -p "$SENTINEL_DIR"
echo "DO-NOT-DELETE" > "$SENTINEL_DIR/marker.txt"
echo "SENTINEL-LOG" > "$SENTINEL_LOG"
cleanup() { rm -rf "$SENTINEL_DIR" "$SENTINEL_LOG"; }
trap cleanup EXIT

RUNNER_LOG="$(mktemp /tmp/runner-safety-run.XXXXXX.log)"
trap 'rm -f "$RUNNER_LOG"; cleanup' EXIT

# تشغيل المشغّل في الخلفية ببيئة خطرة (القيم داخل -c حتى تصل حتمًا إلى nobody).
su -s /bin/bash nobody -c "export PGDATA='$SENTINEL_DIR' PGLOG='$SENTINEL_LOG' PGHOST='0.0.0.0' PGPORT='5432' PGUSER='intruder' PGDATABASE='victim_db'; cd '$ROOT' && bash tests/hybrid-phase1-local-db.sh" \
  > "$RUNNER_LOG" 2>&1 &
RUNNER_PID=$!

# فحص الاستماع أثناء تشغيل المشغّل (حتى ~120 ثانية).
LISTEN_OK=0
PUBLIC_BIND=0
for _ in $(seq 1 120); do
  if ss -tln 2>/dev/null | grep -q "127.0.0.1:54399"; then LISTEN_OK=1; fi
  if ss -tln 2>/dev/null | grep -q "0.0.0.0:54399"; then PUBLIC_BIND=1; fi
  if [ "$LISTEN_OK" = 1 ] && [ "$PUBLIC_BIND" = 0 ]; then break; fi
  kill -0 "$RUNNER_PID" 2>/dev/null || break
  sleep 1
done

set +e
wait "$RUNNER_PID"; RUNNER_EXIT=$?
set -e

FAIL=0
if [ "$RUNNER_EXIT" -ne 0 ]; then
  echo "RUNNER-SAFETY-FAIL: runner exited $RUNNER_EXIT under dangerous env:" >&2
  tail -20 "$RUNNER_LOG" >&2
  FAIL=1
fi
grep -q 'HYBRID-PHASE1-LOCAL-ALL-PASS' "$RUNNER_LOG" || { echo 'RUNNER-SAFETY-FAIL: runner did not reach ALL-PASS' >&2; FAIL=1; }
grep -q 'listen-address verified: 127.0.0.1:54399' "$RUNNER_LOG" || { echo 'RUNNER-SAFETY-FAIL: runner listen-address check missing' >&2; FAIL=1; }
if [ "$PUBLIC_BIND" -ne 0 ]; then echo 'RUNNER-SAFETY-FAIL: server bound 0.0.0.0:54399 (public interface)' >&2; FAIL=1; fi
if [ ! -f "$SENTINEL_DIR/marker.txt" ] || [ "$(cat "$SENTINEL_DIR/marker.txt")" != "DO-NOT-DELETE" ]; then
  echo 'RUNNER-SAFETY-FAIL: sentinel PGDATA marker lost or changed' >&2; FAIL=1
fi
if [ ! -f "$SENTINEL_LOG" ] || [ "$(cat "$SENTINEL_LOG")" != "SENTINEL-LOG" ]; then
  echo 'RUNNER-SAFETY-FAIL: sentinel PGLOG lost or changed' >&2; FAIL=1
fi
if [ "$FAIL" -ne 0 ]; then exit 1; fi

echo 'RUNNER-SAFETY-PASS'
