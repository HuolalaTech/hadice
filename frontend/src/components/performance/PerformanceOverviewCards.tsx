import React, { useEffect, useState, useRef } from 'react'
import { Cpu, MemoryStick, Wifi, Monitor } from 'lucide-react'
import { ANIMATION_CONFIG } from '@/hooks/useChartAnimation'
import { formatBytes } from '@/lib/format'
import type { CardAnimations } from '@/hooks/useChartAnimation'
import type {
  CpuDetailInfo,
  MemoryDetailInfo,
  GraphicsInfo
} from '@/types/hdc'

/**
 * 概览卡片组件 - 使用 memo 优化，避免不必要的重新渲染
 * 添加动画效果：数值变化时的过渡动画和图标脉冲动画
 */
const OverviewCard = React.memo(function OverviewCard({
  icon: Icon,
  title,
  value,
  subValue,
  color,
  animate = false
}: {
  icon: React.ElementType
  title: string
  value: string
  subValue?: string
  color: string
  animate?: boolean
}): React.JSX.Element {
  const prevValueRef = useRef(value)
  const [isAnimating, setIsAnimating] = useState(false)

  // 检测数值变化，触发动画
  useEffect(() => {
    if (value !== prevValueRef.current && animate) {
      setIsAnimating(true)
      const timer = setTimeout(() => setIsAnimating(false), ANIMATION_CONFIG.duration)
      prevValueRef.current = value
      return () => clearTimeout(timer)
    }
    prevValueRef.current = value
    return undefined
  }, [value, animate])

  return (
    <div className="flex items-center gap-3 p-3 rounded-lg bg-card border border-border transition-colors duration-150 hover:bg-surface-subtle">
      <div className={`p-2 rounded-lg ${color} flex-shrink-0`}>
        <Icon className="h-4 w-4" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-xs text-muted-foreground mb-0.5">{title}</p>
        <p
          className={`text-lg font-semibold font-mono tabular-nums leading-tight transition-colors duration-150 ${
            isAnimating ? 'text-primary' : 'text-foreground'
          }`}
        >
          {value}
        </p>
        {subValue && (
          <p className="text-xs text-muted-foreground font-mono tabular-nums mt-0.5 truncate">{subValue}</p>
        )}
      </div>
    </div>
  )
}, (prevProps, nextProps) => {
  // 自定义比较函数，只在关键属性变化时重新渲染
  return (
    prevProps.value === nextProps.value &&
    prevProps.subValue === nextProps.subValue &&
    prevProps.animate === nextProps.animate
  )
})

/**
 * 性能概览卡片组件
 */
export function PerformanceOverviewCards({
  cpuInfo,
  memoryInfo,
  graphicsInfo,
  networkSpeed,
  currentFps,
  uptime,
  cardAnimations
}: {
  cpuInfo: CpuDetailInfo | null
  memoryInfo: MemoryDetailInfo | null
  graphicsInfo: GraphicsInfo | null
  networkSpeed: { rx: number; tx: number }
  currentFps: number
  uptime: { uptime: string; uptimeDays: number; loadAverage: string }
  cardAnimations: CardAnimations
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-3 flex-shrink-0">
      <OverviewCard
        icon={Cpu}
        title="CPU 使用率"
        value={`${cpuInfo?.total.toFixed(1) || 0}%`}
        subValue={`负载: ${uptime.loadAverage || '-'}`}
        color="bg-orange-500/12 text-orange-600 dark:text-orange-400"
        animate={cardAnimations.cpu}
      />
      <OverviewCard
        icon={MemoryStick}
        title="内存使用"
        value={`${formatBytes(memoryInfo?.used || 0)}`}
        subValue={`总计: ${formatBytes(memoryInfo?.total || 0)} | Swap: ${formatBytes(memoryInfo?.swapUsed || 0)}`}
        color="bg-cyan-500/12 text-cyan-700 dark:text-cyan-400"
        animate={cardAnimations.memory}
      />
      <OverviewCard
        icon={Wifi}
        title="网络速率"
        value={`↓${formatBytes(networkSpeed.rx)}/s`}
        subValue={`↑${formatBytes(networkSpeed.tx)}/s`}
        color="bg-blue-500/12 text-blue-600 dark:text-blue-400"
        animate={cardAnimations.network}
      />
      <OverviewCard
        icon={Monitor}
        title="帧率"
        value={`${currentFps} FPS`}
        subValue={`GPU: ${graphicsInfo?.gpuRenderer || '-'}`}
        color="bg-purple-500/12 text-purple-700 dark:text-purple-400"
        animate={cardAnimations.fps}
      />
    </div>
  )
}

