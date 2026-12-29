import React, { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

export interface ThemeSlideTabItem {
  id: string
  label: string
  buttonId: string
  badge?: React.ReactNode
}

interface ThemeSlideTabsProps {
  value: string
  onChange: (id: string) => void
  items: readonly ThemeSlideTabItem[]
}

interface TabBox { x: number; y: number; w: number; h: number }

const STRETCH_MS = 170
const SETTLE_MS = 300
const DROP_EASE = 'cubic-bezier(0.22, 1.2, 0.36, 1)'

/** 抓包一级视图切换：文字保持原色，滑块用淡主题色，切换时先拉长再收成水滴落到目标 */
export function ThemeSlideTabs({ value, onChange, items }: ThemeSlideTabsProps): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement>(null)
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const readyRef = useRef(false)
  const timersRef = useRef<number[]>([])
  const phaseRef = useRef<'idle' | 'stretch' | 'settle'>('idle')
  const [box, setBox] = useState<TabBox>({ x: 0, y: 0, w: 0, h: 0 })
  const [phase, setPhase] = useState<'idle' | 'stretch' | 'settle'>('idle')

  const setPhaseBoth = (next: 'idle' | 'stretch' | 'settle'): void => {
    phaseRef.current = next
    setPhase(next)
  }

  const measure = (id: string): TabBox | null => {
    const btn = btnRefs.current[id]
    if (!btn) return null
    return { x: btn.offsetLeft, y: btn.offsetTop, w: btn.offsetWidth, h: btn.offsetHeight }
  }

  useLayoutEffect(() => {
    const next = measure(value)
    if (!next) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!readyRef.current || reduce) {
      readyRef.current = true
      setBox(next)
      setPhaseBoth('idle')
      return
    }
    timersRef.current.forEach((id) => window.clearTimeout(id))
    setBox((prev) => {
      if (prev.w <= 0) return next
      const left = Math.min(prev.x, next.x)
      const right = Math.max(prev.x + prev.w, next.x + next.w)
      return { x: left, y: next.y, w: right - left, h: next.h }
    })
    setPhaseBoth('stretch')
    timersRef.current = [
      window.setTimeout(() => { setBox(next); setPhaseBoth('settle') }, STRETCH_MS),
      window.setTimeout(() => setPhaseBoth('idle'), STRETCH_MS + SETTLE_MS)
    ]
    return () => { timersRef.current.forEach((id) => window.clearTimeout(id)) }
  }, [value])

  useLayoutEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const sync = (): void => {
      if (phaseRef.current !== 'idle') return
      const next = measure(value)
      if (next) setBox(next)
    }
    const ro = new ResizeObserver(sync)
    ro.observe(wrap)
    for (const it of items) {
      const el = btnRefs.current[it.id]
      if (el) ro.observe(el)
    }
    return () => ro.disconnect()
  }, [value, items])

  const moving = phase !== 'idle'
  return (
    <div ref={wrapRef} className="relative inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute bg-primary/8 ring-1 ring-inset ring-primary/16 dark:bg-primary/12 dark:ring-primary/22',
          phase === 'stretch' ? 'rounded-[999px]' : 'rounded-md'
        )}
        style={{
          left: box.x,
          top: box.y,
          width: box.w,
          height: box.h,
          opacity: box.w > 0 ? 1 : 0,
          transform: phase === 'stretch' ? 'scaleY(0.9)' : 'scaleY(1)',
          transformOrigin: 'center',
          transition: moving
            ? `left ${phase === 'stretch' ? STRETCH_MS : SETTLE_MS}ms ${DROP_EASE}, width ${phase === 'stretch' ? STRETCH_MS : SETTLE_MS}ms ${DROP_EASE}, border-radius 180ms ease, transform 180ms ease, opacity 120ms ease`
            : 'opacity 120ms ease'
        }}
      />
      {items.map((it) => {
        const active = it.id === value
        return (
          <button
            key={it.id}
            ref={(el) => { btnRefs.current[it.id] = el }}
            data-button-id={it.buttonId}
            data-button-label={it.label}
            type="button"
            onClick={() => onChange(it.id)}
            className={cn(
              'relative z-10 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <span>{it.label}</span>
            {it.badge}
          </button>
        )
      })}
    </div>
  )
}
