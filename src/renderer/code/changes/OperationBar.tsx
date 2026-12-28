// D123 (#9): a merge / rebase / cherry-pick / revert stopped in this worktree: how many files still conflict, and
// Continue (once none do) or Abort (asks first).
import { useState, type ReactElement } from 'react'
import { GitMerge, LoaderCircle } from 'lucide-react'
import type { Id, WorktreeChanges } from '../../../shared/types'
import { Button } from '../../components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { abortConfirmText, conflictCount, continueLabel, operationText } from './conflictLogic'

function cleanError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
}

export function OperationBar({ worktreeId, changes, onChanged }: {
  readonly worktreeId: Id
  readonly changes: WorktreeChanges | null
  readonly onChanged: () => void
}): ReactElement | null {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmAbort, setConfirmAbort] = useState(false)
  const text = operationText(changes)
  const operation = changes?.operation
  if (text === null || operation === undefined) return null
  const left = conflictCount(changes)
  async function run(action: () => Promise<{ ok: boolean; error?: string }>): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (!result.ok) setError(result.error ?? 'That did not work.')
      else setConfirmAbort(false)
      onChanged()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-operation-bar={operation} role="status" className="shrink-0 border-b border-border bg-destructive/5 px-3 py-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <GitMerge className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <span data-operation-text="" className="min-w-0 flex-1 text-[11px] text-foreground/90">{text}</span>
        {busy ? <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" /> : null}
        <Button type="button" size="xs" variant="ghost" disabled={busy} data-operation-abort="" className="text-[11px]" onClick={(): void => setConfirmAbort(true)}>Abort</Button>
        <Button type="button" size="xs" disabled={busy || left > 0} data-operation-continue="" className="text-[11px]" title={left > 0 ? 'Resolve every conflicted file first' : undefined} onClick={(): void => { void run(() => window.api.continueWorktreeOperation(worktreeId)) }}>
          {continueLabel(operation)}
        </Button>
      </div>
      {error !== null ? <p role="alert" data-operation-error="" className="pt-1 text-[11px] text-destructive">{error}</p> : null}
      <Dialog open={confirmAbort} onOpenChange={(open): void => { if (!open) setConfirmAbort(false) }}>
        <DialogContent className="max-w-md sm:max-w-md" data-operation-abort-confirm="">
          <DialogHeader>
            <DialogTitle className="text-sm">Abort</DialogTitle>
            <DialogDescription className="text-xs">{abortConfirmText(operation)}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" className="text-xs" onClick={(): void => setConfirmAbort(false)}>Cancel</Button>
            <Button type="button" variant="destructive" size="sm" className="text-xs" data-operation-abort-ok="" disabled={busy} onClick={(): void => { void run(() => window.api.abortWorktreeOperation(worktreeId)) }}>Abort</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
