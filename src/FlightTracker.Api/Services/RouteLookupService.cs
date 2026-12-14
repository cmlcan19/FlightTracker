using System.Net;
using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;

namespace FlightTracker.Api.Services;

public sealed record RouteAirport(string? Name, string? Iata, string? Icao, string? City, string? Country);

public sealed record FlightRoute(string Callsign, RouteAirport? Origin, RouteAirport? Destination);

// Dış rota servisine ulaşılamadığında fırlatılır; endpoint bunu 502'ye çevirir.
public sealed class RouteLookupUnavailableException(string message, Exception? inner = null)
    : Exception(message, inner);

// Çağrı koduna kayıtlı rotayı (kalkış → varış) adsbdb'den sorgular.
// Sonuçlar bellekte tutulur: bulunan rota 1 saat, bulunamayan 15 dakika.
// Hatalar önbelleğe alınmaz; böylece servis düzelince hemen yeniden denenir.
public sealed class RouteLookupService(HttpClient http, IMemoryCache cache, ILogger<RouteLookupService> logger)
{
    public static readonly TimeSpan FoundTtl = TimeSpan.FromHours(1);
    public static readonly TimeSpan NotFoundTtl = TimeSpan.FromMinutes(15);

    private sealed record CacheEntry(FlightRoute? Route);

    public async Task<FlightRoute?> GetAsync(string callsign, CancellationToken token)
    {
        var key = "route:" + callsign;
        if (cache.TryGetValue(key, out CacheEntry? cached) && cached is not null)
            return cached.Route;

        HttpResponseMessage response;
        try
        {
            response = await http.GetAsync("callsign/" + Uri.EscapeDataString(callsign), token);
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException && !token.IsCancellationRequested)
        {
            logger.LogWarning("Route lookup failed ({ErrorType})", error.GetType().Name);
            throw new RouteLookupUnavailableException("Rota servisine ulaşılamadı.", error);
        }

        using (response)
        {
            FlightRoute? route;
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                route = null;
            }
            else if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("Route lookup returned HTTP {StatusCode}", (int)response.StatusCode);
                throw new RouteLookupUnavailableException("Rota servisi hata döndürdü.");
            }
            else
            {
                try
                {
                    route = Parse(callsign, await response.Content.ReadAsStringAsync(token));
                }
                catch (JsonException error)
                {
                    logger.LogWarning("Route lookup returned malformed JSON");
                    throw new RouteLookupUnavailableException("Rota servisinin yanıtı okunamadı.", error);
                }
            }

            cache.Set(key, new CacheEntry(route), new MemoryCacheEntryOptions
            {
                AbsoluteExpirationRelativeToNow = route is null ? NotFoundTtl : FoundTtl,
                Size = 1,
            });
            return route;
        }
    }

    public static FlightRoute? Parse(string callsign, string json)
    {
        using var document = JsonDocument.Parse(json);
        if (!document.RootElement.TryGetProperty("response", out var body)
            || body.ValueKind != JsonValueKind.Object
            || !body.TryGetProperty("flightroute", out var route)
            || route.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        var origin = Airport(route, "origin");
        var destination = Airport(route, "destination");
        return origin is null && destination is null ? null : new FlightRoute(callsign, origin, destination);
    }

    private static RouteAirport? Airport(JsonElement route, string name)
    {
        if (!route.TryGetProperty(name, out var airport) || airport.ValueKind != JsonValueKind.Object)
            return null;

        string? Text(string property) =>
            airport.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String
                ? value.GetString()
                : null;

        return new RouteAirport(Text("name"), Text("iata_code"), Text("icao_code"), Text("municipality"), Text("country_name"));
    }
}
