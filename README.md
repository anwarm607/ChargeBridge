# ChargeBridge

ChargeBridge is an EV charging prototype that keeps working when the network does not. A driver in a basement car park
has no mobile data, so the usual cloud-controlled charger cannot be started. ChargeBridge starts, monitors and stops a
charge over Bluetooth Low Energy (BLE) with a local authorization list, and the charger synchronizes the finished
session to the cloud once connectivity returns.

The charger is the EVerest software stack, connected to the CitrineOS charging station management system over
OCPP 2.0.1. The BLE link, the OCPP link and the software are real. The electrical hardware and the vehicle are
**simulated** (EVerest `YetiSimulator` and `EvManager`). No real charger or car was used.

## Capabilities

- Online charging through CitrineOS: start, monitor and stop from the app, with the state taken from CitrineOS records.
- Offline charging over BLE to a macOS gateway, authorized by the charger's local authorization list.
- Session recovery: reopening the app finds the active session again, online or over BLE.
- Exactly-once synchronization: a session charged offline reaches CitrineOS with its original events after reconnect.
- A diagnostics screen that shows connectivity, data freshness, warnings and recent transactions.
- Detection of stale CitrineOS transactions left open by a charger restart.

## Architecture

```
 Online                                   Offline

 Mobile app                               Mobile app
    │ REST + WebSocket                       │ BLE (GATT)
    ▼                                        ▼
 Backend (Fastify)                        macOS gateway (CoreBluetooth)
    │ REST (commands)                        │ MQTT (everest_api/...)
    │ GraphQL (reads)                        ▼
    ▼                                     EVerest ──── OCPP 2.0.1 ────► CitrineOS
 CitrineOS ◄──── OCPP 2.0.1 ──── EVerest   (queues transactions while offline,
                                            replays them on reconnect)
```

- **CitrineOS** is the cloud side. It receives the charger's OCPP connection, stores transactions, events and meter
  values, and offers the REST and GraphQL APIs the backend uses.
- **EVerest** is the charger and the only charging controller. It authorizes tokens, runs the session, persists
  transactions and queues them while it cannot reach CitrineOS.
- **The macOS gateway** is a Bluetooth peripheral. It translates the app's BLE commands into EVerest's local MQTT API and
  reports EVerest's state back. It contains no charging logic.

More detail is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Flows

**Online.** The app calls the backend, which sends `RequestStartTransaction` through CitrineOS. CitrineOS sends it to
EVerest over OCPP, and EVerest authorizes the token and starts charging when the vehicle is connected. The backend reads
the resulting transaction from CitrineOS and reports `charging` only when the transaction shows it. Stop works the same
way with `RequestStopTransaction`.

**Offline over BLE.** The phone scans for the gateway's service, connects, and verifies the charger identity. Start sends
the local token through the gateway to EVerest's MQTT API. EVerest checks it against the local authorization list and the
authorization cache, and the app shows `Charging` only once EVerest reports it. Closing the app or losing the BLE link
does not stop charging; on reconnect the app asks for the active session and shows it again. The wire protocol is in
[docs/BLE-PROTOCOL.md](docs/BLE-PROTOCOL.md).

**Offline transaction synchronization.** While the charger cannot reach CitrineOS, libocpp stores each
`TransactionEvent` in a local SQLite queue with `offline=true` and an increasing sequence number. When the connection
returns, it sends them with their original ids and timestamps, and CitrineOS records one transaction. ChargeBridge adds
nothing to this path. It also does not enable unrestricted offline authorization: an unknown token is rejected.

## Stack and reasons

| Part | Technology | Why |
|---|---|---|
| CSMS | CitrineOS 2.1.0 (Docker) | Open-source OCPP 2.0.1 CSMS with an upstream EVerest integration |
| Charger | EVerest SIL 2025.6.1 | Open-source charger stack with libocpp, local authorization and transaction persistence |
| Backend | Node.js, Fastify, TypeScript | Thin facade that gives the app one API over CitrineOS |
| Mobile | Expo SDK 58, React Native, TypeScript, Expo Router, Zustand | One codebase; `react-native-ble-plx` for BLE in a development build |
| Gateway | Swift, CoreBluetooth | macOS can act as a BLE peripheral; no dependencies |

## Repository layout

| Path | Contents |
|---|---|
| `infra/` | Scripts and compose files for CitrineOS and the EVerest simulator, plus the online and offline test scripts |
| `server/` | Backend (cloud transport only), its unit tests and integration scripts |
| `mobile/` | The Expo app with its cloud and BLE transports and unit tests |
| `gateway/` | The macOS BLE gateway |
| `docs/` | Setup, architecture, BLE protocol, verification record and screenshots |

`mobile/` and `server/` are independent packages with no workspace tooling.

## Getting started

Full instructions are in [docs/SETUP.md](docs/SETUP.md). The short version, on an Apple Silicon Mac with Docker or
Colima:

```bash
./infra/up.sh
```

```bash
cd server && npm install && npm run dev
```

```bash
cd mobile && npm install && npx expo start --ios
```

`./infra/online-tx.sh` runs one online session without the app, and `./infra/offline-tx.sh` runs one offline cycle. The
Bluetooth path needs the gateway (`./gateway/build.sh && ./gateway/run.sh`) and an Android development build.

## Screenshots

| | |
|---|---|
| ![BLE connected](docs/screenshots/13-android-ble-connected.png) | ![Charging over BLE](docs/screenshots/14-android-ble-charging.png) |
| Android phone: BLE connected, identity verified | Android phone: charging over BLE |
| ![Cloud charging](docs/screenshots/16-android-cloud-charging.png) | ![Orphan warning](docs/screenshots/10-orphan-warning.png) |
| Android phone: cloud charging | iOS simulator: stale CitrineOS record warning |

The full list is in [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Testing and verified functionality

`npm run check` in `server/` and `mobile/` runs the type check, ESLint, the Prettier check and the unit tests (12 and 48
tests). The integration scripts need the running stack.

Verified on this setup: online charging through CitrineOS; the backend and the app on the iOS simulator; offline charging
over BLE from a physical Android phone with airplane mode on and no USB; session recovery after closing the app; rejection
of an unknown token and of a wrong charger identity; and synchronization of a 22-event offline transaction to CitrineOS
exactly once. The evidence and its gaps are in [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Known limitations

- The charger hardware and the vehicle are simulated.
- The BLE link has no pairing, encryption or device authentication. Any BLE central in range can read the status and
  send start or stop.
- The backend API has no authentication and depends on CitrineOS's development JWT endpoint, so it targets a local
  development stack, not a production CitrineOS.
- One charger, one EVSE and one fixed test token. There are no user accounts, payments or maps.
- A session started offline has no OCPP transaction id on the phone, and the phone does not learn it after
  synchronization.
- If the charger restarts during a session, the transaction stays open in CitrineOS. The backend flags it as orphaned and
  CitrineOS closes it when the next start is blocked.
- Real-time cloud updates are polled by the backend every 2 s, not pushed by CitrineOS.
- Tested on one Android phone and one Mac. There is no iPhone support for BLE.
- Long offline periods, power loss during a write and several offline sessions in one outage were not tested.

## Licenses and attribution

`infra/everest/Dockerfile`, `infra/everest/start.sh` and `infra/everest/docker-compose.yml` are derived from
[citrineos-core](https://github.com/citrineos/citrineos-core) v2.1.0 (`apps/ocpp-server/everest/`), which is licensed under
Apache-2.0. `start.sh` keeps its original SPDX header, and `docker-compose.yml` records its derivation. CitrineOS, EVerest and the other upstream components keep their own
licenses. The development credentials (`citrine`, `guest`) come from the upstream compose file and are for local use only.
