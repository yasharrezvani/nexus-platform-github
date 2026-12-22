# ADR 0001 — Kubernetes with kubeadm and stacked etcd, single-node first

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: The target environment is a single 4 vCPU / 8 GB RAM Ubuntu 24.04 node, with a second node intended to join later. The platform needs upstream Kubernetes, ingress, storage, metrics-server, and a path to a 3-node control plane without reinstalling.
- **Decision**:
  - Use upstream Kubernetes `v1.37.4` bootstrapped with **kubeadm** and stacked etcd on the control plane (`node-1`) instead of a lightweight distribution or external datastore.
  - Use **containerd** as the CRI runtime, **Flannel** as the CNI (UDP 8472 VXLAN), and **Traefik** installed via its Helm chart with `hostPort` 80/443 on nodes labelled `nexus.io/ingress=true`.
  - Install **local-path-provisioner** (StorageClass `local-path`) and **metrics-server** as cluster add-ons from `scripts/install-addons.sh`.
  - Pin node name `node-1`, certificate SANs to the public IP, and keep secrets-at-rest encryption as an optional hardening step.
  - Skip Cilium, Longhorn, Argo CD and service mesh to stay within the RAM/CPU budget.
- **Consequences**:
  - Additional control-plane nodes join with `kubeadm join --control-plane --certificate-key`; etcd tolerates one failure at 3 control planes.
  - local-path storage is node-bound; stateful pods cannot move across nodes without migrating storage.
  - No advanced network policy features beyond Kubernetes NetworkPolicy; Traefik handles ingress.
  - The cluster is assembled from standard upstream components and Helm charts rather than a distribution bundle, so each add-on has an explicit install and upgrade path.
