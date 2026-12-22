# Runbook: node failure / recovery

## Symptoms

- `NexusNodeMemoryPressure`, `NexusNodeDiskPressure`, node `NotReady`, pods evicted or OOMKilled.
- If node-1 fails, all endpoints are unreachable (ingress, etcd, stateful volumes).
- If node-2 or its SSH tunnel fails, node-2 is `NotReady` and worker replicas go away, but node-1 stays reachable.

## Triage

```bash
kubectl get nodes -o wide
kubectl describe node node-1 | sed -n '/Conditions:/,/Addresses:/p;/Allocated resources:/,$p'
kubectl top nodes 2>/dev/null || true
kubectl top pods -A --sort-by=memory | head -20
df -h / /var/lib/containerd /var/lib/etcd
free -h
journalctl -u kubelet -n 100 --no-pager
```

## Memory pressure

1. Identify top consumers (`kubectl top pods -A`). Typical largest: Elasticsearch, Prometheus, Grafana, .NET service.
2. Restart leaking/oversized pods or reduce resources/retention:
   - `kubectl -n observability rollout restart deploy/grafana`
   - lower `prometheus.prometheusSpec.retention`/`retentionSize` and re-run `scripts/deploy-observability.sh`.
3. Check OOMKilled events: `kubectl get events -A --field-selector reason=OOMKilling`.
4. Long term: add a node and reschedule workloads; tune JVM/heap/limits.

## Disk pressure

1. `df -h` and `du -sh /var/lib/containerd /var/lib/nexus /var/backups/nexus /var/lib/etcd 2>/dev/null | sort -h | tail`.
2. Remove old backups (`scripts/backup.sh` prunes >14d) and unused Docker images (`docker image prune -a`).
3. Reduce Elasticsearch indices (delete old `nexus-logs-*`) or Prometheus retention; clean containerd unused images (`crictl rmi --prune`).
4. Expand the disk at the provider and grow the filesystem if needed.
5. Fluent Bit buffer lives at `/var/lib/nexus/fluent-bit` (cap 512 MB); clear only if corrupted/stuck.

## Pod scheduling failures

```bash
kubectl -n nexus describe pod <pod> | tail -30
kubectl -n nexus get events --sort-by=.lastTimestamp | tail -20
```

- PodSecurity violation → confirm securityContext fields (non-root, drop ALL capabilities).
- ImagePullBackOff → verify image tag/registry path and that images are imported or registry credentials exist (`global.imageRegistry`, `global.imagePullSecrets`).
- PVC Pending → check local-path provisioner pod and disk.

## Single-node outage (node-1)

1. Recover the host/provider console. If the VM is lost, provision a new host and follow [backup-recovery.md](../backup-recovery.md) full disaster recovery.
2. Restore etcd snapshot only if cluster objects are corrupted; otherwise rebuild Kubernetes with kubeadm and restore app/observability.
3. Verify with `scripts/health-check.sh` and smoke test.

## Node-2 or tunnel outage

1. Check node-2 reachability (`ssh` on port 443) and on node-1 `systemctl status nexus-ssh-tunnel`, `ip -br addr show tun0`.
2. On node-2 check `systemctl status nexus-tunnel-net kubelet containerd`, `ip rule`, `ip route show table 100`, the mangle/SNAT rules, and that Traefik is not bound to hostPort 443 (`ss -ltnp | grep :443`).
3. Kill tunnel and kubelet recover automatically; restart `nexus-ssh-tunnel` (node-1) or `nexus-tunnel-net`/`containerd`/`kubelet` (node-2) if not.
4. Confirm `kubectl get nodes -o wide`, app replicas rescheduled one per node, and `kubectl -n observability logs deploy/kube-prometheus-stack-kube-state-metrics --tail=5` (pod-to-API routing on node-2).

## Multi-node considerations

With etcd quorum (3 control-plane nodes), one node failure keeps the control plane available. Stateful pods using local-path remain bound to their original node until it returns; migrate storage before relying on rescheduling. On this two-node cluster node-1 still holds the only control-plane/etcd member and all local-path volumes.
