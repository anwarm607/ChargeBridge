# Setup

How to run ChargeBridge on one Apple Silicon Mac. Everything here was run on macOS 15 with Colima. Docker Desktop should
also work but was not tested.

## Where things run

```mermaid
flowchart TB
    subgraph clients["Clients"]
        direction LR
        Phone["Physical Android phone<br/>cloud and BLE"]
        Sim["iOS simulator on the Mac<br/>cloud only"]
    end

    subgraph native["Mac: native processes"]
        direction LR
        Backend["Fastify backend<br/>Node.js · 127.0.0.1:4000"]
        Gateway["BLE gateway<br/>Swift app bundle"]
        Metro["Metro bundler<br/>debug builds only"]
    end

    subgraph vm["Colima Linux VM"]
        direction LR
        subgraph citrine["CitrineOS"]
            direction TB
            Csms["CitrineOS server<br/>REST :8080 · OCPP :8081"]
            Hasura["Hasura GraphQL :8090"]
            Pg[("PostgreSQL / PostGIS :5432")]
            Rabbit["RabbitMQ :5672"]
        end
        subgraph everest["EVerest"]
            direction TB
            Manager["EVerest manager<br/>charger + simulated hardware"]
            Mqtt["MQTT broker :1883"]
            NodeRed["Node-RED simulator UI :1880"]
        end
    end

    Sim -->|"HTTP + WebSocket"| Backend
    Phone -->|"HTTP + WebSocket over USB<br/>adb reverse"| Backend
    Phone -->|"Bluetooth LE"| Gateway
    Backend -->|"REST"| Csms
    Backend -->|"GraphQL"| Hasura
    Gateway -->|"MQTT"| Mqtt
    Csms <-->|"OCPP 2.0.1<br/>Docker network"| Manager
    Manager <-->|"MQTT"| Mqtt

    classDef app fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef cloud fill:#dbeafe,stroke:#1d4ed8,color:#0f172a
    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    classDef ctrl fill:#dcfce7,stroke:#15803d,color:#0f172a
    class Phone,Sim,Metro app
    class Backend,Csms,Pg,Hasura,Rabbit cloud
    class Gateway,Mqtt,NodeRed local
    class Manager ctrl
    style clients fill:none,stroke:#94a3b8
    style native fill:none,stroke:#94a3b8
    style vm fill:none,stroke:#94a3b8
    style citrine fill:none,stroke:#94a3b8
    style everest fill:none,stroke:#94a3b8
```

The CitrineOS and EVerest containers run in the Colima VM, with every port published on the Mac's `127.0.0.1` only. The
backend and the gateway run directly on macOS and reach the containers through those loopback ports. The gateway must run
natively because it needs the Mac's Bluetooth controller through CoreBluetooth, which a Linux VM cannot reach. The phone
reaches the backend through USB port forwarding (`adb reverse`), so the backend can stay on loopback. The vehicle and power
hardware are simulated inside the EVerest manager container.

## Choose a path

| Path | What you get | Needs |
|---|---|---|
| **A. Infrastructure only** | Online and offline charging driven by scripts, no app | [Prerequisites](#prerequisites), [step 1](#1-start-citrineos-and-everest) |
| **B. Online charging in the app** | The app on the iOS simulator or an Android phone, through the backend and CitrineOS | Path A, [step 2](#2-backend), [step 3](#3-mobile-app) |
| **C. Offline BLE charging** | The app on an Android phone over Bluetooth, charger cut off from CitrineOS | Path B with an Android development build, [step 4](#4-ble-gateway), [step 5](#5-offline-charging-over-ble) |

Commands show the directory they run from. "New terminal" means the previous command keeps running.

## Prerequisites

- Docker with Compose v2.24 or newer (the override file uses `!override`). With Homebrew and Colima, from any directory:
  ```bash
  brew install colima docker docker-compose
  ```
  ```bash
  mkdir -p ~/.docker/cli-plugins && ln -sfn /opt/homebrew/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose
  ```
  ```bash
  colima start --cpu 6 --memory 10 --disk 60 --vm-type vz --vz-rosetta
  ```
  Rosetta is needed because `postgis/postgis:16-3.5` is published for amd64 only. Every other image runs natively on arm64.
- About 15 GB of free disk in the VM. The EVerest manager image alone is a 4.15 GB compressed download, and the first pull
  of the whole stack took about 45 minutes.
- git, curl, python3 and Node.js 22 or newer.
- Path C only: Xcode command line tools (Swift), a Mac with Bluetooth LE, the Android SDK, JDK 17 and an Android phone with
  Bluetooth LE.

## 1. Start CitrineOS and EVerest

From the repository root:

```bash
./infra/up.sh
```

Clones citrineos-core `v2.1.0` into `infra/vendor/` (git-ignored), starts CitrineOS, waits until it is healthy, then builds
and starts EVerest. It ends by printing the CitrineOS API, EVerest UI and OCPP log addresses.

Check one online session without the app (repository root):

```bash
./infra/online-tx.sh
```

Expected: CitrineOS remote start, simulated EV plug-in, remote stop, then the transaction and its events printed from the
CitrineOS database.

Check one offline cycle without the app (repository root):

```bash
./infra/offline-tx.sh
```

Each step prints PASS or FAIL: push the local authorization list (`CB000001`), cut the charger off from CitrineOS, charge
through the local MQTT API, check that an unknown token (`DEADBE01`) is rejected, reconnect, and check that the transaction
reached CitrineOS once. `RESTART=1 ./infra/offline-tx.sh` also recreates the charger container while it is offline, to show
the queue survives.

Stop everything (repository root):

```bash
./infra/down.sh
```

> [!WARNING]
> `./infra/down.sh --wipe` also deletes the CitrineOS database and RabbitMQ data. The charger's OCPP database (offline
> queue, local list, cache) lives in the Docker volume `everest_ocpp201-data`, which `down.sh` keeps. Deleting it with
> `docker volume rm everest_ocpp201-data` (stack stopped) discards any queued offline sessions.

### Ports

All bound to `127.0.0.1`.

| Port | Service |
|---|---|
| 8080 | CitrineOS REST API. Swagger at `/docs`. A development token comes from `POST /dev/token` with body `{"roles":["admin"],"tenantId":1}` |
| 8081 | CitrineOS OCPP WebSocket, security profile 0. The charger connects as `ws://citrine:8081/cp001` |
| 8090 | Hasura GraphQL over the CitrineOS database (development mode, no admin secret) |
| 5432, 5672, 15672 | Postgres (`citrine`/`citrine`), RabbitMQ (`guest`/`guest`) and its management UI. Development credentials from the upstream compose file |
| 1883 | EVerest MQTT broker, the local charger API (`everest_api/#`) |
| 1880 | EVerest simulator UI at `/ui/` |
| 8888 | EVerest OCPP message logs |

The CitrineOS operator UI (port 3000) is not started.

### Simulated vehicle and other tools

From the repository root, plug the simulated EV in and draw power:

```bash
source infra/lib.sh; carsim 'iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug'
```

Unplug it:

```bash
source infra/lib.sh; carsim unplug
```

EVerest accepts a token only within about 120 s of the plug-in. If a start is refused with the EV connected, unplug and plug
in again. The app never drives the simulator.

Watch the local MQTT API, or recent OCPP messages in CitrineOS (any directory):

```bash
docker exec everest-mqtt-server-1 mosquitto_sub -v -t 'everest_api/#'
```

```bash
docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -c 'select origin,action,timestamp from "OCPPMessages" order by id desc limit 20'
```

## 2. Backend

New terminal, from the repository root:

```bash
cd server && npm install && npm run dev
```

Expected: the backend listens on `127.0.0.1:4000` and starts polling CitrineOS. Copy `server/.env.example` to `server/.env` to
change settings. Leave it running.

> [!CAUTION]
> The API has no authentication. `npm run dev:lan` (from `server/`) binds the Mac's Wi-Fi address instead of loopback
> (`HOST=$(ipconfig getifaddr en0)`), for a phone on the same network. Use it only on a network you trust, never through a
> public tunnel. The infrastructure ports stay on loopback either way.

Checks, from `server/`: `npm run check` runs the type check, ESLint, the Prettier check and the unit tests; `npm run build`
compiles to `dist/`.

Integration checks, from the repository root, with the stack and the backend running:

```bash
./server/scripts/smoke.sh
```

Runs the whole cloud flow in about 4 minutes. `./server/scripts/orphan-test.sh` restarts the charger mid-session to
reproduce an orphaned transaction; it disrupts the running charger.

Example requests (any directory):

```bash
curl -s http://127.0.0.1:4000/chargers/cp001/session
curl -s -X POST http://127.0.0.1:4000/chargers/cp001/start -H 'Idempotency-Key: demo-0001'
curl -s -X POST http://127.0.0.1:4000/chargers/cp001/stop
```

## 3. Mobile app

From the repository root:

```bash
cd mobile && npm install
```

`mobile/.npmrc` sets `legacy-peer-deps` because Expo Router's peer ranges conflict under npm's strict resolver. From
`mobile/`, `npm run check` runs the same four checks as the backend.

The app finds the backend from `EXPO_PUBLIC_API_BASE_URL`, then from the Metro host on a physical device, then `10.0.2.2` on
the Android emulator, then `127.0.0.1`.

### iOS simulator (cloud only)

New terminal, from `mobile/`:

```bash
npx expo start --ios
```

Expo Go installs into the simulator and the app uses `http://127.0.0.1:4000`. The simulator has no Bluetooth.

### Android development build

Bluetooth needs a development build, because Expo Go does not include `react-native-ble-plx`. From `mobile/`:

```bash
npx expo prebuild --platform android --no-install
```

This generates the git-ignored `android/` directory. Then from `mobile/android/`:

```bash
echo "sdk.dir=$HOME/Library/Android/sdk" > local.properties
JAVA_HOME=$(/usr/libexec/java_home -v 17) ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
```

Connect the phone over USB with USB debugging enabled. From `mobile/`, install the build and forward Metro and the backend
over USB. Port 8081 was taken on the test Mac, so Metro runs on 8083; adjust if yours is free.

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:8081 tcp:8083 && adb reverse tcp:4000 tcp:4000
```

New terminal, from `mobile/`:

```bash
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:4000 npx expo start --port 8083 --localhost
```

Expected: the app opens on the phone with the backend reachable. For online charging, plug in the simulated EV and tap
**Start charging**.

### Release build for the offline test

The JavaScript is bundled into the APK, so the app runs without Metro, USB or any network. From `mobile/android/`:

```bash
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:4000 NODE_ENV=production ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk
```

The release build is signed with the debug keystore. The app writes its event log to logcat with the prefix `[CB]`.

## 4. BLE gateway

From the repository root, with the stack from step 1 running:

```bash
./gateway/build.sh && ./gateway/run.sh
```

Builds an ad-hoc signed `gateway/build/ChargeBridgeGateway.app`, launches it and prints the start of its log. Expected log
lines include `advertising started`. The first launch shows a macOS Bluetooth permission prompt, which must be allowed.
`./gateway/stop.sh` stops it. Details: [gateway/README.md](../gateway/README.md).

## 5. Offline charging over BLE

1. In the app, choose **Local Bluetooth** and tap **Connect locally (Bluetooth)**. Expected: the app shows the charger as
   connected with identity `cp001` verified.
2. Cut the charger off from CitrineOS, from the repository root:
   ```bash
   ./infra/isolate.sh on
   ```
   This removes the charger from the `citrineos` Docker network only, so the local MQTT API keeps working.
   `./infra/isolate.sh status` shows the state. Judge connectivity by EVerest's `everest_api/ocpp/var/connection_status`,
   not by CitrineOS's `isOnline`, which lags by about two minutes.
3. For a fully offline phone, use the release build, switch on airplane mode, re-enable Bluetooth, and unplug USB.
4. Plug in the simulated EV (see [above](#simulated-vehicle-and-other-tools)) and tap **Start charging**, then
   **Stop charging** later.
5. Reconnect the charger, from the repository root:
   ```bash
   ./infra/isolate.sh off
   ```
   Expected: EVerest reconnects and sends the queued transaction events; the session appears in CitrineOS and in the app's
   recent transactions on the cloud transport.
