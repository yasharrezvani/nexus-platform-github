#!/usr/bin/env bash
# Lightweight HTTP benchmark using ApacheBench. Intended for a lab cluster.
# Usage: BASE_URL=http://nexus.example.com tests/benchmark.sh
set -euo pipefail

BASE_URL="${BASE_URL:-http://nexus.example.com}"
OUT_DIR="${OUT_DIR:-/tmp/nexus-benchmarks}"
mkdir -p "${OUT_DIR}"

run_ab() {
  local name="$1" url="$2" requests="$3" concurrency="$4"
  shift 4
  echo "==> ${name}: ${requests} requests, concurrency ${concurrency}"
  ab -q "$@" -n "${requests}" -c "${concurrency}" "${url}" > "${OUT_DIR}/${name}.txt"
  grep -E 'Complete requests|Failed requests|Requests per second|Time per request|95%' "${OUT_DIR}/${name}.txt" | sed 's/^/    /'
}

echo "Benchmark target: ${BASE_URL}"
run_ab frontend "${BASE_URL}/" 1000 20
run_ab inventory "${BASE_URL}/api/inventory" 1000 20
run_ab orders-list "${BASE_URL}/api/orders?limit=12" 1000 20
run_ab health "${BASE_URL}/api/health" 500 10

# Order creation is rate-limited to 30/min per client IP, so keep this modest.
PAYLOAD="${OUT_DIR}/order.json"
cat > "${PAYLOAD}" <<'JSON'
{"productId":"11111111-1111-4111-8111-111111111106","quantity":1,"customerName":"Benchmark User","customerEmail":"benchmark@example.com"}
JSON
echo "==> create-order: 20 requests, concurrency 2 (under rate limit)"
ab -q -n 20 -c 2 -p "${PAYLOAD}" -T application/json "${BASE_URL}/api/orders" > "${OUT_DIR}/create-order.txt"
grep -E 'Complete requests|Failed requests|Requests per second|Time per request|95%' "${OUT_DIR}/create-order.txt" | sed 's/^/    /'
echo
echo "Raw results saved in ${OUT_DIR}"
