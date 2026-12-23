import * as App from '../../../bindings/Hadice/backend/appservice.js'

export interface CacheExtractApp {
  packageName: string
  appName: string
  running: boolean
}

export interface CacheExtractItem {
  store: string
  key: string
  value: string
}

export interface CacheExtractResult {
  items: CacheExtractItem[]
  files: string[]
  warning?: string
}

function unwrapError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

export const cacheExtractAPI = {
  listApps: async (deviceId: string, platform: string): Promise<CacheExtractApp[]> => {
    try {
      const rows = await App.ListCacheExtractApps(deviceId, platform)
      return (rows || []).map((row) => ({
        packageName: String(row.packageName || ''),
        appName: String(row.appName || row.packageName || ''),
        running: Boolean(row.running),
      })).filter((row) => row.packageName)
    } catch (error) {
      throw new Error(unwrapError(error))
    }
  },

  extract: async (deviceId: string, platform: string, packageName: string): Promise<CacheExtractResult> => {
    try {
      const res = await App.ExtractDeviceCache(deviceId, platform, packageName)
      return {
        items: (res?.items || []).map((it) => ({
          store: String(it.store || ''),
          key: String(it.key || ''),
          value: String(it.value ?? ''),
        })),
        files: res?.files || [],
        warning: res?.warning || undefined,
      }
    } catch (error) {
      throw new Error(unwrapError(error))
    }
  },
}
