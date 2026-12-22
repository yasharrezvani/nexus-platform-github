#!/usr/bin/env bash
# Backup PostgreSQL, Valkey AOF and an etcd snapshot (on control-plane nodes).
# Secrets are NOT copied into the backup directory; store
# /root/nexus-runtime/credentials.txt in a secret manager.
# Usage: BACKUP_DIR=/var/backups/nexus scripts/backup.sh
set -euo pipefail
umask 077

if [[ -z "${KUBECONFIG:-}" && -r /etc/kubernetes/admin.conf ]]; then export KUBECONFIG=/etc/kubernetes/admin.conf; fi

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

if [[ -f /etc/kubernetes/manifests/etcd.yaml ]]; then
  echo "==> Saving etcd snapshot (kubeadm static pod)"
  ETCD_POD="$(kubectl -n kube-system get pods -l component=etcd -o jsonpath='{.items[0].metadata.name}')"
  # /var/lib/etcd inside the etcd static pod is a hostPath to /var/lib/etcd on the node.
  kubectl -n kube-system exec "${ETCD_POD}" -- sh -c \
    "ETCDCTL_API=3 etcdctl --endpoints=https://127.0.0.1:2379 \
      --cacert=/etc/kubernetes/pki/etcd/ca.crt \
      --cert=/etc/kubernetes/pki/etcd/server.crt \
      --key=/etc/kubernetes/pki/etcd/server.key \
      snapshot save /var/lib/etcd/nexus-${STAMP}.db" >/dev/null
  cp "/var/lib/etcd/nexus-${STAMP}.db" "${BACKUP_DIR}/etcd-${STAMP}.db"
  rm -f "/var/lib/etcd/nexus-${STAMP}.db"
fi

echo "==> Pruning backups older than ${RETENTION_DAYS} days"
find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name '*.gz' -o -name 'etcd-*.db' \) -mtime +"${RETENTION_DAYS}" -delete
ls -lh "${BACKUP_DIR}"
echo "Backup complete. Copy ${BACKUP_DIR} and the runtime credentials to off-host storage."
