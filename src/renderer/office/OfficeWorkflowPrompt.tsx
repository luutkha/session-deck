// Office mode (D106): the Workflow section's prompt editor. The Tech Lead's workflow prompt is a template with
// {{PLACEHOLDERS}} the app fills for every task; '' means the built-in one. Edits go to the Setup draft and are saved
// with the rest of its Save, so the screen keeps one draft and one button.

import { useRef, useState, type ReactElement } from 'react'
import { AlertTriangle, Eye, EyeOff, FileText, RotateCcw } from 'lucide-react'
import type { OfficeRepoView, OfficeSettingsFile } from '../../shared/officeTypes'
import {
  WORKFLOW_PROMPT_MAX,
  WORKFLOW_PROMPT_PLACEHOLDERS,
  effectiveWorkflowPrompt,
  renderWorkflowPrompt,
  unknownPlaceholders
} from '../../shared/officeWorkflowPrompt'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { setWorkflowPrompt, workflowPreviewValues } from './officeEditorLogic'

export interface OfficeWorkflowPromptProps {
  readonly settings: OfficeSettingsFile
  /** D106: the office repos, so the preview's REPOS line is the person's own. */
  readonly repos: readonly OfficeRepoView[]
  readonly onChange: (next: OfficeSettingsFile) => void
}

export function OfficeWorkflowPrompt({
  settings,
  repos,
  onChange
}: OfficeWorkflowPromptProps): ReactElement {
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const [previewOpen, setPreviewOpen] = useState<boolean>(false)
  // '' and whitespace both mean the built-in prompt (effectiveWorkflowPrompt says so).
  const builtIn = settings.workflowPrompt.trim().length === 0
  const text = effectiveWorkflowPrompt(settings.workflowPrompt)
  const unknown = unknownPlaceholders(text)
  const tooLong = text.length > WORKFLOW_PROMPT_MAX
  const unknownText = `Not filled by the app: ${unknown.map((name) => `{{${name}}}`).join(', ')}. The prompt is sent as written.`

  /** Puts {{NAME}} where the caret is and leaves it right after the token, ready for the next word. */
  function insertPlaceholder(name: string): void {
    const area = areaRef.current
    const start = area?.selectionStart ?? text.length
    const end = area?.selectionEnd ?? start
    const token = `{{${name}}}`
    const next = `${text.slice(0, start)}${token}${text.slice(end)}`
    const caret = start + token.length
    onChange(setWorkflowPrompt(settings, next))
    // The textarea holds the new value after the next paint; only then can its caret be restored.
    window.requestAnimationFrame((): void => {
      const node = areaRef.current
      if (node === null) return
      node.focus()
      node.setSelectionRange(caret, caret)
    })
  }

  return (
    <section
      data-office-workflow-prompt-card=""
      aria-labelledby="office-workflow-prompt-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-workflow-prompt-title" className="text-[13px] font-semibold tracking-tight">
          Workflow prompt
        </h2>
        <Badge
          variant="outline"
          data-office-workflow-prompt-source={builtIn ? 'builtin' : 'edited'}
          className="px-1.5 py-0 text-[10px] font-medium text-muted-foreground"
        >
          {builtIn ? 'Built-in' : 'Edited'}
        </Badge>
        <span className="text-[11px] text-muted-foreground">
          The brief the Tech Lead reads for every new task.
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-pressed={previewOpen}
            data-office-workflow-prompt-preview=""
            onClick={(): void => setPreviewOpen((current) => !current)}
          >
            {previewOpen ? (
              <EyeOff className="size-3" aria-hidden="true" />
            ) : (
              <Eye className="size-3" aria-hidden="true" />
            )}
            Preview
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-office-workflow-prompt-reset=""
            disabled={builtIn}
            onClick={(): void => onChange(setWorkflowPrompt(settings, ''))}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            Reset to built-in
          </Button>
        </span>
      </div>

      <div className="flex flex-col gap-2 p-3">
        <Textarea
          ref={areaRef}
          id="office-workflow-prompt"
          data-office-workflow-prompt=""
          variant="code"
          value={text}
          spellCheck={false}
          aria-label="Workflow prompt"
          aria-invalid={tooLong}
          onChange={(event): void => onChange(setWorkflowPrompt(settings, event.target.value))}
          className="min-h-56 text-[11px] leading-snug"
        />

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[11px] text-muted-foreground">Placeholders: click one to insert it.</span>
          <div className="flex flex-wrap gap-1">
            {WORKFLOW_PROMPT_PLACEHOLDERS.map((placeholder): ReactElement => (
              <Tooltip key={placeholder.name}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-office-workflow-placeholder={placeholder.name}
                    onClick={(): void => insertPlaceholder(placeholder.name)}
                    className="cursor-pointer rounded-full border border-border bg-background/60 px-1.5 py-0.5 font-mono text-[10px] leading-4 text-muted-foreground outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    {`{{${placeholder.name}}}`}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={4}>
                  {placeholder.description}
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
          <span
            data-office-workflow-prompt-count=""
            className={cn(
              'ml-auto text-[10px] tabular-nums',
              tooLong ? 'text-destructive' : 'text-muted-foreground/60'
            )}
          >
            {String(text.length)} / {String(WORKFLOW_PROMPT_MAX)}
          </span>
        </div>

        {unknown.length > 0 ? (
          <p
            role="alert"
            data-office-workflow-prompt-unknown=""
            className="flex items-start gap-1.5 text-[11px] text-[var(--attn-permission)]"
          >
            <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            <span>{unknownText}</span>
          </p>
        ) : null}

        {previewOpen ? (
          <pre
            data-office-workflow-prompt-preview-text=""
            className="scrollbar-sleek max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background/60 p-2 font-mono text-[11px] leading-snug text-muted-foreground"
          >
            {renderWorkflowPrompt(text, workflowPreviewValues(repos))}
          </pre>
        ) : null}
      </div>
    </section>
  )
}
