// D156: the quick-prompt wheel (like a game's ping wheel). Drawn only while G is held in a terminal; costs nothing
// otherwise. The pointer picks the slot in its direction; G up, a click on a slot or 1..8 sends it; Esc, a click
// outside or G up in the middle cancels.
import { useEffect, useRef, useSyncExternalStore, type ReactElement } from 'react'
import { CornerDownLeft, PencilLine } from 'lucide-react'
import type { Id, RuntimeState, StoreData } from '../../shared/types'
import { cn } from '../lib/utils'
import { showToast } from '../shell/toastBus'
import { effectiveMode, readQuickPromptPrefs, subscribeQuickPromptPrefs } from './quickPromptPrefs'
import { deliverQuickPrompt } from './quickPromptSend'
import { closeWheel, currentWheel, hoveredSlot, pickWheel, setWheelDeliver, startPointerTracking, subscribeWheel, wheelTerminal } from './wheelBus'
import { slotOffset, WHEEL_RADIUS } from './wheelGeometry'

export interface QuickPromptWheelProps {
  readonly data: StoreData | null
  readonly runtime: ReadonlyMap<Id, RuntimeState>
}

export function QuickPromptWheel({ data, runtime }: QuickPromptWheelProps): ReactElement | null {
  const wheel = useSyncExternalStore(subscribeWheel, currentWheel, currentWheel)
  // The highlighted slot is its own snapshot: a pointer move changes it without changing the wheel object.
  const hovered = useSyncExternalStore(subscribeWheel, hoveredSlot, hoveredSlot)
  const prefs = useSyncExternalStore(subscribeQuickPromptPrefs, readQuickPromptPrefs, readQuickPromptPrefs)
  const latest = useRef({ data, runtime })
  latest.current = { data, runtime }

  useEffect((): (() => void) => {
    startPointerTracking()
    setWheelDeliver((index, targetId): void => {
      const current = readQuickPromptPrefs()
      const prompt = current.prompts[index]
      if (prompt === undefined) return
      const { data: store, runtime: states } = latest.current
      void deliverQuickPrompt(targetId, prompt.text, effectiveMode(prompt, current), {
        session: store?.sessions.find((s) => s.id === targetId),
        run: states.get(targetId)?.run,
        terminal: wheelTerminal(targetId),
        sendPrompt: (id, text): Promise<string> => window.api.sendPromptToSession(id, text),
        later: (fn, ms): void => { setTimeout(fn, ms) }
      }).then((result): void => {
        showToast(result.ok ? 'ok' : 'error', result.ok ? `${prompt.label}: ${result.message}` : result.message)
      })
    })
    return (): void => setWheelDeliver(null)
  }, [])

  if (wheel === null) return null
  const prompts = prefs.prompts.slice(0, wheel.count)
  const target = data?.sessions.find((s) => s.id === wheel.targetId)
  const size = WHEEL_RADIUS * 2 + 40

  return (
    <div
      className="fixed inset-0 z-[70]"
      data-quick-wheel=""
      data-quick-wheel-target={wheel.targetId}
      onPointerDown={(event): void => {
        // Keep the keyboard in the terminal (the G key-up and the inserted prompt go there).
        event.preventDefault()
        if (event.target === event.currentTarget) closeWheel()
      }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute rounded-full border border-border/70 bg-background/55 shadow-xl backdrop-blur-[2px]"
        style={{ left: wheel.center.x - size / 2, top: wheel.center.y - size / 2, width: size, height: size }}
      />
      <div
        className="pointer-events-none absolute flex size-14 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border border-border bg-popover text-center text-[10px] leading-tight text-muted-foreground shadow"
        style={{ left: wheel.center.x, top: wheel.center.y }}
      >
        <span className="font-mono text-[13px] font-semibold text-foreground">G</span>
        <span className="max-w-[52px] truncate" data-quick-wheel-target-name="">{target?.name ?? ''}</span>
      </div>
      {prompts.length === 0 ? (
        <div
          role="status"
          className="absolute -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow"
          style={{ left: wheel.center.x, top: wheel.center.y + 44 }}
        >
          No quick prompts yet. Add them in Settings, Quick prompts.
        </div>
      ) : null}
      <div role={prompts.length > 0 ? 'menu' : undefined} aria-label={prompts.length > 0 ? `Quick prompts for ${target?.name ?? 'this session'}` : undefined}>
        {prompts.map((prompt, index) => {
          const offset = slotOffset(index, prompts.length)
          const mode = effectiveMode(prompt, prefs)
          const active = hovered === index
          return (
            <button
              key={prompt.id}
              type="button"
              role="menuitem"
              data-quick-slot={index}
              data-quick-slot-active={active ? 'true' : undefined}
              title={prompt.text}
              className={cn(
                'absolute flex max-w-[150px] -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-medium shadow-md transition-colors',
                active ? 'border-ring bg-primary text-primary-foreground' : 'border-border bg-popover text-popover-foreground hover:bg-accent'
              )}
              style={{ left: wheel.center.x + offset.x, top: wheel.center.y + offset.y }}
              onPointerDown={(event): void => {
                event.preventDefault()
                event.stopPropagation()
                pickWheel(index)
              }}
            >
              <span className={cn('font-mono text-[10px]', active ? 'opacity-80' : 'text-muted-foreground')}>{index + 1}</span>
              <span className="truncate">{prompt.label}</span>
              {mode === 'run'
                ? <CornerDownLeft className="size-3 shrink-0 opacity-70" aria-label="sends and runs" />
                : <PencilLine className="size-3 shrink-0 opacity-70" aria-label="puts it in the input" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}
