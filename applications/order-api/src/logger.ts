import pino from 'pino';
import { trace } from '@opentelemetry/api';
import { config } from './config.js';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: {
    service: 'order-api',
    environment: config.environment,
    version: process.env.APP_VERSION ?? '0.1.0',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', 'password', '*.password'],
    censor: '[redacted]',
  },
  mixin() {
    const span = trace.getActiveSpan();
    if (!span) return {};
    const context = span.spanContext();
    return { trace_id: context.traceId, span_id: context.spanId };
  },
});
