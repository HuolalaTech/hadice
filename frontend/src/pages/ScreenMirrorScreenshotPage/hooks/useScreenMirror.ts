import { useState, useCallback, useEffect, useRef } from 'react'
import { isHdcAvailable } from '@/lib/hdc'
import { ScrcpyPlayer } from '@/lib/video/ScrcpyPlayer'
import type { VideoCodecInfo } from '@/lib/video/types'
import { captureEvent } from '@/lib/posthog'

const MAX_PENDING_FRAMES = 60
const BINARY_HEADER_SIZE = 13
const FRAME_TYPE_CONFIG = 1
const FRAME_TYPE_KEYFRAME = 2
const FRAME_TYPE_DELTA = 3
const FRAME_TYPE_JPEG = 4

type PendingFrame = {
  data: string | Uint8Array
  isKeyframe: boolean
  isConfig: boolean
  pts: number
}

function readUint64BigEndian(view: DataView, offset: number): number {
  const high = view.getUint32(offset, false)
  const low = view.getUint32(offset + 4, false)
  return high * 4294967296 + low
}

export function useScreenMirror(
  selectedDevice: { connectKey: string; platform?: string } | null,
  videoQuality: '0.2' | '0.3' | '0.4' | '0.5' | '0.6' | '0.7' | '0.8' | '0.9'
) {
  const [isStreaming, setIsStreaming] = useState(false)
  const [isStreamingLoading, setIsStreamingLoading] = useState(false)
  const [streamError, setStreamError] = useState<string | null>(null)
  const [displaySize, setDisplaySize] = useState<{ width: number; height: number } | null>(null)
  const [isH264, setIsH264] = useState(false)

  const frameUnsubscribeRef = useRef<(() => void) | null>(null)
  const errorUnsubscribeRef = useRef<(() => void) | null>(null)
  const codecUnsubscribeRef = useRef<(() => void) | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const wsActiveRef = useRef(false)
  const lastBlobUrlRef = useRef<string | null>(null)
  const videoScaleRef = useRef<number>(1)
  const sessionTokenRef = useRef<number>(0)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const playerRef = useRef<ScrcpyPlayer | null>(null)
  const previousDeviceKeyRef = useRef<string | null>(null)
  const isStreamingRef = useRef(false)
  const pendingFramesRef = useRef<PendingFrame[]>([])

  const isAndroid = selectedDevice?.platform === 'android'

  const revokeLastBlobUrl = useCallback(() => {
    if (lastBlobUrlRef.current) {
      URL.revokeObjectURL(lastBlobUrlRef.current)
      lastBlobUrlRef.current = null
    }
  }, [])

  const cleanupStreaming = useCallback(
    (destroyPlayer: boolean = false) => {
      pendingFramesRef.current = []
      wsActiveRef.current = false
      videoScaleRef.current = 1
      setIsH264(false)

      if (wsRef.current) {
        try {
          wsRef.current.onopen = null
          wsRef.current.onmessage = null
          wsRef.current.onerror = null
          wsRef.current.onclose = null
          wsRef.current.close()
        } catch {
          /* ignore */
        }
        wsRef.current = null
      }
      revokeLastBlobUrl()

      if (frameUnsubscribeRef.current) {
        frameUnsubscribeRef.current()
        frameUnsubscribeRef.current = null
      }
      if (errorUnsubscribeRef.current) {
        errorUnsubscribeRef.current()
        errorUnsubscribeRef.current = null
      }
      if (codecUnsubscribeRef.current) {
        codecUnsubscribeRef.current()
        codecUnsubscribeRef.current = null
      }
      if (destroyPlayer && playerRef.current) {
        playerRef.current.destroy()
        playerRef.current = null
      }
    },
    [revokeLastBlobUrl]
  )

  const ensurePlayer = useCallback(
    (codecInfo: VideoCodecInfo) => {
      if (!canvasRef.current) return null
      if (codecInfo.videoScale && codecInfo.videoScale > 0) {
        videoScaleRef.current = codecInfo.videoScale
      }
      if (!playerRef.current) {
        playerRef.current = new ScrcpyPlayer(
          canvasRef.current,
          (frameWidth, frameHeight) => {
            // 当 HarmonyOS 采用 scale=2 时，视频帧分辨率为物理屏幕的 1/2，
            // 需还原为物理尺寸，保证触摸坐标映射完全准确。
            const mult = isAndroid ? 1 : Math.max(1, videoScaleRef.current)
            setDisplaySize({
              width: frameWidth * mult,
              height: frameHeight * mult
            })
          },
          () => {
            const ws = wsRef.current
            if (ws && ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'requestIDR' }))
              } catch {
                /* ignore */
              }
            }
          }
        )
      }
      playerRef.current.init(codecInfo)
      const pending = pendingFramesRef.current
      for (const f of pending) {
        if (f.data instanceof Uint8Array) {
          playerRef.current.feedBinaryFrame(f.data, f.isKeyframe, f.isConfig, f.pts)
        } else {
          playerRef.current.feedFrame(f.data, f.isKeyframe, f.isConfig, f.pts)
        }
      }
      pendingFramesRef.current = []
      if (codecInfo.width > 0 && codecInfo.height > 0) {
        setDisplaySize({ width: codecInfo.width, height: codecInfo.height })
      }
      return playerRef.current
    },
    [isAndroid]
  )

  const handleStartStreaming = useCallback(async () => {
    if (!selectedDevice || !isHdcAvailable()) {
      setStreamError('设备未选择或 HDC API 不可用')
      return
    }

    const token = ++sessionTokenRef.current
    setIsStreamingLoading(true)
    setStreamError(null)
    cleanupStreaming(true)

    try {
      const scale = parseFloat(videoQuality)

      if (canvasRef.current) {
        pendingFramesRef.current = []

        codecUnsubscribeRef.current = window.hdc.screenMirror.onCodec(
          (deviceSn: string, codecInfo: VideoCodecInfo) => {
            if (token !== sessionTokenRef.current) return
            if (deviceSn === selectedDevice.connectKey) {
              setIsH264(true)
              ensurePlayer(codecInfo)
            }
          }
        )

        frameUnsubscribeRef.current = window.hdc.screenMirror.onFrame(
          (
            deviceSn: string,
            frameDataBase64: string,
            isKeyframe?: boolean,
            isConfig?: boolean,
            pts?: number,
            transport?: string
          ) => {
            if (token !== sessionTokenRef.current) return
            if (wsActiveRef.current) return
            if (deviceSn === selectedDevice.connectKey) {
              if (transport !== 'h264' && !isAndroid) {
                if (imgRef.current) {
                  imgRef.current.src = `data:image/jpeg;base64,${frameDataBase64}`
                }
                return
              }
              setIsH264(true)
              if (!playerRef.current) {
                const q = pendingFramesRef.current
                if (q.length >= MAX_PENDING_FRAMES) {
                  q.shift()
                }
                q.push({
                  data: frameDataBase64,
                  isKeyframe: !!isKeyframe,
                  isConfig: !!isConfig,
                  pts: pts ?? 0
                })
                return
              }
              playerRef.current.feedFrame(frameDataBase64, !!isKeyframe, !!isConfig, pts ?? 0)
            }
          }
        )
      } else {
        frameUnsubscribeRef.current = window.hdc.screenMirror.onFrame(
          (deviceSn: string, frameDataBase64: string) => {
            if (token !== sessionTokenRef.current) return
            if (wsActiveRef.current) return
            if (deviceSn === selectedDevice.connectKey && imgRef.current) {
              try {
                imgRef.current.src = `data:image/jpeg;base64,${frameDataBase64}`
              } catch {
                // 静默处理错误
              }
            }
          }
        )
      }

      errorUnsubscribeRef.current = window.hdc.screenMirror.onError(
        (deviceSn: string, errorMsg: string) => {
          if (token !== sessionTokenRef.current) return
          if (deviceSn === selectedDevice.connectKey) {
            setStreamError(errorMsg)
            setIsStreaming(false)
            isStreamingRef.current = false
            setIsStreamingLoading(false)
            cleanupStreaming(true)
          }
        }
      )

      const result = await window.hdc.screenMirror.start(selectedDevice.connectKey, scale)
      if (token !== sessionTokenRef.current) {
        // 用户在连接中途已停止或切换设备，立刻回收后端会话
        window.hdc.screenMirror.stop(selectedDevice.connectKey).catch(() => {})
        return
      }

      if (!result.success) {
        setStreamError(result.error || '开始投屏失败')
        setIsStreamingLoading(false)
        cleanupStreaming(true)
        return
      }

      const useH264 = result.transport === 'h264' || isAndroid
      if (result.videoScale && result.videoScale > 0) {
        videoScaleRef.current = result.videoScale
      }
      if (result.displaySize && result.displaySize.width > 0 && result.displaySize.height > 0) {
        setDisplaySize(result.displaySize)
      }

      setIsStreaming(true)
      isStreamingRef.current = true
      setIsH264(useH264)

      // 优先建立零 Base64 的本地二进制 WebSocket 通道（HarmonyOS 流畅模式核心通道）
      if (result.wsUrl) {
        if (useH264 && canvasRef.current && !playerRef.current) {
          ensurePlayer({
            codecId: 0,
            width: result.displaySize?.width || 0,
            height: result.displaySize?.height || 0,
            transport: result.transport,
            videoScale: result.videoScale || 1
          })
        }

        const ws = new WebSocket(result.wsUrl)
        ws.binaryType = 'arraybuffer'
        wsRef.current = ws

        ws.onopen = () => {
          if (token !== sessionTokenRef.current) {
            ws.close()
            return
          }
          wsActiveRef.current = true
        }

        ws.onmessage = (event: MessageEvent) => {
          if (token !== sessionTokenRef.current) return
          if (typeof event.data === 'string') {
            try {
              const msg = JSON.parse(event.data)
              if (msg.type === 'codec') {
                if (msg.transport === 'h264') {
                  setIsH264(true)
                  if (!playerRef.current && canvasRef.current) {
                    ensurePlayer({
                      codecId: Number(msg.codecId) || 0,
                      width: Number(msg.width) || 0,
                      height: Number(msg.height) || 0,
                      transport: msg.transport,
                      videoScale: Number(msg.videoScale) || 1
                    })
                  } else if (msg.videoScale) {
                    videoScaleRef.current = Number(msg.videoScale) || 1
                  }
                }
                if (msg.width > 0 && msg.height > 0) {
                  setDisplaySize({ width: Number(msg.width), height: Number(msg.height) })
                }
              } else if (msg.type === 'error' && msg.error) {
                setStreamError(String(msg.error))
                setIsStreaming(false)
                isStreamingRef.current = false
                setIsStreamingLoading(false)
                cleanupStreaming(true)
              }
            } catch {
              /* ignore malformed control json */
            }
            return
          }

          if (!(event.data instanceof ArrayBuffer) || event.data.byteLength <= BINARY_HEADER_SIZE) {
            return
          }

          const view = new DataView(event.data)
          const frameType = view.getUint8(0)
          const pts = readUint64BigEndian(view, 1)
          const width = view.getUint16(9, false)
          const height = view.getUint16(11, false)
          const payload = new Uint8Array(event.data, BINARY_HEADER_SIZE)

          if (frameType === FRAME_TYPE_JPEG) {
            if (imgRef.current) {
              const blob = new Blob([payload], { type: 'image/jpeg' })
              const nextUrl = URL.createObjectURL(blob)
              const prevUrl = lastBlobUrlRef.current
              lastBlobUrlRef.current = nextUrl
              imgRef.current.src = nextUrl
              if (prevUrl) {
                URL.revokeObjectURL(prevUrl)
              }
            }
            return
          }

          const isConfig = frameType === FRAME_TYPE_CONFIG
          const isKeyframe = frameType === FRAME_TYPE_KEYFRAME || isConfig

          if (isConfig && width > 0 && height > 0) {
            const mult = isAndroid ? 1 : Math.max(1, videoScaleRef.current)
            setDisplaySize({ width: width * mult, height: height * mult })
          }

          if (!playerRef.current && canvasRef.current) {
            ensurePlayer({
              codecId: 0,
              width: width || result.displaySize?.width || 0,
              height: height || result.displaySize?.height || 0,
              transport: 'h264',
              videoScale: videoScaleRef.current
            })
          }

          if (playerRef.current) {
            playerRef.current.feedBinaryFrame(payload, isKeyframe, isConfig, pts)
          } else {
            const q = pendingFramesRef.current
            if (q.length >= MAX_PENDING_FRAMES) {
              q.shift()
            }
            q.push({ data: payload.slice(), isKeyframe, isConfig, pts })
          }
        }

        ws.onerror = () => {
          // 若 WebSocket 连接失败，自动回退到已注册的 Wails 事件监听
          wsActiveRef.current = false
        }

        ws.onclose = () => {
          wsActiveRef.current = false
        }
      }

      captureEvent('screen mirror started', {
        video_quality: videoQuality,
        platform: selectedDevice.platform || 'harmony'
      })

      // 后端已在 start() 中返回 displaySize 时免去多余一次 IPC 往返
      if (!result.displaySize || result.displaySize.width <= 0 || result.displaySize.height <= 0) {
        const sizeResult = await window.hdc.screenMirror.getDisplaySize(selectedDevice.connectKey)
        if (token === sessionTokenRef.current && sizeResult.success && sizeResult.size) {
          setDisplaySize(sizeResult.size)
        }
      }
    } catch (err) {
      if (token === sessionTokenRef.current) {
        setStreamError(err instanceof Error ? err.message : '开始投屏失败')
        setIsStreaming(false)
        isStreamingRef.current = false
        cleanupStreaming(true)
      }
    } finally {
      if (token === sessionTokenRef.current) {
        setIsStreamingLoading(false)
      }
    }
  }, [selectedDevice, videoQuality, cleanupStreaming, ensurePlayer, isAndroid])

  const handleStopStreaming = useCallback(async () => {
    if (!selectedDevice || !isHdcAvailable()) {
      return
    }

    sessionTokenRef.current++
    setIsStreamingLoading(true)
    isStreamingRef.current = false
    cleanupStreaming(true)

    try {
      await window.hdc.screenMirror.stop(selectedDevice.connectKey)
      setIsStreaming(false)
      setStreamError(null)
      captureEvent('screen mirror stopped', { platform: selectedDevice.platform || 'harmony' })
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : '停止投屏失败')
    } finally {
      setIsStreamingLoading(false)
    }
  }, [selectedDevice, cleanupStreaming])

  const handleControlAction = useCallback(
    async (action: string) => {
      if (!selectedDevice || !isHdcAvailable() || !isStreaming) {
        return
      }

      try {
        let result: { success: boolean; error?: string } | undefined

        switch (action) {
          case 'back':
            result = await window.hdc.screenMirror.pressBack(selectedDevice.connectKey)
            break
          case 'home':
            result = await window.hdc.screenMirror.pressHome(selectedDevice.connectKey)
            break
          case 'volumeUp':
            result = await window.hdc.screenMirror.pressKey(selectedDevice.connectKey, 16)
            break
          case 'volumeDown':
            result = await window.hdc.screenMirror.pressKey(selectedDevice.connectKey, 17)
            break
          case 'power':
            result = await window.hdc.screenMirror.pressKey(selectedDevice.connectKey, 18)
            break
        }

        if (result && !result.success && result.error) {
          setStreamError(`操作失败: ${result.error}`)
          setTimeout(() => {
            setStreamError(null)
          }, 3000)
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : '未知错误'
        setStreamError(`操作异常: ${errorMsg}`)
        setTimeout(() => {
          setStreamError(null)
        }, 3000)
      }
    },
    [selectedDevice, isStreaming, displaySize]
  )

  useEffect(() => {
    const currentDeviceKey = selectedDevice?.connectKey || null

    if (
      previousDeviceKeyRef.current &&
      previousDeviceKeyRef.current !== currentDeviceKey &&
      isStreamingRef.current
    ) {
      sessionTokenRef.current++
      cleanupStreaming(true)
      if (previousDeviceKeyRef.current && isHdcAvailable()) {
        window.hdc.screenMirror.stop(previousDeviceKeyRef.current).catch(() => {
          // 静默处理错误
        })
      }
      setIsStreaming(false)
      isStreamingRef.current = false
      setIsStreamingLoading(false)
    }

    previousDeviceKeyRef.current = currentDeviceKey
  }, [selectedDevice?.connectKey, cleanupStreaming])

  useEffect(() => {
    return () => {
      if (isStreamingRef.current) {
        sessionTokenRef.current++
        cleanupStreaming(true)
        if (selectedDevice && isHdcAvailable()) {
          window.hdc.screenMirror.stop(selectedDevice.connectKey).catch(() => {
            // 静默处理错误
          })
        }
      }
    }
  }, [selectedDevice, cleanupStreaming])

  return {
    isStreaming,
    isStreamingLoading,
    streamError,
    displaySize,
    isH264,
    imgRef,
    canvasRef,
    handleStartStreaming,
    handleStopStreaming,
    handleControlAction
  }
}
