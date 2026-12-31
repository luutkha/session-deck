// Office mode (D101): the "New task" form at the top of the Office screen. Main stores the task and hands it to the
// Tech Lead (starting the team first when needed), so Send stays busy until the whole round trip is done. D102: the
// task can name an office repository; its developer then gets a branch and worktree of it. D105: a priority, "Add to
// backlog" (saved for later instead of sent) and saved templates the form can be filled from. D106: several office
// repos can be checked; the first one is the primary and the Tech Lead makes one developer per repo. D141: the form
// lives in the New task dialog; its fields are kept when the dialog closes, and onSent closes it after a send.

import { useEffect, type FormEvent, type ReactElement } from 'react'
import { Check, ClipboardList, Loader2, SendHorizontal, X } from 'lucide-react'
import type {
  OfficeFlowPlan,
  OfficeRepoView,
  OfficeSubmitOptions,
  OfficeTaskPriority,
  OfficeTaskTemplate
} from '../../shared/officeTypes'
import { OFFICE_ACCEPTANCE_MAX, OFFICE_CRITERION_MAX } from '../../shared/officeTypes'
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
  detectTaskIntent,
  PRIORITY_LABELS,
  TEST_REF_MAX,
  applyTemplate,
  defaultRepoSelection,
  parseAcceptance,
  taskRepoArgs,
  toPriority,
  toggleRepoSelection,
  validateAcceptance,
  validateTaskForm,
  validateTestRef
} from './officeLogic'
import { OfficeJiraImport } from './OfficeJiraImport'
import { useKeptState } from './officeKeptState'
import { newTaskFlowLine } from './officeDrawerLogic'

/** Main caps the IPC payload at the same limits, so these fields never send a text main would reject after the wait. */
const TITLE_MAX = 120
const DESCRIPTION_MAX = 8000
/** The Radix Select cannot hold '' as an item value, so "no template" gets a sentinel. */
const NO_TEMPLATE = '__no-template__'
/** The priority choices, in the order the picker shows them. */
const PRIORITIES: readonly OfficeTaskPriority[] = [0, 1, 2, 3]

export interface OfficeNewTaskProps {
  readonly repos: readonly OfficeRepoView[]
  /** D105: saved templates; the picker is hidden while there are none. */
  readonly templates: readonly OfficeTaskTemplate[]
  /** D120: the person's Jira guide; empty hides the Jira import (Jira is off). */
  readonly jiraGuide: string
  /** D122: the office's flow, so the form previews the route a task takes (absent = the built-in flow). */
  readonly flowPlan?: OfficeFlowPlan
  readonly busy: boolean
  readonly onSubmit: (
    title: string,
    description: string,
    repoId: string | null,
    options: OfficeSubmitOptions
  ) => Promise<void>
  readonly onDeleteTemplate: (templateId: string) => Promise<void>
  /** D141: called after a successful send or backlog add (the dialog closes). */
  readonly onSent?: () => void
}

export function OfficeNewTask({
  repos,
  templates,
  jiraGuide,
  flowPlan,
  busy,
  onSubmit,
  onDeleteTemplate,
  onSent
}: OfficeNewTaskProps): ReactElement {
  const [title, setTitle] = useKeptState<string>('newTask.title', '')
  const [description, setDescription] = useKeptState<string>('newTask.description', '')
  // D120: one acceptance criterion per line; the Tester checks each one.
  const [acceptance, setAcceptance] = useKeptState<string>('newTask.acceptance', '')
  const [ticketId, setTicketId] = useKeptState<string>('newTask.ticketId', '')
  const [intent, setIntent] = useKeptState<'build' | 'test'>('newTask.intent', 'build')
  // D119: the branch, tag or commit a test-only task tests ('' = the repo's current branch).
  const [testRef, setTestRef] = useKeptState<string>('newTask.testRef', '')
  const [repoChoice, setRepoChoice] = useKeptState<readonly string[]>('newTask.repoChoice', () => defaultRepoSelection(repos))
  const [priority, setPriority] = useKeptState<OfficeTaskPriority>('newTask.priority', 0)
  const [templateChoice, setTemplateChoice] = useKeptState<string>('newTask.templateChoice', NO_TEMPLATE)
  const detectedIntent = detectTaskIntent(title, description)
  // D122: the route this task takes, from the form as typed; an absent or unmatched plan means the built-in flow.
  const flowLine = newTaskFlowLine(
    flowPlan,
    { title, description, intent },
    (role): string => role.toUpperCase()
  )

  // Follow a changed repo list (a repo added or removed elsewhere) without resetting a choice on every snapshot push.
  const repoSig = repos.map((repo) => repo.id).join('|')
  useEffect((): void => {
    setRepoChoice((current) => {
      const kept = current.filter((id) => repos.some((repo) => repo.id === id))
      return kept.length > 0 ? kept : defaultRepoSelection(repos)
    })
    // Why: repoSig is the value that changes when the available repos change; applying `repos` itself would re-run on
    // every push (a new array each time) and overwrite the person's explicit "No repository" choice.
  }, [repoSig])

  const validation = validateTaskForm(title, description)
  // D120: acceptance criteria are optional, but a too long list must be fixed before sending.
  const acceptanceError = validateAcceptance(acceptance)
  const acceptanceCount = parseAcceptance(acceptance).length
  // D119: only a test-only task names a ref; the input is hidden (and ignored) for build tasks.
  const testRefError = intent === 'test' ? validateTestRef(testRef) : null
  const canSend = validation === null && acceptanceError === null && testRefError === null && !busy
  // An untouched form is not an error: only nag once the user has typed something.
  const touched =
    title.trim().length > 0 ||
    description.trim().length > 0 ||
    acceptance.trim().length > 0 ||
    testRef.trim().length > 0
  // A template deleted while it is picked must not leave a value the select cannot show.
  const templateValue =
    templateChoice !== NO_TEMPLATE && templates.some((template) => template.id === templateChoice)
      ? templateChoice
      : NO_TEMPLATE

  function useTemplate(templateId: string): void {
    setTemplateChoice(templateId)
    const template = templates.find((candidate) => candidate.id === templateId)
    if (template === undefined) return
    const values = applyTemplate(template, repos.map((repo) => repo.id))
    setTitle(values.title)
    setDescription(values.description)
    setRepoChoice(values.repoId === null ? [] : [values.repoId])
    setPriority(values.priority)
  }

  async function send(backlog: boolean): Promise<void> {
    if (!canSend) return
    const { repoId, repoIds } = taskRepoArgs(repoChoice, repos)
    try {
      // Send the trimmed values: they are what the validator measured and what main stores.
      await onSubmit(title.trim(), description.trim(), repoId, {
        ...(backlog ? { backlog: true } : {}),
        priority,
        intent,
        ...(ticketId.trim().length > 0 ? { ticketId: ticketId.trim() } : {}),
        // D119: a test-only task may name the ref; a blank one means the repo's current branch (absent).
        ...(intent === 'test' && testRef.trim().length > 0 ? { testRef: testRef.trim() } : {}),
        // D120: empty criteria are not sent, so an older flow sees exactly the form it knew.
        ...(acceptanceCount > 0 ? { acceptance: parseAcceptance(acceptance) } : {}),
        // D106: the primary is already repoId; repoIds only matters when the task spans several repos.
        ...(repoIds.length > 1 ? { repoIds } : {})
      })
    } catch {
      // OfficeView shows the hook's error banner; keeping the text means a failed send does not lose the task.
      return
    }
    setTitle('')
    setDescription('')
    setAcceptance('')
    setTicketId('')
    setTestRef('')
    setIntent('build')
    setTemplateChoice(NO_TEMPLATE)
    onSent?.()
  }

  return (
    <section data-office-new-task="" aria-label="New task" className="flex flex-col">

      <form
        onSubmit={(event: FormEvent<HTMLFormElement>): void => {
          event.preventDefault()
          void send(false)
        }}
        className="flex flex-col gap-3"
      >
        {jiraGuide.trim().length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <OfficeJiraImport repos={repos} busy={busy} />
            <span className="text-[11px] text-muted-foreground">
              The team reads and comments on Jira as your guide says.
            </span>
          </div>
        ) : null}

        {templates.length > 0 ? (
          <div className="flex flex-col gap-1">
            <Label
              htmlFor="office-task-template"
              className="text-[13px] font-medium text-foreground"
            >
              From template
            </Label>
            <div className="flex flex-wrap items-center gap-1.5">
              <Select value={templateValue} onValueChange={useTemplate}>
                <SelectTrigger
                  id="office-task-template"
                  data-office-task-template=""
                  size="sm"
                  aria-label="Fill the form from a saved template"
                  className="w-72 max-w-full text-xs"
                >
                  <SelectValue placeholder="Pick a saved task" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NO_TEMPLATE} className="text-xs">
                    No template
                  </SelectItem>
                  {templates.map((template) => (
                    <SelectItem key={template.id} value={template.id} className="text-xs">
                      {template.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="flex flex-wrap items-center gap-1">
                {templates.map((template): ReactElement => (
                  <span
                    key={template.id}
                    className="flex items-center gap-0.5 rounded-full border border-border/60 bg-background/60 py-0.5 pl-2 pr-0.5 text-[10px] text-muted-foreground"
                  >
                    <span className="max-w-40 truncate">{template.title}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      data-office-template-delete={template.id}
                      className="size-4 text-muted-foreground/70 hover:text-destructive"
                      aria-label={`Delete template ${template.title}`}
                      title="Delete this template (tasks made from it stay)"
                      disabled={busy}
                      onClick={(): void => {
                        void onDeleteTemplate(template.id)
                      }}
                    >
                      <X className="size-2.5" aria-hidden="true" />
                    </Button>
                  </span>
                ))}
              </span>
            </div>
          </div>
        ) : null}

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
          <Label htmlFor="office-task-ticket" className="text-[13px] font-medium text-foreground">
            Ticket id (optional)
          </Label>
          <Input
            id="office-task-ticket"
            data-office-task-ticket=""
            value={ticketId}
            onChange={(event): void => setTicketId(event.target.value)}
            placeholder="SHGHL-1234"
            className="h-8 text-xs"
            autoComplete="off"
          />
        </div>

        <div className="flex flex-col gap-1">
          <span id="office-task-repo-label" className="text-[13px] font-medium text-foreground">
            Repositories
          </span>
          <div
            id="office-task-repo"
            data-office-task-repos=""
            role="group"
            aria-labelledby="office-task-repo-label"
            className="flex flex-wrap items-center gap-1.5"
          >
            {repos.length === 0 ? (
              <span className="text-[11px] italic text-muted-foreground/60">
                No office repository: the team works in the Office folder.
              </span>
            ) : (
              repos.map((repo): ReactElement => {
                const checked = repoChoice.includes(repo.id)
                // D106: the first checked repo is the primary, so its developer leads the task.
                const primary = checked && repoChoice[0] === repo.id
                return (
                  <button
                    key={repo.id}
                    type="button"
                    aria-pressed={checked}
                    data-office-task-repo-option={repo.id}
                    onClick={(): void => setRepoChoice(toggleRepoSelection(repoChoice, repo.id))}
                    className={cn(
                      'flex max-w-60 cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-4 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                      checked
                        ? 'border-foreground/30 bg-accent text-foreground'
                        : 'border-border bg-background/60 text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                    )}
                    title={`${repo.name} (${repo.path})`}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex size-3 shrink-0 items-center justify-center rounded-[3px] border',
                        checked ? 'border-foreground/40 bg-foreground/10' : 'border-border'
                      )}
                    >
                      {checked ? <Check className="size-2.5" /> : null}
                    </span>
                    <span className="min-w-0 truncate">{repo.name}</span>
                    {primary ? (
                      <span className="shrink-0 text-[9px] text-muted-foreground">primary</span>
                    ) : null}
                  </button>
                )
              })
            )}
          </div>
          {/* D104's e2e reads the primary repo the form will send; the chips themselves are the visible control. */}
          <span data-office-task-repo="" className="sr-only">
            {repos.find((repo) => repo.id === repoChoice[0])?.name ?? 'No repository'}
          </span>
          <p className="text-[11px] text-muted-foreground">
            {repoChoice.length > 1
              ? 'The Tech Lead makes one developer per repository.'
              : 'The developer gets its own branch and worktree of this repository.'}
          </p>
          {repoChoice.length === 0 && repos.length > 0 ? (
            <p role="status" data-office-no-repo-warning="" className="text-[11px] text-[var(--attn-permission)]">
              Developers will share one folder with no branch; pick a repository for code work.
            </p>
          ) : null}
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

        <div className="flex flex-col gap-1">
          <Label
            htmlFor="office-task-acceptance"
            className="text-[13px] font-medium text-foreground"
          >
            Acceptance criteria (optional)
          </Label>
          <Textarea
            id="office-task-acceptance"
            data-office-task-acceptance=""
            value={acceptance}
            onChange={(event): void => setAcceptance(event.target.value)}
            placeholder={'One per line, e.g.\nLogin works with Google\nErrors show in red'}
            aria-label="Acceptance criteria, one per line"
            aria-invalid={acceptanceError !== null}
            className="min-h-16 text-xs"
          />
          <p className="text-[11px] text-muted-foreground">
            {acceptanceCount} / {OFFICE_ACCEPTANCE_MAX} criteria, {OFFICE_CRITERION_MAX} characters each
            at most. The Tester checks each one.
          </p>
          {acceptanceError !== null && acceptance.trim().length > 0 ? (
            <p role="alert" data-office-task-acceptance-error="" className="text-[11px] text-destructive">
              {acceptanceError}
            </p>
          ) : null}
        </div>

        {intent === 'test' ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="office-task-test-ref" className="text-[13px] font-medium text-foreground">
              Branch, tag or commit to test
            </Label>
            <Input
              id="office-task-test-ref"
              data-office-task-test-ref=""
              type="text"
              value={testRef}
              onChange={(event): void => setTestRef(event.target.value)}
              maxLength={TEST_REF_MAX}
              placeholder="e.g. feature/login or a1b2c3d"
              aria-label="Branch, tag or commit to test"
              aria-invalid={testRefError !== null}
              autoComplete="off"
              className="h-8 text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              Empty tests the repository&apos;s current branch.
            </p>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Label htmlFor="office-task-intent" className="text-[13px] font-medium text-foreground">
              Type
            </Label>
            <Select value={intent} onValueChange={(value: 'build' | 'test'): void => setIntent(value)}>
              <SelectTrigger id="office-task-intent" data-office-task-intent="" size="sm" className="h-7 w-36 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="build" className="text-xs">
                  Build / change
                </SelectItem>
                <SelectItem value="test" className="text-xs">
                  Testing only
                </SelectItem>
              </SelectContent>
            </Select>
            <span
              data-office-task-intent-detected=""
              className="rounded-full border border-border/60 bg-background/60 px-2 py-0.5 text-[10px] text-muted-foreground"
              title={detectedIntent.reason}
            >
              Detected: {detectedIntent.intent === 'test' ? 'Testing only' : 'Build / change'} ({detectedIntent.confidence})
            </span>
            {intent !== detectedIntent.intent ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-office-task-intent-apply=""
                className="h-7 px-2 text-[10px]"
                onClick={(): void => setIntent(detectedIntent.intent)}
              >
                Use detected
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            <Label htmlFor="office-task-priority" className="text-[13px] font-medium text-foreground">
              Priority
            </Label>
            <Select
              value={String(priority)}
              onValueChange={(value: string): void => setPriority(toPriority(value))}
            >
              <SelectTrigger
                id="office-task-priority"
                data-office-task-priority=""
                size="sm"
                aria-label="Priority of the new task"
                className="h-7 w-28 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {PRIORITIES.map((value) => (
                  <SelectItem key={value} value={String(value)} className="text-xs">
                    {PRIORITY_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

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
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-office-task-backlog=""
            disabled={!canSend}
            onClick={(): void => {
              void send(true)
            }}
          >
            <ClipboardList className="size-3.5" aria-hidden="true" />
            Add to backlog
          </Button>
          <span className="text-[10px] tabular-nums text-muted-foreground/60">
            {description.length} / {DESCRIPTION_MAX}
          </span>
          {(validation ?? acceptanceError ?? testRefError) !== null && touched ? (
            <p role="alert" data-office-task-form-error="" className="text-[11px] text-destructive">
              {validation ?? acceptanceError ?? testRefError}
            </p>
          ) : null}
        </div>
      </form>
      {/* D122: under the form, the route the typed task takes (built-in when the plan does not match). */}
      <p
        data-office-new-task-flow=""
        className="pt-2 text-[11px] leading-snug text-muted-foreground"
      >
        {flowLine}
      </p>
    </section>
  )
}
