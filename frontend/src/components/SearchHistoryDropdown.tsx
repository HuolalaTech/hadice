import React from 'react'
import { Clock, X } from 'lucide-react'

interface SearchHistoryDropdownProps {
  items: string[]
  onPick: (item: string) => void
  onRemove: (item: string) => void
}

export function SearchHistoryDropdown({
  items,
  onPick,
  onRemove,
}: SearchHistoryDropdownProps): React.JSX.Element {
  return (
    <div
      className="absolute top-full left-0 right-0 mt-1 z-50 max-h-52 overflow-y-auto rounded-md border border-border bg-popover shadow-lg"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="p-1">
        {items.map((item) => (
          <div
            key={item}
            className="flex items-center gap-1.5 rounded-md px-2 py-1.5 cursor-pointer hover:bg-accent"
            onClick={() => onPick(item)}
          >
            <Clock className="h-3 w-3 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-popover-foreground">
              {item}
            </span>
            <button data-button-id="delete-search-history" data-button-label="删除此搜索记录"
              type="button"
              className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground/40 hover:bg-destructive/10 hover:text-destructive"
              title="删除此搜索记录"
              aria-label={`删除搜索记录 ${item}`}
              onClick={(e) => {
                e.stopPropagation()
                onRemove(item)
              }}
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
