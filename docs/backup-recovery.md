# Backup and recovery

## What is protected

| Data | Backup mechanism | Location | Notes |
| --- | --- | --- | --- |
| PostgreSQL (orders, products, reservations) | `scripts/backup.sh` runs `pg_dump --clean --if-exists --format=plain` in `postgres-0`, gzip -9 | `/var/backups/nexus/postgres-<UTC>.sql.gz` | Logical, consistent across related rows; suitable for restoring into the same or fresh PVC |
| Valkey (AOF, streams, notifications) | `BGSAVE` then `tar -czf` of `/data` inside `redis-0` | `/var/backups/nexus/redis-<UTC>.tar.gz` | Recreate pod/PVC and extract to `/data` to restore |
| Kubernetes cluster state (etcd) | `k3s etcd-snapshot save --name nexus-<UTC>` | `/var/lib/rancher/k3s/server/etcd-snapshots/` | Embedded etcd snapshot of all cluster objects |
| Runtime credentials | Manual copy | `/root/nexus-runtime/credentials.txt` (mode 600) | **Not** included in backups. Store in a password manager/secret vault |
| Container images | Rebuild from Git / local Docker build | Local Docker + K3s containerd | GitLab CI builds locally on node-1; optional registry push is not required |

Retention: `BACKUP_DIR` prunes `.gz` files older than `RETENTION_DAYS` (14 by default).

## Running backups

```bash
sudo BACKUP_DIR=/var/backups/nexus scripts/backup.sh
```

Recommended production schedule (cron or systemd timer on the node, or CI scheduled pipeline):

```cron
17 2 * * * root BACKUP_DIR=/var/backups/nexus /opt/nexus-platform/scripts/backup.sh >> /var/log/nexus-backup.log 2>&1
```

Copy backups off-host (object storage, rsync to a different region) and encrypt them if they contain customer data. Test restores regularly.

## Restore PostgreSQL

```bash
sudo scripts/restore.sh /var/backups/nexus/postgres-20261220T021700Z.sql.gz
```

The script:

1. Streams the decompressed SQL into `psql -v ON_ERROR_STOP=1` inside `postgres-0` as `POSTGRES_USER`.
2. Restarts `order-api` and `inventory-api` to discard pooled connections.
3. Waits for both rollouts to become ready.

Post-dump schema is `--clean --if-exists`, so tables are dropped/recreated; the whole script runs in one `psql` session. For point-in-time recovery beyond daily logical dumps, enable PostgreSQL WAL archiving or move to a managed database.

Verify:

```bash
scripts/health-check.sh
BASE_URL=http://nexus.<domain> tests/smoke.sh
```

## Restore Valkey

If the Redis PVC is lost or data is corrupted:

```bash
kubectl -n nexus scale deploy/notification-worker --replicas=0
kubectl -n nexus scale deploy/order-api --replicas=0
kubectl -n nexus delete statefulset redis
kubectl -n nexus delete pvc data-redis-0
# Re-apply chart (recreates StatefulSet + PVC)
helm -n nexus upgrade nexus-platform helm/nexus-platform --reuse-values
# Wait for redis-0 to be created, then copy backup into /data
kubectl -n nexus cp /var/backups/nexus/redis-<UTC>.tar.gz redis-0:/tmp/redis-backup.tar.gz
kubectl -n nexus exec redis-0 -- sh -c 'tar -xzf /tmp/redis-backup.tar.gz -C /data'
kubectl -n nexus delete pod redis-0
kubectl -n nexus scale deploy/order-api --replicas=1
kubectl -n nexus scale deploy/notification-worker --replicas=1
```

Note: the chart's data credentials Secret is preserved across upgrades and StatefulSet deletion, so Redis reuses the same password.

## Restore K3s etcd

On the server node (single node or each server):

```bash
sudo systemctl stop k3s
sudo k3s server --cluster-reset --cluster-reset-restore-path=/var/lib/rancher/k3s/server/etcd-snapshots/nexus-<UTC>
sudo systemctl start k3s
```

For a multi-server cluster, restore the snapshot on one server with `--cluster-reset`, then rejoin the other servers. Always verify `kubectl get nodes,pods -A` and application smoke tests afterward.

## Full disaster recovery (new host)

> **Step-by-step new-server guide:** [from-zero-recovery.md](from-zero-recovery.md) walks through every command for provisioning a brand-new server, rebuilding K3s, importing images, deploying the app and observability stack, restoring backups and verifying the result. The summary below is the recovery runbook checklist.

1. Provision a Linux host with the same prerequisites and Docker/Helm/kubectl.
2. Install K3s `--cluster-init --secrets-encryption`, persist `vm.max_map_count`.
3. Clone this repository (from GitHub; see the from-zero guide).
4. Copy runtime credentials and `/var/backups/nexus` from secure storage.
5. Build and import images (`scripts/build-images.sh`, `scripts/import-images.sh`).
6. Deploy the app (`scripts/deploy-app.sh`). The chart generates a fresh `nexus/nexus-data-credentials` Secret; PostgreSQL dumps contain table data and can be restored with the new credentials. If you also need the old Grafana password, restore `/root/nexus-runtime/credentials.txt` before running `deploy-observability.sh`.
7. Restore PostgreSQL, then Valkey if needed.
8. Deploy observability (`scripts/deploy-observability.sh`) and ingest verification.
9. Run smoke and health checks.

## Recovery objectives

- **RPO**: up to 24h with daily logical dumps; Valkey AOF loses at most ~1s with `appendfsync everysec` on a healthy disk.
- **RTO**: ~15–30 minutes on a prepared host for the app tier (excluding image transfer time); full observability similar.
- Improve RPO by scheduling more frequent dumps, WAL archiving, and off-host streaming replication for PostgreSQL.
