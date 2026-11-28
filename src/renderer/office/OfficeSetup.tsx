// Office mode (D103): the "Office setup" screen, reached from the Setup tab of the Office header. ONE draft
// OfficeSettingsFile is edited by three sections (presets, the Team cards, the workflow pipeline) and saved in one go
// through the existing onSave(settings) IPC. The footer stays in view; a main push replaces the draft only while it is
// clean, so a background snapshot cannot wipe the person's unsaved work.

import { useEffect, useRef, useState, type ReactElement } from 'react'
import { CheckCircle2, Layers, Sparkles } from 'lucide-react'
import type { OfficeSettingsFile } from '../../shared/officeTypes'
import { WORKFLOW_PRESETS } from '../../shared/officeWorkflow'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { OfficePipeline } from './OfficePipeline'
import { OfficeRoleCards } from './OfficeRoleCards'
import { applyPreset, currentPreset, editorProblems } from './officeEditorLogic'
import { validateSettingsForm } from './officeLogic'

export interface OfficeSetupProps {
  readonly settings: OfficeSettingsFile
  readonly busy: boolean
  /** The existing Office settings IPC (window.api.officeSetSettings through useOffice().saveSettings). */
  readonly onSave: (settings: OfficeSettingsFile) => Promise<void>
}

/**
 * The settings object is plain data built by main's parser (same keys, same order), so a JSON comparison is an exact
 * dirty check without a hand-written deep compare that would miss a field added later.
 */
function sameSettings(left: OfficeSettingsFile, right: OfficeSettingsFile): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function OfficeSetup({ settings, busy, onSave }: OfficeSetupProps): ReactElement {
  const [draft, setDraft] = useState<OfficeSettingsFile>(settings)
  // The settings the draft was last synced with: tells "nothing was edited" apart from "main pushed while editing".
  const syncedSettings = useRef<OfficeSettingsFile>(settings)

  useEffect((): void => {
    const previous = syncedSettings.current
    syncedSettings.current = settings
    setDraft((current) => (sameSettings(current, previous) ? settings : current))
  }, [settings])

  // The same limits main enforces on save (paths, model, templates, developer settings), as plain sentences.
  const validation = validateSettingsForm(draft)
  const problems = editorProblems(draft)
  const errors = validation === null ? problems : [validation, ...problems]
  const changed = !sameSettings(draft, settings)
  const canSave = errors.length === 0 && changed && !busy
  const preset = currentPreset(draft)
  const presetTitle = preset === undefined ? 'Custom' : (WORKFLOW_PRESETS.find((item) => item.id === preset)?.title ?? 'Custom')

  return (
    <div data-office-setup="" className="flex flex-col">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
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
      </div>

      <footer
        data-office-setup-footer=""
        className="sticky bottom-0 z-10 flex flex-col gap-2 border-t border-border bg-background/95 px-4 py-2.5 backdrop-blur-sm"
      >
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
            onClick={(): void => setDraft(settings)}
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
