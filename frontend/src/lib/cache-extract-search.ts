export const CACHE_EXTRACT_SEARCH_KEY = 'cache-extract-search'
export const CACHE_EXTRACT_SEARCH_HISTORY_KEY = 'cache-extract-search-history'
export const CACHE_EXTRACT_SEARCH_HISTORY_MAX = 20

export function deviceSearchKey(base: string, deviceId: string): string {
  return `${base}:${deviceId}`
}

export function normalizeSearchHistory(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const tag = item.trim()
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    out.push(tag)
  }
  return out
}

export function pushSearchHistory(history: string[], raw: string): string[] {
  const tag = raw.trim()
  if (!tag) return history
  return [tag, ...history.filter((item) => item !== tag)].slice(0, CACHE_EXTRACT_SEARCH_HISTORY_MAX)
}

export function loadLastSearch(deviceId: string): string {
  if (!deviceId) return ''
  try {
    return localStorage.getItem(deviceSearchKey(CACHE_EXTRACT_SEARCH_KEY, deviceId)) || ''
  } catch {
    return ''
  }
}

export function saveLastSearch(deviceId: string, value: string): void {
  if (!deviceId) return
  try {
    localStorage.setItem(deviceSearchKey(CACHE_EXTRACT_SEARCH_KEY, deviceId), value)
  } catch {
    /* ignore */
  }
}

export function loadSearchHistory(deviceId: string, historyKey = CACHE_EXTRACT_SEARCH_HISTORY_KEY): string[] {
  if (!deviceId) return []
  try {
    const raw = localStorage.getItem(deviceSearchKey(historyKey, deviceId))
    if (!raw) return []
    return normalizeSearchHistory(JSON.parse(raw)).slice(0, CACHE_EXTRACT_SEARCH_HISTORY_MAX)
  } catch {
    return []
  }
}

export function saveSearchHistory(deviceId: string, history: string[], historyKey = CACHE_EXTRACT_SEARCH_HISTORY_KEY): void {
  if (!deviceId) return
  try {
    localStorage.setItem(
      deviceSearchKey(historyKey, deviceId),
      JSON.stringify(normalizeSearchHistory(history).slice(0, CACHE_EXTRACT_SEARCH_HISTORY_MAX))
    )
  } catch {
    /* ignore */
  }
}
