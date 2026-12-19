// Office Setup screen: the Team grid (D103): one card per role, already resolved for the component (title, kind,
// state and the override flag), so the grid never looks a role up itself.

import type { OfficeDeveloperAgent, OfficeRole, OfficeSettingsFile } from '../../../shared/officeTypes'
import { isCustomRole } from '../../../shared/officeTypes'
import { advisorAgent } from './agents'
import { effectiveTemplate } from './templates'

/** How a role card is presented: the fixed Tech Lead, a built-in adviser, the person's own adviser, or the Developer. */
export type OfficeRoleCardKind = 'fixed' | 'optional' | 'custom' | 'developer'

/** One card of the Team grid, ready to render (no lookups left to the component). */
export interface OfficeRoleCard {
  readonly role: OfficeRole
  readonly title: string
  readonly summary: string
  readonly kind: OfficeRoleCardKind
  /** false only for a built-in adviser switched off in the workflow; the Tech Lead and Developers are always on. */
  readonly enabled: boolean
  /** true when this built-in role stores an override (the card shows "Edited"). */
  readonly overridden: boolean
  /** D108: the agent of an adviser card; absent for the Developer (it has its own settings). */
  readonly agent?: OfficeDeveloperAgent
}

/**
 * D103: the Team grid, in display order: PM, Tech Lead, built-in advisers (BA, SA, DBA, Tester), custom advisers, then
 * the Developer (it is a card like the rest, but edited with the developer settings).
 */
export function roleCards(settings: OfficeSettingsFile): readonly OfficeRoleCard[] {
  const order: readonly OfficeRole[] = [
    'pm',
    'techlead',
    'ba',
    'sa',
    'dba',
    'tester',
    ...settings.customRoles.map((role) => role.id),
    'developer'
  ]
  return order.map((role): OfficeRoleCard => {
    const template = effectiveTemplate(settings, role)
    const custom = isCustomRole(role)
    const kind: OfficeRoleCardKind =
      role === 'developer' ? 'developer' : role === 'techlead' || role === 'pm' ? 'fixed' : custom ? 'custom' : 'optional'
    // Only the four optional built-ins can be off; PM/Tech Lead, custom advisers and the Developer always run.
    const enabled =
      role === 'ba' || role === 'sa' || role === 'dba' || role === 'tester'
        ? !settings.workflow.disabledRoles.includes(role)
        : true
    // D108: the Developer card shows its own agent in the Developer settings, not here.
    const agent = role === 'developer' ? undefined : advisorAgent(settings, role)
    return {
      role,
      title: template.title,
      summary: template.summary,
      kind,
      enabled,
      overridden: !isCustomRole(role) && settings.templates[role] !== undefined,
      ...(agent !== undefined ? { agent } : {})
    }
  })
}
