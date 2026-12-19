import { describe, expect, it } from 'vitest'
import { assertPromptTyped, isQueuedSend, isTrustRefusal, isUnreadableAnswer } from './errors'

const REFUSAL =
  '"Tech Lead" is asking whether to trust its folder. Nothing was typed. Ask the user, then answer with press_keys (Enter = the highlighted option), and send the prompt again.'

describe('assertPromptTyped', () => {
  it("throws Jarvis's refusal text when Claude asks about folder trust", () => {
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

describe('isTrustRefusal', () => {
  it('detects the folder-trust refusal substring', () => {
    expect(isTrustRefusal(REFUSAL)).toBe(true)
    expect(isTrustRefusal('Sent to "PM"; it started working.')).toBe(false)
  })
})

describe('D119 ask/answer result texts', () => {
  it('detects a queued send (the prompt was not typed now)', () => {
    expect(isQueuedSend('Queued for "Tech Lead" (position 1); it is typed in when the current turn finishes.')).toBe(true)
    expect(isQueuedSend('Queued as number 2 for "Tech Lead".')).toBe(true)
    expect(isQueuedSend('Sent to "Tech Lead"; it started working.')).toBe(false)
  })

  it('detects get_last_answer texts that are not an answer', () => {
    expect(isUnreadableAnswer('No saved conversation to read; "X" is idle. Its screen:')).toBe(true)
    expect(isUnreadableAnswer('The last prompt has no reply yet; "X" is working.')).toBe(true)
    expect(isUnreadableAnswer('Last reply of "X":\nAdvice')).toBe(false)
  })
})
