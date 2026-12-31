// D151 (#3): "Ask to review" (the whole worktree or the open file) and "Ask to fix" (one hunk) send a prompt to the
// worktree's agent session through main (wake/start it, type it when idle, else queue it behind the running turn).
import { useCallback, useState, type ReactElement } from 'react'
import { X } from 'lucide-react'
import type { Id } from '../../../shared/types'
import { Button } from '../../components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Textarea } from '../../components/ui/textarea'
import { cn } from '../../lib/utils'

export interface AskNotice {
  readonly kind: 'ok' | 'error'
  readonly text: string
}

function cleanError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
}

export function useAskAgent(sessionId: Id | null): {
  readonly notice: AskNotice | null
  readonly busy: boolean
  readonly send: (text: string) => Promise<boolean>
  readonly dismiss: () => void
} {
  const [notice, setNotice] = useState<AskNotice | null>(null)
  const [busy, setBusy] = useState(false)
  const send = useCallback(async (text: string): Promise<boolean> => {
    if (sessionId === null) return false
    setBusy(true)
    try {
      const result = await window.api.sendPromptToSession(sessionId, text)
      // Jarvis's wording points at its own tools; the person just needs what happened.
      setNotice({ kind: 'ok', text: result.replace(/\s*Check it with read_screen\.?$/, '').replace(/use read_screen and press_keys to answer it/, 'answer it in its terminal') })
      return true
    } catch (error) {
      setNotice({ kind: 'error', text: cleanError(error) })
      return false
    } finally {
      setBusy(false)
    }
  }, [sessionId])
  return { notice, busy, send, dismiss: useCallback((): void => setNotice(null), []) }
}

export function AskNoticeLine({ notice, onDismiss }: { readonly notice: AskNotice | null; readonly onDismiss: () => void }): ReactElement | null {
  if (notice === null) return null
  return (
    <div role={notice.kind === 'error' ? 'alert' : 'status'} data-ask-notice={notice.kind} className={cn('flex shrink-0 items-start gap-1.5 border-t border-border px-3 py-1.5 text-[11px]', notice.kind === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
      <span className="min-w-0 flex-1 break-words">{notice.text}</span>
      <button type="button" aria-label="Dismiss" className="shrink-0 text-muted-foreground hover:text-foreground" onClick={onDismiss}>
        <X className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}

/** The instruction box of "Ask to fix" (empty = fix any bug in the block). */
export function FixDialog({ open, path, sessionName, onSend, onCancel }: {
  readonly open: boolean
  readonly path: string
  readonly sessionName: string
  readonly onSend: (instruction: string) => void
  readonly onCancel: () => void
}): ReactElement {
  const [text, setText] = useState('')
  return (
    <Dialog open={open} onOpenChange={(next): void => { if (!next) { setText(''); onCancel() } }}>
      <DialogContent className="max-w-md sm:max-w-md" data-fix-dialog="">
        <DialogHeader>
          <DialogTitle className="text-sm">Ask to fix this block</DialogTitle>
          <DialogDescription className="text-xs">{`${sessionName} gets the block of ${path} and your note. Leave it empty to ask for any bug to be fixed.`}</DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          aria-label="What should change"
          data-fix-instruction=""
          placeholder="What should change? (optional)"
          rows={3}
          value={text}
          className="text-xs"
          onChange={(e): void => setText(e.target.value)}
          onKeyDown={(e): void => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSend(text); setText('') }
          }}
        />
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" className="text-xs" onClick={(): void => { setText(''); onCancel() }}>Cancel</Button>
          <Button type="button" size="sm" className="text-xs" data-fix-send="" onClick={(): void => { onSend(text); setText('') }}>Send</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
