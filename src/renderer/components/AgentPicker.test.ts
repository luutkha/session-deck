import { describe, expect, it } from 'vitest'
import { AGENT_OPTIONS, JARVIS_AGENT_OPTIONS } from './AgentPicker'

describe('AGENT_OPTIONS (D81)', () => {
  it('offers Claude Code, OpenCode and Cursor', () => {
    expect(AGENT_OPTIONS).toEqual([
      { value: 'claude', label: 'Claude Code' },
      { value: 'opencode', label: 'OpenCode' },
      { value: 'cursor', label: 'Cursor' }
    ])
  })
})

describe('JARVIS_AGENT_OPTIONS', () => {
  it('offers Claude Code, OpenCode and Cursor for Jarvis too', () => {
    expect(JARVIS_AGENT_OPTIONS).toEqual([
      { value: 'claude', label: 'Claude Code' },
      { value: 'opencode', label: 'OpenCode' },
      { value: 'cursor', label: 'Cursor' }
    ])
  })
})
