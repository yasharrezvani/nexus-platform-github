# Runbook: application rollback and remediation

## Symptoms

- `NexusOrderApiDown`, `NexusOrderApiHighErrorRate`, `NexusOrderApiHighLatency`, `NexusOrderFailuresElevated`
- Smoke test failing after a deploy; CrashLoopBackOff; readiness failures.

## Triage

```bash
kubectl -n nexus get deploy,pods -o wide
kubectl -n nexus describe pod -l app.kubernetes.io/name=order-api | tail -40
kubectl -n nexus logs deploy/order-api --tail=100
kubectl -n nexus logs deploy/inventory-api --tail=100
helm -n nexus history nexus-platform
curl -s http://nexus.<domain>/api/health | jq
```

Correlate a failing request using the `trace_id` in order-api logs with Jaeger/Tempo (Grafana Explore). Check Prometheus panels for order failures, reservation outcomes, and inventory latency.

## Rollback

```bash
helm -n nexus history nexus-platform
helm -n nexus rollback nexus-platform <REVISION> --wait --timeout 5m
kubectl -n nexus rollout status deploy/frontend deploy/order-api deploy/inventory-api deploy/notification-worker --timeout=180s
BASE_URL=http://nexus.<domain> tests/smoke.sh
```

If Helm release is stuck/failed and rollback is insufficient:

```bash
helm -n nexus uninstall nexus-platform --wait
scripts/deploy-app.sh
```

The data credentials Secret is preserved (`helm.sh/resource-policy: keep`) and PVCs are retained, so data remains.

## Dependency-specific checks

- Inventory errors: `kubectl -n nexus logs deploy/inventory-api --tail=100`; check PostgreSQL health via `postgres-0` logs and `/health/ready`.
- Order persistence/queue errors: check `postgres` and `redis` Service endpoints, Secret keys, and NetworkPolicies.
- Worker backlog: `kubectl -n nexus exec redis-0 -- sh -c 'valkey-cli --no-auth-warning -a "$REDIS_PASSWORD" XPENDING nexus:orders notification-workers'`.
- Rate limiting: clients receive `429`; this is expected above 30 orders/min/IP.

## Escalation

If rollback does not restore service, follow [node-failure.md](node-failure.md) and [observability-recovery.md](observability-recovery.md).
