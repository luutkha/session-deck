// D156: Settings > Quick prompts. The hold-G switch, the default send mode and up to 8 prompts for the wheel (label,
// text, mode, order). Kept per viewer in localStorage (quickPromptPrefs); every window follows. Edits are saved
// when a field loses focus, so a half-typed label is never trimmed under the cursor.
import { useState, useSyncExternalStore, type ReactElement } from 'react'
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  DEFAULT_QUICK_PROMPTS,
  newQuickPromptId,
  QUICK_PROMPT_LABEL_MAX,
  QUICK_PROMPT_MAX,
  QUICK_PROMPT_TEXT_MAX,
  readQuickPromptPrefs,
  subscribeQuickPromptPrefs,
  writeQuickPromptPrefs,
  type QuickPrompt,
  type QuickPromptMode,
  type QuickPromptPrefs
} from '../quickPrompts/quickPromptPrefs'
import { PLACEHOLDER_HELP, PLACEHOLDERS } from '../quickPrompts/quickPromptTemplate'

const MODE_LABEL: Readonly<Record<QuickPromptMode, string>> = {
  run: 'Send and run',
  insert: 'Put in the input only'
}

function asMode(value: string): QuickPromptMode | null {
  return value === 'run' || value === 'insert' ? value : null
}

function save(next: Partial<QuickPromptPrefs>): void {
  writeQuickPromptPrefs({ ...readQuickPromptPrefs(), ...next })
}

function PromptRow({ prompt, index, total }: { readonly prompt: QuickPrompt; readonly index: number; readonly total: number }): ReactElement {
  const [label, setLabel] = useState(prompt.label)
  const [text, setText] = useState(prompt.text)

  const replace = (patch: Partial<QuickPrompt>): void => {
    const prompts = readQuickPromptPrefs().prompts.map((p) => (p.id === prompt.id ? { ...p, ...patch } : p))
    save({ prompts })
  }
  const move = (delta: number): void => {
    const prompts = [...readQuickPromptPrefs().prompts]
    const from = prompts.findIndex((p) => p.id === prompt.id)
    const to = from + delta
    if (from < 0 || to < 0 || to >= prompts.length) return
    const [moved] = prompts.splice(from, 1)
    if (moved !== undefined) prompts.splice(to, 0, moved)
    save({ prompts })
  }

  return (
    <li className="flex flex-col gap-1.5 rounded-md border border-border p-2" data-quick-prompt-row={prompt.id}>
      <div className="flex items-center gap-1.5">
        <span className="w-4 shrink-0 text-center font-mono text-[11px] text-muted-foreground">{index + 1}</span>
        <Input
          aria-label={`Quick prompt ${index + 1} label`}
          data-quick-prompt-label=""
          value={label}
          maxLength={QUICK_PROMPT_LABEL_MAX}
          className="h-7 flex-1 text-xs"
          onChange={(event): void => setLabel(event.target.value)}
          onBlur={(): void => {
            if (label.trim().length === 0) setLabel(prompt.label)
            else if (label.trim() !== prompt.label) replace({ label: label.trim() })
          }}
        />
        <Select
          value={prompt.mode ?? 'default'}
          onValueChange={(value: string): void => replace({ mode: asMode(value) })}
        >
          <SelectTrigger size="sm" aria-label={`Quick prompt ${index + 1} mode`} data-quick-prompt-mode="" className="h-7 w-[170px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="default" className="text-xs">Default mode</SelectItem>
            <SelectItem value="run" className="text-xs">{MODE_LABEL.run}</SelectItem>
            <SelectItem value="insert" className="text-xs">{MODE_LABEL.insert}</SelectItem>
          </SelectContent>
        </Select>
        <Button type="button" size="icon-xs" variant="ghost" aria-label="Move up" disabled={index === 0} onClick={(): void => move(-1)}>
          <ArrowUp className="size-3.5" aria-hidden="true" />
        </Button>
        <Button type="button" size="icon-xs" variant="ghost" aria-label="Move down" disabled={index === total - 1} onClick={(): void => move(1)}>
          <ArrowDown className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={`Delete ${prompt.label}`}
          data-quick-prompt-delete=""
          onClick={(): void => save({ prompts: readQuickPromptPrefs().prompts.filter((p) => p.id !== prompt.id) })}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <Textarea
        aria-label={`Quick prompt ${index + 1} text`}
        data-quick-prompt-text=""
        value={text}
        maxLength={QUICK_PROMPT_TEXT_MAX}
        rows={2}
        className="min-h-0 text-xs"
        onChange={(event): void => setText(event.target.value)}
        onBlur={(): void => {
          if (text.trim().length === 0) setText(prompt.text)
          else if (text.trim() !== prompt.text) replace({ text: text.trim() })
        }}
      />
    </li>
  )
}

export function QuickPromptsSection(): ReactElement {
  const prefs = useSyncExternalStore(subscribeQuickPromptPrefs, readQuickPromptPrefs, readQuickPromptPrefs)
  const [newLabel, setNewLabel] = useState('')
  const [newText, setNewText] = useState('')
  const full = prefs.prompts.length >= QUICK_PROMPT_MAX
  const canAdd = !full && newLabel.trim().length > 0 && newText.trim().length > 0

  const add = (): void => {
    if (!canAdd) return
    save({ prompts: [...readQuickPromptPrefs().prompts, { id: newQuickPromptId(), label: newLabel.trim(), text: newText.trim(), mode: null }] })
    setNewLabel('')
    setNewText('')
  }

  return (
    <div className="flex flex-col gap-4" data-quick-prompts-section="">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="quick-prompts-hold-g" className="text-[13px] font-medium text-foreground">
            Hold G opens the quick-prompt wheel
          </Label>
          <p className="text-xs text-muted-foreground">
            In a terminal, hold G, point at a prompt and let go. A quick tap still types g. 1 to 8 pick a slot, Esc cancels. The prompt goes to the pane under the mouse.
          </p>
        </div>
        <Switch
          id="quick-prompts-hold-g"
          data-quick-prompts-hold-g=""
          checked={prefs.holdG}
          onCheckedChange={(checked: boolean): void => save({ holdG: checked })}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="quick-prompts-default-mode" className="text-[13px] font-medium text-foreground">
          Default mode
        </Label>
        <Select value={prefs.defaultMode} onValueChange={(value: string): void => { const mode = asMode(value); if (mode !== null) save({ defaultMode: mode }) }}>
          <SelectTrigger id="quick-prompts-default-mode" data-quick-prompts-default-mode="" size="sm" className="w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="run" className="text-xs">{MODE_LABEL.run}</SelectItem>
            <SelectItem value="insert" className="text-xs">{MODE_LABEL.insert}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          Send and run types it and presses Enter (a busy session gets it when its turn ends). Put in the input only leaves it for you to edit and send. Each prompt can override this.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-foreground">Prompts ({prefs.prompts.length} of {QUICK_PROMPT_MAX})</span>
          <Button type="button" size="xs" variant="outline" className="text-[11px]" data-quick-prompts-reset="" onClick={(): void => save({ prompts: DEFAULT_QUICK_PROMPTS })}>
            Reset to starters
          </Button>
        </div>
        <p className="text-xs text-muted-foreground" data-quick-prompts-placeholders="">
          A prompt can hold {PLACEHOLDERS.map((name, i) => (
            <span key={name}>{i > 0 ? (i === PLACEHOLDERS.length - 1 ? ' or ' : ', ') : ''}<code className="font-mono text-foreground">{`{${name}}`}</code> ({PLACEHOLDER_HELP[name]})</span>
          ))}, filled in when you pick it. To send to several sessions at once, Ctrl+click them in the sidebar or the Hub, then hold G in a terminal.
        </p>
        <ol className="flex flex-col gap-1.5">
          {prefs.prompts.map((prompt, index) => (
            <PromptRow key={`${prompt.id}:${prompt.label}:${prompt.text}`} prompt={prompt} index={index} total={prefs.prompts.length} />
          ))}
        </ol>
        {full ? (
          <p className="text-xs text-muted-foreground">The wheel is full. Delete one to add another.</p>
        ) : (
          <div className="flex flex-col gap-1.5 rounded-md border border-dashed border-border p-2" data-quick-prompt-new="">
            <Input
              aria-label="New quick prompt label"
              data-quick-prompt-new-label=""
              placeholder="Label on the wheel"
              value={newLabel}
              maxLength={QUICK_PROMPT_LABEL_MAX}
              className="h-7 text-xs"
              onChange={(event): void => setNewLabel(event.target.value)}
            />
            <Textarea
              aria-label="New quick prompt text"
              data-quick-prompt-new-text=""
              placeholder="The prompt to send"
              value={newText}
              maxLength={QUICK_PROMPT_TEXT_MAX}
              rows={2}
              className="min-h-0 text-xs"
              onChange={(event): void => setNewText(event.target.value)}
            />
            <Button type="button" size="xs" className="self-end text-[11px]" disabled={!canAdd} data-quick-prompt-add="" onClick={add}>
              Add prompt
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
