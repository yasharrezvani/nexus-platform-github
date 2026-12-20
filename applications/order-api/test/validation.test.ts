import { describe, expect, it } from 'vitest';
import { createOrderSchema, parseLimit, roundMoney } from '../src/validation.js';

describe('createOrderSchema', () => {
  const valid = {
    customerName: 'Ada Lovelace',
    customerEmail: 'ADA@example.com',
    productId: '11111111-1111-4111-8111-111111111101',
    quantity: 2,
  };

  it('accepts and normalizes a valid order', () => {
    const parsed = createOrderSchema.parse(valid);
    expect(parsed.customerEmail).toBe('ada@example.com');
    expect(parsed.quantity).toBe(2);
  });

  it('rejects an invalid email', () => {
    const result = createOrderSchema.safeParse({ ...valid, customerEmail: 'not-an-email' });
    expect(result.success).toBe(false);
  });

  it.each([0, -1, 6, 1.5])('rejects invalid quantity %s', (quantity) => {
    const result = createOrderSchema.safeParse({ ...valid, quantity });
    expect(result.success).toBe(false);
  });

  it('rejects a non-uuid product id', () => {
    const result = createOrderSchema.safeParse({ ...valid, productId: 'lamp' });
    expect(result.success).toBe(false);
  });
});

describe('parseLimit', () => {
  it('uses fallback for missing or invalid values and clamps to max', () => {
    expect(parseLimit(undefined, 12, 50)).toBe(12);
    expect(parseLimit('abc', 12, 50)).toBe(12);
    expect(parseLimit('0', 12, 50)).toBe(12);
    expect(parseLimit('500', 12, 50)).toBe(50);
    expect(parseLimit('7', 12, 50)).toBe(7);
  });
});

describe('roundMoney', () => {
  it('rounds to two decimals without floating point drift', () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(149 * 3)).toBe(447);
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
  });
});
