#!/usr/bin/env bash
# Deploy observability: kube-prometheus-stack, Tempo, Jaeger, OTel Collector, EFK,
# Grafana dashboards/datasources and protected Traefik ingresses.
# Runtime secrets (Grafana admin password, basic-auth htpasswd) are generated once
# and stored OUTSIDE the repo at RUNTIME_DIR (default /root/nexus-runtime).
set -euo pipefail
if [[ -z "${KUBECONFIG:-}" && -r /etc/rancher/k3s/k3s.yaml ]]; then export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OBS_DIR="${ROOT_DIR}/observability"
OBS_NS="${OBS_NS:-observability}"
RUNTIME_DIR="${RUNTIME_DIR:-/root/nexus-runtime}"
[[ -r "${RUNTIME_DIR}/runtime.env" ]] && source "${RUNTIME_DIR}/runtime.env"
PUBLIC_IP="${PUBLIC_IP:-}"
BASE_DOMAIN="${BASE_DOMAIN:-${PUBLIC_IP:+${PUBLIC_IP}.nip.io}}"
BASE_DOMAIN="${BASE_DOMAIN:-example.com}"
CRED_FILE="${RUNTIME_DIR}/credentials.txt"
AUTH_SECRET="${RUNTIME_DIR}/dashboard-auth"
PROM_STACK_VERSION="${PROM_STACK_VERSION:-96.9.1}"
TIMEOUT="${TIMEOUT:-10m}"

mkdir -p "${RUNTIME_DIR}"
chmod 700 "${RUNTIME_DIR}"

if [[ ! -f "${CRED_FILE}" ]]; then
  GRAFANA_ADMIN_PASSWORD="${GRAFANA_ADMIN_PASSWORD:-$(openssl rand -base64 24 | tr -d '=+/' | cut -c1-24)}"
  DASHBOARD_USER="${DASHBOARD_USER:-admin}"
  DASHBOARD_PASSWORD="${DASHBOARD_PASSWORD:-$(openssl rand -base64 24 | tr -d '=+/' | cut -c1-24)}"
  cat > "${CRED_FILE}" <<EOF
# Nexus Platform runtime credentials (generated $(date -u +%Y-%m-%dT%H:%M:%SZ))
# Keep this file private. Do not commit to Git.
GRAFANA_ADMIN_USER=admin
GRAFANA_ADMIN_PASSWORD=${GRAFANA_ADMIN_PASSWORD}
DASHBOARD_BASIC_AUTH_USER=${DASHBOARD_USER}
DASHBOARD_BASIC_AUTH_PASSWORD=${DASHBOARD_PASSWORD}
EOF
  chmod 600 "${CRED_FILE}"
fi

# shellcheck disable=SC1090
source "${CRED_FILE}"

if [[ ! -f "${AUTH_SECRET}" || "${REGENERATE_AUTH:-false}" == "true" ]]; then
  htpasswd -bcB "${AUTH_SECRET}" "${DASHBOARD_BASIC_AUTH_USER}" "${DASHBOARD_BASIC_AUTH_PASSWORD}" >/dev/null
  chmod 600 "${AUTH_SECRET}"
fi

echo "==> Creating namespace and basic-auth middleware"
kubectl apply -f "${OBS_DIR}/namespace.yaml"
kubectl -n "${OBS_NS}" create secret generic dashboard-auth \
  --from-file=auth="${AUTH_SECRET}" \
  --dry-run=client -o yaml | kubectl apply -f -

echo "==> Adding Helm repositories"
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts >/dev/null 2>&1 || true
helm repo update >/dev/null

echo "==> Deploying kube-prometheus-stack ${PROM_STACK_VERSION}"
TMP_VALUES="$(mktemp)"
trap 'rm -f "${TMP_VALUES}"' EXIT
sed "s/nexus\.example\.com/${BASE_DOMAIN}/g" "${OBS_DIR}/kube-prometheus-stack-values.yaml" > "${TMP_VALUES}"

helm upgrade --install kube-prometheus-stack prometheus-community/kube-prometheus-stack \
  --namespace "${OBS_NS}" \
  --version "${PROM_STACK_VERSION}" \
  --values "${TMP_VALUES}" \
  --set grafana.adminPassword="${GRAFANA_ADMIN_PASSWORD}" \
  --wait --timeout "${TIMEOUT}"

echo "==> Deploying Tempo, Jaeger and OpenTelemetry Collector"
kubectl apply -f "${OBS_DIR}/tempo/tempo.yaml"
kubectl apply -f "${OBS_DIR}/jaeger/jaeger.yaml"
kubectl apply -f "${OBS_DIR}/otel-collector/otel-collector.yaml"
kubectl -n "${OBS_NS}" rollout status deployment/tempo --timeout=3m
kubectl -n "${OBS_NS}" rollout status deployment/jaeger --timeout=3m
kubectl -n "${OBS_NS}" rollout status deployment/otel-collector --timeout=3m

echo "==> Deploying EFK logging stack"
kubectl apply -f "${OBS_DIR}/efk/elasticsearch.yaml"
sed "s/nexus\.example\.com/${BASE_DOMAIN}/g" "${OBS_DIR}/efk/kibana.yaml" | kubectl apply -f -
kubectl -n "${OBS_NS}" rollout status statefulset/elasticsearch --timeout=6m
kubectl apply -f "${OBS_DIR}/efk/fluent-bit.yaml"
kubectl -n "${OBS_NS}" rollout status deployment/kibana --timeout=5m
kubectl -n "${OBS_NS}" rollout status daemonset/fluent-bit --timeout=3m

echo "==> Applying Grafana datasources, dashboard, ServiceMonitors and alert rules"
kubectl apply -f "${OBS_DIR}/grafana/datasources.yaml"
kubectl apply -f "${OBS_DIR}/grafana/dashboard-configmap.yaml"
kubectl apply -f "${OBS_DIR}/prometheus/servicemonitors.yaml"
kubectl apply -f "${OBS_DIR}/prometheus/rules.yaml"

echo "==> Applying public UI ingresses with basic auth"
sed "s/nexus\.example\.com/${BASE_DOMAIN}/g" "${OBS_DIR}/ingress/ingress.yaml" | kubectl apply -f -

echo
echo "Observability UIs (Traefik basic auth: ${DASHBOARD_BASIC_AUTH_USER} / see ${CRED_FILE}):"
echo "  Grafana:    http://grafana.${BASE_DOMAIN}  (Grafana admin password in ${CRED_FILE})"
echo "  Prometheus: http://prometheus.${BASE_DOMAIN}"
echo "  Alertmanager: http://alertmanager.${BASE_DOMAIN}"
echo "  Jaeger:     http://jaeger.${BASE_DOMAIN}"
echo "  Tempo:      http://tempo.${BASE_DOMAIN}"
echo "  Kibana:     http://kibana.${BASE_DOMAIN}"
echo "Credentials file: ${CRED_FILE} (mode 600)"
