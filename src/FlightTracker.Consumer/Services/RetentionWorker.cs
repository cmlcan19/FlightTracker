using Npgsql;

namespace FlightTracker.Consumer.Services;

// flight_observations tablosu her OpenSky sorgusunda binlerce satır büyür.
// Bu servis Retention:Days gününden eski gözlemleri küçük parçalar halinde siler.
// Retention:Days = 0 saklama temizliğini kapatır.
public sealed class RetentionWorker : BackgroundService
{
    private const int BatchSize = 10_000;

    private readonly NpgsqlDataSource _dataSource;
    private readonly ILogger<RetentionWorker> _logger;
    private readonly int _days;
    private readonly TimeSpan _interval;

    public RetentionWorker(
        NpgsqlDataSource dataSource,
        ILogger<RetentionWorker> logger,
        IConfiguration configuration)
    {
        _dataSource = dataSource;
        _logger = logger;
        _days = configuration.GetValue("Retention:Days", 30);
        _interval = TimeSpan.FromMinutes(configuration.GetValue("Retention:IntervalMinutes", 60));

        if (_days < 0 || _interval <= TimeSpan.Zero)
        {
            throw new InvalidOperationException(
                "Retention:Days 0 veya daha büyük, Retention:IntervalMinutes sıfırdan büyük olmalıdır.");
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (_days == 0)
        {
            _logger.LogInformation("Veri saklama temizliği kapalı (Retention:Days = 0).");
            return;
        }

        _logger.LogInformation(
            "Veri saklama temizliği açık: {Days} günden eski gözlemler her {Minutes} dakikada silinecek.",
            _days,
            _interval.TotalMinutes);

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await EnsureIndexAsync(stoppingToken);
                var deleted = await DeleteExpiredAsync(stoppingToken);

                if (deleted > 0)
                {
                    _logger.LogInformation("Saklama süresi dolan {Count} gözlem silindi.", deleted);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (NpgsqlException ex)
            {
                // Temizlik başarısız olursa veri yazımı etkilenmemeli; bir sonraki turda tekrar denenir.
                _logger.LogWarning(ex, "Veri saklama temizliği başarısız oldu; sonraki turda tekrar denenecek.");
            }

            try
            {
                await Task.Delay(_interval, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private bool _indexReady;

    private async Task EnsureIndexAsync(CancellationToken token)
    {
        if (_indexReady)
        {
            return;
        }

        // Mevcut veritabanlarında da silme sorgusunun tam tablo taraması yapmaması için.
        // CONCURRENTLY: index oluşturulurken yazımlar engellenmez.
        await using var command = _dataSource.CreateCommand("""
            CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_flight_observations_received_at
                ON flight_observations (received_at_utc);
            """);
        command.CommandTimeout = 0;
        await command.ExecuteNonQueryAsync(token);
        _indexReady = true;
    }

    private async Task<long> DeleteExpiredAsync(CancellationToken token)
    {
        long total = 0;

        while (!token.IsCancellationRequested)
        {
            await using var command = _dataSource.CreateCommand("""
                DELETE FROM flight_observations
                WHERE id IN (
                    SELECT id
                    FROM flight_observations
                    WHERE received_at_utc < NOW() - make_interval(days => $1)
                    LIMIT $2
                );
                """);
            command.Parameters.AddWithValue(_days);
            command.Parameters.AddWithValue(BatchSize);
            command.CommandTimeout = 120;

            var deleted = await command.ExecuteNonQueryAsync(token);
            total += deleted;

            if (deleted < BatchSize)
            {
                break;
            }
        }

        return total;
    }
}
