// D144: the Office header's spend chip. "Today $x" as before (the developers' spend, the budget's rule); clicking it
// shows today's spend of the open Office sessions by role and, when the advisers spent more than the workers and
// Economy is not on, an "Apply Economy" button (with a confirm, since it changes several adviser models at once).
import { useState, type ReactElement } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { economySuggested, formatCost, spendRows, todayCostText } from './officeLogic'

export interface OfficeSpendChipProps {
  readonly todayCostUsd: number
  readonly budgetPerDayUsd: number
  readonly spendByRole: readonly { readonly role: string; readonly costUsd: number }[]
  readonly advisorTitles?: Readonly<Record<string, string>>
  /** Economy already matches the settings (no button then). */
  readonly economyOn: boolean
  /** Absent = the chip shows the breakdown only. */
  readonly onApplyEconomy?: () => Promise<void>
}

export function OfficeSpendChip(props: OfficeSpendChipProps): ReactElement {
  const { todayCostUsd, budgetPerDayUsd, spendByRole, advisorTitles, economyOn, onApplyEconomy } = props
  const [confirming, setConfirming] = useState(false)
  const [applying, setApplying] = useState(false)
  const rows = spendRows(spendByRole, advisorTitles)
  const suggest = onApplyEconomy !== undefined && economySuggested(spendByRole, economyOn)
  const apply = async (): Promise<void> => {
    if (onApplyEconomy === undefined) return
    setApplying(true)
    try {
      await onApplyEconomy()
      setConfirming(false)
    } finally {
      setApplying(false)
    }
  }
  return (
    <Popover onOpenChange={(open): void => (open ? undefined : setConfirming(false))}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-office-today-cost=""
          className="rounded px-1 text-[11px] tabular-nums text-muted-foreground hover:bg-muted hover:text-foreground"
          title="Developer spend today; click for every role"
        >
          {todayCostText(todayCostUsd, budgetPerDayUsd)}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3" data-office-spend-popover="">
        <p className="pb-2 text-[11px] font-medium text-foreground">Today by role (sessions open now)</p>
        {rows.length === 0 ? (
          <p className="text-[11px] text-muted-foreground" data-office-spend-empty="">
            No Office spend yet today.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {rows.map((row) => (
              <li key={row.role} className="flex items-center justify-between gap-2 text-[11px]" data-office-spend-row={row.role}>
                <span className="text-foreground">{row.label}</span>
                <span className="tabular-nums text-muted-foreground">
                  {formatCost(row.costUsd)} · {row.percent}%
                </span>
              </li>
            ))}
          </ul>
        )}
        {suggest ? (
          <div className="mt-3 flex flex-col gap-2 border-t border-border pt-2" data-office-spend-economy="">
            <p className="text-[11px] leading-snug text-muted-foreground">
              The advisers spent more than the developers today. Economy runs the PM on haiku and the BA, SA and DBA on
              sonnet with low effort.
            </p>
            {confirming ? (
              <div className="flex gap-2">
                <Button size="sm" className="h-7 text-[11px]" disabled={applying} onClick={(): void => void apply()} data-office-spend-economy-confirm="">
                  Use Economy
                </Button>
                <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={(): void => setConfirming(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" className="h-7 self-start text-[11px]" onClick={(): void => setConfirming(true)} data-office-spend-economy-apply="">
                Apply Economy
              </Button>
            )}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
