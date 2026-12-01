# Architecture

## Components

| Component | Role | Real or simulated |
|---|---|---|
| CitrineOS `v2.1.0` | The CSMS (charging station management system). Accepts the charger's OCPP 2.0.1 WebSocket connection, stores transactions, events and meter values in Postgres, and exposes a REST API for commands and a Hasura GraphQL API for reads. | Real software |
| EVerest `everest-demo` `2025.6.1-dt-esdp` (everest-core 2025.6.0, libocpp v0.28.0) | The charge point. It is the only charging controller: authorization, session handling, transaction persistence and offline queueing all happen here. | Real software |
| EVerest `YetiSimulator` and `EvManager` | The power electronics and the electric vehicle. | **Simulated** |
| `server/` backend (Fastify, TypeScript) | Gives the mobile app one REST and WebSocket API over CitrineOS. Cloud transport only. | Real software |
| `mobile/` app (Expo, React Native) | Operator app with two transports, cloud and local Bluetooth. | Real software, tested on a physical Android phone and the iOS simulator |
| `gateway/` (Swift, CoreBluetooth) | macOS BLE peripheral that forwards app commands to the EVerest MQTT API. It contains no charging logic. | Real software, real BLE radio |

The BLE link between the phone and the Mac, and the OCPP link between EVerest and CitrineOS, are real.
Only the electrical hardware and the vehicle are simulated.

```
 Online                                   Offline (basement)

 Mobile app                               Mobile app
    │ REST + WebSocket                       │ BLE (GATT)
    ▼                                        ▼
 Backend (Fastify)                        macOS gateway (CoreBluetooth)
    │ REST (commands)                        │ MQTT (everest_api/...)
    │ GraphQL (reads)                        ▼
    ▼                                     EVerest ──── OCPP 2.0.1 ────► CitrineOS
 CitrineOS ◄──── OCPP 2.0.1 ──── EVerest   (queues transactions while the link is down,
                                            replays them on reconnect)
```

## Design rules

- EVerest is the single authoritative charging controller. There is no custom charging engine.
- Online charging goes through CitrineOS and OCPP only.
- Offline charging uses local communication and local authorization: the OCPP local authorization list and
  authorization cache in libocpp, fed by EVerest's `auth_token_provider`. Unrestricted offline authorization is
  never enabled; `OfflineTxForUnknownIdEnabled` is forced to `false`.
- BLE is a transport. It forwards to the EVerest MQTT API and never decides charging.
- Transaction persistence and reconnect synchronization reuse EVerest and libocpp. Nothing is re-implemented.
- Charger safety mechanisms are not bypassed.
- A command being accepted never means charging. The app shows `Charging` only when the charger (BLE) or CitrineOS
  (cloud) reports it.
- All host ports bind to `127.0.0.1`.

## Infrastructure changes against upstream

`infra/everest/Dockerfile` and `start.sh` are derived from `citrineos-core` v2.1.0 (`apps/ocpp-server/everest/`,
Apache-2.0). Changes:

1. **OCPP 2.0.1 only.** Setting `OCPP_VERSION=2.0.1` alone was not enough: libocpp still offered
   `ocpp2.1,ocpp2.0.1` and CitrineOS chose 2.1. `start.sh` limits `SupportedOcppVersions` to `ocpp2.0.1`.
2. **`OfflineTxForUnknownIdEnabled=false`.** The demo device model ships with `true`, which would allow unrestricted
   offline charging.
3. **Meter reporting every 10 s.** `SampledDataCtrlr.TxUpdatedInterval` is patched from the default 120 s to 10 s
   (`TX_UPDATED_INTERVAL_S`). Only the reporting cadence changes.
4. **Networking.** The charger joins the `citrineos` Docker network and connects to `ws://citrine:8081/cp001`, because
   host ports are bound to loopback. Images run natively on arm64.
5. **Persistence.** The named volume `everest_ocpp201-data` is mounted at `/tmp/ocpp201`, where libocpp keeps its SQLite
   database.

Pinned images: CitrineOS `ghcr.io/citrineos/citrineos-server:v2.1.0`, `postgis/postgis:16-3.5` (amd64 only, runs under
Rosetta), `rabbitmq:3.13-management`, `hasura/graphql-engine:v2.40.3.cli-migrations-v3`, and the EVerest manager, MQTT
and Node-RED images at `2025.6.1-dt-esdp`. That EVerest tag is the one CitrineOS's own integration pins.

## Offline authorization

| | Local Authorization List | Authorization Cache |
|---|---|---|
| Filled by | The CSMS, deliberately (`SendLocalList`) | The charger, from earlier online `Authorize` answers |
| Offline use | Authoritative | Also used (`LocalAuthorizeOffline`) |
| Operator control | Yes, versioned | No: entries appear as a side effect and expire |
| Cleared by | `SendLocalList` (Full) | `ClearCache` |

The local list is the deliberate offline allow-list. A token that was authorized online earlier also remains valid
offline through the cache, even if it is not on the list. The EVerest image ships with two pre-seeded cache entries
(demo tokens); they were removed with `ClearCache`.

Relevant settings read from the live charger: `AuthCtrlr.LocalAuthorizeOffline=true`, `LocalPreAuthorize=true`,
`OfflineTxForUnknownIdEnabled=false`, `AuthCacheCtrlr.Enabled=true`, `LocalAuthListCtrlr.Enabled=true`,
`TxCtrlr.TxStartPoint=PowerPathClosed`.

## Offline persistence and synchronization

libocpp keeps a SQLite file, `/tmp/ocpp201/cp.db`, with `TRANSACTION_QUEUE`, `NORMAL_QUEUE`, `AUTH_LIST`,
`AUTH_LIST_VERSION`, `AUTH_CACHE`, `METER_VALUES` and `AVAILABILITY`. While the CSMS is unreachable, EVerest queues
`TransactionEvent` messages with `offline=true` and increasing `seqNo`. On reconnect libocpp replays them with their
original message ids and event times, and deletes each from the queue after it is acknowledged. The queue survives
container recreation because of the volume.

Limits found in testing:

- The charger does not resume or close an active session across its own restart. CitrineOS keeps the transaction open.
  See "Orphaned transactions" below.
- CitrineOS keys a transaction on `transactionId` but does not de-duplicate events by (`transactionId`, `seqNo`).
  Re-sending the same three frames left a single transaction but duplicate event rows. The backend de-duplicates when it
  reads.
- Long offline periods, queue-size limits, power loss during a write, clock drift and several offline sessions in one
  outage were not tested.

## EVerest local MQTT interface

Broker `127.0.0.1:1883`, no authentication. State topics publish about once per second and are not retained.

| Purpose | Topic | Payload |
|---|---|---|
| Connected EVSEs | sub `everest_api/connectors` | `["evse_manager_1","evse_manager_2"]` (only `evse_manager_1` is used) |
| Session state | sub `everest_api/evse_manager_1/var/session_info` | JSON with `state` (`Unplugged`, `AuthRequired`, `Preparing`, `Charging`, `ChargingPausedEV`, `ChargingPausedEVSE`, `FinishedEVSE`), `charged_energy_wh`, `charging_duration_s`, `latest_total_w` |
| Meter | sub `everest_api/evse_manager_1/var/powermeter` | JSON with `energy_Wh_import`, `power_W`, `voltage_V`, `current_A` |
| OCPP link | sub `everest_api/ocpp/var/connection_status` | Plain text `connected`, `disconnected` or `unknown` (briefly after boot) |
| Authorize | pub `everest_api/dummy_token_provider/cmd/provide` | `{"id_token":{"value":"CB000001","type":"ISO14443"},"authorization_type":"RFID","connectors":[1]}`. This is a test-only provider module. `prevalidated` must not be set |
| Start | none | There is no start command. Start means the EV is plugged in (`AuthRequired`) and an accepted token follows. The state then goes `Preparing`, then `Charging` |
| Stop | pub `everest_api/evse_manager_1/cmd/stop_charging` | Empty payload. The transaction ends with `stoppedReason=Local` |
| Simulated EV | pub `everest_external/nodered/1/carsim/cmd/modify_charging_session` | `iec_wait_pwr_ready;sleep 3600` (plug in), `draw_power_regulated 16,3;sleep 3600` (charge), `unplug`. Test only |

The MQTT API exposes no transaction id and no token for the active session. A session started offline therefore has no
OCPP transaction id on the phone.

## Backend (`server/`)

The backend is a facade over CitrineOS for the cloud transport.

- **Commands** go to the CitrineOS REST API (`requestStartTransaction`, `requestStopTransaction`) with a development JWT
  from `POST /dev/token`. The JWT is cached, renewed before expiry and never returned by any route.
- **Reads** go to CitrineOS's Hasura GraphQL endpoint: stations, connector status, status history, transactions, events
  and meter values. The CitrineOS REST API has no list or lookup endpoints for these.
- **Real-time updates** are polled. One shared loop polls CitrineOS every 2 s (1 s while a command is pending) and
  broadcasts to WebSocket clients, with `source:"poll"` on every message. CitrineOS has a webhook subscription API, but
  using it would require CitrineOS inside the Docker VM to reach the backend, which conflicts with localhost-only
  binding.
- The backend never talks to EVerest MQTT.

### State derivation

State is derived from what CitrineOS recorded, never from the fact that a command was accepted.

| State | Evidence required |
|---|---|
| `charging` | A live transaction whose `chargingState` is `Charging` |
| `starting` | Start command pending, or a live transaction not yet `Charging` |
| `stopping` | Stop pending and the transaction is still active |
| `completed` | Last transaction ended while the connector is still `Occupied`, and charging was observed |
| `preparing` | Connector `Occupied` with no live transaction, or a live transaction that is not charging |
| `available` | Connector `Available` and no live transaction |
| `faulted` | Connector `Faulted` or `Unavailable` |
| `unknown` | Charger offline or stale (no OCPP message for more than 150 s), or CitrineOS data unreachable. `lastKnownState` keeps the last value |

### Commands

All start and stop calls pass one per-charger lock. A second call while one is unresolved gets `409`. A request with no
reply from CitrineOS is `uncertain`: it blocks new commands until evidence appears or the deadline passes, then ends as
`unconfirmed`. A refused connection or authentication failure means nothing was sent, so the command is `failed`
immediately. An `Idempotency-Key` replays the stored response for 10 minutes; the store is in memory and is not a
persistent exactly-once guarantee. The backend generates the OCPP `remoteStartId`, and `transactionId` is filled in only
when CitrineOS stores a transaction carrying that `remoteStartId`.

### De-duplication

Events are unique by `chargerId:transactionId:seqNo`. Identical duplicates are dropped and counted. Rows with the same
identity but different content keep the first row, are flagged `conflict:true` and are listed in
`duplicates.conflicts`. Meter rows are merged by timestamp and context. The WebSocket never emits the same event
identity twice.

### Orphaned transactions

A transaction that CitrineOS still flags active is orphaned if, after its last event, the charger reported the EVSE as
anything other than `Occupied` for more than 10 s. The status history is used, not only the latest row, so an orphan
stays detected after a new EV plugs in. Orphans are never shown as live, and `stop` returns `409`.

An orphaned transaction blocks a new start with the same token: CitrineOS answers `ConcurrentTx`, the charger ends the
new transaction at once (`DeAuthorized`, 0 kWh), and CitrineOS then closes the orphan itself. The backend warns on the
start response and reports the first attempt as `failed`, not `completed`.

### Charger freshness

CitrineOS's `isOnline` flag lags by about 110 s after a network cut. The backend reports `unknown` about 150 s after the
last OCPP message and exposes the freshness fields. It does not claim immediate disconnect detection.

### API

Errors look like `{"error":{"code","message","details?"}}`.

| Method and path | Purpose |
|---|---|
| `GET /health` | Backend liveness |
| `GET /chargers`, `GET /chargers/:chargerId` | Charger summary: `state`, `connector`, `freshness`, `upstreamReachable` |
| `GET /chargers/:chargerId/session` | `SessionView`: `state`, `stateReason`, `lastKnownState`, live `session`, `lastCompleted`, `command`, `lastCommand`, `warnings[]` |
| `POST /chargers/:chargerId/start` | Starts a session with the configured token. Optional `Idempotency-Key` header (or body `{"requestId"}`), 8 to 64 characters. `202` with `{requestId, remoteStartId, command, state:"starting", warnings[]}`. `409`: `invalid_state`, `command_in_progress`, `outcome_uncertain`. `502` `start_failed`. `503` `upstream_unavailable` |
| `POST /chargers/:chargerId/stop` | Stops the live session. `202`, or `409 no_live_session` |
| `GET /transactions?limit=20` | Newest first. Each has `csmsIsActive`, `assessment` (`live`, `ended`, `orphaned`), `energyKwh`, `everCharged`, `eventCount`, `duplicateRows`, `hasConflicts` |
| `GET /transactions/:transactionId` | Transaction, de-duplicated events and meter rows |
| `GET /diagnostics` | CitrineOS reachability, poll status, orphaned transactions, duplicate counts, warnings |
| `GET /ws` | WebSocket: `snapshot`, then `charger.updated`, `session.updated`, `command.updated`, `transaction.event`, `warning`. Messages are not replayed after a reconnect |

`command.phase` is `sending`, `awaiting_evidence`, `uncertain`, `confirmed`, `unconfirmed` or `failed`. Start waits up to
`START_TIMEOUT_S` (150 s), stop up to `STOP_TIMEOUT_S` (60 s).

## Mobile app (`mobile/`)

Feature-based layout. Routes are in `app/`; code is in `src/`.

- `src/transport/` has the `ChargingTransport` interface and two implementations: `cloud/` (REST and WebSocket against
  the backend) and `ble/` (`react-native-ble-plx` against the gateway).
- `src/features/charging/` holds the store (Zustand), pure decision rules (`rules.ts`), reconciliation, cloud
  synchronization, lifecycle handling and the screen components. `src/features/diagnostics/` holds the diagnostics screen.
- The transport is chosen explicitly (Cloud or Local Bluetooth) and never switches automatically. One shared operation
  record blocks a new request on either transport while one is unresolved.
- On the cloud transport, REST is authoritative and the WebSocket is only a change signal that triggers a coalesced REST
  refresh. A 5 s fallback poll covers a dead socket.
- Each logical command carries one idempotency key. There are no automatic retries. A request with no answer becomes
  "Result unknown", the app checks the real state, and the user may retry with the same key.
- Duration comes only from a verified start timestamp. Energy is exactly what the source reports; nothing is
  incremented locally. A transaction that CitrineOS closed by itself (no end time, no `Ended` event) is labelled
  "Closed by CSMS", not "Completed".
- Data from the backend and from BLE is validated at runtime before use.
- Conventions are in `mobile/CODING_GUIDELINES.md`.

## Gateway (`gateway/`)

Advertises the GATT service, serves the identity, accepts framed JSON commands and translates them into the EVerest MQTT
topics above. Status comes only from `session_info`, `powermeter` and `connection_status`. `START_CHARGING` publishes the
token and succeeds only if EVerest leaves `AuthRequired` within 7 s. `STOP_CHARGING` succeeds only when EVerest leaves
the active states. A refused token gives `NOT_AUTHORIZED`, inferred from EVerest's state because the MQTT API has no
explicit result. The gateway does not need the backend, CitrineOS or internet. The wire format is in
[BLE-PROTOCOL.md](BLE-PROTOCOL.md).

macOS requires the gateway to run as an app bundle launched through LaunchServices; a bare binary is killed at startup.
Its log is written to `~/Library/Logs/ChargeBridgeGateway.log`, because a log under `~/Desktop` fails with LaunchServices
error -10810.

## Security limitations

Nothing below is implemented.

- No BLE pairing or encryption. Any BLE central in range can read the status and send start or stop.
- No device or user authentication. `cp001` is a claimed identity. The Android peripheral address can be randomized, iOS
  never exposes it, and the gateway `instance` id changes per run.
- No replay protection and no rate limiting. Authorization is whatever EVerest's local list and cache say, for a fixed
  test token held by the gateway.
- The backend API has no authentication, and Hasura has no admin secret (local development stack). The development JWT
  endpoint means the backend does not work against a production CitrineOS.
- The release APK is signed with the debug keystore, and cleartext HTTP is enabled.
