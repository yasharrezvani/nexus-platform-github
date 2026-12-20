# ADR 0003 — Data stores and messaging

- Status: Accepted
- Date: 2026-12-20

## Context

The order workflow must not oversell inventory, must survive client retries, and must notify asynchronously without adding heavyweight infrastructure (Kafka/RabbitMQ) to an 8 GB node.

## Decision

- **PostgreSQL 16** as the transactional system of record for products, inventory reservations and orders. Reservation transactions lock the product row (`SELECT ... FOR UPDATE`) and key idempotency on `order_id`.
- **Valkey 8** (Redis-compatible) with AOF persistence and password authentication. `order-api` publishes order events to the `nexus:orders` Stream; `notification-worker` consumes via consumer group `notification-workers`, acknowledges after processing, and reclaims idle pending entries with `XAUTOCLAIM`.
- **Compensating action**: if order persistence or event publication fails after stock reservation, `order-api` calls `inventory-api` release endpoint.
- **No service mesh**: plain in-cluster HTTP plus NetworkPolicies and OpenTelemetry instrumentation keeps resource usage low.

## Consequences

- Strong consistency for stock; at-least-once asynchronous notifications.
- Single PostgreSQL and Valkey instances are single points of failure; mitigations are probes, PVCs, backups and a scale-out path to managed/replicated services.
- Redis Streams retention is limited (no long-term event log); add Kafka/managed streaming if event replay over longer windows is required.
