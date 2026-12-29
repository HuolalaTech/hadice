import React, { RefObject, useRef } from 'react'
import { MonitorSmartphone } from 'lucide-react'

interface ScreenMirrorProps {
  isStreaming: boolean
  isStreamingLoading: boolean
  streamError: string | null
  displaySize: { width: number; height: number } | null
  imgRef: RefObject<HTMLImageElement | null>
  canvasRef?: RefObject<HTMLCanvasElement | null>
  isAndroid?: boolean
  isH264?: boolean
  onImageClick?: (event: React.MouseEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onMouseDown?: (event: React.MouseEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onMouseMove?: (event: React.MouseEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onMouseUp?: (event: React.MouseEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onMouseLeave?: () => void
  onTouchStart?: (event: React.TouchEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onTouchMove?: (event: React.TouchEvent<HTMLImageElement | HTMLCanvasElement>) => void
  onTouchEnd?: (event: React.TouchEvent<HTMLImageElement | HTMLCanvasElement>) => void
  keyboardActive?: boolean
  inputStatus?: string
  onSendClipboard?: () => void
  onPullClipboard?: () => void
  onMirrorKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void
  onMirrorCompositionStart?: () => void
  onMirrorCompositionEnd?: (event: React.CompositionEvent<HTMLDivElement>) => void
}

const containerStyle: React.CSSProperties = {
  maxHeight: '100%',
  maxWidth: '100%',
  objectFit: 'contain',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none'
}

const placeholderStyle: React.CSSProperties = {
  aspectRatio: '9 / 19.5',
  height: '100%',
  width: 'auto',
  border: '2px dashed hsl(var(--primary) / 0.3)',
  borderRadius: '0.5rem',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center'
}

/**
 * 投屏组件
 * 显示设备屏幕镜像（复用 ScreenMirrorView 的渲染逻辑）
 * 支持触摸和鼠标事件
 */
export function ScreenMirror({
  isStreaming,
  isStreamingLoading,
  streamError,
  imgRef,
  canvasRef,
  isAndroid,
  isH264,
  onImageClick,
  onMouseDown,
  onMouseMove,
  onMouseUp,
  onMouseLeave,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  keyboardActive,
  inputStatus,
  onSendClipboard,
  onPullClipboard,
  onMirrorKeyDown,
  onMirrorCompositionStart,
  onMirrorCompositionEnd
}: ScreenMirrorProps): React.JSX.Element {
  const showCanvas = isStreaming && (isAndroid || isH264)
  const showImage = isStreaming && !isAndroid && !isH264
  const frameRef = useRef<HTMLDivElement | null>(null)

  return (
    <div className="h-full flex flex-col bg-muted/30">
      {/* 投屏显示区域 */}
      <div className="flex-1 flex items-center justify-center overflow-hidden p-3">
        {/* canvas 与 img 始终常驻 DOM，保证投屏启动前 canvasRef/imgRef 已就绪，同时支持 HarmonyOS H.264 与 JPEG 回退 */}
        <div
          ref={frameRef}
          tabIndex={isStreaming ? 0 : -1}
          className={`relative h-full w-full flex items-center justify-center outline-none ${keyboardActive ? 'ring-2 ring-primary/60 rounded-lg' : ''}`}
          onKeyDown={onMirrorKeyDown}
          onCompositionStart={onMirrorCompositionStart}
          onCompositionEnd={onMirrorCompositionEnd}
          onMouseDownCapture={() => frameRef.current?.focus()}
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
            className="h-full w-auto cursor-pointer select-none border-2 border-primary/50 rounded-lg shadow-lg touch-none"
            style={{
              ...containerStyle,
              display: showCanvas ? 'block' : 'none'
            }}
          />
          <img
            ref={imgRef}
            onClick={onImageClick as React.MouseEventHandler<HTMLImageElement>}
            onMouseDown={onMouseDown as React.MouseEventHandler<HTMLImageElement>}
            onMouseMove={onMouseMove as React.MouseEventHandler<HTMLImageElement>}
            onMouseUp={onMouseUp as React.MouseEventHandler<HTMLImageElement>}
            onMouseLeave={onMouseLeave}
            onTouchStart={onTouchStart as React.TouchEventHandler<HTMLImageElement>}
            onTouchMove={onTouchMove as React.TouchEventHandler<HTMLImageElement>}
            onTouchEnd={onTouchEnd as React.TouchEventHandler<HTMLImageElement>}
            className="h-full w-auto cursor-pointer select-none border-2 border-primary/50 rounded-lg shadow-lg touch-none"
            style={{
              ...containerStyle,
              display: showImage ? 'block' : 'none'
            }}
            alt="设备屏幕"
            draggable={false}
          />
          {!isStreaming && (
            <div className="text-center text-muted-foreground absolute" style={placeholderStyle}>
              <MonitorSmartphone className="h-16 w-16 mx-auto mb-4 opacity-30" />
              <p className="text-lg">点击"投屏"开始</p>
              <p className="text-sm mt-2">将显示设备屏幕内容</p>
            </div>
          )}
        </div>
      </div>

      {isStreaming ? (
        <div className="px-3 pb-2 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{inputStatus || '点击画面接入键盘'}</span>
          {onSendClipboard ? <button type="button" data-button-id="ai-send-clipboard" data-button-label="发送到手机" className="underline" onClick={onSendClipboard}>发送到手机</button> : null}
          {onPullClipboard ? <button type="button" data-button-id="ai-pull-clipboard" data-button-label="从手机取回" className={isAndroid ? 'underline' : 'cursor-not-allowed underline opacity-50'} disabled={!isAndroid} onClick={onPullClipboard}>从手机取回</button> : null}
        </div>
      ) : null}

      {/* 错误提示 */}
      {streamError && (
        <div className="px-3 pb-3">
          <div className="p-2 bg-destructive/10 border border-destructive/20 rounded-md text-destructive text-xs">
            {streamError}
          </div>
        </div>
      )}

      {/* 加载状态 */}
      {isStreamingLoading && (
        <div className="px-3 pb-3">
          <div className="text-center text-sm text-muted-foreground">
            {isStreaming ? '停止中...' : '连接中...'}
          </div>
        </div>
      )}
    </div>
  )
}
