// Office mode (D121): the "Your flow" section of the Office setup screen. The person writes how the team should work in
// plain words, Compile asks the PM to turn that into routes of steps, and the preview shows exactly what will run.
// Nothing reaches the office until "Use this flow" puts the plan in the draft and the person saves the whole setup.
// D122: the preview can be edited by hand (routes, keywords, steps and their fields), dry-run and validated on Save.

import { useEffect, useState, type ReactElement } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  Workflow
} from 'lucide-react'
import type {
  OfficeAdvisorRole,
  OfficeFlowPlan,
  OfficeFlowRoute,
  OfficeFlowStep,
  OfficeFlowStepKind,
  OfficeFlowWarning,
  OfficeLandMode,
  OfficeSettingsFile,
  OfficeTaskIntent
} from '../../shared/officeTypes'
import {
  OFFICE_EFFORTS,
  OFFICE_FLOW_NOTE_MAX,
  OFFICE_FLOW_PROMPT_MAX,
  OFFICE_FLOW_STEP_KINDS,
  OFFICE_LAND_MODES,
  isOfficeRole
} from '../../shared/officeTypes'
import {
  asFlowPlan,
  describeRoute,
  describeStep,
  flowWarnings,
  nextPlanVersion,
  simulateRoute,
  type FlowSimulationOutcomes
} from '../../shared/officeFlowPlan'
import { activeAdvisorRoles } from '../../shared/officeWorkflow'
import { errorMessage } from '../../shared/guards'
import { Badge } from '@/components/ui/badge'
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
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  addRoute,
  addStep,
  effectiveTemplate,
  flowAdvisorRoles,
  flowPlanOf,
  flowStatusText,
  flowStepRoleChoices,
  moveStep,
  removeRoute,
  removeStep,
  setFlowPlan,
  updateRoute,
  updateStep,
  OFFICE_EFFORT_LABELS,
  OFFICE_LAND_MODE_LABELS,
  type OfficeFlowStepPatch
} from './officeEditorLogic'

const FLOW_PLACEHOLDER =
  'Bugs: a developer fixes it, the Tester tests it, no review. Features: BA and SA advise first, then a developer builds it, the Tester tests, SA reviews, I approve, then open a PR. Testing-only tickets: the Tester tests and reports.'

/** D122: the step kinds in the words the editor shows. */
const STEP_KIND_LABELS: Readonly<Record<OfficeFlowStepKind, string>> = {
  advise: 'Advise',
  develop: 'Develop',
  test: 'Test',
  review: 'Review',
  approve: 'Approve',
  land: 'Land',
  report: 'Report'
}

/** The local date and time a plan was compiled ("02/12/2026, 14:05"). */
function compiledAtLabel(at: number): string {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

/** "Matches: build tasks · bug, fix": the intent and the words a route answers to. */
function matchLabel(route: OfficeFlowRoute): string {
  const intent =
    route.match.intent === 'build'
      ? 'build tasks'
      : route.match.intent === 'test'
        ? 'test tasks'
        : 'any task'
  const keywords = route.match.keywords ?? []
  return keywords.length === 0 ? `Matches: ${intent}` : `Matches: ${intent} · ${keywords.join(', ')}`
}

/** D122: the route's keywords as the editable comma-separated text (kept locally so a typed comma is not eaten). */
function keywordsText(route: OfficeFlowRoute): string {
  return (route.match.keywords ?? []).join(', ')
}

/** One of two (or three) buttons, used by the dry run's outcomes. */
function Choice<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  readonly label: string
  readonly value: T
  readonly options: readonly { readonly value: T; readonly label: string }[]
  readonly onChange: (value: T) => void
}): ReactElement {
  return (
    <span className="flex items-center gap-1">
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <span className="flex items-center gap-0.5">
        {options.map((option): ReactElement => (
          <Button
            key={option.value}
            type="button"
            size="xs"
            variant={option.value === value ? 'secondary' : 'ghost'}
            className="h-5 px-1 text-[9px]"
            aria-pressed={option.value === value}
            onClick={(): void => onChange(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </span>
    </span>
  )
}

/** D122: the dry run of one route: the person picks the outcomes and the app walks the steps in plain lines. */
function DryRunPanel({ route }: { readonly route: OfficeFlowRoute }): ReactElement {
  const [test, setTest] = useState<'pass' | 'fail'>('pass')
  const [review, setReview] = useState<'approve' | 'changes'>('approve')
  const [approve, setApprove] = useState<'yes' | 'no'>('yes')
  const [risky, setRisky] = useState<boolean>(false)
  const outcomes: FlowSimulationOutcomes = { test, review, approve, risky }
  const lines = simulateRoute(route, outcomes)
  return (
    <details data-office-flow-dry={route.id} className="rounded-md border border-border/60 bg-background/40 px-1.5 py-1">
      <summary className="cursor-pointer text-[10px] font-medium text-muted-foreground">Dry run</summary>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1.5">
        <Choice
          label="Test"
          value={test}
          options={[
            { value: 'pass', label: 'pass' },
            { value: 'fail', label: 'fail' }
          ]}
          onChange={setTest}
        />
        <Choice
          label="Review"
          value={review}
          options={[
            { value: 'approve', label: 'approve' },
            { value: 'changes', label: 'changes' }
          ]}
          onChange={setReview}
        />
        <Choice
          label="Approve"
          value={approve}
          options={[
            { value: 'yes', label: 'yes' },
            { value: 'no', label: 'no' }
          ]}
          onChange={setApprove}
        />
        <Choice
          label="Risky"
          value={risky ? 'yes' : 'no'}
          options={[
            { value: 'no', label: 'no' },
            { value: 'yes', label: 'yes' }
          ]}
          onChange={(value): void => setRisky(value === 'yes')}
        />
      </div>
      <ol aria-label={`Dry run of ${route.name}`} className="mt-1 flex flex-col gap-0.5">
        {lines.map((line, index): ReactElement => (
          <li key={`${String(index)}-${line}`} className="text-[10px] leading-snug text-foreground">
            {line}
          </li>
        ))}
      </ol>
    </details>
  )
}

/** The read-only preview of one route. */
function RouteCard({
  route,
  isDefault,
  roleTitle
}: {
  readonly route: OfficeFlowRoute
  readonly isDefault: boolean
  readonly roleTitle: (role: string) => string
}): ReactElement {
  return (
    <li
      data-office-flow-route={route.id}
      className={cn(
        'flex flex-col gap-1 rounded-md border px-2 py-1.5',
        isDefault ? 'border-foreground/30 bg-accent/40' : 'border-border/60 bg-background/50'
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12px] font-medium tracking-tight">{route.name}</span>
        {isDefault ? (
          <Badge
            variant="outline"
            data-office-flow-default=""
            className="h-4 px-1 text-[9px] font-medium leading-none text-muted-foreground"
          >
            Default
          </Badge>
        ) : null}
      </div>
      <p className="text-[10px] leading-snug text-muted-foreground">
        {matchLabel(route)}
        {isDefault ? ' (used when nothing else matches)' : ''}
      </p>
      <ol aria-label={describeRoute(route, roleTitle)} className="flex flex-wrap items-start gap-1">
        {route.steps.map((step, index): ReactElement => (
          <li
            key={`${route.id}-${String(index)}`}
            data-office-flow-step={step.kind}
            className="flex max-w-full flex-col rounded-md border border-border/60 bg-card/60 px-1.5 py-0.5"
          >
            <span className="text-[10px] font-medium leading-snug">{describeStep(step, roleTitle)}</span>
            {step.note !== undefined && step.note.trim().length > 0 ? (
              <span title={step.note} className="text-[9px] leading-snug text-muted-foreground">
                {step.note}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
      <DryRunPanel route={route} />
    </li>
  )
}

/** One selectable value for the editor (Radix cannot hold '' as an item, so a sentinel names "the default"). */
const ANY_INTENT = 'any'
const DEFAULT_LAND = 'default'
const DEFAULT_EFFORT = 'default'

/** D122: the fields of one step, narrowed to the ones its kind takes. */
function StepEditor({
  plan,
  route,
  step,
  index,
  roles,
  onPlan
}: {
  readonly plan: OfficeFlowPlan
  readonly route: OfficeFlowRoute
  readonly step: OfficeFlowStep
  readonly index: number
  readonly roles: readonly OfficeAdvisorRole[]
  readonly onPlan: (next: OfficeFlowPlan) => void
}): ReactElement {
  const role = step.role ?? 'sa'
  const roleChoices = roles.includes(role) ? roles : [...roles, role]
  const patch = (next: OfficeFlowStepPatch): void => onPlan(updateStep(plan, route.id, index, next))
  return (
    <li
      data-office-flow-step-editor={step.kind}
      className="flex flex-col gap-1 rounded-md border border-border/60 bg-background/50 px-1.5 py-1.5"
    >
      <div className="flex items-center gap-1">
        <span className="w-4 shrink-0 text-[9px] tabular-nums text-muted-foreground">{index + 1}</span>
        <Select
          value={step.kind}
          onValueChange={(value: string): void => {
            patch({ kind: value as OfficeFlowStepKind })
          }}
        >
          <SelectTrigger size="sm" aria-label={`Kind of step ${index + 1}`} className="h-6 w-24 text-[10px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {OFFICE_FLOW_STEP_KINDS.map((kind) => (
              <SelectItem key={kind} value={kind} className="text-xs">
                {STEP_KIND_LABELS[kind]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-auto flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Move step ${index + 1} up`}
            disabled={index === 0}
            onClick={(): void => {
              const next = moveStep(plan, route.id, index, -1)
              if (next !== plan) patchFromPlan(next)
            }}
          >
            <ArrowUp className="size-3" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Move step ${index + 1} down`}
            disabled={index === route.steps.length - 1}
            onClick={(): void => {
              const next = moveStep(plan, route.id, index, 1)
              if (next !== plan) patchFromPlan(next)
            }}
          >
            <ArrowDown className="size-3" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove step ${index + 1}`}
            className="text-muted-foreground/70 hover:text-destructive"
            onClick={(): void => {
              patchFromPlan(removeStep(plan, route.id, index))
            }}
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </Button>
        </span>
      </div>

      {step.kind === 'advise' || step.kind === 'review' ? (
        <div className="flex items-center gap-1.5">
          <span className="w-12 shrink-0 text-[10px] text-muted-foreground">Role</span>
          <Select
            value={role}
            onValueChange={(value: string): void => {
              patch({ role: value as OfficeAdvisorRole })
            }}
          >
            <SelectTrigger size="sm" aria-label="Adviser of this step" className="h-6 w-44 text-[10px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {roleChoices.map((candidate) => (
                <SelectItem key={candidate} value={candidate} className="text-xs">
                  {candidate}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {step.kind === 'land' ? (
        <div className="flex items-center gap-1.5">
          <span className="w-12 shrink-0 text-[10px] text-muted-foreground">Land</span>
          <Select
            value={step.landMode ?? DEFAULT_LAND}
            onValueChange={(value: string): void => {
              patch({
                landMode: value === DEFAULT_LAND ? undefined : (value as OfficeLandMode)
              })
            }}
          >
            <SelectTrigger size="sm" aria-label="How this step lands" className="h-6 w-56 text-[10px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={DEFAULT_LAND} className="text-xs">
                As the office is set
              </SelectItem>
              {OFFICE_LAND_MODES.map((mode) => (
                <SelectItem key={mode} value={mode} className="text-xs">
                  {OFFICE_LAND_MODE_LABELS[mode]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {step.kind === 'approve' ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-12 shrink-0 text-[10px] text-muted-foreground">Ask</span>
          <Select
            value={step.when ?? 'risky'}
            onValueChange={(value: string): void =>
              patch({ when: value === 'always' ? 'always' : 'risky' })
            }
          >
            <SelectTrigger size="sm" aria-label="When this approval is asked" className="h-6 w-32 text-[10px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="risky" className="text-xs">
                Only if risky
              </SelectItem>
              <SelectItem value="always" className="text-xs">
                Always
              </SelectItem>
            </SelectContent>
          </Select>
          <span className="text-[10px] text-muted-foreground">Timeout (min)</span>
          <Input
            type="number"
            min={1}
            max={10080}
            value={step.timeoutMinutes === undefined ? '' : String(step.timeoutMinutes)}
            onChange={(event): void => {
              const text = event.target.value.trim()
              patch({
                timeoutMinutes: text.length === 0 ? undefined : Number(text)
              })
            }}
            aria-label="Minutes before an unanswered approval counts as yes"
            placeholder="waits"
            className="h-6 w-20 text-[10px]"
          />
        </div>
      ) : null}

      {step.kind === 'develop' || step.kind === 'test' ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="w-12 shrink-0 text-[10px] text-muted-foreground">Model</span>
          <Input
            value={step.model ?? ''}
            maxLength={100}
            onChange={(event): void => {
              patch({ model: event.target.value })
            }}
            aria-label="Model for this step"
            placeholder="As usual"
            className="h-6 w-40 text-[10px]"
          />
          <span className="text-[10px] text-muted-foreground">Effort</span>
          <Select
            value={step.effort ?? DEFAULT_EFFORT}
            onValueChange={(value: string): void =>
              patch({
                effort: value === DEFAULT_EFFORT ? undefined : (value as OfficeFlowStep['effort'])
              })
            }
          >
            <SelectTrigger size="sm" aria-label="Effort for this step" className="h-6 w-24 text-[10px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={DEFAULT_EFFORT} className="text-xs">
                Default
              </SelectItem>
              {OFFICE_EFFORTS.filter((effort) => effort !== '').map((effort) => (
                <SelectItem key={effort} value={effort} className="text-xs">
                  {OFFICE_EFFORT_LABELS[effort]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <Input
        value={step.note ?? ''}
        maxLength={OFFICE_FLOW_NOTE_MAX}
        onChange={(event): void => {
          patch({ note: event.target.value })
        }}
        aria-label={`Note for step ${index + 1}`}
        placeholder="What should this step pay attention to? (optional)"
        className="h-6 text-[10px]"
      />
    </li>
  )

  /** The list buttons replace the whole plan; the step fields patch only their own step. */
  function patchFromPlan(next: OfficeFlowPlan): void {
    onPlan(next)
  }
}

/** D122: the whole plan while it is being edited by hand. */
function PlanEditor({
  plan,
  roleChoices,
  onChange
}: {
  readonly plan: OfficeFlowPlan
  readonly roleChoices: readonly OfficeAdvisorRole[]
  readonly onChange: (next: OfficeFlowPlan) => void
}): ReactElement {
  return (
    <ul className="flex flex-col gap-2">
      {plan.routes.map((route): ReactElement => (
        <RouteEditor
          key={route.id}
          plan={plan}
          route={route}
          roles={roleChoices}
          onChange={onChange}
        />
      ))}
      <li>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-office-flow-add-route=""
          onClick={(): void => onChange(addRoute(plan, 'New route'))}
        >
          <Plus aria-hidden="true" />
          Add route
        </Button>
      </li>
    </ul>
  )
}

/** D122: one route's editable name, match and steps. */
function RouteEditor({
  plan,
  route,
  roles,
  onChange
}: {
  readonly plan: OfficeFlowPlan
  readonly route: OfficeFlowRoute
  readonly roles: readonly OfficeAdvisorRole[]
  readonly onChange: (next: OfficeFlowPlan) => void
}): ReactElement {
  const [keywords, setKeywords] = useState<string>(keywordsText(route))
  const isDefault = plan.defaultRouteId === route.id
  return (
    <li
      data-office-flow-route={route.id}
      className={cn(
        'flex flex-col gap-1.5 rounded-md border px-2 py-1.5',
        isDefault ? 'border-foreground/30 bg-accent/40' : 'border-border/60 bg-background/50'
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          value={route.name}
          onChange={(event): void => onChange(updateRoute(plan, route.id, { name: event.target.value }))}
          aria-label={`Name of route ${route.id}`}
          className="h-6 w-44 text-[11px] font-medium"
        />
        <Button
          type="button"
          variant={isDefault ? 'secondary' : 'outline'}
          size="xs"
          data-office-flow-make-default={route.id}
          aria-pressed={isDefault}
          onClick={(): void => onChange(updateRoute(plan, route.id, { isDefault: !isDefault }))}
        >
          {isDefault ? 'Default' : 'Make default'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="ml-auto text-muted-foreground/70 hover:text-destructive"
          aria-label={`Remove route ${route.name}`}
          disabled={plan.routes.length <= 1}
          onClick={(): void => onChange(removeRoute(plan, route.id))}
        >
          <Trash2 className="size-3" aria-hidden="true" />
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Select
          value={route.match.intent ?? ANY_INTENT}
          onValueChange={(value: string): void =>
            onChange(
              updateRoute(plan, route.id, {
                intent: value === ANY_INTENT ? undefined : (value as OfficeTaskIntent)
              })
            )
          }
        >
          <SelectTrigger size="sm" aria-label={`Tasks route ${route.name} matches`} className="h-6 w-28 text-[10px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={ANY_INTENT} className="text-xs">
              Any task
            </SelectItem>
            <SelectItem value="build" className="text-xs">
              Build tasks
            </SelectItem>
            <SelectItem value="test" className="text-xs">
              Test tasks
            </SelectItem>
          </SelectContent>
        </Select>
        <Input
          value={keywords}
          onChange={(event): void => {
            setKeywords(event.target.value)
            onChange(
              updateRoute(plan, route.id, {
                keywords: event.target.value
                  .split(',')
                  .map((keyword) => keyword.trim())
                  .filter((keyword) => keyword.length > 0)
              })
            )
          }}
          aria-label={`Keywords of route ${route.name}, comma separated`}
          placeholder="Keywords, comma separated (empty = any)"
          className="h-6 min-w-40 flex-1 text-[10px]"
        />
      </div>

      <ol className="flex flex-col gap-1">
        {route.steps.map((step, index): ReactElement => (
          <StepEditor
            key={`${route.id}-${String(index)}`}
            plan={plan}
            route={route}
            step={step}
            index={index}
            roles={roles}
            onPlan={onChange}
          />
        ))}
      </ol>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-office-flow-add-step={route.id}
          onClick={(): void => onChange(addStep(plan, route.id, 'develop'))}
        >
          <Plus aria-hidden="true" />
          Add step
        </Button>
        <span className="text-[10px] text-muted-foreground">A new step is a Develop step; change its kind to fit.</span>
      </div>
      <DryRunPanel route={route} />
    </li>
  )
}

export interface OfficeSetupFlowProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
  /** D122: the snapshot's flow warnings (dropped routes, switched-off advisers); absent = derived from the saved plan. */
  readonly warnings?: readonly OfficeFlowWarning[]
}

export function OfficeSetupFlow({ settings, onChange, warnings }: OfficeSetupFlowProps): ReactElement {
  const plan = flowPlanOf(settings)
  const [text, setText] = useState<string>(plan?.prompt ?? '')
  const [preview, setPreview] = useState<OfficeFlowPlan | null>(null)
  const [editing, setEditing] = useState<OfficeFlowPlan | null>(null)
  const [compiling, setCompiling] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [editError, setEditError] = useState<string | null>(null)

  // A saved or removed plan (Use this flow / Back to the built-in flow) is what the box starts from.
  useEffect((): void => {
    setText(plan?.prompt ?? '')
    setPreview(null)
    setEditing(null)
    setError(null)
    setEditError(null)
  }, [plan])

  const tooLong = text.length > OFFICE_FLOW_PROMPT_MAX
  const canCompile = text.trim().length > 0 && !tooLong && !compiling

  function roleTitle(role: string): string {
    return isOfficeRole(role) ? effectiveTemplate(settings, role).title : role.toUpperCase()
  }

  /** D122: the adviser titles an off-adviser warning names. */
  function warningTitles(): Record<string, string> {
    const titles: Record<string, string> = {}
    for (const role of flowAdvisorRoles(settings)) titles[role] = effectiveTemplate(settings, role).title
    return titles
  }

  const shownWarnings =
    warnings ??
    (plan === undefined ? [] : flowWarnings(plan, activeAdvisorRoles(settings), warningTitles()))

  async function compile(): Promise<void> {
    if (!canCompile) return
    setCompiling(true)
    setError(null)
    setPreview(null)
    setEditing(null)
    try {
      setPreview(await window.api.officeCompileFlow(text.trim()))
    } catch (err: unknown) {
      const message = errorMessage(err).trim()
      setError(message.length > 0 ? message : 'The PM could not compile the flow. Try again.')
    } finally {
      setCompiling(false)
    }
  }

  /** D122: asFlowPlan is the one validation; its first error is shown inline and nothing reaches the draft. */
  function applyPlan(raw: OfficeFlowPlan): boolean {
    try {
      const valid = asFlowPlan(raw, flowAdvisorRoles(settings), Date.now())
      const version = nextPlanVersion(plan, valid)
      onChange(setFlowPlan(settings, { ...valid, version }))
      setError(null)
      setEditError(null)
      return true
    } catch (err: unknown) {
      const message = errorMessage(err).trim()
      setEditError(message.length > 0 ? message : 'The flow is not valid yet.')
      return false
    }
  }

  function usePreview(): void {
    if (preview === null) return
    if (applyPlan(preview)) setPreview(null)
  }

  function saveEdit(): void {
    if (editing === null) return
    if (applyPlan(editing)) setEditing(null)
  }

  function startEdit(base: OfficeFlowPlan): void {
    setEditing({ ...base, routes: base.routes.map((route) => ({ ...route, steps: [...route.steps] })) })
    setEditError(null)
    setError(null)
  }

  function backToBuiltIn(): void {
    setPreview(null)
    setEditing(null)
    onChange(setFlowPlan(settings, undefined))
  }

  const shownPlan = editing ?? preview ?? plan ?? null
  const editingNow = editing !== null

  return (
    <section
      data-office-flow=""
      aria-labelledby="office-flow-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <Workflow className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-flow-title" className="text-[13px] font-semibold tracking-tight">
          Your flow
        </h2>
        <span className="text-[11px] text-muted-foreground">
          Write how work should move; Compile turns it into steps the app runs exactly.
        </span>
      </div>

      <div className="flex flex-col gap-2 p-3">
        {shownWarnings.length > 0 ? (
          <ul data-office-flow-warnings="" className="flex flex-col gap-0.5">
            {shownWarnings.map((warning, index): ReactElement => (
              <li
                key={`${String(index)}-${warning.text}`}
                className="flex items-start gap-1.5 text-[11px] text-[var(--attn-permission)]"
              >
                <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                <span>{warning.text}</span>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <p data-office-flow-status="" className="text-[12px] text-foreground">
            {flowStatusText(plan, compiledAtLabel)}
          </p>
          {plan !== undefined ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-office-flow-back=""
              onClick={backToBuiltIn}
            >
              Back to the built-in flow
            </Button>
          ) : null}
        </div>

        <Label htmlFor="office-flow-prompt" className="text-[12px] font-medium">
          Write the flow in plain words
        </Label>
        <Textarea
          id="office-flow-prompt"
          data-office-flow-prompt=""
          value={text}
          onChange={(event): void => setText(event.target.value)}
          placeholder={FLOW_PLACEHOLDER}
          aria-label="Write the flow in plain words"
          aria-invalid={tooLong}
          spellCheck={false}
          className="min-h-24 text-xs"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" data-office-flow-compile="" disabled={!canCompile} onClick={(): void => void compile()}>
            {compiling ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
            {compiling ? 'Asking the PM…' : 'Compile'}
          </Button>
          <p data-office-flow-counter="" className="text-[10px] tabular-nums text-muted-foreground">
            {String(text.length)} / {String(OFFICE_FLOW_PROMPT_MAX)}
          </p>
        </div>
        {tooLong ? (
          <p role="alert" className="text-[11px] text-destructive">
            The flow must be {String(OFFICE_FLOW_PROMPT_MAX)} characters or fewer.
          </p>
        ) : null}
        {error !== null ? (
          <p role="alert" data-office-flow-error="" className="text-[11px] text-destructive">
            {error}
          </p>
        ) : null}

        {shownPlan !== null && !editingNow ? (
          <div data-office-flow-preview="" className="flex flex-col gap-2 rounded-lg border border-border bg-card/40 p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-medium">
                {preview !== null ? 'What Compile made' : 'Your flow'}
              </span>
              <span className="ml-auto flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-office-flow-edit=""
                  onClick={(): void => startEdit(shownPlan)}
                >
                  <Pencil aria-hidden="true" />
                  Edit
                </Button>
                {preview !== null ? (
                  <>
                    <Button type="button" size="xs" data-office-flow-use="" onClick={usePreview}>
                      Use this flow
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-office-flow-discard=""
                      onClick={(): void => setPreview(null)}
                    >
                      Discard
                    </Button>
                  </>
                ) : null}
              </span>
            </div>
            <ul className="flex flex-col gap-2">
              {shownPlan.routes.map((route): ReactElement => (
                <RouteCard
                  key={route.id}
                  route={route}
                  isDefault={route.id === shownPlan.defaultRouteId}
                  roleTitle={roleTitle}
                />
              ))}
            </ul>
          </div>
        ) : null}

        {shownPlan !== null && editingNow ? (
          <div data-office-flow-editor="" className="flex flex-col gap-2 rounded-lg border border-border bg-card/40 p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-medium">Edit your flow</span>
              <span className="ml-auto flex items-center gap-1.5">
                <Button type="button" size="xs" data-office-flow-save="" onClick={saveEdit}>
                  Save
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-office-flow-cancel=""
                  onClick={(): void => {
                    setEditing(null)
                    setEditError(null)
                  }}
                >
                  Cancel
                </Button>
              </span>
            </div>
            {editError !== null ? (
              <p role="alert" data-office-flow-edit-error="" className="text-[11px] text-destructive">
                {editError}
              </p>
            ) : null}
            <PlanEditor
              plan={shownPlan}
              roleChoices={flowStepRoleChoices(settings)}
              onChange={setEditing}
            />
          </div>
        ) : null}

        <p className="text-[11px] leading-snug text-muted-foreground">
          Compile asks the PM, so the team starts if it is not running. Nothing changes until you Save. Tasks already
          running keep their flow.
        </p>
      </div>
    </section>
  )
}
