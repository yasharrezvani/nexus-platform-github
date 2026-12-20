import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  CheckCircle2,
  CircleDollarSign,
  Coffee,
  Gauge,
  Headphones,
  Keyboard,
  Lamp,
  Package,
  Radio,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Speaker,
  Watch,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { ActivityFeed } from './components/ActivityFeed';
import { AnimatedNumber } from './components/AnimatedNumber';
import { Architecture } from './components/Architecture';
import { HeroVisual } from './components/HeroVisual';
import { OrderModal } from './components/OrderModal';
import { OrdersTable } from './components/OrdersTable';
import { formatCurrency, formatNumber } from './format';
import type { Health, NotificationItem, Order, Product, Stats } from './types';

const PRODUCT_ICONS = {
  lamp: Lamp,
  keyboard: Keyboard,
  headphones: Headphones,
  speaker: Speaker,
  watch: Watch,
  cup: Coffee,
  package: Package,
} as const;

const EMPTY_STATS: Stats = {
  totalOrders: 0,
  totalRevenue: 0,
  unitsSold: 0,
  confirmedOrders: 0,
  avgOrderValue: 0,
};

const STAT_META = [
  { key: 'revenue', label: 'Total revenue', hint: 'Live from PostgreSQL', icon: CircleDollarSign },
  { key: 'orders', label: 'Confirmed orders', hint: 'Atomic reservations', icon: ShoppingBag },
  { key: 'stock', label: 'Units in stock', hint: 'Across the collection', icon: Boxes },
  { key: 'aov', label: 'Average order value', hint: 'Rolling all-time', icon: Gauge },
] as const;

export default function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const inFlight = useRef(false);
  const toastTimer = useRef<number | null>(null);
  const refreshTimer = useRef<number | null>(null);

  const loadAll = useCallback(async (silent = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (!silent) setLoading(true);
    setRefreshing(true);

    const [inventoryResult, ordersResult, notificationsResult, statsResult, healthResult] = await Promise.allSettled([
      api.getInventory(),
      api.getOrders(10),
      api.getNotifications(8),
      api.getStats(),
      api.getHealth(),
    ]);

    if (inventoryResult.status === 'fulfilled') setProducts(inventoryResult.value.items);
    if (ordersResult.status === 'fulfilled') setOrders(ordersResult.value.items);
    if (notificationsResult.status === 'fulfilled') setNotifications(notificationsResult.value.items);
    if (statsResult.status === 'fulfilled') setStats(statsResult.value);

    const criticalFailure =
      inventoryResult.status === 'rejected' || ordersResult.status === 'rejected' || statsResult.status === 'rejected';
    if (healthResult.status === 'fulfilled') {
      setHealth(healthResult.value);
    } else {
      setHealth(null);
    }

    if (criticalFailure) {
      setError('Some live data could not be loaded. The platform may be restarting — retrying automatically.');
    } else {
      setError(null);
    }

    setLastUpdated(new Date());
    setLoading(false);
    setRefreshing(false);
    inFlight.current = false;
  }, []);

  useEffect(() => {
    void loadAll();
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadAll(true);
    }, 8000);
    return () => {
      window.clearInterval(interval);
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
    };
  }, [loadAll]);

  const handleOrderCreated = useCallback(
    (order: Order) => {
      setSelectedProduct(null);
      setOrders((current) => [order, ...current.filter((item) => item.id !== order.id)].slice(0, 10));
      setStats((current) => {
        const totalOrders = current.totalOrders + 1;
        const totalRevenue = current.totalRevenue + order.total;
        return {
          totalOrders,
          totalRevenue,
          unitsSold: current.unitsSold + order.quantity,
          confirmedOrders: current.confirmedOrders + 1,
          avgOrderValue: totalRevenue / totalOrders,
        };
      });
      setProducts((current) =>
        current.map((product) =>
          product.id === order.productId
            ? { ...product, stock: Math.max(0, product.stock - order.quantity), inStock: product.stock - order.quantity > 0 }
            : product,
        ),
      );

      setToast(`${order.productName} ×${order.quantity} confirmed for ${order.customerName}. Confirmation is on its way.`);
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(null), 6000);

      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => void loadAll(true), 1800);
    },
    [loadAll],
  );

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const unitsInStock = products.reduce((sum, product) => sum + product.stock, 0);
  const overallHealthy = Boolean(health && health.status === 'ok');
  const statusTone = overallHealthy ? 'ok' : health ? 'warn' : loading ? 'idle' : 'down';
  const statusText = overallHealthy
    ? 'All systems operational'
    : health
      ? 'Platform degraded'
      : loading
        ? 'Connecting to platform…'
        : 'Platform unreachable';

  const statValues: Record<(typeof STAT_META)[number]['key'], string> = {
    revenue: formatCurrency(stats.totalRevenue),
    orders: formatNumber(stats.confirmedOrders),
    stock: formatNumber(unitsInStock),
    aov: formatCurrency(stats.avgOrderValue),
  };
  const statRaw: Record<(typeof STAT_META)[number]['key'], number> = {
    revenue: stats.totalRevenue,
    orders: stats.confirmedOrders,
    stock: unitsInStock,
    aov: stats.avgOrderValue,
  };

  return (
    <>
      <a className="skip-link" href="#collection">
        Skip to collection
      </a>

      <div className="bg-layer" aria-hidden="true">
        <div className="bg-orb bg-orb-a" />
        <div className="bg-orb bg-orb-b" />
        <div className="bg-orb bg-orb-c" />
        <div className="bg-grid" />
      </div>

      <header className="site-header">
        <div className="shell header-inner">
          <a className="brand" href="#top" aria-label="Nexus home">
            <span className="brand-mark">N</span>
            <span className="brand-word">
              NEXUS
              <small>commerce engine</small>
            </span>
          </a>

          <nav className="main-nav" aria-label="Primary navigation">
            <button type="button" onClick={() => scrollTo('collection')}>
              Collection
            </button>
            <button type="button" onClick={() => scrollTo('orders')}>
              Order book
            </button>
            <button type="button" onClick={() => scrollTo('platform')}>
              Platform
            </button>
          </nav>

          <div className={`status-pill status-${statusTone}`} role="status" aria-live="polite">
            <span className="status-pulse" />
            <span>{statusText}</span>
          </div>
        </div>
      </header>

      <main>
        <section className="hero" id="top">
          <div className="shell">
            <div className="hero-grid">
              <div className="hero-copy">
                <motion.span
                  className="eyebrow"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.5 }}
                >
                  <Zap size={13} />
                  Live commerce engine
                  <span className="eyebrow-sep" />
                  v1.0
                </motion.span>

                <motion.h1
                  initial={{ opacity: 0, y: 22 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.65, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
                >
                  Commerce,
                  <br />
                  orchestrated in <span className="hero-accent">real time.</span>
                </motion.h1>

                <motion.p
                  className="hero-lead"
                  initial={{ opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.6, delay: 0.18 }}
                >
                  A storefront and operations console for considered hardware. Every order reserves stock atomically,
                  triggers an async confirmation, and emits the metrics, traces, and logs to prove it happened.
                </motion.p>

                <motion.div
                  className="hero-actions"
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.6, delay: 0.26 }}
                >
                  <button type="button" className="btn btn-primary" onClick={() => scrollTo('collection')}>
                    Explore the collection <ArrowRight size={16} />
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => scrollTo('platform')}>
                    See how it works
                  </button>
                </motion.div>

                <motion.ul
                  className="hero-points"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.6, delay: 0.36 }}
                >
                  {['Atomic inventory reservations', 'End-to-end distributed traces', 'Async order notifications'].map(
                    (point) => (
                      <li key={point}>
                        <CheckCircle2 size={14} /> {point}
                      </li>
                    ),
                  )}
                </motion.ul>
              </div>

              <motion.div
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.8, delay: 0.15, ease: [0.16, 1, 0.3, 1] }}
              >
                <HeroVisual />
              </motion.div>
            </div>

            <div className="stats-grid">
              {STAT_META.map((meta, index) => {
                const Icon = meta.icon;
                return (
                  <motion.article
                    key={meta.key}
                    className="stat-card"
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.55, delay: 0.28 + index * 0.07 }}
                    whileHover={{ y: -3 }}
                  >
                    <div className="stat-top">
                      <span className="stat-icon">
                        <Icon size={17} />
                      </span>
                      <span className="stat-hint">{meta.hint}</span>
                    </div>
                    <div className="stat-value">
                      <AnimatedNumber value={statRaw[meta.key]} format={() => statValues[meta.key]} />
                    </div>
                    <div className="stat-label">{meta.label}</div>
                  </motion.article>
                );
              })}
            </div>
          </div>
        </section>

        <section className="section shell" id="collection">
          <motion.div
            className="section-heading section-heading-row"
            initial={{ opacity: 0, y: 18 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.4 }}
            transition={{ duration: 0.5 }}
          >
            <div>
              <span className="section-kicker">
                <Sparkles size={13} /> The collection
              </span>
              <h2>Hardware worth talking about.</h2>
              <p>Six considered pieces, live stock, and a checkout flow that exercises the whole platform.</p>
            </div>
            <div className="section-meta">
              <span className="meta-chip">
                <Radio size={12} /> Live stock · inventory-api
              </span>
              <span className="meta-updated">
                {lastUpdated
                  ? `Synced ${lastUpdated.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                  : 'Syncing…'}
              </span>
            </div>
          </motion.div>

          {error && (
            <motion.div
              className="error-banner"
              role="alert"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
            >
              <Activity size={16} />
              <span>{error}</span>
              <button type="button" className="btn btn-ghost btn-small" onClick={() => void loadAll()}>
                <RefreshCw size={13} className={refreshing ? 'spin' : ''} /> Retry
              </button>
            </motion.div>
          )}

          <div className="product-grid">
            {loading && products.length === 0
              ? Array.from({ length: 6 }).map((_, index) => (
                  <div className="product-card skeleton-card" key={index} aria-hidden="true">
                    <div className="skeleton skeleton-visual" />
                    <div className="product-body">
                      <div className="skeleton skeleton-line skeleton-title" />
                      <div className="skeleton skeleton-line" />
                      <div className="skeleton skeleton-line skeleton-short" />
                      <div className="skeleton skeleton-button" />
                    </div>
                  </div>
                ))
              : products.map((product, index) => {
                  const Icon = PRODUCT_ICONS[product.icon as keyof typeof PRODUCT_ICONS] ?? Package;
                  const stockPercent = Math.min(100, Math.round((product.stock / 64) * 100));
                  const lowStock = product.stock > 0 && product.stock <= 5;
                  return (
                    <motion.article
                      key={product.id}
                      className={`product-card accent-${product.accent}`}
                      initial={{ opacity: 0, y: 26 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true, amount: 0.15 }}
                      transition={{ duration: 0.5, delay: (index % 3) * 0.07 }}
                      whileHover={{ y: -6 }}
                    >
                      <div className="product-visual">
                        <span className="product-category">{product.category}</span>
                        <span className={`stock-chip ${lowStock ? 'low' : ''} ${product.stock === 0 ? 'out' : ''}`}>
                          {product.stock === 0 ? 'Sold out' : lowStock ? `Only ${product.stock} left` : 'In stock'}
                        </span>
                        <div className="product-icon">
                          <Icon size={58} strokeWidth={1.25} />
                        </div>
                        <span className="product-sku">{product.sku}</span>
                      </div>
                      <div className="product-body">
                        <div className="product-title-row">
                          <h3>{product.name}</h3>
                          <span className="product-price">{formatCurrency(product.price, true)}</span>
                        </div>
                        <p>{product.description}</p>
                        <div className="stock-row">
                          <span>Available</span>
                          <strong>{product.stock} units</strong>
                        </div>
                        <div className="stock-bar" aria-hidden="true">
                          <motion.span
                            initial={{ width: 0 }}
                            animate={{ width: `${stockPercent}%` }}
                            transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
                          />
                        </div>
                        <button
                          type="button"
                          className="btn btn-product"
                          disabled={product.stock <= 0}
                          onClick={() => setSelectedProduct(product)}
                        >
                          {product.stock <= 0 ? 'Sold out' : 'Order now'}
                          <ArrowUpRight size={16} />
                        </button>
                      </div>
                    </motion.article>
                  );
                })}
          </div>
        </section>

        <section className="section shell" id="orders">
          <motion.div
            className="section-heading"
            initial={{ opacity: 0, y: 18 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.4 }}
            transition={{ duration: 0.5 }}
          >
            <span className="section-kicker">
              <Activity size={13} /> Operations console
            </span>
            <h2>Every order, as it happens.</h2>
            <p>
              The order book refreshes every eight seconds. Confirmation events land in the activity stream once the
              worker has consumed them from Redis.
            </p>
          </motion.div>

          <div className="orders-grid">
            <OrdersTable orders={orders} loading={loading} />
            <ActivityFeed notifications={notifications} />
          </div>
        </section>

        <div className="shell">
          <Architecture health={health} />
        </div>
      </main>

      <footer className="site-footer">
        <div className="shell footer-inner">
          <div className="footer-brand">
            <span className="brand-mark brand-mark-small">N</span>
            <div>
              <strong>Nexus Platform</strong>
              <span>Resilient commerce, observable by default.</span>
            </div>
          </div>
          <div className="footer-meta">
            <span>
              <ShieldCheck size={13} /> Kubernetes · Helm · GitLab CI
            </span>
            <span>
              <Activity size={13} /> Prometheus · Grafana · Jaeger · Tempo · EFK
            </span>
          </div>
        </div>
      </footer>

      <AnimatePresence>
        {selectedProduct && (
          <OrderModal
            key={selectedProduct.id}
            product={selectedProduct}
            onClose={() => setSelectedProduct(null)}
            onCreated={handleOrderCreated}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {toast && (
          <motion.div
            className="toast"
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: 24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 360, damping: 28 }}
          >
            <CheckCircle2 size={20} />
            <div>
              <strong>Order confirmed</strong>
              <span>{toast}</span>
            </div>
            <button type="button" onClick={() => setToast(null)} aria-label="Dismiss notification">
              <X size={15} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
