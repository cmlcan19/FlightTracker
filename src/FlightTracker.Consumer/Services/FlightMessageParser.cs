using System.Text.Json;
using System.Text.RegularExpressions;
using FlightTracker.Consumer.Models;

namespace FlightTracker.Consumer.Services;

public static partial class FlightMessageParser
{
    public static FlightObservation Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            throw new JsonException("Kafka mesajı boş.");
        }

        var flight = JsonSerializer.Deserialize<FlightObservation>(json)
            ?? throw new JsonException(
                "Mesajdan uçak gözlemi oluşturulamadı.");

        if (string.IsNullOrWhiteSpace(flight.Icao24))
        {
            throw new JsonException(
                "Mesajdaki uçak kimliği boş.");
        }

        // Veritabanı kısıtlarına takılacak mesajları en başta ayıkla;
        // aksi halde aynı offset sonsuza kadar yeniden denenir.
        if (!Icao24Pattern().IsMatch(flight.Icao24))
        {
            throw new JsonException(
                "Uçak kimliği 6 hexadecimal karakter olmalıdır.");
        }

        if (!double.IsFinite(flight.Latitude) ||
            flight.Latitude is < -90 or > 90 ||
            !double.IsFinite(flight.Longitude) ||
            flight.Longitude is < -180 or > 180)
        {
            throw new JsonException(
                "Konum geçerli enlem/boylam aralığında değil.");
        }

        return flight;
    }

    [GeneratedRegex(@"\A[0-9a-fA-F]{6}\z")]
    private static partial Regex Icao24Pattern();
}
