// Office mode (D102): the workflow editor inside Settings. Which built-in advisers exist, the order the Tech Lead asks
// them on a new task, topic routing for its questions, and an optional reviewer before a task is closed. Every edit
// returns a whole new OfficeSettingsFile; the form saves it in one go with the rest of the settings.

import { useEffect, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronUp, Plus, X } from 'lucide-react'
import type { OfficeAdvisorRole, OfficeSettingsFile } from '../../shared/officeTypes'
import { OPTIONAL_ADVISOR_ROLES } from '../../shared/officeTypes'
import { activeAdvisorRoles } from '../../shared/officeWorkflow'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import {
  effectiveTemplate,
  moveIntake,
  setIntake,
  setReviewer,
  setRoutingKeywords,
  toggleAdviser
} from './officeEditorLogic'

export interface OfficeWorkflowEditorProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

/** The Radix Select cannot hold '' as an item value, so "no reviewer" gets a sentinel (same trick as no-worktree). */
const NO_REVIEWER = '__no-reviewer__'

interface RoutingRowProps {
  readonly role: OfficeAdvisorRole
  readonly title: string
  readonly keywords: readonly string[]
  readonly onCommit: (text: string) => void
}

/**
 * One routing keywords field. The stored rule is normalised (trimmed, lowercased, deduped), which would eat the comma a
 * person is typing mid-word; while the field has focus it shows the raw text, and on blur it shows the stored rule.
 */
function RoutingRow({ role, title, keywords, onCommit }: RoutingRowProps): ReactElement {
  const [text, setText] = useState<string>(keywords.join(', '))
  const [editing, setEditing] = useState<boolean>(false)

  useEffect((): void => {
    if (!editing) setText(keywords.join(', '))
  }, [editing, keywords])

  return (
    <div className="grid items-center gap-2 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
      <Label htmlFor={`office-routing-${role}`} className="text-[11px] font-normal text-muted-foreground">
        {title}
      </Label>
      <Input
        id={`office-routing-${role}`}
        type="text"
        value={text}
        data-office-routing={role}
        aria-label={`${title} routing keywords`}
        placeholder="comma separated keywords"
        className="h-7 text-[11px]"
        onFocus={(): void => setEditing(true)}
        onBlur={(): void => setEditing(false)}
        onChange={(event): void => {
          setText(event.target.value)
          onCommit(event.target.value)
        }}
      />
    </div>
  )
}

export function OfficeWorkflowEditor({ settings, onChange }: OfficeWorkflowEditorProps): ReactElement {
  const active = activeAdvisorRoles(settings)
  const intake = settings.workflow.intake
  const available = active.filter((role) => role !== 'techlead' && !intake.includes(role))
  const storedReviewer = settings.workflow.reviewer
  const reviewer = storedReviewer !== '' && active.includes(storedReviewer) ? storedReviewer : ''

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <div>
          <h4 className="text-[12px] font-semibold tracking-tight">Advisers</h4>
          <p className="text-[10px] text-muted-foreground">
            A switched-off adviser has no session and is never asked. The Tech Lead always runs.
          </p>
        </div>
        <div className="flex flex-col gap-1">
          {(['techlead', ...OPTIONAL_ADVISOR_ROLES] as const).map((role): ReactElement => {
            const exists = role === 'techlead' || !settings.workflow.disabledRoles.includes(role)
            return (
              <div
                key={role}
                className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-background/40 px-2 py-1.5"
              >
                <span className="flex min-w-0 items-center gap-2 text-[12px]">
                  <span className="truncate">{effectiveTemplate(settings, role).title}</span>
                  {role === 'techlead' ? <span className="text-[10px] text-muted-foreground">always on</span> : null}
                </span>
                <Switch
                  checked={exists}
                  disabled={role === 'techlead'}
                  aria-label={`${effectiveTemplate(settings, role).title} adviser`}
                  data-office-adviser-toggle={role}
                  onCheckedChange={(checked): void => {
                    // Only the optional advisers reach this branch; the Tech Lead switch is disabled.
                    if (role !== 'techlead') onChange(toggleAdviser(settings, role, checked))
                  }}
                />
              </div>
            )
          })}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <div>
          <h4 className="text-[12px] font-semibold tracking-tight">New task review</h4>
          <p className="text-[10px] text-muted-foreground">
            The advisers the Tech Lead consults first, in this order, before it plans a new task.
          </p>
        </div>
        {intake.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">No adviser review: the Tech Lead plans on its own.</p>
        ) : (
          <ol className="flex flex-col gap-1">
            {intake.map((role, index): ReactElement => {
              const title = effectiveTemplate(settings, role).title
              return (
                <li
                  key={role}
                  data-office-intake-item={role}
                  className="flex items-center gap-1.5 rounded-md border border-border/60 bg-background/40 px-2 py-1"
                >
                  <span className="w-4 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                    {String(index + 1)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px]">{title}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Move ${title} up`}
                    disabled={index === 0}
                    onClick={(): void => onChange(moveIntake(settings, role, -1))}
                  >
                    <ChevronUp aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Move ${title} down`}
                    disabled={index === intake.length - 1}
                    onClick={(): void => onChange(moveIntake(settings, role, 1))}
                  >
                    <ChevronDown aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${title} from the new task review`}
                    onClick={(): void =>
                      onChange(setIntake(settings, intake.filter((current) => current !== role)))
                    }
                  >
                    <X aria-hidden="true" />
                  </Button>
                </li>
              )
            })}
          </ol>
        )}
        {available.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {available.map((role): ReactElement => {
              const title = effectiveTemplate(settings, role).title
              return (
                <Button
                  key={role}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={(): void => onChange(setIntake(settings, [...intake, role]))}
                >
                  <Plus aria-hidden="true" />
                  {title}
                </Button>
              )
            })}
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-2">
        <div>
          <h4 className="text-[12px] font-semibold tracking-tight">Routing</h4>
          <p className="text-[10px] text-muted-foreground">
            A question that mentions one of these words goes to this adviser; anything else is asked to you.
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          {active.map((role): ReactElement => (
            <RoutingRow
              key={role}
              role={role}
              title={effectiveTemplate(settings, role).title}
              keywords={settings.workflow.routing.find((rule) => rule.role === role)?.keywords ?? []}
              onCommit={(text): void => onChange(setRoutingKeywords(settings, role, text))}
            />
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <div>
          <h4 className="text-[12px] font-semibold tracking-tight">Reviewer before done</h4>
          <p className="text-[10px] text-muted-foreground">
            An adviser that must approve a task before the Tech Lead closes it.
          </p>
        </div>
        <Select
          value={reviewer === '' ? NO_REVIEWER : reviewer}
          onValueChange={(value): void => {
            onChange(setReviewer(settings, value === NO_REVIEWER ? '' : (value as OfficeAdvisorRole)))
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label="Reviewer before done"
            data-office-reviewer=""
            className={cn('w-56 text-xs', reviewer === '' && 'text-muted-foreground')}
          >
            <SelectValue placeholder="None" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_REVIEWER}>None</SelectItem>
            {active.map((role): ReactElement => (
              <SelectItem key={role} value={role}>
                {effectiveTemplate(settings, role).title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </section>
    </div>
  )
}
