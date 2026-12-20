# Runbook: observability recovery

## Symptoms

- `NexusOtelCollectorDown`, `up{job="..."} == 0` for Nexus services.
- Grafana panels "No data"; Jaeger/Tempo missing traces; Kibana shows no indices or Elasticsearch red.
- `scripts/health-check.sh` reports observability workloads not ready or UIs non-200.

## Check stack status

```bash
kubectl -n observability get pods,pvc,svc -o wide
kubectl -n observability get events --sort-by=.lastTimestamp | tail -30
kubectl get crd | grep monitoring.coreos.com | head
kubectl get servicemonitors,prometheusrules -n observability
```

## Prometheus / Grafana / Alertmanager

```bash
helm -n observability list
kubectl -n observability logs statefulset/prometheus-kube-prometheus-stack-prometheus -c prometheus --tail=80
kubectl -n observability logs deploy/kube-prometheus-stack-grafana --tail=80
```

- Re-apply stack idempotently: `BASE_DOMAIN=<domain> scripts/deploy-observability.sh` (does not regenerate credentials unless missing).
- Verify ServiceMonitor selector freedom: `prometheus.prometheusSpec.serviceMonitorSelectorNilUsesHelmValues=false` in values.
- Grafana login issues: credentials are in `/root/nexus-runtime/credentials.txt`. If lost, regenerate the htpasswd with `REGENERATE_AUTH=true` — note this uses the password in the existing credentials file, so to reset password edit the file and rerun (or delete the file to generate new credentials; update Grafana admin password via Helm values `--set grafana.adminPassword=...`).
- Basic auth was intentionally removed from the UIs: a `401`/`503` on a dashboard usually means a stale Middleware annotation, missing Service endpoint or a Traefik reload. Check `kubectl -n observability get ingress` (middleware annotations should be `<none>`) and `kubectl -n observability get endpoints`.

## Tempo / Jaeger / Collector

```bash
kubectl -n observability rollout restart deploy/otel-collector
kubectl -n observability rollout status deploy/otel-collector --timeout=180s
kubectl -n observability logs deploy/otel-collector --tail=80
kubectl -n observability logs deploy/jaeger --tail=80
kubectl -n observability logs deploy/tempo --tail=80
```

- Collector config errors: `kubectl -n observability get cm otel-collector-config -o yaml`; validate YAML; re-apply `observability/otel-collector/otel-collector.yaml`.
- Tempo stuck: check PVC `tempo-data` bound and `/var/tempo` writable; recreate pod if WAL corrupt (accept trace loss).
- Jaeger OOM: reduce `MEMORY_MAX_TRACES`; Jaeger data is ephemeral by design.

## EFK

```bash
kubectl -n observability rollout status statefulset/elasticsearch --timeout=300s
kubectl -n observability logs elasticsearch-0 --tail=100
kubectl -n observability logs ds/fluent-bit --tail=80
kubectl -n observability port-forward svc/elasticsearch 9200:9200 &
curl -s 'http://127.0.0.1:9200/_cluster/health?pretty'
curl -s 'http://127.0.0.1:9200/_cat/indices/nexus-logs-*?v'
```

- Elasticsearch restart/OOM: confirm `vm.max_map_count=262144` on host (`sysctl vm.max_map_count`), memory headroom, PVC status. Single-node cluster health should be `yellow` (or `green` with no replicas); `red` indicates unassigned primaries (check disk watermarks).
- Kibana 503 "Elasticsearch not ready": wait for ES readiness; check `kibana` logs and `ELASTICSEARCH_HOSTS`.
- Fluent Bit not shipping: check its ServiceAccount RBAC (`nexus-fluent-bit`), hostPath mounts (`/var/log/containers`), and output errors in logs. Restart DaemonSet: `kubectl -n observability rollout restart ds/fluent-bit`.
- Disk full from logs: delete old indices, e.g. `curl -XDELETE 'http://127.0.0.1:9200/nexus-logs-2026.12.01'`; configure ILM for automated retention.
- Kibana data view or dashboard missing: re-import the pre-provisioned objects with `curl -X POST -H 'kbn-xsrf: true' -F file=@observability/efk/kibana-nexus-dashboard.ndjson 'http://kibana.<domain>/api/saved_objects/_import?overwrite=true'`.

## Verify recovery

```bash
BASE_DOMAIN=<domain> scripts/health-check.sh
# Generate traffic and confirm signals
BASE_URL=http://nexus.<domain> tests/smoke.sh
```

Check Prometheus targets `up`, Jaeger services list includes `order-api`, `inventory-api`, `notification-worker`, and Elasticsearch has recent `nexus-logs-*` documents.
