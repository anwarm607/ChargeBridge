# Verification

What was tested, on what, with which result, and what was not covered. The electrical hardware and the vehicle are
**simulated** (EVerest `YetiSimulator` and `EvManager`). The OCPP stack, libocpp persistence, CitrineOS, the MQTT API, the
backend, the app, the gateway and the BLE radio link are **real**.

## Overview

| Area | Status | Notes |
|---|---|---|
| Mobile unit tests (48) | **Passed on `bc16754`** | Framing, GATT write serialization and deadlines, reconnect scheduling, discovery, session mapping, payload validation, business rules, latest-wins handling |
| Backend unit tests (12) | **Passed on `bc16754`** | Event de-duplication and conflicts, meter merging, orphan detection, state derivation, stale and offline charger |
| Type checking, ESLint, Prettier (both packages) | **Passed on `bc16754`** | Through `npm run check` |
| Expo Doctor | **Passed on `bc16754`** | 20 of 20 checks |
| Backend build, gateway build | **Passed on `bc16754`** | `npm run build`, `gateway/build.sh` |
| Integration scripts (`online-tx.sh`, `offline-tx.sh`, `smoke.sh`, `orphan-test.sh`) | **Passed during development** | Run on earlier revisions, before the later backend and mobile refactoring; exact commit not recorded; not repeated |
| Physical Android, full offline BLE run | **Passed during development** | Run on an earlier revision, before the later mobile refactoring; exact commit not recorded; not repeated |
| Physical Android, cloud and BLE check | **Passed during development** | Repeated after the mobile refactoring, with USB attached; exact commit not recorded |
| iOS simulator, cloud transport | **Passed during development** | Earlier revision, exact commit not recorded; not repeated |
| "Result unknown" banner, retry with the same request id | **Unit-tested only** | Backend side checked against a fake CitrineOS |
| Physical iPhone, long outages, real hardware | **Not verified** | See [Not verified](#not-verified) |

**Revisions.** The unit tests, type checking, ESLint, Prettier, Expo Doctor and the backend and gateway builds were run on
the source as committed in `bc16754`. The two commits after it (`9d96423` and `ec41417`) changed only documentation and
screenshots and deleted one test fixture script; they touched no source, test or configuration file, and those checks were
not rerun after them. The runtime evidence below is historical: each run used the code as it stood then, and none was rerun
against the final commit.

**Test environment:** MacBook Air (Apple M4, macOS 15.7, Bluetooth controller BCM_4388C2), Colima with Rosetta,
CitrineOS v2.1.0, EVerest 2025.6.1-dt-esdp, iOS simulator (iPhone 17 Pro, iOS 26.3, Expo Go 58), and one physical Android
phone (iQOO I2301, Android 15, arm64) with `react-native-ble-plx` 3.5.1.

## Offline charging on a physical phone

This is the main end-to-end test. The phone used the release build with bundled JavaScript, airplane mode on with Bluetooth
re-enabled, Wi-Fi and mobile data off, USB unplugged, no Metro and no `adb reverse`. The charger was cut off from CitrineOS.
The Mac, the gateway and the containers kept running on the Mac. Times are local (UTC+5:30).

```mermaid
flowchart TB
    subgraph prep["Stage 1: isolation"]
        direction LR
        S1["07:40:37 charger isolated<br/>EVerest connection_status: disconnected"]
        S2["Phone: airplane mode, Bluetooth on,<br/>Wi-Fi and data off, USB unplugged"]
        S1 --> S2
    end
    subgraph run["Stage 2: offline charging, recovery"]
        direction LR
        S3["07:44:33 identity cp001 verified<br/>07:45:03 EVerest reports Charging"]
        S4["07:47:07 app closed, EVerest keeps charging<br/>07:47:25 reconnected: Charging, 547 Wh"]
        S5["07:48:13 stop: FinishedEVSE at 563 Wh<br/>22 TransactionEvents queued, offline, seqNo 0-21"]
        S3 --> S4 --> S5
    end
    subgraph sync["Stage 3: reconnection, sync"]
        direction LR
        S6["isolate.sh off<br/>connection_status: connected"]
        S7["Queue drained to 0<br/>CitrineOS: 1 new transaction, 0.563 kWh, 22 events"]
        S6 --> S7
    end
    prep --> run
    run --> sync

    classDef fail fill:#fee2e2,stroke:#b91c1c,color:#0f172a
    classDef local fill:#ccfbf1,stroke:#0f766e,color:#0f172a
    classDef ok fill:#dcfce7,stroke:#15803d,color:#0f172a
    classDef pending fill:#fef3c7,stroke:#b45309,color:#0f172a
    class S1,S2 fail
    class S3,S4 local
    class S5 pending
    class S6,S7 ok
    style prep fill:none,stroke:#94a3b8
    style run fill:none,stroke:#94a3b8
    style sync fill:none,stroke:#94a3b8
```

Red marks the deliberate loss of connectivity, teal the BLE link, amber the stop that is confirmed locally while its
transaction events still wait for cloud synchronization, and green the confirmed cloud recovery. The charging itself was
confirmed locally by EVerest throughout; only the cloud's knowledge of it was pending.

| Status at the end of the offline session | Evidence |
|---|---|
| Locally confirmed charging | EVerest reported `Charging` at 07:45:03 and `Charging 242 Wh` later, read on the Mac with OCPP disconnected |
| Locally confirmed session termination | EVerest entered `FinishedEVSE` at 563 Wh; the stop reply was `ok` |
| Pending cloud synchronization | 22 events in `TRANSACTION_QUEUE`; CitrineOS transaction count still 27 |
| Confirmed cloud transaction recovery | After reconnect: queue 0, one new transaction, 22 events, 28 transactions |

| Step | Recorded evidence |
|---|---|
| Isolation | `./infra/isolate.sh on`; `connection_status=disconnected`; local MQTT and the gateway kept working |
| Phone offline | Checked over adb before unplugging: `airplane=1 bluetooth=1 wifi=0`, no active network; `adb devices` empty during the run |
| Connect | Gateway log `07:44:32 central subscribed`; app log `Bluetooth: connected to CB-cp001, identity cp001 verified` |
| Start | Gateway: `07:45:00.915 <- START_CHARGING`, token published, `07:45:01.380 AuthRequired -> Preparing`, ack `authorized by EVerest`, `07:45:03.380 Preparing -> Charging` |
| Charging offline | `Charging 242 Wh` read from `session_info` on the Mac with OCPP disconnected; CitrineOS transaction count unchanged at 27 |
| App closed | Gateway: `07:47:07 central unsubscribed`; EVerest kept charging |
| Recovery | Gateway: `07:47:25 central subscribed`, `GET_ACTIVE_SESSION ok`; EVerest read `Charging 547 Wh`; the operator saw the session shown as charging |
| Stop | Gateway: `07:48:13.822 <- STOP_CHARGING`, `Charging -> FinishedEVSE (563 Wh)`, ack `ok EVerest state FinishedEVSE`; final `ChargingPausedEVSE 564 Wh` |
| Queued | libocpp `TRANSACTION_QUEUE`: transaction `fbf6743d-833c-4ff5-827a-50ee373c1eb6`, 22 `TransactionEvent` messages, `Started` seqNo 0 to `Ended` seqNo 21, all `offline=1` |
| Reconnect | `./infra/isolate.sh off`; `connection_status=connected`; 22 `TransactionEvent` messages delivered; queue 0 |

### Queue recovery

```mermaid
flowchart LR
    A["Before the session<br/>CitrineOS: 27 transactions"] --> B["After the offline session<br/>libocpp queue: 22 events<br/>CitrineOS: still 27"]
    B -->|"OCPP reconnects"| C["After reconnect<br/>libocpp queue: 0"]
    C --> D["CitrineOS: 28 transactions<br/>1 row for fbf6743d…<br/>22 events, seqNo 0–21, all offline<br/>original event times<br/>0.563 kWh, stoppedReason Local"]

    classDef app fill:#f1f5f9,stroke:#334155,color:#0f172a
    classDef pending fill:#fef3c7,stroke:#b45309,color:#0f172a
    classDef ok fill:#dcfce7,stroke:#15803d,color:#0f172a
    class A app
    class B pending
    class C,D ok
```

In this run CitrineOS stored one transaction with 22 distinct sequence numbers and no gaps or duplicates. Start and end
times (02:15:01 and 02:18:14 UTC) are the charger's original event times, not the sync time. This is the result of one run,
not a guarantee of exactly-once processing; [duplicate delivery](#duplicate-delivery) shows what CitrineOS does when an event
arrives twice.

Three energy values were observed at separate checkpoints:

| Checkpoint | Value |
|---|---|
| Gateway log when EVerest entered `FinishedEVSE` | 563 Wh |
| EVerest `session_info` at a later checkpoint, state `ChargingPausedEVSE` | 564 Wh |
| Total stored in CitrineOS for the transaction | 0.563 kWh |

The records do not show why the 564 Wh reading is one watt-hour higher than the other two.

The phone and the gateway never knew the OCPP transaction id. The transaction was identified afterwards as the only new one,
matching start time, energy and event count. That mapping is not stored anywhere.

### Other checks on the phone

| Check | Result |
|---|---|
| BLE feasibility | macOS peripheral mode worked: peripheral manager powered on and authorized, service advertised as `CB-cp001`, discovered by the phone at about -92 dBm (weak but stable), identity read (225 bytes), command written, notifications received. Negotiated MTU 247, giving 244-byte chunks |
| Unknown token while offline | Gateway configured with `DEADBE01`, charger isolated: `START_CHARGING` returned `NOT_AUTHORIZED` (state still `AuthRequired`); EVerest logged `REJECTED`; `TRANSACTION_QUEUE` stayed 0, so no session was created |
| Wrong charger identity | Gateway advertising `cp999`: the app connected, read the identity and refused it (charger identity "cp999" does not match expected "cp001") |
| BLE disconnect during charging | Charging continued (the app-close step above) |
| Cloud charging on the phone | Started and stopped from the app with USB attached and `adb reverse` (transaction `77b46c0d…`, 0.094 kWh). An earlier attempt failed only because EVerest's 120 s plug-in window had expired |
| Check after the last mobile changes | A cloud session and a BLE session on the phone, with USB attached |

**Evidence gaps.** The app's `[CB]` logcat lines from the first app process cover the connect, identity check, start and
`Charging` state (for example `Local authorization: EVerest accepted the token (state Preparing)`). Nothing was captured
from the second process after the app was reopened, so the recovery step rests on the gateway log and the operator's
observation of the screen. Phone screenshots exist only for runs with USB attached; there is none of the fully offline run.

## Offline charging through the local MQTT API

Run with `./infra/offline-tx.sh` (no phone). Final scripted run, all assertions passed:

```
PASS: local authorization list v4 installed (charger AUTH_LIST_VERSION=4)
PASS: OfflineTxForUnknownIdEnabled=false
PASS: EVerest connection_status=disconnected, citrine unreachable from charger; local MQTT: Unplugged 0 Wh
PASS: offline Charging started: Charging 2 Wh
PASS: offline transaction completed locally, queued (3 messages), NOT in CitrineOS
PASS: unknown token REJECTED, state still AuthRequired, no new transaction events queued
PASS: offline transaction c7c3c7d2-… present exactly once (3 events, seqNo 0..2, all original)
```

After reconnect, CitrineOS received `BootNotification`, then three `TransactionEvent` calls with the original message ids,
then `StatusNotification`:

```
isActive=f  stoppedReason=Local  totalKwh=0.124
seqNo 0 Started  Authorized            offline=t  00:18:48.604
seqNo 1 Updated  ChargingStateChanged  offline=t  00:18:50.147
seqNo 2 Ended    StopAuthorized        offline=t  00:19:32.520
```

The charger showed 124 Wh and CitrineOS stored 0.124 kWh. The EVerest log showed which source authorized the token:
`Found valid entry in local authorization list`.

**Persistence.** In two runs the charger container was recreated while isolated. Each time the same queued messages and
transaction id were present afterwards, and the local list kept its version. Repeated isolate and restore cycles with no session in between
changed neither the transaction count nor the event count.

### Duplicate delivery

A lost acknowledgement could not be produced through supported interfaces. Instead, with the real charger isolated, a
throwaway WebSocket client connected to CitrineOS as `cp001` and re-sent three original `TransactionEvent` frames with the
same message ids, sequence numbers and transaction id. CitrineOS answered normally. It kept one transaction with unchanged
energy (0.124 kWh) but stored each event a second time (27 to 30 event rows). CitrineOS v2.1.0 does not de-duplicate events
by (`transactionId`, `seqNo`). The backend de-duplicates when it reads: it returned that transaction with 3 unique events
and `duplicateRows: 3`, and its WebSocket reported each event once.

## Online charging through CitrineOS

Run with `./infra/online-tx.sh`, three times including two back to back.

```
csms RequestStartTransaction {"remoteStartId":1002,"evseId":1,"idToken":{"idToken":"CB000001","type":"ISO14443"}}
cs   Authorize ... -> {"idTokenInfo":{"status":"Accepted"}}
cs   TransactionEvent Started   (triggerReason RemoteStart)
cs   TransactionEvent Updated   {"chargingState":"Charging"}
csms RequestStopTransaction -> Accepted
cs   TransactionEvent Ended     (RemoteStop, stoppedReason Remote, 273 Wh)
```

CitrineOS stored one transaction (`isActive=f`, `totalKwh=0.273`) with four events, all `offline=false`.

Findings: EVerest negotiated `ocpp2.1` until its supported versions were restricted (see
[ARCHITECTURE.md](ARCHITECTURE.md#infrastructure-changes-against-upstream)). CitrineOS rejects ISO14443 tokens that are not
8 or 14 hex characters, so test tokens are hex (`CB000001`).

## Backend

`./server/scripts/smoke.sh` passed all checks on its final run:

| Check | Observed |
|---|---|
| Health and discovery | `GET /health` ok; `GET /chargers` returned `cp001` on `ocpp2.0.1` |
| Start | `202`, phase `awaiting_evidence`, state `starting`. CitrineOS recorded `TransactionEvent Started` with the backend's `remoteStartId` |
| Charging | State stayed `starting` until the transaction showed `chargingState=Charging`, then `charging`; command `confirmed` |
| Meter | 349 Wh, 16.02 A, 222.3 V, 10689 W in the session view |
| Stop | `202`, `stopping`, then `completed`; events seqNo 0 to 3; 0.353 kWh |
| WebSocket | 24 frames over a full session, all `source:"poll"`; states `available → preparing → starting → charging → stopping → completed → available`; event keys unique |
| Guards | Second start while pending: `409 command_in_progress`. Same `Idempotency-Key`: identical body with `idempotent-replay: true`. Stop with nothing live: `409 no_live_session`. No JWT in diagnostics |

These runs found two bugs, both fixed with unit tests: an orphaned transaction reappeared as `charging` when a new EV
plugged in (fixed by using the status history), and two meter rows with different measurands were falsely flagged as a
conflict (fixed by merging rows).

**Orphan.** `./server/scripts/orphan-test.sh` started a session through the API and restarted the charger mid-session.
Afterwards CitrineOS still flagged the transaction active; the backend assessed it `orphaned`, showed no session and state
`available`. After a new EV plugged in, the state was `preparing`, not `charging`, and `stop` returned `409`. The next start
failed with `ConcurrentTx`, and the retry succeeded.

**Stale and offline charger** (charger isolated): the backend reported `available/online` until 91 s after the cut,
`unknown/stale` at 96 s, and `unknown/offline` at 116 s when CitrineOS set `isOnline=false`. It returned to
`available/online` within 36 s of reconnecting.

**Command timeout.** A throwaway fake CitrineOS issued a token but never answered commands, with a second backend on port
4001. A start returned `202` with phase `uncertain`; a second start got `409 outcome_uncertain`; after the deadline the
command ended `unconfirmed` and a new start was allowed. The fixture is not kept in the repository.

## Mobile app on the iOS simulator

Against the real backend, CitrineOS and EVerest:

| Check | Result |
|---|---|
| Launch and connect | Backend and WebSocket connected; `cp001`, EVSE 1, `ocpp2.0.1` shown |
| Start | One `RequestStartTransaction` per tap; the transaction reached `Charging` once the EV was connected |
| Charging shown only on evidence | Yes. The short "Starting" state was too brief to capture on screen; it is unit-tested and was seen in WebSocket frames |
| Meter values | 81 Wh, 10.8 kW, with the reading's age; energy rose in 10 s steps |
| Stop | Two quick taps sent exactly one `RequestStopTransaction`; transaction ended `Remote` |
| App force-quit and reopened while charging | Same transaction shown as charging |
| Backend killed | "Backend unreachable" within about 15 s; last known state in amber; Stop disabled |
| Backend restarted | Reconnected and refreshed; energy had advanced |
| Background and foreground | State changed while in the background and was refreshed on return |
| Orphan | "Stale session record in CitrineOS" banner and no active session; the next start showed "Last start failed" with the `ConcurrentTx` reason, not "Completed" |

The in-transaction meter interval was changed from 120 s to 10 s (`SampledDataCtrlr.TxUpdatedInterval`). `GetVariables`
returned 10, and a real session produced a `MeterValuePeriodic` event every 10 s.

## Screenshots

| Screenshot | Shows |
|---|---|
| [`13-android-ble-connected.png`](screenshots/13-android-ble-connected.png) | Android phone: BLE connected, charger identity verified |
| [`14-android-ble-charging.png`](screenshots/14-android-ble-charging.png) | Android phone: charging over BLE, 0.138 kWh |
| [`16-android-cloud-charging.png`](screenshots/16-android-cloud-charging.png) | Android phone: cloud charging through the backend |
| [`04-restored-after-restart.png`](screenshots/04-restored-after-restart.png) | iOS simulator: session restored after force-quitting the app |
| [`07-session-completed.png`](screenshots/07-session-completed.png) | iOS simulator: completed session |
| [`10-orphan-warning.png`](screenshots/10-orphan-warning.png) | iOS simulator: stale CitrineOS record warning |

The three Android screenshots were taken on the physical phone with USB attached, during connected development runs. They
show the same screens as the offline run but are not from it, and no screenshot of the fully disconnected run exists. The
iOS screenshots are from the simulator. The wrong-identity and unknown-token rejections are recorded in logs, not in screenshots.

## Not verified

- BLE on a physical iPhone. iOS was used only as a simulator, which has no Bluetooth.
- Any Android phone other than one Android 15 device.
- Long offline periods, queue-size limits, power loss during a write, clock drift, or several offline sessions in one outage.
- Recovery of a session across a restart of the charger itself (EVerest does not resume it).
- Two rapid taps on Start over BLE on the phone. The app's single operation record blocks a second command (unit-tested,
  and checked on the iOS simulator for the cloud); the gateway's `COMMAND_IN_PROGRESS` and `ALREADY_ACTIVE` refusals were not
  exercised over BLE. Neither is a persistent exactly-once guarantee.
- The "Result unknown" banner and the "Retry same request" button on screen.
- Repeatability: each BLE scenario was run once; there are no reliability statistics.
- A real charger, vehicle or meter, and a production CitrineOS (the backend uses the development token endpoint).

## Behavior of the upstream components

- **Orphaned transactions.** If the charger restarts during a session, EVerest neither resumes nor closes it, and CitrineOS
  keeps it active. A `RequestStopTransaction` for it is rejected by the charger. CitrineOS closes it itself after it blocks
  the next start with `ConcurrentTx`.
- **Duplicate events.** CitrineOS stores a re-delivered event again (see [duplicate delivery](#duplicate-delivery)).
- **Presence lag.** CitrineOS's `isOnline` stayed true for about 110 s after the link was cut. Tests use EVerest's
  `connection_status` instead.
- **Plug-in window.** EVerest accepts a token only within about 120 s of the plug-in.
- **Pre-seeded cache.** The EVerest image ships with two authorization cache entries; they were cleared with `ClearCache`.
- **Simulated meter.** The simulated meter register resets when the container is recreated, which once produced a
  transaction with negative energy.
