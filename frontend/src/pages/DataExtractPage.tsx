import React, { useState } from 'react'
import { Database } from 'lucide-react'
import { WindowToggleButton } from '@/components/layout/WindowToggleButton'
import { HelpToggleButton } from '@/components/layout/HelpToggleButton'
import { ThemeSlideTabs } from '@/components/layout/ThemeSlideTabs'
import { NoDeviceState } from '@/components/layout/NoDeviceState'
import { useDeviceStore } from '@/store/deviceStore'
import { CacheExtractPage } from './CacheExtractPage'
import { AppSqlitePage } from './AppSqlitePage'

type DataExtractTab = 'cache' | 'sqlite'

const TABS = [
  { id: 'cache', label: '缓存', buttonId: 'data-extract-cache' },
  { id: 'sqlite', label: '数据库', buttonId: 'data-extract-sqlite' }
] as const

/**
 * 数据提取：缓存 KV 与应用 SQLite 放在同一面板，用水滴滑块切换。
 */
export function DataExtractPage(): React.JSX.Element {
  const { selectedDevice } = useDeviceStore()
  const [tab, setTab] = useState<DataExtractTab>('cache')

  if (!selectedDevice) {
    return (
      <div className="p-3 h-full flex flex-col">
        <div className="mb-2">
          <h1 className="text-xl font-bold flex items-center gap-2.5">
            <Database className="h-6 w-6 text-primary" />
            数据提取
            <WindowToggleButton />
            <HelpToggleButton />
          </h1>
        </div>
        <div className="flex-1 flex items-center justify-center">
          <NoDeviceState icon={<Database className="h-16 w-16 mx-auto mb-4 opacity-50" />} />
        </div>
      </div>
    )
  }

  return (
    <div className="p-3 h-full flex flex-col min-h-0">
      <div className="mb-2 flex items-center gap-3 flex-shrink-0">
        <h1 className="text-xl font-bold flex items-center gap-2.5">
          <Database className="h-6 w-6 text-primary" />
          数据提取
          <WindowToggleButton />
          <HelpToggleButton />
        </h1>
        <ThemeSlideTabs
          value={tab}
          onChange={(id) => setTab(id as DataExtractTab)}
          items={TABS}
        />
      </div>
      <div className={tab === 'cache' ? 'flex-1 min-h-0' : 'hidden'}>
        <CacheExtractPage embedded />
      </div>
      <div className={tab === 'sqlite' ? 'flex-1 min-h-0' : 'hidden'}>
        <AppSqlitePage embedded />
      </div>
    </div>
  )
}
