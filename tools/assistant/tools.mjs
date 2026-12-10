import { postJson } from './http.mjs'
import { routeCallsigns, groupedRouteCallsigns } from './routes.mjs'
import { answer, measurements, observation, rangeText } from './format.mjs'

export { routeCallsigns }
const date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }
const callsign = { type: 'string', pattern: '^[A-Z0-9]{1,8}$', description: 'ICAO callsign, e.g. THY123' }
const enumString = (...values) => ({ type: 'string', enum: values })
const routeFields = {
  airport: enumString('IST', 'SAW', 'LTFM', 'LTFJ', 'BOTH'),
  direction: enumString('arrival', 'departure'),
  otherAirport: { type: 'string', maxLength: 80, description: 'Other endpoint ICAO, IATA or airport name' },
  city: { type: 'string', maxLength: 80, description: 'Other endpoint municipality' },
  country: { type: 'string', maxLength: 80, description: 'Other endpoint country name or ISO alpha-2' },
  region: { ...enumString('EU', 'AS', 'AF', 'NA', 'SA', 'OC', 'AN'), description: 'Continent: EU Europe, AS Asia, AF Africa, NA North America, SA South America, OC Oceania, AN Antarctica' },
}

function entry(description, properties, required, run, prepare) {
  return { description, properties, required, run, prepare }
}

function flightRange(args, from, to, scope) {
  const result = { from, to }
  if (args.callsign) result.callsign = args.callsign
  if (scope?.icao24 || args.icao24) result.icao24 = scope?.icao24 ?? args.icao24.toLowerCase()
  const filters = Object.fromEntries(Object.entries(args).filter(([key]) => Object.hasOwn(routeFields, key)))
  if (Object.keys(filters).length) result.routeCallsigns = routeCallsigns(filters)
  return result
}

const routeSource = 'FlightTracker API / PostgreSQL + statik İstanbul çağrı kodu eşleştirmesi'
const routeNotice = 'Gelen/giden yönü statik rota eşleşmesine dayanır. Kalkış ve varış olayları doğrulanmamıştır.'
const sessionNotice = 'Sefer tahmini, gözlemler arasında 15 dakikayı aşan boşluk veya bilinen çağrı kodu değişimiyle ayrılan oturumlara dayanır.'
const rangeFields = {
  callsign,
  icao24: { type: 'string', pattern: '^[0-9A-F]{6}$' },
  ...routeFields,
}

const helpTopics = new Map([
  ['liveMap', 'Canlı Harita yakın zamanda alınan uçak gözlemlerini gösterir. Haritada bir uçak seçerek son gözlem ve ölçümlerini açabilirsiniz.'],
  ['archive', 'Geçmiş Kayıtlar görünümünde başlangıç ve bitiş zamanını seçin. Uçuş Asistanına Türkiye takvim tarihleriyle tarih aralığı veya iki gün karşılaştırması sorabilirsiniz.'],
  ['flightAssistant', 'Haritada bir uçak seçip Uçuş Asistanını açın. Seçili uçağın kaydedilmiş konumunu, irtifasını veya yer hızındaki değişimi sorabilirsiniz.'],
  ['dataSource', 'Uçak konumları OpenSky gözlemlerinden gelir. Son gözlem zamanı ve örnek kapsamı yanıtın altında yer alır. İstanbul rota yönleri statik çağrı kodu eşleşmelerine dayanır.'],
])

export function createTools(api, scope) {
  const tools = new Map([
    ['getFlightTrackerHelp', entry('Product help: how to use the map, archive, assistant, or understand data sources.', {
      topic: enumString(...helpTopics.keys()),
    }, ['topic'], args => answer(helpTopics.get(args.topic), null, 'FlightTracker kullanım bilgileri'))],
    ['getFlightStatistics', entry('Current worldwide observed aircraft by ground status.', {}, [], async () => {
      const data = await api('/api/flights/statistics/current')
      return answer(data.total
        ? ['Güncel gözlenen uçak: ' + data.total, 'Havada: ' + data.airborne, 'Yerde: ' + data.onGround,
          'Durumu bilinmiyor: ' + data.unknown].join('\n')
        : 'Son 10 dakikada uçak gözlemi bulunamadı.', data.lastObservationUtc)
    })],
    ['getFlightByCallsign', entry('Current observations for a callsign. Use for live position, altitude or speed.', { callsign }, ['callsign'], async args => {
      const data = await api('/api/flights/by-callsign/' + args.callsign)
      return answer(data.length ? data.map(observation).join('\n\n')
        : args.callsign + ' için güncel gözlem bulunamadı.', data[0]?.positionUpdatedAtUtc)
    })],
    ['getIstanbulFlights', entry('Current airborne aircraft with static IST/SAW route matches. Direction is relative to Istanbul.', routeFields, [], async (args, routes) => {
      const data = await api('/api/flights/statistics/istanbul', postJson(routes))
      const lines = data.total ? [
        'IST · Gelen: ' + data.istArrivals + ' · Giden: ' + data.istDepartures,
        'SAW · Gelen: ' + data.sawArrivals + ' · Giden: ' + data.sawDepartures,
        'Toplam benzersiz uçak: ' + data.total,
      ] : ['Filtreyle eşleşen güncel havadaki uçak gözlemi yok.']
      return answer([routeLabel(args), ...lines, routeNotice].filter(Boolean).join('\n'), data.lastObservationUtc, routeSource)
    }, groupedRouteCallsigns)],
    ['getFlightHistory', entry('Historical counts and optional latest 10 observations. Inclusive Istanbul dates; airport filters use static Istanbul routes.', {
      from: date, to: date, includeHistory: { type: 'boolean' }, ...rangeFields,
    }, ['from'], async (args, range) => {
      const data = await api('/api/flights/statistics/range', postJson(range))
      const filtered = Object.hasOwn(range, 'routeCallsigns')
      const lines = [rangeText(label(range, args), data), sessionNotice]
      if (filtered) lines.push(routeNotice)
      if (data.history.length) lines.push('Son eşleşen gözlemler:', ...data.history.map(observation))
      return answer(lines.join('\n\n'), data.lastObservationUtc, filtered ? routeSource : undefined)
    }, args => ({ ...flightRange(args, args.from, args.to ?? args.from, scope), includeHistory: args.includeHistory ?? false }))],
    ['compareFlightPeriods', entry('Compare two inclusive Istanbul dates or periods. Omit end dates for single days.', {
      firstFrom: date, firstTo: date, secondFrom: date, secondTo: date, ...rangeFields,
    }, ['firstFrom', 'secondFrom'], async (args, ranges) => {
      const { first, second } = await api('/api/flights/statistics/compare', postJson(ranges))
      const filtered = Object.hasOwn(ranges.first, 'routeCallsigns')
      const lines = [rangeText(label(ranges.first, args), first), rangeText(label(ranges.second, args), second)]
      if (first.observations && second.observations) {
        lines.push('Fark (ikinci dönem − ilk dönem) · Gözlem: ' + (second.observations - first.observations) +
          ' · Benzersiz uçak: ' + (second.uniqueAircraft - first.uniqueAircraft) +
          ' · Çağrı kodu: ' + (second.uniqueCallsigns - first.uniqueCallsigns) +
          ' · Tahmini oturum: ' + (second.estimatedSessions - first.estimatedSessions))
      }
      lines.push(sessionNotice)
      if (filtered) lines.push(routeNotice)
      const last = [first.lastObservationUtc, second.lastObservationUtc].filter(Boolean)
        .sort((a, b) => Date.parse(b) - Date.parse(a))[0]
      return answer(lines.join('\n\n'), last, filtered ? routeSource : undefined)
    }, args => ({
      first: flightRange(args, args.firstFrom, args.firstTo ?? args.firstFrom, scope),
      second: flightRange(args, args.secondFrom, args.secondTo ?? args.secondFrom, scope),
    }))],
  ])
  if (scope) {
    tools.set('getSelectedFlightMeasurements', entry('Selected aircraft sampled measurements. Use this for its speed, altitude, trend, or position.', {
      metric: enumString('summary', 'altitude', 'speed', 'position'),
    }, ['metric'], async args => {
      if (!scope.times.length) return answer('Seçili uçuş için konum zamanı bilinmiyor.')
      const rows = await api('/api/flights/' + scope.icao24 + '/samples', postJson(scope.times))
      if (!rows.length) return answer('Seçili uçuş için kaydedilmiş konum gözlemi bulunamadı.')
      const points = rows.map(row => ({
        time: Date.parse(row.positionUpdatedAtUtc),
        altitude: row.barometricAltitudeMeters, speed: row.groundSpeedMetersPerSecond,
        lat: row.latitude, lon: row.longitude,
      }))
      return measurements(points, args, { ...scope, callsign: rows.at(-1).callsign?.trim() })
    }))
  }
  return tools
}

function routeLabel(args) {
  return [args.airport === 'BOTH' ? 'IST / SAW' : args.airport, args.direction === 'arrival' ? 'gelen' : args.direction === 'departure' ? 'giden' : null,
    args.otherAirport, args.city, args.country, args.region].filter(Boolean).join(' · ')
}

function label(range, args) {
  return [range.from + ' – ' + range.to + ' (Türkiye)', range.callsign, range.icao24, routeLabel(args)].filter(Boolean).join(' · ')
}

export function toolSchemas(tools) {
  return [...tools].map(([name, tool]) => ({
    type: 'function',
    function: {
      name, description: tool.description,
      parameters: { type: 'object', properties: tool.properties, required: tool.required, additionalProperties: false },
    },
  }))
}

const regions = new Map([
  ['europe', 'EU'], ['avrupa', 'EU'], ['asia', 'AS'], ['asya', 'AS'],
  ['africa', 'AF'], ['afrika', 'AF'], ['north america', 'NA'], ['kuzey amerika', 'NA'],
  ['south america', 'SA'], ['güney amerika', 'SA'], ['oceania', 'OC'], ['okyanusya', 'OC'],
  ['antarctica', 'AN'], ['antarktika', 'AN'],
])
const directions = new Map([
  ['arrivals', 'arrival'], ['incoming', 'arrival'], ['gelen', 'arrival'],
  ['departures', 'departure'], ['outgoing', 'departure'], ['giden', 'departure'],
])

function normalizeArgument(key, value) {
  if (key === 'region') return regions.get(value.toLocaleLowerCase('tr')) ?? value.toUpperCase()
  if (key === 'direction') {
    const lower = value.toLocaleLowerCase('tr')
    return directions.get(lower) ?? lower
  }
  return ['callsign', 'icao24', 'airport', 'otherAirport'].includes(key) ? value.toUpperCase() : value
}

function validate(tool, raw) {
  const args = typeof raw === 'string' && raw.length <= 1800 ? JSON.parse(raw) : raw
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      tool.required.some(key => !Object.hasOwn(args, key))) throw new Error('Araç parametreleri eksik.')
  const validated = Object.create(null)
  for (const [key, rawValue] of Object.entries(args)) {
    const rule = Object.hasOwn(tool.properties, key) && tool.properties[key]
    if (!rule || typeof rawValue !== rule.type) throw new Error('Araç parametreleri geçersiz.')
    const value = rule.type === 'string' ? rawValue.trim() : rawValue
    const normalized = normalizeArgument(key, value)
    if (rule.type === 'string' && (!value || value.length > (rule.maxLength ?? 32) ||
        (rule.enum && !rule.enum.includes(normalized)) ||
        (rule.pattern && !new RegExp(rule.pattern).test(normalized)))) {
      throw new Error('Araç parametreleri geçersiz.')
    }
    validated[key] = normalized
  }
  return validated
}

export async function dispatch(tools, calls) {
  if (!Array.isArray(calls) || calls.length > 3) throw new Error('En fazla üç araç çağrısı yapılabilir.')
  const unique = new Map()
  for (const call of calls) {
    const name = call?.function?.name
    const tool = tools.get(name)
    if (!tool) throw new Error('Araç kullanılamıyor.')
    const args = validate(tool, call.function.arguments ?? {})
    const prepared = tool.prepare?.(args)
    const key = JSON.stringify([name, Object.entries(args).sort(([first], [second]) => first.localeCompare(second))])
    unique.set(key, { tool, args, prepared })
  }
  const results = await Promise.allSettled([...unique.values()].map(async ({ tool, args, prepared }) => ({
    ...await tool.run(args, prepared), args,
  })))
  if (results.every(result => result.status === 'rejected') && results.length) throw results[0].reason
  return results.map(result => result.status === 'fulfilled' ? result.value :
    answer('Bir araç sorgusu tamamlanamadı. Tarihleri ve servis durumunu kontrol edin.', null, 'FlightTracker'))
}
