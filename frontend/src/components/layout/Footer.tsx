import React, { useEffect, useState } from 'react'
import { FileText, HelpCircle, Circle, Palette } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { HelpDialog } from '@/components/dialogs/HelpDialog'
import { ChangelogDialog } from '@/components/dialogs/ChangelogDialog'
import { useDeviceStore } from '@/store/deviceStore'
import {
  ACCENT_LABELS,
  ACCENT_SWATCH,
  APP_ACCENTS,
  APP_MODES,
  MODE_LABELS,
  parseAppAccent,
  parseAppMode
} from '@/lib/theme'
import { useThemeStore } from '@/store/themeStore'
import { CLIPBOARD_AUTO_EVENT, loadClipboardAuto, saveClipboardAuto } from '@/lib/clipboard-sync'
import * as App from '../../../bindings/Hadice/backend/appservice'

interface FooterProps {
  hasUpdate?: boolean
  latestVersion?: string
  onOpenUpdate?: () => void
}

/**
 * 底部状态栏组件
 * 显示连接状态、设备信息、应用版本、日志和帮助入口
 */
export function Footer({ hasUpdate = false, latestVersion = '', onOpenUpdate }: FooterProps): React.JSX.Element {
  const [helpOpen, setHelpOpen] = useState(false)
  const [changelogOpen, setChangelogOpen] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  const [clipboardAuto, setClipboardAuto] = useState(loadClipboardAuto)
  const { selectedDevice, devices } = useDeviceStore()
  const mode = useThemeStore((s) => s.mode)
  const accent = useThemeStore((s) => s.accent)
  const setMode = useThemeStore((s) => s.setMode)
  const setAccent = useThemeStore((s) => s.setAccent)

  useEffect(() => {
    App.GetAppVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion(''))
  }, [])

  useEffect(() => {
    const sync = (): void => setClipboardAuto(loadClipboardAuto())
    window.addEventListener(CLIPBOARD_AUTO_EVENT, sync)
    return () => window.removeEventListener(CLIPBOARD_AUTO_EVENT, sync)
  }, [])

  // 计算连接状态
  const connectedCount = devices.filter((d) => d.status === 'Connected').length
  const isConnected = connectedCount > 0

  return (
    <>
      <footer data-track-menu="footer" className="h-8 border-t border-border bg-surface-subtle px-4 flex items-center justify-between text-xs text-muted-foreground">
        {/* 左侧状态信息 */}
        <div className="flex items-center gap-3">
          {/* 连接状态 */}
          <div className="flex items-center gap-1.5">
            <Circle
              className={`h-2 w-2 ${
                isConnected
                  ? 'fill-green-600 text-green-600 dark:fill-green-500 dark:text-green-500'
                  : 'fill-red-600 text-red-600 dark:fill-red-500 dark:text-red-500'
              }`}
            />
            <span>{isConnected ? `已连接 (${connectedCount})` : '未连接'}</span>
          </div>

          <Separator orientation="vertical" className="h-3" />

          {/* 设备信息 */}
          <span>
            设备:{' '}
            {selectedDevice
              ? selectedDevice.productName || selectedDevice.model || selectedDevice.connectKey
              : '无'}
            {selectedDevice && (
              <span
                className={`ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-xs leading-none align-middle -translate-y-[1px] ${
                  selectedDevice.platform === 'harmonyos'
                    ? 'bg-blue-600/15 text-blue-700 dark:bg-blue-500/20 dark:text-blue-400'
                    : 'bg-green-700/15 text-green-700 dark:bg-green-500/20 dark:text-green-400'
                }`}
              >
                {selectedDevice.platform === 'harmonyos' ? '鸿蒙' : '安卓'}
              </span>
            )}
          </span>

          {selectedDevice ? (
            <>
              <Separator orientation="vertical" className="h-3" />
              <label
                className={`inline-flex items-center gap-1 ${selectedDevice.platform === 'android' ? '' : 'pointer-events-none cursor-not-allowed opacity-50'}`}
                title={selectedDevice.platform === 'android' ? '安卓设备连接后自动双向同步剪贴板' : '当前设备不支持剪贴板同步'}
              >
                <input
                  type="checkbox"
                  checked={clipboardAuto}
                  disabled={selectedDevice.platform !== 'android'}
                  onChange={(e) => {
                    if (selectedDevice.platform !== 'android') return
                    const on = e.target.checked
                    setClipboardAuto(on)
                    saveClipboardAuto(on)
                  }}
                />
                剪贴板同步
              </label>
            </>
          ) : null}

          <Separator orientation="vertical" className="h-3" />
          <span className="inline-flex items-center gap-1.5">
            <button
              data-button-id="open-changelog"
              data-button-label="更新日志"
              type="button"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-border bg-background/70 px-1.5 py-0.5 text-foreground hover:border-primary/50 hover:bg-muted/70"
              title={hasUpdate ? `发现新版本 v${latestVersion}，点击查看更新日志` : '查看更新日志'}
              onClick={() => setChangelogOpen(true)}
            >
              {appVersion ? <span className="font-mono underline decoration-dotted underline-offset-2">v{appVersion}</span> : null}
              <span className="underline decoration-dotted underline-offset-2">更新日志</span>
            </button>
            {hasUpdate ? (
              <button
                data-button-id="open-update"
                data-button-label="发现新版本"
                type="button"
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-destructive px-1.5 py-0.5 text-[10px] font-semibold leading-none text-destructive-foreground hover:bg-destructive/90"
                title={latestVersion ? `发现新版本 v${latestVersion}` : '发现新版本'}
                aria-label={latestVersion ? `发现新版本 v${latestVersion}` : '发现新版本'}
                onClick={() => onOpenUpdate?.()}
              >
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-destructive-foreground" />
                新版本
              </button>
            ) : null}
          </span>
        </div>

        {/* 右侧操作按钮 */}
        <div className="flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                data-button-id="open-theme-menu"
                data-button-label="切换主题"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs gap-1"
                title="切换主题"
                aria-label={`当前主题 ${MODE_LABELS[mode]} / ${ACCENT_LABELS[accent]}，点击切换`}
              >
                <Palette className="h-3 w-3" />
                <span>
                  {MODE_LABELS[mode]} · {ACCENT_LABELS[accent]}
                </span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[8.5rem]" data-track-menu="footer">
              <DropdownMenuLabel className="text-xs text-muted-foreground">亮暗</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={mode}
                onValueChange={(value) => setMode(parseAppMode(value))}
              >
                {APP_MODES.map((id) => (
                  <DropdownMenuRadioItem
                    key={id}
                    value={id}
                    className="text-xs"
                    data-button-id={`switch-mode-${id}`}
                    data-button-label={MODE_LABELS[id]}
                  >
                    {MODE_LABELS[id]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">主题色</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={accent}
                onValueChange={(value) => setAccent(parseAppAccent(value))}
              >
                {APP_ACCENTS.map((id) => (
                  <DropdownMenuRadioItem
                    key={id}
                    value={id}
                    className="text-xs gap-2"
                    data-button-id={`switch-accent-${id}`}
                    data-button-label={ACCENT_LABELS[id]}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: ACCENT_SWATCH[id] }}
                    />
                    {ACCENT_LABELS[id]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button data-button-id="open-logs" data-button-label="日志"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs gap-1"
            onClick={async () => {
              try {
                const logFilePath = await window.hdc.getLogFilePath()
                const result = await window.hdc.openLogFile(logFilePath)
                if (!result.success && result.error) {
                  console.error('[Footer] Failed to open log file:', result.error)
                }
              } catch (error) {
                console.error('[Footer] Error opening log file:', error)
              }
            }}
          >
            <FileText className="h-3 w-3" />
            <span>日志</span>
          </Button>
          <Button data-button-id="open-help" data-button-label="帮助"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs gap-1"
            onClick={() => setHelpOpen(true)}
          >
            <HelpCircle className="h-3 w-3" />
            <span>帮助</span>
          </Button>
        </div>
      </footer>

      <ChangelogDialog open={changelogOpen} onOpenChange={setChangelogOpen} currentVersion={appVersion} />
      <HelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </>
  )
}
