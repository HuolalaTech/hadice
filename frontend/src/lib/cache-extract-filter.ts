import type { CacheExtractItem } from '@/lib/hdc-api/cache-extract'

export interface IndexedCacheItem extends CacheExtractItem {
  q: string
}

const VALUE_PREVIEW_MAX = 240

export function previewCacheValue(value: string, max = VALUE_PREVIEW_MAX): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** 仅对象/数组（含双重编码字符串）可格式化；标量 JSON 保持原样。 */
export function formatCacheJsonValue(value: string): string | null {
  const text = value.replace(/^\uFEFF/, '').trim()
  if (!text) return null
  try {
    let parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'string') {
      const inner = parsed.trim()
      if (
        (inner.startsWith('{') && inner.endsWith('}')) ||
        (inner.startsWith('[') && inner.endsWith(']'))
      ) {
        parsed = JSON.parse(inner)
      } else {
        return null
      }
    }
    if (parsed === null || typeof parsed !== 'object') return null
    return JSON.stringify(parsed, null, 2)
  } catch {
    return null
  }
}

export function indexCacheItems(items: CacheExtractItem[]): IndexedCacheItem[] {
  const out = items.map((it) => ({
    store: it.store,
    key: it.key,
    value: it.value,
    q: `${it.store}\n${it.key}\n${it.value}`.toLowerCase(),
  }))
  out.sort((a, b) => a.key.localeCompare(b.key) || a.store.localeCompare(b.store))
  return out
}

export function filterCacheItems(items: IndexedCacheItem[], term: string): IndexedCacheItem[] {
  const q = term.trim().toLowerCase()
  if (!q) return items
  return items.filter((it) => (it.q || `${it.store}\n${it.key}\n${it.value}`.toLowerCase()).includes(q))
}
