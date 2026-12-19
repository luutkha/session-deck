// Office mode (D120): the Jira import.
// The ticket ids of an import, the tokens that are not ids and the size one import call accepts.
// Pure renderer logic: no React, no IO.

import { OFFICE_JIRA_IMPORT_MAX, OFFICE_JIRA_TICKET_RE } from '../../../shared/officeTypes'

/** D120: the ticket ids of a Jira import, and the tokens that are not ids. */
export interface OfficeJiraParse {
  readonly ids: readonly string[]
  /** Tokens that look like input but are not a ticket id; shown so a typo is easy to fix. */
  readonly invalid: readonly string[]
}

/** D120: split the comma/space/newline separated ticket ids, keep valid unique ids and report the bad ones. */
export function parseJiraTicketIds(raw: string): OfficeJiraParse {
  const ids: string[] = []
  const invalid: string[] = []
  for (const token of raw.split(/[\s,]+/)) {
    const value = token.trim()
    if (value.length === 0) continue
    if (!OFFICE_JIRA_TICKET_RE.test(value)) {
      if (!invalid.includes(value)) invalid.push(value)
      continue
    }
    if (!ids.includes(value)) ids.push(value)
  }
  return { ids, invalid }
}

/** D120: true when an import holds more tickets than one call accepts. */
export function jiraImportTooLarge(count: number): boolean {
  return count > OFFICE_JIRA_IMPORT_MAX
}
