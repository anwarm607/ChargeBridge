#!/usr/bin/env bash
# M1 smoke test: one online OCPP 2.0.1 charging session driven through CitrineOS.
#   1. ensure test IdToken CB000001 (ISO14443) is Accepted in CitrineOS (via Hasura GraphQL)
#   2. RequestStartTransaction via CitrineOS REST API
#   3. plug in the simulated EV (EVerest EvManager car simulator, over MQTT)
#   4. RequestStopTransaction via CitrineOS, unplug, print the transaction from the DB
set -euo pipefail
API=http://127.0.0.1:8080
STATION=cp001
TOKEN_ID=CB000001
CHARGE_SECONDS=${CHARGE_SECONDS:-40}

mqtt() { docker exec everest-mqtt-server-1 mosquitto_pub -t "$1" -m "$2"; }
sql() { docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -At -c "$1"; }

JWT=$(curl -sf -X POST "$API/dev/token" -H 'content-type: application/json' \
  -d '{"roles":["admin"],"tenantId":1}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["accessToken"])')
call() { curl -sf -X POST "$API/ocpp/2.0.1/$1?identifier=$STATION&tenantId=1" \
  -H "authorization: Bearer $JWT" -H 'content-type: application/json' -d "$2"; echo; }

curl -sf http://127.0.0.1:8090/v1/graphql -H 'content-type: application/json' -d "{\"query\":\"mutation { insert_Authorizations_one(object:{idToken:\\\"$TOKEN_ID\\\", idTokenType:\\\"ISO14443\\\", status:\\\"Accepted\\\", tenantId:1, createdAt:\\\"now()\\\", updatedAt:\\\"now()\\\"}, on_conflict:{constraint: idToken_type, update_columns:[status]}) { id } }\"}" >/dev/null

# Car simulator control. execute_charging_session is rejected while a previous command queue is
# still running; modify_charging_session replaces the queue unconditionally, so use it for both.
carsim() { mqtt everest_external/nodered/1/carsim/cmd/modify_charging_session "$1"; }
unplug() { carsim 'unplug'; }
unplug; sleep 4

REMOTE_ID=$(( $(date +%s) % 100000 ))
echo "> RequestStartTransaction remoteStartId=$REMOTE_ID"
call evdriver/requestStartTransaction "{\"remoteStartId\":$REMOTE_ID,\"evseId\":1,\"idToken\":{\"idToken\":\"$TOKEN_ID\",\"type\":\"ISO14443\"}}"
sleep 3
echo "> plug in simulated EV (16 A, 3 phase)"
carsim 'sleep 1;iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug'
sleep "$CHARGE_SECONDS"

TX=$(sql "select \"transactionId\" from \"Transactions\" where \"remoteStartId\"=$REMOTE_ID and \"isActive\" limit 1")
[ -n "$TX" ] || { echo "FAIL: no active transaction for remoteStartId=$REMOTE_ID"; exit 1; }
echo "> RequestStopTransaction $TX"
call evdriver/requestStopTransaction "{\"transactionId\":\"$TX\"}"
sleep 8
unplug

docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -P pager=off -c \
  "select \"transactionId\",\"isActive\",\"stoppedReason\",\"totalKwh\",\"remoteStartId\",\"startTime\",\"endTime\" from \"Transactions\" where \"transactionId\"='$TX'"
docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -P pager=off -c \
  "select e.\"seqNo\",e.\"eventType\",e.\"triggerReason\",e.offline from \"TransactionEvents\" e join \"Transactions\" t on t.id=e.\"transactionDatabaseId\" where t.\"transactionId\"='$TX' order by e.\"seqNo\""
