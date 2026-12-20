export interface Product {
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

export interface InventoryResponse {
  items: Product[];
  count: number;
  generatedAt: string;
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

export interface OrdersResponse {
  items: Order[];
  count: number;
}

export interface NotificationItem {
  id: string;
  orderId: string;
  channel: string;
  recipient: string;
  customerName: string;
  subject: string;
  message: string;
  productName: string;
  quantity: number;
  total: number;
  status: string;
  createdAt: string;
}

export interface NotificationsResponse {
  items: NotificationItem[];
  count: number;
}

export interface Stats {
  totalOrders: number;
  totalRevenue: number;
  unitsSold: number;
  confirmedOrders: number;
  avgOrderValue: number;
}

export interface Health {
  status: string;
  service: string;
  version: string;
  environment: string;
  checks: {
    postgres: string;
    redis: string;
    inventoryApi: string;
  };
  timestamp: string;
}

export interface CreateOrderInput {
  customerName: string;
  customerEmail: string;
  productId: string;
  quantity: number;
}

export interface CreateOrderResponse {
  order: Order;
}
