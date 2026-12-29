import * as App from '../../../bindings/Hadice/backend/appservice'

export interface AppSqlApp {
  packageName: string
  appName: string
  running: boolean
}

export interface AppSqlFile {
  name: string
  path: string
  size: number
  wal: boolean
}

export interface AppSqlSnapshot {
  dir: string
  files: AppSqlFile[]
  warning?: string
  pulled: string
}

export interface AppSqlQueryResult {
  columns: string[]
  rows: string[][]
}

function unwrapError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

export const appSqliteAPI = {
  listApps: async (deviceId: string, platform: string): Promise<AppSqlApp[]> => {
    const rows = await App.ListAppSqlApps(deviceId, platform)
    return (rows || []).map((row) => ({
      packageName: String(row.packageName || ''),
      appName: String(row.appName || row.packageName || ''),
      running: Boolean(row.running)
    })).filter((row) => row.packageName)
  },
  pullSnapshot: async (deviceId: string, platform: string, packageName: string): Promise<AppSqlSnapshot> => {
    try {
      const res = await App.PullAppSqlSnapshot(deviceId, platform, packageName)
      return {
        dir: String(res?.dir || ''),
        files: (res?.files || []).map((f) => ({
          name: String(f.name || ''),
          path: String(f.path || ''),
          size: Number(f.size || 0),
          wal: Boolean(f.wal)
        })),
        warning: res?.warning || undefined,
        pulled: String(res?.pulled || '')
      }
    } catch (error) {
      throw new Error(unwrapError(error))
    }
  },
  listTables: async (dbPath: string): Promise<string[]> => {
    const rows = await App.ListAppSqlTables(dbPath)
    return (rows || []).map((row) => String(row.name || '')).filter(Boolean)
  },
  queryTable: async (dbPath: string, table: string): Promise<AppSqlQueryResult> => {
    const res = await App.QueryAppSqlTable(dbPath, table, 100)
    return { columns: res?.columns || [], rows: res?.rows || [] }
  },
  query: async (dbPath: string, sqlText: string): Promise<AppSqlQueryResult> => {
    try {
      const res = await App.QueryAppSql(dbPath, sqlText)
      return { columns: res?.columns || [], rows: res?.rows || [] }
    } catch (error) {
      throw new Error(unwrapError(error))
    }
  },
  clearSnapshot: async (dir: string): Promise<void> => {
    if (!dir) return
    await App.ClearAppSqlSnapshot(dir)
  },
  stopPull: async (): Promise<void> => {
    await App.StopAppSqlPull()
  }
}
