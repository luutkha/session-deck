// D123 (#30): Settings > Shortcuts. Each app shortcut has an "Anywhere" key and an "Outside the terminal" key. Change
// records the next key press (Esc cancels, Backspace or Delete clears the slot); a key another command or the system
// uses is refused with the reason. Kept per viewer; every window follows. Terminal keys are listed, fixed.
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Button } from '@/components/ui/button'
import { rendererPlatform } from '../platform'
import {
  comboFromEvent, comboProblem, currentBindings, defaultBindings, FIXED_KEYS, formatCombo, readOverrides, SHORTCUT_COMMANDS,
  subscribeShortcuts, writeOverrides, type ShortcutBindings, type ShortcutId
} from '../shortcuts/shortcutRegistry'

type Slot = keyof ShortcutBindings
const SLOTS: readonly (readonly [Slot, string])[] = [['anywhere', 'Anywhere'], ['outsideTerminal', 'Outside the terminal']]

function snapshot(): string {
  return JSON.stringify(currentBindings())
}

export function ShortcutsSection(): ReactElement {
  const platform = rendererPlatform()
  useSyncExternalStore(subscribeShortcuts, snapshot, snapshot)
  const bindings = currentBindings()
  const defaults = defaultBindings(platform)
  const [recording, setRecording] = useState<{ readonly id: ShortcutId; readonly slot: Slot } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const save = (id: ShortcutId, slot: Slot, combo: string | null): void => {
    const overrides = { ...readOverrides() }
    const next = { ...(overrides[id] ?? {}), [slot]: combo }
    if (next[slot] === defaults[id][slot]) delete next[slot]
    if (Object.keys(next).length === 0) delete overrides[id]
    else overrides[id] = next
    writeOverrides(overrides)
  }

  useEffect((): (() => void) | undefined => {
    if (recording === null) return undefined
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') { setRecording(null); return }
      if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        save(recording.id, recording.slot, null)
        setRecording(null)
        setError(null)
        return
      }
      const combo = comboFromEvent(event)
      if (combo === null) return
      const problem = comboProblem(combo, recording, currentBindings(), platform)
      if (problem !== null) { setError(problem); return }
      save(recording.id, recording.slot, combo)
      setError(null)
      setRecording(null)
    }
    window.addEventListener('keydown', onKey, true)
    return (): void => window.removeEventListener('keydown', onKey, true)
  }, [recording, platform])

  const changed = SHORTCUT_COMMANDS.some((c) => SLOTS.some(([slot]) => bindings[c.id][slot] !== defaults[c.id][slot]))

  return (
    <div className="flex flex-col gap-4" data-shortcuts-section="">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          "Anywhere" works inside the terminal too; "Outside the terminal" leaves that key to the program running there. Click a key to change it, then press the new keys (Esc cancels, Backspace removes it).
        </p>
        <Button type="button" size="xs" variant="outline" disabled={!changed} data-shortcuts-reset-all="" className="shrink-0 text-[11px]" onClick={(): void => { writeOverrides({}); setError(null) }}>
          Reset all
        </Button>
      </div>
      {error !== null ? <p role="alert" data-shortcut-error="" className="text-xs text-destructive">{error}</p> : null}
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-[11px] text-muted-foreground">
            <th className="py-1 font-normal">Command</th>
            {SLOTS.map(([slot, label]) => <th key={slot} className="py-1 font-normal">{label}</th>)}
            <th className="py-1" />
          </tr>
        </thead>
        <tbody>
          {SHORTCUT_COMMANDS.map((command) => {
            const custom = SLOTS.some(([slot]) => bindings[command.id][slot] !== defaults[command.id][slot])
            return (
              <tr key={command.id} data-shortcut-row={command.id} className="border-t border-border">
                <td className="py-1.5 pr-2">{command.label}</td>
                {SLOTS.map(([slot]) => {
                  const active = recording?.id === command.id && recording.slot === slot
                  return (
                    <td key={slot} className="py-1.5 pr-2">
                      <button
                        type="button"
                        data-shortcut-key={`${command.id}:${slot}`}
                        aria-label={`${command.label}, ${slot === 'anywhere' ? 'anywhere' : 'outside the terminal'}: ${formatCombo(bindings[command.id][slot])}. Change`}
                        className={active
                          ? 'rounded-md border border-ring bg-accent px-2 py-0.5 font-mono text-[11px] text-foreground'
                          : 'rounded-md border border-border px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-accent'}
                        onClick={(): void => { setError(null); setRecording(active ? null : { id: command.id, slot }) }}
                      >
                        {active ? 'Press keys…' : formatCombo(bindings[command.id][slot])}
                      </button>
                    </td>
                  )
                })}
                <td className="py-1.5 text-right">
                  {custom ? (
                    <Button type="button" size="xs" variant="ghost" data-shortcut-reset={command.id} className="text-[11px]" onClick={(): void => {
                      const overrides = { ...readOverrides() }
                      delete overrides[command.id]
                      writeOverrides(overrides)
                    }}>Reset</Button>
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="flex flex-col gap-1">
        <span className="text-[12px] font-medium">Terminal keys (fixed)</span>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
          {FIXED_KEYS.map(([label, keys]) => (
            <li key={label} className="flex justify-between gap-2"><span>{label}</span><span className="font-mono">{keys}</span></li>
          ))}
        </ul>
      </div>
    </div>
  )
}
