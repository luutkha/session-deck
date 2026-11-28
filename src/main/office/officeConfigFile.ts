// Office mode (D101): the user-editable Office settings file (<userData>/office/config.json). Pure: parsing is forgiving
// (one bad field falls back to the default, never throws) because a hand-edited file must not stop the app from opening,
// while validateOfficeSettings is strict because it guards an IPC write.
import { isRecord } from '../../shared/guards'
import type { OfficeSettingsFile } from '../../shared/officeTypes'

/** A path longer than this is a paste accident, not a folder the user chose. */
const MAX_PATH_CHARS = 500
/** Claude model ids are short; 80 leaves room for a full provider prefix. */
const MAX_MODEL_CHARS = 80
/** The characters a Claude model id uses (e.g. "claude-sonnet-4-5", "anthropic/claude-3[1m]"). */
const MODEL_RE = /^[A-Za-z0-9._:[\]-]+$/

/** The three fields of the file, in one place so the parser, the validator and the error text cannot drift. */
const SETTINGS_KEYS = ['hubRoot', 'questionHubPath', 'model'] as const

export function defaultOfficeSettings(): OfficeSettingsFile {
  return { hubRoot: '', questionHubPath: '', model: '' }
}

/** A path field: trimmed, capped and free of NUL; anything else is the default (''). */
function parsePath(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length > MAX_PATH_CHARS || trimmed.includes('\0')) return ''
  return trimmed
}

/** A model field: trimmed, capped and only model-id characters; anything else is Claude's default (''). */
function parseModel(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length === 0) return ''
  if (trimmed.length > MAX_MODEL_CHARS || !MODEL_RE.test(trimmed)) return ''
  return trimmed
}

/** The parsed config.json. Never throws: a garbled file means "all defaults", not a broken Office. */
export function parseOfficeSettings(raw: unknown): OfficeSettingsFile {
  if (!isRecord(raw)) return defaultOfficeSettings()
  return {
    hubRoot: parsePath(raw.hubRoot),
    questionHubPath: parsePath(raw.questionHubPath),
    model: parseModel(raw.model)
  }
}

/** The file text: versioned, 2-space JSON, trailing newline (the shape the other Office files use). */
export function serializeOfficeSettings(settings: OfficeSettingsFile): string {
  return `${JSON.stringify(
    { version: 1, hubRoot: settings.hubRoot, questionHubPath: settings.questionHubPath, model: settings.model },
    null,
    2
  )}\n`
}

/** The field's rule as a plain sentence, used only in thrown messages. */
function pathProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'must be text'
  if (value.trim().length > MAX_PATH_CHARS) return `must be at most ${MAX_PATH_CHARS} characters`
  if (value.includes('\0')) return 'must not contain a NUL character'
  return null
}

function modelProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'must be text'
  const trimmed = value.trim()
  if (trimmed.length > MAX_MODEL_CHARS) return `must be at most ${MAX_MODEL_CHARS} characters`
  if (trimmed.length > 0 && !MODEL_RE.test(trimmed)) return 'may only contain letters, digits and . _ : [ ] -'
  return null
}

/**
 * The IPC guard for Settings: unlike parse, a wrong value is refused with a plain message so the renderer shows why
 * nothing was saved. Exactly the three keys keeps a typo or an old shape from silently losing a field.
 */
export function validateOfficeSettings(raw: unknown): OfficeSettingsFile {
  if (!isRecord(raw)) throw new Error('Office settings must be an object.')
  const keys = Object.keys(raw)
  const missing = SETTINGS_KEYS.filter((key) => !(key in raw))
  const extra = keys.filter((key) => !(SETTINGS_KEYS as readonly string[]).includes(key))
  if (missing.length > 0) throw new Error(`Office settings are missing: ${missing.join(', ')}.`)
  if (extra.length > 0) throw new Error(`Office settings have unknown keys: ${extra.join(', ')}.`)
  if (keys.length !== SETTINGS_KEYS.length) throw new Error('Office settings must have exactly hubRoot, questionHubPath and model.')

  const hubRoot = parsePath(raw.hubRoot)
  const questionHubPath = parsePath(raw.questionHubPath)
  const model = parseModel(raw.model)
  const hubProblem = pathProblem(raw.hubRoot)
  if (hubProblem !== null) throw new Error(`Invalid hub root: it ${hubProblem}.`)
  const questionProblem = pathProblem(raw.questionHubPath)
  if (questionProblem !== null) throw new Error(`Invalid question hub path: it ${questionProblem}.`)
  const modelFieldProblem = modelProblem(raw.model)
  if (modelFieldProblem !== null) throw new Error(`Invalid Office model: it ${modelFieldProblem}.`)

  return { hubRoot, questionHubPath, model }
}
