// Office mode (D102): the Question hub. Open questions are grouped per task and answered with the input their kind
// needs (radio, checkbox, Yes/No, textarea); one Submit per card sends every answer of that task together. Answered
// questions are collapsed below, newest first.

import { useState, type ReactElement } from 'react'
import { ChevronDown, MessageCircleQuestion, SendHorizontal } from 'lucide-react'
import {
  isCustomRole,
  type OfficeAnswerInput,
  type OfficeQuestion,
  type OfficeRole,
  type OfficeTaskView
} from '../../shared/officeTypes'
import { DEFAULT_OFFICE_TEMPLATES } from '../../shared/officeTemplates'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { openQuestionCount } from './officeLogic'
import {
  draftProblem,
  groupOpenQuestions,
  groupReady,
  initialDraft,
  questionKind,
  toAnswerInputs,
  toggleOption,
  type AnswerDraft,
  type AnswerDraftMap,
  type OfficeQuestionGroup
} from './officeQuestionLogic'

/** Main caps an answer at 4000 chars, so every field stops at the same limit instead of sending a rejected text. */
const ANSWER_MAX = 4000

/** A role's display name; a custom role falls back to the readable id when no edited template is known here. */
function roleTitle(role: OfficeRole): string {
  if (isCustomRole(role)) {
    const name = role.slice('custom-'.length).replace(/-/g, ' ')
    return name.length > 0 ? name : role
  }
  return DEFAULT_OFFICE_TEMPLATES[role].title
}

/** The answer as text for the archive: main's readable answer, else the option labels plus the free text. */
function answeredText(question: OfficeQuestion): string {
  const stored = question.answer?.trim() ?? ''
  if (stored.length > 0) return stored
  const data = question.answerData
  if (data === undefined) return ''
  const labels = data.selected.map(
    (id) => question.options?.find((option) => option.id === id)?.label ?? id
  )
  const text = data.text.trim()
  return [...labels, text].filter((part) => part.length > 0).join(' · ')
}

/** The id of one option's input, so its label can point at it and every question's inputs stay unique. */
function optionInputId(questionId: string, optionId: string): string {
  return `office-question-${questionId}-option-${optionId}`
}

interface QuestionFieldProps {
  readonly question: OfficeQuestion
  readonly number: number
  readonly draft: AnswerDraft
  readonly onToggle: (optionId: string) => void
  readonly onText: (text: string) => void
}

function QuestionField({
  question,
  number,
  draft,
  onToggle,
  onText
}: QuestionFieldProps): ReactElement {
  const kind = questionKind(question)
  const labelId = `office-question-label-${question.id}`
  const otherId = `office-question-${question.id}-other`
  const options = question.options ?? []

  return (
    <div
      data-office-question={question.id}
      className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-card/20 p-2.5"
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] font-medium tabular-nums text-muted-foreground">
          {number}
        </span>
        <div className="min-w-0 flex-1">
          <p id={labelId} className="whitespace-pre-wrap text-xs leading-snug">
            {question.text}
          </p>
          <p className="mt-0.5 text-[10px] text-muted-foreground/70">
            asked by {roleTitle(question.askedBy)}
          </p>
          {question.context.trim().length > 0 ? (
            <Collapsible>
              <CollapsibleTrigger
                variant="row"
                className="w-auto justify-start gap-1 px-0 py-0.5 text-[10px] text-muted-foreground hover:bg-transparent"
              >
                <span className="flex items-center gap-1">
                  <ChevronDown
                    className="size-3 transition-transform group-data-[state=open]:rotate-180"
                    aria-hidden="true"
                  />
                  Why
                </span>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <p className="mt-1 whitespace-pre-wrap rounded-md bg-muted/40 px-2 py-1.5 text-[10px] text-muted-foreground">
                  {question.context}
                </p>
              </CollapsibleContent>
            </Collapsible>
          ) : null}
        </div>
      </div>

      {kind === 'text' ? (
        <Textarea
          data-office-answer-text=""
          value={draft.text}
          onChange={(event): void => onText(event.target.value)}
          maxLength={ANSWER_MAX}
          aria-labelledby={labelId}
          placeholder="Your answer..."
          className="min-h-16 text-xs"
        />
      ) : (
        <fieldset aria-labelledby={labelId} className="flex min-w-0 flex-col gap-1">
          <legend className="sr-only">{question.text}</legend>

          {kind === 'confirm' ? (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant={draft.selected.includes('yes') ? 'default' : 'outline'}
                aria-pressed={draft.selected.includes('yes')}
                data-office-confirm="yes"
                onClick={(): void => onToggle('yes')}
              >
                Yes
              </Button>
              <Button
                type="button"
                size="xs"
                variant={draft.selected.includes('no') ? 'default' : 'outline'}
                aria-pressed={draft.selected.includes('no')}
                data-office-confirm="no"
                onClick={(): void => onToggle('no')}
              >
                No
              </Button>
            </div>
          ) : null}

          {kind === 'single' || kind === 'multi'
            ? options.map((option) => (
                <label
                  key={option.id}
                  htmlFor={optionInputId(question.id, option.id)}
                  className="flex cursor-pointer items-start gap-2 rounded-md border border-transparent px-1.5 py-1 hover:border-border hover:bg-accent/30"
                >
                  <input
                    id={optionInputId(question.id, option.id)}
                    type={kind === 'single' ? 'radio' : 'checkbox'}
                    name={kind === 'single' ? `office-question-${question.id}` : undefined}
                    value={option.id}
                    checked={draft.selected.includes(option.id)}
                    onChange={(): void => onToggle(option.id)}
                    data-office-option={option.id}
                    className="mt-0.5 size-3.5 shrink-0 accent-primary"
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs">{option.label}</span>
                      {question.recommended === option.id ? (
                        <Badge
                          variant="secondary"
                          className="h-4 rounded-full px-1.5 py-0 text-[9px] font-medium leading-none"
                        >
                          Recommended
                        </Badge>
                      ) : null}
                    </span>
                    {option.description !== undefined && option.description.trim().length > 0 ? (
                      <span className="block text-[10px] text-muted-foreground/70">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                </label>
              ))
            : null}

          {(kind === 'single' || kind === 'multi') && options.length === 0 ? (
            <p className="text-[10px] italic text-muted-foreground/60">
              No options were given for this question.
            </p>
          ) : null}

          {/* D145: the person always has a free-text answer (single/multi/confirm). */}
          {kind === 'single' || kind === 'multi' || kind === 'confirm' ? (
            <div className="mt-1 flex flex-col gap-1">
              <Label htmlFor={otherId} className="text-[10px] font-medium text-muted-foreground">
                Your answer
              </Label>
              <Input
                id={otherId}
                data-office-other=""
                type="text"
                value={draft.text}
                onChange={(event): void => onText(event.target.value)}
                maxLength={ANSWER_MAX}
                placeholder={
                  kind === 'confirm' ? 'Optional note...' : 'Write your own answer...'
                }
                className="h-7 text-xs"
              />
            </div>
          ) : null}
        </fieldset>
      )}
    </div>
  )
}

interface QuestionCardProps {
  readonly group: OfficeQuestionGroup
  readonly drafts: AnswerDraftMap
  readonly busy: boolean
  readonly onToggle: (questionId: string, optionId: string) => void
  readonly onText: (questionId: string, text: string) => void
  readonly onSubmit: (group: OfficeQuestionGroup) => void
}

function QuestionCard({
  group,
  drafts,
  busy,
  onToggle,
  onText,
  onSubmit
}: QuestionCardProps): ReactElement {
  const ready = groupReady(group, drafts)
  const total = group.questions.length
  const answered = group.questions.filter(
    (question) => draftProblem(question, drafts[question.id] ?? initialDraft(question)) === null
  ).length

  return (
    <article
      data-office-question-group={group.taskId}
      className="flex flex-col gap-2 rounded-lg border border-border bg-card/40 p-3"
    >
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="min-w-0 truncate text-[12px] font-semibold tracking-tight">
          {group.taskTitle}
        </h3>
        <span className="text-[10px] text-muted-foreground">
          Waiting for you · {total} {total === 1 ? 'question' : 'questions'}
        </span>
        <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground/60">
          {answered} of {total} answered
        </span>
      </header>

      {group.questions.map((question, index) => {
        const draft = drafts[question.id] ?? initialDraft(question)
        return (
          <QuestionField
            key={question.id}
            question={question}
            number={index + 1}
            draft={draft}
            onToggle={(optionId): void => onToggle(question.id, optionId)}
            onText={(text): void => onText(question.id, text)}
          />
        )
      })}

      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="xs"
          data-office-submit-answers=""
          disabled={busy || !ready}
          onClick={(): void => onSubmit(group)}
        >
          <SendHorizontal className="size-3" aria-hidden="true" />
          Submit answers
        </Button>
      </div>
    </article>
  )
}

export interface OfficeQuestionsProps {
  readonly questions: readonly OfficeQuestion[]
  readonly tasks: readonly OfficeTaskView[]
  readonly busy: boolean
  readonly onSubmitAnswers: (answers: readonly OfficeAnswerInput[]) => Promise<void>
}

export function OfficeQuestions({
  questions,
  tasks,
  busy,
  onSubmitAnswers
}: OfficeQuestionsProps): ReactElement {
  const [drafts, setDrafts] = useState<Readonly<Record<string, AnswerDraft>>>({})
  const groups = groupOpenQuestions(questions, tasks)
  const openCount = openQuestionCount(questions)
  const answered = questions
    .filter((question) => question.status === 'answered')
    .sort(
      (a, b) =>
        (b.answeredAt ?? b.createdAt) - (a.answeredAt ?? a.createdAt) || a.id.localeCompare(b.id)
    )

  function update(questionId: string, draft: AnswerDraft): void {
    setDrafts((current) => ({ ...current, [questionId]: draft }))
  }

  function updateText(questionId: string, text: string): void {
    const question = questions.find((candidate) => candidate.id === questionId)
    if (question === undefined) return
    update(questionId, { ...(drafts[questionId] ?? initialDraft(question)), text })
  }

  async function submit(group: OfficeQuestionGroup): Promise<void> {
    if (busy || !groupReady(group, drafts)) return
    try {
      await onSubmitAnswers(toAnswerInputs(group, drafts))
    } catch {
      // Keep the drafts: OfficeView shows the error, and nothing the person typed should be lost to a failed send.
      return
    }
    setDrafts((current) => {
      const next: Record<string, AnswerDraft> = { ...current }
      for (const question of group.questions) delete next[question.id]
      return next
    })
  }

  return (
    <section
      data-office-questions=""
      aria-labelledby="office-questions-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <MessageCircleQuestion className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-questions-title" className="text-[13px] font-semibold tracking-tight">
          Question hub
        </h2>
        <Badge
          variant={openCount > 0 ? 'default' : 'secondary'}
          className="h-4 min-w-[1rem] rounded-full px-1 text-[10px] font-medium leading-none"
        >
          {openCount} open
        </Badge>
      </div>

      <div className="flex flex-col gap-2 p-3">
        {groups.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-2 py-4 text-center text-[11px] italic text-muted-foreground/60">
            No open questions. The team asks you only when no role can answer.
          </p>
        ) : null}

        {groups.map((group) => (
          <QuestionCard
            key={group.taskId}
            group={group}
            drafts={drafts}
            busy={busy}
            onToggle={(questionId, optionId): void => {
              const question = questions.find((candidate) => candidate.id === questionId)
              if (question === undefined) return
              update(
                questionId,
                toggleOption(drafts[questionId] ?? initialDraft(question), question, optionId)
              )
            }}
            onText={updateText}
            onSubmit={(cardGroup): void => {
              void submit(cardGroup)
            }}
          />
        ))}

        {answered.length > 0 ? (
          <Collapsible>
            <CollapsibleTrigger
              variant="row"
              className="px-1 text-[11px] text-muted-foreground"
              data-office-answered-toggle=""
            >
              <span className="flex items-center gap-1.5">
                <ChevronDown
                  className="size-3 transition-transform group-data-[state=open]:rotate-180"
                  aria-hidden="true"
                />
                Answered ({answered.length})
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="flex flex-col gap-1.5 pt-1">
                {answered.map((question) => {
                  const answer = answeredText(question)
                  return (
                    <li
                      key={question.id}
                      data-office-answered={question.id}
                      className="rounded-md border border-border/60 bg-card/20 px-3 py-2"
                    >
                      <p className="text-[11px] text-muted-foreground">{question.text}</p>
                      {answer.length > 0 ? (
                        <p className="mt-1 whitespace-pre-wrap text-[11px] text-foreground">
                          {answer}
                        </p>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
    </section>
  )
}
