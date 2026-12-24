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
import * as App from '../../../bindings/Hadice/backend/appservice'

/**
 * 底部状态栏组件
 * 显示连接状态、设备信息、应用版本、日志和帮助入口
 */
export function Footer(): React.JSX.Element {
  const [helpOpen, setHelpOpen] = useState(false)
  const [appVersion, setAppVersion] = useState('')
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

          {appVersion ? (
            <>
              <Separator orientation="vertical" className="h-3" />
              <span className="font-mono" title={`Hadice v${appVersion}`}>
                v{appVersion}
              </span>
            </>
          ) : null}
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

      {/* 帮助弹窗 */}
      <HelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </>
  )
}
