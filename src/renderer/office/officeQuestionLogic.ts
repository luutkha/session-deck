// Office mode (D102): pure logic for the Question hub. Groups the open questions per task and turns the person's
// drafts into OfficeAnswerInputs. No React, no IO: all unit-tested.

import type {
  OfficeAnswerInput,
  OfficeQuestion,
  OfficeQuestionKind,
  OfficeTaskView
} from '../../shared/officeTypes'

/** A question's kind. Old files have none, which means a free-text answer. */
export function questionKind(question: OfficeQuestion): OfficeQuestionKind {
  return question.kind ?? 'text'
}

/** One card in the Question hub: the task waiting and the open questions blocking it. */
export interface OfficeQuestionGroup {
  readonly taskId: string
  readonly taskTitle: string
  readonly questions: readonly OfficeQuestion[]
}

/** Oldest first; the id breaks ties so the order is stable for questions raised in the same millisecond. */
function oldestFirst(a: OfficeQuestion, b: OfficeQuestion): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

/**
 * Groups the open questions by task. The group whose oldest open question is oldest comes first, so the person
 * clears the longest-waiting task first; inside a group the questions keep that same oldest-first order. A task
 * missing from `tasks` (a stale snapshot) still gets a card titled with its id rather than disappearing.
 */
export function groupOpenQuestions(
  questions: readonly OfficeQuestion[],
  tasks: readonly OfficeTaskView[]
): readonly OfficeQuestionGroup[] {
  const titles = new Map<string, string>(tasks.map((task): [string, string] => [task.id, task.title]))
  const grouped = new Map<string, OfficeQuestion[]>()

  for (const question of questions.filter((candidate) => candidate.status === 'open').sort(oldestFirst)) {
    const bucket = grouped.get(question.task)
    if (bucket === undefined) {
      grouped.set(question.task, [question])
    } else {
      bucket.push(question)
    }
  }

  return [...grouped].map(
    ([taskId, groupQuestions]): OfficeQuestionGroup => ({
      taskId,
      taskTitle: titles.get(taskId) ?? taskId,
      questions: groupQuestions
    })
  )
}

/** What the person has typed for one question: option ids picked plus any free text (the "other" answer or a note). */
export interface AnswerDraft {
  readonly selected: readonly string[]
  readonly text: string
}

/** Drafts by question id. A missing entry means the person has not touched the question yet. */
export type AnswerDraftMap = Readonly<Record<string, AnswerDraft>>

/**
 * The starting draft: the asking role's recommendation is preselected for a single choice and for Yes/No, so the
 * common case is one click on Submit. Multi choice never starts checked (a checked box is a deliberate pick) and
 * text starts empty.
 */
export function initialDraft(question: OfficeQuestion): AnswerDraft {
  const kind = questionKind(question)
  const recommended = question.recommended
  if (kind === 'single' && recommended !== undefined && recommended.length > 0) {
    return { selected: [recommended], text: '' }
  }
  if (kind === 'confirm' && (recommended === 'yes' || recommended === 'no')) {
    return { selected: [recommended], text: '' }
  }
  return { selected: [], text: '' }
}

/** Applies one option click: single/confirm replace the pick, multi adds or removes it, text has no options. */
export function toggleOption(
  draft: AnswerDraft,
  question: OfficeQuestion,
  optionId: string
): AnswerDraft {
  const kind = questionKind(question)
  if (kind === 'single' || kind === 'confirm') {
    return { ...draft, selected: [optionId] }
  }
  if (kind === 'multi') {
    const selected = draft.selected.includes(optionId)
      ? draft.selected.filter((id) => id !== optionId)
      : [...draft.selected, optionId]
    return { ...draft, selected }
  }
  return draft
}

/** The draft in use for a question: what the person changed, or the initial recommendation. */
function draftFor(question: OfficeQuestion, drafts: AnswerDraftMap): AnswerDraft {
  return drafts[question.id] ?? initialDraft(question)
}

/**
 * Null when the question can be answered. The messages are what the card shows, short enough for one line; "other"
 * text counts as an answer only for single/multi questions that allow it, because a note next to a pick is not a pick.
 */
export function draftProblem(question: OfficeQuestion, draft: AnswerDraft): string | null {
  const kind = questionKind(question)
  const hasText = draft.text.trim().length > 0

  if (kind === 'text') return hasText ? null : 'Write an answer.'
  if (kind === 'confirm') {
    return draft.selected.includes('yes') || draft.selected.includes('no')
      ? null
      : 'Choose Yes or No.'
  }
  if (kind === 'single') {
    if (draft.selected.length > 0) return null
    if (question.allowOther === true && hasText) return null
    return question.allowOther === true ? 'Pick one option, or write an answer.' : 'Pick one option.'
  }
  // multi
  if (draft.selected.length > 0) return null
  if (question.allowOther === true && hasText) return null
  return question.allowOther === true ? 'Pick at least one option, or write one.' : 'Pick at least one option.'
}

/** True when every question in the group can be answered, so the card's Submit can be enabled. */
export function groupReady(group: OfficeQuestionGroup, drafts: AnswerDraftMap): boolean {
  return group.questions.every(
    (question) => draftProblem(question, draftFor(question, drafts)) === null
  )
}

/** The payload for main: one answer per question, free text trimmed (that is what the person meant to write). */
export function toAnswerInputs(
  group: OfficeQuestionGroup,
  drafts: AnswerDraftMap
): OfficeAnswerInput[] {
  return group.questions.map((question): OfficeAnswerInput => {
    const draft = draftFor(question, drafts)
    return {
      questionId: question.id,
      selected: [...draft.selected],
      text: draft.text.trim()
    }
  })
}
