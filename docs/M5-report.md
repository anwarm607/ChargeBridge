# M5 report: physical Android, BLE gateway and offline charging

Date: 2026-12-01. **Status: the complete offline charging path was verified on a physical Android phone** with a real BLE
link to a native macOS peripheral. Charging was started, recovered after an app restart and stopped over BLE, then synchronized
to CitrineOS exactly once. Some steps, listed in §8, were verified only partially or not at all. M4 is committed as `5f95bfd` and tagged
`m4-verified` (the earlier automatic commit message was reworded; nothing is pushed). **M5 is not committed.**

## 1. Hardware and software used

| Item | Value |
|---|---|
| Phone | iQOO I2301, Android 15 (API 35), arm64-v8a, BLE (`android.hardware.bluetooth_le`). Serial and Bluetooth addresses deliberately omitted |
| Host | MacBook Air M4, macOS 15.7, Bluetooth controller BCM_4388C2, Xcode 26.3, Swift 6.2.4 |
| Android toolchain | SDK platforms 35/36/37, build-tools 35/36/37, NDK 27.1, JDK 17 (Zulu), Gradle 9.4.1 via the wrapper, Expo SDK 58, React Native 0.88.1 |
| BLE library | `react-native-ble-plx` 3.5.1 with its Expo config plugin (`BLUETOOTH_SCAN` flagged `neverForLocation`, `BLUETOOTH_CONNECT`) |
| Builds | Debug APK (Metro over `adb reverse`) for development; **release APK with bundled JavaScript** for the offline run. The debug build took about 2 min, the release build about 2.5 min |
| Gateway | Swift, CoreBluetooth `CBPeripheralManager`, built-in MQTT 3.1.1 client (no dependencies), runs directly on macOS (not in Colima) |

`adb devices` listed the phone as authorized. Nothing had to be installed beyond the npm packages (`react-native-ble-plx`,
`expo-build-properties`); cleartext HTTP is enabled for the dev build (`usesCleartextTraffic`).

## 2. Phase 2: macOS BLE peripheral feasibility (done on the real devices)

macOS **does** support CoreBluetooth peripheral mode here. Result from the gateway log and the phone:

| Operation | Evidence |
|---|---|
| Peripheral manager state / authorization | `state: 5 (poweredOn) authorization: 3` |
| Service added and advertised | `service added 6E5A0001-…; advertising`, local name `CB-cp001` |
| 1. Advertisement discovered by the phone | The app listed `CB-cp001 (-92 dBm)` (screenshot 13); weak RSSI, but stable |
| 2. Phone connects | `Bluetooth: connecting`, then `verifying`, then `connected` in the app log |
| 3. Service discovery | `discoverAllServicesAndCharacteristics` succeeded (the app read and subscribed to the characteristics) |
| 4. Characteristic read | Gateway: `read 0CB1D6E0F001 offset 0 -> 225 bytes` (identity) |
| 5. Characteristic write | Gateway: `write command chunk 58 bytes` then `<- GET_ACTIVE_SESSION mx41nzze` |
| 6. Notification received | Gateway: `central subscribed … (max update 244 bytes)`; the app then showed the response and live status |

The negotiated MTU was 247 (244-byte chunks). The gateway must be launched as an app bundle through LaunchServices
(`open`): the bare binary was killed at startup (a crash report was written), and the bundle runs and gets the Bluetooth
authorization. The gateway log must not be inside `~/Desktop` (the bundle is its own privacy client; the first attempt failed with
LaunchServices error -10810), so it is written to `~/Library/Logs/ChargeBridgeGateway.log`.

## 3. Gateway (`gateway/`)

Advertises the service, serves the identity, accepts framed JSON commands and translates them to the verified EVerest MQTT API
(`docs/BLE-PROTOCOL.md`, `docs/M2-report.md` §10). It holds **no charging state machine**:
- Status comes only from `everest_api/evse_manager_1/var/session_info`, `.../var/powermeter` and `everest_api/ocpp/var/connection_status`.
- `START_CHARGING` publishes the token to `everest_api/dummy_token_provider/cmd/provide`; it succeeds only if EVerest leaves
  `AuthRequired` within 7 s. `STOP_CHARGING` publishes `everest_api/evse_manager_1/cmd/stop_charging` and succeeds only when EVerest leaves
  the active states.
- A refused token gives `NOT_AUTHORIZED` (inferred from EVerest's state; the MQTT API has no explicit result).
- Facts learned from live EVerest: after `stop_charging` the state goes `FinishedEVSE` then stays `ChargingPausedEVSE`; before a new
  session EVerest still reports the previous session's energy (the gateway labels it `energyScope: previous`).
- It does not depend on the backend, CitrineOS or internet: it kept working while the charger was isolated.

## 4. Android BLE transport

`mobile/src/transport/ble/` (`protocol.ts`, `BleTransport.ts`) implements `ChargingTransport` using `react-native-ble-plx`: permission
handling by Android version (API 31+: `BLUETOOTH_SCAN`/`CONNECT`, else location), adapter state, bounded 12 s scan filtered by the service
UUID, connect with MTU 247, discovery, identity read, response and status subscriptions, request ids, length-prefixed framing with
fragmentation, timeouts, bounded reconnect (1, 2, 4, 8 s) and cleanup of subscriptions. Android 15 showed the real "nearby devices"
permission prompt, which you accepted. The existing screens were extended, not redesigned: a transport selector, a Bluetooth status pill,
the **Connect locally (Bluetooth)** button (now enabled), local authorization result, verified identity, a Bluetooth section in
Diagnostics, and the local session id in the Session screen. 8 mobile unit tests pass, including framing and fragmentation.

Design decisions:
- **The transport is explicit** and is never switched automatically. One shared operation record blocks a new request on either transport
  while one is unresolved, so an uncertain cloud command cannot silently be replaced by a BLE command.
- **A BLE write or a successful BLE acknowledgement never means charging.** The state shown is the gateway's report of EVerest's state;
  Start shows "Charging" only once EVerest reports `Charging`.
- **No OCPP transaction id offline.** Sessions started over BLE show "OCPP transaction ID: not known (local session)" and a local
  correlation id (`L-1796091301-4358`). The mapping to the CitrineOS transaction was established afterwards only by timing and energy (§6): it is **not**
  stored and was never fabricated.
- **Identity:** the app accepts only `chargerId == cp001` and protocol version 1. The Android peripheral id is shown in diagnostics.
  This is an identity check, not authentication.

## 5. Verification sequence (22 steps)

Times are local (UTC+5:30) unless noted; CitrineOS timestamps are UTC.

| # | Step | Result |
|---|---|---|
| 1 | Cloud charging on the physical phone | **Done** (USB attached, `adb reverse` for the backend): started in the app, backend `charging`, tx `77b46c0d-7615-4792-989c-bb0d9ee3d1a1`, stopped from the app, 0.094 kWh (screenshot 16). An earlier cloud attempt failed only because EVerest's 120 s plug-in window had expired; replugging fixed it |
| 2 | Stop and prepare the simulated EV | Done |
| 3 | `CB000001` on the local list | `AUTH_LIST` 1 entry, version 4, checked before the run |
| 4 | Isolate the charger | `./infra/isolate.sh on` at 07:40:37 |
| 5 | EVerest disconnected from OCPP | `connection_status=disconnected` |
| 6 | Local MQTT available | Gateway and `session_info` kept working throughout |
| 7 to 9 | Airplane mode on, Bluetooth back on, Wi-Fi and mobile data off | You did this; confirmed by adb before unplugging: `airplane=1 bluetooth=1 wifi=0`, `Active default network: none` |
| 10 | USB disconnected | You did this; `adb devices` was empty during the run |
| 11 | Discover and connect | Gateway: `07:44:32 central subscribed` (BLE connect and identity read) |
| 12 | Verify identity | App log: `connected to CB-cp001, identity cp001 verified` |
| 13 | Start charging over BLE | `07:45:00.915 <- START_CHARGING`, `MQTT publish … token=CB000001`, `07:45:01.380 AuthRequired -> Preparing`, ack `authorized by EVerest`, `07:45:03.380 Preparing -> Charging` |
| 14 | EVerest charging state | `Charging 242 Wh` read from `session_info` on the Mac while OCPP was `disconnected`, 10 events queued, CitrineOS transaction count unchanged at 27 |
| 15 | Real meter values over BLE | You saw energy rising on the phone; EVerest read 242 Wh, then 547 Wh at the reconnect |
| 16 | Close and reopen the app | `07:47:07 central unsubscribed … EVerest keeps its state (charging is not affected)` |
| 17 | Reconnect and recover | `07:47:25 central subscribed`, `GET_ACTIVE_SESSION ok`; you confirmed the session was shown as still charging. EVerest read `Charging 547 Wh` at that moment |
| 18 | Stop over BLE | `07:48:13.822 <- STOP_CHARGING`, `MQTT publish …/cmd/stop_charging`, `Charging -> FinishedEVSE (563 Wh)`, ack `ok EVerest state FinishedEVSE`, final `ChargingPausedEVSE 564 Wh` |
| 19 | Transaction queued by EVerest | libocpp `TRANSACTION_QUEUE`: tx `fbf6743d-833c-4ff5-827a-50ee373c1eb6`, 22 `TransactionEvent` messages, `Started` seqNo 0 … `Ended` seqNo 21 (`StopAuthorized`), all `offline=1`; CitrineOS still had 27 transactions |
| 20 | Restore connectivity | `./infra/isolate.sh off`, `connection_status=connected` |
| 21 | OCPP reconnects | Queue drained to 0; `TransactionEvent` x22 delivered |
| 22 | Exactly once in CitrineOS | See §6 |

The release APK ran with **no Metro, no `adb reverse` and no network** (verified: `adb reverse --list` empty and Metro not running before the
test, airplane mode on, USB unplugged). The offline claim therefore holds for the phone and the charger. The Mac, the gateway and
the EVerest containers were of course still running on the Mac.

## 6. OCPP synchronization evidence

After `isolate.sh off`:
- CitrineOS `Transactions`: 27 to **28**, exactly one row for `fbf6743d-833c-4ff5-827a-50ee373c1eb6`, `isActive=f`, `stoppedReason=Local`, `totalKwh=0.563`, start 02:15:01 and end 02:18:14 (UTC), i.e. the original event times, not the sync time.
- `TransactionEvents` for it: 22 rows, 22 distinct seqNo, min 0, max 21, all `offline=true`. No duplicates, no gaps.
- Open transactions: 0. EVerest queue: 0.
- Energy: the BLE ack reported 563 Wh at the stop, CitrineOS stored 0.563 kWh, and EVerest's last `session_info` read 564 Wh.
- The offline session's CitrineOS transaction id was **not** known to the phone or the gateway. It was identified afterwards by it being the only new transaction (matching start time, 563 Wh and 22 events).

## 7. Additional checks

| Check | Result |
|---|---|
| Unknown token rejected while offline | **Done.** Gateway configured with `DEADBE01`, charger isolated: `START_CHARGING ERROR NOT_AUTHORIZED … (state still AuthRequired)`; EVerest log `Result for token … hash: DFD1ED20FC0D7F27: REJECTED`; `TRANSACTION_QUEUE` stayed 0, so no session was created (screenshot 17) |
| Incorrect charger identity rejected | **Done.** Gateway advertising `cp999`: the app connected, read the identity and refused: "charger identity "cp999" does not match expected "cp001"" (screenshot 15). Android exposed the Mac's real Bluetooth address as the peripheral id; the address is cropped from the committed screenshot |
| BLE disconnect does not stop charging | **Done.** App closed (unsubscribe at 07:47:07); EVerest kept charging (547 Wh at reconnect) |
| BLE reconnection restores status | **Done** (step 17) |
| Repeated start interactions | **UI protection only.** The shared operation record disables both buttons while a request is unresolved (unit-tested; verified on the iOS simulator in M4 for cloud). Two rapid taps were not tried on the phone over BLE. The gateway also rejects a second start (`COMMAND_IN_PROGRESS`, `ALREADY_ACTIVE`), but that was not exercised over BLE. **Neither is persistent exactly-once processing:** the gateway guard lives in memory and request ids are not stored |
| M1 to M4 behaviour | Cloud charging works on the physical phone (step 1); backend unchanged. The smoke test (`server/scripts/smoke.sh`) was not rerun in M5 |
| TypeScript | `tsc --noEmit` passes in `mobile/` and `server/`; 8 mobile and 12 server unit tests pass |

## 8. Unverified or partial

1. **The phone-side log of the offline run is incomplete.** The app writes its events to logcat; the part from the first process (BLE connect, start, identity verified, Charging) was
   retrieved (`docs/m5-android-app-log.txt`), but nothing was captured from the second process (after the app restart), most likely because the ring buffer rolled. The reconnect and the on-screen "still charging"
   are supported by your report and by the gateway log, not by phone logs or screenshots (the phone cannot be screenshot over adb while USB is unplugged).
2. Phone screenshots exist for the USB-attached stages only (cloud, BLE connect, BLE charging, rejections). There is no screenshot of the offline stage.
3. Meter values over BLE were seen by you on the phone; the committed screenshot (14) is from the earlier USB-attached BLE session (0.138 kWh, 10.8 kW).
4. Only one phone model and one Android version. iOS was not tested.
5. Parts of the BLE flow were checked by one run each, not repeated (no reliability statistics).
6. The 120 s EVerest plug-in window forced me to plug the EV automatically after BLE verification (a helper script); this is a simulator procedure, not part of the product.

## 9. Security limitations (nothing below is implemented)

- **No BLE pairing or encryption.** Characteristics are readable and writable by any central in range. Any BLE central could read the charger status and send START or STOP.
- **No device authentication:** `cp001` is a claimed identity only; the service UUID is public in this repo. Android may expose the BLE address, it can be randomized, iOS never exposes the real address, and the gateway `instance` id changes every run, so none is a stable identity.
- **No user authentication, no replay protection, no rate limiting.** Authorization is whatever EVerest's local list and cache say, for a fixed test token (`CB000001`) held by the gateway.
- Production would need authenticated encrypted links (LE Secure Connections or a signed challenge), credential protection and replay protection.
- The release APK is signed with the debug keystore; cleartext HTTP is enabled in the dev build.

## 10. Issues found during M5

1. The macOS gateway crashes when started as a bare binary and fails with LaunchServices -10810 if its log is under `~/Desktop` (§2).
2. UI-driving mistakes of mine, not product bugs: my tap helper first matched the hint text instead of the button, so my first cloud start taps did nothing and the EV's plug-in
   window expired. The hint text on the Start button also wrongly said "Backend unreachable" in Bluetooth mode (fixed: "Not connected").
3. `console.log` to logcat is the only phone-side audit trail; a persistent in-app log would have closed gap §8.1.
4. Metro's default port 8081 is taken on this Mac, so the debug build needs `adb reverse tcp:8081 tcp:8083`.

## 11. Final state

Stopped: the gateway, Metro. `adb reverse` rules removed. Running: CitrineOS and EVerest (7 containers), the backend on `127.0.0.1:4000`.
Charger `connected` to CitrineOS, EV unplugged, state `available`, `TRANSACTION_QUEUE` 0, no open transactions (28 transactions in total, all
ended). The phone is out of airplane mode with the M5 release build installed. Nothing in M5 is committed. `mobile/android/`, `gateway/build/`, `node_modules` are git-ignored.

## 12. Remaining blockers and next step

- No blocker for the POC's offline path. For anything beyond it: BLE security (§9), a way for the phone to learn the OCPP transaction id after sync (for example reading it from the backend by time and energy, or the gateway reading libocpp's database), and a persistent on-device log.
- Recommended M6: harden what the demo depends on (an in-app persistent event log, a pairing or challenge step on the Command characteristic, a second phone or an iPhone), then rerun `smoke.sh` and `offline-tx.sh` against the final build and commit.
