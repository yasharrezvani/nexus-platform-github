import type {
  CreateOrderInput,
  CreateOrderResponse,
  Health,
  InventoryResponse,
  NotificationsResponse,
  OrdersResponse,
  Stats,
} from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly details?: Record<string, string[] | undefined>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new ApiError('The platform is unreachable. Check your connection and try again.', 0, 'network_error');
  }

  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: string; message?: string; details?: Record<string, string[] | undefined> })
    | null;

  if (!response.ok) {
    throw new ApiError(
      payload?.message ?? `Request failed with status ${response.status}`,
      response.status,
      payload?.error,
      payload?.details,
    );
  }

  return payload as T;
}

export const api = {
  getInventory: () => request<InventoryResponse>('/api/inventory'),
  getOrders: (limit = 12) => request<OrdersResponse>(`/api/orders?limit=${limit}`),
  getNotifications: (limit = 10) => request<NotificationsResponse>(`/api/notifications?limit=${limit}`),
  getStats: () => request<Stats>('/api/stats'),
  getHealth: () => request<Health>('/api/health'),
  createOrder: (input: CreateOrderInput) =>
    request<CreateOrderResponse>('/api/orders', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};
