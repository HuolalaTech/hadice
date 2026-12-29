import { useEffect, useRef, useState } from 'react'
import { copyTextToClipboard } from '@/lib/clipboard'
import {
  CLIPBOARD_AUTO_EVENT,
  CLIPBOARD_SYNC_MAX,
  decideClipboardSync,
  loadClipboardAuto,
  readHostClipboard,
  type ClipSyncState
} from '@/lib/clipboard-sync'
import { mirrorInputAPI } from '@/lib/hdc-api/mirror-input'

export function useClipboardAutoSync(
  device: { connectKey: string; platform?: string } | null
): void {
  const [autoSync, setAutoSync] = useState(loadClipboardAuto)
  const stateRef = useRef<ClipSyncState>({ lastHost: '', lastDevice: '', seeded: false })
  const busyRef = useRef(false)
  const deviceId = device?.connectKey || ''
  const isAndroid = device?.platform === 'android'

  useEffect(() => {
    const sync = (): void => setAutoSync(loadClipboardAuto())
    window.addEventListener(CLIPBOARD_AUTO_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(CLIPBOARD_AUTO_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  useEffect(() => {
    stateRef.current = { lastHost: '', lastDevice: '', seeded: false }
    if (!autoSync || !deviceId || !isAndroid) return
    let stopped = false
    const tick = async (): Promise<void> => {
      if (stopped || busyRef.current) return
      busyRef.current = true
      try {
        const host = (await readHostClipboard()).slice(0, CLIPBOARD_SYNC_MAX)
        const pulled = await mirrorInputAPI.getClipboard(deviceId)
        if (stopped || !pulled.success) return
        const phone = String(pulled.text || '').slice(0, CLIPBOARD_SYNC_MAX)
        const action = decideClipboardSync(host, phone, stateRef.current)
        stateRef.current = action.next
        if (action.type === 'toDevice') {
          const sent = await mirrorInputAPI.setClipboard(deviceId, action.text, false)
          if (!sent.success) stateRef.current = { lastHost: host, lastDevice: phone, seeded: true }
        } else if (action.type === 'toHost') {
          const ok = await copyTextToClipboard(action.text)
          if (!ok) stateRef.current = { lastHost: host, lastDevice: phone, seeded: true }
        }
      } finally {
        busyRef.current = false
      }
    }
    void tick()
    const timer = window.setInterval(() => { void tick() }, 1200)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [autoSync, deviceId, isAndroid])
}
