// D151 (#31): which attention events reach the person as a desktop notice and as a sound. Rules per reason (Settings >
// General), quiet hours (off by default; the person sets them) and a per-session mute. Shared by main (the gate) and
// the Settings screen (the "quiet now" hint). Pure.
import type { AttentionReason, SoundEvent, TraySettings } from './types'

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

/** "HH:MM", 24-hour. */
export function isTimeOfDay(value: unknown): value is string {
  return typeof value === 'string' && TIME_RE.test(value)
}

function minutesOf(value: string): number {
  const match = TIME_RE.exec(value)
  return match === null ? 0 : Number(match[1]) * 60 + Number(match[2])
}

/** True inside [start, end) local time; a window that crosses midnight (22:00-07:00) wraps; start = end is never quiet. */
export function inQuietHours(now: Date, start: string, end: string): boolean {
  const from = minutesOf(start)
  const to = minutesOf(end)
  if (from === to) return false
  const at = now.getHours() * 60 + now.getMinutes()
  return from < to ? at >= from && at < to : at >= from || at < to
}

export type NotifyRuleSettings = Pick<
  TraySettings,
  'notifyPermission' | 'notifyDone' | 'notifyIdle' | 'notifyBell' | 'quietHoursEnabled' | 'quietStart' | 'quietEnd' | 'quietSilencesSounds'
>

export function quietNow(settings: NotifyRuleSettings, now: Date): boolean {
  return settings.quietHoursEnabled && inQuietHours(now, settings.quietStart, settings.quietEnd)
}

/** Whether the person wants a desktop notice for this kind of event at all (the per-reason rules). */
export function reasonWanted(settings: NotifyRuleSettings, reason: AttentionReason | SoundEvent): boolean {
  if (reason === 'permission') return settings.notifyPermission
  if (reason === 'done') return settings.notifyDone
  if (reason === 'idle') return settings.notifyIdle
  if (reason === 'bell') return settings.notifyBell
  return false
}

export interface AttentionDelivery {
  readonly notice: boolean
  readonly sound: boolean
}

/** One attention event: a muted session gets neither; quiet hours stop notices (and sounds when chosen). */
export function attentionDelivery(settings: NotifyRuleSettings, reason: AttentionReason | SoundEvent, muted: boolean, now: Date): AttentionDelivery {
  if (muted) return { notice: false, sound: false }
  const quiet = quietNow(settings, now)
  return { notice: !quiet && reasonWanted(settings, reason), sound: !(quiet && settings.quietSilencesSounds) }
}
