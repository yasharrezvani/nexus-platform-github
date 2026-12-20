import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { config } from './config.js';
import { inventoryCallDuration } from './metrics.js';

export interface InventoryProduct {
  id: string;
  sku: string;
  name: string;
  description: string;
  category: string;
  price: number;
  stock: number;
  reserved: number;
  accent: string;
  icon: string;
  inStock: boolean;
}

export interface ReserveResponse {
  reserved: boolean;
  idempotentReplay: boolean;
  orderId: string;
  quantity: number;
  remainingStock: number;
  product: InventoryProduct;
}

export type InventoryErrorCode = 'insufficient_stock' | 'product_not_found' | 'inventory_unavailable';

export class InventoryError extends Error {
  constructor(
    public readonly code: InventoryErrorCode,
    message: string,
    public readonly status: number,
    public readonly available?: number,
  ) {
    super(message);
    this.name = 'InventoryError';
  }
}

const tracer = trace.getTracer('order-api');

function traceHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  propagation.inject(context.active(), headers);
  return headers;
}

export async function reserveInventory(input: {
  orderId: string;
  productId: string;
  quantity: number;
}): Promise<ReserveResponse> {
  return tracer.startActiveSpan(
    'inventory.reserve',
    {
      kind: SpanKind.CLIENT,
      attributes: {
        'inventory.product_id': input.productId,
        'inventory.quantity': input.quantity,
        'inventory.order_id': input.orderId,
        'http.request.method': 'POST',
      },
    },
    async (span) => {
      const started = process.hrtime.bigint();
      let resultLabel = 'success';
      try {
        const response = await fetch(`${config.inventoryApiUrl}/api/inventory/reserve`, {
          method: 'POST',
          headers: traceHeaders(),
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(4_000),
        });
        span.setAttribute('http.response.status_code', response.status);

        const body = (await response.json().catch(() => ({}))) as Partial<ReserveResponse> & {
          error?: string;
          message?: string;
          available?: number;
        };

        if (response.ok && body.product) {
          span.setStatus({ code: SpanStatusCode.OK });
          return body as ReserveResponse;
        }

        if (response.status === 409) {
          resultLabel = 'insufficient_stock';
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'insufficient_stock' });
          throw new InventoryError('insufficient_stock', body.message ?? 'Insufficient stock', 409, body.available);
        }

        if (response.status === 404) {
          resultLabel = 'product_not_found';
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'product_not_found' });
          throw new InventoryError('product_not_found', body.message ?? 'Product not found', 404);
        }

        resultLabel = 'inventory_unavailable';
        span.setStatus({ code: SpanStatusCode.ERROR, message: `inventory-api returned ${response.status}` });
        throw new InventoryError('inventory_unavailable', 'Inventory service is unavailable', 503);
      } catch (error) {
        if (error instanceof InventoryError) {
          span.recordException(error);
          throw error;
        }
        resultLabel = 'inventory_unavailable';
        span.recordException(error as Error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'inventory-api unreachable' });
        throw new InventoryError('inventory_unavailable', 'Inventory service is unavailable', 503);
      } finally {
        inventoryCallDuration
          .labels('reserve', resultLabel)
          .observe(Number(process.hrtime.bigint() - started) / 1e9);
        span.end();
      }
    },
  );
}

export async function releaseInventory(orderId: string): Promise<void> {
  const started = process.hrtime.bigint();
  let resultLabel = 'success';
  try {
    const response = await fetch(`${config.inventoryApiUrl}/api/inventory/release`, {
      method: 'POST',
      headers: traceHeaders(),
      body: JSON.stringify({ orderId }),
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) {
      resultLabel = 'failed';
    }
  } catch {
    resultLabel = 'failed';
    throw new Error('inventory release failed');
  } finally {
    inventoryCallDuration
      .labels('release', resultLabel)
      .observe(Number(process.hrtime.bigint() - started) / 1e9);
  }
}

export async function checkInventoryHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${config.inventoryApiUrl}/health/ready`, {
      signal: AbortSignal.timeout(1_500),
    });
    return response.ok;
  } catch {
    return false;
  }
}
