#!/usr/bin/env bash
# Deploy the Nexus Platform application chart and wait for rollout.
# Usage: BASE_DOMAIN=example.com scripts/deploy-app.sh
set -euo pipefail
if [[ -z "${KUBECONFIG:-}" && -r /etc/kubernetes/admin.conf ]]; then export KUBECONFIG=/etc/kubernetes/admin.conf; fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAMESPACE="${NAMESPACE:-nexus}"
RELEASE="${RELEASE:-nexus-platform}"
TAG="${TAG:-0.1.0}"
# Replicas per stateless service; chart spreads matching replicas across nodes.
REPLICAS="${REPLICAS:-2}"
REGISTRY_PREFIX="${REGISTRY_PREFIX:-nexus}"
RUNTIME_DIR="${RUNTIME_DIR:-/root/nexus-runtime}"
[[ -r "${RUNTIME_DIR}/runtime.env" ]] && source "${RUNTIME_DIR}/runtime.env"
PUBLIC_IP="${PUBLIC_IP:-}"
BASE_DOMAIN="${BASE_DOMAIN:-${PUBLIC_IP:+${PUBLIC_IP}.nip.io}}"
BASE_DOMAIN="${BASE_DOMAIN:-example.com}"
APP_HOST="${APP_HOST:-nexus.${BASE_DOMAIN}}"
TIMEOUT="${TIMEOUT:-8m}"

kubectl create namespace "${NAMESPACE}" --dry-run=client -o yaml | kubectl apply -f -
kubectl label namespace "${NAMESPACE}" pod-security.kubernetes.io/enforce=restricted --overwrite >/dev/null

helm upgrade --install "${RELEASE}" "${ROOT_DIR}/helm/nexus-platform" \
  --namespace "${NAMESPACE}" \
  --wait --timeout "${TIMEOUT}" \
  --set ingress.host="${APP_HOST}" \
  --set global.imageRegistry="${REGISTRY_PREFIX}" \
  --set frontend.image.tag="${TAG}" \
  --set orderApi.image.tag="${TAG}" \
  --set inventoryApi.image.tag="${TAG}" \
  --set notificationWorker.image.tag="${TAG}" \
  --set frontend.replicas="${REPLICAS}" \
  --set orderApi.replicas="${REPLICAS}" \
  --set inventoryApi.replicas="${REPLICAS}" \
  --set notificationWorker.replicas="${REPLICAS}"

kubectl -n "${NAMESPACE}" get pods,svc,ingress,pvc -o wide
echo
echo "Application URL: http://${APP_HOST}"
