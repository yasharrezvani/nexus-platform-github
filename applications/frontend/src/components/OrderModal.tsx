import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUpRight,
  Coffee,
  Headphones,
  Keyboard,
  Lamp,
  Loader2,
  Minus,
  Package,
  Plus,
  ShieldCheck,
  Speaker,
  Watch,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { formatCurrency } from '../format';
import type { Order, Product } from '../types';

const ICONS = {
  lamp: Lamp,
  keyboard: Keyboard,
  headphones: Headphones,
  speaker: Speaker,
  watch: Watch,
  cup: Coffee,
  package: Package,
} as const;

interface OrderModalProps {
  product: Product;
  onClose: () => void;
  onCreated: (order: Order) => void;
}

interface FieldErrors {
  customerName?: string;
  customerEmail?: string;
  quantity?: string;
}

export function OrderModal({ product, onClose, onCreated }: OrderModalProps) {
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const maxQuantity = Math.max(1, Math.min(5, product.stock));

  const Icon = ICONS[product.icon as keyof typeof ICONS] ?? Package;
  const total = useMemo(() => product.price * quantity, [product.price, quantity]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose, submitting]);

  const validate = (): FieldErrors => {
    const errors: FieldErrors = {};
    if (customerName.trim().length < 2) errors.customerName = 'Please enter your full name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) {
      errors.customerEmail = 'Enter a valid email address.';
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) {
      errors.quantity = `Choose between 1 and ${maxQuantity}.`;
    }
    return errors;
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    const errors = validate();
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSubmitting(true);
    try {
      const response = await api.createOrder({
        customerName: customerName.trim(),
        customerEmail: customerEmail.trim(),
        productId: product.id,
        quantity,
      });
      onCreated(response.order);
    } catch (caught) {
      if (caught instanceof ApiError) {
        if (caught.code === 'insufficient_stock') {
          setError(caught.message || 'That item just sold out. Try a smaller quantity.');
        } else {
          setError(caught.message);
        }
        if (caught.details) {
          setFieldErrors({
            customerName: caught.details.customerName?.[0],
            customerEmail: caught.details.customerEmail?.[0],
            quantity: caught.details.quantity?.[0],
          });
        }
      } else {
        setError('Something went wrong while placing your order. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <motion.div
      className="modal-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <motion.div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="order-modal-title"
        initial={{ opacity: 0, y: 28, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 18, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 320, damping: 28 }}
      >
        <button
          type="button"
          className="modal-close"
          onClick={onClose}
          disabled={submitting}
          aria-label="Close order dialog"
        >
          <X size={18} />
        </button>

        <div className={`modal-product accent-${product.accent}`}>
          <div className="modal-product-icon">
            <Icon size={30} strokeWidth={1.6} />
          </div>
          <div>
            <span className="modal-kicker">Reserve this piece</span>
            <h2 id="order-modal-title">{product.name}</h2>
            <p>
              {formatCurrency(product.price, true)} <span>· {product.stock} available</span>
            </p>
          </div>
        </div>

        <form className="order-form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="customerName">Full name</label>
            <input
              id="customerName"
              name="customerName"
              type="text"
              autoComplete="name"
              placeholder="Ada Lovelace"
              value={customerName}
              onChange={(event) => setCustomerName(event.target.value)}
              aria-invalid={Boolean(fieldErrors.customerName)}
              autoFocus
            />
            <AnimatePresence>
              {fieldErrors.customerName && (
                <motion.span
                  className="field-error"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                >
                  {fieldErrors.customerName}
                </motion.span>
              )}
            </AnimatePresence>
          </div>

          <div className="field">
            <label htmlFor="customerEmail">Email for confirmation</label>
            <input
              id="customerEmail"
              name="customerEmail"
              type="email"
              autoComplete="email"
              placeholder="ada@nexus.shop"
              value={customerEmail}
              onChange={(event) => setCustomerEmail(event.target.value)}
              aria-invalid={Boolean(fieldErrors.customerEmail)}
            />
            <AnimatePresence>
              {fieldErrors.customerEmail && (
                <motion.span
                  className="field-error"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                >
                  {fieldErrors.customerEmail}
                </motion.span>
              )}
            </AnimatePresence>
          </div>

          <div className="quantity-row">
            <div className="field">
              <label htmlFor="quantity">Quantity</label>
              <div className="stepper">
                <button
                  type="button"
                  onClick={() => setQuantity((current) => Math.max(1, current - 1))}
                  disabled={quantity <= 1 || submitting}
                  aria-label="Decrease quantity"
                >
                  <Minus size={15} />
                </button>
                <input
                  id="quantity"
                  name="quantity"
                  type="number"
                  min={1}
                  max={maxQuantity}
                  value={quantity}
                  onChange={(event) => {
                    const next = Number.parseInt(event.target.value, 10);
                    setQuantity(Number.isFinite(next) ? Math.min(maxQuantity, Math.max(1, next)) : 1);
                  }}
                  aria-label="Quantity"
                />
                <button
                  type="button"
                  onClick={() => setQuantity((current) => Math.min(maxQuantity, current + 1))}
                  disabled={quantity >= maxQuantity || submitting}
                  aria-label="Increase quantity"
                >
                  <Plus size={15} />
                </button>
              </div>
            </div>
            <div className="order-total">
              <span>Order total</span>
              <strong>{formatCurrency(total, true)}</strong>
            </div>
          </div>

          <AnimatePresence>
            {(error || fieldErrors.quantity) && (
              <motion.div
                className="form-error"
                role="alert"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
              >
                {error ?? fieldErrors.quantity}
              </motion.div>
            )}
          </AnimatePresence>

          <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
            {submitting ? (
              <>
                <Loader2 size={17} className="spin" /> Reserving inventory…
              </>
            ) : (
              <>
                Confirm order · {formatCurrency(total, true)} <ArrowUpRight size={17} />
              </>
            )}
          </button>

          <p className="form-note">
            <ShieldCheck size={14} />
            Stock is reserved atomically. Your confirmation is queued for async delivery.
          </p>
        </form>
      </motion.div>
    </motion.div>
  );
}
