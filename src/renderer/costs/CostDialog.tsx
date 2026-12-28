// The cost report (D51), a dashboard since D123 (#13): totals, a 7/14/30-day cost chart, tokens per day from the Claude
// transcripts, and the cost by session, agent or folder (tokens by model).
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { Id, Session, TokenReport } from '../../shared/types'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/ui/dialog'
import { ScrollArea } from '../components/ui/scroll-area'
import { cn } from '../lib/utils'
import { formatCost } from '../usage/usageLogic'
import { CostBars } from './CostBars'
import { COST_RANGES, costTotals, dailyCosts, formatTokens, groupedCosts, sessionCostRows, tokenTotal, type CostRange } from './costLogic'
import { useCostTurns } from './useCostTurns'

export interface CostDialogProps {
  readonly open: boolean
  readonly sessions: readonly Session[]
  readonly onOpenChange: (open: boolean) => void
  readonly onOpenSession: (id: Id) => void
}

type Breakdown = 'session' | 'agent' | 'folder' | 'model'
const BREAKDOWNS: readonly [Breakdown, string][] = [['session', 'Session'], ['agent', 'Agent'], ['folder', 'Folder'], ['model', 'Model (tokens)']]
const RANGE_KEY = 'sessiondeck.costs.range'

function readRange(): CostRange {
  try {
    const n = Number(localStorage.getItem(RANGE_KEY))
    return (COST_RANGES as readonly number[]).includes(n) ? (n as CostRange) : 14
  } catch {
    return 14
  }
}

function money(value: number): string {
  return value > 0 ? formatCost(value) : '$0.00'
}

function Tile({ label, value, testId }: { readonly label: string; readonly value: string; readonly testId: string }): ReactElement {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md border border-border px-3 py-2" data-cost-tile={testId}>
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="text-lg font-semibold tabular-nums">{value}</span>
    </div>
  )
}

function Segmented<T extends string | number>({ value, options, onChange, name }: {
  readonly value: T
  readonly options: readonly (readonly [T, string])[]
  readonly onChange: (next: T) => void
  readonly name: string
}): ReactElement {
  return (
    <div role="group" aria-label={name} className="flex shrink-0 items-center rounded-md border border-border p-0.5">
      {options.map(([v, text]) => (
        <button
          key={String(v)}
          type="button"
          aria-pressed={v === value}
          data-segment={`${name}:${String(v)}`}
          className={cn('rounded px-2 py-0.5 text-[11px]', v === value ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}
          onClick={(): void => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

export function CostDialog({ open, sessions, onOpenChange, onOpenSession }: CostDialogProps): ReactElement {
  const ids = useMemo(() => sessions.map((s) => s.id), [sessions])
  const { bySession, loading } = useCostTurns(ids, open)
  const [range, setRange] = useState<CostRange>(readRange)
  const [breakdown, setBreakdown] = useState<Breakdown>('session')
  const [tokens, setTokens] = useState<TokenReport | null>(null)
  // The clock is read when the data changes, so "today" is right after midnight on the next refresh.
  const now = useMemo(() => Date.now(), [bySession, range])
  const all = useMemo(() => [...bySession.values()].flat(), [bySession])
  const totals = useMemo(() => costTotals(all, now), [all, now])
  const days = useMemo(() => dailyCosts(all, now, range), [all, now, range])
  const rows = useMemo(() => sessionCostRows(sessions, bySession, now), [sessions, bySession, now])
  const groups = useMemo(() => (breakdown === 'agent' || breakdown === 'folder' ? groupedCosts(sessions, bySession, now, range, breakdown) : []), [sessions, bySession, now, range, breakdown])

  useEffect((): (() => void) | undefined => {
    if (!open) return undefined
    let live = true
    window.api.getTokenReport(range).then((next) => { if (live) setTokens(next) }, () => { if (live) setTokens(null) })
    return (): void => { live = false }
  }, [open, range, bySession])

  const tokenDays = useMemo(() => (tokens?.days ?? []).map((d) => ({ dayStart: d.dayStart, total: tokenTotal(d), turns: 0 })), [tokens])
  const tokenSum = tokenDays.reduce((sum, d) => sum + d.total, 0)
  const outputSum = (tokens?.days ?? []).reduce((sum, d) => sum + d.output, 0)
  const tokensBySession = useMemo(() => new Map((tokens?.sessions ?? []).map((t) => [t.sessionId, tokenTotal(t)])), [tokens])
  const pickRange = (next: CostRange): void => {
    setRange(next)
    try { localStorage.setItem(RANGE_KEY, String(next)) } catch { /* this window only */ }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-[860px]"
        data-cost-dialog=""
        // Focus stays on the dialog itself, not the first day of the chart (a focused day shows its tooltip).
        onOpenAutoFocus={(event): void => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Cost and tokens</DialogTitle>
          <DialogDescription>
            Cost from what Claude Code and OpenCode report for each turn (kept 30 days; unknown costs are not counted).
            Tokens from the saved Claude Code conversations.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Tile label="Today" value={money(totals.today)} testId="Today" />
          <Tile label="Last 7 days" value={money(totals.week)} testId="Last 7 days" />
          <Tile label="Last 30 days" value={money(totals.month)} testId="Last 30 days" />
          <Tile label={`Tokens, ${String(range)} days`} value={formatTokens(tokenSum)} testId="tokens" />
        </div>
        <section className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12px] font-medium">Cost per day, last {range} days</h3>
            <Segmented name="range" value={range} options={COST_RANGES.map((r) => [r, `${String(r)} days`] as const)} onChange={pickRange} />
          </div>
          <CostBars days={days} label={`Cost per day over the last ${String(range)} days`} />
        </section>
        <section className="flex flex-col gap-1" data-token-section="">
          <h3 className="text-[12px] font-medium">
            Tokens per day <span className="font-normal text-muted-foreground">({formatTokens(outputSum)} written by the model; the rest is input and cache)</span>
          </h3>
          {tokens !== null && tokenSum > 0 ? (
            <CostBars days={tokenDays} height={110} label={`Tokens per day over the last ${String(range)} days`} format={formatTokens} emptyText="no tokens" color="var(--chart-2)" dataName="tokens" />
          ) : (
            <p className="py-2 text-xs text-muted-foreground">{tokens === null ? 'Reading the saved conversations…' : 'No Claude tokens in this range.'}</p>
          )}
          {tokens !== null && tokens.skipped > 0 ? <p className="text-[11px] text-muted-foreground">{`${String(tokens.skipped)} conversation file(s) over 50 MB were not read.`}</p> : null}
        </section>
        <section className="flex min-h-0 flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12px] font-medium">{breakdown === 'session' ? 'By session (last 30 days)' : breakdown === 'model' ? `Tokens by model, last ${String(range)} days` : `By ${breakdown}, last ${String(range)} days`}</h3>
            <Segmented name="breakdown" value={breakdown} options={BREAKDOWNS} onChange={setBreakdown} />
          </div>
          <ScrollArea className="max-h-[220px]">
            {breakdown === 'session' ? (
              rows.length === 0 ? (
                <p className="py-3 text-xs text-muted-foreground">{loading ? 'Loading…' : 'No cost recorded in the last 30 days.'}</p>
              ) : (
                <table className="w-full text-[12px]" data-cost-table="">
                  <thead>
                    <tr className="text-left text-[11px] text-muted-foreground">
                      <th className="py-1 font-normal">Session</th>
                      <th className="py-1 text-right font-normal">Today</th>
                      <th className="py-1 text-right font-normal">7 days</th>
                      <th className="py-1 text-right font-normal">30 days</th>
                      <th className="py-1 text-right font-normal">Turns</th>
                      <th className="py-1 text-right font-normal">{`Tokens (${String(range)} d)`}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr
                        key={row.id}
                        data-cost-row={row.name}
                        className="cursor-pointer border-t border-border hover:bg-accent/40"
                        onClick={(): void => {
                          onOpenSession(row.id)
                          onOpenChange(false)
                        }}
                      >
                        <td className="max-w-[260px] truncate py-1.5 pr-2">{row.name}</td>
                        <td className="py-1.5 text-right tabular-nums">{money(row.today)}</td>
                        <td className="py-1.5 text-right tabular-nums">{money(row.week)}</td>
                        <td className="py-1.5 text-right font-medium tabular-nums">{money(row.month)}</td>
                        <td className="py-1.5 text-right tabular-nums text-muted-foreground">{row.turns}</td>
                        <td className="py-1.5 text-right tabular-nums text-muted-foreground" data-cost-tokens="">{formatTokens(tokensBySession.get(row.id) ?? 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : breakdown === 'model' ? (
              (tokens?.models.length ?? 0) === 0 ? <p className="py-3 text-xs text-muted-foreground">No Claude tokens in this range.</p> : (
                <table className="w-full text-[12px]" data-token-models="">
                  <thead>
                    <tr className="text-left text-[11px] text-muted-foreground">
                      <th className="py-1 font-normal">Model</th>
                      <th className="py-1 text-right font-normal">Input</th>
                      <th className="py-1 text-right font-normal">Output</th>
                      <th className="py-1 text-right font-normal">Cache read</th>
                      <th className="py-1 text-right font-normal">Cache write</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(tokens?.models ?? []).map((m) => (
                      <tr key={m.model} data-token-model={m.model} className="border-t border-border">
                        <td className="max-w-[260px] truncate py-1.5 pr-2 font-mono text-[11px]">{m.model}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatTokens(m.input)}</td>
                        <td className="py-1.5 text-right font-medium tabular-nums">{formatTokens(m.output)}</td>
                        <td className="py-1.5 text-right tabular-nums text-muted-foreground">{formatTokens(m.cacheRead)}</td>
                        <td className="py-1.5 text-right tabular-nums text-muted-foreground">{formatTokens(m.cacheWrite)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : groups.length === 0 ? (
              <p className="py-3 text-xs text-muted-foreground">No cost recorded in this range.</p>
            ) : (
              <ul className="flex flex-col gap-1 py-1" data-cost-groups={breakdown}>
                {groups.map((g) => {
                  const top = groups[0]?.cost ?? 1
                  return (
                    <li key={g.key} data-cost-group={g.label} className="flex items-center gap-2 text-[12px]" title={g.key}>
                      <span className="w-40 shrink-0 truncate">{g.label}</span>
                      <span className="relative h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${String(top > 0 ? Math.max(2, (g.cost / top) * 100) : 0)}%`, background: 'var(--chart-1)' }} />
                      </span>
                      <span className="w-16 shrink-0 text-right font-medium tabular-nums">{money(g.cost)}</span>
                      <span className="w-24 shrink-0 text-right tabular-nums text-muted-foreground">{`${String(g.sessions)} session${g.sessions === 1 ? '' : 's'}`}</span>
                    </li>
                  )
                })}
              </ul>
            )}
          </ScrollArea>
        </section>
      </DialogContent>
    </Dialog>
  )
}
