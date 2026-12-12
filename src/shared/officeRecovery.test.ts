import { describe, expect, it } from 'vitest'
import { OFFICE_RECOVERY_KEYS, officeRecoveryProblem, parseOfficeRecovery, recoveryOn, withRecovery } from './officeRecovery'

describe('officeRecovery (D143)', () => {
  it('is on unless a switch is turned off', () => {
    for (const key of OFFICE_RECOVERY_KEYS) {
      expect(recoveryOn(undefined, key)).toBe(true)
      expect(recoveryOn({}, key)).toBe(true)
      expect(recoveryOn({ [key]: false }, key)).toBe(false)
    }
  })

  it('sets one switch without changing the input', () => {
    const before = { hangCheck: false }
    const after = withRecovery(before, 'retryApiErrors', false)
    expect(after).toEqual({ hangCheck: false, retryApiErrors: false })
    expect(before).toEqual({ hangCheck: false })
  })

  it('reads only known true/false switches', () => {
    expect(parseOfficeRecovery({ hangCheck: false, quietPmRound: 'no', other: true })).toEqual({ hangCheck: false })
    expect(parseOfficeRecovery(null)).toEqual({})
    expect(parseOfficeRecovery([true])).toEqual({})
  })

  it('refuses a bad saved value', () => {
    expect(officeRecoveryProblem(undefined)).toBeNull()
    expect(officeRecoveryProblem({ hangCheck: true })).toBeNull()
    expect(officeRecoveryProblem('on')).toMatch(/must be an object/)
    expect(officeRecoveryProblem({ nope: true })).toMatch(/Unknown Auto recovery switch "nope"/)
    expect(officeRecoveryProblem({ hangCheck: 1 })).toMatch(/must be true or false/)
  })
})
