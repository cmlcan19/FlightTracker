import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './style.css'
import './region-map.css'
import { continents, istanbulRoute, countAirport, showAirports, loadRouteCatalog, routeCatalogLoaded, type AirportCount } from './istanbul-map'
import { flightRegion } from './flight-regions'
import {
  HubConnectionBuilder,
  HubConnectionState,
  LogLevel,
} from '@microsoft/signalr'
import {
  FRESH_MS, PRUNE_MS, MAX_ARCHIVE_MARKERS,
  type AircraftItem, type FlightObservation, type FlightSession, type ViewMode,
} from './types'
import { $, renderLayout } from './layout'
import { formatTime, fromLocalInput, toLocalInput } from './time'
import { flightInfo, flightMetrics, hasPosition, isFresh, positionTime } from './flight-data'
import { createAircraftIcon as buildAircraftIcon } from './aircraft-icon'
import { renderFlightChat, resetAssistantPanel, setupChats } from './chat'

// =====================================================
// HTML ELEMANLARI
// =====================================================

renderLayout(document.querySelector<HTMLDivElement>('#app')!)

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

const map = L.map('map', { worldCopyJump: true, zoomControl: false }).fitWorld()
L.control.zoom({ position: 'topleft' }).addTo(map)

L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
  subdomains: 'abcd',
  maxZoom: 20,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> katkıcıları &copy; <a href="https://carto.com/attributions">CARTO</a>',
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

const today = fromLocalInput(`${toLocalInput(new Date()).slice(0, 10)}T00:00`)

archiveFrom.value = toLocalInput(today)

const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000)

archiveTo.value = toLocalInput(tomorrow)

// =====================================================
// KONUM DOĞRULAMA
// =====================================================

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
// =====================================================
// UÇUŞ BİLGİLERİ
// =====================================================

// =====================================================
// UÇAK İKONLARI
// =====================================================

function createAircraftIcon(flight: FlightObservation, stale: boolean): L.DivIcon {
  return buildAircraftIcon(flight, stale, flight.icao24 === selectedIcao24)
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
    color: '#fbbf24',
    fillColor: '#fbbf24',
    fillOpacity: 1,
  }).addTo(liveTrailLayer)

  if (coordinates.length >= 2) {
    L.polyline(coordinates, {
      color: '#fbbf24',
      weight: 3,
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
  // İstanbul rota listesi (~400 KB) yalnızca ilk kez gerektiğinde indirilir.
  if (next && !routeCatalogLoaded()) {
    istanbulButton.disabled = true
    status.textContent = 'İstanbul rotaları yükleniyor…'
    loadRouteCatalog()
      .then(() => switchScope(true))
      .catch(() => { status.textContent = 'İstanbul rotaları yüklenemedi.' })
      .finally(() => { istanbulButton.disabled = false })
    return
  }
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
// Fare butona gelince listeyi önceden indirmeye başla.
istanbulButton.addEventListener('pointerenter', () => void loadRouteCatalog().catch(() => {}), { once: true })
let activeRegion = ''
let regionGroups = new Map<string, RegionGroup>()
const regionPicker = document.createElement('select')
regionPicker.className = 'flight-region-picker'
regionPicker.setAttribute('aria-label', 'Uçuş bölgesi')
regionPicker.add(new Option('Tüm bölgeler', ''))
$('#region-slot').append(regionPicker)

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

// Durum kartı: büyük sayılar + kısa açıklama satırı.
function renderStatus(stats: [number, string][], notes: string[]): void {
  const grid = document.createElement('div')
  grid.className = 'status-stats'
  for (const [value, label] of stats) {
    const stat = document.createElement('div')
    const number = document.createElement('strong')
    number.textContent = value.toLocaleString('tr-TR')
    const caption = document.createElement('span')
    caption.textContent = label
    stat.append(number, caption)
    grid.append(stat)
  }
  const note = document.createElement('p')
  note.className = 'status-note'
  note.textContent = notes.filter(Boolean).join(' · ')
  status.replaceChildren(grid, ...(note.textContent ? [note] : []))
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
    renderStatus(
      activeRegion
        ? [[regionGroups.get(activeRegion)?.points.length ?? 0, 'güncel uçak']]
        : [[count, 'güncel uçak'], [regionGroups.size, istanbulView ? 'kıta' : 'bölge']],
      [
        activeRegion,
        istanbulView ? (hubFilter || 'IST + SAW') + ' · kayıtlı çağrı kodu rotası' : '',
        'Son 10 dakika',
      ],
    )
  } else if (!archiveLoaded) {
    status.textContent =
      'Geçmiş kayıtları görmek için tarih aralığı seçip Kayıtları getir.'
  } else {
    renderStatus(
      [[count, 'gösterilen'], [matched.length, 'eşleşen']],
      [
        matched.length > MAX_ARCHIVE_MARKERS ? 'İlk 100 gösteriliyor, aramayla daralt.' : '',
        archiveTruncated ? 'API sonucu 1000 kayıtla sınırlı.' : '',
      ],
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

  const metrics = flightMetrics(flight)
  const stats = document.createElement('div')
  stats.className = 'panel-stats'

  for (const [name, value] of [
    ['Yükseklik', metrics.altitude],
    ['Hız', metrics.speed],
    ['Yön', metrics.direction],
  ]) {
    const stat = document.createElement('div')
    const label = document.createElement('span')
    label.textContent = name
    const text = document.createElement('strong')
    text.textContent = value
    stat.append(label, text)
    stats.append(stat)
  }

  panelContent.append(stats)

  const rows: [string, string][] = [
    ['ICAO24', flight.icao24],
    ['Çağrı kodu', flight.callsign || 'Bilinmiyor'],
    ['Durum', metrics.ground],
    ['Konum zamanı', formatTime(flight.positionUpdatedAtUtc)],
    [
      'Veri türü',
      mode === 'archive'
        ? 'Arşiv gözlemi'
        : 'Canlı takip',
    ],
    ['Konum', `${flight.latitude.toFixed(4)}, ${flight.longitude.toFixed(4)}`],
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
        color: '#fbbf24',
        weight: 3,
        opacity: 0.9,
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
      radius: 2.5,
      weight: 0,
      color: '#fbbf24',
      fillColor: '#fbbf24',
      fillOpacity: 0.9,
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
  name?: string | null
  iata?: string | null
  icao?: string | null
}

function airportLabel(airport?: RouteAirport | null): string {
  const code = airport?.iata || airport?.icao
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
    // API rotayı adsbdb'den sorgular ve sunucu tarafında önbelleğe alır.
    const response = await fetch('/api/routes/' + encodeURIComponent(callsign), {
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok && response.status !== 404) throw new Error()
    const route = response.ok
      ? await response.json() as { origin?: RouteAirport | null, destination?: RouteAirport | null }
      : null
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

    liveStatus.dataset.state = 'ok'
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
  liveStatus.dataset.state = 'warn'
    liveStatus.textContent =
    'Canlı bağlantı kesildi; yeniden bağlanılıyor...'
})

connection.onreconnected(() => {
  liveStatus.dataset.state = 'ok'
    liveStatus.textContent =
    'Canlı bağlantı yeniden kuruldu.'

  if (mode === 'live') {
    void loadLive()
  }
})

connection.onclose(() => {
  liveStatus.dataset.state = 'down'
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

    liveStatus.dataset.state = 'ok'
    liveStatus.textContent =
      'Canlı bağlantı açık; yeni Kafka mesajı bekleniyor.'
  } catch (error) {
    console.error(
      'SignalR bağlantısı kurulamadı:',
      error,
    )

    liveStatus.dataset.state = 'down'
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

setupChats({
  selectedFlight: () => (selectedIcao24 ? aircraft.get(selectedIcao24)?.flight : undefined),
  selectionVersion: () => selectionVersion,
  mode: () => mode,
  archiveScope: () => [archiveFrom.value, archiveTo.value].join('|'),
  activeSessions: () => activeSessions,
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
