import pg from 'pg';
import { config } from './config.js';
import { logger } from './logger.js';

const { Pool } = pg;

export const pool = new Pool({
  host: config.db.host,
  port: config.db.port,
  database: config.db.database,
  user: config.db.user,
  password: config.db.password,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  query_timeout: 10_000,
});

pool.on('error', (error) => {
  logger.error({ err: error }, 'unexpected idle postgres client error');
});

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  product_id uuid NOT NULL,
  product_name text NOT NULL,
  product_sku text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 10),
  unit_price numeric(10,2) NOT NULL CHECK (unit_price > 0),
  total numeric(10,2) NOT NULL CHECK (total > 0),
  status text NOT NULL DEFAULT 'CONFIRMED',
  trace_id text,
  notification_queued boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at DESC);
`;

export async function initDb(): Promise<void> {
  const maxAttempts = 45;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await pool.query(SCHEMA_SQL);
      logger.info('order schema ready');
      return;
    } catch (error) {
      if (attempt === maxAttempts) throw error;
      logger.warn({ err: error, attempt, maxAttempts }, 'database not ready; retrying in 2s');
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

export async function pingDb(): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch (error) {
    logger.warn({ err: error }, 'postgres readiness check failed');
    return false;
  }
}

export interface OrderRow {
  id: string;
  customer_name: string;
  customer_email: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  quantity: number;
  unit_price: string;
  total: string;
  status: string;
  trace_id: string | null;
  notification_queued: boolean;
  created_at: string | Date;
}

export interface Order {
  id: string;
  customerName: string;
  customerEmail: string;
  productId: string;
  productName: string;
  productSku: string;
  quantity: number;
  unitPrice: number;
  total: number;
  status: string;
  traceId: string | null;
  notificationQueued: boolean;
  createdAt: string;
}

export function mapOrder(row: OrderRow): Order {
  return {
    id: row.id,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    productId: row.product_id,
    productName: row.product_name,
    productSku: row.product_sku,
    quantity: Number(row.quantity),
    unitPrice: Number(row.unit_price),
    total: Number(row.total),
    status: row.status,
    traceId: row.trace_id,
    notificationQueued: Boolean(row.notification_queued),
    createdAt: new Date(row.created_at).toISOString(),
  };
}
