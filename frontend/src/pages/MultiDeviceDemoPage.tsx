import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, MonitorPlay, Play, RefreshCw, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { WindowToggleButton } from '@/components/layout/WindowToggleButton'
import { HelpToggleButton } from '@/components/layout/HelpToggleButton'
import { NoDeviceState } from '@/components/layout/NoDeviceState'
import { useDeviceStore } from '@/store/deviceStore'
import { useScreenMirror } from '@/pages/ScreenMirrorScreenshotPage/hooks/useScreenMirror'
import { useTouchEvents } from '@/pages/ScreenMirrorScreenshotPage/hooks/useTouchEvents'
import { createCoordinateConverter } from '@/pages/ScreenMirrorScreenshotPage/utils/coordinates'
import { ScreenMirrorView } from '@/pages/ScreenMirrorScreenshotPage/components/ScreenMirrorView'
import { ControlButtons } from '@/pages/ScreenMirrorScreenshotPage/components/ControlButtons'
import {
  MAX_DEMO_DEVICES,
  pruneDemoDeviceKeys,
  toggleDemoDeviceKeys,
} from '@/lib/multi-device-demo'
import type { Device } from '@/types/hdc'

const DEMO_QUALITY = '0.9' as const

function deviceLabel(device: Device): string {
  if (device.productName) {
    return device.model ? `${device.productName} (${device.model})` : device.productName
  }
  return device.model || device.connectKey
}

function DemoTile({
  device,
  demoActive,
}: {
  device: Device
  demoActive: boolean
}): React.JSX.Element {
  const mirrorDevice = useMemo(
    () => ({ connectKey: device.connectKey, platform: device.platform }),
    [device.connectKey, device.platform],
  )
  const {
    isStreaming,
    isStreamingLoading,
    streamError,
    displaySize,
    isH264,
    imgRef,
    canvasRef,
    handleStartStreaming,
    handleStopStreaming,
    handleControlAction,
  } = useScreenMirror(mirrorDevice, DEMO_QUALITY)

  const isAndroid = device.platform === 'android'
  const [rotationQuarterTurns, setRotationQuarterTurns] = useState(0)
  const convertToDeviceCoordinates = useMemo(
    () =>
      createCoordinateConverter(
        isAndroid || isH264 ? canvasRef : imgRef,
        isAndroid ? null : displaySize,
        rotationQuarterTurns,
      ),
    [isAndroid, isH264, canvasRef, imgRef, displaySize, rotationQuarterTurns],
  )
  const {
    handleImageClick,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleMouseLeave,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
    handleWheel,
  } = useTouchEvents(mirrorDevice, isStreaming, convertToDeviceCoordinates)

  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null)
  const [availableSize, setAvailableSize] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    if (!stageEl) return
    const update = () => {
      const bounds = stageEl.getBoundingClientRect()
      // ponytail: 布局未完成时宽高为 0，等真实尺寸再交给 ScreenMirrorView
      if (bounds.width <= 0 || bounds.height <= 0) return
      setAvailableSize({ width: bounds.width, height: bounds.height })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(stageEl)
    return () => observer.disconnect()
  }, [stageEl])

  useEffect(() => {
    if (!demoActive) return
    void handleStartStreaming()
    return () => {
      void handleStopStreaming()
    }
  }, [demoActive, handleStartStreaming, handleStopStreaming])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-border px-2 py-1.5">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{deviceLabel(device)}</p>
          <p className="truncate text-xs text-muted-foreground">
            {isAndroid ? 'Android' : 'HarmonyOS'} · {device.connectKey}
          </p>
        </div>
        {!isStreaming ? (
          <Button data-button-id="start-mirror" data-button-label="投屏"
            size="sm"
            onClick={() => void handleStartStreaming()}
            disabled={isStreamingLoading}
            className="gap-1"
          >
            <Play className="h-3.5 w-3.5" />
            {isStreamingLoading ? '连接中' : '投屏'}
          </Button>
        ) : (
          <Button data-button-id="stop-mirror" data-button-label="停止"
            size="sm"
            variant="destructive"
            onClick={() => void handleStopStreaming()}
            disabled={isStreamingLoading}
            className="gap-1"
          >
            <Square className="h-3.5 w-3.5" />
            {isStreamingLoading ? '停止中' : '停止'}
          </Button>
        )}
      </div>
      {streamError && (
        <div className="flex-shrink-0 px-2 py-1 text-xs text-destructive">{streamError}</div>
      )}
      {/* ponytail: 格子高度必须先锁死，再量 availableSize；items-start 会让舞台跟着画面撑高，底部被 overflow 裁掉 */}
      <div className="flex min-h-0 flex-1 gap-1 overflow-hidden p-1">
        <div
          ref={setStageEl}
          className="flex h-full min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden"
        >
          <ScreenMirrorView
            isStreaming={isStreaming}
            isAndroid={isAndroid}
            isH264={isH264}
            displaySize={displaySize}
            availableSize={availableSize}
            rotationQuarterTurns={rotationQuarterTurns}
            imgRef={imgRef}
            canvasRef={canvasRef}
            onImageClick={handleImageClick}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseLeave}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchCancel}
            onWheel={handleWheel}
          />
        </div>
        <ControlButtons
          isStreaming={isStreaming}
          onAction={handleControlAction}
          onRotate={() => setRotationQuarterTurns((turns) => (turns + 1) % 4)}
        />
      </div>
    </div>
  )
}

/**
 * 多机演示：最多 3 台混投，每格独立点击/拖动/滚轮
 */
export function MultiDeviceDemoPage(): React.JSX.Element {
  const devices = useDeviceStore((s) => s.devices)
  const isRefreshing = useDeviceStore((s) => s.isRefreshing)
  const refreshDevices = useDeviceStore((s) => s.refreshDevices)
  const connected = useMemo(
    () => devices.filter((d) => d.status === 'Connected'),
    [devices],
  )
  const handleRefreshDevices = useCallback(() => {
    if (isRefreshing) return
    void refreshDevices()
  }, [isRefreshing, refreshDevices])
  const refreshButton = (
    <Button data-button-id="refresh-devices" data-button-label="刷新设备"
      variant="outline"
      size="icon"
      onClick={handleRefreshDevices}
      disabled={isRefreshing}
      className="h-7 w-7"
      title="刷新设备"
      aria-label="刷新设备"
    >
      <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
    </Button>
  )
  const connectedKeys = useMemo(() => connected.map((d) => d.connectKey), [connected])
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const didPrefillRef = useRef(false)
  const [demoActive, setDemoActive] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(true)

  useEffect(() => {
    setSelectedKeys((prev) => {
      const pruned = pruneDemoDeviceKeys(prev, connectedKeys)
      if (!didPrefillRef.current && connectedKeys.length > 0) {
        didPrefillRef.current = true
        // ponytail: 首次进入预勾最多 3 台已连接设备，省一次手动勾选
        return pruned.length > 0 ? pruned : connectedKeys.slice(0, MAX_DEMO_DEVICES)
      }
      return pruned
    })
  }, [connectedKeys])

  const selectedDevices = useMemo(
    () =>
      selectedKeys
        .map((key) => connected.find((d) => d.connectKey === key))
        .filter((d): d is Device => Boolean(d)),
    [selectedKeys, connected],
  )

  const onToggle = useCallback((key: string) => {
    setSelectedKeys((prev) => toggleDemoDeviceKeys(prev, key))
  }, [])

  useEffect(() => {
    if (selectedDevices.length === 0) setDemoActive(false)
  }, [selectedDevices.length])

  if (connected.length === 0) {
    return (
      <div className="flex h-full flex-col p-6">
        <h1 className="mb-6 flex items-center gap-3 text-2xl font-bold">
          <MonitorPlay className="h-6 w-6 text-primary" />
          多机演示
          <WindowToggleButton />
          <HelpToggleButton />
        </h1>
        <div className="mb-4 flex justify-end">{refreshButton}</div>
        <div className="flex flex-1 items-center justify-center">
          <NoDeviceState />
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden p-2">
      <div className="mb-2 flex flex-shrink-0 flex-wrap items-center justify-between gap-2">
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <MonitorPlay className="h-6 w-6 text-primary" />
          多机演示
          <WindowToggleButton />
          <HelpToggleButton />
        </h1>
        <div className="flex items-center gap-2">
          <p className="text-xs text-muted-foreground">
            已选 {selectedKeys.length}/{MAX_DEMO_DEVICES} · 鸿蒙/安卓可混投，每台可点
          </p>
          {refreshButton}
          <Button data-button-id={pickerOpen ? 'collapse-devices' : 'expand-devices'} data-button-label={pickerOpen ? '收起设备' : '展开设备'}
            variant="outline"
            size="sm"
            onClick={() => setPickerOpen((open) => !open)}
            className="gap-1"
          >
            {pickerOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {pickerOpen ? '收起设备' : '展开设备'}
          </Button>
          {!demoActive ? (
            <Button data-button-id="start-demo" data-button-label="开始演示"
              onClick={() => setDemoActive(true)}
              disabled={selectedDevices.length === 0}
              className="gap-2"
            >
              <Play className="h-4 w-4" />
              开始演示
            </Button>
          ) : (
            <Button data-button-id="stop-demo" data-button-label="结束演示" variant="destructive" onClick={() => setDemoActive(false)} className="gap-2">
              <Square className="h-4 w-4" />
              结束演示
            </Button>
          )}
        </div>
      </div>

      {pickerOpen && (
        <div className="mb-2 flex flex-shrink-0 flex-wrap gap-2">
          {connected.map((device) => {
            const checked = selectedKeys.includes(device.connectKey)
            const locked = !checked && selectedKeys.length >= MAX_DEMO_DEVICES
            return (
              <label
                key={device.connectKey}
                className={`flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1 text-sm ${
                  checked ? 'border-primary bg-primary/5' : 'border-border'
                } ${locked ? 'cursor-not-allowed opacity-50' : ''}`}
              >
                <Checkbox
                  checked={checked}
                  disabled={locked}
                  onCheckedChange={() => onToggle(device.connectKey)}
                />
                <span className="max-w-[180px] truncate">{deviceLabel(device)}</span>
                <span className="text-xs text-muted-foreground">
                  {device.platform === 'android' ? 'Android' : 'HarmonyOS'}
                </span>
              </label>
            )
          })}
        </div>
      )}

      {selectedDevices.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          请勾选最多 {MAX_DEMO_DEVICES} 台设备开始演示
        </div>
      ) : (
        <div
          className="grid min-h-0 flex-1 gap-2 overflow-hidden"
          style={{
            gridTemplateColumns: `repeat(${selectedDevices.length}, minmax(0, 1fr))`,
            gridTemplateRows: 'minmax(0, 1fr)',
          }}
        >
          {selectedDevices.map((device) => (
            <DemoTile key={device.connectKey} device={device} demoActive={demoActive} />
          ))}
        </div>
      )}
    </div>
  )
}
