# Benchmarks

## Environment

| Item | Value |
| --- | --- |
| Node | `node-1`, single Kubernetes control plane (kubeadm) with stacked etcd |
| CPU | 4 vCPU (Intel Xeon Skylake, 2.0 GHz class) |
| RAM | 7.6 GiB usable, no swap |
| Disk | 75 GB root filesystem, ~22% used at measurement time |
| OS / kernel | Ubuntu 24.04, Linux 6.8.0-155-generic |
| Kubernetes | Kubernetes `v1.37.4` (kubeadm), containerd, Flannel CNI, Traefik ingress |
| Workloads at test time | App tier (frontend, order-api, inventory-api, notification-worker, PostgreSQL, Valkey) + full observability stack (Prometheus, Grafana, Alertmanager, Jaeger, Tempo, OTel Collector, Elasticsearch, Kibana, Fluent Bit) running |
| Data shape | ~6 seeded products, ~20 orders from smoke/benchmark tests |

All requests go through Traefik at `http://nexus.<base-domain>` over the public network interface.

## Methodology

- Tool: ApacheBench (`ab`) from the same host, against the live cluster.
- Script: [`tests/benchmark.sh`](../tests/benchmark.sh) (rate limits are respected for order creation).
- Each endpoint is measured with keep-alive disabled (ApacheBench default), 20 concurrent clients for read-heavy endpoints, 2 for order creation.
- Order creation is rate-limited by the application to 30 requests/minute/IP, so the create-order sample is deliberately small (20 requests) and shows functional throughput/latency rather than saturation.
- The observability stack and background workloads were running during the test, so the numbers include normal monitoring/logging overhead.

## Results (2026-12-20, UTC)

| Endpoint | Requests | Concurrency | Throughput | Mean latency | p95 latency | HTTP failures |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `GET /` (frontend via nginx) | 1000 | 20 | 1381.0 req/s | 14.5 ms | 49 ms | 0 |
| `GET /api/inventory` | 1000 | 20 | 483.4 req/s | 41.4 ms | 84 ms | 0 (see note) |
| `GET /api/orders?limit=12` | 1000 | 20 | 117.3 req/s | 170.5 ms | 379 ms | 0 |
| `GET /api/health` | 500 | 10 | 79.8 req/s | 125.3 ms | 284 ms | 0 |
| `POST /api/orders` | 20 | 2 | 31.0 req/s | 64.5 ms per request (32.3 ms across concurrency) | 148 ms | 0 |

Raw ApacheBench output from the run is kept outside the repository under `/tmp/nexus-benchmarks/`.

### Note on `GET /api/inventory` "Length" failures

ApacheBench reported `Failed requests: 95 (Length: 95)` for the inventory run even though every response was HTTP `200`. The response body includes `generatedAt` as a timestamp whose fractional-second digits vary in length (trailing zeros are trimmed by serialization), so the body length varies between 1922–1924 bytes. A follow-up 200-request concurrent check returned only `200` responses. This is a benchmark-tool artifact, not an application error; use `ab -l` or a load tool that ignores body length if a zero failure count is required.

### Resource usage

Snapshot shortly after the benchmark (`kubectl top` / `free -h`):

| Component | CPU | Memory |
| --- | ---: | ---: |
| Node total | 1005m (25%) | 5292 MiB (68%) |
| Elasticsearch | 304m | 1029 MiB |
| Kibana | 97m | 584 MiB |
| Grafana | 20m | 412 MiB |
| Prometheus | 37m | 372 MiB |
| Tempo | 2m | 172 MiB |
| inventory-api | 11m | 107 MiB |
| order-api | 11m | 101 MiB |
| Traefik | 4m | 64 MiB |
| OTel Collector | 3m | 61 MiB |
| PostgreSQL | 20m | 52 MiB |

Node memory available after the test: ~2.4 GiB. Disk usage: 16 GB of 75 GB (22%). The largest footprints are Elasticsearch and Kibana; the application tier itself is small (~0.6 GiB total).

## Observations

- The static frontend served by nginx is the fastest path; application endpoints are limited by Traefik, Node.js/.NET request handling, PostgreSQL queries, and single-replica services rather than CPU saturation.
- `GET /api/orders` is slower than inventory because it queries PostgreSQL with sorting/limits and serializes order rows; p95 under 400 ms at 20 concurrent clients is acceptable for this lab profile.
- Order creation latency (~65 ms mean) includes inventory reservation over HTTP, PostgreSQL writes for the order, and Redis Stream publish, and stayed under the rate limit.
- The whole stack fits in 8 GB with ~2.4 GiB available, but Elasticsearch/Kibana make memory the tightest resource; see [Limitations](limitations.md).

## Re-running

```bash
chmod +x tests/benchmark.sh
BASE_URL=http://nexus.<base-domain> tests/benchmark.sh
```

Numbers will vary with hardware, network path, data volume, and whether the observability stack is running. Do not treat them as capacity guarantees for production; run `tests/benchmark.sh` or a proper load generator (k6, Locust) on the target cluster before sizing.
