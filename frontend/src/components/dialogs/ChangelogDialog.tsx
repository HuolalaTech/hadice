import React, { useEffect, useRef } from 'react'
import { ScrollText, X } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { CHANGELOG_RELEASES } from '@/lib/changelog'

interface ChangelogDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentVersion: string
}

export function ChangelogDialog({ open, onOpenChange, currentVersion }: ChangelogDialogProps): React.JSX.Element {
  const currentRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!open) return
    const id = window.setTimeout(() => currentRef.current?.scrollIntoView({ block: 'start' }), 40)
    return () => window.clearTimeout(id)
  }, [open, currentVersion])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[80vh] [&>button]:hidden">
        <DialogHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <DialogTitle className="flex items-center gap-2">
            <ScrollText className="h-5 w-5 text-primary" />
            更新日志
          </DialogTitle>
          <Button data-button-id="close" data-button-label="关闭" title="关闭" aria-label="关闭" variant="ghost" size="icon" className="h-8 w-8" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" />
          </Button>
        </DialogHeader>
        <ScrollArea className="h-[60vh] pr-3">
          <div className="space-y-5">
            {CHANGELOG_RELEASES.map((rel) => {
              const current = !!currentVersion && rel.version === currentVersion
              const title = rel.version === 'Unreleased' ? '未发布' : rel.version
              return (
                <section key={`${rel.version}-${rel.date}`} ref={current ? currentRef : undefined} className={current ? 'rounded-md border border-primary/25 bg-primary/5 p-3' : undefined}>
                  <h3 className="mb-2 flex items-baseline gap-2 text-sm font-semibold">
                    <span>{title}</span>
                    {rel.date && <span className="text-xs font-normal text-muted-foreground">{rel.date}</span>}
                    {current && <span className="text-xs font-normal text-primary">当前版本</span>}
                  </h3>
                  {rel.sections.map((sec, i) => (
                    <div key={`${sec.title}-${i}`} className="mb-2 last:mb-0">
                      {sec.title && <div className="mb-1 text-xs font-medium text-muted-foreground">{sec.title}</div>}
                      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                        {sec.items.map((item, j) => <li key={j}>{item}</li>)}
                      </ul>
                    </div>
                  ))}
                </section>
              )
            })}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}
