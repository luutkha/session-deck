// Office mode (D105, D107): the small labels of the Office screen.
// The pause reasons, the priorities and the badge of a developer's agent.
// Pure renderer logic: no React, no IO.

import type {
  OfficeDeveloperAgent,
  OfficeTaskPauseReason,
  OfficeTaskPaused,
  OfficeTaskPriority
} from '../../../shared/officeTypes'
import { OFFICE_AGENT_LABELS } from '../officeEditorLogic'

/** D107: the badge label of a developer's agent; null for Claude (the default, so no badge). */
export function developerAgentBadgeLabel(agent: OfficeDeveloperAgent | undefined): string | null {
  if (agent === undefined || agent === 'claude') return null
  return OFFICE_AGENT_LABELS[agent]
}

/** D105: the one line a paused task shows. */
export const PAUSE_LABELS: Readonly<Record<OfficeTaskPauseReason, string>> = {
  restart: 'Paused: app restart',
  quota: 'Paused: quota limit',
  budget: 'Paused: budget reached'
}

/** D105: the badge line of a paused task. */
export function pausedLabel(paused: OfficeTaskPaused): string {
  return PAUSE_LABELS[paused.reason]
}

/** D105: what one priority is called in the picker and on the badge. 0 has no badge, so it is not offered here. */
export const PRIORITY_LABELS: Readonly<Record<OfficeTaskPriority, string>> = {
  0: 'None',
  1: 'Low',
  2: 'Normal',
  3: 'High'
}

/** The label of a priority 1..3 (the badge); null for 0 so the card stays small. */
export function priorityLabel(priority: OfficeTaskPriority | undefined): string | null {
  if (priority === undefined || priority === 0) return null
  return PRIORITY_LABELS[priority]
}

/** A Radix Select hands back a string; turn it into the 0..3 the IPC takes without trusting the text. */
export function toPriority(value: string): OfficeTaskPriority {
  if (value === '3') return 3
  if (value === '2') return 2
  if (value === '1') return 1
  return 0
}
