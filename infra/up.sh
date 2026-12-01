#!/usr/bin/env bash
# Start CitrineOS (v2.1.0, no operator UI) and the EVerest SIL simulator (OCPP 2.0.1).
set -euo pipefail
cd "$(dirname "$0")"
CITRINE_TAG=v2.1.0
VENDOR=vendor/citrineos-core

if [ ! -d "$VENDOR" ]; then
  git clone --depth 1 -b "$CITRINE_TAG" https://github.com/citrineos/citrineos-core.git "$VENDOR"
fi

docker compose -p citrineos -f "$VENDOR/docker-compose.yml" -f citrineos.override.yml up -d

echo "Waiting for CitrineOS to become healthy..."
until [ "$(docker inspect -f '{{.State.Health.Status}}' citrineos-citrine-1 2>/dev/null)" = healthy ]; do sleep 5; done

docker compose -f everest/docker-compose.yml up -d --build
echo "Up. CitrineOS API http://127.0.0.1:8080/docs  EVerest UI http://127.0.0.1:1880/ui/  OCPP log http://127.0.0.1:8888"
