using System.Net;
using System.Net.Http.Json;

namespace FlightTracker.IntegrationTests;

[Collection(ApiCollection.Name)]
public sealed class ValidationTests(ApiFactory factory)
{
    private readonly HttpClient _client = factory.CreateClient();

    [Theory]
    [InlineData("api/flights/xyz/history")]
    [InlineData("api/flights/4bc8ce/history?limit=0")]
    [InlineData("api/flights/4bc8ce/history?limit=1001")]
    [InlineData("api/flights/4bc8ce1/sessions")]
    [InlineData("api/flights/archive")]
    [InlineData("api/flights/archive?fromUtc=2026-10-14T00%3A00%3A00Z&toUtc=2026-10-13T00%3A00%3A00Z")]
    [InlineData("api/flights/archive?fromUtc=2026-10-01T00%3A00%3A00Z&toUtc=2026-10-14T00%3A00%3A00Z")]
    [InlineData("api/flights/archive?fromUtc=2026-10-13T21%3A00%3A00Z&toUtc=2026-10-14T21%3A00%3A00Z&limit=1001")]
    [InlineData("api/flights/by-callsign/TOO-LONG-CALLSIGN")]
    [InlineData("api/routes/A")]
    [InlineData("api/routes/TOO-LONG-CALLSIGN")]
    public async Task Get_RejectsInvalidInput(string url)
    {
        using var response = await _client.GetAsync(url);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Range_RejectsMalformedCallsign()
    {
        using var response = await _client.PostAsJsonAsync("api/flights/statistics/range",
            new { from = TestData.HistoricalDay, to = TestData.HistoricalDay, callsign = "' OR 1=1" });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Range_RejectsMoreThanThirtyOneDays()
    {
        using var response = await _client.PostAsJsonAsync("api/flights/statistics/range",
            new { from = "2026-10-01", to = "2026-11-01" });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Samples_RejectsMoreThanTwentyTimestamps()
    {
        using var response = await _client.PostAsJsonAsync("api/flights/4bc8ce/samples", new long[21]);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Istanbul_RejectsInvalidRouteCodes()
    {
        string[] empty = [];
        using var response = await _client.PostAsJsonAsync("api/flights/statistics/istanbul",
            new { istArrivals = new[] { "bad code" }, istDepartures = empty, sawArrivals = empty, sawDepartures = empty });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
