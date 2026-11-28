// Office mode (D104): the Tech Lead's plan and the person's two answers to it. Shown full in the details drawer and
// clipped on the task card while it waits, so approval never needs the drawer to be found first.

import { useState, type ReactElement } from 'react'
import { Check, MessageSquareText, SendHorizontal } from 'lucide-react'
import type { OfficeTaskView } from '../../shared/officeTypes'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { PLAN_FEEDBACK_MAX, validatePlanFeedback } from './officeLogic'

const PLAN_STATUS_LABELS = {
  waiting: 'Waiting for your approval',
  approved: 'Approved',
  'changes-requested': 'Changes requested'
} as const

export interface OfficePlanBlockProps {
  readonly task: OfficeTaskView
  readonly busy: boolean
  /** true on the task card: the markdown is clipped to three lines and the buttons stay one row. */
  readonly compact?: boolean
  readonly onApprove: () => void
  readonly onFeedback: (text: string) => Promise<void>
}

export function OfficePlanBlock({
  task,
  busy,
  compact = false,
  onApprove,
  onFeedback
}: OfficePlanBlockProps): ReactElement | null {
  const plan = task.plan
  const [asking, setAsking] = useState<boolean>(false)
  const [text, setText] = useState<string>('')
  if (plan === undefined) return null

  const waiting = plan.status === 'waiting'
  const problem = validatePlanFeedback(text)

  async function send(): Promise<void> {
    if (busy || problem !== null) return
    await onFeedback(text.trim())
    setAsking(false)
    setText('')
  }

  return (
    <div data-office-plan={plan.status} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Plan</span>
        <Badge
          variant="outline"
          className={cn(
            'h-4 px-1 text-[9px] font-medium leading-none',
            waiting
              ? 'border-[var(--attn-permission)]/50 text-[var(--attn-permission)]'
              : plan.status === 'approved'
                ? 'border-[var(--attn-done)]/50 text-[var(--attn-done)]'
                : 'border-border text-muted-foreground'
          )}
        >
          {PLAN_STATUS_LABELS[plan.status]}
        </Badge>
      </div>

      <pre
        data-office-plan-text=""
        className={cn(
          'whitespace-pre-wrap break-words rounded-md border border-border/60 bg-background/60 px-2 py-1.5 font-sans text-[11px] leading-snug text-foreground',
          compact ? 'line-clamp-3' : 'max-h-72 overflow-y-auto scrollbar-sleek'
        )}
      >
        {plan.text}
      </pre>

      {plan.feedback !== undefined && plan.feedback.trim().length > 0 ? (
        <p className="text-[10px] text-muted-foreground">
          <span className="font-medium">You asked for:</span> {plan.feedback}
        </p>
      ) : null}

      {waiting && !asking ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="xs" data-office-plan-approve="" disabled={busy} onClick={onApprove}>
            <Check aria-hidden="true" />
            Approve
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-office-plan-ask-changes=""
            disabled={busy}
            onClick={(): void => setAsking(true)}
          >
            <MessageSquareText aria-hidden="true" />
            Ask for changes
          </Button>
        </div>
      ) : null}

      {waiting && asking ? (
        <div className="flex flex-col gap-1.5">
          <Textarea
            data-office-plan-feedback=""
            value={text}
            onChange={(event): void => setText(event.target.value)}
            maxLength={PLAN_FEEDBACK_MAX}
            aria-label="What should the Tech Lead change?"
            placeholder="What should the plan do differently?"
            className="min-h-16 text-xs"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              data-office-plan-send-feedback=""
              disabled={busy || problem !== null}
              onClick={(): void => {
                void send()
              }}
            >
              <SendHorizontal aria-hidden="true" />
              Send feedback
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={(): void => {
                setAsking(false)
                setText('')
              }}
            >
              Back
            </Button>
            {text.trim().length === 0 ? (
              <span className="text-[10px] text-muted-foreground">Say what should change.</span>
            ) : (
              <span className="text-[10px] tabular-nums text-muted-foreground/60">
                {text.length} / {PLAN_FEEDBACK_MAX}
              </span>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
