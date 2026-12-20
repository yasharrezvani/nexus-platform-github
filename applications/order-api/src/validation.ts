import { z } from 'zod';

export const createOrderSchema = z.object({
  customerName: z
    .string()
    .trim()
    .min(2, 'customerName must be at least 2 characters')
    .max(80, 'customerName is too long'),
  customerEmail: z.string().trim().email('customerEmail must be a valid email').max(160).toLowerCase(),
  productId: z.string().uuid('productId must be a UUID'),
  quantity: z.coerce.number().int('quantity must be an integer').min(1, 'quantity must be at least 1').max(5, 'quantity may not exceed 5 per order'),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export function parseLimit(value: unknown, fallback = 12, max = 50): number {
  const parsed = Number.parseInt(typeof value === 'string' ? value : '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
