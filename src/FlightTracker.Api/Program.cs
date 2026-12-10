using System.Text.RegularExpressions;
using FlightTracker.Api.Hubs;
using FlightTracker.Api.Models;
using FlightTracker.Api.Services;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);

var connectionString =
    builder.Configuration.GetConnectionString("Postgres");

if (string.IsNullOrWhiteSpace(connectionString))
{
    throw new InvalidOperationException(
        "Postgres bağlantı ayarı bulunamadı.");
}

var postgres = new NpgsqlConnectionStringBuilder(connectionString) { Timeout = 5, CommandTimeout = 12 };
builder.Services.AddSingleton<NpgsqlDataSource>(_ =>
    NpgsqlDataSource.Create(postgres.ConnectionString));

builder.Services.AddSingleton<FlightQueryRepository>();

builder.Services.AddSignalR();
builder.Services.AddHostedService<LiveFlightConsumer>();

var app = builder.Build();

app.MapHub<FlightsHub>("/hubs/flights");

// Kubernetes/Compose sağlık kontrolü için hafif uç nokta.
app.MapGet("/healthz", () => Results.Ok(new { status = "ok" }));


app.MapGet("/api/flights/latest", async (
    bool? onlyRecent,
    FlightQueryRepository repository,
    CancellationToken cancellationToken) =>
{
    var flights = await repository.GetLatestAsync(
        onlyRecent ?? false,
        cancellationToken);

    return Results.Ok(flights);
});



app.MapGet("/api/flights/{icao24}/history", async (
    string icao24,
    int? limit,
    bool? sessionOnly,
    FlightQueryRepository repository,
    CancellationToken cancellationToken) =>
{
    if (!Regex.IsMatch(icao24, @"\A[0-9a-fA-F]{6}\z"))
    {
        return Results.BadRequest(new
        {
            error = "Uçak kimliği 6 hexadecimal karakter olmalıdır."
        });
    }

    var recordLimit = limit ?? 100;

    if (recordLimit < 1 || recordLimit > 1000)
    {
        return Results.BadRequest(new
        {
            error = "limit değeri 1 ile 1000 arasında olmalıdır."
        });
    }

    var flights = await repository.GetHistoryAsync(
        icao24.ToLowerInvariant(),
        recordLimit,
        sessionOnly ?? false,
        cancellationToken);

    return Results.Ok(flights);
});

app.MapGet("/api/flights/{icao24}/sessions", async (
    string icao24,
    int? limit,
    DateTimeOffset? beforeUtc,
    FlightQueryRepository repository,
    CancellationToken cancellationToken) =>
{
    if (!Regex.IsMatch(icao24, @"\A[0-9a-fA-F]{6}\z"))
    {
        return Results.BadRequest(new
        {
            error = "Gecersiz ICAO24 kodu."
        });
    }

    var recordLimit = limit ?? 500;

    if (recordLimit < 1 || recordLimit > 1000)
    {
        return Results.BadRequest(new
        {
            error = "Limit 1 ile 1000 arasinda olmalidir."
        });
    }

    var sessions = await repository.GetSessionsAsync(
        icao24.ToLowerInvariant(),
        recordLimit,
        cancellationToken,
        beforeUtc);

    return Results.Ok(sessions);
});


app.MapGet("/api/flights/archive", async (
    DateTimeOffset? fromUtc,
    DateTimeOffset? toUtc,
    int? limit,
    FlightQueryRepository repository,
    CancellationToken cancellationToken) =>
{
    if (!fromUtc.HasValue || !toUtc.HasValue)
    {
        return Results.BadRequest(new
        {
            error = "fromUtc ve toUtc zorunludur."
        });
    }

    var start = fromUtc.Value.ToUniversalTime();
    var end = toUtc.Value.ToUniversalTime();

    if (start >= end)
    {
        return Results.BadRequest(new
        {
            error = "Baslangic tarihi bitisten once olmalidir."
        });
    }

    if (end - start > TimeSpan.FromDays(7))
    {
        return Results.BadRequest(new
        {
            error = "En fazla 7 gunluk aralik sorgulanabilir."
        });
    }

    var recordLimit = limit ?? 500;

    if (recordLimit < 1 || recordLimit > 1000)
    {
        return Results.BadRequest(new
        {
            error = "Limit 1 ile 1000 arasinda olmalidir."
        });
    }

    var flights = await repository.GetArchiveAsync(
        start,
        end,
        recordLimit,
        cancellationToken);

    return Results.Ok(flights);
});

app.MapGet("/api/flights/statistics/current", async (
    FlightQueryRepository repository, HttpContext context, CancellationToken token) =>
    await QueryAsync(() => repository.GetCurrentStatisticsAsync(token), context, token));

app.MapGet("/api/flights/by-callsign/{callsign}", async (
    string callsign, FlightQueryRepository repository, HttpContext context, CancellationToken token) =>
{
    var code = callsign.Trim().ToUpperInvariant();
    if (!Regex.IsMatch(code, @"\A[A-Z0-9]{1,8}\z"))
        return Results.BadRequest(new { error = "Geçersiz çağrı kodu." });
    return await QueryAsync(() => repository.GetCurrentByCallsignAsync(code, token), context, token);
});

app.MapPost("/api/flights/{icao24}/samples", async (
    string icao24, long[] times, FlightQueryRepository repository, HttpContext context, CancellationToken token) =>
{
    if (!Regex.IsMatch(icao24, @"\A[0-9a-fA-F]{6}\z") || times.Length is < 1 or > 20 ||
        times.Any(time => time < 0 || time > 253402300799999))
        return Results.BadRequest(new { error = "Geçersiz ICAO24 veya gözlem zamanları." });

    return await QueryAsync(() => repository.GetSamplesAsync(
        icao24.ToLowerInvariant(), times.Distinct().Select(DateTimeOffset.FromUnixTimeMilliseconds).ToArray(), token),
        context, token);
});

app.MapPost("/api/flights/statistics/istanbul", async (
    IstanbulRouteRequest routes, FlightQueryRepository repository, HttpContext context, CancellationToken token) =>
{
    if (!new[] { routes.IstArrivals, routes.IstDepartures, routes.SawArrivals, routes.SawDepartures }.All(FlightRange.ValidRouteCodes))
        return Results.BadRequest(new { error = "Geçersiz İstanbul rota çağrı kodları." });

    return await QueryAsync(() => repository.GetIstanbulStatisticsAsync(routes, token), context, token);
});

app.MapPost("/api/flights/statistics/range", async (
    FlightRangeRequest request, FlightQueryRepository repository, HttpContext context, CancellationToken token) =>
{
    var range = FlightRange.Parse(request);
    if (range is null)
        return InvalidRange();
    using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
    deadline.CancelAfter(TimeSpan.FromSeconds(18));
    return await QueryAsync(() => repository.GetRangeStatisticsAsync(range, deadline.Token), context, deadline.Token);
});

app.MapPost("/api/flights/statistics/compare", async (
    FlightComparisonRequest request, FlightQueryRepository repository, HttpContext context, CancellationToken token) =>
{
    var firstRange = FlightRange.Parse(request.First);
    var secondRange = FlightRange.Parse(request.Second);
    if (firstRange is null || secondRange is null)
        return InvalidRange();

    using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
    deadline.CancelAfter(TimeSpan.FromSeconds(28));
    return await QueryAsync(async () =>
    {
        var first = await repository.GetRangeStatisticsAsync(firstRange with { IncludeHistory = false }, deadline.Token);
        var second = await repository.GetRangeStatisticsAsync(secondRange with { IncludeHistory = false }, deadline.Token);
        return new { first, second };
    }, context, deadline.Token);
});

app.Run();

static IResult InvalidRange() => Results.BadRequest(new
{
    error = "Türkiye saatine göre yyyy-MM-dd biçiminde en fazla 31 günlük tarih aralığı ve geçerli uçuş filtreleri girin."
});

static async Task<IResult> QueryAsync<T>(Func<Task<T>> query, HttpContext context, CancellationToken token)
{
    var logger = context.RequestServices.GetRequiredService<ILogger<FlightQueryRepository>>();
    for (var attempt = 0; ; attempt++)
    {
        try
        {
            return Results.Ok(await query());
        }
        catch (NpgsqlException error) when (
            attempt == 0 && !token.IsCancellationRequested && error.SqlState?.StartsWith("08", StringComparison.Ordinal) == true)
        {
            logger.LogWarning("Retrying flight query after database connection failure ({SqlState})", error.SqlState);
        }
        catch (NpgsqlException error)
        {
            logger.LogWarning("Flight query failed ({ErrorType}, {SqlState})", error.GetType().Name, error.SqlState);
            return Results.Problem("Uçuş verisine geçici olarak erişilemiyor.", statusCode: 503);
        }
        catch (OperationCanceledException) when (!context.RequestAborted.IsCancellationRequested)
        {
            logger.LogWarning("Flight query deadline exceeded.");
            return Results.Problem("Uçuş sorgusu zaman aşımına uğradı.", statusCode: 504);
        }
    }
}
