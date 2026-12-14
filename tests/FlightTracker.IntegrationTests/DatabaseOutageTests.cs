using System.Net;
using FlightTracker.Api.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace FlightTracker.IntegrationTests;

// Veritabanına ulaşılamadığında API'nin 500 yerine kontrollü 503 döndürdüğünü,
// canlılık kontrolünün ise ayakta kaldığını doğrular. Docker gerekmez.
public sealed class UnreachableDatabaseFactory : WebApplicationFactory<Program>
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        builder.UseSetting("ConnectionStrings:Postgres",
            "Host=127.0.0.1;Port=1;Database=flighttracker;Username=flighttracker;Password=unused;Timeout=2");
        builder.UseSetting("Kafka:BootstrapServers", "unused:9092");
        builder.UseSetting("Kafka:Topic", "unused");
        builder.UseSetting("Kafka:GroupId", "unused");

        builder.ConfigureTestServices(services =>
        {
            foreach (var service in services
                .Where(s => s.ServiceType == typeof(IHostedService) && s.ImplementationType == typeof(LiveFlightConsumer))
                .ToList())
            {
                services.Remove(service);
            }
        });
    }
}

public sealed class DatabaseOutageTests(UnreachableDatabaseFactory factory) : IClassFixture<UnreachableDatabaseFactory>
{
    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task Healthz_StaysUp()
    {
        using var response = await _client.GetAsync("healthz");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Readyz_ReportsUnavailable()
    {
        using var response = await _client.GetAsync("readyz");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
    }

    [Theory]
    [InlineData("api/flights/latest")]
    [InlineData("api/flights/4bc8ce/history")]
    [InlineData("api/flights/4bc8ce/sessions")]
    [InlineData("api/flights/archive?fromUtc=2026-10-13T21%3A00%3A00Z&toUtc=2026-10-14T21%3A00%3A00Z")]
    [InlineData("api/flights/statistics/current")]
    public async Task QueryEndpoints_Return503(string url)
    {
        using var response = await _client.GetAsync(url);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
    }
}
