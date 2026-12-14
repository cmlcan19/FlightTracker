// Destek hattı ve seçili uçağa özel Uçuş Asistanı sohbetleri.
import { $ } from './layout'
import { positionTime } from './flight-data'
import { FRESH_MS, type FlightObservation, type FlightSession, type ViewMode } from './types'

export interface ChatContext {
  selectedFlight(): FlightObservation | undefined
  selectionVersion(): number
  mode(): ViewMode
  archiveScope(): string
  activeSessions(): FlightSession[]
}

type ChatTurn = { question: string; answer: string }

let ctx: ChatContext
let assistantAsk: HTMLButtonElement
let assistantAnswer: HTMLElement
let assistantQuestion: HTMLTextAreaElement
let chatHistory: HTMLElement
const flightChats = new Map<string, ChatTurn[]>()

const assistantSessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('')

function assistantError(error: unknown, fallback: string): string {
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'Asistan sorgusu zaman aşımına uğradı.'
  return error instanceof Error && !(error instanceof TypeError) && !(error instanceof SyntaxError)
    ? error.message : fallback
}

function bubble(text: string, mine: boolean): HTMLDivElement {
  const element = document.createElement('div')
  element.className = mine ? 'chat-bubble chat-mine' : 'chat-bubble chat-reply'
  element.textContent = text
  return element
}

export function resetAssistantPanel(): void {
  assistantAnswer.textContent = ''
  assistantAsk.disabled = false
}

function flightChatKey(icao24: string): string {
  const mode = ctx.mode()
  return [mode, icao24, mode === 'archive' ? ctx.archiveScope() : ''].join('/')
}

export function renderFlightChat(icao24: string): void {
  const turns = flightChats.get(flightChatKey(icao24)) ?? []
  chatHistory.replaceChildren()

  for (const turn of turns) {
    chatHistory.append(bubble(turn.question, true), bubble(turn.answer, false))
  }

  chatHistory.scrollTop = chatHistory.scrollHeight
}

// ---------- Destek hattı ----------
function setupSupportChat(): void {
  const mapChat = $<HTMLDialogElement>('#map-chat-dialog')
  const mapChatMessages = $<HTMLElement>('#map-chat-messages')
  const mapChatInput = $<HTMLInputElement>('#map-chat-input')
  const mapChatForm = $<HTMLFormElement>('#map-chat-form')
  const supportSend = mapChatForm.querySelector<HTMLButtonElement>('button')!

  const addMessage = (text: string, mine = false) => {
    mapChatMessages.append(bubble(text, mine))
    if (mapChatMessages.childElementCount > 12) mapChatMessages.firstElementChild?.remove()
    mapChatMessages.scrollTop = mapChatMessages.scrollHeight
  }

  $('#open-map-chat').addEventListener('click', () => {
    mapChat.showModal()
    mapChatInput.focus()
  })
  $('#close-map-chat').addEventListener('click', () => mapChat.close())

  mapChatForm.addEventListener('submit', async event => {
    event.preventDefault()
    const question = mapChatInput.value.trim()
    if (!question || supportSend.disabled) return

    supportSend.disabled = true
    supportSend.textContent = 'Yanıtlanıyor…'
    addMessage(question, true)
    mapChatInput.value = ''
    try {
      const response = await fetch('/assistant/support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, sessionId: assistantSessionId }),
        signal: AbortSignal.timeout(95000),
      })
      const result = await response.json()
      if (!response.ok || typeof result.answer !== 'string' || !result.answer.trim()) {
        throw new Error(result.error || 'Destek hattından yanıt alınamadı.')
      }
      addMessage(result.answer)
    } catch (error) {
      addMessage(assistantError(error, 'Destek servisine ulaşılamadı.'))
    } finally {
      supportSend.disabled = false
      supportSend.textContent = 'Gönder'
      if (mapChat.open) mapChatInput.focus()
    }
  })
}

// ---------- Uçuş Asistanı ----------
function setupFlightChat(): void {
  const chatDialog = $<HTMLDialogElement>('#flight-chat-dialog')
  const chatTitle = $<HTMLElement>('#flight-chat-title')

  $('#open-flight-chat').addEventListener('click', () => {
    const flight = ctx.selectedFlight()
    if (!flight) return

    chatTitle.textContent = `Uçuş Asistanı · ${flight.callsign?.trim() || flight.icao24}`
    chatDialog.showModal()
    renderFlightChat(flight.icao24)
    assistantQuestion.focus()
  })
  $('#close-flight-chat').addEventListener('click', () => chatDialog.close())

  assistantAsk.addEventListener('click', async () => {
    const question = assistantQuestion.value.trim()
    if (!question) {
      assistantQuestion.focus()
      assistantAnswer.textContent = 'Bir soru yaz.'
      return
    }
    const current = ctx.selectedFlight()
    if (!current) return
    const version = ctx.selectionVersion()
    const end = positionTime(current)
    const samples = [...ctx.activeSessions().flatMap(session => session.observations), current]
      .filter(point => point.icao24 === current.icao24 && positionTime(point) <= end
        && positionTime(point) >= end - FRESH_MS)
      .sort((a, b) => positionTime(a) - positionTime(b))
    // Keep the earliest and latest points even when the session is densely sampled.
    const unique = [...new Set(samples.map(point => Date.parse(point.positionUpdatedAtUtc ?? '')).filter(Number.isFinite))]
    const count = Math.min(unique.length, 20)
    const times = Array.from({ length: count }, (_, index) =>
      unique[Math.round(index * (unique.length - 1) / Math.max(1, count - 1))]!)

    const key = flightChatKey(current.icao24)
    assistantAsk.disabled = true
    const pendingBubble = bubble(question, true)
    chatHistory.append(pendingBubble)
    chatHistory.scrollTop = chatHistory.scrollHeight
    assistantQuestion.value = ''
    assistantQuestion.focus()
    assistantAnswer.textContent = 'Uçuş gözlemleri sorgulanıyor…'
    try {
      const response = await fetch('/assistant/flight', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question, sessionId: assistantSessionId, scope: ctx.archiveScope(),
          icao24: current.icao24, callsign: current.callsign?.trim(), mode: ctx.mode(), times,
        }),
        signal: AbortSignal.timeout(95000),
      })
      const result = await response.json()
      if (!response.ok || typeof result.answer !== 'string' || !result.answer.trim()) {
        throw new Error(result.error || 'Uçuş Asistanı yanıt veremedi.')
      }

      const history = flightChats.get(key) ?? []
      flightChats.delete(key)
      flightChats.set(key, [...history, { question, answer: result.answer }].slice(-6))
      if (flightChats.size > 32) {
        const oldest = flightChats.keys().next().value
        if (oldest) flightChats.delete(oldest)
      }
      if (version === ctx.selectionVersion()) {
        renderFlightChat(current.icao24)
        assistantAnswer.textContent = ''
      }
    } catch (error) {
      if (version === ctx.selectionVersion()) {
        pendingBubble.remove()
        assistantAnswer.textContent = assistantError(error, 'Uçuş Asistanı servisine ulaşılamadı.')
      }
    } finally {
      if (version === ctx.selectionVersion()) assistantAsk.disabled = false
    }
  })
}

export function setupChats(context: ChatContext): void {
  ctx = context
  assistantAsk = $<HTMLButtonElement>('#assistant-ask')
  assistantAnswer = $<HTMLElement>('#assistant-answer')
  assistantQuestion = $<HTMLTextAreaElement>('#assistant-question')
  chatHistory = $<HTMLElement>('#flight-chat-history')
  setupSupportChat()
  setupFlightChat()
}
