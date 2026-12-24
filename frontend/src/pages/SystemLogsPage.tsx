import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import {
  FileText,
  Pause,
  Play,
  Trash2,
  Download,
  ChevronDown
} from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useDeviceStore } from '@/store/deviceStore'
import { useAppCacheStore } from '@/store/appCacheStore'
import { useLogViewStore } from '@/store/logViewStore'
import { useLogSelectedAppsStore } from '@/store/logSelectedAppsStore'
import {
  hydrateLogApps,
  refreshLogAppsPids,
} from '@/lib/log-selected-apps'
import { AppMultiSelect } from '@/components/app/AppMultiSelect'
import { LogViewToggle } from '@/components/log/LogViewToggle'
import { LogListView } from '@/components/log/LogListView'
import { SuppressionRuleManager } from '@/components/log/SuppressionRuleManager'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { isHdcAvailable, isAndroidDevice } from '@/lib/hdc'
import { WindowToggleButton } from '@/components/layout/WindowToggleButton'
import { HelpToggleButton } from '@/components/layout/HelpToggleButton'
import { NoDeviceState } from '@/components/layout/NoDeviceState'
import { cn } from '@/lib/utils'
import type { LogcatLogLevel } from '@/lib/hdc-api/hilog'
import { deviceAPI } from '@/lib/hdc-api/device'
import { captureEvent } from '@/lib/posthog'
import { useLogStream } from '@/hooks/useLogStream'
import { MONO_FONT_FAMILY } from '@/lib/utils'
import { getTerminalTheme } from '@/lib/theme'
import { useThemeStore } from '@/store/themeStore'
import { usePageContext } from '@/contexts/PageContext'
import { usePanelStore } from '@/store/panelStore'
import { shouldStopLogStreamOnUnmount } from '@/lib/log-stream-ownership'
import { isTerminalHostReady } from '@/lib/terminal-ready'

type HarmonyLogLevel = 'D' | 'I' | 'W' | 'E' | 'F'

// ── LogLevelMultiSelect ──────────────────────────────────────────────────────

interface LogLevelMultiSelectProps {
  selectedLevels: string[]
  onSelectedLevelsChange: (levels: string[]) => void
  platform: 'harmonyos' | 'android'
}

const LogLevelMultiSelect: React.FC<LogLevelMultiSelectProps> = ({
  selectedLevels,
  onSelectedLevelsChange,
  platform,
}) => {
  const [isOpen, setIsOpen] = useState(false)

  const harmonyLevels: { value: HarmonyLogLevel; label: string }[] = [
    { value: 'D', label: 'DEBUG' },
    { value: 'I', label: 'INFO' },
    { value: 'W', label: 'WARN' },
    { value: 'E', label: 'ERROR' },
    { value: 'F', label: 'FATAL' },
  ]

  const androidLevels: { value: LogcatLogLevel; label: string }[] = [
    { value: 'V', label: 'VERBOSE' },
    { value: 'D', label: 'DEBUG' },
    { value: 'I', label: 'INFO' },
    { value: 'W', label: 'WARN' },
    { value: 'E', label: 'ERROR' },
    { value: 'F', label: 'FATAL' },
  ]

  const allLevels = platform === 'android' ? androidLevels : harmonyLevels

  const handleLevelToggle = useCallback((level: string, checked: boolean) => {
    let newSelected: string[]
    if (checked) {
      newSelected = [...selectedLevels, level]
    } else {
      newSelected = selectedLevels.filter(l => l !== level)
    }
    onSelectedLevelsChange(newSelected)
  }, [selectedLevels, onSelectedLevelsChange])

  const displayText = selectedLevels.length === 0 ? '选择级别...' : selectedLevels.sort().join(',')
  const maxCount = platform === 'android' ? 6 : 5

  return (
    <div className="relative w-full">
      <Button data-button-id="select-log-levels" data-button-label="选择日志级别"
        variant="outline"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full justify-between h-9 px-3"
      >
        <span className={cn(selectedLevels.length === 0 && "text-muted-foreground")}>
          {displayText}
        </span>
        <ChevronDown
          className={cn('h-4 w-4 opacity-50 transition-transform', isOpen && 'rotate-180')}
        />
      </Button>

      {isOpen && (
        <div className="absolute top-full left-0 mt-1 bg-background border border-input rounded-md shadow-md z-50 min-w-[200px]">
          <ScrollArea className="h-48">
            <div className="p-1">
              {allLevels.map((level) => (
                <div
                  key={level.value}
                  className="flex items-center gap-2 p-2 hover:bg-accent rounded-sm cursor-pointer"
                  onClick={() =>
                    handleLevelToggle(level.value, !selectedLevels.includes(level.value))
                  }
                >
                  <Checkbox
                    checked={selectedLevels.includes(level.value)}
                    onCheckedChange={(checked) =>
                      handleLevelToggle(level.value, checked === true)
                    }
                    onClick={(e) => e.stopPropagation()}
                  />
                  <span className="text-sm">{level.label}</span>
                </div>
              ))}
            </div>
          </ScrollArea>

          <div className="p-2 border-t text-xs text-muted-foreground">
            已选 {selectedLevels.length}/{maxCount}
          </div>
        </div>
      )}

      {isOpen && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setIsOpen(false)}
        />
      )}
    </div>
  )
}

// ── SystemLogsPage ───────────────────────────────────────────────────────────

export function SystemLogsPage(): React.JSX.Element {
  const { selectedDevice } = useDeviceStore()
  const { appsArray, loadAppsIfNeeded } = useAppCacheStore()
  const viewMode = useLogViewStore((s) => s.viewMode)
  const pageCtx = usePageContext()
  const panelOpenForLogs = usePanelStore(
    (s) => s.panelOpenMap['system-logs'] ?? false
  )
  const stopBackendOnUnmount = shouldStopLogStreamOnUnmount({
    standalone: pageCtx?.standalone ?? false,
    panelOpenForLogs,
  })

  const platform = useMemo(() => {
    return selectedDevice?.platform === 'android' ? 'android' : 'harmonyos'
  }, [selectedDevice?.platform])

  // ── Filter state (managed by page) ─────────────────────────────────────────
  const levelFilter = useLogViewStore((s) => s.levelFilter)
  const tagFilter = useLogViewStore((s) => s.tagFilter)
  const [selectedApps, setSelectedApps] = useState<Array<{ packageName: string; appName: string; pid?: number }>>([])
  const keywordFilter = useLogViewStore((s) => s.keywordFilter)
  const useRegex = useLogViewStore((s) => s.useRegex)
  const [androidApps, setAndroidApps] = useState<Array<{ packageName: string; appName: string; pid?: number }>>([])
  const setFilters = useLogViewStore((s) => s.setFilters)
  const setAppsForDevice = useLogSelectedAppsStore((s) => s.setForDevice)
  const getAppsForDevice = useLogSelectedAppsStore((s) => s.getForDevice)

  // ── Terminal refs ──────────────────────────────────────────────────────────
  const terminalRef = useRef<HTMLDivElement>(null)
  const terminalInstanceRef = useRef<Terminal | null>(null)
  const mode = useThemeStore((s) => s.mode)

  // 级别走前端过滤（不重启 hilog）；PID 仍走后端（会重启流）
  const backendFilters = useMemo(() => {
    const pids = selectedApps
      .filter((app) => app.pid !== undefined && app.pid > 0)
      .map((app) => String(app.pid))
    return { pids }
  }, [selectedApps])

  const clientFilters = useMemo(
    () => ({
      levels: levelFilter,
      keywordFilter,
      useRegex,
      tagFilter,
    }),
    [levelFilter, keywordFilter, useRegex, tagFilter]
  )

  // ── useLogStream hook ──────────────────────────────────────────────────────
  const {
    isPaused,
    autoScroll,
    setAutoScroll,
    totalReceived,
    filteredEntries,
    stats,
    setTerminal,
    startStream,
    pause,
    resume,
    clearLogs,
  } = useLogStream({
    deviceKey: selectedDevice?.connectKey ?? null,
    platform,
    backendFilters,
    clientFilters,
    ringBufferCapacity: 100_000,
    stopBackendOnUnmount,
  })

  // ── Terminal initialization ────────────────────────────────────────────────
  // 独立窗首帧容器常为 0×0；此时 open 会导致空白，点「终端/列表」重建后才正常。
  // 等 clientWidth/Height > 0 再 open + fit。
  useEffect(() => {
    if (viewMode !== 'terminal') return

    let disposed = false
    let terminal: Terminal | null = null
    let fitAddon: FitAddon | null = null
    let resizeObserver: ResizeObserver | null = null
    const retryTimers: number[] = []

    const fitTerminal = () => {
      if (!fitAddon || !isTerminalHostReady(terminalRef.current)) return
      try {
        fitAddon.fit()
      } catch (error) {
        console.warn('[SystemLogs] Failed to fit terminal:', error)
      }
    }

    const mountTerminal = () => {
      if (disposed || terminal) return
      const host = terminalRef.current
      if (!isTerminalHostReady(host)) return

      terminal = new Terminal({
        theme: getTerminalTheme(useThemeStore.getState().mode),
        fontFamily: MONO_FONT_FAMILY,
        fontSize: 12,
        lineHeight: 1.25,
        cursorBlink: false,
        disableStdin: true,
        scrollback: 10000,
      })
      fitAddon = new FitAddon()
      terminal.loadAddon(fitAddon)
      terminal.open(host)
      terminalInstanceRef.current = terminal
      setTerminal(terminal)
      fitTerminal()
    }

    const onResize = () => {
      mountTerminal()
      fitTerminal()
    }

    window.addEventListener('resize', onResize)
    if (terminalRef.current) {
      resizeObserver = new ResizeObserver(onResize)
      resizeObserver.observe(terminalRef.current)
    }

    // 独立窗：布局晚于首帧，短重试几次
    mountTerminal()
    for (const ms of [50, 150, 400, 800]) {
      retryTimers.push(window.setTimeout(onResize, ms))
    }

    return () => {
      disposed = true
      window.removeEventListener('resize', onResize)
      resizeObserver?.disconnect()
      retryTimers.forEach((id) => window.clearTimeout(id))
      setTerminal(null)
      terminalInstanceRef.current = null
      terminal?.dispose()
    }
  }, [setTerminal, viewMode])

  useEffect(() => {
    if (terminalInstanceRef.current) {
      terminalInstanceRef.current.options.theme = getTerminalTheme(mode)
    }
  }, [mode])

  // ── Auto-start stream when device is connected ──────────────────────────────
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  // 切设备时恢复当前会话中该设备的应用选择。
  useEffect(() => {
    const key = selectedDevice?.connectKey
    if (!key) {
      setSelectedApps([])
      return
    }
    const catalog = platform === 'android' ? androidApps : appsArray
    setSelectedApps(hydrateLogApps(getAppsForDevice(key), catalog))
    // catalog 到达后由下面 refresh 补 PID；此处故意不依赖 catalog
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDevice?.connectKey])

  // 应用列表异步到达 / PID 变化：刷新已选应用的 pid（不改选择集）
  useEffect(() => {
    const catalog = platform === 'android' ? androidApps : appsArray
    setSelectedApps((prev) => refreshLogAppsPids(prev, catalog))
  }, [platform, androidApps, appsArray])

  // 设备变化必须重启流（含独立窗迟到的 device 继承）；勿因 isStreaming 短路
  useEffect(() => {
    if (!selectedDevice || !isHdcAvailable()) return
    if (selectedDevice.status && selectedDevice.status !== 'Connected') return

    const timer = setTimeout(() => {
      if (isMountedRef.current) {
        void startStream()
      }
    }, 200)

    return () => {
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDevice?.connectKey, selectedDevice?.platform, selectedDevice?.status])

  // ── Fit addon on view mode switch back to terminal ─────────────────────────
  useEffect(() => {
    if (viewMode === 'terminal' && terminalRef.current) {
      const timer = setTimeout(() => {
        try {
          // The fit addon is internal to the terminal init effect.
          // We trigger a resize event which the listener will handle.
          window.dispatchEvent(new Event('resize'))
        } catch (error) {
          console.error('[SystemLogs] Error fitting terminal:', error)
        }
      }, 100)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [viewMode])

  // ── Handle pause toggle ────────────────────────────────────────────────────
  const handlePauseToggle = useCallback(() => {
    if (isPaused) {
      resume()
    } else {
      pause()
    }
  }, [isPaused, pause, resume])

  // ── Handle clear ───────────────────────────────────────────────────────────
  const handleClear = useCallback(() => {
    captureEvent('hilog cleared', { platform })
    clearLogs()
  }, [platform, clearLogs])

  // ── Handle save ────────────────────────────────────────────────────────────
  const handleSave = useCallback(async () => {
    if (filteredEntries.length === 0 || !isHdcAvailable()) {
      return
    }

    try {
      const logText = filteredEntries.map((entry) => entry.raw).join('\n')
      const prefix = platform === 'android' ? 'logcat' : 'hilog'
      const defaultFileName = `${prefix}_${new Date().toISOString().replace(/[:.]/g, '-')}.txt`

      const result = await window.hdc.saveLogsToFile(logText, defaultFileName)

      if (result && result.success) {
        captureEvent('system logs saved', { log_count: filteredEntries.length, platform })
        console.log('[SystemLogs] Logs saved to:', result.filePath)
      } else if (result && result.error && result.error !== '用户取消') {
        console.error('[SystemLogs] Failed to save logs:', result.error)
      }
    } catch (error) {
      console.error('[SystemLogs] Failed to save logs:', error)
    }
  }, [filteredEntries, platform])

  // ── Load apps ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!selectedDevice || !isHdcAvailable()) return

    const loadApps = async () => {
      if (isAndroidDevice(selectedDevice.platform)) {
        try {
          const result = await deviceAPI.getAndroidAppList(selectedDevice.connectKey)
          const apps = result.apps.map(app => ({
            packageName: app.packageName,
            appName: app.appName || app.packageName,
            pid: app.pid || undefined
          }))
          setAndroidApps(apps)
        } catch (error) {
          console.error('[SystemLogs] Failed to load android apps:', error)
          setAndroidApps([])
        }
      } else {
        loadAppsIfNeeded(selectedDevice.connectKey).catch((error) => {
          console.error('[SystemLogs] Failed to load apps:', error)
        })
      }
    }

    loadApps()
  }, [selectedDevice?.connectKey, selectedDevice?.platform, loadAppsIfNeeded])

  // ── Display apps ───────────────────────────────────────────────────────────
  const displayApps = useMemo(() => {
    return platform === 'android' ? androidApps : appsArray
  }, [platform, androidApps, appsArray])

  const platformLabel = platform === 'android' ? 'Android Logcat' : '鸿蒙 Hilog'

  // ── No device selected ─────────────────────────────────────────────────────
  if (!selectedDevice) {
    return (
      <div className="p-6 h-full flex flex-col">
        <div className="mb-6">
          <h1 className="text-2xl font-bold flex items-center gap-3">
            <FileText className="h-6 w-6 text-primary" />
            系统日志
            <WindowToggleButton />
            <HelpToggleButton />
          </h1>
        </div>
        <div className="flex-1 flex items-center justify-center">
          <NoDeviceState />
        </div>
      </div>
    )
  }

  // ── Main render ────────────────────────────────────────────────────────────
  return (
    <div className="p-6 h-full flex flex-col">
      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <div className="mb-4 flex items-center justify-between flex-shrink-0">
        <h1 className="text-2xl font-bold flex items-center gap-3">
          <FileText className="h-6 w-6 text-primary" />
          系统日志
          <WindowToggleButton />
          <HelpToggleButton />
        </h1>
        <div className="flex items-center gap-2">
          <LogViewToggle />
          <Button data-button-id={isPaused ? 'resume' : 'pause'} data-button-label={isPaused ? '继续' : '暂停'}
            key={isPaused ? 'paused' : 'playing'}
            variant={isPaused ? 'default' : 'outline'}
            size="sm"
            onClick={handlePauseToggle}
            className="gap-2"
          >
            {isPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            {isPaused ? '继续' : '暂停'}
          </Button>
          <Button data-button-id="clear" data-button-label="清空" variant="outline" size="sm" onClick={handleClear} className="gap-2">
            <Trash2 className="h-4 w-4" />
            清空
          </Button>
          <Button data-button-id="auto-scroll" data-button-label="自动滚动"
            variant={autoScroll ? 'default' : 'outline'}
            size="sm"
            onClick={() => setAutoScroll(!autoScroll)}
          >
            自动滚动
          </Button>
        </div>
      </div>

      {/* ── Filter Toolbar ──────────────────────────────────────────────────── */}
      <Card className="p-2 mb-3 flex-shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 min-w-[140px] flex-1 max-w-[190px]">
            <span className="text-xs text-muted-foreground whitespace-nowrap">级别</span>
            <div className="flex-1 min-w-0">
              <LogLevelMultiSelect
                selectedLevels={levelFilter}
                onSelectedLevelsChange={(levels) => setFilters({ levelFilter: levels })}
                platform={platform}
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 min-w-[140px] flex-1 max-w-[200px]">
            <span className="text-xs text-muted-foreground whitespace-nowrap">Tag</span>
            <Input
              placeholder="tag1,tag2"
              value={tagFilter}
              onChange={(e) => setFilters({ tagFilter: e.target.value })}
              className="flex-1 min-w-0 font-mono"
            />
          </div>

          <div className="flex items-center gap-1.5 min-w-[160px] flex-1 max-w-[240px]">
            <span className="text-xs text-muted-foreground whitespace-nowrap">应用</span>
            <div className="flex-1 min-w-0">
              <AppMultiSelect
                selectedPackageNames={selectedApps.map((app) => app.packageName)}
                onSelectedAppsChange={(apps) => {
                  setSelectedApps(apps)
                  if (selectedDevice?.connectKey) {
                    setAppsForDevice(selectedDevice.connectKey, apps)
                  }
                }}
                maxCount={5}
                placeholder="选择应用..."
                apps={displayApps}
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-[1.4] min-w-[200px]">
            <span className="text-xs text-muted-foreground whitespace-nowrap">关键字</span>
            <div className="relative flex-1 min-w-0">
              <Input
                placeholder="搜索关键字..."
                value={keywordFilter}
                onChange={(e) => setFilters({ keywordFilter: e.target.value })}
                className="flex-1 min-w-0 pr-16"
              />
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                <Checkbox
                  id="useRegex"
                  checked={useRegex}
                  onCheckedChange={(checked) => setFilters({ useRegex: checked === true })}
                />
                <label
                  htmlFor="useRegex"
                  className="text-xs text-muted-foreground cursor-pointer select-none"
                >
                  正则
                </label>
              </div>
            </div>
          </div>

          <SuppressionRuleManager platform={platform} />

          <Button data-button-id="save-logs" data-button-label="保存日志" variant="outline" size="default" onClick={handleSave} className="gap-1.5">
            <Download className="h-3.5 w-3.5" />
            保存日志
          </Button>
        </div>
      </Card>

      {/* ── Log Display Area (Terminal or List) ──────────────────────────────── */}
      {viewMode === 'terminal' ? (
        <Card className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <div
            ref={terminalRef}
            className="flex-1 w-full h-full"
            style={{ minHeight: 0, minWidth: 0 }}
          />
        </Card>
      ) : (
        <Card className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <LogListView entries={filteredEntries} platform={platform} autoScroll={autoScroll} stats={stats} />
        </Card>
      )}
    </div>
  )
}
