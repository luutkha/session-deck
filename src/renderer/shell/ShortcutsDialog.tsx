// D142: the keyboard shortcuts sheet (Ctrl+/ or the palette's "Keyboard shortcuts"): every app hotkey, grouped,
// with a filter box. The rows come from shortcutCatalog.ts.
import { useMemo, useState, type ReactElement } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { filterShortcuts, SHORTCUT_GROUPS, shortcutCatalog, type ShortcutEntry } from './shortcutCatalog'

export interface ShortcutsDialogProps {
  readonly onOpenChange: (open: boolean) => void
}

export function ShortcutsDialog({ onOpenChange }: ShortcutsDialogProps): ReactElement {
  const [query, setQuery] = useState('')
  const catalog = useMemo(() => shortcutCatalog(), [])
  const rows = filterShortcuts(catalog, query)
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100vh-4rem)] flex-col sm:max-w-xl" data-shortcuts-dialog="">
        <DialogHeader>
          <DialogTitle className="text-sm">Keyboard shortcuts</DialogTitle>
          <DialogDescription className="text-xs">What each app hotkey does and where it works.</DialogDescription>
        </DialogHeader>
        <Input
          value={query}
          onChange={(event): void => setQuery(event.target.value)}
          placeholder="Filter, e.g. grid or shift+t"
          aria-label="Filter shortcuts"
          data-shortcuts-filter=""
          className="h-8 text-xs"
          autoFocus
        />
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          {rows.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground" data-shortcuts-empty="">
              No shortcut matches “{query.trim()}”.
            </p>
          ) : (
            SHORTCUT_GROUPS.map((group) => {
              const inGroup = rows.filter((row) => row.group === group)
              return inGroup.length === 0 ? null : <ShortcutGroupRows key={group} group={group} rows={inGroup} />
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ShortcutGroupRows({ group, rows }: { readonly group: string; readonly rows: readonly ShortcutEntry[] }): ReactElement {
  return (
    <section className="pb-3" aria-label={group}>
      <h3 className="pb-1 text-[11px] font-medium text-muted-foreground">{group}</h3>
      <ul className="divide-y divide-border rounded-md border border-border">
        {rows.map((row) => (
          <li key={`${row.keys}-${row.label}`} className="flex items-center justify-between gap-4 px-3 py-1.5" data-shortcut-row="">
            <span className="min-w-0">
              <span className="block text-xs text-foreground">{row.label}</span>
              {row.where !== undefined ? <span className="block text-[11px] text-muted-foreground">{row.where}</span> : null}
            </span>
            <kbd className="shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
              {row.keys}
            </kbd>
          </li>
        ))}
      </ul>
    </section>
  )
}
