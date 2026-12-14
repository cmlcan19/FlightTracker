namespace FlightTracker.IntegrationTests;

// Testlerin beklediği sayılar bu veriden hesaplanır; birini değiştirirsen
// ilgili testteki beklenen değeri de güncelle.
//
// Geçmiş gün: 2026-10-14 (Europe/Istanbul) = 2026-10-13T21:00Z .. 2026-10-14T21:00Z
//   4bc8ce PGT123 : 10:00, 10:05, 10:10 | 12:00, 12:05  -> 5 gözlem, 2 oturum (15 dk'dan uzun boşluk)
//   abc123 THY4   : 11:00, 11:05, THY5 11:10            -> 3 gözlem, 2 oturum (çağrı kodu değişti)
//
// Şimdiki zaman (son 10 dakika):
//   c0ffee THY1 havada (en son 2 dk önce, eski kayıt 5 dk önce yerde)
//   beef01 SXS2 yerde, beef02 çağrı kodsuz ve durumu bilinmiyor
//   dead01 OLD1 30 dk önce, yani "güncel" sayılmaz
internal static class TestData
{
    public const string HistoricalDay = "2026-10-14";
    public static readonly DateTimeOffset PgtFirst = new(2026, 10, 14, 10, 0, 0, TimeSpan.Zero);

    public const string Sql = """
        INSERT INTO flight_observations
            (icao24, callsign, latitude, longitude, position_updated_at_utc,
             kafka_topic, kafka_partition, kafka_offset,
             barometric_altitude_meters, ground_speed_meters_per_second, track_degrees, on_ground)
        VALUES
            ('4bc8ce', 'PGT123  ', 40.90, 29.30, '2026-10-14T10:00:00Z', 'flight-observations', 0, 1, 3000, 200, 90, false),
            ('4bc8ce', 'PGT123  ', 40.95, 29.40, '2026-10-14T10:05:00Z', 'flight-observations', 0, 2, 3500, 210, 90, false),
            ('4bc8ce', 'PGT123  ', 41.00, 29.50, '2026-10-14T10:10:00Z', 'flight-observations', 0, 3, 4000, 220, 90, false),
            ('4bc8ce', 'PGT123  ', 41.10, 29.60, '2026-10-14T12:00:00Z', 'flight-observations', 0, 4, 2000, 150, 270, false),
            ('4bc8ce', 'PGT123  ', 41.15, 29.70, '2026-10-14T12:05:00Z', 'flight-observations', 0, 5, 1000, 120, 270, false),
            ('abc123', 'THY4', 41.20, 28.70, '2026-10-14T11:00:00Z', 'flight-observations', 0, 6, 9000, 230, 0, false),
            ('abc123', 'THY4', 41.30, 28.70, '2026-10-14T11:05:00Z', 'flight-observations', 0, 7, 9500, 230, 0, false),
            ('abc123', 'THY5', 41.40, 28.70, '2026-10-14T11:10:00Z', 'flight-observations', 0, 8, 9800, 230, 0, false),
            ('c0ffee', 'THY1', 41.26, 28.74, NOW() - INTERVAL '5 minutes', 'flight-observations', 0, 9, 0, 0, 0, true),
            ('c0ffee', 'THY1', 41.30, 28.80, NOW() - INTERVAL '2 minutes', 'flight-observations', 0, 10, 1500, 140, 350, false),
            ('beef01', 'SXS2', 40.89, 29.31, NOW() - INTERVAL '1 minute', 'flight-observations', 0, 11, NULL, 0, NULL, true),
            ('beef02', NULL, 39.00, 30.00, NOW() - INTERVAL '3 minutes', 'flight-observations', 0, 12, NULL, NULL, NULL, NULL),
            ('dead01', 'OLD1', 38.00, 27.00, NOW() - INTERVAL '30 minutes', 'flight-observations', 0, 13, 10000, 240, 180, false);
        """;
}
