// Operational map sectors. Narrow sectors take priority where rectangles overlap.
type Sector = readonly [name: string, south: number, west: number, north: number, east: number]

const sectors: readonly Sector[] = [
  ['Türkiye ve yakın çevresi', 35, 26, 42.5, 45],
  ['Britanya ve İrlanda', 49.8, -12, 61, 2],
  ['İber Yarımadası', 35.8, -11, 44, 3.5],
  ['İtalya ve Orta Akdeniz', 35, 7, 46, 18.5],
  ['Balkanlar ve Ege', 34, 18.5, 46.5, 30],
  ['Kuzey Avrupa', 55, -12, 72, 32],
  ['Batı Avrupa', 43, -10, 55, 8],
  ['Orta Avrupa', 45, 8, 55, 22],
  ['Doğu Avrupa', 42, 22, 61, 55],
  ['Kafkasya', 38, 39, 45, 51],
  ['Kuzeybatı Afrika', 17, -20, 37, 12],
  ['Kuzeydoğu Afrika', 17, 12, 34, 36],
  ['Batı Afrika', 0, -20, 17, 12],
  ['Orta Afrika', -12, 7, 17, 30],
  ['Doğu Afrika', -16, 30, 17, 53],
  ['Güney Afrika bölgesi', -36, 10, -12, 52],
  ['Orta Doğu', 12, 32, 40, 64],
  ['Orta Asya', 36, 51, 56, 90],
  ['Güney Asya', 5, 60, 36, 93],
  ['Japonya ve Kore', 30, 125, 47, 148],
  ['Doğu Asya', 18, 90, 54, 146],
  ['Güneydoğu Asya', -11, 92, 24, 142],
  ['Batı Sibirya', 53, 48, 75, 102],
  ['Doğu Sibirya', 47, 102, 75, 180],
  ['Avustralya Batı', -44, 110, -10, 134],
  ['Avustralya Doğu', -45, 134, -10, 155],
  ['Yeni Zelanda', -49, 164, -33, 180],
  ['Alaska ve Yukon', 52, -170, 73, -130],
  ['Kanada Batı', 49, -139, 72, -97],
  ['Kanada Doğu', 47, -97, 72, -51],
  ['Kuzey Amerika Batı', 28, -130, 49, -110],
  ['Kuzey Amerika Orta', 25, -110, 49, -88],
  ['Kuzey Amerika Doğu', 24, -88, 49, -59],
  ['Meksika ve Orta Amerika', 7, -118, 33, -77],
  ['Karayipler', 10, -85, 25, -58],
  ['Kuzey Andlar', -18, -83, 13, -65],
  ['Amazon ve kuzey kıyısı', -15, -65, 12, -34],
  ['Güney Andlar', -57, -78, -18, -65],
  ['Güney Amerika güneydoğusu', -57, -65, -15, -32],
]

export function flightRegion(lat: number, lon: number): Sector {
  for (const sector of sectors) {
    const [, south, west, north, east] = sector
    if (lat >= south && lat < north && lon >= west && lon < east) return sector
  }
  // Open ocean and polar areas also have deterministic, named sectors.
  const south = Math.min(60, Math.floor((lat + 90) / 30) * 30 - 90)
  const west = Math.min(135, Math.floor((lon + 180) / 45) * 45 - 180)
  const centerLat = south + 15
  const centerLon = west + 22.5
  const label = `Sektör ${Math.abs(centerLat)}°${centerLat < 0 ? 'G' : 'K'} · ${Math.abs(centerLon)}°${centerLon < 0 ? 'B' : 'D'}`
  return [label, south, west, south + 30, west + 45]
}
