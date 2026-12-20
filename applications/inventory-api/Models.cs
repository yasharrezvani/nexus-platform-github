namespace InventoryApi;

public sealed record Product(
    Guid Id,
    string Sku,
    string Name,
    string Description,
    string Category,
    decimal Price,
    int Stock,
    int Reserved,
    string Accent,
    string Icon)
{
    public bool InStock => Stock > 0;
}

public sealed record ReserveRequest(Guid OrderId, Guid ProductId, int Quantity);

public sealed record ReleaseRequest(Guid OrderId);

public enum ReserveStatus
{
    Reserved,
    AlreadyReserved,
    NotFound,
    InsufficientStock
}

public sealed record ReserveResult(
    ReserveStatus Status,
    Product? Product,
    int Quantity,
    int Available);
