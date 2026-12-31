// Office mode (D101): unit tests for the Question hub's counts, split and the state tone.

import { describe, expect, it } from 'vitest'
import { openQuestionCount, splitQuestions, stateTone } from './questions'
import { makeQuestion } from './testHelpers'

describe('openQuestionCount', () => {
  it('counts only open questions', () => {
    expect(
      openQuestionCount([
        makeQuestion({ id: 'a', status: 'open' }),
        makeQuestion({ id: 'b', status: 'answered', answer: 'Postgres' }),
        makeQuestion({ id: 'c', status: 'open' })
      ])
    ).toBe(2)
  })

  it('counts zero for an empty hub', () => {
    expect(openQuestionCount([])).toBe(0)
  })
})

describe('splitQuestions', () => {
  it('splits without reordering', () => {
    const questions = [
      makeQuestion({ id: 'open-1', status: 'open' }),
      makeQuestion({ id: 'answered-1', status: 'answered', answer: 'yes' }),
      makeQuestion({ id: 'open-2', status: 'open' })
    ]
    const split = splitQuestions(questions)
    expect(split.open.map((question) => question.id)).toEqual(['open-1', 'open-2'])
    expect(split.answered.map((question) => question.id)).toEqual(['answered-1'])
  })

  it('returns two empty lists for no questions', () => {
    expect(splitQuestions([])).toEqual({ open: [], answered: [] })
  })
})

describe('stateTone', () => {
  it('maps each state word to its tone', () => {
    expect(stateTone('working')).toBe('busy')
    expect(stateTone('needs input')).toBe('warn')
    expect(stateTone('idle')).toBe('ok')
    expect(stateTone('sleeping')).toBe('muted')
    expect(stateTone('closed')).toBe('muted')
    expect(stateTone('stopped')).toBe('muted')
  })

  it('ignores case and surrounding blanks', () => {
    expect(stateTone('  Working ')).toBe('busy')
    expect(stateTone('NEEDS INPUT')).toBe('warn')
  })

  it('treats an unknown word as muted', () => {
    expect(stateTone('starting')).toBe('muted')
    expect(stateTone('')).toBe('muted')
  })
})
