# Limitations and trade-offs

## Infrastructure

- **Single-node cluster**: one K3s server (`node-1`) with embedded etcd and local-path storage. A node failure takes the platform offline. Adding two more server nodes gives etcd quorum; stateful workloads still need replicated storage.
- **Node 2 not joined**: from `node-1`, TCP ports 22, 6443, 10250 and 8472 to node 2 timed out even though ICMP replied and SSH worked from the operator's laptop. This indicates IP-restricted firewalling at node 2 or its provider. The join script and firewall requirements are prepared; the join could not be executed from node 1.
- **No TLS**: ingresses serve plain HTTP with nip.io hostnames because no domain/certificate was available. Charts support TLS secrets.
- **No GitLab execution**: no GitLab project, runner, registry credentials or kubeconfig for CI were provided. `.gitlab-ci.yml` is authored and locally validated but not executed end-to-end on GitLab.
- **Reverse-proxy assumption**: `order-api` trusts one proxy hop and rate limits per client IP; with CDN/proxy chains adjust `trust proxy` and rate-limit strategy.

## Data layer

- **PostgreSQL single instance**: no streaming replication, no automated failover. Restore is from daily logical dumps; RPO up to 24h unless backups run more often.
- **Redis/Valkey single instance**: Streams provide at-least-once delivery and consumer groups, but the broker itself is not replicated. Notifications are stored in a capped Redis list, so history is limited to the last 100 entries.
- **Local-path storage**: PVCs are tied to node-1; pods cannot reschedule to another node and keep data. Migrate to Longhorn/Ceph/managed block storage before multi-node stateful scheduling.
- **Schema management**: services apply idempotent schema/seed statements at startup; no versioned migration tool (Flyway/EF migrations) yet.

## Observability

- **Elasticsearch single node** with security disabled and 512 MB heap: adequate for lab/small production traffic, but no replicas/shards HA, no ILM policy yet (indices grow until manual cleanup; monitor disk alert). Fluent Bit daily indices `nexus-logs-*` can be pruned with curator/ILM.
- **Kibana data view not auto-created**: create `nexus-logs-*` data view once in Kibana (Grafana ES datasource is pre-provisioned).
- **Jaeger in-memory** (10k traces) is for live debugging; Tempo is durable with 24h retention and local-path storage. No long-term object storage backend.
- **Alertmanager `null` receiver**: alerts fire and are visible in the UI but no external notifications until receivers are configured.
- **Prometheus 3d / 3GB retention** keeps the footprint small; longer-term metrics need remote write (Thanos/Mimir/managed Prometheus).
- **No log-based alerting**: EFK is for search/forensics; alerts are metric-based only.
- **Resource pressure**: the full stack consumes a large share of 8 GB RAM (requests fit, burst limits overlap). On larger clusters dedicate nodes/namespaces and tune heap/retention.

## Application

- **Throughput** is bounded on one node by a single PostgreSQL, single Redis, and one replica per service by default. `values-production.yaml` enables 2+ replicas and HPAs for multi-node clusters.
- **In-memory rate limiter** is per-replica; replicas behind a service can each allow 30 orders/min. Use ingress-level rate limiting or a Redis-backed limiter when scaling.
- **Notification delivery is simulated**: the worker records notifications in Redis/logs/metrics rather than sending real email/SMS/push. No dead-letter queue beyond pending-entry reclaim; repeated failures are logged and retried via XAUTOCLAIM.
- **CSP disabled** on Express responses (frontend served by nginx separately); add security headers/CSP at ingress for internet-facing production.
- **Frontend tests**: typecheck/build and live smoke tests exist, but no automated component/browser test suite (Playwright/Vitest) yet.
- **.NET package advisory**: `OpenTelemetry.Exporter.OpenTelemetryProtocol 1.9.0` reports moderate advisory `NU1902`; upgrade packages in maintenance.
- **No service mesh, GitOps controller, or secret manager**: intentionally omitted to fit resources and scope. Secrets are Kubernetes Secrets generated at deploy time; add External Secrets/Sealed Secrets/Vault for GitOps-based secret management.
- **No PodDisruptionBudgets rendered at replicas=1**: PDBs render only when replicas/autoscaling minimum > 1 to avoid blocking node drains in single-replica mode.
- **CI deploy job relies on manual trigger** and a pre-existing kubeconfig variable; no automated rollback or progressive delivery (canary/blue-green) implemented.
- **Observability deployment is script-driven** rather than Helm umbrella chart; EFK/Tempo/Jaeger/OTel manifests are plain YAML applied by `scripts/deploy-observability.sh`.
