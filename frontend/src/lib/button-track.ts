/**
 * 通用按钮点击埋点：button clicked
 * page viewed 与旧业务事件不走这里。
 */
import { GetAppVersion } from '../../bindings/Hadice/backend/appservice'
import { getMenuLabel } from '@/constants/menu'
import { captureEvent } from '@/lib/posthog'
import { useNavigationStore } from '@/store/navigationStore'

export const BUTTON_CLICKED_EVENT = 'button clicked'

const PSEUDO_MENU_LABELS: Record<string, string> = {
  header: '顶栏',
  footer: '底栏',
  sidebar: '侧栏',
  'web-peek-viewer': '网页看看'
}

const BUTTON_ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/

let cachedVersion = ''
let versionReady: Promise<string> | null = null
let listenerInstalled = false

export function isButtonId(value: string): boolean {
  return BUTTON_ID_RE.test(value)
}

export function trackMenuLabel(menuId: string): string {
  return PSEUDO_MENU_LABELS[menuId] ?? getMenuLabel(menuId)
}

export function readStandaloneState(search = typeof window !== 'undefined' ? window.location.search : ''): {
  standalone: boolean
  page: string
} {
  const sp = new URLSearchParams(search)
  return {
    standalone: sp.get('standalone') === '1',
    page: sp.get('page') || 'device-overview'
  }
}

export function resolveTrackMenu(
  fromEl: Element | null,
  search?: string,
  activeMenu?: string
): { menu_id: string; menu_label: string; is_standalone: boolean } {
  const { standalone, page } = readStandaloneState(search)
  const marked = fromEl?.closest('[data-track-menu]')?.getAttribute('data-track-menu')?.trim()
  const menu_id =
    marked ||
    (standalone ? page : activeMenu || useNavigationStore.getState().activeMenu || 'device-overview')
  return {
    menu_id,
    menu_label: trackMenuLabel(menu_id),
    is_standalone: standalone
  }
}

export function readButtonTrackAttrs(button: Element): { button_id: string; button_label: string } | null {
  if (!(button instanceof HTMLElement)) return null
  if (
    button.hasAttribute('disabled') ||
    button.hasAttribute('data-disabled') ||
    button.getAttribute('aria-disabled') === 'true'
  ) {
    return null
  }
  const button_id = button.getAttribute('data-button-id')?.trim() || ''
  if (!button_id || !isButtonId(button_id)) return null
  const button_label =
    button.getAttribute('data-button-label')?.trim() ||
    button.getAttribute('aria-label')?.trim() ||
    button.getAttribute('title')?.trim() ||
    button.textContent?.replace(/\s+/g, ' ').trim() ||
    ''
  if (!button_label) return null
  return { button_id, button_label }
}

export function primeAppVersion(): Promise<string> {
  if (versionReady) return versionReady
  versionReady = GetAppVersion()
    .then((version) => {
      cachedVersion = version || ''
      return cachedVersion
    })
    .catch(() => {
      cachedVersion = ''
      return cachedVersion
    })
  return versionReady
}

export async function captureButtonClicked(
  button: Element,
  search?: string,
  activeMenu?: string
): Promise<void> {
  const attrs = readButtonTrackAttrs(button)
  if (!attrs) return
  const menu = resolveTrackMenu(button, search, activeMenu)
  const current_version = cachedVersion || (await primeAppVersion())
  captureEvent(BUTTON_CLICKED_EVENT, {
    ...menu,
    ...attrs,
    current_version
  })
}

function onDocumentClick(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return
  const button =
    target.closest('button') || target.closest('[role="menuitemradio"][data-button-id]')
  if (!button) return
  void captureButtonClicked(button)
}

export function initButtonTracking(): void {
  if (typeof window === 'undefined' || listenerInstalled) return
  listenerInstalled = true
  void primeAppVersion()
  document.addEventListener('click', onDocumentClick, true)
}
