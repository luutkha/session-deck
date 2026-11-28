import { describe, expect, it } from 'vitest'
import { assertPromptTyped } from './officeWiringLogic'

const REFUSAL =
  '"Tech Lead" is asking whether to trust its folder. Nothing was typed. Ask the user, then answer with press_keys (Enter = the highlighted option), and send the prompt again.'

describe('assertPromptTyped', () => {
  it('throws Jarvis\'s refusal text when Claude asks about folder trust', () => {
    expect(() => assertPromptTyped('Tech Lead', REFUSAL)).toThrow(/asking whether to trust its folder/)
    expect(() => assertPromptTyped('Tech Lead', REFUSAL)).toThrow(/"Tech Lead" is asking whether to trust its folder/)
  })

  it('matches the refusal case-insensitively', () => {
    expect(() => assertPromptTyped('Tech Lead', '"Tech Lead" is ASKING WHETHER TO TRUST its folder.')).toThrow()
  })

  it('passes a normal send result', () => {
    expect(() => assertPromptTyped('Tech Lead', 'Sent to "Tech Lead"; it started working.')).not.toThrow()
    expect(() => assertPromptTyped('Tech Lead', '')).not.toThrow()
  })
})
