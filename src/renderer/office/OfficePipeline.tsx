// Office mode (D103): the Workflow section of the Office setup screen. A horizontal pipeline (Task -> Advisers -> Tech
// Lead -> Developers -> Tester -> Reviewer -> Report), where a chip pins an adviser as "always consult", the Tester gate
// and the reviewer are switched, and the routing hints sit underneath. No drag-and-drop: every control is a button, a
// switch or a select, so it is keyboard reachable.

import type { ReactElement, ReactNode } from 'react'
import { ArrowRight, Pin, Workflow } from 'lucide-react'
import type { OfficeAdvisorRole, OfficeSettingsFile } from '../../shared/officeTypes'
import { OFFICE_LAND_MODES } from '../../shared/officeTypes'
import { activeAdvisorRoles } from '../../shared/officeWorkflow'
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
import { OfficeRoutingHints } from './OfficeWorkflowEditor'
import {
  MAX_PARALLEL_DEVELOPERS_MAX,
  OFFICE_LAND_MODE_LABELS,
  autoFlowOn,
  autoLandOn,
  autoStartBacklogOn,
  effectiveTemplate,
  landMode,
  maxParallelDevelopers,
  setApprovePlan,
  setAutoFlow,
  setAutoLand,
  setAutoStartBacklog,
  setLandMode,
  setMaxParallelDevelopers,
  setReviewBeforeLand,
  setReviewer,
  setTestBeforeDone,
  toggleAlwaysConsult
} from './officeEditorLogic'

export interface OfficePipelineProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

/** The Radix Select cannot hold '' as an item value, so "no reviewer" gets a sentinel (same trick as no-worktree). */
const NO_REVIEWER = '__no-reviewer__'

interface StepProps {
  readonly title: string
  readonly hint: string
  readonly className?: string
  readonly children?: ReactNode
}

/** One box of the pipeline: a title, one short line of why it exists, then the step's own control (if any). */
function Step({ title, hint, className, children }: StepProps): ReactElement {
  return (
    <div
      className={cn(
        'flex w-44 shrink-0 flex-col gap-1 rounded-lg border border-border bg-background/60 p-2',
        className
      )}
    >
      <span className="text-[11px] font-semibold tracking-tight">{title}</span>
      <span className="text-[10px] leading-snug text-muted-foreground">{hint}</span>
      {children}
    </div>
  )
}

function StepArrow(): ReactElement {
  return <ArrowRight className="size-3.5 shrink-0 self-center text-muted-foreground/60" aria-hidden="true" />
}

export function OfficePipeline({ settings, onChange }: OfficePipelineProps): ReactElement {
  const workflow = settings.workflow
  // The Tech Lead is its own step, so the Advisers step (and the reviewer) list the other advisers.
  const advisers = activeAdvisorRoles(settings).filter((role) => role !== 'techlead')
  const testerOn = !workflow.disabledRoles.includes('tester')
  const storedReviewer = workflow.reviewer
  const reviewer =
    storedReviewer !== '' && storedReviewer !== 'techlead' && advisers.includes(storedReviewer) ? storedReviewer : ''

  return (
    <section
      data-office-pipeline=""
      aria-labelledby="office-workflow-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <Workflow className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-workflow-title" className="text-[13px] font-semibold tracking-tight">
          Workflow
        </h2>
        <span className="text-[11px] text-muted-foreground">
          How a task moves from you to the report. Click an adviser to pin it.
        </span>
      </div>

      <div className="flex flex-col gap-4 p-3">
        {/* Steps wrap onto a second row instead of scrolling sideways: every control (the test gate, the reviewer)
            must be visible without hunting for a hidden scrollbar. */}
        <div>
          <div className="flex flex-wrap items-stretch gap-x-1 gap-y-2">
            <Step title="Task" hint="You send the goal and the context." />

            <StepArrow />

            <Step
              title="Advisers (Tech Lead decides)"
              hint="Who the Tech Lead consults for this task."
              className="w-64"
            >
              {advisers.length === 0 ? (
                <span className="text-[10px] italic text-muted-foreground/60">
                  No adviser is active: the Tech Lead plans alone.
                </span>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {advisers.map((role): ReactElement => {
                    const title = effectiveTemplate(settings, role).title
                    const pinned = workflow.intake.includes(role)
                    return (
                      <button
                        key={role}
                        type="button"
                        aria-pressed={pinned}
                        aria-label={
                          pinned
                            ? `${title}: pinned, always consulted`
                            : `${title}: consulted only when the task needs it`
                        }
                        data-office-pipeline-adviser={role}
                        onClick={(): void => onChange(toggleAlwaysConsult(settings, role))}
                        className={cn(
                          'flex cursor-pointer items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] leading-4 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                          pinned
                            ? 'border-foreground/30 bg-accent text-foreground'
                            : 'border-border bg-background/60 text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                        )}
                      >
                        {pinned ? <Pin className="size-2.5" aria-hidden="true" /> : null}
                        {title}
                      </button>
                    )
                  })}
                </div>
              )}
              <span className="mt-auto text-[10px] leading-snug text-muted-foreground/80">
                Pinned advisers review every task; the Tech Lead decides about the others.
              </span>
            </Step>

            <StepArrow />

            <Step title="Tech Lead plans" hint="Writes the solution and splits the work." className="w-56">
              <span className="flex items-center gap-1.5">
                <Switch
                  id="office-approve-plan"
                  checked={workflow.approvePlan}
                  aria-label="Approve the plan before developers start"
                  data-office-approve-plan=""
                  onCheckedChange={(checked): void => onChange(setApprovePlan(settings, checked === true))}
                />
                <Label htmlFor="office-approve-plan" className="text-[10px] font-normal leading-snug">
                  Approve the plan before developers start
                </Label>
              </span>
            </Step>

            <StepArrow />

            <Step title="Developers build" hint="Each in its own worktree." />

            <StepArrow />

            <Step title="Review before merge" hint="You read the changes before they land." className="w-56">
              <span className="flex items-center gap-1.5">
                <Switch
                  id="office-review-before-land"
                  checked={workflow.reviewBeforeLand}
                  aria-label="Review the changes before merging"
                  data-office-review-before-land=""
                  onCheckedChange={(checked): void =>
                    onChange(setReviewBeforeLand(settings, checked === true))
                  }
                />
                <Label htmlFor="office-review-before-land" className="text-[10px] font-normal leading-snug">
                  Review the changes before merging
                </Label>
              </span>
            </Step>

            <StepArrow />

            <Step title="Tester checks" hint="Writes scenarios and runs the tests." className="w-48">
              <span className="flex items-center gap-1.5">
                <Switch
                  id="office-test-gate"
                  checked={workflow.testBeforeDone}
                  disabled={!testerOn}
                  aria-label="Must pass before done"
                  data-office-test-gate=""
                  onCheckedChange={(checked): void => onChange(setTestBeforeDone(settings, checked === true))}
                />
                <Label htmlFor="office-test-gate" className="text-[10px] font-normal leading-snug">
                  Must pass before done
                </Label>
              </span>
              {!testerOn ? (
                <span className="text-[10px] leading-snug text-muted-foreground/70">
                  The Tester is switched off; turn it on in Team first.
                </span>
              ) : null}
            </Step>

            <StepArrow />

            <Step title="Reviewer" hint="Approves before the task closes." className="w-52">
              <Select
                value={reviewer === '' ? NO_REVIEWER : reviewer}
                onValueChange={(value): void =>
                  onChange(setReviewer(settings, value === NO_REVIEWER ? '' : (value as OfficeAdvisorRole)))
                }
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Reviewer before done"
                  data-office-reviewer=""
                  className={cn('h-7 w-full text-[11px]', reviewer === '' && 'text-muted-foreground')}
                >
                  <SelectValue placeholder="None" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NO_REVIEWER} className="text-xs">
                    None
                  </SelectItem>
                  {advisers.map((role): ReactElement => (
                    <SelectItem key={role} value={role} className="text-xs">
                      {effectiveTemplate(settings, role).title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Step>

            <StepArrow />

            <Step title="Report to you" hint="What changed, what was tested, what is open." className="w-44" />
          </div>
        </div>

        {/* D120: how the app drives the flow, how a task lands and how many developers may work at once. */}
        <div
          data-office-flow=""
          className="flex flex-col gap-3 rounded-lg border border-border bg-background/60 p-2.5"
        >
          <div className="flex items-start gap-2">
            <Switch
              id="office-auto-flow"
              checked={autoFlowOn(settings)}
              aria-label="The app moves tasks along by itself"
              data-office-auto-flow=""
              onCheckedChange={(checked): void => onChange(setAutoFlow(settings, checked === true))}
            />
            <span className="flex flex-col gap-0.5">
              <Label htmlFor="office-auto-flow" className="text-[11px] font-medium leading-snug">
                The app moves tasks along by itself
              </Label>
              <span className="text-[10px] leading-snug text-muted-foreground">
                A developer&apos;s done goes to the Tester and the reviewer; failures go back to the developer; the
                Tech Lead only writes the final report.
              </span>
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="office-land-mode" className="text-[11px] font-medium">
                When a task lands
              </Label>
              <Select
                value={landMode(settings)}
                onValueChange={(value: string): void => {
                  const picked = OFFICE_LAND_MODES.find((mode) => mode === value)
                  if (picked !== undefined) onChange(setLandMode(settings, picked))
                }}
              >
                <SelectTrigger
                  id="office-land-mode"
                  size="sm"
                  aria-label="When a task lands"
                  data-office-land-mode=""
                  className="h-7 w-full text-[11px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {OFFICE_LAND_MODES.map((mode): ReactElement => (
                    <SelectItem key={mode} value={mode} className="text-xs">
                      {OFFICE_LAND_MODE_LABELS[mode]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="office-max-parallel" className="text-[11px] font-medium">
                Developers at once (0 = no limit)
              </Label>
              <Input
                id="office-max-parallel"
                data-office-max-parallel=""
                type="number"
                min={0}
                max={MAX_PARALLEL_DEVELOPERS_MAX}
                step={1}
                value={maxParallelDevelopers(settings)}
                onChange={(event): void => {
                  const value = event.target.value === '' ? 0 : Number(event.target.value)
                  onChange(setMaxParallelDevelopers(settings, value))
                }}
                aria-label="Developers at once"
                className="h-7 text-[11px] tabular-nums"
              />
              <p className="text-[10px] text-muted-foreground">Extra work waits in a queue.</p>
            </div>
          </div>

          <div className="flex items-start gap-2">
            <Switch
              id="office-auto-land"
              checked={autoLandOn(settings)}
              // D120: landing on its own would skip the person's review, so it waits until that gate is off.
              disabled={workflow.reviewBeforeLand}
              aria-label="Land by itself when tested and reviewed"
              data-office-auto-land=""
              onCheckedChange={(checked): void => onChange(setAutoLand(settings, checked === true))}
            />
            <span className="flex flex-col gap-0.5">
              <Label
                htmlFor="office-auto-land"
                className={cn(
                  'text-[11px] font-medium leading-snug',
                  workflow.reviewBeforeLand && 'text-muted-foreground'
                )}
              >
                Land by itself when tested and reviewed
              </Label>
              {workflow.reviewBeforeLand ? (
                <span className="text-[10px] leading-snug text-muted-foreground">
                  Turn off &apos;review before land&apos; first.
                </span>
              ) : null}
            </span>
          </div>

          <div className="flex items-start gap-2">
            <Switch
              id="office-auto-start-backlog"
              checked={autoStartBacklogOn(settings)}
              aria-label="Auto-start backlog"
              data-office-auto-start-backlog=""
              onCheckedChange={(checked): void => onChange(setAutoStartBacklog(settings, checked === true))}
            />
            <span className="flex flex-col gap-0.5">
              <Label htmlFor="office-auto-start-backlog" className="text-[11px] font-medium leading-snug">
                Auto-start backlog
              </Label>
              <span className="text-[10px] leading-snug text-muted-foreground">
                When nothing else is unfinished, start the next backlog task (priority, then oldest first).
              </span>
            </span>
          </div>
        </div>

        <OfficeRoutingHints settings={settings} onChange={onChange} />
      </div>
    </section>
  )
}
