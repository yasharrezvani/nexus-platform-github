#!/usr/bin/env bash
# Restore a PostgreSQL dump produced by scripts/backup.sh.
# Usage: scripts/restore.sh /var/backups/nexus/postgres-YYYYMMDDTHHMMSSZ.sql.gz
set -euo pipefail

if [[ -z "${KUBECONFIG:-}" && -r /etc/kubernetes/admin.conf ]]; then export KUBECONFIG=/etc/kubernetes/admin.conf; fi

NAMESPACE="${NAMESPACE:-nexus}"
DUMP_FILE="${1:-}"

if [[ -z "${DUMP_FILE}" || ! -r "${DUMP_FILE}" ]]; then
  echo "Usage: $0 <postgres-dump.sql.gz>" >&2
  exit 1
fi

echo "==> Restoring ${DUMP_FILE} into postgres-0 (${NAMESPACE})"
echo "    Scale application writes down first if this is a production restore."
gunzip -c "${DUMP_FILE}" | kubectl -n "${NAMESPACE}" exec -i postgres-0 -- sh -c \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'

echo "==> Restarting application tier to clear pooled connections"
kubectl -n "${NAMESPACE}" rollout restart deployment/order-api deployment/inventory-api
kubectl -n "${NAMESPACE}" rollout status deployment/order-api --timeout=120s
kubectl -n "${NAMESPACE}" rollout status deployment/inventory-api --timeout=180s
echo "Restore complete."
