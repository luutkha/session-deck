// D123 (#22): the wording of the "did not close properly" notice. Pure, no React.
import type { CrashReport } from '../../shared/types'

/** At most this many session names are listed; the rest is "and N more". */
export const CRASH_NAMES_SHOWN = 5

export interface CrashNoticeText {
  readonly title: string
  readonly detail: string
  readonly names: readonly string[]
  readonly more: number
  /** True when the notice offers Restore (Resume on launch was off). */
  readonly offerRestore: boolean
}

export function crashNoticeText(report: CrashReport): CrashNoticeText {
  const count = report.sessions.length
  const noun = count === 1 ? 'session was' : 'sessions were'
  const names = report.sessions.slice(0, CRASH_NAMES_SHOWN).map((session) => session.name)
  return {
    title: 'SessionDeck did not close properly last time',
    detail: report.restarted
      ? `${count} ${noun} running. ${count === 1 ? 'It was' : 'They were'} started again and resume their conversations.`
      : `${count} ${noun} running. Restore starts ${count === 1 ? 'it' : 'them'} again with ${count === 1 ? 'its conversation' : 'their conversations'}.`,
    names,
    more: count - names.length,
    offerRestore: !report.restarted
  }
}
