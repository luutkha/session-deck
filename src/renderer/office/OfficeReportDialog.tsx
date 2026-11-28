// Office mode (D102): the markdown viewer of the Office screen. D105: the same viewer shows a completion report and the
// release notes, so both open with the app's sanitized MarkdownView and the same Copy button.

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

/** Which viewer this is: the e2e scripts and the styles identify them by a data attribute. */
export type OfficeMarkdownKind = 'report' | 'release-notes'

export interface OfficeMarkdownDialogProps {
  readonly open: boolean
  readonly title: string
  /** One muted line under the title (the report time, the saved path). */
  readonly subtitle: string
  readonly markdown: string | null
  readonly loading: boolean
  readonly error: string | null
  readonly kind: OfficeMarkdownKind
  /** The session a relative link resolves against (the report's developer); empty for release notes. */
  readonly sessionId?: string
  readonly onOpenChange: (open: boolean) => void
}

export function OfficeMarkdownDialog(props: OfficeMarkdownDialogProps): ReactElement {
  const { open, title, subtitle, markdown, loading, error, kind, sessionId, onOpenChange } = props
  const [copied, setCopied] = useState<boolean>(false)

  // A new document starts with an honest "Copy" again.
  useEffect((): void => {
    setCopied(false)
  }, [markdown])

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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-office-report-dialog={kind === 'report' ? '' : undefined}
        data-office-release-notes={kind === 'release-notes' ? '' : undefined}
        className="flex max-h-[85vh] flex-col sm:max-w-2xl"
      >
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle className="truncate">{title}</DialogTitle>
          <DialogDescription className="truncate" title={subtitle}>
            {subtitle}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border/60 bg-background/40">
          {loading ? (
            <p className="px-3 py-4 text-[12px] text-muted-foreground">Loading...</p>
          ) : error !== null ? (
            <p role="alert" className="px-3 py-4 text-[12px] text-destructive">
              {error}
            </p>
          ) : markdown !== null ? (
            <MarkdownView content={markdown} truncated={false} sessionId={sessionId ?? ''} />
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

  const taskId = task?.id ?? null
  const reportAt = task?.report?.at

  useEffect((): (() => void) | undefined => {
    if (!open || taskId === null) return undefined
    let cancelled = false
    setMarkdown(null)
    setError(null)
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

  return (
    <OfficeMarkdownDialog
      open={open && task !== null}
      kind="report"
      title={task?.title ?? 'Report'}
      subtitle={reportAt !== undefined ? new Date(reportAt).toLocaleString() : ''}
      markdown={markdown}
      loading={loading}
      error={error}
      sessionId={task?.developerSession ?? ''}
      onOpenChange={onOpenChange}
    />
  )
}
