import { Clipboard } from '@wailsio/runtime'

export const CLIPBOARD_AUTO_KEY = 'hadice-mirror-clipboard-auto'
export const CLIPBOARD_AUTO_EVENT = 'hadice-clipboard-auto'
export const CLIPBOARD_SYNC_MAX = 64 * 1024

export interface ClipSyncState {
  lastHost: string
  lastDevice: string
  seeded: boolean
}

export type ClipSyncAction =
  | { type: 'none'; next: ClipSyncState }
  | { type: 'toDevice'; text: string; next: ClipSyncState }
  | { type: 'toHost'; text: string; next: ClipSyncState }

export interface ClipboardDevice {
  connectKey: string
  platform?: string
  status?: string
}

export function pickAndroidClipboardDevice(
  selected: ClipboardDevice | null,
  devices: ClipboardDevice[]
): ClipboardDevice | null {
  const online = devices.filter((d) => d.platform === 'android' && d.status === 'Connected')
  if (selected?.platform === 'android' && selected.status === 'Connected') {
    return online.find((d) => d.connectKey === selected.connectKey) ?? selected
  }
  return online[0] ?? null
}

export function loadClipboardAuto(): boolean {
  try {
    return localStorage.getItem(CLIPBOARD_AUTO_KEY) !== '0'
  } catch {
    return true
  }
}

export function saveClipboardAuto(on: boolean): void {
  try { localStorage.setItem(CLIPBOARD_AUTO_KEY, on ? '1' : '0') } catch { /* ignore */ }
  window.dispatchEvent(new Event(CLIPBOARD_AUTO_EVENT))
}

export async function readHostClipboard(): Promise<string> {
  try {
    return String((await Clipboard.Text()) || '')
  } catch {
    try {
      return String((await navigator.clipboard.readText()) || '')
    } catch {
      return ''
    }
  }
}

export function decideClipboardSync(host: string, device: string, state: ClipSyncState): ClipSyncAction {
  const nextBase = { lastHost: host, lastDevice: device, seeded: true }
  if (!state.seeded) return { type: 'none', next: nextBase }
  const hostChanged = host !== state.lastHost
  const deviceChanged = device !== state.lastDevice
  if (hostChanged && host && host !== device) {
    return { type: 'toDevice', text: host, next: { lastHost: host, lastDevice: host, seeded: true } }
  }
  if (deviceChanged && device && device !== host) {
    return { type: 'toHost', text: device, next: { lastHost: device, lastDevice: device, seeded: true } }
  }
  return { type: 'none', next: nextBase }
}
