// Office mode (D101, D103): the Office settings form of the Team screen. One draft OfficeSettingsFile holds the general
// settings (hub folders, model, report sound) and a single Save sends the whole object through the existing
// onSave(settings) IPC. Roles and the workflow moved to the Office setup screen (OfficeSetup). A push from main replaces
// the draft only while the form is clean, so a background snapshot cannot wipe what the person is typing; a dirty draft
// gets a notice with a button to take the new settings instead (D109).

import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react'
import type { OfficeRemoteView, OfficeSettingsFile } from '../../shared/officeTypes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { OfficeRemoteCard } from './OfficeRemoteCard'
import {
  discardDraft,
  editorProblems,
  nextDraftOnSnapshot,
  sameOfficeSettings,
  setBudgets,
  setCleanupDevelopers
} from './officeEditorLogic'
import { OFFICE_BUDGET_MAX_USD, validateSettingsForm } from './officeLogic'

export interface OfficeSettingsFormProps {
  readonly settings: OfficeSettingsFile
  readonly resolvedHubRoot: string
  readonly resolvedQuestionHubPath: string
  /** D104: the phone page main runs now (its links and error). */
  readonly remote: OfficeRemoteView
  readonly busy: boolean
  readonly onSave: (settings: OfficeSettingsFile) => Promise<void>
}

export function OfficeSettingsForm(props: OfficeSettingsFormProps): ReactElement {
  const { settings, resolvedHubRoot, resolvedQuestionHubPath, remote, busy, onSave } = props
  const [draft, setDraft] = useState<OfficeSettingsFile>(settings)
  // D109: the settings the draft was made from, and whether an outside change is being kept out of a dirty draft.
  const baseSettings = useRef<OfficeSettingsFile>(settings)
  const [conflict, setConflict] = useState<boolean>(false)

  useEffect((): void => {
    const next = nextDraftOnSnapshot(baseSettings.current, draft, settings)
    baseSettings.current = next.base
    setDraft(next.draft)
    setConflict(next.conflict)
  }, [settings, draft])

  /** D109: puts the draft (and its base) on the settings main has now; the person chose to lose their edits. */
  function discardEdits(): void {
    const reset = discardDraft(settings)
    baseSettings.current = reset.base
    setDraft(reset.draft)
    setConflict(reset.conflict)
  }

  const validation = validateSettingsForm(draft)
  // Templates kept from a hand-edited file can still be invalid; Save must not make that worse (main would refuse it).
  const problems = editorProblems(draft)
  const errors = validation === null ? problems : [validation, ...problems]
  const changed = !sameOfficeSettings(draft, settings)
  const canSave = errors.length === 0 && changed && !busy

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!canSave) return
    await onSave(draft)
  }

  return (
    <form
      data-office-settings-form=""
      onSubmit={(event): void => {
        void submit(event)
      }}
      className="flex flex-col"
    >
      <div className="flex flex-col gap-4 p-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="office-hub-root" className="text-[13px] font-medium text-foreground">
            Knowledge hub folder
          </Label>
          <Input
            id="office-hub-root"
            type="text"
            value={draft.hubRoot}
            onChange={(event): void => setDraft({ ...draft, hubRoot: event.target.value })}
            placeholder={resolvedHubRoot}
            aria-label="Knowledge hub folder"
            className="h-8 text-xs"
          />
          <p className="text-[11px] text-muted-foreground">
            Each role keeps its notes in its own sub-folder here.
          </p>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="office-question-hub" className="text-[13px] font-medium text-foreground">
            Question hub file
          </Label>
          <Input
            id="office-question-hub"
            type="text"
            value={draft.questionHubPath}
            onChange={(event): void => setDraft({ ...draft, questionHubPath: event.target.value })}
            placeholder={resolvedQuestionHubPath}
            aria-label="Question hub file"
            className="h-8 text-xs"
          />
          <p className="text-[11px] text-muted-foreground">
            Where questions for you are kept. Empty uses the default file.
          </p>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="office-model" className="text-[13px] font-medium text-foreground">
            Claude model (optional)
          </Label>
          <Input
            id="office-model"
            type="text"
            value={draft.model}
            onChange={(event): void => setDraft({ ...draft, model: event.target.value })}
            placeholder="Claude's default model"
            aria-label="Claude model"
            className="h-8 text-xs"
          />
          <p className="text-[11px] text-muted-foreground">
            Used for every Office session. Leave empty for Claude&apos;s default.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="office-budget-task" className="text-[13px] font-medium text-foreground">
                Budget per task (USD, 0 = none)
              </Label>
              <Input
                id="office-budget-task"
                data-office-budget-task=""
                type="number"
                min={0}
                max={OFFICE_BUDGET_MAX_USD}
                step="0.01"
                value={draft.budget.perTaskUsd}
                onChange={(event): void => {
                  const value = event.target.value === '' ? 0 : Number(event.target.value)
                  setDraft(setBudgets(draft, { perTaskUsd: value }))
                }}
                aria-label="Budget per task in USD"
                className="h-8 text-xs tabular-nums"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="office-budget-day" className="text-[13px] font-medium text-foreground">
                Budget per day (USD, 0 = none)
              </Label>
              <Input
                id="office-budget-day"
                data-office-budget-day=""
                type="number"
                min={0}
                max={OFFICE_BUDGET_MAX_USD}
                step="0.01"
                value={draft.budget.perDayUsd}
                onChange={(event): void => {
                  const value = event.target.value === '' ? 0 : Number(event.target.value)
                  setDraft(setBudgets(draft, { perDayUsd: value }))
                }}
                aria-label="Budget per day in USD"
                className="h-8 text-xs tabular-nums"
              />
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            A developer task that reaches its cap pauses. Continue raises that task&apos;s cap by one more per-task
            budget; a day cap clears at the next local day.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Switch
            id="office-report-sound"
            checked={draft.reportSound}
            data-office-report-sound=""
            onCheckedChange={(checked): void => setDraft({ ...draft, reportSound: checked })}
          />
          <Label htmlFor="office-report-sound" className="text-[12px] font-normal text-foreground">
            Play a sound when a task report arrives
          </Label>
        </div>

        <div className="flex items-center gap-2">
          <Switch
            id="office-cleanup-developers"
            checked={draft.cleanupDevelopers}
            data-office-cleanup-developers=""
            onCheckedChange={(checked): void =>
              setDraft(setCleanupDevelopers(draft, checked === true))
            }
          />
          <Label htmlFor="office-cleanup-developers" className="text-[12px] font-normal text-foreground">
            Clean up finished developers automatically
          </Label>
        </div>

        <OfficeRemoteCard
          settings={draft.remoteAnswers}
          remote={remote}
          onChange={(next): void => setDraft({ ...draft, remoteAnswers: next })}
        />
      </div>

      <div className="flex flex-col gap-2 border-t border-border/60 px-3 py-2">
        {conflict ? (
          <div
            role="status"
            data-office-settings-conflict=""
            className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card/40 px-2.5 py-1.5"
          >
            <p className="min-w-0 flex-1 text-[11px] text-muted-foreground">
              Office settings were changed elsewhere (e.g. by Jarvis). Discard my edits to see them.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-office-settings-conflict-reset=""
              onClick={discardEdits}
            >
              Discard my edits
            </Button>
          </div>
        ) : null}

        {errors.length > 0 ? (
          <div role="alert" data-office-settings-problems="" className="flex flex-col gap-0.5">
            {errors.map((problem, index): ReactElement => (
              <p key={`${String(index)}-${problem}`} className="text-[11px] text-destructive">
                {problem}
              </p>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={!canSave} data-office-settings-save="">
            Save
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!changed || busy}
            onClick={discardEdits}
          >
            Discard changes
          </Button>
          <p className="text-[11px] text-muted-foreground">
            {changed ? 'Unsaved changes.' : 'Everything is saved.'}
          </p>
        </div>
      </div>
    </form>
  )
}
