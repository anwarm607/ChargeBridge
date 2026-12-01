# Setup

How to run ChargeBridge on one Apple Silicon Mac. Everything here was run on macOS 15 with Colima. Docker Desktop should
also work but was not tested.

## Where things run

```mermaid
flowchart TB
    subgraph android["Physical Android phone, outside the Mac"]
        App["ChargeBridge app<br/>debug build, or release build with bundled JavaScript"]
    end

    subgraph mac["Apple Silicon Mac"]
        subgraph native["Native macOS processes"]
            direction LR
            Backend["Fastify backend<br/>Node.js · 127.0.0.1:4000"]
            Gateway["BLE gateway<br/>Swift app bundle"]
            Metro["Metro bundler<br/>development only"]
            Sim["iOS simulator<br/>Expo Go · cloud only"]
        end
        subgraph vm["Colima Linux VM"]
            direction LR
            subgraph citrine["CitrineOS containers"]
                direction TB
                Csms["CitrineOS server<br/>REST :8080 · OCPP :8081"]
                Hasura["Hasura GraphQL :8090"]
                Pg[("PostgreSQL / PostGIS :5432")]
                Rabbit["RabbitMQ :5672"]
            end
            subgraph everest["EVerest containers"]
                direction TB
                Manager["EVerest manager<br/>charger + simulated hardware"]
                Mqtt["MQTT broker :1883"]
                NodeRed["Node-RED simulator UI :1880"]
            end
        end
    end

    App <-->|"Bluetooth LE"| Gateway
    App -->|"HTTP + WebSocket over USB<br/>adb reverse tcp:4000"| Backend
    App -.->|"debug build only: JS bundle over USB<br/>adb reverse tcp:8081 to Metro 8083"| Metro
    App -.->|"optional LAN mode: Wi-Fi to the<br/>backend on the Mac's LAN address"| Backend
    Sim -->|"HTTP + WebSocket"| Backend
    Sim -.->|"JS bundle"| Metro
    Backend -->|"REST"| Csms
    Backend -->|"GraphQL"| Hasura
    Gateway -->|"MQTT"| Mqtt
    Csms <-->|"OCPP 2.0.1<br/>Docker network"| Manager
    Manager <-->|"MQTT"| Mqtt

    classDef app fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef cloud fill:#dbeafe,stroke:#1d4ed8,color:#0f172a
    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    classDef ctrl fill:#dcfce7,stroke:#15803d,color:#0f172a
    class App,Sim,Metro app
    class Backend,Csms,Pg,Hasura,Rabbit cloud
    class Gateway,Mqtt,NodeRed local
    class Manager ctrl
    style android fill:none,stroke:#94a3b8
    style mac fill:none,stroke:#94a3b8
    style native fill:none,stroke:#94a3b8
    style vm fill:none,stroke:#94a3b8
    style citrine fill:none,stroke:#94a3b8
    style everest fill:none,stroke:#94a3b8
```

The CitrineOS and EVerest containers run in the Colima VM, with every port published on the Mac's `127.0.0.1` only. The
backend and the gateway run directly on macOS and reach the containers through those loopback ports. The gateway must run
natively because it needs the Mac's Bluetooth controller through CoreBluetooth, which a Linux VM cannot reach. The phone
reaches the backend through USB port forwarding (`adb reverse`), so the backend can stay on loopback; the dashed LAN route is
the optional alternative described in [Backend](#2-backend). A debug build loads its JavaScript from Metro, so it needs the
USB forwarding to Metro too. A release build has the JavaScript bundled and does not need Metro. The vehicle and power
hardware are simulated inside the EVerest manager container.

## Choose a path

| Path | What you get | Needs |
|---|---|---|
| **A. Infrastructure only** | Online and offline charging driven by scripts, no app | Docker runtime, git, curl, python3 |
| **B1. iOS simulator, cloud charging** | The app on the simulator, through the backend and CitrineOS | Path A, Node.js 22+, Xcode with an iOS Simulator runtime |
| **B2. Physical Android, cloud charging** | The same on a phone, over USB | Path A, Node.js 22+, Android SDK, JDK 17, adb, a phone with USB debugging |
| **C. Physical Android, offline BLE charging** | Bluetooth charging with the charger cut off from CitrineOS | Path B2, plus Xcode command line tools (Swift) and a Mac with Bluetooth LE |

Commands show the directory they run from. "New terminal" means the previous command keeps running.

## Prerequisites

Clone the repository and enter it. Every "repository root" below means this directory.

```bash
git clone https://github.com/anwarm607/ChargeBridge.git
cd ChargeBridge
```

**All paths.** Docker with Compose v2.24 or newer (the override file uses `!override`), git, curl and python3. With Homebrew
and Colima, from any directory:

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
Leave about 15 GB of free disk in the VM. The EVerest manager image alone is a 4.15 GB compressed download, and the first pull
of the whole stack took about 45 minutes.

**Paths B1, B2 and C.** Node.js 22 or newer.

**Path B1.** Xcode with an iOS Simulator runtime (the tested setup was Xcode 26.3 and an iOS 26.3 simulator). The simulator
has no Bluetooth.

**Paths B2 and C.** The Android SDK (platforms and build-tools 35 or newer; the tested setup had 35, 36 and 37 and NDK
27.1), JDK 17, `adb` on the path, and a physical Android phone with USB debugging enabled. The tested phone ran Android 15.
Emulators have no usable BLE, so Path C needs a physical phone.

**Path C.** Xcode command line tools for Swift, and a Mac with Bluetooth LE.

## 1. Start CitrineOS and EVerest

From the repository root:

```bash
./infra/up.sh
```

Clones citrineos-core `v2.1.0` into `infra/vendor/` (git-ignored), starts CitrineOS, waits until it is healthy, then builds
and starts EVerest. It ends by printing the CitrineOS API, EVerest UI and OCPP log addresses. It does not install an offline
authorization list; see [Offline charging over BLE](#5-offline-charging-over-ble).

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

From the repository root, plug the simulated EV in and draw power (the helpers in `infra/lib.sh` are written for bash):

```bash
bash -c '. infra/lib.sh; carsim "iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug"'
```

Unplug it:

```bash
bash -c '. infra/lib.sh; carsim unplug'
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

Paths B1, B2 and C (Path C needs it only for optional cloud checks). New terminal, from the repository root:

```bash
cd server && npm ci && npm run dev
```

`npm ci` installs exactly what the committed lockfile lists (checked with a dry run). Expected: the backend listens on
`127.0.0.1:4000` and starts polling CitrineOS. Copy `server/.env.example` to `server/.env` to change settings. Leave it
running.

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
cd mobile && npm ci
```

`mobile/.npmrc` sets `legacy-peer-deps` because Expo Router's peer ranges conflict under npm's strict resolver; `npm ci` honors
it and installs from the lockfile (checked with a dry run). From `mobile/`, `npm run check` runs the same four checks as the
backend.

The app finds the backend from `EXPO_PUBLIC_API_BASE_URL`, then from the Metro host on a physical device, then `10.0.2.2` on
the Android emulator, then `127.0.0.1`.

### iOS simulator (Path B1)

New terminal, from `mobile/`:

```bash
npx expo start --ios
```

Expo Go installs into the simulator and the app uses `http://127.0.0.1:4000`. Plug in the simulated EV and tap **Start
charging**.

### Android development build (Path B2)

Bluetooth needs a development build, because Expo Go does not include `react-native-ble-plx`. From `mobile/`:

```bash
npx expo prebuild --platform android --no-install
```

This generates the git-ignored `android/` directory. Then from `mobile/android/`:

```bash
echo "sdk.dir=$HOME/Library/Android/sdk" > local.properties
JAVA_HOME=$(/usr/libexec/java_home -v 17) ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
```

Connect the phone over USB. From `mobile/`, install the build and forward Metro and the backend over USB. Port 8081 was taken
on the test Mac, so Metro runs on 8083; adjust if yours is free.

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

### Release build (Path C)

The JavaScript is bundled into the APK, so the app runs without Metro, USB or any network. From `mobile/android/`:

```bash
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:4000 NODE_ENV=production ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
```

The release build is signed with the debug keystore. The app writes its event log to logcat with the prefix `[CB]`.

## 4. BLE gateway

From the repository root, with the stack from "Start CitrineOS and EVerest" running:

```bash
./gateway/build.sh && ./gateway/run.sh
```

Builds an ad-hoc signed `gateway/build/ChargeBridgeGateway.app`, launches it and prints the start of its log. Expected log
lines include `advertising started`. The first launch shows a macOS Bluetooth permission prompt, which must be allowed.
`./gateway/stop.sh` stops it. Details: [gateway/README.md](../gateway/README.md).

## 5. Offline charging over BLE

This is Path C. It follows the order of the recorded test in
[VERIFICATION.md](VERIFICATION.md#offline-charging-on-a-physical-phone).

| | Needed once, before going offline | Needed while offline |
|---|---|---|
| Charger | CitrineOS and EVerest up with the charger connected ("Start CitrineOS and EVerest"); token on the local list (below) | EVerest, its MQTT broker and the simulated vehicle, all on the Mac |
| Gateway | Built ("BLE gateway") | Running, with Bluetooth on |
| Phone | Release APK installed | The app, with Bluetooth on |
| Not needed | | The backend, a reachable CitrineOS, internet, USB, Metro |

**1. Start CitrineOS and EVerest** ([Start CitrineOS and EVerest](#1-start-citrineos-and-everest)). Wait until `./infra/isolate.sh status` shows
`connection_status=connected`.

**2. Provision the authorized token.** The charger accepts a token offline only if it is on its local authorization list or
in its cache. `./infra/up.sh` does not install the list; `./infra/offline-tx.sh` does, as one of its steps. To install it by
hand, from the repository root, send the same `SendLocalList` call the script sends:

```bash
bash -c '. infra/lib.sh
V=$(cpdb "select VERSION from AUTH_LIST_VERSION" | tail -1); V=$(( ${V:-0} + 1 ))
ocpp_call evdriver/sendLocalList "{\"versionNumber\":$V,\"updateType\":\"Full\",\"localAuthorizationList\":[{\"idToken\":{\"idToken\":\"CB000001\",\"type\":\"ISO14443\"},\"idTokenInfo\":{\"status\":\"Accepted\"}}]}"
sleep 4; echo "sent version $V"; cpdb "select VERSION from AUTH_LIST_VERSION"'
```

Expected: the final query prints the same version number that was sent. That is the check `offline-tx.sh` makes to confirm the
charger accepted the list. The list is stored in the Docker volume, so this is needed once per volume, and the version must
increase each time you send a `Full` list.

**3. Start the macOS gateway** ([BLE gateway](#4-ble-gateway)).

**4. Install the release APK.** Build it as in [Release build](#release-build-path-c). With the phone on USB, from `mobile/`:

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

**5. Cut the charger off from CitrineOS.** From the repository root:

```bash
./infra/isolate.sh on
```

This removes the charger from the `citrineos` Docker network only, so the local MQTT API keeps working. Expected:
`isolated: EVerest connection_status=disconnected`. Judge connectivity by EVerest's `everest_api/ocpp/var/connection_status`,
not by CitrineOS's `isOnline`, which lags by about two minutes. `./infra/isolate.sh status` shows the state.

**6. Take the phone offline.** Switch on airplane mode, switch Bluetooth back on, and unplug USB. In the recorded test the
app then reported the backend as unreachable, which does not affect Bluetooth charging.

**7. Connect and verify the charger.** In the app, choose **Local Bluetooth** and tap **Connect locally (Bluetooth)**.
Expected: the app shows the charger as connected with identity `cp001` verified.

**8. Plug in the simulated vehicle and start charging.** From the repository root, plug in and draw power:

```bash
bash -c '. infra/lib.sh; carsim "iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug"'
```

Within about 2 minutes (the 120 s plug-in window), tap **Start charging** in the app. The app shows *Charging* only when
EVerest reports it. Tap **Stop charging** when you are done. Optionally unplug the vehicle with `carsim unplug` as above.

**9. Restore OCPP connectivity.** From the repository root:

```bash
./infra/isolate.sh off
```

Expected: `restored: EVerest connection_status=connected`, then the charger sends the queued events.

**10. Verify the recovered transaction.** From the repository root, the queue should be empty and the newest transaction
should be the offline one, with consecutive sequence numbers and `offline = t`:

```bash
bash -c '. infra/lib.sh
cpdb "select count(*) from TRANSACTION_QUEUE"
sqlp "select \"transactionId\",\"isActive\",\"stoppedReason\",\"totalKwh\" from \"Transactions\" order by id desc limit 1"
sqlp "select e.\"seqNo\",e.\"eventType\",e.offline from \"TransactionEvents\" e join \"Transactions\" t on t.id=e.\"transactionDatabaseId\" where t.id=(select max(id) from \"Transactions\") order by e.\"seqNo\""'
```

The newest-transaction query assumes no other session ran since. The recorded run had 22 events, `seqNo` 0 to 21, and
`stoppedReason=Local`.
