// D123 (#22): shown once after a start that follows a run without a clean quit. Lists what was running; offers
// Restore when Resume on launch did not already start those sessions again. Main window only.
import { useEffect, useState, type ReactElement } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import type { CrashReport } from '../../shared/types'
import { Button } from '@/components/ui/button'
import { crashNoticeText } from './crashNoticeLogic'

export function CrashNotice(): ReactElement | null {
  const [report, setReport] = useState<CrashReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    window.api.getCrashReport().then(
      (value) => { if (alive) setReport(value) },
      () => undefined
    )
    return (): void => { alive = false }
  }, [])

  if (report === null) return null
  const text = crashNoticeText(report)

  const dismiss = (): void => {
    setReport(null)
    void window.api.dismissCrashReport().catch(() => undefined)
  }
  const restore = (): void => {
    setBusy(true)
    window.api.restoreCrashedSessions().then(
      () => setReport(null),
      () => {
        setBusy(false)
        setError('Could not restore the sessions. Open them from the sidebar.')
      }
    )
  }

  return (
    <div className="pointer-events-none fixed bottom-9 right-3 z-40 w-80 max-w-[calc(100vw-1.5rem)]">
      <div
        role="status"
        aria-live="polite"
        data-crash-notice=""
        className="pointer-events-auto flex items-start gap-2 rounded-md border border-border border-l-2 border-l-[var(--status-warning)] bg-card px-3 py-2 text-xs text-foreground shadow-floating"
      >
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[var(--status-warning)]" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{text.title}</p>
          <p className="mt-0.5 text-muted-foreground" data-crash-detail="">{text.detail}</p>
          <ul className="mt-1 list-disc pl-4 text-muted-foreground" data-crash-names="">
            {text.names.map((name, index) => (
              <li key={`${index}-${name}`} className="truncate">{name}</li>
            ))}
            {text.more > 0 ? <li>and {text.more} more</li> : null}
          </ul>
          {text.offerRestore ? (
            <div className="mt-2 flex gap-1.5">
              <Button type="button" size="xs" disabled={busy} onClick={restore} data-crash-restore="">
                Restore
              </Button>
              <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={dismiss}>
                Not now
              </Button>
            </div>
          ) : null}
          {error !== null ? <p role="alert" className="mt-1 text-[var(--destructive)]">{error}</p> : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          data-crash-dismiss=""
          className="size-5 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={dismiss}
        >
          <X className="size-3" aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
