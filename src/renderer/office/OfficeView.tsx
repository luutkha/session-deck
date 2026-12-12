// Office mode (D101, D103, D141): the Office screen. The header holds Setup, Settings, Start/Stop team and New task;
// the screen below shows only live work: errors, the Reports inbox, the Question hub, Tasks and the collapsible
// Advisers & developers. New task, Setup (with Repositories) and Settings open in dialogs (D141); their drafts are kept
// when a dialog closes (officeKeptState). Self-contained: the props are just open-a-session and the Code-mode
// worktrees a new developer can be put into.

import { useState, type ReactElement } from 'react'
import { ChevronDown, Plus, Settings, Square, Users, Workflow } from 'lucide-react'
import type { OfficeReleaseNotes } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { OfficeAdvisors } from './OfficeAdvisors'
import { OfficeErrors } from './OfficeErrors'
import { OfficeNewTask } from './OfficeNewTask'
import { OfficeQuestions } from './OfficeQuestions'
import { OfficeMarkdownDialog, OfficeReportDialog } from './OfficeReportDialog'
import { OfficeReports } from './OfficeReports'
import { OfficeRepos } from './OfficeRepos'
import { OfficeSettingsForm } from './OfficeSettingsForm'
import { OfficeSetup } from './OfficeSetup'
import { OfficeTasks } from './OfficeTasks'
import { applyEconomyPreset, sameOfficeSettings } from './officeEditorLogic'
import { reportsList } from './officeLogic'
import { useOffice } from './useOffice'

export interface OfficeViewProps {
  readonly onOpenSession: (sessionId: string) => void
  /** Code-mode worktrees a new developer can be put into. Empty is fine: developers then work in the Office folder. */
  readonly worktrees: readonly { readonly id: string; readonly label: string }[]
}

/** The dialogs the header opens (D141). */
type OfficeDialog = 'new-task' | 'setup' | 'settings' | null

/** D141: whether "Advisers & developers" is unfolded; a per-viewer convenience, so storage failures are ignored. */
const ADVISERS_OPEN_KEY = 'sessiondeck.office.advisersOpen'

function readAdvisersOpen(): boolean {
  try {
    return window.localStorage.getItem(ADVISERS_OPEN_KEY) !== 'false'
  } catch {
    return true
  }
}

function writeAdvisersOpen(open: boolean): void {
  try {
    window.localStorage.setItem(ADVISERS_OPEN_KEY, open ? 'true' : 'false')
  } catch {
    // Private or blocked storage: the section simply opens unfolded next time.
  }
}

interface HeaderIconButtonProps {
  readonly label: string
  /** The data attribute e2e tests click, e.g. "data-office-open-setup". */
  readonly marker: string
  /** Marks unsaved Setup edits. */
  readonly dot?: boolean
  readonly onClick: () => void
  readonly children: ReactElement
}

function HeaderIconButton({ label, marker, dot = false, onClick, children }: HeaderIconButtonProps): ReactElement {
  const text = dot ? `${label} · unsaved changes` : label
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={text}
          className="relative"
          onClick={onClick}
          {...{ [marker]: '' }}
        >
          {children}
          {dot ? (
            <span
              data-office-setup-unsaved=""
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[var(--attn-permission)]"
            />
          ) : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {text}
      </TooltipContent>
    </Tooltip>
  )
}

export function OfficeView({ onOpenSession, worktrees }: OfficeViewProps): ReactElement {
  const {
    snapshot,
    error,
    busy,
    startAdvisors,
    createDeveloper,
    submitAnswers,
    saveSettings,
    submitTask,
    taskAction,
    setTaskPriority,
    saveTemplate,
    deleteTemplate,
    releaseNotes,
    importIssues,
    freshAdvisor,
    resetAdvisors,
    cleanupDeveloper,
    planFeedback,
    dismissErrors,
    viewChanges,
    readReport,
    setDeveloperConfig,
    addRepo,
    removeRepo,
    buildKnowledge,
    exportConfig,
    readConfigFile
  } = useOffice()
  const [dialog, setDialog] = useState<OfficeDialog>(null)
  const [setupChanged, setSetupChanged] = useState<boolean>(false)
  const [advisersOpen, setAdvisersOpen] = useState<boolean>(readAdvisersOpen)
  // One report dialog for every entry point (the Reports inbox and a task card's "View report").
  const [reportTaskId, setReportTaskId] = useState<string | null>(null)
  // D105: the release notes viewer, built on demand so the range is chosen when the person asks.
  const [releaseNotesView, setReleaseNotesView] = useState<OfficeReleaseNotes | null>(null)
  const [notesOpen, setNotesOpen] = useState<boolean>(false)
  const [notesLoading, setNotesLoading] = useState<boolean>(false)
  const [notesError, setNotesError] = useState<string | null>(null)
  /** Confirm before destroying every adviser session (Stop team / Reset advisers). */
  const [stopTeamConfirm, setStopTeamConfirm] = useState<boolean>(false)

  const closeDialog = (open: boolean): void => {
    if (!open) setDialog(null)
  }

  // "Team running" means every singleton adviser has its main session. Tester (D118) is ticket-bound only, so it
  // does not block Start team / Team running when no "Tester · <ticket>" exists yet.
  const singletonAdvisors =
    snapshot?.advisors.filter((advisor) => advisor.role !== 'tester') ?? []
  const teamRunning =
    snapshot !== null &&
    singletonAdvisors.length > 0 &&
    singletonAdvisors.every((advisor) => advisor.session !== undefined)
  /** Any adviser session exists: Stop team is useful even when only some roles started. */
  const anyAdvisorRunning =
    snapshot !== null && snapshot.advisors.some((advisor) => advisor.session !== undefined)
  const runningAdvisorCount = snapshot?.advisors.filter((advisor) => advisor.session !== undefined).length ?? 0

  const techLeadSessionId = snapshot?.advisors.find((advisor) => advisor.role === 'techlead')
    ?.session?.sessionId
  /** A link in the release notes needs some session context; any office session resolves an absolute URL. */
  const anyOfficeSessionId =
    techLeadSessionId ?? snapshot?.advisors.find((advisor) => advisor.session !== undefined)?.session?.sessionId
  // D120: role -> title, so the board and the drawer name an adviser ("Business Analyst"), never its id.
  const advisorTitles: Record<string, string> = {}
  if (snapshot !== null) {
    for (const advisor of snapshot.advisors) advisorTitles[advisor.role] = advisor.title
  }
  const hasReports = snapshot !== null && reportsList(snapshot.tasks).length > 0
  const reportTask =
    snapshot !== null && reportTaskId !== null
      ? (snapshot.tasks.find((task) => task.id === reportTaskId) ?? null)
      : null

  async function openReleaseNotes(days: number): Promise<void> {
    setNotesOpen(true)
    setNotesLoading(true)
    setNotesError(null)
    setReleaseNotesView(null)
    try {
      const notes = await releaseNotes(days)
      setReleaseNotesView(notes)
    } catch (err: unknown) {
      setNotesError(errorMessage(err))
    } finally {
      setNotesLoading(false)
    }
  }

  return (
    <div
      data-office-view=""
      className="flex h-full min-h-0 w-full flex-col bg-background text-foreground"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="text-[15px] font-semibold tracking-tight">Office</h1>
          <p className="truncate text-[12px] text-muted-foreground">
            Advisers plan and review; developers build. The team asks you only when no role can answer.
          </p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <HeaderIconButton
            label="Setup"
            marker="data-office-open-setup"
            dot={setupChanged}
            onClick={(): void => setDialog('setup')}
          >
            <Workflow className="size-4" aria-hidden="true" />
          </HeaderIconButton>
          <HeaderIconButton
            label="Settings"
            marker="data-office-open-settings"
            onClick={(): void => setDialog('settings')}
          >
            <Settings className="size-4" aria-hidden="true" />
          </HeaderIconButton>
          {anyAdvisorRunning ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-office-stop-team=""
              disabled={busy}
              onClick={(): void => setStopTeamConfirm(true)}
            >
              <Square className="size-3.5" aria-hidden="true" />
              Stop team
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-office-start-team=""
            disabled={busy || teamRunning}
            onClick={(): void => {
              void startAdvisors()
            }}
          >
            <Users className="size-3.5" aria-hidden="true" />
            {teamRunning ? 'Team running' : 'Start team'}
          </Button>
          <Button
            type="button"
            size="sm"
            data-office-open-new-task=""
            disabled={snapshot === null}
            onClick={(): void => setDialog('new-task')}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            New task
          </Button>
        </div>
      </header>

      {snapshot !== null ? (
        <OfficeErrors errors={snapshot.errors} busy={busy} onDismiss={dismissErrors} />
      ) : null}

      {error !== null ? (
        <div
          role="alert"
          data-office-error=""
          className="shrink-0 border-b border-border bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        {snapshot === null ? (
          <p className="px-4 py-6 text-[12px] text-muted-foreground">Loading the office...</p>
        ) : (
          <div data-office-team-panel="" className="flex flex-col gap-4 p-4">
            {snapshot.tasks.length === 0 ? (
              <div
                data-office-empty=""
                className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-border px-4 py-3"
              >
                <p className="text-[12px] text-muted-foreground">
                  No tasks yet. Describe what the team should build; the advisers review it and ask you only when
                  needed.
                </p>
                <Button
                  type="button"
                  size="sm"
                  className="ml-auto"
                  data-office-empty-new-task=""
                  onClick={(): void => setDialog('new-task')}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  New task
                </Button>
              </div>
            ) : null}

            {hasReports ? (
              <OfficeReports
                tasks={snapshot.tasks}
                onOpenReport={setReportTaskId}
                onReleaseNotes={(days): void => {
                  void openReleaseNotes(days)
                }}
                releaseNotesBusy={notesLoading}
              />
            ) : null}

            <OfficeQuestions
              questions={snapshot.questions}
              tasks={snapshot.tasks}
              busy={busy}
              onSubmitAnswers={submitAnswers}
            />

            <OfficeTasks
              tasks={snapshot.tasks}
              developers={snapshot.developers}
              questions={snapshot.questions}
              repos={snapshot.repos}
              techLeadSessionId={techLeadSessionId}
              testGateOn={
                snapshot.settings.workflow.testBeforeDone &&
                !snapshot.settings.workflow.disabledRoles.includes('tester')
              }
              advisorTitles={advisorTitles}
              flowPlan={snapshot.settings.flowPlan}
              reviewBeforeLand={snapshot.settings.workflow.reviewBeforeLand}
              todayCostUsd={snapshot.todayCostUsd}
              spendByRole={snapshot.todaySpendByRole ?? []}
              economyOn={sameOfficeSettings(applyEconomyPreset(snapshot.settings), snapshot.settings)}
              onApplyEconomy={(): Promise<void> => saveSettings(applyEconomyPreset(snapshot.settings))}
              budgetPerDayUsd={snapshot.settings.budget.perDayUsd}
              todayCapUsd={snapshot.todayCapUsd}
              landMode={snapshot.settings.workflow.landMode}
              developerSlots={snapshot.developerSlots}
              busy={busy}
              onTaskAction={taskAction}
              onSetPriority={setTaskPriority}
              onSaveTemplate={saveTemplate}
              onOpenSession={onOpenSession}
              onViewReport={setReportTaskId}
              onViewChanges={(worktreeId): void => {
                void viewChanges(worktreeId)
              }}
              onPlanFeedback={planFeedback}
            />

            <Collapsible
              open={advisersOpen}
              onOpenChange={(open: boolean): void => {
                setAdvisersOpen(open)
                writeAdvisersOpen(open)
              }}
            >
              <section
                aria-labelledby="office-team-members-title"
                className="rounded-xl border border-border bg-card/20"
              >
                <CollapsibleTrigger variant="row" className="gap-2 px-3 py-2" data-office-advisers-toggle="">
                  <span className="flex min-w-0 items-center gap-2">
                    <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span id="office-team-members-title" className="text-[13px] font-semibold tracking-tight">
                      Advisers &amp; developers
                    </span>
                    <span data-office-advisers-summary="" className="truncate text-[11px] text-muted-foreground">
                      {`${String(runningAdvisorCount)} of ${String(snapshot.advisors.length)} advisers running · ${String(
                        snapshot.developers.length
                      )} ${snapshot.developers.length === 1 ? 'developer' : 'developers'}`}
                    </span>
                  </span>
                  <ChevronDown
                    className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
                    aria-hidden="true"
                  />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="border-t border-border/60 p-3">
                    <OfficeAdvisors
                      advisors={snapshot.advisors}
                      developers={snapshot.developers}
                      worktrees={worktrees}
                      repos={snapshot.repos}
                      developerSettings={snapshot.settings.developer}
                      busy={busy}
                      onOpenSession={onOpenSession}
                      onCreateDeveloper={createDeveloper}
                      onSetDeveloperConfig={setDeveloperConfig}
                      onFreshAdvisor={freshAdvisor}
                      onResetAdvisors={resetAdvisors}
                      onCleanupDeveloper={cleanupDeveloper}
                    />
                  </div>
                </CollapsibleContent>
              </section>
            </Collapsible>
          </div>
        )}
      </div>

      {snapshot !== null ? (
        <>
          <Dialog open={dialog === 'new-task'} onOpenChange={closeDialog}>
            <DialogContent
              data-office-new-task-dialog=""
              className="flex max-h-[calc(100vh-4rem)] flex-col gap-3 sm:max-w-2xl"
            >
              <DialogHeader>
                <DialogTitle>New task</DialogTitle>
                <DialogDescription>
                  The BA, SA and Tech Lead review it and ask you only if no role can answer. Closing keeps your
                  draft.
                </DialogDescription>
              </DialogHeader>
              <div className="-mx-6 min-h-0 overflow-y-auto px-6 scrollbar-sleek">
                <OfficeNewTask
                  repos={snapshot.repos}
                  templates={snapshot.templates}
                  jiraGuide={snapshot.settings.jiraGuide ?? ''}
                  {...(snapshot.settings.flowPlan !== undefined ? { flowPlan: snapshot.settings.flowPlan } : {})}
                  busy={busy}
                  onSubmit={submitTask}
                  onDeleteTemplate={deleteTemplate}
                  onSent={(): void => setDialog(null)}
                />
              </div>
            </DialogContent>
          </Dialog>

          <Dialog open={dialog === 'setup'} onOpenChange={closeDialog}>
            <DialogContent
              data-office-setup-dialog=""
              className="flex h-[calc(100vh-3rem)] flex-col gap-0 p-0 sm:max-w-[min(72rem,calc(100%-3rem))]"
            >
              <DialogHeader className="border-b border-border px-5 py-3 pr-12">
                <DialogTitle>Office setup</DialogTitle>
                <DialogDescription>
                  Repositories, presets, the team and how a task moves through it. Closing keeps unsaved changes.
                </DialogDescription>
              </DialogHeader>
              <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
                <div className="mx-auto w-full max-w-6xl px-4 pt-4">
                  <OfficeRepos
                    repos={snapshot.repos}
                    availableRepos={snapshot.availableRepos}
                    knowledge={snapshot.knowledge}
                    lessonsCount={snapshot.lessonsCount}
                    onBuildKnowledge={buildKnowledge}
                    onImportIssues={importIssues}
                    busy={busy}
                    onAddRepo={addRepo}
                    onRemoveRepo={removeRepo}
                  />
                </div>
                <OfficeSetup
                  settings={snapshot.settings}
                  repos={snapshot.repos}
                  busy={busy}
                  onSave={saveSettings}
                  onExport={exportConfig}
                  onImport={readConfigFile}
                  onChangedChange={setSetupChanged}
                />
              </div>
            </DialogContent>
          </Dialog>

          <Dialog open={dialog === 'settings'} onOpenChange={closeDialog}>
            <DialogContent
              data-office-settings-dialog=""
              className="flex max-h-[calc(100vh-4rem)] flex-col gap-0 p-0 sm:max-w-3xl"
            >
              <DialogHeader className="border-b border-border px-5 py-3 pr-12">
                <DialogTitle>Office settings</DialogTitle>
                <DialogDescription>Hub folders, model, budgets, report sound and remote answers.</DialogDescription>
              </DialogHeader>
              <div className="min-h-0 overflow-y-auto scrollbar-sleek">
                <OfficeSettingsForm
                  settings={snapshot.settings}
                  resolvedHubRoot={snapshot.resolvedHubRoot}
                  resolvedQuestionHubPath={snapshot.resolvedQuestionHubPath}
                  remote={snapshot.remote}
                  busy={busy}
                  onSave={saveSettings}
                />
              </div>
            </DialogContent>
          </Dialog>
        </>
      ) : null}

      <OfficeReportDialog
        task={reportTask}
        open={reportTask !== null}
        onOpenChange={(open): void => {
          if (!open) setReportTaskId(null)
        }}
        readReport={readReport}
      />

      <OfficeMarkdownDialog
        open={notesOpen}
        kind="release-notes"
        title={
          releaseNotesView === null
            ? 'Release notes'
            : `Release notes (${String(releaseNotesView.taskCount)} ${
                releaseNotesView.taskCount === 1 ? 'task' : 'tasks'
              })`
        }
        subtitle={releaseNotesView?.path ?? ''}
        markdown={releaseNotesView?.markdown ?? null}
        loading={notesLoading}
        error={notesError}
        sessionId={anyOfficeSessionId ?? ''}
        onOpenChange={(open): void => {
          setNotesOpen(open)
          if (!open) {
            setReleaseNotesView(null)
            setNotesError(null)
          }
        }}
      />

      <Dialog open={stopTeamConfirm} onOpenChange={setStopTeamConfirm}>
        <DialogContent data-office-stop-team-confirm="" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Stop the office team?</DialogTitle>
            <DialogDescription>
              Destroys every adviser session (PM, Tech Lead, BA, SA, Tester, …). Developer sessions and tasks stay.
              Knowledge hubs are kept. You can press Start team again afterwards.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={(): void => setStopTeamConfirm(false)}>
              Keep running
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={(): void => {
                setStopTeamConfirm(false)
                void resetAdvisors()
              }}
            >
              Stop team
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
