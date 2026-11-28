// Office mode (D101): the Question hub, where the real person answers what no role could. Open questions get a
// textarea and an Answer button; answered ones are collapsed below with their answer.

import { useState, type ReactElement } from 'react'
import { ChevronDown, MessageCircleQuestion } from 'lucide-react'
import type { OfficeQuestion, OfficeRole } from '../../shared/officeTypes'
import { DEFAULT_OFFICE_TEMPLATES } from '../../shared/officeTemplates'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Textarea } from '@/components/ui/textarea'
import { openQuestionCount, splitQuestions } from './officeLogic'

/** Main caps the answer at 4000 chars, so the textarea stops at the same limit instead of sending a rejected text. */
const ANSWER_MAX = 4000

function roleTitle(role: OfficeRole): string {
  return DEFAULT_OFFICE_TEMPLATES[role].title
}

interface AnswerFormProps {
  readonly questionId: string
  readonly busy: boolean
  readonly onAnswer: (id: string, answer: string) => Promise<void>
}

function AnswerForm({ questionId, busy, onAnswer }: AnswerFormProps): ReactElement {
  const [answer, setAnswer] = useState<string>('')
  const canAnswer = !busy && answer.trim().length > 0

  return (
    <form
      onSubmit={(event): void => {
        event.preventDefault()
        if (!canAnswer) return
        // The card leaves the open list on success (main pushes a new snapshot), so there is nothing to clear here.
        void onAnswer(questionId, answer)
      }}
      className="flex flex-col gap-1.5"
    >
      <Textarea
        value={answer}
        onChange={(event): void => setAnswer(event.target.value)}
        maxLength={ANSWER_MAX}
        aria-label="Your answer"
        placeholder="Your answer..."
        className="min-h-16 text-xs"
      />
      <div className="flex items-center gap-2">
        <Button type="submit" size="xs" disabled={!canAnswer}>
          Answer
        </Button>
        <span className="text-[10px] tabular-nums text-muted-foreground/60">
          {answer.length} / {ANSWER_MAX}
        </span>
      </div>
    </form>
  )
}

export interface OfficeQuestionsProps {
  readonly questions: readonly OfficeQuestion[]
  readonly busy: boolean
  readonly onAnswer: (id: string, answer: string) => Promise<void>
}

export function OfficeQuestions({ questions, busy, onAnswer }: OfficeQuestionsProps): ReactElement {
  const { open, answered } = splitQuestions(questions)
  const openCount = openQuestionCount(questions)

  return (
    <section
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
          {openCount}
        </Badge>
      </div>

      <div className="flex flex-col gap-2 p-3">
        {questions.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-2 py-4 text-center text-[11px] italic text-muted-foreground/60">
            No questions. The team asks you only when no role can answer.
          </p>
        ) : null}

        {open.map((question) => (
          <article
            key={question.id}
            data-office-question={question.id}
            className="flex flex-col gap-2 rounded-lg border border-border bg-card/40 p-3"
          >
            <p className="whitespace-pre-wrap text-[13px] leading-snug">{question.text}</p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              <span>
                Task <span className="font-mono text-[10px]">{question.task}</span>
              </span>
              <span>Asked by {roleTitle(question.askedBy)}</span>
            </div>
            {question.context.trim().length > 0 ? (
              <p className="whitespace-pre-wrap rounded-md bg-muted/40 px-2 py-1.5 text-[11px] text-muted-foreground">
                {question.context}
              </p>
            ) : null}
            <AnswerForm key={question.id} questionId={question.id} busy={busy} onAnswer={onAnswer} />
          </article>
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
                {answered.map((question) => (
                  <li
                    key={question.id}
                    data-office-answered={question.id}
                    className="rounded-md border border-border/60 bg-card/20 px-3 py-2"
                  >
                    <p className="text-[11px] text-muted-foreground">{question.text}</p>
                    {question.answer !== undefined && question.answer.trim().length > 0 ? (
                      <p className="mt-1 whitespace-pre-wrap text-[11px] text-foreground">
                        {question.answer}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
    </section>
  )
}
