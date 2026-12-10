using FlightTracker.Api.Models;
using Npgsql;
using NpgsqlTypes;

namespace FlightTracker.Api.Services;

public sealed class FlightQueryRepository
{
    private readonly NpgsqlDataSource _dataSource;

    public FlightQueryRepository(NpgsqlDataSource dataSource)
    {
        _dataSource = dataSource;
    }

    
public async Task<List<FlightObservation>> GetLatestAsync(
    bool onlyRecent,
    CancellationToken cancellationToken)
{
    const string sql = """
        SELECT DISTINCT ON (icao24)
            icao24,
            callsign,
            latitude,
            longitude,
            position_updated_at_utc,
            received_at_utc,
            barometric_altitude_meters,
            ground_speed_meters_per_second,
            track_degrees,
            on_ground
        FROM flight_observations
        WHERE
            NOT $1
            OR position_updated_at_utc >= NOW() - INTERVAL '10 minutes'
        ORDER BY
            icao24,
            position_updated_at_utc DESC NULLS LAST,
            id DESC;
        """;

    await using var command = _dataSource.CreateCommand(sql);

    command.Parameters.AddWithValue(
        NpgsqlDbType.Boolean,
        onlyRecent);

    return await ReadAsync(command, cancellationToken);
}


    
public async Task<List<FlightObservation>> GetHistoryAsync(
    string icao24,
    int limit,
    bool sessionOnly,
    CancellationToken cancellationToken,
    DateTimeOffset? beforeUtc = null)
{
    const string sql = """
        SELECT
            icao24,
            callsign,
            latitude,
            longitude,
            position_updated_at_utc,
            received_at_utc,
            barometric_altitude_meters,
            ground_speed_meters_per_second,
            track_degrees,
            on_ground
        FROM flight_observations
        WHERE icao24 = $1
            AND ($3::timestamptz IS NULL OR position_updated_at_utc <= $3)
        ORDER BY
            position_updated_at_utc DESC NULLS LAST,
            id DESC
        LIMIT $2;
        """;

    await using var command = _dataSource.CreateCommand(sql);

    command.Parameters.AddWithValue(
        NpgsqlDbType.Varchar, icao24);

    command.Parameters.AddWithValue(
        NpgsqlDbType.Integer, limit);

    // Arşivde seçilen eski bir uçuşun oturumunu bulabilmek için
    // geçmiş bu zamandan geriye doğru okunur.
    command.Parameters.AddWithValue(
        NpgsqlDbType.TimestampTz,
        (object?)beforeUtc?.ToUniversalTime() ?? DBNull.Value);

    var observations = await ReadAsync(
        command, cancellationToken);

    // Eski API davranisini koru.
    if (!sessionOnly)
        return observations;

    var session = new List<FlightObservation>();

    var maxGap = TimeSpan.FromMinutes(15);

    DateTimeOffset? previousTime = null;
    string? sessionCallsign = null;

    foreach (var observation in observations)
    {
        var currentTime = observation.PositionUpdatedAtUtc;

        // Zamani bilinmeyen kayitla rota kurma.
        if (currentTime is null)
            break;

        if (previousTime.HasValue)
        {
            var gap = previousTime.Value - currentTime.Value;

            if (gap < TimeSpan.Zero || gap > maxGap)
                break;
        }

        var currentCallsign = observation.Callsign?.Trim();

        // Bilinen cagri kodu degistiyse yeni oturumdur.
        if (!string.IsNullOrWhiteSpace(sessionCallsign)
            && !string.IsNullOrWhiteSpace(currentCallsign)
            && !string.Equals(
                sessionCallsign,
                currentCallsign,
                StringComparison.OrdinalIgnoreCase))
        {
            break;
        }

        session.Add(observation);

        previousTime = currentTime.Value;

        if (!string.IsNullOrWhiteSpace(currentCallsign))
            sessionCallsign = currentCallsign;
    }

    return session;
}

public async Task<List<FlightSession>> GetSessionsAsync(
    string icao24,
    int limit,
    CancellationToken cancellationToken,
    DateTimeOffset? beforeUtc = null)
{
    var history = await GetHistoryAsync(
        icao24,
        limit,
        false,
        cancellationToken,
        beforeUtc);

    var sessions = new List<FlightSession>();
    var current = new List<FlightObservation>();

    DateTimeOffset? previousTime = null;
    string? currentCallsign = null;

    var maxGap = TimeSpan.FromMinutes(15);

    void SaveSession()
    {
        if (current.Count == 0)
            return;

        sessions.Add(new FlightSession
        {
            Icao24 = icao24,
            Callsign = currentCallsign,
            StartTimeUtc =
                current[^1].PositionUpdatedAtUtc!.Value,
            EndTimeUtc =
                current[0].PositionUpdatedAtUtc!.Value,
            Observations = new List<FlightObservation>(current)
        });

        current.Clear();
        previousTime = null;
        currentCallsign = null;
    }

    foreach (var observation in history)
    {
        var time = observation.PositionUpdatedAtUtc;

        if (!time.HasValue)
        {
            SaveSession();
            continue;
        }

        var callsign = string.IsNullOrWhiteSpace(
            observation.Callsign)
            ? null
            : observation.Callsign.Trim();

        var gapDetected =
            previousTime.HasValue &&
            (
                previousTime.Value < time.Value ||
                previousTime.Value - time.Value > maxGap
            );

        var callsignChanged =
            current.Count > 0 &&
            currentCallsign is not null &&
            callsign is not null &&
            !string.Equals(
                currentCallsign,
                callsign,
                StringComparison.OrdinalIgnoreCase);

        if (gapDetected || callsignChanged)
        {
            SaveSession();
        }

        current.Add(observation);
        previousTime = time.Value;

        currentCallsign ??= callsign;
    }

    SaveSession();

    return sessions;
}


public async Task<List<FlightObservation>> GetArchiveAsync(
    DateTimeOffset fromUtc,
    DateTimeOffset toUtc,
    int limit,
    CancellationToken cancellationToken)
{
    const string sql = """
        SELECT
            icao24,
            callsign,
            latitude,
            longitude,
            position_updated_at_utc,
            received_at_utc,
            barometric_altitude_meters,
            ground_speed_meters_per_second,
            track_degrees,
            on_ground
        FROM (
            SELECT DISTINCT ON (icao24)
                icao24,
                callsign,
                latitude,
                longitude,
                position_updated_at_utc,
                received_at_utc,
                barometric_altitude_meters,
                ground_speed_meters_per_second,
                track_degrees,
                on_ground,
                id
            FROM flight_observations
            WHERE
                position_updated_at_utc >= $1
                AND position_updated_at_utc < $2
            ORDER BY
                icao24,
                position_updated_at_utc DESC,
                id DESC
        ) AS archived
        ORDER BY
            position_updated_at_utc DESC,
            icao24
        LIMIT $3;
        """;

    await using var command =
        _dataSource.CreateCommand(sql);

    command.Parameters.AddWithValue(
        NpgsqlDbType.TimestampTz,
        fromUtc.ToUniversalTime());

    command.Parameters.AddWithValue(
        NpgsqlDbType.TimestampTz,
        toUtc.ToUniversalTime());

    command.Parameters.AddWithValue(
        NpgsqlDbType.Integer,
        limit);

    return await ReadAsync(
        command,
        cancellationToken);
}

    public async Task<List<FlightObservation>> GetSamplesAsync(
        string icao24, DateTimeOffset[] times, CancellationToken token)
    {
        var sql = $"""
            SELECT DISTINCT ON (position_updated_at_utc) {ObservationColumns}
            FROM flight_observations
            WHERE icao24 = $1 AND position_updated_at_utc = ANY($2)
            ORDER BY position_updated_at_utc, id DESC;
            """;
        await using var command = _dataSource.CreateCommand(sql);
        command.Parameters.AddWithValue(NpgsqlDbType.Text, icao24);
        command.Parameters.AddWithValue(NpgsqlDbType.Array | NpgsqlDbType.TimestampTz, times);
        return await ReadAsync(command, token);
    }

    private const string ObservationColumns = """
        icao24, callsign, latitude, longitude, position_updated_at_utc, received_at_utc,
        barometric_altitude_meters, ground_speed_meters_per_second, track_degrees, on_ground
        """;

    public async Task<IstanbulFlightStatistics> GetIstanbulStatisticsAsync(IstanbulRouteRequest routes, CancellationToken token)
    {
        const string sql = """
            WITH latest AS (
                SELECT DISTINCT ON (icao24) UPPER(BTRIM(callsign)) AS code, on_ground, position_updated_at_utc
                FROM flight_observations
                WHERE position_updated_at_utc >= NOW() - INTERVAL '10 minutes'
                ORDER BY icao24, position_updated_at_utc DESC, id DESC
            ), route_codes AS (
                SELECT code, BOOL_OR(direction = 1) AS ist_arrival, BOOL_OR(direction = 2) AS ist_departure,
                    BOOL_OR(direction = 3) AS saw_arrival, BOOL_OR(direction = 4) AS saw_departure
                FROM (
                    SELECT UNNEST($1::text[]) AS code, 1 AS direction
                    UNION ALL SELECT UNNEST($2::text[]), 2
                    UNION ALL SELECT UNNEST($3::text[]), 3
                    UNION ALL SELECT UNNEST($4::text[]), 4
                ) AS routes GROUP BY code
            )
            SELECT COUNT(*) FILTER (WHERE ist_arrival), COUNT(*) FILTER (WHERE ist_departure),
                COUNT(*) FILTER (WHERE saw_arrival), COUNT(*) FILTER (WHERE saw_departure),
                COUNT(*), MAX(position_updated_at_utc)
            FROM latest JOIN route_codes USING (code)
            WHERE on_ground IS FALSE;
            """;
        await using var command = _dataSource.CreateCommand(sql);
        foreach (var codes in new[] { routes.IstArrivals, routes.IstDepartures, routes.SawArrivals, routes.SawDepartures })
            command.Parameters.AddWithValue(NpgsqlDbType.Array | NpgsqlDbType.Text, codes!);

        await using var reader = await command.ExecuteReaderAsync(token);
        await reader.ReadAsync(token);
        return new(reader.GetInt64(0), reader.GetInt64(1), reader.GetInt64(2), reader.GetInt64(3),
            reader.GetInt64(4), ReadTime(reader, 5));
    }

    public async Task<CurrentFlightStatistics> GetCurrentStatisticsAsync(CancellationToken token)
    {
        const string sql = """
            SELECT COUNT(*), COUNT(*) FILTER (WHERE on_ground IS FALSE),
                COUNT(*) FILTER (WHERE on_ground IS TRUE), COUNT(*) FILTER (WHERE on_ground IS NULL),
                MAX(position_updated_at_utc)
            FROM (
                SELECT DISTINCT ON (icao24) on_ground, position_updated_at_utc
                FROM flight_observations
                WHERE position_updated_at_utc >= NOW() - INTERVAL '10 minutes'
                ORDER BY icao24, position_updated_at_utc DESC, id DESC
            ) AS latest;
            """;
        await using var command = _dataSource.CreateCommand(sql);
        await using var reader = await command.ExecuteReaderAsync(token);
        await reader.ReadAsync(token);
        return new(reader.GetInt64(0), reader.GetInt64(1), reader.GetInt64(2),
            reader.GetInt64(3), ReadTime(reader, 4));
    }

    public async Task<List<FlightObservation>> GetCurrentByCallsignAsync(string callsign, CancellationToken token)
    {
        var sql = $"""
            SELECT {ObservationColumns}
            FROM (
                SELECT DISTINCT ON (icao24) {ObservationColumns}
                FROM flight_observations
                WHERE position_updated_at_utc >= NOW() - INTERVAL '10 minutes'
                ORDER BY icao24, position_updated_at_utc DESC, id DESC
            ) AS latest
            WHERE UPPER(BTRIM(callsign)) = $1
            ORDER BY position_updated_at_utc DESC, icao24 LIMIT 10;
            """;
        await using var command = _dataSource.CreateCommand(sql);
        command.Parameters.AddWithValue(NpgsqlDbType.Text, callsign);
        return await ReadAsync(command, token);
    }

    private const string RangeFilter = """
        position_updated_at_utc >= $1 AND position_updated_at_utc < $2
        AND ($3::text IS NULL OR icao24 = $3)
        """;

    private const string CallsignFilter = """
        ($4::text IS NULL OR normalized_callsign = $4)
        AND ($5::text[] IS NULL OR normalized_callsign = ANY($5))
        """;

    public async Task<FlightRangeStatistics> GetRangeStatisticsAsync(FlightRange range, CancellationToken token)
    {
        if (range.RouteCallsigns is { Length: 0 })
            return new(0, 0, 0, 0, null, []);

        // Preserve intervening codes when splitting sessions. Missing callsigns do not split a session.
        var sql = $"""
            WITH ordered AS (
                SELECT icao24, position_updated_at_utc AS observed_at,
                    NULLIF(UPPER(BTRIM(callsign)), '') AS normalized_callsign,
                    ROW_NUMBER() OVER aircraft AS seq,
                    LAG(position_updated_at_utc) OVER aircraft AS previous_time
                FROM flight_observations WHERE {RangeFilter}
                WINDOW aircraft AS (PARTITION BY icao24 ORDER BY position_updated_at_utc, id)
            ), gaps AS (
                SELECT *,
                    SUM(CASE WHEN previous_time IS NULL OR observed_at - previous_time > INTERVAL '15 minutes'
                        THEN 1 ELSE 0 END) OVER (PARTITION BY icao24 ORDER BY seq) AS gap_group
                FROM ordered
            ), previous_codes AS (
                SELECT *, MAX(seq) FILTER (WHERE normalized_callsign IS NOT NULL) OVER (
                    PARTITION BY icao24, gap_group ORDER BY seq
                    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_code_seq
                FROM gaps
            ), sessions AS (
                SELECT current_row.*,
                    SUM(CASE WHEN current_row.previous_time IS NULL
                        OR current_row.observed_at - current_row.previous_time > INTERVAL '15 minutes'
                        OR current_row.normalized_callsign <> prior.normalized_callsign THEN 1 ELSE 0 END)
                        OVER (PARTITION BY current_row.icao24 ORDER BY current_row.seq) AS session_id
                FROM previous_codes current_row
                LEFT JOIN ordered prior ON prior.icao24 = current_row.icao24 AND prior.seq = current_row.previous_code_seq
            )
            SELECT COUNT(*), COUNT(DISTINCT icao24), COUNT(DISTINCT normalized_callsign),
                COUNT(DISTINCT (icao24, session_id)), MAX(observed_at)
            FROM sessions WHERE {CallsignFilter};
            """;
        await using var command = CreateRangeCommand(sql, range);
        FlightRangeStatistics statistics;
        await using (var reader = await command.ExecuteReaderAsync(token))
        {
            await reader.ReadAsync(token);
            statistics = new(reader.GetInt64(0), reader.GetInt64(1), reader.GetInt64(2),
                reader.GetInt64(3), ReadTime(reader, 4), []);
        }

        if (!range.IncludeHistory || statistics.Observations == 0)
            return statistics;

        var historySql = $"""
            SELECT {ObservationColumns}
            FROM (
                SELECT {ObservationColumns}, id, NULLIF(UPPER(BTRIM(callsign)), '') AS normalized_callsign
                FROM flight_observations WHERE {RangeFilter}
            ) AS observations
            WHERE {CallsignFilter}
            ORDER BY position_updated_at_utc DESC, id DESC LIMIT 10;
            """;
        await using var history = CreateRangeCommand(historySql, range);
        return statistics with { History = await ReadAsync(history, token) };
    }

    private NpgsqlCommand CreateRangeCommand(string sql, FlightRange range)
    {
        var command = _dataSource.CreateCommand(sql);
        command.CommandTimeout = 12;
        command.Parameters.AddWithValue(NpgsqlDbType.TimestampTz, range.FromUtc);
        command.Parameters.AddWithValue(NpgsqlDbType.TimestampTz, range.ToUtc);
        command.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)range.Icao24 ?? DBNull.Value);
        command.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)range.Callsign ?? DBNull.Value);
        command.Parameters.AddWithValue(NpgsqlDbType.Array | NpgsqlDbType.Text, (object?)range.RouteCallsigns ?? DBNull.Value);
        return command;
    }

    private static DateTimeOffset? ReadTime(NpgsqlDataReader reader, int ordinal) =>
        reader.IsDBNull(ordinal) ? null : new DateTimeOffset(reader.GetDateTime(ordinal));

    private static async Task<List<FlightObservation>> ReadAsync(
        NpgsqlCommand command,
        CancellationToken cancellationToken)
    {
        var flights = new List<FlightObservation>();

        await using var reader =
            await command.ExecuteReaderAsync(cancellationToken);

        while (await reader.ReadAsync(cancellationToken))
        {
            flights.Add(new FlightObservation
{
    Icao24 = reader.GetString(0),

    Callsign = reader.IsDBNull(1)
        ? null
        : reader.GetString(1),

    Latitude = reader.GetDouble(2),
    Longitude = reader.GetDouble(3),

    PositionUpdatedAtUtc = reader.IsDBNull(4)
        ? null
        : new DateTimeOffset(reader.GetDateTime(4)),

    ReceivedAtUtc =
        new DateTimeOffset(reader.GetDateTime(5)),

    BarometricAltitudeMeters = reader.IsDBNull(6)
        ? null
        : reader.GetDouble(6),

    GroundSpeedMetersPerSecond = reader.IsDBNull(7)
        ? null
        : reader.GetDouble(7),

    TrackDegrees = reader.IsDBNull(8)
        ? null
        : reader.GetDouble(8),

    OnGround = reader.IsDBNull(9)
        ? null
        : reader.GetBoolean(9)
});
        }

        return flights;
    }
}