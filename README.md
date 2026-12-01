# ChargeBridge

EV charging proof of concept: online charging through CitrineOS (OCPP 2.0.1) and offline
charging over BLE with local authorization. The charger is the EVerest SIL simulator.
See `AGENTS.md` for scope and rules, and `docs/M1-report.md` for verified results.

Milestones: **M1** infrastructure and OCPP feasibility (done, `docs/M1-report.md`), **M2** offline
charging and transaction recovery (done, `docs/M2-report.md`). There is no mobile app or backend yet.

## Prerequisites

- Docker with Compose v2.24 or newer (the override uses `!override`). On Apple Silicon without
  Docker Desktop:
  ```bash
  brew install colima docker docker-compose
  ```
  ```bash
  mkdir -p ~/.docker/cli-plugins && ln -sfn /opt/homebrew/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose
  ```
  ```bash
  colima start --cpu 6 --memory 10 --disk 60 --vm-type vz --vz-rosetta
  ```
  Rosetta is needed because `postgis/postgis:16-3.5` is published for amd64 only. Every other
  image runs natively on arm64.
- About 15 GB of free disk inside the VM. The EVerest manager image alone is a 4.15 GB
  compressed download.
- git, curl and python3.

## Run

```bash
./infra/up.sh
```

The script clones citrineos-core `v2.1.0` into `infra/vendor/` (git-ignored), starts CitrineOS
and waits until it is healthy, then builds and starts EVerest. The first run spends most of its
time downloading images.

```bash
./infra/online-tx.sh
```

This runs one online charging session end to end: CitrineOS remote start, simulated EV plug-in,
CitrineOS remote stop. It then prints the transaction and its events from the CitrineOS DB.

```bash
./infra/down.sh
```

This stops everything. Add `--wipe` to also delete the CitrineOS DB and RabbitMQ data.

## Offline charging test (M2)

```bash
./infra/offline-tx.sh
```

This runs one full basement cycle:
1. Pushes the local authorization list (`CB000001`) through OCPP `SendLocalList`.
2. Isolates the charger from CitrineOS.
3. Charges offline using the local MQTT API.
4. Checks that an unknown token (`DEADBE01`) is rejected.
5. Reconnects, then checks the transaction is in CitrineOS exactly once.

Every step prints PASS or FAIL. `RESTART=1 ./infra/offline-tx.sh` also recreates the charger
container while it is offline, to prove the queue survives.

```bash
./infra/isolate.sh on
```

`./infra/isolate.sh off` and `./infra/isolate.sh status` work the same way. `isolate.sh` removes the
charger from the `citrineos` Docker network only, so local MQTT keeps working. Always judge
connectivity by EVerest's `everest_api/ocpp/var/connection_status`. CitrineOS's `isOnline` lags by
about two minutes.

The charger's OCPP database (offline transaction queue, local list, cache) lives in the Docker
volume `everest_ocpp201-data`. `./infra/down.sh` keeps that volume, so queued offline sessions
survive a stop. To reset it, run `docker volume rm everest_ocpp201-data` with the stack down.

The local MQTT topics and payloads are documented in `docs/M2-report.md` §10.

## Endpoints (all bound to 127.0.0.1)

| Port | Service |
|---|---|
| 8080 | CitrineOS REST API. Swagger is at `/docs`. Get a dev JWT with `POST /dev/token` and body `{"roles":["admin"],"tenantId":1}` |
| 8081 | CitrineOS OCPP WebSocket, security profile 0. The charger connects as `ws://citrine:8081/cp001` |
| 8090 | Hasura GraphQL over the CitrineOS DB (dev mode, no admin secret) |
| 5432 / 5672 / 15672 | Postgres (`citrine`/`citrine`) / RabbitMQ (`guest`/`guest`) and its management UI |
| 1883 | EVerest MQTT broker, the local charger API (`everest_api/#`) |
| 1880 | EVerest simulator UI at `/ui/` (Node-RED) |
| 8888 | EVerest OCPP message logs (HTML) |

## Useful commands

```bash
docker exec everest-mqtt-server-1 mosquitto_sub -v -t 'everest_api/#'
```

```bash
docker exec citrineos-ocpp-db-1 psql -U citrine -d citrine -c 'select origin,action,timestamp from "OCPPMessages" order by id desc limit 20'
```

```bash
docker network disconnect citrineos everest-manager-1
```

This simulates the basement: OCPP drops and local MQTT keeps working. Reconnect with:

```bash
docker network connect citrineos everest-manager-1
```
