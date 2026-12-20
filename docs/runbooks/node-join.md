# Runbook: joining an additional node (node-2)

## Firewall requirements

From **node-1** (first server) to **node-2** and between servers:

- TCP `6443` – Kubernetes API server
- TCP `2379-2380` – embedded etcd peer/client
- TCP `10250` – kubelet
- TCP `22` – SSH (for automation from node-1 or CI/admin)
- UDP `8472` – Flannel VXLAN overlay
- Also allow return traffic; between agents add TCP `10256` (kube-proxy health) if used. ICMP helps MTU diagnosis.

On node-2 itself (Ubuntu with ufw active or iptables rules), allow the node-1 IP:

```bash
sudo ufw allow from <NODE_1_IP> to any
# or provider firewall/security group: allow all traffic from <NODE_1_IP>
```

If node-2 is behind a provider firewall/security group, add an inbound rule permitting `<NODE_1_IP>` on the ports above.

> **Current status in this environment**: node-2 replies to ICMP and accepts SSH from the operator laptop, but TCP 22/6443/10250/8472 from node-1 time out. This proves IP-restricted filtering. The node could not be joined from node-1 until the rules allow node-1.

## Verify connectivity from node-1

```bash
for p in 22 6443 2379 2380 10250 8472; do
  timeout 4 bash -c "cat < /dev/null > /dev/tcp/<NODE_2_IP>/$p" 2>/dev/null \
    && echo "$p open" || echo "$p filtered"
done
# UDP overlay cannot be tested with /dev/tcp; ensure provider allows UDP 8472.
```

## Join (automated from node-1)

```bash
TOKEN="$(sudo cat /var/lib/rancher/k3s/server/node-token)"
ssh root@<NODE_2_IP>   # confirm SSH works; prefer keys over password
# Copy scripts/join-node.sh to node-2 (or run remotely with token env):
SERVER_URL=https://<NODE_1_IP>:6443 \
NODE_IP=<NODE_2_IP> \
NODE_TOKEN="${TOKEN}" \
sudo -E scripts/join-node.sh
```

The script installs K3s `v1.37.4+k3s1` as an additional **server** (control-plane/etcd member) with `--server`, `--node-name node-2`, `--node-ip`, `--tls-san <NODE_2_IP>`, `--write-kubeconfig-mode 644`, `--secrets-encryption`.

Alternatively use Ansible:

```bash
cp ansible/inventory.example.ini ansible/inventory.ini   # edit hosts, use SSH keys
ansible-playbook -i ansible/inventory.ini ansible/prepare-nodes.yml
```

Never commit the node token, kubeconfig, or passwords.

## Verify

From node-1:

```bash
kubectl get nodes -o wide
kubectl get pods -n kube-system -o wide
kubectl get --raw='/readyz?verbose' | tail -5
```

Expected: both nodes `Ready`, roles include `control-plane,etcd` on both (with `--cluster-init` all servers are control-plane), system pods Running (Traefik/ServiceLB may have one replica or DaemonSet on both).

## Post-join

1. **Storage**: local-path PVCs remain bound to node-1. For workloads to reschedule, install a replicated storage class or use node affinity; PostgreSQL/Redis volumes are not replicated automatically.
2. **TLS SAN**: clients using the new node IP in kubeconfig may need `--tls-san <NODE_2_IP>` (already set in join script).
3. **Observability**: node-exporter and Fluent Bit DaemonSets automatically schedule on node-2; verify `kubectl -n observability get pods -o wide`.
4. **Scaling**: raise replicas/autoscaling (`values-production.yaml`), ensure PodDisruptionBudgets render, add pod anti-affinity if desired.
5. **Backup**: etcd snapshots now include both members; keep taking snapshots and off-host copies.

## Troubleshooting

- `Waiting for etcd server to become ready` or API timeout → check TCP 2379-2380 and time sync (`timedatectl`).
- Pods on node-2 cannot reach pods on node-1 → check UDP 8472 (Flannel VXLAN) is allowed both directions.
- Node NotReady with `cni plugin not initialized` → verify Flannel interface/iptables and k3s logs (`journalctl -u k3s`).
- If node-2 is a fresh install that failed partway, remove `/etc/rancher/k3s` and `/var/lib/rancher/k3s` on node-2, then rerun join.
