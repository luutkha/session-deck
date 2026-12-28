// D123 (#21): one Jarvis action that touches more sessions than the person allows at once (Settings > Agents,
// "Ask before Jarvis acts on more than N sessions", default 1) asks Yes/No first. 0 = never ask.
import type { ConfirmRequest } from './jarvisTools'

const NAMES_SHOWN = 8

export function needsBulkConfirm(count: number, over: number): boolean {
  return over > 0 && count > over
}

/** The Yes/No text: what, how many, the first names, and where the rule is set. */
export function bulkConfirmRequest(action: string, label: string, names: readonly string[], over: number): ConfirmRequest {
  const shown = names.slice(0, NAMES_SHOWN).map((n) => `“${n}”`).join(', ')
  const more = names.length > NAMES_SHOWN ? ` and ${String(names.length - NAMES_SHOWN)} more` : ''
  return {
    title: `Jarvis: ${action} ${String(names.length)} sessions`,
    message: `Jarvis wants to ${action} ${String(names.length)} sessions at once: ${shown}${more}. You asked to be asked when more than ${String(over)} session${over === 1 ? ' is' : 's are'} touched at once (Settings > Agents).`,
    confirmLabel: label
  }
}

/** null = go ahead; a string = the user said No (the tool returns it, nothing was done). */
export async function guardBulk(
  confirm: (request: ConfirmRequest) => Promise<boolean>,
  over: number,
  action: string,
  label: string,
  names: readonly string[]
): Promise<string | null> {
  if (!needsBulkConfirm(names.length, over)) return null
  const yes = await confirm(bulkConfirmRequest(action, label, names, over))
  return yes ? null : `The user did not allow ${action} on ${String(names.length)} sessions. Nothing was done.`
}
