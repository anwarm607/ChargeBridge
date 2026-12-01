# Shared helpers for ChargeBridge infra test scripts (source me).
API=http://127.0.0.1:8080
STATION=cp001
CHARGER=everest-manager-1
CSMS_NET=citrineos
EVEREST_COMPOSE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/everest/docker-compose.yml"

mqtt_pub() { docker exec everest-mqtt-server-1 mosquitto_pub -t "$1" -m "$2"; }
mqtt_get() { docker exec everest-mqtt-server-1 timeout "${2:-6}" mosquitto_sub -C 1 -t "$1" 2>/dev/null; }   # one retained/live message
sql()      { docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -At -c "$1"; }
sqlp()     { docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -P pager=off -c "$1"; }
cpdb()     { docker exec "$CHARGER" sqlite3 -header /tmp/ocpp201/cp.db "$1"; }   # read-only use only
jwt()      { curl -sf -X POST "$API/dev/token" -H 'content-type: application/json' -d '{"roles":["admin"],"tenantId":1}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["accessToken"])'; }
ocpp_call(){ curl -sf -X POST "$API/ocpp/2.0.1/$1?identifier=$STATION&tenantId=1" -H "authorization: Bearer $(jwt)" -H 'content-type: application/json' -d "$2"; echo; }
ev_state() { mqtt_get everest_api/evse_manager_1/var/session_info | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["state"],d["charged_energy_wh"],"Wh")'; }
carsim()   { mqtt_pub everest_external/nodered/1/carsim/cmd/modify_charging_session "$1"; }
ocpp_status() { mqtt_get everest_api/ocpp/var/connection_status; }
msg_mark() { sql 'select coalesce(max(id),0) from "OCPPMessages"'; }

# wait_for <description> <timeout_s> <command...>: poll until command succeeds
wait_for() { local d=$1 t=$2; shift 2; local i=0; until "$@" >/dev/null 2>&1; do i=$((i+2)); [ $i -ge "$t" ] && { echo "TIMEOUT waiting for: $d"; return 1; }; sleep 2; done; }
is_ocpp() { [ "$(ocpp_status)" = "$1" ]; }
