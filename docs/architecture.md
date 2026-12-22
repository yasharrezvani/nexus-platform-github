# Architecture

## Context

Nexus Platform demonstrates a realistic microservices commerce system that fits on a single 4 vCPU / 8 GB RAM node while keeping a clean path to multi-node operation. Two languages (Node.js and ASP.NET Core) exercise polyglot operations, metrics, logs, and distributed tracing end to end.

## Deployment topology

- **node-1** — Kubernetes control plane bootstrapped with kubeadm (stacked etcd, containerd, Flannel CNI), public ingress (Traefik with hostPort 80/443), and all local-path PVC workloads (PostgreSQL, Valkey, Prometheus, Alertmanager, Grafana, Elasticsearch, Tempo).
- **node-2** — Kubernetes worker node behind provider filtering, joined with `kubeadm join` through an SSH Layer-3 tunnel on TCP 443 (API, Flannel VXLAN and pod traffic). Runs one replica of each stateless Nexus service (2 replicas with hostname topology spread), plus Fluent Bit, node-exporter and stateless observability components (Jaeger, Kibana, OTel Collector, kube-state-metrics, Prometheus Operator).
- **Node-2 traffic** uses policy routing (`fwmark 0x1` → table `100`), SNAT on `tun0`, and OUTPUT/PREROUTING marks for the Kubernetes API, the API ClusterIP and Flannel VXLAN. Traefik only schedules on nodes labelled `nexus.io/ingress=true` (node-1), so SSH keeps port 443 on node-2. See [runbooks/node-join.md](runbooks/node-join.md).

## Components

| Component | Kind | Namespace | Port(s) | Notes |
| --- | --- | --- | --- | --- |
| frontend | Deployment + Service + Ingress | nexus | 8080 | nginx-unprivileged serving the Vite build; `/api` routed by Traefik to backends |
| order-api | Deployment + Service | nexus | 4001 | Express API; PostgreSQL + Redis client; OTLP HTTP exporter; `/metrics` |
| inventory-api | Deployment + Service | nexus | 8080 | ASP.NET Core minimal API; Npgsql transactions; OTLP gRPC exporter; `/metrics` |
| notification-worker | Deployment + Service | nexus | 9464 metrics | Redis Streams consumer group; OTLP HTTP exporter |
| postgres | StatefulSet + headless Service | nexus | 5432 | `postgres:16-alpine`, 5Gi PVC, seeded catalog via inventory-api |
| redis | StatefulSet + headless Service | nexus | 6379 | `valkey/valkey:8.0-alpine`, AOF everysec, 1Gi PVC, password auth |
| Traefik | Helm chart (ingress controller, hostPort) | kube-system | 80/443 | Entrypoint for app and observability ingresses; runs only on the ingress-labelled node |
| Prometheus stack | Helm release | observability | 9090 | Operator, Prometheus, Alertmanager, Grafana, node-exporter, kube-state-metrics |
| Tempo | Deployment + PVC | observability | 3200, 4317/4318 | Durable single-binary trace store, local-path 2Gi, 24h retention |
| Jaeger | Deployment | observability | 16686, 4317/4318 | All-in-one, in-memory, 10k traces for live search |
| OTel Collector | Deployment + Service | observability | 4317/4318 | Memory limiter + batch, fans out to Jaeger and Tempo |
| Elasticsearch | StatefulSet + Service | observability | 9200 | 8.17.3 single node, 512m heap, 4Gi PVC |
| Kibana | Deployment + Service | observability | 5601 | 8.17.3, reads `nexus-logs-*` |
| Fluent Bit | DaemonSet | observability | 2020 | Tails `/var/log/containers`, Kubernetes metadata enrichment |

## Request flows

### Storefront and order placement

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant T as Traefik
  participant F as frontend
  participant O as order-api
  participant I as inventory-api
  participant P as PostgreSQL
  participant R as Valkey
  participant W as notification-worker

  B->>T: GET /
  T->>F: /
  F-->>B: React app
  B->>T: GET /api/inventory
  T->>I: /api/inventory
  I->>P: SELECT products
  P-->>I: catalog
  I-->>B: items[]

  B->>T: POST /api/orders
  T->>O: create order (validated)
  O->>I: POST /api/inventory/reserve (traceparent)
  I->>P: BEGIN; idempotency check; SELECT FOR UPDATE; UPDATE; INSERT; COMMIT
  P-->>I: reservation + remaining stock
  I-->>O: reserved
  O->>P: INSERT order
  O->>R: XADD nexus:orders
  O-->>B: 201 confirmed order + traceId
  R-->>W: XREADGROUP
  W->>R: XACK + LPUSH nexus:notifications
```

### Failure compensation

If persistence to PostgreSQL or stream publishing fails after stock was reserved, `order-api` calls `POST /api/inventory/release` with the same `orderId`. `inventory-api` restores stock and marks the reservation `RELEASED` in a transaction. Reservations are idempotent by `order_id`, so client retries cannot double-reserve.

### Observability flow

```mermaid
flowchart LR
  subgraph Apps[namespace nexus]
    O[order-api] -. OTLP/HTTP :4318 .-> C
    I[inventory-api] -. OTLP/gRPC :4317 .-> C
    W[notification-worker] -. OTLP/HTTP :4318 .-> C
  end
  subgraph Obs[namespace observability]
    C[OTel Collector] -->|OTLP gRPC| J[Jaeger memory]
    C -->|OTLP gRPC| T[Tempo PVC]
    P[Prometheus] -->|/metrics| O
    P -->|/metrics| I
    P -->|/metrics| W
    P -->|remote read| AS[Alertmanager]
    G[Grafana] --> P
    G --> T
    G --> J
    G --> E[Elasticsearch]
    FB[Fluent Bit] --> E
    K[Kibana] --> E
    FB -. tail .-> Logs[/var/log/containers]
  end
```

## Kubernetes design choices

### Workload hardening

- Deployments use `maxUnavailable: 0`, `maxSurge: 1`, `minReadySeconds: 5`, `revisionHistoryLimit: 3`.
- All containers define startup/readiness/liveness probes and resource requests/limits.
- Pods run as non-root UIDs (`101` nginx, `1000` Node, `1654` ASP.NET, `70` PostgreSQL, `999` Valkey) with `seccompProfile: RuntimeDefault` and dropped capabilities.
- Frontend, order-api, inventory-api, and worker use read-only root filesystems with writable `emptyDir` for `/tmp` (and `/home/app` for .NET).
- ServiceAccount tokens are not automounted; each workload has a dedicated ServiceAccount.

### Network segmentation

`default-deny-ingress` applies to all pods in `nexus`. Explicit policies allow:

- Traefik (namespace `kube-system`) to frontend/order-api/inventory-api ports;
- order-api to inventory-api;
- Prometheus (namespace `observability`) to metrics ports;
- order-api and inventory-api to PostgreSQL;
- order-api and notification-worker to Redis.

Egress is unrestricted (needed for OTLP and DNS); tighten with egress policies once external endpoints are known.

### Naming and labels

Standard labels (`app.kubernetes.io/name`, `instance`, `part-of`, `component`, `managed-by`, `helm.sh/chart`) and selector labels feed Services, PDBs, NetworkPolicies and ServiceMonitors. The app Services carry `nexus.io/metrics: "true"` for scrape selection.

## Data model

- `products` (inventory-api owns schema): id, sku, name, description, category, price, stock, reserved, accent, icon, timestamps. Seeded with six products on startup if absent.
- `inventory_reservations`: order_id (PK), product_id, quantity, status (`RESERVED`/`RELEASED`), timestamps.
- `orders` (order-api owns schema): id, customer, product snapshot, quantity, unit_price, total, status, trace_id, created_at.
- Redis Stream `nexus:orders`, consumer group `notification-workers`, list `nexus:notifications` capped at 100 entries.

Both services bootstrap their schemas at startup with retry loops so first boot ordering is safe.

## Environment configuration

| Variable | Service | Source |
| --- | --- | --- |
| `DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD` | order-api, inventory-api, postgres | Helm values + data credentials Secret |
| `REDIS_HOST/REDIS_PORT/REDIS_PASSWORD` | order-api, worker, redis | Helm values + Secret |
| `INVENTORY_API_URL` | order-api | `http://inventory-api:8080` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | all services | `http://otel-collector.observability.svc.cluster.local:4318` (Node) / `:4317` (.NET gRPC) |
| `DEPLOYMENT_ENVIRONMENT`, `APP_VERSION` | all services | Helm values / chart appVersion |

## Scaling path

1. Add control-plane nodes with `kubeadm join --control-plane` (stacked etcd tolerates one node failure with 3 servers).
2. Set `replicas >= 2` + `autoscaling.enabled=true`; PDBs render automatically.
3. Replace local-path PVCs with a network storage class (Longhorn/Ceph/managed block storage) for pod rescheduling across nodes.
4. Move PostgreSQL/Redis to replicated or managed offerings before horizontal scale-out; app services are stateless.
5. Add dedicated observability node pool or external Prometheus/Elastic if retention grows.
