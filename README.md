# Nexus Platform

> A production-style, cloud-native e-commerce platform on Kubernetes — React storefront, Node.js **order-api**, ASP.NET Core **inventory-api**, Redis Streams **notification-worker**, PostgreSQL, Valkey, and a full observability stack (**Prometheus, Grafana, Alertmanager, Jaeger, Tempo, OpenTelemetry Collector, Elasticsearch, Fluent Bit, Kibana**) with Helm packaging, GitLab CI/CD, backups, runbooks and a repeatable from-zero recovery guide.

**Repository:** [github.com/yasharrezvani/nexus-platform-github](https://github.com/yasharrezvani/nexus-platform-github)

The project is designed to fit on a **single 4 vCPU / 8 GB node** for a lab, then scale to a **two-node Kubernetes cluster** (kubeadm) without changing the application architecture. Stateless services use hostname topology spread constraints to keep one replica on each node while stateful workloads stay on local-path storage.

---

## Table of Contents

- [Project highlights](#project-highlights)
- [Architecture](#architecture)
- [Technology stack](#technology-stack)
- [Services and endpoints](#services-and-endpoints)
- [Order flow](#order-flow)
- [Repository layout](#repository-layout)
- [Quick start (fresh server)](#quick-start-fresh-server)
- [Rebuild from zero / new-server recovery](#rebuild-from-zero--new-server-recovery)
- [Configuration reference](#configuration-reference)
- [Multi-node Kubernetes and workload placement](#multi-node-kubernetes-and-workload-placement)
- [Observability](#observability)
- [Security](#security)
- [Testing](#testing)
- [Benchmarks](#benchmarks)
- [Backup and recovery](#backup-and-recovery)
- [Failure scenarios](#failure-scenarios)
- [CI/CD](#cicd)
- [Troubleshooting and FAQ](#troubleshooting-and-faq)
- [Skills demonstrated](#skills-demonstrated)
- [Limitations and trade-offs](#limitations-and-trade-offs)
- [Documentation index](#documentation-index)

---

## Project highlights

- **Polyglot microservices** — four independently built services:
  - React 18 + TypeScript storefront with Framer Motion animations, live inventory/orders/stats and notification feed.
  - Node.js 22 + Express + TypeScript order service with OpenTelemetry, Pino structured logs, Prometheus metrics, Zod validation and Redis Streams publishing.
  - ASP.NET Core 8 minimal API inventory service with transactional row locking, idempotent reservations and compensating release.
  - Node.js Redis Streams worker with consumer groups, `XAUTOCLAIM` recovery and notification history.
- **Production-lean Kubernetes** — upstream Kubernetes (kubeadm) with stacked etcd, containerd, Flannel CNI, Traefik ingress and local-path storage, Helm chart, probes (startup/readiness/liveness), resource requests/limits, rolling updates (`maxUnavailable: 0`), HPA/PDB templates, Pod Security `restricted`, NetworkPolicies and default-deny ingress.
- **Full observability** — metrics with Prometheus Operator + Alertmanager, distributed tracing with OpenTelemetry Collector fan-out to Jaeger and Tempo, logs with EFK (Elasticsearch + Fluent Bit + Kibana), pre-provisioned Grafana and Kibana dashboards, log/trace correlation via trace IDs.
- **Secrets hygiene** — no credentials, private keys or real server IPs in Git. Database credentials are generated on first install and preserved on upgrade; runtime credentials live outside the repo in `/root/nexus-runtime/credentials.txt` (mode 600).
- **Two-node scaling option** — stateless app replicas and stateless observability pods can spread across nodes; stateful PVC pods stay on node-1. Includes a documented SSH Layer-3 tunnel workaround for providers that allow only web ports.
- **Operations-ready** — backup/restore scripts (PostgreSQL, Valkey, etcd snapshot), health-check and end-to-end smoke scripts, failure-scenario matrix and runbooks.
- **Reproducible disaster recovery** — a complete [from-zero recovery guide](docs/from-zero-recovery.md) to rebuild the platform on a brand-new server after deleting the old one.

---

## Architecture

```mermaid
flowchart LR
  User[Browser] -->|HTTP :80| Traefik[Traefik Ingress]
  Traefik -->|/| Frontend[React SPA<br/>nginx-unprivileged :8080]
  Traefik -->|/api/*| OrderAPI[order-api<br/>Node.js :4001]
  Traefik -->|/api/inventory| InventoryAPI[inventory-api<br/>ASP.NET Core :8080]

  OrderAPI -->|SQL| Postgres[(PostgreSQL 16<br/>StatefulSet + PVC)]
  OrderAPI -->|reserve / release<br/>W3C trace context| InventoryAPI
  InventoryAPI -->|SQL transactions| Postgres
  OrderAPI -->|XADD nexus:orders| Redis[(Valkey 8<br/>StatefulSet + PVC)]
  Worker[notification-worker] -->|XREADGROUP / XAUTOCLAIM| Redis
  Worker -->|LPUSH notifications| Redis
  Traefik -->|/api/notifications| OrderAPI
  Traefik -->|/api/stats| OrderAPI

  OrderAPI -. OTLP .-> OTel[OTel Collector]
  InventoryAPI -. OTLP .-> OTel
  Worker -. OTLP .-> OTel
  OTel --> Jaeger[Jaeger UI<br/>live traces]
  OTel --> Tempo[Tempo<br/>durable traces + PVC]

  Prometheus[Prometheus] -->|scrape /metrics| OrderAPI
  Prometheus -->|scrape /metrics| InventoryAPI
  Prometheus -->|scrape /metrics| Worker
  Prometheus -->|node-exporter / kube-state-metrics| Kube[(Kubernetes API)]
  Alertmanager --> Prometheus
  Grafana[Grafana] --> Prometheus
  Grafana --> Tempo
  Grafana --> Jaeger
  Grafana --> Elasticsearch

  FluentBit[Fluent Bit DaemonSet] -->|tail /var/log/containers| Pods[All pods]
  FluentBit --> Elasticsearch[(Elasticsearch 8.17<br/>StatefulSet + PVC)]
  Kibana[Kibana 8.17] --> Elasticsearch
  Traefik --> Grafana
  Traefik --> Prometheus
  Traefik --> Alertmanager
  Traefik --> Jaeger
  Traefik --> Tempo
  Traefik --> Kibana
```

### Reference lab topology

| Node | Role | Workloads |
| --- | --- | --- |
| `node-1` | Kubernetes control plane (kubeadm, stacked etcd), ingress, local-path storage | Traefik, CoreDNS, kube-proxy, Flannel, local-path provisioner, metrics-server, one replica of each stateless Nexus service, PostgreSQL, Valkey, Elasticsearch, Prometheus/Grafana/Alertmanager/Tempo stateful pods |
| `node-2` (optional) | Kubernetes worker node (kubeadm join) | One replica of each stateless Nexus service when `replicas=2`, plus stateless observability components (Jaeger, Kibana, OTel Collector, kube-state-metrics, Prometheus Operator) |

Stateful pods bound to local-path PVCs stay on `node-1`. When the provider firewall blocks non-web ports, `node-2` joins over an SSH Layer-3 tunnel on TCP 443 (see [docs/runbooks/node-join.md](docs/runbooks/node-join.md)). The generic single-node installation needs none of that — both nodes are optional.

---

## Technology stack

| Layer | Technology | Notes |
| --- | --- | --- |
| Frontend | React 18, TypeScript, Vite, Framer Motion, Lucide | Animated storefront, live stats, order modal, order table, notification activity feed, architecture overview, reduced-motion support |
| Order API | Node.js 22, Express, TypeScript, pg, ioredis, Pino, prom-client, OpenTelemetry SDK | `/api/health`, `/api/inventory`, `/api/orders`, `/api/notifications`, `/api/stats`; rate limit 30 orders/min/IP; `/metrics` on `:4001` |
| Inventory API | ASP.NET Core 8 (minimal APIs), Npgsql, prometheus-net, OpenTelemetry | Transactional stock reserve/release, idempotency by order ID, `SELECT ... FOR UPDATE`, `/health/*`, `/metrics`, OTLP gRPC |
| Notification worker | Node.js 22, TypeScript, ioredis, OpenTelemetry SDK | Consumer group `notification-workers`, at-least-once processing, `XAUTOCLAIM` recovery, Prometheus metrics on `:9464` |
| Data stores | PostgreSQL 16, Valkey 8 | StatefulSets with PVCs, probes, password auth for Valkey |
| Ingress | Traefik (Helm chart) | Host-based routing via `hostPort` 80/443 on the ingress node, `<public-ip>.nip.io` works without real DNS |
| Packaging | Helm 3.16+ | Reusable chart, production values, HPA/PDB/NetworkPolicy templates |
| CI/CD | GitLab CI (`.gitlab-ci.yml`) | Self-hosted local runner: validate → test → local Docker build → containerd import → manual local Helm deploy |
| Metrics | kube-prometheus-stack (Prometheus Operator, Alertmanager, Grafana, node-exporter, kube-state-metrics) | ServiceMonitors, custom PrometheusRule alert set, Grafana operations dashboard |
| Traces | OpenTelemetry Collector, Jaeger 1.62, Tempo 2.6.1 | Fan-out to Jaeger (live, in-memory) and Tempo (durable local PVC) |
| Logs | Elasticsearch/Kibana 8.17.3, Fluent Bit 3.2.3 | CRI log tailing, Kubernetes metadata enrichment, daily `nexus-logs-YYYY.MM.DD` indices |
| Cluster | Kubernetes `v1.37.4` (kubeadm) | Stacked etcd on the control plane, containerd CRI, Flannel CNI, local-path storage, Traefik ingress |
| OS tested | Ubuntu 24.04 LTS, Linux 6.8 | 4 vCPU / 8 GB single node baseline |

---

## Services and endpoints

Replace `<BASE_DOMAIN>` with your base domain, for example `<NEW_PUBLIC_IP>.nip.io`.

| Endpoint | URL | Notes |
| --- | --- | --- |
| Storefront | `http://nexus.<BASE_DOMAIN>` | React SPA through Traefik |
| Order API health | `http://nexus.<BASE_DOMAIN>/api/health` | Checks PostgreSQL, Valkey and inventory-api |
| Inventory catalog | `http://nexus.<BASE_DOMAIN>/api/inventory` | Seeded products with stock |
| Create order | `POST http://nexus.<BASE_DOMAIN>/api/orders` | Body: `{productId, quantity, customerName, customerEmail}` |
| Orders | `http://nexus.<BASE_DOMAIN>/api/orders?limit=20` | Newest first |
| Notifications | `http://nexus.<BASE_DOMAIN>/api/notifications?limit=20` | Processed stream events |
| Stats | `http://nexus.<BASE_DOMAIN>/api/stats` | Order/notification totals for the storefront |
| Grafana | `http://grafana.<BASE_DOMAIN>` | Admin login; password in `/root/nexus-runtime/credentials.txt` |
| Prometheus | `http://prometheus.<BASE_DOMAIN>` | No Traefik basic auth |
| Alertmanager | `http://alertmanager.<BASE_DOMAIN>` | No Traefik basic auth; default `null` receiver |
| Jaeger | `http://jaeger.<BASE_DOMAIN>` | Live trace UI |
| Tempo | `http://tempo.<BASE_DOMAIN>` | API-only backend; `/ready`, `/api/echo`, `/api/search?limit=1` |
| Kibana | `http://kibana.<BASE_DOMAIN>` | Pre-provisioned `Nexus Platform Logs` dashboard |

> **Note:** Tempo is an API-only trace backend and returns `404` at `/`; that is expected. Use Jaeger or Grafana Explore with the provisioned Tempo data source to inspect traces. The observability UIs are HTTP-only and mostly unauthenticated in this lab profile — put them behind a firewall ACL, VPN, TLS and SSO before production exposure.

---

## Order flow

1. Browser submits `POST /api/orders`.
2. `order-api` validates with Zod and calls `inventory-api` (`POST /api/inventory/reserve`) with W3C trace headers.
3. `inventory-api` opens a PostgreSQL transaction, checks idempotency by `order_id`, locks the product row with `SELECT ... FOR UPDATE`, reserves stock and records the reservation.
4. `order-api` persists the confirmed order in PostgreSQL and publishes an event to Redis Stream `nexus:orders`.
5. `notification-worker` consumes the event through consumer group `notification-workers`, stores the notification in `nexus:notifications`, records metrics, and recovers pending entries with `XAUTOCLAIM` after 60s.
6. If persistence fails after reservation, `order-api` calls the compensating `POST /api/inventory/release`.
7. Every service emits Prometheus metrics, structured JSON logs and distributed traces correlated by `trace_id` / `traceId`.

Sequence diagrams and component details: [docs/architecture.md](docs/architecture.md).

---

## Repository layout

```text
.
├── ansible/                          # Optional node preparation/join playbook (no credentials)
├── applications/
│   ├── frontend/                     # React 18 + Vite + Framer Motion storefront
│   ├── order-api/                    # Node.js 22 / Express / TypeScript order service
│   ├── inventory-api/                # ASP.NET Core 8 inventory service
│   └── notification-worker/          # Redis Streams notification worker
├── docs/
│   ├── from-zero-recovery.md         # Step-by-step rebuild on a brand-new server
│   ├── architecture.md               # Components, sequences, design details
│   ├── backup-recovery.md            # Backup/restore procedures and RPO/RTO
│   ├── failure-scenarios.md          # Failure matrix and operator actions
│   ├── observability.md              # Metrics, traces, logs, dashboards
│   ├── security.md                   # Security controls and caveats
│   ├── testing.md                    # Test matrix and resilience drills
│   ├── benchmarks.md                 # Load-test methodology and results
│   ├── ci-cd.md                      # GitLab pipeline documentation
│   ├── adr/                          # Architecture decision records
│   └── runbooks/                     # Node join/failure, rollback, observability recovery
├── helm/nexus-platform/              # Application Helm chart + values-production.yaml
├── observability/
│   ├── kube-prometheus-stack-values.yaml
│   ├── namespace.yaml
│   ├── prometheus/                   # ServiceMonitors + PrometheusRule alerts
│   ├── tempo/                        # Single-binary Tempo + PVC
│   ├── jaeger/                       # Jaeger all-in-one
│   ├── otel-collector/               # Collector fan-out to Jaeger + Tempo
│   ├── efk/                          # Elasticsearch, Kibana, Fluent Bit, Kibana dashboard NDJSON
│   ├── grafana/                      # Datasources + Nexus dashboard ConfigMap
│   └── ingress/                      # Observability UI ingresses
├── scripts/                          # build/import/deploy/health/backup/restore/join helpers
├── tests/                            # E2E smoke test + benchmark script
└── .gitlab-ci.yml                    # Validate → test → build/push → deploy pipeline
```

---

## Quick start (fresh server)

Full copy-paste instructions, including OS prerequisites, firewall, DNS, TLS, backup restore and troubleshooting, are in **[docs/from-zero-recovery.md](docs/from-zero-recovery.md)**. The short version:

### Prerequisites

- Ubuntu 24.04 LTS (or similar) with **4+ vCPU, 8+ GB RAM, 75+ GB disk**.
- Ports **80** and **443** reachable from the internet; root/sudo access; SSH key login.
- Packages: `git`, `curl`, `jq`, `openssl`, `docker` (build engine), `helm` 3.16+; `containerd`, `kubelet`, `kubeadm` and `kubectl` are installed by `scripts/install-kubeadm.sh`. Node.js 22 and .NET SDK 8 are only needed for local tests; Docker builds are multi-stage.
- No domain required: `<PUBLIC_IP>.nip.io` is used by default.

### 1. Clone the repository

```bash
git clone git@github.com:yasharrezvani/nexus-platform-github.git /opt/nexus-platform
cd /opt/nexus-platform
```

### 2. Bootstrap Kubernetes and generate runtime env

```bash
# Runtime environment outside Git (read automatically by scripts)
export PUBLIC_IP="$(curl -4 -s https://ifconfig.me)"
export BASE_DOMAIN="${PUBLIC_IP}.nip.io"
sudo mkdir -p /root/nexus-runtime && sudo chmod 700 /root/nexus-runtime
printf 'PUBLIC_IP=%s\nBASE_DOMAIN=%s\n' "${PUBLIC_IP}" "${BASE_DOMAIN}" \
  | sudo tee /root/nexus-runtime/runtime.env >/dev/null
sudo chmod 600 /root/nexus-runtime/runtime.env

# Node prerequisites: kernel modules/sysctl, swap off, containerd, kubelet, kubeadm, kubectl
sudo scripts/install-kubeadm.sh

# Single-node kubeadm control plane + Flannel CNI, local-path storage, metrics-server, Traefik
sudo scripts/bootstrap-cluster.sh
```

`scripts/bootstrap-cluster.sh` runs `kubeadm init` with stacked etcd on `node-1`, sets up `/root/.kube/config`, labels the node `nexus.io/ingress=true` and calls `scripts/install-addons.sh` (Flannel, local-path-provisioner, metrics-server, Traefik). The kubeconfig is `/etc/kubernetes/admin.conf`; all scripts use `KUBECONFIG` when set, otherwise fall back to it. The node is also labelled with the ingress role so Traefik binds host ports 80/443 only on the public ingress node.

### 3. Build and import application images

```bash
sudo scripts/build-images.sh          # builds nexus/{frontend,order-api,inventory-api,notification-worker}:0.1.0
sudo scripts/import-images.sh         # imports into containerd namespace k8s.io
```

For an optional registry workflow, set `REGISTRY_PREFIX=registry.example.com/nexus PUSH=true`; the default GitLab CI pipeline builds locally and does not push to a registry. For an additional node, see `IMPORT_HOSTS` below.

### 4. Deploy the application

```bash
sudo scripts/deploy-app.sh            # reads BASE_DOMAIN from /root/nexus-runtime/runtime.env
```

The script creates namespace `nexus` (Pod Security `restricted`), installs/upgrades the Helm release with generated data credentials preserved across upgrades, and waits for all workloads. Default `REPLICAS=2` with hostname topology spread; on a single node both replicas run on node-1.

### 5. Deploy observability

```bash
sudo scripts/deploy-observability.sh
```

This deploys kube-prometheus-stack, Tempo, Jaeger, OTel Collector, EFK, Grafana datasources/dashboard, ServiceMonitors, alert rules, public UI ingresses, and imports the Kibana data view + **Nexus Platform Logs** dashboard from `observability/efk/kibana-nexus-dashboard.ndjson`.

It generates the Grafana admin credential once at `/root/nexus-runtime/credentials.txt` (mode `600`). Observability UIs have no Traefik basic auth; Grafana keeps its own login.

### 6. Verify

```bash
sudo BASE_URL="http://nexus.${BASE_DOMAIN}" tests/smoke.sh
sudo scripts/health-check.sh
```

Expected: all smoke tests pass; health check reports application workloads, app APIs and all six observability UIs healthy (`200`). Open `http://nexus.${BASE_DOMAIN}` and the dashboards listed in [Services and endpoints](#services-and-endpoints).

### Helper scripts

| Script | Purpose |
| --- | --- |
| `scripts/build-images.sh` | Build all four application images locally (`REGISTRY_PREFIX`, `TAG`, `PLATFORM`, `PUSH`) |
| `scripts/install-kubeadm.sh` | Install/configure containerd + kubelet/kubeadm/kubectl and kernel/swap prerequisites on a node |
| `scripts/bootstrap-cluster.sh` | Initialise the kubeadm control plane and label the ingress node |
| `scripts/install-addons.sh` | Install Flannel CNI, local-path-provisioner, metrics-server and Traefik |
| `scripts/import-images.sh` | Import images into containerd (`k8s.io` namespace); set `IMPORT_HOSTS="root@node-2"` for extra nodes |
| `scripts/deploy-app.sh` | Helm upgrade/install the app tier (`REPLICAS`, default 2; topology spread enabled) |
| `scripts/deploy-observability.sh` | Deploy the observability stack, ingresses, Grafana config and Kibana objects |
| `scripts/health-check.sh` | Check rollouts, app APIs and observability UIs |
| `scripts/smoke-test.sh` / `tests/smoke.sh` | End-to-end functional test against the live ingress |
| `scripts/backup.sh` / `scripts/restore.sh` | PostgreSQL, Valkey and etcd backup / PostgreSQL restore |
| `scripts/join-node.sh` | Join an additional node with `kubeadm join` (`NODE_ROLE=worker` or `control-plane`) |
| `tests/benchmark.sh` | ApacheBench benchmark suite |

---

## Rebuild from zero / new-server recovery

If the current server is deleted or lost, follow the complete guide: **[docs/from-zero-recovery.md](docs/from-zero-recovery.md)**.

### Before deleting or migrating the old server

```bash
# 1. Create fresh backups and copy them OFF-HOST (scp/rsync/object storage)
sudo BACKUP_DIR=/var/backups/nexus scripts/backup.sh
# Backups include PostgreSQL dump, Valkey snapshot and etcd snapshot.
# Save /root/nexus-runtime/credentials.txt separately in a password manager.
```

Save off-host:

- `/var/backups/nexus/postgres-*.sql.gz` — orders, products, reservations
- `/var/backups/nexus/redis-*.tar.gz` — streams/notifications (optional)
- `/root/nexus-runtime/credentials.txt` — Grafana admin password
- Any custom TLS certificates / secrets, if used

### On the new server (short version)

1. Provision Ubuntu 24.04 with **4 vCPU / 8 GB RAM / 75+ GB disk**; allow inbound TCP **22, 80, 443** (and outbound 80/443/DNS/NTP).
2. Install prerequisites (Docker, Helm, jq, openssl, git, curl) and `vm.max_map_count=262144`.
3. Install node prerequisites (`scripts/install-kubeadm.sh`) and bootstrap Kubernetes with kubeadm (`scripts/bootstrap-cluster.sh`), which also installs Flannel, local-path-provisioner, metrics-server and Traefik.
4. Clone this repository to `/opt/nexus-platform`.
5. Write `/root/nexus-runtime/runtime.env` with `PUBLIC_IP=<NEW_PUBLIC_IP>` and `BASE_DOMAIN=<NEW_PUBLIC_IP>.nip.io` (or your real domain).
6. Run `scripts/build-images.sh` and `scripts/import-images.sh`.
7. Run `scripts/deploy-app.sh`.
8. If you have a PostgreSQL backup, copy it to the new server and run `scripts/restore.sh /path/to/postgres-<UTC>.sql.gz`. For a clean install, the inventory API seeds the product catalog automatically.
9. Run `scripts/deploy-observability.sh`.
10. Verify with `BASE_URL=http://nexus.<BASE_DOMAIN> tests/smoke.sh` and `scripts/health-check.sh`.
11. Re-point DNS (if using a custom domain) to the new server IP and, if needed, enable TLS.

**Fresh install vs restore:** For a clean demo, skip step 8 and let the app seed itself. For disaster recovery with preserved orders, restore PostgreSQL from the dump. An etcd snapshot restore is only needed if you must recover old Kubernetes objects; on a new host with a new IP, redeploying from Git + restoring PostgreSQL is simpler and safer (see [docs/backup-recovery.md](docs/backup-recovery.md)).

---

## Configuration reference

### Environment variables used by scripts

| Variable | Default | Used by | Meaning |
| --- | --- | --- | --- |
| `PUBLIC_IP` | empty | deploy scripts, health check | Public IP used to derive `<ip>.nip.io` when `BASE_DOMAIN` is unset |
| `BASE_DOMAIN` | `<PUBLIC_IP>.nip.io` or `example.com` | deploy scripts, health check | Base domain for app and observability hosts |
| `APP_HOST` | `nexus.<BASE_DOMAIN>` | `deploy-app.sh` | Application ingress hostname |
| `TAG` | `0.1.0` | build/import/deploy | Image tag |
| `REGISTRY_PREFIX` | `nexus` | build/import/deploy | Image registry/organization prefix |
| `REPLICAS` | `2` | `deploy-app.sh` | Replicas per stateless service |
| `IMPORT_HOSTS` | empty | `import-images.sh` | Space-separated SSH targets for extra nodes (e.g. `root@node-2`) |
| `KUBECONFIG` | `/etc/kubernetes/admin.conf` if readable | all Kubernetes scripts | Kubeconfig path |
| `RUNTIME_DIR` | `/root/nexus-runtime` | deploy/health scripts | Runtime env + credentials directory |
| `BACKUP_DIR` | `/var/backups/nexus` | `backup.sh` | Local backup directory (mode 700) |
| `RETENTION_DAYS` | `14` | `backup.sh` | Prune `.gz` backups older than this |
| `NAMESPACE` | `nexus` | app scripts | Application namespace |
| `RELEASE` | `nexus-platform` | `deploy-app.sh` | Helm release name |
| `TIMEOUT` | `8m` / `10m` | deploy scripts | Rollout timeout |
| `PROM_STACK_VERSION` | `96.9.1` | `deploy-observability.sh` | kube-prometheus-stack chart version |
| `NODE_ROLE` | `worker` | `join-node.sh` | Join as `worker` or `control-plane` (with `CERTIFICATE_KEY`) |
| `NODE_TOKEN` / `CA_CERT_HASH` | required | `join-node.sh` | Bootstrap token and CA cert hash from `kubeadm token create --print-join-command` |
| `CONTROL_PLANE_ENDPOINT` | `<PUBLIC_IP>:6443` | `bootstrap-cluster.sh` | API endpoint written to kubeconfigs and join commands |
| `KUBE_VERSION` | `v1.37.4` | `bootstrap-cluster.sh` | `kubeadm init --kubernetes-version` |

### Helm values (selected)

- `global.imageRegistry`, `frontend/orderApi/inventoryApi/notificationWorker.image.tag`
- `replicas`, `autoscaling.enabled`, `resources`, `podDisruptionBudget.enabled`, `spreadAcrossNodes`
- `ingress.host`, `ingress.tls.enabled`, `ingress.tls.secretName`
- `postgres.storage`, `redis.storage`, `credentials.existingSecret`
- `networkPolicies.enabled`

`helm/nexus-platform/values-production.yaml` shows production overrides: external data Secret, 2 replicas + HPA, larger storage and resource limits. No secrets belong in values files.

---

## Multi-node Kubernetes and workload placement

The control plane is initialised by kubeadm with stacked etcd. For a second node used as compute capacity, join it as a **worker** (two etcd members do not tolerate a failure; quorum is 2/2):

```bash
# On node-1: get the worker join command (token + CA cert hash)
sudo kubeadm token create --print-join-command

# On node-2: install prerequisites, then join as a worker
sudo scripts/install-kubeadm.sh
SERVER_URL=https://<NODE_1_IP>:6443 \
NODE_IP=<NODE_2_IP> \
NODE_TOKEN="<token>" \
CA_CERT_HASH="sha256:<hash>" \
sudo -E scripts/join-node.sh

# Back on node-1: load locally built images into the new node
sudo IMPORT_HOSTS="root@<NODE_2_SSH>" scripts/import-images.sh
```

For a third control-plane/etcd member, run `kubeadm init phase upload-certs --upload-certs` on node-1 and pass `NODE_ROLE=control-plane CERTIFICATE_KEY=<key>` to `join-node.sh` (use 3+ control planes for HA).

If the provider firewall allows only web ports (TCP 80/443), use the documented **SSH Layer-3 tunnel on TCP 443** approach in [docs/runbooks/node-join.md](docs/runbooks/node-join.md), including policy routing, SNAT, Flannel VXLAN over `tun0` and verification steps.

### Balancing workloads

- The four stateless Nexus services run with `replicas: 2` and `topologySpreadConstraints` (`kubernetes.io/hostname`, `maxSkew: 1`, `whenUnsatisfiable: ScheduleAnyway`), keeping one replica per node when both are healthy.
- Stateless observability pods (Jaeger, Kibana, OTel Collector, kube-state-metrics, Prometheus Operator) can be scheduled on node-2; deleting their pods lets the scheduler place them there when node-2 has capacity.
- Stateful pods with local-path PVCs (PostgreSQL, Valkey, Prometheus, Alertmanager, Grafana, Elasticsearch, Tempo) and Traefik stay on node-1 because their volumes/ingress are node-1-local. Migrate to replicated storage before expecting stateful failover.
- Traefik runs with `hostPort` 80/443 only on nodes labelled `nexus.io/ingress=true` (node-1 by default). Do not label a node that runs SSH on port 443; remove the label with `kubectl label node <node> nexus.io/ingress-` if needed.

---

## Observability

All six public UIs are exposed through Traefik without basic auth; Grafana requires its own admin login.

### Metrics and alerting

- **Prometheus Operator** (kube-prometheus-stack) scrapes Kubernetes defaults, node-exporter, kube-state-metrics and Nexus services via ServiceMonitors (`order-api`, `inventory-api`, `notification-worker`, `otel-collector`).
- **Nexus Platform — Operations Overview** Grafana dashboard: order throughput, failures, p95 latency, HTTP routes, reservation outcomes, notification pipeline, stock levels, order value percentiles and node memory.
- **Alert rules** (`observability/prometheus/rules.yaml`):
  - scrape target down for `order-api`, `inventory-api`, `notification-worker`, `otel-collector`;
  - order-api 5xx ratio > 5% and create-order p95 > 1s;
  - elevated order failures and inventory reservation error ratio;
  - notification processing failures;
  - low stock per product (≤ 5 units for 10 minutes);
  - node memory > 90% and root filesystem > 85%.
- Alertmanager uses a `null` receiver by default; wire email/Slack/PagerDuty receivers in `observability/kube-prometheus-stack-values.yaml`.
- Retention: Prometheus `3d` / `3GB`, Alertmanager `72h`, Grafana PVC `2Gi`, Prometheus PVC `5Gi`.

### Traces

- `order-api`, `inventory-api` and `notification-worker` export OTLP to `otel-collector.observability.svc.cluster.local` (`:4318` HTTP for Node.js, `:4317` gRPC for .NET).
- The collector applies memory limiting + batching and fans out to **Jaeger** (live, in-memory, 10k traces) and **Tempo** (durable local PVC, 24h block retention).
- Grafana is provisioned with Jaeger and Tempo data sources; Tempo has trace-to-logs links into Elasticsearch.
- View traces: **Jaeger UI** at `http://jaeger.<BASE_DOMAIN>` or **Grafana → Explore → Tempo**.

### Logs (EFK)

- **Fluent Bit** DaemonSet tails `/var/log/containers/*.log` with the CRI parser, enriches records with Kubernetes metadata, adds `cluster=nexus-platform`, and writes daily indices `nexus-logs-YYYY.MM.DD` to Elasticsearch. It buffers to the filesystem under `/var/lib/nexus/fluent-bit` during Elasticsearch outages.
- **Elasticsearch** 8.17.3 single-node StatefulSet (512m heap, 4Gi PVC, ClusterIP only, security disabled inside cluster).
- **Kibana** 8.17.3 is pre-provisioned with the `nexus-logs-*` data view, the `Nexus recent logs` saved search and the **Nexus Platform Logs** dashboard. The definition is in `observability/efk/kibana-nexus-dashboard.ndjson` and imported automatically by `scripts/deploy-observability.sh`.

See [docs/observability.md](docs/observability.md) for queries, verification commands and troubleshooting.

---

## Security

- **Pod Security Admission:** `nexus` namespace enforces `restricted`; all app pods run non-root, drop all capabilities, disable privilege escalation, use `RuntimeDefault` seccomp and mostly read-only root filesystems with `emptyDir` mounts.
- **NetworkPolicies:** default deny ingress in `nexus`; explicit allow rules for Traefik → web services, order-api → inventory-api, observability → metrics ports, apps → PostgreSQL, order-api/worker → Redis.
- **Secrets:** no credentials, private keys or runtime files in Git. Data credentials are generated at install time and preserved on upgrade; runtime credentials live in `/root/nexus-runtime/credentials.txt` (mode 600). `.gitignore` excludes env files, `node_modules`, build artifacts, dumps and runtime dirs.
- **UI exposure:** Grafana has its own admin login; Prometheus, Alertmanager, Jaeger, Tempo and Kibana have no password. Restrict these by firewall/IP allowlist or add SSO/OIDC before internet exposure. Elasticsearch is ClusterIP-only.
- **Application hardening:** Helmet headers, 32 kB JSON body limit, Zod validation, order rate limiting, parameterized SQL, idempotent reservations, correlation IDs, structured logs without sensitive payloads.
- **Rotation:** rotate Grafana/admin and data credentials before public exposure; enable TLS (`ingress.tls.enabled=true`) with a real domain and cert-manager or a pre-created TLS Secret.
- **Supply chain:** images pinned to explicit tags; CI tests before build. Address the `.NET` `NU1902` OpenTelemetry exporter advisory by upgrading packages in a maintenance change.

See [docs/security.md](docs/security.md).

---

## Testing

| Test | Command | Scope |
| --- | --- | --- |
| Unit tests | `cd applications/order-api && npm test` | Validation, money rounding, limit parsing (9 tests) |
| Build checks | `npm run build` in Node projects; `npm run typecheck && npm run build` in frontend; `dotnet build applications/inventory-api/InventoryApi.csproj -c Release` | Type safety and production bundles |
| Helm validation | `helm lint helm/nexus-platform`; `helm template ...` | Chart rendering |
| Smoke E2E | `BASE_URL=http://nexus.<BASE_DOMAIN> tests/smoke.sh` | Frontend, health, inventory, order creation, stock decrement, notification consumption, stats |
| Health check | `scripts/health-check.sh` | Rollouts, app APIs and all observability UIs |
| Benchmarks | `tests/benchmark.sh` | Throughput/latency via ApacheBench |
| Failure drills | See [docs/testing.md](docs/testing.md) | Pod deletion, dependency failure, rate limiting, rollback |

The smoke test creates real orders and decrements stock; use it against a lab or reset the PostgreSQL volume to re-seed.

---

## Benchmarks

Measured on the single-node environment (4 vCPU, 8 GB RAM, Kubernetes v1.37.4 with kubeadm stacked etcd, local-path SSD-backed volumes) with the full observability stack running. Full methodology and raw notes: [docs/benchmarks.md](docs/benchmarks.md).

| Endpoint | Throughput | Mean | p95 |
| --- | ---: | ---: | ---: |
| `GET /` (frontend) | 1381 req/s | 14.5 ms | 49 ms |
| `GET /api/inventory` | 483 req/s | 41.4 ms | 84 ms |
| `GET /api/orders?limit=12` | 117 req/s | 170.5 ms | 379 ms |
| `GET /api/health` | 80 req/s | 125.3 ms | 284 ms |
| `POST /api/orders` (rate-limited) | 31 req/s | 64.5 ms/request | 148 ms |

The full stack fits in 8 GB with ~2.4 GiB free after the benchmark; Elasticsearch and Kibana are the largest memory consumers. Re-run `tests/benchmark.sh` on your hardware — these are lab measurements, not capacity guarantees.

---

## Backup and recovery

`scripts/backup.sh` creates timestamped backups in `/var/backups/nexus` (mode 700), pruning files older than `RETENTION_DAYS` (14 by default):

- PostgreSQL logical dump (`pg_dump --clean --if-exists --format=plain | gzip -9`);
- Valkey snapshot (`BGSAVE` + tar of `/data`);
- etcd snapshot (`etcdctl snapshot save` through the etcd static pod, saved as `etcd-<UTC>.db`) on control-plane nodes.

Backups intentionally do **not** contain Kubernetes Secrets or `/root/nexus-runtime/credentials.txt`; store those in a password manager/secret vault. Copy backups off-host (object storage or rsync to another region) and encrypt them if they contain real customer data.

Restore PostgreSQL with `scripts/restore.sh <dump.sql.gz>`; full Valkey, etcd and disaster-recovery procedures are in [docs/backup-recovery.md](docs/backup-recovery.md).

### Golden rule for server replacement

1. Keep this GitHub repository as the source of truth for infrastructure and code.
2. Keep off-host copies of PostgreSQL dumps and `/root/nexus-runtime/credentials.txt`.
3. On a new server, follow [docs/from-zero-recovery.md](docs/from-zero-recovery.md). A fresh deployment takes roughly 15–30 minutes depending on image build speed.

---

## Failure scenarios

| Scenario | Detection | Expected behavior | Recovery |
| --- | --- | --- | --- |
| `order-api` pod dies | Readiness fails, `NexusOrderApiDown`, 5xx/latency | Deployment restarts pod; Service stops routing to unready pod | Automatic; check logs/traces; `kubectl rollout restart` if stuck |
| `inventory-api` unavailable | `/api/health` reports `inventoryApi: down`; orders return `503 inventory_unavailable`; no stock change | Orders fail closed without partial reservations | Restart pod; verify PostgreSQL; rollback if regression |
| PostgreSQL down | `/api/health` and readiness fail; order/inventory 5xx | Pods stay running but not ready; PVC data intact; StatefulSet restarts | Restore PVC/snapshot using backup/restore runbook |
| Valkey down | Readiness fails, notification queue unavailable | Order creation does not confirm without queuing; Valkey restarts and reloads AOF | Automatic restart; restore AOF if volume lost |
| `notification-worker` down | `NexusNotificationWorkerDown`, pending stream grows | Events remain in `nexus:orders`; no lost orders | Worker restarts and consumes backlog; pending entries reclaimed via `XAUTOCLAIM` |
| Inventory reservation race | Transaction uses `SELECT ... FOR UPDATE` + idempotency | Stock never oversold; duplicate requests idempotent | N/A |
| Traffic spike | Rate limit 30 orders/min/IP; HPA templates | Excess requests receive `429 rate_limited` | Scale replicas on multi-node cluster |
| Bad release | Smoke/health checks fail | Rolling update with `maxUnavailable: 0`; previous ReplicaSet retained | `helm rollback nexus-platform <revision>` or runbook |
| Disk pressure | `NexusNodeDiskPressure`, ES/Prometheus retention bounds | Alerts fire before disk full | Prune old backups/logs, expand disk, tune retention |
| Node-1 failure | API, etcd, ingress and local-path stateful volumes unavailable | Platform offline; node-2 loses its API tunnel | Restore node-1; if lost, rebuild per from-zero guide and restore PostgreSQL/Valkey; add etcd members + replicated storage for HA |
| Node-2 failure | Worker pods on node-2 unreachable; tunnel reconnects | Stateless replicas keep serving from node-1; node-2 pods reschedule on recovery if capacity allows | Check SSH tunnel, node-2 `kubelet` and `containerd`, Flannel/VXLAN and `scripts/health-check.sh` |

Detailed procedures: [docs/failure-scenarios.md](docs/failure-scenarios.md) and [docs/runbooks/](docs/runbooks/).

---

## CI/CD

The repository includes `.gitlab-ci.yml` for **local build, local image import and local deployment** on node-1. Jobs run on a self-hosted GitLab Runner with the `shell` executor and tag `nexus-local`. No GitLab Container Registry and no Docker-in-Docker are used.

1. **validate** — local `helm lint` (default + production values) and `helm template` sanity checks.
2. **test** — `order-api` unit tests + build, `notification-worker` build, frontend typecheck + production build, `inventory-api` restore + build, run in local Docker containers.
3. **build** — `scripts/build-images.sh` builds `nexus/*:<short-sha>` with host Docker; `scripts/import-images.sh` imports them into containerd. Set optional `IMPORT_HOSTS` to import on node-2 too.
4. **deploy** — manual `deploy:production` runs `scripts/deploy-app.sh`; manual `deploy:observability` runs `scripts/deploy-observability.sh`. Both operate on the local cluster through Helm and kubectl.

Optional CI/CD variables (never commit secrets): `IMPORT_HOSTS` (for example the node-2 SSH alias) and `REPLICAS` (default `2`). `BASE_DOMAIN` and `PUBLIC_IP` come from `/root/nexus-runtime/runtime.env` on node-1.

The pipeline was validated locally (lint/template/build/test/scripts/YAML parsing and local containerd import), but no GitLab project or runner has been registered yet. On GitHub, the source and documentation are hosted here; once you create a GitLab project, the runner setup is documented in [docs/ci-cd.md](docs/ci-cd.md).

See [docs/ci-cd.md](docs/ci-cd.md).

---

## Troubleshooting and FAQ

| Symptom | Likely cause / fix |
| --- | --- |
| `403` / `404` on ingress or wrong site | Hostname typo — use `<name>.<BASE_DOMAIN>`; for nip.io include **`.nip.io`**, e.g. `jaeger.<IP>.nip.io` |
| `ErrImagePull` / `ImagePullBackOff` | Local images not imported on that node. Run `scripts/import-images.sh`, or `IMPORT_HOSTS="root@node-2" scripts/import-images.sh` |
| Pods `Pending` after adding node-2 | Node may lack images, resources, or taints; check `kubectl describe pod` and `kubectl top nodes` |
| `kubectl logs/exec` or pod-to-API calls fail for node-2 pods | Kubelet/Flannel on node-2 cannot reach the API server; check tunnel/policy routing and restart `kubelet` on node-2 |
| Elasticsearch CrashLoopBackOff | `vm.max_map_count` not persisted; set `sysctl -w vm.max_map_count=262144` |
| Grafana login fails / "Unknown error" | Basic auth was removed; log in with the Grafana admin password in `/root/nexus-runtime/credentials.txt`. Clear stale cookies or hard-refresh; check no duplicate Grafana ingress exists |
| Tempo URL returns 404 | Expected — Tempo is API-only. Use `/ready`, `/api/echo`, `/api/search?limit=1` or Jaeger/Grafana Explore |
| Kibana has no dashboard | Re-import `observability/efk/kibana-nexus-dashboard.ndjson` (or re-run `deploy-observability.sh`); verify `nexus-logs-*` index exists in Elasticsearch |
| Smoke test fails `health` | Wait for rollouts; check `kubectl -n nexus get pods`, `kubectl -n nexus logs deploy/order-api`; verify PostgreSQL and Valkey pods Ready |
| Ingress points to wrong service / Traefik "service not found" | Avoid duplicate Ingresses for the same host. `kubectl -n observability get ingress` should show one per host; Grafana/Prometheus/Alertmanager are owned by kube-prometheus-stack, only Jaeger/Tempo/Kibana by `observability/ingress/ingress.yaml` |
| Grafana dashboard empty | Check Prometheus targets in Grafana/Prometheus and time range; verify ServiceMonitors are applied |
| Logs missing in Kibana | Check Elasticsearch index `nexus-logs-*` and Fluent Bit pod logs; node-2 Fluent Bit needs API reachability |
| SSH to node-2 breaks after cluster operations | Traefik `hostPort` bound port 443 on node-2; ensure only node-1 has the ingress label (`kubectl label node node-2 nexus.io/ingress-`) |
| Lost Grafana password | Read `/root/nexus-runtime/credentials.txt`; to reset, set a new `GRAFANA_ADMIN_PASSWORD` and re-run `deploy-observability.sh`, or update via Helm |

More runbooks: [node join](docs/runbooks/node-join.md), [node failure](docs/runbooks/node-failure.md), [observability recovery](docs/runbooks/observability-recovery.md), [application rollback](docs/runbooks/application-rollback.md).

---

## Skills demonstrated

This project is intended as a DevOps/platform-engineering portfolio piece and demonstrates:

- Kubernetes (kubeadm) cluster bootstrap, multi-node scheduling, topology spread, taints/firewall/network troubleshooting.
- Container build and local registry-free image distribution with containerd/ctr.
- Helm chart authoring (values, probes, security contexts, HPA/PDB, NetworkPolicies, TLS scaffolding).
- Polyglot microservices (React/TypeScript, Node.js, ASP.NET Core) with distributed tracing, structured logging and Prometheus metrics.
- Observability engineering: Prometheus Operator, ServiceMonitors, alert rules, Grafana dashboards/datasources, OpenTelemetry Collector, Jaeger, Tempo, Elasticsearch/Fluent Bit/Kibana.
- Reliability engineering: health checks, smoke tests, failure drills, backup/restore, runbooks and disaster-recovery automation.
- Security: secrets outside Git, Pod Security `restricted`, NetworkPolicies, non-root/read-only containers, input validation, rate limiting.
- CI/CD design: GitLab pipeline with validation, tests, Docker builds and manual deployment jobs.

---

## Limitations and trade-offs

- **Two-node topology, node-1 retains state:** node-1 is the only control-plane/etcd member and hosts all local-path stateful volumes plus ingress. Losing node-1 takes the platform offline and node-2 loses its tunnel; losing node-2 leaves node-1 serving while stateless replicas can resume there. Add two more control-plane nodes and replicated storage for real HA.
- **Web-only egress tunnel (lab environment):** both nodes were behind provider firewalls allowing only web ports, so node-2 joins through an SSH Layer-3 tunnel on TCP 443 with policy routing, SNAT and API/Flannel marks. This is a single point of failure for node-2; allow the Kubernetes/Flannel ports or use WireGuard/Tailscale for production.
- **Local-path storage:** PVCs are tied to node-1; stateful pods cannot reschedule and keep data. Migrate to Longhorn/Ceph/managed block storage for multi-node stateful scheduling.
- **No real GitLab runner execution:** `.gitlab-ci.yml` is configured for a self-hosted local shell runner (`nexus-local`) that builds and imports images on node-1, and is locally validated, but no GitLab project or runner has been registered in the lab environment.
- **TLS:** ingresses are HTTP in this lab because no real domain/certificate was provisioned. Both app and observability charts support TLS values; add cert-manager/Let's Encrypt for production.
- **UI security:** only Grafana has its own login; other observability UIs are reachable without a password and Elasticsearch/Kibana security is disabled inside the cluster. Add SSO/OIDC, Elastic security and network restrictions before public exposure.
- **Messaging:** Redis Streams was chosen over Kafka/RabbitMQ for the 8 GB footprint. It offers at-least-once delivery but no long-term retention or multi-broker HA here.
- **Tracing:** Jaeger is in-memory (live debugging); Tempo uses local-path with 24h retention. Extend to object storage for longer retention.
- **Resource footprint:** kube-prometheus-stack + EFK uses roughly half of the 8 GB node; on larger clusters use dedicated nodes and tune retention.
- **No service mesh/GitOps controller:** intentionally omitted to fit resources; Helm + CI manages deployments. Argo CD/Flux can be layered later.
- **Rate limiting** is in-memory per `order-api` replica; use a shared Redis-backed limiter or ingress rate limiting for multi-replica production.

---

## Documentation index

- [Rebuild from zero / new-server recovery](docs/from-zero-recovery.md)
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
  - [ADR 0001 — Kubernetes with kubeadm and stacked etcd, single-node first](docs/adr/0001-kubeadm-stacked-etcd.md)
  - [ADR 0002 — Observability stack: Prometheus, Grafana, Jaeger + Tempo, EFK](docs/adr/0002-observability-stack.md)
  - [ADR 0003 — PostgreSQL, Redis Streams, no service mesh](docs/adr/0003-data-and-messaging.md)
- Runbooks:
  - [Application rollback](docs/runbooks/application-rollback.md)
  - [Node failure / recovery](docs/runbooks/node-failure.md)
  - [Joining node 2](docs/runbooks/node-join.md)
  - [Observability recovery](docs/runbooks/observability-recovery.md)
