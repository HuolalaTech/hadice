/**
 * 应用主题工具：一级亮暗 + 二级强调色
 */
import type { CSSProperties } from 'react'

export const APP_MODES = ['dark', 'light'] as const
export type AppMode = (typeof APP_MODES)[number]

export const APP_ACCENTS = [
  'default',
  'ocean',
  'violet',
  'emerald',
  'teal',
  'amber',
  'coral',
  'rose',
  'graphite'
] as const
export type AppAccent = (typeof APP_ACCENTS)[number]

export const MODE_LABELS: Record<AppMode, string> = {
  dark: '暗色',
  light: '亮色'
}

export const ACCENT_LABELS: Record<AppAccent, string> = {
  default: '默认',
  ocean: '海蓝',
  violet: '紫罗兰',
  emerald: '翡翠',
  teal: '青湖',
  amber: '琥珀',
  coral: '珊瑚',
  rose: '樱粉',
  graphite: '石墨'
}

/** 色点预览，给底栏菜单用 */
export const ACCENT_SWATCH: Record<AppAccent, string> = {
  default: 'oklch(0.65 0.16 49)',
  ocean: 'oklch(0.62 0.14 240)',
  violet: 'oklch(0.62 0.16 300)',
  emerald: 'oklch(0.62 0.14 155)',
  teal: 'oklch(0.62 0.12 190)',
  amber: 'oklch(0.7 0.15 70)',
  coral: 'oklch(0.66 0.16 35)',
  rose: 'oklch(0.66 0.16 10)',
  graphite: 'oklch(0.55 0.02 260)'
}

/** zustand persist 的 storage key（与 themeStore 一致） */
export const THEME_STORAGE_KEY = 'hadice-theme'

export const DEFAULT_MODE: AppMode = 'dark'
export const DEFAULT_ACCENT: AppAccent = 'default'

const ACCENT_CLASS_LIST = APP_ACCENTS.map((id) => `accent-${id}`)

export function parseAppMode(value: unknown): AppMode {
  return APP_MODES.includes(value as AppMode) ? (value as AppMode) : DEFAULT_MODE
}

export function parseAppAccent(value: unknown): AppAccent {
  return APP_ACCENTS.includes(value as AppAccent) ? (value as AppAccent) : DEFAULT_ACCENT
}

/** 兼容旧存储：theme=light/dark/forest/ocean/amber */
export function migrateLegacyTheme(value: unknown): { mode: AppMode; accent: AppAccent } {
  if (value === 'light') return { mode: 'light', accent: 'default' }
  if (value === 'dark') return { mode: 'dark', accent: 'default' }
  if (value === 'forest') return { mode: 'dark', accent: 'emerald' }
  if (value === 'ocean') return { mode: 'dark', accent: 'ocean' }
  if (value === 'amber') return { mode: 'dark', accent: 'amber' }
  return { mode: DEFAULT_MODE, accent: DEFAULT_ACCENT }
}

export function isDarkTheme(mode: AppMode): boolean {
  return mode !== 'light'
}

export interface TerminalThemeColors {
  background: string
  foreground: string
  cursor: string
  cursorAccent?: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

export interface ChartChrome {
  grid: string
  axis: string
  label: string
  memoryStroke: string
  tooltipStyle: CSSProperties
}

const DARK_TERMINAL: TerminalThemeColors = {
  background: '#0a0a0b',
  foreground: '#fafafa',
  cursor: '#fafafa',
  cursorAccent: '#0a0a0b',
  black: '#000000',
  red: '#ef4444',
  green: '#22c55e',
  yellow: '#eab308',
  blue: '#3b82f6',
  magenta: '#a855f7',
  cyan: '#06b6d4',
  white: '#fafafa',
  brightBlack: '#525252',
  brightRed: '#ef4444',
  brightGreen: '#22c55e',
  brightYellow: '#eab308',
  brightBlue: '#3b82f6',
  brightMagenta: '#a855f7',
  brightCyan: '#06b6d4',
  brightWhite: '#ffffff'
}

const LIGHT_TERMINAL: TerminalThemeColors = {
  background: '#fafafa',
  foreground: '#171717',
  cursor: '#171717',
  cursorAccent: '#fafafa',
  black: '#000000',
  red: '#dc2626',
  green: '#16a34a',
  yellow: '#ca8a04',
  blue: '#2563eb',
  magenta: '#9333ea',
  cyan: '#0891b2',
  white: '#fafafa',
  brightBlack: '#737373',
  brightRed: '#ef4444',
  brightGreen: '#22c55e',
  brightYellow: '#eab308',
  brightBlue: '#3b82f6',
  brightMagenta: '#a855f7',
  brightCyan: '#06b6d4',
  brightWhite: '#ffffff'
}

const LIGHT_CHART: ChartChrome = {
  grid: '#e5e5e5',
  axis: '#737373',
  label: '#737373',
  memoryStroke: '#171717',
  tooltipStyle: {
    backgroundColor: '#ffffff',
    border: '1px solid #e5e5e5',
    borderRadius: '6px',
    fontSize: '10px',
    lineHeight: '14px',
    padding: '4px 6px',
    color: '#171717'
  }
}

const DARK_CHART: ChartChrome = {
  grid: '#333',
  axis: '#666',
  label: '#888',
  memoryStroke: '#ffffff',
  tooltipStyle: {
    backgroundColor: '#1a1a1a',
    border: '1px solid #333',
    borderRadius: '6px',
    fontSize: '10px',
    lineHeight: '14px',
    padding: '4px 6px'
  }
}

interface StoredThemeState {
  mode?: unknown
  accent?: unknown
  theme?: unknown
}

export function readStoredAppearance(): { mode: AppMode; accent: AppAccent } {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY)
    if (!raw) return { mode: DEFAULT_MODE, accent: DEFAULT_ACCENT }
    const parsed = JSON.parse(raw) as { state?: StoredThemeState } | string
    if (typeof parsed === 'string') return migrateLegacyTheme(parsed)
    const state = parsed?.state
    if (state?.mode != null || state?.accent != null) {
      return { mode: parseAppMode(state.mode), accent: parseAppAccent(state.accent) }
    }
    return migrateLegacyTheme(state?.theme)
  } catch {
    return { mode: DEFAULT_MODE, accent: DEFAULT_ACCENT }
  }
}

function applyThemeClass(el: HTMLElement, mode: AppMode, accent: AppAccent): void {
  el.classList.remove('dark', 'light', 'forest', 'ocean', 'amber', ...ACCENT_CLASS_LIST)
  el.classList.add(mode, `accent-${accent}`)
}

export function applyDocumentTheme(mode: AppMode, accent: AppAccent): void {
  applyThemeClass(document.documentElement, mode, accent)
  if (document.body) applyThemeClass(document.body, mode, accent)

  void import('../../wailsjs/runtime/runtime')
    .then((runtime) => {
      if (isDarkTheme(mode)) runtime.WindowSetDarkTheme()
      else runtime.WindowSetLightTheme()
    })
    .catch(() => {
      // ignore: browser / unbound runtime
    })
}

/** 在 React 渲染前调用，避免首屏闪错主题 */
export function initTheme(): void {
  const { mode, accent } = readStoredAppearance()
  applyDocumentTheme(mode, accent)
}

export function getTerminalTheme(mode: AppMode): TerminalThemeColors {
  return mode === 'light' ? LIGHT_TERMINAL : DARK_TERMINAL
}

export function getChartChrome(mode: AppMode): ChartChrome {
  return mode === 'light' ? LIGHT_CHART : DARK_CHART
}
