# Nexus Platform

A production-lean, cloud-native commerce platform on Kubernetes: an animated React storefront, a Node.js **order-api**, an ASP.NET Core **inventory-api**, a Redis Streams **notification-worker**, PostgreSQL, Valkey, and a complete observability stack (**Prometheus, Grafana, Alertmanager, Jaeger, Tempo, OpenTelemetry Collector, Elasticsearch, Fluent Bit, Kibana**).

It is designed to run on a constrained single node today and scale out to a multi-node K3s cluster without changing the application architecture.

---

## Table of Contents

- [What is included](#what-is-included)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Quick start](#quick-start)
- [CI/CD](#cicd)
- [Observability](#observability)
- [Testing](#testing)
- [Failure scenarios and recovery](#failure-scenarios-and-recovery)
- [Backup and recovery](#backup-and-recovery)
- [Scaling out and joining nodes](#scaling-out-and-joining-nodes)
- [Security](#security)
- [Benchmarks](#benchmarks)
- [Limitations and trade-offs](#limitations-and-trade-offs)
- [Documentation index](#documentation-index)

---

## What is included

| Layer | Technology | Highlights |
| --- | --- | --- |
| Frontend | React 18, TypeScript, Vite, Framer Motion, Lucide | Animated storefront, live stats, order creation modal, order table, notification activity feed, architecture overview; accessible reduced-motion support |
| Order service | Node.js 22, Express, TypeScript, pg, ioredis, pino, prom-client, OpenTelemetry | Order validation, inventory reservation via W3C trace context, PostgreSQL persistence, Redis Streams event publishing, rate limiting, `/metrics`, structured JSON logs |
| Inventory service | ASP.NET Core 8 (minimal APIs), Npgsql, prometheus-net, OpenTelemetry | Transactional stock reservation/release with idempotency, row-level locking, seed catalog, health probes, `/metrics`, OTLP traces |
| Notification worker | Node.js 22, TypeScript, Redis Streams consumer groups | At-least-once processing, `XAUTOCLAIM` recovery of pending messages, notification history in Redis, Prometheus metrics, OTLP traces |
| Data | PostgreSQL 16, Valkey 8 | StatefulSets with persistent volumes and probes; no secrets committed |
| Delivery | Helm 3, GitLab CI/CD, Docker, K3s | Reusable chart, environment values, rolling updates, probes, HPA/PDB templates, NetworkPolicies, runtime secret generation |
| Metrics | Prometheus Operator via kube-prometheus-stack, Alertmanager | ServiceMonitors, production rule set for availability, error ratios, p95 latency, stock, node memory and disk |
| Traces | OpenTelemetry Collector, Jaeger, Tempo | Collector fans out OTLP traces to Jaeger (live UI) and Tempo (durable local store), both provisioned in Grafana |
| Logs | Elasticsearch, Fluent Bit, Kibana | Fluent Bit tails CRI container logs, enriches with Kubernetes metadata, ships to `nexus-logs-*` indices |
| Dashboards | Grafana | Default Kubernetes dashboards + custom **Nexus Platform — Operations Overview** dashboard and trace/log datasources |

---

## Architecture

```mermaid
flowchart LR
  User[Browser] -->|HTTP :80| Traefik[Traefik Ingress]
  Traefik -->|/| Frontend[React SPA<br/>nginx-unprivileged :8080]
  Traefik -->|/api| OrderAPI[order-api<br/>Node.js :4001]
  Traefik -->|/api/inventory| InventoryAPI[inventory-api<br/>ASP.NET Core :8080]

  OrderAPI -->|SQL| Postgres[(PostgreSQL 16)]
  OrderAPI -->|reserve / release<br/>W3C trace context| InventoryAPI
  InventoryAPI -->|SQL transactions| Postgres
  OrderAPI -->|XADD nexus:orders| Redis[(Valkey 8)]
  Worker[notification-worker] -->|XREADGROUP / XAUTOCLAIM| Redis
  Worker -->|LPUSH notifications| Redis

  OrderAPI -. OTLP .-> OTel[OTel Collector]
  InventoryAPI -. OTLP .-> OTel
  Worker -. OTLP .-> OTel
  OTel --> Jaeger[Jaeger UI]
  OTel --> Tempo[Tempo]

  Prometheus[Prometheus] -->|scrape /metrics| OrderAPI
  Prometheus -->|scrape /metrics| InventoryAPI
  Prometheus -->|scrape /metrics| Worker
  Grafana[Grafana] --> Prometheus
  Grafana --> Tempo
  Grafana --> Jaeger
  Grafana --> Elasticsearch

  FluentBit[Fluent Bit DaemonSet] -->|tail /var/log/containers| Pods[All pods]
  FluentBit --> Elasticsearch[(Elasticsearch)]
  Kibana[Kibana] --> Elasticsearch
```

### Order flow

1. The browser submits an order to `POST /api/orders`.
2. `order-api` validates input and calls `inventory-api` (`POST /api/inventory/reserve`) with W3C trace headers.
3. `inventory-api` opens a PostgreSQL transaction, checks idempotency by `order_id`, locks the product row, reserves stock, and records the reservation.
4. `order-api` persists the confirmed order in PostgreSQL and publishes an event to the Redis Stream `nexus:orders`.
5. `notification-worker` consumes the event through consumer group `notification-workers`, simulates/stores a notification in `nexus:notifications`, and records metrics. Unacknowledged messages are reclaimed after 60 seconds.
6. A failure after reservation triggers a compensating `POST /api/inventory/release`.
7. Every service emits Prometheus metrics, structured JSON logs, and distributed traces correlated by `trace_id`/`traceId`.

See [docs/architecture.md](docs/architecture.md) for sequence diagrams and design details.

---

## Repository layout

```text
.
├── ansible/                      # Optional node preparation / join playbook (no credentials)
├── applications/
│   ├── frontend/                 # React + Vite storefront
│   ├── order-api/                # Node.js/Express order service
│   ├── inventory-api/            # ASP.NET Core inventory service
│   └── notification-worker/      # Redis Streams worker
├── docs/                         # Architecture, ADRs, runbooks, benchmarks, limitations
├── helm/nexus-platform/          # Application Helm chart + production values
├── observability/
│   ├── kube-prometheus-stack-values.yaml
│   ├── namespace.yaml            # Observability namespace
│   ├── prometheus/               # ServiceMonitors + PrometheusRule alerts
│   ├── tempo/                    # Single-binary Tempo + PVC
│   ├── jaeger/                   # Jaeger all-in-one (live UI)
│   ├── otel-collector/           # Collector fan-out to Jaeger + Tempo
│   ├── efk/                      # Elasticsearch, Kibana, Fluent Bit
│   ├── grafana/                  # Datasources + Nexus dashboard ConfigMap
│   └── ingress/                  # Protected UI ingresses
├── scripts/                      # build/import/deploy/health/smoke/backup/restore/join
├── tests/                        # End-to-end smoke test
└── .gitlab-ci.yml                # Validate → test → build/push → deploy pipeline
```

---

## Quick start

### Prerequisites

- A Linux host with K3s (these instructions target K3s `v1.37.4+k3s1`, embedded etcd), `kubectl`, Helm 3.16+, Docker, Node.js 22, .NET SDK 8, `jq`, `apache2-utils`, `openssl`.
- Ports `80` and `443` reachable for Traefik. No real domain is required: the deployment scripts default to `<public-ip>.nip.io`.

### 1. Bootstrap K3s (first control-plane node)

```bash
curl -sfL https://get.k3s.io | INSTALL_K3S_EXEC="server" sh -s - \
  --cluster-init \
  --node-name node-1 \
  --tls-san <PUBLIC_IP> \
  --write-kubeconfig-mode 644 \
  --secrets-encryption

sudo sysctl -w vm.max_map_count=262144   # required by Elasticsearch
echo 'vm.max_map_count=262144' | sudo tee /etc/sysctl.d/99-nexus.conf
```

On K3s, the default kubeconfig is `/etc/rancher/k3s/k3s.yaml`. The scripts use `KUBECONFIG` when set, otherwise fall back to that file.

### 2. Build and import images

```bash
scripts/build-images.sh                 # builds nexus/{frontend,order-api,inventory-api,notification-worker}:0.1.0
sudo scripts/import-images.sh           # imports into K3s containerd namespace k8s.io
# Multi-node cluster: also load into every worker (SSH targets, space-separated)
sudo IMPORT_HOSTS="root@<NODE_2_SSH_ALIAS>" scripts/import-images.sh
```

For a registry-backed workflow, set `REGISTRY_PREFIX=registry.example.com/nexus PUSH=true` and let CI publish images.

### 3. Deploy the application

```bash
export BASE_DOMAIN=203.0.113.10.nip.io   # or your real domain
scripts/deploy-app.sh
```

The script creates the `nexus` namespace (Pod Security `restricted`), installs/upgrades the Helm release with generated data credentials (kept outside Git on upgrades), and waits for all workloads. Credentials are stored in the Secret `nexus/nexus-data-credentials`; the chart preserves them across upgrades (`helm.sh/resource-policy: keep` + lookup).

### 4. Deploy observability

```bash
export BASE_DOMAIN=203.0.113.10.nip.io
scripts/deploy-observability.sh
```

This generates runtime UI credentials once and writes them **outside the repository** to `/root/nexus-runtime/credentials.txt` (mode `600`):

- Grafana admin username/password
- No basic-auth password: Grafana, Prometheus, Alertmanager, Jaeger, Tempo and Kibana are published without the Traefik basic-auth prompt; Grafana still requires its own admin login

The script deploys kube-prometheus-stack, Tempo, Jaeger, OTel Collector, EFK, Grafana datasources/dashboard, ServiceMonitors, alert rules, and protected ingresses.

### 5. Verify

```bash
export BASE_DOMAIN=203.0.113.10.nip.io
BASE_URL="http://nexus.${BASE_DOMAIN}" tests/smoke.sh
scripts/health-check.sh
```

Then open `http://nexus.<BASE_DOMAIN>` and dashboards at `grafana.<BASE_DOMAIN>` using the credentials file.

### Make targets / scripts

| Script | Purpose |
| --- | --- |
| `scripts/build-images.sh` | Build all four application images |
| `scripts/import-images.sh` | Import images into K3s containerd (optionally `IMPORT_HOSTS` for remote nodes) |
| `scripts/deploy-app.sh` | Helm upgrade/install the app tier with replicas spread across nodes (`REPLICAS`, default 2) |
| `scripts/deploy-observability.sh` | Deploy the full observability stack with runtime credentials |
| `scripts/health-check.sh` | Check workloads, app APIs and protected UIs |
| `scripts/smoke-test.sh` | Run the end-to-end smoke test |
| `scripts/backup.sh` / `scripts/restore.sh` | PostgreSQL, Valkey and etcd backup / restore |
| `scripts/join-node.sh` | Join an additional K3s node (`NODE_ROLE=agent` or `server`; optional `FLANNEL_IFACE`) |

---

## CI/CD

`.gitlab-ci.yml` defines four stages:

1. **validate** – `helm lint` (default + production values) and `helm template` sanity checks.
2. **test** – `order-api` unit tests + build, `notification-worker` build, frontend typecheck + production build, `inventory-api` restore + build.
3. **build** – Docker-in-Docker multi-service build, push `:<short-sha>` to the GitLab Container Registry, also `:latest` on the default branch.
4. **deploy** – manual `staging` and `production` Helm upgrades using a `KUBECONFIG` File variable, running rollout status checks; a separate manual `observability` job.

Required GitLab CI/CD variables (never commit):

- `KUBE_CONFIG` – file variable containing target kubeconfig
- `STAGING_BASE_DOMAIN`, `PRODUCTION_BASE_DOMAIN`
- `IMAGE_PULL_SECRET` – optional registry pull secret name in the target namespace
- `OBSERVABILITY_CREDENTIALS` – optional contents of the runtime credentials file for the observability job

See [docs/ci-cd.md](docs/ci-cd.md).

---

## Observability

### Metrics and alerting

- **Prometheus** scrapes kube-prometheus-stack defaults, node-exporter, kube-state-metrics and Nexus services via ServiceMonitors (`order-api`, `inventory-api`, `notification-worker`, `otel-collector`).
- **Nexus Platform — Operations Overview** Grafana dashboard covers order throughput, failures, p95 latency, HTTP routes, reservation outcomes, notification pipeline, stock levels, order value percentiles and node memory.
- **Alert rules** (`observability/prometheus/rules.yaml`) cover:
  - service scrape targets down (`order-api`, `inventory-api`, `notification-worker`, `otel-collector`);
  - order-api 5xx ratio > 5% and create-order p95 > 1s;
  - elevated order failures and inventory reservation error ratio;
  - notification processing failures;
  - low stock per product (<= 5 units for 10 minutes);
  - node memory > 90% and root filesystem > 85%.
- Alertmanager runs with a `null` receiver by default so the stack does not send spam; wire email/Slack/PagerDuty receivers in `kube-prometheus-stack-values.yaml` when integrations exist.
- Prometheus retention: `3d` / `3GB`; Alertmanager: `72h`; Grafana/Grafana PVC: `2Gi`; Prometheus PVC: `5Gi`.

### Traces

- `order-api`, `inventory-api` and `notification-worker` export OTLP to `otel-collector.observability.svc.cluster.local` (`:4318` HTTP for Node services, `:4317` gRPC for .NET).
- The collector applies memory limiting + batching and fans out to **Jaeger** (live, in-memory, 10k traces) and **Tempo** (durable local PVC, 24h block retention).
- Grafana is provisioned with Tempo and Jaeger datasources; Tempo is configured with trace-to-logs links into Elasticsearch.

### Logs (EFK)

- **Fluent Bit** DaemonSet tails `/var/log/containers/*.log` with the CRI parser, enriches records with Kubernetes metadata (`kubernetes` filter, `Merge_Log On`), adds `cluster=nexus-platform`, and writes daily indices `nexus-logs-YYYY.MM.DD` to Elasticsearch.
- **Elasticsearch** 8.17.3 single-node StatefulSet, 512m heap, 4Gi PVC, cluster-internal ClusterIP (security disabled inside the cluster only).
- **Kibana** 8.17.3 exposed through Traefik without basic auth and pre-provisioned with the `nexus-logs-*` data view and **Nexus Platform Logs** dashboard (also pre-provisioned as a Grafana Elasticsearch datasource).
- Fluent Bit keeps a file-system buffer under `/var/lib/nexus/fluent-bit` for short Elasticsearch outages.

See [docs/observability.md](docs/observability.md).

---

## Testing

| Test | Command | Scope |
| --- | --- | --- |
| Unit tests | `cd applications/order-api && npm test` | Validation, money rounding, limit parsing |
| Build checks | `npm run build` in Node projects; `npm run typecheck` + build in frontend; `dotnet build` in inventory-api | Type safety and production bundles |
| Helm validation | `helm lint helm/nexus-platform`; `helm template ...` | Chart rendering |
| Smoke test | `BASE_URL=http://nexus.<domain> tests/smoke.sh` | Frontend, health, inventory, order creation, stock decrement, notification consumption, stats |
| Health check | `scripts/health-check.sh` | Workloads, app APIs, observability UIs and auth enforcement |
| Failure drills | See [docs/testing.md](docs/testing.md) | Pod deletion, database dependency failure, rate limiting, rollback |

---

## Failure scenarios and recovery

| Scenario | Detection | Expected behavior | Recovery |
| --- | --- | --- | --- |
| `order-api` pod dies | Readiness fails, `NexusOrderApiDown`, 5xx/latency | Deployment restarts pod; Service stops routing to unready pod | Automatic; check logs/traces; `kubectl rollout restart` if stuck |
| `inventory-api` unavailable | `/api/health` reports `inventoryApi: down`; order API returns `503 inventory_unavailable`; no stock is changed | Orders fail closed without partial reservations | Restart pod; verify PostgreSQL; redeploy previous image if regression |
| PostgreSQL down | `order-api` `/api/health` and readiness fail; order/inventory 5xx | Pods stay running but not ready; no data loss on PVC; StatefulSet restarts | Restore PVC/snapshot using backup/restore runbook |
| Valkey down | readiness fails, notification queue unavailable | Order creation does not confirm without queuing; Redis StatefulSet restarts and reloads AOF | Automatic restart; restore AOF if volume lost |
| `notification-worker` down | `NexusNotificationWorkerDown`, pending stream grows | Events remain in `nexus:orders`; no lost orders | Worker restarts and consumes backlog; pending entries reclaimed via `XAUTOCLAIM` |
| Inventory reservation race | Transaction uses `SELECT ... FOR UPDATE` + idempotency by order id | Stock never oversold; duplicate order requests are idempotent | N/A |
| Traffic spike | Rate limit 30 orders/min per IP; HPA templates available | Excess requests receive `429 rate_limited` | Scale replicas on multi-node cluster |
| Bad release | Smoke/health checks fail after deploy | Rolling update with `maxUnavailable: 0`; previous ReplicaSet remains | `helm rollback nexus-platform <revision>` or runbook |
| Disk pressure | `NexusNodeDiskPressure`, ES/Prometheus retention bounds | Alerts fire before disk full | Prune old backups/logs, expand disk, tune retention |
| Node-1 failure | API, etcd, ingress and local-path stateful volumes on node-1 unavailable | Platform offline; node-2 loses its API tunnel | Restore node-1; if lost, rebuild and restore etcd + PostgreSQL/Valkey backups; add etcd members and replicated storage for HA |
| Node-2 failure | Worker pods on node-2 become unreachable; tunnel reconnects automatically | Stateless replicas keep serving from node-1; node-2 pods reschedule on recovery if resources allow | Check SSH tunnel, node-2 `k3s-agent`, Flannel/VXLAN and `scripts/health-check.sh` |

Detailed procedures: [docs/runbooks/](docs/runbooks/) and [docs/failure-scenarios.md](docs/failure-scenarios.md).

---

## Backup and recovery

`scripts/backup.sh` creates timestamped backups in `/var/backups/nexus` (mode 700):

- PostgreSQL logical dump (`pg_dump --clean --if-exists`, gzip);
- Valkey data snapshot (`BGSAVE` + tar of `/data`);
- K3s etcd snapshot (`k3s etcd-snapshot save`) on server nodes.

Retention defaults to 14 days. Backups deliberately do **not** contain Kubernetes Secrets or the runtime credentials file; store `/root/nexus-runtime/credentials.txt` (and any external secret manager copy) separately.

Restore PostgreSQL with `scripts/restore.sh <dump.sql.gz>`, which applies the dump with `ON_ERROR_STOP=1` and restarts the application deployments to clear pooled connections. Full procedures, including etcd restore and disaster recovery, are in [docs/backup-recovery.md](docs/backup-recovery.md).

---

## Scaling out and joining nodes

The cluster was initialised with embedded etcd so additional server nodes can join without downtime:

```bash
# Normal path: on the first server, allow the new node on TCP 6443, 2379-2380, 10250 and UDP 8472.
SERVER_URL=https://<FIRST_SERVER_IP>:6443 \
NODE_IP=<NEW_NODE_IP> \
NODE_ROLE=agent \
NODE_TOKEN="$(sudo cat /var/lib/rancher/k3s/server/node-token)" \
sudo -E scripts/join-node.sh

# After the join, load the locally built app images into the new node:
sudo IMPORT_HOSTS="root@<NODE_2_SSH_ALIAS>" scripts/import-images.sh
```

Use `NODE_ROLE=server` instead of `agent` only when adding an etcd/control-plane member
(with TCP 2379-2380 open both ways). See [docs/runbooks/node-join.md](docs/runbooks/node-join.md)
for firewall rules, the web-only egress (SSH tunnel) procedure, and verification.

> **Current state:** node-2 is joined as a **worker agent** (`Ready`) over an SSH Layer-3
> tunnel on TCP 443 because both nodes are behind provider firewalls that filter non-web
> ports. The tunnel carries the K3s API, Flannel VXLAN and pod traffic; details and caveats
> are in the node-join runbook. Node-2 is not a control-plane/etcd member.

### Workload placement

The four stateless Nexus services run with `replicas: 2` and `topologySpreadConstraints`
(`kubernetes.io/hostname`, `maxSkew: 1`, `whenUnsatisfiable: ScheduleAnyway`), keeping one
replica on each node. Stateless observability components (Jaeger, Kibana, OTel Collector,
kube-state-metrics, Prometheus Operator) can also be scheduled on node-2. Stateful pods
bound to local-path PVCs (PostgreSQL, Valkey, Prometheus, Alertmanager, Grafana,
Elasticsearch, Tempo) and Traefik/ServiceLB remain on node-1 because their volumes/ingress
are node-1-local. ServiceLB is explicitly disabled on node-2 (`svccontroller.k3s.cattle.io/enablelb=false`)
so it does not take hostPort 443 from node-2's SSH daemon. Move stateful workloads to
replicated storage before expecting them to fail over. PDBs render automatically with
multiple replicas.

---

## Security

- **Pod Security Admission**: `nexus` namespace enforces `restricted`; all app pods run non-root, drop all capabilities, disable privilege escalation, use `RuntimeDefault` seccomp, and most use read-only root filesystems with emptyDir mounts.
- **NetworkPolicies**: default deny ingress in `nexus`; explicit allow rules for Traefik → web services, order-api → inventory-api, observability → metrics ports, apps → PostgreSQL, order-api/worker → Redis.
- **Secrets**: no credentials in Git. Data credentials are generated at install time and preserved on upgrade; observability UI credentials are generated once into `/root/nexus-runtime` (mode 600). `.gitignore` excludes env files, runtime dirs, dumps and build outputs.
- **UI protection**: Grafana requires its own admin login; Prometheus, Alertmanager, Jaeger, Tempo and Kibana are exposed without Traefik basic auth (the basic-auth Middleware and password were removed). `health-check.sh` verifies each UI returns `200`.
- **Application hardening**: Helmet headers, JSON body limit, zod validation, order rate limiting, parameterized SQL, idempotent reservations, correlation IDs, structured logs without sensitive payloads.
- **Rotation**: rotate the node-2 password shared in chat, Kubernetes data credentials and Grafana/admin passwords before exposing dashboards publicly. Enable TLS (`ingress.tls.enabled=true`) with a real domain and cert-manager or pre-created TLS secret.
- **Supply chain**: images are pinned to explicit tags; CI tests before build; the `.NET` OpenTelemetry exporter warning should be addressed by bumping package versions in a maintenance PR.

See [docs/security.md](docs/security.md).

---

## Benchmarks

Measured on the single-node environment (4 vCPU, 8 GB RAM, K3s embedded etcd, local-path SSD-backed volumes) after the observability stack was running. See [docs/benchmarks.md](docs/benchmarks.md) for the methodology and raw numbers, including order creation latency, catalog reads, dashboard ingest and resource usage.

Summary (details in the benchmark document):

- Functional smoke test: all checks passed (frontend, health, inventory, order, stock decrement, notification processing, stats).
- Resource footprint is bounded by explicit requests/limits; the platform fits in an 8 GB node with headroom.
- Single-node throughput is limited by the one PostgreSQL instance and 1 replica per service; values-production.yaml enables 2 replicas + HPA for staging/production clusters.

> Do not expect the numbers in `docs/benchmarks.md` to be reproduced on different hardware; re-run the load commands on your own cluster.

---

## Limitations and trade-offs

- **Two-node topology, node-1 retains state**: node-2 is joined as a worker agent over an SSH tunnel because provider firewalls allow only web ports; node-1 remains the single control-plane/etcd server and hosts all local-path stateful volumes plus ingress. Losing node-1 takes the platform offline and node-2 loses its tunnel; losing node-2 leaves node-1 serving while stateless replicas resume on node-1 if capacity permits.
- **Web-only egress workaround**: node-2 joins through an SSH Layer-3 tunnel on TCP 443 with policy routing, SNAT and API/Flannel marks. It works but is a single point of failure for node-2; allow the K3s/Flannel ports in the provider firewall or use WireGuard/Tailscale for production.
- **No GitLab/GitHub project or runner**: `.gitlab-ci.yml` was authored and validated structurally, but real pipeline execution, registry push and cluster deployment from GitLab require credentials and a runner that were not available.
- **TLS**: ingresses are HTTP because no real domain/certificate was provided. Both app and observability charts support TLS via values.
- **UI security**: only Grafana has its own login; Prometheus, Alertmanager, Jaeger, Tempo and Kibana are reachable without a password, and Kibana/Elasticsearch security is disabled inside the cluster. Restrict these UIs by firewall/ingress ACL and add SSO/OIDC plus Elastic security for internet-exposed production.
- **Storage**: local-path volumes are node-bound; no replication or Longhorn/Ceph. Backups are logical/etcd snapshots; no cross-region replication.
- **Messaging**: Redis Streams was chosen over Kafka/RabbitMQ for the 8 GB footprint. It offers at-least-once delivery but no long-term retention or multi-broker HA here.
- **Tracing**: Jaeger is in-memory (live debugging); Tempo on local-path is the durable store with 24h retention. Extend to object storage for longer retention.
- **Observability cost**: kube-prometheus-stack + EFK consumes roughly half the node's RAM; on larger clusters use dedicated nodes and tune retention.
- **No service mesh / GitOps controller**: intentionally omitted to fit resources and keep the stack approachable. Helm + GitLab CI manages deployments; Argo CD/Flux can be layered later.
- **Rate limiting** is in-memory per `order-api` replica; with multiple replicas use a shared Redis-backed limiter or ingress rate limiting.

---

## Documentation index

- [Architecture](docs/architecture.md)
- [Observability](docs/observability.md)
- [CI/CD](docs/ci-cd.md)
- [Testing](docs/testing.md)
- [Backup and recovery](docs/backup-recovery.md)
- [Failure scenarios](docs/failure-scenarios.md)
- [Security](docs/security.md)
- [Benchmarks](docs/benchmarks.md)
- [Limitations](docs/limitations.md)
- Architecture decision records:
  - [ADR 0001 — K3s with embedded etcd, single-node first](docs/adr/0001-k3s-embedded-etcd.md)
  - [ADR 0002 — Observability stack: Prometheus, Grafana, Jaeger + Tempo, EFK](docs/adr/0002-observability-stack.md)
  - [ADR 0003 — PostgreSQL, Redis Streams, no service mesh](docs/adr/0003-data-and-messaging.md)
- Runbooks:
  - [Application rollback](docs/runbooks/application-rollback.md)
  - [Node failure / recovery](docs/runbooks/node-failure.md)
  - [Joining node 2](docs/runbooks/node-join.md)
  - [Observability recovery](docs/runbooks/observability-recovery.md)
