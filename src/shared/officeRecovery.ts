// D143: Office auto recovery. Each switch is on unless the person turned it off (absent = on), so an older settings
// file gets the new behaviour. Main and the renderer read the same helpers.

export const OFFICE_RECOVERY_KEYS = [
  'autoContinueAfterRestart',
  'retryApiErrors',
  'hangCheck',
  'quietPmRound',
  'autoFreshAdvisers',
  // D144
  'resumeDayBudget',
  'opencodeWindow',
  'questionReminders'
] as const

export type OfficeRecoveryKey = (typeof OFFICE_RECOVERY_KEYS)[number]

/** D143: the Auto recovery switches; a missing key is on. */
export type OfficeRecoverySettings = Readonly<Partial<Record<OfficeRecoveryKey, boolean>>>

export function isOfficeRecoveryKey(value: string): value is OfficeRecoveryKey {
  return (OFFICE_RECOVERY_KEYS as readonly string[]).includes(value)
}

/** D143: whether one Auto recovery switch is on (absent = on). */
export function recoveryOn(recovery: OfficeRecoverySettings | undefined, key: OfficeRecoveryKey): boolean {
  return recovery?.[key] !== false
}

/** D143: the settings value with one switch set; a new object, the input is never changed. */
export function withRecovery(
  recovery: OfficeRecoverySettings | undefined,
  key: OfficeRecoveryKey,
  on: boolean
): OfficeRecoverySettings {
  return { ...(recovery ?? {}), [key]: on }
}

/** D143: keeps only known keys with a true/false value; anything else is dropped (absent = on). */
export function parseOfficeRecovery(raw: unknown): OfficeRecoverySettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Partial<Record<OfficeRecoveryKey, boolean>> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isOfficeRecoveryKey(key) && typeof value === 'boolean') out[key] = value
  }
  return out
}

/** D143: a saved value must be an object of known switches, each true or false; null if fine, else the problem. */
export function officeRecoveryProblem(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'Auto recovery settings must be an object.'
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isOfficeRecoveryKey(key)) return `Unknown Auto recovery switch "${key}".`
    if (typeof value !== 'boolean') return `Auto recovery "${key}" must be true or false.`
  }
  return null
}
