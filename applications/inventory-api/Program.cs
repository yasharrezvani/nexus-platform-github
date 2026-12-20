using System.Diagnostics;
using System.Text.Json;
using InventoryApi;
using Microsoft.Extensions.Logging.Console;
using Prometheus;

var builder = WebApplication.CreateBuilder(args);

builder.Logging.ClearProviders();
builder.Logging.AddJsonConsole(options =>
{
    options.IncludeScopes = true;
    options.TimestampFormat = "yyyy-MM-ddTHH:mm:ss.fffZ";
    options.UseUtcTimestamp = true;
    options.JsonWriterOptions = new JsonWriterOptions { Indented = false };
});

builder.Services.AddSingleton<Database>();
Telemetry.Configure(builder.Services);

var app = builder.Build();
var log = app.Logger;

app.UseHttpMetrics();

// Liveness: process is running. Readiness: database is reachable.
app.MapGet("/health/live", () => Results.Ok(new { status = "ok", service = "inventory-api", timestamp = DateTimeOffset.UtcNow }));

app.MapGet("/health/ready", async (Database db, CancellationToken ct) =>
{
    var ready = await db.PingAsync(ct);
    return ready
        ? Results.Ok(new { status = "ready", service = "inventory-api", checks = new { postgres = "up" } })
        : Results.Json(new { status = "not_ready", service = "inventory-api", checks = new { postgres = "down" } }, statusCode: 503);
});

app.MapGet("/api/inventory", async (Database db, CancellationToken ct) =>
{
    var products = await db.GetProductsAsync(ct);
    foreach (var product in products)
    {
        Telemetry.AvailableUnits.WithLabels(product.Name, product.Sku).Set(product.Stock);
    }
    return Results.Ok(new
    {
        items = products,
        count = products.Count,
        generatedAt = DateTimeOffset.UtcNow,
    });
});

app.MapPost("/api/inventory/reserve", async (ReserveRequest? request, Database db, CancellationToken ct) =>
{
    if (request is null || request.OrderId == Guid.Empty || request.ProductId == Guid.Empty || request.Quantity is < 1 or > 10)
    {
        return Results.BadRequest(new { error = "invalid_request", message = "orderId, productId and quantity (1-10) are required." });
    }

    var stopwatch = Stopwatch.StartNew();
    try
    {
        var result = await db.ReserveAsync(request.OrderId, request.ProductId, request.Quantity, ct);
        stopwatch.Stop();
        var label = result.Status switch
        {
            ReserveStatus.Reserved => "reserved",
            ReserveStatus.AlreadyReserved => "idempotent_replay",
            ReserveStatus.NotFound => "not_found",
            ReserveStatus.InsufficientStock => "insufficient_stock",
            _ => "unknown",
        };

        Telemetry.Reservations.WithLabels(label).Inc();
        Telemetry.ReservationDuration.WithLabels(label).Observe(stopwatch.Elapsed.TotalSeconds);

        switch (result.Status)
        {
            case ReserveStatus.Reserved:
            case ReserveStatus.AlreadyReserved:
                log.LogInformation("Reserved {Quantity} unit(s) of {ProductName} for order {OrderId}; remaining stock {RemainingStock}",
                    result.Quantity, result.Product!.Name, request.OrderId, result.Available);
                return Results.Ok(new
                {
                    reserved = true,
                    idempotentReplay = result.Status == ReserveStatus.AlreadyReserved,
                    orderId = request.OrderId,
                    quantity = result.Quantity,
                    remainingStock = result.Available,
                    product = result.Product,
                });

            case ReserveStatus.NotFound:
                log.LogWarning("Reservation rejected: product {ProductId} not found for order {OrderId}", request.ProductId, request.OrderId);
                return Results.NotFound(new { error = "product_not_found", message = "The requested product does not exist." });

            default:
                log.LogWarning("Reservation rejected for order {OrderId}: insufficient stock for {ProductName} (requested {Requested}, available {Available})",
                    request.OrderId, result.Product?.Name, request.Quantity, result.Available);
                return Results.Json(new
                {
                    error = "insufficient_stock",
                    message = $"Only {result.Available} unit(s) available.",
                    available = result.Available,
                    productId = request.ProductId,
                }, statusCode: 409);
        }
    }
    catch (Exception ex) when (ex is not OperationCanceledException)
    {
        stopwatch.Stop();
        Telemetry.Reservations.WithLabels("error").Inc();
        Telemetry.ReservationDuration.WithLabels("error").Observe(stopwatch.Elapsed.TotalSeconds);
        log.LogError(ex, "Reservation failed for order {OrderId}", request.OrderId);
        return Results.Json(new { error = "inventory_unavailable", message = "Could not reserve inventory right now." }, statusCode: 500);
    }
});

app.MapPost("/api/inventory/release", async (ReleaseRequest? request, Database db, CancellationToken ct) =>
{
    if (request is null || request.OrderId == Guid.Empty)
    {
        return Results.BadRequest(new { error = "invalid_request", message = "orderId is required." });
    }

    try
    {
        var (released, product) = await db.ReleaseAsync(request.OrderId, ct);
        if (released && product is not null)
        {
            log.LogInformation("Released reservation for order {OrderId}; {ProductName} stock restored to {Stock}", request.OrderId, product.Name, product.Stock);
        }
        return Results.Ok(new { released, orderId = request.OrderId, product });
    }
    catch (Exception ex) when (ex is not OperationCanceledException)
    {
        log.LogError(ex, "Release failed for order {OrderId}", request.OrderId);
        return Results.Json(new { error = "inventory_unavailable", message = "Could not release inventory right now." }, statusCode: 500);
    }
});

app.MapMetrics("/metrics");

await app.Services.GetRequiredService<Database>().InitializeAsync(CancellationToken.None);
log.LogInformation("inventory-api starting on {Urls}", string.Join(",", app.Urls.Count > 0 ? app.Urls : new[] { "http://0.0.0.0:8080" }));

await app.RunAsync();

public partial class Program;
