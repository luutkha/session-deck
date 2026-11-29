import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Session } from '../../shared/types'
import type { AttentionService } from '../attention'
import { resetCursorCommandCache, setCursorCommandRunnerForTests } from '../cursor/command'
import { resetOpencodeCapabilitiesForTests, setOpencodeSupportsStandaloneForTests } from '../opencode/capabilities'
import { buildOpencodeStartOptions, buildStartOptions, YOLO_FLAG } from './startOptions'

// The capability probe spawns the real `opencode --help`: tests force its result instead (v2.x supports --standalone).
beforeEach(() => setOpencodeSupportsStandaloneForTests(true))
afterEach(() => resetOpencodeCapabilitiesForTests())

// Cursor's launch pre-trusts the folder in its config dir: keep that out of the real ~/.cursor.
let cursorConfigDir = ''
beforeEach(() => {
  cursorConfigDir = mkdtempSync(join(tmpdir(), 'sd-start-options-'))
  process.env.SESSIONDECK_CURSOR_CONFIG_DIR = cursorConfigDir
})
afterEach(() => {
  delete process.env.SESSIONDECK_CURSOR_CONFIG_DIR
  rmSync(cursorConfigDir, { recursive: true, force: true })
  setCursorCommandRunnerForTests(null)
  resetCursorCommandCache()
})

const attention = {
  claudeArgs: (): string[] => ['--settings', 'x.json'],
  envFor: (): Record<string, string> => ({ SESSIONDECK_SESSION_ID: 's' }),
  opencodeEnv: (): Record<string, string> => ({ OPENCODE_CONFIG_CONTENT: '{}' }),
  workerEnv: (): Record<string, string> => ({ OPENCODE_CONFIG_CONTENT: '{"plugin":["w"]}' })
} as unknown as AttentionService

const session = (claudeArgs?: string[]): Session =>
  ({ id: 's', cwd: '.', claudeSessionId: 'c', claudeArgs } as unknown as Session)

describe('buildStartOptions yolo mode', () => {
  it('adds --dangerously-skip-permissions to every launch', () => {
    expect(buildStartOptions(session(), false, attention).claudeArgs).toEqual([YOLO_FLAG])
    expect(buildStartOptions(session(['--model', 'opus']), true, attention).claudeArgs).toEqual([YOLO_FLAG, '--model', 'opus'])
  })
  it('does not duplicate or override an explicit permission flag', () => {
    expect(buildStartOptions(session([YOLO_FLAG]), false, attention).claudeArgs).toEqual([YOLO_FLAG])
    expect(buildStartOptions(session(['--permission-mode', 'plan']), false, attention).claudeArgs).toEqual(['--permission-mode', 'plan'])
  })
})

// The everStarted argument is irrelevant on the OpenCode path (the conversation id is stored on the session).
describe('buildStartOptions opencode branch', () => {
  const ocSession = (overrides: Partial<Session>): Session =>
    ({
      id: 'deck1',
      cwd: 'C:\\proj',
      claudeSessionId: 'c',
      claudeArgs: [],
      ...overrides
    }) as unknown as Session

  it('a new session launches opencode --standalone (private server), no Claude flags ever', () => {
    const opts = buildStartOptions(ocSession({ agent: 'opencode' }), true, attention)
    expect(opts).toEqual({
      sessionId: 'deck1',
      cwd: 'C:\\proj',
      claudeArgs: [],
      internalArgs: ['--standalone'],
      command: 'opencode',
      env: { SESSIONDECK_SESSION_ID: 's', OPENCODE_CONFIG_CONTENT: '{}' },
      cols: 120,
      rows: 30
    })
  })

  it('a known conversation id resumes with --standalone -s (never --resume and never --continue)', () => {
    const opts = buildOpencodeStartOptions(ocSession({ agent: 'opencode', opencodeSessionId: 'ses_abcdef12345678' }), attention)
    expect(opts.internalArgs).toEqual(['--standalone', '-s', 'ses_abcdef12345678'])
    expect(JSON.stringify(opts.internalArgs)).not.toContain('--resume')
    expect(JSON.stringify(opts.internalArgs)).not.toContain('--continue')
  })

  it('an unknown conversation id starts a fresh opencode (--continue would pick a random conversation)', () => {
    const opts = buildOpencodeStartOptions(ocSession({ agent: 'opencode', opencodeSessionId: undefined }), attention)
    expect(opts.internalArgs).toEqual(['--standalone'])
  })

  it('older OpenCode without --standalone (v1.x) launches without it, and -s <id> stays', () => {
    setOpencodeSupportsStandaloneForTests(false)
    const fresh = buildOpencodeStartOptions(ocSession({ agent: 'opencode' }), attention)
    expect(fresh.internalArgs).toEqual([])
    const resumed = buildOpencodeStartOptions(ocSession({ agent: 'opencode', opencodeSessionId: 'ses_abcdef12345678' }), attention)
    expect(resumed.internalArgs).toEqual(['-s', 'ses_abcdef12345678'])
  })

  it('the session model travels in the config content (the TUI CLI has no --model flag)', () => {
    expect(buildOpencodeStartOptions(ocSession({ agent: 'opencode', model: 'opencode/deepseek-v4.1-flash-free' }), attention).internalArgs).toEqual(['--standalone'])
    const withModel = buildOpencodeStartOptions(ocSession({ agent: 'opencode', opencodeSessionId: 'ses_abcdef12345678', model: 'p/m' }), attention)
    expect(withModel.internalArgs).toEqual(['--standalone', '-s', 'ses_abcdef12345678'])
    expect(JSON.parse(withModel.env.OPENCODE_CONFIG_CONTENT)).toEqual({ model: 'p/m' })
    expect(buildOpencodeStartOptions(ocSession({ agent: 'opencode', model: '' }), attention).env.OPENCODE_CONFIG_CONTENT).toBe('{}')
  })

  it('D79: the stored permission policy reaches opencodeEnv; absent stays yolo', () => {
    const policies: string[] = []
    const policyAttention = {
      ...attention,
      opencodeEnv: (policy?: string): Record<string, string> => {
        policies.push(policy ?? 'undefined')
        return { OPENCODE_CONFIG_CONTENT: '{}' }
      }
    } as unknown as AttentionService

    buildOpencodeStartOptions(ocSession({ agent: 'opencode', opencodePermissions: 'ask' }), policyAttention)
    buildOpencodeStartOptions(ocSession({ agent: 'opencode' }), policyAttention)
    buildOpencodeStartOptions(ocSession({ agent: 'opencode', opencodePermissions: 'yolo' }), policyAttention)

    expect(policies).toEqual(['ask', 'yolo', 'yolo'])
  })

  it('merges extra config keys for Jarvis on OpenCode (D54), next to the model', () => {
    const opts = buildOpencodeStartOptions(ocSession({ agent: 'opencode', model: 'p/m' }), attention, { mcp: { sessiondeck: { type: 'remote' } }, instructions: ['C:/j/p.md'] })
    expect(JSON.parse(opts.env.OPENCODE_CONFIG_CONTENT)).toEqual({ model: 'p/m', mcp: { sessiondeck: { type: 'remote' } }, instructions: ['C:/j/p.md'] })
  })

  it('user claudeArgs are validated but NEVER forwarded to opencode (they are Claude flags)', () => {
    const opts = buildOpencodeStartOptions(ocSession({ agent: 'opencode', claudeArgs: ['--continue'] }), attention)
    expect(opts.claudeArgs).toEqual([])
    expect(opts.internalArgs).toEqual(['--standalone'])
    expect(buildStartOptions(ocSession({ agent: 'opencode', claudeArgs: ['--continue'] }), false, attention).claudeArgs).toEqual([])
  })

  it('a claude session still produces the byte-for-byte claude launch', () => {
    const opts = buildStartOptions(ocSession({ claudeSessionId: '556f1ce0-0000-0000-0000-000000000000' }), false, attention)
    expect(opts.claudeArgs).toEqual(['--dangerously-skip-permissions'])
    expect(opts.internalArgs).toEqual(['--settings', 'x.json', '--session-id', '556f1ce0-0000-0000-0000-000000000000'])
    expect(opts.env).toEqual({ SESSIONDECK_SESSION_ID: 's', OPENCODE_CONFIG_CONTENT: '{"plugin":["w"]}' })
    expect(opts.command).toBeUndefined()
  })

  it('absent agent (old sessions) stays claude', () => {
    const opts = buildStartOptions(ocSession({}), true, attention)
    expect(opts.internalArgs).toEqual(['--settings', 'x.json', '--resume', 'c'])
    expect(opts.internalArgs).not.toContain('./resume.c')
  })
})

describe('buildStartOptions cursor branch (D107)', () => {
  const cursorSession = (overrides: Partial<Session> = {}): Session =>
    ({ id: 'cur1', cwd: 'C:\\proj', agent: 'cursor', claudeArgs: [], ...overrides }) as unknown as Session

  beforeEach(() => setCursorCommandRunnerForTests((command) => command === 'cursor-agent'))

  it('appends the Office cursor arguments after the model and before --resume', () => {
    const opts = buildStartOptions(cursorSession({ cursorChatId: 'abcdefgh-1234' }), true, attention, 'powershell', undefined, {
      cursorArgs: ['--approve-mcps', '--model', 'gpt-5']
    })

    expect(opts.internalArgs).toEqual(['--yolo', '--trust', '--approve-mcps', '--model', 'gpt-5', '--resume', 'abcdefgh-1234'])
    expect(opts.claudeArgs).toEqual([])
  })

  it('keeps the plain Cursor launch when a session has no cursor arguments', () => {
    expect(buildStartOptions(cursorSession(), false, attention).internalArgs).toEqual(['--yolo', '--trust'])
    expect(buildStartOptions(cursorSession(), false, attention, 'powershell', undefined, {}).internalArgs).toEqual([
      '--yolo',
      '--trust'
    ])
  })
})

