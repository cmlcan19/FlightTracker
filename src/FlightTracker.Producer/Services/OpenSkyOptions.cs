using System.Globalization;

namespace FlightTracker.Producer.Services;

public sealed class OpenSkyOptions
{
    public const string AnonymousDailyCreditsNote =
        "Anonim OpenSky kotası günde 400 kredidir; küresel sorgu 4 kredi harcar.";

    public required Uri BaseUrl { get; init; }

    public required Uri AuthUrl { get; init; }

    public string? ClientId { get; init; }

    public string? ClientSecret { get; init; }

    public BoundingBox? Area { get; init; }

    public bool HasCredentials =>
        !string.IsNullOrWhiteSpace(ClientId) &&
        !string.IsNullOrWhiteSpace(ClientSecret);

    public static OpenSkyOptions From(IConfiguration configuration)
    {
        var baseUrl = configuration["OpenSky:BaseUrl"]
            ?? throw new InvalidOperationException(
                "OpenSky:BaseUrl ayarı bulunamadı.");

        var authUrl = configuration["OpenSky:AuthUrl"]
            ?? "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";

        var clientId = configuration["OpenSky:ClientId"];
        var clientSecret = configuration["OpenSky:ClientSecret"];

        if (string.IsNullOrWhiteSpace(clientId) != string.IsNullOrWhiteSpace(clientSecret))
        {
            throw new InvalidOperationException(
                "OpenSky:ClientId ve OpenSky:ClientSecret birlikte verilmelidir.");
        }

        return new OpenSkyOptions
        {
            BaseUrl = new Uri(baseUrl),
            AuthUrl = new Uri(authUrl),
            ClientId = clientId,
            ClientSecret = clientSecret,
            Area = BoundingBox.From(configuration.GetSection("OpenSky:BoundingBox"))
        };
    }
}

// OpenSky sorgu alanı. Alan ne kadar küçükse sorgu o kadar az kredi harcar:
// ≤25 kare derece 1, ≤100 → 2, ≤400 → 3, daha büyük veya küresel → 4 kredi.
public sealed record BoundingBox(double LaMin, double LoMin, double LaMax, double LoMax)
{
    public static BoundingBox? From(IConfigurationSection section)
    {
        if (!section.Exists())
        {
            return null;
        }

        var box = new BoundingBox(
            Read(section, "LaMin"),
            Read(section, "LoMin"),
            Read(section, "LaMax"),
            Read(section, "LoMax"));

        if (box.LaMin is < -90 or > 90 || box.LaMax is < -90 or > 90 ||
            box.LoMin is < -180 or > 180 || box.LoMax is < -180 or > 180 ||
            box.LaMin >= box.LaMax || box.LoMin >= box.LoMax)
        {
            throw new InvalidOperationException(
                "OpenSky:BoundingBox geçerli bir enlem/boylam aralığı olmalıdır.");
        }

        return box;
    }

    public int CreditCost
    {
        get
        {
            var area = (LaMax - LaMin) * (LoMax - LoMin);
            return area switch
            {
                <= 25 => 1,
                <= 100 => 2,
                <= 400 => 3,
                _ => 4
            };
        }
    }

    public string ToQuery() => string.Create(
        CultureInfo.InvariantCulture,
        $"lamin={LaMin}&lomin={LoMin}&lamax={LaMax}&lomax={LoMax}");

    private static double Read(IConfigurationSection section, string key) =>
        double.TryParse(section[key], NumberStyles.Float, CultureInfo.InvariantCulture, out var value)
            ? value
            : throw new InvalidOperationException(
                $"OpenSky:BoundingBox:{key} sayısal bir değer olmalıdır.");
}

public sealed class OpenSkyRateLimitException(TimeSpan? retryAfter)
    : Exception("OpenSky kredi kotası doldu (HTTP 429).")
{
    public TimeSpan? RetryAfter { get; } = retryAfter;
}
