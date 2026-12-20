#!/usr/bin/env bash
# Import locally built images into the K3s containerd image store.
# Usage: TAG=0.1.0 REGISTRY_PREFIX=nexus scripts/import-images.sh
# Import to additional nodes too: IMPORT_HOSTS="root@node-2" scripts/import-images.sh
set -euo pipefail

REGISTRY_PREFIX="${REGISTRY_PREFIX:-nexus}"
TAG="${TAG:-0.1.0}"
CTR_BIN="${CTR_BIN:-k3s ctr}"
# Space-separated SSH targets for worker/server nodes that cannot pull private images.
IMPORT_HOSTS="${IMPORT_HOSTS:-}"

if ! command -v k3s >/dev/null 2>&1; then
  echo "k3s binary not found; run this on a K3s node." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1 && [[ -z "${IMPORT_HOSTS}" ]]; then
  echo "docker not found; needed to save images for local containerd import." >&2
  exit 1
fi
for target in ${IMPORT_HOSTS}; do
  ssh -o BatchMode=yes -o ConnectTimeout=10 "${target}" 'command -v k3s >/dev/null' \
    || { echo "k3s not available on ${target}" >&2; exit 1; }
done

for name in frontend order-api inventory-api notification-worker; do
  image="${REGISTRY_PREFIX}/${name}:${TAG}"
  echo "==> Importing ${image}"
  docker save "${image}" | ${CTR_BIN} -n k8s.io images import -
  for target in ${IMPORT_HOSTS}; do
    echo "    -> ${target}"
    docker save "${image}" | ssh -o BatchMode=yes "${target}" "k3s ctr -n k8s.io images import -" >/dev/null
  done
done

echo "Imported images in k8s.io namespace:"
k3s ctr -n k8s.io images ls | grep "${REGISTRY_PREFIX}/" | awk '{print $1}'
for target in ${IMPORT_HOSTS}; do
  echo "On ${target}:"
  ssh -o BatchMode=yes "${target}" "k3s ctr -n k8s.io images ls -q" | grep "${REGISTRY_PREFIX}/" || true
done
