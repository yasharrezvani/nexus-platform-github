import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { pinoHttp } from 'pino-http';
import { context, propagation, trace } from '@opentelemetry/api';
import { config } from './config.js';
import { logger } from './logger.js';
import { mapOrder, pingDb, pool, type Order, type OrderRow } from './db.js';
import { pingRedis, redis } from './redis.js';
import {
  httpMetricsMiddleware,
  inventoryCallDuration,
  notificationsQueued,
  orderValue,
  ordersCreated,
  ordersFailed,
  register,
} from './metrics.js';
import { checkInventoryHealth, InventoryError, releaseInventory, reserveInventory } from './inventoryClient.js';
import { createOrderSchema, parseLimit, roundMoney } from './validation.js';

const ORDERS_STREAM = 'nexus:orders';
const NOTIFICATIONS_LIST = 'nexus:notifications';

function roundDuration(started: bigint): number {
  return Number(process.hrtime.bigint() - started) / 1e9;
}

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(express.json({ limit: '32kb' }));
  app.use(httpMetricsMiddleware);
  app.use(
    pinoHttp({
      logger,
      autoLogging: {
        ignore: (req) => ['/metrics', '/health/live', '/health/ready'].includes(req.url ?? ''),
      },
      customLogLevel: (_req, res, error) => {
        if (error || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      serializers: {
        req(req: Request & { id?: string }) {
          return { id: req.id, method: req.method, url: req.url };
        },
        res(res: Response) {
          return { statusCode: res.statusCode };
        },
      },
    }),
  );

  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok', service: 'order-api', timestamp: new Date().toISOString() });
  });

  app.get('/health/ready', async (_req, res) => {
    const [postgres, redisUp] = await Promise.all([pingDb(), pingRedis()]);
    const ready = postgres && redisUp;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      service: 'order-api',
      checks: { postgres: postgres ? 'up' : 'down', redis: redisUp ? 'up' : 'down' },
    });
  });

  app.get('/api/health', async (_req, res) => {
    const [postgres, redisUp, inventoryUp] = await Promise.all([pingDb(), pingRedis(), checkInventoryHealth()]);
    const healthy = postgres && redisUp && inventoryUp;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      service: 'order-api',
      version: process.env.APP_VERSION ?? '0.1.0',
      environment: config.environment,
      checks: {
        postgres: postgres ? 'up' : 'down',
        redis: redisUp ? 'up' : 'down',
        inventoryApi: inventoryUp ? 'up' : 'down',
      },
      timestamp: new Date().toISOString(),
    });
  });

  const orderLimiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'rate_limited', message: 'Too many orders from this client. Please retry shortly.' },
  });

  app.post('/api/orders', orderLimiter, async (req, res, next) => {
    const parsed = createOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      ordersFailed.labels('validation').inc();
      return res.status(400).json({
        error: 'validation_error',
        message: 'Please correct the highlighted fields.',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const { customerName, customerEmail, productId, quantity } = parsed.data;
    const orderId = randomUUID();
    const span = trace.getActiveSpan();
    const traceId = span?.spanContext().traceId ?? null;
    const reservationStarted = process.hrtime.bigint();

    try {
      let reservation;
      try {
        reservation = await reserveInventory({ orderId, productId, quantity });
      } catch (error) {
        const label = error instanceof InventoryError ? error.code : 'inventory_unavailable';
        ordersFailed.labels(label).inc();
        if (error instanceof InventoryError) {
          return res.status(error.status).json({
            error: error.code,
            message: error.message,
            available: error.available,
          });
        }
        throw error;
      }

      const product = reservation.product;
      const unitPrice = roundMoney(Number(product.price));
      const total = roundMoney(unitPrice * reservation.quantity);

      let row: OrderRow;
      try {
        const inserted = await pool.query<OrderRow>(
          `INSERT INTO orders
             (id, customer_name, customer_email, product_id, product_name, product_sku,
              quantity, unit_price, total, status, trace_id, notification_queued)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'CONFIRMED', $10, false)
           RETURNING *`,
          [
            orderId,
            customerName,
            customerEmail,
            product.id,
            product.name,
            product.sku,
            reservation.quantity,
            unitPrice,
            total,
            traceId,
          ],
        );
        row = inserted.rows[0]!;
      } catch (dbError) {
        // Compensating transaction: the customer must not lose stock if the order cannot be persisted.
        logger.error({ err: dbError, orderId, productId }, 'order insert failed; releasing inventory reservation');
        await releaseInventory(orderId).catch((releaseError) => {
          logger.fatal({ err: releaseError, orderId, productId, quantity }, 'CRITICAL: inventory release failed after DB error');
        });
        throw dbError;
      }

      let notificationQueued = false;
      try {
        const headers: Record<string, string> = {};
        propagation.inject(context.active(), headers);
        await redis.xadd(
          ORDERS_STREAM,
          'MAXLEN',
          '~',
          '1000',
          '*',
          'payload',
          JSON.stringify({
            orderId,
            customerName,
            customerEmail,
            productName: product.name,
            productSku: product.sku,
            quantity: reservation.quantity,
            total,
            createdAt: new Date(row.created_at).toISOString(),
            traceparent: headers.traceparent ?? '',
            tracestate: headers.tracestate ?? '',
          }),
        );
        notificationQueued = true;
        notificationsQueued.labels('queued').inc();
        await pool.query('UPDATE orders SET notification_queued = true WHERE id = $1', [orderId]).catch((updateError) => {
          logger.warn({ err: updateError, orderId }, 'order confirmed but notification flag update failed');
        });
      } catch (queueError) {
        // The order is already confirmed; queue delivery failure must not roll it back.
        notificationsQueued.labels('failed').inc();
        logger.error({ err: queueError, orderId }, 'order confirmed but notification enqueue failed');
      }

      const order: Order = {
        ...mapOrder(row),
        notificationQueued,
      };

      ordersCreated.inc();
      orderValue.observe(total);

      logger.info(
        {
          orderId,
          productId: product.id,
          sku: product.sku,
          quantity: reservation.quantity,
          total,
          notificationQueued,
          inventoryLatencyMs: Math.round(roundDuration(reservationStarted) * 1000),
        },
        'order confirmed',
      );

      return res.status(201).json({ order });
    } catch (error) {
      logger.error({ err: error, orderId }, 'order creation failed');
      ordersFailed.labels('internal_error').inc();
      return next(error);
    }
  });

  app.get('/api/orders', async (req, res, next) => {
    try {
      const limit = parseLimit(req.query.limit, 12, 50);
      const result = await pool.query<OrderRow>('SELECT * FROM orders ORDER BY created_at DESC LIMIT $1', [limit]);
      res.json({ items: result.rows.map(mapOrder), count: result.rowCount ?? 0 });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/notifications', async (req, res, next) => {
    try {
      const limit = parseLimit(req.query.limit, 10, 30);
      const raw = await redis.lrange(NOTIFICATIONS_LIST, 0, limit - 1);
      const items = raw.flatMap((entry) => {
        try {
          return [JSON.parse(entry)] as unknown[];
        } catch {
          return [];
        }
      });
      res.json({ items, count: items.length });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/stats', async (_req, res, next) => {
    try {
      const result = await pool.query<{
        total_orders: number;
        total_revenue: string;
        units_sold: number;
        confirmed_orders: number;
        avg_order_value: string;
      }>(
        `SELECT
           COUNT(*)::int AS total_orders,
           COALESCE(SUM(total), 0)::text AS total_revenue,
           COALESCE(SUM(quantity), 0)::int AS units_sold,
           COUNT(*) FILTER (WHERE status = 'CONFIRMED')::int AS confirmed_orders,
           COALESCE(AVG(total), 0)::text AS avg_order_value
         FROM orders`,
      );
      const row = result.rows[0]!;
      res.json({
        totalOrders: row.total_orders,
        totalRevenue: Number(row.total_revenue),
        unitsSold: row.units_sold,
        confirmedOrders: row.confirmed_orders,
        avgOrderValue: Number(row.avg_order_value),
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/metrics', async (_req, res, next) => {
    try {
      res.set('Content-Type', register.contentType);
      res.end(await register.metrics());
    } catch (error) {
      next(error);
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'Route not found.' });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (error instanceof SyntaxError && 'body' in (error as object)) {
      res.status(400).json({ error: 'invalid_json', message: 'Request body must be valid JSON.' });
      return;
    }
    logger.error({ err: error }, 'unhandled request error');
    res.status(500).json({ error: 'internal_error', message: 'Something went wrong. Please try again.' });
  });

  return app;
}
