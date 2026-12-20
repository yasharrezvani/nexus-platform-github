#!/usr/bin/env bash
# Backup PostgreSQL, Valkey AOF and a K3s etcd snapshot. Secrets are NOT copied into
# the backup directory; store /root/nexus-runtime/credentials.txt in a secret manager.
# Usage: BACKUP_DIR=/var/backups/nexus scripts/backup.sh
set -euo pipefail
umask 077

if [[ -z "${KUBECONFIG:-}" && -r /etc/rancher/k3s/k3s.yaml ]]; then export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; fi

NAMESPACE="${NAMESPACE:-nexus}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/nexus}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

install -d -m 700 "${BACKUP_DIR}"
echo "==> Backing up PostgreSQL to ${BACKUP_DIR}"
kubectl -n "${NAMESPACE}" exec postgres-0 -- sh -c \
  'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --format=plain' \
  | gzip -9 > "${BACKUP_DIR}/postgres-${STAMP}.sql.gz"

echo "==> Backing up Valkey snapshot"
kubectl -n "${NAMESPACE}" exec redis-0 -- sh -c \
  'valkey-cli --no-auth-warning -a "$REDIS_PASSWORD" BGSAVE >/dev/null && sleep 2 && tar -C /data -czf - .' \
  > "${BACKUP_DIR}/redis-${STAMP}.tar.gz"

if command -v k3s >/dev/null 2>&1 && [[ -d /var/lib/rancher/k3s/server ]]; then
  echo "==> Saving K3s etcd snapshot"
  k3s etcd-snapshot save --name "nexus-${STAMP}" >/dev/null
fi

echo "==> Pruning backups older than ${RETENTION_DAYS} days"
find "${BACKUP_DIR}" -maxdepth 1 -type f -name '*.gz' -mtime +"${RETENTION_DAYS}" -delete
ls -lh "${BACKUP_DIR}"
echo "Backup complete. Copy ${BACKUP_DIR} and the runtime credentials to off-host storage."
