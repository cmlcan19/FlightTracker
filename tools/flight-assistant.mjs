import http from 'node:http'
import { requestJson, postJson } from './assistant/http.mjs'
import { createMemory } from './assistant/memory.mjs'
import { createAssistant, createLimiter } from './assistant/service.mjs'

const port = Number(process.env.FLIGHT_ASSISTANT_PORT || 43127)
const bind = process.env.FLIGHT_ASSISTANT_BIND || '127.0.0.1'
const ollamaUrl = process.env.OLLAMA_URL || 'http://127.0.0.1:11434'
const apiUrl = process.env.FLIGHT_API_URL || 'http://127.0.0.1:5050'
const model = process.env.OLLAMA_MODEL || 'qwen2.5:3b'
// Modeli bellekte tut: kısa süre boşta kalınca yeniden yükleme saniyeler sürer.
const keepAlive = process.env.OLLAMA_KEEP_ALIVE || '30m'
const localOrigins = new Set((process.env.FLIGHT_ASSISTANT_ORIGINS ||
  'http://flighttracker.bestversion,http://127.0.0.1,http://localhost,http://127.0.0.1:5173').split(','))
// Ollama tek GPU'da istekleri zaten sırayla işler; burada sırayı biz yönetip
// bekleyenlere anında 429 yerine sırayla yanıt veriyoruz.
const limiter = createLimiter({
  concurrency: Number(process.env.FLIGHT_ASSISTANT_CONCURRENCY || 1),
  maxQueue: Number(process.env.FLIGHT_ASSISTANT_QUEUE || 8),
  waitMs: 20_000,
})

function api(path, options) {
  return requestJson('FlightTracker API', new URL(path, apiUrl), { timeout: 31_000, ...options })
}

function chat({ timeout, ...body }) {
  return requestJson('Ollama', new URL('/api/chat', ollamaUrl), {
    timeout,
    ...postJson({
      model, stream: false, keep_alive: keepAlive,
      options: { temperature: 0, num_ctx: 4096, num_predict: 384 },
      ...body,
    }),
  })
}

const assistant = createAssistant({ chat, api, memory: createMemory() })

// Ollama ayakta mı ve model indirilmiş mi?
async function ollamaReady() {
  try {
    const { models } = await requestJson('Ollama', new URL('/api/tags', ollamaUrl), { timeout: 2_000 })
    return Array.isArray(models) && models.some(item => item?.name === model || item?.model === model)
  } catch {
    return false
  }
}

function allowedOrigin(req) {
  if (!req.headers.origin) return true
  try {
    const origin = new URL(req.headers.origin)
    return ['http:', 'https:'].includes(origin.protocol) &&
      (origin.host === req.headers.host || (bind === '127.0.0.1' && localOrigins.has(origin.origin)))
  } catch {
    return false
  }
}

const scopeFrom = input => {
  const times = input.times
  if (!['live', 'archive'].includes(input.mode) || typeof input.icao24 !== 'string' ||
      !/^[a-f0-9]{6}$/i.test(input.icao24) || !Array.isArray(times) || times.length > 20 ||
      !times.every(time => Number.isSafeInteger(time) && time >= 0 && time <= 253402300799999)) return null
  const callsign = String(input.callsign ?? '').trim().toUpperCase()
  const archiveScope = typeof input.scope === 'string' && /^[0-9T:|\x2D]{1,40}$/.test(input.scope) ? input.scope : ''
  return { mode: input.mode, archiveScope, icao24: input.icao24.toLowerCase(),
    callsign: /^[A-Z0-9]{1,8}$/.test(callsign) ? callsign : undefined, times }
}

const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
  const send = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(data))
  }
  if (req.url === '/healthz' && req.method === 'GET') return send(200, { status: 'ok' })
  if (req.url === '/readyz' && req.method === 'GET') {
    return (await ollamaReady())
      ? send(200, { status: 'ready', model })
      : send(503, { status: 'ollama-unavailable', model })
  }
  if (!allowedOrigin(req)) return send(403, { error: 'Erişim reddedildi.' })
  if (req.headers.origin) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
    res.setHeader('Vary', 'Origin')
  }
  if (!['/flight', '/support'].includes(req.url)) return send(404, {})
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Private-Network': 'true',
    })
    return res.end()
  }
  if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json') {
    return send(400, { error: 'Geçersiz istek.' })
  }

  let input
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 16_384) {
        res.setHeader('Connection', 'close')
        return send(413, { error: 'Veri çok büyük.' })
      }
      chunks.push(chunk)
    }
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return send(400, { error: 'Geçersiz veri.' })
  }
  const channel = req.url === '/support' ? 'support' : 'flight'
  const question = typeof input?.question === 'string' ? input.question.trim() : ''
  if (!question || question.length > 1200 ||
      (input.sessionId !== undefined && (typeof input.sessionId !== 'string' || !/^[a-f0-9]{32}$/.test(input.sessionId)))) {
    return send(400, { error: 'Geçersiz mesaj veya oturum.' })
  }
  const scope = channel === 'flight' ? scopeFrom(input) : undefined
  if (scope === null) return send(400, { error: 'Geçerli uçuş ölçümü bulunamadı.' })
  const session = input.sessionId && (scope ? [input.sessionId, scope.mode, scope.icao24, scope.mode === 'archive' ? scope.archiveScope : ''].join('/') : input.sessionId)

  try {
    const { status, body } = await limiter.run(() => assistant.answer({ channel, question, session, scope }))
    return send(status, body)
  } catch (error) {
    if (error.code === 'BUSY') {
      return send(429, { error: 'Asistan şu anda yoğun. Biraz sonra tekrar deneyin.' })
    }
    console.warn('Assistant model request failed (' + error.name + ')')
    return send(502, { error: 'Ollama yanıt veremedi. Model ve servis durumunu kontrol edin.' })
  }
})
server.listen(port, bind, () => console.log('FlightTracker asistanı hazır: ' + bind + ':' + port + ' · model ' + model))
