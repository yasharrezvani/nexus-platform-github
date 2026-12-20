import { AnimatePresence, motion } from 'framer-motion';
import { BellRing, Mail, Radio } from 'lucide-react';
import { formatRelativeTime } from '../format';
import type { NotificationItem } from '../types';

interface ActivityFeedProps {
  notifications: NotificationItem[];
}

const PIPELINE = ['Order API', 'Inventory', 'Redis Stream', 'Worker'];

export function ActivityFeed({ notifications }: ActivityFeedProps) {
  return (
    <motion.aside
      className="panel activity-panel"
      initial={{ opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ duration: 0.5, delay: 0.1 }}
    >
      <div className="panel-header">
        <div>
          <span className="panel-kicker">
            <Radio size={12} /> Async pipeline
          </span>
          <h3>Activity stream</h3>
        </div>
        <span className="live-pill">
          <span className="live-dot" /> Live
        </span>
      </div>

      <div className="pipeline" aria-label="Notification pipeline">
        {PIPELINE.map((step, index) => (
          <div className="pipeline-step" key={step}>
            <span className="pipeline-dot" style={{ animationDelay: `${index * 0.35}s` }} />
            <span>{step}</span>
            {index < PIPELINE.length - 1 && <span className="pipeline-connector" aria-hidden="true" />}
          </div>
        ))}
      </div>

      <div className="activity-list">
        <AnimatePresence initial={false} mode="popLayout">
          {notifications.length === 0 ? (
            <motion.div
              className="empty-state"
              key="empty-activity"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              <span className="empty-icon">
                <BellRing size={20} />
              </span>
              <p>No notifications yet</p>
              <span>Place an order and watch the worker pick it up from Redis Streams.</span>
            </motion.div>
          ) : (
            notifications.map((item) => (
              <motion.article
                layout
                key={item.id}
                className="activity-item"
                initial={{ opacity: 0, y: -12, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, x: 16 }}
                transition={{ type: 'spring', stiffness: 320, damping: 28 }}
              >
                <span className="activity-icon">
                  <Mail size={15} />
                </span>
                <div className="activity-copy">
                  <p>
                    <strong>{item.customerName}</strong> was notified about{' '}
                    <strong>{item.productName}</strong>
                  </p>
                  <span className="activity-message">{item.message}</span>
                  <div className="activity-meta">
                    <span className="channel-tag">{item.channel.toUpperCase()}</span>
                    <span>{item.recipient}</span>
                    <span>·</span>
                    <span>{formatRelativeTime(item.createdAt)}</span>
                  </div>
                </div>
              </motion.article>
            ))
          )}
        </AnimatePresence>
      </div>
    </motion.aside>
  );
}
