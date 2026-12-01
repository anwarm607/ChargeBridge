# ChargeBridge

EV charging proof of concept: online charging through CitrineOS (OCPP 2.0.1) and offline
charging over BLE with local authorization. The charger is the EVerest SIL simulator.
See `AGENTS.md` for scope and rules, and `docs/M1-report.md` for verified results.

Milestones: **M1** infrastructure and OCPP feasibility (done, `docs/M1-report.md`), **M2** offline
charging and transaction recovery (done, `docs/M2-report.md`), **M3** application backend in `server/`
(`docs/M3-report.md`), **M4** React Native app in `mobile/` (`docs/M4-report.md`). **M5** BLE gateway and Android BLE transport (`gateway/`, `docs/M5-report.md`, `docs/BLE-PROTOCOL.md`).

## Prerequisites

- Docker with Compose v2.24 or newer (the override uses `!override`). On Apple Silicon without
  Docker Desktop:
  ```bash
  brew install colima docker docker-compose
  ```
  ```bash
  mkdir -p ~/.docker/cli-plugins && ln -sfn /opt/homebrew/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose
  ```
  ```bash
  colima start --cpu 6 --memory 10 --disk 60 --vm-type vz --vz-rosetta
  ```
  Rosetta is needed because `postgis/postgis:16-3.5` is published for amd64 only. Every other
  image runs natively on arm64.
- About 15 GB of free disk inside the VM. The EVerest manager image alone is a 4.15 GB
  compressed download.
- git, curl and python3.

## Run

```bash
./infra/up.sh
```

The script clones citrineos-core `v2.1.0` into `infra/vendor/` (git-ignored), starts CitrineOS
and waits until it is healthy, then builds and starts EVerest. The first run spends most of its
time downloading images.

```bash
./infra/online-tx.sh
```

This runs one online charging session end to end: CitrineOS remote start, simulated EV plug-in,
CitrineOS remote stop. It then prints the transaction and its events from the CitrineOS DB.

```bash
./infra/down.sh
```

This stops everything. Add `--wipe` to also delete the CitrineOS DB and RabbitMQ data.

## Application backend (M3, `server/`)

A small Fastify + TypeScript service that gives the future mobile app one REST and WebSocket API over
CitrineOS. It is an independent package (no workspace). The CitrineOS dev JWT stays inside it and is never
returned. Commands go to the CitrineOS REST API. Reads (charger, connector, transactions, events, meter
values) go to CitrineOS's Hasura GraphQL endpoint, the same data layer CitrineOS's own operator UI uses.

```bash
cd server && npm install && npm run dev
```

It listens on `127.0.0.1:4000` by default. Copy `server/.env.example` to `server/.env` to change settings.
**The API has no authentication.** For a phone on a trusted LAN, set `HOST=0.0.0.0`, firewall the port, and
use it only on a network you trust. `npm test` runs the unit tests and `npm run build` compiles to `dist/`.

Run the checks against the running stack (backend and `infra/` up):

```bash
./server/scripts/smoke.sh
```

This takes about 4 minutes and runs the whole flow end to end. `./server/scripts/orphan-test.sh` restarts the
charger mid-session to reproduce the orphaned-transaction case.

### Session states

`available`, `preparing` (EV plugged in or transaction active but not charging), `starting` (start sent, no
Charging evidence yet), `charging` (a live transaction with `chargingState=Charging`), `stopping`, `completed`
(last transaction ended while the EV is still plugged in), `faulted` and `unknown` (also used when the charger
is stale or offline, with `lastKnownState` showing what the data said).

A `202` from `start` or `stop` only means CitrineOS sent the OCPP command. The state moves to `charging` or
`completed` only when the transaction data shows it.

### Endpoints

All responses are JSON. Errors look like `{"error":{"code","message","details?"}}`.

| Method and path | Purpose |
|---|---|
| `GET /health` | Backend liveness: `{status:"ok", service, time, uptimeS}` |
| `GET /chargers` | `{chargers: ChargerSummary[]}` (one charger in this POC) |
| `GET /chargers/:chargerId` | `ChargerSummary`: `chargerId`, `evseId`, `name`, `state`, `connector{status,observedAt}`, `freshness{connectivity: online\|stale\|offline\|unknown, csmsIsOnline, lastOcppMessageAt, lastOcppMessageAgeS, lastConnectedAt, staleAfterS, note}`, `observedAt`, `upstreamReachable` |
| `GET /chargers/:chargerId/session` | `SessionView`: `state`, `stateReason`, `lastKnownState`, `freshness`, `session` (the live transaction: `transactionId`, `remoteStartId`, `startedAt`, `chargingState`, `energyKwh`, `lastEventAt`, `idToken`, `latestMeter`) or `null`, `lastCompleted`, `command` (in flight) and `lastCommand` (settled), `warnings[]` |
| `POST /chargers/:chargerId/start` | Starts a session with the configured token. Optional `Idempotency-Key` header (or body `{"requestId"}`), 8 to 64 characters. `202` returns `{requestId, remoteStartId, command, state:"starting", warnings[]}`. `409` codes: `invalid_state`, `command_in_progress`, `outcome_uncertain`. `502` `start_failed`, `503` `upstream_unavailable` |
| `POST /chargers/:chargerId/stop` | Stops the live session. `202` returns `{requestId, transactionId, command, state:"stopping"}`. `409` `no_live_session` when nothing is live (orphaned transactions are not stoppable) |
| `GET /transactions?limit=20` | `{transactions: TransactionSummary[]}`, newest first. Each has `csmsIsActive` (raw CSMS flag), `assessment` (`live` / `ended` / `orphaned`), `assessmentReason`, `energyKwh`, `everCharged`, `eventCount` (deduplicated), `duplicateRows`, `hasConflicts` |
| `GET /transactions/:transactionId` | `{transaction, events[], duplicates{duplicateRows, conflicts[]}, meter[]}`. Events are unique by (charger, transaction, seqNo). `meter[]` has `timestamp`, `context`, `energyWh`, `currentA`, `voltageV`, `powerW`, `conflict` |
| `GET /diagnostics` | CitrineOS API and data-layer reachability, last poll time and error, charger and connector status, session state and OCPP transaction id, duplicate and conflict counts, orphaned transactions, warnings, realtime mode |
| `GET /ws` (WebSocket) | Normalized updates, see below |

`command.phase` is one of `sending`, `awaiting_evidence`, `uncertain` (no reply from CitrineOS, outcome
unknown), `confirmed`, `unconfirmed` (deadline passed with no evidence) or `failed`. While a command is
`sending`, `awaiting_evidence` or `uncertain`, further start and stop calls get a `409`. Start waits up to
`START_TIMEOUT_S` (150 s) and stop up to `STOP_TIMEOUT_S` (60 s).

Two identifiers are kept apart. `requestId` and `remoteStartId` are generated by this backend, and
`remoteStartId` is the OCPP number CitrineOS stores on the transaction. `transactionId` is the OCPP
transaction id and appears only after CitrineOS has recorded a transaction carrying our `remoteStartId`.

### Real-time updates

`GET /ws` sends a `snapshot` message on connect, then `charger.updated`, `session.updated`,
`command.updated`, `transaction.event` and `warning` messages. Each message is
`{type, seq, at, source:"poll", data}`. **These are polled updates, not pushed upstream events.** One shared
loop polls CitrineOS every `POLL_INTERVAL_MS` (2 s, 1 s while a command is pending) no matter how many
clients are connected. Each event identity (charger, transaction, seqNo) is sent at most once per backend run.
CitrineOS does have a webhook subscription API (`/ocpprouter/subscription`), but it would need CitrineOS to
reach the backend from inside the Docker VM, which conflicts with the localhost-only default, so it is not
used. Messages are not replayed after a reconnect; clients should fetch the REST state again.

### Examples

```bash
curl -s http://127.0.0.1:4000/chargers
curl -s http://127.0.0.1:4000/chargers/cp001/session
curl -s -X POST http://127.0.0.1:4000/chargers/cp001/start -H 'Idempotency-Key: demo-0001'
curl -s -X POST http://127.0.0.1:4000/chargers/cp001/stop
curl -s 'http://127.0.0.1:4000/transactions?limit=5'
curl -s http://127.0.0.1:4000/diagnostics
node server/scripts/ws-capture.mjs ws://127.0.0.1:4000/ws /dev/stdout 30
```

Starting needs the simulated EV plugged in. With the simulator, run
`source infra/lib.sh; carsim 'iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug'`
to plug in and `carsim unplug` to unplug.

## Mobile app (M4, `mobile/`)

Expo SDK 58, React Native, TypeScript, Expo Router, StyleSheet, and Zustand for shared state. It is an
independent package (no workspace) that talks only to the ChargeBridge backend, never to CitrineOS directly.
It has three tabs: **Charger** (state, freshness, start, local-connection entry point that is disabled until
M5), **Session** (state, energy, duration, power, transaction id, stop) and **Diagnostics** (connectivity,
warnings, recent transactions, app event log).

```bash
cd mobile && npm install
```

The `.npmrc` sets `legacy-peer-deps` because Expo Router's peer ranges conflict under npm's strict resolver.

**iOS simulator (verified):** start the infra and the backend, then run:

```bash
npx expo start --ios
```

Expo Go (SDK 58) is installed into the simulator automatically. The app uses `http://127.0.0.1:4000` there.

**Android emulator (not verified):** `npx expo start --android`. The app defaults to `http://10.0.2.2:4000`,
the emulator's alias for the host loopback.

**Physical phone (not verified, no device available):** the phone and the Mac must be on the same trusted
network. Start the backend bound to the Mac's LAN address only, and run Expo as usual. In Expo Go the app
derives the Mac's address from the Metro host, so no IP is committed; set `EXPO_PUBLIC_API_BASE_URL` to
override it.

```bash
cd server && npm run dev:lan
```

`dev:lan` runs the backend with `HOST=$(ipconfig getifaddr en0)` (macOS, Wi-Fi). It binds that one address, so
the backend answers on the LAN address and refuses `127.0.0.1`. CitrineOS, Hasura, Postgres, RabbitMQ and MQTT
stay bound to `127.0.0.1`. The API has no authentication, so use this only on a network you trust, and never
through a public tunnel. To go back to localhost-only, stop it and run `npm run dev` (default
`HOST=127.0.0.1`).

`npm run check` in `mobile/` (and in `server/`) runs the TypeScript check, ESLint, the Prettier check and the unit tests. See `mobile/CODING_GUIDELINES.md`.

Demo flow: start the stack and backend, open the app, plug in the simulated EV
(`source infra/lib.sh; carsim 'iec_wait_pwr_ready;sleep 1;draw_power_regulated 16,3;sleep 3600;unplug'`), then tap
**Start charging**. The app shows "Starting" until CitrineOS reports `Charging`. Use `carsim unplug` to unplug.
The app never drives the simulator itself.

## Local BLE control (M5, `gateway/` and the Android app)

Offline charging works over Bluetooth LE: a native macOS gateway (`gateway/`, Swift, CoreBluetooth peripheral) bridges BLE to
the EVerest MQTT API, and the Android app uses `react-native-ble-plx` to talk to it. The gateway needs only the MQTT broker,
not CitrineOS, the backend or internet. Protocol and UUIDs: `docs/BLE-PROTOCOL.md`. Verified on one physical Android 15 phone.

```bash
./infra/up.sh                 # EVerest + MQTT (and CitrineOS)
./gateway/build.sh && ./gateway/run.sh
```

See `gateway/README.md` (the gateway must be launched as an app bundle; allow the macOS Bluetooth prompt).

**Android build (needs a development build, not Expo Go).** Requires the Android SDK and JDK 17.

```bash
cd mobile && npm install
npx expo prebuild --platform android --no-install     # generates the git-ignored android/ directory
cd android && echo "sdk.dir=$HOME/Library/Android/sdk" > local.properties
JAVA_HOME=$(/usr/libexec/java_home -v 17) ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
```

Development (debug build loads JavaScript from Metro over USB; port 8081 on this Mac is often taken, so Metro runs on 8083):

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:8081 tcp:8083 && adb reverse tcp:4000 tcp:4000
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:4000 npx expo start --port 8083 --localhost
```

`adb reverse` keeps the backend bound to localhost (the phone reaches it through USB).
**Fully offline test build** (JavaScript bundled, runs with no Metro, no USB and no network):

```bash
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:4000 NODE_ENV=production ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk
```

The release build is signed with the debug keystore (POC only). The app writes its event log to logcat with the prefix `[CB]`.

In the app, **Transport** is chosen explicitly (Cloud or Local Bluetooth) and never switches by itself. Local mode: tap
**Connect locally (Bluetooth)**; the app scans for the service UUID, connects, reads the identity and accepts only `cp001` protocol v1.

## Offline charging test (M2)

```bash
./infra/offline-tx.sh
```

This runs one full basement cycle:
1. Pushes the local authorization list (`CB000001`) through OCPP `SendLocalList`.
2. Isolates the charger from CitrineOS.
3. Charges offline using the local MQTT API.
4. Checks that an unknown token (`DEADBE01`) is rejected.
5. Reconnects, then checks the transaction is in CitrineOS exactly once.

Every step prints PASS or FAIL. `RESTART=1 ./infra/offline-tx.sh` also recreates the charger
container while it is offline, to prove the queue survives.

```bash
./infra/isolate.sh on
```

`./infra/isolate.sh off` and `./infra/isolate.sh status` work the same way. `isolate.sh` removes the
charger from the `citrineos` Docker network only, so local MQTT keeps working. Always judge
connectivity by EVerest's `everest_api/ocpp/var/connection_status`. CitrineOS's `isOnline` lags by
about two minutes.

The charger's OCPP database (offline transaction queue, local list, cache) lives in the Docker
volume `everest_ocpp201-data`. `./infra/down.sh` keeps that volume, so queued offline sessions
survive a stop. To reset it, run `docker volume rm everest_ocpp201-data` with the stack down.

The local MQTT topics and payloads are documented in `docs/M2-report.md` §10.

## Endpoints (all bound to 127.0.0.1)

| Port | Service |
|---|---|
| 8080 | CitrineOS REST API. Swagger is at `/docs`. Get a dev JWT with `POST /dev/token` and body `{"roles":["admin"],"tenantId":1}` |
| 8081 | CitrineOS OCPP WebSocket, security profile 0. The charger connects as `ws://citrine:8081/cp001` |
| 8090 | Hasura GraphQL over the CitrineOS DB (dev mode, no admin secret) |
| 5432 / 5672 / 15672 | Postgres (`citrine`/`citrine`) / RabbitMQ (`guest`/`guest`) and its management UI |
| 1883 | EVerest MQTT broker, the local charger API (`everest_api/#`) |
| 1880 | EVerest simulator UI at `/ui/` (Node-RED) |
| 8888 | EVerest OCPP message logs (HTML) |

## Useful commands

```bash
docker exec everest-mqtt-server-1 mosquitto_sub -v -t 'everest_api/#'
```

```bash
docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -c 'select origin,action,timestamp from "OCPPMessages" order by id desc limit 20'
```

```bash
docker network disconnect citrineos everest-manager-1
```

This simulates the basement: OCPP drops and local MQTT keeps working. Reconnect with:

```bash
docker network connect citrineos everest-manager-1
```
