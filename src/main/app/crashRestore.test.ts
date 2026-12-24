import { describe, expect, it, vi } from 'vitest'
import type { Session } from '../../shared/types'
import { buildCrashReport, createCrashRestore, parseRunMarker, type CrashRestoreDeps } from './crashRestore'
import { RESUME_STAGGER_MS } from './launchResume'

const session = (id: string, name: string, closed = false): Session =>
  ({ id, name, cwd: '/x', createdAt: 0, ...(closed ? { closedAt: 5 } : {}) }) as unknown as Session

const MARKER = { version: 1 as const, startedAt: 1000, pid: 42 }

describe('parseRunMarker (D123 #22)', () => {
  it('reads a valid marker and refuses anything else', () => {
    expect(parseRunMarker(JSON.stringify(MARKER))).toEqual(MARKER)
    expect(parseRunMarker('{"version":2,"startedAt":1,"pid":1}')).toBeNull()
    expect(parseRunMarker('{"version":1,"startedAt":"x","pid":1}')).toBeNull()
    expect(parseRunMarker('not json')).toBeNull()
  })
})

describe('buildCrashReport', () => {
  const sessions = [session('a', 'Alpha'), session('b', 'Beta'), session('c', 'Closed one', true)]

  it('is null without a marker (a clean quit or a first start)', () => {
    expect(buildCrashReport(null, ['a'], sessions, true)).toBeNull()
  })

  it('lists the saved sessions that still exist and are open, in the saved order', () => {
    expect(buildCrashReport(MARKER, ['b', 'gone', 'c', 'a'], sessions, false)).toEqual({
      startedAt: 1000,
      sessions: [{ id: 'b', name: 'Beta' }, { id: 'a', name: 'Alpha' }],
      restarted: false
    })
  })

  it('is null when nothing that was running is left', () => {
    expect(buildCrashReport(MARKER, ['c', 'gone'], sessions, false)).toBeNull()
  })
})

function harness(markerText: string | null) {
  const files: { marker: string | null } = { marker: markerText }
  const timers: { cb: () => void; ms: number }[] = []
  const resumed: string[] = []
  const deps: CrashRestoreDeps = {
    readMarker: async () => {
      if (files.marker === null) throw new Error('ENOENT')
      return files.marker
    },
    writeMarker: async (text) => { files.marker = text },
    removeMarker: async () => { files.marker = null },
    now: () => 2000,
    pid: 7,
    resume: (id) => { resumed.push(id); return true },
    setTimeout: (cb, ms) => { timers.push({ cb, ms }); return 0 as unknown as ReturnType<typeof setTimeout> },
    onError: vi.fn()
  }
  return { deps, files, timers, resumed }
}

describe('createCrashRestore', () => {
  const sessions = [session('a', 'Alpha'), session('b', 'Beta')]

  it('after a clean quit there is no report, and this run writes its own marker', async () => {
    const h = harness(null)
    const crash = createCrashRestore(h.deps)
    await crash.begin(['a'], sessions, false)
    expect(crash.report()).toBeNull()
    expect(parseRunMarker(h.files.marker ?? '')).toEqual({ version: 1, startedAt: 2000, pid: 7 })
    await crash.end()
    expect(h.files.marker).toBeNull()
  })

  it('a marker left behind gives a report; Restore starts each session, staggered, and clears it', async () => {
    const h = harness(JSON.stringify(MARKER))
    const crash = createCrashRestore(h.deps)
    await crash.begin(['a', 'b'], sessions, false)
    expect(crash.report()?.sessions.map((s) => s.id)).toEqual(['a', 'b'])
    expect(crash.restore()).toBe(2)
    expect(h.timers.map((t) => t.ms)).toEqual([0, RESUME_STAGGER_MS])
    h.timers.forEach((t) => t.cb())
    expect(h.resumed).toEqual(['a', 'b'])
    expect(crash.report()).toBeNull()
    expect(crash.restore()).toBe(0)
  })

  it('when Resume on launch already restarted them, Restore starts nothing and Dismiss hides it', async () => {
    const h = harness(JSON.stringify(MARKER))
    const crash = createCrashRestore(h.deps)
    await crash.begin(['a'], sessions, true)
    expect(crash.report()?.restarted).toBe(true)
    crash.dismiss()
    expect(crash.report()).toBeNull()
    expect(crash.restore()).toBe(0)
    expect(h.timers).toEqual([])
  })
})
