// Office mode (D101): the Office settings form (knowledge hub folder, question hub file, optional Claude model).
// Save stays disabled while the form is invalid or unchanged; the placeholders show where main resolves the defaults.

import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import type { OfficeSettingsFile } from '../../shared/officeTypes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { validateSettingsForm } from './officeLogic'

export interface OfficeSettingsFormProps {
  readonly settings: OfficeSettingsFile
  readonly resolvedHubRoot: string
  readonly resolvedQuestionHubPath: string
  readonly busy: boolean
  readonly onSave: (settings: OfficeSettingsFile) => Promise<void>
}

export function OfficeSettingsForm(props: OfficeSettingsFormProps): ReactElement {
  const { settings, resolvedHubRoot, resolvedQuestionHubPath, busy, onSave } = props
  const [draft, setDraft] = useState<OfficeSettingsFile>(settings)

  // A push from main is the truth: when the stored values change, drop the draft. Depend on the three fields, not the
  // object identity (every snapshot is a new object), so typing is not reset by an unrelated push.
  useEffect((): void => {
    setDraft(settings)
  }, [settings.hubRoot, settings.questionHubPath, settings.model])

  const validation = validateSettingsForm(draft)
  const changed =
    draft.hubRoot !== settings.hubRoot ||
    draft.questionHubPath !== settings.questionHubPath ||
    draft.model !== settings.model
  const canSave = validation === null && changed && !busy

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
      className="flex flex-col gap-4 p-3"
    >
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

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!canSave}>
          Save
        </Button>
        {validation !== null ? (
          <p role="alert" className="text-[11px] text-destructive">
            {validation}
          </p>
        ) : null}
      </div>
    </form>
  )
}
