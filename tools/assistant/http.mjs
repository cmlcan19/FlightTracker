export async function requestJson(service, url, { timeout, ...options }) {
  const deadline = AbortSignal.timeout(timeout)
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { ...options, signal: deadline })
      if (response.ok) return await response.json()
      await response.body?.cancel()
      const error = new Error(service + ' HTTP ' + response.status)
      error.retryable = [502, 503, 504].includes(response.status)
      throw error
    } catch (error) {
      console.warn(service + ' request failed (' + (error.retryable ? error.message : error.name) + ')')
      if (attempt || deadline.aborted || !(error.retryable || error instanceof TypeError)) {
        throw new Error(service + ' servisine erişilemedi.')
      }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
}

export function postJson(body) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}
