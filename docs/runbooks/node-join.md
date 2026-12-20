# Runbook: joining an additional node (node-2)

## Firewall requirements

From **node-1** (first server) to **node-2** and between servers:

- TCP `6443` – Kubernetes API server
- TCP `2379-2380` – embedded etcd peer/client (server joins only)
- TCP `10250` – kubelet
- TCP `22` (or the node's SSH port) – SSH for automation from node-1 or CI/admin
- UDP `8472` – Flannel VXLAN overlay
- Also allow return traffic; between agents add TCP `10256` (kube-proxy health) if used. ICMP helps MTU diagnosis.

On node-2 itself (Ubuntu with ufw active or iptables rules), allow the node-1 IP:

```bash
sudo ufw allow from <NODE_1_IP> to any
# or provider firewall/security group: allow all traffic from <NODE_1_IP>
```

If node-2 is behind a provider firewall/security group, add an inbound rule permitting `<NODE_1_IP>` on the ports above. If the provider also filters **outbound** traffic, add matching outbound rules to `<NODE_1_IP>` as well.

## Web-only egress environments (SSH L3 tunnel workaround)

Both nodes in the current environment are behind provider-level filtering that only permits
web ports (TCP 80/443 and DNS 53); host `ufw`/`iptables` are inactive. Provider rules that
allow all node-to-node traffic remain the preferred fix. When they cannot be changed,
node-2 can still join as a **worker agent** through an SSH Layer-3 tunnel over TCP 443:

- Node-2 runs `sshd` on TCP 443 (systemd socket drop-in), so node-1 can reach it.
- Node-1 runs an `ssh -N -w 0:0` tunnel to node-2 and creates `tun0` with
  `<TUN_NODE1_IP>/30`; node-2's matching `tun0` has `<TUN_NODE2_IP>/30`.
- Node-2 routes node-1's public IP through `tun0` using policy routing (fwmark `0x1`,
  table `100`) and SNATs traffic leaving `tun0` to `<TUN_NODE2_IP>`. Marks are applied to:
  - local TCP `6443` to node-1 (K3s agent remotedialer)
  - local UDP `8472` to node-1 (Flannel VXLAN)
  - forwarded TCP `<KUBE_API_CLUSTER_IP>:443` (default service CIDR uses `10.43.0.1`)
    and TCP `<NODE_1_IP>:6443` so pods on node-2 can reach the Kubernetes API.
- Without the source route/SNAT, tunnel packets leave with node-2's public source address
  and replies are filtered. Without the PREROUTING mark, pods on node-2 time out on the
  Kubernetes API service (operator/kube-state-metrics crash-loop).
- Node-1 → node-2 pod traffic and node-2 → node-1 pod traffic both traverse VXLAN over
  this tunnel once node-2 is joined with `--node-ip <TUN_NODE2_IP> --flannel-iface tun0`.

### 1. Allow SSH on 443 and TUN on node-2

```bash
# On node-2: move sshd socket to port 443 (or add a second ListenStream)
mkdir -p /etc/systemd/system/ssh.socket.d
printf '[Socket]\nListenStream=443\n' > /etc/systemd/system/ssh.socket.d/zz-443.conf
sed -i '1i PermitTunnel yes' /etc/ssh/sshd_config  # Ubuntu's Include directive is commented out; run once
systemctl daemon-reload && systemctl restart ssh.socket
sshd -T | grep -i permittunnel
```

### 2. Start the tunnel on node-1

```ini
# /etc/systemd/system/nexus-ssh-tunnel.service on node-1
[Unit]
Description=Nexus K3s SSH tunnel to node-2 over TCP 443
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/ssh -N -w 0:0 -o BatchMode=yes -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
  -i /root/.ssh/id_ed25519_nexus root@<NODE_2_SSH_ALIAS>
ExecStartPost=/bin/sh -c 'for i in $(seq 1 40); do if ip link show tun0 >/dev/null 2>&1; then ip addr replace <TUN_NODE1_IP>/30 dev tun0; ip link set tun0 up; exit 0; fi; sleep 0.5; done; exit 1'
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

### 3. Configure node-2 policy routing

Create `/usr/local/sbin/nexus-tunnel-net.sh` on node-2 (replace placeholders):

```bash
#!/usr/bin/env bash
set -u
while true; do
  if ip link show tun0 >/dev/null 2>&1; then
    ip addr replace <TUN_NODE2_IP>/30 dev tun0
    ip link set tun0 up
    ip route replace <NODE_1_IP>/32 dev tun0 src <TUN_NODE2_IP> table 100
    ip rule add fwmark 0x1 lookup 100 priority 100 2>/dev/null || true
    # Locally generated K3s API (remotedialer) and Flannel VXLAN traffic
    iptables -t mangle -C OUTPUT -d <NODE_1_IP>/32 -p tcp --dport 6443 -j MARK --set-mark 0x1 2>/dev/null || \
      iptables -t mangle -A OUTPUT -d <NODE_1_IP>/32 -p tcp --dport 6443 -j MARK --set-mark 0x1
    iptables -t mangle -C OUTPUT -d <NODE_1_IP>/32 -p udp --dport 8472 -j MARK --set-mark 0x1 2>/dev/null || \
      iptables -t mangle -A OUTPUT -d <NODE_1_IP>/32 -p udp --dport 8472 -j MARK --set-mark 0x1
    # Forwarded pod traffic to the Kubernetes API ClusterIP (DNAT happens after PREROUTING)
    iptables -t mangle -C PREROUTING -d <KUBE_API_CLUSTER_IP>/32 -p tcp --dport 443 -j MARK --set-mark 0x1 2>/dev/null || \
      iptables -t mangle -A PREROUTING -d <KUBE_API_CLUSTER_IP>/32 -p tcp --dport 443 -j MARK --set-mark 0x1
    iptables -t mangle -C PREROUTING -d <NODE_1_IP>/32 -p tcp --dport 6443 -j MARK --set-mark 0x1 2>/dev/null || \
      iptables -t mangle -A PREROUTING -d <NODE_1_IP>/32 -p tcp --dport 6443 -j MARK --set-mark 0x1
    # Ensure packets leaving through the tunnel use the tunnel address
    iptables -t nat -C POSTROUTING -o tun0 -j SNAT --to-source <TUN_NODE2_IP> 2>/dev/null || \
      iptables -t nat -A POSTROUTING -o tun0 -j SNAT --to-source <TUN_NODE2_IP>
  fi
  sleep 5
done
```

Run it under a systemd service (`nexus-tunnel-net.service`, `After=network-online.target`,
`ExecStart=/usr/local/sbin/nexus-tunnel-net.sh`, `Restart=always`) and enable it.

Add the tunnel peer name on node-2 so K3s joins through the tunnel:

```bash
echo "<TUN_NODE1_IP> node-1" >> /etc/hosts
```

### 4. Join node-2 as an agent through the tunnel

```bash
# On node-2
TOKEN="<NODE_TOKEN>"   # from node-1: cat /var/lib/rancher/k3s/server/node-token
SERVER_URL=https://node-1:6443 \
NODE_IP=<TUN_NODE2_IP> \
NODE_ROLE=agent \
FLANNEL_IFACE=tun0 \
NODE_TOKEN="${TOKEN}" \
sudo -E scripts/join-node.sh
```

### 5. Prevent ServiceLB from taking port 443 on node-2

K3s ServiceLB runs a `svclb-*` DaemonSet with `hostPort` 80/443. On node-2, port 443
belongs to `sshd`; letting `svclb` schedule there shadows SSH and breaks the tunnel.
Label nodes explicitly so ServiceLB only binds on node-1 (the public ingress node):

```bash
kubectl label node node-1 svccontroller.k3s.cattle.io/enablelb=true --overwrite
kubectl label node node-2 svccontroller.k3s.cattle.io/enablelb=false --overwrite
kubectl -n kube-system get ds,pods -l app=svclb-traefik-61863d2a -o wide
```

### 6. Load application images on node-2

The Nexus images are built locally and not published to a public registry, so import them
into node-2's containerd before scheduling app pods there:

```bash
# On node-1
IMPORT_HOSTS="root@<NODE_2_SSH_ALIAS>" scripts/import-images.sh
```

### 7. Balance workloads across both nodes

The app chart renders `topologySpreadConstraints` (`kubernetes.io/hostname`, `maxSkew: 1`,
`whenUnsatisfiable: ScheduleAnyway`) for every stateless app deployment when
`spreadAcrossNodes: true` (default in `values.yaml`). Deploy with 2 replicas per service
(`REPLICAS=2` is the default in `scripts/deploy-app.sh`), or enable HPA in
`values-production.yaml`. Each app then keeps one replica on each node.

Stateless observability workloads (Jaeger, Kibana, OTel Collector, kube-state-metrics,
Prometheus Operator) can also run on node-2; deleting their pods lets the scheduler place
them on node-2, which has more free capacity. Stateful pods with local-path PVCs
(PostgreSQL, Redis, Prometheus, Alertmanager, Grafana, Elasticsearch, Tempo) and the
Traefik ServiceLB pod stay on node-1. Pods on node-2 reach the Kubernetes API, CoreDNS and
node-1 pods through the tunnel marks described above.

Operational note: the tunnel is a single point of failure for node-2 (if the SSH tunnel or
node-1 fails, node-2 goes NotReady). Prefer provider firewall rules allowing the required
ports, or a production overlay (WireGuard/Tailscale) before treating node-2 as HA capacity.

## Verify connectivity for normal (non-tunnelled) setups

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

The script installs K3s `v1.37.4+k3s1` as an additional **server** (control-plane/etcd member)
with `--server`, `--node-name node-2`, `--node-ip`, `--tls-san <NODE_2_IP>`,
`--write-kubeconfig-mode 644`, `--secrets-encryption`.

### Recommended for a two-node WAN cluster: join as an agent

Two etcd servers do not provide fault tolerance (quorum is 2/2) and cross-provider/WAN etcd
latency is risky. For a second node used mainly for compute, join it as a **worker agent**
instead (this is how node-2 is joined in this environment):

```bash
# Run on node-2 (after connectivity to node-1:6443 is available)
SERVER_URL=https://<NODE_1_IP>:6443 \
NODE_IP=<NODE_2_IP> \
NODE_ROLE=agent \
NODE_TOKEN="${TOKEN}" \
sudo -E scripts/join-node.sh
```

Add `FLANNEL_IFACE=tun0` when Flannel runs over a tunnel interface. For an agent join,
node-2 only needs outbound TCP `6443` to node-1; node-1 must reach node-2 TCP `10250`
(kubelet) and UDP `8472` (VXLAN). Agent nodes do not run etcd, reducing WAN/etcd risk.
Promote a third server or add a third low-latency node before relying on control-plane HA.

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
kubectl get pods -A -o wide
kubectl get --raw='/readyz?verbose' | tail -5
```

Expected: both nodes `Ready` (`node-2` has role `<none>` for an agent join), system pods
Running, Nexus app deployments have 2 replicas each spread one per node, and the ServiceLB
DaemonSet only has a pod on node-1 (when node-2's 443 is used by SSH).

Also verify cross-node and node-2 API access after a join:

```bash
kubectl -n observability logs deploy/kube-prometheus-stack-kube-state-metrics --tail=5
kubectl -n nexus exec deploy/frontend -- curl -sS --max-time 4 <NODE_2_POD_IP>:8080/healthz
```

## Post-join

1. **Storage**: local-path PVCs remain bound to node-1. For workloads to reschedule, install a
   replicated storage class or use node affinity; PostgreSQL/Redis volumes are not replicated
   automatically.
2. **TLS SAN**: clients using the new node IP in kubeconfig may need `--tls-san <NODE_2_IP>`
   (already set in join script).
3. **Observability**: node-exporter and Fluent Bit DaemonSets automatically schedule on node-2;
   verify `kubectl -n observability get pods -o wide`.
4. **Scaling/balancing**: replicas 2 with topology spread (default in `deploy-app.sh`) or HPA
   via values-production; stateless observability pods can run on node-2, while local-path
   stateful pods and Traefik stay on node-1.
5. **Backup**: etcd snapshots now include both members; keep taking snapshots and off-host copies.

## Troubleshooting

- `kubectl logs/exec` on node-2 returns `502` / `failed to find Session for client node-2` →
  node-2's k3s-agent cannot reach the server's advertised API address (remotedialer).
  Check node-2 policy routing/SNAT and `curl -k https://<NODE_1_PUBLIC_IP>:6443/version`.
- Pods on node-2 time out reaching `https://kubernetes.default:443`, or
  operator/kube-state-metrics crash-loop → add the `PREROUTING` marks for the Kubernetes API
  ClusterIP and node-1 `6443` and verify SNAT on `tun0`.
- `ssh` on node-2:443 closes after the join → `svclb-traefik` took hostPort 443. Label node-2
  `svccontroller.k3s.cattle.io/enablelb=false` and node-1 `...=true`; the DaemonSet selector
  requires an explicit `true` on at least one node.
- `Waiting for etcd server to become ready` or API timeout → check TCP 2379-2380 and time sync
  (`timedatectl`).
- Pods on node-2 cannot reach pods on node-1 → check UDP 8472 (Flannel VXLAN) both directions
  and Flannel FDB/routes; over a tunnel verify the OUTPUT mark + SNAT.
- Node NotReady with `cni plugin not initialized` → verify Flannel interface/iptables and k3s
  logs (`journalctl -u k3s-agent`).
- If node-2 is a fresh install that failed partway, remove `/etc/rancher/k3s` and
  `/var/lib/rancher/k3s` on node-2, then rerun join.
