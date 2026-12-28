// D123 (#31): Settings > General: which events give a desktop notice, and quiet hours (off by default; the person
// sets them). A session's own mute is in the palette ("Mute notifications for this session").
import { useState, type ReactElement } from 'react'
import type { AppSettings, SettingsPatch, TraySettings } from '../../shared/types'
import { isTimeOfDay, quietNow } from '../../shared/notifyRules'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

type ReasonKey = 'notifyPermission' | 'notifyDone' | 'notifyIdle' | 'notifyBell'
export const NOTIFY_REASONS: readonly (readonly [ReasonKey, string])[] = [
  ['notifyPermission', 'Asks for permission or a question'],
  ['notifyDone', 'Finished a turn'],
  ['notifyIdle', 'Waits for input'],
  ['notifyBell', 'Rings the bell']
]

export function NotifyRulesBlock({ settings, applyPatch }: {
  readonly settings: AppSettings
  readonly applyPatch: (patch: SettingsPatch) => Promise<void>
}): ReactElement {
  const tray = settings.tray
  const set = (patch: Partial<TraySettings>): void => { void applyPatch({ tray: patch }) }
  const [start, setStart] = useState(tray.quietStart)
  const [end, setEnd] = useState(tray.quietEnd)
  const commitTime = (key: 'quietStart' | 'quietEnd', value: string): void => {
    if (isTimeOfDay(value) && value !== tray[key]) set({ [key]: value })
  }
  const quiet = quietNow(tray, new Date())
  return (
    <div className="flex flex-col gap-2" data-notify-rules="">
      <span className="text-[12px] text-muted-foreground">Notify me when a session…</span>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
        {NOTIFY_REASONS.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 text-[13px]">
            <Checkbox
              data-notify-reason={key}
              checked={tray[key]}
              disabled={!tray.desktopNotifications}
              onCheckedChange={(checked): void => set({ [key]: checked === true })}
            />
            {label}
          </label>
        ))}
      </div>
      <div className="flex items-center justify-between gap-3 pt-1">
        <Label htmlFor="general-quiet-hours" className="text-[13px] font-medium text-foreground">
          Quiet hours
          {quiet ? <span data-quiet-now="" className="ml-2 rounded-sm bg-muted px-1 text-[10px] font-normal text-muted-foreground">quiet now</span> : null}
        </Label>
        <Switch id="general-quiet-hours" data-quiet-hours="" checked={tray.quietHoursEnabled} onCheckedChange={(checked: boolean): void => set({ quietHoursEnabled: checked })} />
      </div>
      {tray.quietHoursEnabled ? (
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <span className="text-muted-foreground">From</span>
          <input
            type="time"
            aria-label="Quiet hours start"
            data-quiet-start=""
            value={start}
            className="rounded-md border border-border bg-background px-2 py-0.5 text-xs text-foreground"
            onChange={(e): void => setStart(e.target.value)}
            onBlur={(): void => commitTime('quietStart', start)}
          />
          <span className="text-muted-foreground">to</span>
          <input
            type="time"
            aria-label="Quiet hours end"
            data-quiet-end=""
            value={end}
            className="rounded-md border border-border bg-background px-2 py-0.5 text-xs text-foreground"
            onChange={(e): void => setEnd(e.target.value)}
            onBlur={(): void => commitTime('quietEnd', end)}
          />
          <label className="ml-2 flex items-center gap-2">
            <Checkbox data-quiet-sounds="" checked={tray.quietSilencesSounds} onCheckedChange={(checked): void => set({ quietSilencesSounds: checked === true })} />
            Also silence sounds
          </label>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        No desktop notice during quiet hours (a window that crosses midnight, like 22:00 to 07:00, works). The bell and badges in the app stay.
      </p>
    </div>
  )
}
