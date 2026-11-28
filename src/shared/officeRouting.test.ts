import { describe, expect, it } from 'vitest'
import { classifyQuestion, nextAsk, routeQuestion, type QuestionTopic } from './officeRouting'
import { OFFICE_ROLES } from './officeTypes'

describe('classifyQuestion', () => {
  it('recognises database questions', () => {
    expect(classifyQuestion('Is there an index on the orders table?')).toBe('database')
    expect(classifyQuestion('Which SQL migration adds the column?')).toBe('database')
    expect(classifyQuestion('The Postgres query is slow')).toBe('database')
  })

  it('recognises infrastructure questions case-insensitively', () => {
    expect(classifyQuestion('How do we deploy to AWS?')).toBe('infra')
    expect(classifyQuestion('DEPLOY it with Docker')).toBe('infra')
    expect(classifyQuestion('Which environment does CI/CD target?')).toBe('infra')
    expect(classifyQuestion('Is the server behind a network proxy?')).toBe('infra')
    expect(classifyQuestion('Can we use Kubernetes here?')).toBe('infra')
  })

  it('recognises requirements and process questions', () => {
    expect(classifyQuestion('Is this within scope?')).toBe('requirements')
    expect(classifyQuestion('What are the acceptance criteria?')).toBe('requirements')
    expect(classifyQuestion('Who is the stakeholder?')).toBe('requirements')
    expect(classifyQuestion('What is the priority?')).toBe('process')
    expect(classifyQuestion('Can we estimate the deadline?')).toBe('process')
  })

  it('returns other for unrelated text', () => {
    expect(classifyQuestion('')).toBe('other')
    expect(classifyQuestion('What is the name of the feature?')).toBe('other')
  })

  it('applies the documented order database, infra, requirements, process', () => {
    expect(classifyQuestion('deploy the database migration')).toBe('database')
    expect(classifyQuestion('docker requirement for the pipeline')).toBe('infra')
    expect(classifyQuestion('scope of the deadline')).toBe('requirements')
  })
})

describe('routeQuestion', () => {
  const topics: readonly QuestionTopic[] = ['infra', 'database', 'requirements', 'process', 'other']

  it('always sends a developer to the Tech Lead', () => {
    for (const topic of topics) {
      expect(routeQuestion('developer', topic), topic).toBe('techlead')
    }
  })

  it('sends each adviser topic from the Tech Lead to its owner, and the rest to the human', () => {
    expect(routeQuestion('techlead', 'infra')).toBe('sa')
    expect(routeQuestion('techlead', 'database')).toBe('dba')
    expect(routeQuestion('techlead', 'requirements')).toBe('ba')
    expect(routeQuestion('techlead', 'process')).toBe('human')
    expect(routeQuestion('techlead', 'other')).toBe('human')
  })

  it('sends every question from an adviser to the Tech Lead', () => {
    for (const from of ['ba', 'sa', 'dba'] as const) {
      for (const topic of topics) {
        expect(routeQuestion(from, topic), `${from}/${topic}`).toBe('techlead')
      }
    }
  })

  it('never routes a role to itself in the table', () => {
    for (const from of OFFICE_ROLES) {
      for (const topic of topics) {
        const to = routeQuestion(from, topic)
        if (to !== 'human') expect(to).not.toBe(from)
      }
    }
  })
})

describe('nextAsk', () => {
  it('returns the routed role while it has not been asked', () => {
    expect(nextAsk('techlead', 'infra', [])).toBe('sa')
    expect(nextAsk('techlead', 'database', ['ba'])).toBe('dba')
    expect(nextAsk('developer', 'other', [])).toBe('techlead')
  })

  it('falls through to the human when the routed role already had its chance', () => {
    expect(nextAsk('techlead', 'infra', ['sa'])).toBe('human')
    expect(nextAsk('techlead', 'requirements', ['ba', 'sa'])).toBe('human')
    expect(nextAsk('developer', 'other', ['techlead'])).toBe('human')
  })

  it('keeps returning human once the question belongs to the human', () => {
    expect(nextAsk('techlead', 'process', ['sa', 'dba', 'ba'])).toBe('human')
    expect(nextAsk('ba', 'infra', ['techlead'])).toBe('human')
  })
})
