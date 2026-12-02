// Office mode (D120): pure helpers for the drawer's activity section. No React, no IO: the totals and labels are
// unit-tested once, so the drawer only lays them out.

import type { OfficeActivityEntry } from '../../shared/officeTypes'

/** D120: what each activity kind is called in the drawer. */
export const ACTIVITY_KIND_LABELS: Readonly<Record<OfficeActivityEntry['kind'], string>> = {
  tool: 'Tool',
  prompt: 'Prompt',
  answer: 'Answer',
  flow: 'Office',
  turn: 'Turn'
}

/** D120: the sum of the turn costs an activity log holds; unusable costs count as 0. */
export function activityCostTotal(entries: readonly OfficeActivityEntry[]): number {
  let total = 0
  for (const entry of entries) {
    if (entry.kind !== 'turn') continue
    const cost = entry.costUsd
    if (cost === undefined || !Number.isFinite(cost) || cost < 0) continue
    total += cost
  }
  return total
}
