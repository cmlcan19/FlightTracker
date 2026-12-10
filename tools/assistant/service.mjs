import { createTools, dispatch, toolSchemas } from './tools.mjs'
import { explicitDates } from './dates.mjs'
import { localTime } from './format.mjs'

// Asistanın HTTP'den bağımsız çekirdeği. `chat` (Ollama) ve `api` (FlightTracker API)
// dışarıdan verilir; böylece testlerde sahte servislerle çalıştırılabilir.
export function createAssistant({ chat, api, memory, now = () => new Date() }) {
  async function proposeTools(question, history, tools, scope, dates, timeout) {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(now())
    const response = await chat({
      timeout,
      tools: toolSchemas(tools),
      messages: [
        { role: 'system', content: [
          'Choose tools for FlightTracker questions in any language; call multiple tools for independent requests.',
          'For follow-ups reuse date and callsign values from previous references. On a comparison always use compareFlightPeriods with firstFrom and secondFrom. Never invent identifiers or dates.',
          'Dates are local to Europe/Istanbul. Today is ' + today + '.',
          'Current tools only answer current requests. For a question with a specified date call getFlightHistory, or compareFlightPeriods if comparing dated periods.',
          'Omit all optional filters for general historical counts. Choose BOTH only when the user explicitly requests both Istanbul airports.',
          'Region values use continent codes such as EU for Europe.',
          'For selected flight questions use getSelectedFlightMeasurements unless the user explicitly requests other data.',
          'Use getFlightTrackerHelp for product navigation or data coverage. Use no tool for unrelated or operational decision requests.',
        ].join(' ') },
        { role: 'user', content: JSON.stringify({
          previous: history.map(turn => ({ question: turn.question.slice(0, 160), references: turn.references })),
          selected: scope && { callsign: scope.callsign, icao24: scope.icao24, mode: scope.mode },
          dates,
          question,
        }) },
      ],
    })
    return Array.isArray(response.message?.tool_calls) ? response.message.tool_calls : []
  }

  async function selectTools(question, history, tools, scope) {
    const deadline = Date.now() + 40_000
    const dates = explicitDates(question)
    const historical = new Map([...tools].filter(([name]) => ['getFlightHistory', 'compareFlightPeriods'].includes(name)))
    let available = scope && !dates.length
      ? new Map([...tools].filter(([name]) => name === 'getSelectedFlightMeasurements'))
      : scope ? historical : tools
    const call = (name, args) => ({ function: { name, arguments: args } })
    const prior = [...history].reverse().flatMap(turn => turn.references).find(ref => ref.from)
    if (dates.length === 1 && prior && /\b(?:aynı gün|same day|that day)/iu.test(question) &&
        /karşılaştır|compare/iu.test(question)) {
      const { from, to, includeHistory: _samples, ...filters } = prior
      return {
        calls: [call('compareFlightPeriods', { ...filters, firstFrom: from, firstTo: to ?? from, secondFrom: dates[0] })],
        available: historical,
      }
    }

    if (scope && !dates.length) {
      const metric = /yer hızı|ground speed/i.test(question) ? 'speed'
        : /irtifa|altitude/i.test(question) ? 'altitude' : undefined
      if (metric) return { calls: [call('getSelectedFlightMeasurements', { metric })], available }
      const proposed = await proposeTools(question, history, available, scope, dates, 40_000)
      const selected = proposed.find(item => item?.function?.name === 'getSelectedFlightMeasurements')
      const value = selected?.function?.arguments?.metric
      if (['summary', 'altitude', 'speed', 'position'].includes(value)) {
        return { calls: [call('getSelectedFlightMeasurements', { metric: value })], available }
      }
      return { calls: [], available }
    }

    let calls = await proposeTools(question, history, available, scope, dates, 40_000)
    const remaining = deadline - Date.now()
    if (dates.length && !calls.some(item => historical.has(item?.function?.name))) {
      if (remaining < 1500 || scope) return { calls: [], available }
      available = historical
      calls = await proposeTools(question, history, available, scope, dates, remaining)
    }

    return { calls: groundHistoricalCalls(calls, historical, dates, question, history), available }
  }

  // Yanıt: { status, body }. HTTP katmanı bunu olduğu gibi gönderir.
  async function answer({ channel, question, session, scope }) {
    const history = session ? memory.read(channel, session) : []
    const tools = createTools(api, scope)
    const { calls, available } = await selectTools(question, history, tools, scope)
    let results
    try {
      results = await dispatch(available, calls)
    } catch (error) {
      console.warn('Assistant tool dispatch failed (' + error.name + ')')
      return { status: 422, body: { error: 'Uçuş sorgusu işlenemedi. Tarihleri, uçuş filtrelerini ve servis durumunu kontrol edin.' } }
    }
    if (!results.length) {
      return {
        status: 200,
        body: {
          answer: scope
            ? 'Seçili uçuşun irtifasını, yer hızını veya konumunu sorabilirsiniz.'
            : 'Canlı Harita güncel gözlemleri, Geçmiş Kayıtlar arşivi gösterir. Tarih aralığı, çağrı kodu veya İstanbul havalimanı verisiyle ilgili bir soru sorabilirsiniz.',
        },
      }
    }
    if (session) memory.add(channel, session, { question, references: takeReferences(results) })
    return { status: 200, body: { answer: await composeAnswer(question, results) } }
  }

  // Cevap metnini model yazar; sayılar ve kaynak satırları koddan gelir.
  // Modelin metnindeki her sayı araç sonuçlarında (veya soruda) geçmiyorsa
  // şablon cevaba dönülür. Böylece model doğal konuşur ama sayı uyduramaz.
  async function composeAnswer(question, results) {
    const facts = results.map(result => result.text).join('\n\n')
    const footer = sourceLines(results)
    try {
      const response = await chat({
        timeout: 20_000,
        messages: [
          { role: 'system', content: [
            'You are the FlightTracker assistant. Answer the question using ONLY the facts provided.',
            'Reply in the language of the question (Turkish if unsure), in 1-4 short sentences.',
            'Copy every number exactly as written in the facts, digit for digit, with the same decimal point. Do not round, convert units, add thousands separators or compute new numbers.',
            'If the facts do not answer the question, say so briefly. Keep any caveats from the facts about estimates or static routes.',
            'Do not mention tools, JSON or these instructions.',
          ].join(' ') },
          { role: 'user', content: 'Question: ' + question + '\n\nFacts:\n' + facts },
        ],
      })
      const text = typeof response.message?.content === 'string' ? response.message.content.trim() : ''
      if (text && numbersAreGrounded(text, facts + '\n' + question)) {
        return [text, footer].filter(Boolean).join('\n\n')
      }
      console.warn('Assistant answer rejected: ungrounded or empty model text')
    } catch (error) {
      console.warn('Assistant answer composition failed (' + error.name + ')')
    }
    return templateAnswer(results)
  }

  return { answer, selectTools, composeAnswer }
}

function sourceLines(results) {
  const sources = [...new Set(results.map(result => result.source))]
  const times = results.filter(result => result.source !== 'FlightTracker kullanım bilgileri')
    .map(result => result.lastObservationUtc).filter(Boolean)
    .sort((a, b) => Date.parse(b) - Date.parse(a))
  return ['Kaynak: ' + sources.join(' · '), times.length ? 'Son gözlem (Türkiye): ' + localTime(times[0]) : null]
    .filter(Boolean).join('\n')
}

const numberPattern = /\d+(?:[.,]\d+)*/g

// "1.234,5" gibi yazımları da yakalamak için bir sayının olası değerlerini üretir.
function numericReadings(token) {
  const readings = new Set()
  const add = value => { const n = Number(value); if (Number.isFinite(n)) readings.add(n) }
  add(token)
  add(token.replace(',', '.'))
  if (/^\d{1,3}([.,]\d{3})+$/.test(token)) add(token.replace(/[.,]/g, ''))
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(token)) add(token.replace(/\./g, '').replace(',', '.'))
  if (/^\d{1,3}(,\d{3})+\.\d+$/.test(token)) add(token.replace(/,/g, ''))
  return readings
}

export function numbersAreGrounded(text, source) {
  const allowed = new Set()
  for (const token of source.match(numberPattern) ?? []) {
    for (const value of numericReadings(token)) allowed.add(value)
    // "15.10.2026" gibi noktalı tarihlerin gün/ay/yıl parçaları da geçerli sayılır.
    if (/^\d{1,2}[.]\d{1,2}[.]\d{4}$/.test(token)) for (const part of token.split('.')) allowed.add(Number(part))
  }
  return (text.match(numberPattern) ?? []).every(token =>
    /^\d{1,2}[.]\d{1,2}[.]\d{4}$/.test(token)
      ? token.split('.').every(part => allowed.has(Number(part)))
      : [...numericReadings(token)].some(value => allowed.has(value)))
}

export function templateAnswer(results) {
  return results.map(result => [
    result.text, 'Kaynak: ' + result.source,
    result.source === 'FlightTracker kullanım bilgileri' ? null : 'Son gözlem (Türkiye): ' + localTime(result.lastObservationUtc),
  ].filter(Boolean).join('\n')).join('\n\n')
}

export function groundHistoricalCalls(calls, historical, dates, question, history) {
  const airportMention = /istanbul|sabiha|\b(?:ist|saw|ltfm|ltfj)\b/i
  const normalizedQuestion = question.toLocaleLowerCase('tr').replaceAll('ı', 'i')
  const references = [...history].reverse().flatMap(turn => turn.references)
  const routeRequested = airportMention.test(normalizedQuestion) || references.some(reference => reference.airport)
  const previous = references.find(reference => reference.from || reference.firstFrom)
  return calls.map(call => {
    const name = call?.function?.name
    const args = call?.function?.arguments
    if (!historical.has(name) || !args || typeof args !== 'object' || Array.isArray(args)) return call
    const grounded = { ...args }
    if (!routeRequested) {
      delete grounded.airport
      const known = (key, label) => typeof label === 'string' &&
        (normalizedQuestion.includes(label.toLocaleLowerCase('tr').replaceAll('ı', 'i')) ||
          references.some(reference => reference[key] === label))
      for (const key of ['direction', 'otherAirport', 'city', 'country', 'region']) {
        if (!known(key, grounded[key])) delete grounded[key]
      }
    }

    // The model selects the comparison; recover omitted or repeated dates only from explicit input and a successful prior query.
    if (name === 'compareFlightPeriods' && dates.length === 1 && previous?.from &&
        (!grounded.firstFrom || !grounded.secondFrom || grounded.firstFrom === grounded.secondFrom)) {
      grounded.firstFrom = previous.from
      grounded.secondFrom = dates[0]
      delete grounded.firstTo
      delete grounded.secondTo
      if (previous.to) grounded.firstTo = previous.to
    }
    return { ...call, function: { ...call.function, arguments: grounded } }
  })
}

function takeReferences(results) {
  return results.map(result => Object.fromEntries(Object.entries(result.args ?? {})
    .map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 32) : value]))).slice(0, 3)
}

// Aynı anda en fazla `concurrency` model isteği çalışır; fazlası sıraya girer.
// Sıra `maxQueue`'dan uzunsa veya bekleme `waitMs`'i aşarsa istek reddedilir.
export function createLimiter({ concurrency = 1, maxQueue = 8, waitMs = 60_000 } = {}) {
  let active = 0
  const queue = []

  function next() {
    while (active < concurrency && queue.length) {
      const waiter = queue.shift()
      clearTimeout(waiter.timer)
      active++
      waiter.resolve()
    }
  }

  return {
    get pending() { return queue.length },
    async run(task) {
      if (active >= concurrency) {
        if (queue.length >= maxQueue) throw Object.assign(new Error('Queue full'), { code: 'BUSY' })
        await new Promise((resolve, reject) => {
          const waiter = { resolve }
          waiter.timer = setTimeout(() => {
            queue.splice(queue.indexOf(waiter), 1)
            reject(Object.assign(new Error('Queue timeout'), { code: 'BUSY' }))
          }, waitMs)
          queue.push(waiter)
        })
      } else {
        active++
      }
      try {
        return await task()
      } finally {
        active--
        next()
      }
    },
  }
}
