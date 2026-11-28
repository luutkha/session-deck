// Office mode (D101, D102): the Office settings form. One draft OfficeSettingsFile holds every tab (General, Developers,
// Roles, Workflow) and a single Save sends the whole object through the existing onSave(settings) IPC. A push from main
// replaces the draft only while the form is clean, so a background snapshot cannot wipe what the person is typing.

import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react'
import type { OfficeSettingsFile } from '../../shared/officeTypes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { OfficeTemplateEditor } from './OfficeTemplateEditor'
import { OfficeWorkflowEditor } from './OfficeWorkflowEditor'
import { DEV_INSTRUCTIONS_MAX, editorProblems } from './officeEditorLogic'
import { validateSettingsForm } from './officeLogic'

export interface OfficeSettingsFormProps {
  readonly settings: OfficeSettingsFile
  readonly resolvedHubRoot: string
  readonly resolvedQuestionHubPath: string
  readonly busy: boolean
  readonly onSave: (settings: OfficeSettingsFile) => Promise<void>
}

type SettingsTab = 'general' | 'developers' | 'roles' | 'workflow'

const SETTINGS_TABS: readonly { readonly id: SettingsTab; readonly label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'developers', label: 'Developers' },
  { id: 'roles', label: 'Roles' },
  { id: 'workflow', label: 'Workflow' }
]

/**
 * The settings object is plain data built by main's parser (same keys, same order), so a JSON comparison is an exact
 * dirty check without a hand-written deep compare that would miss a field added later.
 */
function sameSettings(left: OfficeSettingsFile, right: OfficeSettingsFile): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function OfficeSettingsForm(props: OfficeSettingsFormProps): ReactElement {
  const { settings, resolvedHubRoot, resolvedQuestionHubPath, busy, onSave } = props
  const [draft, setDraft] = useState<OfficeSettingsFile>(settings)
  const [tab, setTab] = useState<SettingsTab>('general')
  // The settings the draft was last synced with. Comparing the draft to this (not to the incoming push) is what tells
  // "the person changed nothing" apart from "main pushed a new settings while there are unsaved edits".
  const syncedSettings = useRef<OfficeSettingsFile>(settings)

  useEffect((): void => {
    const previous = syncedSettings.current
    syncedSettings.current = settings
    setDraft((current) => (sameSettings(current, previous) ? settings : current))
  }, [settings])

  const validation = validateSettingsForm(draft)
  const problems = editorProblems(draft)
  const errors = validation === null ? problems : [validation, ...problems]
  const changed = !sameSettings(draft, settings)
  const canSave = errors.length === 0 && changed && !busy

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!canSave) return
    await onSave(draft)
  }

  return (
    <form
      onSubmit={(event): void => {
        void submit(event)
      }}
      className="flex flex-col"
    >
      <div
        role="tablist"
        aria-label="Office settings"
        className="flex flex-wrap items-center gap-1 border-b border-border/60 px-3 py-2"
      >
        {SETTINGS_TABS.map((item): ReactElement => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            data-office-settings-tab={item.id}
            onClick={(): void => setTab(item.id)}
            className={cn(
              'cursor-pointer rounded-md px-2.5 py-1 text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
              tab === item.id
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" aria-label={tab} className="flex flex-col gap-4 p-3">
        {tab === 'general' ? (
          <>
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
          </>
        ) : null}

        {tab === 'developers' ? (
          <>
            <div className="flex flex-col gap-1">
              <Label htmlFor="office-dev-model" className="text-[13px] font-medium text-foreground">
                Developer model (optional)
              </Label>
              <Input
                id="office-dev-model"
                type="text"
                data-office-dev-model=""
                value={draft.developer.model}
                onChange={(event): void =>
                  setDraft({ ...draft, developer: { ...draft.developer, model: event.target.value } })
                }
                placeholder="Office model"
                aria-label="Developer model"
                className="h-8 text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                Used by every developer. Empty uses the Office model.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="office-dev-instructions" className="text-[13px] font-medium text-foreground">
                Extra instructions
              </Label>
              <Textarea
                id="office-dev-instructions"
                data-office-dev-instructions=""
                value={draft.developer.extraInstructions}
                onChange={(event): void =>
                  setDraft({ ...draft, developer: { ...draft.developer, extraInstructions: event.target.value } })
                }
                aria-label="Developer extra instructions"
                placeholder="Anything every developer must know or do."
                spellCheck={false}
                className="min-h-32 text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                Added under the Developer template. Each developer gets its own new git worktree of the task&apos;s repo.
              </p>
              <p className="text-right text-[10px] text-muted-foreground">
                {String(draft.developer.extraInstructions.length)} / {String(DEV_INSTRUCTIONS_MAX)}
              </p>
            </div>
          </>
        ) : null}

        {tab === 'roles' ? <OfficeTemplateEditor settings={draft} onChange={setDraft} /> : null}

        {tab === 'workflow' ? <OfficeWorkflowEditor settings={draft} onChange={setDraft} /> : null}
      </div>

      <div className="flex flex-col gap-2 border-t border-border/60 px-3 py-2">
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
            onClick={(): void => setDraft(settings)}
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
