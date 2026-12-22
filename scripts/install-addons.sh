#!/usr/bin/env bash
# Install the Kubernetes add-ons the platform depends on:
#   - Flannel CNI (pod network, 10.244.0.0/16)
#   - local-path-provisioner (StorageClass "local-path")
#   - metrics-server (with --kubelet-insecure-tls for kubeadm self-signed kubelet certs)
#   - Traefik ingress controller (HostPort 80/443 on nodes labelled nexus.io/ingress=true)
# Idempotent; safe to re-run. Run on the control-plane node as root.
set -euo pipefail

if [[ -z "${KUBECONFIG:-}" && -r /etc/kubernetes/admin.conf ]]; then
  export KUBECONFIG=/etc/kubernetes/admin.conf
fi

FLANNEL_VERSION="${FLANNEL_VERSION:-v0.26.7}"
LOCAL_PATH_VERSION="${LOCAL_PATH_VERSION:-v0.0.30}"
METRICS_SERVER_VERSION="${METRICS_SERVER_VERSION:-v0.7.2}"
TRAEFIK_CHART_VERSION="${TRAEFIK_CHART_VERSION:-34.4.0}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TIMEOUT="${TIMEOUT:-5m}"

echo "==> Installing Flannel ${FLANNEL_VERSION}"
kubectl apply -f "https://github.com/flannel-io/flannel/releases/download/${FLANNEL_VERSION}/kube-flannel.yml"
kubectl -n kube-flannel rollout status daemonset/kube-flannel-ds --timeout="${TIMEOUT}"

echo "==> Installing local-path-provisioner ${LOCAL_PATH_VERSION}"
kubectl apply -f "https://raw.githubusercontent.com/rancher/local-path-provisioner/${LOCAL_PATH_VERSION}/deploy/local-path-storage.yaml"
kubectl -n local-path-storage rollout status deployment/local-path-provisioner --timeout="${TIMEOUT}"

echo "==> Installing metrics-server ${METRICS_SERVER_VERSION}"
kubectl apply -f "https://github.com/kubernetes-sigs/metrics-server/releases/download/${METRICS_SERVER_VERSION}/components.yaml"
# kubeadm kubelets use self-signed serving certificates; metrics-server must skip verification.
if ! kubectl -n kube-system get deployment metrics-server -o jsonpath='{.spec.template.spec.containers[0].args}' | grep -q -- '--kubelet-insecure-tls'; then
  kubectl -n kube-system patch deployment metrics-server --type=json \
    -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
fi
kubectl -n kube-system rollout status deployment/metrics-server --timeout="${TIMEOUT}"

echo "==> Installing Traefik ingress controller (chart ${TRAEFIK_CHART_VERSION})"
helm repo add traefik https://traefik.github.io/charts >/dev/null 2>&1 || true
helm repo update traefik >/dev/null
helm upgrade --install traefik traefik/traefik \
  --namespace kube-system \
  --version "${TRAEFIK_CHART_VERSION}" \
  --values "${ROOT_DIR}/cluster/traefik-values.yaml" \
  --wait --timeout "${TIMEOUT}"

echo "==> Add-ons ready:"
kubectl get storageclass
kubectl -n kube-system get deployment traefik metrics-server
kubectl -n kube-flannel get daemonset kube-flannel-ds
