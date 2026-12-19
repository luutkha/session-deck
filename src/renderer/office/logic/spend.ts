// Office mode (D144): today's spend by role.
// One row per role with its share of today's spend and the hint that Economy would pay off.
// Pure renderer logic: no React, no IO.

// ---- D144: today's spend by role ----------------------------------------------------------------------------------

/** D144: the roles that do the work; every other Office role is an adviser (PM, BA, SA, DBA, custom). */
const WORKER_ROLES: readonly string[] = ['developer', 'tester']

export interface SpendRow {
  readonly role: string
  readonly label: string
  readonly costUsd: number
  /** Whole percent of today's total. */
  readonly percent: number
}

/** D144: one row per role, largest first, with its share; labels from the adviser titles when known. */
export function spendRows(
  spend: readonly { readonly role: string; readonly costUsd: number }[],
  titles: Readonly<Record<string, string>> = {}
): readonly SpendRow[] {
  const total = spend.reduce((sum, row) => sum + row.costUsd, 0)
  return spend.map((row) => ({
    role: row.role,
    label: titles[row.role] ?? (row.role === 'developer' ? 'Developers' : row.role === 'tester' ? 'Testers' : row.role.toUpperCase()),
    costUsd: row.costUsd,
    percent: total > 0 ? Math.round((row.costUsd / total) * 100) : 0
  }))
}

/** D144: suggest Economy when the advisers spent more than the developers and Testers today and it is not on yet. */
export function economySuggested(
  spend: readonly { readonly role: string; readonly costUsd: number }[],
  economyOn: boolean
): boolean {
  if (economyOn) return false
  let advisers = 0
  let workers = 0
  for (const row of spend) {
    if (WORKER_ROLES.includes(row.role)) workers += row.costUsd
    else advisers += row.costUsd
  }
  return advisers > 0 && advisers > workers
}
