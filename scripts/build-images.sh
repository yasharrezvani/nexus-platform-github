#!/usr/bin/env bash
# Build all Nexus Platform container images locally.
# Usage: REGISTRY_PREFIX=registry.example.com/nexus TAG=0.1.0 scripts/build-images.sh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REGISTRY_PREFIX="${REGISTRY_PREFIX:-nexus}"
TAG="${TAG:-0.1.0}"
PLATFORM="${PLATFORM:-linux/amd64}"

build() {
  local name="$1"
  local context="$2"
  echo "==> Building ${REGISTRY_PREFIX}/${name}:${TAG} (${PLATFORM})"
  docker build --platform "${PLATFORM}" \
    -t "${REGISTRY_PREFIX}/${name}:${TAG}" \
    -t "${REGISTRY_PREFIX}/${name}:latest" \
    "${context}"
}

build frontend "${ROOT_DIR}/applications/frontend"
build order-api "${ROOT_DIR}/applications/order-api"
build inventory-api "${ROOT_DIR}/applications/inventory-api"
build notification-worker "${ROOT_DIR}/applications/notification-worker"

echo "Built images:"
docker images --format '{{.Repository}}:{{.Tag}}  {{.Size}}' | grep "^${REGISTRY_PREFIX}/" || true

if [[ "${REGISTRY_PREFIX}" != "nexus" && "${PUSH:-false}" == "true" ]]; then
  for name in frontend order-api inventory-api notification-worker; do
    docker push "${REGISTRY_PREFIX}/${name}:${TAG}"
    docker push "${REGISTRY_PREFIX}/${name}:latest"
  done
fi
