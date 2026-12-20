import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { Redis } from 'ioredis';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { logger } from './logger.js';
import { pendingMessages, processed, processingDuration, register } from './metrics.js';
import { shutdownTracing } from './tracing.js';

const STREAM = process.env.ORDERS_STREAM ?? 'nexus:orders';
const GROUP = process.env.CONSUMER_GROUP ?? 'notification-workers';
const CONSUMER = process.env.CONSUMER_NAME ?? process.env.HOSTNAME ?? `worker-${randomUUID().slice(0, 8)}`;
const NOTIFICATIONS_LIST = process.env.NOTIFICATIONS_LIST ?? 'nexus:notifications';
const METRICS_PORT = Number.parseInt(process.env.METRICS_PORT ?? '9464', 10);

const redisOptions = {
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number.parseInt(process.env.REDIS_PORT ?? '6379', 10),
  password: process.env.REDIS_PASSWORD || undefined,
  connectTimeout: 5_000,
  maxRetriesPerRequest: null as null,
  retryStrategy(times: number) {
    return Math.min(times * 250, 3_000);
  },
};

const consumer = new Redis(redisOptions);
const commands = new Redis({ ...redisOptions, maxRetriesPerRequest: 2 });
consumer.on('error', (error) => logger.warn({ err: error }, 'redis consumer connection error'));
commands.on('error', (error) => logger.warn({ err: error }, 'redis command connection error'));

const tracer = trace.getTracer('notification-worker');

interface OrderEvent {
  orderId: string;
  customerName: string;
  customerEmail: string;
  productName: string;
  productSku: string;
  quantity: number;
  total: number;
  createdAt: string;
  traceparent?: string;
  tracestate?: string;
}

interface Notification {
  id: string;
  orderId: string;
  channel: 'email';
  recipient: string;
  customerName: string;
  subject: string;
  message: string;
  productName: string;
  quantity: number;
  total: number;
  status: 'SENT';
  createdAt: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseFields(fields: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let index = 0; index < fields.length; index += 2) {
    const key = fields[index];
    const value = fields[index + 1];
    if (key !== undefined && value !== undefined) result[key] = value;
  }
  return result;
}

function isOrderEvent(value: unknown): value is OrderEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<OrderEvent>;
  return (
    typeof event.orderId === 'string' &&
    typeof event.customerName === 'string' &&
    typeof event.customerEmail === 'string' &&
    typeof event.productName === 'string' &&
    typeof event.quantity === 'number' &&
    typeof event.total === 'number'
  );
}

function buildNotification(event: OrderEvent): Notification {
  const firstName = event.customerName.trim().split(/\s+/)[0] ?? 'there';
  return {
    id: randomUUID(),
    orderId: event.orderId,
    channel: 'email',
    recipient: event.customerEmail,
    customerName: event.customerName,
    subject: `Your Nexus order is confirmed — ${event.productName}`,
    message: `Hi ${firstName}, your ${event.productName} ×${event.quantity} is confirmed. Order total $${event.total.toFixed(2)}. We'll let you know when it ships.`,
    productName: event.productName,
    quantity: event.quantity,
    total: event.total,
    status: 'SENT',
    createdAt: new Date().toISOString(),
  };
}

async function processEntry(id: string, fields: string[]): Promise<void> {
  const data = parseFields(fields);
  const started = process.hrtime.bigint();

  let event: OrderEvent;
  try {
    const parsed: unknown = JSON.parse(data.payload ?? '');
    if (!isOrderEvent(parsed)) throw new Error('payload does not match OrderEvent contract');
    event = parsed;
  } catch (error) {
    // Poison message: ack and drop so it cannot loop forever.
    logger.error({ err: error, streamId: id }, 'dropping malformed order event');
    processed.labels('malformed').inc();
    await commands.xack(STREAM, GROUP, id).catch(() => undefined);
    return;
  }

  const parentContext = propagation.extract(context.active(), {
    traceparent: event.traceparent ?? '',
    tracestate: event.tracestate ?? '',
  });

  await tracer.startActiveSpan(
    'notification.process',
    {
      kind: SpanKind.CONSUMER,
      attributes: {
        'messaging.system': 'redis',
        'messaging.destination.name': STREAM,
        'messaging.operation.name': 'process',
        'messaging.message.id': id,
        'nexus.order_id': event.orderId,
        'nexus.notification.channel': 'email',
      },
    },
    parentContext,
    async (span) => {
      let result = 'sent';
      try {
        const notification = buildNotification(event);

        // Simulated delivery. In production replace with an SMTP/provider client call.
        logger.info(
          {
            notificationId: notification.id,
            orderId: event.orderId,
            channel: 'email',
            recipient: notification.recipient,
            subject: notification.subject,
            streamId: id,
          },
          'notification dispatched',
        );

        await commands
          .multi()
          .lpush(NOTIFICATIONS_LIST, JSON.stringify(notification))
          .ltrim(NOTIFICATIONS_LIST, 0, 49)
          .exec();

        await commands.xack(STREAM, GROUP, id);
        span.setStatus({ code: SpanStatusCode.OK });
        processed.labels('sent').inc();
      } catch (error) {
        result = 'failed';
        span.recordException(error as Error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'notification processing failed' });
        processed.labels('failed').inc();
        logger.error({ err: error, streamId: id, orderId: event.orderId }, 'notification processing failed; message left pending');
      } finally {
        processingDuration.labels(result).observe(Number(process.hrtime.bigint() - started) / 1e9);
        span.end();
      }
    },
  );
}

async function ensureGroup(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await commands.xgroup('CREATE', STREAM, GROUP, '0', 'MKSTREAM');
      logger.info({ stream: STREAM, group: GROUP }, 'consumer group created');
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('BUSYGROUP')) {
        logger.info({ stream: STREAM, group: GROUP }, 'consumer group already exists');
        return;
      }
      if (attempt >= 30) throw error;
      logger.warn({ err: error, attempt }, 'waiting for redis to create consumer group');
      await sleep(2000);
    }
  }
}

let running = true;

async function consumeLoop(): Promise<void> {
  while (running) {
    try {
      const response = (await consumer.xreadgroup(
        'GROUP',
        GROUP,
        CONSUMER,
        'COUNT',
        10,
        'BLOCK',
        5000,
        'STREAMS',
        STREAM,
        '>',
      )) as Array<[string, Array<[string, string[]]>]> | null;

      if (!response) continue;
      for (const [, entries] of response) {
        for (const [id, fields] of entries) {
          await processEntry(id, fields);
        }
      }
    } catch (error) {
      if (!running) break;
      logger.error({ err: error }, 'consume loop error; retrying');
      await sleep(1000);
    }
  }
}

async function reclaimLoop(): Promise<void> {
  while (running) {
    try {
      const pending = (await commands.xpending(STREAM, GROUP)) as [number, string | null, string | null, unknown];
      pendingMessages.set(Number(pending[0] ?? 0));

      // Reclaim messages idle for > 60s that belong to crashed/restarted consumers.
      const reclaimed = (await commands.call(
        'XAUTOCLAIM',
        STREAM,
        GROUP,
        CONSUMER,
        '60000',
        '0-0',
        'COUNT',
        '20',
      )) as [string, Array<[string, string[]]> | null, string[]?];

      const entries = reclaimed?.[1] ?? [];
      for (const entry of entries) {
        if (entry) await processEntry(entry[0], entry[1]);
      }
    } catch (error) {
      if (!running) break;
      logger.warn({ err: error }, 'reclaim loop error');
    }
    await sleep(30_000);
  }
}

const metricsServer = http.createServer((req, res) => {
  if (req.url === '/metrics') {
    void register
      .metrics()
      .then((body) => {
        res.writeHead(200, { 'Content-Type': register.contentType });
        res.end(body);
      })
      .catch(() => {
        res.writeHead(500);
        res.end('metrics error');
      });
    return;
  }
  if (req.url === '/health/live') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'notification-worker' }));
    return;
  }
  if (req.url === '/health/ready') {
    void commands
      .ping()
      .then(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ready', service: 'notification-worker' }));
      })
      .catch(() => {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'not_ready', service: 'notification-worker' }));
      });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});

async function main(): Promise<void> {
  await ensureGroup();

  metricsServer.listen(METRICS_PORT, '0.0.0.0', () => {
    logger.info({ port: METRICS_PORT }, 'notification-worker metrics server listening');
  });

  logger.info({ consumer: CONSUMER, stream: STREAM, group: GROUP }, 'notification-worker started');
  void consumeLoop();
  void reclaimLoop();

  const shutdown = (signal: string) => {
    if (!running) return;
    running = false;
    logger.info({ signal }, 'graceful shutdown started');
    metricsServer.close();
    consumer.disconnect();
    void (async () => {
      await Promise.allSettled([commands.quit().catch(() => commands.disconnect()), shutdownTracing()]);
      process.exit(0);
    })();
    setTimeout(() => process.exit(1), 8000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error) => {
  logger.fatal({ err: error }, 'notification-worker failed to start');
  process.exit(1);
});
