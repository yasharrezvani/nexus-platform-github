# ADR 0001 — K3s with embedded etcd, single-node first

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: The target environment is a single 4 vCPU / 8 GB RAM Ubuntu 24.04 node, with a second node intended to join later. The platform needs ingress, service load balancing, storage, metrics-server, and a path to a 3-node control plane without re-installing.
- **Decision**:
  - Use K3s `v1.37.4+k3s1` with `--cluster-init` (embedded etcd) instead of SQLite or an external datastore.
  - Keep bundled Traefik, ServiceLB, local-path provisioner and metrics-server.
  - Pin node name `node-1`, TLS SANs to the public IP, secrets encryption enabled.
  - Skip Cilium, Longhorn, Argo CD and service mesh to stay within RAM/CPU budget.
- **Consequences**:
  - Additional control-plane nodes can join with the server token later; etcd tolerates one failure at 3 servers.
  - local-path storage is node-bound; stateful pods cannot move across nodes without migrating storage.
  - No advanced network policy features beyond Kubernetes NetworkPolicy; Traefik handles ingress.

# ADR 0002 — Observability stack: Prometheus, Grafana, Jaeger + Tempo, EFK

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: Requirements call for production-ready dashboards/alerts, distributed tracing with both Jaeger and Tempo, and EFK logging (explicitly not Loki) on a memory-constrained node.
- **Decision**:
  - Metrics: `kube-prometheus-stack` with ServiceMonitors and custom PrometheusRule alerts; Grafana provisioned with a custom Nexus dashboard.
  - Traces: applications emit OTLP to one collector which fans out to Jaeger all-in-one (in-memory live UI) and Tempo single-binary with a 2Gi local PVC (durable 24h store). Both are Grafana datasources.
  - Logs: Fluent Bit DaemonSet → Elasticsearch 8.17.3 single-node (512m heap) → Kibana 8.17.3. Elasticsearch security is disabled because it is ClusterIP-only; Grafana keeps its own admin login and the other UIs are exposed without basic auth.
  - Retention sized to fit 8 GB: Prometheus 3d/3GB, ES 4Gi PVC, Tempo 24h.
- **Consequences**:
  - Full observability consumes ~45–50% of node RAM requests; limits overlap physical memory so burst behavior must be watched.
  - No log HA or long-term archive; add ILM/curator and object storage for Tempo/remote-write for Prometheus in production.
  - Alertmanager ships with a null receiver until real paging integrations are configured.

# ADR 0003 — PostgreSQL, Redis Streams, no service mesh

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: Two microservices need transactional inventory consistency and asynchronous order-confirmation events with minimal footprint.
- **Decision**:
  - PostgreSQL 16 (alpine) as the single relational store; inventory reservations use a transaction with `SELECT ... FOR UPDATE`, idempotency keyed by `order_id`, and a compensating release endpoint.
  - Valkey 8 (Redis-compatible) with AOF everysec, password auth, and Redis Streams consumer groups for `nexus:orders`; notifications stored in a capped list.
  - No RabbitMQ/Kafka, no service mesh; service-to-service calls use plain HTTP with OpenTelemetry instrumentation and W3C trace propagation.
  - NetworkPolicies enforce explicit service dependency paths.
- **Consequences**:
  - Simpler operations and low memory, at the cost of single-broker/single-database HA.
  - At-least-once worker semantics require idempotent notification handling logic (currently notification records include notification/order IDs).
  - If cross-service security/retries/mTLS become requirements, add a mesh (e.g., Linkerd) or move to managed brokers/databases.
