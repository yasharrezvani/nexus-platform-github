import { motion } from 'framer-motion';
import {
  Activity,
  Boxes,
  Braces,
  Database,
  GitBranch,
  Layers,
  MonitorSmartphone,
  Radio,
  Server,
  ShieldCheck,
  Waypoints,
  type LucideIcon,
} from 'lucide-react';
import type { Health } from '../types';

interface ArchitectureProps {
  health: Health | null;
}

interface CapabilityCard {
  icon: LucideIcon;
  tone: string;
  title: string;
  stack: string;
  body: string;
  className?: string;
}

const CARDS: CapabilityCard[] = [
  {
    icon: MonitorSmartphone,
    tone: 'lime',
    title: 'Experience layer',
    stack: 'React 18 · Vite · Framer Motion',
    body: 'An animated storefront that reads live inventory, streams order state every eight seconds, and gives operators a real-time view of the business.',
    className: 'bento-wide',
  },
  {
    icon: Braces,
    tone: 'teal',
    title: 'Order service',
    stack: 'Node.js 22 · Express · OpenTelemetry',
    body: 'Validates orders, calls the inventory service with W3C trace context, persists to PostgreSQL, and publishes to Redis Streams with a compensating transaction if anything fails.',
  },
  {
    icon: Server,
    tone: 'violet',
    title: 'Inventory service',
    stack: 'ASP.NET Core 8 · Npgsql',
    body: 'The authoritative stock ledger. Row-level locks make reservations atomic, and idempotency keys make retries safe.',
  },
  {
    icon: Waypoints,
    tone: 'orange',
    title: 'Notification worker',
    stack: 'Node.js 22 · Redis Streams',
    body: 'A consumer-group worker that dispatches order confirmations and reclaims abandoned messages automatically.',
  },
  {
    icon: Database,
    tone: 'sky',
    title: 'Data platform',
    stack: 'PostgreSQL 16 · Valkey 8',
    body: 'Persistent relational state plus an in-cluster stream broker, both backed by persistent volumes and private network policies.',
  },
  {
    icon: Activity,
    tone: 'rose',
    title: 'Observability',
    stack: 'Prometheus · Grafana · Jaeger · Tempo · EFK',
    body: 'Golden-signal dashboards and alerts, end-to-end distributed traces fanned out to Jaeger and Tempo, and searchable logs in Kibana.',
    className: 'bento-wide',
  },
  {
    icon: GitBranch,
    tone: 'lime',
    title: 'Delivery',
    stack: 'Kubernetes · Helm · GitLab CI',
    body: 'Every service ships as a hardened container with probes, resource bounds, network policies, and a Helm release driven by GitLab pipelines.',
  },
];

export function Architecture({ health }: ArchitectureProps) {
  const checks = [
    { label: 'Order API', up: Boolean(health) },
    { label: 'Inventory API', up: health?.checks.inventoryApi === 'up' },
    { label: 'PostgreSQL', up: health?.checks.postgres === 'up' },
    { label: 'Redis Streams', up: health?.checks.redis === 'up' },
  ];

  return (
    <section className="section architecture-section" id="platform">
      <motion.div
        className="section-heading"
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.4 }}
        transition={{ duration: 0.5 }}
      >
        <span className="section-kicker">
          <Layers size={13} /> Under the surface
        </span>
        <h2>A living platform, not a demo.</h2>
        <p>
          Seven moving parts, one contract. Each service owns its domain, emits metrics and traces, and runs under
          Kubernetes with health probes, resource limits, and least-privilege networking.
        </p>
      </motion.div>

      <div className="health-strip">
        <span className="health-strip-label">
          <ShieldCheck size={15} /> Live platform checks
        </span>
        <div className="health-pills">
          {checks.map((check) => (
            <span className={`health-pill ${check.up ? 'up' : 'down'}`} key={check.label}>
              <span className="health-dot" />
              {check.label}
              <small>{check.up ? 'operational' : 'unavailable'}</small>
            </span>
          ))}
        </div>
      </div>

      <div className="bento-grid">
        {CARDS.map((card, index) => {
          const Icon = card.icon;
          return (
            <motion.article
              key={card.title}
              className={`bento-card ${card.className ?? ''}`}
              initial={{ opacity: 0, y: 22 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45, delay: index * 0.05 }}
              whileHover={{ y: -4 }}
            >
              <div className={`bento-icon tone-${card.tone}`}>
                <Icon size={20} />
              </div>
              <h3>{card.title}</h3>
              <span className="bento-stack">{card.stack}</span>
              <p>{card.body}</p>
            </motion.article>
          );
        })}
      </div>

      <motion.div
        className="flow-card"
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.3 }}
        transition={{ duration: 0.5 }}
      >
        <div className="flow-card-title">
          <Radio size={14} /> Request &amp; telemetry flow
        </div>
        <div className="flow-line">
          <span>Browser</span>
          <i>→</i>
          <span>Traefik</span>
          <i>→</i>
          <span>order-api</span>
          <i>→</i>
          <span>inventory-api</span>
          <i>→</i>
          <span>PostgreSQL</span>
          <i>→</i>
          <span>Redis Streams</span>
          <i>→</i>
          <span>notification-worker</span>
        </div>
        <div className="flow-legend">
          <span>
            <Boxes size={13} /> Metrics: Prometheus scrapes all services → Grafana dashboards &amp; alerts
          </span>
          <span>
            <Activity size={13} /> Traces: OTLP → Collector → Jaeger + Tempo
          </span>
          <span>
            <Database size={13} /> Logs: Fluent Bit → Elasticsearch → Kibana
          </span>
        </div>
      </motion.div>
    </section>
  );
}
