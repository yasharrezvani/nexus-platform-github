# Limitations and trade-offs

## Infrastructure

- **Two-node cluster, node-1 holds control plane and state**: node-1 is the kubeadm control plane with stacked etcd, ingress, and local-path storage. Node-2 is a worker node joined over an SSH Layer-3 tunnel on TCP 443 because provider firewalls allow only web ports. Losing node-1 takes the platform offline; losing node-2 leaves node-1 serving while stateless replicas resume there. Adding two more control-plane nodes gives etcd quorum; stateful workloads still need replicated storage.
- **Web-only egress tunnel**: node-2 depends on node-1's SSH tunnel plus policy routing, SNAT and API/Flannel marks. A tunnel failure marks node-2 NotReady even though node-1 remains healthy. Allow the Kubernetes/Flannel ports in the provider firewall, or move to WireGuard/Tailscale, before treating node-2 as production HA capacity.
- **No TLS**: ingresses serve plain HTTP with nip.io hostnames because no domain/certificate was available. Charts support TLS secrets.
- **No GitLab execution**: no GitLab project, runner or token was available, so `.gitlab-ci.yml` is authored and locally validated for a self-hosted `nexus-local` shell runner but has not been executed through GitLab. Building and deploying remains fully local via the scripts.
- **Reverse-proxy assumption**: `order-api` trusts one proxy hop and rate limits per client IP; with CDN/proxy chains adjust `trust proxy` and rate-limit strategy.

## Data layer

- **PostgreSQL single instance**: no streaming replication, no automated failover. Restore is from daily logical dumps; RPO up to 24h unless backups run more often.
- **Redis/Valkey single instance**: Streams provide at-least-once delivery and consumer groups, but the broker itself is not replicated. Notifications are stored in a capped Redis list, so history is limited to the last 100 entries.
- **Local-path storage**: PVCs are tied to node-1; pods cannot reschedule to node-2 and keep data. Stateful workloads (PostgreSQL, Valkey, Prometheus, Alertmanager, Grafana, Elasticsearch, Tempo) stay on node-1; migrate to Longhorn/Ceph/managed block storage before multi-node stateful scheduling.
- **Schema management**: services apply idempotent schema/seed statements at startup; no versioned migration tool (Flyway/EF migrations) yet.

## Observability

- **Elasticsearch single node** with security disabled and 512 MB heap: adequate for lab/small production traffic, but no replicas/shards HA, no ILM policy yet (indices grow until manual cleanup; monitor disk alert). Fluent Bit daily indices `nexus-logs-*` can be pruned with curator/ILM.
- **Kibana provisioning depends on import success**: the `nexus-logs-*` data view, saved search and **Nexus Platform Logs** dashboard are imported by `scripts/deploy-observability.sh` from `observability/efk/kibana-nexus-dashboard.ndjson`; if Kibana is not ready during deployment the script prints a warning and the NDJSON must be imported manually (see [observability.md](observability.md)).
- **Jaeger in-memory** (10k traces) is for live debugging; Tempo is durable with 24h retention and local-path storage. No long-term object storage backend.
- **Alertmanager `null` receiver**: alerts fire and are visible in the UI but no external notifications until receivers are configured.
- **Prometheus 3d / 3GB retention** keeps the footprint small; longer-term metrics need remote write (Thanos/Mimir/managed Prometheus).
- **No log-based alerting**: EFK is for search/forensics; alerts are metric-based only.
- **Resource pressure**: the full stack consumes a large share of 8 GB RAM (requests fit, burst limits overlap). On larger clusters dedicate nodes/namespaces and tune heap/retention.

## Application

- **Throughput** is bounded on one node by a single PostgreSQL, a single Redis and co-located replicas. The chart defaults to `replicas=2` with hostname topology spread, so adding nodes spreads stateless services without changing the chart; `values-production.yaml` adds 2+ replicas and HPAs for multi-node clusters.
- **In-memory rate limiter** is per-replica; each `order-api` replica allows 30 orders/min, so two replicas behind a Service allow up to 60. Use ingress-level rate limiting or a Redis-backed limiter when scaling.
- **Notification delivery is simulated**: the worker records notifications in Redis/logs/metrics rather than sending real email/SMS/push. No dead-letter queue beyond pending-entry reclaim; repeated failures are logged and retried via XAUTOCLAIM.
- **CSP disabled** on Express responses (frontend served by nginx separately); add security headers/CSP at ingress for internet-facing production.
- **Frontend tests**: typecheck/build and live smoke tests exist, but no automated component/browser test suite (Playwright/Vitest) yet.
- **.NET package advisory**: `OpenTelemetry.Exporter.OpenTelemetryProtocol 1.9.0` reports moderate advisory `NU1902`; upgrade packages in maintenance.
- **No service mesh, GitOps controller, or secret manager**: intentionally omitted to fit resources and scope. Secrets are Kubernetes Secrets generated at deploy time; add External Secrets/Sealed Secrets/Vault for GitOps-based secret management.
- **No PodDisruptionBudgets rendered at replicas=1**: PDBs render only when replicas/autoscaling minimum > 1 to avoid blocking node drains in single-replica mode.
- **CI deploy job relies on manual trigger** and a pre-existing kubeconfig variable; no automated rollback or progressive delivery (canary/blue-green) implemented.
- **Observability deployment is script-driven** rather than Helm umbrella chart; EFK/Tempo/Jaeger/OTel manifests are plain YAML applied by `scripts/deploy-observability.sh`.
