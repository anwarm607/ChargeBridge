# ChargeBridge

ChargeBridge is an electric vehicle (EV) charging proof of concept. A driver can start, watch and stop a charge from a
mobile app through the cloud, or through a direct Bluetooth Low Energy (BLE) link to the charger when the phone has no
internet. A typical case is an underground car park with no mobile signal.

The software and the communication are real. The phone talks to the charger over a real BLE radio link. The charger talks
to the cloud over OCPP 2.0.1 (Open Charge Point Protocol, the standard protocol between chargers and their management
backend). The electrical hardware and the vehicle are **simulated**. No physical charger or car was used.

## Problem and solution

Many charging apps can only start a charge through the cloud: the app asks a backend, the backend asks the charging station
management system (CSMS), and the CSMS commands the charger. With no internet on the phone, that path is broken. This is a
problem of the cloud-dependent control path, not of every charger; many chargers also accept RFID cards or other local methods.

```mermaid
flowchart LR
    subgraph chargebridge["ChargeBridge"]
        direction LR
        B1["Mobile app"] -->|"Bluetooth LE"| B2["Charger-side<br/>token check"]
        B2 --> B3["Charging proceeds<br/>without internet"]
    end
    subgraph conventional["Cloud-only control"]
        direction LR
        A1["Mobile app"] -->|"no internet"| A2["Cloud charging service<br/>unreachable"]
        A2 -.-x A3["Charger<br/>cannot be started remotely"]
    end

    classDef app fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef fail fill:#fee2e2,stroke:#b91c1c,color:#0f172a
    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    classDef ok fill:#dcfce7,stroke:#15803d,color:#0f172a
    class A1,B1 app
    class A2,A3 fail
    class B2 local
    class B3 ok
    style conventional fill:none,stroke:#94a3b8
    style chargebridge fill:none,stroke:#94a3b8
```

The charger keeps all charging decisions. The app reaches it by one of two paths, chosen explicitly by the user: through the
cloud (app, backend, CitrineOS, charger over OCPP), or locally (app, BLE, a gateway acting as the charger's Bluetooth
interface, charger over MQTT, a lightweight publish/subscribe protocol). While offline, the charger checks the token against
its own local authorization list and cache, records the session in a persistent queue, and sends it to CitrineOS when the
connection returns.

**Capabilities**

- Start, monitor and stop charging through the cloud, with the state taken from CitrineOS records.
- Start, monitor and stop charging over BLE when neither the phone nor the charger can reach the cloud.
- Reopen the app during a session and recover the active session on either transport.
- Synchronization of offline sessions to CitrineOS when the charger reconnects, done by the charger's OCPP library.
- Rejection of unknown tokens offline, and of a BLE peripheral that claims the wrong charger identity.
- A diagnostics screen showing connectivity, data freshness, warnings and recent transactions.

## Screenshots

The phone screenshots are from a physical Android phone with USB attached, during connected development runs. They are not
from the fully disconnected offline test, which could not be captured. The last screenshot is from the iOS simulator.

| | |
|---|---|
| ![BLE connected](docs/screenshots/13-android-ble-connected.png) | ![Charging over BLE](docs/screenshots/14-android-ble-charging.png) |
| **Android, BLE connected.** The gateway was found and its charger identity verified. | **Android, charging over BLE.** Energy and power reported by EVerest; no OCPP transaction id is known locally. |
| ![Cloud charging](docs/screenshots/16-android-cloud-charging.png) | ![Orphan warning](docs/screenshots/10-orphan-warning.png) |
| **Android, cloud charging.** The OCPP transaction id comes from CitrineOS. | **iOS simulator, stale record.** A transaction left open by a charger restart is flagged, not shown as charging. |

## System architecture

```mermaid
flowchart TB
    App["React Native app<br/>cloud transport · BLE transport"]

    subgraph cloud["Cloud path"]
        Backend["ChargeBridge backend<br/>Fastify, TypeScript"]
        subgraph csms["CitrineOS (CSMS)"]
            Citrine["CitrineOS server<br/>REST command API"]
            Hasura["Hasura<br/>GraphQL read API"]
            Pg[("PostgreSQL<br/>shared data store")]
        end
    end

    subgraph charger["Charger"]
        Gateway["BLE gateway<br/>Swift, CoreBluetooth<br/>no charging logic"]
        Broker["MQTT broker"]
        EVerest["EVerest charging controller<br/>local authorization list and cache<br/>session lifecycle · meter readings"]
        Queue[("libocpp SQLite<br/>persistent event queue")]
    end

    subgraph sim["Simulated hardware"]
        Hw["Power electronics and meter<br/>YetiSimulator"]
        Car["Electric vehicle<br/>EvManager"]
    end

    App <-->|"REST + WebSocket"| Backend
    Backend -->|"REST commands"| Citrine
    Backend -->|"GraphQL reads"| Hasura
    Citrine <--> Pg
    Hasura --> Pg
    Citrine <-->|"OCPP 2.0.1"| EVerest
    App <-->|"BLE GATT: commands,<br/>responses, telemetry"| Gateway
    Gateway <-->|"MQTT publish / subscribe"| Broker
    Broker <-->|"MQTT: commands, telemetry"| EVerest
    EVerest --- Queue
    EVerest -.- Hw
    Hw -.- Car

    classDef app fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef cloud fill:#dbeafe,stroke:#1d4ed8,color:#0f172a
    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    classDef ctrl fill:#dcfce7,stroke:#15803d,color:#0f172a
    classDef sim fill:#f3f4f6,stroke:#6b7280,color:#0f172a,stroke-dasharray:5 3
    class App app
    class Backend,Citrine,Hasura,Pg cloud
    class Gateway,Broker local
    class EVerest,Queue ctrl
    class Hw,Car sim
    style cloud fill:none,stroke:#94a3b8
    style csms fill:none,stroke:#94a3b8
    style charger fill:none,stroke:#94a3b8
    style sim fill:none,stroke:#6b7280,stroke-dasharray:5 3
```

Both paths reach the same EVerest instance, so there is one charger and one charging controller. What each path *shows* can
briefly differ: cloud data lags behind the charger by backend polling and CitrineOS ingestion, and BLE data can be stale if
the link stalls. The app therefore trusts only fresh evidence from the path it is using.

| Component | Role |
|---|---|
| **CitrineOS** | Open-source CSMS. Holds the charger's OCPP connection and stores transactions, events and meter values. |
| **EVerest** | Open-source charger software and the only charging controller. Authorizes tokens, runs sessions and queues transactions while offline. Its OCPP client is **libocpp**. |
| **BLE gateway** | Stands in for the Bluetooth interface a physical charger would have. Forwards app commands to EVerest's MQTT API and reports EVerest's state back. |
| **Backend** | One small REST and WebSocket API over CitrineOS for the app. Cloud path only. |
| **Mobile app** | Operator app with both transports. Neither the app nor the gateway contains a charging engine. |

Detailed design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Online and offline charging

**Online.** The app asks the backend to start. The backend sends `RequestStartTransaction` through CitrineOS, and EVerest
authorizes the configured test token and starts charging once the vehicle is connected. A `202 Accepted` from the backend
means the request was accepted for processing; the outcome can still be pending or uncertain. The app shows *Charging* only
after CitrineOS has recorded a transaction that is charging.

**Offline.** The app connects to the gateway over BLE and checks the charger identity. Start sends the token to EVerest
through MQTT, EVerest checks it against its local list and cache, and the app shows *Charging* only after EVerest reports it.
Closing the app does not stop charging. The POC authenticates a configured test token, not drivers.

**Offline transaction synchronization** is done by EVerest's OCPP library, not by the app or by ChargeBridge code:

```mermaid
sequenceDiagram
    autonumber
    participant App as Mobile app
    participant GW as BLE gateway
    participant EV as EVerest
    participant Q as libocpp SQLite queue
    participant CS as CitrineOS

    rect rgba(29, 78, 216, 0.10)
    Note over EV,CS: Stage 1: connected
    CS->>EV: SendLocalList (authorized tokens)
    EV-->>CS: OCPP 2.0.1 messages delivered normally
    end

    rect rgba(15, 118, 110, 0.10)
    Note over App,CS: Stage 2: charger cannot reach CitrineOS
    EV--xCS: OCPP connection down
    App->>GW: START_CHARGING over BLE
    GW->>EV: token over MQTT
    EV->>EV: check local list and cache, start session
    EV->>Q: store TransactionEvent (offline, seqNo 0…n)
    App->>GW: STOP_CHARGING over BLE
    GW->>EV: stop over MQTT
    EV->>Q: store final TransactionEvent (Ended)
    end

    rect rgba(21, 128, 61, 0.10)
    Note over EV,CS: Stage 3: connection restored
    EV->>CS: replay queued events (original transaction id, seqNo, timestamps)
    CS-->>EV: acknowledgement per event
    EV->>Q: remove acknowledged events
    end
```

libocpp implements offline reporting of OCPP events with a persistent SQLite queue; SQLite is libocpp's choice, not an OCPP
requirement. The database sits on a Docker volume, so it also survives a restart of the charger container. In the verified
run CitrineOS ended up with one transaction and no duplicate events. Delivery is not guaranteed exactly-once: a
re-delivered event is stored again by CitrineOS as a duplicate row, which the backend removes when it reads (see
[docs/VERIFICATION.md](docs/VERIFICATION.md#duplicate-delivery)). Step-by-step sequences are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#charging-flows).

## Verified results

Two kinds of evidence exist, from different points in time.

**Automated checks** passed on the source as committed in `bc16754`. Later commits changed only documentation,
screenshots and removed one test fixture script.

| Check | Result |
|---|---|
| Mobile: TypeScript, ESLint, Prettier, unit tests | Pass, **48 tests** |
| Backend: TypeScript, ESLint, Prettier, unit tests | Pass, **12 tests** |
| Expo Doctor, backend build, gateway build | Pass |

**Runtime tests on real software with simulated hardware** were run during development. The full offline run came before the
final mobile refactoring. A shorter cloud and BLE check on the phone was repeated after it. None was repeated against the
final commit.

| Scenario | Result |
|---|---|
| BLE between a physical Android 15 phone and the macOS gateway | Discovery, connection, identity read, commands and notifications worked |
| Offline charging | Phone in airplane mode with Bluetooth re-enabled, Wi-Fi and data off, USB unplugged; charger cut off from CitrineOS. Charging started and stopped over BLE |
| Session recovery | App closed and reopened during charging; EVerest kept charging and the app showed the session again |
| Unknown token | Rejected offline; no session created |
| Wrong charger identity | A gateway advertising `cp999` was refused |
| Offline synchronization | **22** queued transaction events sent after reconnect; CitrineOS held **one** transaction, sequence numbers 0 to 21, **0.563 kWh** of simulated energy |
| Online charging | Through CitrineOS from the iOS simulator and the Android phone |

Evidence, gaps and upstream findings: [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Key engineering decisions

| Decision | Reason |
|---|---|
| One authoritative charging controller | EVerest decides authorization and session state on both paths. The app and gateway only send requests and show what EVerest reports. |
| Separate cloud and BLE transports behind one interface | Both implement `ChargingTransport`, so screens and rules do not depend on how the charger is reached. |
| Explicit transport selection | The app never switches transport on its own, and a command with an unknown outcome is never silently re-sent on the other one. |
| Business rules separate from UI | Eligibility, reconciliation and state mapping are pure TypeScript functions with unit tests. Buttons and the command runner call the same eligibility check. |
| State from evidence, not from commands | A successful start or stop response never changes the displayed state. Only CitrineOS records (cloud) or EVerest telemetry (BLE) do. |
| Careful handling of uncertain commands | A command with no usable answer is marked "result unknown" and settled only by newer data. Only cloud commands may be retried, with the same request id; BLE commands are never re-sent automatically. |
| Local authorization, not unrestricted offline charging | `OfflineTxForUnknownIdEnabled` is forced off. Offline, only tokens on the provisioned local list or in the charger's cache of earlier online authorizations are accepted. |
| Reuse libocpp's offline queue | Offline sessions are queued and replayed by libocpp instead of a custom sync engine. |
| BLE request correlation and serialized writes | Each command carries an id that its response echoes. Long messages are split into chunks, and chunks of two messages are never interleaved. |

## Technology stack and repository structure

| Part | Technology | Why |
|---|---|---|
| CSMS | CitrineOS 2.1.0 (Docker) | Open-source OCPP 2.0.1 CSMS with an existing EVerest integration |
| Charger | EVerest 2025.6 with libocpp (Docker) | Open-source charger stack with local authorization and offline transaction queueing |
| Backend | Node.js, Fastify, TypeScript, zod | Small typed facade over CitrineOS for the app |
| Mobile | Expo SDK 58, React Native, TypeScript, Expo Router, Zustand, `react-native-ble-plx` | One codebase; BLE through a development build |
| Gateway | Swift, CoreBluetooth | macOS can act as a BLE peripheral; no third-party dependencies |
| Runtime | Colima (Docker on macOS) | All containers on one Apple Silicon Mac |

| Path | Contents |
|---|---|
| [`infra/`](infra) | Start and stop scripts for CitrineOS and EVerest, plus the online and offline test scripts |
| [`server/`](server) | Backend, unit tests and integration scripts |
| [`mobile/`](mobile) | The Expo app with cloud and BLE transports, and unit tests |
| [`gateway/`](gateway) | The macOS BLE gateway |
| [`docs/`](docs) | Architecture, setup, BLE protocol, verification and screenshots |

`mobile/` and `server/` are independent npm packages; there is no workspace tooling.

## Quick start

Requires an Apple Silicon Mac with Colima (or another Docker runtime, not tested), Node.js 22 or newer and about 15 GB of
disk. Run each command from the repository root, in its own terminal.

```bash
./infra/up.sh                                      # CitrineOS and EVerest; first run downloads several GB
```

```bash
cd server && npm ci && npm run dev                 # backend on 127.0.0.1:4000
```

```bash
cd mobile && npm ci && npx expo start --ios        # app on the iOS simulator, cloud path
```

`./infra/online-tx.sh` and `./infra/offline-tx.sh` exercise the charger without the app. The BLE path needs the gateway and
an Android development build; see [docs/SETUP.md](docs/SETUP.md).

## Documentation

| Document | Read it to |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Understand the components, the mobile app structure, charging sequences, state rules and backend API |
| [docs/SETUP.md](docs/SETUP.md) | Run the system: infrastructure only, iOS simulator, Android cloud, or Android offline BLE |
| [docs/BLE-PROTOCOL.md](docs/BLE-PROTOCOL.md) | See the Bluetooth contract: GATT layout, framing, commands, errors, status format |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | Review what was tested, the recorded evidence and what was not verified |
| [gateway/README.md](gateway/README.md) | Build and run the macOS gateway |
| [mobile/CODING_GUIDELINES.md](mobile/CODING_GUIDELINES.md) | Follow the mobile code conventions |

## Known limitations

- The charger hardware and the vehicle are simulated.
- The POC does not authenticate drivers. EVerest authorizes one configured test token, `CB000001`, with one charger and one
  connector (EVSE, the charging outlet). There are no user accounts, payments or maps.
- BLE has no pairing, encryption or device authentication. Any BLE device in range can read the status and send start or
  stop. The identity check guards against connecting to the wrong charger, not against an attacker.
- The backend API has no authentication. It binds to `127.0.0.1` by default; an explicit LAN mode exists for testing with a
  phone on a trusted network. It uses CitrineOS's development token endpoint, so it targets a local development stack.
- A session started offline has no OCPP transaction id on the phone, and the phone does not learn it later.
- If the charger restarts during a session, the transaction stays open in CitrineOS. The backend flags it as orphaned.
- Cloud updates reach the app through backend polling every 2 s, not through events pushed by CitrineOS.
- Tested on one Android phone. BLE on a physical iPhone has not been verified.
- Long offline periods, power loss during a write and several offline sessions in one outage were not tested.

## Third-party attribution

`infra/everest/Dockerfile`, `infra/everest/start.sh` and `infra/everest/docker-compose.yml` are derived from
[citrineos-core](https://github.com/citrineos/citrineos-core) v2.1.0 (`apps/ocpp-server/everest/`), licensed under
Apache-2.0. `start.sh` keeps its original SPDX header, and `docker-compose.yml` records its derivation. CitrineOS, EVerest
and the other upstream components keep their own licenses. The development credentials (`citrine`, `guest`) come from the
upstream compose file and are for local use only.
