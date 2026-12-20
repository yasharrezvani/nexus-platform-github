import { motion } from 'framer-motion';
import { Activity, Boxes, CheckCircle2, Radio } from 'lucide-react';

const float = (delay: number, distance = 9, duration = 5) => ({
  animate: { y: [0, -distance, 0] },
  transition: { duration, repeat: Infinity, ease: 'easeInOut' as const, delay },
});

export function HeroVisual() {
  return (
    <div className="hero-visual" aria-hidden="true">
      <div className="pulse-core">
        <div className="orbit orbit-one">
          <span className="orbit-node" />
        </div>
        <div className="orbit orbit-two">
          <span className="orbit-node orbit-node-alt" />
        </div>
        <div className="orbit orbit-three">
          <span className="orbit-node orbit-node-warm" />
        </div>
        <div className="core-glow" />
        <div className="core-mark">N</div>
        <div className="core-label">
          <Radio size={12} />
          LIVE
        </div>
      </div>

      <motion.div className="float-chip chip-orders" {...float(0.2, 10, 5.4)}>
        <span className="chip-icon chip-icon-lime">
          <CheckCircle2 size={16} />
        </span>
        <span>
          <small>Order confirmed</small>
          <strong>$447.00</strong>
        </span>
      </motion.div>

      <motion.div className="float-chip chip-trace" {...float(1.1, 8, 6.2)}>
        <span className="chip-icon chip-icon-teal">
          <Activity size={16} />
        </span>
        <span>
          <small>Trace sampled</small>
          <strong>12 spans · 84ms</strong>
        </span>
      </motion.div>

      <motion.div className="float-chip chip-stock" {...float(0.7, 11, 5.8)}>
        <span className="chip-icon chip-icon-violet">
          <Boxes size={16} />
        </span>
        <span>
          <small>Inventory reserved</small>
          <strong>Aurora Arc Lamp</strong>
        </span>
      </motion.div>

      <div className="hero-grid-glow" />
    </div>
  );
}
