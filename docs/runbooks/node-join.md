# Runbook: joining an additional node (node-2)

The cluster is bootstrapped with kubeadm on node-1 (`scripts/bootstrap-cluster.sh`). Additional
nodes join with `kubeadm join` (wrapped by `scripts/join-node.sh`). This runbook covers firewall
requirements, the automated join, the web-only SSH tunnel workaround and verification.

## Firewall requirements

Between **node-1** (control plane) and **node-2**:

- TCP `6443` – Kubernetes API server
- TCP `2379-2380` – etcd peer/client (additional control-plane nodes only)
- TCP `10250` – kubelet
- TCP `22` (or the node's SSH port) – SSH for automation from node-1 or CI/admin
- UDP `8472` – Flannel VXLAN overlay
- Also allow return traffic; add TCP `10256` (kube-proxy health) if used. ICMP helps MTU diagnosis.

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
node-2 can still join as a **worker** through an SSH Layer-3 tunnel over TCP 443:

- Node-2 runs `sshd` on TCP 443 (systemd socket drop-in), so node-1 can reach it.
- Node-1 runs an `ssh -N -w 0:0` tunnel to node-2 and creates `tun0` with
  `<TUN_NODE1_IP>/30`; node-2's matching `tun0` has `<TUN_NODE2_IP>/30`.
- Node-2 routes node-1's public IP through `tun0` using policy routing (fwmark `0x1`,
  table `100`) and SNATs traffic leaving `tun0` to `<TUN_NODE2_IP>`. Marks are applied to:
  - local TCP `6443` to node-1 (kubeadm join, kubelet and kube-proxy API traffic)
  - local UDP `8472` to node-1 (Flannel VXLAN)
  - forwarded TCP `<KUBE_API_CLUSTER_IP>:443` (kubeadm default service CIDR `10.96.0.0/12`
    means the `kubernetes` Service is normally `10.96.0.1`) and TCP `<NODE_1_IP>:6443`
    so pods on node-2 can reach the Kubernetes API.
- Without the source route/SNAT, tunnel packets leave with node-2's public source address
  and replies are filtered. Without the PREROUTING mark, pods on node-2 time out on the
  Kubernetes API service (operator/kube-state-metrics crash-loop).
- Node-1 → node-2 pod traffic and node-2 → node-1 pod traffic both traverse VXLAN over
  this tunnel once node-2 joins with kubelet `--node-ip <TUN_NODE2_IP>`. Flannel selects
  the interface that holds the node's InternalIP, so it binds `tun0` on node-2 and the
  public interface on node-1 automatically.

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
Description=Nexus SSH tunnel to node-2 over TCP 443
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
    # Locally generated kubeadm/kubelet API and Flannel VXLAN traffic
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

### 4. Join node-2 as a worker through the tunnel

On node-1, print the join command (token + CA cert hash):

```bash
sudo kubeadm token create --print-join-command
```

On node-2, install the node prerequisites if not already done, then join using the tunnel IP
as `NODE_IP`. `join-node.sh` writes a kubelet systemd drop-in with `--node-ip=<TUN_NODE2_IP>`,
so the node registers with the tunnel address and Flannel runs over `tun0`.

```bash
# On node-2
sudo scripts/install-kubeadm.sh
SERVER_URL=https://<NODE_1_IP>:6443 \
NODE_IP=<TUN_NODE2_IP> \
NODE_ROLE=worker \
NODE_TOKEN="<token>" \
CA_CERT_HASH="sha256:<ca-cert-hash>" \
sudo -E scripts/join-node.sh
```

### 5. Keep port 443 free on node-2

Traefik is installed by `scripts/install-addons.sh` with `hostPort` 80/443 and a
`nodeSelector` of `nexus.io/ingress: "true"`. On node-2, port 443 belongs to `sshd`;
the scheduler must not place Traefik there. Only node-1 carries the label:

```bash
kubectl get nodes -L nexus.io/ingress
# node-1  true
# node-2  <none>
# If node-2 was ever labelled, remove it:
kubectl label node node-2 nexus.io/ingress- 2>/dev/null || true
kubectl -n kube-system get pods -l app.kubernetes.io/name=traefik -o wide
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
Traefik ingress pod stay on node-1. Pods on node-2 reach the Kubernetes API, CoreDNS and
node-1 pods through the tunnel marks described above.

Operational note: the tunnel is a single point of failure for node-2 (if the SSH tunnel or
node-1 fails, node-2 goes NotReady). Prefer provider firewall rules allowing the required
ports, or a production overlay (WireGuard/Tailscale) before treating node-2 as HA capacity.

## Verify connectivity for normal (non-tunnelled) setups

```bash
for p in 22 6443 10250; do
  timeout 4 bash -c "cat < /dev/null > /dev/tcp/<NODE_2_IP>/$p" 2>/dev/null \
    && echo "$p open" || echo "$p filtered"
done
# UDP overlay cannot be tested with /dev/tcp; ensure provider allows UDP 8472.
```

## Join (automated from node-1)

```bash
# On node-1: print the join command; copy token and sha256 hash from the output
sudo kubeadm token create --print-join-command

# On node-2: install prerequisites and join as a worker
sudo scripts/install-kubeadm.sh
SERVER_URL=https://<NODE_1_IP>:6443 \
NODE_IP=<NODE_2_IP> \
NODE_TOKEN="<token>" \
CA_CERT_HASH="sha256:<ca-cert-hash>" \
sudo -E scripts/join-node.sh
```

`scripts/join-node.sh` runs `kubeadm join` with `--node-name`, `--cri-socket
unix:///var/run/containerd/containerd.sock`, and writes the kubelet node IP drop-in when
`NODE_IP` is set.

### Recommended for a two-node WAN cluster: join as a worker

Two etcd members do not provide fault tolerance (quorum is 2/2) and cross-provider/WAN etcd
latency is risky. For a second node used mainly for compute, join it as a **worker**
instead (this is how node-2 is joined in this environment). Worker nodes do not run etcd,
reducing WAN/etcd risk. Promote with a third low-latency control plane before relying on
control-plane HA.

To add a control-plane/etcd member (`NODE_ROLE=control-plane`, use 3+ control planes):

```bash
# On node-1: a certificate key for uploading control-plane certificates
sudo kubeadm init phase upload-certs --upload-certs
# Use the printed key with the same token/hash from kubeadm token create --print-join-command
SERVER_URL=https://<NODE_1_IP>:6443 \
NODE_IP=<NODE_3_IP> \
NODE_ROLE=control-plane \
NODE_TOKEN="<token>" \
CA_CERT_HASH="sha256:<ca-cert-hash>" \
CERTIFICATE_KEY="<certificate-key>" \
sudo -E scripts/join-node.sh
```

Alternatively use Ansible (run from a machine that has this repository checked out at
`/opt/nexus-platform` on the nodes, or adjust the `chdir` path):

```bash
cp ansible/inventory.example.ini ansible/inventory.ini   # edit hosts, use SSH keys
ansible-playbook -i ansible/inventory.ini ansible/prepare-nodes.yml
```

Never commit the bootstrap token, certificate key, kubeconfig, or passwords.

## Verify

From node-1:

```bash
kubectl get nodes -o wide
kubectl get pods -n kube-system -o wide
kubectl get pods -A -o wide
kubectl get --raw='/readyz?verbose' | tail -5
```

Expected: both nodes `Ready` (`node-2` has role `<none>` for a worker join), system pods
Running (CoreDNS, kube-proxy, Flannel, Traefik, metrics-server on node-1; Flannel and kube-proxy
on both nodes), Nexus app deployments have 2 replicas each spread one per node, and Traefik
only runs on node-1.

Also verify cross-node and node-2 API access after a join:

```bash
kubectl -n observability logs deploy/kube-prometheus-stack-kube-state-metrics --tail=5
kubectl -n nexus exec deploy/frontend -- curl -sS --max-time 4 <NODE_2_POD_IP>:8080/healthz
```

## Post-join

1. **Storage**: local-path PVCs remain bound to node-1. For workloads to reschedule, install a
   replicated storage class or use node affinity; PostgreSQL/Redis volumes are not replicated
   automatically.
2. **API certificate SANs**: kubeadm certificates are issued for the control-plane endpoint
   (the public IP) and the extra SANs passed at init. If workers should join through a
   different address (for example a tunnel IP), either route that address through the tunnel
   (default here) or re-run `kubeadm init` with an additional `--apiserver-cert-extra-sans`.
3. **Observability**: node-exporter and Fluent Bit DaemonSets automatically schedule on node-2;
   verify `kubectl -n observability get pods -o wide`.
4. **Scaling/balancing**: replicas 2 with topology spread (default in `deploy-app.sh`) or HPA
   via values-production; stateless observability pods can run on node-2, while local-path
   stateful pods and Traefik stay on node-1.
5. **Backup**: etcd snapshots now include both members; keep taking snapshots and off-host copies.

## Troubleshooting

- `kubeadm join` times out or `kubectl logs/exec` on node-2 fails → node-2 cannot reach the
  API server at the control-plane endpoint. Check the tunnel/policy routing/SNAT and
  `curl -k https://<NODE_1_IP>:6443/version` from node-2.
- Pods on node-2 time out reaching `https://kubernetes.default:443`, or
  operator/kube-state-metrics crash-loop → add the `PREROUTING` marks for the Kubernetes API
  ClusterIP and node-1 `6443` and verify SNAT on `tun0`.
- `ssh` on node-2:443 closes after cluster operations → Traefik took hostPort 443 on node-2.
  Ensure node-2 does not have `nexus.io/ingress=true` (`kubectl label node node-2 nexus.io/ingress-`).
- `Waiting for etcd server to become ready` or API timeout → check TCP 2379-2380 and time sync
  (`timedatectl`).
- Pods on node-2 cannot reach pods on node-1 → check UDP 8472 (Flannel VXLAN) both directions
  and Flannel FDB/routes; over a tunnel verify the OUTPUT mark + SNAT.
- Node NotReady with `cni plugin not initialized` → verify Flannel (`kubectl -n kube-flannel get pods -o wide`),
  `journalctl -u kubelet -n 100`, and that `/etc/cni/net.d/10-flannel.conflist` exists.
- Kubelet not starting / node does not register → `systemctl status kubelet`, `journalctl -u kubelet -n 100`,
  `systemctl status containerd`; confirm `SystemdCgroup = true` in `/etc/containerd/config.toml`.
- If node-2 is a fresh install that failed partway, reset it on node-2 with
  `sudo kubeadm reset -f && sudo rm -rf /etc/cni/net.d /var/lib/kubelet /etc/kubernetes`,
  remove the `20-node-ip.conf` drop-in if you want to change the node IP, then rerun the join.
