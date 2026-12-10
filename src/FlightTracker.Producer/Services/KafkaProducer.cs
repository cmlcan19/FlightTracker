using System.Text.Json;
using Confluent.Kafka;
using FlightTracker.Producer.Models;

namespace FlightTracker.Producer.Services;

public sealed class KafkaProducer : IDisposable
{
    private readonly IProducer<string, string> _producer;
    private readonly string _topic;

    public KafkaProducer(IConfiguration configuration)
    {
        var bootstrapServers = configuration["Kafka:BootstrapServers"];

        if (string.IsNullOrWhiteSpace(bootstrapServers))
        {
            throw new InvalidOperationException(
                "Kafka:BootstrapServers ayarı bulunamadı.");
        }

        var topic = configuration["Kafka:Topic"];

        if (string.IsNullOrWhiteSpace(topic))
        {
            throw new InvalidOperationException(
                "Kafka:Topic ayarı bulunamadı.");
        }

        _topic = topic;

        var config = new ProducerConfig
        {
            BootstrapServers = bootstrapServers,
            ClientId = "flighttracker-producer",
            EnableIdempotence = true,
            MessageTimeoutMs = 15000
        };

        _producer = new ProducerBuilder<string, string>(config).Build();
    }

    // Mesajları tek tek beklemeden kuyruğa alır, sonra hepsinin teslimini bekler.
    // Binlerce gözlemde her mesaj için ayrı gidiş-dönüş beklemekten çok daha hızlıdır.
    // Teslim edilemeyen mesaj varsa KafkaException fırlatır.
    public int PublishBatch(
        IReadOnlyCollection<FlightObservation> flights,
        CancellationToken cancellationToken)
    {
        var delivered = 0;
        Error? firstError = null;

        foreach (var flight in flights)
        {
            var message = new Message<string, string>
            {
                Key = flight.Icao24,
                Value = JsonSerializer.Serialize(flight)
            };

            while (true)
            {
                try
                {
                    _producer.Produce(_topic, message, report =>
                    {
                        if (report.Error.IsError)
                        {
                            Interlocked.CompareExchange(ref firstError, report.Error, null);
                        }
                        else
                        {
                            Interlocked.Increment(ref delivered);
                        }
                    });

                    break;
                }
                catch (ProduceException<string, string> ex)
                    when (ex.Error.Code == ErrorCode.Local_QueueFull)
                {
                    // Yerel kuyruk doluysa biraz boşalmasını bekle.
                    _producer.Poll(TimeSpan.FromMilliseconds(100));
                }
            }

            cancellationToken.ThrowIfCancellationRequested();
        }

        _producer.Flush(cancellationToken);

        if (firstError is not null)
        {
            throw new KafkaException(firstError);
        }

        return delivered;
    }

    public void Dispose()
    {
        _producer.Flush(TimeSpan.FromSeconds(5));
        _producer.Dispose();
    }
}