// Office task parsing: the flow route copied onto a task when it is submitted (D121, D122).
// A broken route is dropped whole; the task keeps the route id it was given, so the flow still runs.

import { isRecord } from '../../../shared/guards'
import type { OfficeFlowRoute, OfficeFlowStep } from '../../../shared/officeTypes'
import { isAdvisorRole, OFFICE_EFFORTS, OFFICE_FLOW_NOTE_MAX, OFFICE_FLOW_STEP_KINDS, OFFICE_FLOW_STEPS_MAX } from '../../../shared/officeTypes'
import { parseFlowRouteId, parseIntent } from './parse'

/** D122: a route step from a copied route; broken parts are dropped where they are optional. */
export function parseFlowRouteStep(value: unknown): OfficeFlowStep | undefined {
  if (!isRecord(value)) return undefined
  if (!(OFFICE_FLOW_STEP_KINDS as readonly unknown[]).includes(value.kind)) return undefined
  if (value.role !== undefined && !isAdvisorRole(value.role)) return undefined
  if (value.landMode !== undefined && value.landMode !== 'merge' && value.landMode !== 'pr') return undefined
  if (value.when !== undefined && value.when !== 'always' && value.when !== 'risky') return undefined
  if (
    value.timeoutMinutes !== undefined &&
    (typeof value.timeoutMinutes !== 'number' ||
      !Number.isInteger(value.timeoutMinutes) ||
      value.timeoutMinutes < 1 ||
      value.timeoutMinutes > 10080)
  ) {
    return undefined
  }
  if (value.effort !== undefined && !(OFFICE_EFFORTS as readonly unknown[]).includes(value.effort)) return undefined
  if (value.model !== undefined && typeof value.model !== 'string') return undefined
  if (value.note !== undefined && typeof value.note !== 'string') return undefined
  const note = typeof value.note === 'string' ? value.note.trim().slice(0, OFFICE_FLOW_NOTE_MAX) : ''
  return {
    kind: value.kind as OfficeFlowStep['kind'],
    ...(value.role !== undefined ? { role: value.role } : {}),
    ...(value.landMode !== undefined ? { landMode: value.landMode } : {}),
    ...(note.length > 0 ? { note } : {}),
    ...(value.when !== undefined ? { when: value.when } : {}),
    ...(value.timeoutMinutes !== undefined ? { timeoutMinutes: value.timeoutMinutes } : {}),
    ...(value.model !== undefined ? { model: value.model } : {}),
    ...(value.effort !== undefined ? { effort: value.effort } : {})
  } as OfficeFlowStep
}

/** D122: the route copied onto a task at submit, or undefined when it is broken (the task keeps flowRouteId). */
export function parseFlowRoute(value: unknown): OfficeFlowRoute | undefined {
  if (!isRecord(value)) return undefined
  const id = parseFlowRouteId(value.id)
  if (id === undefined || typeof value.name !== 'string' || value.name.trim().length === 0) return undefined
  if (!isRecord(value.match)) return undefined
  const intent = value.match.intent === undefined ? undefined : parseIntent(value.match.intent)
  if (value.match.intent !== undefined && intent === undefined) return undefined
  let keywords: string[] | undefined
  if (value.match.keywords !== undefined) {
    if (!Array.isArray(value.match.keywords) || value.match.keywords.length > 20) return undefined
    keywords = []
    for (const entry of value.match.keywords) {
      if (typeof entry !== 'string') return undefined
      const keyword = entry.trim().toLowerCase()
      if (keyword.length === 0 || keyword.length > 40) return undefined
      keywords.push(keyword)
    }
  }
  if (!Array.isArray(value.steps) || value.steps.length === 0 || value.steps.length > OFFICE_FLOW_STEPS_MAX) {
    return undefined
  }
  const steps: OfficeFlowStep[] = []
  for (const entry of value.steps) {
    const step = parseFlowRouteStep(entry)
    if (step === undefined) return undefined
    steps.push(step)
  }
  return {
    id,
    name: value.name.trim().slice(0, 60),
    match: {
      ...(intent !== undefined ? { intent } : {}),
      ...(keywords !== undefined && keywords.length > 0 ? { keywords } : {})
    },
    steps
  }
}

