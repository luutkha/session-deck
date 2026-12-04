// Office mode (D101, D103): the Office screen. Header ("Start team", then the Team | Setup tabs), then either the Team
// screen (New task, the Reports inbox, the Question hub, Tasks, Advisers & developers, Repositories and the collapsible
// general Settings) or the full-page Office setup (OfficeSetup: presets, role cards, workflow). Self-contained: the
// props are just open-a-session and the Code-mode worktrees a new developer can be put into.

import { useState, type ReactElement } from 'react'
import { ChevronDown, Settings2, Square, Users } from 'lucide-react'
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
import { cn } from '@/lib/utils'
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
import { reportsList } from './officeLogic'
import { useOffice } from './useOffice'

export interface OfficeViewProps {
  readonly onOpenSession: (sessionId: string) => void
  /** Code-mode worktrees a new developer can be put into. Empty is fine: developers then work in the Office folder. */
  readonly worktrees: readonly { readonly id: string; readonly label: string }[]
}

/** The two screens of the header: today's team view, and the full-page setup (D103). */
type OfficeTab = 'team' | 'setup'

const OFFICE_TABS: readonly { readonly id: OfficeTab; readonly label: string }[] = [
  { id: 'team', label: 'Team' },
  { id: 'setup', label: 'Setup' }
]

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
  const [tab, setTab] = useState<OfficeTab>('team')
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false)
  // One report dialog for every entry point (the Reports inbox and a task card's "View report").
  const [reportTaskId, setReportTaskId] = useState<string | null>(null)
  // D105: the release notes viewer, built on demand so the range is chosen when the person asks.
  const [releaseNotesView, setReleaseNotesView] = useState<OfficeReleaseNotes | null>(null)
  const [notesOpen, setNotesOpen] = useState<boolean>(false)
  const [notesLoading, setNotesLoading] = useState<boolean>(false)
  const [notesError, setNotesError] = useState<string | null>(null)
  /** Confirm before destroying every adviser session (Stop team / Reset advisers). */
  const [stopTeamConfirm, setStopTeamConfirm] = useState<boolean>(false)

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
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[15px] font-semibold tracking-tight">Office</h1>
            <div
              role="tablist"
              aria-label="Office screen"
              className="flex items-center gap-0.5 rounded-md border border-border/60 bg-background/60 p-0.5"
            >
              {OFFICE_TABS.map((item): ReactElement => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  data-office-tab={item.id}
                  onClick={(): void => setTab(item.id)}
                  className={cn(
                    'cursor-pointer rounded px-2 py-0.5 text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    tab === item.id
                      ? 'bg-accent text-foreground'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <p className="truncate text-[12px] text-muted-foreground">
            {tab === 'team'
              ? 'Advisers plan and review; developers build. The team asks you only when no role can answer.'
              : 'What the office is made of and how a task moves through it.'}
          </p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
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
            data-office-start-team=""
            disabled={busy || teamRunning}
            onClick={(): void => {
              void startAdvisors()
            }}
          >
            <Users className="size-3.5" aria-hidden="true" />
            {teamRunning ? 'Team running' : 'Start team'}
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
          <>
            {/* Both screens stay mounted: switching to Team and back must not throw away an unsaved setup draft. */}
            <div
              data-office-team-panel=""
              className={tab === 'team' ? 'flex flex-col gap-4 p-4' : 'hidden'}
            >
              <OfficeNewTask
                repos={snapshot.repos}
                templates={snapshot.templates}
                jiraGuide={snapshot.settings.jiraGuide ?? ''}
                {...(snapshot.settings.flowPlan !== undefined ? { flowPlan: snapshot.settings.flowPlan } : {})}
                busy={busy}
                onSubmit={submitTask}
                onDeleteTemplate={deleteTemplate}
              />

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

              <Collapsible open={settingsOpen} onOpenChange={setSettingsOpen}>
                <section
                  aria-labelledby="office-settings-title"
                  className="rounded-xl border border-border bg-card/20"
                >
                  <CollapsibleTrigger
                    variant="row"
                    className="gap-2 px-3 py-2"
                    data-office-settings-toggle=""
                  >
                    <span className="flex items-center gap-2">
                      <Settings2 className="size-4 text-muted-foreground" aria-hidden="true" />
                      <span id="office-settings-title" className="text-[13px] font-semibold tracking-tight">
                        Settings
                      </span>
                    </span>
                    <ChevronDown
                      className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
                      aria-hidden="true"
                    />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="border-t border-border/60">
                      <OfficeSettingsForm
                        settings={snapshot.settings}
                        resolvedHubRoot={snapshot.resolvedHubRoot}
                        resolvedQuestionHubPath={snapshot.resolvedQuestionHubPath}
                        remote={snapshot.remote}
                        busy={busy}
                        onSave={saveSettings}
                      />
                    </div>
                  </CollapsibleContent>
                </section>
              </Collapsible>
            </div>

            <div data-office-setup-panel="" className={tab === 'setup' ? '' : 'hidden'}>
              <OfficeSetup
                settings={snapshot.settings}
                repos={snapshot.repos}
                busy={busy}
                onSave={saveSettings}
                onExport={exportConfig}
                onImport={readConfigFile}
              />
            </div>
          </>
        )}
      </div>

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
