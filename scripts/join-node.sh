#!/usr/bin/env bash
# Join a new K3s server (control-plane) node to the embedded-etcd cluster.
# Run on the NEW node as root, or remotely with:
#   SERVER_URL=https://203.0.113.10:6443 NODE_IP=203.0.113.11 \
#   NODE_TOKEN="$(cat /var/lib/rancher/k3s/server/node-token)" scripts/join-node.sh
#
# Required connectivity to the first server: TCP 6443, 2379-2380, 10250, UDP 8472.
# This script never stores credentials.
set -euo pipefail

SERVER_URL="${SERVER_URL:-https://203.0.113.10:6443}"
NODE_IP="${NODE_IP:-$(hostname -I | awk '{print $1}')}"
NODE_NAME="${NODE_NAME:-node-2}"
TLS_SAN="${TLS_SAN:-${NODE_IP}}"
K3S_VERSION="${K3S_VERSION:-v1.37.4+k3s1}"
NODE_TOKEN="${NODE_TOKEN:-}"

if [[ -z "${NODE_TOKEN}" ]]; then
  NODE_TOKEN="$(cat /var/lib/rancher/k3s/server/node-token)"
fi

if ! command -v k3s >/dev/null 2>&1; then
  echo "==> Installing K3s ${K3S_VERSION} (server mode, will join ${SERVER_URL})"
  curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION="${K3S_VERSION}" sh -s - server \
    --server "${SERVER_URL}" \
    --token "${NODE_TOKEN}" \
    --node-name "${NODE_NAME}" \
    --node-ip "${NODE_IP}" \
    --tls-san "${TLS_SAN}" \
    --write-kubeconfig-mode 644 \
    --secrets-encryption
else
  echo "==> K3s already installed; joining cluster ${SERVER_URL}"
  systemctl enable --now k3s
fi

echo "==> Waiting for ${NODE_NAME} to register"
sleep 20
kubectl get nodes -o wide
