# Runbook: node failure / recovery

## Symptoms

- `NexusNodeMemoryPressure`, `NexusNodeDiskPressure`, node `NotReady`, pods evicted or OOMKilled.
- On a single-node cluster, all endpoints unreachable.

## Triage

```bash
kubectl get nodes -o wide
kubectl describe node node-1 | sed -n '/Conditions:/,/Addresses:/p;/Allocated resources:/,$p'
kubectl top nodes 2>/dev/null || true
kubectl top pods -A --sort-by=memory | head -20
df -h / /var/lib/rancher /var/lib/containerd
free -h
journalctl -u k3s -n 100 --no-pager
```

## Memory pressure

1. Identify top consumers (`kubectl top pods -A`). Typical largest: Elasticsearch, Prometheus, Grafana, .NET service.
2. Restart leaking/oversized pods or reduce resources/retention:
   - `kubectl -n observability rollout restart deploy/grafana`
   - lower `prometheus.prometheusSpec.retention`/`retentionSize` and re-run `scripts/deploy-observability.sh`.
3. Check OOMKilled events: `kubectl get events -A --field-selector reason=OOMKilling`.
4. Long term: add a node and reschedule workloads; tune JVM/heap/limits.

## Disk pressure

1. `df -h` and `du -sh /var/lib/rancher/k3s/storage/* /var/lib/containerd /var/lib/nexus /var/backups/nexus 2>/dev/null | sort -h | tail`.
2. Remove old backups (`scripts/backup.sh` prunes >14d) and unused Docker images (`docker image prune -a`).
3. Reduce Elasticsearch indices (delete old `nexus-logs-*`) or Prometheus retention; clean containerd unused images (`k3s crictl rmi --prune`).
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

## Single-node outage

1. Recover the host/provider console. If the VM is lost, provision a new host and follow [backup-recovery.md](../backup-recovery.md) full disaster recovery.
2. Restore etcd snapshot only if cluster objects are corrupted; otherwise reinstall K3s and restore app/observability.
3. Verify with `scripts/health-check.sh` and smoke test.

## Multi-node considerations

With etcd quorum (3 servers), one node failure keeps the control plane available. Stateful pods using local-path remain bound to their original node until it returns; migrate storage before relying on rescheduling.
