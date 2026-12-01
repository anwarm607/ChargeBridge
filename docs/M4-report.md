# M4 report: React Native application (cloud transport)

Date: 2026-12-01. **Status: implemented and verified on the iOS simulator** against the real stack
(backend, CitrineOS, EVerest). **Not verified on a physical phone or an Android emulator:** none was available
or run (see §5). BLE is not implemented. M3 was committed as `9e7168e` and tagged `m3-verified` (not pushed).
M4 is not committed.

## 1. What was built

`mobile/` is an independent Expo SDK 58 package (React Native 0.88, TypeScript, Expo Router, StyleSheet, Zustand).
It talks only to the ChargeBridge backend, using the M3 contracts unchanged (`mobile/src/types.ts` is a copy of
what the running backend returns). It has no dependency on `server/`.

| Path | Purpose |
|---|---|
| `app/index.tsx` | **Charger**: backend and charger connectivity, EVSE, state with operator guidance, data freshness, Start, link to the session, **Connect locally (Bluetooth)** shown disabled with "Not available yet: planned for milestone M5" |
| `app/session.tsx` | **Session**: state, energy, duration, last reported power, meter reading with age, transaction id, transport label, latest observation time, Stop |
| `app/diagnostics.tsx` | **Diagnostics**: backend, WebSocket, CitrineOS API and data reachability, charger freshness, OCPP protocol, session state and reason, warnings (duplicates, orphans), recent transactions, bounded app-event log |
| `src/transport/ChargingTransport.ts` | The M5 boundary: `getStatus`, `getSession`, `start(key)`, `stop(key)`, `subscribe`, plus `ApiError` (server answered) and `NetworkError` (no answer, outcome unknown) |
| `src/transport/cloud.ts` | The only implementation: REST plus the application WebSocket, with bounded exponential backoff |
| `src/store.ts`, `src/logic.ts` | Shared state and the pure decision logic (button gating, reconciliation, formatting), covered by 5 unit tests |

No BLE code and no fake BLE adapter exists. The session screen's "Transport" row shows
"Cloud (CitrineOS via ChargeBridge backend)".

### Behaviour decisions

- **REST is authoritative; the WebSocket is a change signal.** Any WebSocket message triggers one coalesced REST
  refresh (250 ms). The socket is polled upstream, and the Diagnostics screen says so ("no upstream push is
  used"). A 5 s fallback poll keeps the UI honest if the socket is down.
- **Charging is shown only when the backend reports `state=charging`**, which requires CitrineOS evidence. The
  start response never changes the displayed state. The "starting" and "stopping" states are shown as such.
- **Start is enabled only when the EV is connected** (`preparing` or `completed`). When the charger is `available` the
  button is disabled with "Connect the EV first", and the state card tells the operator to connect the simulated EV. The app never
  drives the simulator.
- **Duplicate taps:** the in-flight operation is set synchronously on the first tap, so the button disables before the
  request goes out. The button also stays disabled while the backend reports an unresolved command.
- **Idempotency:** each logical command gets one `Idempotency-Key`, which the backend uses as the command's
  `requestId`. **No automatic retries.** If a request gets no answer, the op becomes "Result unknown". The app
  then asks the backend: if the backend's `command` or `lastCommand` carries our key, the backend saw it and the app follows its
  state; otherwise the user may press **Retry same request**, which reuses the same key.
- **Transaction id:** shown only when the backend returns one ("not known yet" otherwise). Energy is exactly what CitrineOS
  reports; nothing is incremented locally. Duration is `now - session.startedAt`, where `startedAt` is the
  CitrineOS transaction start time.
- **Lifecycle:** the socket is dropped in the background. On foreground the socket reconnects at once and
  the state is refreshed. After every (re)connect the state is refreshed. A restarted app restores the active session simply by
  reading the backend (nothing is stored on the phone).
- A transaction that CitrineOS closed by itself (inactive, but no end time and no `Ended` event) is labelled
  **Closed by CSMS**, not "Completed", in history and in the session summary (a defect I found during the runs and fixed, §6).

## 2. Meter reporting interval: reduced from 120 s to 10 s

The charger reports in-transaction meter values with the standard OCPP variable
`SampledDataCtrlr.TxUpdatedInterval` (ReadWrite, seconds). `infra/everest/start.sh` now patches it in the EVerest
component config on every start (`TX_UPDATED_INTERVAL_S`, default 10, passed from `docker-compose.yml`), the same
mechanism already used for the OCPP version and `OfflineTxForUnknownIdEnabled`. Only the reporting cadence
changes; nothing about charging or safety. The persistent libocpp volume was kept: after recreating the charger the
local list was still `AUTH_LIST` v4 with 1 entry.

Verified two ways: `GetVariables` through CitrineOS returned `SampledDataCtrlr.TxUpdatedInterval=10`, and a real
session (`79a14d59-…-9738`) produced a `TransactionEvent` (`MeterValuePeriodic`) every 10 s:
```
01:27:16 Started      01:27:18 Updated (Charging)
01:27:26 MeterValuePeriodic seqNo 2   Sample.Periodic 22 Wh  (01:27:25)
01:27:36 MeterValuePeriodic seqNo 3   Sample.Periodic 52 Wh  (01:27:35)
01:27:46 MeterValuePeriodic seqNo 4   Sample.Periodic 81 Wh  (01:27:45)
```
The app shows each reading with its age and turns it amber past 60 s. The 900 s aligned interval was not changed.

## 3. Verification (iOS simulator, iPhone 17 Pro, iOS 26.3, Expo Go 58.0.7)

| # | Check | Result |
|---|---|---|
| 1 | App launches | Yes (`docs/screenshots/01-charger-available.png`) |
| 2 | Connects to the backend | "Backend reachable"; WebSocket connected; Diagnostics shows both |
| 3 | Shows `cp001` | Charger ID `cp001`, EVSE 1, EVerestVendor EVerestModel, `ocpp2.0.1` |
| 4 | Start reaches CitrineOS | Tap on Start produced one `RequestStartTransaction` in CitrineOS (`OCPPMessages`) |
| 5 | EVerest starts charging once the EV is connected | EV plugged with the simulator first; transaction `79a14d59…` reached `Charging` |
| 6 | Charging shown only after evidence | State went `EV connected` to `Charging` only on the backend's evidence (`02-starting.png` is the charging view right after the tap). **The transient "Starting…" state was too brief to capture on this run** (the transaction reached Charging within ~2 s); the starting/stopping logic is unit-tested and was observed in the M3 WebSocket frames |
| 7 | Real meter values | Session screen: 0.081 kWh, 10.8 kW, "81 Wh, 6:57:45 AM (8s old)", duration 0:36 (`03-session-charging.png`); energy kept rising at 10 s steps |
| 8 | Stop completes the session | Stop tapped twice quickly: exactly **one** `RequestStopTransaction` was sent; transaction ended `Remote`, 0.353 kWh; state `Completed` (`07-session-completed.png`) |
| 9 | Completed transaction in history | Diagnostics, "Recent transactions" (`09-diagnostics-history.png`) |
| 10 | Close and reopen the app while charging | Force-quit Expo Go and relaunched: "Charging" for the same transaction `79a14d59…9738` (`04-restored-after-restart.png`) |
| 11 | Backend disconnection | Backend killed: "Backend unreachable" within ~15 s, state shown as "Last known: Charging" (amber), red banner "last known state from 16s ago", Stop disabled (`05-backend-down.png`) |
| 12 | Reconnection refreshes state | Backend restarted: the app log shows "Backend reachable again", "WebSocket connected", "State refreshed (reconnected): charging"; the energy had advanced (0.201 to 0.319 kWh) (`06-backend-restored.png`) |
| 13 | Duplicate taps | Start tapped twice: 1 `RequestStartTransaction`. Stop tapped twice: 1 `RequestStopTransaction` |
| 14 | TypeScript | `tsc --noEmit` passes in `mobile/` and `server/`; `expo-doctor` 20/20; unit tests 5 (mobile) and 12 (server) pass |

Also verified in the app: **foreground refresh** (state changed to `preparing` while the app was in the background; on return the log
shows "State refreshed (foreground): preparing" and a new WebSocket connection), and the **orphan scenario end to end**. A real session
was started through the API, the charger was restarted mid-session, and a new EV was plugged in. The app showed "EV connected" with
the banner "Stale session record in CitrineOS" (`10-orphan-warning.png`) and no active session. Pressing Start then showed the
red **"Last start failed"** banner explaining that the new transaction ended without charging (`DeAuthorized`) because an orphaned
transaction for the same token was active, and that CitrineOS answers `ConcurrentTx` (`11-start-failed.png`). It did not show "Completed".

Not exercised on screen: the "Result unknown" banner (unit-tested, and the backend side was verified in M3 with a hanging mock), the stale/offline
charger states (backend side verified in M3; the app renders the same `freshness` fields), and the "Retry same request" button.

## 4. Physical-device networking

- The app resolves its API address from `EXPO_PUBLIC_API_BASE_URL`, then (on a physical device) from the Metro host, then
  `10.0.2.2` on the Android emulator, else `127.0.0.1`. No machine-specific address is committed.
- `cd server && npm run dev:lan` binds the backend to the Mac's Wi-Fi address only (`HOST=$(ipconfig getifaddr en0)`).
  Checked: it answered on the LAN address and **refused on 127.0.0.1**, and logged the "no authentication" warning. `lsof` showed
  CitrineOS (8080), Hasura (8090), Postgres (5432), RabbitMQ (5672) and MQTT (1883) all still on `127.0.0.1`.
  To restore localhost-only, stop it and run `npm run dev`. This was tested only with curl from the Mac. **No phone connected.**
- iOS `NSAllowsLocalNetworking` is set in `app.json` for the later development build (Expo Go does not need it). A development build on
  Android will also need cleartext HTTP enabled (for example `expo-build-properties`); not added yet.

## 5. BLE readiness for M5 (investigation only)

| Question | Finding |
|---|---|
| Physical Android device | **None.** `adb devices` is empty. An Android emulator AVD (`Pixel_10a`, API 35 and 37.1 images) exists but was not started; emulators have no usable BLE |
| Physical iOS device | **None.** `xcrun devicectl list devices` finds none. Only simulators (iOS 26.3), which have no BLE |
| Mac BLE peripheral mode | The Mac has a Broadcom BCM_4388C2 controller with BLE (GATT listed). macOS can in principle advertise as a peripheral through CoreBluetooth. **Not tested.** |
| ESP32 or other peripheral | **None detected** on USB. No ESP32, CP210x, CH340, FTDI or nRF found |
| Colima VM access to Bluetooth | Assumed **not** available and not tested. A BLE gateway must run on the host, or on the charger side, not inside the VM |

Consequence for M5: BLE work needs at least one physical phone, and a development build (Expo Go does not include
`react-native-ble-plx`). The charger side of BLE (a gateway process talking to the verified local MQTT topics) can be developed
and tested on the Mac with a Node BLE peripheral library, but that is unverified. **Decide which phone and which charger-side BLE
peripheral to use before starting M5.**

## 6. Issues found during the runs

1. **CSMS-closed transactions looked "Completed" in history** (inactive, but no end time or `Ended` event, 0 kWh). Fixed: they are labelled
   "Closed by CSMS" with a warning line, and the session summary says "Closed by CSMS, no end record".
2. **A first attempt to recreate the orphan scenario failed** because the simulated EV was left plugged in from the previous step and the start never
   produced a transaction. This was a simulator-state problem, not an app one; the scripted order (unplug, plug, start, confirm charging, restart the charger) worked.
3. **Metro in `CI=1` mode does not watch files.** It served a stale bundle after my first edit, which cost a confusing check before I found it.
   For development run `npx expo start` normally; the README commands do.
4. `npx expo install` hit an npm peer-dependency conflict (Expo Router and `react-dom`). The project uses
   `.npmrc` `legacy-peer-deps=true`. `expo-font` was missing as a peer of `@expo/vector-icons` (caught by `expo-doctor`, added).

## 7. Unresolved issues and limitations

1. **No physical-device or Android run.** Everything above is the iOS simulator talking to a backend on the same Mac.
2. **The API has no authentication.** The LAN mode exposes the control API to anyone on that network.
3. The duration keeps counting from the CitrineOS start time while the backend is unreachable. The state pill is amber "Last known", but
   the counter is not frozen.
4. Live energy and power update at the charger's 10 s reporting cadence plus the backend's 2 s poll. After the charger or network drops,
   the app can only say "unknown".
5. The Expo Go "dev menu" button is visible unless the project is opened with the `__expo_disable_fab` URL parameter (used for most
   screenshots; `01`, `02` and `03` still show it).
6. History shows only the last 10 transactions, with no pagination. The app event log is in memory only and bounded to 60 entries.
7. Idempotent retry only helps while the backend process stays up (its key store is in memory, per M3).
8. Only one charger (`cp001`, EVSE 1) and one token (`CB000001`) are supported. There are no accounts, by design.
9. Expo Router lives in `app/` (not `src/app/`). Both layouts are supported; the generated `AGENTS.md` suggests `src/app/`.

## 8. Final state

Backend on `127.0.0.1:4000`, CitrineOS and EVerest up, charger `connected`, EV unplugged, state `available`, no open transactions
(the orphan from the last scenario was closed by CitrineOS itself, and the failed start's transaction ended `DeAuthorized`). Metro is stopped.
The simulator still has Expo Go installed. Nothing in M4 is committed; `mobile/node_modules`, `.expo`, `.env` and `dist` are git-ignored.

## 9. Recommended next step (M5)

Choose the BLE hardware first (a physical phone is required, plus either the Mac as the charger-side peripheral or an ESP32 bridge).
Then add a `BleTransport` implementing `ChargingTransport` against a small gateway that maps BLE writes to the verified M2 MQTT topics
(`dummy_token_provider/cmd/provide`, `evse_manager_1/cmd/stop_charging`, `session_info`). Build it as a development build with
`react-native-ble-plx`, and keep the "Local connection" button disabled until that transport really works.
