# Observability

## Pillars

| Pillar | Backend | Ingest | UI |
| --- | --- | --- | --- |
| Metrics | Prometheus (kube-prometheus-stack) | ServiceMonitors over `/metrics`, node-exporter, kube-state-metrics | Grafana, Prometheus, Alertmanager |
| Traces | Jaeger (live) + Tempo (durable) | OpenTelemetry SDK → OTel Collector → OTLP gRPC | Jaeger UI, Grafana Explore |
| Logs | Elasticsearch 8.17.3 | Fluent Bit DaemonSet → Elasticsearch HTTP | Kibana, Grafana Elasticsearch datasource |

All public UIs are exposed through Traefik without basic auth. Grafana keeps its own admin login; its password is generated during `scripts/deploy-observability.sh` and stored in `/root/nexus-runtime/credentials.txt` (mode 600), never in Git. Prometheus, Alertmanager, Jaeger, Tempo and Kibana are reachable without a password.

## Metrics

### Custom application metrics

**order-api** (`nexus_order_api_` default process metrics plus):

- `nexus_orders_created_total` – confirmed orders
- `nexus_orders_failed_total{reason}` – validation/inventory/unexpected failures
- `nexus_order_value_dollars` – histogram of order totals
- `nexus_order_api_http_request_duration_seconds{method,route,status_code}` – request latency
- `nexus_order_inventory_call_duration_seconds{operation,result}` – dependency latency
- `nexus_order_notifications_queued_total{result}` – stream publish outcomes

**inventory-api**:

- `nexus_inventory_reservations_total{result}` – reserved, idempotent_replay, insufficient_stock, not_found, error
- `nexus_inventory_reservation_duration_seconds{result}`
- `nexus_inventory_available_units{product,sku}` – gauge updated on catalog reads
- prometheus-net default HTTP metrics

**notification-worker**:

- `nexus_notifications_processed_total{result}`
- `nexus_notification_processing_duration_seconds{result}`
- `nexus_notification_stream_pending` – pending entries gauge
- `nexus_notification_worker_` default process metrics

### ServiceMonitors

`observability/prometheus/servicemonitors.yaml` scrapes:

- `nexus/order-api` service port `http`, path `/metrics`, 15s
- `nexus/inventory-api` service port `http`, path `/metrics`, 15s
- `nexus/notification-worker` service port `metrics`, path `/metrics`, 15s
- `observability/otel-collector` service port `metrics`, path `/metrics`, 30s

`jobLabel: app.kubernetes.io/name` makes Prometheus jobs `order-api`, `inventory-api`, `notification-worker`, `otel-collector`. The kube-prometheus-stack values set all selector `*NilUsesHelmValues` flags to `false` so these ServiceMonitors and rules are discovered cluster-wide.

### Alert rules

Defined in `observability/prometheus/rules.yaml`:

- **Availability**: `NexusOrderApiDown` (critical, 2m), `NexusInventoryApiDown` (critical, 2m), `NexusNotificationWorkerDown` (warning, 3m), `NexusOtelCollectorDown` (warning, 3m).
- **Golden signals**: `NexusOrderApiHighErrorRate` (5xx > 5% for 5m, critical), `NexusOrderApiHighLatency` (POST /api/orders p95 > 1s, warning), `NexusOrderFailuresElevated`, `NexusInventoryReservationErrors`, `NexusNotificationFailures`.
- **Capacity**: `NexusLowStock` (<= 5 units, info), `NexusNodeMemoryPressure` (>90% for 10m), `NexusNodeDiskPressure` (>85% for 15m).

Alertmanager uses a `null` receiver so nothing is sent externally by default; add real receivers in the values file. Prometheus self-monitoring and default Kubernetes rules are enabled except control-plane components that require extra TLS/endpoint configuration with kubeadm (etcd, controller-manager, scheduler, kube-proxy disabled in values).

### Grafana dashboards and datasources

- Datasource ConfigMaps (`observability/grafana/datasources.yaml`, label `grafana_datasource=1`) provision **Tempo**, **Jaeger** and **Elasticsearch**; Prometheus comes from the chart.
- `observability/grafana/dashboard-configmap.yaml` provisions **Nexus Platform — Operations Overview** (`observability/grafana/dashboards/nexus-overview.json`), with a `DS_PROMETHEUS` datasource variable and panels for:
  - orders created/s, failures/s, create-order p95, units available, targets up, notifications/s
  - order throughput, HTTP request rate, p95 latency by route, reservation outcomes
  - notification pipeline + pending stream, stock by product, order value p50/p95, node memory utilization
- The sidecar searches all namespaces so dashboards/datasources in `observability` are loaded automatically.

### SLO-oriented PromQL examples

```promql
# Create-order error ratio (5m)
sum(rate(nexus_order_api_http_request_duration_seconds_count{route="/api/orders",method="POST",status_code=~"5.."}[5m]))
/
clamp_min(sum(rate(nexus_order_api_http_request_duration_seconds_count{route="/api/orders",method="POST"}[5m])), 0.001)

# p95 create-order latency
histogram_quantile(0.95,
  sum by (le) (rate(nexus_order_api_http_request_duration_seconds_bucket{route="/api/orders",method="POST"}[5m])))

# Inventory reservation success ratio
sum(rate(nexus_inventory_reservations_total{result="reserved"}[5m]))
/
clamp_min(sum(rate(nexus_inventory_reservations_total[5m])), 0.001)
```

## Traces

- Node services start OpenTelemetry before application code via `--import ./dist/tracing.js`, export OTLP HTTP to the collector, and auto-instrument HTTP/Express/ioredis/pg.
- `inventory-api` registers OTLP gRPC exporter with service name `inventory-api` and instruments ASP.NET Core + HttpClient.
- `order-api` injects W3C `traceparent` on inventory calls and stores `traceId` with each order, so a trace can be found from an order row in PostgreSQL or the UI response.
- Worker spans link notification processing to the order trace via stream metadata.
- Collector config (`observability/otel-collector/otel-collector.yaml`) limits memory to 160 MiB, batches 512 spans / 5s, and exports to `jaeger.observability.svc.cluster.local:4317` and `tempo.observability.svc.cluster.local:4317`. Collector telemetry metrics are exposed on `:8888` (Prometheus exporter on `:8889`).

Validation:

```bash
# Jaeger services (authenticated via ingress or port-forward)
kubectl -n observability port-forward svc/jaeger 16686:16686
curl -s http://127.0.0.1:16686/api/services | jq

# Tempo ready
kubectl -n observability port-forward svc/tempo 3200:3200
curl -s http://127.0.0.1:3200/ready
```

## Logs (EFK)

- Fluent Bit runs as a DaemonSet on all nodes (tolerates all taints), reading `/var/log/containers/*.log` with CRI parsing and excluding its own logs.
- Kubernetes filter merges pod/namespace labels and parses JSON logs emitted by pino (.NET also uses JSON console formatter). The original line stays in `log`, parsed JSON in `log_processed`.
- Output plugin `es` writes to `elasticsearch.observability.svc.cluster.local:9200`, indices `nexus-logs-YYYY.MM.DD`, `Suppress_Type_Name On`, `Retry_Limit False`, filesystem buffering capped at 512 MB under `/var/lib/nexus/fluent-bit`.
- Elasticsearch runs single-node with security disabled (ClusterIP only), 512m JVM heap, 4Gi PVC, readiness waits for `yellow`; Kibana runs with security disabled and is exposed through Traefik without basic auth.
- Kibana data view: index pattern `nexus-logs-*`, time field `@timestamp`, pre-provisioned together with the **Nexus Platform Logs** dashboard from `observability/efk/kibana-nexus-dashboard.ndjson` (imported by `scripts/deploy-observability.sh`). To re-import manually: `curl -X POST -H 'kbn-xsrf: true' -F file=@observability/efk/kibana-nexus-dashboard.ndjson 'http://kibana.<domain>/api/saved_objects/_import?overwrite=true'`.

Useful checks:

```bash
# After port-forwarding elasticsearch
curl -s 'http://127.0.0.1:9200/_cat/indices/nexus-logs-*?v'
curl -s 'http://127.0.0.1:9200/nexus-logs-*/_search?q=service:order-api&size=3&pretty'
```

## Resource budget (single node, 8 GB)

Approximate steady-state requests/limits configured:

| Stack | CPU requests | Memory requests | Memory limits |
| --- | --- | --- | --- |
| App namespace (4 services + PG + Redis) | ~0.55 vCPU | ~0.56 GiB | ~2.9 GiB |
| kube-prometheus-stack (Prometheus, Grafana, Alertmanager, operator, exporters) | ~0.3 vCPU | ~0.8 GiB | ~2.0 GiB |
| Tempo + Jaeger + OTel Collector | ~0.25 vCPU | ~0.38 GiB | ~1.1 GiB |
| EFK (ES, Kibana, Fluent Bit) | ~0.4 vCPU | ~1.05 GiB | ~2.5 GiB |

Limits exceed physical RAM on paper (burst limits are not reservations); requests fit comfortably. On production clusters spread workloads across nodes and tune retention/JVM heap.
