import { describe, expect, it } from 'vitest'
import {
  ADVISER_FRESH_AT_TURNS,
  adviserToRefresh,
  apiRetryDecision,
  apiRetryPrompt,
  API_RETRY_DELAYS_MS,
  API_RETRY_FORGET_MS,
  CLAUDE_WINDOW_MS,
  dayBudgetPauseDue,
  isStalled,
  QUESTION_REMIND_AT_MS,
  questionReminderBody,
  questionReminderStage,
  stalledWaits,
  stalledWaitText,
  HANG_QUIET_MS,
  isHung,
  nextAgentErrorState,
  nextStuckAction,
  nextStuckCheckAt,
  OTHER_AGENT_QUOTA_RETRY_MS,
  pmActionableTasks,
  pmRoundNeeded,
  pmRoundSignature,
  QUOTA_RESUME_SLACK_MS,
  quotaPauseDue,
  STAGE_LAST,
  STAGE_LEFT,
  STUCK_NUDGE_MS,
  STUCK_SLOW_CHECK_MS,
  STUCK_STEP_GAP_MS
} from './officeAutoRecovery'
import type { OfficeTask } from './officeContract'

function task(overrides: Partial<OfficeTask> = {}): OfficeTask {
  return {
    id: 't-1',
    title: 'Dark mode',
    description: '',
    status: 'in-progress',
    origin: 'user',
    notes: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  } as OfficeTask
}

describe('nextStuckAction (D143 ladder)', () => {
  const base = { idleMs: 0, sinceMarkMs: 0, stage: 0, pmOwned: false }

  it('nudges after 5 quiet minutes, then resends the last step 5 minutes later', () => {
    expect(nextStuckAction({ ...base, idleMs: STUCK_NUDGE_MS - 1 })).toEqual({ action: 'none', stage: 0 })
    expect(nextStuckAction({ ...base, idleMs: STUCK_NUDGE_MS })).toEqual({ action: 'nudge', stage: 1 })
    expect(nextStuckAction({ ...base, stage: 1, sinceMarkMs: STUCK_STEP_GAP_MS - 1 }).action).toBe('none')
    expect(nextStuckAction({ ...base, stage: 1, sinceMarkMs: STUCK_STEP_GAP_MS })).toEqual({ action: 'resend', stage: 2 })
  })

  it('hands a non-PM owner to the PM (its ladder starts again) and leaves a PM-owned task for the person', () => {
    const after = { ...base, stage: 2, sinceMarkMs: STUCK_STEP_GAP_MS }
    expect(nextStuckAction(after)).toEqual({ action: 'reroute', stage: 0 })
    expect(nextStuckAction({ ...after, pmOwned: true })).toEqual({ action: 'notify', stage: STAGE_LEFT })
  })

  it('then checks slowly, three times at most', () => {
    expect(nextStuckAction({ ...base, stage: STAGE_LEFT, sinceMarkMs: STUCK_SLOW_CHECK_MS - 1 }).action).toBe('none')
    expect(nextStuckAction({ ...base, stage: STAGE_LEFT, sinceMarkMs: STUCK_SLOW_CHECK_MS })).toEqual({
      action: 'slow-check',
      stage: STAGE_LEFT + 1
    })
    expect(nextStuckAction({ ...base, stage: STAGE_LAST, sinceMarkMs: 10 * STUCK_SLOW_CHECK_MS }).action).toBe('none')
  })

  it('treats a broken stage as the start', () => {
    expect(nextStuckAction({ ...base, stage: Number.NaN, idleMs: STUCK_NUDGE_MS }).action).toBe('nudge')
    expect(nextStuckAction({ ...base, stage: -3, idleMs: STUCK_NUDGE_MS }).action).toBe('nudge')
  })
})

describe('nextStuckCheckAt', () => {
  it('names when each stage moves next, and nothing after the last slow check', () => {
    expect(nextStuckCheckAt({ lastAt: 100, stage: 0 })).toBe(100 + STUCK_NUDGE_MS)
    expect(nextStuckCheckAt({ lastAt: 100, markAt: 500, stage: 1 })).toBe(500 + STUCK_STEP_GAP_MS)
    expect(nextStuckCheckAt({ lastAt: 100, markAt: 500, stage: 2 })).toBe(500 + STUCK_STEP_GAP_MS)
    expect(nextStuckCheckAt({ lastAt: 100, markAt: 500, stage: STAGE_LEFT })).toBe(500 + STUCK_SLOW_CHECK_MS)
    expect(nextStuckCheckAt({ lastAt: 100, markAt: 500, stage: STAGE_LAST })).toBeUndefined()
  })
})

describe('API retries', () => {
  it('waits 1, 3, then 10 minutes, then gives up to the ladder', () => {
    expect(API_RETRY_DELAYS_MS).toEqual([60_000, 180_000, 600_000])
    expect(apiRetryDecision(undefined, 0)).toBe('none')
    const first = nextAgentErrorState(undefined, 'API Error: 529', 1_000)
    expect(apiRetryDecision(first, 1_000 + 59_999)).toBe('wait')
    expect(apiRetryDecision(first, 1_000 + 60_000)).toBe('retry')
    const retried = { ...first, retries: 1, retriedAt: 61_000 }
    expect(apiRetryDecision(retried, 100_000)).toBe('none')
    const again = nextAgentErrorState(retried, 'API Error: 529', 120_000)
    expect(again.retries).toBe(1)
    expect(apiRetryDecision(again, 120_000 + 179_999)).toBe('wait')
    expect(apiRetryDecision(again, 120_000 + 180_000)).toBe('retry')
    expect(apiRetryDecision({ ...again, retries: 3, retriedAt: undefined }, 10_000_000)).toBe('exhausted')
  })

  it('starts counting again after a long quiet spell', () => {
    const old = { reason: 'x', errorAt: 0, retries: 3, retriedAt: 10 }
    expect(nextAgentErrorState(old, 'y', 10 + API_RETRY_FORGET_MS)).toEqual({ reason: 'y', errorAt: 10 + API_RETRY_FORGET_MS, retries: 0 })
  })

  it('tells the session which retry this is', () => {
    expect(apiRetryPrompt('t-1', 'API Error: 500', 2)).toContain('Automatic retry 2 of 3')
  })
})

describe('isHung', () => {
  const now = 10_000_000
  it('needs a working turn and a screen quiet for 10 minutes', () => {
    expect(isHung({ activity: 'working', lastOutputAt: now - HANG_QUIET_MS, activityAt: 0, now })).toBe(true)
    expect(isHung({ activity: 'working', lastOutputAt: now - HANG_QUIET_MS + 1, activityAt: 0, now })).toBe(false)
    expect(isHung({ activity: 'finished', lastOutputAt: 0, activityAt: 0, now })).toBe(false)
    expect(isHung({ activity: 'working', lastOutputAt: undefined, activityAt: 0, now })).toBe(false)
    // A turn that just started counts from its start, not from old output.
    expect(isHung({ activity: 'working', lastOutputAt: 0, activityAt: now - 1_000, now })).toBe(false)
  })
})

describe('quotaPauseDue', () => {
  const pausedAt = 1_000_000_000
  it('Claude: due once a window that started after the pause is seen, or a full window passed', () => {
    const nextWindowReset = pausedAt + 60_000 + CLAUDE_WINDOW_MS
    expect(quotaPauseDue({ pausedAt, agent: 'claude', claudeResetAt: nextWindowReset, now: pausedAt + 2 * 60_000 + QUOTA_RESUME_SLACK_MS })).toBe(true)
    // The cutting window is still running.
    expect(quotaPauseDue({ pausedAt, agent: 'claude', claudeResetAt: pausedAt + 3_600_000, now: pausedAt + 60_000 })).toBe(false)
    // Its reset time has passed but the poll has not refreshed yet.
    expect(quotaPauseDue({ pausedAt, agent: 'claude', claudeResetAt: pausedAt + 3_600_000, now: pausedAt + 3_600_000 + QUOTA_RESUME_SLACK_MS })).toBe(true)
    expect(quotaPauseDue({ pausedAt, agent: undefined, claudeResetAt: null, now: pausedAt + CLAUDE_WINDOW_MS })).toBe(false)
    expect(quotaPauseDue({ pausedAt, agent: undefined, claudeResetAt: null, now: pausedAt + CLAUDE_WINDOW_MS + QUOTA_RESUME_SLACK_MS })).toBe(true)
  })

  it('other agents try again 30 minutes after the pause', () => {
    expect(quotaPauseDue({ pausedAt, agent: 'opencode', claudeResetAt: null, now: pausedAt + OTHER_AGENT_QUOTA_RETRY_MS - 1 })).toBe(false)
    expect(quotaPauseDue({ pausedAt, agent: 'opencode', claudeResetAt: null, now: pausedAt + OTHER_AGENT_QUOTA_RETRY_MS })).toBe(true)
  })
})

describe('PM round only when needed', () => {
  it('counts only tasks the PM can act on', () => {
    const tasks = [
      task({ id: 'a' }),
      task({ id: 'b', status: 'pending-question' }),
      task({ id: 'c', paused: { reason: 'budget', at: 1 } }),
      task({ id: 'd', status: 'backlog' }),
      task({ id: 'e', status: 'done' })
    ]
    expect(pmActionableTasks(tasks).map((t) => t.id)).toEqual(['a'])
  })

  it('skips a board that did not change and one with nothing to act on', () => {
    const tasks = [task({ id: 'a' }), task({ id: 'b', status: 'review' })]
    const signature = pmRoundSignature(tasks)
    expect(pmRoundNeeded(tasks, undefined)).toBe(true)
    expect(pmRoundNeeded(tasks, signature)).toBe(false)
    // Order does not matter; a status, owner, step or stuck stage does.
    expect(pmRoundNeeded([...tasks].reverse(), signature)).toBe(false)
    expect(pmRoundNeeded([task({ id: 'a', status: 'review' }), tasks[1] as OfficeTask], signature)).toBe(true)
    expect(pmRoundNeeded([task({ id: 'a', ownerRole: 'ba' }), tasks[1] as OfficeTask], signature)).toBe(true)
    expect(pmRoundNeeded([task({ id: 'a', status: 'pending-question' })], undefined)).toBe(false)
  })
})

describe('adviserToRefresh', () => {
  const long = ADVISER_FRESH_AT_TURNS
  it('picks the longest idle adviser that owns nothing open, never the Tester', () => {
    const advisers = [
      { role: 'ba', turns: long, working: false },
      { role: 'sa', turns: long + 10, working: false },
      { role: 'tester', turns: long + 50, working: false }
    ]
    expect(adviserToRefresh({ advisers, tasks: [], askingRoles: new Set() })).toBe('sa')
    expect(adviserToRefresh({ advisers, tasks: [task({ ownerRole: 'sa' })], askingRoles: new Set() })).toBe('ba')
    expect(adviserToRefresh({ advisers, tasks: [], askingRoles: new Set(['sa', 'ba']) })).toBeUndefined()
  })

  it('skips a working or short conversation, and the PM while it plans a task', () => {
    expect(adviserToRefresh({ advisers: [{ role: 'ba', turns: long - 1, working: false }], tasks: [], askingRoles: new Set() })).toBeUndefined()
    expect(adviserToRefresh({ advisers: [{ role: 'ba', turns: long, working: true }], tasks: [], askingRoles: new Set() })).toBeUndefined()
    const pm = [{ role: 'pm', turns: long, working: false }]
    expect(adviserToRefresh({ advisers: pm, tasks: [task({ status: 'planning' })], askingRoles: new Set() })).toBeUndefined()
    // A developer-held task (no ownerRole, past planning) does not tie up the PM.
    expect(adviserToRefresh({ advisers: pm, tasks: [task({ status: 'in-progress' })], askingRoles: new Set() })).toBe('pm')
  })
})

describe('D144 rules', () => {
  it('continues a day-budget pause once a new local day started', () => {
    const evening = new Date(2026, 11, 12, 23, 30).getTime()
    expect(dayBudgetPauseDue(evening, new Date(2026, 11, 12, 23, 59).getTime())).toBe(false)
    expect(dayBudgetPauseDue(evening, new Date(2026, 11, 13, 0, 0).getTime())).toBe(true)
  })

  it('resumes an OpenCode pause from the OpenCode Go windows when the poll is newer than the pause', () => {
    const pausedAt = 1_000_000
    const base = { pausedAt, agent: 'opencode' as const, claudeResetAt: null }
    const spent = { updatedAt: pausedAt + 1, windows: [{ usedPercentage: 100, resetsAt: pausedAt + 3_600_000 }] }
    // Still spent: wait, even past the 30-minute fallback.
    expect(quotaPauseDue({ ...base, opencode: spent, now: pausedAt + OTHER_AGENT_QUOTA_RETRY_MS })).toBe(false)
    // Its reset time passed.
    expect(quotaPauseDue({ ...base, opencode: spent, now: pausedAt + 3_600_000 + QUOTA_RESUME_SLACK_MS })).toBe(true)
    // A newer poll shows room again.
    expect(quotaPauseDue({ ...base, opencode: { updatedAt: pausedAt + 5, windows: [{ usedPercentage: 12, resetsAt: null }] }, now: pausedAt + 60_000 })).toBe(true)
    // A poll from before the pause says nothing: the 30-minute fallback.
    expect(quotaPauseDue({ ...base, opencode: { ...spent, updatedAt: pausedAt - 1 }, now: pausedAt + 60_000 })).toBe(false)
    expect(quotaPauseDue({ ...base, opencode: null, now: pausedAt + OTHER_AGENT_QUOTA_RETRY_MS })).toBe(true)
  })

  it('reminds after 1 hour and after 4 hours', () => {
    expect(QUESTION_REMIND_AT_MS).toEqual([3_600_000, 14_400_000])
    expect(questionReminderStage(0, 3_599_999)).toBe(0)
    expect(questionReminderStage(0, 3_600_000)).toBe(1)
    expect(questionReminderStage(0, 14_400_000)).toBe(2)
    expect(questionReminderBody(2, 5 * 3_600_000)).toBe('2 questions wait for your answer (5h). The task stays on hold until you answer.')
    expect(questionReminderBody(1, 60_000)).toContain('1 question waits for your answer (1h)')
  })

  it('finds work waiting behind tasks that cannot move by themselves', () => {
    const held = task({ id: 'held', title: 'Held', status: 'pending-question', developerSession: 'd1' })
    const paused = task({ id: 'paused', title: 'Paused', developerSession: 'd2', paused: { reason: 'budget', at: 1 } })
    const moving = task({ id: 'moving', title: 'Moving', developerSession: 'd3' })
    const queued = task({ id: 'queued', title: 'Queued', status: 'planning', queuedDeveloper: { name: 'Q', at: 1 } } as Partial<OfficeTask>)
    const scoped = task({ id: 'scoped', title: 'Scoped', developerSession: 'd4', scopeWait: ['held'] })
    const waits = stalledWaits([held, paused, queued, scoped], { slotsFull: true })
    expect(waits.map((wait) => [wait.taskId, wait.kind])).toEqual([
      ['queued', 'slot'],
      ['scoped', 'scope']
    ])
    expect(stalledWaitText(waits[0] as NonNullable<(typeof waits)[0]>)).toContain('"Held", "Paused" cannot move by itself')
    // One holder still moving: the queue will free up by itself.
    expect(stalledWaits([held, moving, queued], { slotsFull: true }).map((wait) => wait.taskId)).toEqual([])
    // A free slot: the queue starts it by itself, nothing to tell.
    expect(stalledWaits([held, paused, queued], { slotsFull: false }).map((wait) => wait.taskId)).toEqual([])
    expect(isStalled(task({ stuck: { role: 'pm', message: 'x; left for the person', at: 1, count: 3 } }))).toBe(true)
    expect(isStalled(moving)).toBe(false)
  })
})
