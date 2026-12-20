import pino from 'pino';
import { trace } from '@opentelemetry/api';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: {
    service: 'notification-worker',
    environment: process.env.DEPLOYMENT_ENVIRONMENT ?? 'production',
    version: process.env.APP_VERSION ?? '0.1.0',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  mixin() {
    const span = trace.getActiveSpan();
    if (!span) return {};
    const context = span.spanContext();
    return { trace_id: context.traceId, span_id: context.spanId };
  },
});
