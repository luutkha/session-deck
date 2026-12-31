// D151 (#8): "Compared with base (main) ▾" under the Changes header; the picker compares the worktree with another
// branch, tag or commit (main resolves and saves it on the worktree, so every window follows).
import { useEffect, useState, type ReactElement } from 'react'
import { ChevronDown, GitCompare } from 'lucide-react'
import type { CompareChoices, Id, WorktreeChanges } from '../../../shared/types'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { cn } from '../../lib/utils'
import { compareLabel, compareOptions, typedRef, type CompareOption } from './compareLogic'

function cleanError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
}

export function CompareBar({ worktreeId, changes, onChanged }: {
  readonly worktreeId: Id
  readonly changes: WorktreeChanges | null
  readonly onChanged: () => void
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [choices, setChoices] = useState<CompareChoices | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect((): (() => void) | undefined => {
    if (!open) return undefined
    let live = true
    setQuery('')
    setError(null)
    window.api.worktreeCompareChoices(worktreeId).then((next) => { if (live) setChoices(next) }, (e: unknown) => { if (live) setError(cleanError(e)) })
    return (): void => { live = false }
  }, [open, worktreeId])

  async function pick(ref: string | null): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await window.api.setWorktreeCompareRef(worktreeId, ref)
      setOpen(false)
      onChanged()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const options = compareOptions(choices, query)
  const groups = (['Branches', 'Tags', 'Commits'] as const).map((group) => ({ group, items: options.filter((o) => o.group === group) }))
  const custom = changes?.compareRef !== undefined
  const row = (key: string, label: string, onPick: () => void, selected: boolean, mono = false): ReactElement => (
    <li key={key}>
      <button
        type="button"
        data-compare-option={key}
        disabled={busy}
        className={cn('w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-accent', selected && 'bg-accent/60 font-medium', mono && 'font-mono')}
        onClick={onPick}
      >
        {label}
      </button>
    </li>
  )

  return (
    <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border px-2 text-[11px] text-muted-foreground">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-compare-picker=""
            aria-label="Choose what to compare with"
            className={cn('flex min-w-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-accent hover:text-foreground', custom && 'text-amber-500')}
          >
            <GitCompare className="size-3 shrink-0" aria-hidden="true" />
            <span data-compare-label="" className="min-w-0 truncate">{compareLabel(changes)}</span>
            <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 p-2" data-compare-popover="">
          <input
            autoFocus
            data-compare-input=""
            aria-label="Branch, tag or commit"
            placeholder="Branch, tag or commit (Enter)"
            value={query}
            className="mb-2 w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs text-foreground outline-none focus:border-ring"
            onChange={(e): void => setQuery(e.target.value)}
            onKeyDown={(e): void => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              const exact = options.find((o: CompareOption) => o.ref === query.trim())
              const ref = exact?.ref ?? typedRef(query)
              if (ref === null) setError('Type a branch, tag or commit.')
              else void pick(ref)
            }}
          />
          {error !== null ? <p role="alert" data-compare-error="" className="mb-2 text-xs text-destructive">{error}</p> : null}
          <ul className="max-h-72 overflow-y-auto">
            {row('base', `Base (${changes?.baseBranch ?? choices?.baseBranch ?? 'merge-base'})`, () => { void pick(null) }, !custom)}
            {groups.map(({ group, items }) => items.length === 0 ? null : (
              <li key={group}>
                <p className="px-2 pb-0.5 pt-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{group}</p>
                <ul>{items.map((o) => row(o.ref, o.label, () => { void pick(o.ref) }, changes?.compareRef === o.ref, group === 'Commits'))}</ul>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  )
}
