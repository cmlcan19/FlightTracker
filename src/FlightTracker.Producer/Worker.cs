
using System.Text.Json;
using Confluent.Kafka;
using FlightTracker.Producer.Services;

namespace FlightTracker.Producer;

public class Worker : BackgroundService
{
    private readonly ILogger<Worker> _logger;
    private readonly OpenSkyClient _openSkyClient;
    private readonly KafkaProducer _kafkaProducer;
    private readonly TimeSpan _pollInterval;

    public Worker(
        ILogger<Worker> logger,
        OpenSkyClient openSkyClient,
        KafkaProducer kafkaProducer,
        OpenSkyOptions openSkyOptions,
        IConfiguration configuration)
    {
        _logger = logger;
        _openSkyClient = openSkyClient;
        _kafkaProducer = kafkaProducer;

        var intervalSeconds = configuration.GetValue<int>(
            "OpenSky:PollIntervalSeconds");

        if (intervalSeconds <= 0)
        {
            throw new InvalidOperationException(
                "OpenSky:PollIntervalSeconds sıfırdan büyük olmalıdır.");
        }

        _pollInterval = TimeSpan.FromSeconds(intervalSeconds);

        WarnIfQuotaTooSmall(openSkyOptions, _pollInterval);
    }

    // OpenSky günlük kredi kotasını aşacak bir sorgu sıklığını başlangıçta bildir.
    private void WarnIfQuotaTooSmall(OpenSkyOptions options, TimeSpan interval)
    {
        var dailyCredits = options.HasCredentials ? 4000 : 400;
        var cost = options.Area?.CreditCost ?? 4;
        var callsPerDay = TimeSpan.FromDays(1) / interval;
        var needed = callsPerDay * cost;

        if (needed > dailyCredits)
        {
            var safeSeconds = Math.Ceiling(86400.0 * cost / dailyCredits);

            _logger.LogWarning(
                "OpenSky kotası yetmeyecek: günde {Calls:F0} sorgu x {Cost} kredi = {Needed:F0} kredi, kota {Quota}. " +
                "PollIntervalSeconds en az {Safe} olmalı, ya da OpenSky:ClientId/ClientSecret veya daha küçük bir OpenSky:BoundingBox kullanın.",
                callsPerDay, cost, needed, dailyCredits, safeSeconds);
        }
    }

    protected override async Task ExecuteAsync(
        CancellationToken stoppingToken)
    {
        var rateLimitDelay = TimeSpan.FromMinutes(15);

        _logger.LogInformation(
            "Worker başladı. Sorgular arasında {Seconds} saniye beklenecek.",
            _pollInterval.TotalSeconds);

        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    var flights = await _openSkyClient.GetFlightsAsync(
                        stoppingToken);

                    // Başarılı HTTP yanıtı: 429 bekleme süresini sıfırla.
                    rateLimitDelay = TimeSpan.FromMinutes(15);

                    _logger.LogInformation(
                        "Modele aktarılan konumlu gözlem sayısı: {Count}",
                        flights.Count);

                    var publishedCount = _kafkaProducer.PublishBatch(
                        flights,
                        stoppingToken);

                    _logger.LogInformation(
                        "Kafka'ya teslim edilen gözlem sayısı: {Count}",
                        publishedCount);
                }
                catch (OperationCanceledException)
                    when (stoppingToken.IsCancellationRequested)
                {
                    throw;
                }
                catch (OperationCanceledException)
                {
                    _logger.LogWarning(
                        "İşlem zaman aşımına uğradı veya iptal edildi.");
                }
                catch (OpenSkyRateLimitException ex)
                {
                    // OpenSky ne kadar beklenmesi gerektiğini bildiriyorsa onu kullan.
                    var delay = ex.RetryAfter ?? rateLimitDelay;

                    _logger.LogWarning(
                        "OpenSky kredi kotası doldu (HTTP 429). {Minutes:F0} dakika beklenecek.",
                        delay.TotalMinutes);

                    await Task.Delay(
                        delay,
                        stoppingToken);

                    if (ex.RetryAfter is null)
                    {
                        rateLimitDelay = TimeSpan.FromMinutes(
                            Math.Min(
                                rateLimitDelay.TotalMinutes * 2,
                                60));
                    }

                    continue;
                }
                catch (HttpRequestException ex)
                {
                    _logger.LogError(
                        ex,
                        "OpenSky isteğinde hata oluştu.");
                }
                catch (JsonException ex)
                {
                    _logger.LogError(
                        ex,
                        "OpenSky yanıtı geçerli JSON olarak okunamadı.");
                }
                catch (KafkaException ex)
                {
                    _logger.LogError(
                        ex,
                        "Kafka gönderiminde hata oluştu. Bu turun gönderimi kesildi.");
                }

                _logger.LogInformation(
                    "Sonraki sorgudan önce {Seconds} saniye bekleniyor...",
                    _pollInterval.TotalSeconds);

                await Task.Delay(
                    _pollInterval,
                    stoppingToken);
            }
        }
        catch (OperationCanceledException)
            when (stoppingToken.IsCancellationRequested)
        {
            _logger.LogInformation("Worker durduruldu.");
        }
    }
}
