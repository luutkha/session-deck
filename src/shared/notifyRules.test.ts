import { describe, expect, it } from 'vitest'
import { DEFAULT_APP_SETTINGS } from './types'
import { attentionDelivery, inQuietHours, isTimeOfDay, quietNow, reasonWanted } from './notifyRules'

const at = (h: number, m = 0): Date => new Date(2026, 11, 29, h, m)
const tray = DEFAULT_APP_SETTINGS.tray

describe('notification rules and quiet hours (D151 #31)', () => {
  it('reads HH:MM times', () => {
    expect(['00:00', '07:30', '23:59'].every(isTimeOfDay)).toBe(true)
    expect(['24:00', '7:30', '12:60', '', 'noon', 730].some(isTimeOfDay)).toBe(false)
  })

  it('quiet hours wrap past midnight, and start = end is never quiet', () => {
    expect(inQuietHours(at(23), '22:00', '07:00')).toBe(true)
    expect(inQuietHours(at(6, 59), '22:00', '07:00')).toBe(true)
    expect(inQuietHours(at(7), '22:00', '07:00')).toBe(false)
    expect(inQuietHours(at(13), '12:00', '14:00')).toBe(true)
    expect(inQuietHours(at(14), '12:00', '14:00')).toBe(false)
    expect(inQuietHours(at(3), '09:00', '09:00')).toBe(false)
  })

  it('defaults: off, permission and done notify, idle and bell do not', () => {
    expect(tray.quietHoursEnabled).toBe(false)
    expect(quietNow(tray, at(23))).toBe(false)
    expect(['permission', 'done', 'idle', 'bell', 'unread', 'quota'].map((r) => reasonWanted(tray, r as never))).toEqual([true, true, false, false, false, false])
  })

  it('a muted session gets nothing; quiet hours stop notices and, when chosen, sounds', () => {
    expect(attentionDelivery(tray, 'done', true, at(12))).toEqual({ notice: false, sound: false })
    const quiet = { ...tray, quietHoursEnabled: true }
    expect(attentionDelivery(quiet, 'permission', false, at(23))).toEqual({ notice: false, sound: false })
    expect(attentionDelivery({ ...quiet, quietSilencesSounds: false }, 'permission', false, at(23))).toEqual({ notice: false, sound: true })
    expect(attentionDelivery(quiet, 'permission', false, at(12))).toEqual({ notice: true, sound: true })
    expect(attentionDelivery({ ...tray, notifyDone: false }, 'done', false, at(12))).toEqual({ notice: false, sound: true })
  })
})
