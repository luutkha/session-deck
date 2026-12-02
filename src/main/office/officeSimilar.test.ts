import { describe, expect, it } from 'vitest'
import { similarTasks, similarTasksSection, type SimilarTask } from './officeSimilar'

const task = {
  id: 't1',
  title: 'Fix login error',
  description: 'The login page crashes after a wrong password.'
}

const past = [
  {
    id: 'p1',
    title: 'Login page error',
    description: 'Fix the login crash.',
    status: 'done' as const,
    reportSummary: 'Rewrote the login error handling.'
  },
  {
    id: 'p2',
    title: 'Deploy pipeline',
    description: 'Speed up the build.',
    status: 'done' as const
  },
  {
    id: 'p3',
    title: 'Login page error again',
    description: 'Same crash.',
    status: 'in-progress' as const,
    reportSummary: 'Not finished.'
  },
  {
    id: 't1',
    title: 'Fix login error',
    description: 'The login page crashes after a wrong password.',
    status: 'done' as const
  }
]

describe('similarTasks', () => {
  it('keeps only similar finished tasks, never itself', () => {
    const result = similarTasks(task, past)
    expect(result.map((item) => item.id)).toEqual(['p1'])
    expect(result[0].score).toBeGreaterThanOrEqual(0.12)
  })

  it('ranks the closest task first and honours the limit', () => {
    const many = [
      { id: 'a', title: 'Login error', description: 'login', status: 'done' as const },
      { id: 'b', title: 'Login page', description: 'crash', status: 'done' as const },
      { id: 'c', title: 'Login page crashes', description: 'wrong password', status: 'done' as const }
    ]
    expect(similarTasks(task, many, 2).map((item) => item.id)).toEqual(['c', 'a'])
    expect(similarTasks(task, many, 10)).toHaveLength(3)
  })

  it('ignores stopwords and short words', () => {
    const other = { id: 'x', title: 'This that with the of it', description: '', status: 'done' as const }
    expect(similarTasks(task, [other])).toEqual([])
  })

  it('drops a task below the score floor', () => {
    const weak = {
      id: 'w',
      title: 'login alpha beta gamma delta epsilon zeta iota kappa',
      description: '',
      status: 'done' as const
    }
    // One shared word out of a large union scores under 0.12.
    expect(similarTasks({ id: 't2', title: 'Login', description: '' }, [weak])).toEqual([])
  })
})

describe('similarTasksSection', () => {
  it('is empty for no tasks', () => {
    expect(similarTasksSection([])).toBe('')
  })

  it('lists id, title and the clipped report summary', () => {
    const list: readonly SimilarTask[] = [
      { id: 'p1', title: 'Login page error', reportSummary: 'x'.repeat(250), score: 0.5 },
      { id: 'p2', title: 'Deploy pipeline', score: 0.2 }
    ]
    const section = similarTasksSection(list)
    const lines = section.split('\n')
    expect(lines[0]).toBe('Similar finished tasks (read their reports with office_get_task):')
    expect(lines[1]).toBe(`- p1 Login page error: ${'x'.repeat(200)}`)
    expect(lines[2]).toBe('- p2 Deploy pipeline')
  })
})
