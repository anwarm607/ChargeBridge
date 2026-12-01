#!/usr/bin/env bash
# M2 test: one complete offline ("basement") charging cycle on the EVerest charger.
#   local list -> isolate OCPP -> offline charge (local MQTT) -> unknown token rejected
#   -> [optional charger recreation] -> reconnect -> verify exactly-once sync in CitrineOS.
# Usage: ./infra/offline-tx.sh            (CHARGE_SECONDS=40 default)
#        RESTART=1 ./infra/offline-tx.sh  (recreate the charger container while still isolated)
set -euo pipefail
cd "$(dirname "$0")"
. ./lib.sh

GOOD=CB000001      # on the local authorization list
UNKNOWN=DEADBE01   # valid ISO14443 format (8 hex), on neither list nor cache
CHARGE_SECONDS=${CHARGE_SECONDS:-40}
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*"; exit 1; }
provide() { mqtt_pub everest_api/dummy_token_provider/cmd/provide "{\"id_token\":{\"value\":\"$1\",\"type\":\"ISO14443\"},\"authorization_type\":\"RFID\",\"connectors\":[1]}"; }
state() { ev_state | cut -d' ' -f1; }
state_is() { [ "$(state)" = "$1" ]; }
queue_n() { cpdb 'select count(*) from TRANSACTION_QUEUE' | tail -1; }
queued_tx() { docker exec "$CHARGER" sqlite3 /tmp/ocpp201/cp.db "select distinct json_extract(MESSAGE,'\$[3].transactionInfo.transactionId') from TRANSACTION_QUEUE where MESSAGE_TYPE='TransactionEvent' and json_extract(MESSAGE,'\$[3].transactionInfo.transactionId') is not null"; }

echo "== 0. preflight"
is_ocpp connected || fail "charger not connected to CitrineOS at start"
[ "$(queue_n)" = 0 ] || fail "charger queue not empty at start ($(queue_n)); reconnect first"
carsim unplug; sleep 4
V=$(cpdb 'select VERSION from AUTH_LIST_VERSION' | tail -1); V=$(( ${V:-0} + 1 ))
R=$(ocpp_call evdriver/sendLocalList "{\"versionNumber\":$V,\"updateType\":\"Full\",\"localAuthorizationList\":[{\"idToken\":{\"idToken\":\"$GOOD\",\"type\":\"ISO14443\"},\"idTokenInfo\":{\"status\":\"Accepted\"}}]}")
sleep 4
[ "$(cpdb 'select VERSION from AUTH_LIST_VERSION' | tail -1)" = "$V" ] || fail "local list version on charger != $V ($R)"
pass "local authorization list v$V installed (charger AUTH_LIST_VERSION=$V)"
M=$(msg_mark)
ocpp_call monitoring/getVariables '{"getVariableData":[{"component":{"name":"AuthCtrlr"},"variable":{"name":"OfflineTxForUnknownIdEnabled"}},{"component":{"name":"AuthCtrlr"},"variable":{"name":"LocalAuthorizeOffline"}}]}' >/dev/null
sleep 4
sql "select raw from \"OCPPMessages\" where id>$M and action='GetVariables' and origin='cs'" | grep -q '"attributeValue":"false".*OfflineTxForUnknownIdEnabled' || fail "OfflineTxForUnknownIdEnabled is not false"
pass "OfflineTxForUnknownIdEnabled=false"
TX_BEFORE=$(sql 'select count(*) from "Transactions"')

echo "== 1. isolate charger from CitrineOS"
./isolate.sh on
docker exec "$CHARGER" getent hosts citrine >/dev/null 2>&1 && fail "charger can still resolve citrine"
pass "EVerest connection_status=disconnected, citrine unreachable from charger; local MQTT: $(ev_state)"

echo "== 2. offline charging with known token $GOOD"
carsim 'iec_wait_pwr_ready;sleep 3600'
wait_for "EV plugged (AuthRequired)" 30 state_is AuthRequired || fail "EV did not reach AuthRequired: $(ev_state)"
provide $GOOD
wait_for "session prepared" 30 state_is Preparing || fail "token $GOOD not accepted offline: $(state)"
carsim 'draw_power_regulated 16,3;sleep 3600'
wait_for "Charging" 60 state_is Charging || fail "did not reach Charging: $(ev_state)"
pass "offline Charging started: $(ev_state)"
sleep "$CHARGE_SECONDS"
echo "   mid-session: $(ev_state)"
mqtt_pub everest_api/evse_manager_1/cmd/stop_charging ''
wait_for "stopped" 30 state_is ChargingPausedEVSE || fail "did not stop: $(ev_state)"
sleep 2
TX=$(queued_tx); [ -n "$TX" ] && [ "$(echo "$TX" | grep -c .)" = 1 ] || fail "expected exactly one queued transaction, got: $TX"
echo "   offline transactionId=$TX, final charger energy: $(ev_state)"
docker exec "$CHARGER" sqlite3 /tmp/ocpp201/cp.db "select json_extract(MESSAGE,'\$[3].eventType'),json_extract(MESSAGE,'\$[3].seqNo'),json_extract(MESSAGE,'\$[3].offline'),json_extract(MESSAGE,'\$[3].triggerReason'),MESSAGE_ATTEMPTS from TRANSACTION_QUEUE where MESSAGE_TYPE='TransactionEvent' order by rowid" | sed 's/^/   queued: /'
[ "$(sql "select count(*) from \"Transactions\" where \"transactionId\"='$TX'")" = 0 ] || fail "transaction already in CitrineOS"
[ "$(sql 'select count(*) from "Transactions"')" = "$TX_BEFORE" ] || fail "CitrineOS transaction count changed while offline"
pass "offline transaction completed locally, queued ($(queue_n) messages), NOT in CitrineOS"

echo "== 3. unknown token $UNKNOWN must be rejected offline"
Q=$(queue_n)
carsim unplug; sleep 5
carsim 'iec_wait_pwr_ready;sleep 3600'
wait_for "EV plugged" 30 state_is AuthRequired || fail "EV did not reach AuthRequired"
provide $UNKNOWN
sleep 8
state_is AuthRequired || fail "unknown token changed state to $(state)"
[ "$(queue_n)" = "$Q" ] || fail "queue grew after unknown token"
docker logs --since 20s "$CHARGER" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -q 'Result for token.*hash: DFD1ED20FC0D7F27: REJECTED' || fail "no REJECTED result in EVerest log"
pass "unknown token REJECTED, state still $(state), no new transaction events queued"
carsim unplug; sleep 4

if [ "${RESTART:-0}" = 1 ]; then
  echo "== 4. recreate charger container while isolated"
  OLD=$(docker inspect -f '{{.Id}}' "$CHARGER" | cut -c1-12); BEFORE=$(queue_n)
  docker compose -f "$EVEREST_COMPOSE" create --force-recreate manager >/dev/null 2>&1
  docker network disconnect "$CSMS_NET" "$CHARGER"   # still stopped, so it never touches CitrineOS
  docker start "$CHARGER" >/dev/null
  wait_for "charger up (MQTT)" 120 mqtt_get everest_api/connectors
  NEW=$(docker inspect -f '{{.Id}}' "$CHARGER" | cut -c1-12)
  [ "$(queued_tx)" = "$TX" ] || fail "queued transaction lost across recreation"
  pass "container $OLD -> $NEW, queued transaction $TX survived ($BEFORE -> $(queue_n) queued msgs; extra = restart SecurityEvent)"
  ! is_ocpp connected || fail "charger unexpectedly connected"
fi

echo "== 5. restore connectivity"
M=$(msg_mark)
./isolate.sh off
q_empty() { [ "$(queue_n)" = 0 ]; }
wait_for "queue drained" 90 q_empty || fail "charger queue not drained"
sleep 3
sql "select id,origin,action,substr(raw,1,14)||'...'||substr(raw,13,36) from \"OCPPMessages\" where id>$M and action in ('BootNotification','TransactionEvent') order by id" | sed 's/^/   /'

echo "== 6. verify exactly-once in CitrineOS"
N=$(sql "select count(*) from \"Transactions\" where \"transactionId\"='$TX'")
[ "$N" = 1 ] || fail "expected 1 Transactions row for $TX, got $N"
[ "$(sql 'select count(*) from "Transactions"')" = $((TX_BEFORE+1)) ] || fail "total transaction count did not grow by exactly 1"
EV=$(sql "select count(*)||'/'||count(distinct e.\"seqNo\")||'/'||min(e.\"seqNo\")||'/'||max(e.\"seqNo\") from \"TransactionEvents\" e join \"Transactions\" t on t.id=e.\"transactionDatabaseId\" where t.\"transactionId\"='$TX'")
IFS=/ read -r CNT DST MIN MAX <<<"$EV"
[ "$CNT" = "$DST" ] && [ "$MIN" = 0 ] && [ "$MAX" = $((CNT-1)) ] || fail "events not contiguous/unique: count=$CNT distinct=$DST min=$MIN max=$MAX"
sqlp "select \"transactionId\",\"isActive\",\"stoppedReason\",\"totalKwh\",\"startTime\",\"endTime\" from \"Transactions\" where \"transactionId\"='$TX'"
sqlp "select e.\"seqNo\",e.\"eventType\",e.\"triggerReason\",e.offline,e.timestamp from \"TransactionEvents\" e join \"Transactions\" t on t.id=e.\"transactionDatabaseId\" where t.\"transactionId\"='$TX' order by e.\"seqNo\""
pass "offline transaction $TX present exactly once ($CNT events, seqNo 0..$MAX, all original)"
echo "OFFLINE_TX=$TX"
