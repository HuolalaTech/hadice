import React, { RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MonitorSmartphone } from 'lucide-react'
import { Card } from '@/components/ui/card'

interface ScreenMirrorViewProps {
  isStreaming: boolean
  isAndroid: boolean
  isH264: boolean
  displaySize: { width: number; height: number } | null
  availableSize: { width: number; height: number } | null
  rotationQuarterTurns: number
  imgRef: RefObject<HTMLImageElement | null>
  canvasRef: RefObject<HTMLCanvasElement | null>
  onImageClick: (event: React.MouseEvent<HTMLImageElement>) => void
  onMouseDown: (event: React.MouseEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onMouseMove: (event: React.MouseEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onMouseUp: (event: React.MouseEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onMouseLeave: () => void
  onTouchStart: (event: React.TouchEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onTouchMove: (event: React.TouchEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onTouchEnd: (event: React.TouchEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onTouchCancel?: (event: React.TouchEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onWheel?: (event: React.WheelEvent<HTMLImageElement | HTMLCanvasElement>) => void
  keyboardActive?: boolean
  onMirrorKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void
  onMirrorCompositionStart?: () => void
  onMirrorCompositionEnd?: (event: React.CompositionEvent<HTMLDivElement>) => void
}

export function ScreenMirrorView({
  isStreaming,
  isAndroid,
  isH264,
  displaySize,
  availableSize,
  rotationQuarterTurns,
  imgRef,
  canvasRef,
  onImageClick,
  onMouseDown,
  onMouseMove,
  onMouseUp,
  onMouseLeave,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onTouchCancel,
  onWheel,
  keyboardActive,
  onMirrorKeyDown,
  onMirrorCompositionStart,
  onMirrorCompositionEnd
}: ScreenMirrorViewProps): React.JSX.Element {
  const frameRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    edge: ResizeEdge
    startX: number
    startY: number
    startWidth: number
    startHeight: number
  } | null>(null)
  // null = 跟随可用区域最大化（contain）；非 null = 用户手动调整过的逻辑高度
  const [preferredHeight, setPreferredHeight] = useState<number | null>(null)

  const aspectRatio = useMemo(() => {
    if (displaySize?.width && displaySize?.height) {
      return displaySize.width / displaySize.height
    }
    return 9 / 19.5
  }, [displaySize])

  // 设备分辨率/折叠态变化后重新按可用区域最大化，避免沿用旧尺寸
  useEffect(() => {
    setPreferredHeight(null)
  }, [displaySize?.width, displaySize?.height])

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || !availableSize) return

      const deltaX = event.clientX - drag.startX
      const deltaY = event.clientY - drag.startY
      const horizontalDirection = drag.edge.includes('e') ? 1 : drag.edge.includes('w') ? -1 : 0
      const verticalDirection = drag.edge.includes('s') ? 1 : drag.edge.includes('n') ? -1 : 0
      const angle = -rotationQuarterTurns * Math.PI / 2
      const cos = Math.round(Math.cos(angle))
      const sin = Math.round(Math.sin(angle))

      let scale: number
      if (horizontalDirection && verticalDirection) {
        // Project the pointer movement onto the corner's diagonal so the frame
        // always keeps the device aspect ratio.
        const logicalVectorX = horizontalDirection * drag.startWidth
        const logicalVectorY = verticalDirection * drag.startHeight
        const vectorX = logicalVectorX * cos - logicalVectorY * sin
        const vectorY = logicalVectorX * sin + logicalVectorY * cos
        scale = 1 + (deltaX * vectorX + deltaY * vectorY) /
          (drag.startWidth ** 2 + drag.startHeight ** 2)
      } else {
        const logicalDirectionX = horizontalDirection
        const logicalDirectionY = verticalDirection
        const directionX = logicalDirectionX * cos - logicalDirectionY * sin
        const directionY = logicalDirectionX * sin + logicalDirectionY * cos
        const projectedDelta = deltaX * directionX + deltaY * directionY
        const startLength = horizontalDirection ? drag.startWidth : drag.startHeight
        scale = 1 + projectedDelta / startLength
      }

      const maximumHeight = getMaximumFrameHeight(
        availableSize.width,
        availableSize.height,
        aspectRatio,
        rotationQuarterTurns
      )
      const minimumHeight = Math.min(180, maximumHeight)
      const nextHeight = Math.min(maximumHeight, Math.max(minimumHeight, drag.startHeight * scale))
      setPreferredHeight(nextHeight)
    }

    const finishResize = () => {
      if (!dragRef.current) return
      dragRef.current = null
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', finishResize)
    window.addEventListener('pointercancel', finishResize)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', finishResize)
      window.removeEventListener('pointercancel', finishResize)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [aspectRatio, availableSize, rotationQuarterTurns])

  const startResize = useCallback((edge: ResizeEdge, event: React.PointerEvent<HTMLDivElement>) => {
    const frame = frameRef.current
    if (!frame) return

    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      edge,
      startX: event.clientX,
      startY: event.clientY,
      startWidth: frame.offsetWidth,
      startHeight: frame.offsetHeight
    }
    document.body.style.cursor = getResizeCursor(edge, rotationQuarterTurns)
    document.body.style.userSelect = 'none'
  }, [rotationQuarterTurns])

  const maxFrameHeight = availableSize
    ? getMaximumFrameHeight(
        availableSize.width,
        availableSize.height,
        aspectRatio,
        rotationQuarterTurns
      )
    : null
  // 尚无可用区域测量结果时的占位高度；有测量后默认直接拉满 maxFrameHeight
  const fallbackHeight = aspectRatio <= 1
    ? FALLBACK_FRAME_SHORT_EDGE / aspectRatio
    : FALLBACK_FRAME_SHORT_EDGE
  const renderedHeight = maxFrameHeight === null
    ? fallbackHeight
    : Math.min(preferredHeight ?? maxFrameHeight, maxFrameHeight)
  const logicalWidth = renderedHeight * aspectRatio
  const isSideways = rotationQuarterTurns % 2 === 1
  const stageWidth = isSideways ? renderedHeight : logicalWidth
  const stageHeight = isSideways ? logicalWidth : renderedHeight
  const frameTransform = getFrameTransform(
    rotationQuarterTurns,
    logicalWidth,
    renderedHeight
  )

  const containerStyle: React.CSSProperties = {
    maxHeight: '100%',
    maxWidth: '100%',
    objectFit: 'contain',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTouchCallout: 'none'
  }

  const placeholderStyle: React.CSSProperties = {
    height: '100%',
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center'
  }

  return (
    <Card
      className="overflow-visible bg-transparent border-0 shadow-none min-w-0 relative flex-shrink-0 p-0"
      style={{ width: `${stageWidth}px`, height: `${stageHeight}px` }}
    >
      <div
        ref={frameRef}
        className={`absolute left-0 top-0 flex items-center justify-center select-none border-2 rounded-lg shadow-lg outline-none ${keyboardActive ? 'border-primary' : 'border-dashed border-primary/50'}`}
        style={{
          width: `${logicalWidth}px`,
          height: `${renderedHeight}px`,
          userSelect: 'none',
          WebkitUserSelect: 'none',
          transform: frameTransform,
          transformOrigin: 'top left'
        }}
        tabIndex={isStreaming ? 0 : -1}
        onKeyDown={onMirrorKeyDown}
        onCompositionStart={onMirrorCompositionStart}
        onCompositionEnd={onMirrorCompositionEnd}
        onMouseDownCapture={(event) => {
          event.preventDefault()
          frameRef.current?.focus()
        }}
        onTouchStartCapture={(event) => event.preventDefault()}
        onDragStart={(event) => event.preventDefault()}
        onContextMenu={(event) => event.preventDefault()}
      >
        <canvas
          ref={canvasRef}
          onMouseDown={onMouseDown as React.MouseEventHandler<HTMLCanvasElement>}
          onMouseMove={onMouseMove as React.MouseEventHandler<HTMLCanvasElement>}
          onMouseUp={onMouseUp as React.MouseEventHandler<HTMLCanvasElement>}
          onMouseLeave={onMouseLeave}
          onTouchStart={onTouchStart as React.TouchEventHandler<HTMLCanvasElement>}
          onTouchMove={onTouchMove as React.TouchEventHandler<HTMLCanvasElement>}
          onTouchEnd={onTouchEnd as React.TouchEventHandler<HTMLCanvasElement>}
          onTouchCancel={onTouchCancel as React.TouchEventHandler<HTMLCanvasElement>}
          onWheel={onWheel as React.WheelEventHandler<HTMLCanvasElement>}
          draggable={false}
          className="h-full w-full cursor-pointer select-none rounded-[calc(0.5rem-2px)] touch-none"
          style={{ ...containerStyle, display: isStreaming && (isAndroid || isH264) ? 'block' : 'none' }}
        />
        <img
          ref={imgRef}
          onClick={onImageClick}
          onMouseDown={onMouseDown as React.MouseEventHandler<HTMLImageElement>}
          onMouseMove={onMouseMove as React.MouseEventHandler<HTMLImageElement>}
          onMouseUp={onMouseUp as React.MouseEventHandler<HTMLImageElement>}
          onMouseLeave={onMouseLeave}
          onTouchStart={onTouchStart as React.TouchEventHandler<HTMLImageElement>}
          onTouchMove={onTouchMove as React.TouchEventHandler<HTMLImageElement>}
          onTouchEnd={onTouchEnd as React.TouchEventHandler<HTMLImageElement>}
          onTouchCancel={onTouchCancel as React.TouchEventHandler<HTMLImageElement>}
          onWheel={onWheel as React.WheelEventHandler<HTMLImageElement>}
          className="h-full w-full cursor-pointer select-none rounded-[calc(0.5rem-2px)] touch-none"
          style={{ ...containerStyle, display: isStreaming && !isH264 && !isAndroid ? 'block' : 'none' }}
          alt="设备屏幕"
          draggable={false}
        />
        {!isStreaming && (
          <div className="text-center text-muted-foreground" style={placeholderStyle}>
            <MonitorSmartphone className="h-16 w-16 mx-auto mb-4 opacity-30" />
            <p className="text-lg">点击"投屏"开始</p>
            <p className="text-sm mt-2">将显示设备屏幕内容</p>
          </div>
        )}
        {resizeHandles.map(({ edge, className }) => (
          <div
            key={edge}
            className={`absolute z-20 ${className}`}
            style={{ cursor: getResizeCursor(edge, rotationQuarterTurns), touchAction: 'none' }}
            onPointerDown={(event) => startResize(edge, event)}
            title="拖动调整投屏大小"
          />
        ))}
      </div>
    </Card>
  )
}

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

/** 仅在 availableSize 尚未测到时使用的占位短边 */
const FALLBACK_FRAME_SHORT_EDGE = 400

/**
 * Height-biased contain：在可用区域内保持设备宽高比，尽量占满高度；
 * 宽度放不下时再退回按宽度缩放。返回逻辑坐标系下的最大 frame 高度。
 */
function getMaximumFrameHeight(
  availableWidth: number,
  availableHeight: number,
  aspectRatio: number,
  rotationQuarterTurns: number
): number {
  if (availableWidth <= 0 || availableHeight <= 0 || aspectRatio <= 0) {
    return 0
  }

  const isSideways = rotationQuarterTurns % 2 === 1
  // 未旋转：先试高度占满 → width = height * AR；超宽则按宽度反算高度
  // 旋转 90°/270°：舞台宽高对调，逻辑高度对应屏幕上的宽度约束
  const widthLimit = isSideways ? availableWidth : availableWidth / aspectRatio
  const heightLimit = isSideways ? availableHeight / aspectRatio : availableHeight
  return Math.max(0, Math.min(widthLimit, heightLimit))
}

function getFrameTransform(rotationQuarterTurns: number, width: number, height: number): string {
  const rotation = ((rotationQuarterTurns % 4) + 4) % 4
  if (rotation === 1) return `matrix(0, -1, 1, 0, 0, ${width})`
  if (rotation === 2) return `matrix(-1, 0, 0, -1, ${width}, ${height})`
  if (rotation === 3) return `matrix(0, 1, -1, 0, ${height}, 0)`
  return 'none'
}

function getResizeCursor(
  edge: ResizeEdge,
  rotationQuarterTurns: number
): React.CSSProperties['cursor'] {
  const logicalX = edge.includes('e') ? 1 : edge.includes('w') ? -1 : 0
  const logicalY = edge.includes('s') ? 1 : edge.includes('n') ? -1 : 0
  const angle = -rotationQuarterTurns * Math.PI / 2
  const screenX = Math.round(logicalX * Math.cos(angle) - logicalY * Math.sin(angle))
  const screenY = Math.round(logicalX * Math.sin(angle) + logicalY * Math.cos(angle))

  if (screenX === 0) return 'ns-resize'
  if (screenY === 0) return 'ew-resize'
  return screenX * screenY > 0 ? 'nwse-resize' : 'nesw-resize'
}

const resizeHandles: Array<{ edge: ResizeEdge; className: string }> = [
  { edge: 'n', className: '-top-1.5 left-3 right-3 h-3' },
  { edge: 's', className: '-bottom-1.5 left-3 right-3 h-3' },
  { edge: 'e', className: 'top-3 bottom-3 -right-1.5 w-3' },
  { edge: 'w', className: 'top-3 bottom-3 -left-1.5 w-3' },
  { edge: 'ne', className: '-top-1.5 -right-1.5 h-4 w-4' },
  { edge: 'nw', className: '-top-1.5 -left-1.5 h-4 w-4' },
  { edge: 'se', className: '-bottom-1.5 -right-1.5 h-4 w-4' },
  { edge: 'sw', className: '-bottom-1.5 -left-1.5 h-4 w-4' }
]
