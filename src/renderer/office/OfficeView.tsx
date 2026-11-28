// Office mode (D101): the Office screen. Header (Start team), then the New task form, Advisers, Developers, Tasks,
// Question hub and the collapsible Office settings. Self-contained: the screen is not mounted yet; the props are
// just open-a-session and the Code-mode worktrees a new developer can be put into.

import { useState, type ReactElement } from 'react'
import { ChevronDown, Settings2, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { OfficeAdvisors } from './OfficeAdvisors'
import { OfficeNewTask } from './OfficeNewTask'
import { OfficeQuestions } from './OfficeQuestions'
import { OfficeSettingsForm } from './OfficeSettingsForm'
import { OfficeTasks } from './OfficeTasks'
import { useOffice } from './useOffice'

export interface OfficeViewProps {
  readonly onOpenSession: (sessionId: string) => void
  /** Code-mode worktrees a new developer can be put into. Empty is fine: developers then work in the Office folder. */
  readonly worktrees: readonly { readonly id: string; readonly label: string }[]
}

export function OfficeView({ onOpenSession, worktrees }: OfficeViewProps): ReactElement {
  const { snapshot, error, busy, startAdvisors, createDeveloper, answerQuestion, saveSettings, submitTask } =
    useOffice()
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false)

  // "Team running" means every adviser already has its one main session; only then is Start team pointless.
  const teamRunning =
    snapshot !== null &&
    snapshot.advisors.length > 0 &&
    snapshot.advisors.every((advisor) => advisor.session !== undefined)

  return (
    <div
      data-office-view=""
      className="flex h-full min-h-0 w-full flex-col bg-background text-foreground"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <h1 className="text-[15px] font-semibold tracking-tight">Office</h1>
          <p className="truncate text-[12px] text-muted-foreground">
            Advisers plan and review; developers build. The team asks you only when no role can answer.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          className="ml-auto shrink-0"
          disabled={busy || teamRunning}
          onClick={(): void => {
            void startAdvisors()
          }}
        >
          <Users className="size-3.5" aria-hidden="true" />
          {teamRunning ? 'Team running' : 'Start team'}
        </Button>
      </header>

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
          <div className="flex flex-col gap-4 p-4">
            <OfficeNewTask busy={busy} onSubmit={submitTask} />

            <OfficeAdvisors
              advisors={snapshot.advisors}
              developers={snapshot.developers}
              worktrees={worktrees}
              busy={busy}
              onOpenSession={onOpenSession}
              onCreateDeveloper={createDeveloper}
            />

            <OfficeTasks tasks={snapshot.tasks} developers={snapshot.developers} />

            <OfficeQuestions
              questions={snapshot.questions}
              busy={busy}
              onAnswer={answerQuestion}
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
                      busy={busy}
                      onSave={saveSettings}
                    />
                  </div>
                </CollapsibleContent>
              </section>
            </Collapsible>
          </div>
        )}
      </div>
    </div>
  )
}
