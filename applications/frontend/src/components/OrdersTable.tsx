import { AnimatePresence, motion } from 'framer-motion';
import { MailCheck, Radio, ShoppingBag } from 'lucide-react';
import { formatCurrency, formatRelativeTime, initials, shortOrderId } from '../format';
import type { Order } from '../types';

interface OrdersTableProps {
  orders: Order[];
  loading: boolean;
}

export function OrdersTable({ orders, loading }: OrdersTableProps) {
  return (
    <motion.section
      className="panel orders-panel"
      initial={{ opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.15 }}
      transition={{ duration: 0.5 }}
    >
      <div className="panel-header">
        <div>
          <span className="panel-kicker">
            <ShoppingBag size={12} /> Order book
          </span>
          <h3>Recent orders</h3>
        </div>
        <span className="live-pill">
          <Radio size={11} /> Auto-refresh 8s
        </span>
      </div>

      {orders.length === 0 ? (
        <div className="empty-state empty-orders">
          <span className="empty-icon">
            <ShoppingBag size={20} />
          </span>
          <p>{loading ? 'Loading the order book…' : 'No orders yet'}</p>
          <span>Place the first order from the collection above to see it flow through the platform.</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="orders-table">
            <thead>
              <tr>
                <th>Order</th>
                <th>Customer</th>
                <th>Product</th>
                <th className="num">Qty</th>
                <th className="num">Total</th>
                <th>Status</th>
                <th className="hide-sm">Placed</th>
              </tr>
            </thead>
            <tbody>
              <AnimatePresence initial={false}>
                {orders.map((order) => (
                  <motion.tr
                    layout
                    key={order.id}
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.3 }}
                  >
                    <td>
                      <span className="order-id">{shortOrderId(order.id)}</span>
                    </td>
                    <td>
                      <div className="customer-cell">
                        <span className="avatar">{initials(order.customerName)}</span>
                        <div>
                          <strong>{order.customerName}</strong>
                          <small>{order.customerEmail}</small>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="product-cell">{order.productName}</span>
                      <small className="sku">{order.productSku}</small>
                    </td>
                    <td className="num">×{order.quantity}</td>
                    <td className="num total-cell">{formatCurrency(order.total, true)}</td>
                    <td>
                      <span className="status-badge">
                        <span className="status-dot" />
                        {order.status}
                        {order.notificationQueued && <MailCheck size={12} aria-label="Notification queued" />}
                      </span>
                    </td>
                    <td className="hide-sm muted">{formatRelativeTime(order.createdAt)}</td>
                  </motion.tr>
                ))}
              </AnimatePresence>
            </tbody>
          </table>
        </div>
      )}
    </motion.section>
  );
}
