
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './style.css'
import './region-map.css'
import { continents, istanbulRoute, countAirport, showAirports, type AirportCount } from './istanbul-map'
import { flightRegion } from './flight-regions'
import {
  HubConnectionBuilder,
  HubConnectionState,
  LogLevel,
} from '@microsoft/signalr'

interface FlightObservation {
  icao24: string
  callsign: string | null
  latitude: number
  longitude: number
  positionUpdatedAtUtc: string | null
  receivedAtUtc?: string
  barometricAltitudeMeters?: number | null
  groundSpeedMetersPerSecond?: number | null
  trackDegrees?: number | null
  onGround?: boolean | null
}

interface FlightSession {
  icao24: string
  callsign: string | null
  startTimeUtc: string
  endTimeUtc: string
  observationCount: number
  observations: FlightObservation[]
}

type ViewMode = 'live' | 'archive'

type AircraftItem = {
  flight: FlightObservation
  marker: L.Marker
  stale: boolean
}

const FRESH_MS = 10 * 60 * 1000
const PRUNE_MS = 30 * 60 * 1000
const MAX_ARCHIVE_MARKERS = 100

// =====================================================
// HTML
// =====================================================

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <header>
    <h1><i class="radar" aria-hidden="true"></i>Flight<span>Tracker</span></h1>
    <nav class="view-tabs" aria-label="Harita görünümü">
    <button id="tab-live" class="active"
      type="button" aria-pressed="true">
      Canlı Harita
    </button>

    <button id="tab-archive" type="button"
      aria-pressed="false">
      Geçmiş Kayıtlar
    </button>
  </nav>
  <button id="open-map-chat" type="button">Destek Hattı</button>
    <button id="refresh" type="button">↻ Yenile</button>
  </header>
  <dialog id="map-chat-dialog" aria-labelledby="map-chat-title">
  <div class="flight-chat-header">
    <strong id="map-chat-title">Destek Hattı</strong>
    <button id="close-map-chat" type="button" aria-label="Kapat">×</button>
  </div>

  <div id="map-chat-messages" role="log" aria-label="Mesajlar"></div>

  <form id="map-chat-form">
    <input id="map-chat-input" aria-label="Destek mesajı" maxlength="1200"
      placeholder="Bir mesaj yaz…" autocomplete="off" required />
    <button type="submit">Gönder</button>
  </form>
</dialog>
  <main>
  <section class="console" aria-label="Uçuş filtreleri">
  <div id="scope-switch" role="group" aria-label="Canlı harita kapsamı">
    <button id="scope-world" type="button" aria-pressed="true"><b>1</b> Dünya</button>
    <button id="scope-istanbul" type="button" aria-pressed="false"><b>2</b> İstanbul</button>
  </div>
  <div id="hub-filters" role="group" aria-label="İstanbul havalimanı" hidden>
    <button type="button" data-hub="IST"></button><button type="button" data-hub="SAW"></button>
    <button type="button" data-hub="">İkisini göster</button>
  </div>
  <section id="airport-counts" hidden aria-label="Havalimanı bazında uçuşlar">
    <strong></strong>
    <table><thead><tr><th rowspan="2" scope="col">Havalimanı</th><th colspan="2">İstanbul’a</th><th colspan="2">İstanbul’dan</th></tr><tr><th scope="col">IST’ye</th><th scope="col">SAW’a</th><th scope="col">IST’den</th><th scope="col">SAW’dan</th></tr></thead><tbody></tbody></table>
  </section>
  <div class="search-bar">
      <label for="flight-search">Uçak ara</label>
      <input id="flight-search" type="search"
        placeholder="Çağrı kodu veya ICAO24"
        autocomplete="off" />
      <button id="clear-search" type="button">
        Temizle
      </button>
    </div>
  <section id="archive-controls" hidden>
    <label>
      Başlangıç (Türkiye saati)
      <input id="archive-from" type="datetime-local" />
    </label>

    <label>
      Bitiş (Türkiye saati)
      <input id="archive-to" type="datetime-local" />
    </label>

    <button id="archive-load" type="button">
      Kayıtları getir
    </button>

    <span class="archive-help">
      En fazla 7 günlük aralık · Haritada en fazla 100 uçak
    </span>
  </section>

  <div id="status" role="status">
    Konumlar yükleniyor...
  </div>

  <p id="freshness"></p>
  <div id="live-status" role="status">
    Canlı bağlantı hazırlanıyor...
  </div>

  <div class="legend" aria-label="Harita renkleri"><span>Güncel</span><span>Eski / arşiv</span><span>Seçili</span></div>
  </section>
  <div class="map-area">
    <div id="map"></div>

    <aside id="flight-panel" hidden aria-label="Seçilen uçak">
      <div class="panel-header">
        <h2 id="panel-title">Uçak bilgileri</h2>
        <button id="close-panel" type="button">
          Kapat
        </button>
      </div>

      <section aria-label="Uçuş rotası">
        <strong>Çağrı koduna kayıtlı rota</strong>
        <p id="flight-route" role="status"></p>
      </section>
      <div id="panel-content"></div>
      <button id="open-flight-chat" type="button">Uçuş Asistanı ↗</button>

<dialog id="flight-chat-dialog" aria-labelledby="flight-chat-title">
  <div class="flight-chat-header">
    <strong id="flight-chat-title">Uçuş Asistanı</strong>
    <button id="close-flight-chat" type="button" aria-label="Sohbeti kapat">×</button>
  </div>
  <section aria-label="Uçuş Asistanı">
      <div id="flight-chat-history"
     style="max-height:220px; overflow-y:auto; white-space:pre-wrap"></div>
        <label for="assistant-question">Uçuş hakkında sorun</label>
        <textarea id="assistant-question" rows="3" maxlength="1200"
          placeholder="Örneğin: Son iki ölçüm arasında ne değişti?"
          style="width:100%;padding:10px;font:inherit;color:inherit;background:var(--panel);border:1px solid var(--edge);border-radius:7px;resize:vertical"></textarea>
        
        <button id="assistant-ask" type="button">Gönder</button>
        <p id="assistant-answer" role="status"></p>
      </section>
      </dialog>
      <button id="follow-aircraft" type="button" hidden>
  Canlı takip et
</button>
      <div id="flight-sessions" hidden></div>
      <section id="replay" hidden aria-label="Geçmiş uçuş oynatma">
        <button id="replay-play" type="button">Oynat</button>
        <input id="replay-time" type="range" min="0" aria-label="Kayıtlı konum">
        <output id="replay-reading"></output>
      </section>
    </aside>
  </div>

  </main>
  <footer id="details" role="status">
    Bilgilerini ve geçmişini görmek için bir uçağa tıkla.
  </footer>
`

// =====================================================
// HTML ELEMANLARI
// =====================================================

const $ = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector)

  if (!element) {
    throw new Error(`HTML elemanı bulunamadı: ${selector}`)
  }

  return element
}

const status = $<HTMLDivElement>('#status')
const liveStatus = $<HTMLDivElement>('#live-status')
const details = $<HTMLElement>('#details')
const refresh = $<HTMLButtonElement>('#refresh')

const flightSearch = $<HTMLInputElement>('#flight-search')
const clearSearch = $<HTMLButtonElement>('#clear-search')

const flightPanel = $<HTMLElement>('#flight-panel')
const panelTitle = $<HTMLElement>('#panel-title')
const panelContent = $<HTMLDivElement>('#panel-content')
const flightSessions = $<HTMLDivElement>('#flight-sessions')
const closePanel = $<HTMLButtonElement>('#close-panel')
const followAircraft =
  $<HTMLButtonElement>('#follow-aircraft')

const tabLive = $<HTMLButtonElement>('#tab-live')
const tabArchive = $<HTMLButtonElement>('#tab-archive')

const archiveControls = $<HTMLElement>('#archive-controls')
const archiveFrom = $<HTMLInputElement>('#archive-from')
const archiveTo = $<HTMLInputElement>('#archive-to')
const archiveLoad = $<HTMLButtonElement>('#archive-load')

// =====================================================
// HARİTA
// =====================================================

const map = L.map('map', { worldCopyJump: true }).fitWorld()

L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' ,
}).addTo(map)

new ResizeObserver(() => map.invalidateSize({ pan: false })).observe(map.getContainer())

const aircraftLayer = L.layerGroup().addTo(map)
const clusterLayer = L.layerGroup().addTo(map)
const clusterMarkers = new Map<string, L.Marker>()
const historyLayer = L.layerGroup().addTo(map)
const liveTrailLayer = L.layerGroup().addTo(map)

const aircraft = new Map<string, AircraftItem>()

// =====================================================
// UYGULAMA DURUMU
// =====================================================

let mode: ViewMode = 'live'
let selectedIcao24: string | null = null
let followingSelected = false
let selectionVersion = 0
let requestVersion = 0
let liveMessageCount = 0

let archiveLoaded = false
let archiveTruncated = false

// Yalnızca seçili uçağın gerçek gözlem noktaları tutulur.
type TrailPoint = { time: number; lat: number; lon: number }
let activeSessions: FlightSession[] = []
let liveTrailPoints: TrailPoint[] = []
let liveTrailCallsign: string | null = null
const MAX_LIVE_TRAIL_POINTS = 100
const MAX_TRAIL_GAP_MS = 15 * 60 * 1000

// =====================================================
// TARİH VE ZAMAN
// =====================================================

function formatTime(value: string | null): string {
  return value
    ? new Date(value).toLocaleString('tr-TR', { timeZone: TURKEY_TIME_ZONE })
    : 'Bilinmiyor'
}

// Arşiv saatleri tarayıcının değil Türkiye'nin saatiyle (sabit UTC+3) yorumlanır.
const TURKEY_TIME_ZONE = 'Europe/Istanbul'
const TURKEY_OFFSET_MS = 3 * 60 * 60 * 1000

function toLocalInput(value: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const shifted = new Date(value.getTime() + TURKEY_OFFSET_MS)

  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
    + `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`
}

function fromLocalInput(value: string): Date {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
    ? new Date(`${value}:00+03:00`)
    : new Date(Number.NaN)
}

const today = fromLocalInput(`${toLocalInput(new Date()).slice(0, 10)}T00:00`)

archiveFrom.value = toLocalInput(today)

const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000)

archiveTo.value = toLocalInput(tomorrow)

// =====================================================
// KONUM DOĞRULAMA
// =====================================================

function positionTime(flight: FlightObservation): number {
  const time = flight.positionUpdatedAtUtc
    ? Date.parse(flight.positionUpdatedAtUtc)
    : NaN

  return Number.isFinite(time) ? time : -Infinity
}

let latestLivePosition = 0
function updateFreshness(): void {
  const label = $('#freshness')
  label.hidden = mode !== 'live'
  const seconds = Math.max(0, Math.floor((Date.now() - latestLivePosition) / 1000))
  const delayed = latestLivePosition > 0 && seconds >= FRESH_MS / 1000
  label.classList.toggle('delayed', delayed)
  const age = seconds < 60 ? seconds + ' saniye' : Math.floor(seconds / 60) + ' dakika'
  label.textContent = latestLivePosition
    ? (delayed ? 'Veri gecikiyor · ' : '') + 'Son konum ' + age + ' önce'
    : 'Henüz konum alınmadı'
}
window.setInterval(updateFreshness, 1000)
function isFresh(flight: FlightObservation): boolean {
  const age = Date.now() - positionTime(flight)

  return Number.isFinite(age)
    && age >= -60_000
    && age <= FRESH_MS
}

function hasPosition(flight: FlightObservation): boolean {
  return Number.isFinite(flight.latitude)
    && Number.isFinite(flight.longitude)
    && Math.abs(flight.latitude) <= 90
    && Math.abs(flight.longitude) <= 180
}

// =====================================================
// UÇUŞ BİLGİLERİ
// =====================================================

function flightInfo(flight: FlightObservation): string {
  const a = flight.barometricAltitudeMeters
  const s = flight.groundSpeedMetersPerSecond
  const t = flight.trackDegrees

  const altitude =
    typeof a === 'number' && Number.isFinite(a)
      ? `${Math.round(a).toLocaleString('tr-TR')} m`
      : 'Bilinmiyor'

  const speed =
    typeof s === 'number' && Number.isFinite(s)
      ? `${Math.round(s * 3.6)} km/sa`
      : 'Bilinmiyor'

  const direction =
    typeof t === 'number' && Number.isFinite(t)
      ? `${Math.round(((t % 360) + 360) % 360)}°`
      : 'Bilinmiyor'

  const ground =
    flight.onGround === true
      ? 'Yerde'
      : flight.onGround === false
        ? 'Havada'
        : 'Bilinmiyor'

  return `Barometrik yükseklik: ${altitude} · Yer hızı: ${speed}`
    + ` · Hareket yönü: ${direction} · Durum: ${ground}`
}

// =====================================================
// UÇAK İKONLARI
// =====================================================

function createAircraftIcon(
  flight: FlightObservation,
  stale: boolean,
): L.DivIcon {
  const color = flight.icao24 === selectedIcao24 ? '#ffc56c' : stale ? '#a4aeb4' : '#ff565e'
  const heading = flight.trackDegrees

  const hasHeading =
    typeof heading === 'number'
    && Number.isFinite(heading)

  const rotation = hasHeading
    ? ((heading % 360) + 360) % 360
    : 0

  const shape = hasHeading
    ? `<path d="M12 2 L14 10 L22 15 L22 18 L14 15
        L14 20 L17 22 L17 23 L12 21 L7 23 L7 22
        L10 20 L10 15 L2 18 L2 15 L10 10 Z" />`
    : '<circle cx="12" cy="12" r="6" />'

  return L.divIcon({
    className: '',
    html: `
      <svg xmlns="http://www.w3.org/2000/svg"
        width="30" height="30" viewBox="0 0 24 24"
        aria-hidden="true"
        style="
          display:block;
          transform:rotate(${rotation}deg);
          transform-origin:center;
          fill:${color};
          stroke:#101819;
          stroke-width:1;
          stroke-linejoin:round;
        ">
        ${shape}
      </svg>
    `,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    tooltipAnchor: [0, -15],
  })
}

// =====================================================
// CANLI ROTA İZİ
// =====================================================

function clearLiveTrail(): void {
  liveTrailLayer.clearLayers()
  liveTrailPoints = []
  liveTrailCallsign = null
}

function renderLiveTrail(): void {
  liveTrailLayer.clearLayers()

  if (liveTrailPoints.length === 0) return

  const coordinates: L.LatLngTuple[] = liveTrailPoints.map(p => [
    p.lat,
    p.lon,
  ])

  // Tek noktayı da görünür kıl.
  L.circleMarker(coordinates[0], {
    radius: 5,
    color: '#22d3ee',
    fillColor: '#22d3ee',
    fillOpacity: 1,
  }).addTo(liveTrailLayer)

  if (coordinates.length >= 2) {
    L.polyline(coordinates, {
      color: '#22d3ee',
      weight: 4,
      opacity: 0.95,
    }).addTo(liveTrailLayer)
  }
}

function addLiveTrailPoint(flight: FlightObservation): void {
  const time = positionTime(flight)
  if (!hasPosition(flight) || !Number.isFinite(time)) return

  const callsign = flight.callsign?.trim().toUpperCase() || null
  const previous = liveTrailPoints[liveTrailPoints.length - 1]

  // ICAO24 farklı uçuşlarda da kullanılabilir; uçuş değiştiğinde izi sıfırla.
  if (
    previous
    && (
      time - previous.time > MAX_TRAIL_GAP_MS
      || (liveTrailCallsign && callsign && liveTrailCallsign !== callsign)
    )
  ) {
    clearLiveTrail()
  }

  const last = liveTrailPoints[liveTrailPoints.length - 1]

  // Aynı veya daha eski gözlemi ikinci kez çizme.
  if (last && time <= last.time) return

  // Konum değişmemişse yeni çizgi noktası üretme.
  if (last && last.lat === flight.latitude && last.lon === flight.longitude) {
    last.time = time
    return
  }

  liveTrailPoints.push({
    time,
    lat: flight.latitude,
    lon: flight.longitude,
  })

  if (liveTrailPoints.length > MAX_LIVE_TRAIL_POINTS) {
    liveTrailPoints.shift()
  }

  liveTrailCallsign = callsign || liveTrailCallsign
  renderLiveTrail()
}

function seedLiveTrail(flight: FlightObservation): void {
  clearLiveTrail()
  const selectedTime = positionTime(flight)

  // Zaten yüklenmiş oturumlardan yalnızca BU uçağın ve BU uçuşun
  // son 30 dakikadaki gerçek konumlarını başlangıç izi olarak al.
  const session = activeSessions.find(s => {
    const end = Date.parse(s.endTimeUtc)
    const callsign = s.callsign?.trim().toUpperCase() || null
    const currentCallsign = flight.callsign?.trim().toUpperCase() || null

    return Number.isFinite(end)
      && selectedTime >= end
      && selectedTime - end <= MAX_TRAIL_GAP_MS
      && (!callsign || !currentCallsign || callsign === currentCallsign)
  })

  if (session) {
    const recent = session.observations
      .filter(hasPosition)
      .filter(p => positionTime(p) >= selectedTime - 30 * 60 * 1000)
      .filter(p => positionTime(p) <= selectedTime)
      .sort((a, b) => positionTime(a) - positionTime(b))

    for (const point of recent) {
      addLiveTrailPoint(point)
    }
  }

  addLiveTrailPoint(flight)
}

// =====================================================
// SEÇİM VE BELLEK TEMİZLİĞİ
// =====================================================


function selectMarker(next: string | null): void {
  const previous = selectedIcao24
  selectedIcao24 = next
  for (const id of new Set([previous, next])) {
    const item = id && aircraft.get(id)
    if (item) {
      item.marker.setIcon(createAircraftIcon(item.flight, item.stale))
      item.marker.setZIndexOffset(id === next ? 1000 : 0)
    }
  }
}

function resetAssistantPanel(): void {
  assistantAnswer.textContent = ''
  assistantAsk.disabled = false
}

function clearSelection(): void {
  resetAssistantPanel()
  selectMarker(null)
  followingSelected = false
  selectionVersion++

  stopReplay()
  historyLayer.clearLayers()
  clearLiveTrail()
  activeSessions = []

  flightSessions.replaceChildren()
  flightSessions.hidden = true

  followAircraft.hidden = true
  flightPanel.hidden = true

  details.textContent =
    'Bilgilerini ve geçmişini görmek için bir uçağa tıkla.'
}


function clearAircraft(): void {
  clusterLayer.clearLayers()
  clusterMarkers.clear()
  aircraftLayer.clearLayers()
  clearLiveTrail()
  activeSessions = []

  for (const item of aircraft.values()) {
    item.marker.off()
    item.marker.unbindTooltip()
  }

  aircraft.clear()
}

function pruneLiveAircraft(): void {
  if (mode !== 'live') return

  const cutoff = Date.now() - PRUNE_MS

  for (const [icao, item] of aircraft) {
    if (positionTime(item.flight) < cutoff) {
      aircraftLayer.removeLayer(item.marker)
      item.marker.off()
      item.marker.unbindTooltip()

      aircraft.delete(icao)

      if (selectedIcao24 === icao) {
        clearSelection()
      }
    }
  }
}

// =====================================================
// UÇAK ARAMA VE GÖRÜNÜRLÜK
// =====================================================

function matchesSearch(flight: FlightObservation): boolean {
  const q = flightSearch.value.trim().toLowerCase()

  return !q
    || flight.icao24.toLowerCase().includes(q)
    || (flight.callsign ?? '').toLowerCase().includes(q)
}
let visibilityTimer: number | undefined

function scheduleVisibilityRefresh(): void {
  if (visibilityTimer !== undefined) return

  visibilityTimer = window.setTimeout(() => {
    visibilityTimer = undefined
    refreshVisibility()
  }, 120)
}
type RegionGroup = { center: L.LatLngTuple; points: L.LatLngTuple[] }
let istanbulView = false
let worldCamera: { center: L.LatLng, zoom: number, region: string } | undefined
let hubFilter = ''
let expandedRoute = ''
const hubFilters = $('#hub-filters')
hubFilters.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button[data-hub]')
  if (!button) return
  hubFilter = button.dataset.hub ?? ''
  expandedRoute = ''
  clearSelection()
  refreshVisibility()
})
$('#airport-counts').addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button')
  if (button?.dataset.routeKey) {
    expandedRoute = expandedRoute === button.dataset.routeKey ? '' : button.dataset.routeKey
    refreshVisibility()
  } else if (button?.dataset.aircraft) {
    const item = aircraft.get(button.dataset.aircraft)
    if (!item || !isFresh(item.flight)) { refreshVisibility(); return }
    map.setView([item.flight.latitude, item.flight.longitude], 9, { animate: false })
    void showHistory(item.flight, false)
  }
})
const worldButton = $<HTMLButtonElement>('#scope-world')
const istanbulButton = $<HTMLButtonElement>('#scope-istanbul')
function switchScope(next: boolean): void {
  if (mode !== 'live' || istanbulView === next) return
  if (next) worldCamera = { center: map.getCenter(), zoom: map.getZoom(), region: activeRegion }
  expandedRoute = ''
  istanbulView = next
  worldButton.setAttribute('aria-pressed', String(!next))
  istanbulButton.setAttribute('aria-pressed', String(next))
  clearSelection()
  flightSearch.value = ''
  activeRegion = next ? '' : worldCamera?.region ?? ''
  if (!next && worldCamera) map.setView(worldCamera.center, worldCamera.zoom, { animate: false })
  else map.fitWorld({ animate: false })
  refreshVisibility()
}
worldButton.onclick = () => switchScope(false)
istanbulButton.onclick = () => switchScope(true)
let activeRegion = ''
let regionGroups = new Map<string, RegionGroup>()
const regionPicker = document.createElement('select')
regionPicker.className = 'flight-region-picker'
regionPicker.setAttribute('aria-label', 'Uçuş bölgesi')
regionPicker.add(new Option('Tüm bölgeler', ''))
const regionControl = new L.Control({ position: 'topright' })
regionControl.onAdd = () => {
  L.DomEvent.disableClickPropagation(regionPicker)
  L.DomEvent.disableScrollPropagation(regionPicker)
  return regionPicker
}
regionControl.addTo(map)

function openRegion(name: string): void {
  expandedRoute = ''
  activeRegion = name
  regionPicker.value = name
  clearSelection()
  const group = regionGroups.get(name)
  if (group?.points.length) {
    map.fitBounds(L.latLngBounds(group.points), { padding: [32, 32], maxZoom: 8, animate: false })
  } else {
    map.fitWorld({ animate: false })
  }
  refreshVisibility()
}
regionPicker.addEventListener('change', () => openRegion(regionPicker.value))

function refreshRegionMarkers(overview: boolean): void {
  const shown = new Set<string>()
  const occupied: L.Bounds[] = []
  // Keep close labels legible. Every populated sector remains in the picker.
  for (const name of overview ? [...regionGroups.keys()].sort() : []) {
    const { center, points } = regionGroups.get(name)!
    const pixel = map.latLngToContainerPoint(center)
    const half = L.point(9 + name.length * 3.6, 12)
    const box = L.bounds(pixel.subtract(half), pixel.add(half))
    if (!istanbulView && occupied.some(other => other.intersects(box))) continue
    occupied.push(box)
    shown.add(name)
    const existing = clusterMarkers.get(name)
    const title = name + ' · ' + points.length + ' uçak'
    if (existing) {
      if (existing.options.title !== title) {
        existing.options.title = title
        const el = existing.getElement()
        if (el) el.title = title
      }
      continue
    }
    const label = document.createElement('span')
    label.textContent = name
    const marker = L.marker(center, {
      title, icon: L.divIcon({ className: 'flight-region-pin', html: label, iconSize: [1, 1], iconAnchor: [0, 0] }),
    })
    marker.on('click', () => openRegion(name))
    marker.addTo(clusterLayer)
    clusterMarkers.set(name, marker)
  }
  for (const [name, marker] of clusterMarkers) {
    if (!shown.has(name)) {
      clusterLayer.removeLayer(marker)
      clusterMarkers.delete(name)
    }
  }
}

function refreshVisibility(): void {
  if (mode === 'live') {
    pruneLiveAircraft()
  }

  const matched = Array.from(aircraft.values())
    .filter(item =>
      matchesSearch(item.flight)
      && (mode === 'archive' || isFresh(item.flight))
    )
    .sort(
      (a, b) =>
        positionTime(b.flight) - positionTime(a.flight),
    )

  const visible = mode === 'archive'
    ? matched.slice(0, MAX_ARCHIVE_MARKERS)
    : matched

  const totals: Record<string, { inbound: number; outbound: number }> = { IST: { inbound: 0, outbound: 0 }, SAW: { inbound: 0, outbound: 0 } }
  const airportCounts = new Map<string, AirportCount>()
  let liveCount = 0
  const visibleSet = new Set<AircraftItem>()
  const overview = mode === 'live' && !activeRegion && !flightSearch.value.trim() && map.getZoom() < 6
  regionGroups = new Map()
  if (mode === 'live' && istanbulView) {
    for (const { name, center } of Object.values(continents)) regionGroups.set(name, { center, points: [] })
  }
  const bounds = map.getBounds().pad(0.15)
  for (const item of visible) {
    if (mode === 'archive') {
      visibleSet.add(item)
      continue
    }
    const { latitude, longitude } = item.flight
    const route = istanbulView ? istanbulRoute(item.flight.callsign) : null
    if (istanbulView && !route) continue
    if (route) {
      totals[route.hub][route.outbound ? 'outbound' : 'inbound']++
      if (hubFilter && hubFilter !== route.hub) continue
    }
    liveCount++
    const sector = route ? undefined : flightRegion(latitude, longitude)
    const name = route ? route.continent.name : sector![0]
    if (route && name === activeRegion) countAirport(airportCounts, route, item.flight)
    let group = regionGroups.get(name)
    if (!group && sector) {
      const [, south, west, north, east] = sector
      group = { center: [(south + north) / 2, (west + east) / 2], points: [] }
      regionGroups.set(name, group)
    }
    if (!group) continue
    group.points.push([latitude, longitude])
    if (!overview && (!activeRegion || activeRegion === name)
        && (bounds.contains([latitude, longitude]) || selectedIcao24 === item.flight.icao24)) {
      visibleSet.add(item)
    }
  }
  if (mode === 'live') {
    const names = new Set(regionGroups.keys())
    if (activeRegion) names.add(activeRegion)
    const options = ['', ...Array.from(names).sort((a, b) => a.localeCompare(b, 'tr'))]
    if (options.length !== regionPicker.length || options.some((v, i) => regionPicker.options[i]?.value !== v)) {
      regionPicker.replaceChildren(...options.map(v => new Option(v || 'Tüm bölgeler', v)))
    }
    regionPicker.options[0].text = istanbulView ? 'Tüm kıtalar' : 'Tüm bölgeler'
    regionPicker.setAttribute('aria-label', istanbulView ? 'Kıta' : 'Uçuş bölgesi')
    regionPicker.value = activeRegion
  }
  hubFilters.hidden = mode !== 'live' || !istanbulView
  if (!hubFilters.hidden) {
    for (const button of hubFilters.querySelectorAll<HTMLButtonElement>('button')) {
      const code = button.dataset.hub!
      button.setAttribute('aria-pressed', String(code === hubFilter))
      if (code) button.textContent = `${code} · ${totals[code].inbound} gelen · ${totals[code].outbound} giden`
    }
  }
  showAirports(mode === 'live' && istanbulView ? activeRegion : '', airportCounts, expandedRoute)
  refreshRegionMarkers(overview)

  for (const item of aircraft.values()) {
    const stale =
      mode === 'archive' || !isFresh(item.flight)

    if (item.stale !== stale) {
      item.marker.setIcon(
        createAircraftIcon(item.flight, stale),
      )

      item.stale = stale
    }

    if (visibleSet.has(item)) {
      if (!aircraftLayer.hasLayer(item.marker)) {
        aircraftLayer.addLayer(item.marker)
      }
    } else if (aircraftLayer.hasLayer(item.marker)) {
      aircraftLayer.removeLayer(item.marker)
    }
  }

  const count = mode === 'live' ? liveCount : visible.length
  
  if (mode === 'live') {
    status.textContent =
            activeRegion
        ? `${activeRegion} · ${regionGroups.get(activeRegion)?.points.length ?? 0} güncel uçak · Son 10 dakika`
        : `${count} güncel uçak · ${regionGroups.size} ${istanbulView ? 'kıta' : 'bölge'} · Son 10 dakika`
    if (istanbulView) status.textContent += ' · ' + (hubFilter || 'IST + SAW') + ' · Kayıtlı çağrı kodu rotası'
  } else if (!archiveLoaded) {
    status.textContent =
      'Geçmiş kayıtları görmek için tarih aralığı seçip Kayıtları getir.'
  } else {
    status.textContent =
      `${count} uçak gösteriliyor · Eşleşen: ${matched.length}`
      + (
        matched.length > MAX_ARCHIVE_MARKERS
          ? ' · İlk 100 gösteriliyor, aramayla daralt.'
          : ''
      )
      + (
        archiveTruncated
          ? ' · API sonucu 1000 kayıtla sınırlı.'
          : ''
      )
  }

  if (selectedIcao24) {
    const selected = aircraft.get(selectedIcao24)

    if (
      !selected
      || !aircraftLayer.hasLayer(selected.marker)
    ) {
      clearSelection()
    } else {
      renderFlightPanel(selected.flight)
    }
  }
}

// =====================================================
// UÇAK EKLEME / GÜNCELLEME
// =====================================================

function upsertFlight(flight: FlightObservation): void {
  if (!flight.icao24 || !hasPosition(flight)) {
    return
  }

  if (mode === 'live') {
    const timestamp = positionTime(flight)
    if (timestamp <= Date.now() + 60000) latestLivePosition = Math.max(latestLivePosition, timestamp)
  }
  if (mode === 'live' && !isFresh(flight)) {
    return
  }

  const previous = aircraft.get(flight.icao24)

  if (
    previous
    && positionTime(previous.flight) > positionTime(flight)
  ) {
    return
  }

  const marker = previous?.marker ?? L.marker(
    [flight.latitude, flight.longitude],
    {
      icon: createAircraftIcon(
        flight,
        mode === 'archive',
      ),
    },
  )

  if (!previous) {
    marker.on('click', () => {
      const selected = aircraft.get(flight.icao24)

      if (selected) {
        void showHistory(selected.flight)
      }
    })
  }

    if (previous) {
    const konumDegisti =
      previous.flight.latitude !== flight.latitude ||
      previous.flight.longitude !== flight.longitude

    if (konumDegisti) {
      marker.setLatLng([flight.latitude, flight.longitude])
    }

    if (previous.flight.trackDegrees !== flight.trackDegrees) {
      marker.setIcon(createAircraftIcon(flight, mode === 'archive'))
    }
  }

  const label = document.createElement('span')
  label.style.whiteSpace = 'pre-line'

  label.textContent =
    `${flight.callsign || 'Bilinmiyor'} · ${flight.icao24}\n`
    + flightInfo(flight)
    + `\nSon gözlem: ${formatTime(flight.positionUpdatedAtUtc)}`

  marker.unbindTooltip()
  marker.bindTooltip(label)

  aircraft.set(flight.icao24, {
    flight,
    marker,
    stale: mode === 'archive',
  })

 
if (selectedIcao24 === flight.icao24) {
  renderFlightPanel(flight)

  if (mode === 'live' && followingSelected) {
    map.panTo(
      [flight.latitude, flight.longitude],
      {
        animate: true,
        duration: 0.5,
      },
    )

    addLiveTrailPoint(flight)

    details.textContent =
      `Canlı takip: ${flight.callsign || flight.icao24}`
      + ` · Son konum: ${formatTime(flight.positionUpdatedAtUtc)}`
      + ` · İz: ${liveTrailPoints.length} gerçek konum`
  }
}

  }


// =====================================================
// API
// =====================================================

async function fetchFlights(
  url: string,
): Promise<FlightObservation[]> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000),
  })

  if (!response.ok) {
    throw new Error(
      `API hatası: HTTP ${response.status}`,
    )
  }

  return await response.json() as FlightObservation[]
}

// =====================================================
// UÇAK DETAY PANELİ
// =====================================================

function renderFlightPanel(
  flight: FlightObservation,
): void {
  flightPanel.hidden = false
  panelTitle.textContent = flight.callsign || flight.icao24

  panelContent.replaceChildren()

  const rows: [string, string][] = [
    ['ICAO24', flight.icao24],
    ['Çağrı kodu', flight.callsign || 'Bilinmiyor'],
    ['Konum zamanı', formatTime(flight.positionUpdatedAtUtc)],
    [
      'Veri türü',
      mode === 'archive'
        ? 'Arşiv gözlemi'
        : 'Canlı takip',
    ],
    ['Enlem', flight.latitude.toFixed(5)],
    ['Boylam', flight.longitude.toFixed(5)],
  ]

  for (const [name, value] of rows) {
    const row = document.createElement('div')
    row.className = 'panel-row'

    const label = document.createElement('span')
    label.textContent = name

    const text = document.createElement('strong')
    text.textContent = value

    row.append(label, text)
    panelContent.append(row)
  }

  const metrics = document.createElement('p')
  metrics.className = 'panel-metrics'
  metrics.textContent = flightInfo(flight)

  panelContent.append(metrics)
  
followAircraft.hidden = mode !== 'live'

followAircraft.disabled =
  mode !== 'live' || !isFresh(flight)

followAircraft.textContent = followingSelected
  ? 'Takibi durdur'
  : 'Canlı takip et'

followAircraft.setAttribute(
  'aria-pressed',
  String(followingSelected),
)

}

// =====================================================
// GEÇMİŞ UÇUŞ ROTASINI ÇİZ
// =====================================================

const replay = $('#replay')
const replayPlay = $<HTMLButtonElement>('#replay-play')
const replayTime = $<HTMLInputElement>('#replay-time')
let replaySamples: FlightObservation[] = []
let replayMarker: L.Marker | undefined
let replayTimer: number | undefined

function pauseReplay(): void {
  window.clearInterval(replayTimer)
  replayTimer = undefined
  replayPlay.textContent = 'Oynat'
}
function stopReplay(): void {
  pauseReplay()
  replayMarker?.remove()
  replayMarker = undefined
  replaySamples = []
  replay.hidden = true
}
function prepareReplay(points: FlightObservation[]): void {
  replaySamples = points.filter(p => Number.isFinite(positionTime(p)))
  replay.hidden = replaySamples.length === 0
  replayTime.max = String(Math.max(0, replaySamples.length - 1))
  replayTime.value = '0'
  replayPlay.disabled = replaySamples.length < 2
  replayTime.disabled = replayPlay.disabled
  if (replaySamples.length) $('#replay-reading').textContent = formatTime(replaySamples[0].positionUpdatedAtUtc) + ' · ' + flightInfo(replaySamples[0])
}
function renderReplayPoint(): void {
  const point = replaySamples[Number(replayTime.value)]
  if (!point) return
  const coords: L.LatLngTuple = [point.latitude, point.longitude]
  const icon = createAircraftIcon(point, false)
  if (replayMarker) replayMarker.setLatLng(coords).setIcon(icon)
  else replayMarker = L.marker(coords, { icon, interactive: false, zIndexOffset: 1200 }).addTo(map)
  if (!map.getBounds().contains(coords)) map.panTo(coords, { animate: false })
  $('#replay-reading').textContent = formatTime(point.positionUpdatedAtUtc) + ' · ' + flightInfo(point)
}
replayTime.oninput = () => { pauseReplay(); renderReplayPoint() }
replayPlay.onclick = () => {
  if (replayTimer !== undefined) { pauseReplay(); return }
  if (replayTime.value === replayTime.max) replayTime.value = '0'
  renderReplayPoint()
  replayPlay.textContent = 'Duraklat'
  replayTimer = window.setInterval(() => {
    replayTime.stepUp()
    renderReplayPoint()
    if (replayTime.value === replayTime.max) pauseReplay()
  }, 1000)
}

function drawFlightSession(
  session: FlightSession,
  fit = true,
): void {
  stopReplay()
  historyLayer.clearLayers()
  const observations = session.observations
    .filter(hasPosition)
    .slice()
    .sort(
      (a, b) =>
        positionTime(a) - positionTime(b),
    )

  if (observations.length === 0) {
    details.textContent =
      'Bu oturumda geçerli konum yok.'
    return
  }

  const points: L.LatLngTuple[] =
    observations.map(f => [
      f.latitude,
      f.longitude,
    ])

  let segment: L.LatLngTuple[] = []
  let previousTime: number | null = null
  let parts = 0

  const finish = () => {
    if (segment.length >= 2) {
      L.polyline(segment, {
        color: '#f97316',
        weight: 4,
      }).addTo(historyLayer)

      parts++
    }

    segment = []
  }

  for (const observation of observations) {
    const time = positionTime(observation)

    if (
      previousTime !== null
      && (
        !Number.isFinite(time)
        || time < previousTime
        || time - previousTime > 15 * 60 * 1000
      )
    ) {
      finish()
    }

    segment.push([
      observation.latitude,
      observation.longitude,
    ])

    previousTime = Number.isFinite(time)
      ? time
      : null
  }

  finish()

  for (const point of points) {
    L.circleMarker(point, {
      radius: 4,
      color: '#f97316',
      fillOpacity: 1,
    }).addTo(historyLayer)
  }

  prepareReplay(observations)
  if (fit && points.length === 1) {
    map.setView(points[0], 11)
  } else if (fit) {
    map.fitBounds(
      L.latLngBounds(points),
      {
        padding: [40, 40],
        maxZoom: 12,
      },
    )
  }

  details.textContent =
    `${session.callsign || session.icao24} · `
    + `${formatTime(session.startTimeUtc)} – ${formatTime(session.endTimeUtc)}`
    + ` · ${observations.length} konum`
    + ` · ${parts} rota parçası`
    + (
      points.length === 1
        ? ' · Tek konum, çizgi yok.'
        : ''
    )
}

// =====================================================
// UÇUŞ OTURUMU SEÇME MENÜSİ
// =====================================================

function renderFlightSessions(
  sessions: FlightSession[],
  version: number,
  selectedFlight: FlightObservation,
  fit = true,
): void {
  flightSessions.replaceChildren()

  const label = document.createElement('label')
  label.htmlFor = 'session-select'
  label.textContent =
    `Geçmiş uçuş oturumu (${sessions.length})`

  const select = document.createElement('select')
  select.id = 'session-select'

  sessions.forEach((session, i) => {
    const option = document.createElement('option')
    option.value = String(i)

    option.textContent =
      `${formatTime(session.startTimeUtc)} · `
      + `${session.callsign || 'Bilinmiyor'}`
      + ` · ${session.observationCount} konum`

    select.append(option)
  })

  // Arşivden seçilen kaydın tarihine ait oturumu seç.
  const selectedTime = positionTime(selectedFlight)

  const matchingIndex = sessions.findIndex(
    session =>
      selectedTime >= Date.parse(session.startTimeUtc)
      && selectedTime <= Date.parse(session.endTimeUtc)
      && (
        !selectedFlight.callsign
        || !session.callsign
        || selectedFlight.callsign.trim().toLowerCase()
          === session.callsign.trim().toLowerCase()
      ),
  )

  const initialIndex =
    matchingIndex >= 0 ? matchingIndex : 0

  select.value = String(initialIndex)

  select.addEventListener('change', () => {
    if (version !== selectionVersion) return

    const chosen = sessions[Number(select.value)]

    if (chosen) {
      drawFlightSession(chosen)
    }
  })

  flightSessions.append(label, select)
  flightSessions.hidden = false

  drawFlightSession(sessions[initialIndex], fit)
}

// =====================================================
// GEÇMİŞ OTURUMLARI API'DEN AL
// =====================================================

interface RouteAirport {
  name?: string
  iata_code?: string
  icao_code?: string
}

function airportLabel(airport?: RouteAirport): string {
  const code = airport?.iata_code || airport?.icao_code
  return [airport?.name, code].filter(Boolean).join(' · ') || 'Bilinmiyor'
}

const routeCache = new Map<string, { text: string; expires: number }>()

async function showRoute(flight: FlightObservation, version: number): Promise<void> {
  const panel = $<HTMLElement>('#flight-route')
  const callsign = flight.callsign?.trim().toUpperCase()
  if (!callsign || !/^[A-Z0-9]{2,8}$/.test(callsign)) {
    panel.textContent = 'Rota sorgusu için çağrı kodu bulunamadı.'
    return
  }
  const cached = routeCache.get(callsign)
  if (cached && cached.expires > Date.now()) {
    panel.textContent = cached.text
    return
  }
  panel.textContent = 'Rota aranıyor…'
  try {
    const response = await fetch('https://api.adsbdb.com/v0/callsign/' + callsign, {
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok && response.status !== 404) throw new Error()
    const data = response.ok ? await response.json() : null
    const route = data?.response?.flightroute
    const text = route?.origin || route?.destination
      ? airportLabel(route.origin) + ' → ' + airportLabel(route.destination)
      : 'Bu çağrı kodu için rota kaydı bulunamadı.'
    routeCache.set(callsign, { text, expires: Date.now() + 600000 })
    if (version === selectionVersion) panel.textContent = text
  } catch {
    if (version === selectionVersion) panel.textContent = 'Rota servisine ulaşılamadı.'
  }
}

async function showHistory(
  flight: FlightObservation,
  fit = true,
): Promise<void> {
  resetAssistantPanel()
  selectMarker(flight.icao24)
  renderFlightChat(flight.icao24)
  followingSelected = false
  clearLiveTrail()
  activeSessions = []
  renderFlightPanel(flight)

  const version = ++selectionVersion
  void showRoute(flight, version)

  stopReplay()
  historyLayer.clearLayers()
  flightSessions.replaceChildren()
  flightSessions.hidden = true

  details.textContent =
    `${flight.callsign || flight.icao24}: geçmiş oturumlar yükleniyor...`

  try {
    const response = await fetch(
      `/api/flights/${encodeURIComponent(flight.icao24)}/sessions?${sessionQuery()}`,
      {
        signal: AbortSignal.timeout(15000),
      },
    )

    if (!response.ok) {
      throw new Error(
        `Oturum API hatası: HTTP ${response.status}`,
      )
    }

    const sessions =
      await response.json() as FlightSession[]

    if (version !== selectionVersion) return

    if (sessions.length === 0) {
      details.textContent =
        'Bu uçağa ait geçmiş oturum bulunamadı.'
      return
    }

    activeSessions = sessions

    renderFlightSessions(
      sessions,
      version,
      flight,
      fit,
    )
  } catch (error) {
    if (version !== selectionVersion) return

    details.textContent =
      error instanceof Error
        ? error.message
        : 'Geçmiş yüklenemedi.'
  }
}

// =====================================================
// HARİTA YAKINLAŞTIRMA
// =====================================================

function fitVisibleAircraft(): void {
  const points = aircraftLayer.getLayers()
    .filter(
      (layer): layer is L.Marker =>
        layer instanceof L.Marker,
    )
    .map(marker => marker.getLatLng())

  if (points.length === 0) return

  if (points.length === 1) {
    map.setView(points[0], 10)
  } else {
    map.fitBounds(
      L.latLngBounds(points),
      {
        padding: [30, 30],
        maxZoom: 10,
      },
    )
  }
}

// =====================================================
// CANLI UÇUŞLARI YÜKLE
// =====================================================

async function loadLive(): Promise<void> {
  if (mode !== 'live') return

  const version = ++requestVersion

  refresh.disabled = true
  status.textContent = 'Güncel uçaklar yükleniyor...'

  try {
    const flights = await fetchFlights(
      '/api/flights/latest?onlyRecent=true',
    )

    if (
      version !== requestVersion
      || mode !== 'live'
    ) {
      return
    }

    for (const flight of flights) {
      upsertFlight(flight)
    }

    refreshVisibility()

  } catch (error) {
    if (version !== requestVersion) return

    status.textContent = error instanceof Error
      ? error.message
      : 'Güncel uçuşlar yüklenemedi.'
  } finally {
    if (version === requestVersion) {
      refresh.disabled = false
    }
  }
}

// =====================================================
// GEÇMİŞ KAYITLARI YÜKLE
// =====================================================

// Arşivde, seçilen aralığın bitişinden sonraki oturumlar gösterilmez.
function sessionQuery(): string {
  const params = new URLSearchParams({ limit: '500' })

  if (mode === 'archive') {
    const to = fromLocalInput(archiveTo.value)

    if (Number.isFinite(to.getTime())) {
      params.set('beforeUtc', to.toISOString())
    }
  }

  return params.toString()
}

async function loadArchive(): Promise<void> {
  if (mode !== 'archive') return

  const from = fromLocalInput(archiveFrom.value)
  const to = fromLocalInput(archiveTo.value)

  if (
    !Number.isFinite(from.getTime())
    || !Number.isFinite(to.getTime())
    || from >= to
    || to.getTime() - from.getTime()
      > 7 * 24 * 60 * 60 * 1000
  ) {
    status.textContent =
      'Geçerli bir başlangıç/bitiş seç; aralık en fazla 7 gün olmalı.'
    return
  }

  const version = ++requestVersion

  archiveLoad.disabled = true
  status.textContent = 'Geçmiş kayıtlar yükleniyor...'

  const params = new URLSearchParams({
    fromUtc: from.toISOString(),
    toUtc: to.toISOString(),
    limit: '1000',
  })

  try {
    const flights = await fetchFlights(
      `/api/flights/archive?${params}`,
    )

    if (
      version !== requestVersion
      || mode !== 'archive'
    ) {
      return
    }

    clearSelection()
    clearAircraft()

    for (const flight of flights) {
      upsertFlight(flight)
    }

    archiveLoaded = true
    archiveTruncated = flights.length >= 1000

    refreshVisibility()
    fitVisibleAircraft()

    if (flights.length === 0) {
      details.textContent =
        'Seçilen zaman aralığında kayıtlı uçak bulunamadı.'
    }
  } catch (error) {
    if (version !== requestVersion) return

    status.textContent = error instanceof Error
      ? error.message
      : 'Arşiv yüklenemedi.'
  } finally {
    if (version === requestVersion) {
      archiveLoad.disabled = false
    }
  }
}

// =====================================================
// CANLI / ARŞİV GÖRÜNÜMÜ DEĞİŞTİR
// =====================================================

function changeView(next: ViewMode): void {
  if (mode === next) return

  requestVersion++

  refresh.disabled = false
  archiveLoad.disabled = false

  clearSelection()
  clearAircraft()

  mode = next
  expandedRoute = ''
  hubFilters.hidden = next !== 'live' || !istanbulView
  updateFreshness()
  $('#scope-switch').hidden = next !== 'live'
  showAirports('', undefined)
  activeRegion = ''
  regionPicker.hidden = next !== 'live'

  tabLive.classList.toggle(
    'active',
    next === 'live',
  )

  tabArchive.classList.toggle(
    'active',
    next === 'archive',
  )

  tabLive.setAttribute(
    'aria-pressed',
    String(next === 'live'),
  )

  tabArchive.setAttribute(
    'aria-pressed',
    String(next === 'archive'),
  )

  archiveControls.hidden =
    next !== 'archive'

  archiveLoaded = false
  archiveTruncated = false

  flightSearch.value = ''

  if (next === 'live') {
    map.fitWorld({ animate: false })
    void loadLive()
  } else {
    status.textContent =
      'Tarih ve saat seç, ardından Kayıtları getir.'

    details.textContent =
      'Arşiv gözlemleri canlı konum değildir.'
  }

  map.invalidateSize()
}

// =====================================================
// SIGNALR
// =====================================================

const connection = new HubConnectionBuilder()
  .withUrl('/hubs/flights')
  .withAutomaticReconnect()
  .configureLogging(LogLevel.Warning)
  .build()

connection.on(
  'FlightUpdated',
  (flight: FlightObservation) => {
    liveMessageCount++

    liveStatus.textContent =
      `Canlı bağlantı açık · ${liveMessageCount} mesaj alındı`
      + ` · Son: ${new Date().toLocaleTimeString('tr-TR')}`

    // Arşiv görünümündeyken yeni uçakları ekleme.
    if (mode !== 'live') return

    upsertFlight(flight)
    scheduleVisibilityRefresh()
  },
)

connection.onreconnecting(() => {
  liveStatus.textContent =
    'Canlı bağlantı kesildi; yeniden bağlanılıyor...'
})

connection.onreconnected(() => {
  liveStatus.textContent =
    'Canlı bağlantı yeniden kuruldu.'

  if (mode === 'live') {
    void loadLive()
  }
})

connection.onclose(() => {
  liveStatus.textContent =
    'Canlı bağlantı kapandı; yeniden denenecek.'

  window.setTimeout(
    () => void startLive(),
    5000,
  )
})

// =====================================================
// CANLI BAĞLANTIYI BAŞLAT
// =====================================================

async function startLive(): Promise<void> {
  if (
    connection.state
    !== HubConnectionState.Disconnected
  ) {
    return
  }

  try {
    await connection.start()

    liveStatus.textContent =
      'Canlı bağlantı açık; yeni Kafka mesajı bekleniyor.'
  } catch (error) {
    console.error(
      'SignalR bağlantısı kurulamadı:',
      error,
    )

    liveStatus.textContent =
      'Canlı bağlantı kurulamadı; yeniden denenecek.'

    window.setTimeout(
      () => void startLive(),
      5000,
    )
  }
}

// =====================================================
// BUTONLAR VE ETKİLEŞİMLER
// =====================================================

tabLive.addEventListener('click', () => {
  changeView('live')
})

tabArchive.addEventListener('click', () => {
  changeView('archive')
})

archiveLoad.addEventListener('click', () => {
  void loadArchive()
})

refresh.addEventListener('click', () => {
  if (mode === 'live') {
    void loadLive()
  } else {
    void loadArchive()
  }
})

flightSearch.addEventListener('input', () => {
  clearSelection()
  refreshVisibility()
})

clearSearch.addEventListener('click', () => {
  flightSearch.value = ''

  clearSelection()
  refreshVisibility()

  flightSearch.focus()
})

followAircraft.addEventListener('click', () => {
  if (mode !== 'live' || !selectedIcao24) {
    return
  }

  const selected = aircraft.get(selectedIcao24)

  if (!selected || !isFresh(selected.flight)) {
    return
  }

  if (followingSelected) {
    followingSelected = false

    // Normal uçuş geçmişi ve oturum seçicisine dön.
    void showHistory(selected.flight)
    return
  }

  followingSelected = true

  // Bekleyen geçmiş isteklerini geçersiz kıl.
  selectionVersion++

  // Canlı takibe geçerken geçmiş rota çizimini gizle.
  stopReplay()
  historyLayer.clearLayers()
  seedLiveTrail(selected.flight)

  flightSessions.replaceChildren()
  flightSessions.hidden = true

  renderFlightPanel(selected.flight)

  map.panTo(
    [
      selected.flight.latitude,
      selected.flight.longitude,
    ],
    {
      animate: true,
      duration: 0.5,
    },
  )

  details.textContent =
    `Canlı takip açık: `
    + `${selected.flight.callsign || selected.flight.icao24}`
    + ` · İz: ${liveTrailPoints.length} gerçek konum. Yeni veriler bekleniyor.`
})
const mapChat = document.querySelector<HTMLDialogElement>('#map-chat-dialog')!
const mapChatMessages = document.querySelector<HTMLElement>('#map-chat-messages')!
const mapChatInput = document.querySelector<HTMLInputElement>('#map-chat-input')!
const mapChatForm = document.querySelector<HTMLFormElement>('#map-chat-form')!

document.querySelector('#open-map-chat')!.addEventListener('click', () => {
  mapChat.showModal()
  mapChatInput.focus()
})

document.querySelector('#close-map-chat')!.addEventListener('click', () => {
  mapChat.close()
})

function addMapChatMessage(text: string, mine = false): void {
  const bubble = document.createElement('div')
  bubble.className = mine ? 'chat-bubble chat-mine' : 'chat-bubble chat-reply'
  bubble.textContent = text
  mapChatMessages.append(bubble)
  if (mapChatMessages.childElementCount > 12) mapChatMessages.firstElementChild?.remove()
  mapChatMessages.scrollTop = mapChatMessages.scrollHeight
}

const assistantSessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('')

function assistantError(error: unknown, fallback: string): string {
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'Asistan sorgusu zaman aşımına uğradı.'
  return error instanceof Error && !(error instanceof TypeError) && !(error instanceof SyntaxError)
    ? error.message : fallback
}
const supportSend = mapChatForm.querySelector<HTMLButtonElement>('button')!

mapChatForm.addEventListener('submit', async event => {
  event.preventDefault()
  const question = mapChatInput.value.trim()
  if (!question || supportSend.disabled) return

  supportSend.disabled = true
  supportSend.textContent = 'Yanıtlanıyor…'
  addMapChatMessage(question, true)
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
    addMapChatMessage(result.answer)
  } catch (error) {
    addMapChatMessage(assistantError(error, 'Destek servisine ulaşılamadı.'))
  } finally {
    supportSend.disabled = false
    supportSend.textContent = 'Gönder'
    if (mapChat.open) mapChatInput.focus()
  }
})

const assistantAsk = $<HTMLButtonElement>('#assistant-ask')
const assistantAnswer = $<HTMLElement>('#assistant-answer')
type ChatTurn = { question: string; answer: string }
const flightChats = new Map<string, ChatTurn[]>()
const chatDialog = document.querySelector<HTMLDialogElement>('#flight-chat-dialog')!
const chatTitle = document.querySelector<HTMLElement>('#flight-chat-title')!
const chatHistory = document.querySelector<HTMLElement>('#flight-chat-history')!

document.querySelector('#open-flight-chat')!.addEventListener('click', () => {
  if (!selectedIcao24) return

  const flight = aircraft.get(selectedIcao24)?.flight
  chatTitle.textContent = `Uçuş Asistanı · ${flight?.callsign?.trim() || selectedIcao24}`

  chatDialog.showModal()
  renderFlightChat(selectedIcao24)
  assistantQuestion.focus()
})

document.querySelector('#close-flight-chat')!.addEventListener('click', () => {
  chatDialog.close()
})

function flightChatKey(icao24: string): string {
  return [mode, icao24, mode === 'archive' ? [archiveFrom.value, archiveTo.value].join('|') : ''].join('/')
}

function renderFlightChat(icao24: string): void {
  const turns = flightChats.get(flightChatKey(icao24)) ?? []
  chatHistory.replaceChildren()

  for (const turn of turns) {
    const question = document.createElement('div')
    question.className = 'chat-bubble chat-mine'
    question.textContent = turn.question

    const answer = document.createElement('div')
    answer.className = 'chat-bubble chat-reply'
    answer.textContent = turn.answer

    chatHistory.append(question, answer)
  }

  chatHistory.scrollTop = chatHistory.scrollHeight
}

const assistantQuestion = $<HTMLTextAreaElement>('#assistant-question')

assistantAsk.addEventListener('click', async () => {
  const question = assistantQuestion.value.trim()
  if (!question) {
    assistantQuestion.focus()
    assistantAnswer.textContent = 'Bir soru yaz.'
    return
  }
  const item = selectedIcao24 && aircraft.get(selectedIcao24)
  if (!item) return
  const version = selectionVersion
  const current = item.flight
  const end = positionTime(current)
  const samples = [...activeSessions.flatMap(session => session.observations), current]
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
  const pendingBubble = document.createElement('div')
  pendingBubble.className = 'chat-bubble chat-mine'
  pendingBubble.textContent = question
  chatHistory.append(pendingBubble)
  chatHistory.scrollTop = chatHistory.scrollHeight
  assistantQuestion.value = ''
  assistantQuestion.focus()
  assistantAnswer.textContent = 'Uçuş gözlemleri sorgulanıyor…'
  try {
    const response = await fetch('/assistant/flight', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question, sessionId: assistantSessionId, scope: [archiveFrom.value, archiveTo.value].join('|'),
        icao24: current.icao24, callsign: current.callsign?.trim(), mode, times,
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
    if (version === selectionVersion) {
      renderFlightChat(current.icao24)
      assistantAnswer.textContent = ''
    }
  } catch (error) {
    if (version === selectionVersion) {
      pendingBubble.remove()
      assistantAnswer.textContent = assistantError(error, 'Uçuş Asistanı servisine ulaşılamadı.')
    }
  } finally {
    if (version === selectionVersion) assistantAsk.disabled = false
  }
})

closePanel.addEventListener('click', clearSelection)

// Her 30 saniyede görünür uçakları yenile.
// Bellekteki 30 dakikadan eski canlı kayıtları temizle.
window.setInterval(() => {
  if (mode === 'live') {
    refreshVisibility()
  }
}, 30000)

// =====================================================
// UYGULAMAYI BAŞLAT
// =====================================================
map.on('moveend', refreshVisibility)
refreshVisibility()
void loadLive()
void startLive()
