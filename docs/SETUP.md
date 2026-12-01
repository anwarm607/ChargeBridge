# Setup

Everything runs on one Apple Silicon Mac. The commands below were run on macOS with Colima. Docker Desktop should work
too but was not tried.

## Prerequisites

- Docker with Compose v2.24 or newer (the override uses `!override`). Without Docker Desktop:
  ```bash
  brew install colima docker docker-compose
  ```
  ```bash
  mkdir -p ~/.docker/cli-plugins && ln -sfn /opt/homebrew/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose
  ```
  ```bash
  colima start --cpu 6 --memory 10 --disk 60 --vm-type vz --vz-rosetta
  ```
  Rosetta is needed because `postgis/postgis:16-3.5` is published for amd64 only. Every other image runs natively on
  arm64.
- About 15 GB of free disk inside the VM. The EVerest manager image alone is a 4.15 GB compressed download, and the first
  pull of the whole stack took about 45 minutes on a typical connection.
- git, curl, python3, Node.js 22 or newer.
- For the gateway: Xcode command line tools (Swift) and a Mac with Bluetooth LE.
- For the Android build: the Android SDK, JDK 17 and a physical Android phone with Bluetooth LE.

## 1. CitrineOS and EVerest

```bash
./infra/up.sh
```

The script clones citrineos-core `v2.1.0` into `infra/vendor/` (git-ignored), starts CitrineOS, waits until it is
healthy, then builds and starts EVerest.

```bash
./infra/online-tx.sh
```

Runs one online session end to end: CitrineOS remote start, simulated EV plug-in, remote stop. It prints the transaction
and its events from the CitrineOS database.

```bash
./infra/down.sh
```

Stops everything. Add `--wipe` to also delete the CitrineOS database and RabbitMQ data. The charger's OCPP database lives
in the Docker volume `everest_ocpp201-data`, which `down.sh` keeps. To reset it, run
`docker volume rm everest_ocpp201-data` with the stack down.

### Ports (all bound to 127.0.0.1)

| Port | Service |
|---|---|
| 8080 | CitrineOS REST API. Swagger at `/docs`. A development JWT comes from `POST /dev/token` with body `{"roles":["admin"],"tenantId":1}` |
| 8081 | CitrineOS OCPP WebSocket, security profile 0. The charger connects as `ws://citrine:8081/cp001` |
| 8090 | Hasura GraphQL over the CitrineOS database (development mode, no admin secret) |
| 5432, 5672, 15672 | Postgres (`citrine`/`citrine`), RabbitMQ (`guest`/`guest`) and its management UI. Development credentials from the upstream compose file, local only |
| 1883 | EVerest MQTT broker, the local charger API (`everest_api/#`) |
| 1880 | EVerest simulator UI at `/ui/` |
| 8888 | EVerest OCPP message logs |

The CitrineOS operator UI (port 3000) is not started.

### Useful commands

```bash
docker exec everest-mqtt-server-1 mosquitto_sub -v -t 'everest_api/#'
```

```bash
docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -c 'select origin,action,timestamp from "OCPPMessages" order by id desc limit 20'
```

Plug the simulated EV in and out:

```bash
source infra/lib.sh; carsim 'iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug'
```

```bash
source infra/lib.sh; carsim unplug
```

EVerest accepts a token only within about 120 s of the plug-in. If a start is refused with the EV already connected,
unplug and plug in again.

## 2. Backend

```bash
cd server && npm install && npm run dev
```

It listens on `127.0.0.1:4000`. Copy `server/.env.example` to `server/.env` to change settings. For a phone on the
same trusted network, `npm run dev:lan` binds the Mac's Wi-Fi address only (`HOST=$(ipconfig getifaddr en0)`). The API has
no authentication, so use that only on a network you trust and never through a public tunnel.

`npm run check` runs the type check, ESLint, the Prettier check and the unit tests. `npm run build` compiles to `dist/`.

With the stack and the backend running:

```bash
./server/scripts/smoke.sh
```

Runs the whole cloud flow in about 4 minutes. `./server/scripts/orphan-test.sh` restarts the charger mid-session to
reproduce an orphaned transaction and is disruptive. Examples against the API:

```bash
curl -s http://127.0.0.1:4000/chargers/cp001/session
curl -s -X POST http://127.0.0.1:4000/chargers/cp001/start -H 'Idempotency-Key: demo-0001'
curl -s -X POST http://127.0.0.1:4000/chargers/cp001/stop
node server/scripts/ws-capture.mjs ws://127.0.0.1:4000/ws /dev/stdout 30
```

## 3. Mobile app

```bash
cd mobile && npm install
```

The `.npmrc` sets `legacy-peer-deps` because Expo Router's peer ranges conflict under npm's strict resolver.
`npm run check` runs the same four checks as the backend. Conventions are in
[`mobile/CODING_GUIDELINES.md`](../mobile/CODING_GUIDELINES.md).

### iOS simulator (cloud transport only)

```bash
npx expo start --ios
```

Expo Go installs into the simulator and the app uses `http://127.0.0.1:4000`. The simulator has no Bluetooth.

### Android development build (cloud and Bluetooth)

Bluetooth needs a development build; Expo Go does not include `react-native-ble-plx`.

```bash
cd mobile
npx expo prebuild --platform android --no-install     # generates the git-ignored android/ directory
cd android && echo "sdk.dir=$HOME/Library/Android/sdk" > local.properties
JAVA_HOME=$(/usr/libexec/java_home -v 17) ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
```

From `mobile/`, install it and let the phone reach Metro and the backend over USB. Port 8081 was taken on the test Mac, so Metro runs on
8083; adjust if yours is free.

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:8081 tcp:8083 && adb reverse tcp:4000 tcp:4000
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:4000 npx expo start --port 8083 --localhost
```

`adb reverse` keeps the backend bound to localhost. The app resolves its API address from `EXPO_PUBLIC_API_BASE_URL`, then
from the Metro host on a physical device, then `10.0.2.2` on the Android emulator, then `127.0.0.1`.

### Fully offline release build

The JavaScript is bundled, so the app runs without Metro, USB or any network. Run this from `mobile/android`:

```bash
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:4000 NODE_ENV=production ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk
```

The release build is signed with the debug keystore. The app writes its event log to logcat with the prefix `[CB]`.

## 4. Local Bluetooth gateway

```bash
./gateway/build.sh && ./gateway/run.sh
```

`build.sh` produces an ad-hoc signed `build/ChargeBridgeGateway.app`; `stop.sh` stops it. The gateway must be started as an
app bundle, and the first run shows a macOS Bluetooth permission prompt that must be allowed (System Settings, Privacy &
Security, Bluetooth). It needs only the MQTT broker from `infra/up.sh`. Configuration: `CB_CHARGER_ID` (default `cp001`),
`CB_ID_TOKEN` (default `CB000001`), `CB_MQTT_HOST` and `CB_MQTT_PORT`. Log:
`~/Library/Logs/ChargeBridgeGateway.log`.

In the app, choose **Local Bluetooth** and tap **Connect locally (Bluetooth)**. The app scans for the service UUID,
connects, reads the identity and accepts only `cp001` with protocol version 1.

## 5. Offline charging test

```bash
./infra/offline-tx.sh
```

Runs one full offline cycle and prints PASS or FAIL for each step:

1. Pushes the local authorization list (`CB000001`) with `SendLocalList`.
2. Isolates the charger from CitrineOS.
3. Charges offline through the local MQTT API.
4. Checks that an unknown token (`DEADBE01`) is rejected.
5. Reconnects and checks the transaction is in CitrineOS exactly once.

`RESTART=1 ./infra/offline-tx.sh` also recreates the charger container while it is offline, to prove the queue survives.

To isolate the charger by hand (for example for the phone test), run `./infra/isolate.sh on`, then `off` or `status`. It
removes the charger from the `citrineos` Docker network only, so local MQTT keeps working. Judge connectivity by EVerest's
`everest_api/ocpp/var/connection_status`, not by CitrineOS's `isOnline`, which lags by about two minutes.
