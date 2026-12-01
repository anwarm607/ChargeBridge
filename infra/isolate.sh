#!/usr/bin/env bash
# Cut/restore ONLY the charger -> CitrineOS path (the charger leaves the `citrineos` Docker network).
# The charger stays on everest_net, so local MQTT (everest-mqtt-server) and the simulators keep working.
#   isolate.sh on|off|status
set -euo pipefail
. "$(dirname "$0")/lib.sh"
case "${1:-status}" in
  on)  docker network disconnect "$CSMS_NET" "$CHARGER" 2>&1 || true
       wait_for "EVerest reports OCPP disconnected" 90 is_ocpp disconnected
       echo "isolated: EVerest connection_status=$(ocpp_status)";;
  off) docker network connect "$CSMS_NET" "$CHARGER" 2>&1 || true
       wait_for "EVerest reports OCPP connected" 120 is_ocpp connected
       echo "restored: EVerest connection_status=$(ocpp_status)";;
  status) echo "EVerest connection_status=$(ocpp_status)  networks=$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$CHARGER")";;
esac
