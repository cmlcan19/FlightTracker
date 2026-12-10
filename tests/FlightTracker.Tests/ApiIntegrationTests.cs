using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace FlightTracker.Tests;

public class ApiIntegrationTests
{
    private static readonly HttpClient Client = new()
    {
        BaseAddress = new Uri(Environment.GetEnvironmentVariable("FLIGHT_TEST_API_URL") ?? "http://localhost:5050/"),
        Timeout = TimeSpan.FromSeconds(35)
    };

    [Theory]
    [InlineData("api/flights/latest")]
    [InlineData("api/flights/latest?onlyRecent=true")]
    [InlineData("api/flights/4bc8ce/sessions?limit=500")]
    [InlineData("api/flights/archive?fromUtc=2026-10-13T21%3A00%3A00Z&toUtc=2026-10-14T21%3A00%3A00Z&limit=1000")]
    public async Task Api_Should_Return_Valid_Json_Array(string endpoint)
    {
        using var response = await Client.GetAsync(endpoint);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var content = await response.Content.ReadAsStringAsync();

        using var json = JsonDocument.Parse(content);

        Assert.Equal(JsonValueKind.Array, json.RootElement.ValueKind);
    }

    [Fact]
    public async Task CurrentStatisticsMatchGroundStatusTotals()
    {
        using var result = await Client.GetFromJsonAsync<JsonDocument>("api/flights/statistics/current");
        var totals = result!.RootElement;
        Assert.Equal(totals.GetProperty("total").GetInt64(),
            totals.GetProperty("airborne").GetInt64() +
            totals.GetProperty("onGround").GetInt64() +
            totals.GetProperty("unknown").GetInt64());
    }

    [Fact]
    public async Task HistoricalStatisticsSeparateCountsAndLimitSamples()
    {
        using var response = await Client.PostAsJsonAsync("api/flights/statistics/range",
            new { from = "2026-10-14", to = "2026-10-14", includeHistory = true });
        response.EnsureSuccessStatusCode();
        using var result = await response.Content.ReadFromJsonAsync<JsonDocument>();
        var data = result!.RootElement;
        var observations = data.GetProperty("observations").GetInt64();
        var aircraft = data.GetProperty("uniqueAircraft").GetInt64();
        var callsigns = data.GetProperty("uniqueCallsigns").GetInt64();
        var sessions = data.GetProperty("estimatedSessions").GetInt64();
        Assert.InRange(sessions, aircraft, observations);
        Assert.InRange(callsigns, 0, observations);
        Assert.Equal((int)Math.Min(observations, 10), data.GetProperty("history").GetArrayLength());
    }

    [Fact]
    public async Task ComparisonWithEmptyRouteMatchesReturnsNoObservations()
    {
        var first = new { from = "2026-10-14", to = "2026-10-14", routeCallsigns = Array.Empty<string>() };
        using var response = await Client.PostAsJsonAsync("api/flights/statistics/compare", new { first, second = first });
        response.EnsureSuccessStatusCode();
        using var result = await response.Content.ReadFromJsonAsync<JsonDocument>();
        foreach (var period in new[] { "first", "second" })
        {
            var data = result!.RootElement.GetProperty(period);
            Assert.Equal(0, data.GetProperty("observations").GetInt64());
            Assert.Equal(0, data.GetProperty("estimatedSessions").GetInt64());
            Assert.Equal(JsonValueKind.Null, data.GetProperty("lastObservationUtc").ValueKind);
        }
    }

    [Fact]
    public async Task RangeRejectsMalformedCallsign()
    {
        using var response = await Client.PostAsJsonAsync("api/flights/statistics/range",
            new { from = "2026-10-14", to = "2026-10-14", callsign = "' OR 1=1" });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task RejectsMoreThanTwentySelectedSamples()
    {
        using var result = await Client.PostAsJsonAsync("api/flights/4bc8ce/samples", new long[21]);
        Assert.Equal(HttpStatusCode.BadRequest, result.StatusCode);
    }

    [Fact]
    public async Task IstanbulStatisticsWithEmptyListsReturnNoAircraft()
    {
        string[] empty = [];
        using var response = await Client.PostAsJsonAsync("api/flights/statistics/istanbul",
            new { istArrivals = empty, istDepartures = empty, sawArrivals = empty, sawDepartures = empty });
        response.EnsureSuccessStatusCode();
        using var result = await response.Content.ReadFromJsonAsync<JsonDocument>();
        var data = result!.RootElement;
        foreach (var field in new[] { "istArrivals", "istDepartures", "sawArrivals", "sawDepartures", "total" })
            Assert.Equal(0, data.GetProperty(field).GetInt64());
        Assert.Equal(JsonValueKind.Null, data.GetProperty("lastObservationUtc").ValueKind);
    }

    [Fact]
    public async Task ArchiveStillRejectsLimitAboveOneThousand()
    {
        using var response = await Client.GetAsync(
            "api/flights/archive?fromUtc=2026-10-13T21%3A00%3A00Z&toUtc=2026-10-14T21%3A00%3A00Z&limit=1001");
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
