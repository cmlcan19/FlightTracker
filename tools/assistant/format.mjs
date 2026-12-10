import { describePosition } from './routes.mjs'

const local = new Intl.DateTimeFormat('tr-TR', {
  timeZone: 'Europe/Istanbul', dateStyle: 'medium', timeStyle: 'medium',
})

export function localTime(value) {
  const date = new Date(value)
  return value != null && Number.isFinite(date.getTime()) ? local.format(date) : 'Bilinmiyor'
}

const quantity = (value, unit) => value == null ? 'Bilinmiyor' : value.toFixed(1) + ' ' + unit
export function answer(text, lastObservationUtc, source = 'FlightTracker API / PostgreSQL') {
  return { text, lastObservationUtc, source }
}

export function observation(row) {
  return [
    'Uçuş: ' + (row.callsign?.trim() || 'Çağrı kodu bilinmiyor') + ' · ' + row.icao24,
    'Konum: ' + describePosition(row.latitude, row.longitude),
    'İrtifa: ' + quantity(row.barometricAltitudeMeters, 'm'),
    'Yer hızı: ' + quantity(row.groundSpeedMetersPerSecond == null ? null : row.groundSpeedMetersPerSecond * 3.6, 'km/sa'),
    'Gözlem: ' + localTime(row.positionUpdatedAtUtc) + ' (Türkiye)',
  ].join('\n')
}

export function rangeText(label, data) {
  if (!data.observations) return label + ' · Eşleşen gözlem yok.'
  return [
    label,
    'Gözlem: ' + data.observations,
    'Benzersiz uçak: ' + data.uniqueAircraft,
    'Benzersiz çağrı kodu: ' + data.uniqueCallsigns,
    'Tahmini sefer oturumu: ' + data.estimatedSessions,
  ].join('\n')
}

export function measurements(points, args, scope) {
  const last = points.at(-1)
  const altitude = point => point.altitude
  const speed = point => point.speed == null ? null : point.speed * 3.6
  const series = (title, field, unit) => {
    const values = points.map(field).filter(value => value != null)
    if (!values.length) return title + ': Ölçüm yok.'
    if (values.length === 1) return title + ': ' + quantity(values[0], unit) + ' · eğilim için ek ölçüm gerekli.'
    return title + ': ' + quantity(values[0], unit) + ' → ' + quantity(values.at(-1), unit) +
      ' · gözlenen aralık ' + quantity(Math.min(...values), unit) + ' – ' + quantity(Math.max(...values), unit)
  }
  const lines = [scope.callsign || scope.icao24]
  if (args.metric === 'summary' || args.metric === 'altitude') lines.push(series('İrtifa', altitude, 'm'))
  if (args.metric === 'summary' || args.metric === 'speed') lines.push(series('Yer hızı', speed, 'km/sa'))
  if (args.metric === 'summary' || args.metric === 'position') lines.push('Konum: ' + describePosition(last.lat, last.lon))
  return answer(lines.join('\n'), new Date(last.time).toISOString(), 'FlightTracker API / PostgreSQL (seçili uçuş örnekleri)')
}
