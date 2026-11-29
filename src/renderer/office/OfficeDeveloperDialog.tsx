// Office mode (D102): per-developer settings. A developer may override the office's Developer settings (Claude model
// and extra instructions); "Use the Developer settings" stores null so it follows the office defaults again.

import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import type {
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeSessionView
} from '../../shared/officeTypes'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { OFFICE_AGENT_LABELS, developerModelProblem } from './officeEditorLogic'

/** Same caps main enforces (src/main/office/officeConfigFile.ts): instructions 4000. */
const INSTRUCTIONS_MAX = 4000

export interface OfficeDeveloperDialogProps {
  /** The developer being edited; null = the dialog is closed. */
  readonly developer: OfficeSessionView | null
  readonly open: boolean
  /** The office's Developer settings, shown as the starting point when the developer has no override. */
  readonly defaultConfig: OfficeDeveloperConfig
  readonly busy: boolean
  readonly onOpenChange: (open: boolean) => void
  /** null = clear the override and use the Developer settings again. Saving restarts the developer. */
  readonly onSave: (sessionId: string, config: OfficeDeveloperConfig | null) => Promise<void>
}

export function OfficeDeveloperDialog(props: OfficeDeveloperDialogProps): ReactElement {
  const { developer, open, defaultConfig, busy, onOpenChange, onSave } = props
  const [useSettings, setUseSettings] = useState<boolean>(true)
  const [model, setModel] = useState<string>('')
  const [instructions, setInstructions] = useState<string>('')

  const developerId = developer?.sessionId
  const overrideModel = developer?.config?.model
  const overrideInstructions = developer?.config?.extraInstructions
  // D106: the agent a developer was created with; absent (a developer made before D106) is Claude.
  const agent: OfficeDeveloperAgent = developer?.agent ?? 'claude'

  // Reset from the developer each time the dialog opens for someone (or their stored override changes). Depending on
  // the plain fields, not the object, keeps a background snapshot push from wiping what the person is typing.
  useEffect((): void => {
    if (!open || developer === null) return
    setUseSettings(developer.config === undefined)
    setModel(developer.config?.model ?? defaultConfig.model)
    setInstructions(developer.config?.extraInstructions ?? defaultConfig.extraInstructions)
  }, [
    open,
    developerId,
    overrideModel,
    overrideInstructions,
    defaultConfig.model,
    defaultConfig.extraInstructions
  ])

  const trimmedModel = model.trim()
  const modelProblem = useSettings ? null : developerModelProblem(trimmedModel, agent)
  const canSave =
    !busy && (useSettings || (modelProblem === null && instructions.length <= INSTRUCTIONS_MAX))

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!canSave || developer === null) return
    try {
      await onSave(
        developer.sessionId,
        useSettings
          ? null
          : { model: trimmedModel, extraInstructions: instructions }
      )
    } catch {
      // The hook shows the banner error; keep the dialog open so the text is not lost.
      return
    }
    onOpenChange(false)
  }

  return (
    <Dialog open={open && developer !== null} onOpenChange={onOpenChange}>
      <DialogContent data-office-dev-dialog="" className="sm:max-w-lg">
        <DialogHeader className="pr-8">
          <DialogTitle className="truncate">
            {developer !== null ? `Settings for ${developer.name}` : 'Developer settings'}
          </DialogTitle>
          <DialogDescription>
            The model and extra instructions this developer starts with.
          </DialogDescription>
        </DialogHeader>

        <p data-office-dev-agent="" className="text-[11px] text-muted-foreground">
          Agent: {OFFICE_AGENT_LABELS[agent]} (fixed when the developer was created)
        </p>

        <form
          onSubmit={(event): void => {
            void submit(event)
          }}
          className="flex flex-col gap-4"
        >
          <div className="flex items-start gap-2">
            <Checkbox
              id="office-dev-use-settings"
              checked={useSettings}
              onCheckedChange={(checked): void => setUseSettings(checked === true)}
              className="mt-0.5"
            />
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="office-dev-use-settings" className="text-[12px] font-medium">
                Use the Developer settings
              </Label>
              <p className="text-[11px] text-muted-foreground">
                On: the office defaults above. Off: this developer gets its own model and instructions.
              </p>
            </div>
          </div>

          {!useSettings ? (
            <>
              <div className="flex flex-col gap-1">
                <Label htmlFor="office-dev-model" className="text-[13px] font-medium text-foreground">
                  {agent === 'opencode' ? 'Model' : 'Claude model'}
                </Label>
                <Input
                  id="office-dev-model"
                  type="text"
                  value={model}
                  onChange={(event): void => setModel(event.target.value)}
                  maxLength={80}
                  placeholder={
                    defaultConfig.model.length > 0
                      ? defaultConfig.model
                      : agent === 'opencode'
                        ? 'opencode-go/deepseek-v4.1-flash'
                        : "Claude's default model"
                  }
                  aria-label="Developer model"
                  className="h-8 text-xs"
                />
                <p className="text-[11px] text-muted-foreground">
                  {agent === 'opencode'
                    ? "provider/model, e.g. opencode-go/deepseek-v4.1-flash; empty = OpenCode's default."
                    : "Leave empty for Claude's default model."}
                </p>
              </div>

              <div className="flex flex-col gap-1">
                <Label
                  htmlFor="office-dev-instructions"
                  className="text-[13px] font-medium text-foreground"
                >
                  Extra instructions
                </Label>
                <Textarea
                  id="office-dev-instructions"
                  value={instructions}
                  onChange={(event): void => setInstructions(event.target.value)}
                  maxLength={INSTRUCTIONS_MAX}
                  placeholder="Added under the Developer prompt, e.g. run the tests before reporting back."
                  aria-label="Developer extra instructions"
                  className="min-h-24 text-xs"
                />
                <span className="text-[10px] tabular-nums text-muted-foreground/60">
                  {instructions.length} / {INSTRUCTIONS_MAX}
                </span>
              </div>
            </>
          ) : null}

          {modelProblem !== null && !useSettings ? (
            <p role="alert" className="text-[11px] text-destructive">
              {modelProblem}
            </p>
          ) : null}

          <DialogFooter>
            <p className="mr-auto text-[11px] text-muted-foreground">Saving restarts this developer.</p>
            <Button type="button" variant="outline" size="sm" onClick={(): void => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!canSave}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
