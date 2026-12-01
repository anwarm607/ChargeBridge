# Architecture

This document explains how ChargeBridge is built and why. The system overview diagram is in the
[README](../README.md#system-architecture); this document goes one level deeper. Setup is in [SETUP.md](SETUP.md), the
Bluetooth contract in [BLE-PROTOCOL.md](BLE-PROTOCOL.md) and test evidence in [VERIFICATION.md](VERIFICATION.md).

Diagram colors: blue for cloud communication, teal for Bluetooth and local communication, green for the charging
controller and confirmed charging, amber for pending or uncertain states, red for failures, dashed grey for simulated parts.

## Components

| Component | Responsibility | Real or simulated |
|---|---|---|
| React Native app (`mobile/`) | Operator UI. Chooses a transport, sends start and stop requests, and shows the state reported by CitrineOS or EVerest. Holds no charging logic. | Real |
| Fastify backend (`server/`) | Facade over CitrineOS for the app. Sends commands, derives a session state from CitrineOS records, de-duplicates events, detects orphaned transactions, and pushes change notifications over WebSocket. Cloud path only. | Real |
| CitrineOS | The CSMS (charging station management system). Terminates the charger's OCPP 2.0.1 WebSocket, stores stations, transactions, events and meter values in Postgres, and exposes a REST command API. | Real |
| Hasura GraphQL | Ships with CitrineOS and exposes its Postgres data as GraphQL. The backend uses it for all reads. | Real |
| EVerest | The charger software and the only charging controller: authorization, session lifecycle, meter readings and safety logic. | Real |
| libocpp | EVerest's OCPP client. Keeps the local authorization list, the authorization cache and the persistent queue of transaction events in SQLite. | Real |
| MQTT broker | Carries EVerest's local API (`everest_api/...`). The gateway uses it; the backend does not. | Real |
| BLE gateway (`gateway/`) | Swift and CoreBluetooth on macOS. Plays the role of a charger's Bluetooth interface: advertises a GATT service, forwards commands to MQTT and reports EVerest's state. Holds no charging logic. | Real software, real BLE radio |
| `YetiSimulator`, `EvManager` | EVerest's simulated power board, meter and vehicle. | **Simulated** |

Where the processes run (Mac, Docker VM, phone) is shown in [SETUP.md](SETUP.md#where-things-run).

### Why each protocol is used

| Link | Protocol | Reason |
|---|---|---|
| App to backend | REST and WebSocket | REST gives the app one simple, validated request/response API. The WebSocket tells the app that something changed so it can fetch fresh state at once. |
| Backend to CitrineOS | REST for commands, GraphQL for reads | CitrineOS's REST API sends commands but has no list or lookup endpoints for transactions, events or meter values. Hasura is the read path CitrineOS's own operator UI uses. |
| CitrineOS to EVerest | OCPP 2.0.1 over WebSocket | The standard charger-to-CSMS protocol. |
| App to gateway | BLE GATT | Works with no network at all, and phones support it everywhere. |
| Gateway to EVerest | MQTT | EVerest's own local API. |

## Mobile app

### Structure

The app is organized by feature. It is not strict Clean Architecture; it keeps a few clear dependency rules.

```mermaid
flowchart TB
    subgraph presentation["Presentation"]
        Screens["Expo Router screens<br/>Charger · Session · Diagnostics"]
        Hooks["Screen hooks<br/>useChargerScreen · useSessionScreen<br/>useDiagnosticsScreen"]
        Components["Feature components<br/>and shared UI primitives"]
    end

    Orch["Orchestration: features/charging<br/>commands.ts · reconciliation.ts<br/>cloudSync.ts · bleLink.ts · lifecycle.ts"]
    Rules["Business rules, pure TypeScript<br/>rules.ts · pollPolicy.ts · activeView.ts<br/>sessionMapping.ts · classifyTransaction.ts"]
    Store[("Zustand store<br/>store.ts")]

    subgraph transport["Transport"]
        Interface["ChargingTransport interface"]
        Cloud["CloudTransport<br/>REST · WebSocket<br/>payload validation"]
        Ble["BleTransport<br/>discovery · GattChannel · framing<br/>reconnect · payload validation"]
    end

    Screens --> Hooks
    Screens --> Components
    Hooks -->|"user actions"| Orch
    Hooks -->|"button eligibility"| Rules
    Hooks -->|"selectors"| Store
    Orch -->|"same eligibility check,<br/>reconciliation"| Rules
    Orch -->|"state updates"| Store
    Orch -->|"start · stop · status · subscribe"| Interface
    Cloud -. implements .-> Interface
    Ble -. implements .-> Interface

    classDef ui fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef orch fill:#e2e8f0,stroke:#475569,color:#0f172a
    classDef pure fill:#dcfce7,stroke:#15803d,color:#0f172a
    classDef cloud fill:#dbeafe,stroke:#1d4ed8,color:#0f172a
    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    class Screens,Components,Hooks ui
    class Orch orch
    class Rules,Store pure
    class Interface,Cloud cloud
    class Ble local
    style presentation fill:none,stroke:#94a3b8
    style transport fill:none,stroke:#94a3b8
```

The diagram shows logical responsibilities and the primary dependencies, not every import. Arrows point from the module that
depends to the module it uses. Screens reach the store and the orchestration only through screen hooks and never import a
transport. The orchestration modules import the concrete transports and use them through the `ChargingTransport` interface. The business rules import nothing from React, Zustand, Expo or the BLE library,
which is why they can be unit-tested without a device. Orchestration modules also call each other: `commands.ts` and the two
sync modules hand uncertain commands to `reconciliation.ts`, and `lifecycle.ts` starts and pauses `cloudSync.ts` and
`bleLink.ts`.

- **Same rules at both boundaries.** `checkStartEligibility` and `checkStopEligibility` decide whether a button is enabled
  and are called again inside `runCommand`. A disabled button is never the only protection, and the in-flight operation is
  registered synchronously, so two quick taps cannot both send a command.
- **One operation at a time across transports.** The store holds a single operation record. While it is unresolved, the
  other transport cannot send a new command either.
- **Request identity.** Each logical command gets one request id. For the cloud it is sent as `Idempotency-Key`; for BLE it
  is the command `id`.
- **Uncertain commands.** A request with no usable answer becomes "Result unknown" and is settled only by data observed
  after it was sent (flowchart below). Only an uncertain cloud command may be retried, with the same request id; the BLE
  gateway does not de-duplicate, so BLE retry is disabled. Only a definitely failed command can be dismissed.
- **Payload validation.** REST responses from the backend are validated at runtime (`cloud/validation.ts`), and so are the
  BLE identity, response and status payloads (`ble/protocol.ts`). WebSocket frames are only parsed with `JSON.parse` and a
  TypeScript type assertion, with no schema check. That is acceptable because a frame is just a change signal: a malformed
  one is ignored, and the REST refresh that follows is validated.
- **Lifecycle.** In the background the app closes the WebSocket and pauses cloud polling. On return it resumes both and asks
  the BLE transport to reconnect if needed. The cloud fallback poll runs every 5 s (every 30 s while Bluetooth is the
  selected transport) and backs off up to 60 s after failures. HTTP requests time out after 10 s.
- **Freshness.** The BLE link state and the age of EVerest's data are tracked separately: a live link can still carry old
  telemetry. When the link drops, the BLE observation is cleared and the state stays unknown until a new status arrives.

### Command outcomes

A command outcome is tracked separately from the charger state. This is what the app does with a start or stop request:

```mermaid
flowchart TB
    Req["Start or stop requested<br/>only if the same eligibility check as the button allows it"] --> Send["Send on the selected transport<br/>in-flight operation recorded"]
    Send --> Resp{"Answer?"}
    Resp -->|"accepted: cloud 202, BLE ok"| Await["Accepted, awaiting evidence<br/>state unchanged"]
    Resp -->|"definite rejection:<br/>HTTP error, BLE error code"| Failed["Command failed<br/>may be dismissed"]
    Resp -->|"no usable answer: timeout,<br/>network error, link lost"| Unknown["Result unknown<br/>never resent automatically"]
    Unknown --> Observe["Observe fresh state<br/>only data newer than the request counts"]
    Observe -->|"not enough evidence"| Unknown
    Observe -->|"BLE: fresh telemetry 15 s or more after<br/>the request still shows no effect"| Failed
    Observe -->|"effect visible, or the backend<br/>reports this request id"| Confirmed
    Await --> Confirmed["Charging or session end confirmed<br/>by the charger or CitrineOS"]

    classDef neutral fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef pending fill:#fef3c7,stroke:#b45309,color:#0f172a
    classDef fail fill:#fee2e2,stroke:#b91c1c,color:#0f172a
    classDef ok fill:#dcfce7,stroke:#15803d,color:#0f172a
    class Req,Send,Resp,Observe neutral
    class Await,Unknown pending
    class Failed fail
    class Confirmed ok
```

Timeouts: HTTP requests time out after 10 s, BLE start and stop after 15 s. A `202` from the backend is not a final answer
either: the backend keeps the command in `awaiting_evidence` for up to 150 s (start) or 60 s (stop), then reports it
`unconfirmed`. On the cloud transport an uncertain command is settled only when a backend response carries the same request
id, which shows the backend has the command and now owns its outcome. A timeout alone never shows whether charging started.

Conventions are in [mobile/CODING_GUIDELINES.md](../mobile/CODING_GUIDELINES.md).

## Charging flows

### Online start and stop

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant App as Mobile app
    participant BE as Backend
    participant CS as CitrineOS
    participant EV as EVerest

    User->>App: Start charging
    App->>BE: POST /chargers/cp001/start (Idempotency-Key)
    BE->>CS: REST requestStartTransaction (remoteStartId)
    CS->>EV: OCPP RequestStartTransaction
    EV-->>CS: Accepted
    BE-->>App: 202, state "starting", command awaiting evidence
    EV->>CS: Authorize (token)
    CS-->>EV: Accepted
    Note over EV: Vehicle plugged in, power path closed
    EV->>CS: TransactionEvent Started, then Updated (Charging)
    loop every 2 s (1 s while a command is pending)
        BE->>CS: GraphQL: transactions, events, meter values, connector status
    end
    BE-->>App: WebSocket change notification
    App->>BE: GET /chargers/cp001/session
    BE-->>App: state "charging", transaction id, meter
    App-->>User: Charging, energy and power

    User->>App: Stop charging
    App->>BE: POST /chargers/cp001/stop
    BE->>CS: REST requestStopTransaction
    CS->>EV: OCPP RequestStopTransaction
    EV-->>CS: Accepted
    EV->>EV: end the transaction
    EV->>CS: TransactionEvent Ended
    Note over CS: Event stored in PostgreSQL
    loop polling continues
        BE->>CS: GraphQL: transactions, events
    end
    BE-->>App: WebSocket change notification
    App->>BE: GET /chargers/cp001/session
    BE-->>App: state "completed"
```

The `202` reply to the start request means the backend accepted the command for processing and forwarded it. It does not
confirm charging. CitrineOS never pushes transaction changes to the backend: the backend finds them by polling, and its
WebSocket message is a change notification built from that polling. The backend reports `charging` only after CitrineOS has a
transaction carrying the backend's `remoteStartId` with `chargingState=Charging`. Meter values reach CitrineOS every 10 s
while charging (see the infrastructure changes below).

### Offline start and stop over BLE

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant App as Mobile app
    participant GW as BLE gateway
    participant MQ as MQTT broker
    participant EV as EVerest
    participant Q as libocpp queue

    App->>GW: Scan for the ChargeBridge service UUID
    App->>GW: Connect, request MTU 247, discover services
    App->>GW: Read Identity
    GW-->>App: chargerId cp001, protocol 1
    Note over App: Accept only cp001 with protocol 1
    App->>GW: Subscribe to Response and Status

    User->>App: Start charging
    App->>GW: START_CHARGING (request id)
    GW->>MQ: publish token to dummy_token_provider/cmd/provide
    MQ->>EV: token
    EV->>EV: check local list and cache
    EV-->>MQ: session_info AuthRequired → Preparing
    MQ-->>GW: session_info (subscribed)
    GW-->>App: Response ok (token accepted), same request id
    EV-->>MQ: session_info Charging
    MQ-->>GW: session_info
    GW-->>App: Status notification: phase charging
    EV->>Q: TransactionEvent Started, Updated (offline)
    loop on change and at least every 2 s
        EV-->>MQ: session_info, powermeter
        MQ-->>GW: telemetry
        GW-->>App: Status: energy, power, duration
    end

    User->>App: Stop charging
    App->>GW: STOP_CHARGING (request id)
    GW->>MQ: publish evse_manager_1/cmd/stop_charging
    MQ->>EV: stop
    EV-->>MQ: session_info FinishedEVSE
    MQ-->>GW: session_info
    GW-->>App: Response ok, then Status: phase ended
    EV->>Q: TransactionEvent Ended (offline)
```

Commands travel app, gateway, MQTT broker, EVerest; telemetry travels back the same way. The gateway publishes and
subscribes; EVerest decides. A start reply is `ok` only if EVerest leaves `AuthRequired` within 7 s, which shows the token was
accepted, not that charging has begun. A stop reply is `ok` only if EVerest leaves the active states within 8 s. The app
shows charging only when a status with phase `charging` arrives. When the connection to CitrineOS returns, libocpp replays the queue (see the
[README](../README.md#online-and-offline-charging)).

### Session recovery after the app closes or the BLE link drops

```mermaid
sequenceDiagram
    autonumber
    participant App as Mobile app
    participant GW as BLE gateway
    participant EV as EVerest

    Note over EV: Charging
    App--xGW: App closed or link lost
    GW->>GW: Log unsubscribe, keep MQTT link
    Note over EV: Keeps charging, unaffected
    App->>App: Clear BLE observation, state unknown
    App->>GW: Reconnect (1, 2, 4, 8 s backoff, or on next launch)
    App->>GW: Read Identity and verify cp001, protocol 1
    App->>GW: GET_ACTIVE_SESSION
    GW-->>App: Snapshot from session_info: Charging, energy, duration
    Note over App: UI shows the session from the snapshot
```

Charging belongs to EVerest, so closing the app changes nothing on the charger. The app trusts nothing it held before the
disconnect; it shows the session again only from the fresh snapshot. Recovery across a restart of the charger itself was not
verified, and EVerest does not resume a session across its own restart (see [orphaned transactions](#orphaned-transactions)).

### Charging lifecycle (illustrative)

The backend and the app do not run a state machine. They derive a state from evidence each time new data arrives. The
diagram shows the usual order of those derived states of the charger. How a command ended (rejected, accepted, unknown) is a
separate record; see [command outcomes](#command-outcomes).

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Available
    Available --> Preparing: vehicle plugged in
    Preparing --> Starting: start sent
    Starting --> Charging: charging reported
    Charging --> Stopping: stop sent
    Stopping --> Completed: transaction ended
    Completed --> Available: vehicle unplugged
    Completed --> Starting: new start

    classDef ok fill:#dcfce7,stroke:#15803d,color:#0f172a
    classDef pending fill:#fef3c7,stroke:#b45309,color:#0f172a
    class Charging,Completed ok
    class Starting,Stopping pending
```

`Starting` and `Stopping` mean a command is pending or a transaction has not yet reached the next state. They do not
say how the command ended: if it was rejected or its outcome stays unknown, the state follows whatever the data shows next,
and a timeout alone never proves that charging did or did not start.

States outside the main path:

- **Faulted**: the connector reports `Faulted` or `Unavailable` (cloud), or EVerest reports a fault (BLE).
- **Unknown**: the data is missing or too old (charger stale or offline, CitrineOS unreachable, or no fresh BLE status). The
  last known state is shown separately and does not drive decisions.
- **Paused** (BLE only): EVerest reports `ChargingPausedEV`. The session stays open, so a second start is blocked.

### State derivation (cloud)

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

On BLE, the gateway maps EVerest's `session_info.state` to a phase (see [BLE-PROTOCOL.md](BLE-PROTOCOL.md#status-snapshot))
and the app maps that phase to the same states.

## Backend

```mermaid
flowchart TB
    App["Mobile app"]

    subgraph backend["Fastify backend"]
        Routes["Routes<br/>REST · WebSocket"]
        Cmd["Command handling<br/>per-charger lock · deadlines<br/>idempotency, in memory"]
        Norm["Normalization<br/>event de-duplication · meter merge<br/>orphan detection · state derivation"]
        Poll["Polling loop<br/>2 s, 1 s while a command is pending"]
    end

    subgraph csms["CitrineOS"]
        RestApi["REST command API"]
        Gql["Hasura GraphQL"]
    end

    App <-->|"REST requests ·<br/>WebSocket change notifications"| Routes
    Routes --> Cmd
    Routes --> Norm
    Cmd -->|"requestStartTransaction<br/>requestStopTransaction"| RestApi
    Poll -->|"GraphQL queries"| Gql
    Poll --> Norm
    Norm -->|"evidence settles commands"| Cmd

    classDef app fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef cloud fill:#dbeafe,stroke:#1d4ed8,color:#0f172a
    classDef ctrl fill:#dcfce7,stroke:#15803d,color:#0f172a
    class App app
    class Routes,Cmd,Poll,RestApi,Gql cloud
    class Norm ctrl
    style backend fill:none,stroke:#94a3b8
    style csms fill:none,stroke:#94a3b8
```

One shared loop polls CitrineOS no matter how many clients are connected, normalizes the data and broadcasts what changed.
WebSocket messages therefore come from backend polling (`source:"poll"` on every message). They are change notifications,
not a stream of OCPP events, and they are not replayed after a reconnect; the app fetches fresh state over REST when it
receives one. CitrineOS has a webhook subscription API, but using it would require CitrineOS inside the Docker VM to reach
the backend, which conflicts with binding everything to loopback.

The app uses a small REST API instead of GraphQL because it needs a few derived views (session state, warnings), not raw
CSMS tables, and because the CitrineOS development token and Hasura must stay inside the backend. The token is cached,
renewed before expiry and never returned by any route.

### Commands and uncertainty

All start and stop calls pass one per-charger lock. A second call while one is unresolved gets `409`. A request with no reply
from CitrineOS is `uncertain`: it blocks new commands until evidence appears or the deadline passes (start 150 s, stop 60 s),
then ends as `unconfirmed`. A refused connection or authentication failure means nothing was sent, so the command is `failed`
immediately.

An `Idempotency-Key` replays the stored response for 10 minutes. The store is in memory, so a backend restart loses it; it
is protection against repeated requests, not a persistent exactly-once guarantee. The backend generates the OCPP
`remoteStartId` and fills in `transactionId` only when CitrineOS stores a transaction carrying that `remoteStartId`.

### Event de-duplication

CitrineOS keys a transaction on `transactionId` but does not de-duplicate events by (`transactionId`, `seqNo`); a test that
re-sent events stored them twice (see [VERIFICATION.md](VERIFICATION.md#offline-charging-through-the-local-mqtt-api)). The
backend therefore de-duplicates when it reads. Events are unique by `chargerId:transactionId:seqNo`. Identical duplicates are
dropped and counted. Rows with the same identity but different content keep the first row, are flagged `conflict:true` and
listed in `duplicates.conflicts`. Meter rows are merged by timestamp and context, and flagged only when two values for the
same measurand disagree. The WebSocket never emits the same event identity twice.

### Orphaned transactions

If the charger restarts during a session, EVerest neither resumes nor closes it, and CitrineOS keeps the transaction marked
active. A transaction that CitrineOS still flags active is treated as orphaned if, after its last event, the charger reported
the connector as anything other than `Occupied` for more than 10 s. The status history is used, not only the latest row, so
the orphan stays detected after a new vehicle plugs in. Orphans are never shown as live, and `stop` returns `409`.

An orphan blocks a new start with the same token: CitrineOS answers `ConcurrentTx`, the charger ends the new transaction at
once (`DeAuthorized`, 0 kWh), and CitrineOS then closes the orphan itself. The backend warns on the start response and reports
that attempt as `failed`, not `completed`. A transaction closed this way has no end time and no `Ended` event; the app labels
it "Closed by CSMS".

### Charger freshness

CitrineOS's `isOnline` flag stayed true for about 110 s after the network was cut. The backend reports `unknown` 150 s after
the last OCPP message and exposes the freshness fields. It does not claim immediate disconnect detection.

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
| `GET /ws` | WebSocket: `snapshot`, then `charger.updated`, `session.updated`, `command.updated`, `transaction.event`, `warning` |

`command.phase` is `sending`, `awaiting_evidence`, `uncertain`, `confirmed`, `unconfirmed` or `failed`.

## Charger

### Offline authorization

`OfflineTxForUnknownIdEnabled` is forced to `false`, so an unknown token is never accepted offline. Two sources can
authorize a token while the charger is offline:

| | Local Authorization List | Authorization Cache |
|---|---|---|
| Filled by | The CSMS, deliberately (`SendLocalList`) | The charger, from earlier online `Authorize` answers |
| Offline use | Yes, the intended allow-list | Also used (`LocalAuthorizeOffline`) |
| Operator control | Yes, versioned | No: entries appear as a side effect of online use and expire |
| Cleared by | `SendLocalList` (Full) | `ClearCache` |

So a token that was accepted online earlier can still work offline even if it is not on the list. The EVerest image ships
with two pre-seeded cache entries (demo tokens); they were removed with `ClearCache`.

Settings read from the live charger: `AuthCtrlr.LocalAuthorizeOffline=true`, `LocalPreAuthorize=true`,
`OfflineTxForUnknownIdEnabled=false`, `AuthCacheCtrlr.Enabled=true`, `LocalAuthListCtrlr.Enabled=true`,
`TxCtrlr.TxStartPoint=PowerPathClosed`.

### Offline persistence and synchronization

libocpp keeps one SQLite file, `/tmp/ocpp201/cp.db`, with `TRANSACTION_QUEUE`, `NORMAL_QUEUE`, `AUTH_LIST`,
`AUTH_LIST_VERSION`, `AUTH_CACHE`, `METER_VALUES` and `AVAILABILITY`. It lives on the Docker volume `everest_ocpp201-data`.
While CitrineOS is unreachable, EVerest queues `TransactionEvent` messages with `offline=true` and increasing `seqNo`. On
reconnect libocpp sends them with their original message ids and event times and deletes each one after it is acknowledged.
The device model databases are not persisted; they are rebuilt from the image and the `start.sh` patches on every start.

Not tested: long offline periods, queue-size limits, power loss during a write, clock drift, and several offline sessions in
one outage.

### EVerest local MQTT interface

Broker on `127.0.0.1:1883`, no authentication. State topics publish about once per second and are not retained.

| Purpose | Topic | Payload |
|---|---|---|
| Connected EVSEs | sub `everest_api/connectors` | `["evse_manager_1","evse_manager_2"]` (only `evse_manager_1` is used) |
| Session state | sub `everest_api/evse_manager_1/var/session_info` | JSON with `state` (`Unplugged`, `AuthRequired`, `Preparing`, `Charging`, `ChargingPausedEV`, `ChargingPausedEVSE`, `FinishedEVSE`), `charged_energy_wh`, `charging_duration_s`, `latest_total_w` |
| Meter | sub `everest_api/evse_manager_1/var/powermeter` | JSON with `energy_Wh_import`, `power_W`, `voltage_V`, `current_A` |
| OCPP link | sub `everest_api/ocpp/var/connection_status` | Plain text `connected`, `disconnected` or `unknown` (briefly after boot) |
| Authorize | pub `everest_api/dummy_token_provider/cmd/provide` | `{"id_token":{"value":"CB000001","type":"ISO14443"},"authorization_type":"RFID","connectors":[1]}`. A test-only provider module. `prevalidated` must not be set |
| Start | none | There is no start command. Start means the vehicle is plugged in (`AuthRequired`) and an accepted token follows; the state then goes `Preparing`, then `Charging` |
| Stop | pub `everest_api/evse_manager_1/cmd/stop_charging` | Empty payload. The transaction ends with `stoppedReason=Local` |
| Simulated EV | pub `everest_external/nodered/1/carsim/cmd/modify_charging_session` | `iec_wait_pwr_ready;sleep 3600` (plug in), `draw_power_regulated 16,3;sleep 3600` (charge), `unplug`. Test only |

The MQTT API exposes no transaction id and no token for the active session, so a session started offline has no OCPP
transaction id on the phone. After `stop_charging` the state goes `FinishedEVSE` and then stays `ChargingPausedEVSE`. Before a
new session starts, EVerest still reports the previous session's energy.

### Infrastructure changes against upstream

`infra/everest/Dockerfile`, `start.sh` and `docker-compose.yml` are derived from `citrineos-core` v2.1.0
(`apps/ocpp-server/everest/`, Apache-2.0). Changes:

1. **OCPP 2.0.1 only.** Setting `OCPP_VERSION=2.0.1` alone was not enough: libocpp still offered `ocpp2.1,ocpp2.0.1` and
   CitrineOS chose 2.1. `start.sh` limits `SupportedOcppVersions` to `ocpp2.0.1`.
2. **`OfflineTxForUnknownIdEnabled=false`.** The demo device model ships with `true`, which would allow unrestricted offline
   charging.
3. **Meter reporting every 10 s.** `SampledDataCtrlr.TxUpdatedInterval` is patched from the default 120 s to 10 s
   (`TX_UPDATED_INTERVAL_S`). Only the reporting cadence changes.
4. **Networking.** The charger joins the `citrineos` Docker network and connects to `ws://citrine:8081/cp001`, because host
   ports are bound to loopback. Images run natively on arm64.
5. **Persistence.** The volume `everest_ocpp201-data` is mounted at `/tmp/ocpp201`.

Pinned images: `ghcr.io/citrineos/citrineos-server:v2.1.0`, `postgis/postgis:16-3.5` (amd64 only, runs under Rosetta),
`rabbitmq:3.13-management`, `hasura/graphql-engine:v2.40.3.cli-migrations-v3`, and the EVerest manager, MQTT and Node-RED
images at `2025.6.1-dt-esdp` (everest-core 2025.6.0, libocpp v0.28.0). That EVerest tag is the one CitrineOS's own
integration pins.

## Design rules

- EVerest is the only charging controller. There is no custom charging engine in the app, backend or gateway.
- Online charging goes through CitrineOS and OCPP only.
- Offline charging uses local communication and OCPP local authorization. Unrestricted offline authorization is never
  enabled.
- BLE is a transport. The gateway forwards to MQTT and never decides charging.
- Transaction persistence and reconnect synchronization reuse EVerest and libocpp.
- Charger safety mechanisms are not bypassed.
- A command being accepted never means charging.
- Infrastructure ports bind to `127.0.0.1`. The backend also binds to loopback unless it is started in its explicit LAN mode
  (`npm run dev:lan`).

## Security limitations

None of the following is implemented.

- No BLE pairing or encryption. Any BLE device in range can read the status and send start or stop.
- No device or user authentication. The identity check rejects the wrong charger but does not prove who a peripheral is.
- No replay protection or rate limiting on BLE. Authorization is whatever EVerest's local list and cache allow, for a fixed
  test token held by the gateway.
- The backend API has no authentication, and Hasura has no admin secret (local development stack). The development token
  endpoint means the backend does not work against a production CitrineOS.
- The Android release build is signed with the debug keystore, and cleartext HTTP is enabled.
