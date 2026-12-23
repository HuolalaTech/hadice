const FAVORITES_KEY = 'cache-extract-favorites'
const FILTER_KEY = 'cache-extract-favorites-filter'
export const CACHE_EXTRACT_FAVORITES_MAX = 500

export function cacheFavoriteKey(key: string | null | undefined): string {
  return String(key || '').trim()
}

export function favoritesStorageKey(deviceId: string): string {
  return `${FAVORITES_KEY}:${deviceId}`
}

export function favoritesFilterStorageKey(deviceId: string): string {
  return `${FILTER_KEY}:${deviceId}`
}

export function normalizeFavorites(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const key = cacheFavoriteKey(item)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  return out.slice(-CACHE_EXTRACT_FAVORITES_MAX)
}

export function toggleFavoriteKey(favorites: string[], raw: string): string[] {
  const key = cacheFavoriteKey(raw)
  if (!key) return favorites
  if (favorites.includes(key)) return favorites.filter((item) => item !== key)
  const next = [...favorites, key]
  return next.length > CACHE_EXTRACT_FAVORITES_MAX
    ? next.slice(next.length - CACHE_EXTRACT_FAVORITES_MAX)
    : next
}

export function loadFavorites(deviceId: string): string[] {
  if (!deviceId) return []
  try {
    const raw = localStorage.getItem(favoritesStorageKey(deviceId))
    if (!raw) return []
    return normalizeFavorites(JSON.parse(raw))
  } catch {
    return []
  }
}

export function saveFavorites(deviceId: string, favorites: string[]): void {
  if (!deviceId) return
  try {
    localStorage.setItem(favoritesStorageKey(deviceId), JSON.stringify(normalizeFavorites(favorites)))
  } catch {
    /* ignore */
  }
}

export function loadFavoritesFilterOn(deviceId: string): boolean {
  if (!deviceId) return false
  try {
    return localStorage.getItem(favoritesFilterStorageKey(deviceId)) === '1'
  } catch {
    return false
  }
}

export function saveFavoritesFilterOn(deviceId: string, on: boolean): void {
  if (!deviceId) return
  try {
    localStorage.setItem(favoritesFilterStorageKey(deviceId), on ? '1' : '0')
  } catch {
    /* ignore */
  }
}
