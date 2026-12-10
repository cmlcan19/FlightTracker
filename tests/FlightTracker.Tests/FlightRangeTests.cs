using FlightTracker.Api.Models;
using Xunit;

namespace FlightTracker.Tests;

public class FlightRangeTests
{
    [Fact]
    public void UsesInclusiveIstanbulDatesAndExclusiveUtcEnd()
    {
        var range = Assert.IsType<FlightRange>(FlightRange.Parse(new("2026-12-10", "2026-12-10", " thy123 ", null, null)));
        Assert.Equal(DateTimeOffset.Parse("2026-12-09T21:00:00Z"), range.FromUtc);
        Assert.Equal(DateTimeOffset.Parse("2026-12-10T21:00:00Z"), range.ToUtc);
        Assert.Equal("THY123", range.Callsign);
    }

    [Theory]
    [InlineData("2026-12-11", "2026-12-10", null)]
    [InlineData("2026-10-01", "2026-11-01", null)]
    [InlineData("2026-12-10", "2026-12-10", "THY';--")]
    public void RejectsInvalidRangesAndCallsigns(string from, string to, string? callsign) =>
        Assert.Null(FlightRange.Parse(new(from, to, callsign, null, null)));
}
