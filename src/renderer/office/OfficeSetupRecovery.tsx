// D143: Office setup > Auto recovery. Five switches, each on unless turned off: continue after a restart, retry
// temporary API errors, the hang check, the PM round only when the board changed, and auto summarize-and-fresh for
// long adviser conversations. The stuck ladder itself (nudge, resend, PM or the person) always runs.
import type { ReactElement } from 'react'
import { LifeBuoy } from 'lucide-react'
import type { OfficeSettingsFile } from '../../shared/officeTypes'
import type { OfficeRecoveryKey } from '../../shared/officeRecovery'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { recoverySwitch, setRecoverySwitch } from './officeEditorLogic'

interface RecoveryRow {
  readonly key: OfficeRecoveryKey
  readonly label: string
  readonly hint: string
}

export const RECOVERY_ROWS: readonly RecoveryRow[] = [
  {
    key: 'autoContinueAfterRestart',
    label: 'Continue paused tasks by themselves after a restart',
    hint: 'Off: they wait until you press Continue all.'
  },
  {
    key: 'retryApiErrors',
    label: 'Retry a turn that stopped on a temporary error (overloaded, server error, timeout)',
    hint: 'Retries after 1, 3 and 10 minutes, then the stuck steps take over.'
  },
  {
    key: 'hangCheck',
    label: 'Interrupt a turn whose screen stays frozen for 10 minutes, then ask it to continue',
    hint: 'Once per hang; a second hang is left for you with a notice.'
  },
  {
    key: 'quietPmRound',
    label: 'Send the PM its 15-minute board round only when the board changed',
    hint: 'Off: the PM gets a round every 15 minutes while work is open (more tokens).'
  },
  {
    key: 'autoFreshAdvisers',
    label: 'Summarize and start fresh an idle adviser after 40 turns',
    hint: 'Its notes go to its knowledge hub; shorter conversations make every later question cheaper.'
  }
]

export interface OfficeSetupRecoveryProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

export function OfficeSetupRecovery({ settings, onChange }: OfficeSetupRecoveryProps): ReactElement {
  return (
    <section
      data-office-recovery=""
      aria-labelledby="office-recovery-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <LifeBuoy className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-recovery-title" className="text-[13px] font-semibold tracking-tight">
          Auto recovery
        </h2>
        <span className="text-[11px] text-muted-foreground">
          A quiet task is always nudged, then its last step is resent, then it goes to the PM or to you.
        </span>
      </div>
      <div className="flex flex-col gap-3 p-3">
        {RECOVERY_ROWS.map((row) => {
          const id = `office-recovery-${row.key}`
          return (
            <div key={row.key} className="flex items-start gap-2">
              <Switch
                id={id}
                checked={recoverySwitch(settings, row.key)}
                aria-label={row.label}
                data-office-recovery-switch={row.key}
                onCheckedChange={(checked): void => onChange(setRecoverySwitch(settings, row.key, checked === true))}
              />
              <span className="flex flex-col gap-0.5">
                <Label htmlFor={id} className="text-[12px] font-normal leading-snug">
                  {row.label}
                </Label>
                <span className="text-[10px] leading-snug text-muted-foreground">{row.hint}</span>
              </span>
            </div>
          )
        })}
      </div>
    </section>
  )
}
