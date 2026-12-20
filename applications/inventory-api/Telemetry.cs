using System.Diagnostics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;
using Prometheus;

namespace InventoryApi;

public static class Telemetry
{
    public static readonly Counter Reservations = Metrics.CreateCounter(
        "nexus_inventory_reservations_total",
        "Inventory reservation attempts handled by inventory-api.",
        new CounterConfiguration { LabelNames = new[] { "result" } });

    public static readonly Histogram ReservationDuration = Metrics.CreateHistogram(
        "nexus_inventory_reservation_duration_seconds",
        "Latency of inventory reservation transactions.",
        new HistogramConfiguration
        {
            Buckets = Histogram.ExponentialBuckets(0.002, 2, 12),
            LabelNames = new[] { "result" },
        });

    public static readonly Gauge AvailableUnits = Metrics.CreateGauge(
        "nexus_inventory_available_units",
        "Available units per product.",
        new GaugeConfiguration { LabelNames = new[] { "product", "sku" } });

    public static void Configure(IServiceCollection services)
    {
        var endpoint = Environment.GetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT");
        var environment = Environment.GetEnvironmentVariable("DEPLOYMENT_ENVIRONMENT") ?? "production";

        services.AddOpenTelemetry()
            .WithTracing(tracing =>
            {
                tracing
                    .SetResourceBuilder(ResourceBuilder.CreateDefault()
                        .AddService("inventory-api")
                        .AddAttributes(new[]
                        {
                            new KeyValuePair<string, object>("deployment.environment", environment),
                            new KeyValuePair<string, object>("service.namespace", "nexus"),
                        }))
                    .AddAspNetCoreInstrumentation(options =>
                    {
                        options.Filter = context =>
                            !context.Request.Path.StartsWithSegments("/metrics") &&
                            !context.Request.Path.StartsWithSegments("/health");
                        options.RecordException = true;
                    })
                    .AddHttpClientInstrumentation();

                if (!string.IsNullOrWhiteSpace(endpoint))
                {
                    tracing.AddOtlpExporter();
                }
            });
    }
}
