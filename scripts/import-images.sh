#!/usr/bin/env bash
# Import locally built images into the K3s containerd image store.
# Usage: TAG=0.1.0 REGISTRY_PREFIX=nexus scripts/import-images.sh
set -euo pipefail

REGISTRY_PREFIX="${REGISTRY_PREFIX:-nexus}"
TAG="${TAG:-0.1.0}"
CTR_BIN="${CTR_BIN:-k3s ctr}"

if ! command -v k3s >/dev/null 2>&1; then
  echo "k3s binary not found; run this on a K3s node." >&2
  exit 1
fi

for name in frontend order-api inventory-api notification-worker; do
  image="${REGISTRY_PREFIX}/${name}:${TAG}"
  echo "==> Importing ${image}"
  docker save "${image}" | ${CTR_BIN} -n k8s.io images import -
done

echo "Imported images in k8s.io namespace:"
k3s ctr -n k8s.io images ls | grep "${REGISTRY_PREFIX}/" | awk '{print $1}'
