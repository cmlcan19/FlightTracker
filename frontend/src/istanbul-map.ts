import catalog from './istanbul-routes.json'
import type { LatLngTuple } from 'leaflet'

const routes: Record<string, string[]> = catalog.routes
export const continents: Record<string, { name: string; center: LatLngTuple }> = {
  EU: { name: 'Avrupa', center: [53, 16] }, AS: { name: 'Asya', center: [42, 95] },
  AF: { name: 'Afrika', center: [4, 20] }, NA: { name: 'Kuzey Amerika', center: [44, -103] },
  SA: { name: 'Güney Amerika', center: [-13, -59] }, OC: { name: 'Okyanusya', center: [-23, 136] },
  AN: { name: 'Antarktika', center: [-72, 0] },
}
const routeAirports = new Map(Object.entries(catalog.airports).map(([icao, [name, displayCode, code]]) =>
  [icao, { icao, name, displayCode, continent: continents[code] }] as const))

export function istanbulRoute(callsign: string | null) {
  const key = callsign?.trim().toUpperCase()
  if (!key || !Object.hasOwn(routes, key)) return null
  const [origin, destination] = routes[key]
  const outbound = origin === 'LTFM' || origin === 'LTFJ'
  const airport = routeAirports.get(outbound ? destination : origin)
  return airport ? { ...airport, outbound } : null
}

export type AirportCount = { name: string, displayCode: string, inbound: number, outbound: number }
export function countAirport(airportCounts: Map<string, AirportCount>, route: NonNullable<ReturnType<typeof istanbulRoute>>) {
  const { icao, name, displayCode, outbound } = route
  let row = airportCounts.get(icao)
  if (!row) {
    row = { name, displayCode, inbound: 0, outbound: 0 }
    airportCounts.set(icao, row)
  }
  if (outbound) row.outbound++
  else row.inbound++
}

export function showAirports(region: string, airportCounts: Map<string, AirportCount> | undefined) {
  const panel = document.querySelector<HTMLElement>('#airport-counts')!
  panel.hidden = !region
  if (!region) return
  panel.querySelector('strong')!.textContent = region
  const body = panel.querySelector('tbody')!
  const rows = [...(airportCounts?.values() ?? [])].sort((a,b) =>
    b.inbound + b.outbound - a.inbound - a.outbound || a.name.localeCompare(b.name, 'tr'))
  const signature = JSON.stringify(rows)
  if (body.dataset.rows === signature) return
  body.dataset.rows = signature
  body.replaceChildren()
  if (!rows.length) {
    const cell = body.insertRow().insertCell()
    cell.colSpan = 3
    cell.textContent = 'Eşleşen güncel uçuş yok.'
  }
  for (const row of rows) {
    const tr = body.insertRow()
    for (const value of [row.displayCode + ' · ' + row.name, row.outbound, row.inbound])
      tr.insertCell().textContent = String(value)
  }
}
