#!/usr/bin/env bash
# Stop EVerest and CitrineOS. Pass --wipe to also delete CitrineOS DB/RabbitMQ data.
set -euo pipefail
cd "$(dirname "$0")"
docker compose -f everest/docker-compose.yml down
docker compose -p citrineos -f vendor/citrineos-core/docker-compose.yml -f citrineos.override.yml down
if [ "${1:-}" = "--wipe" ]; then rm -rf vendor/citrineos-core/apps/ocpp-server/data; fi
