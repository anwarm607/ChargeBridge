#!/usr/bin/env bash
# M3 runtime verification against the running stack (CitrineOS + EVerest) and a running backend.
# Requires: backend on $BASE (default http://127.0.0.1:4000), infra/ stack up, python3, node >= 22.
set -uo pipefail
cd "$(dirname "$0")/../.."
. infra/lib.sh
BASE=${BASE:-http://127.0.0.1:4000}
OUT=${OUT:-$(mktemp -d)}
FAILS=0
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*"; FAILS=$((FAILS+1)); }
get() { curl -s "$BASE$1"; }
post() { curl -s -X POST "$BASE$1" "${@:2}"; }
jp() { python3 -c "import json,sys;d=json.load(sys.stdin);print($1)" 2>/dev/null; }   # jp 'd["state"]'
state() { get /chargers/cp001/session | jp 'd["state"]'; }
wait_state() { local want=$1 t=$2 i=0; while [ $i -lt $t ]; do [ "$(state)" = "$want" ] && return 0; sleep 2; i=$((i+2)); done; return 1; }
check() { local d=$1; shift; if "$@"; then pass "$d"; else fail "$d"; fi; }

echo "== 1-3. health, discovery, status"
check "GET /health ok" test "$(get /health | jp 'd["status"]')" = ok
check "charger cp001 discovered" test "$(get /chargers | jp 'd["chargers"][0]["chargerId"]')" = cp001
get /chargers/cp001 | jp '"status: state=%s connector=%s connectivity=%s age=%ss" % (d["state"], d["connector"]["status"], d["freshness"]["connectivity"], d["freshness"]["lastOcppMessageAgeS"])'

echo "== 10. orphaned transaction must not show as the current session (only if one exists; see orphan-test.sh)"
S=$(get /chargers/cp001/session)
if [ "$(echo "$S" | jp 'any(w["code"]=="orphaned_transaction" for w in d["warnings"])')" = True ]; then
  check "orphan reported only as warning, session=null" test "$(echo "$S" | jp 'd["session"] is None')" = True
  check "orphan not 'charging' (state=$(echo "$S" | jp 'd["state"]'))" test "$(echo "$S" | jp 'd["state"] != "charging"')" = True
else
  echo "   (no orphaned transaction present right now)"
fi

echo "== 11. duplicate events deduplicated in history"
DUP=$(get /transactions | jp '[t["transactionId"] for t in d["transactions"] if t["duplicateRows"]>0][0]')
if [ -n "$DUP" ]; then
  D=$(get /transactions/$DUP)
  check "tx $DUP: events=$(echo "$D" | jp 'len(d["events"])') unique, duplicateRows=$(echo "$D" | jp 'd["duplicates"]["duplicateRows"]')" test "$(echo "$D" | jp 'len({e["seqNo"] for e in d["events"]})==len(d["events"]) and d["duplicates"]["duplicateRows"]>0')" = True
fi

echo "== setup: unplug EV, wait available"
carsim unplug; wait_state available 40 || fail "state did not reach available ($(state))"
node server/scripts/ws-capture.mjs "${BASE/http/ws}/ws" "$OUT/ws.jsonl" 150 & WSPID=$!
sleep 2

echo "== 4. plug in, start through the application API"
carsim 'iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug'
check "state becomes preparing after plug-in (cloud-observed)" wait_state preparing 40
KEY=smoke-$(date +%s)
R1=$(post /chargers/cp001/start -H "Idempotency-Key: $KEY" -D "$OUT/h1" -w '\n%{http_code}')
echo "   start -> $(echo "$R1" | tail -1) $(echo "$R1" | head -1 | cut -c1-200)"
check "start accepted (202), not claimed as charging" test "$(echo "$R1" | tail -1)" = 202
R2=$(post /chargers/cp001/start -H "Idempotency-Key: other-$KEY" -w '\n%{http_code}')
check "concurrent second start rejected (409 $(echo "$R2" | head -1 | jp 'd["error"]["code"]'))" test "$(echo "$R2" | tail -1)" = 409
R3=$(post /chargers/cp001/start -H "Idempotency-Key: $KEY" -D "$OUT/h3" -w '\n%{http_code}')
check "same Idempotency-Key replays original response" test "$(echo "$R3" | head -1)" = "$(echo "$R1" | head -1)"
grep -qi 'idempotent-replay: true' "$OUT/h3" && pass "replay header present" || fail "replay header missing"
REMOTE=$(echo "$R1" | head -1 | jp 'd["remoteStartId"]')
echo "$R1" | head -1 > "$OUT/example-start.json"

echo "== 5-6. wait for authoritative charging evidence"
if wait_state charging 90; then pass "state=charging"; else fail "never reached charging (state=$(state))"; fi
# Meter readings reach CitrineOS only when the charger sends a TransactionEvent/MeterValues (clock/periodic sampling),
# so energy rises above the initial 0 Wh reading only at the charger TxUpdatedInterval (120 s here).
for i in $(seq 1 85); do
  S=$(get /chargers/cp001/session)
  [ "$(echo "$S" | jp '(d["session"] or {}).get("latestMeter") is not None and d["session"]["latestMeter"]["energyWh"]>0')" = True ] && break
  sleep 2
done
TX=$(echo "$S" | jp 'd["session"]["transactionId"]')
echo "$S" > "$OUT/example-session-charging.json"
echo "   session: tx=$TX remoteStartId=$(echo "$S" | jp 'd["session"]["remoteStartId"]') (sent $REMOTE) energyKwh=$(echo "$S" | jp 'd["session"]["energyKwh"]') cmd=$(echo "$S" | jp '(d["command"] or d["lastCommand"] or {}).get("phase")')"
check "OCPP transaction id correlated via our remoteStartId" test "$(echo "$S" | jp 'd["session"]["remoteStartId"]')" = "$REMOTE"
check "meter energy > 0 Wh" test "$(echo "$S" | jp 'd["session"]["latestMeter"]["energyWh"]>0')" = True
D=$(get /transactions/$TX)
echo "$D" > "$OUT/example-transaction-live.json"
echo "   transaction detail: $(echo "$D" | jp '"events=%d meter readings=%d assessment=%s" % (len(d["events"]), len(d["meter"]), d["transaction"]["assessment"])')"
check "start-pending resolves to confirmed" test "$(echo "$S" | jp '(d["lastCommand"] or {}).get("phase")')" = confirmed

echo "== 7. stop through the application API"
R=$(post /chargers/cp001/stop -w '\n%{http_code}')
echo "$R" | head -1 > "$OUT/example-stop.json"
echo "   stop -> $(echo "$R" | tail -1) $(echo "$R" | head -1 | cut -c1-160)"
check "stop accepted (202)" test "$(echo "$R" | tail -1)" = 202
check "state becomes completed after stop" wait_state completed 60
sleep 3

echo "== 8. completed transaction visible"
D=$(get /transactions/$TX)
echo "$D" > "$OUT/example-transaction-done.json"; get /diagnostics > "$OUT/example-diagnostics.json"; get /chargers/cp001/session > "$OUT/example-session-completed.json"; get /chargers > "$OUT/example-chargers.json"
echo "   $(echo "$D" | jp '"assessment=%s csmsIsActive=%s stopped=%s kWh=%s events=%s" % (d["transaction"]["assessment"], d["transaction"]["csmsIsActive"], d["transaction"]["stoppedReason"], d["transaction"]["energyKwh"], [(e["seqNo"], e["eventType"]) for e in d["events"]])')"
check "tx ended with energy" test "$(echo "$D" | jp 'd["transaction"]["assessment"]=="ended" and d["transaction"]["energyKwh"]>0')" = True
check "listed in /transactions" test "$(get /transactions | jp 'any(t["transactionId"]=="'$TX'" for t in d["transactions"])')" = True
check "second stop rejected while nothing live" test "$(post /chargers/cp001/stop -o /dev/null -w '%{http_code}')" = 409

echo "== diagnostics"
get /diagnostics | jp 'json.dumps({"citrineos":d["citrineos"]["apiReachable"], "dataLayer":d["citrineos"]["dataLayerReachable"], "state":d["session"]["state"], "tx":d["session"]["ocppTransactionId"], "dupRows":d["history"]["duplicateEventRowsIgnored"], "orphans":len(d["history"]["orphanedTransactions"]), "realtime":d["realtime"]["mode"]})'
check "diagnostics leak no JWT" test "$(get /diagnostics | grep -c 'eyJ')" = 0

echo "== cleanup: unplug"
carsim unplug; wait_state available 40 || echo "   (state now $(state))"
sleep 8; kill $WSPID 2>/dev/null; wait $WSPID 2>/dev/null

echo "== 9. WebSocket frames (polled, normalized)"
python3 - "$OUT/ws.jsonl" <<'PY'
import json,sys,collections
msgs=[json.loads(l) for l in open(sys.argv[1]) if l.strip()]
print("   frames:",len(msgs),collections.Counter(m["type"] for m in msgs), "source:",{m["source"] for m in msgs})
seen=[];
for m in msgs:
    if m["type"] in("snapshot","session.updated"): 
        s=m["data"]["session"]["state"] if m["type"]=="snapshot" else m["data"]["state"]
        if not seen or seen[-1]!=s: seen.append(s)
print("   session states seen:", " -> ".join(seen))
ev=[m["data"]["key"] for m in msgs if m["type"]=="transaction.event"]
print("   transaction.event keys:",len(ev),"unique:",len(set(ev)))
bad=[]
if len(ev)!=len(set(ev)): bad.append("duplicate transaction.event pushed")
for need in ("starting","charging","completed"):
    if need not in seen: bad.append("missing state "+need)
print("PASS: websocket normalized updates" if not bad else "FAIL: websocket "+str(bad))
sys.exit(1 if bad else 0)
PY
[ $? -eq 0 ] || FAILS=$((FAILS+1))
echo "artifacts: $OUT"
[ $FAILS -eq 0 ] && echo "ALL PASS" || { echo "$FAILS FAILED"; exit 1; }
