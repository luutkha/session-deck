// Office mode (D104): the details drawer's timeline.
// The events of a task, oldest first, and the local time a line shows.
// Pure renderer logic: no React, no IO.

import type { OfficeTaskView } from '../../../shared/officeTypes'

/** One line of the details drawer's timeline. Notes have no time, hence the null. */
export interface OfficeTimelineEntry {
  readonly at: number | null
  readonly text: string
}

/**
 * D104: the task's timeline, oldest first. Main already sends events oldest first; sorting is a cheap guard against a
 * hand-edited file. With no events (an older task) the notes are the timeline, in their stored order.
 */
export function taskTimeline(task: OfficeTaskView): readonly OfficeTimelineEntry[] {
  const events = task.events
  if (events !== undefined && events.length > 0) {
    return [...events]
      .sort((a, b) => a.at - b.at)
      .map((event): OfficeTimelineEntry => ({ at: event.at, text: event.text }))
  }
  return task.notes.map((note): OfficeTimelineEntry => ({ at: null, text: note }))
}

/** A local time for a timeline line or an error ("14:05"); empty when the timestamp is unusable. */
export function formatTime(at: number): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}
