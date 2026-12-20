# ADR 0002 — Observability stack

- Status: Accepted
- Date: 2026-12-20

## Context

Nexus needs metrics, alerting, production-style dashboards, distributed tracing across Node.js and .NET, and centralized logging with Elasticsearch, Fluent Bit and Kibana. The platform must fit a single 8 GB node.

## Decision

- **Metrics/alerts/dashboards**: kube-prometheus-stack (Prometheus Operator, Prometheus, Alertmanager, Grafana, node-exporter, kube-state-metrics), custom ServiceMonitors and PrometheusRules, and a Nexus overview dashboard stored as JSON in Git and provisioned via Grafana sidecar ConfigMap.
- **Tracing**: applications export OTLP → OpenTelemetry Collector (memory limiter + batch) → Jaeger all-in-one (in-memory live search) and Tempo single-binary (local-path PVC, 24h retention). Grafana has Jaeger and Tempo datasources; Tempo links to Elasticsearch logs.
- **Logging (EFK)**: Fluent Bit DaemonSet reads `/var/log/containers/*.log`, enriches with Kubernetes metadata and parses JSON logs, writes daily `nexus-logs-*` indices to single-node Elasticsearch 8.17.3; Kibana 8.17.3 provides search UI. Loki is intentionally not used.
- **Access control**: UIs are published via Traefik without basic auth; Grafana keeps its own admin login. Restrict the unauthenticated UIs by firewall/ingress ACL or add SSO before production exposure.

## Consequences

- Full signal coverage with a small operational surface.
- Resource tuning (Prometheus retention, ES heap, Tempo retention, memory limiter) is mandatory on small nodes.
- Elasticsearch/Kibana xpack security stays disabled inside the cluster until a managed or secured deployment is needed.
- Jaeger is best-effort; Tempo is the durable trace backend.
