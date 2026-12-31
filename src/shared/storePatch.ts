// D151 Wave 5 (M4): a store change goes to the windows as a patch (the sessions that changed, the ones removed, the
// new order when it moved, and the other top-level parts that changed) instead of the whole store. The reducers keep
// the object of every untouched session, so "changed" is a reference check. Each patch names the revision it builds
// on; a window that has another revision (it missed one, or just opened) reads the whole store again instead.
import type { Id, Session, StoreData } from './types'

export interface StorePatch {
  readonly rev: number
  readonly base: number
  readonly upsert: readonly Session[]
  readonly remove: readonly Id[]
  /** Present when the order of the sessions changed (all ids, new order). */
  readonly order?: readonly Id[]
  /** Top-level parts other than `sessions` that changed (whole values). */
  readonly top: Partial<Omit<StoreData, 'sessions'>>
}

export function diffStore(prev: StoreData, next: StoreData, base: number, rev: number): StorePatch {
  const before = new Map(prev.sessions.map((s) => [s.id, s]))
  const upsert: Session[] = []
  for (const session of next.sessions) {
    if (before.get(session.id) !== session) upsert.push(session)
  }
  const nextIds = new Set(next.sessions.map((s) => s.id))
  const remove = prev.sessions.filter((s) => !nextIds.has(s.id)).map((s) => s.id)
  const prevOrder = prev.sessions.map((s) => s.id).filter((id) => nextIds.has(id))
  const nextOrderKnown = next.sessions.map((s) => s.id).filter((id) => before.has(id))
  const moved = prevOrder.length !== nextOrderKnown.length || prevOrder.some((id, i) => id !== nextOrderKnown[i])
  const added = next.sessions.some((s) => !before.has(s.id))
  const top: Record<string, unknown> = {}
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)])
  for (const key of keys) {
    if (key === 'sessions') continue
    const a = (prev as unknown as Record<string, unknown>)[key]
    const b = (next as unknown as Record<string, unknown>)[key]
    if (a !== b) top[key] = b
  }
  return {
    rev,
    base,
    upsert,
    remove,
    ...(moved || added ? { order: next.sessions.map((s) => s.id) } : {}),
    top: top as StorePatch['top']
  }
}

/** The store after the patch. Sessions keep their object when the patch did not touch them. */
export function applyStorePatch(current: StoreData, patch: StorePatch): StoreData {
  const byId = new Map(current.sessions.map((s) => [s.id, s]))
  for (const id of patch.remove) byId.delete(id)
  for (const session of patch.upsert) byId.set(session.id, session)
  const order = patch.order ?? current.sessions.map((s) => s.id).filter((id) => byId.has(id))
  const sessions = order.map((id) => byId.get(id)).filter((s): s is Session => s !== undefined)
  const changed = patch.upsert.length > 0 || patch.remove.length > 0 || patch.order !== undefined
  const next: Record<string, unknown> = { ...current, ...(changed ? { sessions } : {}) }
  for (const [key, value] of Object.entries(patch.top)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next as unknown as StoreData
}

/** True when a patch carries nothing (no send needed). */
export function isEmptyPatch(patch: StorePatch): boolean {
  return patch.upsert.length === 0 && patch.remove.length === 0 && patch.order === undefined && Object.keys(patch.top).length === 0
}
