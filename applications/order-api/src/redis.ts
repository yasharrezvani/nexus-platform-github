import { Redis } from 'ioredis';
import { config } from './config.js';
import { logger } from './logger.js';

export const redis = new Redis({
  host: config.redis.host,
  port: config.redis.port,
  password: config.redis.password || undefined,
  maxRetriesPerRequest: 2,
  connectTimeout: 5_000,
  enableReadyCheck: true,
  retryStrategy(times) {
    return Math.min(times * 250, 3_000);
  },
});

redis.on('error', (error) => {
  logger.warn({ err: error }, 'redis connection error');
});

export async function pingRedis(): Promise<boolean> {
  try {
    const result = await redis.ping();
    return result === 'PONG';
  } catch (error) {
    logger.warn({ err: error }, 'redis readiness check failed');
    return false;
  }
}
