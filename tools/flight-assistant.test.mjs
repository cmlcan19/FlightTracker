import test from 'node:test'
import assert from 'node:assert/strict'
import { createTools, dispatch, routeCallsigns } from './assistant/tools.mjs'
import { createMemory } from './assistant/memory.mjs'

test('validates every call before execution and executes multiple calls', async () => {
  let requests = 0
  const tools = createTools(async path => {
    requests++
    if (path.endsWith('/THY123')) return []
    return { total: 2, airborne: 1, onGround: 1, unknown: 0 }
  })
  const stats = { function: { name: 'getFlightStatistics', arguments: {} } }
  await assert.rejects(dispatch(tools, [stats, { function: { name: 'constructor', arguments: {} } }]))
  assert.equal(requests, 0)
  await assert.rejects(dispatch(tools, [{ function: { name: 'getFlightByCallsign', arguments: { callsign: "' OR 1=1" } } }]))
  const lookup = { function: { name: 'getFlightByCallsign', arguments: { callsign: ' thy123 ' } } }
  const [totals, observation] = await dispatch(tools, [stats, lookup])
  assert.match(totals.text, /Havada: 1/)
  assert.match(observation.text, /THY123/)
  assert.equal(requests, 2)
})

test('uses actual route schema and distinguishes direction', () => {
  assert.ok(routeCallsigns({ airport: 'IST', direction: 'arrival', otherAirport: 'OSL' }).includes('NOZ1278'))
  assert.ok(!routeCallsigns({ airport: 'LTFM', direction: 'departure', otherAirport: 'ENGM' }).includes('NOZ1278'))
})

test('memory expires and is isolated by session and channel', () => {
  let now = 0
  const memory = createMemory(() => now)
  memory.add('support', 'a', { question: 'THY123', callsign: 'THY123' })
  assert.equal(memory.read('support', 'a').length, 1)
  assert.deepEqual(memory.read('flight', 'a'), [])
  assert.deepEqual(memory.read('support', 'b'), [])
  now = 31 * 60_000
  assert.deepEqual(memory.read('support', 'a'), [])
})

test('resolves city, country and approximate positions from airport geography', async () => {
  const { describePosition, groupedRouteCallsigns } = await import('./assistant/routes.mjs')
  const filters = { airport: 'IST', city: 'Oslo', country: 'Norveç', region: 'EU' }
  assert.ok(groupedRouteCallsigns(filters).istArrivals.includes('NOZ1278'))
  assert.match(describePosition(41.274874, 28.732136), /İstanbul Havalimanı/)
  assert.match(describePosition(0, 0), /yakın yer bilgisi yok/)
})

test('selected measurements use API samples instead of submitted measurements', async () => {
  const scope = { icao24: '4bc8ce', callsign: 'THY123', times: [1000] }
  const tools = createTools(async (path, options) => {
    assert.equal(path, '/api/flights/4bc8ce/samples')
    assert.equal(options.body, '[1000]')
    return [{ callsign: 'THY123', positionUpdatedAtUtc: '1970-01-01T00:00:01Z', groundSpeedMetersPerSecond: 10 }]
  }, scope)
  const [result] = await dispatch(tools, [
    { function: { name: 'getSelectedFlightMeasurements', arguments: { metric: 'speed' } } },
  ])
  assert.match(result.text, /36\.0 km\/sa/)
  assert.match(result.source, /PostgreSQL/)
})

test('recognizes valid local date literals in follow-up questions', async () => {
  const { explicitDates } = await import('./assistant/dates.mjs')
  assert.deepEqual(explicitDates('14 Ekim 2026 ile 15.10.2026, 2026-11-31 ve 2026-10-14'), [
    '2026-10-14', '2026-10-15',
  ])
})

test('model writes the answer when every number is grounded in tool data', async () => {
  const { createAssistant } = await import('./assistant/service.mjs')
  const replies = [
    { message: { tool_calls: [{ function: { name: 'getFlightStatistics', arguments: {} } }] } },
    { message: { content: 'Şu anda 12 uçak gözleniyor; 9 tanesi havada, 3 tanesi yerde.' } },
  ]
  const assistant = createAssistant({
    chat: async () => replies.shift(),
    api: async () => ({ total: 12, airborne: 9, onGround: 3, unknown: 0, lastObservationUtc: '2026-12-10T10:00:00Z' }),
    memory: createMemory(),
  })
  const { status, body } = await assistant.answer({ channel: 'support', question: 'Kaç uçak var?' })
  assert.equal(status, 200)
  assert.match(body.answer, /^Şu anda 12 uçak gözleniyor/)
  assert.match(body.answer, /Kaynak: FlightTracker API/)
})

test('falls back to the template when the model invents a number', async () => {
  const { createAssistant } = await import('./assistant/service.mjs')
  const replies = [
    { message: { tool_calls: [{ function: { name: 'getFlightStatistics', arguments: {} } }] } },
    { message: { content: 'Şu anda yaklaşık 15 uçak var.' } },
  ]
  const assistant = createAssistant({
    chat: async () => replies.shift(),
    api: async () => ({ total: 12, airborne: 9, onGround: 3, unknown: 0, lastObservationUtc: null }),
    memory: createMemory(),
  })
  const { body } = await assistant.answer({ channel: 'support', question: 'Kaç uçak var?' })
  assert.match(body.answer, /^Güncel gözlenen uçak: 12/)
  assert.doesNotMatch(body.answer, /15/)
})

test('falls back to the template when the model is unavailable while writing', async () => {
  const { createAssistant } = await import('./assistant/service.mjs')
  let calls = 0
  const assistant = createAssistant({
    chat: async () => {
      if (calls++ === 0) return { message: { tool_calls: [{ function: { name: 'getFlightStatistics', arguments: {} } }] } }
      throw new Error('Ollama down')
    },
    api: async () => ({ total: 2, airborne: 1, onGround: 1, unknown: 0, lastObservationUtc: null }),
    memory: createMemory(),
  })
  const { body } = await assistant.answer({ channel: 'support', question: 'Kaç uçak var?' })
  assert.match(body.answer, /Havada: 1/)
})

test('number grounding accepts Turkish formatting but rejects new values', async () => {
  const { numbersAreGrounded } = await import('./assistant/service.mjs')
  const facts = 'Gözlem: 123456\nİrtifa: 10000.0 m\nGözlem: 14 Eki 2026 13:05:00'
  assert.ok(numbersAreGrounded('123.456 gözlem, irtifa 10.000 m, saat 13:05', facts))
  assert.ok(!numbersAreGrounded('123457 gözlem', facts))
  assert.ok(!numbersAreGrounded('irtifa 10500 m', facts))
})

test('limiter queues requests instead of rejecting them, and rejects when the queue is full', async () => {
  const { createLimiter } = await import('./assistant/service.mjs')
  const limiter = createLimiter({ concurrency: 1, maxQueue: 1, waitMs: 1000 })
  let release
  const first = limiter.run(() => new Promise(resolve => { release = resolve }))
  const second = limiter.run(async () => 'second')
  await assert.rejects(limiter.run(async () => 'third'), { code: 'BUSY' })
  release('first')
  assert.equal(await first, 'first')
  assert.equal(await second, 'second')
})
