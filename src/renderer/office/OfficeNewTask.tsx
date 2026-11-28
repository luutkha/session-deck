// Office mode (D101): the "New task" form at the top of the Office screen. Main stores the task and hands it to the
// Tech Lead (starting the team first when needed), so Send stays busy until the whole round trip is done.

import { useState, type FormEvent, type ReactElement } from 'react'
import { Loader2, SendHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { validateTaskForm } from './officeLogic'

/** Main caps the IPC payload at the same limits, so these fields never send a text main would reject after the wait. */
const TITLE_MAX = 120
const DESCRIPTION_MAX = 8000

export interface OfficeNewTaskProps {
  readonly busy: boolean
  readonly onSubmit: (title: string, description: string) => Promise<void>
}

export function OfficeNewTask({ busy, onSubmit }: OfficeNewTaskProps): ReactElement {
  const [title, setTitle] = useState<string>('')
  const [description, setDescription] = useState<string>('')

  const validation = validateTaskForm(title, description)
  const canSend = validation === null && !busy
  // An untouched form is not an error: only nag once the user has typed something.
  const touched = title.trim().length > 0 || description.trim().length > 0

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!canSend) return
    try {
      // Send the trimmed values: they are what the validator measured and what main stores.
      await onSubmit(title.trim(), description.trim())
    } catch {
      // OfficeView shows the hook's error banner; keeping the text means a failed send does not lose the task.
      return
    }
    setTitle('')
    setDescription('')
  }

  return (
    <section
      data-office-new-task=""
      aria-labelledby="office-new-task-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <SendHorizontal className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-new-task-title" className="text-[13px] font-semibold tracking-tight">
          New task
        </h2>
      </div>

      <form
        onSubmit={(event): void => {
          void submit(event)
        }}
        className="flex flex-col gap-3 p-3"
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="office-task-title" className="text-[13px] font-medium text-foreground">
            Title
          </Label>
          <Input
            id="office-task-title"
            data-office-task-title=""
            type="text"
            value={title}
            onChange={(event): void => setTitle(event.target.value)}
            maxLength={TITLE_MAX}
            placeholder="What should the team build?"
            aria-label="Task title"
            className="h-8 text-xs"
          />
        </div>

        <div className="flex flex-col gap-1">
          <Label
            htmlFor="office-task-description"
            className="text-[13px] font-medium text-foreground"
          >
            Description
          </Label>
          <Textarea
            id="office-task-description"
            data-office-task-description=""
            value={description}
            onChange={(event): void => setDescription(event.target.value)}
            maxLength={DESCRIPTION_MAX}
            placeholder="Details, constraints, links. The BA, SA and Tech Lead will review it and ask you only if no role can answer."
            aria-label="Task description"
            className="min-h-20 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={!canSend} data-office-task-send="">
            {busy ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                Sending...
              </>
            ) : (
              <>
                <SendHorizontal className="size-3.5" aria-hidden="true" />
                Send to team
              </>
            )}
          </Button>
          <span className="text-[10px] tabular-nums text-muted-foreground/60">
            {description.length} / {DESCRIPTION_MAX}
          </span>
          {validation !== null && touched ? (
            <p role="alert" className="text-[11px] text-destructive">
              {validation}
            </p>
          ) : null}
        </div>
      </form>
    </section>
  )
}
