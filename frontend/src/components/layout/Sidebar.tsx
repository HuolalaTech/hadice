import React, { useEffect, useRef, useState } from 'react'
import { ChevronsLeft, ChevronsRight, SquareArrowOutUpRight } from 'lucide-react'
import { cn, NAV_HIGHLIGHT_CLS } from '@/lib/utils'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from '@/components/ui/tooltip'
import { menuItems } from '@/constants/menu'
import { captureEvent } from '@/lib/posthog'
import { APP_LAYOUT_ENABLED } from '@/modules/appLayout/enabled'
import { usePanelStore } from '@/store/panelStore'
import { useDeviceStore } from '@/store/deviceStore'
import * as BackendApp from '../../../bindings/Hadice/backend/appservice'
import { EventsOn } from '../../../wailsjs/runtime/runtime'

interface SidebarProps {
  activeMenu: string
  onMenuChange: (menuId: string) => void
}

const STORAGE_KEY = 'hadice-sidebar-collapsed'
const EXPANDED_WIDTH = 160
const COLLAPSED_WIDTH = 52
const WIDTH_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const WIDTH_MS = 220
/** 色块滑动：起步快、收尾慢，走合成层避免主线程卡顿 */
const HIGHLIGHT_MS = 280
const HIGHLIGHT_EASE = 'cubic-bezier(0, 0.55, 0.15, 1)'

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 左侧导航栏组件
 * 保持平铺原序；已脱离至独立窗口的菜单保留并显示外链徽标，点击直接聚焦该窗口
 */
export function Sidebar({ activeMenu, onMenuChange }: SidebarProps): React.JSX.Element {
  const { panelOpenMap, refreshPanelState } = usePanelStore()
  const selectedDevice = useDeviceStore((s) => s.selectedDevice)
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  const [animating, setAnimating] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isHarmonyOS = selectedDevice?.platform === 'harmonyos'

  useEffect(() => {
    refreshPanelState()
    window.addEventListener('focus', refreshPanelState)
    const unlisten = EventsOn('navigateToPage', (menuId: string) => {
      usePanelStore.getState().setPanelOpen(menuId, false)
      window.setTimeout(() => {
        void refreshPanelState()
      }, 150)
    })
    return () => {
      window.removeEventListener('focus', refreshPanelState)
      if (typeof unlisten === 'function') unlisten()
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [refreshPanelState])

  const harmonyOnlyMenuIds = ['network-capture']
  const androidOnlyMenuIds = ['android-network-capture']
  const visibleItems = menuItems.filter(
    (item) =>
      (item.id !== 'app-layout' || APP_LAYOUT_ENABLED) &&
      (isHarmonyOS || !harmonyOnlyMenuIds.includes(item.id)) &&
      (!isHarmonyOS || !androidOnlyMenuIds.includes(item.id))
  )

  const activeIdx = visibleItems.findIndex(
    (item) => item.id === activeMenu && !(panelOpenMap[item.id] ?? false)
  )
  const highlightY = 10 + Math.max(0, activeIdx) * 36

  function toggleCollapsed(): void {
    setAnimating(true)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setAnimating(false), WIDTH_MS + 40)

    setCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(STORAGE_KEY, next ? '1' : '0')
      } catch {
        // ignore
      }
      return next
    })
  }

  return (
    <aside
      data-track-menu="sidebar"
      className="relative border-r border-border bg-surface-subtle flex flex-col overflow-hidden shrink-0"
      style={{
        width: collapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH,
        transition: `width ${WIDTH_MS}ms ${WIDTH_EASE}`,
        willChange: animating ? 'width' : 'auto',
        contain: 'layout style'
      }}
    >
      <TooltipProvider delayDuration={200}>
        <ScrollArea className="flex-1">
          <nav className={cn('relative py-2.5 space-y-1', collapsed ? 'px-1.5' : 'px-2.5')}>
            {/* 高亮块：py-2.5(10) 起步，项高 32(h-8) + space-y-1(4) = 36 步进 */}
            <div
              aria-hidden
              className={cn('pointer-events-none absolute h-8 rounded-md', NAV_HIGHLIGHT_CLS)}
              style={{
                top: 0,
                left: collapsed ? 6 : 10,
                right: collapsed ? 6 : 10,
                opacity: activeIdx < 0 ? 0 : 1,
                transform: `translate3d(0, ${highlightY}px, 0)`,
                transition: `transform ${HIGHLIGHT_MS}ms ${HIGHLIGHT_EASE}, opacity 160ms ease, left ${WIDTH_MS}ms ${WIDTH_EASE}, right ${WIDTH_MS}ms ${WIDTH_EASE}`,
                willChange: 'transform'
              }}
            />
            {visibleItems.map((item) => {
              const Icon = item.icon
              const isDetached = panelOpenMap[item.id] ?? false
              const isActive = !isDetached && activeMenu === item.id
              const button = (
                <button data-button-id={item.id} data-button-label={item.label}
                  type="button"
                  onClick={() => {
                    if (isDetached) {
                      const deviceKey =
                        useDeviceStore.getState().selectedDevice?.connectKey ?? ''
                      void BackendApp.OpenPanelWindowWithDevice(item.id, item.label, deviceKey)
                      return
                    }
                    if (isActive) return
                    captureEvent('menu used', {
                      menu_id: item.id,
                      menu_label: item.label,
                      from_menu: activeMenu
                    })
                    onMenuChange(item.id)
                  }}
                  className={cn(
                    'relative w-full h-8 flex items-center rounded-md text-ui font-medium transition-colors duration-150',
                    collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5',
                    'hover:bg-accent/60',
                    isActive
                      ? 'text-primary'
                      : isDetached
                        ? 'text-muted-foreground/70 hover:text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                  )}
                  aria-label={isDetached ? `${item.label}（已在独立窗口打开）` : item.label}
                >
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      isActive ? 'text-primary' : 'text-muted-foreground'
                    )}
                  />
                  <span
                    className={cn(
                      'whitespace-nowrap overflow-hidden flex-1 text-left',
                      collapsed ? 'w-0 opacity-0 pointer-events-none flex-none' : 'opacity-100'
                    )}
                    style={{
                      transition: collapsed
                        ? 'opacity 100ms ease-out'
                        : `opacity 150ms ease-out ${WIDTH_MS - 100}ms`
                    }}
                    aria-hidden={collapsed}
                  >
                    {item.label}
                  </span>
                  {!collapsed && isDetached && (
                    <SquareArrowOutUpRight
                      className="h-3 w-3 shrink-0 text-primary/80"
                      aria-hidden="true"
                    />
                  )}
                  {collapsed && isDetached && (
                    <span
                      className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary"
                      aria-hidden="true"
                    />
                  )}
                </button>
              )

              if (!collapsed && !isDetached) {
                return <React.Fragment key={item.id}>{button}</React.Fragment>
              }

              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>{button}</TooltipTrigger>
                  <TooltipContent side="right">
                    {isDetached ? `${item.label}（独立窗口中，点击聚焦）` : item.label}
                  </TooltipContent>
                </Tooltip>
              )
            })}
          </nav>
        </ScrollArea>

        <div className={cn('border-t border-border p-1.5', collapsed && 'px-1.5')}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button data-button-id={collapsed ? 'expand-menu' : 'collapse-menu'} data-button-label={collapsed ? '展开菜单' : '折叠菜单'}
                variant="ghost"
                size="sm"
                className={cn(
                  'w-full h-7 text-muted-foreground hover:text-foreground',
                  collapsed ? 'px-0' : 'justify-between px-2'
                )}
                onClick={toggleCollapsed}
                title={collapsed ? '展开菜单' : '折叠菜单'}
                aria-label={collapsed ? '展开菜单' : '折叠菜单'}
              >
                {!collapsed && <span className="text-xs">折叠</span>}
                {collapsed ? (
                  <ChevronsRight className="h-3.5 w-3.5 mx-auto" />
                ) : (
                  <ChevronsLeft className="h-3.5 w-3.5" />
                )}
              </Button>
            </TooltipTrigger>
            {collapsed && <TooltipContent side="right">展开菜单</TooltipContent>}
          </Tooltip>
        </div>
      </TooltipProvider>
    </aside>
  )
}
