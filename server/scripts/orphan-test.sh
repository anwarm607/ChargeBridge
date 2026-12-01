#!/usr/bin/env bash
# M3: recreate the M2 "charger restarted mid-session" orphan and verify the application never shows it as
# a current charging session, even after a new EV plugs in. Disruptive: restarts the EVerest container.
set -uo pipefail
cd "$(dirname "$0")/../.."
. infra/lib.sh
BASE=${BASE:-http://127.0.0.1:4000}
FAILS=0
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*"; FAILS=$((FAILS+1)); }
get() { curl -s "$BASE$1"; }
post() { curl -s -X POST "$BASE$1" "${@:2}"; }
jp() { python3 -c "import json,sys;d=json.load(sys.stdin);print($1)" 2>/dev/null; }
state() { get /chargers/cp001/session | jp 'd["state"]'; }
wait_state() { local want=$1 t=$2 i=0; while [ $i -lt $t ]; do [ "$(state)" = "$want" ] && return 0; sleep 2; i=$((i+2)); done; return 1; }
CHAIN='iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug'
# Plug in, retrying once: the simulator occasionally ignores a plug command issued right after an unplug.
plug() { carsim unplug; sleep 5; carsim "$CHAIN"; wait_state preparing 20 && return 0; carsim unplug; sleep 6; carsim "$CHAIN"; wait_state preparing 30; }
check() { local d=$1; shift; if "$@"; then pass "$d"; else fail "$d"; fi; }

echo "== 1. start a real session through the API"
carsim unplug; wait_state available 40 || fail "not available"
plug || fail "EV did not reach preparing"
post /chargers/cp001/start -o /dev/null
check "charging" wait_state charging 90
TX=$(get /chargers/cp001/session | jp 'd["session"]["transactionId"]')
echo "   transaction $TX"

echo "== 2. restart the charger container mid-session (no Ended event will be sent)"
docker restart "$CHARGER" >/dev/null
until [ "$(ocpp_status)" = connected ]; do sleep 3; done
sleep 15
S=$(get /chargers/cp001/session)
echo "   after restart: state=$(echo "$S" | jp 'd["state"]') connectivity=$(echo "$S" | jp 'd["freshness"]["connectivity"]') session=$(echo "$S" | jp 'd["session"]')"
T=$(get /transactions | jp '[ (t["csmsIsActive"], t["assessment"]) for t in d["transactions"] if t["transactionId"]=="'$TX'"][0]')
echo "   transaction in history: (csmsIsActive, assessment) = $T"
check "CSMS says active but app assesses orphaned" test "$T" = "(True, 'orphaned')"
check "no current session, state is not charging" test "$(echo "$S" | jp 'd["session"] is None and d["state"] not in ("charging","starting","stopping")')" = True
check "orphan surfaced as warning" test "$(echo "$S" | jp 'any(w["code"]=="orphaned_transaction" and w["transactionId"]=="'$TX'" for w in d["warnings"])')" = True

echo "== 3. a NEW EV plugs in (connector Occupied again): orphan must still not look current"
check "new EV plugged in: state preparing (not charging)" plug
S=$(get /chargers/cp001/session)
check "session still null" test "$(echo "$S" | jp 'd["session"] is None')" = True
check "orphan still flagged" test "$(get /transactions | jp '[t["assessment"] for t in d["transactions"] if t["transactionId"]=="'$TX'"][0]')" = orphaned
check "stop refused: no live session (409)" test "$(post /chargers/cp001/stop -o /dev/null -w '%{http_code}')" = 409

settle() { # wait for the command with requestId $1 to settle; print its final phase
  for i in $(seq 1 60); do
    P=$(get /chargers/cp001/session | jp '(lambda c: c["phase"] if c and c["requestId"]=="'$1'" else "")(d["lastCommand"])')
    case "$P" in failed|confirmed|unconfirmed) echo "$P"; return;; esac
    sleep 2
  done; echo timeout
}
echo "== 4. start while the orphan exists: observe what CitrineOS/the charger actually do"
R=$(post /chargers/cp001/start); RID=$(echo "$R" | jp 'd["requestId"]')
echo "   response warnings: $(echo "$R" | jp '[w["code"] for w in d["warnings"]]')"
check "start response warns about the orphan" test "$(echo "$R" | jp 'any(w["code"]=="orphaned_transaction_may_block_start" for w in d["warnings"])')" = True
PH=$(settle "$RID"); S=$(get /chargers/cp001/session)
echo "   first start: phase=$PH state=$(echo "$S" | jp 'd["state"]') detail=$(echo "$S" | jp '(d["lastCommand"] or {}).get("detail","")[:150]')"
echo "   orphan after first start: $(get /transactions | jp '[(t["csmsIsActive"],t["assessment"]) for t in d["transactions"] if t["transactionId"]=="'$TX'"][0]')"
check "first start reported failed (not silently 'charging')" test "$PH" = failed

echo "== 5. retry: the orphan has been closed by CitrineOS (we did not touch it)"
unplug_replug() { carsim unplug; sleep 5; carsim "$CHAIN"; }
unplug_replug; wait_state preparing 30
R=$(post /chargers/cp001/start); RID=$(echo "$R" | jp 'd["requestId"]')
PH=$(settle "$RID"); echo "   retry: phase=$PH state=$(state)"
check "retry reaches charging" test "$PH" = confirmed
post /chargers/cp001/stop -o /dev/null; wait_state completed 60 && pass "stopped, completed" || fail "did not complete"

echo "== cleanup"
carsim unplug; wait_state available 40 || echo "   state=$(state)"
[ $FAILS -eq 0 ] && echo "ALL PASS" || { echo "$FAILS FAILED"; exit 1; }
