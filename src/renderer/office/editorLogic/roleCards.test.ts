// Office Setup screen: the Team grid (D103): one card per role, with its kind, state and override flag.

import { describe, expect, it } from 'vitest'
import { roleCards } from './roleCards'
import { makeCustomRole, makeSettings } from './testHelpers'

describe('roleCards', () => {
  it('describes each role with its kind, state and override flag', () => {
    const settings = makeSettings({
      customRoles: [makeCustomRole('custom-qa', { title: 'QA', summary: 'Owns the test plan.' })],
      templates: { sa: { title: 'Architect' } },
      workflow: { intake: [], testBeforeDone: false, disabledRoles: ['dba'], routing: [], reviewer: '', approvePlan: false, reviewBeforeLand: false }
    })
    const cards = roleCards(settings)
    const byRole = new Map(cards.map((card) => [card.role, card]))

    expect(byRole.get('techlead')).toMatchObject({ kind: 'fixed', enabled: true, overridden: false })
    expect(byRole.get('ba')).toMatchObject({ kind: 'optional', enabled: true })
    expect(byRole.get('dba')).toMatchObject({ kind: 'optional', enabled: false })
    expect(byRole.get('tester')).toMatchObject({ kind: 'optional', enabled: true })
    expect(byRole.get('sa')).toMatchObject({ title: 'Architect', overridden: true })
    expect(byRole.get('custom-qa')).toMatchObject({
      kind: 'custom',
      title: 'QA',
      summary: 'Owns the test plan.',
      enabled: true,
      overridden: false
    })
    expect(byRole.get('developer')).toMatchObject({ kind: 'developer', enabled: true })
  })

  it('puts the custom roles between the built-in advisers and the Developer', () => {
    const settings = makeSettings({
      customRoles: [makeCustomRole('custom-qa', { title: 'QA' }), makeCustomRole('custom-ops', { title: 'Ops' })]
    })
    expect(roleCards(settings).map((card) => card.role)).toEqual([
      'pm',
      'techlead',
      'ba',
      'sa',
      'dba',
      'tester',
      'custom-qa',
      'custom-ops',
      'developer'
    ])
  })
})
