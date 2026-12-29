import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Clock, Copy, Database, PanelLeftClose, PanelRightClose, RefreshCw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { WindowToggleButton } from '@/components/layout/WindowToggleButton'
import { HelpToggleButton } from '@/components/layout/HelpToggleButton'
import { NoDeviceState } from '@/components/layout/NoDeviceState'
import { CollapsibleSplitPane } from '@/components/network/CollapsibleSplitPane'
import { useDeviceStore } from '@/store/deviceStore'
import { copyTextToClipboard } from '@/lib/clipboard'
import { formatCacheJsonValue } from '@/lib/cache-extract-filter'
import { appSqliteAPI, type AppSqlApp, type AppSqlFile, type AppSqlQueryResult } from '@/lib/hdc-api/app-sqlite'
import { mirrorInputAPI } from '@/lib/hdc-api/mirror-input'
import { loadSearchHistory, pushSearchHistory, saveSearchHistory } from '@/lib/cache-extract-search'

const APP_SEARCH_HISTORY_KEY = 'app-sql-app-search-history'

function appLabel(app: AppSqlApp): string {
  return app.appName === app.packageName ? app.packageName : `${app.appName} (${app.packageName})`
}

function devicePlatform(platform: string | undefined): string {
  return platform === 'android' ? 'android' : 'harmonyos'
}

function formatSize(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

export function AppSqlitePage({ embedded = false }: { embedded?: boolean } = {}): React.JSX.Element {
  const { selectedDevice } = useDeviceStore()
  const [apps, setApps] = useState<AppSqlApp[]>([])
  const [packageName, setPackageName] = useState('')
  const [files, setFiles] = useState<AppSqlFile[]>([])
  const [dbPath, setDbPath] = useState('')
  const [tables, setTables] = useState<string[]>([])
  const [table, setTable] = useState('')
  const [sqlText, setSqlText] = useState('SELECT 1')
  const [result, setResult] = useState<AppSqlQueryResult>({ columns: [], rows: [] })
  const [snapshotDir, setSnapshotDir] = useState('')
  const [pulledAt, setPulledAt] = useState('')
  const [warning, setWarning] = useState('')
  const [error, setError] = useState('')
  const [loadingApps, setLoadingApps] = useState(false)
  const [pulling, setPulling] = useState(false)
  const pullSeq = useRef(0)
  const deviceId = selectedDevice?.connectKey || ''
  const [appQuery, setAppQuery] = useState('')
  const [appOpen, setAppOpen] = useState(false)
  const [appHistory, setAppHistory] = useState(() => loadSearchHistory(deviceId, APP_SEARCH_HISTORY_KEY))
  const [formattedCells, setFormattedCells] = useState<Set<string>>(() => new Set())
  const [copiedCell, setCopiedCell] = useState('')
  const appBoxRef = useRef<HTMLDivElement>(null)

  const loadApps = useCallback(async () => {
    if (!selectedDevice) return
    setLoadingApps(true)
    try {
      const list = await appSqliteAPI.listApps(selectedDevice.connectKey, devicePlatform(selectedDevice.platform))
      setApps(list)
      setPackageName((prev) => (list.some((a) => a.packageName === prev) ? prev : list[0]?.packageName || ''))
    } catch (err) {
      setApps([])
      toast.error(err instanceof Error ? err.message : '读取应用列表失败')
    } finally {
      setLoadingApps(false)
    }
  }, [selectedDevice])

  useEffect(() => { void loadApps() }, [loadApps])

  useEffect(() => {
    if (!warning) return
    const t = window.setTimeout(() => setWarning(''), 2000)
    return () => window.clearTimeout(t)
  }, [warning])

  useEffect(() => {
    setAppHistory(loadSearchHistory(deviceId, APP_SEARCH_HISTORY_KEY))
  }, [deviceId])

  useEffect(() => {
    if (!appOpen) return
    const onDown = (event: MouseEvent): void => {
      if (!appBoxRef.current?.contains(event.target as Node)) setAppOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [appOpen])

  const selectedApp = apps.find((app) => app.packageName === packageName)
  const filteredApps = useMemo(() => {
    const q = appQuery.trim().toLowerCase()
    if (!q) return apps
    return apps.filter((app) => appLabel(app).toLowerCase().includes(q) || app.packageName.toLowerCase().includes(q))
  }, [appQuery, apps])

  const rememberAppQuery = (raw: string): void => {
    const next = pushSearchHistory(appHistory, raw)
    setAppHistory(next)
    saveSearchHistory(deviceId, next, APP_SEARCH_HISTORY_KEY)
  }

  const pickApp = (name: string, query = appQuery): void => {
    setPackageName(name)
    if (query.trim()) rememberAppQuery(query)
    setAppQuery('')
    setAppOpen(false)
  }

  useEffect(() => {
    return () => { void appSqliteAPI.clearSnapshot(snapshotDir) }
  }, [snapshotDir])

  const pullSnapshot = async (): Promise<void> => {
    if (!selectedDevice || !packageName) return
    const seq = ++pullSeq.current
    setPulling(true)
    setError('')
    setWarning('')
    try {
      if (snapshotDir) await appSqliteAPI.clearSnapshot(snapshotDir)
      const snap = await appSqliteAPI.pullSnapshot(selectedDevice.connectKey, devicePlatform(selectedDevice.platform), packageName)
      if (seq !== pullSeq.current) {
        await appSqliteAPI.clearSnapshot(snap.dir)
        return
      }
      setSnapshotDir(snap.dir)
      setFiles(snap.files)
      setPulledAt(snap.pulled)
      setWarning(snap.warning || '')
      setDbPath('')
      setTables([])
      setTable('')
      setResult({ columns: [], rows: [] })
      setFormattedCells(new Set())
      if (snap.files[0]) await openDb(snap.files[0].path)
    } catch (err) {
      if (seq !== pullSeq.current) return
      const message = err instanceof Error ? err.message : '拉取快照失败'
      setFiles([])
      setDbPath('')
      setTables([])
      setTable('')
      setResult({ columns: [], rows: [] })
      setWarning('')
      if (message.includes('已停止拉取')) {
        setWarning('已停止拉取')
        return
      }
      toast.error(message)
    } finally {
      if (seq === pullSeq.current) setPulling(false)
    }
  }

  const stopPull = async (): Promise<void> => {
    pullSeq.current += 1
    setPulling(false)
    setWarning('正在停止拉取…')
    try {
      await appSqliteAPI.stopPull()
    } catch {
      // 后端停不掉时，前端也先恢复可点
    }
    setWarning('已停止拉取')
  }

  const openDb = async (path: string): Promise<void> => {
    setDbPath(path)
    setError('')
    try {
      const names = await appSqliteAPI.listTables(path)
      setTables(names)
      if (names[0]) await openTable(path, names[0])
      else {
        setTable('')
        setResult({ columns: [], rows: [] })
      }
    } catch (err) {
      setTables([])
      setError(err instanceof Error ? err.message : '打开数据库失败')
    }
  }

  const openTable = async (path: string, name: string): Promise<void> => {
    setTable(name)
    setSqlText(`SELECT * FROM "${name.replace(/"/g, '')}" LIMIT 100`)
    try {
      setResult(await appSqliteAPI.queryTable(path, name))
      setFormattedCells(new Set())
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取表失败')
    }
  }

  const runSql = async (): Promise<void> => {
    if (!dbPath) {
      setError('先拉取快照并选择一个库。')
      return
    }
    try {
      setResult(await appSqliteAPI.query(dbPath, sqlText))
      setFormattedCells(new Set())
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : '查询失败')
    }
  }

  const exportCsv = (): void => {
    if (!result.columns.length) {
      setError('先打开一张表再导出。')
      return
    }
    const lines = [result.columns.join(','), ...result.rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${table || 'query'}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const toggleJsonCell = (id: string): void => {
    setFormattedCells((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const copyCell = async (text: string, id: string): Promise<void> => {
    if (!(await copyTextToClipboard(text))) {
      toast.error('复制失败')
      return
    }
    setCopiedCell(id)
    window.setTimeout(() => setCopiedCell((cur) => (cur === id ? '' : cur)), 1500)
    if (!selectedDevice) {
      toast.success('已复制到电脑')
      return
    }
    const phone = await mirrorInputAPI.setClipboard(selectedDevice.connectKey, text, false)
    if (phone.success) toast.success('已复制，并写入手机剪贴板')
    else toast.success(`已复制到电脑。手机剪贴板未写入：${phone.error || '失败'}`)
  }

  if (!selectedDevice) {
    if (embedded) return <></>
    return (
      <div className="p-6 h-full flex flex-col">
        <div className="mb-6">
          <h1 className="text-2xl font-bold flex items-center gap-3">
            <Database className="h-6 w-6 text-primary" />
            应用数据库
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
    <div className={embedded ? 'h-full flex flex-col min-h-0' : 'p-6 h-full flex flex-col'}>
      {embedded ? null : (
      <div className="mb-3 flex items-center justify-between flex-shrink-0">
          <h1 className="text-2xl font-bold flex items-center gap-3">
            <Database className="h-6 w-6 text-primary" />
            应用数据库
            <WindowToggleButton />
            <HelpToggleButton />
          </h1>
      </div>
      )}
      <div className="mb-2 flex items-center gap-2 flex-shrink-0">
        <div ref={appBoxRef} className="relative w-[360px]">
          <div className="flex h-9 items-center gap-1 rounded-md border border-input bg-background px-2">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <input
              value={appOpen ? appQuery : (selectedApp ? appLabel(selectedApp) : appQuery)}
              placeholder={loadingApps ? '正在读取应用…' : '搜索应用名或包名'}
              disabled={loadingApps || pulling}
              onFocus={() => {
                setAppOpen(true)
                setAppQuery('')
              }}
              onChange={(e) => {
                setAppQuery(e.target.value)
                setAppOpen(true)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (appQuery.trim()) rememberAppQuery(appQuery)
                  if (filteredApps[0]) pickApp(filteredApps[0].packageName, appQuery)
                } else if (e.key === 'Escape') {
                  setAppOpen(false)
                }
              }}
              className="min-w-0 flex-1 truncate border-0 bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground"
            />
            {appQuery ? (
              <button data-button-id="sql-clear-app-search" data-button-label="清除应用搜索" type="button" className="rounded p-0.5 text-muted-foreground" onClick={() => setAppQuery('')}>
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          {appOpen ? (
            <div className="absolute top-full left-0 right-0 z-50 mt-1 max-h-64 overflow-y-auto rounded-md border border-border bg-popover shadow-lg" onMouseDown={(e) => e.preventDefault()}>
              {appHistory.length > 0 && !appQuery.trim() ? (
                <div className="border-b border-border p-1">
                  {appHistory.map((item) => (
                    <div key={item} className="flex items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-accent">
                      <Clock className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <button
                        type="button"
                        data-button-id="sql-app-search-history"
                        data-button-label="使用搜索历史"
                        className="min-w-0 flex-1 truncate text-left font-mono text-xs"
                        onClick={() => {
                          setAppQuery(item)
                          rememberAppQuery(item)
                        }}
                      >
                        {item}
                      </button>
                      <button data-button-id="sql-delete-app-search-history" data-button-label="删除此搜索记录" type="button" className="inline-flex h-3.5 w-3.5 items-center justify-center rounded text-muted-foreground/40 hover:text-destructive" title="删除此搜索记录" aria-label={`删除搜索记录 ${item}`} onClick={() => {
                        const next = appHistory.filter((row) => row !== item)
                        setAppHistory(next)
                        saveSearchHistory(deviceId, next, APP_SEARCH_HISTORY_KEY)
                      }}>
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="p-1">
                {filteredApps.length === 0 ? (
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">没有匹配的应用</p>
                ) : filteredApps.map((app) => (
                  <button
                    key={app.packageName}
                    type="button"
                    data-button-id="sql-pick-app"
                    data-button-label="选择应用"
                    className={`flex w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent ${packageName === app.packageName ? 'bg-primary/10 text-primary' : ''}`}
                    onClick={() => pickApp(app.packageName)}
                  >
                    {appLabel(app)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <Button data-button-id="sql-refresh-apps" data-button-label="刷新应用" variant="outline" size="sm" onClick={() => void loadApps()} disabled={loadingApps} className="gap-2">
          <RefreshCw className={`h-4 w-4 ${loadingApps ? 'animate-spin' : ''}`} />
          刷新应用
        </Button>
        {pulling ? (
          <Button data-button-id="sql-stop-pull" data-button-label="停止拉取" variant="destructive" size="sm" onClick={() => void stopPull()} className="gap-2">
            <X className="h-4 w-4" />
            停止拉取
          </Button>
        ) : (
          <Button data-button-id="sql-pull-snapshot" data-button-label="拉取快照" size="sm" onClick={() => void pullSnapshot()} disabled={!packageName} className="gap-2">
            <RefreshCw className="h-4 w-4" />
            拉取快照
          </Button>
        )}
        {pulling ? <span className="text-sm font-medium text-foreground">正在拉取快照…</span> : null}
        {pulledAt && !pulling ? <span className="text-xs text-muted-foreground">快照 {pulledAt} · 只读</span> : null}
      </div>
      {warning ? (
        <div className="mb-2 text-sm font-medium text-amber-700 dark:text-amber-300">
          {warning}
        </div>
      ) : null}
      {error ? (
        <div className="mb-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
          {error}
        </div>
      ) : null}
      <CollapsibleSplitPane
        className="flex-1"
        defaultLeftPercent={24}
        storageWidthKey="app-sql-split-width"
        storageCollapsedKey="app-sql-split-collapsed"
        leftExpandTitle="展开数据库列表"
        rightExpandTitle="展开数据面板"
        separatorLabel="拖动调整数据库列表与数据面板大小"
        left={(controls) => (
          <Card className="h-full flex flex-col overflow-hidden">
            <div className="flex h-8 shrink-0 items-center justify-between border-b px-2">
              <span className="text-xs font-medium text-muted-foreground">数据库</span>
              <Button data-button-id="sql-collapse-db-list" data-button-label="折叠数据库列表" type="button" variant="ghost" size="icon" className="h-7 w-7" title="折叠数据库列表" aria-label="折叠数据库列表" onClick={controls.collapseLeft}>
                <PanelLeftClose className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="flex-1 overflow-auto p-2">
              {files.length === 0 ? (
                <p className="p-3 text-sm font-medium text-foreground">{warning || '选择 Debug 应用后点「拉取快照」'}</p>
              ) : files.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  data-button-id="sql-open-db"
                  data-button-label="打开数据库"
                  className={`mb-1 w-full rounded px-2 py-1.5 text-left text-xs ${dbPath === file.path ? 'bg-primary/10 text-primary' : 'hover:bg-muted'}`}
                  onClick={() => void openDb(file.path)}
                >
                  <div className="font-medium truncate">{file.name}</div>
                  <div className="text-muted-foreground">{formatSize(file.size)}{file.wal ? ' · WAL' : ''}</div>
                </button>
              ))}
            </div>
          </Card>
        )}
        right={(controls) => (
        <Card className="h-full min-h-0 flex flex-col overflow-hidden">
          <div className="flex items-center gap-1 border-b p-2">
            <div className="flex min-w-0 flex-1 flex-wrap gap-1">
              {tables.map((name) => (
                <Button key={name} data-button-id="sql-open-table" data-button-label="打开表" size="sm" variant={table === name ? 'default' : 'outline'} onClick={() => dbPath && void openTable(dbPath, name)}>
                  {name}
                </Button>
              ))}
            </div>
            <Button data-button-id="sql-collapse-data" data-button-label="折叠数据面板" type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" title="折叠数据面板" aria-label="折叠数据面板" onClick={controls.collapseRight}>
              <PanelRightClose className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="flex-1 min-h-0 overflow-auto">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  {result.columns.map((col) => (
                    <th key={col} className="border-b px-2 py-1 text-left font-medium">{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((cell, j) => {
                      const id = `${i}:${j}`
                      const pretty = formatCacheJsonValue(cell)
                      const showingJson = Boolean(pretty && formattedCells.has(id))
                      return (
                        <td key={j} className={`group relative border-b px-2 py-1 align-top ${showingJson ? 'max-w-[420px]' : 'max-w-[240px]'}`}>
                          {showingJson ? (
                            <pre
                              className="max-h-56 overflow-auto whitespace-pre-wrap break-all pr-6 font-mono text-xs cursor-pointer hover:text-primary"
                              title="点击收起格式化"
                              onClick={() => toggleJsonCell(id)}
                            >
                              {pretty}
                            </pre>
                          ) : (
                            <span
                              className={`block truncate pr-6 ${pretty ? 'cursor-pointer hover:text-primary' : ''}`}
                              title={pretty ? '点击格式化 JSON' : cell}
                              onClick={pretty ? () => toggleJsonCell(id) : undefined}
                            >
                              {cell}
                            </span>
                          )}
                          <button
                            type="button"
                            data-button-id="sql-copy-cell"
                            data-button-label="复制单元格"
                            title="复制并写入手机剪贴板"
                            aria-label="复制单元格"
                            className="absolute right-1 top-1 rounded p-0.5 text-muted-foreground opacity-0 hover:text-primary group-hover:opacity-100"
                            onClick={(e) => {
                              e.stopPropagation()
                              void copyCell(cell, id)
                            }}
                          >
                            {copiedCell === id ? <Check className="h-3 w-3 text-green-700 dark:text-green-400" /> : <Copy className="h-3 w-3" />}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex gap-2 border-t p-2">
            <Input value={sqlText} onChange={(e) => setSqlText(e.target.value)} className="font-mono text-xs" />
            <Button data-button-id="sql-run-query" data-button-label="执行查询" size="sm" variant="outline" onClick={() => void runSql()}>执行查询</Button>
            <Button data-button-id="sql-export-csv" data-button-label="导出 CSV" size="sm" variant="outline" onClick={exportCsv}>导出 CSV</Button>
          </div>
        </Card>
        )}
      />
    </div>
  )
}
