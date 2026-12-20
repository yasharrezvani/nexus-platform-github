using System.Diagnostics;
using Npgsql;

namespace InventoryApi;

public sealed class Database
{
    private readonly string _connectionString;
    private readonly ILogger<Database> _logger;

    private static readonly (Guid Id, string Sku, string Name, string Description, string Category, decimal Price, int Stock, string Accent, string Icon)[] SeedProducts =
    {
        (Guid.Parse("11111111-1111-4111-8111-111111111101"), "NX-LMP-001", "Aurora Arc Lamp",
            "A dimmable, ambient desk lamp with a hand-anodized aluminum arc and warm-to-cool spectrum.",
            "Workspace", 189.00m, 28, "lime", "lamp"),
        (Guid.Parse("11111111-1111-4111-8111-111111111102"), "NX-KEY-002", "Flux 75 Mechanical Keyboard",
            "A gasket-mounted 75% keyboard with hot-swappable tactile switches and south-facing RGB.",
            "Workspace", 149.00m, 42, "teal", "keyboard"),
        (Guid.Parse("11111111-1111-4111-8111-111111111103"), "NX-AUD-003", "Orbit ANC Headphones",
            "Adaptive noise cancellation, 40-hour battery, and spatial audio in a featherweight frame.",
            "Audio", 279.00m, 18, "violet", "headphones"),
        (Guid.Parse("11111111-1111-4111-8111-111111111104"), "NX-AUD-004", "Halo Mini Speaker",
            "Room-filling 360° sound with a machined aluminum body and multi-room pairing.",
            "Audio", 119.00m, 35, "orange", "speaker"),
        (Guid.Parse("11111111-1111-4111-8111-111111111105"), "NX-WCH-005", "Pulse Titanium Watch",
            "A sapphire-glass fitness watch with 14-day battery, dual-band GPS, and recovery insights.",
            "Wearables", 329.00m, 12, "sky", "watch"),
        (Guid.Parse("11111111-1111-4111-8111-111111111106"), "NX-MUG-006", "Nimbus Travel Mug",
            "Vacuum-insulated, leak-proof 16oz mug with a ceramic-lined interior that keeps coffee hot for 8 hours.",
            "Lifestyle", 49.00m, 64, "rose", "cup"),
    };

    public Database(IConfiguration configuration, ILogger<Database> logger)
    {
        _logger = logger;
        var builder = new NpgsqlConnectionStringBuilder
        {
            Host = Environment.GetEnvironmentVariable("DB_HOST") ?? configuration["DB_HOST"] ?? "postgres",
            Port = int.TryParse(Environment.GetEnvironmentVariable("DB_PORT") ?? configuration["DB_PORT"], out var port) ? port : 5432,
            Database = Environment.GetEnvironmentVariable("DB_NAME") ?? configuration["DB_NAME"] ?? "nexus",
            Username = Environment.GetEnvironmentVariable("DB_USER") ?? configuration["DB_USER"] ?? "nexus",
            Password = Environment.GetEnvironmentVariable("DB_PASSWORD") ?? configuration["DB_PASSWORD"] ?? "nexus",
            MaxPoolSize = 10,
            Timeout = 5,
            CommandTimeout = 10,
            Pooling = true,
        };
        _connectionString = builder.ConnectionString;
    }

    public async Task InitializeAsync(CancellationToken cancellationToken)
    {
        const int maxAttempts = 45;
        for (var attempt = 1; attempt <= maxAttempts; attempt++)
        {
            try
            {
                await using var connection = new NpgsqlConnection(_connectionString);
                await connection.OpenAsync(cancellationToken);

                await using (var schema = new NpgsqlCommand(SchemaSql, connection))
                {
                    await schema.ExecuteNonQueryAsync(cancellationToken);
                }

                foreach (var product in SeedProducts)
                {
                    await using var seed = new NpgsqlCommand(SeedSql, connection);
                    seed.Parameters.AddWithValue("id", product.Id);
                    seed.Parameters.AddWithValue("sku", product.Sku);
                    seed.Parameters.AddWithValue("name", product.Name);
                    seed.Parameters.AddWithValue("description", product.Description);
                    seed.Parameters.AddWithValue("category", product.Category);
                    seed.Parameters.AddWithValue("price", product.Price);
                    seed.Parameters.AddWithValue("stock", product.Stock);
                    seed.Parameters.AddWithValue("accent", product.Accent);
                    seed.Parameters.AddWithValue("icon", product.Icon);
                    await seed.ExecuteNonQueryAsync(cancellationToken);
                }

                _logger.LogInformation("Inventory schema ready with {ProductCount} seeded products", SeedProducts.Length);
                return;
            }
            catch (Exception ex) when (attempt < maxAttempts && ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Database not ready (attempt {Attempt}/{MaxAttempts}); retrying in 2s", attempt, maxAttempts);
                await Task.Delay(TimeSpan.FromSeconds(2), cancellationToken);
            }
        }
    }

    public async Task<bool> PingAsync(CancellationToken cancellationToken)
    {
        try
        {
            await using var connection = new NpgsqlConnection(_connectionString);
            await connection.OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand("SELECT 1", connection);
            await command.ExecuteScalarAsync(cancellationToken);
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Readiness ping failed");
            return false;
        }
    }

    public async Task<List<Product>> GetProductsAsync(CancellationToken cancellationToken)
    {
        var products = new List<Product>();
        await using var connection = new NpgsqlConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            """
            SELECT id, sku, name, description, category, price, stock, reserved, accent, icon
            FROM products
            ORDER BY sku
            """, connection);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            products.Add(ReadProduct(reader));
        }
        return products;
    }

    public async Task<ReserveResult> ReserveAsync(Guid orderId, Guid productId, int quantity, CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

        try
        {
            // Idempotency: replaying the same reservation returns the original outcome.
            await using (var existing = new NpgsqlCommand(
                """
                SELECT r.product_id, r.quantity, r.status, p.id, p.sku, p.name, p.description, p.category, p.price, p.stock, p.reserved, p.accent, p.icon
                FROM inventory_reservations r
                JOIN products p ON p.id = r.product_id
                WHERE r.order_id = @orderId
                FOR UPDATE OF r
                """, connection, transaction))
            {
                existing.Parameters.AddWithValue("orderId", orderId);
                await using var reader = await existing.ExecuteReaderAsync(cancellationToken);
                if (await reader.ReadAsync(cancellationToken))
                {
                    var existingProduct = ReadProduct(reader, offset: 3);
                    var status = reader.GetString(2) == "RESERVED" ? ReserveStatus.AlreadyReserved : ReserveStatus.Reserved;
                    var existingQuantity = reader.GetInt32(1);
                    await reader.CloseAsync();
                    await transaction.CommitAsync(cancellationToken);
                    return new ReserveResult(status, existingProduct, existingQuantity, existingProduct.Stock);
                }
            }

            Product product;
            await using (var select = new NpgsqlCommand(
                """
                SELECT id, sku, name, description, category, price, stock, reserved, accent, icon
                FROM products
                WHERE id = @productId
                FOR UPDATE
                """, connection, transaction))
            {
                select.Parameters.AddWithValue("productId", productId);
                await using var reader = await select.ExecuteReaderAsync(cancellationToken);
                if (!await reader.ReadAsync(cancellationToken))
                {
                    await reader.CloseAsync();
                    await transaction.RollbackAsync(cancellationToken);
                    return new ReserveResult(ReserveStatus.NotFound, null, 0, 0);
                }
                product = ReadProduct(reader);
            }

            if (product.Stock < quantity)
            {
                await transaction.RollbackAsync(cancellationToken);
                return new ReserveResult(ReserveStatus.InsufficientStock, product, 0, product.Stock);
            }

            Product updated;
            await using (var update = new NpgsqlCommand(
                """
                UPDATE products
                SET stock = stock - @quantity, reserved = reserved + @quantity
                WHERE id = @productId
                RETURNING id, sku, name, description, category, price, stock, reserved, accent, icon
                """, connection, transaction))
            {
                update.Parameters.AddWithValue("productId", productId);
                update.Parameters.AddWithValue("quantity", quantity);
                await using var reader = await update.ExecuteReaderAsync(cancellationToken);
                await reader.ReadAsync(cancellationToken);
                updated = ReadProduct(reader);
            }

            await using (var insert = new NpgsqlCommand(
                """
                INSERT INTO inventory_reservations (order_id, product_id, quantity, status)
                VALUES (@orderId, @productId, @quantity, 'RESERVED')
                """, connection, transaction))
            {
                insert.Parameters.AddWithValue("orderId", orderId);
                insert.Parameters.AddWithValue("productId", productId);
                insert.Parameters.AddWithValue("quantity", quantity);
                await insert.ExecuteNonQueryAsync(cancellationToken);
            }

            await transaction.CommitAsync(cancellationToken);
            return new ReserveResult(ReserveStatus.Reserved, updated, quantity, updated.Stock);
        }
        catch
        {
            await transaction.RollbackAsync(cancellationToken);
            throw;
        }
    }

    public async Task<(bool Released, Product? Product)> ReleaseAsync(Guid orderId, CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

        try
        {
            Guid productId;
            int quantity;
            string status;
            await using (var select = new NpgsqlCommand(
                """
                SELECT product_id, quantity, status
                FROM inventory_reservations
                WHERE order_id = @orderId
                FOR UPDATE
                """, connection, transaction))
            {
                select.Parameters.AddWithValue("orderId", orderId);
                await using var reader = await select.ExecuteReaderAsync(cancellationToken);
                if (!await reader.ReadAsync(cancellationToken))
                {
                    await reader.CloseAsync();
                    await transaction.CommitAsync(cancellationToken);
                    return (false, null);
                }
                productId = reader.GetGuid(0);
                quantity = reader.GetInt32(1);
                status = reader.GetString(2);
            }

            if (status == "RELEASED")
            {
                await transaction.CommitAsync(cancellationToken);
                return (true, null);
            }

            Product product;
            await using (var update = new NpgsqlCommand(
                """
                UPDATE products
                SET stock = stock + @quantity, reserved = GREATEST(reserved - @quantity, 0)
                WHERE id = @productId
                RETURNING id, sku, name, description, category, price, stock, reserved, accent, icon
                """, connection, transaction))
            {
                update.Parameters.AddWithValue("productId", productId);
                update.Parameters.AddWithValue("quantity", quantity);
                await using var reader = await update.ExecuteReaderAsync(cancellationToken);
                await reader.ReadAsync(cancellationToken);
                product = ReadProduct(reader);
            }

            await using (var mark = new NpgsqlCommand(
                "UPDATE inventory_reservations SET status = 'RELEASED', updated_at = now() WHERE order_id = @orderId",
                connection, transaction))
            {
                mark.Parameters.AddWithValue("orderId", orderId);
                await mark.ExecuteNonQueryAsync(cancellationToken);
            }

            await transaction.CommitAsync(cancellationToken);
            return (true, product);
        }
        catch
        {
            await transaction.RollbackAsync(cancellationToken);
            throw;
        }
    }

    private static Product ReadProduct(NpgsqlDataReader reader, int offset = 0) => new(
        reader.GetGuid(offset + 0),
        reader.GetString(offset + 1),
        reader.GetString(offset + 2),
        reader.GetString(offset + 3),
        reader.GetString(offset + 4),
        reader.GetDecimal(offset + 5),
        reader.GetInt32(offset + 6),
        reader.GetInt32(offset + 7),
        reader.GetString(offset + 8),
        reader.GetString(offset + 9));

    private const string SchemaSql =
        """
        CREATE TABLE IF NOT EXISTS products (
            id uuid PRIMARY KEY,
            sku text NOT NULL UNIQUE,
            name text NOT NULL,
            description text NOT NULL,
            category text NOT NULL,
            price numeric(10,2) NOT NULL CHECK (price > 0),
            stock integer NOT NULL CHECK (stock >= 0),
            reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
            accent text NOT NULL DEFAULT 'lime',
            icon text NOT NULL DEFAULT 'package',
            created_at timestamptz NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS inventory_reservations (
            order_id uuid PRIMARY KEY,
            product_id uuid NOT NULL REFERENCES products(id),
            quantity integer NOT NULL CHECK (quantity > 0),
            status text NOT NULL DEFAULT 'RESERVED',
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        );
        """;

    private const string SeedSql =
        """
        INSERT INTO products (id, sku, name, description, category, price, stock, reserved, accent, icon)
        VALUES (@id, @sku, @name, @description, @category, @price, @stock, 0, @accent, @icon)
        ON CONFLICT (id) DO NOTHING;
        """;
}
