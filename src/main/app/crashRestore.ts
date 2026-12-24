// D123 (#22): after a crash, say what was running and offer to restore it. A run marker is written at start and
// removed at the very end of a clean quit; a marker found at the next start means that run ended some other way (a
// crash, a kill, a power loss or an OS logout). The sessions it was running come from the resume-on-launch list (D50,
// kept current on every run change, so a crash keeps it). With Resume on launch on, they were already started again
// and the notice only says so; with it off, the notice offers Restore.
import type { CrashReport, Id, Session } from '../../shared/types'
import { isRecord } from '../../shared/guards'
import { RESUME_STAGGER_MS } from './launchResume'

export const RUN_MARKER_FILE = 'run-marker.json'

type Timer = ReturnType<typeof setTimeout>

export interface RunMarker {
  readonly version: 1
  readonly startedAt: number
  readonly pid: number
}

export function parseRunMarker(text: string): RunMarker | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed) || parsed.version !== 1) return null
    const { startedAt, pid } = parsed
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || typeof pid !== 'number') return null
    return { version: 1, startedAt, pid }
  } catch {
    return null
  }
}

/**
 * The report for a previous run that did not quit cleanly, or null: no marker (a clean quit or a first start), or
 * nothing of it still exists open to restore. Order follows the saved list.
 */
export function buildCrashReport(
  marker: RunMarker | null,
  savedIds: readonly Id[],
  sessions: readonly Session[],
  restarted: boolean
): CrashReport | null {
  if (marker === null) return null
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const shown: { id: Id; name: string }[] = []
  for (const id of savedIds) {
    const session = byId.get(id)
    if (session === undefined || session.closedAt !== undefined) continue
    shown.push({ id, name: session.name })
  }
  if (shown.length === 0) return null
  return { startedAt: marker.startedAt, sessions: shown, restarted }
}

export interface CrashRestoreDeps {
  readonly readMarker: () => Promise<string>
  readonly writeMarker: (text: string) => Promise<void>
  readonly removeMarker: () => Promise<void>
  readonly now: () => number
  readonly pid: number
  readonly resume: (id: Id) => boolean
  readonly setTimeout: (callback: () => void, ms: number) => Timer
  readonly onError: (where: string, error: unknown) => void
}

export interface CrashRestore {
  /** Reads the previous run's marker, builds the report, then marks this run as running. Call once at start. */
  begin(savedIds: readonly Id[], sessions: readonly Session[], restarted: boolean): Promise<void>
  /** The report until it is dismissed or restored (null when the last quit was clean). */
  report(): CrashReport | null
  dismiss(): void
  /** Starts the report's sessions in the background, one by one; returns how many will start. Clears the report. */
  restore(): number
  /** Removes the marker: the last step of a clean quit. */
  end(): Promise<void>
}

export function createCrashRestore(deps: CrashRestoreDeps): CrashRestore {
  let current: CrashReport | null = null

  async function begin(savedIds: readonly Id[], sessions: readonly Session[], restarted: boolean): Promise<void> {
    let marker: RunMarker | null = null
    try {
      marker = parseRunMarker(await deps.readMarker())
    } catch {
      marker = null // no marker: the last quit was clean (or this is the first start)
    }
    current = buildCrashReport(marker, savedIds, sessions, restarted)
    try {
      await deps.writeMarker(JSON.stringify({ version: 1, startedAt: deps.now(), pid: deps.pid } satisfies RunMarker))
    } catch (error) {
      deps.onError('crash restore: write run marker', error)
    }
  }

  function restore(): number {
    const report = current
    current = null
    if (report === null || report.restarted) return 0
    report.sessions.forEach((session, index) => {
      deps.setTimeout(() => {
        try {
          deps.resume(session.id)
        } catch (error) {
          deps.onError('crash restore: resume', error)
        }
      }, index * RESUME_STAGGER_MS)
    })
    return report.sessions.length
  }

  async function end(): Promise<void> {
    try {
      await deps.removeMarker()
    } catch {
      // already gone
    }
  }

  return {
    begin,
    report: () => current,
    dismiss: () => {
      current = null
    },
    restore,
    end
  }
}
