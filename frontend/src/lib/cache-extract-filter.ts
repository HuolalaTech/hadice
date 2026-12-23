import type { CacheExtractItem } from '@/lib/hdc-api/cache-extract'
import { parseSearchTerms } from '@/lib/network-search'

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

export function formatCacheJsonForEdit(value: string): string {
  return formatCacheJsonValue(value) ?? value
}

/** 保存时压回一行 JSON；原来是双重编码字符串则继续按字符串写回。 */
export function restoreCacheJsonValue(original: string, edited: string): string {
  if (!formatCacheJsonValue(original)) return edited
  try {
    const editedParsed: unknown = JSON.parse(edited)
    const originalParsed: unknown = JSON.parse(original.replace(/^\uFEFF/, '').trim())
    if (typeof originalParsed === 'string') {
      const inner = typeof editedParsed === 'string' ? JSON.parse(editedParsed) : editedParsed
      return JSON.stringify(JSON.stringify(inner))
    }
    return JSON.stringify(editedParsed)
  } catch {
    return edited
  }
}

export function cacheItemId(it: Pick<CacheExtractItem, 'path' | 'store' | 'key'>): string {
  return `${it.path || it.store}:${it.key}`
}

export function canEditCacheItem(kind: string): boolean {
  return kind !== 'set' && kind !== 'string-array'
}

export function indexCacheItems(items: CacheExtractItem[]): IndexedCacheItem[] {
  const out = items.map((it) => ({
    store: it.store,
    path: it.path,
    key: it.key,
    value: it.value,
    kind: it.kind,
    q: `${it.store}\n${it.key}\n${it.value}`.toLowerCase(),
  }))
  out.sort((a, b) => a.key.localeCompare(b.key) || a.store.localeCompare(b.store))
  return out
}

export function filterCacheItems(items: IndexedCacheItem[], term: string): IndexedCacheItem[] {
  const terms = parseSearchTerms(term, false).map((item) => item.toLowerCase())
  if (terms.length === 0) return items
  return items.filter((it) => {
    const q = it.q || `${it.store}\n${it.key}\n${it.value}`.toLowerCase()
    return terms.some((part) => q.includes(part))
  })
}
