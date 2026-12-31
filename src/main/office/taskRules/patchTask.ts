// Office task rules: the Tech Lead patch of one task, its status, its fields and its timeline (D101-D106).
// A finished task cannot change status; only a cancelled one reopens, and only to a status that can work.

import type { OfficeTask, OfficeTaskPatch } from '../officeContract'
import { isAdvisorRole } from '../../../shared/officeTypes'
import {
  parseAttempt,
  parseBriefPath,
  parseBudgetUsd,
  parseFlowRouteId,
  parseFlowStep,
  parseFlowVersion,
  parsePriority,
  parseReviewed,
  parseScope,
  parseSize,
  parseSyncBase,
  parseTaskIds
} from './parse'
import {
  parseAcceptance,
  parseLanded,
  parsePaused,
  parsePlan,
  parsePr,
  parseQueuedDeveloper,
  parseReport,
  parseReview,
  parseRisk,
  parseStuck,
  parseStep,
  parseTest
} from './parseRecords'
import { parseFlowRoute } from './parseFlow'
import { isActiveStatus, isFinishedTask, isTaskStatus } from './status'
import {
  TASK_CONSULTED_MAX,
  TASK_DEPENDS_MAX,
  TASK_DESCRIPTION_MAX,
  TASK_EVENTS_MAX,
  TASK_EVENT_TEXT_MAX,
  TASK_ID_MAX,
  TASK_NOTE_MAX,
  TASK_NOTES_MAX,
  TASK_TITLE_MAX
} from './limits'

/**
 * Applies the Tech Lead's patch: status, developer session, hold state, last step, report, repo, one consulted adviser,
 * the Tester's verdict, the plan, the landing record and/or one note. A finished task cannot change status; D104 adds
 * reopening, which only works on a cancelled task and only with an active status. A blank developer session or repo
 * clears it. D105 adds the pause, priority, review mark and spend cap, and lets the Test stale mark be set or cleared.
 * D106: repoIds are set on create only; patching repoId leaves them alone.
 */
export function patchTask(
  list: readonly OfficeTask[],
  id: string,
  patch: OfficeTaskPatch,
  now: number
): { readonly list: readonly OfficeTask[]; readonly task: OfficeTask } {
  const current = list.find((task) => task.id === id)
  if (current === undefined) throw new Error(`No task with id ${id}.`)

  const reopening = patch.reopen === true
  if (patch.status !== undefined && !isTaskStatus(patch.status)) {
    throw new Error(`Unknown task status ${String(patch.status)}.`)
  }
  // D105: only a new task starts in the backlog; nothing moves back into it once it is being worked on.
  if (patch.status === 'backlog' && current.status !== 'backlog') {
    throw new Error(`Task ${current.id} cannot move into the backlog; only a new task starts there.`)
  }
  if (reopening) {
    // D104: reopening is the one way back, and only for work the person cancelled by mistake.
    if (current.status === 'done') throw new Error(`Task ${current.id} is done and cannot be reopened.`)
    if (current.status !== 'cancelled') {
      throw new Error(`Task ${current.id} is ${current.status}; only a cancelled task can be reopened.`)
    }
    if (patch.status === undefined) throw new Error(`Reopening task ${current.id} needs the status to go back to.`)
    if (!isActiveStatus(patch.status)) throw new Error(`Task ${current.id} cannot be reopened as ${patch.status}.`)
  } else if (patch.status !== undefined && isFinishedTask(current) && patch.status !== current.status) {
    throw new Error(`Task ${current.id} is ${current.status} and cannot be reopened.`)
  }

  // D105: a backlog task's text can still change (a GitHub issue re-import); once work started it is the brief.
  if ((patch.title !== undefined || patch.description !== undefined) && current.status !== 'backlog') {
    throw new Error(`Task ${current.id} is ${current.status}; only a backlog task's title and description can change.`)
  }
  if (patch.title !== undefined && (typeof patch.title !== 'string' || patch.title.trim().length === 0)) {
    throw new Error('A task needs a title.')
  }
  const title = patch.title !== undefined ? patch.title.trim().slice(0, TASK_TITLE_MAX) : current.title
  const description =
    patch.description !== undefined ? String(patch.description).trim().slice(0, TASK_DESCRIPTION_MAX) : current.description

  const note = typeof patch.note === 'string' ? patch.note.trim().slice(0, TASK_NOTE_MAX) : ''
  const notes = note.length > 0 ? [...current.notes, note].slice(-TASK_NOTES_MAX) : current.notes

  // D102: going on hold remembers where from, so answering every question can put the task back there.
  const status = patch.status ?? current.status

  let developerSession = current.developerSession
  if (patch.developerSession !== undefined) {
    developerSession = typeof patch.developerSession === 'string' ? patch.developerSession.trim() : ''
  }
  let testerSession = current.testerSession
  if (patch.testerSession !== undefined) {
    testerSession = typeof patch.testerSession === 'string' ? patch.testerSession.trim() : ''
  }
  let ownerRole = current.ownerRole
  if (patch.ownerRole !== undefined) {
    if (patch.ownerRole === null) {
      ownerRole = undefined
    } else if (!isAdvisorRole(patch.ownerRole)) {
      throw new Error(`Unknown owner role ${String(patch.ownerRole)}.`)
    } else {
      ownerRole = patch.ownerRole
    }
  }
  if (status === 'done' || status === 'cancelled') ownerRole = undefined

  let intent = current.intent
  if (patch.intent !== undefined) {
    if (patch.intent !== 'build' && patch.intent !== 'test') {
      throw new Error(`Unknown intent ${String(patch.intent)}.`)
    }
    intent = patch.intent
  }

  let repoId = current.repoId
  if (patch.repoId !== undefined) {
    repoId = typeof patch.repoId === 'string' ? patch.repoId.trim().slice(0, TASK_ID_MAX) : ''
  }

  // D105: a backlog task waits for the person: it can only start (planning) or be cancelled, never jump ahead.
  if (current.status === 'backlog' && status !== 'backlog' && status !== 'planning' && status !== 'cancelled') {
    throw new Error(`A backlog task can only start (planning) or be cancelled, not move to ${status}.`)
  }
  let heldFrom = current.heldFrom
  if (patch.heldFrom !== undefined) {
    if (patch.heldFrom === null) {
      heldFrom = undefined
    } else if (!isTaskStatus(patch.heldFrom) || patch.heldFrom === 'pending-question') {
      throw new Error(`Cannot hold task ${current.id} from ${String(patch.heldFrom)}.`)
    } else {
      heldFrom = patch.heldFrom
    }
  } else if (patch.status === 'pending-question' && current.status !== 'pending-question') {
    heldFrom = current.status
  }

  let lastStep = current.lastStep
  if (patch.lastStep !== undefined) {
    lastStep = parseStep(patch.lastStep)
    if (lastStep === undefined) {
      throw new Error('A task step needs a session, a label, a prompt and a time.')
    }
  }

  let report = current.report
  if (patch.report !== undefined) {
    report = parseReport(patch.report)
    if (report === undefined) throw new Error('A task report needs a summary and a time.')
  }

  // D103: the task remembers who advised it, so the screen can show it; asking the same adviser twice adds nothing.
  let consulted = current.consulted
  if (patch.consulted !== undefined) {
    if (!isAdvisorRole(patch.consulted)) throw new Error(`Unknown adviser role ${String(patch.consulted)}.`)
    const roles = consulted ?? []
    consulted = roles.includes(patch.consulted) ? roles : [...roles, patch.consulted].slice(0, TASK_CONSULTED_MAX)
  }

  let test = current.test
  if (patch.test !== undefined) {
    test = parseTest(patch.test)
    if (test === undefined) throw new Error('A test result needs a verdict (pass or fail), a summary and a time.')
  }

  // D105: patching false removes the stale mark; a new verdict means the Tester looked at the code again.
  let testStale = current.testStale
  if (patch.testStale !== undefined) testStale = patch.testStale === true ? true : undefined
  if (patch.test !== undefined) testStale = undefined

  let plan = current.plan
  if (patch.plan !== undefined) {
    plan = parsePlan(patch.plan)
    if (plan === undefined) {
      throw new Error('A task plan needs its text, a time and a status (waiting, approved or changes-requested).')
    }
  }

  let landed = current.landed
  if (patch.landed !== undefined) {
    landed = parseLanded(patch.landed)
    if (landed === undefined) throw new Error('A landing record needs the merge message and a time.')
  }

  // D105: a pause says why nobody works on the task; clearing it is a resume, and the timeline names both.
  let paused = current.paused
  let pauseEvent: string | undefined
  if (patch.paused !== undefined) {
    if (patch.paused === null) {
      if (paused !== undefined) pauseEvent = 'Resumed'
      paused = undefined
    } else {
      const next = parsePaused(patch.paused)
      if (next === undefined) throw new Error('A pause needs a reason (restart, quota or budget) and a time.')
      paused = next
      pauseEvent = `Paused: ${next.reason}`
    }
  }
  // A finished task is never paused: nobody would ever continue it, so the status change ends the pause on its own.
  if (status === 'done' || status === 'cancelled') {
    if (paused !== undefined) pauseEvent = undefined
    paused = undefined
  }

  let stuck = current.stuck
  if (patch.stuck !== undefined) {
    if (patch.stuck === null) {
      stuck = undefined
    } else {
      const next = parseStuck(patch.stuck)
      if (next === undefined) throw new Error('A stuck marker needs role, message, time and count.')
      stuck = next
    }
  }
  if (status === 'done' || status === 'cancelled') stuck = undefined

  let priority = current.priority
  if (patch.priority !== undefined) {
    priority = parsePriority(patch.priority)
    if (priority === undefined) throw new Error('A task priority must be 0, 1, 2 or 3.')
  }

  let reviewed = current.reviewed
  if (patch.reviewed !== undefined) {
    reviewed = parseReviewed(patch.reviewed)
    if (reviewed === undefined) throw new Error('A review mark needs the time it was made.')
  }

  let budgetUsd = current.budgetUsd
  if (patch.budgetUsd !== undefined) {
    budgetUsd = parseBudgetUsd(patch.budgetUsd)
    if (budgetUsd === undefined) throw new Error('A task budget must be a number of USD, 0 or more.')
  }

  // D120: acceptance criteria, the review, the PR, the dispatch counter and the queue are patched by the tools.
  let acceptance = current.acceptance
  if (patch.acceptance !== undefined) acceptance = parseAcceptance(patch.acceptance)

  let review = current.review
  if (patch.review !== undefined) {
    review = parseReview(patch.review)
    if (review === undefined) {
      throw new Error('A review needs a verdict (approve or changes), a summary, a time and an adviser role.')
    }
  }

  let pr = current.pr
  if (patch.pr !== undefined) {
    if (patch.pr === null) {
      pr = undefined
    } else {
      pr = parsePr(patch.pr)
      if (pr === undefined) throw new Error('A PR needs a url, a number, a state, its checks and a checked time.')
    }
  }

  let attempt = current.attempt
  if (patch.attempt !== undefined) {
    attempt = parseAttempt(patch.attempt)
    if (attempt === undefined) throw new Error('A task attempt must be a whole number of 1 or more.')
  }

  let queuedDeveloper = current.queuedDeveloper
  if (patch.queuedDeveloper !== undefined) {
    if (patch.queuedDeveloper === null) {
      queuedDeveloper = undefined
    } else {
      queuedDeveloper = parseQueuedDeveloper(patch.queuedDeveloper)
      if (queuedDeveloper === undefined) throw new Error('A queued developer needs a name and a time.')
    }
  }

  let briefPath = current.briefPath
  if (patch.briefPath !== undefined) {
    briefPath = patch.briefPath === null ? undefined : parseBriefPath(patch.briefPath)
  }

  let budgetWarned = current.budgetWarned
  if (patch.budgetWarned !== undefined) budgetWarned = patch.budgetWarned === true ? true : undefined
  // D121: the flow route and the step in progress are patched by the wiring at submit and on every move.
  let flowRouteId = current.flowRouteId
  if (patch.flowRouteId !== undefined) {
    flowRouteId = patch.flowRouteId === null ? undefined : parseFlowRouteId(patch.flowRouteId)
  }
  let flowStep = current.flowStep
  if (patch.flowStep !== undefined) flowStep = parseFlowStep(patch.flowStep)
  // D122: the copied route, its plan version, size, scope, scope waits, risk, base sync and adviser cost are patched
  // by the flow wiring and the PM's tools; null clears each field whose patch type allows it.
  let flowRoute = current.flowRoute
  if (patch.flowRoute !== undefined) {
    if (patch.flowRoute === null) {
      flowRoute = undefined
    } else {
      flowRoute = parseFlowRoute(patch.flowRoute)
      if (flowRoute === undefined) throw new Error('A flow route needs an id, a name, a match and its steps.')
    }
  }
  let flowVersion = current.flowVersion
  if (patch.flowVersion !== undefined) {
    if (patch.flowVersion === null) {
      flowVersion = undefined
    } else {
      flowVersion = parseFlowVersion(patch.flowVersion)
      if (flowVersion === undefined) throw new Error('A flow version must be a whole number of 1 or more.')
    }
  }
  let size = current.size
  if (patch.size !== undefined) {
    size = parseSize(patch.size)
    if (size === undefined) throw new Error('A task size must be S, M or L.')
  }
  let scope = current.scope
  if (patch.scope !== undefined) scope = parseScope(patch.scope)
  let scopeWait = current.scopeWait
  if (patch.scopeWait !== undefined) {
    scopeWait = patch.scopeWait === null ? undefined : parseTaskIds(patch.scopeWait, TASK_DEPENDS_MAX)
  }
  let risk = current.risk
  if (patch.risk !== undefined) {
    if (patch.risk === null) {
      risk = undefined
    } else {
      risk = parseRisk(patch.risk)
      if (risk === undefined) throw new Error('A risk check needs whether it is risky, its reasons and a time.')
    }
  }
  let syncBase = current.syncBase
  if (patch.syncBase !== undefined) {
    syncBase = patch.syncBase === null ? undefined : parseSyncBase(patch.syncBase)
    if (patch.syncBase !== null && syncBase === undefined) {
      throw new Error('A base sync needs a time and the base branch.')
    }
  }
  let adviserCostUsd = current.adviserCostUsd
  if (patch.adviserCostUsd !== undefined) {
    adviserCostUsd = parseBudgetUsd(patch.adviserCostUsd)
    if (adviserCostUsd === undefined) throw new Error('The adviser cost must be a number of USD, 0 or more.')
  }
  if (status === 'done' || status === 'cancelled') queuedDeveloper = undefined

  // D104: the timeline records every status change and every note, so the drawer can tell the task's story.
  const timeline = [...(current.events ?? [])]
  if (status !== current.status) {
    timeline.push({
      at: now,
      text: reopening ? `Reopened: cancelled → ${status}` : `Status: ${current.status} → ${status}`
    })
  }
  if (pauseEvent !== undefined) timeline.push({ at: now, text: pauseEvent })
  if (note.length > 0) timeline.push({ at: now, text: note.slice(0, TASK_EVENT_TEXT_MAX) })
  const events = timeline.slice(-TASK_EVENTS_MAX)

  const task: OfficeTask = {
    id: current.id,
    title,
    description,
    status,
    ...(developerSession !== undefined && developerSession.length > 0 ? { developerSession } : {}),
    ...(testerSession !== undefined && testerSession.length > 0 ? { testerSession } : {}),
    notes,
    createdAt: current.createdAt,
    updatedAt: now,
    origin: current.origin,
    ...(current.parentId !== undefined ? { parentId: current.parentId } : {}),
    ...(current.ticketId !== undefined ? { ticketId: current.ticketId } : {}),
    ...(current.testRef !== undefined ? { testRef: current.testRef } : {}),
    ...(intent !== undefined ? { intent } : {}),
    ...(ownerRole !== undefined ? { ownerRole } : {}),
    ...(repoId !== undefined && repoId.length > 0 ? { repoId } : {}),
    // D106: a patch of repoId changes which repo the task shows, not the list it spans.
    ...(current.repoIds !== undefined ? { repoIds: current.repoIds } : {}),
    ...(heldFrom !== undefined ? { heldFrom } : {}),
    ...(lastStep !== undefined ? { lastStep } : {}),
    ...(report !== undefined ? { report } : {}),
    ...(consulted !== undefined && consulted.length > 0 ? { consulted } : {}),
    ...(test !== undefined ? { test } : {}),
    ...(events.length > 0 ? { events } : {}),
    ...(current.dependsOn !== undefined ? { dependsOn: current.dependsOn } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(landed !== undefined ? { landed } : {}),
    ...(paused !== undefined ? { paused } : {}),
    ...(stuck !== undefined ? { stuck } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(current.issue !== undefined ? { issue: current.issue } : {}),
    ...(reviewed !== undefined ? { reviewed } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(testStale ? { testStale } : {}),
    ...(acceptance !== undefined ? { acceptance } : {}),
    ...(review !== undefined ? { review } : {}),
    ...(pr !== undefined ? { pr } : {}),
    ...(attempt !== undefined ? { attempt } : {}),
    ...(queuedDeveloper !== undefined ? { queuedDeveloper } : {}),
    ...(briefPath !== undefined ? { briefPath } : {}),
    ...(budgetWarned ? { budgetWarned } : {}),
    ...(flowRouteId !== undefined ? { flowRouteId } : {}),
    ...(flowStep !== undefined ? { flowStep } : {}),
    ...(flowRoute !== undefined ? { flowRoute } : {}),
    ...(flowVersion !== undefined ? { flowVersion } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(scopeWait !== undefined ? { scopeWait } : {}),
    ...(risk !== undefined ? { risk } : {}),
    ...(syncBase !== undefined ? { syncBase } : {}),
    ...(adviserCostUsd !== undefined ? { adviserCostUsd } : {})
  }
  return { list: list.map((item) => (item.id === current.id ? task : item)), task }
}

