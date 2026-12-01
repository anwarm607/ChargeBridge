# M1 report: infrastructure and OCPP feasibility

Date: 2026-12-01. **Status: M1 acceptance criteria met.** The preferred extra outcome, a full
charging transaction, also passed. The online-transaction script was run three times, including
two runs back to back.

Every result below was observed on this machine. Electrical hardware is **simulated**: the
EVerest `YetiSimulator` board and the `EvManager` car simulator stand in for real equipment. The
software integrations are **real**: EVerest with libocpp talks to CitrineOS over WebSocket,
CitrineOS stores to Postgres, and the local API runs over MQTT.

## 1. Environment

| Item | Value |
|---|---|
| Host | macOS (Darwin 24.6.0), Apple M4, arm64, 10 cores, 24 GB RAM, 202 GB free |
| Container runtime | None was installed. Added Colima 0.10.3 (VZ + Rosetta, 6 CPU / 10 GB / 60 GB), Docker client 29.10.1 / engine 29.5.2, Compose 5.8.1 |
| Node / package managers | Node v24.18.0, npm 11.16.0, pnpm 11.18.0 (yarn absent) |
| Port conflicts | `node` already listens on `*:3000`, so the CitrineOS operator UI (port 3000) is not started. Ports 5000/7000 (ControlCenter) and 9000/9001/9092 (java) do not conflict. |

## 2. Versions (pinned)

| Component | Version | Source / notes |
|---|---|---|
| CitrineOS server | `ghcr.io/citrineos/citrineos-server:v2.1.0` (latest stable, 2026-10-21), image `sha256:45aedf1e…` | Upstream compose from tag `v2.1.0` plus `infra/citrineos.override.yml` |
| PostgreSQL / PostGIS | `postgis/postgis:16-3.5` (PostgreSQL 16.9), amd64 under Rosetta | Upstream pin |
| RabbitMQ | `rabbitmq:3.13-management` (3.13.7) | Upstream uses the floating `3-management` tag; pinned here |
| Hasura | `hasura/graphql-engine:v2.40.3.cli-migrations-v3` | Upstream pin |
| EVerest | `ghcr.io/everest/everest-demo/manager:2025.6.1-dt-esdp`, native arm64, everest-core **2025.6.0** (read from the image's CMakeLists) | The tag CitrineOS v2.1.0 itself pins (`apps/ocpp-server/package.json`) |
| libocpp | v0.28.0 | From everest-core 2025.6.0 `dependencies.yaml` (not read from the binary) |
| EVerest MQTT / Node-RED | `everest-demo/mqtt-server` and `everest-demo/nodered` `2025.6.1-dt-esdp` | |
| OCPP | **2.0.1**, negotiated as WebSocket subprotocol `ocpp2.0.1` | See §4 |

Why not the newest EVerest (2026.10.0): CitrineOS's official integration pins
`2025.6.1-dt-esdp`, and that combination is the supported one. A newer `everest-demo` tag is not
needed for M1.

## 3. What was built and why it differs from upstream

The official CitrineOS EVerest workflow (`apps/ocpp-server/everest/`) is reused. Its `Dockerfile`
and `start.sh` were copied (Apache-2.0) into `infra/everest/`, with these changes:

1. **OCPP 2.0.1 instead of 2.1.** Upstream `start:everest` defaults to `OCPP_VERSION=2.1`. Setting
   2.0.1 alone was **not enough**. libocpp still offers `SupportedOcppVersions=ocpp2.1,ocpp2.0.1`,
   CitrineOS picks 2.1, and the first connection was recorded as `subprotocol=ocpp2.1`.
   `start.sh` now limits that offer to `ocpp2.0.1`.
2. **`OfflineTxForUnknownIdEnabled` forced to `false`.** The demo device model reported `true`
   (GetVariables, §6), which allows unrestricted offline charging and breaks a project rule. It is
   now `false`, verified on the live charger.
3. **Networking.** The manager joins the `citrineos` Docker network and targets
   `ws://citrine:8081/cp001`. Upstream uses `host.docker.internal`, but every host port here is
   bound to `127.0.0.1`.
4. Images run natively on arm64 (upstream forces `linux/x86_64`). MQTT is exposed on
   `127.0.0.1:1883` for M2.

## 4. Running services and OCPP connection evidence

`docker ps`: citrine, ocpp-db, amqp-broker and graphql-engine are healthy; everest manager,
mqtt-server and nodered are up. Ports are listed in the README; all are on 127.0.0.1.

**EVerest log:**
```
ocpp:OCPP201 :: OCPP client successfully connected to server with version: ocpp2.0.1
ocpp:OCPP201 :: Received BootNotificationResponse: { "status": "Accepted" ...
```

**CitrineOS `WebsocketEvents`:**
```
1 | /cp001 | Open  | ocpp2.1   |      | 23:37:54   <- before fix 1
2 | /cp001 | Close | ocpp2.1   | 1006 | 23:40:35
3 | /cp001 | Open  | ocpp2.0.1 |      | 23:40:39   <- after fix 1
```

**CitrineOS `ChargingStations`:** `cp001 | isOnline=t | protocol=ocpp2.0.1 | EVerestVendor | EVerestModel | serial 012345678 | fw 1.0`

**CitrineOS `OCPPMessages` (raw frames, OCPP 2.0.1):**
```
cs   [2,"930cfc9b…","BootNotification",{"chargingStation":{"firmwareVersion":"1.0","model":"EVerestModel","serialNumber":"012345678","vendorName":"EVerestVendor"},"reason":"PowerUp"}]
csms [3,"930cfc9b…",{"currentTime":"2026-11-30T23:40:39.418Z","status":"Accepted","interval":60}]
cs   [2,"1da22937…","StatusNotification",{"connectorId":1,"connectorStatus":"Available","evseId":1,...}]
cs   [2,"6b482473…","StatusNotification",{"connectorId":1,"connectorStatus":"Available","evseId":2,...}]
cs   [2,"38802f31…","Heartbeat",{}]   csms [3,"38802f31…",{"currentTime":"2026-11-30T23:42:39.514Z"}]
```
Station-originated message counts on `ocpp2.0.1` at the time of writing: BootNotification 2,
StatusNotification 6, Heartbeat 8, Authorize 3, TransactionEvent 7, MeterValues 1,
SecurityEventNotification 2. The CSMS also sent GetVariables, GetLocalListVersion,
RequestStart/StopTransaction and CostUpdated, and the charger accepted each one.

## 5. Charging transaction evidence (online, through CitrineOS)

Flow: create IdToken `CB000001` (ISO14443) as Accepted in CitrineOS through Hasura GraphQL, then
`POST /ocpp/2.0.1/evdriver/requestStartTransaction`, then plug in the simulated EV (MQTT
`carsim/cmd/modify_charging_session`, 16 A, 3 phase), then
`POST /ocpp/2.0.1/evdriver/requestStopTransaction`.

```
csms RequestStartTransaction {"remoteStartId":1002,"evseId":1,"idToken":{"idToken":"CB000001","type":"ISO14443"}}
cs   -> {"status":"Accepted"}
cs   Authorize {"idToken":{"idToken":"CB000001","type":"ISO14443"}}  -> {"idTokenInfo":{"status":"Accepted"}}
cs   TransactionEvent Started  (triggerReason RemoteStart, Transaction.Begin 0.0 Wh)
cs   TransactionEvent Updated  {"chargingState":"Charging","transactionId":"42c4c6cd-f884-48ed-90c8-638aa88155c6"}
cs   TransactionEvent Updated  (MeterValueClock, 268 Wh)
csms RequestStopTransaction {"transactionId":"42c4c6cd-…"} -> Accepted
cs   TransactionEvent Ended    (RemoteStop, stoppedReason Remote, Transaction.End 273.0 Wh)
```
CitrineOS `Transactions`:
```
42c4c6cd-f884-48ed-90c8-638aa88155c6 | isActive=f | stoppedReason=Remote | totalKwh=0.273 | remoteStartId=1002 | 23:43:26 → 23:45:01
```
`TransactionEvents` seqNo 0 to 3 (Started, Updated, Updated, Ended), all `offline=false`.
`infra/online-tx.sh` repeated this twice more: tx `d5cb0eef…` (0.106 kWh) plus one more run.
After all tests, `Transactions` has 4 rows with 4 distinct transactionIds and no duplicates.

## 6. Integration points for M2 (verified on the running charger unless noted)

**Local MQTT API** (broker `127.0.0.1:1883`, EVerest `API` module; live topics observed):

| Need | Topic | Verified |
|---|---|---|
| Charger status | `everest_api/connectors`, `everest_api/evse_manager_1/var/session_info` (`state`: Unplugged / Charging / ChargingPausedEVSE / …, `charged_energy_wh`, `charging_duration_s`, `latest_total_w`), `…/var/powermeter`, `…/var/limits`, `…/var/hardware_capabilities` | yes |
| OCPP link state | `everest_api/ocpp/var/connection_status` (`connected` / `disconnected`) | yes |
| **Local authorization** (`auth_token_provider`) | publish `everest_api/dummy_token_provider/cmd/provide` with `{"id_token":{"value":"CB000001","type":"ISO14443"},"authorization_type":"RFID","connectors":[1]}`. This goes to the `DummyTokenProviderManual` module, then the `Auth` module, then validation by OCPP201 (CSMS, local list or auth cache). Never set `prevalidated`. | yes, online: Authorize, then tx Started |
| Start charging locally | Provide the token as above and plug in. TxStartPoint is `PowerPathClosed`, so the transaction starts once the token is authorized and the EV is connected. The API module has **no** "start" command, by design. | yes |
| Stop charging locally | publish `everest_api/evse_manager_1/cmd/stop_charging` | yes: tx Ended, `stoppedReason=Local`, 0.077 kWh, recorded in CitrineOS |
| Pause / resume / limits | `…/cmd/pause_charging`, `…/cmd/resume_charging`, `…/cmd/set_limit_amps` | source only |
| Simulated EV (test only) | `everest_external/nodered/1/carsim/cmd/{enable,execute_charging_session,modify_charging_session}` | yes |

**Offline authorization settings** (OCPP GetVariables through CitrineOS, after fix 2):
`AuthCtrlr.LocalAuthorizeOffline=true`, `LocalPreAuthorize=true`,
`OfflineTxForUnknownIdEnabled=false`, `AuthorizeRemoteStart=true`, `AuthCacheCtrlr.Enabled=true`,
`LocalAuthListCtrlr.Enabled=true` (Entries=0), `TxCtrlr.TxStartPoint=PowerPathClosed`,
`TxStopPoint=EVConnected,Authorized`, `OCPPCommCtrlr.OfflineThreshold=60`,
`HeartbeatInterval=1800`. Offline authorization therefore uses the **Local Authorization List**,
pushed with CitrineOS `POST /ocpp/2.0.1/evdriver/sendLocalList`, plus the **Authorization
Cache**. The cache already holds `CB000001`: the log shows "Found valid entry in AuthCache", and
libocpp's `AUTH_CACHE` table has 3 rows.

**Isolating OCPP while keeping local MQTT:** `docker network disconnect citrineos
everest-manager-1`. Within 20 s `everest_api/ocpp/var/connection_status` became `disconnected`,
while MQTT `session_info` kept publishing. `docker network connect …` brought it back to
`connected`, with a new `WebsocketEvents` Open on `ocpp2.0.1`. As an alternative, the OCPP201
module config `EnableExternalWebsocketControl: true` adds `everest_api/ocpp/cmd/disconnect|connect`
(source only, not enabled).

**Offline persistence and resync:** libocpp SQLite at `/tmp/ocpp201/cp.db` inside the manager
container, with tables `TRANSACTIONS`, `TRANSACTION_QUEUE`, `NORMAL_QUEUE`, `METER_VALUES`,
`AUTH_CACHE`, `AUTH_LIST` and `AUTH_LIST_VERSION`. libocpp queues TransactionEvents (with
`offline=true` and `seqNo`) and replays them on reconnect. Offline charging plus resync was **not
yet run** in M1.

## 7. Commands executed (essentials)

```bash
brew install colima docker docker-compose
colima start --cpu 6 --memory 10 --disk 60 --vm-type vz --vz-rosetta --arch aarch64
./infra/up.sh                # clone citrineos-core v2.1.0, compose up, build + start EVerest
docker compose -f infra/everest/docker-compose.yml up -d --build --force-recreate manager   # after start.sh fixes
curl -X POST 127.0.0.1:8080/dev/token -d '{"roles":["admin"],"tenantId":1}'      # dev JWT
curl -X POST '127.0.0.1:8080/ocpp/2.0.1/monitoring/getVariables?identifier=cp001&tenantId=1' ...
./infra/online-tx.sh         # online transaction (3 runs)
docker exec everest-mqtt-server-1 mosquitto_pub -t everest_api/dummy_token_provider/cmd/provide -m '{...}'
docker exec everest-mqtt-server-1 mosquitto_pub -t everest_api/evse_manager_1/cmd/stop_charging -m ''
docker network disconnect|connect citrineos everest-manager-1
```

## 8. Unresolved issues and limitations

1. **libocpp state is not persistent.** `/tmp/ocpp201/cp.db` lives in the container filesystem, so
   recreating the container (`up --force-recreate`, `down`) loses queued offline transactions and
   the auth cache. A plain process or container restart keeps them. M2 should mount a volume there.
2. **CitrineOS detects a dropped charger slowly.** During the network cut, `ChargingStations.isOnline`
   stayed `t`, and the Close (1006) was logged about 24 s later. The WebSocket ping interval is
   60 s. This matters for the app's "charger online" display, not for charging.
3. **ISO14443 validation.** CitrineOS rejects ISO14443 tokens that are not 8 or 14 hex characters
   (`PropertyConstraintViolation`). `CBTEST01` failed; test tokens must be hex, e.g. `CB000001`.
4. **API auth:** the REST API needs a JWT. `/dev/token` is dev-only, and the M2 backend needs it.
   Hasura on :8090 has no admin secret (localhost only, dev mode, inherited from upstream).
5. The simulator image is large (4.15 GB compressed) and pulling the whole stack the first time took about 45 minutes on
   this network.
6. The demo config also runs a second EVSE (`evse_manager_2`). Upstream `start.sh` removes its OCPP
   component config, but the station still reports EVSE 2 status. This is harmless and ChargeBridge
   uses EVSE 1 only.
7. The car simulator's `execute_charging_session` is ignored while an earlier command queue is
   still running. Use `modify_charging_session` instead (`online-tx.sh` already does).
8. The EVerest `iso15118_charger` logs `Failed to read cert_info` at boot. This only affects the
   PnC/TLS path, which ChargeBridge does not use.

## 9. Recommended next step (M2)

Prove offline charging on the real stack before writing any BLE or mobile code:
1. Mount a volume at `/tmp/ocpp201` in the manager.
2. Push `CB000001` to the charger with CitrineOS `sendLocalList` (Full, version 1), then verify with
   `getLocalListVersion` and the libocpp `AUTH_LIST` table.
3. `docker network disconnect citrineos everest-manager-1`. Provide the token over MQTT, plug in,
   charge, and stop with `cmd/stop_charging`. Confirm that an unknown token is **rejected** offline.
4. Reconnect and verify that CitrineOS receives the queued TransactionEvents (`offline=true`,
   continuous `seqNo`) and that a single `Transactions` row exists per transactionId.
5. Only then build the thin Node/Fastify MQTT bridge that the BLE gateway will front.
