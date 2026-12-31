// Office mode (D118, D119): the Tester session names and the checkout line of a Tester brief.

/** D119: the checkout line of a Tester brief; undefined when the task names no ref. */
export function testerTestRefLine(testRef: string | undefined): string | undefined {
  const ref = testRef?.trim() ?? ''
  if (ref.length === 0) return undefined
  return `Check out ${ref} in your folder before testing (git fetch && git checkout ${ref}).`
}

/** D118: separator between the Tester title and the ticket/task suffix in session names. */
export const OFFICE_TESTER_NAME_SEP = ' · '

/**
 * D118: display name for a ticket/task-bound Tester session (`Tester · SHGHL-4231` or `Tester · <taskId>`).
 *
 * @param {string} suffix - ticket id or task id (required; bare "Tester" is never allowed)
 * @returns {string} - the session name
 * @throws {Error} - when the suffix is empty
 */
export function officeTesterSessionName(suffix: string): string {
  const trimmed = suffix.trim()
  if (trimmed.length === 0) throw new Error('A Tester session needs a ticket or task id in its name.')
  return `Tester${OFFICE_TESTER_NAME_SEP}${trimmed}`
}

/**
 * D118: true when a session name is the bare role title (or missing a suffix), which Office must never create.
 *
 * @param {string} name - session display name
 * @returns {boolean} - true when the name is not a ticket/task-bound Tester name
 */
export function isBareOfficeTesterName(name: string): boolean {
  const trimmed = name.trim()
  if (trimmed === 'Tester') return true
  const prefix = `Tester${OFFICE_TESTER_NAME_SEP}`
  if (!trimmed.startsWith(prefix)) return true
  return trimmed.slice(prefix.length).trim().length === 0
}

/** D119: one Tester per task: `<ticket> · <first 6 chars of the task id>` when the task has a ticket, else the id. */
export function officeTesterTaskSessionName(task: { readonly id: string; readonly ticketId?: string }): string {
  const ticket = task.ticketId?.trim() ?? ''
  if (ticket.length > 0) {
    return officeTesterSessionName(`${ticket}${OFFICE_TESTER_NAME_SEP}${task.id.trim().slice(0, 6)}`)
  }
  return officeTesterSessionName(task.id)
}

/**
 * D119: whether a Tester session belongs to this task. The ticket is the stable part of the name (D117), so both the
 * older `Tester · <ticket>` and the new `Tester · <ticket> · <id>` match; a task without a ticket matches its id.
 */
export function isTesterSessionForTask(
  name: string,
  task: { readonly id: string; readonly ticketId?: string }
): boolean {
  const trimmed = name.trim()
  const prefix = `Tester${OFFICE_TESTER_NAME_SEP}`
  if (!trimmed.startsWith(prefix)) return false
  const suffix = trimmed.slice(prefix.length).trim()
  const ticket = task.ticketId?.trim() ?? ''
  if (ticket.length > 0) return suffix === ticket || suffix.startsWith(`${ticket}${OFFICE_TESTER_NAME_SEP}`)
  return suffix === task.id.trim()
}
