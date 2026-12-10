
using System.Text.Json;
using Confluent.Kafka;
using FlightTracker.Consumer.Models;
using FlightTracker.Consumer.Services;
using Npgsql;

namespace FlightTracker.Consumer;

public class Worker : BackgroundService
{
    private const int MaxTransientRetries = 6;

    private readonly ILogger<Worker> _logger;
    private readonly FlightObservationRepository _repository;
    private readonly ConsumerConfig _config;
    private readonly string _topic;

    public Worker(
        ILogger<Worker> logger,
        FlightObservationRepository repository,
        IConfiguration configuration)
    {
        _logger = logger;
        _repository = repository;

        var bootstrapServers =
            configuration["Kafka:BootstrapServers"];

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
            GroupId = groupId,
            AutoOffsetReset = AutoOffsetReset.Earliest,
            EnableAutoCommit = false,
            EnableAutoOffsetStore = false
        };
    }

    protected override async Task ExecuteAsync(
        CancellationToken stoppingToken)
    {
        using var consumer =
            new ConsumerBuilder<string, string>(_config).Build();

        using var dlqPublisher = new DeadLetterPublisher(
            _config.BootstrapServers!,
            $"{_topic}-dlq");

        try
        {
            consumer.Subscribe(_topic);

            _logger.LogInformation(
                "Consumer başladı. Topic: {Topic} | Grup: {GroupId}",
                _topic,
                _config.GroupId);

            while (!stoppingToken.IsCancellationRequested)
            {
                var result = consumer.Consume(stoppingToken);

                FlightObservation flight;

                try
                {
                    flight = FlightMessageParser.Parse(
                        result.Message?.Value);
                }
                catch (JsonException ex)
                {
                    await SendToDeadLetterAsync(
                        consumer, dlqPublisher, result, ex.Message, stoppingToken);

                    continue;
                }

                bool inserted;

                try
                {
                    // Veritabanına başarıyla yazılmadan
                    // Kafka offset'i kaydedilmez.
                    inserted = await SaveWithRetryAsync(
                        flight,
                        result,
                        stoppingToken);
                }
                catch (PostgresException ex) when (IsPermanentDataError(ex))
                {
                    // Aynı mesaj her denemede aynı kısıta takılır.
                    // DLQ'ya alıp ilerlemezsek hat kalıcı olarak durur.
                    await SendToDeadLetterAsync(
                        consumer,
                        dlqPublisher,
                        result,
                        $"PostgreSQL {ex.SqlState}: {ex.MessageText}",
                        stoppingToken);

                    continue;
                }

                consumer.Commit(result);

                _logger.LogDebug(
                    "PostgreSQL: {Result} | Uçak: {Icao24} | Partition: {Partition} | Offset: {Offset}",
                    inserted ? "Kaydedildi" : "Zaten kayıtlı",
                    flight.Icao24,
                    result.Partition.Value,
                    result.Offset.Value);
            }
        }
        catch (OperationCanceledException)
            when (stoppingToken.IsCancellationRequested)
        {
            _logger.LogInformation("Consumer durduruldu.");
        }
        catch (NpgsqlException ex)
        {
            _logger.LogError(
                ex,
                "PostgreSQL hatası. Consumer yeniden başlatılacak.");

            throw;
        }
        catch (KafkaException ex)
        {
            _logger.LogError(
                ex,
                "Kafka okuma veya offset kaydetme hatası.");

            throw;
        }
        finally
        {
            consumer.Close();
        }
    }

    // SQLSTATE 22xxx: veri hatası (ör. değer çok uzun, aralık dışı),
    // 23xxx: bütünlük kısıtı ihlali (ör. CHECK, NOT NULL).
    // Bunlar tekrar denemeyle düzelmez.
    public static bool IsPermanentDataError(PostgresException ex) =>
        ex.SqlState.StartsWith("22", StringComparison.Ordinal) ||
        ex.SqlState.StartsWith("23", StringComparison.Ordinal);

    private async Task SendToDeadLetterAsync(
        IConsumer<string, string> consumer,
        DeadLetterPublisher dlqPublisher,
        ConsumeResult<string, string> result,
        string reason,
        CancellationToken cancellationToken)
    {
        await dlqPublisher.PublishAsync(
            result,
            reason,
            cancellationToken);

        consumer.Commit(result);

        _logger.LogWarning(
            "Mesaj DLQ'ya gönderildi | Topic: {Topic} | Partition: {Partition} | Offset: {Offset} | Sebep: {Reason}",
            result.Topic,
            result.Partition.Value,
            result.Offset.Value,
            reason);
    }

    private async Task<bool> SaveWithRetryAsync(
        FlightObservation flight,
        ConsumeResult<string, string> result,
        CancellationToken cancellationToken)
    {
        var attempt = 0;

        while (true)
        {
            try
            {
                return await _repository.SaveAsync(
                    flight,
                    result.Topic,
                    result.Partition.Value,
                    result.Offset.Value,
                    cancellationToken);
            }
            catch (NpgsqlException ex)
                when (ex.IsTransient
                    && attempt < MaxTransientRetries
                    && !cancellationToken.IsCancellationRequested)
            {
                attempt++;

                var seconds = Math.Min(
                    30,
                    1 << attempt);

                _logger.LogWarning(
                    ex,
                    "Geçici PostgreSQL hatası. Deneme: {Attempt}/{Max}. {Seconds} saniye beklenecek.",
                    attempt,
                    MaxTransientRetries,
                    seconds);

                await Task.Delay(
                    TimeSpan.FromSeconds(seconds),
                    cancellationToken);
            }
        }
    }
}
