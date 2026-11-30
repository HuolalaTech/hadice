import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { LogLevel } from '@/types/hdc'

export type ViewMode = 'terminal' | 'list'

export interface SuppressionRule {
  id: string
  tag: string
  level?: LogLevel
  enabled: boolean
}

interface LogViewState {
  viewMode: ViewMode
  setViewMode: (mode: ViewMode) => void
  toggleViewMode: () => void

  levelFilter: string[]
  tagFilter: string
  keywordFilter: string
  useRegex: boolean
  setFilters: (filters: Partial<Pick<LogViewState, 'levelFilter' | 'tagFilter' | 'keywordFilter' | 'useRegex'>>) => void

  hilogSuppressionRules: SuppressionRule[]
  logcatSuppressionRules: SuppressionRule[]
  addSuppressionRule: (platform: 'harmonyos' | 'android', rule: SuppressionRule) => void
  removeSuppressionRule: (platform: 'harmonyos' | 'android', ruleId: string) => void
  toggleSuppressionRule: (platform: 'harmonyos' | 'android', ruleId: string) => void

  dedupEnabled: boolean
  setDedupEnabled: (enabled: boolean) => void
  aggregationEnabled: boolean
  setAggregationEnabled: (enabled: boolean) => void
}

/**
 * 日志视图 Store
 * 管理日志显示模式、过滤规则和噪声抑制配置
 * 显示偏好存入 localStorage，筛选条件和屏蔽规则保存在内存中
 */
export const useLogViewStore = create<LogViewState>()(
  persist(
    (set) => ({
      viewMode: 'terminal',
      setViewMode: (mode) => set({ viewMode: mode }),
      toggleViewMode: () =>
        set((s) => ({ viewMode: s.viewMode === 'terminal' ? 'list' : 'terminal' })),

      levelFilter: ['W'],
      tagFilter: '',
      keywordFilter: '',
      useRegex: false,
      setFilters: (filters) => set(filters),

      hilogSuppressionRules: [],
      logcatSuppressionRules: [],
      addSuppressionRule: (platform, rule) =>
        set((s) =>
          platform === 'harmonyos'
            ? { hilogSuppressionRules: [...s.hilogSuppressionRules, rule] }
            : { logcatSuppressionRules: [...s.logcatSuppressionRules, rule] }
        ),
      removeSuppressionRule: (platform, ruleId) =>
        set((s) =>
          platform === 'harmonyos'
            ? {
                hilogSuppressionRules: s.hilogSuppressionRules.filter(
                  (r) => r.id !== ruleId
                ),
              }
            : {
                logcatSuppressionRules: s.logcatSuppressionRules.filter(
                  (r) => r.id !== ruleId
                ),
              }
        ),
      toggleSuppressionRule: (platform, ruleId) =>
        set((s) =>
          platform === 'harmonyos'
            ? {
                hilogSuppressionRules: s.hilogSuppressionRules.map((r) =>
                  r.id === ruleId ? { ...r, enabled: !r.enabled } : r
                ),
              }
            : {
                logcatSuppressionRules: s.logcatSuppressionRules.map((r) =>
                  r.id === ruleId ? { ...r, enabled: !r.enabled } : r
                ),
              }
        ),

      dedupEnabled: false,
      setDedupEnabled: (enabled) => set({ dedupEnabled: enabled }),
      aggregationEnabled: false,
      setAggregationEnabled: (enabled) => set({ aggregationEnabled: enabled }),
    }),
    {
      name: 'hadice-log-view',
      version: 1,
      migrate: (persisted) => {
        const preferences = persisted as Pick<LogViewState, 'viewMode' | 'dedupEnabled' | 'aggregationEnabled'>
        return {
          viewMode: preferences.viewMode ?? 'terminal',
          dedupEnabled: preferences.dedupEnabled ?? false,
          aggregationEnabled: preferences.aggregationEnabled ?? false,
        }
      },
      partialize: (state) => ({
        viewMode: state.viewMode,
        dedupEnabled: state.dedupEnabled,
        aggregationEnabled: state.aggregationEnabled,
      }),
    }
  )
)
