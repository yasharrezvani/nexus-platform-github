#!/usr/bin/env bash
# Health check for the application tier, Kubernetes workloads, and observability UIs.
# Usage: scripts/health-check.sh
set -euo pipefail

if [[ -z "${KUBECONFIG:-}" && -r /etc/rancher/k3s/k3s.yaml ]]; then export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; fi

RUNTIME_DIR="${RUNTIME_DIR:-/root/nexus-runtime}"
[[ -r "${RUNTIME_DIR}/runtime.env" ]] && source "${RUNTIME_DIR}/runtime.env"
PUBLIC_IP="${PUBLIC_IP:-}"
BASE_DOMAIN="${BASE_DOMAIN:-${PUBLIC_IP:+${PUBLIC_IP}.nip.io}}"
BASE_DOMAIN="${BASE_DOMAIN:-example.com}"
APP_URL="${APP_URL:-http://nexus.${BASE_DOMAIN}}"
CRED_FILE="${RUNTIME_DIR}/credentials.txt"
FAILURES=0

check_url() {
  local label="$1" url="$2" expected="$3"
  shift 3
  local code
  code="$(curl -sS -m 15 -o /dev/null -w '%{http_code}' "$@" "${url}" 2>/dev/null || echo 000)"
  if [[ ",${expected}," == *",${code},"* ]]; then
    printf 'OK    %-14s %s (%s)\n' "${label}" "${url}" "${code}"
  else
    printf 'FAIL  %-14s %s (got %s, expected %s)\n' "${label}" "${url}" "${code}" "${expected}"
    FAILURES=$((FAILURES + 1))
  fi
}

check_json() {
  local label="$1" url="$2" filter="$3"
  local body
  body="$(curl -fsS -m 15 "${url}" 2>/dev/null || true)"
  if jq -e "${filter}" >/dev/null 2>&1 <<<"${body}"; then
    printf 'OK    %-14s %s\n' "${label}" "${url}"
  else
    printf 'FAIL  %-14s %s (%s)\n' "${label}" "${url}" "${body:0:160}"
    FAILURES=$((FAILURES + 1))
  fi
}

echo "==> Kubernetes workloads"
kubectl -n nexus rollout status deployment/frontend --timeout=60s >/dev/null
kubectl -n nexus rollout status deployment/order-api --timeout=60s >/dev/null
kubectl -n nexus rollout status deployment/inventory-api --timeout=90s >/dev/null
kubectl -n nexus rollout status deployment/notification-worker --timeout=60s >/dev/null
kubectl -n nexus rollout status statefulset/postgres --timeout=90s >/dev/null
kubectl -n nexus rollout status statefulset/redis --timeout=60s >/dev/null
echo "OK    application workloads healthy"

if kubectl get namespace observability >/dev/null 2>&1; then
  for w in statefulset/kube-prometheus-stack-grafana deployment/jaeger deployment/otel-collector deployment/tempo deployment/kibana statefulset/elasticsearch daemonset/fluent-bit; do
    if kubectl -n observability rollout status "${w}" --timeout=20s >/dev/null 2>&1; then
      printf 'OK    %-32s ready\n' "${w}"
    else
      printf 'FAIL  %-32s not ready\n' "${w}"
      FAILURES=$((FAILURES + 1))
    fi
  done
fi

echo
echo "==> Application endpoints"
check_url "frontend" "${APP_URL}/" "200"
check_json "api health" "${APP_URL}/api/health" '.status == "ok" and .checks.postgres == "up" and .checks.redis == "up" and .checks.inventoryApi == "up"'
check_json "inventory" "${APP_URL}/api/inventory" '.items | length >= 6'
check_json "orders" "${APP_URL}/api/orders?limit=5" 'has("items") and has("count")'
check_json "stats" "${APP_URL}/api/stats" 'has("totalOrders")'

echo
echo "==> Observability UIs"
if [[ -r "${CRED_FILE}" ]]; then
  # shellcheck disable=SC1090
  source "${CRED_FILE}"
  AUTH=(-u "${DASHBOARD_BASIC_AUTH_USER}:${DASHBOARD_BASIC_AUTH_PASSWORD}")
  check_url "no-auth" "http://grafana.${BASE_DOMAIN}/api/health" "401"
  check_url "grafana" "http://grafana.${BASE_DOMAIN}/api/health" "200" "${AUTH[@]}"
  check_url "prometheus" "http://prometheus.${BASE_DOMAIN}/-/ready" "200" "${AUTH[@]}"
  check_url "alertmanager" "http://alertmanager.${BASE_DOMAIN}/-/ready" "200" "${AUTH[@]}"
  check_url "jaeger" "http://jaeger.${BASE_DOMAIN}/" "200" "${AUTH[@]}"
  check_url "kibana" "http://kibana.${BASE_DOMAIN}/api/status" "200" "${AUTH[@]}"
else
  echo "SKIP  observability UI checks (missing ${CRED_FILE})"
fi

echo
if [[ "${FAILURES}" -eq 0 ]]; then
  echo "All health checks passed."
else
  echo "${FAILURES} health check(s) failed." >&2
  exit 1
fi
