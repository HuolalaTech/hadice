import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, ChevronUp, ChevronsDownUp, ChevronsUpDown, Copy, FileSearch, Globe, PanelRightClose, Search, Star, X } from 'lucide-react'
import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { Decoration, type DecorationSet, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { RangeSetBuilder, type Extension } from '@codemirror/state'
import { json } from '@codemirror/lang-json'
import { foldAll, unfoldAll } from '@codemirror/language'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { getNetworkRequestKey } from '@/lib/network-request-key'
import { stripUrlForFavorite } from '@/lib/network-url'
import { openWebPeek } from '@/lib/open-web-peek'
import { copyTextToClipboard } from '@/lib/clipboard'
import { cn, MONO_FONT_FAMILY } from '@/lib/utils'
import { useNetworkFavoriteStore } from '@/store/networkFavoriteStore'
import { isDarkTheme } from '@/lib/theme'
import { useThemeStore } from '@/store/themeStore'
import { buildSearchRegex, findSearchMatches, splitTextForHighlight } from '@/lib/network-search'
import type { NetworkRequest } from '@/types/hdc'

interface NetworkRequestDetailProps {
  request: NetworkRequest | null
  searchQuery: string
  searchMatches: Map<string, {
    urlMatch: boolean
    requestBodyMatch: boolean
    responseBodyMatch: boolean
    requestHeadersMatch: boolean
    responseHeadersMatch?: boolean
    requestParamsMatch: boolean
    matches: Array<{ start: number; end: number; text: string }>
  }>
  isRegexMode: boolean
  /** 折叠右侧详情面板（Task 5/6 接按钮） */
  onCollapsePanel?: () => void
}

/**
 * 格式化时间戳
 */
function formatTimestamp(timestamp: number): string {
  try {
    const date = new Date(timestamp)
    return date.toLocaleString('zh-CN', {
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3
    })
  } catch (error) {
    // 如果 DateTimeFormat 初始化失败，使用备用格式
    console.warn('DateTimeFormat failed, using fallback format:', error)
    const date = new Date(timestamp)
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')
    const seconds = String(date.getSeconds()).padStart(2, '0')
    const milliseconds = String(date.getMilliseconds()).padStart(3, '0')
    return `${year}/${month}/${day} ${hours}:${minutes}:${seconds}.${milliseconds}`
  }
}

/**
 * 是否像 JSON（对象/数组；含双重引号包裹的 JSON 字符串）
 */
function looksLikeJSON(text: string | undefined): boolean {
  if (!text) return false
  const trimmed = text.replace(/^\uFEFF/, '').trim()
  if (!trimmed) return false
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return true
  }
  // 双重编码：整段是 JSON 字符串
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const inner = JSON.parse(trimmed)
      return typeof inner === 'string' && looksLikeJSON(inner)
    } catch {
      return false
    }
  }
  return false
}

/**
 * 格式化 JSON（对齐 Mock：缩进 2；支持 BOM / 双重编码）
 */
function formatJSON(raw: string | undefined): string {
  if (!raw) return ''
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) return raw
  try {
    let parsed: unknown = JSON.parse(text)
    // 双重编码：解析后仍是 JSON 字符串则再解一层
    if (typeof parsed === 'string') {
      const inner = parsed.trim()
      if (
        (inner.startsWith('{') && inner.endsWith('}')) ||
        (inner.startsWith('[') && inner.endsWith(']'))
      ) {
        try {
          parsed = JSON.parse(inner)
        } catch {
          // keep string
        }
      }
    }
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

function isJSONFormatted(text: string): boolean {
  return text.includes('\n') && looksLikeJSON(text)
}

/**
 * 解析和美化JSON字符串
 * 处理转义的JSON字符串，自动反转义并格式化
 */
function parseAndPretifyJSON(value: unknown): string | null {
  if (typeof value !== 'string') return null
  
  // 检测是否看起来像JSON（以 { 或 [ 开头，以 } 或 ] 结尾）
  const trimmed = value.trim()
  if (!((trimmed.startsWith('{') && trimmed.endsWith('}')) || 
        (trimmed.startsWith('[') && trimmed.endsWith(']')))) {
    return null
  }
  
  try {
    // 尝试解析JSON字符串
    const parsed = JSON.parse(value)
    // 格式化为多行JSON
    return JSON.stringify(parsed, null, 2)
  } catch {
    return null
  }
}

/**
 * 从 URL 字符串中解析 query parameters
 * 当 requestParams 不可用时作为 fallback
 */
function parseQueryParamsFromURL(urlString: string): Record<string, string> {
  const params: Record<string, string> = {}
  if (!urlString) return params

  let url: URL
  try {
    // 如果 URL 缺少 protocol，补全后再解析
    if (!urlString.startsWith('http://') && !urlString.startsWith('https://')) {
      url = new URL(`https://${urlString}`)
    } else {
      url = new URL(urlString)
    }
  } catch {
    // URL 解析失败，尝试正则 fallback
    const queryIndex = urlString.indexOf('?')
    if (queryIndex === -1) return params
    const queryString = urlString.substring(queryIndex + 1)
    for (const pair of queryString.split('&')) {
      const eqIndex = pair.indexOf('=')
      if (eqIndex > 0) {
        const key = decodeURIComponent(pair.substring(0, eqIndex))
        const value = decodeURIComponent(pair.substring(eqIndex + 1))
        params[key] = value
      }
    }
    return params
  }

  url.searchParams.forEach((value: string, key: string) => {
    params[key] = value
  })

  return params
}

/**
 * 序列化URL参数
 * 将参数对象转换为URL query string格式，处理JSON字符串反转义
 */
function serializeParams(params: Record<string, unknown>): string {
  const pairs: string[] = []
  
  for (const [key, value] of Object.entries(params)) {
    let queryValue: string
    
    if (typeof value === 'string') {
      // 尝试检测和反转义JSON字符串
      const trimmed = value.trim()
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
          (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          // 如果是JSON字符串，先解析再序列化
          const parsed = JSON.parse(value)
          queryValue = JSON.stringify(parsed)
        } catch {
          // 解析失败，使用原始值
          queryValue = String(value)
        }
      } else {
        queryValue = String(value)
      }
    } else if (value === null || value === undefined) {
      queryValue = ''
    } else {
      queryValue = JSON.stringify(value)
    }
    
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(queryValue)}`)
  }
  
  return pairs.join('&')
}

/**
 * 构建完整的HTTP URL
 * 拼接 baseURL + url + ? + 序列化params
 * 注意：url 中如果已包含完整的 URL（http:// 或 https://），则直接使用
 */
function buildFullURL(baseURL: string | undefined, url: string | undefined, params: Record<string, unknown> | undefined): string {
  let fullURL = ''
  
  if (!url) {
    return fullURL
  }
  
  // 如果 url 已经是完整 URL（以 http:// 或 https:// 开头），直接使用
  if (url.startsWith('http://') || url.startsWith('https://')) {
    fullURL = url
  } else {
    // 否则，拼接 baseURL 和 url
    if (baseURL) {
      fullURL += baseURL.replace(/\/$/, '') // 移除末尾斜杠
    }
    fullURL += url
  }
  
  if (params && Object.keys(params).length > 0) {
    // 检查 url 中是否已经有参数
    const hasQueryString = fullURL.includes('?')
    const separator = hasQueryString ? '&' : '?'
    fullURL += separator + serializeParams(params)
  }
  
  return fullURL
}

const URL_EXPANDED_STORAGE_KEY = 'hadice-network-detail-url-expanded'
const URL_EXPANDED_EVENT = 'hadice-network-detail-url-expanded-change'

function loadUrlExpanded(): boolean {
  try {
    return localStorage.getItem(URL_EXPANDED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function saveUrlExpanded(expanded: boolean): void {
  try {
    localStorage.setItem(URL_EXPANDED_STORAGE_KEY, expanded ? '1' : '0')
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent<boolean>(URL_EXPANDED_EVENT, { detail: expanded }))
}

function getMethodBadgeClass(method: string | undefined): string {
  switch ((method || '').toUpperCase()) {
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

function getStatusBadgeClass(status: number | undefined): string {
  if (!status) return 'bg-muted text-muted-foreground border-border'
  if (status >= 200 && status < 300) {
    return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
  }
  if (status >= 300 && status < 400) {
    return 'bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/25'
  }
  if (status >= 400 && status < 500) {
    return 'bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/25'
  }
  return 'bg-red-500/12 text-red-700 dark:text-red-400 border-red-500/25'
}

function formatByteSize(text: string): string {
  const bytes = new Blob([text]).size
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * 可折叠分区组件（左置展开箭头 + 命中黄点 + 可选元信息计数）
 */
function CollapsibleSection({
  title,
  meta,
  hasMatch = false,
  children,
  defaultOpen = true
}: {
  title: string
  meta?: string | number
  hasMatch?: boolean
  children: React.ReactNode
  defaultOpen?: boolean
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(defaultOpen)

  return (
    <div className="border-b border-border/60 last:border-b-0 min-w-0">
      <button data-button-id={isOpen ? 'collapse-section' : 'expand-section'} data-button-label={title}
        type="button"
        className="w-full flex items-center justify-between px-3 py-2 hover:bg-surface-subtle/80 transition-colors gap-2"
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
          )}
          <span className="font-semibold text-xs text-foreground/90 truncate">{title}</span>
          {hasMatch && (
            <span
              className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0"
              title="包含搜索匹配项"
              aria-label="包含搜索匹配项"
            />
          )}
        </span>
        {meta !== undefined && (
          <span className="text-xs font-mono tabular-nums text-muted-foreground flex-shrink-0">
            {meta}
          </span>
        )}
      </button>
      {isOpen && <div className="px-3 pb-3 pt-0.5 w-full max-w-full min-w-0 overflow-hidden">{children}</div>}
    </div>
  )
}

/**
 * 高亮文本组件（全局搜索：黄色高亮）
 */
function HighlightText({
  text,
  searchQuery,
  isRegexMode
}: {
  text: string
  searchQuery: string
  isRegexMode: boolean
}): React.JSX.Element {
  const parts = splitTextForHighlight(text, searchQuery, isRegexMode)
  if (!parts) {
    return <>{text}</>
  }
  return (
    <>
      {parts.map((part, index) =>
        part.isMatch ? (
          <span key={index} className="bg-yellow-400 text-yellow-900 font-semibold">
            {part.text}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </>
  )
}

type DualHighlightKind = 'none' | 'global' | 'local' | 'local-active'

interface DualHighlightChunk {
  text: string
  kind: DualHighlightKind
  localMatchIndex?: number
}

function buildDualHighlightChunks(
  text: string,
  globalQuery: string,
  isRegexMode: boolean,
  localQuery: string,
  activeLocalIndex: number
): { chunks: DualHighlightChunk[]; localMatchCount: number } {
  if (!text) return { chunks: [{ text: '', kind: 'none' }], localMatchCount: 0 }

  const globalRegex = globalQuery.trim() ? buildSearchRegex(globalQuery, isRegexMode) : null
  const localRegex = localQuery.trim() ? buildSearchRegex(localQuery, false) : null

  const globalMatches = globalRegex ? findSearchMatches(text, globalRegex) : []
  const localMatches = localRegex ? findSearchMatches(text, localRegex) : []

  if (globalMatches.length === 0 && localMatches.length === 0) {
    return { chunks: [{ text, kind: 'none' }], localMatchCount: 0 }
  }

  // 按区间切分边界，优先级：local-active > local > global > none
  const boundsSet = new Set<number>([0, text.length])
  for (const m of globalMatches) {
    boundsSet.add(m.start)
    boundsSet.add(m.end)
  }
  for (const m of localMatches) {
    boundsSet.add(m.start)
    boundsSet.add(m.end)
  }
  const bounds = Array.from(boundsSet).sort((a, b) => a - b)

  let gIdx = 0
  let lIdx = 0
  const chunks: DualHighlightChunk[] = []
  const markedLocal = new Set<number>()

  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i]
    const end = bounds[i + 1]
    if (start >= end) continue

    while (gIdx < globalMatches.length && globalMatches[gIdx].end <= start) gIdx++
    while (lIdx < localMatches.length && localMatches[lIdx].end <= start) lIdx++

    const inGlobal =
      gIdx < globalMatches.length && globalMatches[gIdx].start <= start && globalMatches[gIdx].end >= end
    const inLocal =
      lIdx < localMatches.length && localMatches[lIdx].start <= start && localMatches[lIdx].end >= end

    let kind: DualHighlightKind = 'none'
    let localMatchIndex: number | undefined
    if (inLocal) {
      kind = lIdx === activeLocalIndex ? 'local-active' : 'local'
      if (!markedLocal.has(lIdx)) {
        localMatchIndex = lIdx
        markedLocal.add(lIdx)
      }
    } else if (inGlobal) {
      kind = 'global'
    }

    chunks.push({ text: text.slice(start, end), kind, localMatchIndex })
  }

  return { chunks, localMatchCount: localMatches.length }
}

/**
 * Body 区内独立搜索框（与全局搜索完全解耦，天蓝色高亮）
 */
export function BodySearchBar({
  value,
  onChange,
  matchCount,
  activeIndex,
  onPrev,
  onNext
}: {
  value: string
  onChange: (next: string) => void
  matchCount: number
  activeIndex: number
  onPrev: () => void
  onNext: () => void
}): React.JSX.Element {
  const hasQuery = value.trim().length > 0

  return (
    <div className="flex items-center gap-1 h-7 rounded-md border border-input bg-background px-1.5 min-w-[150px] max-w-[260px] flex-1 focus-within:ring-1 focus-within:ring-purple-500/70">
      <Search className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && matchCount > 0) {
            e.preventDefault()
            if (e.shiftKey) onPrev()
            else onNext()
          } else if (e.key === 'Escape' && value) {
            e.preventDefault()
            onChange('')
          }
        }}
        placeholder="Body 内搜索..."
        aria-label="在 Body 内搜索"
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
      />
      {hasQuery && (
        <>
          <span
            className={cn(
              'shrink-0 text-xs font-mono tabular-nums px-0.5',
              matchCount > 0 ? 'text-purple-600 dark:text-purple-400' : 'text-muted-foreground/70'
            )}
          >
            {matchCount > 0 ? `${activeIndex + 1}/${matchCount}` : '0/0'}
          </span>
          <button data-button-id="prev-match" data-button-label="上一个匹配"
            type="button"
            disabled={matchCount === 0}
            onClick={onPrev}
            title="上一个匹配 (Shift+Enter)"
            aria-label="上一个匹配"
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-accent disabled:opacity-35"
          >
            <ChevronUp className="h-3 w-3" />
          </button>
          <button data-button-id="next-match" data-button-label="下一个匹配"
            type="button"
            disabled={matchCount === 0}
            onClick={onNext}
            title="下一个匹配 (Enter)"
            aria-label="下一个匹配"
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-accent disabled:opacity-35"
          >
            <ChevronDown className="h-3 w-3" />
          </button>
          <button data-button-id="clear-body-search" data-button-label="清空 Body 搜索"
            type="button"
            onClick={() => onChange('')}
            title="清空 Body 搜索"
            aria-label="清空 Body 搜索"
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        </>
      )}
    </div>
  )
}

/**
 * 支持全局搜索（明黄）与 Body 内独立搜索（天蓝）双层高亮的代码视图
 */
function HighlightedBodyPre({
  content,
  globalQuery,
  isRegexMode,
  localQuery,
  activeLocalIndex
}: {
  content: string
  globalQuery: string
  isRegexMode: boolean
  localQuery: string
  activeLocalIndex: number
}): React.JSX.Element {
  const activeMatchRef = useRef<HTMLSpanElement | null>(null)
  const { chunks } = useMemo(
    () => buildDualHighlightChunks(content, globalQuery, isRegexMode, localQuery, activeLocalIndex),
    [content, globalQuery, isRegexMode, localQuery, activeLocalIndex]
  )

  useEffect(() => {
    if (localQuery.trim() && activeMatchRef.current) {
      activeMatchRef.current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [localQuery, activeLocalIndex, content])

  return (
    <pre
      className="p-3 bg-card text-xs font-mono break-words whitespace-pre-wrap max-w-full max-h-[480px] overflow-auto leading-relaxed"
      style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}
    >
      <code className="break-words whitespace-pre-wrap" style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
        {chunks.map((chunk, index) => {
          if (chunk.kind === 'local-active') {
            return (
              <span
                key={index}
                ref={chunk.localMatchIndex === activeLocalIndex ? activeMatchRef : undefined}
                className="bg-purple-600 text-white font-semibold rounded-[2px] ring-1 ring-purple-400"
              >
                {chunk.text}
              </span>
            )
          }
          if (chunk.kind === 'local') {
            return (
              <span
                key={index}
                className="bg-purple-500/25 text-purple-950 dark:bg-purple-400/30 dark:text-purple-100 rounded-[2px]"
              >
                {chunk.text}
              </span>
            )
          }
          if (chunk.kind === 'global') {
            return (
              <span key={index} className="bg-yellow-400 text-yellow-900 font-semibold">
                {chunk.text}
              </span>
            )
          }
          return <React.Fragment key={index}>{chunk.text}</React.Fragment>
        })}
      </code>
    </pre>
  )
}

const jsonViewerTheme = EditorView.theme({
  '&': {
    width: '100%',
    maxWidth: '100%',
    minWidth: '0',
    overflow: 'hidden',
    fontSize: '12px',
    fontFamily: MONO_FONT_FAMILY
  },
  '.cm-editor': {
    width: '100%',
    maxWidth: '100%',
    minWidth: '0'
  },
  '& .cm-scroller': {
    maxWidth: '100%',
    maxHeight: '480px',
    overflowX: 'hidden',
    overflowY: 'auto',
    fontFamily: MONO_FONT_FAMILY,
    lineHeight: '1.5'
  },
  '& .cm-content': {
    width: '100%',
    minWidth: '0',
    fontFamily: MONO_FONT_FAMILY
  },
  '& .cm-gutters': {
    fontFamily: MONO_FONT_FAMILY
  },
  '& .cm-line': {
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    overflowWrap: 'anywhere'
  },
  '.cm-global-search-match': {
    backgroundColor: '#facc15',
    color: '#713f12',
    fontWeight: '600',
    borderRadius: '2px'
  },
  '.cm-local-search-match': {
    backgroundColor: 'rgba(168, 85, 247, 0.28)',
    borderRadius: '2px'
  },
  '.cm-local-search-active': {
    backgroundColor: '#9333ea',
    color: '#ffffff',
    fontWeight: '600',
    borderRadius: '2px',
    boxShadow: '0 0 0 1px #c084fc'
  }
})

const globalSearchMark = Decoration.mark({ class: 'cm-global-search-match' })
const localSearchMark = Decoration.mark({ class: 'cm-local-search-match' })
const localSearchActiveMark = Decoration.mark({ class: 'cm-local-search-active' })

function buildCodeMirrorSearchHighlightExtension(
  globalQuery: string,
  isRegexMode: boolean,
  localQuery: string,
  activeLocalIndex: number
): Extension {
  const hasGlobal = Boolean(globalQuery.trim())
  const hasLocal = Boolean(localQuery.trim())
  if (!hasGlobal && !hasLocal) return []

  const buildDecorations = (view: EditorView): DecorationSet => {
    const docText = view.state.doc.toString()
    const { chunks } = buildDualHighlightChunks(
      docText,
      globalQuery,
      isRegexMode,
      localQuery,
      activeLocalIndex
    )
    const builder = new RangeSetBuilder<Decoration>()
    let offset = 0
    for (const chunk of chunks) {
      const len = chunk.text.length
      if (len > 0 && chunk.kind !== 'none') {
        const mark =
          chunk.kind === 'local-active'
            ? localSearchActiveMark
            : chunk.kind === 'local'
              ? localSearchMark
              : globalSearchMark
        builder.add(offset, offset + len, mark)
      }
      offset += len
    }
    return builder.finish()
  }

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view)
      }
      update(update: ViewUpdate) {
        if (update.docChanged) {
          this.decorations = buildDecorations(update.view)
        }
      }
    },
    { decorations: (v) => v.decorations }
  )
}

/**
 * JSON 响应/请求体：始终使用 CodeMirror 展示（含行号、折叠、自动换行、OpenMono 字体与双层搜索高亮）
 */
function JsonBodyBlock({
  raw,
  searchQuery,
  isRegexMode
}: {
  raw: string
  searchQuery?: string
  isRegexMode?: boolean
}): React.JSX.Element {
  const mode = useThemeStore((s) => s.mode)
  const [text, setText] = useState(() => formatJSON(raw))
  const [copied, setCopied] = useState(false)
  const [folded, setFolded] = useState(false)
  const [localQuery, setLocalQuery] = useState(() => searchQuery || '')
  const [activeLocalIndex, setActiveLocalIndex] = useState(0)
  const editorViewRef = useRef<EditorView | null>(null)

  // 单向同步：顶层搜索关键字变化时同步到 Body 搜索框；Body 内修改不同步回顶层
  useEffect(() => {
    setLocalQuery(searchQuery || '')
  }, [searchQuery])

  useEffect(() => {
    setText(formatJSON(raw))
    setFolded(false)
    setActiveLocalIndex(0)
  }, [raw])

  const displayText = text || '(空)'
  const localMatches = useMemo(() => {
    if (!localQuery.trim()) return []
    return findSearchMatches(displayText, buildSearchRegex(localQuery, false))
  }, [displayText, localQuery])
  const localMatchCount = localMatches.length

  useEffect(() => {
    setActiveLocalIndex(0)
  }, [localQuery])

  const safeActiveIndex = localMatchCount > 0 ? activeLocalIndex % localMatchCount : 0

  const extensions = useMemo<Extension[]>(
    () => [
      json(),
      jsonViewerTheme,
      EditorView.lineWrapping,
      EditorView.editable.of(false),
      buildCodeMirrorSearchHighlightExtension(
        searchQuery || '',
        isRegexMode || false,
        localQuery,
        safeActiveIndex
      )
    ],
    [searchQuery, isRegexMode, localQuery, safeActiveIndex]
  )

  useEffect(() => {
    const view = editorViewRef.current
    if (!view || !localQuery.trim() || localMatches.length === 0) return
    const target = localMatches[safeActiveIndex]
    if (!target || target.start > view.state.doc.length) return
    view.dispatch({
      effects: EditorView.scrollIntoView(target.start, { y: 'center' })
    })
  }, [localQuery, safeActiveIndex, localMatches])

  const handleToggleFold = (): void => {
    const view = editorViewRef.current
    if (!view) return
    if (folded) {
      unfoldAll(view)
      setFolded(false)
    } else {
      foldAll(view)
      setFolded(true)
    }
  }

  const handleFormat = (): void => {
    const next = formatJSON(text)
    if (next === text && !isJSONFormatted(text)) {
      const fromRaw = formatJSON(raw)
      if (fromRaw === raw) {
        toast.error('JSON 格式错误，无法格式化')
        return
      }
      setText(fromRaw)
      toast.success('JSON 格式化成功')
      return
    }
    if (next === text && isJSONFormatted(text)) {
      toast.success('已是格式化 JSON')
      return
    }
    setText(next)
    toast.success('JSON 格式化成功')
  }

  const handleCopy = async (): Promise<void> => {
    const success = await copyTextToClipboard(text)
    if (success) {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } else {
      toast.error('复制失败')
    }
  }

  return (
    <div className="relative w-full max-w-full min-w-0 overflow-hidden rounded-md border border-border bg-card">
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5 border-b border-border bg-surface-subtle">
        <Button data-button-id="copy-body" data-button-label="复制 Body"
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0 flex-shrink-0"
          onClick={() => void handleCopy()}
          title="复制"
          aria-label="复制 Body"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-green-700 dark:text-green-400" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
        <Button data-button-id="format-json" data-button-label="格式化 JSON" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={handleFormat}>
          格式化 JSON
        </Button>
        <Button data-button-id={folded ? 'expand-all' : 'collapse-all'} data-button-label={folded ? '全部展开' : '全部折叠'}
          variant="outline"
          size="sm"
          className="h-7 w-7 p-0"
          onClick={handleToggleFold}
          title={folded ? '全部展开' : '全部折叠'}
          aria-label={folded ? '全部展开' : '全部折叠'}
        >
          {folded ? (
            <ChevronsUpDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronsDownUp className="h-3.5 w-3.5" />
          )}
        </Button>
        <BodySearchBar
          value={localQuery}
          onChange={setLocalQuery}
          matchCount={localMatchCount}
          activeIndex={safeActiveIndex}
          onPrev={() => setActiveLocalIndex((prev) => (prev - 1 + localMatchCount) % localMatchCount)}
          onNext={() => setActiveLocalIndex((prev) => (prev + 1) % localMatchCount)}
        />
      </div>
      <div className="min-w-0 w-full overflow-hidden">
        <CodeMirror
          value={displayText}
          height="auto"
          minHeight="80px"
          maxHeight="480px"
          width="100%"
          maxWidth="100%"
          theme={isDarkTheme(mode) ? 'dark' : 'light'}
          editable={false}
          basicSetup={{
            lineNumbers: true,
            foldGutter: true,
            highlightActiveLine: false,
            bracketMatching: true,
            closeBrackets: false,
            autocompletion: false,
            searchKeymap: false
          }}
          extensions={extensions}
          onCreateEditor={(view) => {
            editorViewRef.current = view
          }}
          className="w-full max-w-full min-w-0 text-xs font-mono"
        />
      </div>
    </div>
  )
}

/**
 * 代码块组件
 */
function CodeBlock({
  content,
  searchQuery,
  isRegexMode
}: {
  content: string
  language?: string
  searchQuery?: string
  isRegexMode?: boolean
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const [localQuery, setLocalQuery] = useState(() => searchQuery || '')
  const [activeLocalIndex, setActiveLocalIndex] = useState(0)

  // 单向同步：顶层搜索关键字变化时同步到 Body 搜索框；Body 内修改不同步回顶层
  useEffect(() => {
    setLocalQuery(searchQuery || '')
  }, [searchQuery])

  const handleCopy = async (): Promise<void> => {
    const success = await copyTextToClipboard(content)
    if (success) {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } else {
      toast.error('复制失败')
    }
  }

  const displayContent = content || '(空)'
  const localMatchCount = useMemo(() => {
    if (!localQuery.trim()) return 0
    return findSearchMatches(displayContent, buildSearchRegex(localQuery, false)).length
  }, [displayContent, localQuery])

  useEffect(() => {
    setActiveLocalIndex(0)
  }, [content, localQuery])

  const safeActiveIndex = localMatchCount > 0 ? activeLocalIndex % localMatchCount : 0

  return (
    <div className="relative w-full max-w-full min-w-0 overflow-hidden rounded-md border border-border bg-card">
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5 border-b border-border bg-surface-subtle">
        <Button data-button-id="copy-body" data-button-label="复制 Body"
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0 flex-shrink-0"
          onClick={() => void handleCopy()}
          title="复制"
          aria-label="复制 Body"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-green-700 dark:text-green-400" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </Button>
        <BodySearchBar
          value={localQuery}
          onChange={setLocalQuery}
          matchCount={localMatchCount}
          activeIndex={safeActiveIndex}
          onPrev={() => setActiveLocalIndex((prev) => (prev - 1 + localMatchCount) % localMatchCount)}
          onNext={() => setActiveLocalIndex((prev) => (prev + 1) % localMatchCount)}
        />
      </div>
      <HighlightedBodyPre
        content={displayContent}
        globalQuery={searchQuery || ''}
        isRegexMode={isRegexMode || false}
        localQuery={localQuery}
        activeLocalIndex={safeActiveIndex}
      />
    </div>
  )
}

/**
 * 键值对列表组件（高密度两列键值表，点击行可复制）
 */
function KeyValueList({
  data,
  searchQuery,
  isRegexMode
}: {
  data: Record<string, string> | undefined
  searchQuery?: string
  isRegexMode?: boolean
}): React.JSX.Element {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  if (!data || Object.keys(data).length === 0) {
    return <div className="text-xs text-muted-foreground">(空)</div>
  }

  return (
    <div className="rounded-md border border-border/60 bg-surface-subtle/30 divide-y divide-border/40 overflow-hidden">
      {Object.entries(data).map(([key, value]) => (
        <div
          key={key}
          className="group flex gap-2.5 px-2.5 py-1.5 text-xs items-start hover:bg-surface-subtle/80 transition-colors"
        >
          <span className="font-mono text-muted-foreground w-[132px] flex-shrink-0 break-all leading-5">
            {searchQuery?.trim() ? (
              <HighlightText text={key} searchQuery={searchQuery} isRegexMode={isRegexMode || false} />
            ) : (
              key
            )}
          </span>
          <span className="font-mono text-foreground/90 flex-1 min-w-0 break-all leading-5">
            {searchQuery?.trim() ? (
              <HighlightText text={value} searchQuery={searchQuery} isRegexMode={isRegexMode || false} />
            ) : (
              value
            )}
          </span>
          <button data-button-id="copy" data-button-label="复制"
            type="button"
            className="h-5 w-5 shrink-0 inline-flex items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-accent hover:text-foreground transition-opacity"
            title={`复制 ${key}`}
            aria-label={`复制 ${key}`}
            onClick={async () => {
              const ok = await copyTextToClipboard(`${key}: ${value}`)
              if (ok) {
                setCopiedKey(key)
                setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500)
              } else {
                toast.error('复制失败')
              }
            }}
          >
            {copiedKey === key ? (
              <Check className="h-3 w-3 text-green-700 dark:text-green-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </div>
      ))}
    </div>
  )
}

/**
 * URL 查询参数项目组件
 * ponytail: WebView hover 不可靠，改为点击行显示复制按钮
 */
function URLQueryParamItem({
  paramKey,
  value,
  searchQuery,
  isRegexMode,
  selected,
  onSelect
}: {
  paramKey: string
  value: unknown
  searchQuery?: string
  isRegexMode?: boolean
  selected: boolean
  onSelect: () => void
}): React.JSX.Element {
  const stringValue = String(value)
  const prettifiedJSON = parseAndPretifyJSON(value)
  const [copied, setCopied] = useState(false)

  const handleCopy = async (e: React.MouseEvent): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    // 字段 + 值两部分（query 形态，便于粘贴）
    const success = await copyTextToClipboard(`${paramKey}=${stringValue}`)
    if (success) {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } else {
      toast.error('复制失败')
    }
  }

  return (
    <div
      className={cn(
        'px-2.5 py-1.5 cursor-pointer transition-colors',
        selected ? 'bg-primary/8' : 'hover:bg-surface-subtle/80'
      )}
      onClick={onSelect}
    >
      <div className="flex items-start gap-2 text-xs min-w-0">
        <span className="font-mono text-muted-foreground w-[116px] flex-shrink-0 break-all leading-5">
          {searchQuery?.trim() ? (
            <HighlightText text={paramKey} searchQuery={searchQuery} isRegexMode={isRegexMode || false} />
          ) : (
            paramKey
          )}
        </span>
        <div className="min-w-0 flex-1 leading-5">
          {prettifiedJSON ? (
            <pre className="text-xs font-mono whitespace-pre-wrap break-words text-foreground/85 bg-card border border-border/50 rounded p-2 overflow-hidden">
              {searchQuery?.trim() ? (
                <HighlightText text={prettifiedJSON} searchQuery={searchQuery} isRegexMode={isRegexMode || false} />
              ) : (
                prettifiedJSON
              )}
            </pre>
          ) : (
            <span className="font-mono text-xs break-all text-foreground/90">
              {searchQuery?.trim() ? (
                <HighlightText text={stringValue} searchQuery={searchQuery} isRegexMode={isRegexMode || false} />
              ) : (
                stringValue
              )}
            </span>
          )}
        </div>
        {selected && (
          <Button data-button-id="copy-param" data-button-label="复制参数"
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 w-5 p-0 flex-shrink-0"
            onClick={(e) => void handleCopy(e)}
            title={`复制 ${paramKey}=…`}
            aria-label={`复制参数 ${paramKey}`}
          >
            {copied ? (
              <Check className="h-3 w-3 text-green-700 dark:text-green-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </Button>
        )}
      </div>
    </div>
  )
}

/**
 * URL 查询参数展示组件
 * 用于展示 data.request.params 的内容，支持JSON字符串的美观显示
 */
function URLQueryParamsSection({
  params,
  searchQuery,
  isRegexMode
}: {
  params: Record<string, unknown> | undefined
  searchQuery?: string
  isRegexMode?: boolean
}): React.JSX.Element {
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  if (!params || Object.keys(params).length === 0) {
    return <div className="text-xs text-muted-foreground">(无参数)</div>
  }

  return (
    <div
      className="rounded-md border border-border/60 bg-surface-subtle/30 divide-y divide-border/40 overflow-hidden"
      onClick={(e) => {
        if (e.target === e.currentTarget) setSelectedKey(null)
      }}
    >
      {Object.entries(params).map(([key, value]) => (
        <URLQueryParamItem
          key={key}
          paramKey={key}
          value={value}
          searchQuery={searchQuery}
          isRegexMode={isRegexMode}
          selected={selectedKey === key}
          onSelect={() => setSelectedKey((prev) => (prev === key ? null : key))}
        />
      ))}
    </div>
  )
}

/**
 * 网络请求详情面板组件
 */
export function NetworkRequestDetail({
  request,
  searchQuery,
  searchMatches,
  isRegexMode,
  onCollapsePanel
}: NetworkRequestDetailProps): React.JSX.Element {
  const toggleFavorite = useNetworkFavoriteStore((s) => s.toggleFavorite)
  // 必须订阅 favorites 数组，不能只取 isFavorite 函数引用（否则收藏变化不重渲）
  const favoriteKey = request ? stripUrlForFavorite(request) : ''
  const isFav = useNetworkFavoriteStore((s) =>
    favoriteKey ? s.favorites.includes(favoriteKey) : false
  )

  const [urlExpanded, setUrlExpanded] = useState<boolean>(loadUrlExpanded)
  const [isUrlOverflow, setIsUrlOverflow] = useState(false)
  const [urlTextEl, setUrlTextEl] = useState<HTMLSpanElement | null>(null)

  useEffect(() => {
    const onSync = (e: Event): void => {
      const detail = (e as CustomEvent<boolean>).detail
      if (typeof detail === 'boolean') setUrlExpanded(detail)
    }
    window.addEventListener(URL_EXPANDED_EVENT, onSync)
    return () => window.removeEventListener(URL_EXPANDED_EVENT, onSync)
  }, [])

  const fullURL = request
    ? buildFullURL(request.baseURL, request.fullUrl || request.url, request.requestParams)
    : ''

  useLayoutEffect(() => {
    const el = urlTextEl
    if (!el || !fullURL) {
      setIsUrlOverflow(false)
      return
    }
    const measure = (): void => {
      if (urlExpanded) {
        const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 20
        setIsUrlOverflow(el.scrollHeight > lineHeight * 1.4)
      } else {
        setIsUrlOverflow(el.scrollWidth > el.clientWidth + 1)
      }
    }
    measure()
    const rafId = requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => {
      cancelAnimationFrame(rafId)
      observer.disconnect()
    }
  }, [urlTextEl, fullURL, urlExpanded])

  const handleToggleUrlExpanded = (): void => {
    const next = !urlExpanded
    setUrlExpanded(next)
    saveUrlExpanded(next)
  }

  const durationMs =
    request?.extra && request.extra.reqTime > 0 && request.extra.respTime > 0
      ? request.extra.respTime - request.extra.reqTime
      : null

  const headerActions = (
    <div className="flex items-center gap-0.5 shrink-0">
      <Button data-button-id={isFav ? 'unfavorite' : 'favorite'} data-button-label={isFav ? '取消收藏' : '收藏请求'}
        type="button"
        variant="ghost"
        size="icon"
        className="h-7 w-7 shrink-0"
        disabled={!request || !favoriteKey}
        title={isFav ? '取消收藏' : '收藏（保留到第一个 & 前）'}
        aria-label={isFav ? '取消收藏' : '收藏请求'}
        onClick={() => {
          if (!request) return
          toggleFavorite(request)
        }}
      >
        <Star className={cn('h-3.5 w-3.5', isFav && 'fill-amber-500 text-amber-500')} />
      </Button>
      {onCollapsePanel && (
        <Button data-button-id="collapse-detail" data-button-label="折叠详情面板"
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          title="折叠详情"
          aria-label="折叠详情面板"
          onClick={onCollapsePanel}
        >
          <PanelRightClose className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  )

  if (!request) {
    return (
      <div className="h-full min-h-0 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-3 h-9 border-b border-border bg-surface-subtle/70 shrink-0">
          <span className="text-xs font-medium text-muted-foreground truncate">响应详情</span>
          {headerActions}
        </div>
        <div className="flex flex-1 items-center justify-center p-6 text-muted-foreground">
          <div className="flex flex-col items-center gap-2 text-center max-w-[240px]">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface-subtle border border-border/60 text-muted-foreground">
              <FileSearch className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-ui font-medium text-foreground/80">选择一条请求查看详情</p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              支持查看请求头、查询参数、格式化 JSON 及 Body 内独立搜索
            </p>
          </div>
        </div>
      </div>
    )
  }

  const requestKey = getNetworkRequestKey(request)
  const matchInfo = searchMatches.get(requestKey)

  // 获取有效的 query parameters：优先使用 requestParams，fallback 到 URL 解析
  const fullURLForParams = buildFullURL(request.baseURL, request.fullUrl || request.url, undefined)
  const urlParsedParams = parseQueryParamsFromURL(fullURLForParams)
  const effectiveParams = (request.requestParams && Object.keys(request.requestParams).length > 0)
    ? request.requestParams
    : (Object.keys(urlParsedParams).length > 0 ? urlParsedParams : undefined)

  // 实时计算各折叠区是否命中顶层搜索（涵盖 URL / Overview / Query / Headers / Body 的 key 与 value）
  const globalRegex = searchQuery.trim() ? buildSearchRegex(searchQuery, isRegexMode) : null
  const textMatchesGlobal = (val: string | number | undefined | null): boolean => {
    if (!globalRegex || val === undefined || val === null) return false
    return findSearchMatches(String(val), globalRegex).length > 0
  }
  const recordMatchesGlobal = (rec: Record<string, unknown> | undefined): boolean => {
    if (!globalRegex || !rec) return false
    for (const [k, v] of Object.entries(rec)) {
      if (textMatchesGlobal(k) || textMatchesGlobal(typeof v === 'string' ? v : JSON.stringify(v))) {
        return true
      }
    }
    return false
  }

  const hasReqOverviewMatch =
    Boolean(matchInfo?.urlMatch) ||
    textMatchesGlobal(fullURL) ||
    textMatchesGlobal(request.method) ||
    textMatchesGlobal(request.extra?.id) ||
    textMatchesGlobal(request.extra?.uid)
  const hasQueryParamsMatch =
    Boolean(matchInfo?.requestParamsMatch) || recordMatchesGlobal(effectiveParams)
  const hasReqHeadersMatch =
    Boolean(matchInfo?.requestHeadersMatch) || recordMatchesGlobal(request.requestHeaders)
  const hasReqBodyMatch =
    Boolean(matchInfo?.requestBodyMatch) || textMatchesGlobal(request.requestBody)

  const hasRespOverviewMatch =
    textMatchesGlobal(request.statusCode) || textMatchesGlobal(request.extra?.networkError)
  const hasRespHeadersMatch =
    Boolean(matchInfo?.responseHeadersMatch) || recordMatchesGlobal(request.responseHeaders)
  const hasRespBodyMatch =
    Boolean(matchInfo?.responseBodyMatch) || textMatchesGlobal(request.responseBody)

  const hasRequestTabMatch =
    hasReqOverviewMatch || hasQueryParamsMatch || hasReqHeadersMatch || hasReqBodyMatch
  const hasResponseTabMatch =
    hasRespOverviewMatch || hasRespHeadersMatch || hasRespBodyMatch

  return (
    <div className="h-full min-h-0 min-w-0 flex flex-col overflow-hidden">
      <Tabs defaultValue="request" className="w-full min-w-0 flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 h-9 flex-shrink-0 bg-surface-subtle/70">
          <TabsList className="h-9 bg-transparent p-0 gap-2 rounded-none">
            <TabsTrigger
              value="request"
              className="relative h-9 min-w-[76px] rounded-none px-3.5 py-0 text-xs font-medium text-muted-foreground shadow-none bg-transparent data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-transparent data-[state=active]:after:bg-primary flex items-center justify-center gap-1.5"
            >
              请求
              {hasRequestTabMatch && (
                <span className="h-1.5 w-1.5 bg-amber-500 rounded-full" />
              )}
            </TabsTrigger>
            <TabsTrigger
              value="response"
              className="relative h-9 min-w-[76px] rounded-none px-3.5 py-0 text-xs font-medium text-muted-foreground shadow-none bg-transparent data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-transparent data-[state=active]:after:bg-primary flex items-center justify-center gap-1.5"
            >
              响应
              {hasResponseTabMatch && (
                <span className="h-1.5 w-1.5 bg-amber-500 rounded-full" />
              )}
            </TabsTrigger>
          </TabsList>
          {headerActions}
        </div>

        {/* 用原生 overflow-y-auto 替代 Radix ScrollArea（避免内部 display:table 撑开水平宽度导致截断/换行失效） */}
        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden">
        
        {/* 请求内容 */}
        <TabsContent value="request" className="mt-0 space-y-0 min-w-0">
          {/* Overview */}
          <CollapsibleSection title="Overview" hasMatch={hasReqOverviewMatch} defaultOpen={true}>
            <div className="space-y-2 text-xs min-w-0">
              {/* 独立 URL 地址条：操作图标在左，长 URL 末尾自动展示展开/收起 */}
              <div className="flex items-start gap-1.5 min-w-0 w-full rounded-md border border-border/60 bg-surface-subtle/50 px-2 py-1.5">
                <div className="flex items-center gap-0.5 flex-shrink-0 h-5">
                  <Button data-button-id="copy-full-url" data-button-label="复制完整 URL"
                    variant="ghost"
                    size="sm"
                    className="h-5 w-5 p-0 flex-shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={async () => {
                      const success = await copyTextToClipboard(fullURL)
                      if (success) {
                        toast.success('已复制完整 URL')
                      } else {
                        toast.error('复制失败')
                      }
                    }}
                    title="复制完整 URL"
                    aria-label="复制完整 URL"
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                  <Button data-button-id="open-url-in-web-peek" data-button-label="在网页看看中打开 URL"
                    variant="ghost"
                    size="sm"
                    className="h-5 w-5 p-0 flex-shrink-0 text-muted-foreground hover:text-foreground"
                    title="网页看看（应用内打开）"
                    aria-label="在网页看看中打开 URL"
                    onClick={() => {
                      void openWebPeek(fullURL)
                    }}
                  >
                    <Globe className="h-3 w-3" />
                  </Button>
                </div>
                <span
                  ref={setUrlTextEl}
                  className={cn(
                    'block font-mono text-xs text-foreground/90 flex-1 min-w-0 leading-5',
                    urlExpanded
                      ? 'break-all whitespace-pre-wrap'
                      : 'truncate whitespace-nowrap'
                  )}
                >
                  {searchQuery.trim() ? (
                    <HighlightText
                      text={fullURL}
                      searchQuery={searchQuery}
                      isRegexMode={isRegexMode}
                    />
                  ) : (
                    fullURL
                  )}
                </span>
                {isUrlOverflow && (
                  <Button data-button-id={urlExpanded ? 'collapse-url' : 'expand-url'} data-button-label={urlExpanded ? '收起 URL' : '展开完整 URL'}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-5 w-5 p-0 flex-shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={handleToggleUrlExpanded}
                    title={urlExpanded ? '收起 URL' : '展开完整 URL'}
                    aria-label={urlExpanded ? '收起 URL' : '展开完整 URL'}
                  >
                    {urlExpanded ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-1 pt-0.5 min-w-0">
                <div className="flex gap-2 items-center min-w-0">
                  <span className="text-muted-foreground w-[88px] flex-shrink-0">Method</span>
                  <span
                    className={cn(
                      'inline-flex items-center px-1.5 py-0.5 rounded border text-xs font-mono font-semibold leading-none',
                      getMethodBadgeClass(request.method)
                    )}
                  >
                    {searchQuery.trim() ? (
                      <HighlightText text={request.method} searchQuery={searchQuery} isRegexMode={isRegexMode} />
                    ) : (
                      request.method
                    )}
                  </span>
                </div>
                <div className="flex gap-2 items-baseline min-w-0">
                  <span className="text-muted-foreground w-[88px] flex-shrink-0">Time</span>
                  <span className="font-mono text-xs tabular-nums text-foreground/90">
                    {formatTimestamp(request.timestamp)}
                  </span>
                </div>
                {request.extra && (
                  <>
                    <div className="flex gap-2 items-baseline min-w-0">
                      <span className="text-muted-foreground w-[88px] flex-shrink-0">Request ID</span>
                      <span className="font-mono text-xs break-all min-w-0 text-foreground/90">{request.extra.id}</span>
                    </div>
                    {request.extra.uid && (
                      <div className="flex gap-2 items-baseline min-w-0">
                        <span className="text-muted-foreground w-[88px] flex-shrink-0">UID</span>
                        <span className="font-mono text-xs break-all min-w-0 text-foreground/90">{request.extra.uid}</span>
                      </div>
                    )}
                    {request.extra.reqTime > 0 && (
                      <div className="flex gap-2 items-baseline min-w-0">
                        <span className="text-muted-foreground w-[88px] flex-shrink-0">Request Time</span>
                        <span className="font-mono text-xs tabular-nums text-foreground/90">
                          {formatTimestamp(request.extra.reqTime)}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </CollapsibleSection>

          {/* URL Query Parameters */}
          {effectiveParams && (
            <CollapsibleSection
              title="URL Query Parameters"
              meta={Object.keys(effectiveParams).length}
              hasMatch={hasQueryParamsMatch}
              defaultOpen={true}
            >
              <URLQueryParamsSection params={effectiveParams} searchQuery={searchQuery} isRegexMode={isRegexMode} />
            </CollapsibleSection>
          )}

          {/* Request Headers */}
          {request.requestHeaders && (
            <CollapsibleSection
              title="Request Headers"
              meta={Object.keys(request.requestHeaders).length}
              hasMatch={hasReqHeadersMatch}
              defaultOpen={false}
            >
              <KeyValueList data={request.requestHeaders} searchQuery={searchQuery} isRegexMode={isRegexMode} />
            </CollapsibleSection>
          )}

          {/* Request Body */}
          {request.requestBody && (
            <CollapsibleSection
              title="Body"
              meta={formatByteSize(request.requestBody)}
              hasMatch={hasReqBodyMatch}
              defaultOpen={true}
            >
              {looksLikeJSON(request.requestBody) ? (
                <JsonBodyBlock
                  raw={request.requestBody}
                  searchQuery={searchQuery}
                  isRegexMode={isRegexMode}
                />
              ) : (
                <CodeBlock
                  content={request.requestBody}
                  searchQuery={searchQuery}
                  isRegexMode={isRegexMode}
                />
              )}
            </CollapsibleSection>
          )}
        </TabsContent>

        {/* 响应内容 */}
        <TabsContent value="response" className="mt-0 space-y-0 min-w-0">
          {/* Overview */}
          <CollapsibleSection title="Overview" hasMatch={hasRespOverviewMatch} defaultOpen={true}>
            <div className="grid grid-cols-1 gap-1.5 text-xs min-w-0">
              {request.statusCode && (
                <div className="flex gap-2 items-center min-w-0">
                  <span className="text-muted-foreground w-[88px] flex-shrink-0">Status</span>
                  <span
                    className={cn(
                      'inline-flex items-center px-1.5 py-0.5 rounded border text-xs font-mono font-semibold tabular-nums leading-none',
                      getStatusBadgeClass(request.statusCode)
                    )}
                  >
                    {searchQuery.trim() ? (
                      <HighlightText text={String(request.statusCode)} searchQuery={searchQuery} isRegexMode={isRegexMode} />
                    ) : (
                      request.statusCode
                    )}
                  </span>
                </div>
              )}
              {request.extra?.networkError && (
                <div className="flex gap-2 items-baseline min-w-0">
                  <span className="text-muted-foreground w-[88px] flex-shrink-0">Error</span>
                  <span className="min-w-0 break-all font-mono text-xs text-destructive">
                    {searchQuery.trim() ? (
                      <HighlightText text={request.extra.networkError} searchQuery={searchQuery} isRegexMode={isRegexMode} />
                    ) : (
                      request.extra.networkError
                    )}
                  </span>
                </div>
              )}
              <div className="flex gap-2 items-baseline min-w-0">
                <span className="text-muted-foreground w-[88px] flex-shrink-0">Time</span>
                <span className="font-mono text-xs tabular-nums text-foreground/90">{formatTimestamp(request.timestamp)}</span>
              </div>
              {request.extra && (
                <>
                  {request.extra.respTime > 0 && (
                    <div className="flex gap-2 items-baseline min-w-0">
                      <span className="text-muted-foreground w-[88px] flex-shrink-0">Response Time</span>
                      <span className="font-mono text-xs tabular-nums text-foreground/90">
                        {formatTimestamp(request.extra.respTime)}
                      </span>
                    </div>
                  )}
                  {durationMs !== null && (
                    <div className="flex gap-2 items-baseline min-w-0">
                      <span className="text-muted-foreground w-[88px] flex-shrink-0">Duration</span>
                      <span className="font-mono text-xs tabular-nums text-foreground/90">
                        {durationMs}ms
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          </CollapsibleSection>

          {/* Response Headers */}
          {request.responseHeaders && (
            <CollapsibleSection
              title="Response Headers"
              meta={Object.keys(request.responseHeaders).length}
              hasMatch={hasRespHeadersMatch}
              defaultOpen={false}
            >
              <KeyValueList data={request.responseHeaders} searchQuery={searchQuery} isRegexMode={isRegexMode} />
            </CollapsibleSection>
          )}

          {/* Response Body */}
          {request.responseBody && (
            <CollapsibleSection
              title="Body"
              meta={formatByteSize(request.responseBody)}
              hasMatch={hasRespBodyMatch}
              defaultOpen={true}
            >
              {request.responseBody.startsWith('data:image/') ? (
                <div className="space-y-2">
                  <img
                    src={request.responseBody}
                    alt="response"
                    className="max-w-full rounded border border-border"
                    style={{ maxHeight: 400 }}
                  />
                  <div className="text-xs text-muted-foreground">
                    {request.responseBody.substring(request.responseBody.indexOf('/') + 1, request.responseBody.indexOf(';'))}
                    {' '}({Math.round((request.responseBody.length * 3) / 4 / 1024)}KB)
                  </div>
                </div>
              ) : looksLikeJSON(request.responseBody) ? (
                <JsonBodyBlock
                  raw={request.responseBody}
                  searchQuery={searchQuery}
                  isRegexMode={isRegexMode}
                />
              ) : (
                <CodeBlock
                  content={request.responseBody}
                  searchQuery={searchQuery}
                  isRegexMode={isRegexMode}
                />
              )}
            </CollapsibleSection>
          )}
        </TabsContent>
        </div>
      </Tabs>
    </div>
  )
}
