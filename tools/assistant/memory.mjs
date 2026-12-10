export function createMemory(clock = Date.now) {
  const entries = new Map()
  const ttl = 30 * 60_000

  function read(channel, session) {
    const key = channel + '/' + session
    const entry = entries.get(key)
    if (!entry) return []
    if (clock() - entry.updated >= ttl) {
      entries.delete(key)
      return []
    }
    return entry.turns
  }

  return {
    read,
    add(channel, session, turn) {
      const turns = [...read(channel, session), turn].slice(-3)
      const key = channel + '/' + session
      entries.delete(key)
      entries.set(key, { updated: clock(), turns })
      if (entries.size > 256) entries.delete(entries.keys().next().value)
    },
  }
}
