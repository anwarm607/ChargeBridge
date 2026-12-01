# BLE gateway (macOS)

The gateway plays the role of a charger's Bluetooth interface. It advertises the ChargeBridge GATT service, accepts
commands from the app and forwards them to EVerest's MQTT API, and sends EVerest's state back as status notifications. It
holds no charging logic: EVerest decides every start and stop.

Swift and CoreBluetooth, with a small built-in MQTT 3.1.1 client and no third-party dependencies. It runs directly on
macOS, not in the Docker VM, because it needs the Mac's Bluetooth controller. It needs only the MQTT broker from
`infra/up.sh`; it does not use the backend, CitrineOS or the internet.

In a physical charger, an embedded Bluetooth interface would play this role, for example on a microcontroller platform such
as an ESP32, subject to the charger's actual hardware and firmware architecture. This proof of concept does not implement any
ESP32 firmware and uses no ESP32 hardware: the macOS app is only a stand-in for that interface.

- Where it fits: [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)
- Wire protocol, UUIDs and error codes: [docs/BLE-PROTOCOL.md](../docs/BLE-PROTOCOL.md)

## Build, run, stop

From the repository root:

```bash
./gateway/build.sh            # builds gateway/build/ChargeBridgeGateway.app (ad-hoc signed)
./gateway/run.sh              # launches it through LaunchServices and prints the start of the log
./gateway/stop.sh
```

`run.sh` builds the app first if needed and stops a running instance before starting a new one.

## Permissions

The gateway must be started as an app bundle (`open`, which `run.sh` uses). macOS kills a bare binary that uses Bluetooth
without its own usage description. The first launch shows a Bluetooth permission prompt; allow it, or enable it later in
System Settings > Privacy & Security > Bluetooth. Bluetooth must be on.

## Configuration

| Variable | Default |
|---|---|
| `CB_CHARGER_ID` | `cp001` |
| `CB_ID_TOKEN` | `CB000001` |
| `CB_MQTT_HOST` | `127.0.0.1` |
| `CB_MQTT_PORT` | `1883` |

`open` does not pass the shell environment, so `run.sh` forwards these with `open --env`. `CB_GATEWAY_LOG`, read by
`run.sh` itself, changes the log file. Example, to test the app's identity check: `CB_CHARGER_ID=cp999 ./gateway/run.sh`.

## Log

`~/Library/Logs/ChargeBridgeGateway.log`. It is not under `~/Desktop` or the repository: the app bundle is its own privacy
client, macOS blocks it from writing there, and an earlier attempt failed with LaunchServices error -10810.
