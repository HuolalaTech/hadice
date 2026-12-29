import { useCallback, useEffect, useRef, useState, type CompositionEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { toast } from 'sonner'
import { copyTextToClipboard } from '@/lib/clipboard'
import {
  CLIPBOARD_AUTO_EVENT,
  CLIPBOARD_SYNC_MAX,
  loadClipboardAuto,
  readHostClipboard,
  saveClipboardAuto
} from '@/lib/clipboard-sync'
import { mirrorInputAPI } from '@/lib/hdc-api/mirror-input'

const MAX_TEXT = CLIPBOARD_SYNC_MAX

export function useMirrorInput(
  device: { connectKey: string; platform?: string } | null,
  isStreaming: boolean
): {
  status: string
  autoSync: boolean
  setAutoSync: (on: boolean) => void
  sendClipboard: (paste?: boolean) => Promise<void>
  pullClipboard: () => Promise<void>
  handleKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  handleCompositionStart: () => void
  handleCompositionEnd: (event: CompositionEvent<HTMLDivElement>) => void
  rememberPoint: (x: number, y: number) => void
} {
  const [status, setStatus] = useState('键盘未接入')
  const [autoSync, setAutoSyncState] = useState(loadClipboardAuto)
  const composingRef = useRef(false)
  const pointRef = useRef({ x: 1, y: 1 })
  const deviceId = device?.connectKey || ''
  const platform = device?.platform === 'android' ? 'android' : 'harmonyos'

  const setAutoSync = useCallback((on: boolean) => {
    setAutoSyncState(on)
    saveClipboardAuto(on)
  }, [])

  useEffect(() => {
    const sync = (): void => setAutoSyncState(loadClipboardAuto())
    window.addEventListener(CLIPBOARD_AUTO_EVENT, sync)
    return () => window.removeEventListener(CLIPBOARD_AUTO_EVENT, sync)
  }, [])

  const rememberPoint = useCallback((x: number, y: number) => {
    pointRef.current = { x, y }
  }, [])

  const sendText = useCallback(async (text: string) => {
    if (!deviceId || !isStreaming || !text) return
    const clipped = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text
    const result = await mirrorInputAPI.injectText(deviceId, clipped, pointRef.current.x, pointRef.current.y)
    if (!result.success) {
      setStatus(result.error || '输入失败')
      return
    }
    setStatus(`已输入 ${clipped.length} 字`)
  }, [deviceId, isStreaming])

  const sendClipboard = useCallback(async (paste = true) => {
    if (!deviceId || !isStreaming) return
    const text = (await readHostClipboard()).slice(0, MAX_TEXT)
    if (!text) {
      setStatus('电脑剪贴板是空的')
      return
    }
    if (platform === 'android') {
      const result = await mirrorInputAPI.setClipboard(deviceId, text, paste)
      if (!result.success) {
        setStatus(result.error || '同步失败')
        return
      }
    } else if (paste) {
      const result = await mirrorInputAPI.injectText(deviceId, text, pointRef.current.x, pointRef.current.y)
      if (!result.success) {
        setStatus(result.error || '发送失败')
        return
      }
    }
    setStatus(`已同步 ${text.length} 字`)
  }, [deviceId, isStreaming, platform])

  const pullClipboard = useCallback(async () => {
    if (!deviceId || !isStreaming || platform !== 'android') return
    const result = await mirrorInputAPI.getClipboard(deviceId)
    if (!result.success) {
      setStatus(result.error || '从手机取回失败')
      toast.error(result.error || '从手机取回失败')
      return
    }
    const text = result.text || ''
    await copyTextToClipboard(text)
    setStatus(`已取回 ${text.length} 字`)
  }, [deviceId, isStreaming, platform])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isStreaming) return
    if (event.key === 'Escape') {
      ;(event.currentTarget as HTMLElement).blur()
      setStatus('键盘未接入')
      return
    }
    if ((event.metaKey || event.ctrlKey) && (event.key === 'v' || event.key === 'V')) {
      event.preventDefault()
      void sendClipboard(true)
      return
    }
    if ((event.metaKey || event.ctrlKey) && (event.key === 'c' || event.key === 'C')) {
      event.preventDefault()
      void pullClipboard()
      return
    }
    if (composingRef.current || event.nativeEvent.isComposing) return
    const named = event.key === 'Backspace' || event.key === 'Enter' || event.key === 'Tab' || event.key.startsWith('Arrow')
    if (named) {
      event.preventDefault()
      void mirrorInputAPI.pressNamedKey(deviceId, event.key === 'Backspace' ? 'backspace' : event.key.toLowerCase())
      return
    }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      void sendText(event.key)
    }
  }, [deviceId, isStreaming, pullClipboard, sendClipboard, sendText])

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true
  }, [])

  const handleCompositionEnd = useCallback((event: CompositionEvent<HTMLDivElement>) => {
    composingRef.current = false
    const text = event.data || ''
    if (text) void sendText(text)
  }, [sendText])

  useEffect(() => {
    if (!isStreaming) setStatus('键盘未接入')
  }, [isStreaming])

  return {
    status,
    autoSync,
    setAutoSync,
    sendClipboard,
    pullClipboard,
    handleKeyDown,
    handleCompositionStart,
    handleCompositionEnd,
    rememberPoint
  }
}
