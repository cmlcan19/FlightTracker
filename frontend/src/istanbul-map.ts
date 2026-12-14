import type { LatLngTuple } from 'leaflet'

let routes: Record<string, string[]> = {}
export const continents: Record<string, { name: string; center: LatLngTuple }> = {
  EU: { name: 'Avrupa', center: [53, 16] }, AS: { name: 'Asya', center: [42, 95] },
  AF: { name: 'Afrika', center: [4, 20] }, NA: { name: 'Kuzey Amerika', center: [44, -103] },
  SA: { name: 'Güney Amerika', center: [-13, -59] }, OC: { name: 'Okyanusya', center: [-23, 136] },
  AN: { name: 'Antarktika', center: [-72, 0] },
}
type RouteAirport = { icao: string, name: string, displayCode: string, continent: typeof continents[string] }
let routeAirports = new Map<string, RouteAirport>()
let catalogPromise: Promise<void> | undefined
let catalogLoaded = false

export const routeCatalogLoaded = () => catalogLoaded

// Rota kataloğu büyük olduğu için ayrı bir parça olarak, ilk ihtiyaçta yüklenir.
export function loadRouteCatalog(): Promise<void> {
  catalogPromise ??= import('./istanbul-routes.json').then(({ default: catalog }) => {
    routes = catalog.routes as Record<string, string[]>
    routeAirports = new Map(Object.entries(catalog.airports as Record<string, string[]>).map(([icao, [name, displayCode, code]]) =>
      [icao, { icao, name, displayCode, continent: continents[code] }] as const))
    catalogLoaded = true
  })
  catalogPromise.catch(() => { catalogPromise = undefined })
  return catalogPromise
}

export function istanbulRoute(callsign: string | null) {
  const key = callsign?.trim().toUpperCase()
  if (!key || !Object.hasOwn(routes, key)) return null
  const [origin, destination] = routes[key]
  const outbound = origin === 'LTFM' || origin === 'LTFJ'
  const airport = routeAirports.get(outbound ? destination : origin)
  const hub = outbound ? origin : destination
  if (hub !== 'LTFM' && hub !== 'LTFJ') return null
  return airport ? { ...airport, outbound, hub: hub === 'LTFM' ? 'IST' : 'SAW' } : null
}

const columns = ['IST/inbound', 'SAW/inbound', 'IST/outbound', 'SAW/outbound'] as const
type RouteColumn = typeof columns[number]
type FlightLink = { icao24: string, callsign: string | null }
export type AirportCount = { name: string, displayCode: string, key: string, total: number, flights: Record<RouteColumn, FlightLink[]> }
export function countAirport(airportCounts: Map<string, AirportCount>, route: NonNullable<ReturnType<typeof istanbulRoute>>, flight: FlightLink) {
  const { icao, name, displayCode, outbound, hub } = route
  let row = airportCounts.get(icao)
  if (!row) {
    row = { name, displayCode, key: icao, total: 0, flights: { 'IST/inbound': [], 'SAW/inbound': [], 'IST/outbound': [], 'SAW/outbound': [] } }
    airportCounts.set(icao, row)
  }
  const column: RouteColumn = `${hub === 'IST' ? 'IST' : 'SAW'}/${outbound ? 'outbound' : 'inbound'}`
  row.flights[column].push({ icao24: flight.icao24, callsign: flight.callsign })
  row.total++
}

export function showAirports(region: string, airportCounts: Map<string, AirportCount> | undefined, selected = '') {
  const panel = document.querySelector<HTMLElement>('#airport-counts')!
  panel.hidden = !region
  if (!region) return
  panel.querySelector('strong')!.textContent = region
  const body = panel.querySelector('tbody')!
  const rows = [...(airportCounts?.values() ?? [])].sort((a,b) =>
    b.total - a.total || a.name.localeCompare(b.name, 'tr'))
  const signature = selected + JSON.stringify(rows)
  if (body.dataset.rows === signature) return
  body.dataset.rows = signature
  body.replaceChildren()
  if (!rows.length) {
    const cell = body.insertRow().insertCell()
    cell.colSpan = 5
    cell.textContent = 'Eşleşen güncel uçuş yok.'
  }
  for (const row of rows) {
    const tr = body.insertRow()
    tr.insertCell().textContent = row.displayCode + ' · ' + row.name
    for (const column of columns) {
      const cell = tr.insertCell()
      const flights = row.flights[column]
      if (!flights.length) { cell.textContent = '0'; continue }
      const button = document.createElement('button')
      const key = row.key + '/' + column
      button.dataset.routeKey = key
      button.setAttribute('aria-expanded', String(key === selected))
      const [hub, direction] = column.split('/')
      const fromTo = direction === 'outbound' ? hub + ' → ' + row.displayCode : row.displayCode + ' → ' + hub
      button.setAttribute('aria-label', fromTo + ' · ' + flights.length + ' uçuş')
      button.textContent = String(flights.length)
      cell.append(button)
    }
    for (const column of columns) {
      if (selected !== row.key + '/' + column || !row.flights[column].length) continue
      const cell = body.insertRow().insertCell()
      cell.colSpan = 5
      for (const flight of row.flights[column]) {
        const button = document.createElement('button')
        button.dataset.aircraft = flight.icao24
        button.textContent = flight.callsign?.trim() || flight.icao24
        cell.append(button)
      }
    }
  }
}
