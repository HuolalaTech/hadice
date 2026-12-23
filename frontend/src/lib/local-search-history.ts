export const LOCAL_SEARCH_HISTORY_MAX = 20

export function searchHistoryStorageKey(base: string, deviceId: string): string {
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
  return [tag, ...history.filter((item) => item !== tag)].slice(0, LOCAL_SEARCH_HISTORY_MAX)
}

export function loadSearchHistory(storageKey: string): string[] {
  if (!storageKey) return []
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return []
    return normalizeSearchHistory(JSON.parse(raw)).slice(0, LOCAL_SEARCH_HISTORY_MAX)
  } catch {
    return []
  }
}

export function saveSearchHistory(storageKey: string, history: string[]): void {
  if (!storageKey) return
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify(normalizeSearchHistory(history).slice(0, LOCAL_SEARCH_HISTORY_MAX))
    )
  } catch {
    /* ignore */
  }
}
