using System.Globalization;
using System.Text.RegularExpressions;

namespace FlightTracker.Api.Models;

public sealed record FlightRangeRequest(
    string? From, string? To, string? Callsign, string? Icao24,
    string[]? RouteCallsigns, bool IncludeHistory = false);

public sealed record FlightComparisonRequest(FlightRangeRequest? First, FlightRangeRequest? Second);

public sealed record FlightRange(
    DateTimeOffset FromUtc, DateTimeOffset ToUtc, string? Callsign, string? Icao24,
    string[]? RouteCallsigns, bool IncludeHistory)
{
    private static readonly TimeZoneInfo Istanbul = TimeZoneInfo.FindSystemTimeZoneById("Europe/Istanbul");
    private static readonly Regex CallsignPattern = new(@"\A[A-Z0-9]{1,8}\z");
    private static readonly Regex AircraftPattern = new(@"\A[0-9a-f]{6}\z");

    public static bool ValidRouteCodes(string[]? routes) =>
        routes is { Length: <= 20000 } && routes.All(code => code is not null && CallsignPattern.IsMatch(code));

    public static FlightRange? Parse(FlightRangeRequest? request)
    {
        if (request is null ||
            !DateOnly.TryParseExact(request.From, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var from) ||
            !DateOnly.TryParseExact(request.To, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var to) ||
            from.Year < 2000 || to.Year > 2100 || to < from || to.DayNumber - from.DayNumber >= 31)
            return null;

        var callsign = request.Callsign?.Trim().ToUpperInvariant();
        var aircraft = request.Icao24?.Trim().ToLowerInvariant();
        if ((callsign is not null && !CallsignPattern.IsMatch(callsign)) ||
            (aircraft is not null && !AircraftPattern.IsMatch(aircraft)) ||
            (request.RouteCallsigns is not null && !ValidRouteCodes(request.RouteCallsigns)))
            return null;

        return new(ToUtcMidnight(from), ToUtcMidnight(to.AddDays(1)), callsign, aircraft,
            request.RouteCallsigns, request.IncludeHistory);
    }

    private static DateTimeOffset ToUtcMidnight(DateOnly date) =>
        TimeZoneInfo.ConvertTimeToUtc(date.ToDateTime(TimeOnly.MinValue), Istanbul);
}

public sealed record FlightRangeStatistics(
    long Observations, long UniqueAircraft, long UniqueCallsigns, long EstimatedSessions,
    DateTimeOffset? LastObservationUtc, IReadOnlyList<FlightObservation> History);

public sealed record CurrentFlightStatistics(
    long Total, long Airborne, long OnGround, long Unknown, DateTimeOffset? LastObservationUtc);

public sealed record IstanbulRouteRequest(string[]? IstArrivals, string[]? IstDepartures, string[]? SawArrivals, string[]? SawDepartures);

public sealed record IstanbulFlightStatistics(
    long IstArrivals, long IstDepartures, long SawArrivals, long SawDepartures,
    long Total, DateTimeOffset? LastObservationUtc);
