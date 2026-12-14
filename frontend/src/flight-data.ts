import { FRESH_MS, type FlightObservation } from './types'

export function positionTime(flight: FlightObservation): number {
  const time = flight.positionUpdatedAtUtc
    ? Date.parse(flight.positionUpdatedAtUtc)
    : NaN

  return Number.isFinite(time) ? time : -Infinity
}

export function isFresh(flight: FlightObservation): boolean {
  const age = Date.now() - positionTime(flight)

  return Number.isFinite(age)
    && age >= -60_000
    && age <= FRESH_MS
}

export function hasPosition(flight: FlightObservation): boolean {
  return Number.isFinite(flight.latitude)
    && Number.isFinite(flight.longitude)
    && Math.abs(flight.latitude) <= 90
    && Math.abs(flight.longitude) <= 180
}

export function flightMetrics(flight: FlightObservation) {
  const a = flight.barometricAltitudeMeters
  const s = flight.groundSpeedMetersPerSecond
  const t = flight.trackDegrees

  return {
    altitude: typeof a === 'number' && Number.isFinite(a)
      ? `${Math.round(a).toLocaleString('tr-TR')} m`
      : 'Bilinmiyor',
    speed: typeof s === 'number' && Number.isFinite(s)
      ? `${Math.round(s * 3.6)} km/sa`
      : 'Bilinmiyor',
    direction: typeof t === 'number' && Number.isFinite(t)
      ? `${Math.round(((t % 360) + 360) % 360)}°`
      : 'Bilinmiyor',
    ground: flight.onGround === true
      ? 'Yerde'
      : flight.onGround === false
        ? 'Havada'
        : 'Bilinmiyor',
  }
}

export function flightInfo(flight: FlightObservation): string {
  const { altitude, speed, direction, ground } = flightMetrics(flight)

  return `Barometrik yükseklik: ${altitude} · Yer hızı: ${speed}`
    + ` · Hareket yönü: ${direction} · Durum: ${ground}`
}
