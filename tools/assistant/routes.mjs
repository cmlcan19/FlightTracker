import { readFileSync } from 'node:fs'

const { routes, airports } = JSON.parse(readFileSync(
  new URL('../../frontend/src/istanbul-routes.json', import.meta.url), 'utf8'))
const geoFile = process.env.FLIGHT_AIRPORT_DATA
const defaultGeo = new URL('./airport-geography.json', import.meta.url)
let geography = {}
try {
  geography = JSON.parse(readFileSync(geoFile || defaultGeo, 'utf8'))
} catch (error) {
  if (geoFile || error.code !== 'ENOENT') throw error
}
airports.LTFM = ['İstanbul Havalimanı', 'IST', 'EU']
airports.LTFJ = ['Sabiha Gökçen', 'SAW', 'AS']
const istanbul = new Set(['LTFM', 'LTFJ'])
const airportCodes = new Map(Object.entries(airports).flatMap(([icao, [, iata]]) =>
  [[icao, icao], ...(iata ? [[iata, icao]] : [])]))
const countriesTr = new Intl.DisplayNames(['tr'], { type: 'region' })
const countriesEn = new Intl.DisplayNames(['en'], { type: 'region' })

function normalize(value) {
  return value.toLocaleLowerCase('tr').normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').trim()
}

function airportMatches(icao, filters) {
  const [name, , continent] = airports[icao] ?? []
  const geo = geography[icao]
  if (filters.otherAirport && airportCodes.get(filters.otherAirport) !== icao &&
      (!name || !normalize(name).includes(normalize(filters.otherAirport)))) return false
  if (filters.region && continent !== filters.region) return false
  if (filters.city && (!geo?.city || ![geo.city, ...geo.city.split(/[(),/]/)]
    .some(city => normalize(city) === normalize(filters.city)))) return false
  if (filters.country && (!geo?.country || ![geo.country, countriesTr.of(geo.country), countriesEn.of(geo.country)]
    .some(value => normalize(value) === normalize(filters.country)))) return false
  return true
}

export function validateRouteFilters(filters) {
  if (filters.airport && filters.airport !== 'BOTH' && !istanbul.has(airportCodes.get(filters.airport))) {
    throw new Error('İstanbul havalimanı için IST veya SAW seçin.')
  }
  if ((filters.city || filters.country) && !Object.keys(geography).length) {
    throw new Error('Şehir ve ülke meta verisi kullanılamıyor.')
  }
}

export function routeMatches(callsign, filters) {
  const route = Object.hasOwn(routes, callsign) ? routes[callsign] : null
  if (!route) return []
  const [departure, arrival] = route
  const specific = filters.airport && airportCodes.get(filters.airport)
  return [
    { icao: arrival, other: departure, direction: 'arrival' },
    { icao: departure, other: arrival, direction: 'departure' },
  ].filter(leg => istanbul.has(leg.icao) && (!specific || leg.icao === specific) &&
    (!filters.direction || filters.direction === leg.direction) && airportMatches(leg.other, filters))
}

export function routeCallsigns(filters) {
  validateRouteFilters(filters)
  return Object.keys(routes).filter(code => /^[A-Z0-9]{1,8}$/.test(code) && routeMatches(code, filters).length)
}

const geoAirports = Object.entries(geography).filter(([, geo]) =>
  Number.isFinite(geo.lat) && Math.abs(geo.lat) <= 90 && Number.isFinite(geo.lon) && Math.abs(geo.lon) <= 180)

export function describePosition(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 'Konum bilinmiyor'
  const rad = angle => angle * Math.PI / 180
  let nearest
  let distance = 25
  for (const [icao, geo] of geoAirports) {
    const a = Math.sin(rad(geo.lat - lat) / 2) ** 2 +
      Math.cos(rad(lat)) * Math.cos(rad(geo.lat)) * Math.sin(rad(geo.lon - lon) / 2) ** 2
    const km = 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)))
    if (km < distance) {
      nearest = airports[icao]?.[0] ?? icao
      distance = km
    }
  }
  const coordinates = lat.toFixed(4) + ', ' + lon.toFixed(4)
  return nearest
    ? coordinates + ' · ' + nearest + ' havalimanına yaklaşık ' + distance.toFixed(1) + ' km (OurAirports)'
    : coordinates + ' · doğrulanabilir yakın yer bilgisi yok'
}

export function groupedRouteCallsigns(filters) {
  const groups = { istArrivals: [], istDepartures: [], sawArrivals: [], sawDepartures: [] }
  for (const code of routeCallsigns(filters)) {
    for (const leg of routeMatches(code, filters)) {
      const airport = leg.icao === 'LTFM' ? 'ist' : 'saw'
      groups[airport + (leg.direction === 'arrival' ? 'Arrivals' : 'Departures')].push(code)
    }
  }
  return groups
}
