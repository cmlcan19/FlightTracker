using FlightTracker.Consumer;
using Npgsql;
using Xunit;

namespace FlightTracker.Tests;

public class ConsumerErrorClassificationTests
{
    [Theory]
    [InlineData("22001", true)] // string_data_right_truncation
    [InlineData("23514", true)] // check_violation
    [InlineData("23502", true)] // not_null_violation
    [InlineData("08006", false)] // connection_failure
    [InlineData("57P01", false)] // admin_shutdown
    [InlineData("40001", false)] // serialization_failure
    public void Permanent_Data_Errors_Are_Sent_To_Dlq(string sqlState, bool expected)
    {
        var error = new PostgresException("test", "ERROR", "ERROR", sqlState);

        Assert.Equal(expected, Worker.IsPermanentDataError(error));
    }
}
