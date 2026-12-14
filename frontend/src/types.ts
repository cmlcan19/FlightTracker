import type * as L from 'leaflet'

export interface FlightObservation {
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

export interface FlightSession {
  icao24: string
  callsign: string | null
  startTimeUtc: string
  endTimeUtc: string
  observationCount: number
  observations: FlightObservation[]
}

export type ViewMode = 'live' | 'archive'

export type AircraftItem = {
  flight: FlightObservation
  marker: L.Marker
  stale: boolean
}

export const FRESH_MS = 10 * 60 * 1000
export const PRUNE_MS = 30 * 60 * 1000
export const MAX_ARCHIVE_MARKERS = 100
