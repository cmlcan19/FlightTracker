const months = new Map([
  ['ocak', 1], ['şubat', 2], ['mart', 3], ['nisan', 4], ['mayıs', 5], ['haziran', 6],
  ['temmuz', 7], ['ağustos', 8], ['eylül', 9], ['ekim', 10], ['kasım', 11], ['aralık', 12],
])

export function explicitDates(question) {
  const dates = new Set()
  const add = (year, month, day) => {
    const serial = [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-')
    const date = new Date(serial)
    if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(serial)) dates.add(serial)
  }
  for (const match of question.matchAll(/\b(20\d{2}|2100)-(\d{2})-(\d{2})\b/g)) add(match[1], match[2], match[3])
  for (const match of question.matchAll(/\b(\d{1,2})[./](\d{1,2})[./](20\d{2}|2100)\b/g)) add(match[3], match[2], match[1])
  for (const match of question.toLocaleLowerCase('tr').matchAll(/\b(\d{1,2})\s+(\p{L}+)\s+(20\d{2}|2100)\b/gu)) {
    if (months.has(match[2])) add(match[3], months.get(match[2]), match[1])
  }
  return [...dates]
}
