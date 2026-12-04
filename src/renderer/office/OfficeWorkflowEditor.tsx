// Office mode (D102, D103): the routing hints of the workflow, used by OfficePipeline. One field per active adviser: the
// words that suggest it to the Tech Lead's topic routing. Editing returns a whole new settings file for the draft.
// D122: the workflow editor also holds the safety switches (risk gate, extra risky paths, reviewer running commands) and
// the model/effort a small (size S) task runs on. Absent values read as their defaults and are stored as absent again.

import { useEffect, useRef, useState, type ReactElement } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { OfficeAdvisorRole, OfficeEffort, OfficeSettingsFile, OfficeWorkflow } from '../../shared/officeTypes'
import { OFFICE_EFFORTS } from '../../shared/officeTypes'
import { DEFAULT_RISK_PATTERNS } from '../../shared/officeRisk'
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
import { Textarea } from '@/components/ui/textarea'
import { effectiveTemplate, setRoutingKeywords } from './officeEditorLogic'
import {
  OFFICE_RISK_PATTERN_MAX,
  OFFICE_RISK_PATTERNS_MAX,
  parseRiskPatterns,
  riskPatternsProblem
} from './officeLogic'

export interface OfficeRoutingHintsProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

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

export function OfficeRoutingHints({ settings, onChange }: OfficeRoutingHintsProps): ReactElement {
  // The Tech Lead is the one asking, so it never gets a routing rule of its own.
  const active = activeAdvisorRoles(settings).filter((role) => role !== 'techlead')

  return (
    <section data-office-routing-hints="" aria-labelledby="office-routing-title" className="flex flex-col gap-2">
      <div>
        <h3 id="office-routing-title" className="text-[12px] font-semibold tracking-tight">
          Routing hints
        </h3>
        <p className="text-[10px] text-muted-foreground">
          Words that suggest this adviser to the Tech Lead.
        </p>
      </div>
      {active.length === 0 ? (
        <p className="text-[11px] italic text-muted-foreground/60">
          No adviser is active, so every question goes to the Tech Lead.
        </p>
      ) : (
        <div className="grid gap-x-4 gap-y-1.5 xl:grid-cols-2">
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
      )}
    </section>
  )
}

// D122: the workflow settings are plain data on OfficeWorkflow. Every getter reads the shipped default for an older file
// that has no key, and every setter removes the key again when the value is the default, so toggling twice leaves nothing
// stored (exactOptionalPropertyTypes: an absent field is omitted, never set to undefined).

type MutableWorkflow = { -readonly [K in keyof OfficeWorkflow]: OfficeWorkflow[K] }

/** D122: a risky change waits for the person before it lands; absent = on. */
export function riskGateOn(settings: OfficeSettingsFile): boolean {
  return settings.workflow.riskGate !== false
}

/** D122: the reviewer may run the repo's build/test commands in the worktree; absent = on. */
export function reviewerRunsCodeOn(settings: OfficeSettingsFile): boolean {
  return settings.workflow.reviewerRunsCode !== false
}

/** D122: the extra risky globs on top of DEFAULT_RISK_PATTERNS (empty = the built-in set only). */
export function workflowRiskPatterns(settings: OfficeSettingsFile): readonly string[] {
  return settings.workflow.riskPatterns ?? []
}

/** D122: the model of a size S task ('' = as usual). */
export function smallTaskModelOf(settings: OfficeSettingsFile): string {
  return settings.workflow.smallTaskModel ?? ''
}

/** D122: the effort of a size S task ('' = as usual). */
export function smallTaskEffortOf(settings: OfficeSettingsFile): OfficeEffort {
  return OFFICE_EFFORTS.find((effort) => effort === settings.workflow.smallTaskEffort) ?? ''
}

export function setRiskGate(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (riskGateOn(settings) === on) return settings
  const workflow: MutableWorkflow = { ...settings.workflow }
  if (on) {
    delete workflow.riskGate
  } else {
    workflow.riskGate = false
  }
  return { ...settings, workflow }
}

export function setReviewerRunsCode(settings: OfficeSettingsFile, on: boolean): OfficeSettingsFile {
  if (reviewerRunsCodeOn(settings) === on) return settings
  const workflow: MutableWorkflow = { ...settings.workflow }
  if (on) {
    delete workflow.reviewerRunsCode
  } else {
    workflow.reviewerRunsCode = false
  }
  return { ...settings, workflow }
}

/** Replaces the extra risky paths; an empty list drops the key so the built-in set is the only one left. */
export function setWorkflowRiskPatterns(
  settings: OfficeSettingsFile,
  patterns: readonly string[]
): OfficeSettingsFile {
  const next = patterns.map((pattern) => pattern.trim()).filter((pattern) => pattern.length > 0)
  const current = workflowRiskPatterns(settings)
  if (next.length === current.length && next.every((pattern, index) => pattern === current[index])) {
    return settings
  }
  const workflow: MutableWorkflow = { ...settings.workflow }
  if (next.length === 0) {
    delete workflow.riskPatterns
  } else {
    workflow.riskPatterns = next
  }
  return { ...settings, workflow }
}

/** Stores the small-task model as typed; a blank field means "as usual", which is the absent key. */
export function setSmallTaskModel(settings: OfficeSettingsFile, text: string): OfficeSettingsFile {
  if (smallTaskModelOf(settings) === text) return settings
  const workflow: MutableWorkflow = { ...settings.workflow }
  if (text.trim().length === 0) {
    delete workflow.smallTaskModel
  } else {
    workflow.smallTaskModel = text
  }
  return { ...settings, workflow }
}

export function setSmallTaskEffort(settings: OfficeSettingsFile, effort: OfficeEffort): OfficeSettingsFile {
  const picked = OFFICE_EFFORTS.find((value) => value === effort)
  if (picked === undefined || smallTaskEffortOf(settings) === picked) return settings
  const workflow: MutableWorkflow = { ...settings.workflow }
  if (picked === '') {
    delete workflow.smallTaskEffort
  } else {
    workflow.smallTaskEffort = picked
  }
  return { ...settings, workflow }
}

/** The Radix Select cannot hold '' as an item value, so "as usual" gets a sentinel. */
const EFFORT_AS_USUAL = '__as-usual__'

export interface OfficeWorkflowEditorProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

/**
 * D122: the Safety and Small tasks groups of the workflow. It edits the setup draft through the same onChange the rest
 * of the editor uses, so nothing is saved until the person saves the whole setup.
 */
export function OfficeWorkflowEditor({ settings, onChange }: OfficeWorkflowEditorProps): ReactElement {
  const patterns = workflowRiskPatterns(settings)
  const [patternsText, setPatternsText] = useState<string>(patterns.join('\n'))
  // D122: what we last wrote, so an outside snapshot resets the field but our own normalized writes do not fight the caret.
  const lastCommitted = useRef<readonly string[]>(patterns)
  const patternsProblem = riskPatternsProblem(patternsText)

  useEffect((): void => {
    const unchanged =
      patterns.length === lastCommitted.current.length &&
      patterns.every((pattern, index) => pattern === lastCommitted.current[index])
    if (unchanged) return
    lastCommitted.current = patterns
    setPatternsText(patterns.join('\n'))
  }, [patterns])

  return (
    <section
      data-office-workflow-editor=""
      aria-labelledby="office-workflow-editor-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <ShieldCheck className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-workflow-editor-title" className="text-[13px] font-semibold tracking-tight">
          Workflow rules
        </h2>
        <span className="text-[11px] text-muted-foreground">
          When the app asks you, and how small tasks run.
        </span>
      </div>

      <div className="flex flex-col gap-4 p-3">
        <div role="group" aria-labelledby="office-safety-title" className="flex flex-col gap-2">
          <div>
            <h3 id="office-safety-title" className="text-[12px] font-semibold tracking-tight">
              Safety
            </h3>
            <p className="text-[10px] text-muted-foreground">
              The app asks you before a risky change lands on its own.
            </p>
          </div>

          <div className="flex items-start gap-2">
            <Switch
              id="office-risk-gate"
              checked={riskGateOn(settings)}
              aria-label="Ask before landing a risky change"
              data-office-risk-gate=""
              onCheckedChange={(checked): void => onChange(setRiskGate(settings, checked === true))}
            />
            <span className="flex flex-col gap-0.5">
              <Label htmlFor="office-risk-gate" className="text-[11px] font-medium leading-snug">
                Ask before landing a risky change
              </Label>
              <span className="text-[10px] leading-snug text-muted-foreground">
                A landing the app starts by itself waits for your approval when the change is risky.
              </span>
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="office-risk-patterns" className="text-[11px] font-medium">
              Extra risky paths
            </Label>
            <Textarea
              id="office-risk-patterns"
              data-office-risk-patterns=""
              value={patternsText}
              onChange={(event): void => {
                const value = event.target.value
                setPatternsText(value)
                if (riskPatternsProblem(value) !== null) return
                const next = parseRiskPatterns(value)
                lastCommitted.current = next
                onChange(setWorkflowRiskPatterns(settings, next))
              }}
              placeholder={'db/migrations/**\ninfra/**'}
              aria-label="Extra risky paths"
              aria-invalid={patternsProblem !== null}
              spellCheck={false}
              className="min-h-20 font-mono text-[11px]"
            />
            <p className="text-[10px] leading-snug text-muted-foreground">
              One glob per line, up to {String(OFFICE_RISK_PATTERNS_MAX)}, each{' '}
              {String(OFFICE_RISK_PATTERN_MAX)} characters or fewer. Added to the built-in list:{' '}
              <span className="font-mono">{DEFAULT_RISK_PATTERNS.join(', ')}</span>
            </p>
            {patternsProblem !== null ? (
              <p role="alert" className="text-[10px] text-destructive">
                {patternsProblem}
              </p>
            ) : null}
          </div>

          <div className="flex items-start gap-2">
            <Switch
              id="office-reviewer-runs-code"
              checked={reviewerRunsCodeOn(settings)}
              aria-label="Reviewer may run the repo's commands in the worktree"
              data-office-reviewer-runs-code=""
              onCheckedChange={(checked): void => onChange(setReviewerRunsCode(settings, checked === true))}
            />
            <span className="flex flex-col gap-0.5">
              <Label htmlFor="office-reviewer-runs-code" className="text-[11px] font-medium leading-snug">
                Reviewer may run the repo&apos;s commands in the worktree
              </Label>
              <span className="text-[10px] leading-snug text-muted-foreground">
                Off: the reviewer reads the change only and does not run commands.
              </span>
            </span>
          </div>
        </div>

        <div
          role="group"
          aria-labelledby="office-small-tasks-title"
          className="flex flex-col gap-2 border-t border-border/60 pt-3"
        >
          <div>
            <h3 id="office-small-tasks-title" className="text-[12px] font-semibold tracking-tight">
              Small tasks (size S)
            </h3>
            <p className="text-[10px] text-muted-foreground">
              The PM sizes each task. Size S skips the advisers and sends a smaller model to the developer and Tester.
            </p>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="office-small-task-model" className="text-[11px] font-medium">
                Model
              </Label>
              <Input
                id="office-small-task-model"
                data-office-small-task-model=""
                type="text"
                value={smallTaskModelOf(settings)}
                onChange={(event): void => onChange(setSmallTaskModel(settings, event.target.value))}
                placeholder="Office model"
                aria-label="Small task model"
                maxLength={100}
                spellCheck={false}
                className="h-8 text-[11px]"
              />
              <p className="text-[10px] text-muted-foreground">Empty = as usual.</p>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="office-small-task-effort" className="text-[11px] font-medium">
                Effort
              </Label>
              <Select
                value={smallTaskEffortOf(settings) === '' ? EFFORT_AS_USUAL : smallTaskEffortOf(settings)}
                onValueChange={(value: string): void => {
                  const picked = value === EFFORT_AS_USUAL ? '' : OFFICE_EFFORTS.find((effort) => effort === value)
                  if (picked !== undefined) onChange(setSmallTaskEffort(settings, picked))
                }}
              >
                <SelectTrigger
                  id="office-small-task-effort"
                  size="sm"
                  aria-label="Small task effort"
                  data-office-small-task-effort=""
                  className="h-8 w-full text-[11px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {OFFICE_EFFORTS.map((effort): ReactElement => {
                    const value = effort === '' ? EFFORT_AS_USUAL : effort
                    return (
                      <SelectItem key={value} value={value} className="text-xs">
                        {effort === '' ? 'As usual' : effort}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
              <p className="text-[10px] text-muted-foreground">As usual keeps the developer&apos;s own effort.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
