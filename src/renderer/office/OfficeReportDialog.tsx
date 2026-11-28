// Office mode (D102): the completion report viewer. Loads the markdown through officeReadReport when it opens (main
// marks the report read then) and renders it with the app's sanitized MarkdownView.

import { useEffect, useState, type ReactElement } from 'react'
import type { OfficeTaskView } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { MarkdownView } from '../code/changes/MarkdownView'

export interface OfficeReportDialogProps {
  /** The task whose report is shown; null = nothing selected. */
  readonly task: OfficeTaskView | null
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  /** Loads (and marks read) the report markdown. Rejects on failure. */
  readonly readReport: (taskId: string) => Promise<string>
}

export function OfficeReportDialog(props: OfficeReportDialogProps): ReactElement {
  const { task, open, onOpenChange, readReport } = props
  const [markdown, setMarkdown] = useState<string | null>(null)
  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<boolean>(false)

  const taskId = task?.id ?? null
  const reportAt = task?.report?.at
  // Plain fields, not the task objects: a snapshot push while the dialog is open must not reload the report.
  const sessionId = task?.developerSession ?? ''

  useEffect((): (() => void) | undefined => {
    if (!open || taskId === null) return undefined
    let cancelled = false
    setMarkdown(null)
    setError(null)
    setCopied(false)
    setLoading(true)
    void readReport(taskId).then(
      (text: string): void => {
        if (cancelled) return
        setMarkdown(text)
        setLoading(false)
      },
      (err: unknown): void => {
        if (cancelled) return
        setError(errorMessage(err))
        setLoading(false)
      }
    )
    return (): void => {
      cancelled = true
    }
  }, [open, taskId, readReport])

  async function copy(): Promise<void> {
    if (markdown === null) return
    try {
      await navigator.clipboard.writeText(markdown)
      setCopied(true)
    } catch {
      // The clipboard can be unavailable (no focus); the button then simply stays "Copy" instead of claiming success.
      setCopied(false)
    }
  }

  return (
    <Dialog open={open && task !== null} onOpenChange={onOpenChange}>
      <DialogContent
        data-office-report-dialog=""
        className="flex max-h-[85vh] flex-col sm:max-w-2xl"
      >
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle className="truncate">{task?.title ?? 'Report'}</DialogTitle>
          <DialogDescription>
            {reportAt !== undefined ? new Date(reportAt).toLocaleString() : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border/60 bg-background/40">
          {loading ? (
            <p className="px-3 py-4 text-[12px] text-muted-foreground">Loading the report...</p>
          ) : error !== null ? (
            <p role="alert" className="px-3 py-4 text-[12px] text-destructive">
              {error}
            </p>
          ) : markdown !== null ? (
            <MarkdownView content={markdown} truncated={false} sessionId={sessionId} />
          ) : null}
        </div>

        <DialogFooter className="shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={markdown === null}
            onClick={(): void => {
              void copy()
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
