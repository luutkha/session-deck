// Office mode (D101): the Advisers section (one main session per role), the Developers list and the New developer
// form. Developers with a worktree run in Code mode; with a repository they get their own worktree; without either
// they work in the Office folder. D102: every developer has a Settings dialog for its own model and instructions.

import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { RotateCcw, Settings2, Sparkles, Trash2, UserPlus, Users } from 'lucide-react'
import type {
  OfficeAdvisorRole,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeRepoView,
  OfficeSessionView
} from '../../shared/officeTypes'
import { OFFICE_DEVELOPER_AGENTS } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { OfficeDeveloperDialog } from './OfficeDeveloperDialog'
import { OFFICE_AGENT_LABELS, configAgent } from './officeEditorLogic'
import {
  advisorTurnsHint,
  developerAgentBadgeLabel,
  stateTone,
  validateDeveloperName,
  type OfficeStateTone
} from './officeLogic'

export interface OfficeAdvisorEntry {
  readonly role: OfficeAdvisorRole
  readonly title: string
  readonly session?: OfficeSessionView
  /** D108: the agent its template asks for; the session shows the one it actually runs on. */
  readonly agent?: OfficeDeveloperAgent
  /** D119: turns in its current conversation, so a long one can suggest starting fresh. */
  readonly turns?: number
}

const TONE_DOT: Readonly<Record<OfficeStateTone, string>> = {
  // Same tokens as the Hub card dots: busy uses the "working" amber, a question for the user the permission colour.
  busy: 'bg-[var(--attn-idle)]',
  ok: 'bg-status-success',
  warn: 'bg-[var(--attn-permission)]',
  muted: 'bg-muted-foreground/40'
}

/** The Radix Select cannot hold '' as an item value, so "no worktree" and "no repository" get sentinels. */
const NO_WORKTREE = '__no-worktree__'
const NO_REPO = '__no-repo__'

/** With exactly one office repo there is nothing to choose: use it. Otherwise the developer starts without one. */
function defaultRepoChoice(repos: readonly OfficeRepoView[]): string {
  return repos.length === 1 && repos[0] !== undefined ? repos[0].id : NO_REPO
}

/** D105: what the two confirmations promise. */
const FRESH_ADVISOR_CONFIRM =
  'The adviser forgets this conversation; its knowledge hub and the project memory stay.'
const CLEANUP_DEVELOPER_CONFIRM =
  'Closes the developer and removes its worktree from the list; the folder and branch stay on disk.'
const RESET_ADVISORS_CONFIRM =
  'Destroys every adviser session. Developers and tasks stay. Knowledge hubs are kept.'

/** D120: what "Summarize and start fresh" promises. */
function summarizeConfirmText(title: string): string {
  return `${title} will write a summary of this conversation into its knowledge hub, then start fresh.`
}

/** The confirmation one adviser or developer card asks for before it changes the session. */
type CardConfirm =
  | { readonly kind: 'fresh'; readonly role: OfficeAdvisorRole; readonly title: string }
  | { readonly kind: 'summarize'; readonly role: OfficeAdvisorRole; readonly title: string }
  | { readonly kind: 'cleanup'; readonly sessionId: string; readonly title: string }
  | { readonly kind: 'reset-advisors' }

function StateDot({ state }: { readonly state: string }): ReactElement {
  const tone = stateTone(state)
  return (
    <span
      role="img"
      aria-label={`State: ${state}`}
      title={`State: ${state}`}
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        TONE_DOT[tone],
        tone === 'busy' && 'motion-safe:animate-pulse'
      )}
    />
  )
}

export interface OfficeAdvisorsProps {
  readonly advisors: readonly OfficeAdvisorEntry[]
  readonly developers: readonly OfficeSessionView[]
  readonly worktrees: readonly { readonly id: string; readonly label: string }[]
  /** D102: the office's repositories a new task/developer can be put on. */
  readonly repos: readonly OfficeRepoView[]
  /** D102: the office's Developer settings, the fallback for a developer without its own config. */
  readonly developerSettings: OfficeDeveloperConfig
  readonly busy: boolean
  readonly onOpenSession: (sessionId: string) => void
  readonly onCreateDeveloper: (
    name: string,
    worktreeId: string | null,
    repoId: string | null,
    /** D106: the agent the developer runs on (absent = the Developer settings' agent). */
    agent?: OfficeDeveloperAgent
  ) => Promise<void>
  readonly onSetDeveloperConfig: (
    sessionId: string,
    config: OfficeDeveloperConfig | null
  ) => Promise<void>
  /** D105: the adviser starts a new conversation (its knowledge hub stays). */
  readonly onFreshAdvisor: (role: OfficeAdvisorRole) => Promise<void>
  /** D111: destroys adviser sessions only (developers stay). */
  readonly onResetAdvisors: () => Promise<void>
  /** D105: closes a cleanable developer and forgets its worktree. */
  readonly onCleanupDeveloper: (sessionId: string) => Promise<void>
}

export function OfficeAdvisors(props: OfficeAdvisorsProps): ReactElement {
  const {
    advisors,
    developers,
    worktrees,
    repos,
    developerSettings,
    busy,
    onOpenSession,
    onCreateDeveloper,
    onSetDeveloperConfig,
    onFreshAdvisor,
    onResetAdvisors,
    onCleanupDeveloper
  } = props
  const [name, setName] = useState<string>('')
  const [worktreeChoice, setWorktreeChoice] = useState<string>(NO_WORKTREE)
  const [repoChoice, setRepoChoice] = useState<string>(() => defaultRepoChoice(repos))
  // D106: the agent the new developer starts with; the Developer settings' agent until the person picks another.
  const defaultAgent = configAgent(developerSettings)
  const [agentChoice, setAgentChoice] = useState<OfficeDeveloperAgent>(() => defaultAgent)
  // The developer whose settings dialog is open.
  const [settingsFor, setSettingsFor] = useState<OfficeSessionView | null>(null)
  // The adviser or developer waiting for its confirmation.
  const [confirm, setConfirm] = useState<CardConfirm | null>(null)
  // Developer count when the form was submitted: the list growing past it means the Add worked, so the name clears.
  // A failed add leaves the text where it was instead of making the user retype it.
  const [submittedAt, setSubmittedAt] = useState<number | null>(null)
  // D120: a summarize failure stays in the Advisers section; it must not look like the whole team failed.
  const [advisorError, setAdvisorError] = useState<string | null>(null)

  // Follow a changed repo list without resetting the choice on every snapshot push (a new array each time).
  const repoSig = repos.map((repo) => repo.id).join('|')
  useEffect((): void => {
    setRepoChoice((current) => {
      if (current !== NO_REPO && repos.some((repo) => repo.id === current)) return current
      return defaultRepoChoice(repos)
    })
  }, [repoSig])

  useEffect((): void => {
    if (submittedAt === null) return
    if (developers.length > submittedAt) {
      setName('')
      setWorktreeChoice(NO_WORKTREE)
      setRepoChoice(defaultRepoChoice(repos))
      setAgentChoice(defaultAgent)
      setSubmittedAt(null)
    } else if (developers.length < submittedAt) {
      setSubmittedAt(null)
    }
  }, [developers.length, submittedAt, repos, defaultAgent])

  const nameError = name.trim().length > 0 ? validateDeveloperName(name) : null
  const canAdd = !busy && validateDeveloperName(name) === null

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!canAdd) return
    const countBefore = developers.length
    const repoId = repoChoice === NO_REPO ? null : repoChoice
    // A repo makes main create the developer's own worktree, so it wins over a manually picked worktree.
    const worktreeId =
      repoId !== null ? null : worktreeChoice === NO_WORKTREE ? null : worktreeChoice
    await onCreateDeveloper(name.trim(), worktreeId, repoId, agentChoice)
    setSubmittedAt(countBefore)
  }

  async function summarizeFresh(role: OfficeAdvisorRole): Promise<void> {
    setAdvisorError(null)
    try {
      await window.api.officeSummarizeFreshAdvisor(role)
    } catch (err: unknown) {
      setAdvisorError(errorMessage(err))
    }
  }

  function runConfirm(): void {
    if (confirm === null) return
    if (confirm.kind === 'fresh') {
      void onFreshAdvisor(confirm.role)
    } else if (confirm.kind === 'summarize') {
      void summarizeFresh(confirm.role)
    } else if (confirm.kind === 'cleanup') {
      void onCleanupDeveloper(confirm.sessionId)
    } else {
      void onResetAdvisors()
    }
    setConfirm(null)
  }

  const anyAdvisorSession = advisors.some((advisor) => advisor.session !== undefined)

  return (
    <div className="flex flex-col gap-4">
      <section
        aria-labelledby="office-advisers-title"
        className="rounded-xl border border-border bg-card/20"
      >
        <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
          <Users className="size-4 text-muted-foreground" aria-hidden="true" />
          <h2 id="office-advisers-title" className="text-[13px] font-semibold tracking-tight">
            Advisers
          </h2>
          <Badge
            variant="secondary"
            className="h-4 min-w-[1rem] rounded-full px-1 text-[10px] font-medium leading-none text-muted-foreground/70"
          >
            {advisors.length}
          </Badge>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="ml-auto"
            data-office-reset-advisers=""
            disabled={busy || !anyAdvisorSession}
            title={
              anyAdvisorSession
                ? 'Destroy every adviser session (developers stay)'
                : 'No adviser sessions to destroy'
            }
            onClick={(): void => setConfirm({ kind: 'reset-advisors' })}
          >
            Destroy advisers
          </Button>
        </div>
        {advisorError !== null ? (
          <p role="alert" data-office-advisor-error="" className="px-3 pt-2 text-[11px] text-destructive">
            {advisorError}
          </p>
        ) : null}
        <ul className="grid gap-2 p-3 sm:grid-cols-2 xl:grid-cols-4">
          {advisors.map((advisor) => {
            const session = advisor.session
            // D119: a long conversation costs tokens; the hint is the existing fresh-conversation action.
            const turnsHint = advisor.role === 'tester' ? null : advisorTurnsHint(advisor.turns)
            return (
              <ContextMenu key={advisor.role}>
                <ContextMenuTrigger asChild>
                  <li
                    data-office-advisor={advisor.role}
                    className="flex flex-col gap-2 rounded-lg border border-border bg-card/40 p-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <StateDot state={session?.state ?? 'not started'} />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium tracking-tight">
                        {advisor.title}
                      </span>
                      {developerAgentBadgeLabel(advisor.agent) !== null ? (
                        <Badge
                          variant="outline"
                          data-office-advisor-agent={advisor.role}
                          className="h-4 shrink-0 px-1 text-[9px] font-medium leading-none text-muted-foreground"
                        >
                          {developerAgentBadgeLabel(advisor.agent)}
                        </Badge>
                      ) : null}
                      {advisor.role !== 'tester' ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          data-office-advisor-fresh={advisor.role}
                          className="shrink-0 text-muted-foreground hover:text-foreground"
                          aria-label={`Start a fresh conversation with ${advisor.title}`}
                          title="Start a fresh conversation"
                          disabled={busy}
                          onClick={(): void =>
                            setConfirm({ kind: 'fresh', role: advisor.role, title: advisor.title })
                          }
                        >
                          <RotateCcw className="size-3" aria-hidden="true" />
                        </Button>
                      ) : null}
                      {advisor.role !== 'tester' && session !== undefined ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          data-office-advisor-summarize={advisor.role}
                          className="shrink-0 text-muted-foreground hover:text-foreground"
                          aria-label={`Summarize and start fresh with ${advisor.title}`}
                          title="Summarize and start fresh"
                          disabled={busy}
                          onClick={(): void =>
                            setConfirm({ kind: 'summarize', role: advisor.role, title: advisor.title })
                          }
                        >
                          <Sparkles className="size-3" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                    {session !== undefined ? (
                      <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate" title={session.name}>
                          {session.name}
                        </span>
                        <span className="shrink-0">{session.state}</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="shrink-0"
                          onClick={(): void => onOpenSession(session.sessionId)}
                        >
                          Open
                        </Button>
                      </div>
                    ) : (
                      <p className="text-[11px] italic text-muted-foreground/60">
                        {advisor.role === 'tester'
                          ? 'Starts as Tester · ticket on handoff'
                          : 'Not started'}
                      </p>
                    )}
                    {turnsHint !== null ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        data-office-advisor-turns={advisor.role}
                        className="h-auto justify-start whitespace-normal px-0 text-left text-[10px] font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
                        title="Summarize and start fresh"
                        disabled={busy}
                        onClick={(): void =>
                          setConfirm({ kind: 'summarize', role: advisor.role, title: advisor.title })
                        }
                      >
                        {turnsHint}
                      </Button>
                    ) : null}
                  </li>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  {advisor.role !== 'tester' ? (
                    <>
                      <ContextMenuItem
                        data-office-advisor-menu="fresh"
                        disabled={busy}
                        onSelect={(): void =>
                          setConfirm({ kind: 'fresh', role: advisor.role, title: advisor.title })
                        }
                      >
                        <RotateCcw aria-hidden="true" />
                        Start a fresh conversation
                      </ContextMenuItem>
                      {session !== undefined ? (
                        <ContextMenuItem
                          data-office-advisor-menu="summarize"
                          disabled={busy}
                          onSelect={(): void =>
                            setConfirm({
                              kind: 'summarize',
                              role: advisor.role,
                              title: advisor.title
                            })
                          }
                        >
                          <Sparkles aria-hidden="true" />
                          Summarize and start fresh
                        </ContextMenuItem>
                      ) : null}
                    </>
                  ) : (
                    <ContextMenuItem data-office-advisor-menu="fresh" disabled>
                      Ticket Testers only (no shared session)
                    </ContextMenuItem>
                  )}
                </ContextMenuContent>
              </ContextMenu>
            )
          })}
        </ul>
      </section>

      <section
        aria-labelledby="office-developers-title"
        className="rounded-xl border border-border bg-card/20"
      >
        <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
          <UserPlus className="size-4 text-muted-foreground" aria-hidden="true" />
          <h2 id="office-developers-title" className="text-[13px] font-semibold tracking-tight">
            Developers
          </h2>
          <Badge
            variant="secondary"
            className="h-4 min-w-[1rem] rounded-full px-1 text-[10px] font-medium leading-none text-muted-foreground/70"
          >
            {developers.length}
          </Badge>
        </div>

        <div className="flex flex-col gap-3 p-3">
          {developers.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-2 py-4 text-center text-[11px] italic text-muted-foreground/60">
              No developers yet. Add one below; the Tech Lead assigns the tasks.
            </p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {developers.map((developer) => (
                <ContextMenu key={developer.sessionId}>
                  <ContextMenuTrigger asChild>
                    <li
                      data-office-developer={developer.sessionId}
                      className="flex flex-col gap-1.5 rounded-lg border border-border bg-card/40 p-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <StateDot state={developer.state} />
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium tracking-tight">
                          {developer.name}
                        </span>
                        {developer.config !== undefined ? (
                          <Badge
                            variant="outline"
                            className="h-4 shrink-0 px-1 text-[9px] font-medium leading-none text-muted-foreground"
                          >
                            custom
                          </Badge>
                        ) : null}
                        {developerAgentBadgeLabel(developer.agent) !== null ? (
                          <Badge
                            variant="outline"
                            data-office-dev-agent-badge={developer.sessionId}
                            className="h-4 shrink-0 px-1 text-[9px] font-medium leading-none text-muted-foreground"
                          >
                            {developerAgentBadgeLabel(developer.agent)}
                          </Badge>
                        ) : null}
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {developer.state}
                        </span>
                      </div>
                      <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate">
                          {developer.taskId !== undefined ? (
                            <>
                              Task <span className="font-mono text-[10px]">{developer.taskId}</span>
                            </>
                          ) : (
                            <span className="italic text-muted-foreground/60">No task</span>
                          )}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="shrink-0"
                          data-office-dev-settings={developer.sessionId}
                          onClick={(): void => setSettingsFor(developer)}
                        >
                          <Settings2 className="size-3" aria-hidden="true" />
                          Settings
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="shrink-0"
                          onClick={(): void => onOpenSession(developer.sessionId)}
                        >
                          Open
                        </Button>
                        {developer.cleanable === true ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-office-dev-cleanup={developer.sessionId}
                            className="shrink-0 text-muted-foreground hover:text-foreground"
                            disabled={busy}
                            onClick={(): void =>
                              setConfirm({
                                kind: 'cleanup',
                                sessionId: developer.sessionId,
                                title: developer.name
                              })
                            }
                          >
                            <Trash2 aria-hidden="true" />
                            Clean up
                          </Button>
                        ) : null}
                      </div>
                      {developer.cleanable === true ? (
                        <p
                          data-office-dev-cleanable={developer.sessionId}
                          className="text-[10px] leading-snug text-muted-foreground/70"
                        >
                          Finished, can be cleaned up
                        </p>
                      ) : null}
                    </li>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem
                      data-office-dev-menu="settings"
                      onSelect={(): void => setSettingsFor(developer)}
                    >
                      <Settings2 aria-hidden="true" />
                      Edit settings
                    </ContextMenuItem>
                    {developer.cleanable === true ? (
                      <>
                        <ContextMenuSeparator />
                        <ContextMenuItem
                          data-office-dev-menu="cleanup"
                          disabled={busy}
                          onSelect={(): void =>
                            setConfirm({
                              kind: 'cleanup',
                              sessionId: developer.sessionId,
                              title: developer.name
                            })
                          }
                        >
                          <Trash2 aria-hidden="true" />
                          Clean up
                        </ContextMenuItem>
                      </>
                    ) : null}
                  </ContextMenuContent>
                </ContextMenu>
              ))}
            </ul>
          )}

          <form
            onSubmit={(event): void => {
              void submit(event)
            }}
            className="flex flex-col gap-1.5 border-t border-border/60 pt-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="text"
                value={name}
                onChange={(event): void => {
                  setName(event.target.value)
                  setSubmittedAt(null)
                }}
                placeholder="Developer name"
                aria-label="New developer name"
                aria-invalid={nameError !== null}
                className="h-8 w-48 text-xs"
              />
              <Select
                value={agentChoice}
                onValueChange={(value: string): void => {
                  const picked = OFFICE_DEVELOPER_AGENTS.find((choice) => choice === value)
                  if (picked !== undefined) setAgentChoice(picked)
                }}
              >
                <SelectTrigger
                  size="sm"
                  data-office-new-dev-agent=""
                  aria-label="Agent for the new developer"
                  className="w-36 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {OFFICE_DEVELOPER_AGENTS.map((choice) => (
                    <SelectItem key={choice} value={choice} className="text-xs">
                      {OFFICE_AGENT_LABELS[choice]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={repoChoice} onValueChange={setRepoChoice}>
                <SelectTrigger
                  size="sm"
                  aria-label="Repository for the new developer"
                  className="w-56 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NO_REPO} className="text-xs">
                    No repository (Office folder)
                  </SelectItem>
                  {repos.map((repo) => (
                    <SelectItem key={repo.id} value={repo.id} className="text-xs">
                      {repo.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={worktreeChoice} onValueChange={setWorktreeChoice}>
                <SelectTrigger
                  size="sm"
                  aria-label="Worktree for the new developer"
                  className="w-56 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NO_WORKTREE} className="text-xs">
                    No worktree (Ops folder)
                  </SelectItem>
                  {worktrees.map((worktree) => (
                    <SelectItem key={worktree.id} value={worktree.id} className="text-xs">
                      {worktree.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="submit" size="sm" disabled={!canAdd} className="shrink-0">
                Add
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              A repository gives the developer its own branch and worktree. A worktree puts it in Code mode;
              without either it works in the Office folder.
            </p>
            {nameError !== null ? (
              <p role="alert" className="text-[11px] text-destructive">
                {nameError}
              </p>
            ) : null}
          </form>
        </div>
      </section>

      <OfficeDeveloperDialog
        developer={settingsFor}
        open={settingsFor !== null}
        defaultConfig={developerSettings}
        busy={busy}
        onOpenChange={(open): void => {
          if (!open) setSettingsFor(null)
        }}
        onSave={onSetDeveloperConfig}
      />

      {/* D105: both menu items change a session the person may still be reading, so each asks once. */}
      <Dialog
        open={confirm !== null}
        onOpenChange={(open): void => {
          if (!open) setConfirm(null)
        }}
      >
        <DialogContent
          data-office-card-confirm={confirm?.kind ?? 'none'}
          className="sm:max-w-md"
        >
          <DialogHeader>
            <DialogTitle>
              {confirm === null
                ? ''
                : confirm.kind === 'fresh'
                  ? `Start a fresh conversation with ${confirm.title}?`
                  : confirm.kind === 'summarize'
                    ? `Summarize ${confirm.title} and start fresh?`
                    : confirm.kind === 'cleanup'
                      ? `Clean up ${confirm.title}?`
                      : 'Destroy all adviser sessions?'}
            </DialogTitle>
            <DialogDescription>
              {confirm === null
                ? ''
                : confirm.kind === 'fresh'
                  ? FRESH_ADVISOR_CONFIRM
                  : confirm.kind === 'summarize'
                    ? summarizeConfirmText(confirm.title)
                    : confirm.kind === 'cleanup'
                      ? CLEANUP_DEVELOPER_CONFIRM
                      : RESET_ADVISORS_CONFIRM}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={(): void => setConfirm(null)}>
              Keep it
            </Button>
            <Button type="button" size="sm" onClick={runConfirm}>
              {confirm?.kind === 'fresh'
                ? 'Start fresh'
                : confirm?.kind === 'summarize'
                  ? 'Summarize and start fresh'
                  : confirm?.kind === 'cleanup'
                    ? 'Clean up'
                    : 'Destroy advisers'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
