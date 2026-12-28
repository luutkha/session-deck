// D123 (#18): the morning brief. At start (main window; per-viewer "Show at start", default on) when something
// happened since the last brief seen; on demand from the palette for the last 24 hours. Local data only, no tokens.
import { useEffect, useState, type ReactElement } from 'react'
import type { Id, MorningBrief } from '../../shared/types'
import { Button } from '../components/ui/button'
import { Checkbox } from '../components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog'
import { BRIEF_START_DELAY_MS, briefWorthShowingAtStart, briefHeadline, money, readBriefAtStart, subscribeMorningBrief, writeBriefAtStart } from './briefLogic'

function Section({ title, tone, rows, onOpen }: {
  readonly title: string
  readonly tone: 'alert' | 'warn' | 'plain'
  readonly rows: readonly { readonly sessionId: Id; readonly name: string; readonly detail: string }[]
  readonly onOpen: (id: Id) => void
}): ReactElement | null {
  if (rows.length === 0) return null
  const dot = tone === 'alert' ? 'bg-destructive' : tone === 'warn' ? 'bg-amber-500' : 'bg-status-success'
  return (
    <section className="flex flex-col gap-1" data-brief-section={title}>
      <h3 className="flex items-center gap-1.5 text-[12px] font-medium">
        <span className={`size-1.5 rounded-full ${dot}`} aria-hidden="true" />
        {title}
      </h3>
      {rows.map((row) => (
        <button
          key={row.sessionId}
          type="button"
          data-brief-row={row.sessionId}
          className="flex w-full min-w-0 items-baseline gap-2 rounded-md border border-border/60 px-3 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          onClick={(): void => onOpen(row.sessionId)}
        >
          <span className="shrink-0 text-[13px] font-semibold">{row.name}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{row.detail}</span>
        </button>
      ))}
    </section>
  )
}

export function MorningBriefDialog({ onOpenSession }: { readonly onOpenSession: (id: Id) => void }): ReactElement {
  const [brief, setBrief] = useState<MorningBrief | null>(null)
  const [atStart, setAtStart] = useState<boolean>(readBriefAtStart)

  useEffect((): (() => void) => {
    let live = true
    const timer = setTimeout(() => {
      if (!readBriefAtStart()) return
      window.api.getMorningBrief('start').then((next) => { if (live && briefWorthShowingAtStart(next)) setBrief(next) }, () => undefined)
    }, BRIEF_START_DELAY_MS)
    const stop = subscribeMorningBrief(() => {
      window.api.getMorningBrief('day').then((next) => { if (live) setBrief(next) }, () => undefined)
    })
    return (): void => { live = false; clearTimeout(timer); stop() }
  }, [])

  const close = (): void => {
    setBrief(null)
    void window.api.markMorningBriefSeen().catch(() => undefined)
  }
  const open = (id: Id): void => {
    close()
    onOpenSession(id)
  }

  return (
    <Dialog open={brief !== null} onOpenChange={(next): void => { if (!next) close() }}>
      <DialogContent data-morning-brief="" className="sm:max-w-[560px]">
        {brief !== null ? (
          <>
            <DialogHeader>
              <DialogTitle>Morning brief</DialogTitle>
              <DialogDescription data-brief-headline="">{briefHeadline(brief)}</DialogDescription>
            </DialogHeader>
            <div className="flex max-h-[55vh] flex-col gap-3 overflow-y-auto">
              <Section title="Needs you" tone="alert" onOpen={open} rows={brief.needsYou.map((n) => ({ sessionId: n.sessionId, name: n.name, detail: 'Waiting for your answer' }))} />
              <Section title="Stopped" tone="warn" onOpen={open} rows={brief.stopped.map((s) => ({ sessionId: s.sessionId, name: s.name, detail: s.why === 'limit' ? 'Hit the usage limit' : 'The program exited' }))} />
              <Section title="Finished" tone="plain" onOpen={open} rows={brief.finished.map((f) => ({ sessionId: f.sessionId, name: f.name, detail: `${String(f.count)} turn${f.count === 1 ? '' : 's'}${f.lastPrompt ? ` · ${f.lastPrompt.replace(/\s+/g, ' ')}` : ''}` }))} />
              <Section title="Queued prompts" tone="plain" onOpen={open} rows={brief.queued.map((q) => ({ sessionId: q.sessionId, name: q.name, detail: `${String(q.count)} waiting` }))} />
              <p className="text-xs text-muted-foreground" data-brief-cost="">
                {`Cost in this time ${money(brief.costUsd)} · today ${money(brief.costTodayUsd)}${brief.sleeping > 0 ? ` · ${String(brief.sleeping)} asleep` : ''}`}
              </p>
            </div>
            <DialogFooter className="items-center sm:justify-between">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox
                  data-brief-at-start=""
                  checked={atStart}
                  onCheckedChange={(checked): void => { const on = checked === true; setAtStart(on); writeBriefAtStart(on) }}
                />
                Show at start
              </label>
              <Button type="button" variant="outline" onClick={close}>Close</Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
