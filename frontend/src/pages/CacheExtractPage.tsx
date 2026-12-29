import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Database, Search, RefreshCw, Copy, Check, X, Clock, Star, ListFilter, Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { appAPI } from '@/lib/hdc-api/app'
import {
  loadLastSearch,
  loadSearchHistory,
  pushSearchHistory,
  saveLastSearch,
  saveSearchHistory,
} from '@/lib/cache-extract-search'
import {
  cacheItemId,
  canEditCacheItem,
  filterCacheItems,
  formatCacheJsonForEdit,
  formatCacheJsonValue,
  indexCacheItems,
  restoreCacheJsonValue,
  previewCacheValue,
  type IndexedCacheItem,
} from '@/lib/cache-extract-filter'
import { parseSearchTerms } from '@/lib/network-search'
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
export function CacheExtractPage({ embedded = false }: { embedded?: boolean } = {}): React.JSX.Element {
  const { selectedDevice } = useDeviceStore()
  const [apps, setApps] = useState<CacheExtractApp[]>([])
  const [packageName, setPackageName] = useState('')
  const [items, setItems] = useState<IndexedCacheItem[]>([])
  const [files, setFiles] = useState<string[]>([])
  const [warning, setWarning] = useState('')
  const deviceId = selectedDevice?.connectKey || ''
  const [searchTags, setSearchTags] = useState(() => parseSearchTerms(loadLastSearch(deviceId), false))
  const [searchDraft, setSearchDraft] = useState('')
  const [searchHistory, setSearchHistory] = useState(() => loadSearchHistory(deviceId))
  const [showSearchHistory, setShowSearchHistory] = useState(false)
  const [favorites, setFavorites] = useState(() => loadFavorites(deviceId))
  const [favoritesFilterOn, setFavoritesFilterOn] = useState(() => loadFavoritesFilterOn(deviceId))
  const [loadingApps, setLoadingApps] = useState(false)
  const [extracting, setExtracting] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [formattedIds, setFormattedIds] = useState<Set<string>>(() => new Set())
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [editing, setEditing] = useState<IndexedCacheItem | null>(null)
  const [editValue, setEditValue] = useState('')
  const [pendingDelete, setPendingDelete] = useState<IndexedCacheItem[] | null>(null)
  const [restartAfterMutate, setRestartAfterMutate] = useState(true)
  const searchBoxRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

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
    setSelectedIds(new Set())
    void loadApps()
  }, [loadApps])

  useEffect(() => {
    setSearchTags(parseSearchTerms(loadLastSearch(deviceId), false))
    setSearchDraft('')
    setSearchHistory(loadSearchHistory(deviceId))
    setShowSearchHistory(false)
    setFavorites(loadFavorites(deviceId))
    setFavoritesFilterOn(loadFavoritesFilterOn(deviceId))
  }, [deviceId])

  const persistSearchTags = useCallback((tags: string[]) => {
    setSearchTags(tags)
    saveLastSearch(deviceId, tags.join(' '))
  }, [deviceId])

  const rememberSearch = useCallback((raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return
    setSearchHistory((prev) => {
      const next = pushSearchHistory(prev, trimmed)
      saveSearchHistory(deviceId, next)
      return next
    })
  }, [deviceId])

  const addSearchTag = useCallback((raw: string): boolean => {
    const terms = parseSearchTerms(raw, false)
    if (terms.length === 0) return false
    const next = [...searchTags]
    for (const term of terms) {
      rememberSearch(term)
      if (!next.some((item) => item.toLowerCase() === term.toLowerCase())) next.push(term)
    }
    persistSearchTags(next)
    setSearchDraft('')
    return true
  }, [persistSearchTags, rememberSearch, searchTags])

  const removeSearchTag = useCallback((tag: string) => {
    persistSearchTags(searchTags.filter((item) => item !== tag))
  }, [persistSearchTags, searchTags])

  const clearSearch = useCallback(() => {
    persistSearchTags([])
    setSearchDraft('')
    searchInputRef.current?.focus()
  }, [persistSearchTags])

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
      setSelectedIds(new Set())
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
    const searched = filterCacheItems(items, searchTags.join(' '))
    if (!favoritesFilterOn) return searched
    return searched.filter((it) => favoriteSet.has(cacheFavoriteKey(it.key)))
  }, [items, searchTags, favoritesFilterOn, favoriteSet])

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
    const id = cacheItemId(it)
    if (!(await copyTextToClipboard(`${it.key}=${it.value}`))) return
    setCopiedKey(id)
    setTimeout(() => setCopiedKey(null), 2000)
  }

  const busy = extracting || mutating
  const allFilteredSelected = filtered.length > 0 && filtered.every((it) => selectedIds.has(cacheItemId(it)))

  const toggleSelected = (id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllFiltered = (): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (allFilteredSelected) {
        for (const it of filtered) next.delete(cacheItemId(it))
      } else {
        for (const it of filtered) next.add(cacheItemId(it))
      }
      return next
    })
  }

  const reloadAfterMutate = async (): Promise<void> => {
    if (!selectedDevice || !packageName) return
    const res = await cacheExtractAPI.extract(
      selectedDevice.connectKey,
      devicePlatform(selectedDevice.platform),
      packageName
    )
    setItems(indexCacheItems(res.items))
    setFiles(res.files)
    setWarning(res.warning || '')
    setFormattedIds(new Set())
    setSelectedIds(new Set())
  }

  const openEdit = (it: IndexedCacheItem): void => {
    if (!canEditCacheItem(it.kind)) {
      toast.error('该类型暂不支持编辑')
      return
    }
    setEditing(it)
    setEditValue(formatCacheJsonForEdit(it.value))
  }

  const finishMutate = async (okText: string): Promise<void> => {
    await reloadAfterMutate()
    if (!restartAfterMutate || !selectedDevice || !packageName) {
      toast.success(`${okText}，应用已停止，请重新打开后再看`)
      return
    }
    try {
      const started = await appAPI.startApp(
        selectedDevice.connectKey,
        packageName,
        devicePlatform(selectedDevice.platform)
      )
      if (started.success) toast.success(`${okText}，已启动应用`)
      else toast.warning(`${okText}，但启动应用失败`)
    } catch {
      toast.warning(`${okText}，但启动应用失败`)
    }
  }

  const saveEdit = async (): Promise<void> => {
    if (!selectedDevice || !packageName || !editing) return
    setMutating(true)
    try {
      await cacheExtractAPI.updateKey(
        selectedDevice.connectKey,
        devicePlatform(selectedDevice.platform),
        packageName,
        editing.path,
        editing.key,
        restoreCacheJsonValue(editing.value, editValue)
      )
      setEditing(null)
      await finishMutate('已改写')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '修改失败')
    } finally {
      setMutating(false)
    }
  }

  const confirmDelete = async (): Promise<void> => {
    if (!selectedDevice || !packageName || !pendingDelete?.length) return
    setMutating(true)
    try {
      await cacheExtractAPI.deleteKeys(
        selectedDevice.connectKey,
        devicePlatform(selectedDevice.platform),
        packageName,
        pendingDelete.map((it) => ({ path: it.path, key: it.key }))
      )
      const deleted = pendingDelete.length
      setPendingDelete(null)
      await finishMutate(`已删除 ${deleted} 条`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除失败')
    } finally {
      setMutating(false)
    }
  }

  if (!selectedDevice) {
    if (embedded) return <></>
    return (
      <div className="p-6 h-full flex flex-col">
        <div className="mb-6">
          <h1 className="text-2xl font-bold flex items-center gap-3">
            <Database className="h-6 w-6 text-primary" />
            数据提取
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

  const refreshAppsButton = (
        <Button data-button-id="refresh-apps" data-button-label="刷新应用"
          variant="outline"
          size="sm"
          onClick={() => {
            captureEvent('cache extract apps refreshed', {
              platform: devicePlatform(selectedDevice.platform),
            })
            void loadApps()
          }}
          disabled={loadingApps || busy}
          className="gap-2"
        >
          <RefreshCw className={`h-4 w-4 ${loadingApps ? 'animate-spin' : ''}`} />
          刷新应用
        </Button>
  )

  return (
    <div className={embedded ? 'h-full flex flex-col min-h-0' : 'p-6 h-full flex flex-col'}>
      {embedded ? null : (
      <div className="mb-4 flex items-center justify-between flex-shrink-0">
          <h1 className="text-2xl font-bold flex items-center gap-3">
            <Database className="h-6 w-6 text-primary" />
            数据提取
            <WindowToggleButton />
            <HelpToggleButton />
          </h1>
        {refreshAppsButton}
      </div>
      )}

      <div className="mb-2 flex items-center gap-3 flex-shrink-0">
        {embedded ? refreshAppsButton : null}
        <Select
          value={packageName || undefined}
          onValueChange={setPackageName}
          disabled={loadingApps || apps.length === 0 || busy}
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
        <Button data-button-id="extract-cache" data-button-label="提取缓存"
          size="sm"
          onClick={() => void handleExtract()}
          disabled={!packageName || busy}
          className="gap-2"
        >
          <RefreshCw className={`h-4 w-4 ${extracting ? 'animate-spin' : ''}`} />
          提取缓存
        </Button>
        <div ref={searchBoxRef} className="relative flex-1">
          <div
            className="flex h-9 w-full min-w-0 flex-nowrap items-center gap-1 overflow-hidden rounded-md border border-input bg-background px-2"
            onClick={() => {
              searchInputRef.current?.focus()
              if (searchHistory.length > 0) setShowSearchHistory(true)
            }}
          >
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            {searchTags.map((tag) => (
              <span
                key={tag}
                className="inline-flex min-w-0 max-w-[40%] shrink items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-xs font-mono"
                title={tag}
              >
                <span className="min-w-0 truncate whitespace-nowrap">{tag}</span>
                <button data-button-id="delete-filter" data-button-label="删除此筛选"
                  type="button"
                  className="inline-flex h-3 w-3 shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted hover:text-foreground"
                  title="删除此筛选"
                  aria-label={`删除筛选 ${tag}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    removeSearchTag(tag)
                  }}
                >
                  <X className="h-2 w-2" />
                </button>
              </span>
            ))}
            <input
              ref={searchInputRef}
              placeholder={searchTags.length === 0 ? '搜索 key / value / 文件名，回车确认' : '添加…'}
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              onFocus={() => {
                if (searchHistory.length > 0) setShowSearchHistory(true)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault()
                  if (addSearchTag(searchDraft)) setShowSearchHistory(false)
                } else if (e.key === 'Backspace' && !searchDraft && searchTags.length > 0) {
                  removeSearchTag(searchTags[searchTags.length - 1])
                } else if (e.key === 'Escape') {
                  setShowSearchHistory(false)
                }
              }}
              className="min-w-[4ch] flex-1 truncate border-0 bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground"
            />
            {searchTags.length > 0 || searchDraft ? (
              <button data-button-id="clear-search" data-button-label="清除搜索"
                type="button"
                title="清除搜索"
                aria-label="清除搜索"
                className="rounded p-0.5 text-muted-foreground opacity-50 hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation()
                  clearSearch()
                }}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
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
                      addSearchTag(item)
                      setShowSearchHistory(false)
                      searchInputRef.current?.focus()
                    }}
                  >
                    <Clock className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-popover-foreground">
                      {item}
                    </span>
                    <button data-button-id="delete-search-history" data-button-label="删除此搜索记录"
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
        <Button data-button-id={favoritesFilterOn ? 'show-all' : 'filter-favorites'} data-button-label={favoritesFilterOn ? '显示全部' : '只看收藏'}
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
        <Button data-button-id="delete-selected" data-button-label="删除所选"
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={selectedIds.size === 0 || busy}
          onClick={() => {
            const rows = items.filter((it) => selectedIds.has(cacheItemId(it)))
            if (rows.length > 0) setPendingDelete(rows)
          }}
        >
          <Trash2 className="h-3.5 w-3.5" />
          删除所选{selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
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
        <div className="grid grid-cols-[28px_minmax(8rem,0.7fr)_1fr_1fr_auto] gap-3 px-4 py-2 border-b text-xs font-medium text-muted-foreground bg-secondary/30">
          <Checkbox
            checked={allFilteredSelected}
            disabled={filtered.length === 0 || busy}
            onCheckedChange={() => toggleSelectAllFiltered()}
            aria-label="全选当前列表"
          />
          <span>文件</span>
          <span>Key</span>
          <span>Value</span>
          <span className="w-28"></span>
        </div>
        <div ref={listRef} className="h-[calc(100%-36px)] overflow-auto">
          {busy ? (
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
                const id = cacheItemId(it)
                const preview = previewCacheValue(it.value)
                const prettyJson = formatCacheJsonValue(it.value)
                const showingJson = Boolean(prettyJson && formattedIds.has(id))
                const starred = favoriteSet.has(cacheFavoriteKey(it.key))
                return (
                  <div
                    key={id}
                    data-index={virtualRow.index}
                    ref={rowVirtualizer.measureElement}
                    className={`absolute left-0 top-0 grid w-full grid-cols-[28px_minmax(8rem,0.7fr)_1fr_1fr_auto] gap-3 border-b border-border/30 px-4 py-1.5 hover:bg-secondary/30 group ${showingJson ? 'items-start' : 'items-center'}`}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <Checkbox
                      checked={selectedIds.has(id)}
                      disabled={busy}
                      onCheckedChange={() => toggleSelected(id)}
                      aria-label={`选择 ${it.key}`}
                    />
                    <span className="font-mono text-xs text-muted-foreground truncate" title={it.path || it.store}>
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
                      <Button data-button-id={starred ? 'unfavorite' : 'favorite'} data-button-label={starred ? '取消收藏' : '收藏此 Key'}
                        variant="ghost"
                        size="icon"
                        className={`h-6 w-6 ${starred ? 'text-amber-500' : 'opacity-0 group-hover:opacity-100'} transition-opacity`}
                        title={starred ? '取消收藏' : '收藏此 Key'}
                        onClick={() => toggleFavorite(it.key)}
                      >
                        <Star className={`h-3 w-3 ${starred ? 'fill-amber-500' : ''}`} />
                      </Button>
                      <Button data-button-id="copy" data-button-label="复制" title="复制" aria-label="复制"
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
                      <Button data-button-id="edit" data-button-label={canEditCacheItem(it.kind) ? '编辑' : '该类型暂不支持编辑'}
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity"
                        title={canEditCacheItem(it.kind) ? '编辑' : '该类型暂不支持编辑'}
                        disabled={busy || !canEditCacheItem(it.kind)}
                        onClick={() => openEdit(it)}
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button data-button-id="delete" data-button-label="删除"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity"
                        title="删除"
                        disabled={busy}
                        onClick={() => setPendingDelete([it])}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </Card>

      <Dialog open={Boolean(editing)} onOpenChange={(open) => { if (!open && !mutating) setEditing(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>编辑缓存</DialogTitle>
            <DialogDescription>
              将停止应用 {packageName} 并写回 {editing?.store} / {editing?.key}。
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            className={`font-mono text-xs ${editing && formatCacheJsonValue(editing.value) ? 'min-h-64' : 'min-h-32'}`}
            disabled={mutating}
          />
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={restartAfterMutate}
              disabled={mutating}
              onCheckedChange={(checked) => setRestartAfterMutate(checked === true)}
            />
            完成后启动应用
          </label>
          <DialogFooter>
            <Button data-button-id="cancel" data-button-label="取消" variant="outline" disabled={mutating} onClick={() => setEditing(null)}>取消</Button>
            <Button data-button-id="save" data-button-label="保存" disabled={mutating} onClick={() => void saveEdit()}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(pendingDelete)} onOpenChange={(open) => { if (!open && !mutating) setPendingDelete(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除缓存</DialogTitle>
            <DialogDescription>
              将停止应用 {packageName} 并删除 {pendingDelete?.length || 0} 条 Key。
            </DialogDescription>
          </DialogHeader>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={restartAfterMutate}
              disabled={mutating}
              onCheckedChange={(checked) => setRestartAfterMutate(checked === true)}
            />
            完成后启动应用
          </label>
          <DialogFooter>
            <Button data-button-id="cancel" data-button-label="取消" variant="outline" disabled={mutating} onClick={() => setPendingDelete(null)}>取消</Button>
            <Button data-button-id="delete" data-button-label="删除" variant="destructive" disabled={mutating} onClick={() => void confirmDelete()}>删除</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
