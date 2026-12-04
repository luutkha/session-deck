// Office mode (D122): the Metrics view. Office's own numbers over the tasks finished in the chosen period, read from
// main through window.api.officeMetrics(days). A number the office has no data for shows "—" instead of a made-up zero.

import { useEffect, useState, type ReactElement } from 'react'
import { BarChart3, RefreshCw } from 'lucide-react'
import type { OfficeMetrics } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { METRIC_UNKNOWN, formatMinutes, formatPercent, formatUsd } from './officeLogic'

/** D122: the periods the view offers, in days. */
const METRIC_PERIODS: readonly number[] = [7, 30, 90]
/** D122: the period the view opens on. */
const DEFAULT_PERIOD_DAYS = 30
/** D122: the steps in the order they happen; a step the office has no data for is left out. */
const STEP_ORDER: readonly string[] = ['develop', 'test', 'review', 'approve', 'land']

/** "30" -> 30 when it is one of the offered periods; otherwise the current period stays. */
function periodOf(value: string, fallback: number): number {
  const parsed = Number(value)
  return METRIC_PERIODS.includes(parsed) ? parsed : fallback
}

function stepLabel(step: string): string {
  return step.charAt(0).toUpperCase() + step.slice(1)
}

export interface OfficeMetricsViewProps {
  /** D122: the period the view starts on (7, 30 or 90); 30 by default. */
  readonly defaultDays?: number
}

export function OfficeMetricsView({ defaultDays = DEFAULT_PERIOD_DAYS }: OfficeMetricsViewProps): ReactElement {
  const [days, setDays] = useState<number>(METRIC_PERIODS.includes(defaultDays) ? defaultDays : DEFAULT_PERIOD_DAYS)
  const [metrics, setMetrics] = useState<OfficeMetrics | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  // D122: bumped by "Try again"; the effect reads it so a reload is a real new request.
  const [reloadCount, setReloadCount] = useState<number>(0)

  useEffect((): (() => void) => {
    let cancelled = false
    setLoading(true)
    setError(null)
    window.api
      .officeMetrics(days)
      .then((next: OfficeMetrics): void => {
        if (!cancelled) setMetrics(next)
      })
      .catch((cause: unknown): void => {
        if (cancelled) return
        const message = errorMessage(cause).trim()
        setError(message.length > 0 ? message : 'The metrics could not be loaded.')
      })
      .finally((): void => {
        if (!cancelled) setLoading(false)
      })
    return (): void => {
      cancelled = true
    }
  }, [days, reloadCount])

  const steps =
    metrics === null
      ? []
      : [
          ...STEP_ORDER.filter((step) => metrics.minutesPerStep[step] !== undefined),
          ...Object.keys(metrics.minutesPerStep)
            .filter((step) => !STEP_ORDER.includes(step))
            .sort((left, right) => left.localeCompare(right))
        ]

  return (
    <section data-office-metrics="" aria-labelledby="office-metrics-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <BarChart3 className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <h3 id="office-metrics-title" className="text-[12px] font-semibold tracking-tight">
          Metrics
        </h3>
        <span className="text-[10px] text-muted-foreground">Office&apos;s own numbers over finished tasks.</span>
        <span className="ml-auto flex items-center gap-1.5">
          <Select
            value={String(days)}
            onValueChange={(value: string): void => setDays(periodOf(value, days))}
          >
            <SelectTrigger
              size="sm"
              aria-label="Metrics period"
              data-office-metrics-period=""
              className="h-7 w-32 text-[11px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {METRIC_PERIODS.map((period): ReactElement => (
                <SelectItem key={period} value={String(period)} className="text-xs">
                  Last {String(period)} days
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Reload metrics"
            data-office-metrics-reload=""
            disabled={loading}
            onClick={(): void => setReloadCount((count) => count + 1)}
          >
            <RefreshCw className={loading ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
          </Button>
        </span>
      </div>

      {loading ? (
        <p role="status" data-office-metrics-loading="" className="text-[11px] text-muted-foreground">
          Loading the metrics...
        </p>
      ) : error !== null ? (
        <div role="alert" data-office-metrics-error="" className="flex flex-col gap-1">
          <p className="text-[11px] text-destructive">The metrics could not be loaded. {error}</p>
          <p className="text-[10px] text-muted-foreground">Try again, or pick another period.</p>
        </div>
      ) : metrics === null ? null : (
        <>
          {metrics.tasksFinished === 0 ? (
            <p data-office-metrics-empty="" className="text-[11px] italic text-muted-foreground/60">
              No task was finished in the last {String(metrics.days)} days.
            </p>
          ) : null}

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <div data-office-metric="done" className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2">
              <p className="text-[10px] text-muted-foreground">Tasks done</p>
              <p className="text-[15px] font-semibold tabular-nums">{metrics.tasksDone}</p>
            </div>
            <div
              data-office-metric="finished"
              className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2"
            >
              <p className="text-[10px] text-muted-foreground">Tasks finished (done + cancelled)</p>
              <p className="text-[15px] font-semibold tabular-nums">{metrics.tasksFinished}</p>
            </div>
            <div
              data-office-metric="first-pass"
              className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2"
            >
              <p className="text-[10px] text-muted-foreground">First-pass rate</p>
              <p className="text-[15px] font-semibold tabular-nums">{formatPercent(metrics.firstPassRate)}</p>
            </div>
            <div
              data-office-metric="rework"
              className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2"
            >
              <p className="text-[10px] text-muted-foreground">Average rework</p>
              <p className="text-[15px] font-semibold tabular-nums">
                {metrics.avgRework === undefined || !Number.isFinite(metrics.avgRework)
                  ? METRIC_UNKNOWN
                  : metrics.avgRework.toFixed(1)}
              </p>
            </div>
            <div
              data-office-metric="cost"
              className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2"
            >
              <p className="text-[10px] text-muted-foreground">Average cost (USD)</p>
              <p className="text-[15px] font-semibold tabular-nums">{formatUsd(metrics.avgCostUsd)}</p>
            </div>
            <div
              data-office-metric="minutes-to-done"
              className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2"
            >
              <p className="text-[10px] text-muted-foreground">Average minutes to done</p>
              <p className="text-[15px] font-semibold tabular-nums">{formatMinutes(metrics.avgMinutesToDone)}</p>
            </div>
            <div
              data-office-metric="person-touches"
              className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2"
            >
              <p className="text-[10px] text-muted-foreground">Person touches</p>
              <p className="text-[15px] font-semibold tabular-nums">{metrics.personTouches}</p>
            </div>
          </div>

          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2">
              <table data-office-metrics-steps="" className="w-full text-[11px]">
                <caption className="pb-1 text-left text-[11px] font-medium">Minutes per step</caption>
                <thead>
                  <tr className="text-left text-[10px] text-muted-foreground">
                    <th scope="col" className="py-0.5 font-medium">
                      Step
                    </th>
                    <th scope="col" className="py-0.5 text-right font-medium">
                      Average
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {steps.length === 0 ? (
                    <tr>
                      <td colSpan={2} className="py-1 text-center text-[10px] italic text-muted-foreground/60">
                        No step timings yet.
                      </td>
                    </tr>
                  ) : (
                    steps.map((step): ReactElement => (
                      <tr key={step} data-office-metrics-step={step} className="border-t border-border/40">
                        <td className="py-0.5">{stepLabel(step)}</td>
                        <td className="py-0.5 text-right tabular-nums">{formatMinutes(metrics.minutesPerStep[step])}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2">
              <p className="pb-1 text-[11px] font-medium">Review findings</p>
              <dl className="grid grid-cols-3 gap-1 text-[11px] tabular-nums">
                <div data-office-finding="blocking">
                  <dt className="text-[10px] text-muted-foreground">Blocking</dt>
                  <dd className="font-semibold">{metrics.findings.blocking}</dd>
                </div>
                <div data-office-finding="should">
                  <dt className="text-[10px] text-muted-foreground">Should</dt>
                  <dd className="font-semibold">{metrics.findings.should}</dd>
                </div>
                <div data-office-finding="minor">
                  <dt className="text-[10px] text-muted-foreground">Minor</dt>
                  <dd className="font-semibold">{metrics.findings.minor}</dd>
                </div>
              </dl>
              <p data-office-finding-acted-on="" className="mt-1 text-[10px] text-muted-foreground">
                Blocking acted on: {metrics.findings.blockingActedOn} of {metrics.findings.blocking}
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
