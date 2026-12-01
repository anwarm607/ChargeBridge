# M2 report: offline charging and transaction recovery

Date: 2026-12-01. **Status: all 8 acceptance criteria met on the final scripted run.** There is one
unresolved reliability issue (§9.1) and one finding on CitrineOS duplicate-event handling (§8).
Hardware is simulated (EVerest `YetiSimulator` and `EvManager`). The OCPP stack, libocpp's SQLite
persistence, CitrineOS and the MQTT API are real.

## 1. What changed

| File | Change |
|---|---|
| `infra/everest/docker-compose.yml` | Named volume `everest_ocpp201-data` mounted at `/tmp/ocpp201` (libocpp `CoreDatabasePath`), `stop_grace_period: 30s` |
| `infra/lib.sh` | Shared helpers (MQTT, SQL, JWT, OCPP calls, polling) |
| `infra/isolate.sh` | `on` / `off` / `status`: disconnects the charger from the `citrineos` Docker network only |
| `infra/offline-tx.sh` | The full reproducible offline test (`RESTART=1` recreates the charger while isolated) |

## 2. Persistent storage

The libocpp core DB is a single SQLite file, `/tmp/ocpp201/cp.db`, with journal mode `delete`, so
there are no `-wal` or `-shm` side files. It holds `TRANSACTION_QUEUE`, `NORMAL_QUEUE`,
`AUTH_LIST`, `AUTH_LIST_VERSION`, `AUTH_CACHE`, `METER_VALUES` and `AVAILABILITY`. The container
runs as root and the volume is `root:root 755`, so no ownership change was needed.

Not persisted, and not needed: the device model DBs (`device_model_storage.db` and similar) are
rebuilt from the image plus the `start.sh` patches on every start. This is how
`SupportedOcppVersions=ocpp2.0.1` and `OfflineTxForUnknownIdEnabled=false` are re-applied.
`/tmp/everest_ocpp_logs` (message logs) is not persisted.

**Image-seeded cache surprise.** The first start with an empty volume copies the image's `cp.db`.
That file already contained 2 `AUTH_CACHE` rows (demo tokens, `LAST_USED` in 2025). I removed
them with the supported OCPP `ClearCache` (Accepted), so offline authorization is not widened by
tokens nobody chose.

**Persistence result: PASS.** The charger container was recreated while isolated
(`264096ad4ed3 -> f99bb95cb70c`, then `f99bb95cb70c -> 31df8b814ba7`). The same 4 and 3
queued `TransactionEvent` messages were present afterwards, with the same transactionId, and
`AUTH_LIST` (1 entry, version 1) survived. The only addition was one queued
`SecurityEventNotification` (`StartupOfTheDevice`) from the restart. I never edited the DB; all
`cp.db` access was read-only `select`.

## 3. Local authorization

Commands (CitrineOS dev JWT in the `authorization` header):
```
POST /ocpp/2.0.1/evdriver/sendLocalList  {"versionNumber":1,"updateType":"Full","localAuthorizationList":[{"idToken":{"idToken":"CB000001","type":"ISO14443"},"idTokenInfo":{"status":"Accepted"}}]}
  cs -> {"status":"Accepted"}
POST /ocpp/2.0.1/evdriver/getLocalListVersion  -> cs {"versionNumber":1}
POST /ocpp/2.0.1/evdriver/clearCache -> cs {"status":"Accepted"}
```
`AUTH_LIST` held one hash-only row `f1bc9c13…|{"status":"Accepted"}`, and `AUTH_LIST_VERSION=1`.
`offline-tx.sh` now bumps the version on every run (v2 to v4 in the runs below).

GetVariables on the live charger: `AuthCtrlr.LocalAuthorizeOffline=true`, `LocalPreAuthorize=true`,
`OfflineTxForUnknownIdEnabled=false`, `AuthCacheCtrlr.Enabled=true`,
`LocalAuthListCtrlr.Enabled=true`. The script asserts `OfflineTxForUnknownIdEnabled=false` on every
run.

**Local list versus cache.**

| | Local Authorization List | Authorization Cache |
|---|---|---|
| Filled by | The CSMS, deliberately (`SendLocalList`) | The charger itself, from past online `Authorize` answers |
| Offline use | Authoritative while offline | Used too (`LocalAuthorizeOffline`) |
| Controlled by operator | Yes, versioned | No: entries appear as a side effect of online use and expire |
| Cleared by | `SendLocalList` Full | `ClearCache` |

The EVerest log shows which one answered: `Found valid entry in local authorization list` for the
offline CB000001 session. The cache re-fills with any token accepted online (it had 2 rows again
after my online runs). For the product, **the local list should be the deliberate offline
allow-list, and the cache is an unmanaged extra.** Note that a token authorized online earlier
stays valid offline through the cache even if it was never put on the list.

## 4. Network isolation (`infra/isolate.sh`)

`isolate.sh on` runs `docker network disconnect citrineos everest-manager-1`. The charger stays on
`everest_net`, so the MQTT broker, Node-RED and the EV simulator keep working. It then waits for
EVerest's own `everest_api/ocpp/var/connection_status` to read `disconnected`. Evidence:
- `connection_status=disconnected`, and `getent hosts citrine` inside the charger fails (DNS
  NXDOMAIN, also seen in the EVerest log as `CLIENT_CONNECTION_ERROR: [DNS NXDOMAIN]`).
- Local MQTT keeps publishing `session_info`.
- **CitrineOS lags.** `ChargingStations.isOnline` stayed `t` for about 110 s after the cut (60 s ping
  interval), so tests rely on the **EVerest status, never on CitrineOS's**.
- After a container recreation, `connection_status` is `unknown` for a while, not `disconnected`.
  The script treats "not `connected`" as offline.

## 5. Offline transaction (final scripted run, `./infra/offline-tx.sh`)

```
PASS: local authorization list v4 installed (charger AUTH_LIST_VERSION=4)
PASS: OfflineTxForUnknownIdEnabled=false
PASS: EVerest connection_status=disconnected, citrine unreachable from charger; local MQTT: Unplugged 0 Wh
PASS: offline Charging started: Charging 2 Wh
   mid-session: Charging 124 Wh
   offline transactionId=c7c3c7d2-1d1a-463c-9bc4-4b771f87f7f8, final charger energy: ChargingPausedEVSE 124 Wh
   queued: Started|0|1|Authorized|0        (eventType|seqNo|offline|triggerReason|attempts)
   queued: Updated|1|1|ChargingStateChanged|0
   queued: Ended|2|1|StopAuthorized|0
PASS: offline transaction completed locally, queued (3 messages), NOT in CitrineOS
PASS: unknown token REJECTED, state still AuthRequired, no new transaction events queued
PASS: offline transaction c7c3c7d2-… present exactly once (3 events, seqNo 0..2, all original)
```
Sequence used (all local): plug in the simulated EV, publish the token to
`dummy_token_provider/cmd/provide`, then `carsim draw_power_regulated 16,3`, then
`evse_manager_1/cmd/stop_charging`. EVerest log for the same flow: `Found valid entry in local
authorization list`, then `Result for token … ACCEPTED`, then `Transaction Started`.
Before reconnection, CitrineOS's `Transactions` count was unchanged and the transactionId was
absent.

**Unknown token `DEADBE01`** (valid 8-hex ISO14443 format, on neither list nor cache): EVerest log
`Result for token … hash: DFD1ED20FC0D7F27: REJECTED`, state stayed `AuthRequired`, and
`TRANSACTION_QUEUE` stayed at the same count (no transaction was created). Rejection is real, not
a timeout.

## 6. Reconnect and synchronization

`isolate.sh off` then produced this order in CitrineOS `OCPPMessages` (final run):
`BootNotification` (Accepted), then three `TransactionEvent` calls with the **original messageIds**
(`02fa643f…`, `4c7ad4e5…`, `06d19cbc…`), each answered by the CSMS (the `Ended` reply carries
`totalCost:0`), then `StatusNotification`. The charger queue went from 3 to 0 messages.

CitrineOS DB for `c7c3c7d2-1d1a-463c-9bc4-4b771f87f7f8`:
```
isActive=f  stoppedReason=Local  totalKwh=0.124  start 00:18:48.604  end 00:19:32.520
seqNo 0 Started  Authorized            offline=t  00:18:48.604
seqNo 1 Updated  ChargingStateChanged  offline=t  00:18:50.147
seqNo 2 Ended    StopAuthorized        offline=t  00:19:32.520
```
Timestamps are the charger's original event times, not the sync time. `offline=t` is preserved.
Exactly one `Transactions` row, and the total count grew by exactly 1. Energy: the charger showed
124 Wh at the end and CitrineOS stored 0.124 kWh. In the very first manual run the charger showed
175 Wh and CitrineOS stored 0.174 kWh (Transaction.End value; the MQTT `charged_energy_wh` is
sampled about 1 s later).

Manual first run (`a2522197-2a4e-4488-9982-02862583897a`, 4 events, seqNo 0 to 3) and the run
with a charger recreation (`49d180df-927c-4f87-be3c-16afd7ca2608`, 3 events) synchronized
identically.

## 7. Test runs

| Run | Result |
|---|---|
| Manual (isolate, token, charge, stop, unknown token, recreate, reconnect), tx `a2522197` | PASS |
| `RESTART=1` run 1, tx `76b75a55` | **Script FAIL** at queue check: macOS `wc -l` pads its output. Test state was fine; the tx synchronized after I restored the network. Fixed. |
| `RESTART=1` run 2, tx `49d180df` | **Script FAIL** after recreation: it required `connection_status=disconnected`, but the status is `unknown` right after boot. Fixed to "not connected". Steps 5 and 6 were then done by hand with the same checks: PASS |
| Final `./infra/offline-tx.sh`, tx `c7c3c7d2` | PASS (all asserts) |
| Idle isolate/restore cycle | tx 8 to 8, events 27 to 27, replayed TransactionEvent messages: 0 |

## 8. Duplicate and recovery checks

1. **Reconnect cycles do not duplicate.** After each synchronization and an extra idle cycle, the
   transaction count and event count were unchanged. The charger queue is deleted after an
   acknowledged send, so a clean reconnect never resends. This only shows that *repeated clean
   cycles don't duplicate*. It is **not** an idempotency test.
2. **Idempotency test with real duplicate delivery.** True duplicate delivery from the charger
   needs a lost ack, which I could not reproduce deterministically through supported interfaces.
   Instead, with the real charger isolated and CitrineOS showing it offline, I connected a
   Node WebSocket client as `cp001` (`ws://127.0.0.1:8081/cp001`, subprotocol `ocpp2.0.1`) and
   re-sent the 3 original raw frames with identical messageIds, seqNos and transactionId. That
   is the supported OCPP interface; no custom endpoint and no DB writes. The replay script was
   a throwaway under the scratchpad, not added to the repo. (A first attempt failed to connect
   while CitrineOS still considered the real charger connected.)
   Result: CitrineOS answered normally (`Accepted`, `{}`, `totalCost:0`).
   - **Transactions: 8 to 8.** One logical transaction per transactionId, no duplicate transaction,
     `totalKwh` unchanged at 0.124.
   - **TransactionEvents: 27 to 30.** Each of seqNo 0, 1, 2 now exists **twice**.
   CitrineOS v2.1.0 therefore keys the transaction on `transactionId` but does **not** de-duplicate
   individual events by (transactionId, seqNo). Duplicate delivery would not create a second
   charging session or double the energy, but it would leave duplicate event rows. This is a
   limitation of the CSMS, not the charger, and was not changed. The 3 duplicate rows from this
   test remain in the DB.
3. Duplicate *commands*: `RequestStartTransaction` / `RequestStopTransaction` were not
   replayed. A second RequestStop for a stopped tx is simply rejected by the charger (see §9.1).

## 9. Unresolved issues and failed tests

1. **Restart during an active session leaves an orphan transaction in CitrineOS.** I restarted
   the charger container while charging online (tx `55bd9778-3978-404e-a069-978723082c58`, 117 Wh
   at restart). Afterwards: the EV simulator was `Unplugged` (it lives in the same container, so
   this is a simulation artifact), `cp.db` held 0 queued messages, **no `Ended` event was ever
   sent**, and CitrineOS still shows the transaction `isActive=t, totalKwh=0`. A supported
   `RequestStopTransaction` for it was answered `Rejected` by the charger (it does not know the
   transaction). **The session is not resumed and not closed.** No supported way to close it
   was found, and I did not edit the CSMS DB. This row is left in place and is the only open
   transaction. Impact for M3 to M5: the app must not trust an `isActive` flag in CitrineOS
   alone, and the product needs a policy for orphaned sessions (CSMS-side timeout or manual
   close). This also confirms that an interrupted active session does not resume after a charger
   restart. The completed-and-queued case in §2 does survive.
2. CitrineOS online status lags by about 110 s (§4).
3. CitrineOS stores duplicate event rows on duplicate delivery (§8).
4. The cache is unmanaged (§3), and the image ships with 2 pre-seeded cache entries.
5. An earlier M1 run produced a transaction with `totalKwh=-0.044` (`9bf0d403`, meterStart 0.107):
   the simulated meter was reset by a container recreation between runs. Not an M2 bug, but it
   shows that simulated meter registers are not persistent across recreation.
6. The `info/var/info` topic published nothing within 25 s, so device information comes from the
   topics in §10.
7. Not tested: long offline periods (queue size and `MessageAttempts` limits), power loss during
   a *write*, clock drift, or more than one offline session in one outage.

## 10. Local MQTT interface for M3 and M5

Broker: `127.0.0.1:1883`, no auth, plain MQTT. Reachable with
`docker exec everest-mqtt-server-1 mosquitto_{sub,pub} …`. Observed behavior: state topics are
published about once per second and are **not** retained (a new subscriber gets its first value
within about 1 s). Payloads below are copied from the running charger.

| Purpose | Direction / topic | Payload |
|---|---|---|
| Connected EVSEs | sub `everest_api/connectors` | `["evse_manager_1","evse_manager_2"]` (use `evse_manager_1`) |
| **Charger status / session state** | sub `everest_api/evse_manager_1/var/session_info` | `{"active_enable_disable_source":{"priority":10000,"source":"Unspecified","state":"Unassigned"},"charged_energy_wh":0,"charging_duration_s":69,"datetime":"2026-12-01T00:23:48.350Z","discharged_energy_wh":0,"latest_total_w":0.0,"permanent_fault":false,"state":"Unplugged"}` |
| OCPP link | sub `everest_api/ocpp/var/connection_status` | plain text `connected` / `disconnected` / `unknown` (briefly after boot) |
| **Device info** | sub `everest_api/evse_manager_1/var/hardware_capabilities` | `{"max_phase_count_import":3,…,"max_current_A_import":32.00,"min_current_A_import":6.00,"max_current_A_export":16.00,"connector_type":"IEC62196Type2Cable"}` |
| | sub `everest_api/evse_manager_1/var/limits`, `…/selected_protocol`, `…/telemetry`, `everest_api/errors/var/active_errors` | `{"uuid":"evse_manager_1","nr_of_phases_available":3,"max_current":16.00}`, `Unknown`, `{"temperature":25.00,"fan_rpm":1500.00,…}`, `[]` |
| | OCPP-side identity (not on MQTT) | vendor `EVerestVendor`, model `EVerestModel`, serial `012345678`, fw `1.0`, station id `cp001` |
| **Meter readings** | sub `everest_api/evse_manager_1/var/powermeter` | `{"timestamp":"2026-12-01T00:23:48Z","meter_id":"YETI_POWERMETER","energy_Wh_import":{"total":0.00,"L1":0.00,…},"power_W":{"total":0.00,…},"voltage_V":{…},"current_A":{…},"frequency_Hz":{…}}`. During a session `session_info.charged_energy_wh` and `latest_total_w` are the simplest values (observed 124 Wh at 16 A, 3 phases, about 10.6 kW simulated) |
| **Authorization** | pub `everest_api/dummy_token_provider/cmd/provide` | `{"id_token":{"value":"CB000001","type":"ISO14443"},"authorization_type":"RFID","connectors":[1]}`. This is a **test-only provider module** (`DummyTokenProviderManual`). For production the gateway needs a real `auth_token_provider` implementation or the same topic. Do **not** add `"prevalidated":true` |
| **Start charging** | there is **no start command**. Start = EV plugged in (`session_info.state` = `AuthRequired`) **then** an accepted token. After a good token the state goes `Preparing`, then `Charging` once the EV requests power | Observed offline: `AuthRequired` to `Preparing` in under 1 s |
| **Stop charging** | pub `everest_api/evse_manager_1/cmd/stop_charging` | empty string `''`. State goes to `ChargingPausedEVSE`; the transaction ends with `stoppedReason=Local` (trigger `StopAuthorized`). Related: `…/cmd/pause_charging`, `…/cmd/resume_charging` (not exercised) |
| **Session events** | sub `session_info` and watch `state` transitions (observed: `Unplugged`, `AuthRequired`, `Preparing`, `Charging`, `ChargingPausedEV`, `ChargingPausedEVSE`) | There is no dedicated session-event or transaction-id topic on MQTT |
| **Active session recovery** | sub `session_info` | After an app/gateway restart, read `state`, `charged_energy_wh` and `charging_duration_s` within 1 s. **The MQTT API exposes no transactionId and no token for the active session**, so the gateway must keep its own mapping (token to start time) or read it from the OCPP/CitrineOS side. The charger itself does not resume a session across its own restart (§9.1) |
| Simulated EV (test only) | pub `everest_external/nodered/1/carsim/cmd/modify_charging_session` | `iec_wait_pwr_ready;sleep 3600` (plug), `draw_power_regulated 16,3;sleep 3600` (charge), `unplug`. `…/execute_charging_session` is ignored while a queue is running, so use `modify_charging_session` |

## 11. Final state

Running and healthy: CitrineOS (4 containers) and EVerest (manager, mqtt, node-red). The charger is
`connected` on both networks, `TRANSACTION_QUEUE=0`, `AUTH_LIST` v4 with 1 entry, EV unplugged,
`OfflineTxForUnknownIdEnabled=false`. CitrineOS has 9 transactions: 8 completed, plus the one orphan
`55bd9778` (§9.1). All ports remain bound to 127.0.0.1. Nothing was committed.

## 12. Recommended next step (M3)

Build the Node/Fastify gateway around the §10 topics and expose a thin local API, still with no BLE:
`status` (from `session_info` and `connection_status`), `authorize+start` (plug check, then publish the
token) and `stop`. Decide the orphan-session policy in §9.1 first, since the mobile app's "recover
active session" feature depends on it.
