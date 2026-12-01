# Verification

This records what was run, on what, and what was not covered. Electrical hardware is **simulated** (EVerest
`YetiSimulator` and `EvManager`). The OCPP stack, libocpp persistence, CitrineOS, the MQTT API, the backend, the app, the
gateway and the BLE link are **real**.

Test environment: MacBook Air (Apple M4, macOS 15.7), Colima with Rosetta, CitrineOS v2.1.0, EVerest 2025.6.1-dt-esdp,
iOS simulator (iPhone 17 Pro, iOS 26.3, Expo Go 58), and one physical Android phone (iQOO I2301, Android 15, arm64).

## Automated tests

| Package | Command | Coverage |
|---|---|---|
| `server/` | `npm run check` | Type check, ESLint, Prettier, 12 unit tests: event de-duplication and conflicts, meter merging, orphan detection, state derivation, stale and offline charger |
| `mobile/` | `npm run check` | Type check, ESLint, Prettier, 48 unit tests: BLE framing and fragmentation, GATT write serialization and deadlines, reconnect scheduling, discovery, session mapping, runtime payload validation, the pure decision rules, latest-wins handling |

The integration scripts need the running stack and are not part of `npm run check`:

| Script | What it covers |
|---|---|
| `infra/online-tx.sh` | One online OCPP session through CitrineOS |
| `infra/offline-tx.sh` | Local list, isolation, offline charge, unknown-token rejection, reconnect, exactly-once sync |
| `server/scripts/smoke.sh` | The cloud flow through the backend: health, discovery, start, charging evidence, meter values, stop, history, WebSocket, duplicates, idempotency |
| `server/scripts/orphan-test.sh` | Charger restart mid-session; the orphan is never shown as live, also after a new EV plugs in |

`server/scripts/hang-mock.mjs` is a fake CitrineOS that issues a token but never answers commands. It was used once to
check timeout handling against a second backend on port 4001.

## Online charging through CitrineOS

Flow: create token `CB000001` as Accepted, `RequestStartTransaction` through the CitrineOS REST API, plug in the
simulated EV, `RequestStopTransaction`.

```
csms RequestStartTransaction {"remoteStartId":1002,"evseId":1,"idToken":{"idToken":"CB000001","type":"ISO14443"}}
cs   Authorize ... -> {"idTokenInfo":{"status":"Accepted"}}
cs   TransactionEvent Started   (triggerReason RemoteStart)
cs   TransactionEvent Updated   {"chargingState":"Charging"}
csms RequestStopTransaction -> Accepted
cs   TransactionEvent Ended     (RemoteStop, stoppedReason Remote, 273 Wh)
```

CitrineOS stored one transaction (`isActive=f`, `totalKwh=0.273`) with four events, all `offline=false`. The script was
run three times, including twice back to back.

Findings: EVerest negotiated `ocpp2.1` until the supported versions were restricted (see
[ARCHITECTURE.md](ARCHITECTURE.md)). CitrineOS rejects ISO14443 tokens that are not 8 or 14 hex characters, so test
tokens are hex.

## Backend and cloud transport

`smoke.sh` passed all checks on its final run, after two bugs found during verification and fixed with unit tests:

1. An orphaned transaction reappeared as `charging` when a new EV plugged in, because only the latest connector row was
   compared. The status history is now used.
2. Two meter rows with the same timestamp and different measurands were flagged as a conflict. Rows are now merged and
   flagged only on real disagreement.

Observed: a `202` from start returned `awaiting_evidence` and the state stayed `starting` until the transaction showed
`chargingState=Charging`. The stop completed the transaction (`stoppedReason=Remote`). A second start while one was
pending returned `409 command_in_progress`, the same `Idempotency-Key` returned the identical body, and a stop with
nothing live returned `409 no_live_session`. The WebSocket sent 24 frames over a full session, all `source:"poll"`, with
unique event keys. Diagnostics contained no JWT.

Stale and offline charger (live, with the charger isolated): the backend reported `available/online` until 91 s after
the cut, `unknown/stale` at 96 s, and `unknown/offline` at 116 s when CitrineOS set `isOnline=false`. It returned to
`available/online` within 36 s of restoring the link.

Timeout handling (fake CitrineOS): a start returned `202` with phase `uncertain`, a second start got `409
outcome_uncertain`, and after the deadline the command ended `unconfirmed` and a new start was allowed.

## Offline charging and synchronization (simulated charger, local MQTT)

Final scripted run of `infra/offline-tx.sh`, all assertions passed:

- Local list v4 installed; `OfflineTxForUnknownIdEnabled=false` asserted on every run.
- OCPP isolated; `connection_status=disconnected` while local MQTT kept publishing.
- Offline charge started and completed locally; 3 messages queued; the transaction was **not** in CitrineOS.
- Unknown token `DEADBE01` rejected (`REJECTED`, state stayed `AuthRequired`, nothing queued).
- After reconnect, the transaction was present exactly once, with its 3 original events (`seqNo` 0 to 2, all
  `offline=true`), original timestamps, `stoppedReason=Local`, `totalKwh=0.124` against 124 Wh on the charger.

The queue survived two recreations of the charger container while offline (same queued messages and transaction id; the
local list kept its version). Repeated isolate and restore cycles produced no duplicates.

Real duplicate delivery was tested by re-sending the three original frames to CitrineOS from a throwaway WebSocket client
using the same message ids. CitrineOS answered normally and kept one transaction with unchanged energy, but stored each
event twice. CitrineOS does not de-duplicate events by (`transactionId`, `seqNo`).

## Mobile app on the iOS simulator (cloud transport)

Against the real backend, CitrineOS and EVerest:

| Check | Result |
|---|---|
| Launch, backend and WebSocket connected, `cp001` shown | Yes |
| Start reaches CitrineOS and EVerest once the EV is connected | One `RequestStartTransaction` per tap; the transaction reached `Charging` |
| Charging shown only on evidence | Yes. The transient "Starting" state was too brief to capture; it is unit-tested and was seen in WebSocket frames |
| Meter values | 81 Wh, 10.8 kW, with age; energy rose in 10 s steps |
| Stop | Two quick taps produced exactly one `RequestStopTransaction`; transaction ended `Remote` |
| Close and reopen the app while charging | Same transaction shown as charging |
| Backend killed | "Backend unreachable" within about 15 s, last known state shown in amber, Stop disabled |
| Backend restored | Reconnected, state refreshed, energy had advanced |
| Foreground refresh | State changed while backgrounded and was refreshed on return |
| Orphan scenario | "Stale session record in CitrineOS" banner, no active session; the following start showed "Last start failed" because CitrineOS answered `ConcurrentTx`, not "Completed" |

The in-transaction meter interval was reduced from 120 s to 10 s (`SampledDataCtrlr.TxUpdatedInterval`). `GetVariables`
returned 10, and a real session produced a `MeterValuePeriodic` event every 10 s.

## Offline charging over Bluetooth on a physical phone

macOS supports CoreBluetooth peripheral mode on this Mac. The phone discovered the advertisement (weak RSSI, about
-92 dBm, but stable), connected, discovered services, read the identity (225 bytes), wrote a command and received
notifications. The negotiated MTU was 247, giving 244-byte chunks.

Release APK with bundled JavaScript, airplane mode on with Bluetooth re-enabled, Wi-Fi and mobile data off, USB
disconnected, no Metro and no `adb reverse`. The Mac, gateway and containers were running on the Mac.

| Step | Observed |
|---|---|
| Charger isolated | `connection_status=disconnected` at 07:40:37 |
| Connect and verify identity | `connected to CB-cp001, identity cp001 verified` |
| Start over BLE | `START_CHARGING`, token published, `AuthRequired -> Preparing` in 0.5 s, then `Charging` at 07:45:03 |
| Charging while offline | `Charging 242 Wh` read from the local API with OCPP disconnected; CitrineOS transaction count unchanged |
| App closed and reopened | Gateway logged unsubscribe and resubscribe; EVerest kept charging (547 Wh at reconnect); `GET_ACTIVE_SESSION` recovered the session, which the app showed as still charging |
| Stop over BLE | `Charging -> FinishedEVSE (563 Wh)`, ack `ok EVerest state FinishedEVSE` |
| Queued by EVerest | 22 `TransactionEvent` messages, `Started` seqNo 0 to `Ended` seqNo 21, all `offline=1` |
| Connectivity restored | Queue drained to 0 |
| In CitrineOS | Transaction count 27 to 28; one row, `stoppedReason=Local`, `totalKwh=0.563`, 22 events with `seqNo` 0 to 21, all `offline=true`, original event times; no duplicates or gaps |

The OCPP transaction id was not known to the phone or the gateway. The transaction was identified afterwards as the only
new one, matching start time, energy and event count. That mapping is not stored.

Further checks on the phone:

- **Unknown token rejected while offline:** gateway configured with `DEADBE01`; `START_CHARGING` returned
  `NOT_AUTHORIZED`, EVerest logged `REJECTED`, and nothing was queued.
- **Wrong identity rejected:** gateway advertising `cp999`; the app connected, read the identity and refused it.
- **A BLE disconnect does not stop charging:** confirmed by the app-close step above.
- **Cloud charging on the phone:** started and stopped from the app (0.094 kWh).

The app's `[CB]` logcat lines show the BLE connect, identity check, start and `Charging` state of the first app process
(for example `Bluetooth: connected to CB-cp001, identity cp001 verified`, then `Local authorization: EVerest accepted
the token`). Nothing was captured from the second process (after the restart), so the reconnect step rests on the
gateway log and the operator's observation of the screen.

## Screenshots

| Screenshot | Shows |
|---|---|
| `01-charger-available.png` | iOS: charger available |
| `03-session-charging.png` | iOS: live session, 0.081 kWh, 10.8 kW |
| `04-restored-after-restart.png` | iOS: session restored after force-quitting the app |
| `05-backend-down.png` | iOS: backend unreachable, last known state |
| `07-session-completed.png` | iOS: completed session |
| `08-diagnostics.png` | iOS: diagnostics |
| `10-orphan-warning.png` | iOS: stale CitrineOS record warning |
| `11-start-failed.png` | iOS: failed start after an orphan |
| `13-android-ble-connected.png` | Android: BLE connected and identity verified |
| `14-android-ble-charging.png` | Android: charging over BLE, 0.138 kWh |
| `15-wrong-identity-rejected.png` | Android: wrong charger identity refused |
| `16-android-cloud-charging.png` | Android: cloud charging |
| `17-offline-unknown-token-rejected.png` | Android: unknown token refused over BLE |

Phone screenshots exist only for the stages where USB was attached. There is no screenshot of the offline stage, because
the phone cannot be captured over adb while USB is unplugged. The Android screenshots show the scan result with the Mac's
Bluetooth address cropped.

## Not verified

- A long offline period, queue limits, power loss during a write, clock drift, or more than one offline session in one
  outage.
- Two rapid taps on Start over BLE on the phone. The shared operation record disables both buttons while a request is
  unresolved (unit-tested, and verified on the iOS simulator for cloud). The gateway rejects a second start with
  `COMMAND_IN_PROGRESS` or `ALREADY_ACTIVE`, which was not exercised over BLE. Neither is persistent exactly-once
  processing.
- Any phone other than one Android 15 device, and any iPhone.
- Reliability statistics: each BLE flow was run once.
- A real charger, real vehicle or real hardware meter.
- A production CitrineOS: the backend relies on the development JWT endpoint.
- The "Result unknown" banner and the "Retry same request" button on screen (unit-tested and verified on the backend
  side).

## Known behaviours of the components

- **Orphaned transactions.** If the charger restarts during a session, EVerest neither resumes nor closes it, and
  CitrineOS keeps the transaction active. A supported `RequestStopTransaction` is rejected by the charger. CitrineOS
  closes the transaction itself after it blocks the next start with `ConcurrentTx`.
- **CitrineOS presence lags.** `isOnline` stayed true for about 110 s after the link was cut. Tests use EVerest's
  `connection_status`.
- **Plug-in window.** EVerest accepts a token only for about 120 s after the plug-in.
- **Simulated meter registers** are not persistent across container recreation, which once produced a transaction with
  negative energy.
