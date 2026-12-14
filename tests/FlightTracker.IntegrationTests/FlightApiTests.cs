using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace FlightTracker.IntegrationTests;

[Collection(ApiCollection.Name)]
public sealed class FlightApiTests(ApiFactory factory)
{
    private readonly HttpClient _client = factory.CreateClient();

    private async Task<JsonElement> GetJsonAsync(string url)
    {
        using var response = await _client.GetAsync(url);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private async Task<JsonElement> PostJsonAsync(string url, object body)
    {
        using var response = await _client.PostAsJsonAsync(url, body);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static string[] Icaos(JsonElement array) =>
        array.EnumerateArray().Select(item => item.GetProperty("icao24").GetString()!).ToArray();

    [Fact]
    public async Task Healthz_ReturnsOk()
    {
        var health = await GetJsonAsync("healthz");
        Assert.Equal("ok", health.GetProperty("status").GetString());
    }

    [Fact]
    public async Task Readyz_ReturnsReady_WhenDatabaseIsReachable()
    {
        var ready = await GetJsonAsync("readyz");
        Assert.Equal("ready", ready.GetProperty("status").GetString());
    }

    [Fact]
    public async Task Latest_ReturnsOneRowPerAircraft_WithValidCoordinates()
    {
        var flights = await GetJsonAsync("api/flights/latest");

        var ids = Icaos(flights);
        Assert.Equal(6, ids.Length);
        Assert.Equal(ids.Length, ids.Distinct().Count());

        foreach (var flight in flights.EnumerateArray())
        {
            Assert.InRange(flight.GetProperty("latitude").GetDouble(), -90, 90);
            Assert.InRange(flight.GetProperty("longitude").GetDouble(), -180, 180);
        }

        // c0ffee için yalnızca en yeni (havadaki) kayıt dönmeli.
        var coffee = flights.EnumerateArray().Single(f => f.GetProperty("icao24").GetString() == "c0ffee");
        Assert.False(coffee.GetProperty("onGround").GetBoolean());
    }

    [Fact]
    public async Task LatestOnlyRecent_ExcludesAircraftOlderThanTenMinutes()
    {
        var flights = await GetJsonAsync("api/flights/latest?onlyRecent=true");

        Assert.Equal(["beef01", "beef02", "c0ffee"], Icaos(flights).Order().ToArray());
    }

    [Fact]
    public async Task History_ReturnsNewestFirst_AndSessionOnlyStopsAtGap()
    {
        var all = await GetJsonAsync("api/flights/4BC8CE/history?limit=100");
        Assert.Equal(5, all.GetArrayLength());
        var times = all.EnumerateArray().Select(f => f.GetProperty("positionUpdatedAtUtc").GetDateTimeOffset()).ToArray();
        Assert.Equal(times.OrderDescending(), times);

        var session = await GetJsonAsync("api/flights/4bc8ce/history?sessionOnly=true");
        Assert.Equal(2, session.GetArrayLength());
    }

    [Fact]
    public async Task Sessions_SplitOnGapAndOnCallsignChange()
    {
        var pgt = await GetJsonAsync("api/flights/4bc8ce/sessions?limit=500");
        Assert.Equal([2, 3], pgt.EnumerateArray().Select(s => s.GetProperty("observationCount").GetInt32()).ToArray());
        Assert.All(pgt.EnumerateArray(), s => Assert.Equal("PGT123", s.GetProperty("callsign").GetString()));

        var thy = await GetJsonAsync("api/flights/abc123/sessions");
        Assert.Equal(["THY5", "THY4"], thy.EnumerateArray().Select(s => s.GetProperty("callsign").GetString()!).ToArray());
    }

    [Fact]
    public async Task Sessions_BeforeUtc_ReadsBackwardsFromThatTime()
    {
        var sessions = await GetJsonAsync("api/flights/4bc8ce/sessions?beforeUtc=2026-10-14T11%3A00%3A00Z");

        var only = Assert.Single(sessions.EnumerateArray());
        Assert.Equal(3, only.GetProperty("observationCount").GetInt32());
    }

    [Fact]
    public async Task Archive_ReturnsLatestObservationPerAircraftInWindow()
    {
        var flights = await GetJsonAsync(
            "api/flights/archive?fromUtc=2026-10-13T21%3A00%3A00Z&toUtc=2026-10-14T21%3A00%3A00Z&limit=1000");

        Assert.Equal(["4bc8ce", "abc123"], Icaos(flights));
        Assert.Equal(new DateTimeOffset(2026, 10, 14, 12, 5, 0, TimeSpan.Zero),
            flights[0].GetProperty("positionUpdatedAtUtc").GetDateTimeOffset());
    }

    [Fact]
    public async Task CurrentStatistics_CountsLatestStatePerRecentAircraft()
    {
        var stats = await GetJsonAsync("api/flights/statistics/current");

        Assert.Equal(3, stats.GetProperty("total").GetInt64());
        Assert.Equal(1, stats.GetProperty("airborne").GetInt64());
        Assert.Equal(1, stats.GetProperty("onGround").GetInt64());
        Assert.Equal(1, stats.GetProperty("unknown").GetInt64());
        Assert.NotEqual(JsonValueKind.Null, stats.GetProperty("lastObservationUtc").ValueKind);
    }

    [Theory]
    [InlineData("THY1", 1)]
    [InlineData("thy1", 1)]
    [InlineData("OLD1", 0)]
    public async Task ByCallsign_NormalizesAndOnlyReturnsRecentAircraft(string callsign, int expected)
    {
        var flights = await GetJsonAsync($"api/flights/by-callsign/{callsign}");
        Assert.Equal(expected, flights.GetArrayLength());
    }

    [Fact]
    public async Task Samples_ReturnsOnlyStoredTimestamps()
    {
        var first = TestData.PgtFirst.ToUnixTimeMilliseconds();
        var samples = await PostJsonAsync("api/flights/4bc8ce/samples",
            new[] { first, first + 300_000, first + 1 });

        Assert.Equal(2, samples.GetArrayLength());
    }

    [Fact]
    public async Task IstanbulStatistics_CountsOnlyAirborneRouteMatches()
    {
        var stats = await PostJsonAsync("api/flights/statistics/istanbul", new
        {
            istArrivals = new[] { "THY1" },
            istDepartures = Array.Empty<string>(),
            sawArrivals = Array.Empty<string>(),
            sawDepartures = new[] { "SXS2" },
        });

        Assert.Equal(1, stats.GetProperty("istArrivals").GetInt64());
        Assert.Equal(0, stats.GetProperty("sawDepartures").GetInt64());
        Assert.Equal(1, stats.GetProperty("total").GetInt64());
    }

    [Fact]
    public async Task RangeStatistics_SeparatesObservationsAircraftCallsignsAndSessions()
    {
        var stats = await PostJsonAsync("api/flights/statistics/range",
            new { from = TestData.HistoricalDay, to = TestData.HistoricalDay, includeHistory = true });

        Assert.Equal(8, stats.GetProperty("observations").GetInt64());
        Assert.Equal(2, stats.GetProperty("uniqueAircraft").GetInt64());
        Assert.Equal(3, stats.GetProperty("uniqueCallsigns").GetInt64());
        Assert.Equal(4, stats.GetProperty("estimatedSessions").GetInt64());
        Assert.Equal(8, stats.GetProperty("history").GetArrayLength());
    }

    [Fact]
    public async Task RangeStatistics_FiltersByCallsignAndRoute()
    {
        var byCallsign = await PostJsonAsync("api/flights/statistics/range",
            new { from = TestData.HistoricalDay, to = TestData.HistoricalDay, callsign = "thy4" });
        Assert.Equal(2, byCallsign.GetProperty("observations").GetInt64());
        Assert.Equal(1, byCallsign.GetProperty("estimatedSessions").GetInt64());

        var byRoute = await PostJsonAsync("api/flights/statistics/range",
            new { from = TestData.HistoricalDay, to = TestData.HistoricalDay, routeCallsigns = new[] { "PGT123" } });
        Assert.Equal(5, byRoute.GetProperty("observations").GetInt64());
        Assert.Equal(2, byRoute.GetProperty("estimatedSessions").GetInt64());
    }

    [Fact]
    public async Task Compare_ReturnsBothPeriods_AndEmptyRouteListMatchesNothing()
    {
        var result = await PostJsonAsync("api/flights/statistics/compare", new
        {
            first = new { from = TestData.HistoricalDay, to = TestData.HistoricalDay },
            second = new { from = TestData.HistoricalDay, to = TestData.HistoricalDay, routeCallsigns = Array.Empty<string>() },
        });

        Assert.Equal(8, result.GetProperty("first").GetProperty("observations").GetInt64());
        var second = result.GetProperty("second");
        Assert.Equal(0, second.GetProperty("observations").GetInt64());
        Assert.Equal(JsonValueKind.Null, second.GetProperty("lastObservationUtc").ValueKind);
    }
}
