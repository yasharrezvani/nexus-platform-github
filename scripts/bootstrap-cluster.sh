#!/usr/bin/env bash
# Bootstrap a single-node upstream Kubernetes (kubeadm) control plane on node-1
# and install the platform add-ons (Flannel CNI, local-path storage, metrics-server,
# Traefik ingress). Idempotent: re-running on an initialised node only refreshes
# the kubeconfig, node label and add-ons.
#
# Usage: sudo scripts/bootstrap-cluster.sh
# Environment:
#   PUBLIC_IP               Public IP of node-1 (default: auto-detected via ifconfig.me)
#   CONTROL_PLANE_ENDPOINT  API endpoint written into kubeconfigs/join commands
#                           (default: <PUBLIC_IP>:6443)
#   NODE_IP                 API server advertise address (default: first host IP)
#   NODE_NAME               Node name (default: hostname -s)
#   KUBE_VERSION            kubeadm --kubernetes-version (default: v1.37.4)
#   POD_CIDR                Pod network CIDR for Flannel (default: 10.244.0.0/16)
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="${RUNTIME_DIR:-/root/nexus-runtime}"
[[ -r "${RUNTIME_DIR}/runtime.env" ]] && source "${RUNTIME_DIR}/runtime.env"

PUBLIC_IP="${PUBLIC_IP:-$(curl -4 -s --max-time 10 https://ifconfig.me || true)}"
NODE_IP="${NODE_IP:-$(hostname -I | awk '{print $1}')}"
NODE_NAME="${NODE_NAME:-$(hostname -s)}"
CONTROL_PLANE_ENDPOINT="${CONTROL_PLANE_ENDPOINT:-${PUBLIC_IP}:6443}"
KUBE_VERSION="${KUBE_VERSION:-v1.37.4}"
POD_CIDR="${POD_CIDR:-10.244.0.0/16}"

if [[ -z "${PUBLIC_IP}" ]]; then
  echo "PUBLIC_IP could not be detected; set PUBLIC_IP or create ${RUNTIME_DIR}/runtime.env" >&2
  exit 1
fi

if ! command -v kubeadm >/dev/null 2>&1; then
  echo "==> kubeadm not found; installing node prerequisites"
  "${ROOT_DIR}/scripts/install-kubeadm.sh"
fi

if [[ ! -f /etc/kubernetes/admin.conf ]]; then
  echo "==> Initialising Kubernetes control plane (kubeadm init)"
  kubeadm init \
    --control-plane-endpoint "${CONTROL_PLANE_ENDPOINT}" \
    --apiserver-advertise-address "${NODE_IP}" \
    --apiserver-cert-extra-sans "${PUBLIC_IP}" \
    --pod-network-cidr "${POD_CIDR}" \
    --node-name "${NODE_NAME}" \
    --kubernetes-version "${KUBE_VERSION}" \
    --cri-socket unix:///var/run/containerd/containerd.sock \
    --upload-certs
else
  echo "==> Control plane already initialised; skipping kubeadm init"
fi

echo "==> Configuring kubeconfig for root"
mkdir -p /root/.kube
cp -f /etc/kubernetes/admin.conf /root/.kube/config
chmod 600 /root/.kube/config
export KUBECONFIG=/etc/kubernetes/admin.conf

echo "==> Labeling ${NODE_NAME} as ingress node"
kubectl label node "${NODE_NAME}" nexus.io/ingress=true --overwrite >/dev/null

echo "==> Waiting for kubelet to register the node"
for _ in $(seq 1 30); do
  if kubectl get node "${NODE_NAME}" >/dev/null 2>&1; then break; fi
  sleep 2
done

echo "==> Installing cluster add-ons"
"${ROOT_DIR}/scripts/install-addons.sh"

echo
echo "Cluster ready. Save the worker join command for later nodes:"
echo "  kubeadm token create --print-join-command"
echo
kubectl get nodes -o wide
