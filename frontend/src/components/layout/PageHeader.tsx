import React from 'react'
import { cn } from '@/lib/utils'

interface PageHeaderProps {
  icon?: React.ReactNode
  title: string
  description?: string
  leftExtra?: React.ReactNode
  actions?: React.ReactNode
  className?: string
}

/**
 * 桌面工作台统一页面顶栏（18px 主标题 + 右侧操作区）
 */
export function PageHeader({
  icon,
  title,
  description,
  leftExtra,
  actions,
  className
}: PageHeaderProps): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 pb-1',
        className
      )}
    >
      <div className="flex items-center gap-2 min-w-0">
        {icon && <span className="shrink-0 text-primary">{icon}</span>}
        <div className="min-w-0">
          <h1 className="text-lg font-semibold leading-6 tracking-tight truncate">
            {title}
          </h1>
          {description && (
            <p className="text-xs text-muted-foreground truncate">{description}</p>
          )}
        </div>
        {leftExtra}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
      )}
    </div>
  )
}
