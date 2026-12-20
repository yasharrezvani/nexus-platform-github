#!/usr/bin/env bash
# End-to-end smoke test against a running Nexus Platform ingress.
# Usage: BASE_URL=http://nexus.example.com tests/smoke.sh
set -euo pipefail

BASE_URL="${BASE_URL:-http://nexus.example.com}"
PRODUCT_ID="${PRODUCT_ID:-11111111-1111-4111-8111-111111111101}"

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; }

echo "==> Frontend"
html="$(curl -fsS -m 10 "${BASE_URL}/")" || fail "frontend unreachable"
grep -q 'id="root"' <<<"${html}" || fail "frontend HTML missing root mount"
pass "frontend serves the React shell"

echo "==> Health"
health="$(curl -fsS -m 15 "${BASE_URL}/api/health")" || fail "health endpoint failed"
[[ "$(jq -r '.status' <<<"${health}")" == "ok" ]] || fail "health not ok: ${health}"
[[ "$(jq -r '.checks.postgres' <<<"${health}")" == "up" ]] || fail "postgres check down"
[[ "$(jq -r '.checks.redis' <<<"${health}")" == "up" ]] || fail "redis check down"
[[ "$(jq -r '.checks.inventoryApi' <<<"${health}")" == "up" ]] || fail "inventory-api check down"
pass "order-api health: postgres, redis and inventory-api up"

echo "==> Inventory"
inventory="$(curl -fsS -m 15 "${BASE_URL}/api/inventory")" || fail "inventory endpoint failed"
count="$(jq '.items | length' <<<"${inventory}")"
[[ "${count}" -ge 6 ]] || fail "expected at least 6 seeded products, got ${count}"
before_stock="$(jq -r --arg id "${PRODUCT_ID}" '.items[] | select(.id == $id) | .stock' <<<"${inventory}")"
pass "inventory lists ${count} products (target stock=${before_stock})"

echo "==> Create order"
order_payload="$(jq -nc --arg pid "${PRODUCT_ID}" '{productId:$pid,quantity:1,customerName:"Smoke Test",customerEmail:"smoke@example.com"}')"
order_response="$(curl -fsS -m 20 -X POST "${BASE_URL}/api/orders" -H 'Content-Type: application/json' -d "${order_payload}")" || fail "create order failed"
order_id="$(jq -r '.order.id' <<<"${order_response}")"
[[ -n "${order_id}" && "${order_id}" != "null" ]] || fail "no order id in response"
[[ "$(jq -r '.order.status' <<<"${order_response}")" == "CONFIRMED" ]] || fail "order not confirmed"
[[ "$(jq -r '.order.notificationQueued' <<<"${order_response}")" == "true" ]] || fail "notification not queued"
pass "order ${order_id} confirmed and queued for notification"

echo "==> Order listed"
orders="$(curl -fsS -m 10 "${BASE_URL}/api/orders?limit=20")" || fail "orders list failed"
jq -e --arg id "${order_id}" '.items | any(.id == $id)' <<<"${orders}" >/dev/null || fail "new order not visible in list"
pass "order appears in /api/orders"

echo "==> Inventory decremented"
after_inventory="$(curl -fsS -m 15 "${BASE_URL}/api/inventory")" || fail "inventory re-read failed"
after_stock="$(jq -r --arg id "${PRODUCT_ID}" '.items[] | select(.id == $id) | .stock' <<<"${after_inventory}")"
[[ "${after_stock}" -lt "${before_stock}" ]] || fail "stock did not decrease (${before_stock} -> ${after_stock})"
pass "stock moved ${before_stock} -> ${after_stock}"

echo "==> Notification consumed"
notified="false"
for _ in $(seq 1 15); do
  notifications="$(curl -fsS -m 10 "${BASE_URL}/api/notifications?limit=20" || echo '{"items":[]}')"
  if jq -e --arg id "${order_id}" '.items | any(.orderId == $id)' <<<"${notifications}" >/dev/null 2>&1; then
    notified="true"
    break
  fi
  sleep 1
done
[[ "${notified}" == "true" ]] || fail "notification for ${order_id} was not processed in time"
pass "notification-worker processed the event"

echo "==> Stats"
stats="$(curl -fsS -m 10 "${BASE_URL}/api/stats")" || fail "stats endpoint failed"
jq -e 'has("totalOrders")' <<<"${stats}" >/dev/null || fail "stats shape unexpected: ${stats}"
pass "stats endpoint responds"

echo
echo "All smoke tests passed against ${BASE_URL}"
