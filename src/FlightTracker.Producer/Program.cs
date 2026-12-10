using FlightTracker.Producer;
using FlightTracker.Producer.Services;

var builder = Host.CreateApplicationBuilder(args);

var openSky = OpenSkyOptions.From(builder.Configuration);

var timeoutSeconds = builder.Configuration.GetValue<int>(
    "OpenSky:TimeoutSeconds");

if (timeoutSeconds <= 0)
{
    throw new InvalidOperationException(
        "OpenSky:TimeoutSeconds sıfırdan büyük olmalıdır.");
}

builder.Services.AddSingleton(openSky);

builder.Services.AddHttpClient("OpenSky", client =>
{
    client.BaseAddress = openSky.BaseUrl;
    client.Timeout = TimeSpan.FromSeconds(timeoutSeconds);
});

builder.Services.AddHttpClient("OpenSkyAuth", client =>
{
    client.Timeout = TimeSpan.FromSeconds(timeoutSeconds);
});

builder.Services.AddSingleton<OpenSkyClient>();
builder.Services.AddSingleton<KafkaProducer>();
builder.Services.AddHostedService<Worker>();

var host = builder.Build();
host.Run();
