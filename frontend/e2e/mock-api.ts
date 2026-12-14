import type { Page } from '@playwright/test'

export type MockFlight = {
  icao24: string
  callsign: string
  latitude: number
  longitude: number
  positionUpdatedAtUtc: string
  barometricAltitudeMeters: number
  groundSpeedMetersPerSecond: number
  trackDegrees: number
  onGround: boolean
}

// Batı Avrupa'da 3 uçak; ilki İstanbul rota kataloğunda kayıtlı bir THY seferi.
export function mockFlights(now = Date.now()): MockFlight[] {
  const base = { barometricAltitudeMeters: 11000, groundSpeedMetersPerSecond: 230, trackDegrees: 120, onGround: false }
  return [
    { ...base, icao24: '4bc8ce', callsign: 'THY1KM', latitude: 50.1, longitude: 8.6, positionUpdatedAtUtc: new Date(now - 30_000).toISOString() },
    { ...base, icao24: '3c6444', callsign: 'DLH400', latitude: 50.3, longitude: 8.9, positionUpdatedAtUtc: new Date(now - 60_000).toISOString() },
    { ...base, icao24: '400a1b', callsign: 'BAW902', latitude: 49.8, longitude: 8.2, positionUpdatedAtUtc: new Date(now - 90_000).toISOString() },
  ]
}

export async function mockBackend(page: Page, flights = mockFlights()): Promise<void> {
  // Dış ağa çıkma: harita döşemeleri ve SignalR bağlantısı kesilir.
  await page.route(/basemaps\.cartocdn\.com|tile\.openstreetmap\.org/, route => route.abort())
  await page.route('**/hubs/**', route => route.abort())

  await page.route('**/api/flights/latest**', route => route.fulfill({ json: flights }))
  await page.route('**/api/flights/archive**', route => route.fulfill({ json: flights }))
  await page.route('**/api/flights/*/sessions**', route => {
    const icao24 = new URL(route.request().url()).pathname.split('/')[3]
    const flight = flights.find(f => f.icao24 === icao24) ?? flights[0]
    const observations = Array.from({ length: 5 }, (_, i) => ({
      ...flight,
      latitude: flight.latitude - (4 - i) * 0.1,
      positionUpdatedAtUtc: new Date(Date.parse(flight.positionUpdatedAtUtc) - (4 - i) * 60_000).toISOString(),
    }))
    return route.fulfill({
      json: [{
        icao24: flight.icao24, callsign: flight.callsign, observationCount: observations.length, observations,
        startTimeUtc: observations[0].positionUpdatedAtUtc, endTimeUtc: observations.at(-1)!.positionUpdatedAtUtc,
      }],
    })
  })
  await page.route('**/api/routes/**', route => route.fulfill({
    json: {
      callsign: 'THY1KM',
      origin: { name: 'Istanbul Airport', iata: 'IST', icao: 'LTFM' },
      destination: { name: 'Frankfurt am Main Airport', iata: 'FRA', icao: 'EDDF' },
    },
  }))
  await page.route('**/assistant/support', route => route.fulfill({ json: { answer: 'Merhaba, nasıl yardımcı olabilirim?' } }))
}
