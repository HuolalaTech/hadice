import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  applyDocumentTheme,
  DEFAULT_ACCENT,
  DEFAULT_MODE,
  migrateLegacyTheme,
  parseAppAccent,
  parseAppMode,
  readStoredAppearance,
  THEME_STORAGE_KEY,
  type AppAccent,
  type AppMode
} from '@/lib/theme'

interface ThemeState {
  mode: AppMode
  accent: AppAccent
  setMode: (mode: AppMode) => void
  setAccent: (accent: AppAccent) => void
  toggleMode: () => void
}

function applyAndSet(
  set: (partial: Partial<ThemeState>) => void,
  mode: AppMode,
  accent: AppAccent
): void {
  applyDocumentTheme(mode, accent)
  set({ mode, accent })
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      mode: DEFAULT_MODE,
      accent: DEFAULT_ACCENT,
      setMode: (mode) => applyAndSet(set, parseAppMode(mode), get().accent),
      setAccent: (accent) => applyAndSet(set, get().mode, parseAppAccent(accent)),
      toggleMode: () => get().setMode(get().mode === 'dark' ? 'light' : 'dark')
    }),
    {
      name: THEME_STORAGE_KEY,
      partialize: (state) => ({ mode: state.mode, accent: state.accent }),
      merge: (persisted, current) => {
        const raw = (persisted ?? {}) as { mode?: unknown; accent?: unknown; theme?: unknown }
        const migrated =
          raw.mode == null && raw.accent == null && raw.theme != null
            ? migrateLegacyTheme(raw.theme)
            : { mode: parseAppMode(raw.mode), accent: parseAppAccent(raw.accent) }
        return { ...current, ...migrated }
      },
      onRehydrateStorage: () => (state) => {
        if (!state) return
        applyDocumentTheme(parseAppMode(state.mode), parseAppAccent(state.accent))
      }
    }
  )
)

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_STORAGE_KEY || !event.newValue) return
    try {
      const next = readStoredAppearance()
      const cur = useThemeStore.getState()
      if (cur.mode === next.mode && cur.accent === next.accent) return
      applyDocumentTheme(next.mode, next.accent)
      useThemeStore.setState(next)
    } catch {
      // ignore malformed storage
    }
  })
}
