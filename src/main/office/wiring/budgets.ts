// Office mode (D105): the budget caps — the spend of a task and of the day, the pause that follows and the
// day raise the person gives with Continue (D120).

import type { OfficeWiringContext } from './context'
import type { OfficeSettingsFile, OfficeTaskStatus } from '../../../shared/officeTypes'
import { isRecord } from '../../../shared/guards'
import type { OfficeTask } from '../officeContract'
import { budgetWarn, daySpend, localDayStart, taskSpend } from '../officeBudget'
import type { BudgetBreach } from '../officeBudget'
import { BUDGET_CHECK_MS, EXPIRED_APPROVAL_ANSWER, localDate } from './rules'

export interface CreateBudgetsDeps extends Pick<OfficeWiringContext, 'advisorRoles' | 'applyAnswers' | 'budgetStatePath' | 'deps' | 'drainDeveloperQueue' | 'io' | 'officeDir' | 'officeTasks' | 'questionHub' | 'readSettings' | 'reportError' | 'sessionsApi' | 'windowsFor'> {}

export interface CreateBudgetsCapability extends Pick<OfficeWiringContext, 'budgetPauses' | 'currentAdviserSessions' | 'readDayOverride' | 'dayCapInForce' | 'saveDayOverride' | 'inferBudgetScope' | 'checkBudget' | 'scheduleBudgetCheck' | 'stopBudgetCheck' | 'startBudgetCheck'> {}

export function createBudgets(ctx: CreateBudgetsDeps): CreateBudgetsCapability {

  const {
    advisorRoles,
    applyAnswers,
    budgetStatePath,
    deps,
    drainDeveloperQueue,
    io,
    officeDir,
    officeTasks,
    questionHub,
    readSettings,
    reportError,
    sessionsApi,
    windowsFor
  } = ctx

  /** D105: which budget breach paused a task in this run ('task' or 'day'); Continue needs it to raise a cap or the day. */
  const budgetPauses = new Map<string, 'task' | 'day'>()
  /** D120: the advisers' current sessions; daySpend counts their turns as the shared day spend too. */
  const currentAdviserSessions = (): readonly string[] =>
    advisorRoles().flatMap((role) => {
      const id = sessionsApi.findAdvisor(role)?.id
      return id === undefined ? [] : [id]
    })

  /**
   * D120: the day-cap override the person gave with Continue ({ day: 'YYYY-MM-DD', capUsd }). A file from another day
   * is ignored: the next day starts from the settings cap again.
   */
  const readDayOverride = (): { readonly day: string; readonly capUsd: number } | null => {
    try {
      const text = io.readFileSync(budgetStatePath)
      if (text === null) return null
      const parsed: unknown = JSON.parse(text)
      if (!isRecord(parsed)) return null
      if (typeof parsed.day !== 'string' || typeof parsed.capUsd !== 'number') return null
      if (!Number.isFinite(parsed.capUsd) || parsed.capUsd <= 0) return null
      if (parsed.day !== localDate(io.now())) return null
      return { day: parsed.day, capUsd: parsed.capUsd }
    } catch (error) {
      deps.onError('office budget state', error)
      return null
    }
  }
  let dayOverride = readDayOverride()
  /** D120: the local day the 80% day warning was already given (in memory; one notice per day). */
  let dayWarningDay: number | null = null

  /** D120: the day cap in force now: today's raise, else the settings. 0 = no cap. */
  const dayCapInForce = (): number =>
    dayOverride !== null && dayOverride.day === localDate(io.now())
      ? dayOverride.capUsd
      : readSettings().budget.perDayUsd

  /** D120: keeps a day raise across restarts; a failed write only reaches the banner (this run still honours it). */
  const saveDayOverride = async (capUsd: number): Promise<void> => {
    dayOverride = { day: localDate(io.now()), capUsd }
    try {
      await io.mkdir(officeDir)
      await io.writeFile(budgetStatePath, `${JSON.stringify(dayOverride, null, 2)}\n`)
    } catch (error) {
      deps.onError('office budget state', error)
    }
  }

  /**
   * D120: which cap a budget pause hit, for pauses written before `scope` was kept on the task: its own cap when its
   * spend reached it, else the day's. Undefined when neither is over (the old behaviour: raise the task's cap).
   */
  const inferBudgetScope = async (task: OfficeTask): Promise<'task' | 'day' | undefined> => {
    const tasks = await officeTasks.list()
    const budget = readSettings().budget
    const cap = task.budgetUsd ?? budget.perTaskUsd
    const spent = taskSpend(task, tasks, deps.turnsOf, io.now(), windowsFor(task.id))
    if (cap > 0 && spent !== undefined && spent >= cap) return 'task'
    const dayCap = dayCapInForce()
    if (dayCap > 0) {
      const total = daySpend(tasks, deps.turnsOf, localDayStart(io.now()), io.now(), currentAdviserSessions())
      if (total >= dayCap) return 'day'
    }
    return undefined
  }

  // ---- D105: budget caps and Claude's usage limit ---------------------------------------------------------------
  /** A task in one of these is spending (or would be): a pause can only stop active work. */
  const PAUSABLE_STATUSES: readonly OfficeTaskStatus[] = [
    'planning',
    'assigned',
    'in-progress',
    'pending-question',
    'review'
  ]

  /** The task and its active sub-tasks with their breach: one user task's work is paused as a whole. */
  async function pauseForBudget(breaches: readonly BudgetBreach[], tasks: readonly OfficeTask[]): Promise<void> {
    const byId = new Map(tasks.map((task) => [task.id, task]))
    const now = io.now()
    const paused = new Map<string, BudgetBreach>()
    for (const breach of breaches) {
      const task = byId.get(breach.taskId)
      if (task === undefined) continue
      for (const candidate of [task, ...tasks.filter((entry) => entry.parentId === task.id)]) {
        if (!PAUSABLE_STATUSES.includes(candidate.status)) continue
        // A paused task waits for the person already: pausing it again would only rewrite the same card.
        if (candidate.paused !== undefined) continue
        paused.set(candidate.id, breach)
      }
    }
    if (paused.size === 0) return

    for (const [id, breach] of paused) {
      budgetPauses.set(id, breach.reason)
      try {
        await officeTasks.update(id, {
          // D120: the scope is kept on the task, so Continue after a restart still knows the day was the cause.
          paused: { reason: 'budget', at: now, scope: breach.reason },
          note: 'Paused: the budget was reached'
        })
      } catch (error) {
        reportError('Office budget', error)
      }
    }

    // Stop the developers before they notice the pause: the same Esc Cancel uses.
    const sessions = new Set<string>()
    for (const id of paused.keys()) {
      const developerSession = byId.get(id)?.developerSession
      if (developerSession !== undefined) sessions.add(developerSession)
    }
    for (const sessionId of sessions) {
      try {
        await deps.runJarvisTool('press_keys', { session: sessionId, keys: ['esc'] })
      } catch (error) {
        deps.onError('office budget stop', error)
      }
    }

    const announced = new Set<string>()
    for (const breach of breaches) {
      if (announced.has(breach.taskId)) continue
      announced.add(breach.taskId)
      const title = byId.get(breach.taskId)?.title ?? breach.taskId
      deps.notify(
        'Office: budget reached',
        `${title} — $${breach.spent.toFixed(2)} / $${breach.cap.toFixed(2)}`
      )
      deps.playSound('office-question')
    }
  }

  /** D120: a root task has work of its own or of its sub-tasks (a day breach is charged only to those). */
  function hasAnySession(task: OfficeTask, tasks: readonly OfficeTask[]): boolean {
    if (task.developerSession !== undefined || task.testerSession !== undefined) return true
    return tasks.some(
      (child) =>
        child.parentId === task.id && (child.developerSession !== undefined || child.testerSession !== undefined)
    )
  }

  /**
   * D120: the budget breaches, with the adviser ask windows counted in a task's spend and the advisers' sessions in the
   * day's spend (officeBudget.budgetBreaches cannot take them).
   */
  function spendBreaches(
    tasks: readonly OfficeTask[],
    budget: OfficeSettingsFile['budget'],
    now: number,
    dayStart: number
  ): readonly BudgetBreach[] {
    const dayCap = dayCapInForce()
    const dayTotal = dayCap > 0 ? daySpend(tasks, deps.turnsOf, dayStart, now, currentAdviserSessions()) : 0
    const overDay = dayCap > 0 && dayTotal >= dayCap
    const breaches: BudgetBreach[] = []
    for (const task of tasks) {
      if (task.parentId !== undefined) continue
      if (!PAUSABLE_STATUSES.includes(task.status)) continue
      if (task.paused !== undefined) continue

      const cap = task.budgetUsd ?? budget.perTaskUsd
      if (cap > 0) {
        const spent = taskSpend(task, tasks, deps.turnsOf, now, windowsFor(task.id))
        if (spent !== undefined && spent >= cap) {
          breaches.push({ taskId: task.id, reason: 'task', spent, cap })
          continue
        }
      }
      if (overDay && hasAnySession(task, tasks)) {
        breaches.push({ taskId: task.id, reason: 'day', spent: dayTotal, cap: dayCap })
      }
    }
    return breaches
  }

  /** D120: the person hears once when a task (or the day) reaches the warning share, not again after every turn. */
  async function warnBudgets(
    tasks: readonly OfficeTask[],
    budget: OfficeSettingsFile['budget'],
    now: number,
    dayStart: number
  ): Promise<void> {
    const dayCap = dayCapInForce()
    if (dayCap > 0 && dayWarningDay !== dayStart) {
      const total = daySpend(tasks, deps.turnsOf, dayStart, now, currentAdviserSessions())
      if (budgetWarn(total, dayCap)) {
        dayWarningDay = dayStart
        deps.notify('Office: budget warning', "Office used 80% of today's budget")
      }
    }
    for (const task of tasks) {
      if (task.parentId !== undefined) continue
      if (!PAUSABLE_STATUSES.includes(task.status) || task.paused !== undefined) continue
      if (task.budgetWarned === true) continue
      const cap = task.budgetUsd ?? budget.perTaskUsd
      if (cap <= 0) continue
      const spent = taskSpend(task, tasks, deps.turnsOf, now, windowsFor(task.id))
      if (spent === undefined || !budgetWarn(spent, cap)) continue
      try {
        await officeTasks.update(task.id, { budgetWarned: true })
        deps.notify('Office: budget warning', `${task.title} used 80% of its budget`)
      } catch (error) {
        deps.onError('office budget warning', error)
      }
    }
  }

  /**
   * D122: an unanswered flow approval whose timeout came counts as a yes, through the same path a person's answer
   * takes. Only flow approvals expire (a risk approval has no expiresAt), so the risk gate is never bypassed here.
   */
  async function answerExpiredApprovals(): Promise<void> {
    const expired = await questionHub.expired(io.now())
    const flowApprovals = expired.filter(
      (question) => question.flow !== undefined && question.context.startsWith('[flow approval]')
    )
    if (flowApprovals.length === 0) return
    try {
      await applyAnswers(
        flowApprovals.map((question) => ({
          questionId: question.id,
          selected: ['yes'],
          text: EXPIRED_APPROVAL_ANSWER
        }))
      )
    } catch (error) {
      // A question answered by the person between the read and the write must not stop the budget check.
      deps.onError('office expired approval', error)
    }
  }

  /** D105: one budget check, on its timer; a task paused by it is never paused twice (the helper skips paused tasks). */
  async function checkBudget(): Promise<void> {
    // D122: an approval that timed out moves its flow on before the spend is checked.
    await answerExpiredApprovals()
    // D120: the periodic check also lets queued work start if a slot has freed (a crash or a manual close).
    await drainDeveloperQueue()
    const now = io.now()
    const dayStart = localDayStart(now)
    const budget = readSettings().budget
    const tasks = await officeTasks.list()
    await warnBudgets(tasks, budget, now, dayStart)
    const breaches = spendBreaches(tasks, budget, now, dayStart)
    if (breaches.length === 0) return
    await pauseForBudget(breaches, tasks)
  }

  let budgetTimer: ReturnType<typeof setTimeout> | null = null
  let budgetRunning = false

  const scheduleBudgetCheck = (): void => {
    budgetTimer = io.setTimeout(() => {
      budgetTimer = null
      void checkBudget()
        .catch((error: unknown) => deps.onError('office budget', error))
        .finally(() => {
          if (budgetRunning) scheduleBudgetCheck()
        })
    }, BUDGET_CHECK_MS)
  }

  /** D105: the budget timer runs only while the wiring is up. */
  const startBudgetCheck = (): void => {
    if (!budgetRunning) {
      budgetRunning = true
      scheduleBudgetCheck()
    }
  }

  const stopBudgetCheck = (): void => {
    budgetRunning = false
    if (budgetTimer !== null) {
      io.clearTimeout(budgetTimer)
      budgetTimer = null
    }
  }

  return {
    budgetPauses,
    currentAdviserSessions,
    readDayOverride,
    dayCapInForce,
    saveDayOverride,
    inferBudgetScope,
    checkBudget,
    scheduleBudgetCheck,
    stopBudgetCheck,
    startBudgetCheck
  }

}
