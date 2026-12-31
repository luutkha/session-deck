// D156: placeholders in a quick prompt, filled in when it is picked.
//   {selection}  the text selected in the terminal (the pane under the mouse, else the pane that had the key)
//   {clipboard}  the clipboard text
//   {session}    the target session's name (per session when sent to several)
//   {folder}     the target session's folder
// Only these names are replaced; any other {word} is left as typed. A prompt that needs a value that is empty is
// refused with a line saying what to do, so nothing half-filled is sent.
import { QUICK_PROMPT_TEXT_MAX } from './quickPromptPrefs'

export const PLACEHOLDERS = ['selection', 'clipboard', 'session', 'folder'] as const
export type Placeholder = (typeof PLACEHOLDERS)[number]

export const PLACEHOLDER_HELP: Readonly<Record<Placeholder, string>> = {
  selection: 'the text selected in the terminal',
  clipboard: 'the clipboard text',
  session: 'the session name',
  folder: "the session's folder"
}

const PATTERN = /\{(selection|clipboard|session|folder)\}/g

/** The placeholders a prompt uses, each once, in the order above. */
export function usedPlaceholders(text: string): readonly Placeholder[] {
  const found = new Set<string>()
  for (const match of text.matchAll(PATTERN)) found.add(match[1] ?? '')
  return PLACEHOLDERS.filter((name) => found.has(name))
}

export type PlaceholderValues = Partial<Record<Placeholder, string>>

const MISSING: Readonly<Record<Placeholder, string>> = {
  selection: 'select some text in the terminal first',
  clipboard: 'copy some text first',
  session: 'the session has no name',
  folder: 'the session has no folder'
}

export type Expanded = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string }

/** Fills the placeholders. A used one with no (or only blank) value, or a result over the prompt limit, is refused. */
export function expandPrompt(text: string, values: PlaceholderValues, label: string = 'This prompt'): Expanded {
  for (const name of usedPlaceholders(text)) {
    const value = values[name]
    if (value === undefined || value.trim().length === 0) {
      return { ok: false, reason: `${label} uses {${name}}: ${MISSING[name]}.` }
    }
  }
  const filled = text.replace(PATTERN, (_whole, name: Placeholder): string => (values[name] ?? '').trim())
  if (filled.length > QUICK_PROMPT_TEXT_MAX) {
    return { ok: false, reason: `${label} is too long once filled in (${filled.length} characters, at most ${QUICK_PROMPT_TEXT_MAX}).` }
  }
  return { ok: true, text: filled }
}
