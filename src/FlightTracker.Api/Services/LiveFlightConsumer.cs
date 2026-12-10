using System.Text.Json;
using Confluent.Kafka;
using FlightTracker.Api.Hubs;
using FlightTracker.Api.Models;
using Microsoft.AspNetCore.SignalR;

namespace FlightTracker.Api.Services;

// Kafka'daki yeni gözlemleri SignalR ile tarayıcılara iletir.
// Bu yalnızca canlı yayındır: offset commit edilmez ve her API örneği
// kendi tüketici grubuyla en son mesajdan başlar. Böylece yeniden
// başlatmada eski mesajlar "canlı" diye tekrar yayınlanmaz ve birden
// fazla API kopyası olduğunda her biri tüm mesajları alır.
public sealed class LiveFlightConsumer : BackgroundService
{
    private static readonly TimeSpan RestartDelay = TimeSpan.FromSeconds(5);

    private readonly ILogger<LiveFlightConsumer> _logger;
    private readonly IHubContext<FlightsHub> _hub;
    private readonly ConsumerConfig _config;
    private readonly string _topic;

    public LiveFlightConsumer(
        ILogger<LiveFlightConsumer> logger,
        IHubContext<FlightsHub> hub,
        IConfiguration configuration)
    {
        _logger = logger;
        _hub = hub;

        var bootstrapServers = configuration["Kafka:BootstrapServers"];
        var topic = configuration["Kafka:Topic"];
        var groupId = configuration["Kafka:GroupId"];

        if (string.IsNullOrWhiteSpace(bootstrapServers) ||
            string.IsNullOrWhiteSpace(topic) ||
            string.IsNullOrWhiteSpace(groupId))
        {
            throw new InvalidOperationException(
                "Kafka bağlantı, topic ve grup ayarları bulunmalıdır.");
        }

        _topic = topic;

        _config = new ConsumerConfig
        {
            BootstrapServers = bootstrapServers,
            GroupId = $"{groupId}-{Guid.NewGuid():N}",
            AutoOffsetReset = AutoOffsetReset.Latest,
            EnableAutoCommit = false,
            EnableAutoOffsetStore = false
        };
    }

    protected override async Task ExecuteAsync(
        CancellationToken stoppingToken)
    {
        // Canlı yayındaki bir hata HTTP API'yi durdurmamalı:
        // hata loglanır, kısa bir beklemeden sonra tüketici yeniden kurulur.
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await ConsumeAsync(stoppingToken);
            }
            catch (OperationCanceledException)
                when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogError(
                    ex,
                    "Canlı aktarım hatası. {Seconds} saniye sonra yeniden denenecek.",
                    RestartDelay.TotalSeconds);

                try
                {
                    await Task.Delay(RestartDelay, stoppingToken);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }

        _logger.LogInformation("Canlı Consumer durduruldu.");
    }

    private async Task ConsumeAsync(CancellationToken stoppingToken)
    {
        // Consume senkron bloklar; host başlangıcını tutmamak için
        // döngüyü iş parçacığı havuzunda başlat.
        await Task.Yield();

        using var consumer =
            new ConsumerBuilder<string, string>(_config).Build();

        try
        {
            consumer.Subscribe(_topic);

            _logger.LogInformation(
                "Canlı Consumer başladı. Topic: {Topic} | Grup: {GroupId}",
                _topic,
                _config.GroupId);

            while (!stoppingToken.IsCancellationRequested)
            {
                var result = consumer.Consume(stoppingToken);

                FlightObservation? flight;

                try
                {
                    flight = JsonSerializer.Deserialize<FlightObservation>(
                        result.Message?.Value ?? string.Empty);
                }
                catch (JsonException)
                {
                    flight = null;
                }

                if (flight is null || string.IsNullOrWhiteSpace(flight.Icao24))
                {
                    _logger.LogWarning(
                        "Geçersiz Kafka mesajı atlandı | Partition: {Partition} | Offset: {Offset}",
                        result.Partition.Value,
                        result.Offset.Value);

                    continue;
                }

                await _hub.Clients.All.SendAsync(
                    "FlightUpdated",
                    new
                    {
                        flight.Icao24,
                        flight.Callsign,
                        flight.Latitude,
                        flight.Longitude,
                        flight.PositionUpdatedAtUtc,
                        flight.BarometricAltitudeMeters,
                        flight.GroundSpeedMetersPerSecond,
                        flight.TrackDegrees,
                        flight.OnGround
                    },
                    stoppingToken);
            }
        }
        finally
        {
            consumer.Close();
        }
    }
}
