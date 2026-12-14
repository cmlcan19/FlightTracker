using System.Net;
using FlightTracker.Api.Services;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;

namespace FlightTracker.Tests;

public class RouteLookupServiceTests
{
    private const string FoundJson = """
        {"response":{"flightroute":{"callsign":"THY1",
          "origin":{"name":"Istanbul Airport","iata_code":"IST","icao_code":"LTFM","municipality":"Istanbul","country_name":"Turkey"},
          "destination":{"name":"Frankfurt am Main Airport","iata_code":"FRA","icao_code":"EDDF","municipality":"Frankfurt","country_name":"Germany"}}}}
        """;

    private sealed class StubHandler(Func<HttpResponseMessage> respond) : HttpMessageHandler
    {
        public int Calls { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Calls++;
            return Task.FromResult(respond());
        }
    }

    private static (RouteLookupService Service, StubHandler Handler) Create(Func<HttpResponseMessage> respond)
    {
        var handler = new StubHandler(respond);
        var http = new HttpClient(handler) { BaseAddress = new Uri("https://routes.test/v0/") };
        var cache = new MemoryCache(new MemoryCacheOptions { SizeLimit = 100 });
        return (new RouteLookupService(http, cache, NullLogger<RouteLookupService>.Instance), handler);
    }

    [Fact]
    public void Parse_Reads_Origin_And_Destination()
    {
        var route = RouteLookupService.Parse("THY1", FoundJson);

        Assert.NotNull(route);
        Assert.Equal("IST", route.Origin?.Iata);
        Assert.Equal("Istanbul Airport", route.Origin?.Name);
        Assert.Equal("EDDF", route.Destination?.Icao);
    }

    [Theory]
    [InlineData("""{"response":"unknown callsign"}""")]
    [InlineData("""{"response":{"flightroute":null}}""")]
    [InlineData("""{}""")]
    public void Parse_Returns_Null_When_No_Route(string json)
    {
        Assert.Null(RouteLookupService.Parse("THY1", json));
    }

    [Fact]
    public async Task Found_Route_Is_Cached()
    {
        var (service, handler) = Create(() => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(FoundJson) });

        var first = await service.GetAsync("THY1", CancellationToken.None);
        var second = await service.GetAsync("THY1", CancellationToken.None);

        Assert.Equal("FRA", first?.Destination?.Iata);
        Assert.Equal(first, second);
        Assert.Equal(1, handler.Calls);
    }

    [Fact]
    public async Task Unknown_Callsign_Is_Cached_As_Not_Found()
    {
        var (service, handler) = Create(() => new HttpResponseMessage(HttpStatusCode.NotFound)
        {
            Content = new StringContent("""{"response":"unknown callsign"}"""),
        });

        Assert.Null(await service.GetAsync("XXX1", CancellationToken.None));
        Assert.Null(await service.GetAsync("XXX1", CancellationToken.None));
        Assert.Equal(1, handler.Calls);
    }

    [Fact]
    public async Task Upstream_Failure_Throws_And_Is_Not_Cached()
    {
        var (service, handler) = Create(() => new HttpResponseMessage(HttpStatusCode.InternalServerError));

        await Assert.ThrowsAsync<RouteLookupUnavailableException>(() => service.GetAsync("THY1", CancellationToken.None));
        await Assert.ThrowsAsync<RouteLookupUnavailableException>(() => service.GetAsync("THY1", CancellationToken.None));
        Assert.Equal(2, handler.Calls);
    }
}
