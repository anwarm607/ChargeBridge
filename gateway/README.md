# ChargeBridge gateway (macOS BLE peripheral)

Swift, CoreBluetooth, no dependencies. Runs directly on macOS (not in Colima), talks to the EVerest MQTT broker on
`127.0.0.1:1883` with a built-in minimal MQTT client, and advertises the ChargeBridge GATT service. Protocol: `docs/BLE-PROTOCOL.md`.

```bash
./gateway/build.sh            # builds build/ChargeBridgeGateway.app (ad-hoc signed)
./gateway/run.sh              # launches it through LaunchServices and tails the log
./gateway/stop.sh
```

It must be started as an app bundle (`open`), not by running the binary from a shell: a bare binary is killed by macOS for
using Bluetooth without its own usage description. The first run may show a Bluetooth permission prompt; allow it
(System Settings > Privacy & Security > Bluetooth). Bluetooth must be on and the MQTT broker up (`infra/up.sh`).
It does not need the cloud backend, CitrineOS, or internet.

Environment: `CB_CHARGER_ID` (default `cp001`), `CB_ID_TOKEN` (default `CB000001`), `CB_MQTT_HOST`/`CB_MQTT_PORT`.
Because `open` does not pass the shell environment, `run.sh` forwards these with `open --env`.
Log: `~/Library/Logs/ChargeBridgeGateway.log` (not under `~/Desktop`: the app is its own privacy client and macOS blocks it from writing there; the first attempt with a log inside the repo failed with LaunchServices error -10810).
