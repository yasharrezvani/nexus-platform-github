import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { NextFunction, Request, Response } from 'express';

export const register = new Registry();

collectDefaultMetrics({
  register,
  prefix: 'nexus_order_api_',
  labels: { service: 'order-api' },
});

export const ordersCreated = new Counter({
  name: 'nexus_orders_created_total',
  help: 'Total number of confirmed orders.',
  registers: [register],
});

export const ordersFailed = new Counter({
  name: 'nexus_orders_failed_total',
  help: 'Total number of failed order attempts.',
  labelNames: ['reason'] as const,
  registers: [register],
});

export const orderValue = new Histogram({
  name: 'nexus_order_value_dollars',
  help: 'Order value distribution in USD.',
  buckets: [25, 50, 100, 200, 300, 500, 1000, 2000],
  registers: [register],
});

export const inventoryCallDuration = new Histogram({
  name: 'nexus_order_inventory_call_duration_seconds',
  help: 'Latency of order-api calls to inventory-api.',
  labelNames: ['operation', 'result'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [register],
});

export const notificationsQueued = new Counter({
  name: 'nexus_order_notifications_queued_total',
  help: 'Orders published to the notification stream.',
  labelNames: ['result'] as const,
  registers: [register],
});

export const httpRequestDuration = new Histogram({
  name: 'nexus_order_api_http_request_duration_seconds',
  help: 'HTTP request latency for order-api.',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [register],
});

export function httpMetricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path;
    httpRequestDuration.labels(req.method, route, String(res.statusCode)).observe(seconds);
  });
  next();
}
