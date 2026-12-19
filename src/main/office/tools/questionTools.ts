// The Office MCP tools for the Question hub (D102, D121, D122, D145): office_raise_question and
// office_list_questions, plus the reviewer gate that decides who gets office_review_report. The hub is the only
// way to ask the real person; the questions themselves are validated here before they are raised.

import { isRecord } from '../../../shared/guards'
import type { OfficeAdvisorRole, OfficeQuestionKind, OfficeQuestionOption } from '../../../shared/officeTypes'
import { OFFICE_QUESTION_KINDS } from '../../../shared/officeTypes'
import type { McpTool } from '../../jarvis/mcpProtocol'
import { clip, optionalText, schema, text } from '../../jarvis/toolArgs'
import type { OfficeCaller, OfficeQuestionDraft, OfficeToolDeps } from '../officeContract'
import { expiresAtArg, flowRefArg } from './args'
import {
  ANSWER_TEXT_MAX,
  LIST_TEXT_MAX,
  NOTE_QUESTION_MAX,
  PARENT_HOLD_SKIP,
  QUESTION_BATCH_MAX
} from './limits'
import { reviewReportTool } from './reviewTools'
import { requireTask } from './taskHelpers'

export function questionOptionsArg(raw: unknown, number: number): readonly OfficeQuestionOption[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`Question ${number}: "options" must be a non-empty list.`)
  }
  const options: OfficeQuestionOption[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error(`Question ${number}: each option needs an "id" and a "label".`)
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (id.length === 0 || label.length === 0) {
      throw new Error(`Question ${number}: each option needs an "id" and a "label".`)
    }
    if (options.some((option) => option.id === id)) {
      throw new Error(`Question ${number}: option id "${id}" is used twice.`)
    }
    if (item.description !== undefined && item.description !== null && typeof item.description !== 'string') {
      throw new Error(`Question ${number}: an option "description" must be text.`)
    }
    const description = typeof item.description === 'string' ? item.description.trim() : ''
    options.push({ id, label, ...(description.length > 0 ? { description } : {}) })
  }
  return options
}

/** One question of the batch, validated into the hub's draft shape (allow_other -> allowOther). */
export function questionDraftArg(raw: unknown, number: number): OfficeQuestionDraft {
  if (!isRecord(raw)) throw new Error(`Question ${number} must be an object with "text" and "kind".`)
  const questionText = typeof raw.text === 'string' ? raw.text.trim() : ''
  if (questionText.length === 0) throw new Error(`Question ${number} needs its "text".`)

  const rawKind = raw.kind
  if (typeof rawKind !== 'string' || !(OFFICE_QUESTION_KINDS as readonly string[]).includes(rawKind)) {
    throw new Error(`Question ${number}: "kind" must be one of ${OFFICE_QUESTION_KINDS.join(', ')}.`)
  }
  const kind = rawKind as OfficeQuestionKind
  const needsChoices = kind === 'single' || kind === 'multi'
  const options = raw.options === undefined || raw.options === null ? undefined : questionOptionsArg(raw.options, number)
  if (needsChoices && options === undefined) {
    throw new Error(`Question ${number}: kind "${kind}" needs options to choose from.`)
  }

  const recommended = typeof raw.recommended === 'string' ? raw.recommended.trim() : ''
  if (recommended.length > 0 && options !== undefined && !options.some((option) => option.id === recommended)) {
    throw new Error(`Question ${number}: "recommended" must be one of its option ids.`)
  }
  if (raw.allow_other !== undefined && raw.allow_other !== null && typeof raw.allow_other !== 'boolean') {
    throw new Error(`Question ${number}: "allow_other" must be true or false.`)
  }

  return {
    text: questionText,
    kind,
    ...(options !== undefined ? { options } : {}),
    ...(recommended.length > 0 ? { recommended } : {}),
    // D145: the person always gets a free-text answer path for single/multi (allow_other ignored when false).
    ...(needsChoices ? { allowOther: true } : typeof raw.allow_other === 'boolean' ? { allowOther: raw.allow_other } : {})
  }
}

/** D102: the new batch shape, plus the old single `question` string so sessions launched before it still work. */
export function questionDraftsArg(args: Readonly<Record<string, unknown>>): readonly OfficeQuestionDraft[] {
  const raw = args.questions
  if (raw === undefined || raw === null) {
    const single = optionalText(args, 'question')?.trim()
    if (single === undefined) {
      throw new Error('"questions" is required: send 1 to 10 questions (or the older single "question").')
    }
    return [{ text: single, kind: 'text' }]
  }
  if (!Array.isArray(raw)) throw new Error('"questions" must be a list of questions.')
  if (raw.length < 1 || raw.length > QUESTION_BATCH_MAX) {
    throw new Error(`"questions" must have between 1 and ${QUESTION_BATCH_MAX} questions.`)
  }
  return raw.map((item, index) => questionDraftArg(item, index + 1))
}

export function raiseQuestionTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_raise_question',
    description:
      'Raises the questions for a task to the Question hub for the real person in ONE call, and puts the task in "Waiting for you" (pending-question) until every one is answered. This is the ONLY way to ask the real person — never ask in your session/terminal. Prefer structured kinds when the answer is a choice: "single" (one option) or "multi" (several), each with options and a recommended option id, and "confirm" for yes/no. Use "text" only for an open question with no sensible choices. Send ALL of a task\'s questions in this one call (max 10). For a flow "approve" step pass "flow" (task_id, step, attempt) and optionally "expires_at" (a time in milliseconds; an unanswered one then counts as yes). Tech Lead / Tester: ask the relevant roles with office_ask first (Tester: ba then techlead) and put in context which roles you asked and why they could not answer; use the hub immediately only for true person-only decisions (outward go such as Jira QA comment, personal credentials/secrets, final close-as-not-testable after advisers). BA: raise when the task text lacks goal/users/constraints — do not invent answers and do not ask in chat; context must say what was missing from the task. Never guess the real person\'s business answers. The office resumes the task automatically once all answers are in.',
    inputSchema: schema(
      {
        task_id: { type: 'string', description: 'The task that cannot continue without the answers.' },
        context: { type: 'string', description: 'What was asked and tried, and why no office role could answer it.' },
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: QUESTION_BATCH_MAX,
          description: 'All the questions for this task, 1 to 10.',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'The question for the real person, in plain language.' },
              kind: { type: 'string', enum: [...OFFICE_QUESTION_KINDS], description: 'single, multi, text or confirm.' },
              options: {
                type: 'array',
                description: 'Choices for "single" and "multi".',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'Short unique id inside the question.' },
                    label: { type: 'string', description: 'What the person sees on the choice.' },
                    description: { type: 'string', description: 'One line on what the choice means (optional).' }
                  },
                  required: ['id', 'label'],
                  additionalProperties: false
                }
              },
              recommended: { type: 'string', description: 'The option id you recommend, when there is one.' },
              allow_other: { type: 'boolean', description: 'For "single"/"multi": let the person type another answer.' }
            },
            required: ['text', 'kind'],
            additionalProperties: false
          }
        },
        flow: {
          type: 'object',
          description: 'For an "approve" step of the person\'s flow: the task, step and attempt it was raised for (optional).',
          properties: {
            task_id: { type: 'string', description: 'The task the approval is for.' },
            step: { type: 'integer', minimum: 0, description: '0-based index of the approve step.' },
            attempt: { type: 'integer', minimum: 1, description: 'The attempt the approval was raised for.' }
          },
          required: ['task_id', 'step', 'attempt'],
          additionalProperties: false
        },
        expires_at: {
          type: 'integer',
          description: 'When an unanswered approval counts as yes, as a time in milliseconds (optional; absent = waits).'
        },
        question: { type: 'string', description: 'The older single-question shape; still accepted as one "text" question.' }
      },
      ['task_id', 'context']
    ),
    run: async (args) => {
      const taskId = text(args, 'task_id').trim()
      const context = text(args, 'context').trim()
      const drafts = questionDraftsArg(args)
      // Check the task exists before raising: an orphan question would block nothing and confuse the person.
      const task = await requireTask(deps, taskId)
      const flow = flowRefArg(args)
      const expiresAt = expiresAtArg(args)
      const raised = await deps.questions.raiseBatch({
        task: task.id,
        askedBy: caller.role,
        context,
        questions: drafts,
        ...(flow !== undefined ? { flow } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {})
      })
      const ids = raised.map((question) => question.id)
      const what = ids.length === 1 ? `Question ${ids[0]}` : `Questions ${ids.join(', ')}`

      await deps.tasks.update(task.id, {
        status: 'pending-question',
        note: `${what} raised to the Question hub: ${clip(drafts[0]?.text ?? '', NOTE_QUESTION_MAX)}`
      })

      // The parent is the person's own task: it must show the hold too, unless it is finished or already waiting.
      const parent = task.parentId === undefined ? undefined : await deps.tasks.get(task.parentId)
      if (parent !== undefined && !PARENT_HOLD_SKIP.includes(parent.status)) {
        await deps.tasks.update(parent.id, {
          status: 'pending-question',
          note: `On hold: sub-task ${task.id} waits for your answers`
        })
      }

      // Best effort: the session may be gone or closed; the hold and the questions still stand.
      const waitPrompt = `[Office] Task ${task.id} is on hold until the real person answers. Stop working on it and wait; the office will tell you when to continue.`
      for (const sessionId of [task.developerSession, task.testerSession]) {
        if (sessionId === undefined || sessionId === caller.sessionId) continue
        try {
          await deps.sendPrompt(sessionId, waitPrompt)
        } catch {
          // A failed send must not fail the raise.
        }
      }

      deps.log('office_raise_question', `${caller.role} raised ${ids.join(', ')} for ${task.id}`, task.id)
      return `${what} raised to the Question hub; task ${task.id} is pending until the real person answers.`
    }
  }
}

export function listQuestionsTool(caller: OfficeCaller, deps: OfficeToolDeps): McpTool {
  return {
    name: 'office_list_questions',
    description:
      'Lists the questions in the Question hub in one line each: id, status, task, question text, and the answer when the real person has answered. Use it to see whether a pending task can be resumed.',
    inputSchema: schema({}),
    run: async () => {
      const questions = await deps.questions.list()
      deps.log('office_list_questions', `${caller.role} listed ${questions.length} questions`)
      if (questions.length === 0) return 'No questions.'
      return questions
        .map((question) => {
          const line = `- ${question.id}: ${question.status}, task ${question.task}, "${clip(question.text, LIST_TEXT_MAX)}"`
          return question.status === 'answered' && question.answer !== undefined
            ? `${line}, answer: ${clip(question.answer, ANSWER_TEXT_MAX)}`
            : line
        })
        .join('\n')
    }
  }
}

/** D120: only a reviewer sees office_review_report; D121 adds every review role of the person's flow. */
export function withReviewTool(
  caller: OfficeCaller,
  deps: OfficeToolDeps,
  tools: readonly McpTool[]
): readonly McpTool[] {
  const reviewer = deps.reviewer()
  const roles = deps.reviewerRoles?.()
  const mayReview =
    roles !== undefined ? roles.includes(caller.role as OfficeAdvisorRole) : reviewer !== '' && caller.role === reviewer
  return mayReview ? [...tools, reviewReportTool(caller, deps)] : tools
}
