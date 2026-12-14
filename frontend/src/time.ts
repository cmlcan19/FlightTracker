// Arşiv saatleri tarayıcının değil Türkiye'nin saatiyle (sabit UTC+3) yorumlanır.
export const TURKEY_TIME_ZONE = 'Europe/Istanbul'
export const TURKEY_OFFSET_MS = 3 * 60 * 60 * 1000

export function formatTime(value: string | null): string {
  return value
    ? new Date(value).toLocaleString('tr-TR', { timeZone: TURKEY_TIME_ZONE })
    : 'Bilinmiyor'
}


export function toLocalInput(value: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const shifted = new Date(value.getTime() + TURKEY_OFFSET_MS)

  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
    + `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`
}

export function fromLocalInput(value: string): Date {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
    ? new Date(`${value}:00+03:00`)
    : new Date(Number.NaN)
}
