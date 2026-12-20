import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { Resource } from '@opentelemetry/resources';

const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

let sdk: NodeSDK | undefined;

if (endpoint) {
  const tracesUrl = endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/+$/, '')}/v1/traces`;

  sdk = new NodeSDK({
    resource: new Resource({
      'service.name': 'order-api',
      'service.namespace': 'nexus',
      'service.version': process.env.APP_VERSION ?? '0.1.0',
      'deployment.environment': process.env.DEPLOYMENT_ENVIRONMENT ?? 'production',
    }),
    traceExporter: new OTLPTraceExporter({
      url: tracesUrl,
      timeoutMillis: 5000,
    }),
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-fs': { enabled: false },
        '@opentelemetry/instrumentation-dns': { enabled: false },
        '@opentelemetry/instrumentation-net': { enabled: false },
      }),
    ],
  });

  sdk.start();

  process.on('SIGTERM', () => {
    void sdk?.shutdown().catch(() => undefined);
  });
}

export async function shutdownTracing(): Promise<void> {
  if (sdk) {
    await sdk.shutdown().catch(() => undefined);
  }
}
