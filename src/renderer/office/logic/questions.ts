// Office mode (D101): the Question hub and the session state tone.
// How many questions wait for the person, the split of open and answered questions and a state dot's tone.
// Pure renderer logic: no React, no IO.

import type { OfficeQuestion } from '../../../shared/officeTypes'

/** The tone a session state dot paints with (the classes live in the component, not here). */
export type OfficeStateTone = 'busy' | 'ok' | 'warn' | 'muted'

/** How many questions still wait for the real person (the Question hub badge). */
export function openQuestionCount(questions: readonly OfficeQuestion[]): number {
  return questions.filter((question) => question.status === 'open').length
}

/**
 * Splits the hub into what the person must answer and the archive. Order is preserved: main already sends open
 * questions first, newest first (buildOfficeSnapshot), so sorting here would only risk disagreeing with it.
 */
export function splitQuestions(questions: readonly OfficeQuestion[]): {
  readonly open: readonly OfficeQuestion[]
  readonly answered: readonly OfficeQuestion[]
} {
  return {
    open: questions.filter((question) => question.status === 'open'),
    answered: questions.filter((question) => question.status === 'answered')
  }
}

/**
 * Maps main's state words (officeStateText) to a dot tone: working is busy, a question for the user is a warning,
 * idle is healthy, and a session that is not up (sleeping/closed/stopped) is muted. Unknown text stays muted rather
 * than claiming a state we do not understand.
 */
export function stateTone(state: string): OfficeStateTone {
  switch (state.trim().toLowerCase()) {
    case 'working':
      return 'busy'
    case 'needs input':
      return 'warn'
    case 'idle':
      return 'ok'
    default:
      return 'muted'
  }
}
