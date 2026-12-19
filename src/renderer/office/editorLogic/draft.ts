// Office Setup screen: the draft itself (D106, D109): the settings the screen edits, what happens when main
// pushes a new snapshot, and the import of an exported config.

import type { OfficeConfigExport, OfficeSettingsFile } from '../../../shared/officeTypes'
import { applyWorkflowPreset, matchingPreset, type OfficeWorkflowPreset } from '../../../shared/officeWorkflow'

/**
 * The settings object is plain data built by main's parser (same keys, same order), so a JSON comparison is an exact
 * dirty check without a hand-written deep compare that would miss a field added later.
 */
export function sameOfficeSettings(left: OfficeSettingsFile, right: OfficeSettingsFile): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** D109: what a draft and the settings it was made from become when main pushes a new snapshot. */
export interface OfficeDraftUpdate {
  /** The settings the draft now matches when it is clean; a snapshot equal to it is "nothing new". */
  readonly base: OfficeSettingsFile
  readonly draft: OfficeSettingsFile
  /** true: the person has unsaved edits and an outside change was kept out, so the screen offers to discard them. */
  readonly conflict: boolean
}

/**
 * D109: main (or Jarvis through its Office tools) saved new settings while the screen was open. A clean draft follows
 * the snapshot at once; a draft with unsaved edits stays, and the conflict is reported instead of wiping the edits.
 * A snapshot equal to the base is not a change at all, so it leaves both the draft and any earlier conflict alone.
 */
export function nextDraftOnSnapshot(
  base: OfficeSettingsFile,
  draft: OfficeSettingsFile,
  incoming: OfficeSettingsFile
): OfficeDraftUpdate {
  if (sameOfficeSettings(incoming, base)) return { base, draft, conflict: false }
  if (sameOfficeSettings(draft, base) || sameOfficeSettings(draft, incoming)) {
    return { base: incoming, draft: incoming, conflict: false }
  }
  return { base, draft, conflict: true }
}

/** D109: "Discard my edits": the draft and its base both become the snapshot main has now. */
export function discardDraft(settings: OfficeSettingsFile): OfficeDraftUpdate {
  return { base: settings, draft: settings, conflict: false }
}

/**
 * D106: applies an exported config to the current settings. The adviser templates, custom roles, workflow, workflow
 * prompt and Developer settings are replaced; the local paths, repos, model, sounds, phone page and budgets stay, so
 * an import never moves another machine's folders onto this one.
 */
export function applyImportedConfig(
  current: OfficeSettingsFile,
  config: OfficeConfigExport
): OfficeSettingsFile {
  return {
    ...current,
    templates: config.templates,
    customRoles: config.customRoles,
    workflow: config.workflow,
    workflowPrompt: config.workflowPrompt,
    developer: config.developer
  }
}

/**
 * D103: one of the three ready-made workflows (Lean / Standard / Full). Kept as its own function so the screen never
 * reaches into the shared helper and a future preset field stays in one place.
 */
export function applyPreset(settings: OfficeSettingsFile, presetId: OfficeWorkflowPreset): OfficeSettingsFile {
  return { ...settings, workflow: applyWorkflowPreset(settings.workflow, presetId) }
}

/** The preset the workflow currently matches, or undefined for a custom mix (shown as "Custom"). */
export function currentPreset(settings: OfficeSettingsFile): OfficeWorkflowPreset | undefined {
  return matchingPreset(settings.workflow)
}
