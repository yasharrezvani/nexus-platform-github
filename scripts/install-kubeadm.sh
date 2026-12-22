#!/usr/bin/env bash
# Install and configure containerd + kubelet/kubeadm/kubectl on an Ubuntu 24.04 node.
# Idempotent; safe to re-run. Run as root (sudo) on every cluster node before
# bootstrap-cluster.sh (control plane) or join-node.sh (workers).
#
# Usage: sudo scripts/install-kubeadm.sh
# Environment:
#   KUBE_MINOR   Kubernetes minor version for the pkgs.k8s.io repo (default 1.37)
#   KUBE_VERSION kubelet/kubeadm/kubectl package version (default 1.37.4-1.1)
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

KUBE_MINOR="${KUBE_MINOR:-1.37}"
KUBE_VERSION="${KUBE_VERSION:-1.37.4-1.1}"
export DEBIAN_FRONTEND=noninteractive

echo "==> Installing base packages"
apt-get update
apt-get install -y ca-certificates curl gnupg apt-transport-https jq openssl conntrack socat ethtool

echo "==> Configuring kernel modules and sysctl"
modprobe overlay
modprobe br_netfilter

cat > /etc/modules-load.d/kubernetes.conf <<'EOF'
overlay
br_netfilter
EOF

cat > /etc/sysctl.d/99-nexus.conf <<'EOF'
vm.max_map_count=262144
net.ipv4.ip_forward=1
net.bridge.bridge-nf-call-iptables=1
net.bridge.bridge-nf-call-ip6tables=1
EOF
sysctl --system >/dev/null

echo "==> Disabling swap"
swapoff -a
sed -ri '/\sswap\s/s/^/#/' /etc/fstab

echo "==> Adding Docker apt repository (containerd.io)"
install -m 0755 -d /etc/apt/keyrings
if [[ ! -s /etc/apt/keyrings/docker.gpg ]]; then
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
fi
chmod a+r /etc/apt/keyrings/docker.gpg
cat > /etc/apt/sources.list.d/docker.list <<EOF
deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${VERSION_CODENAME}") stable
EOF

echo "==> Adding Kubernetes apt repository (v${KUBE_MINOR})"
if [[ ! -s /etc/apt/keyrings/kubernetes-apt-keyring.gpg ]]; then
  curl -fsSL "https://pkgs.k8s.io/core:/stable:/v${KUBE_MINOR}/deb/Release.key" \
    | gpg --dearmor -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg
fi
chmod a+r /etc/apt/keyrings/kubernetes-apt-keyring.gpg
cat > /etc/apt/sources.list.d/kubernetes.list <<EOF
deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v${KUBE_MINOR}/deb/ /
EOF

echo "==> Installing containerd.io, kubelet, kubeadm, kubectl"
apt-get update
if ! command -v containerd >/dev/null 2>&1; then
  apt-get install -y containerd.io
fi
if ! apt-get install -y "kubelet=${KUBE_VERSION}" "kubeadm=${KUBE_VERSION}" "kubectl=${KUBE_VERSION}"; then
  echo "WARNING: exact version ${KUBE_VERSION} not found; installing latest available in v${KUBE_MINOR}" >&2
  apt-get install -y kubelet kubeadm kubectl
fi
apt-mark hold kubelet kubeadm kubectl

echo "==> Configuring containerd (systemd cgroup driver)"
mkdir -p /etc/containerd
if [[ ! -f /etc/containerd/config.toml ]]; then
  containerd config default > /etc/containerd/config.toml
fi
sed -ri 's/SystemdCgroup = false/SystemdCgroup = true/' /etc/containerd/config.toml
systemctl enable containerd
systemctl restart containerd

# kubelet is started by kubeadm init/join after configuration.
systemctl enable kubelet
echo "Node prerequisites installed: $(kubeadm version -o short 2>/dev/null || true)"
