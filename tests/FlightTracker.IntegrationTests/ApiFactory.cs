using FlightTracker.Api.Services;
using DotNet.Testcontainers.Builders;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Npgsql;
using Testcontainers.PostgreSql;

namespace FlightTracker.IntegrationTests;

// Gerçek PostgreSQL 17'yi Docker'da başlatır, database/init betiklerini
// Compose'daki gibi uygular, bilinen test verisini yükler ve API'yi
// bellek içinde bu veritabanına bağlı olarak çalıştırır.
// Kafka gerekmez: canlı SignalR tüketicisi testlerde kapatılır.
public sealed class ApiFactory : WebApplicationFactory<Program>, IAsyncLifetime
{
    private readonly PostgreSqlContainer _postgres = new PostgreSqlBuilder("postgres:17")
        .WithDatabase("flighttracker")
        .WithUsername("flighttracker")
        .WithPassword("integration-tests")
        .WithResourceMapping(DirectoryPath.Of(FindInitDirectory()), DirectoryPath.Of("/docker-entrypoint-initdb.d/"))
        .Build();

    public async Task InitializeAsync()
    {
        await _postgres.StartAsync();

        await using var dataSource = NpgsqlDataSource.Create(_postgres.GetConnectionString());
        await using var command = dataSource.CreateCommand(TestData.Sql);
        await command.ExecuteNonQueryAsync();
    }

    public new async Task DisposeAsync()
    {
        await base.DisposeAsync();
        await _postgres.DisposeAsync();
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        builder.UseSetting("ConnectionStrings:Postgres", _postgres.GetConnectionString());
        builder.UseSetting("Kafka:BootstrapServers", "unused:9092");
        builder.UseSetting("Kafka:Topic", "unused");
        builder.UseSetting("Kafka:GroupId", "unused");

        builder.ConfigureTestServices(services =>
        {
            var liveConsumers = services
                .Where(service => service.ServiceType == typeof(IHostedService)
                    && service.ImplementationType == typeof(LiveFlightConsumer))
                .ToList();

            foreach (var service in liveConsumers)
                services.Remove(service);
        });
    }

    private static string FindInitDirectory()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            var candidate = Path.Combine(directory.FullName, "database", "init");
            if (File.Exists(Path.Combine(candidate, "001_schema.sql")))
                return candidate;
        }

        throw new DirectoryNotFoundException("database/init klasörü bulunamadı.");
    }
}

[CollectionDefinition(Name)]
public sealed class ApiCollection : ICollectionFixture<ApiFactory>
{
    public const string Name = "API + PostgreSQL";
}
