// Office mode (D120): the Jira section of the Office setup screen. Jira does nothing unless the person writes a guide
// here (their CLI, MCP or steps); the guide is what the Tester and PM follow. '' = Jira stays off.

import type { ReactElement } from 'react'
import { Ticket } from 'lucide-react'
import type { OfficeSettingsFile } from '../../shared/officeTypes'
import { OFFICE_JIRA_GUIDE_MAX } from '../../shared/officeTypes'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { jiraGuide, setJiraGuide } from './officeEditorLogic'

export interface OfficeSetupJiraProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

export function OfficeSetupJira({ settings, onChange }: OfficeSetupJiraProps): ReactElement {
  const guide = jiraGuide(settings)
  const tooLong = guide.length > OFFICE_JIRA_GUIDE_MAX

  return (
    <section
      data-office-jira=""
      aria-labelledby="office-jira-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <Ticket className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-jira-title" className="text-[13px] font-semibold tracking-tight">
          Jira
        </h2>
        <span className="text-[11px] text-muted-foreground">
          {guide.trim().length === 0 ? 'Off until you write a guide.' : 'Tickets can be imported and commented.'}
        </span>
      </div>

      <div className="flex flex-col gap-1 p-3">
        <Label htmlFor="office-jira-guide" className="text-[12px] font-medium">
          Jira guide
        </Label>
        <Textarea
          id="office-jira-guide"
          data-office-jira-guide=""
          value={guide}
          onChange={(event): void => onChange(setJiraGuide(settings, event.target.value))}
          placeholder="How the team reads a ticket and comments on it: your CLI, MCP or the steps."
          aria-label="Jira guide"
          aria-invalid={tooLong}
          spellCheck={false}
          className="min-h-28 text-xs"
        />
        <p className="text-[11px] text-muted-foreground">
          Jira stays off while this is empty. Write how the team reads and comments tickets (your CLI, MCP or steps); the
          Tester and PM follow it.
        </p>
        {tooLong ? (
          <p role="alert" className="text-[11px] text-destructive">
            The Jira guide must be {String(OFFICE_JIRA_GUIDE_MAX)} characters or fewer.
          </p>
        ) : null}
        <p
          data-office-jira-counter=""
          className="text-right text-[10px] text-muted-foreground tabular-nums"
        >
          {String(guide.length)} / {String(OFFICE_JIRA_GUIDE_MAX)}
        </p>
      </div>
    </section>
  )
}
