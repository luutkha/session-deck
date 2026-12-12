// Office mode (D103): the "Office setup" screen, opened from the Setup button of the Office header (a dialog since D141). ONE draft
// OfficeSettingsFile is edited by these sections (presets, the Team cards, the workflow pipeline, the workflow prompt)
// and saved in one go through the existing onSave(settings) IPC. D106: Export writes the advisers and the flow to one
// file; Import previews what would change and applies it to the current draft. The footer stays in view; a main push
// replaces the draft only while it is clean, so a background snapshot cannot wipe the person's unsaved work; a dirty
// draft gets a notice with a button to take the new settings instead (D109). D141: Setup opens in a dialog; the draft
// and its base are kept when the dialog closes (officeKeptState), and onChangedChange tells the header about unsaved edits.

import { useEffect, useState, type ReactElement } from 'react'
import { CheckCircle2, Download, Layers, RefreshCw, Sparkles, Upload } from 'lucide-react'
import type { OfficeConfigImportPreview, OfficeRepoView, OfficeSettingsFile } from '../../shared/officeTypes'
import { WORKFLOW_PRESETS } from '../../shared/officeWorkflow'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { OfficePipeline } from './OfficePipeline'
import { OfficeRoleCards } from './OfficeRoleCards'
import { OfficeSetupFlow } from './OfficeSetupFlow'
import { OfficeSetupJira } from './OfficeSetupJira'
import { OfficeSetupRepoCommands } from './OfficeSetupRepoCommands'
import { OfficeWorkflowPrompt } from './OfficeWorkflowPrompt'
import {
  applyImportedConfig,
  applyPreset,
  autoContinueAfterRestart,
  currentPreset,
  discardDraft,
  editorProblems,
  nextDraftOnSnapshot,
  sameOfficeSettings,
  setAutoContinueAfterRestart
} from './officeEditorLogic'
import { validateSettingsForm } from './officeLogic'
import { useKeptRef, useKeptState } from './officeKeptState'

export interface OfficeSetupProps {
  readonly settings: OfficeSettingsFile
  /** D106: the office repos, used by the workflow prompt preview. */
  readonly repos: readonly OfficeRepoView[]
  readonly busy: boolean
  /** The existing Office settings IPC (window.api.officeSetSettings through useOffice().saveSettings). */
  readonly onSave: (settings: OfficeSettingsFile) => Promise<void>
  /** D106: asks where to save the exported config; null when the person cancelled. */
  readonly onExport: () => Promise<string | null>
  /** D106: asks for a config file and lists what would change; null when the person cancelled. */
  readonly onImport: () => Promise<OfficeConfigImportPreview | null>
  /** D141: whether the draft has unsaved changes (the Setup button shows a dot). */
  readonly onChangedChange?: (changed: boolean) => void
}

export function OfficeSetup({
  settings,
  repos,
  busy,
  onSave,
  onExport,
  onImport,
  onChangedChange
}: OfficeSetupProps): ReactElement {
  const [draft, setDraft] = useKeptState<OfficeSettingsFile>('setup.draft', settings)
  // D109: the settings the draft was made from, and whether an outside change is being kept out of a dirty draft.
  const baseSettings = useKeptRef<OfficeSettingsFile>('setup.base', settings)
  const [conflict, setConflict] = useState<boolean>(false)
  // D106: the file Import read, waiting for Apply or Cancel, and the one line Export/Import report.
  const [importPreview, setImportPreview] = useState<OfficeConfigImportPreview | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect((): void => {
    const next = nextDraftOnSnapshot(baseSettings.current, draft, settings)
    baseSettings.current = next.base
    setDraft(next.draft)
    setConflict(next.conflict)
  }, [settings, draft])

  /** D109: puts the draft (and its base) on the settings main has now; the person chose to lose their edits. */
  function discardEdits(): void {
    const reset = discardDraft(settings)
    baseSettings.current = reset.base
    setDraft(reset.draft)
    setConflict(reset.conflict)
  }

  // The same limits main enforces on save (paths, model, templates, developer settings), as plain sentences.
  const validation = validateSettingsForm(draft)
  const problems = editorProblems(draft)
  const errors = validation === null ? problems : [validation, ...problems]
  const changed = !sameOfficeSettings(draft, settings)
  useEffect((): void => {
    onChangedChange?.(changed)
  }, [changed, onChangedChange])
  const canSave = errors.length === 0 && changed && !busy
  const preset = currentPreset(draft)
  const presetTitle = preset === undefined ? 'Custom' : (WORKFLOW_PRESETS.find((item) => item.id === preset)?.title ?? 'Custom')

  // A failed export/import lands in the hook's banner (the same place every other Setup save error shows).
  async function exportConfig(): Promise<void> {
    setNotice(null)
    try {
      const path = await onExport()
      if (path !== null) setNotice(`Saved to ${path}`)
    } catch {
      return
    }
  }

  async function readConfig(): Promise<void> {
    setNotice(null)
    try {
      const preview = await onImport()
      if (preview !== null) setImportPreview(preview)
    } catch {
      return
    }
  }

  /** D106: Import replaces the adviser and flow fields of the CURRENT draft; everything local stays. */
  async function applyImport(): Promise<void> {
    if (importPreview === null) return
    const next = applyImportedConfig(draft, importPreview.config)
    setImportPreview(null)
    try {
      await onSave(next)
    } catch {
      return
    }
    // The draft follows the applied file right away; main's push then confirms it (the draft is clean by then).
    const applied = discardDraft(next)
    baseSettings.current = applied.base
    setDraft(applied.draft)
    setConflict(applied.conflict)
    setNotice('Imported')
  }

  return (
    <div data-office-setup="" className="flex flex-col">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
        <div
          data-office-setup-header=""
          className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card/20 px-3 py-2"
        >
          <span className="text-[12px] font-medium tracking-tight">Share this setup</span>
          <span className="text-[11px] text-muted-foreground">
            Export the advisers and the flow to one file, or bring them in from another PC.
          </span>
          {notice !== null ? (
            <span
              data-office-setup-notice=""
              role="status"
              className="min-w-0 truncate text-[11px] text-muted-foreground"
              title={notice}
            >
              {notice}
            </span>
          ) : null}
          <span className="ml-auto flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-office-setup-export=""
              disabled={busy}
              onClick={(): void => {
                void exportConfig()
              }}
            >
              <Download className="size-3.5" aria-hidden="true" />
              Export
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-office-setup-import=""
              disabled={busy}
              onClick={(): void => {
                void readConfig()
              }}
            >
              <Upload className="size-3.5" aria-hidden="true" />
              Import
            </Button>
          </span>
        </div>

        <section
          aria-labelledby="office-presets-title"
          className="rounded-xl border border-border bg-card/20"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
            <Layers className="size-4 text-muted-foreground" aria-hidden="true" />
            <h2 id="office-presets-title" className="text-[13px] font-semibold tracking-tight">
              Presets
            </h2>
            <Badge
              variant="outline"
              data-office-preset-current={preset ?? 'custom'}
              className="px-1.5 py-0 text-[10px] font-medium text-muted-foreground"
            >
              {presetTitle}
            </Badge>
            <span className="text-[11px] text-muted-foreground">One click sets how the team works.</span>
          </div>

          <div className="flex flex-col gap-2 p-3">
            <div className="grid gap-2 sm:grid-cols-3">
              {WORKFLOW_PRESETS.map((item): ReactElement => {
                const current = preset === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={current}
                    data-office-preset={item.id}
                    onClick={(): void => setDraft(applyPreset(draft, item.id))}
                    className={cn(
                      'flex cursor-pointer flex-col items-start gap-1 rounded-lg border p-2.5 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                      current
                        ? 'border-foreground/30 bg-accent'
                        : 'border-border bg-card/40 hover:bg-accent/50'
                    )}
                  >
                    <span className="flex w-full items-center gap-2">
                      <span className="text-[12px] font-medium tracking-tight">{item.title}</span>
                      {current ? (
                        <Badge
                          variant="outline"
                          className="ml-auto h-4 gap-0.5 px-1 text-[9px] font-medium leading-none text-muted-foreground"
                        >
                          <CheckCircle2 className="size-2.5" aria-hidden="true" />
                          Current
                        </Badge>
                      ) : null}
                    </span>
                    <span className="text-[11px] leading-snug text-muted-foreground">{item.summary}</span>
                  </button>
                )
              })}
            </div>
            <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
              <Sparkles className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              A preset only switches advisers, the always-consult list, the test gate and the reviewer. Your plan
              approval switch, routing words and custom advisers stay.
            </p>
          </div>
        </section>

        <OfficeRoleCards settings={draft} onChange={setDraft} />

        <OfficePipeline settings={draft} onChange={setDraft} />

        {/* D121: the person's own flow, compiled once into routes of steps. */}
        <OfficeSetupFlow settings={draft} onChange={setDraft} />

        {/* D120: what happens to the tasks an app restart paused. */}
        <section
          data-office-restart=""
          aria-labelledby="office-restart-title"
          className="rounded-xl border border-border bg-card/20"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
            <RefreshCw className="size-4 text-muted-foreground" aria-hidden="true" />
            <h2 id="office-restart-title" className="text-[13px] font-semibold tracking-tight">
              After a restart
            </h2>
          </div>
          <div className="flex items-start gap-2 p-3">
            <Switch
              id="office-auto-continue"
              checked={autoContinueAfterRestart(draft)}
              aria-label="Continue paused tasks by themselves after a restart"
              data-office-auto-continue=""
              onCheckedChange={(checked): void =>
                setDraft(setAutoContinueAfterRestart(draft, checked === true))
              }
            />
            <span className="flex flex-col gap-0.5">
              <Label htmlFor="office-auto-continue" className="text-[12px] font-normal leading-snug">
                Continue paused tasks by themselves after a restart
              </Label>
              <span className="text-[10px] leading-snug text-muted-foreground">
                Off: they wait until you press Continue all.
              </span>
            </span>
          </div>
        </section>

        <OfficeSetupRepoCommands settings={draft} repos={repos} onChange={setDraft} />

        <OfficeSetupJira settings={draft} onChange={setDraft} />

        <OfficeWorkflowPrompt settings={draft} repos={repos} onChange={setDraft} />
      </div>

      <Dialog
        open={importPreview !== null}
        onOpenChange={(open): void => {
          if (!open) setImportPreview(null)
        }}
      >
        <DialogContent data-office-import-dialog="" className="sm:max-w-lg">
          <DialogHeader className="pr-8">
            <DialogTitle>Import this Office setup?</DialogTitle>
            <DialogDescription className="break-all">
              {importPreview?.path ?? ''}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <p className="text-[12px] font-medium">What changes</p>
            {importPreview === null || importPreview.changes.length === 0 ? (
              <p data-office-import-no-changes="" className="text-[11px] text-muted-foreground">
                Nothing would change
              </p>
            ) : (
              <ul data-office-import-changes="" className="flex list-disc flex-col gap-0.5 pl-4 text-[11px] text-muted-foreground">
                {importPreview.changes.map((change, index): ReactElement => (
                  <li key={`${String(index)}-${change}`}>{change}</li>
                ))}
              </ul>
            )}
            <p className="text-[11px] text-muted-foreground">
              The adviser templates, custom advisers, workflow, workflow prompt and Developer settings are replaced.
              This PC&apos;s paths, repositories, model, sounds, phone page and budgets stay.
            </p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={(): void => setImportPreview(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              data-office-import-apply=""
              disabled={busy}
              onClick={(): void => {
                void applyImport()
              }}
            >
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <footer
        data-office-setup-footer=""
        className="sticky bottom-0 z-10 flex flex-col gap-2 border-t border-border bg-background/95 px-4 py-2.5 backdrop-blur-sm"
      >
        {conflict ? (
          <div
            role="status"
            data-office-setup-conflict=""
            className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card/40 px-2.5 py-1.5"
          >
            <p className="min-w-0 flex-1 text-[11px] text-muted-foreground">
              Office settings were changed elsewhere (e.g. by Jarvis). Discard my edits to see them.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-office-setup-conflict-reset=""
              onClick={discardEdits}
            >
              Discard my edits
            </Button>
          </div>
        ) : null}

        {errors.length > 0 ? (
          <div role="alert" data-office-setup-problems="" className="flex flex-col gap-0.5">
            {errors.map((problem, index): ReactElement => (
              <p key={`${String(index)}-${problem}`} className="text-[11px] text-destructive">
                {problem}
              </p>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            data-office-setup-save=""
            disabled={!canSave}
            onClick={(): void => {
              if (canSave) void onSave(draft)
            }}
          >
            Save changes
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-office-setup-discard=""
            disabled={!changed || busy}
            onClick={discardEdits}
          >
            Discard
          </Button>
          <p className="text-[11px] text-muted-foreground">
            {busy ? 'Saving...' : changed ? 'Unsaved changes.' : 'Everything is saved.'}
          </p>
        </div>
      </footer>
    </div>
  )
}
