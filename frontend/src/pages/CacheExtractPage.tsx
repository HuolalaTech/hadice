import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Database, Search, RefreshCw, Copy, Check, X, Clock, Star, ListFilter } from 'lucide-react'
import { toast } from 'sonner'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { WindowToggleButton } from '@/components/layout/WindowToggleButton'
import { HelpToggleButton } from '@/components/layout/HelpToggleButton'
import { NoDeviceState } from '@/components/layout/NoDeviceState'
import { useDeviceStore } from '@/store/deviceStore'
import { copyTextToClipboard } from '@/lib/clipboard'
import { captureEvent } from '@/lib/posthog'
import {
  cacheExtractAPI,
  type CacheExtractApp,
  type CacheExtractItem,
} from '@/lib/hdc-api/cache-extract'
import {
  loadLastSearch,
  loadSearchHistory,
  pushSearchHistory,
  saveLastSearch,
  saveSearchHistory,
} from '@/lib/cache-extract-search'
import {
  filterCacheItems,
  formatCacheJsonValue,
  indexCacheItems,
  previewCacheValue,
  type IndexedCacheItem,
} from '@/lib/cache-extract-filter'
import {
  cacheFavoriteKey,
  loadFavorites,
  loadFavoritesFilterOn,
  saveFavorites,
  saveFavoritesFilterOn,
  toggleFavoriteKey,
} from '@/lib/cache-extract-favorites'

const LAST_APP_KEY = 'cache-extract-last-app'

function devicePlatform(platform: string | undefined): string {
  return platform === 'android' ? 'android' : 'harmonyos'
}

function lastAppStorageKey(deviceId: string): string {
  return `${LAST_APP_KEY}:${deviceId}`
}

/**
 * 缓存提取：从 Debug 应用沙箱读取 Preferences / shared_prefs，按 key:val 展示。
 */
export function CacheExtractPage(): React.JSX.Element {
  const { selectedDevice } = useDeviceStore()
  const [apps, setApps] = useState<CacheExtractApp[]>([])
  const [packageName, setPackageName] = useState('')
  const [items, setItems] = useState<IndexedCacheItem[]>([])
  const [files, setFiles] = useState<string[]>([])
  const [warning, setWarning] = useState('')
  const deviceId = selectedDevice?.connectKey || ''
  const [searchTerm, setSearchTerm] = useState(() => loadLastSearch(deviceId))
  const [searchHistory, setSearchHistory] = useState(() => loadSearchHistory(deviceId))
  const [showSearchHistory, setShowSearchHistory] = useState(false)
  const [favorites, setFavorites] = useState(() => loadFavorites(deviceId))
  const [favoritesFilterOn, setFavoritesFilterOn] = useState(() => loadFavoritesFilterOn(deviceId))
  const [loadingApps, setLoadingApps] = useState(false)
  const [extracting, setExtracting] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [formattedIds, setFormattedIds] = useState<Set<string>>(() => new Set())
  const searchBoxRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const deferredSearch = useDeferredValue(searchTerm)

  const loadApps = useCallback(async () => {
    if (!selectedDevice) return
    setLoadingApps(true)
    try {
      const list = await cacheExtractAPI.listApps(
        selectedDevice.connectKey,
        devicePlatform(selectedDevice.platform)
      )
      setApps(list)
      const saved = localStorage.getItem(lastAppStorageKey(selectedDevice.connectKey)) || ''
      const next = list.some((a) => a.packageName === saved) ? saved : list[0]?.packageName || ''
      setPackageName(next)
    } catch (error) {
      setApps([])
      setPackageName('')
      toast.error(error instanceof Error ? error.message : '读取应用列表失败')
    } finally {
      setLoadingApps(false)
    }
  }, [selectedDevice])

  useEffect(() => {
    setItems([])
    setFiles([])
    setWarning('')
    setFormattedIds(new Set())
    void loadApps()
  }, [loadApps])

  useEffect(() => {
    setSearchTerm(loadLastSearch(deviceId))
    setSearchHistory(loadSearchHistory(deviceId))
    setShowSearchHistory(false)
    setFavorites(loadFavorites(deviceId))
    setFavoritesFilterOn(loadFavoritesFilterOn(deviceId))
  }, [deviceId])

  const rememberSearch = useCallback((raw: string) => {
    const trimmed = raw.trim()
    saveLastSearch(deviceId, raw)
    if (!trimmed) return
    setSearchHistory((prev) => {
      const next = pushSearchHistory(prev, trimmed)
      saveSearchHistory(deviceId, next)
      return next
    })
  }, [deviceId])

  const applySearch = useCallback((value: string) => {
    setSearchTerm(value)
  }, [])

  const clearSearch = useCallback(() => {
    setSearchTerm('')
    saveLastSearch(deviceId, '')
    searchInputRef.current?.focus()
  }, [deviceId])

  useEffect(() => {
    if (!showSearchHistory) return
    const onPointerDown = (event: MouseEvent) => {
      if (searchBoxRef.current?.contains(event.target as Node)) return
      setShowSearchHistory(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [showSearchHistory])

  const handleExtract = async (): Promise<void> => {
    if (!selectedDevice || !packageName) return
    const platform = devicePlatform(selectedDevice.platform)
    captureEvent('cache extract', { platform })
    setExtracting(true)
    try {
      localStorage.setItem(lastAppStorageKey(selectedDevice.connectKey), packageName)
      const res = await cacheExtractAPI.extract(
        selectedDevice.connectKey,
        platform,
        packageName
      )
      setItems(indexCacheItems(res.items))
      setFiles(res.files)
      setWarning(res.warning || '')
      setFormattedIds(new Set())
      if (res.items.length === 0) {
        toast.warning(res.warning || '没有读到 KV')
      } else {
        toast.success(`已提取 ${res.items.length} 条`)
      }
    } catch (error) {
      setItems([])
      setFiles([])
      toast.error(error instanceof Error ? error.message : '提取失败')
    } finally {
      setExtracting(false)
    }
  }

  const favoriteSet = useMemo(() => new Set(favorites), [favorites])

  const filtered = useMemo(() => {
    const searched = filterCacheItems(items, deferredSearch)
    if (!favoritesFilterOn) return searched
    return searched.filter((it) => favoriteSet.has(cacheFavoriteKey(it.key)))
  }, [items, deferredSearch, favoritesFilterOn, favoriteSet])

  const toggleFavorite = (key: string): void => {
    const next = toggleFavoriteKey(favorites, key)
    setFavorites(next)
    saveFavorites(deviceId, next)
  }

  const toggleFavoritesOnly = (): void => {
    const next = !favoritesFilterOn
    setFavoritesFilterOn(next)
    saveFavoritesFilterOn(deviceId, next)
  }

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 32,
    overscan: 12,
  })

  const toggleJsonFormat = (id: string): void => {
    setFormattedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleCopy = async (it: CacheExtractItem): Promise<void> => {
    const id = `${it.store}:${it.key}`
    if (!(await copyTextToClipboard(`${it.key}=${it.value}`))) return
    setCopiedKey(id)
    setTimeout(() => setCopiedKey(null), 2000)
  }

  if (!selectedDevice) {
    return (
      <div className="p-6 h-full flex flex-col">
        <div className="mb-6">
          <h1 className="text-2xl font-bold flex items-center gap-3">
            <Database className="h-6 w-6 text-primary" />
            缓存提取
            <WindowToggleButton />
            <HelpToggleButton />
          </h1>
        </div>
        <div className="flex-1 flex items-center justify-center">
          <NoDeviceState icon={<Database className="h-16 w-16 mx-auto mb-4 opacity-50" />} />
        </div>
      </div>
    )
  }

  return (
    <div className="p-6 h-full flex flex-col">
      <div className="mb-4 flex items-center justify-between flex-shrink-0">
        <h1 className="text-2xl font-bold flex items-center gap-3">
          <Database className="h-6 w-6 text-primary" />
          缓存提取
          <WindowToggleButton />
          <HelpToggleButton />
        </h1>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            captureEvent('cache extract apps refreshed', {
              platform: devicePlatform(selectedDevice.platform),
            })
            void loadApps()
          }}
          disabled={loadingApps || extracting}
          className="gap-2"
        >
          <RefreshCw className={`h-4 w-4 ${loadingApps ? 'animate-spin' : ''}`} />
          刷新应用
        </Button>
      </div>

      <div className="mb-4 flex items-center gap-3 flex-shrink-0">
        <Select
          value={packageName || undefined}
          onValueChange={setPackageName}
          disabled={loadingApps || apps.length === 0}
        >
          <SelectTrigger className="w-[320px]">
            <SelectValue placeholder={loadingApps ? '正在读取应用…' : '选择应用'} />
          </SelectTrigger>
          <SelectContent>
            {apps.map((app) => (
              <SelectItem key={app.packageName} value={app.packageName}>
                {app.appName === app.packageName
                  ? app.packageName
                  : `${app.appName} (${app.packageName})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          onClick={() => void handleExtract()}
          disabled={!packageName || extracting}
          className="gap-2"
        >
          <RefreshCw className={`h-4 w-4 ${extracting ? 'animate-spin' : ''}`} />
          提取缓存
        </Button>
        <div ref={searchBoxRef} className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            ref={searchInputRef}
            placeholder="搜索 key / value / 文件名..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            onFocus={() => {
              if (searchHistory.length > 0) setShowSearchHistory(true)
            }}
            onBlur={() => rememberSearch(searchTerm)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                rememberSearch(searchTerm)
                setShowSearchHistory(false)
              } else if (e.key === 'Escape') {
                setShowSearchHistory(false)
              }
            }}
            className="pl-9 pr-8"
          />
          {searchTerm ? (
            <button
              type="button"
              title="清除搜索"
              aria-label="清除搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground opacity-50 hover:opacity-100"
              onClick={clearSearch}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
          {showSearchHistory && searchHistory.length > 0 ? (
            <div
              className="absolute top-full left-0 right-0 mt-1 z-50 max-h-52 overflow-y-auto rounded-md border border-border bg-popover shadow-lg"
              onMouseDown={(e) => e.preventDefault()}
            >
              <div className="p-1">
                {searchHistory.map((item) => (
                  <div
                    key={item}
                    className="flex items-center gap-1.5 rounded-md px-2 py-1.5 cursor-pointer hover:bg-accent"
                    onClick={() => {
                      applySearch(item)
                      rememberSearch(item)
                      setShowSearchHistory(false)
                      searchInputRef.current?.focus()
                    }}
                  >
                    <Clock className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-popover-foreground">
                      {item}
                    </span>
                    <button
                      type="button"
                      className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground/40 hover:bg-destructive/10 hover:text-destructive"
                      title="删除此搜索记录"
                      aria-label={`删除搜索记录 ${item}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setSearchHistory((prev) => {
                          const next = prev.filter((row) => row !== item)
                          saveSearchHistory(deviceId, next)
                          if (next.length === 0) setShowSearchHistory(false)
                          return next
                        })
                      }}
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <Button
          type="button"
          variant={favoritesFilterOn ? 'default' : 'outline'}
          size="sm"
          className="gap-1.5"
          title={favoritesFilterOn ? '显示全部' : '只看收藏'}
          onClick={toggleFavoritesOnly}
        >
          <ListFilter className="h-3.5 w-3.5" />
          {favoritesFilterOn ? '只看收藏' : '全部'}
        </Button>
        <span className="text-sm text-muted-foreground whitespace-nowrap">
          {filtered.length} / {items.length} 项
        </span>
      </div>

      {warning ? (
        <p className="mb-2 text-xs text-amber-700 dark:text-amber-300">{warning}</p>
      ) : null}
      {files.length > 0 ? (
        <p className="mb-2 text-xs text-muted-foreground truncate" title={files.join(', ')}>
          已读 {files.length} 个文件
        </p>
      ) : null}

      <Card className="flex-1 min-h-0 overflow-hidden">
        <div className="grid grid-cols-[minmax(8rem,0.7fr)_1fr_1fr_auto] gap-4 px-4 py-2 border-b text-xs font-medium text-muted-foreground bg-secondary/30">
          <span>文件</span>
          <span>Key</span>
          <span>Value</span>
          <span className="w-16"></span>
        </div>
        <div ref={listRef} className="h-[calc(100%-36px)] overflow-auto">
          {extracting ? (
            <div className="flex items-center justify-center py-12">
              <RefreshCw className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground">
              {items.length === 0
                ? '选择应用后点击「提取缓存」'
                : favoritesFilterOn
                  ? '没有收藏的 KV'
                  : '未找到匹配的 KV'}
            </div>
          ) : (
            <div className="relative w-full" style={{ height: rowVirtualizer.getTotalSize() }}>
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const it = filtered[virtualRow.index]
                const id = `${it.store}:${it.key}`
                const preview = previewCacheValue(it.value)
                const prettyJson = formatCacheJsonValue(it.value)
                const showingJson = Boolean(prettyJson && formattedIds.has(id))
                const starred = favoriteSet.has(cacheFavoriteKey(it.key))
                return (
                  <div
                    key={id}
                    data-index={virtualRow.index}
                    ref={rowVirtualizer.measureElement}
                    className={`absolute left-0 top-0 grid w-full grid-cols-[minmax(8rem,0.7fr)_1fr_1fr_auto] gap-4 border-b border-border/30 px-4 py-1.5 hover:bg-secondary/30 group ${showingJson ? 'items-start' : 'items-center'}`}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <span className="font-mono text-xs text-muted-foreground truncate" title={it.store}>
                      {it.store}
                    </span>
                    <span className="font-mono text-sm text-muted-foreground truncate" title={it.key}>
                      {it.key}
                    </span>
                    {showingJson ? (
                      <pre
                        className="max-h-72 overflow-auto whitespace-pre-wrap break-all font-mono text-xs cursor-pointer hover:text-primary transition-colors"
                        title="点击收起格式化"
                        onClick={() => toggleJsonFormat(id)}
                      >
                        {prettyJson}
                      </pre>
                    ) : (
                      <span
                        className={`font-mono text-sm truncate ${prettyJson ? 'cursor-pointer hover:text-primary transition-colors' : ''}`}
                        title={prettyJson ? '点击格式化 JSON' : preview}
                        onClick={prettyJson ? () => toggleJsonFormat(id) : undefined}
                      >
                        {preview}
                      </span>
                    )}
                    <div className="flex items-center justify-end gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        className={`h-6 w-6 ${starred ? 'text-amber-500' : 'opacity-0 group-hover:opacity-100'} transition-opacity`}
                        title={starred ? '取消收藏' : '收藏此 Key'}
                        onClick={() => toggleFavorite(it.key)}
                      >
                        <Star className={`h-3 w-3 ${starred ? 'fill-amber-500' : ''}`} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity"
                        onClick={() => void handleCopy(it)}
                      >
                        {copiedKey === id ? (
                          <Check className="h-3 w-3 text-green-700 dark:text-green-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </Card>
    </div>
  )
}
