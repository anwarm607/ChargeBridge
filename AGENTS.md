# ChargeBridge — agent context

EV charging proof of concept: online charging via CitrineOS (OCPP 2.0.1) and offline
("basement") charging via BLE + local authorization, with EVerest as the charger.
Strict timebox: 5–8 focused hours total. Working integrations over polish.

## Components

| Part | Tech | Status |
|---|---|---|
| CSMS | CitrineOS `v2.1.0` (Docker, upstream compose + `infra/citrineos.override.yml`) | M1 |
| Charger | EVerest SIL `everest-demo` `2025.6.1-dt-esdp` (everest-core 2025.6, libocpp v0.28.0) | M1 |
| Local charger API | EVerest MQTT (`everest_api/...`), broker on `127.0.0.1:1883` | M2 |
| Mobile | React Native + Expo SDK 58 + TypeScript + Expo Router, StyleSheet, Zustand, in `mobile/` (cloud REST/WebSocket plus BLE transport via `react-native-ble-plx`, Android development build) | M4, M5 |
| Local BLE gateway | Swift/CoreBluetooth macOS peripheral in `gateway/` bridging BLE to EVerest MQTT (no charging logic) | M5 |
| Backend | Node.js + Fastify + TypeScript, in `server/` (cloud transport only; no BLE or local gateway yet) | M3 |

Mobile and backend are independent packages. No monorepo tooling, workspaces or Turborepo.

## Architecture rules

- EVerest is the single authoritative charging controller. No custom charging engine.
- Online charging goes through CitrineOS + OCPP only.
- Offline charging uses local communication and local authorization (OCPP local auth list /
  auth cache in libocpp, fed by EVerest `auth_token_provider`). Never enable unrestricted
  offline authorization (e.g. `OfflineTxForUnknownIdEnabled=true`).
- BLE is a transport only; it forwards to EVerest MQTT and never decides charging itself.
- Reuse EVerest/libocpp transaction persistence and offline queueing for reconnect sync.
- Do not bypass charger safety mechanisms.
- Never fabricate integration results. Label simulated hardware (YetiSimulator, EvManager
  car sim) as simulated; label real software integrations as real.

## Non-goals

Payments, user accounts/auth screens, maps/location, production cloud deploys,
mobile-assisted sync of permanently offline transactions, speculative abstractions.

## Engineering rules

- Pin versions; do not use `latest` tags.
- All host ports bind to `127.0.0.1`.
- No secrets in git. Dev-only default credentials (CitrineOS/Postgres/RabbitMQ `citrine`/`guest`)
  come from upstream compose and are local-only.
- `infra/vendor/` is a git-ignored clone of upstream; never edit it, override instead.
- Keep changes minimal and reproducible (`infra/up.sh`, `infra/down.sh`).

## Milestones

- M1 — infrastructure + OCPP feasibility (see `docs/M1-report.md`).
- M2 — local MQTT integration + offline auth/session (BLE gateway after that).
