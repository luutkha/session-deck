// Office mode (D105, D107): unit tests for the pause, priority and agent labels and the templates.

import { describe, expect, it } from 'vitest'
import { PRIORITY_LABELS, developerAgentBadgeLabel, pausedLabel, priorityLabel, toPriority } from './labels'
import { applyTemplate } from './templates'

describe('developerAgentBadgeLabel', () => {
  it('D107: badges a non-Claude agent with its label and leaves Claude plain', () => {
    expect(developerAgentBadgeLabel(undefined)).toBeNull()
    expect(developerAgentBadgeLabel('claude')).toBeNull()
    expect(developerAgentBadgeLabel('opencode')).toBe('OpenCode')
    expect(developerAgentBadgeLabel('cursor')).toBe('Cursor')
  })

  it('D108: adviser cards reuse the same label, so a Claude adviser shows no badge', () => {
    expect(developerAgentBadgeLabel('claude')).toBeNull()
    expect(developerAgentBadgeLabel('opencode')).toBe('OpenCode')
    expect(developerAgentBadgeLabel('cursor')).toBe('Cursor')
  })
})

describe('D105: priority helpers and templates', () => {
  it('labels 1..3 and hides 0', () => {
    expect(PRIORITY_LABELS[3]).toBe('High')
    expect(priorityLabel(undefined)).toBeNull()
    expect(priorityLabel(0)).toBeNull()
    expect(priorityLabel(1)).toBe('Low')
    expect(priorityLabel(2)).toBe('Normal')
    expect(priorityLabel(3)).toBe('High')
  })

  it('reads a select value as a priority without trusting the text', () => {
    expect(toPriority('0')).toBe(0)
    expect(toPriority('1')).toBe(1)
    expect(toPriority('2')).toBe(2)
    expect(toPriority('3')).toBe(3)
    expect(toPriority('7')).toBe(0)
    expect(toPriority('high')).toBe(0)
  })

  it('uses the stored pause reason for the badge', () => {
    expect(pausedLabel({ reason: 'restart', at: 1 })).toBe('Paused: app restart')
    expect(pausedLabel({ reason: 'quota', at: 1 })).toBe('Paused: quota limit')
    expect(pausedLabel({ reason: 'budget', at: 1 })).toBe('Paused: budget reached')
  })

  it('fills the form from a template', () => {
    expect(
      applyTemplate(
        {
          id: 't-1',
          title: 'Add dark mode',
          description: 'Toggle the theme.',
          repoId: 'r1',
          priority: 3
        },
        ['r1', 'r2']
      )
    ).toEqual({ title: 'Add dark mode', description: 'Toggle the theme.', repoId: 'r1', priority: 3 })
  })

  it('drops a template repo that is gone and defaults the priority to none', () => {
    expect(
      applyTemplate({ id: 't-2', title: 'Old', description: '', repoId: 'missing' }, ['r1'])
    ).toEqual({ title: 'Old', description: '', repoId: null, priority: 0 })
  })
})
