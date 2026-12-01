#!/usr/bin/env bash
# Launch the gateway app bundle via LaunchServices (required for CoreBluetooth) with logs in ~/Library/Logs/ChargeBridgeGateway.log.
set -euo pipefail
cd "$(dirname "$0")"
[ -d build/ChargeBridgeGateway.app ] || ./build.sh
./stop.sh >/dev/null 2>&1 || true
LOG="${CB_GATEWAY_LOG:-$HOME/Library/Logs/ChargeBridgeGateway.log}"  # outside ~/Desktop: the app bundle is its own TCC client and cannot write there
mkdir -p "$(dirname "$LOG")"; : > "$LOG"
ENVS=()
for v in CB_CHARGER_ID CB_ID_TOKEN CB_MQTT_HOST CB_MQTT_PORT; do [ -n "${!v:-}" ] && ENVS+=(--env "$v=${!v}"); done
open -n build/ChargeBridgeGateway.app --stdout "$LOG" --stderr "$LOG" ${ENVS[@]+"${ENVS[@]}"}
sleep 5
cat "$LOG"
