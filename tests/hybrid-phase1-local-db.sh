#!/usr/bin/env bash
# hybrid-phase1-local-db.sh — اختبار محلي كامل لهجرتي 168/169 على Postgres
# محلية مؤقتة (throwaway)، بلا إنتاج وبلا شبكة وبلا أسرار.
# ----------------------------------------------------------------------------
# ما يفعله (بالترتيب):
#   1. يقف Postgres محلية مؤقتة من ثنائيات pgserver (في /tmp فقط).
#   2. يبني القاعدة الأساسية المحلية (tests/sql/hybrid-phase1-local-base.sql).
#   3. يطبّق ملفات الهجرات الحقيقية 164–167 ثم 168 و169 (بلا نسخ).
#   4. يعيد قراءة المخطط ويطابقه مع الملفين (schema-verify).
#   5. يمنح الامتيازات المحلية ثم يشغّل اختبارات 168 و169 (وحدة + تكامل
#      + RLS A/B بهويات محلية — 2 عاديان + 1 إداري).
#   6. يتحقق من التراجع: rollback 169 ثم 168 → يثبت اختفاء الكيانات،
#      ثم يعيد تطبيق 168/169 ويثبت عودتها (دورة تراجع/إعادة تطبيق).
#   7. يوقف الخادم ويمسح بيانات /tmp (لا أثر دائم).
#
# الاتصال والمسارات — مثبتة هنا، لا تُورَث من البيئة إطلاقًا (مانع 3):
#   PGHOST مثبت 127.0.0.1 (لا ربط بواجهة عامة مع --auth=trust)؛ وPGPORT مثبت
#   54399 (قيمة موروثة كانت قد توجّه `drop database` إلى خادم حقيقي)؛
#   وPGUSER/PGDATABASE مثبتان؛ وPGDATA/PGLOG من mktemp وحده (مسارات جديدة
#   مملوكة للمشغّل، ويُحذف ما أنشأه فقط). وPGBIN وحده قابل للتجاوز من
#   البيئة (مسار الثنائيات فقط؛ قيمة خاطئة تُفشل فحص -x قبل أي عمل مدمر).
# بلا JWTs إطلاقًا: الهويات مستخدمون محليون في auth.users + أدوار Postgres.
# الخروج غير صفري عند أول فشل (set -euo pipefail + ON_ERROR_STOP).
# ----------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGBIN="${PGBIN:-/usr/local/lib/python3.12/dist-packages/pgserver/pginstall/bin}"
PGHOST="127.0.0.1"
PGPORT="54399"
PGUSER="postgres"
PGDATABASE="hybrid_phase1_test"
PGDATA="$(mktemp -d /tmp/hybrid-phase1-pgdata.XXXXXX)"
PGLOG="$(mktemp /tmp/hybrid-phase1.XXXXXX.log)"
PGLIB="${PGBIN%/*}/lib"
OS_USER="${PG_OS_USER:-nobody}"

for bin in initdb pg_ctl psql createdb; do
  if [ ! -x "$PGBIN/$bin" ]; then
    echo "MISSING: $PGBIN/$bin (ثبّت pgserver أو حدّد PGBIN)" >&2
    exit 1
  fi
done

# Postgres يرفض العمل كـ root — شغّله كمستخدم غير مميّز.
# setpriv (ليس setuid) يحافظ على RPATH $ORIGIN — بخلاف runuser/su التي
# تُدخل وضع التنفيذ الآمن فيُتجاهل $ORIGIN ويفشل تحميل المكتبات.
run_as() {
  if [ "$(id -u)" -eq 0 ]; then
    setpriv --reuid="$OS_USER" --regid=nogroup --clear-groups "$@"
  else
    "$@"
  fi
}

cleanup() {
  if [ -d "${PGDATA:-}" ]; then
    run_as "$PGBIN/pg_ctl" -D "$PGDATA" -m fast stop >/dev/null 2>&1 || true
  fi
  # يُحذف ما أنشأه المشغّل وحده: مسارات mktemp تحت /tmp/hybrid-phase1-* فقط.
  # أي قيمة خارج هذا النمط (مستحيلة بعد mktemp) تُرفَض صراحةً ولا تُحذف.
  case "${PGDATA:-}" in
    /tmp/hybrid-phase1-pgdata.*) rm -rf "$PGDATA" ;;
    *) echo "CLEANUP-REFUSE: unexpected PGDATA, not deleting: ${PGDATA:-<unset>}" >&2 ;;
  esac
  case "${PGLOG:-}" in
    /tmp/hybrid-phase1.*.log) rm -f "$PGLOG" ;;
    *) echo "CLEANUP-REFUSE: unexpected PGLOG, not deleting: ${PGLOG:-<unset>}" >&2 ;;
  esac
}
trap cleanup EXIT

# mktemp أنشأ المسارين أعلاه (جديدان، مملوكان للمشغّل) — بلا rm مسبق.
# وإن شُغِّل المشغّل كـ root: الملكية لمستخدم Postgres غير الجذري.
chown "$OS_USER" "$PGDATA" "$PGLOG" 2>/dev/null || true

run_as "$PGBIN/initdb" -D "$PGDATA" -U "$PGUSER" --auth=trust >/dev/null
run_as "$PGBIN/pg_ctl" -D "$PGDATA" -o "-p $PGPORT -k /tmp -h $PGHOST" -l "$PGLOG" start >/dev/null

export PGBIN PGHOST PGPORT PGUSER PGDATABASE
PSQL=("$PGBIN/psql" -v ON_ERROR_STOP=1 -X -q)

# إثبات الربط الحلقي: الخادم يجب أن يستمع على 127.0.0.1 فقط (لا 0.0.0.0/*).
LISTEN_ADDR="$("${PSQL[@]}" -d postgres -tAc "show listen_addresses;" | tr -d '[:space:]')"
LISTEN_PORT="$("${PSQL[@]}" -d postgres -tAc "show port;" | tr -d '[:space:]')"
if [ "$LISTEN_ADDR" != "127.0.0.1" ] || [ "$LISTEN_PORT" != "54399" ]; then
  echo "LISTEN-FAIL: listen_addresses=$LISTEN_ADDR port=$LISTEN_PORT (expected 127.0.0.1:54399)" >&2
  exit 1
fi
echo "== listen-address verified: 127.0.0.1:54399 (loopback only)"

"${PSQL[@]}" -d postgres -c "drop database if exists $PGDATABASE;" >/dev/null
"$PGBIN/createdb" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" "$PGDATABASE" >/dev/null

run() { # $1 = وصف، $2 = ملف
  echo "== $1: $2"
  "${PSQL[@]}" -d "$PGDATABASE" -f "$ROOT/$2"
}

run "base-stub"       tests/sql/hybrid-phase1-local-base.sql
run "migration-164"   migrations/164_agent_hub.sql
run "migration-165"   migrations/165_agent_hub_meta_provider.sql
run "migration-166"   migrations/166_agent_hub_runtime_orchestration.sql
run "migration-167"   migrations/167_agent_hub_phase3_governance.sql
run "seed-participants" tests/sql/hybrid-phase1-seed-participants.sql
run "migration-168"   migrations/168_agent_relationships.sql
run "migration-169"   migrations/169_agent_permissions.sql
run "schema-verify"   tests/sql/hybrid-phase1-schema-verify.sql
run "grants"          tests/sql/hybrid-phase1-local-grants.sql
run "test-168"        tests/sql/hybrid-phase1-168.test.sql
run "test-169"        tests/sql/hybrid-phase1-169.test.sql

# ── اختبار التزامن الحقيقي (§2.4، مانع 2): جلستان منفصلتان A→B مقابل B→A ──
bash "$ROOT/tests/hybrid-phase1-concurrency.sh" \
  || { echo 'CONCURRENCY-FAIL: see above' >&2; exit 1; }

# ── التراجع (§12): 169 ثم 168، مع التحقق من الاختفاء النظيف ───────────────
run "rollback-169"    migrations/_rollback/169_agent_permissions.down.sql
"${PSQL[@]}" -d "$PGDATABASE" -tAc \
  "select count(*) from information_schema.tables where table_schema='public' and table_name='ai_agent_permissions';" \
  | grep -qx '0' || { echo 'ROLLBACK-169-FAIL: ai_agent_permissions still exists' >&2; exit 1; }
echo '== rollback-169 verified: ai_agent_permissions gone'
run "rollback-168"    migrations/_rollback/168_agent_relationships.down.sql
"${PSQL[@]}" -d "$PGDATABASE" -tAc \
  "select count(*) from information_schema.tables where table_schema='public' and table_name in ('ai_agent_relationships','ai_agent_team_settings');" \
  | grep -qx '0' || { echo 'ROLLBACK-168-FAIL: 168 tables still exist' >&2; exit 1; }
"${PSQL[@]}" -d "$PGDATABASE" -tAc \
  "select count(*) from pg_proc where proname='prevent_agent_cycle';" \
  | grep -qx '0' || { echo 'ROLLBACK-168-FAIL: prevent_agent_cycle() still exists' >&2; exit 1; }
"${PSQL[@]}" -d "$PGDATABASE" -tAc \
  "select count(*) from pg_proc where proname='end_orphaned_relationship';" \
  | grep -qx '0' || { echo 'ROLLBACK-168-FAIL: end_orphaned_relationship() still exists' >&2; exit 1; }
"${PSQL[@]}" -d "$PGDATABASE" -tAc \
  "select count(*) from pg_constraint where conrelid='public.ai_session_participants'::regclass and conname='ai_session_participants_role_check';" \
  | grep -qx '0' || { echo 'ROLLBACK-168-FAIL: participants role CHECK still exists' >&2; exit 1; }
echo '== rollback-168 verified: tables + function + role CHECK gone'

# ── إعادة التطبيق بعد التراجع (تثبت أن التراجع لا يكسر إعادة التطبيق) ──────
run "reapply-168"     migrations/168_agent_relationships.sql
run "reapply-169"     migrations/169_agent_permissions.sql
run "schema-verify-2" tests/sql/hybrid-phase1-schema-verify.sql

# ── بقاء صف المنسّق المزروع بدوره بعد التراجع وإعادة التطبيق ───────────────
"${PSQL[@]}" -d "$PGDATABASE" -tAc \
  "select count(*) from public.ai_session_participants where session_id='c0000000-0000-0000-0000-000000000002' and agent_key='orchestrator' and role='coordinator' and status='active';" \
  | grep -qx '1' || { echo 'REAPPLY-COORDINATOR-FAIL: seeded coordinator row lost its role' >&2; exit 1; }
echo '== reapply-coordinator verified: seeded coordinator row kept role=coordinator'

echo
echo 'HYBRID-PHASE1-LOCAL-ALL-PASS'
