import { VideoCodecInfo, getCodecString } from './types'

const MAX_DECODE_QUEUE_SIZE = 8
const MAX_PENDING_BEFORE_CONFIG = 60
const IDR_REQUEST_COOLDOWN_MS = 800

export class ScrcpyPlayer {
  private decoder: VideoDecoder | null = null
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private width: number = 0
  private height: number = 0
  private configured: boolean = false
  private codecId: number = 0
  private frameCount: number = 0
  private lastFpsTime: number = 0
  private fps: number = 0
  private pendingFrames: Array<{
    data: Uint8Array
    isKeyframe: boolean
    pts: number
  }> = []
  private isConfiguring = false
  private destroyed: boolean = false
  private waitingForKeyframe: boolean = false
  private onSizeChange?: (width: number, height: number) => void
  private onRequestIDR?: () => void
  private activeConfigRecord: Uint8Array | null = null
  private configuringConfigRecord: Uint8Array | null = null
  private queuedConfigRecord: Uint8Array | null = null
  private pendingRenderFrame: VideoFrame | null = null
  private rafId: number | null = null
  private lastIdrRequestAt: number = 0

  constructor(
    canvas: HTMLCanvasElement,
    onSizeChange?: (width: number, height: number) => void,
    onRequestIDR?: () => void,
  ) {
    this.canvas = canvas
    const ctx =
      canvas.getContext('2d', { alpha: false, desynchronized: true }) ||
      canvas.getContext('2d')
    this.ctx = ctx!
    if (this.ctx) {
      this.ctx.imageSmoothingEnabled = true
      this.ctx.imageSmoothingQuality = 'high'
    }
    this.onSizeChange = onSizeChange
    this.onRequestIDR = onRequestIDR
  }

  init(codecInfo: VideoCodecInfo): void {
    this.width = codecInfo.width
    this.height = codecInfo.height
    this.codecId = codecInfo.codecId

    if (this.width > 0 && this.height > 0) {
      this.canvas.width = this.width
      this.canvas.height = this.height
    }

    this.frameCount = 0
    this.lastFpsTime = performance.now()
    this.fps = 0
    this.destroyed = false
    this.waitingForKeyframe = false
    this.activeConfigRecord = null
    this.configuringConfigRecord = null
    this.queuedConfigRecord = null
    this.pendingFrames = []
    this.configured = false
    this.isConfiguring = false
    this.clearPendingRenderFrame()

    this.createDecoder()
  }

  private createDecoder(): void {
    if (this.decoder) {
      try {
        this.decoder.close()
      } catch {
        /* ignore */
      }
      this.decoder = null
    }

    try {
      this.decoder = new VideoDecoder({
        output: (frame) => {
          this.scheduleRender(frame)
        },
        error: (e) => {
          console.error('[ScrcpyPlayer] VideoDecoder error, recovering:', e)
          this.recoverFromDecoderError()
        },
      })
    } catch (e) {
      console.error('[ScrcpyPlayer] Failed to create VideoDecoder:', e)
    }
  }

  private requestIDR(): void {
    if (!this.onRequestIDR) return
    const now = performance.now()
    if (now - this.lastIdrRequestAt < IDR_REQUEST_COOLDOWN_MS) return
    this.lastIdrRequestAt = now
    try {
      this.onRequestIDR()
    } catch {
      /* ignore */
    }
  }

  private recoverFromDecoderError(): void {
    if (this.destroyed) return
    this.configured = false
    this.waitingForKeyframe = true
    this.pendingFrames = []
    this.clearPendingRenderFrame()

    const savedConfig = this.activeConfigRecord
    this.activeConfigRecord = null
    this.createDecoder()

    if (savedConfig && !this.isConfiguring) {
      void this.configureDecoder(savedConfig)
    }
    this.requestIDR()
  }

  private clearPendingRenderFrame(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    if (this.pendingRenderFrame) {
      try {
        this.pendingRenderFrame.close()
      } catch {
        /* ignore */
      }
      this.pendingRenderFrame = null
    }
  }

  private scheduleRender(frame: VideoFrame): void {
    if (this.destroyed) {
      frame.close()
      return
    }
    // 同一刷新周期内到达多帧时直接丢弃旧的 VideoFrame，始终呈现最新一帧以最小化渲染延迟
    if (this.pendingRenderFrame) {
      try {
        this.pendingRenderFrame.close()
      } catch {
        /* ignore */
      }
    }
    this.pendingRenderFrame = frame
    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null
        const latest = this.pendingRenderFrame
        this.pendingRenderFrame = null
        if (latest) {
          this.renderFrame(latest)
        }
      })
    }
  }

  private renderFrame(frame: VideoFrame): void {
    if (this.destroyed) {
      frame.close()
      return
    }
    try {
      const frameWidth = frame.displayWidth || frame.codedWidth
      const frameHeight = frame.displayHeight || frame.codedHeight
      if (
        frameWidth > 0 &&
        frameHeight > 0 &&
        (frameWidth !== this.width || frameHeight !== this.height)
      ) {
        this.width = frameWidth
        this.height = frameHeight
        this.canvas.width = frameWidth
        this.canvas.height = frameHeight
        this.ctx.imageSmoothingEnabled = true
        this.ctx.imageSmoothingQuality = 'high'
        this.onSizeChange?.(frameWidth, frameHeight)
      }
      this.ctx.drawImage(frame, 0, 0, this.width, this.height)

      this.frameCount++
      const now = performance.now()
      if (now - this.lastFpsTime >= 1000) {
        this.fps = Math.round(
          (this.frameCount * 1000) / (now - this.lastFpsTime),
        )
        this.frameCount = 0
        this.lastFpsTime = now
      }
    } catch (e) {
      console.error('[ScrcpyPlayer] Render error:', e)
    } finally {
      try {
        frame.close()
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Feed a base64-encoded frame from Wails events (Android / fallback path).
   */
  feedFrame(
    data: string,
    isKeyframe: boolean,
    isConfig: boolean,
    pts: number,
  ): void {
    if (this.destroyed) return
    try {
      const binaryString = atob(data)
      const bytes = new Uint8Array(binaryString.length)
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i)
      }
      this.feedBinaryFrame(bytes, isKeyframe, isConfig, pts)
    } catch (e) {
      console.error('[ScrcpyPlayer] Feed frame error:', e)
    }
  }

  /**
   * Feed raw binary AVCC or AVCDecoderConfigurationRecord bytes directly (zero-base64 WebSocket path).
   */
  feedBinaryFrame(
    bytes: Uint8Array,
    isKeyframe: boolean,
    isConfig: boolean,
    pts: number,
  ): void {
    if (this.destroyed) return
    if (!this.decoder) {
      this.createDecoder()
      if (!this.decoder) return
    }

    try {
      if (Boolean(isConfig)) {
        if (
          byteArraysEqual(this.activeConfigRecord, bytes) ||
          byteArraysEqual(this.configuringConfigRecord, bytes) ||
          byteArraysEqual(this.queuedConfigRecord, bytes)
        ) {
          return
        }
        if (this.isConfiguring) {
          this.queuedConfigRecord = bytes.slice()
          this.pendingFrames = []
          return
        }
        this.pendingFrames = []
        void this.configureDecoder(bytes)
        return
      }

      if (!this.configured) {
        if (this.isConfiguring) {
          if (isKeyframe) {
            this.pendingFrames = [{ data: bytes, isKeyframe: true, pts }]
          } else if (this.pendingFrames.length < MAX_PENDING_BEFORE_CONFIG) {
            this.pendingFrames.push({ data: bytes, isKeyframe, pts })
          }
          return
        }
        return
      }

      this.decodeFrame(bytes, isKeyframe, pts)
    } catch (e) {
      console.error('[ScrcpyPlayer] Feed binary frame error:', e)
    }
  }

  private decodeFrame(
    data: Uint8Array,
    isKeyframe: boolean,
    pts: number,
  ): void {
    if (!this.decoder || this.destroyed || !this.configured) return

    if (this.decoder.state === 'closed') {
      this.recoverFromDecoderError()
      return
    }
    if (this.decoder.state !== 'configured') {
      this.configured = false
      return
    }

    try {
      // 解码队列积压过多时放弃当前 GOP 剩余 P 帧，请求新关键帧以防止延迟雪球
      if (!isKeyframe && this.decoder.decodeQueueSize > MAX_DECODE_QUEUE_SIZE) {
        this.waitingForKeyframe = true
        this.requestIDR()
        return
      }
      if (this.waitingForKeyframe && !isKeyframe) {
        return
      }
      if (isKeyframe) {
        this.waitingForKeyframe = false
      }

      const chunk = new EncodedVideoChunk({
        type: isKeyframe ? 'key' : 'delta',
        timestamp: pts,
        data,
      })
      this.decoder.decode(chunk)
    } catch (e) {
      console.error('[ScrcpyPlayer] Decode frame error:', e)
      if (
        e instanceof DOMException &&
        (e.name === 'InvalidStateError' || e.name === 'DataError')
      ) {
        this.recoverFromDecoderError()
      }
    }
  }

  private async configureDecoder(
    configRecord: Uint8Array,
  ): Promise<void> {
    if (this.destroyed) return
    if (!this.decoder || this.decoder.state === 'closed') {
      this.createDecoder()
    }
    if (!this.decoder) return
    if (this.isConfiguring) return

    this.isConfiguring = true
    const recordCopy = configRecord.slice()
    this.configuringConfigRecord = recordCopy
    this.configured = false
    try {
      let codecStr = getCodecString(this.codecId)
      if (recordCopy.length >= 4 && recordCopy[0] === 1) {
        const p = recordCopy[1].toString(16).padStart(2, '0')
        const c = recordCopy[2].toString(16).padStart(2, '0')
        const l = recordCopy[3].toString(16).padStart(2, '0')
        codecStr = `avc1.${p}${c}${l}`
      }

      let config: VideoDecoderConfig = {
        codec: codecStr,
        description: recordCopy,
        optimizeForLatency: true,
        hardwareAcceleration: 'prefer-hardware',
      }

      let support = await VideoDecoder.isConfigSupported(config)
      if (!support.supported) {
        config = {
          codec: codecStr,
          description: recordCopy,
          optimizeForLatency: true,
        }
        support = await VideoDecoder.isConfigSupported(config)
      }
      if (!support.supported) {
        config = {
          codec: codecStr,
          description: recordCopy,
        }
        support = await VideoDecoder.isConfigSupported(config)
      }

      if (this.destroyed || !this.decoder) return
      if (this.configured) return

      if (!support.supported) {
        console.error('[ScrcpyPlayer] Config not supported, codec:', codecStr)
        this.pendingFrames = []
        return
      }

      if (this.decoder.state === 'closed') {
        this.createDecoder()
        if (!this.decoder) return
      } else if (this.decoder.state === 'configured') {
        this.decoder.reset()
      }

      this.decoder.configure(config)
      if (this.decoder.state !== 'configured') {
        this.pendingFrames = []
        return
      }

      this.configured = true
      this.waitingForKeyframe = true
      this.activeConfigRecord = recordCopy

      if (!this.queuedConfigRecord) {
        for (const frame of this.pendingFrames) {
          this.decodeFrame(frame.data, frame.isKeyframe, frame.pts)
        }
        this.pendingFrames = []
      }
    } catch (e) {
      console.error('[ScrcpyPlayer] Configure decoder error:', e)
      this.pendingFrames = []
    } finally {
      this.isConfiguring = false
      this.configuringConfigRecord = null
      const nextConfig = this.queuedConfigRecord
      this.queuedConfigRecord = null
      if (nextConfig && !byteArraysEqual(this.activeConfigRecord, nextConfig)) {
        void this.configureDecoder(nextConfig)
      }
    }
  }

  destroy(): void {
    this.destroyed = true
    this.pendingFrames = []
    this.clearPendingRenderFrame()
    if (this.decoder) {
      try {
        this.decoder.close()
      } catch {
        /* ignore */
      }
      this.decoder = null
    }
    this.configured = false
    this.isConfiguring = false
    this.activeConfigRecord = null
    this.configuringConfigRecord = null
    this.queuedConfigRecord = null
  }

  getFps(): number {
    return this.fps
  }

  getSize(): { width: number; height: number } {
    return { width: this.width, height: this.height }
  }

  isConfigured(): boolean {
    return this.configured
  }
}

function byteArraysEqual(left: Uint8Array | null, right: Uint8Array): boolean {
  if (!left || left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false
  }
  return true
}
