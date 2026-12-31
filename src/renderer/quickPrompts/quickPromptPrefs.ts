// D156: the quick-prompt wheel's saved prompts and switches. Renderer-only, one localStorage key shared by both
// windows (the other window hears a change through the storage event), like the other per-viewer terminal prefs.
// Never written to ~/.claude.
import { readStorageItem, writeStorageItem } from '../shell/shellPrefs'

export const QUICK_PROMPTS_STORAGE_KEY = 'sessiondeck.quickprompts.v1'
/** The wheel has 8 slots (one per compass direction). */
export const QUICK_PROMPT_MAX = 8
export const QUICK_PROMPT_LABEL_MAX = 24
/** The same cap as a queued prompt / send_prompt (QUEUE_TEXT_MAX). */
export const QUICK_PROMPT_TEXT_MAX = 4000

/** run = type it and press Enter (queued behind a busy turn); insert = put it in the input box, no Enter. */
export type QuickPromptMode = 'run' | 'insert'

export interface QuickPrompt {
  readonly id: string
  readonly label: string
  readonly text: string
  /** null = follow the default mode. */
  readonly mode: QuickPromptMode | null
}

export interface QuickPromptPrefs {
  /** Hold G in a terminal opens the wheel (a tap still types g). */
  readonly holdG: boolean
  readonly defaultMode: QuickPromptMode
  readonly prompts: readonly QuickPrompt[]
}

export const DEFAULT_QUICK_PROMPTS: readonly QuickPrompt[] = [
  { id: 'qp-continue', label: 'Continue', text: 'Continue.', mode: null },
  { id: 'qp-tests', label: 'Run the tests', text: 'Run the tests and fix any that fail.', mode: null },
  { id: 'qp-error', label: 'Explain the error', text: 'Explain the last error and how to fix it.', mode: null },
  { id: 'qp-review', label: 'Review changes', text: 'Review your changes for bugs, risky edits and missing tests.', mode: null },
  { id: 'qp-commit', label: 'Commit', text: 'Commit your changes with a clear message.', mode: 'insert' },
  { id: 'qp-summary', label: 'Summarize', text: 'Summarize what you did and what is left.', mode: null },
  { id: 'qp-selection', label: 'Explain selection', text: 'Explain this, and how to fix it if it is an error:\n\n{selection}', mode: null }
]

export const DEFAULT_QUICK_PROMPT_PREFS: QuickPromptPrefs = { holdG: true, defaultMode: 'run', prompts: DEFAULT_QUICK_PROMPTS }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asMode(value: unknown): QuickPromptMode | null {
  return value === 'run' || value === 'insert' ? value : null
}

/** One stored prompt, cleaned; null when it cannot be used (no label or no text). */
export function cleanQuickPrompt(raw: unknown): QuickPrompt | null {
  if (!isRecord(raw)) return null
  const { id, label, text } = raw
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) return null
  if (typeof label !== 'string' || typeof text !== 'string') return null
  const cleanLabel = label.trim().slice(0, QUICK_PROMPT_LABEL_MAX)
  const cleanText = text.trim().slice(0, QUICK_PROMPT_TEXT_MAX)
  if (cleanLabel.length === 0 || cleanText.length === 0) return null
  return { id, label: cleanLabel, text: cleanText, mode: asMode(raw.mode) }
}

/** Reads the stored value defensively: bad JSON or a bad field falls back to its default, bad prompts are dropped. */
export function parseQuickPromptPrefs(raw: string | null): QuickPromptPrefs {
  if (raw === null) return DEFAULT_QUICK_PROMPT_PREFS
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return DEFAULT_QUICK_PROMPT_PREFS
  }
  if (!isRecord(value)) return DEFAULT_QUICK_PROMPT_PREFS
  const holdG = typeof value.holdG === 'boolean' ? value.holdG : DEFAULT_QUICK_PROMPT_PREFS.holdG
  const defaultMode = asMode(value.defaultMode) ?? DEFAULT_QUICK_PROMPT_PREFS.defaultMode
  let prompts: readonly QuickPrompt[] = DEFAULT_QUICK_PROMPT_PREFS.prompts
  if (Array.isArray(value.prompts)) {
    const seen = new Set<string>()
    const kept: QuickPrompt[] = []
    for (const entry of value.prompts) {
      const prompt = cleanQuickPrompt(entry)
      if (prompt === null || seen.has(prompt.id) || kept.length >= QUICK_PROMPT_MAX) continue
      seen.add(prompt.id)
      kept.push(prompt)
    }
    prompts = kept
  }
  return { holdG, defaultMode, prompts }
}

/** The mode a prompt runs in. */
export function effectiveMode(prompt: QuickPrompt, prefs: QuickPromptPrefs): QuickPromptMode {
  return prompt.mode ?? prefs.defaultMode
}

// ---- the live value of this window

const listeners = new Set<() => void>()
let cachedRaw: string | null | undefined
let cached: QuickPromptPrefs = DEFAULT_QUICK_PROMPT_PREFS

export function readQuickPromptPrefs(): QuickPromptPrefs {
  const raw = readStorageItem(QUICK_PROMPTS_STORAGE_KEY)
  if (raw !== cachedRaw) {
    cachedRaw = raw
    cached = parseQuickPromptPrefs(raw)
  }
  return cached
}

export function writeQuickPromptPrefs(prefs: QuickPromptPrefs): void {
  writeStorageItem(QUICK_PROMPTS_STORAGE_KEY, JSON.stringify(prefs))
  for (const listener of listeners) listener()
}

export function subscribeQuickPromptPrefs(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key === QUICK_PROMPTS_STORAGE_KEY) listener()
  }
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  return (): void => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

export function newQuickPromptId(): string {
  return `qp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}
