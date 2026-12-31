// D151 (#9): one conflicted file. Each block shows our side and their side (and the base for diff3) with a button
// per choice; a choice is written by main into the file on disk at once. With no block left, Mark resolved stages the
// file (git add). A file deleted on one side offers Keep file / Delete file.
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { Check, LoaderCircle, SquareArrowOutUpRight } from 'lucide-react'
import { parseConflicts, type ConflictBlock } from '../../../shared/conflictMarkers'
import type { ConflictFile, ConflictPick, Id } from '../../../shared/types'
import { Button } from '../../components/ui/button'
import { ScrollArea } from '../../components/ui/scroll-area'
import { cn } from '../../lib/utils'
import { sideLabel } from './conflictLogic'

function cleanError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
}

function Lines({ lines, tone }: { readonly lines: readonly string[]; readonly tone?: 'ours' | 'theirs' | 'base' }): ReactElement {
  return (
    <pre className={cn(
      'overflow-x-auto whitespace-pre px-3 py-0.5 font-mono text-[12px] leading-5',
      tone === 'ours' && 'bg-emerald-500/10',
      tone === 'theirs' && 'bg-sky-500/10',
      tone === 'base' && 'bg-muted/60 text-muted-foreground',
      tone === undefined && 'text-muted-foreground'
    )}>
      {lines.length === 0 ? <span className="italic opacity-70">(nothing)</span> : lines.join('\n')}
    </pre>
  )
}

function Block({ block, busy, onPick }: { readonly block: ConflictBlock; readonly busy: boolean; readonly onPick: (pick: ConflictPick) => void }): ReactElement {
  const button = (pick: ConflictPick, text: string): ReactElement => (
    <Button type="button" size="xs" variant="outline" disabled={busy} data-conflict-pick={pick} className="text-[11px]" onClick={(): void => onPick(pick)}>
      {text}
    </Button>
  )
  return (
    <div data-conflict-block={block.index} className="my-1 overflow-hidden rounded-md border border-destructive/40">
      <div className="flex items-center justify-between border-b border-border bg-emerald-500/5 px-2 py-0.5 text-[10px] text-muted-foreground">
        <span>Ours{block.oursLabel ? ` · ${block.oursLabel}` : ''}</span>
      </div>
      <Lines lines={block.ours} tone="ours" />
      {block.base !== null ? (
        <>
          <div className="border-y border-border px-2 py-0.5 text-[10px] text-muted-foreground">Base{block.baseLabel ? ` · ${block.baseLabel}` : ''}</div>
          <Lines lines={block.base} tone="base" />
        </>
      ) : null}
      <div className="border-y border-border bg-sky-500/5 px-2 py-0.5 text-[10px] text-muted-foreground">Theirs{block.theirsLabel ? ` · ${block.theirsLabel}` : ''}</div>
      <Lines lines={block.theirs} tone="theirs" />
      <div className="flex flex-wrap gap-1 border-t border-border px-2 py-1.5">
        {button('ours', sideLabel('ours', block.oursLabel))}
        {button('theirs', sideLabel('theirs', block.theirsLabel))}
        {button('both', 'Use both')}
        {block.base !== null ? button('base', 'Use base') : null}
      </div>
    </div>
  )
}

export function ConflictView({ worktreeId, path, contentKey, onChanged, onOpenInEditor }: {
  readonly worktreeId: Id
  readonly path: string
  /** Changes of the list (a new key re-reads the file). */
  readonly contentKey: string
  readonly onChanged: () => void
  readonly onOpenInEditor: () => void
}): ReactElement {
  const [file, setFile] = useState<ConflictFile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect((): (() => void) => {
    let live = true
    window.api.readConflictFile(worktreeId, path).then((next) => { if (live) { setFile(next); setError(null) } }, (e: unknown) => { if (live) setError(cleanError(e)) })
    return (): void => { live = false }
  }, [worktreeId, path, contentKey, reload])

  const run = useCallback(async (action: () => Promise<{ ok: boolean; error?: string }>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (!result.ok) setError(result.error ?? 'That did not work.')
      setReload((n) => n + 1)
      onChanged()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }, [onChanged])

  if (file === null) {
    return error !== null
      ? <p role="alert" data-conflict-error="" className="px-3 py-3 text-xs text-destructive">{error}</p>
      : <p className="px-3 py-3 text-xs text-muted-foreground">Loading the conflict…</p>
  }
  const parsed = file.text === null ? null : parseConflicts(file.text)
  const left = parsed?.blocks.length ?? 0
  const footer = (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-border px-3 py-2">
      <span data-conflict-left="" className="mr-auto text-[11px] text-muted-foreground">
        {file.text === null
          ? (file.tooLarge ? 'Too large to resolve here. Open it in your editor.' : 'Deleted on one side. Keep the file or delete it.')
          : parsed?.malformed === true
            ? 'Broken conflict markers. Fix them in your editor.'
            : left === 0 ? 'No conflict markers left. Mark it resolved to keep this version, or delete the file.' : `${String(left)} conflict${left === 1 ? '' : 's'} left`}
      </span>
      {busy ? <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" /> : null}
      <Button type="button" size="xs" variant="ghost" className="text-[11px]" onClick={onOpenInEditor}>
        <SquareArrowOutUpRight aria-hidden="true" />Open in editor
      </Button>
      {(file.text === null && !file.tooLarge) || (parsed !== null && left === 0 && !parsed.malformed) ? (
        <>
          <Button type="button" size="xs" variant="outline" disabled={busy} data-conflict-mark="delete" className="text-[11px]" onClick={(): void => { void run(() => window.api.markConflictResolved(worktreeId, path, 'delete')) }}>Delete file</Button>
          <Button type="button" size="xs" disabled={busy} data-conflict-mark="keep" className="text-[11px]" onClick={(): void => { void run(() => window.api.markConflictResolved(worktreeId, path, 'keep')) }}>
            <Check aria-hidden="true" />{file.text === null ? 'Keep file' : 'Mark resolved'}
          </Button>
        </>
      ) : (
        <Button type="button" size="xs" disabled={busy || left > 0 || parsed?.malformed === true} data-conflict-mark="keep" className="text-[11px]" onClick={(): void => { void run(() => window.api.markConflictResolved(worktreeId, path, 'keep')) }}>
          <Check aria-hidden="true" />Mark resolved
        </Button>
      )}
    </div>
  )
  return (
    <div data-conflict-view={path} className="flex min-h-0 flex-1 flex-col">
      {error !== null ? <p role="alert" data-conflict-error="" className="shrink-0 px-3 py-1.5 text-xs text-destructive">{error}</p> : null}
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-2 py-1">
          {parsed === null ? null : parsed.segments.map((segment, i) => segment.kind === 'text'
            ? <Lines key={`t${String(i)}`} lines={segment.lines} />
            : <Block key={`c${String(segment.block.index)}`} block={segment.block} busy={busy} onPick={(pick): void => {
                const picks = parsed.blocks.map((b) => (b.index === segment.block.index ? pick : null))
                void run(() => window.api.pickConflictSides(worktreeId, path, picks))
              }} />)}
        </div>
      </ScrollArea>
      {footer}
    </div>
  )
}
