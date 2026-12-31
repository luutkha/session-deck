// Office mode (D102, D106): the developer lookup and the developers.json file rules.

import { isRecord } from '../../../shared/guards'
import type { OfficeDeveloperAgent, OfficeDeveloperConfig } from '../../../shared/officeTypes'
import { OFFICE_DEVELOPER_AGENTS } from '../../../shared/officeTypes'
import type { OfficeDeveloperInfo } from '../officeContract'
import { DEV_INSTRUCTIONS_MAX, parseDeveloperAgent, parseDeveloperConfig } from '../officeConfigFile'

/**
 * The developer lookup the Tech Lead's tools use: exact id wins (it is unambiguous), then an exact name, then a unique
 * substring. Two matches are refused rather than guessing which developer to type into.
 */
export function findDeveloper(developers: readonly OfficeDeveloperInfo[], nameOrId: string): OfficeDeveloperInfo | undefined {
  const wanted = nameOrId.trim()
  if (wanted === '') return undefined
  const byId = developers.find((developer) => developer.sessionId === wanted)
  if (byId !== undefined) return byId
  const lower = wanted.toLowerCase()
  const exact = developers.filter((developer) => developer.name.trim().toLowerCase() === lower)
  if (exact.length === 1) return exact[0]
  if (exact.length > 1) return undefined
  const partial = developers.filter((developer) => developer.name.toLowerCase().includes(lower))
  return partial.length === 1 ? partial[0] : undefined
}

// ---- D102: developers.json -------------------------------------------------------------------------------------

/** A session id used as a key: the store's ids, capped so one broken entry cannot bloat the file. */
const DEVELOPER_SESSION_ID_MAX = 100

/** Office model ids use the same characters as officeConfigFile (which does not export it); D107 adds '=' for Cursor. */
const DEVELOPER_MODEL_RE = /^[A-Za-z0-9._:/[\]=\-]+$/
const DEVELOPER_MODEL_MAX = 80

/**
 * The parsed <userData>/office/developers.json (`{ version: 1, developers: { [sessionId]: config } }`). Broken entries
 * are dropped one by one: a hand-edited file must not stop any developer from starting.
 */
export function parseDevelopersFile(raw: unknown): ReadonlyMap<string, OfficeDeveloperConfig> {
  const developers = new Map<string, OfficeDeveloperConfig>()
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.developers)) return developers
  for (const [key, value] of Object.entries(raw.developers)) {
    const sessionId = key.trim()
    if (sessionId.length === 0 || sessionId.length > DEVELOPER_SESSION_ID_MAX || !isRecord(value)) continue
    const config = parseDeveloperConfig(value)
    // An override that overrides nothing is the same as none: dropping it keeps the card from showing an empty form.
    if (config.model === '' && config.extraInstructions === '') continue
    developers.set(sessionId, config)
  }
  return developers
}

/** The file text: versioned, 2-space JSON, trailing newline (the shape of every Office file). */
export function serializeDevelopersFile(developers: ReadonlyMap<string, OfficeDeveloperConfig>): string {
  const record: Record<string, OfficeDeveloperConfig> = {}
  for (const [sessionId, config] of developers) record[sessionId] = config
  return `${JSON.stringify({ version: 1, developers: record }, null, 2)}\n`
}

/**
 * D106: the agent an IPC call asks for; absent means "the Developer settings' agent", anything else must be a known
 * agent (a typo would otherwise start the developer on the wrong one without a word).
 */
export function asDeveloperAgent(raw: unknown): OfficeDeveloperAgent | undefined {
  if (raw === null || raw === undefined) return undefined
  const agent = parseDeveloperAgent(raw)
  if (agent !== undefined) return agent
  throw new Error(
    `Invalid developer agent: must be one of ${OFFICE_DEVELOPER_AGENTS.map((item) => `"${item}"`).join(', ')}.`
  )
}

/**
 * The IPC guard for one developer's settings (D102): the same rules as officeConfigFile's Developer section, but a
 * wrong value is refused with a plain message instead of being quietly reset to the default.
 */
export function validateDeveloperConfig(raw: unknown): OfficeDeveloperConfig {
  if (!isRecord(raw)) throw new Error('Developer settings must be an object.')
  if (typeof raw.model !== 'string') throw new Error('Invalid developer model: must be text.')
  const model = raw.model.trim()
  if (model.length > DEVELOPER_MODEL_MAX) {
    throw new Error(`Invalid developer model: must be at most ${DEVELOPER_MODEL_MAX} characters.`)
  }
  if (model.length > 0 && !DEVELOPER_MODEL_RE.test(model)) {
    throw new Error('Invalid developer model: may only contain letters, digits and . _ : / [ ] = -')
  }
  if (typeof raw.extraInstructions !== 'string') {
    throw new Error(`Developer instructions must be text of at most ${DEV_INSTRUCTIONS_MAX} characters.`)
  }
  if (raw.extraInstructions.length > DEV_INSTRUCTIONS_MAX) {
    throw new Error(`Developer instructions must be text of at most ${DEV_INSTRUCTIONS_MAX} characters.`)
  }
  // D106: an optional agent; a bad one would start the developer somewhere it cannot run.
  asDeveloperAgent(raw.agent)
  return parseDeveloperConfig(raw)
}
