# Testing

## Test matrix

| Layer | Command | What it verifies |
| --- | --- | --- |
| Unit | `cd applications/order-api && npm test` | zod validation rules, email/name constraints, quantity bounds, money rounding, limit parsing (9 tests) |
| Type/build | `npm run build` in order-api and notification-worker | TypeScript strict compilation |
| Frontend | `cd applications/frontend && npm run typecheck && npm run build` | TS types + Vite production bundle |
| .NET build | `dotnet build applications/inventory-api/InventoryApi.csproj -c Release` | Compilation of minimal APIs and Npgsql usage |
| Helm | `helm lint helm/nexus-platform` and `helm template ...` | Chart schema and render correctness |
| Smoke E2E | `BASE_URL=http://nexus.<domain> tests/smoke.sh` | Live behavior across frontend, APIs, database, Redis Streams and worker |
| Health | `scripts/health-check.sh` | Rollout status + all endpoints + all UIs reachable (200) |

## Smoke test details

`tests/smoke.sh` performs real HTTP calls through Traefik:

1. `GET /` returns HTML containing the React root mount.
2. `GET /api/health` returns `status=ok` with PostgreSQL, Redis and inventory-api checks `up`.
3. `GET /api/inventory` returns at least 6 products; records the target product stock.
4. `POST /api/orders` creates a 1-unit order for **Aurora Arc Lamp**; asserts `CONFIRMED` and `notificationQueued=true`.
5. `GET /api/orders?limit=20` contains the new order ID.
6. `GET /api/inventory` shows stock decreased by one.
7. Polls `GET /api/notifications?limit=20` up to 15s for the order's notification (proves worker consumed the Redis Stream event).
8. `GET /api/stats` returns the expected shape.

The test creates real orders and reduces stock. Re-seed by clearing the PostgreSQL volume or create orders until low stock alert fires (useful for alert testing).

## Failure and resilience drills

Run these in a non-production environment or knowingly on the lab cluster:

1. **Pod self-healing**: `kubectl -n nexus delete pod -l app.kubernetes.io/name=order-api`; watch Deployment recreate it and readiness restore `/api/health`.
2. **Inventory dependency failure**: scale inventory-api to 0 (`kubectl -n nexus scale deploy/inventory-api --replicas=0`); `POST /api/orders` must return `503 inventory_unavailable`, stock must remain unchanged, `NexusInventoryApiDown` fires after 2m; scale back to 1 and verify recovery.
3. **Database outage**: `kubectl -n nexus scale statefulset/postgres --replicas=0`; order/inventory endpoints fail closed; readiness fails; scale back and verify data persists on PVC.
4. **Worker outage/backlog**: scale notification-worker to 0, place orders (events accumulate in `nexus:orders`), scale to 1 and verify notifications appear and pending gauge drains.
5. **Rate limiting**: send >30 POST /api/orders per minute from one IP; expect `429 rate_limited`.
6. **Validation**: POST invalid name/email/quantity; expect `400 validation_error` with field details.
7. **Insufficient stock**: order quantity 10 repeatedly until stock is exhausted; expect `409 insufficient_stock` with `available`.
8. **Idempotency**: same order reservation replay is handled by unique `order_id` in `inventory_reservations` (returns original reservation, does not decrement twice).
9. **Rollback**: `helm -n nexus history nexus-platform`; `helm -n nexus rollback nexus-platform <rev>`; verify smoke.
10. **Dashboard access**: `curl -o /dev/null -w '%{http_code}' http://grafana.<domain>/api/health` → `200`; Prometheus `/-/ready`, Alertmanager `/-/ready`, Jaeger `/`, Tempo `/ready` and Kibana `/api/status` also return `200` without basic auth.

## Observability verification

```bash
# Prometheus targets (after auth)
curl -s -u "$USER:$PASS" "http://prometheus.<domain>/api/v1/targets?state=active" \
  | jq -r '.data.activeTargets[] | select(.labels.namespace=="nexus") | "\(.labels.job) \(.health)"'

# Prometheus query for order metrics
curl -s -u "$USER:$PASS" --get "http://prometheus.<domain>/api/v1/query" \
  --data-urlencode 'query=nexus_orders_created_total'

# Jaeger services via port-forward
kubectl -n observability port-forward svc/jaeger 16686:16686 &
curl -s http://127.0.0.1:16686/api/services | jq

# Elasticsearch indices via port-forward
kubectl -n observability port-forward svc/elasticsearch 9200:9200 &
curl -s 'http://127.0.0.1:9200/_cat/indices/nexus-logs-*?v'
```

## Linting and hygiene

- `helm lint` clean (warning: chart icon recommended only).
- All repo scripts pass `bash -n`.
- No credentials, runtime secrets, dumps or real server IPs are committed; `.gitignore` covers `node_modules`, `dist`, `bin`, `obj`, `.runtime`, env files, backups and Helm packages.
- Security contexts satisfy Kubernetes Pod Security `restricted` in the `nexus` namespace.
