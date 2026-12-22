#!/usr/bin/env bash
# Join a new node to the kubeadm Kubernetes cluster.
# Run on the NEW node as root (existing prerequisites are installed if missing).
#
# Worker join (recommended, default):
#   SERVER_URL=https://203.0.113.10:6443 \
#   NODE_IP=203.0.113.11 \
#   NODE_TOKEN="<bootstrap token>" \
#   CA_CERT_HASH="sha256:<ca cert hash>" \
#   sudo -E scripts/join-node.sh
#
# Control-plane join (etcd member; use 3+ control planes for HA):
#   NODE_ROLE=control-plane \
#   CERTIFICATE_KEY="<key from kubeadm init --upload-certs / upload-certs>" \
#   SERVER_URL=... NODE_IP=... NODE_TOKEN=... CA_CERT_HASH=... \
#   sudo -E scripts/join-node.sh
#
# On the control plane, get everything except CERTIFICATE_KEY with:
#   kubeadm token create --print-join-command
# and the certificate key with:
#   kubeadm init phase upload-certs --upload-certs
#
# Required connectivity to the control plane:
#   worker:         TCP 6443 (API), TCP 10250 (kubelet) from control plane to worker,
#                   UDP 8472 (Flannel VXLAN) between nodes.
#   control-plane:  TCP 6443, 2379-2380, 10250, UDP 8472 between control planes.
# This script never stores credentials.
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_ROLE="${NODE_ROLE:-worker}"
SERVER_URL="${SERVER_URL:-https://203.0.113.10:6443}"
# accept either https://host:port or host:port
SERVER_ENDPOINT="${SERVER_URL#https://}"
SERVER_ENDPOINT="${SERVER_ENDPOINT#http://}"
NODE_NAME="${NODE_NAME:-$(hostname -s)}"
NODE_IP="${NODE_IP:-}"
NODE_TOKEN="${NODE_TOKEN:-}"
CA_CERT_HASH="${CA_CERT_HASH:-}"
CERTIFICATE_KEY="${CERTIFICATE_KEY:-}"

if [[ -z "${NODE_TOKEN}" || -z "${CA_CERT_HASH}" ]]; then
  echo "NODE_TOKEN and CA_CERT_HASH are required." >&2
  echo "On the control plane run: kubeadm token create --print-join-command" >&2
  exit 1
fi

if ! command -v kubeadm >/dev/null 2>&1; then
  echo "==> kubeadm not found; installing node prerequisites"
  "${ROOT_DIR}/scripts/install-kubeadm.sh"
fi

# Bind kubelet to a specific node IP (needed for tunnel/VPN or multi-homed nodes).
if [[ -n "${NODE_IP}" ]]; then
  mkdir -p /etc/systemd/system/kubelet.service.d
  cat > /etc/systemd/system/kubelet.service.d/20-node-ip.conf <<EOF
[Service]
Environment="KUBELET_EXTRA_ARGS=--node-ip=${NODE_IP}"
EOF
  systemctl daemon-reload
fi

JOIN_ARGS=(
  "${SERVER_ENDPOINT}"
  --token "${NODE_TOKEN}"
  --discovery-token-ca-cert-hash "${CA_CERT_HASH}"
  --node-name "${NODE_NAME}"
  --cri-socket unix:///var/run/containerd/containerd.sock
)

if [[ "${NODE_ROLE}" == "control-plane" || "${NODE_ROLE}" == "server" ]]; then
  if [[ -z "${CERTIFICATE_KEY}" ]]; then
    echo "CERTIFICATE_KEY is required for a control-plane join." >&2
    echo "On the control plane run: kubeadm init phase upload-certs --upload-certs" >&2
    exit 1
  fi
  EXTRA_CP_ARGS=(--control-plane --certificate-key "${CERTIFICATE_KEY}")
  if [[ -n "${NODE_IP}" ]]; then
    EXTRA_CP_ARGS+=(--apiserver-advertise-address "${NODE_IP}")
  fi
  echo "==> Joining Kubernetes cluster as control-plane node ${NODE_NAME}"
  kubeadm join "${JOIN_ARGS[@]}" "${EXTRA_CP_ARGS[@]}"
else
  echo "==> Joining Kubernetes cluster as worker node ${NODE_NAME}"
  kubeadm join "${JOIN_ARGS[@]}"
fi

echo "==> Waiting for ${NODE_NAME} to register"
sleep 10
if [[ -r /etc/kubernetes/admin.conf ]]; then
  KUBECONFIG=/etc/kubernetes/admin.conf kubectl get nodes -o wide
else
  echo "Worker node joined; verify from the control plane with: kubectl get nodes -o wide"
fi
