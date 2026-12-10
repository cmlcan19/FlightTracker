using FlightTracker.Producer.Services;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace FlightTracker.Tests;

public class OpenSkyClientTests
{
    [Fact]
    public void Parse_Keeps_Only_Valid_Positions_And_Normalizes_Fields()
    {
        const string json = """
            {
              "time": 1700000000,
              "states": [
                ["4BC8CE", "THY123  ", "Turkey", 1699999990, 1699999995, 28.8, 41.2, 10000.0, false, 230.5, 90.0],
                ["abcdef", null, "X", null, 1699999995, null, 41.2, null, null, null, null],
                ["123456", "", "X", 1699999990, 1699999995, 29.0, 95.0, null, true, null, null],
                ["short"]
              ]
            }
            """;

        var flights = OpenSkyClient.Parse(json);

        var flight = Assert.Single(flights);
        Assert.Equal("4bc8ce", flight.Icao24);
        Assert.Equal("THY123", flight.Callsign);
        Assert.Equal(41.2, flight.Latitude);
        Assert.Equal(28.8, flight.Longitude);
        Assert.Equal(DateTimeOffset.FromUnixTimeSeconds(1699999990), flight.PositionUpdatedAtUtc);
        Assert.False(flight.OnGround);
    }

    [Fact]
    public void Parse_Handles_Null_States()
    {
        Assert.Empty(OpenSkyClient.Parse("""{"time": 1700000000, "states": null}"""));
    }

    [Theory]
    [InlineData(40, 27, 42, 30, 1)]   // 6 kare derece
    [InlineData(36, 26, 42, 45, 3)]   // Türkiye: 114 kare derece
    [InlineData(-90, -180, 90, 180, 4)]
    public void BoundingBox_Credit_Cost_Follows_OpenSky_Table(
        double laMin, double loMin, double laMax, double loMax, int expected)
    {
        Assert.Equal(expected, new BoundingBox(laMin, loMin, laMax, loMax).CreditCost);
    }

    [Fact]
    public void Options_Require_Both_Client_Id_And_Secret()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["OpenSky:BaseUrl"] = "https://opensky-network.org/api/",
                ["OpenSky:ClientId"] = "only-id"
            })
            .Build();

        Assert.Throws<InvalidOperationException>(() => OpenSkyOptions.From(configuration));
    }

    [Fact]
    public void Options_Reject_Inverted_Bounding_Box()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["OpenSky:BaseUrl"] = "https://opensky-network.org/api/",
                ["OpenSky:BoundingBox:LaMin"] = "42",
                ["OpenSky:BoundingBox:LoMin"] = "26",
                ["OpenSky:BoundingBox:LaMax"] = "36",
                ["OpenSky:BoundingBox:LoMax"] = "45"
            })
            .Build();

        Assert.Throws<InvalidOperationException>(() => OpenSkyOptions.From(configuration));
    }
}
