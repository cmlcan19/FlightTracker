using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using FlightTracker.Producer.Models;

namespace FlightTracker.Producer.Services;

public sealed class OpenSkyClient
{
    // Token 30 dakika geçerli; süresi dolmadan biraz önce yenile.
    private static readonly TimeSpan TokenRefreshMargin = TimeSpan.FromMinutes(1);

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly OpenSkyOptions _options;
    private readonly ILogger<OpenSkyClient> _logger;
    private readonly SemaphoreSlim _tokenLock = new(1, 1);

    private string? _accessToken;
    private DateTimeOffset _accessTokenExpiresAt;

    public OpenSkyClient(
        IHttpClientFactory httpClientFactory,
        OpenSkyOptions options,
        ILogger<OpenSkyClient> logger)
    {
        _httpClientFactory = httpClientFactory;
        _options = options;
        _logger = logger;
    }

    public async Task<List<FlightObservation>> GetFlightsAsync(
        CancellationToken cancellationToken)
    {
        using var response = await SendStatesRequestAsync(cancellationToken);

        if (response.StatusCode == HttpStatusCode.Unauthorized && _options.HasCredentials)
        {
            // Token beklenenden önce geçersiz olmuş olabilir; bir kez yenileyip dene.
            _accessToken = null;
            using var retry = await SendStatesRequestAsync(cancellationToken);
            return await ReadFlightsAsync(retry, cancellationToken);
        }

        return await ReadFlightsAsync(response, cancellationToken);
    }

    private async Task<HttpResponseMessage> SendStatesRequestAsync(
        CancellationToken cancellationToken)
    {
        var client = _httpClientFactory.CreateClient("OpenSky");

        var path = _options.Area is null
            ? "states/all"
            : "states/all?" + _options.Area.ToQuery();

        using var request = new HttpRequestMessage(HttpMethod.Get, path);

        if (_options.HasCredentials)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue(
                "Bearer",
                await GetAccessTokenAsync(cancellationToken));
        }

        _logger.LogInformation("OpenSky isteği gönderiliyor: {Path}", path);

        return await client.SendAsync(request, cancellationToken);
    }

    private async Task<List<FlightObservation>> ReadFlightsAsync(
        HttpResponseMessage response,
        CancellationToken cancellationToken)
    {
        _logger.LogInformation(
            "HTTP durum kodu: {StatusCode} | Kalan kredi: {Remaining}",
            (int)response.StatusCode,
            HeaderValue(response, "X-Rate-Limit-Remaining") ?? "bilinmiyor");

        if (response.StatusCode == HttpStatusCode.TooManyRequests)
        {
            var retryAfter = HeaderValue(response, "X-Rate-Limit-Retry-After-Seconds");

            throw new OpenSkyRateLimitException(
                long.TryParse(retryAfter, NumberStyles.Integer, CultureInfo.InvariantCulture, out var seconds) && seconds > 0
                    ? TimeSpan.FromSeconds(seconds)
                    : null);
        }

        response.EnsureSuccessStatusCode();

        var json = await response.Content.ReadAsStringAsync(
            cancellationToken);

        return Parse(json, _logger);
    }

    public static List<FlightObservation> Parse(string json, ILogger? logger = null)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;

        if (root.TryGetProperty("time", out var time) && time.ValueKind == JsonValueKind.Number)
        {
            logger?.LogInformation(
                "OpenSky yanıt zamanı (UTC): {ResponseTime}",
                DateTimeOffset.FromUnixTimeSeconds(time.GetInt64()));
        }

        var flights = new List<FlightObservation>();

        if (!root.TryGetProperty("states", out var states) ||
            states.ValueKind != JsonValueKind.Array)
        {
            logger?.LogInformation("Yanıtta uçak gözlemi bulunmuyor.");
            return flights;
        }

        foreach (var state in states.EnumerateArray())
        {
            if (state.ValueKind != JsonValueKind.Array || state.GetArrayLength() < 11)
            {
                continue;
            }

            var icao24 = state[0].ValueKind == JsonValueKind.String
                ? state[0].GetString()?.Trim().ToLowerInvariant()
                : null;

            var callsign = state[1].ValueKind == JsonValueKind.String
                ? state[1].GetString()?.Trim()
                : null;

            var longitude = Number(state[5]);
            var latitude = Number(state[6]);

            if (string.IsNullOrWhiteSpace(icao24) ||
                latitude is null or < -90 or > 90 ||
                longitude is null or < -180 or > 180)
            {
                continue;
            }

            flights.Add(new FlightObservation
            {
                Icao24 = icao24,
                Callsign = string.IsNullOrWhiteSpace(callsign) ? null : callsign,
                Latitude = latitude.Value,
                Longitude = longitude.Value,
                PositionUpdatedAtUtc = state[3].ValueKind == JsonValueKind.Number
                    ? DateTimeOffset.FromUnixTimeSeconds(state[3].GetInt64())
                    : null,
                BarometricAltitudeMeters = Number(state[7]),
                GroundSpeedMetersPerSecond = Number(state[9]),
                TrackDegrees = Number(state[10]),
                OnGround = state[8].ValueKind switch
                {
                    JsonValueKind.True => true,
                    JsonValueKind.False => false,
                    _ => null
                }
            });
        }

        logger?.LogInformation(
            "Gelen gözlem: {Total} | Konumlu: {WithPosition}",
            states.GetArrayLength(),
            flights.Count);

        return flights;
    }

    private static double? Number(JsonElement element) =>
        element.ValueKind == JsonValueKind.Number ? element.GetDouble() : null;

    private static string? HeaderValue(HttpResponseMessage response, string name) =>
        response.Headers.TryGetValues(name, out var values) ? values.FirstOrDefault() : null;

    private async Task<string> GetAccessTokenAsync(CancellationToken cancellationToken)
    {
        if (_accessToken is not null && DateTimeOffset.UtcNow < _accessTokenExpiresAt)
        {
            return _accessToken;
        }

        await _tokenLock.WaitAsync(cancellationToken);

        try
        {
            if (_accessToken is not null && DateTimeOffset.UtcNow < _accessTokenExpiresAt)
            {
                return _accessToken;
            }

            var client = _httpClientFactory.CreateClient("OpenSkyAuth");

            using var content = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "client_credentials",
                ["client_id"] = _options.ClientId!,
                ["client_secret"] = _options.ClientSecret!
            });

            using var response = await client.PostAsync(_options.AuthUrl, content, cancellationToken);

            if (!response.IsSuccessStatusCode)
            {
                throw new HttpRequestException(
                    $"OpenSky token alınamadı (HTTP {(int)response.StatusCode}). ClientId/ClientSecret değerlerini kontrol edin.",
                    null,
                    response.StatusCode);
            }

            using var document = JsonDocument.Parse(
                await response.Content.ReadAsStringAsync(cancellationToken));

            var token = document.RootElement.GetProperty("access_token").GetString()
                ?? throw new JsonException("OpenSky token yanıtında access_token yok.");

            var lifetime = document.RootElement.TryGetProperty("expires_in", out var expiresIn) &&
                expiresIn.ValueKind == JsonValueKind.Number
                    ? TimeSpan.FromSeconds(expiresIn.GetInt32())
                    : TimeSpan.FromMinutes(30);

            _accessToken = token;
            _accessTokenExpiresAt = DateTimeOffset.UtcNow + lifetime - TokenRefreshMargin;

            _logger.LogInformation("OpenSky erişim token'ı alındı.");

            return token;
        }
        finally
        {
            _tokenLock.Release();
        }
    }
}
