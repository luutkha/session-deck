import { describe, expect, it } from 'vitest'
import { AGENT_ERROR_REASON_MAX, transientAgentError } from './agentErrors'

describe('transientAgentError (D143)', () => {
  it('reads Claude Code API failures', () => {
    expect(transientAgentError('  ⎿  API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}', 'claude')).toContain(
      'API Error: 529'
    )
    expect(transientAgentError('API Error: 500 {"type":"error","error":{"type":"api_error"}}', 'claude')).not.toBeNull()
    expect(transientAgentError('API Error (Request timed out.)', 'claude')).not.toBeNull()
    expect(transientAgentError('API Error: Connection error.', 'claude')).not.toBeNull()
  })

  it('ignores ordinary output and leaves usage limits to their own path', () => {
    expect(transientAgentError('Fixed the error handler in api.ts', 'claude')).toBeNull()
    expect(transientAgentError('return res.status(500).json({ error })', 'claude')).toBeNull()
    expect(transientAgentError('API Error: 429 Claude usage limit reached. Your limit will reset at 5pm', 'claude')).toBeNull()
    expect(transientAgentError('', 'claude')).toBeNull()
  })

  it('reads OpenCode provider failures but not its rate or plan limits', () => {
    expect(transientAgentError('AI_APICallError: Service Unavailable', 'opencode')).not.toBeNull()
    expect(transientAgentError('Error: 503 Service Unavailable', 'opencode')).not.toBeNull()
    expect(transientAgentError('fetch failed', 'opencode')).not.toBeNull()
    expect(transientAgentError('Rate limit exceeded, try again later', 'opencode')).toBeNull()
    expect(transientAgentError('wrote src/overload.ts', 'opencode')).toBeNull()
  })

  it('keeps the reason short and on one line', () => {
    const reason = transientAgentError(`API Error: 529 ${'x'.repeat(500)}`, 'claude')
    expect(reason?.length).toBe(AGENT_ERROR_REASON_MAX)
  })
})
