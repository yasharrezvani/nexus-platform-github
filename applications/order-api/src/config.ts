export interface AppConfig {
  port: number;
  environment: string;
  db: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  };
  redis: {
    host: string;
    port: number;
    password: string;
  };
  inventoryApiUrl: string;
  otlpEndpoint: string;
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config: AppConfig = {
  port: int(process.env.PORT, 4001),
  environment: process.env.DEPLOYMENT_ENVIRONMENT ?? 'production',
  db: {
    host: process.env.DB_HOST ?? 'localhost',
    port: int(process.env.DB_PORT, 5432),
    database: process.env.DB_NAME ?? 'nexus',
    user: process.env.DB_USER ?? 'nexus',
    password: process.env.DB_PASSWORD ?? 'nexus',
  },
  redis: {
    host: process.env.REDIS_HOST ?? 'localhost',
    port: int(process.env.REDIS_PORT, 6379),
    password: process.env.REDIS_PASSWORD ?? '',
  },
  inventoryApiUrl: (process.env.INVENTORY_API_URL ?? 'http://localhost:8080').replace(/\/+$/, ''),
  otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '',
};
