import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const register = new Registry();

collectDefaultMetrics({
  register,
  prefix: 'nexus_notification_worker_',
  labels: { service: 'notification-worker' },
});

export const processed = new Counter({
  name: 'nexus_notifications_processed_total',
  help: 'Notifications processed by the worker.',
  labelNames: ['result'] as const,
  registers: [register],
});

export const processingDuration = new Histogram({
  name: 'nexus_notification_processing_duration_seconds',
  help: 'Time spent processing a notification.',
  labelNames: ['result'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2],
  registers: [register],
});

export const pendingMessages = new Gauge({
  name: 'nexus_notification_stream_pending',
  help: 'Approximate number of pending messages in the notification consumer group.',
  registers: [register],
});
