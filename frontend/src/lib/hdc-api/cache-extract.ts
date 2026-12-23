import * as App from '../../../bindings/Hadice/backend/appservice.js'

export interface CacheExtractApp {
  packageName: string
  appName: string
  running: boolean
}

export interface CacheExtractItem {
  store: string
  path: string
  key: string
  value: string
  kind: string
}

export interface CacheExtractResult {
  items: CacheExtractItem[]
  files: string[]
  warning?: string
}

export interface CacheExtractKeyRef {
  path: string
  key: string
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
          path: String(it.path || ''),
          key: String(it.key || ''),
          value: String(it.value ?? ''),
          kind: String(it.kind || ''),
        })),
        files: res?.files || [],
        warning: res?.warning || undefined,
      }
    } catch (error) {
      throw new Error(unwrapError(error))
    }
  },

  updateKey: async (
    deviceId: string,
    platform: string,
    packageName: string,
    filePath: string,
    key: string,
    value: string
  ): Promise<void> => {
    try {
      await App.UpdateDeviceCacheKey(deviceId, platform, packageName, filePath, key, value)
    } catch (error) {
      throw new Error(unwrapError(error))
    }
  },

  deleteKeys: async (
    deviceId: string,
    platform: string,
    packageName: string,
    targets: CacheExtractKeyRef[]
  ): Promise<void> => {
    try {
      await App.DeleteDeviceCacheKeys(deviceId, platform, packageName, targets)
    } catch (error) {
      throw new Error(unwrapError(error))
    }
  },
}
