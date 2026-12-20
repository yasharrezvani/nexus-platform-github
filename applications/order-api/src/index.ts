import { createApp } from './app.js';
import { config } from './config.js';
import { initDb, pool } from './db.js';
import { logger } from './logger.js';
import { redis } from './redis.js';
import { shutdownTracing } from './tracing.js';

async function main(): Promise<void> {
  await initDb();

  const app = createApp();
  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info({ port: config.port, environment: config.environment }, 'order-api listening');
  });

  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'graceful shutdown started');

    const forceExit = setTimeout(() => {
      logger.error('graceful shutdown timed out');
      process.exit(1);
    }, 10_000);
    forceExit.unref();

    server.close(() => {
      void (async () => {
        await Promise.allSettled([pool.end(), redis.quit().catch(() => redis.disconnect()), shutdownTracing()]);
        logger.info('graceful shutdown complete');
        process.exit(0);
      })();
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'unhandled promise rejection');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught exception; exiting');
    process.exit(1);
  });
}

main().catch((error) => {
  logger.fatal({ err: error }, 'order-api failed to start');
  process.exit(1);
});
