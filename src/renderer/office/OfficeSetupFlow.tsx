// Office mode (D121): the "Your flow" section of the Office setup screen. The person writes how the team should work in
// plain words, Compile asks the PM to turn that into routes of steps, and the preview shows exactly what will run.
// Nothing reaches the office until "Use this flow" puts the plan in the draft and the person saves the whole setup.

import { useEffect, useState, type ReactElement } from 'react'
import { Loader2, Workflow } from 'lucide-react'
import type { OfficeFlowPlan, OfficeFlowRoute, OfficeSettingsFile } from '../../shared/officeTypes'
import { OFFICE_FLOW_PROMPT_MAX, isOfficeRole } from '../../shared/officeTypes'
import { describeRoute, describeStep } from '../../shared/officeFlowPlan'
import { errorMessage } from '../../shared/guards'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { effectiveTemplate, flowPlanOf, flowStatusText, setFlowPlan } from './officeEditorLogic'

const FLOW_PLACEHOLDER =
  'Bugs: a developer fixes it, the Tester tests it, no review. Features: BA and SA advise first, then a developer builds it, the Tester tests, SA reviews, I approve, then open a PR. Testing-only tickets: the Tester tests and reports.'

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

export interface OfficeSetupFlowProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

export function OfficeSetupFlow({ settings, onChange }: OfficeSetupFlowProps): ReactElement {
  const plan = flowPlanOf(settings)
  const [text, setText] = useState<string>(plan?.prompt ?? '')
  const [preview, setPreview] = useState<OfficeFlowPlan | null>(null)
  const [compiling, setCompiling] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)

  // A saved or removed plan (Use this flow / Back to the built-in flow) is what the box starts from.
  useEffect((): void => {
    setText(plan?.prompt ?? '')
    setPreview(null)
    setError(null)
  }, [plan])

  const tooLong = text.length > OFFICE_FLOW_PROMPT_MAX
  const canCompile = text.trim().length > 0 && !tooLong && !compiling

  function roleTitle(role: string): string {
    return isOfficeRole(role) ? effectiveTemplate(settings, role).title : role.toUpperCase()
  }

  async function compile(): Promise<void> {
    if (!canCompile) return
    setCompiling(true)
    setError(null)
    setPreview(null)
    try {
      setPreview(await window.api.officeCompileFlow(text.trim()))
    } catch (err: unknown) {
      const message = errorMessage(err).trim()
      setError(message.length > 0 ? message : 'The PM could not compile the flow. Try again.')
    } finally {
      setCompiling(false)
    }
  }

  function backToBuiltIn(): void {
    setPreview(null)
    onChange(setFlowPlan(settings, undefined))
  }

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
          <p
            data-office-flow-counter=""
            className="text-[10px] tabular-nums text-muted-foreground"
          >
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

        {preview !== null ? (
          <div data-office-flow-preview="" className="flex flex-col gap-2 rounded-lg border border-border bg-card/40 p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-medium">What Compile made</span>
              <span className="ml-auto flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  data-office-flow-use=""
                  onClick={(): void => onChange(setFlowPlan(settings, preview))}
                >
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
              </span>
            </div>

            <ul className="flex flex-col gap-2">
              {preview.routes.map((route): ReactElement => (
                <li
                  key={route.id}
                  data-office-flow-route={route.id}
                  className={cn(
                    'flex flex-col gap-1 rounded-md border px-2 py-1.5',
                    route.id === preview.defaultRouteId
                      ? 'border-foreground/30 bg-accent/40'
                      : 'border-border/60 bg-background/50'
                  )}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] font-medium tracking-tight">{route.name}</span>
                    {route.id === preview.defaultRouteId ? (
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
                    {route.id === preview.defaultRouteId ? ' (used when nothing else matches)' : ''}
                  </p>
                  <ol
                    aria-label={describeRoute(route, roleTitle)}
                    className="flex flex-wrap items-start gap-1"
                  >
                    {route.steps.map((step, index): ReactElement => (
                      <li
                        key={`${route.id}-${String(index)}`}
                        data-office-flow-step={step.kind}
                        className="flex max-w-full flex-col rounded-md border border-border/60 bg-card/60 px-1.5 py-0.5"
                      >
                        <span className="text-[10px] font-medium leading-snug">
                          {describeStep(step, roleTitle)}
                        </span>
                        {step.note !== undefined && step.note.trim().length > 0 ? (
                          <span
                            title={step.note}
                            className="text-[9px] leading-snug text-muted-foreground"
                          >
                            {step.note}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </li>
              ))}
            </ul>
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
