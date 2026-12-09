import React, { useEffect, useState } from 'react'
import { FileText, HelpCircle, Circle, Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { HelpDialog } from '@/components/dialogs/HelpDialog'
import { useDeviceStore } from '@/store/deviceStore'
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
  const theme = useThemeStore((s) => s.theme)
  const toggleTheme = useThemeStore((s) => s.toggleTheme)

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
      <footer className="h-8 border-t border-border bg-surface-subtle px-4 flex items-center justify-between text-xs text-muted-foreground">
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
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs gap-1"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换到亮色' : '切换到暗黑'}
            aria-label={theme === 'dark' ? '切换到亮色' : '切换到暗黑'}
          >
            {theme === 'dark' ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}
            <span>{theme === 'dark' ? '亮色' : '暗黑'}</span>
          </Button>
          <Button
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
          <Button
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
