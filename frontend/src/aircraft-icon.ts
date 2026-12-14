import * as L from 'leaflet'
import type { FlightObservation } from './types'

// Seçili: amber · Güncel: mint · Eski/arşiv: gri
export function createAircraftIcon(
  flight: FlightObservation,
  stale: boolean,
  selected: boolean,
): L.DivIcon {
  const color = selected ? '#fbbf24' : stale ? '#7b8794' : '#5eead4'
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
        width="26" height="26" viewBox="0 0 24 24"
        aria-hidden="true"
        style="
          display:block;
          transform:rotate(${rotation}deg);
          transform-origin:center;
          fill:${color};
          stroke:#0a0e13;
          stroke-width:1;
          stroke-linejoin:round;
        ">
        ${shape}
      </svg>
    `,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    tooltipAnchor: [0, -13],
  })
}
