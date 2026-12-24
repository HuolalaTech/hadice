import React, { useEffect, useLayoutEffect, useRef, useMemo, useCallback, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  Eraser,
  X,
  Clock,
  Star,
  PanelLeftClose,
  ListFilter,
  Globe,
  Search,
  Regex,
  Filter,
  Scissors,
  ArrowDownToLine,
  Download,
  Trash2,
  Radar
} from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { getNetworkRequestKey } from '@/lib/network-request-key'
import { buildNetworkRequestUrl, decodeNetworkUrlForDisplay, stripUrlForFavorite } from '@/lib/network-url'
import { splitTextForHighlight } from '@/lib/network-search'
import { openWebPeek } from '@/lib/open-web-peek'
import { copyTextToClipboard } from '@/lib/clipboard'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import { isDarkTheme } from '@/lib/theme'
import { useThemeStore } from '@/store/themeStore'
import { useNetworkFavoriteStore } from '@/store/networkFavoriteStore'
import { useDeviceStore } from '@/store/deviceStore'
import { SearchHistoryDropdown } from '@/components/SearchHistoryDropdown'
import {
  loadSearchHistory,
  pushSearchHistory,
  saveSearchHistory,
  searchHistoryStorageKey,
} from '@/lib/local-search-history'
import type { NetworkRequest } from '@/types/hdc'

// ======================================================================
// Types
// ======================================================================

interface SearchMatchInfo {
  urlMatch: boolean
  requestBodyMatch: boolean
  responseBodyMatch: boolean
  requestHeadersMatch: boolean
  requestParamsMatch: boolean
  matches: Array<{ start: number; end: number; text: string }>
}

interface NetworkRequestTableProps {
  requests: NetworkRequest[]
  selectedRequest: NetworkRequest | null
  onSelectRequest: (request: NetworkRequest) => void
  searchQuery: string
  searchMatches: Map<string, SearchMatchInfo>
  isFilterMode: boolean
  isRegexMode: boolean
  autoScrollEnabled: boolean
  setAutoScrollEnabled: (enabled: boolean) => void
  /** 一键清空当前抓包面板全部请求 */
  onClearAll?: () => void
  /** 是否显示导出勾选框（默认 false，仅 Android 页面开启） */
  showExportCheckboxes?: boolean
  /** 已选中的请求 ID 集合（用于导出勾选） */
  selectedIds?: Set<string>
  /** 切换单个请求的导出选中状态 */
  onToggleSelect?: (request: NetworkRequest) => void
  /** 全选/取消全选当前可见的请求 */
  onToggleSelectAll?: () => void
  /** 右键菜单：导出单条请求 */
  onExportRequest?: (request: NetworkRequest) => void
  /** 右键菜单：删除单条请求 */
  onDeleteRequest?: (request: NetworkRequest) => void
  /** 右键菜单：基于单条请求生成 mock */
  onMockRequest?: (request: NetworkRequest) => void
  /** 折叠左侧列表面板（Task 5/6 接按钮） */
  onCollapsePanel?: () => void
  /** 传入后在列表顶部启用内置搜索与筛选工具栏（替代页面顶栏搜索框） */
  onSearchQueryChange?: (query: string) => void
  onIsRegexModeChange?: (enabled: boolean) => void
  onIsFilterModeChange?: (enabled: boolean) => void
  /** 勾选请求时的上下文批量操作 */
  onDeleteSelected?: () => void
  onExportSelected?: () => void
  onClearSelection?: () => void
}

// ======================================================================
// Constants
// ======================================================================

const ROW_HEIGHT = 56
const BOUNDARY_HEIGHT = 32
const OVERSCAN = 12
const VIRTUALIZE_ABOVE = 256
const URL_EXTRACT_STORAGE_KEY = 'network-capture-url-extract-regex' // 旧单值，迁移用
const URL_EXTRACT_PATTERNS_KEY = 'network-capture-url-extract-regexes'
const URL_EXTRACT_HISTORY_KEY = 'network-capture-url-extract-history'
const URL_EXTRACT_HISTORY_MAX = 20
const URL_EXTRACT_ACTIVE_MAX = 10
const NETWORK_REQUEST_SEARCH_HISTORY_KEY = 'network-request-search-history'

function normalizePatternList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const list: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    list.push(trimmed)
  }
  return list
}

function loadUrlExtractPatterns(): string[] {
  try {
    const multi = localStorage.getItem(URL_EXTRACT_PATTERNS_KEY)
    if (multi) {
      return normalizePatternList(JSON.parse(multi)).slice(0, URL_EXTRACT_ACTIVE_MAX)
    }
    // 兼容旧版单字符串
    const legacy = localStorage.getItem(URL_EXTRACT_STORAGE_KEY)
    if (legacy?.trim()) return [legacy.trim()]
    return []
  } catch {
    return []
  }
}

function saveUrlExtractPatterns(patterns: string[]): void {
  try {
    const next = normalizePatternList(patterns).slice(0, URL_EXTRACT_ACTIVE_MAX)
    if (next.length === 0) {
      localStorage.removeItem(URL_EXTRACT_PATTERNS_KEY)
      localStorage.removeItem(URL_EXTRACT_STORAGE_KEY)
    } else {
      localStorage.setItem(URL_EXTRACT_PATTERNS_KEY, JSON.stringify(next))
      // 同步旧 key，便于回滚/兼容
      localStorage.setItem(URL_EXTRACT_STORAGE_KEY, next[0])
    }
  } catch (error) {
    console.error('[NetworkRequestTable] 保存 URL 提取正则失败:', error)
  }
}

function loadUrlExtractHistory(): string[] {
  try {
    const raw = localStorage.getItem(URL_EXTRACT_HISTORY_KEY)
    if (!raw) return []
    return normalizePatternList(JSON.parse(raw)).slice(0, URL_EXTRACT_HISTORY_MAX)
  } catch {
    return []
  }
}

function saveUrlExtractHistory(history: string[]): void {
  try {
    localStorage.setItem(
      URL_EXTRACT_HISTORY_KEY,
      JSON.stringify(normalizePatternList(history).slice(0, URL_EXTRACT_HISTORY_MAX))
    )
  } catch (error) {
    console.error('[NetworkRequestTable] 保存 URL 提取历史失败:', error)
  }
}

/** 把正则推到历史最前（去重） */
function pushUrlExtractHistory(history: string[], pattern: string): string[] {
  const trimmed = pattern.trim()
  if (!trimmed) return history
  return [trimmed, ...history.filter((item) => item !== trimmed)].slice(0, URL_EXTRACT_HISTORY_MAX)
}

function isValidRegexPattern(pattern: string): boolean {
  try {
    // eslint-disable-next-line no-new
    new RegExp(pattern)
    return true
  } catch {
    return false
  }
}

/**
 * 用正则从完整 URL 提取列表展示文案。
 * - patterns：按顺序尝试，命中即返回
 * - 有捕获组：取第一个非空捕获组；否则取整段匹配
 * - 全未命中 / 非法：回退完整 URL
 */
function extractUrlDisplayLabel(
  fullUrl: string,
  patterns: string | string[]
): { label: string; invalid: boolean; extracted: boolean } {
  const list = (Array.isArray(patterns) ? patterns : [patterns])
    .map((p) => p.trim())
    .filter(Boolean)
  if (list.length === 0) return { label: fullUrl, invalid: false, extracted: false }

  let anyInvalid = false
  for (const trimmed of list) {
    try {
      const re = new RegExp(trimmed)
      const match = fullUrl.match(re)
      if (!match) continue
      for (let i = 1; i < match.length; i++) {
        if (match[i] != null && match[i] !== '') {
          return { label: match[i], invalid: false, extracted: true }
        }
      }
      if (match[0]) return { label: match[0], invalid: false, extracted: true }
    } catch {
      anyInvalid = true
    }
  }
  return { label: fullUrl, invalid: anyInvalid, extracted: false }
}

/**
 * URL 旁滚动计数：增加时平滑滚动，≤0 不渲染（清空后自动隐藏）
 */
function RollingUrlCount({ value }: { value: number }): React.JSX.Element | null {
  const [display, setDisplay] = useState(value)
  const [bump, setBump] = useState(false)
  const fromRef = useRef(value)

  useEffect(() => {
    if (value <= 0) {
      fromRef.current = 0
      setDisplay(0)
      return
    }

    const from = fromRef.current
    if (from === value) {
      setDisplay(value)
      return
    }

    // 清空后重新开始 / 大幅回退：直接落到目标
    if (value < from) {
      fromRef.current = value
      setDisplay(value)
      return
    }

    setBump(true)
    const start = performance.now()
    const duration = Math.min(480, 120 + (value - from) * 24)
    let raf = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - (1 - t) ** 3
      setDisplay(Math.round(from + (value - from) * eased))
      if (t < 1) {
        raf = requestAnimationFrame(tick)
      } else {
        fromRef.current = value
      }
    }
    raf = requestAnimationFrame(tick)
    const bumpTimer = window.setTimeout(() => setBump(false), duration)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(bumpTimer)
    }
  }, [value])

  if (value <= 0) return null

  return (
    <span
      className={`ml-1.5 inline-flex min-w-[1.25rem] items-center justify-center rounded px-1 py-0 text-xs font-semibold tabular-nums text-primary bg-primary/15 transition-transform duration-200 ${
        bump ? '-translate-y-0.5 scale-110' : 'translate-y-0 scale-100'
      }`}
      title={`已抓取 ${value} 条`}
    >
      {display}
    </span>
  )
}

// ======================================================================
// Pure helpers (no JSX, no hooks)
// ======================================================================

function getMethodBadgeClass(method: string): string {
  switch (method.toUpperCase()) {
    case 'GET':
      return 'bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/25'
    case 'POST':
      return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
    case 'PUT':
    case 'PATCH':
      return 'bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/25'
    case 'DELETE':
      return 'bg-red-500/12 text-red-700 dark:text-red-400 border-red-500/25'
    default:
      return 'bg-muted text-muted-foreground border-border'
  }
}

function getStatusCodeColor(statusCode?: number): string {
  if (!statusCode) return 'bg-muted text-muted-foreground border-border'
  if (statusCode >= 200 && statusCode < 300) {
    return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
  }
  if (statusCode >= 300 && statusCode < 400) {
    return 'bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/25'
  }
  if (statusCode >= 400 && statusCode < 500) {
    return 'bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/25'
  }
  return 'bg-red-500/12 text-red-700 dark:text-red-400 border-red-500/25'
}

function headerEqualsTrue(headers: Record<string, string> | undefined, name: string): boolean {
  if (!headers) return false
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && String(value).toLowerCase() === 'true') return true
  }
  return false
}

function isMockRequest(request: NetworkRequest): boolean {
  // ponytail: 后端偶发把 mocked 序列化成字符串；header 大小写也不稳定
  const mocked = request.extra?.mocked as unknown
  return mocked === true
    || mocked === 'true'
    || headerEqualsTrue(request.requestHeaders, 'Sophon-Mock')
    || headerEqualsTrue(request.requestHeaders, 'Hadice-Mock')
    || headerEqualsTrue(request.responseHeaders, 'Hadice-Mock')
    || headerEqualsTrue(request.responseHeaders, 'Sophon-Mock')
}

function getRequestKey(request: NetworkRequest): string {
  return getNetworkRequestKey(request)
}

function formatTimestamp(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString('zh-CN', {
      hour12: false, hour: '2-digit', minute: '2-digit',
      second: '2-digit', fractionalSecondDigits: 3
    })
  } catch {
    const d = new Date(timestamp)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds())}`
  }
}

// ======================================================================
// Pre-computed row data (all primitives — cheap to compare)
// ======================================================================

interface BoundaryRowData {
  type: 'boundary'
  id: string
  boundaryMessage: string
}

interface RequestRowData {
  type: 'request'
  id: string
  request: NetworkRequest
  requestKey: string
  isSelected: boolean
  isChecked: boolean
  hasMatch: boolean
  urlMatch: boolean
  formattedTimestamp: string
  statusCode: number | undefined
  statusCodeClass: string
  captureSource: NonNullable<NetworkRequest['extra']>['captureSource']
  isMock: boolean
  method: string
  methodColor: string
  url: string
  fullUrl: string
}

type RowData = BoundaryRowData | RequestRowData

function buildRowData(
  item: NetworkRequest,
  selKey: string | null,
  selectedIds: Set<string> | undefined,
  searchMatches: Map<string, SearchMatchInfo>,
): RowData {
  if (item.isSessionBoundary) {
    return {
      type: 'boundary',
      id: item.id || `boundary-${item.timestamp}`,
      boundaryMessage: item.boundaryMessage || '',
    }
  }

  const reqKey = getRequestKey(item)
  const matchInfo = searchMatches.get(reqKey)
  const hasMatch = !!matchInfo
  const captureSource = item.extra?.captureSource

  return {
    type: 'request' as const,
    id: item.id || `req-${item.timestamp}-${item.url}`,
    request: item,
    requestKey: reqKey,
    isSelected: reqKey === selKey,
    isChecked: selectedIds?.has(reqKey) ?? false,
    hasMatch,
    urlMatch: matchInfo?.urlMatch ?? false,
    formattedTimestamp: formatTimestamp(item.timestamp),
    statusCode: item.statusCode,
    statusCodeClass: getStatusCodeColor(item.statusCode),
    captureSource: captureSource?.toLowerCase() === 'okhttp' ? 'OkHTTP' : captureSource,
    isMock: isMockRequest(item),
    method: item.method,
    methodColor: getMethodBadgeClass(item.method),
    url: item.url || '-',
    fullUrl: decodeNetworkUrlForDisplay(buildNetworkRequestUrl(item)),
  }
}

// ======================================================================
// Memoized highlight text
// ======================================================================

interface HighlightTextProps {
  text: string
  searchQuery: string
  isRegexMode: boolean
}

const HighlightText = React.memo(function HighlightText({ text, searchQuery, isRegexMode }: HighlightTextProps): React.JSX.Element {
  const parts = splitTextForHighlight(text, searchQuery, isRegexMode)
  if (!parts) return <>{text}</>
  return (
    <>
      {parts.map((p, i) =>
        p.isMatch ? (
          <span key={i} className="bg-yellow-400 text-yellow-900 font-semibold">
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        )
      )}
    </>
  )
})

// ======================================================================
// Memoized row — only re-renders when visible data changes
// ======================================================================

interface RowProps {
  rowData: RowData
  rowHeight: number
  showExportCheckboxes: boolean
  searchQuery: string
  isRegexMode: boolean
  /** 列表 URL 展示提取正则列表（不影响右侧详情原始数据） */
  urlExtractPatterns: string[]
  /** 是否已收藏（父组件按 favorites 计算，避免 memo 挡住星标更新） */
  isFavorite: boolean
  onSelect: (req: NetworkRequest) => void
  onToggleCheck: ((req: NetworkRequest) => void) | undefined
  onToggleFavorite: (req: NetworkRequest) => void
  onExportRequest: ((req: NetworkRequest) => void) | undefined
  onDeleteRequest: ((req: NetworkRequest) => void) | undefined
  onMockRequest: ((req: NetworkRequest) => void) | undefined
}

const MemoizedRow = React.memo(function MemoizedRow({
  rowData, rowHeight, showExportCheckboxes, searchQuery, isRegexMode, urlExtractPatterns,
  isFavorite: fav, onSelect, onToggleCheck, onToggleFavorite,
  onExportRequest, onDeleteRequest, onMockRequest,
}: RowProps): React.JSX.Element {
  if (rowData.type === 'boundary') {
    return (
      <div
        className="px-3 flex items-center gap-2.5 bg-surface-subtle/50 border-b border-border/40"
        style={{ height: rowHeight }}
      >
        <div className="h-px flex-1 bg-border/70" />
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
          <span className="h-1.5 w-1.5 rounded-full bg-primary/80 shrink-0" />
          {rowData.boundaryMessage}
        </span>
        <div className="h-px flex-1 bg-border/70" />
      </div>
    )
  }

  const trimmedQuery = searchQuery.trim()
  const fullUrl = rowData.fullUrl || rowData.url || '-'
  const extractResult = extractUrlDisplayLabel(fullUrl, urlExtractPatterns)
  const displayUrl = extractResult.label
  const extractedOk = extractResult.extracted
  // 至少有收藏，右键菜单始终可用
  const hasOtherActions = !!(onExportRequest || onDeleteRequest || onMockRequest || extractedOk)

  const canMockRequest = rowData.captureSource === 'Dart' ? undefined : onMockRequest
  const rowTone = rowData.isSelected
    ? 'bg-primary/10 ring-1 ring-inset ring-primary/25'
    : 'hover:bg-surface-subtle/80'

  const favoriteStarButton = (
    <button data-button-id={fav ? 'unfavorite' : 'favorite'} data-button-label={fav ? '取消收藏' : '收藏'}
      type="button"
      className={cn(
        'shrink-0 p-0.5 rounded transition-opacity hover:text-amber-500',
        // 已收藏常显；未收藏仅行悬停显示
        fav ? 'text-amber-500 opacity-100' : 'text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
      )}
      title={fav ? '取消收藏' : '收藏（保留到第一个 & 前）'}
      aria-label={fav ? '取消收藏' : '收藏'}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onToggleFavorite(rowData.request)
      }}
    >
      <Star className={cn('h-3.5 w-3.5', fav && 'fill-amber-500 text-amber-500')} />
    </button>
  )

  const rowContent = (
    <div
      className={cn(
        'group grid gap-2.5 px-2.5 py-1 cursor-pointer select-none items-center border-b border-border/40 transition-colors',
        showExportCheckboxes ? 'grid-cols-[24px_1fr]' : 'grid-cols-[54px_1fr]',
        rowTone
      )}
      style={{ height: rowHeight }}
      onClick={() => onSelect(rowData.request)}
      onContextMenu={() => onSelect(rowData.request)}
    >
      {showExportCheckboxes && (
        <div className="flex items-center justify-center p-1 -m-1" onClick={e => e.stopPropagation()}>
          <Checkbox checked={rowData.isChecked} onCheckedChange={() => onToggleCheck?.(rowData.request)} className="h-3.5 w-3.5" />
        </div>
      )}

      {showExportCheckboxes ? (
        /* Android export mode: compact Method + URL */
        <div className="min-w-0 flex flex-col justify-center gap-1 overflow-hidden">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={cn(
                'inline-flex shrink-0 items-center px-1 py-0.5 rounded border text-xs font-mono font-semibold leading-none',
                rowData.methodColor
              )}
            >
              {rowData.method}
            </span>
            <div
              className="min-w-0 flex-1 text-xs font-mono truncate text-foreground/90"
              title={fullUrl}
            >
              {trimmedQuery && rowData.urlMatch
                ? <HighlightText text={displayUrl} searchQuery={searchQuery} isRegexMode={isRegexMode} />
                : displayUrl}
            </div>
            {favoriteStarButton}
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            {rowData.hasMatch && <span className="h-1.5 w-1.5 bg-amber-500 rounded-full flex-shrink-0" />}
            <span className="text-xs font-mono tabular-nums text-muted-foreground shrink-0">{rowData.formattedTimestamp}</span>
            {rowData.statusCode != null && (
              <span className={cn('text-xs font-mono tabular-nums px-1 py-0 rounded border leading-4 shrink-0', rowData.statusCodeClass)}>
                {rowData.statusCode}
              </span>
            )}
            {rowData.isMock && (
              <span className="shrink-0 text-xs px-1 py-0 rounded border border-purple-500/30 bg-purple-500/12 text-purple-700 dark:text-purple-400 font-medium leading-4">
                mock
              </span>
            )}
            {rowData.captureSource && (
              <span className="shrink-0 text-xs px-1 py-0 rounded bg-muted/80 text-muted-foreground leading-4">
                {rowData.captureSource}
              </span>
            )}
            {extractedOk && displayUrl !== fullUrl && (
              <span className="text-xs font-mono text-muted-foreground/80 truncate" title={fullUrl}>
                {fullUrl}
              </span>
            )}
          </div>
        </div>
      ) : (
        /* HarmonyOS / standard mode: Method column + URL column */
        <>
          <div className="flex items-center gap-1 min-w-0">
            {rowData.hasMatch && <span className="h-1.5 w-1.5 bg-amber-500 rounded-full flex-shrink-0" />}
            <span
              className={cn(
                'inline-flex items-center px-1.5 py-0.5 rounded border text-xs font-mono font-semibold leading-none',
                rowData.methodColor
              )}
            >
              {rowData.method}
            </span>
          </div>
          <div className="min-w-0 flex flex-col justify-center gap-1 overflow-hidden">
            <div className="flex items-center gap-1.5 min-w-0">
              <div
                className="min-w-0 flex-1 text-xs font-mono truncate text-foreground/90"
                title={fullUrl}
              >
                {trimmedQuery && rowData.urlMatch
                  ? <HighlightText text={displayUrl} searchQuery={searchQuery} isRegexMode={isRegexMode} />
                  : displayUrl}
              </div>
              {favoriteStarButton}
            </div>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-mono tabular-nums text-muted-foreground shrink-0">{rowData.formattedTimestamp}</span>
              {rowData.statusCode != null && (
                <span className={cn('text-xs font-mono tabular-nums px-1 py-0 rounded border leading-4 shrink-0', rowData.statusCodeClass)}>
                  {rowData.statusCode}
                </span>
              )}
              {rowData.isMock && (
                <span className="shrink-0 text-xs px-1 py-0 rounded border border-purple-500/30 bg-purple-500/12 text-purple-700 dark:text-purple-400 font-medium leading-4">
                  mock
                </span>
              )}
              {rowData.captureSource && (
                <span className="shrink-0 text-xs px-1 py-0 rounded bg-muted/80 text-muted-foreground leading-4">
                  {rowData.captureSource}
                </span>
              )}
              {extractedOk && displayUrl !== fullUrl && (
                <span className="text-xs font-mono text-muted-foreground/80 truncate" title={fullUrl}>
                  {fullUrl}
                </span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )

  const handleCopyExtracted = () => {
    void copyTextToClipboard(displayUrl).then((ok) => {
      if (ok) toast.success(`已复制接口: ${displayUrl}`)
      else toast.error('复制失败')
    })
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{rowContent}</ContextMenuTrigger>
      <ContextMenuContent className="w-40">
        <ContextMenuItem onSelect={() => onToggleFavorite(rowData.request)}>
          <Star className={cn('mr-2 h-3.5 w-3.5', fav && 'fill-amber-500 text-amber-500')} />
          {fav ? '取消收藏' : '收藏'}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void openWebPeek(fullUrl)}>
          <Globe className="mr-2 h-3.5 w-3.5" />
          网页看看
        </ContextMenuItem>
        {hasOtherActions && <ContextMenuSeparator />}
        {extractedOk && (
          <ContextMenuItem onSelect={handleCopyExtracted}>
            复制接口
          </ContextMenuItem>
        )}
        {extractedOk && (onExportRequest || onDeleteRequest || canMockRequest) && (
          <ContextMenuSeparator />
        )}
        {onExportRequest && (
          <ContextMenuItem onSelect={() => onExportRequest(rowData.request)}>
            导出此请求
          </ContextMenuItem>
        )}
        {onDeleteRequest && (
          <ContextMenuItem onSelect={() => onDeleteRequest(rowData.request)}>
            删除此请求
          </ContextMenuItem>
        )}
        {(onExportRequest || onDeleteRequest) && canMockRequest && <ContextMenuSeparator />}
        {canMockRequest && (
          <ContextMenuItem onSelect={() => canMockRequest(rowData.request)}>
            mock此请求
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}, (prev, next) => {
  // Quick bail-out: if global props changed, re-render
  if (prev.rowHeight !== next.rowHeight) return false
  if (prev.showExportCheckboxes !== next.showExportCheckboxes) return false
  if (prev.searchQuery !== next.searchQuery) return false
  if (prev.isRegexMode !== next.isRegexMode) return false
  if (prev.isFavorite !== next.isFavorite) return false
  if (prev.urlExtractPatterns !== next.urlExtractPatterns
    && prev.urlExtractPatterns.join('\0') !== next.urlExtractPatterns.join('\0')) {
    return false
  }
  if (prev.onExportRequest !== next.onExportRequest) return false
  if (prev.onDeleteRequest !== next.onDeleteRequest) return false
  if (prev.onMockRequest !== next.onMockRequest) return false
  if (prev.onToggleFavorite !== next.onToggleFavorite) return false

  // Compare only the fields that affect visual output
  const a = prev.rowData
  const b = next.rowData
  if (a.id !== b.id || a.type !== b.type) return false

  // Boundary: only boundaryMessage matters
  if (a.type === 'boundary') {
    return b.type === 'boundary' && a.boundaryMessage === b.boundaryMessage
  }

  // Request: compare visual fields
  if (b.type !== 'request') return false
  return a.isSelected === b.isSelected
    && a.isChecked === b.isChecked
    && a.hasMatch === b.hasMatch
    && a.urlMatch === b.urlMatch
    && a.statusCode === b.statusCode
    && a.captureSource === b.captureSource
    && a.isMock === b.isMock
    && a.fullUrl === b.fullUrl
    && a.url === b.url
    && a.method === b.method
    && a.formattedTimestamp === b.formattedTimestamp
})

// ======================================================================
// Main component
// ======================================================================

export function NetworkRequestTable({
  requests, selectedRequest, onSelectRequest,
  searchQuery, searchMatches, isFilterMode, isRegexMode,
  autoScrollEnabled, setAutoScrollEnabled, onClearAll,
  showExportCheckboxes = false, selectedIds,
  onToggleSelect, onToggleSelectAll,
  onExportRequest, onDeleteRequest, onMockRequest,
  onCollapsePanel,
  onSearchQueryChange, onIsRegexModeChange, onIsFilterModeChange,
  onDeleteSelected, onExportSelected, onClearSelection,
}: NetworkRequestTableProps): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const prevCountRef = useRef(0)
  const urlExtractContainerRef = useRef<HTMLDivElement>(null)
  const urlExtractPopoverRef = useRef<HTMLDivElement>(null)
  const urlExtractDraftRef = useRef<HTMLInputElement>(null)
  const searchBoxRef = useRef<HTMLDivElement>(null)
  const [urlExtractOpen, setUrlExtractOpen] = useState(false)
  const deviceId = useDeviceStore((s) => s.selectedDevice?.connectKey || '')
  const searchHistoryKey = deviceId
    ? searchHistoryStorageKey(NETWORK_REQUEST_SEARCH_HISTORY_KEY, deviceId)
    : ''
  const [searchHistory, setSearchHistory] = useState(() => loadSearchHistory(searchHistoryKey))
  const [showSearchHistory, setShowSearchHistory] = useState(false)
  const mode = useThemeStore((s) => s.mode)
  const favorites = useNetworkFavoriteStore(s => s.favorites)
  const favoritesFilterOn = useNetworkFavoriteStore(s => s.favoritesFilterOn)
  const setFavoritesFilterOn = useNetworkFavoriteStore(s => s.setFavoritesFilterOn)
  const toggleFavorite = useNetworkFavoriteStore(s => s.toggleFavorite)
  const isFavorite = useNetworkFavoriteStore(s => s.isFavorite)
  const [urlExtractPatterns, setUrlExtractPatterns] = useState(loadUrlExtractPatterns)
  const [urlExtractDraft, setUrlExtractDraft] = useState('')
  // 启动时把已激活正则并入历史，避免「有标签却无下拉缓存」
  const [urlExtractHistory, setUrlExtractHistory] = useState(() => {
    const history = loadUrlExtractHistory()
    const patterns = loadUrlExtractPatterns()
    let next = history
    for (const pattern of [...patterns].reverse()) {
      next = pushUrlExtractHistory(next, pattern)
    }
    if (next.length !== history.length || next.some((item, i) => item !== history[i])) {
      saveUrlExtractHistory(next)
    }
    return next
  })
  const [showUrlExtractHistory, setShowUrlExtractHistory] = useState(false)

  const urlExtractDraftInvalid = useMemo(() => {
    const trimmed = urlExtractDraft.trim()
    if (!trimmed) return false
    return !isValidRegexPattern(trimmed)
  }, [urlExtractDraft])

  const persistUrlExtractPatterns = useCallback((next: string[]) => {
    const normalized = normalizePatternList(next).slice(0, URL_EXTRACT_ACTIVE_MAX)
    setUrlExtractPatterns(normalized)
    saveUrlExtractPatterns(normalized)
  }, [])

  const commitUrlExtractHistory = useCallback((pattern: string) => {
    const trimmed = pattern.trim()
    if (!trimmed || !isValidRegexPattern(trimmed)) return
    setUrlExtractHistory((prev) => {
      const next = pushUrlExtractHistory(prev, trimmed)
      saveUrlExtractHistory(next)
      return next
    })
  }, [])

  const addUrlExtractPattern = useCallback((pattern: string) => {
    const trimmed = pattern.trim()
    if (!trimmed || !isValidRegexPattern(trimmed)) return false
    persistUrlExtractPatterns([...urlExtractPatterns, trimmed])
    commitUrlExtractHistory(trimmed)
    setUrlExtractDraft('')
    return true
  }, [commitUrlExtractHistory, persistUrlExtractPatterns, urlExtractPatterns])

  const removeUrlExtractPattern = useCallback((pattern: string) => {
    persistUrlExtractPatterns(urlExtractPatterns.filter((item) => item !== pattern))
  }, [persistUrlExtractPatterns, urlExtractPatterns])

  const clearUrlExtractPatterns = useCallback(() => {
    persistUrlExtractPatterns([])
    setUrlExtractDraft('')
  }, [persistUrlExtractPatterns])

  const handleSelectUrlExtractHistory = useCallback((pattern: string) => {
    addUrlExtractPattern(pattern)
    setShowUrlExtractHistory(false)
    urlExtractDraftRef.current?.focus()
  }, [addUrlExtractPattern])

  const handleRemoveUrlExtractHistory = useCallback((pattern: string) => {
    setUrlExtractHistory((prev) => {
      const next = prev.filter((item) => item !== pattern)
      saveUrlExtractHistory(next)
      if (next.length === 0) setShowUrlExtractHistory(false)
      return next
    })
  }, [])

  useEffect(() => {
    setSearchHistory(loadSearchHistory(searchHistoryKey))
    setShowSearchHistory(false)
  }, [searchHistoryKey])

  const rememberSearch = (raw: string): void => {
    const trimmed = raw.trim()
    if (!trimmed || !searchHistoryKey) return
    setSearchHistory((prev) => {
      const next = pushSearchHistory(prev, trimmed)
      saveSearchHistory(searchHistoryKey, next)
      return next
    })
  }

  const removeSearchHistoryItem = (item: string): void => {
    setSearchHistory((prev) => {
      const next = prev.filter((row) => row !== item)
      saveSearchHistory(searchHistoryKey, next)
      if (next.length === 0) setShowSearchHistory(false)
      return next
    })
  }

  useEffect(() => {
    if (!showSearchHistory) return
    const onPointerDown = (event: MouseEvent) => {
      if (searchBoxRef.current?.contains(event.target as Node)) return
      setShowSearchHistory(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [showSearchHistory])

  useEffect(() => {
    if (!showUrlExtractHistory) return
    const onPointerDown = (event: MouseEvent) => {
      if (urlExtractContainerRef.current?.contains(event.target as Node)) return
      setShowUrlExtractHistory(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [showUrlExtractHistory])

  useEffect(() => {
    if (!urlExtractOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (urlExtractPopoverRef.current?.contains(event.target as Node)) return
      setUrlExtractOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [urlExtractOpen])

  // ---- Memoize sorted + filtered items -----------------------------------
  // 过滤顺序：先收藏 → 再 search
  const allItems = useMemo(() => {
    const favoriteFiltered = favoritesFilterOn
      ? requests.filter((r) => {
          const key = stripUrlForFavorite(r)
          return key !== '' && favorites.includes(key)
        })
      : requests

    const boundaryMarkers = favoriteFiltered.filter(r => r.isSessionBoundary)
    const normalRequests = favoriteFiltered.filter(r => !r.isSessionBoundary)

    const effectiveFiltered = (isFilterMode && searchQuery.trim())
      ? normalRequests.filter(r => {
          const key = getNetworkRequestKey(r)
          return searchMatches.has(key)
        })
      : normalRequests

    return [...boundaryMarkers, ...effectiveFiltered].sort((a, b) => a.timestamp - b.timestamp)
  }, [requests, favoritesFilterOn, favorites, isFilterMode, searchQuery, searchMatches])

  const selKey = selectedRequest ? getRequestKey(selectedRequest) : null
  const itemCount = allItems.length
  // Keep small lists in the DOM so scroll jumps cannot expose unmounted rows.
  const isVirtual = itemCount > VIRTUALIZE_ABOVE
  const getItemKey = useCallback(
    (index: number) => allItems[index]?.id || index,
    [allItems]
  )
  const rowVirtualizer = useVirtualizer({
    count: itemCount,
    enabled: isVirtual,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: index => allItems[index]?.isSessionBoundary ? BOUNDARY_HEIGHT : ROW_HEIGHT,
    initialOffset: () => scrollRef.current?.scrollTop ?? 0,
    overscan: OVERSCAN,
  })

  useLayoutEffect(() => {
    if (autoScrollEnabled && itemCount > prevCountRef.current) {
      if (isVirtual) {
        rowVirtualizer.scrollToIndex(itemCount - 1, { align: 'end' })
      } else if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight
      }
    }
    prevCountRef.current = itemCount
  }, [itemCount, autoScrollEnabled, isVirtual, rowVirtualizer])

  const visibleRequests = useMemo(() => allItems.filter(item => !item.isSessionBoundary), [allItems])
  const allVisibleSelected = visibleRequests.length > 0 &&
    visibleRequests.every(item => selectedIds?.has(getRequestKey(item)))

  // 抓包 URL 总数（不含会话分隔标记）；清空后为 0，计数隐藏
  const urlCount = useMemo(
    () => requests.reduce((n, r) => (r.isSessionBoundary ? n : n + 1), 0),
    [requests]
  )

  // ---- Stable callbacks for rows (avoid new refs each render) ------------
  const handleSelect = useCallback((req: NetworkRequest) => {
    onSelectRequest(req)
  }, [onSelectRequest])

  const renderRow = (item: NetworkRequest, key: React.Key) => (
    <MemoizedRow
      key={key}
      rowData={buildRowData(item, selKey, selectedIds, searchMatches)}
      rowHeight={item.isSessionBoundary ? BOUNDARY_HEIGHT : ROW_HEIGHT}
      showExportCheckboxes={showExportCheckboxes}
      searchQuery={searchQuery}
      isRegexMode={isRegexMode}
      urlExtractPatterns={urlExtractPatterns}
      isFavorite={!item.isSessionBoundary && isFavorite(item)}
      onSelect={handleSelect}
      onToggleCheck={onToggleSelect}
      onToggleFavorite={toggleFavorite}
      onExportRequest={onExportRequest}
      onDeleteRequest={onDeleteRequest}
      onMockRequest={onMockRequest}
    />
  )

  // 正则输入区：从「URL 计数」右侧一直铺到「一键清空(Eraser)」之前；单行不换行，超出省略
  // 注意：外层不要 overflow-hidden，否则会裁掉历史下拉
  const urlHeaderLeft = (
    <div className="flex items-center gap-2 min-w-0 flex-1">
      <span className="inline-flex shrink-0 items-center text-left font-medium text-muted-foreground text-xs whitespace-nowrap">
        URL
        <RollingUrlCount value={urlCount} />
      </span>
      <div
        ref={urlExtractContainerRef}
        className="relative min-w-0 flex-1"
      >
        <div
          className={`flex h-7 w-full min-w-0 flex-nowrap items-center gap-1 overflow-hidden rounded-md border bg-background px-1.5 ${
            urlExtractDraftInvalid ? 'border-red-500' : 'border-input'
          }`}
          onClick={() => {
            urlExtractDraftRef.current?.focus()
            if (urlExtractHistory.length > 0) setShowUrlExtractHistory(true)
          }}
        >
          {urlExtractPatterns.map((pattern) => (
            <span
              key={pattern}
              className="inline-flex min-w-0 max-w-[40%] shrink items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-xs font-mono text-foreground dark:bg-white/10 dark:text-white"
              style={isDarkTheme(mode) ? { color: '#ffffff', WebkitTextFillColor: '#ffffff' } : undefined}
              title={pattern}
            >
              <span className="min-w-0 truncate whitespace-nowrap">{pattern}</span>
              <button data-button-id="delete-regex" data-button-label="删除此正则"
                type="button"
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:text-foreground hover:bg-muted dark:text-white/60 dark:hover:text-white dark:hover:bg-white/15"
                title="删除此正则"
                aria-label={`删除正则 ${pattern}`}
                onClick={(e) => {
                  e.stopPropagation()
                  removeUrlExtractPattern(pattern)
                }}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
          <input
            ref={urlExtractDraftRef}
            value={urlExtractDraft}
            onChange={(e) => setUrlExtractDraft(e.target.value)}
            onFocus={() => {
              if (urlExtractHistory.length > 0) setShowUrlExtractHistory(true)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault()
                if (addUrlExtractPattern(urlExtractDraft)) {
                  setShowUrlExtractHistory(false)
                }
              } else if (e.key === 'Backspace' && !urlExtractDraft && urlExtractPatterns.length > 0) {
                removeUrlExtractPattern(urlExtractPatterns[urlExtractPatterns.length - 1])
              } else if (e.key === 'Escape') {
                setShowUrlExtractHistory(false)
              }
            }}
            placeholder={urlExtractPatterns.length === 0 ? '正则提取 回车添加' : '添加…'}
            // WebView 下 input 字色常被系统样式盖掉；暗黑强制白色
            style={
              isDarkTheme(mode)
                ? { color: '#ffffff', caretColor: '#ffffff', WebkitTextFillColor: '#ffffff' }
                : undefined
            }
            className="min-w-[4ch] flex-1 truncate border-0 bg-transparent py-0.5 text-xs font-mono text-foreground dark:text-white dark:caret-white outline-none placeholder:text-muted-foreground dark:placeholder:text-white/45 whitespace-nowrap"
            title="支持多个正则：回车/逗号添加；按序匹配；标签可单独删除。不影响右侧详情。"
            aria-label="URL 正则提取"
            aria-expanded={showUrlExtractHistory}
            aria-autocomplete="list"
          />
          {(urlExtractPatterns.length > 0 || urlExtractDraft.length > 0) && (
            <button data-button-id="clear-all-regex" data-button-label="清除全部正则"
              type="button"
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground/50 hover:text-foreground hover:bg-muted"
              title="清除全部正则"
              aria-label="清除全部正则"
              onClick={(e) => {
                e.stopPropagation()
                clearUrlExtractPatterns()
                setShowUrlExtractHistory(urlExtractHistory.length > 0)
              }}
            >
              <X className="h-2.5 w-2.5" />
            </button>
          )}
        </div>
        {showUrlExtractHistory && urlExtractHistory.length > 0 && (
          <div
            className="absolute top-full left-0 right-0 mt-1 z-50 max-h-52 overflow-y-auto rounded-md border border-border bg-popover shadow-lg"
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="p-1">
              {urlExtractHistory.map((item) => (
                <div
                  key={item}
                  className="flex items-center gap-1.5 rounded-md px-2 py-1.5 cursor-pointer hover:bg-accent"
                  onClick={() => handleSelectUrlExtractHistory(item)}
                >
                  <Clock className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-popover-foreground">
                    {item}
                  </span>
                  <button data-button-id="delete-history" data-button-label="删除此历史"
                    type="button"
                    className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground/40 hover:bg-destructive/10 hover:text-destructive"
                    title="删除此历史"
                    aria-label={`删除历史 ${item}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleRemoveUrlExtractHistory(item)
                    }}
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      {urlExtractDraftInvalid && (
        <span className="shrink-0 text-xs text-red-500 whitespace-nowrap">无效</span>
      )}
    </div>
  )

  const headerActions = (
    <div className="flex items-center gap-2 shrink-0 ml-auto">
      <Button data-button-id="filter-favorites" data-button-label="仅显示收藏"
        type="button"
        variant="ghost"
        size="icon"
        className={cn('h-6 w-6', favoritesFilterOn && 'text-amber-500')}
        title="仅显示收藏（筛选，不会添加收藏）"
        aria-label="仅显示收藏"
        onClick={() => setFavoritesFilterOn(!favoritesFilterOn)}
      >
        <ListFilter className={cn('h-3.5 w-3.5', favoritesFilterOn && 'text-amber-500')} />
      </Button>
      {onClearAll && (
        <Button data-button-id="clear-all-requests" data-button-label="清空全部请求"
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground hover:text-foreground"
          title="清空全部请求"
          aria-label="清空全部请求"
          onClick={onClearAll}
          disabled={requests.length === 0}
        >
          <Eraser className="h-3.5 w-3.5" />
        </Button>
      )}
      <div className="flex items-center gap-1">
        <Checkbox id="auto-scroll" checked={autoScrollEnabled} onCheckedChange={(c) => setAutoScrollEnabled(c === true)} className="h-4 w-4" />
        <label htmlFor="auto-scroll" className="text-xs text-muted-foreground cursor-pointer select-none whitespace-nowrap">自动滚动</label>
      </div>
      {onCollapsePanel && (
        <Button data-button-id="collapse-list" data-button-label="折叠列表"
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          title="折叠列表"
          aria-label="折叠列表"
          onClick={onCollapsePanel}
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  )

  const emptyTitle = favoritesFilterOn
    ? (favorites.length === 0 ? '没有收藏的请求' : '当前列表无匹配收藏')
    : (isFilterMode && searchQuery.trim() ? '没有匹配的请求' : '暂无网络请求')
  const emptySubtitle = favoritesFilterOn
    ? (favorites.length === 0 ? '在请求行点击星标即可收藏' : '请尝试关闭「仅显示收藏」或调整搜索')
    : (isFilterMode && searchQuery.trim() ? '请尝试其他搜索关键词' : '开始抓包后将显示网络请求列表')

  const useIntegratedToolbar = typeof onSearchQueryChange === 'function'
  const selectedCount = selectedIds?.size || 0

  // ---- Render ------------------------------------------------------------
  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Fixed header */}
      {useIntegratedToolbar ? (
        <div className="sticky top-0 z-10 bg-background border-b border-border flex-shrink-0">
          {/* Row 1: 与右侧详情顶栏齐平（h-9 + bg-surface-subtle/70） */}
          <div className="flex items-center gap-1 px-2 h-9 border-b border-border/70 bg-surface-subtle/70">
            <div ref={searchBoxRef} className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchQueryChange(e.target.value)}
                onFocus={() => {
                  if (searchHistory.length > 0) setShowSearchHistory(true)
                }}
                onBlur={() => rememberSearch(searchQuery)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    rememberSearch(searchQuery)
                    setShowSearchHistory(false)
                  } else if (e.key === 'Escape') {
                    setShowSearchHistory(false)
                  }
                }}
                placeholder={isRegexMode ? '正则搜索 URL / Header / Body' : '搜索 URL / Header / Body（空格或逗号分隔）'}
                style={
                  isDarkTheme(mode)
                    ? { color: '#ffffff', caretColor: '#ffffff', WebkitTextFillColor: '#ffffff' }
                    : undefined
                }
                className="h-7 w-full rounded-md border border-input bg-background pl-7 pr-[94px] text-xs outline-none transition-colors focus:border-ring placeholder:text-muted-foreground"
              />
              <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                {searchQuery && (
                  <button data-button-id="clear-search" data-button-label="清空搜索"
                    type="button"
                    onClick={() => onSearchQueryChange('')}
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                    title="清空搜索"
                    aria-label="清空搜索"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
                <button data-button-id="regex-mode" data-button-label="正则匹配"
                  type="button"
                  onClick={() => onIsRegexModeChange?.(!isRegexMode)}
                  className={cn(
                    'inline-flex h-5 w-5 items-center justify-center rounded transition-colors',
                    isRegexMode
                      ? 'bg-primary/15 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                  title={isRegexMode ? '正则匹配：已开启' : '正则匹配：已关闭'}
                  aria-label="正则匹配"
                  aria-pressed={isRegexMode}
                >
                  <Regex className="h-3 w-3" />
                </button>
                <button data-button-id="filter-matches" data-button-label="仅显示匹配项"
                  type="button"
                  onClick={() => onIsFilterModeChange?.(!isFilterMode)}
                  className={cn(
                    'inline-flex h-5 w-5 items-center justify-center rounded transition-colors',
                    isFilterMode
                      ? 'bg-primary/15 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                  title={isFilterMode ? '仅显示匹配项：已开启' : '仅显示匹配项：已关闭'}
                  aria-label="仅显示匹配项"
                  aria-pressed={isFilterMode}
                >
                  <Filter className="h-3 w-3" />
                </button>
                <button data-button-id="filter-favorites" data-button-label="仅显示收藏"
                  type="button"
                  onClick={() => setFavoritesFilterOn(!favoritesFilterOn)}
                  className={cn(
                    'inline-flex h-5 w-5 items-center justify-center rounded transition-colors',
                    favoritesFilterOn
                      ? 'bg-amber-500/15 text-amber-500'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                  title={favoritesFilterOn ? '仅显示收藏：已开启' : '仅显示收藏：已关闭'}
                  aria-label="仅显示收藏"
                  aria-pressed={favoritesFilterOn}
                >
                  <Star className={cn('h-3 w-3', favoritesFilterOn && 'fill-current')} />
                </button>
              </div>
              {showSearchHistory && searchHistory.length > 0 ? (
                <SearchHistoryDropdown
                  items={searchHistory}
                  onPick={(item) => {
                    onSearchQueryChange(item)
                    rememberSearch(item)
                    setShowSearchHistory(false)
                  }}
                  onRemove={removeSearchHistoryItem}
                />
              ) : null}
            </div>

            {/* URL 正则提取 Popover */}
            <div ref={urlExtractPopoverRef} className="relative shrink-0">
              <Button data-button-id="config-url-extract" data-button-label="配置 URL 展示名正则提取（不影响右侧完整详情）"
                type="button"
                variant={urlExtractPatterns.length > 0 ? 'secondary' : 'ghost'}
                size="sm"
                className={cn(
                  'h-7 px-1.5 gap-1 text-xs',
                  urlExtractPatterns.length > 0 && 'text-primary'
                )}
                onClick={() => {
                  setUrlExtractOpen((open) => !open)
                  setTimeout(() => urlExtractDraftRef.current?.focus(), 0)
                }}
                title="配置 URL 展示名正则提取（不影响右侧完整详情）"
              >
                <Scissors className="h-3.5 w-3.5" />
                {urlExtractPatterns.length > 0 && (
                  <span className="font-mono text-xs">{urlExtractPatterns.length}</span>
                )}
              </Button>
              {urlExtractOpen && (
                <div className="absolute right-0 top-full mt-1.5 z-50 w-80 rounded-lg border border-border bg-popover p-3 shadow-lg">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-medium text-popover-foreground">URL 展示名正则提取</span>
                    {urlExtractPatterns.length > 0 && (
                      <button data-button-id="clear-all" data-button-label="清除全部"
                        type="button"
                        className="text-xs text-muted-foreground hover:text-foreground"
                        onClick={clearUrlExtractPatterns}
                      >
                        清除全部
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mb-2">
                    <input
                      ref={urlExtractDraftRef}
                      value={urlExtractDraft}
                      onChange={(e) => setUrlExtractDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault()
                          addUrlExtractPattern(urlExtractDraft)
                        } else if (e.key === 'Escape') {
                          setUrlExtractOpen(false)
                        }
                      }}
                      placeholder="输入正则后回车添加，如 _m=([^&]+)"
                      style={
                        isDarkTheme(mode)
                          ? { color: '#ffffff', caretColor: '#ffffff', WebkitTextFillColor: '#ffffff' }
                          : undefined
                      }
                      className={cn(
                        'h-7 flex-1 min-w-0 rounded border bg-background px-2 text-xs font-mono outline-none',
                        urlExtractDraftInvalid ? 'border-red-500' : 'border-input focus:border-ring'
                      )}
                    />
                    <Button data-button-id="add" data-button-label="添加"
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2 text-xs"
                      disabled={!urlExtractDraft.trim() || urlExtractDraftInvalid}
                      onClick={() => addUrlExtractPattern(urlExtractDraft)}
                    >
                      添加
                    </Button>
                  </div>
                  {urlExtractDraftInvalid && (
                    <p className="text-xs text-red-500 mb-2">正则表达式语法无效</p>
                  )}
                  {urlExtractPatterns.length > 0 && (
                    <div className="flex flex-wrap gap-1 mb-2">
                      {urlExtractPatterns.map((pattern) => (
                        <span
                          key={pattern}
                          className="inline-flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs font-mono text-foreground"
                          title={pattern}
                        >
                          <span className="truncate">{pattern}</span>
                          <button data-button-id="delete-regex" data-button-label="删除此正则"
                            type="button"
                            className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                            onClick={() => removeUrlExtractPattern(pattern)}
                            aria-label={`删除正则 ${pattern}`}
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  {urlExtractHistory.length > 0 && (
                    <div className="border-t border-border pt-2">
                      <div className="text-xs text-muted-foreground mb-1">历史记录</div>
                      <div className="max-h-36 overflow-y-auto space-y-0.5">
                        {urlExtractHistory.map((item) => (
                          <div
                            key={item}
                            className="flex items-center gap-1.5 rounded px-1.5 py-1 cursor-pointer hover:bg-accent"
                            onClick={() => addUrlExtractPattern(item)}
                          >
                            <Clock className="h-3 w-3 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate font-mono text-xs">{item}</span>
                            <button data-button-id="delete-history" data-button-label="删除此历史"
                              type="button"
                              className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground/50 hover:text-destructive"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleRemoveUrlExtractHistory(item)
                              }}
                              aria-label={`删除历史 ${item}`}
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <Button data-button-id="auto-scroll" data-button-label="自动滚动"
              type="button"
              variant={autoScrollEnabled ? 'secondary' : 'ghost'}
              size="icon"
              className={cn('h-7 w-7 shrink-0', autoScrollEnabled && 'text-primary')}
              title={autoScrollEnabled ? '自动滚动：已开启' : '自动滚动：已关闭'}
              aria-label="自动滚动"
              aria-pressed={autoScrollEnabled}
              onClick={() => setAutoScrollEnabled(!autoScrollEnabled)}
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
            </Button>

            {onClearAll && (
              <Button data-button-id="clear-all-requests" data-button-label="清空全部请求"
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
                title="清空全部请求"
                aria-label="清空全部请求"
                onClick={onClearAll}
                disabled={requests.length === 0}
              >
                <Eraser className="h-3.5 w-3.5" />
              </Button>
            )}

            {onCollapsePanel && (
              <Button data-button-id="collapse-list" data-button-label="折叠列表"
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
                title="折叠列表"
                aria-label="折叠列表"
                onClick={onCollapsePanel}
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>

          {/* Row 2: 列表头 / 勾选时的上下文批量操作条 */}
          <div
            className={cn(
              'flex items-center gap-2 h-7 px-2.5 text-xs transition-colors',
              selectedCount > 0 ? 'bg-primary/8' : 'bg-background'
            )}
          >
            {showExportCheckboxes && (
              <Checkbox
                id="select-all"
                checked={allVisibleSelected}
                onCheckedChange={() => onToggleSelectAll?.()}
                className="h-3.5 w-3.5"
                disabled={visibleRequests.length === 0}
              />
            )}
            {selectedCount > 0 ? (
              <div className="flex flex-1 items-center justify-between min-w-0">
                <span className="font-medium text-foreground">
                  已选 <span className="font-mono">{selectedCount}</span> 项
                </span>
                <div className="flex items-center gap-1">
                  {onExportSelected && (
                    <Button data-button-id="export" data-button-label="导出"
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 gap-1 text-xs"
                      onClick={onExportSelected}
                    >
                      <Download className="h-3 w-3" />
                      导出
                    </Button>
                  )}
                  {onDeleteSelected && (
                    <Button data-button-id="delete" data-button-label="删除"
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 gap-1 text-xs text-destructive hover:text-destructive"
                      onClick={onDeleteSelected}
                    >
                      <Trash2 className="h-3 w-3" />
                      删除
                    </Button>
                  )}
                  {onClearSelection && (
                    <Button data-button-id="cancel" data-button-label="取消"
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-1.5 text-xs text-muted-foreground"
                      onClick={onClearSelection}
                    >
                      取消
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-between min-w-0 text-muted-foreground">
                <span className="inline-flex items-center font-medium">
                  请求列表
                  <RollingUrlCount value={urlCount} />
                </span>
                {urlExtractPatterns.length > 0 && (
                  <button data-button-id="url-extract-rules" data-button-label="已启用 条 URL 提取规则"
                    type="button"
                    className="truncate text-xs text-primary/80 hover:text-primary"
                    onClick={() => setUrlExtractOpen(true)}
                  >
                    已启用 {urlExtractPatterns.length} 条 URL 提取规则
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="sticky top-0 z-10 bg-card border-b border-border shadow-sm flex-shrink-0">
          <div className={`grid ${showExportCheckboxes ? 'grid-cols-[28px_1fr]' : 'grid-cols-[48px_1fr]'} gap-3 h-10 px-3 items-center`}>
            {showExportCheckboxes ? (
              <>
                <div className="flex items-center justify-center p-1 -m-1">
                  <Checkbox
                    id="select-all"
                    checked={allVisibleSelected}
                    onCheckedChange={() => onToggleSelectAll?.()}
                    className="h-4 w-4"
                    disabled={visibleRequests.length === 0}
                  />
                </div>
                <div className="flex items-center gap-2 min-w-0">
                  {urlHeaderLeft}
                  {headerActions}
                </div>
              </>
            ) : (
              <>
                <div className="text-left font-medium text-muted-foreground text-xs">Method</div>
                <div className="flex items-center gap-2 min-w-0">
                  {urlHeaderLeft}
                  {headerActions}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Empty / virtualised body */}
      {allItems.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6 text-muted-foreground">
          <div className="flex flex-col items-center gap-2 text-center max-w-[240px]">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface-subtle border border-border/60 text-muted-foreground">
              <Radar className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-ui font-medium text-foreground/80">{emptyTitle}</p>
            <p className="text-xs text-muted-foreground leading-relaxed">{emptySubtitle}</p>
          </div>
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="flex-1 min-h-0 overflow-y-scroll scrollbar-stable"
        >
          {isVirtual ? (
            <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map(virtualRow => {
                const item = allItems[virtualRow.index]
                if (!item) return null

                return (
                  <div
                    key={virtualRow.key}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                  >
                    {renderRow(item, virtualRow.key)}
                  </div>
                )
              })}
            </div>
          ) : (
            <div>{allItems.map((item, index) => renderRow(item, getItemKey(index)))}</div>
          )}
        </div>
      )}
    </div>
  )
}
