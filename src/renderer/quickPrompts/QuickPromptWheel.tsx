// D156: the quick-prompt wheel (like a game's ping wheel): a ring cut into 8 wedges around the mouse, one per prompt,
// empty wedges shown too. Drawn only while G is held in a terminal; costs nothing otherwise. The pointer picks the
// wedge in its direction; G up, a click on a wedge or 1..8 sends it; Esc, a click outside or G up in the middle cancel.
import { useEffect, useRef, useSyncExternalStore, type ReactElement } from 'react'
import { CornerDownLeft, PencilLine } from 'lucide-react'
import type { Id, RuntimeState, StoreData } from '../../shared/types'
import { cn } from '../lib/utils'
import { showToast } from '../shell/toastBus'
import { effectiveMode, readQuickPromptPrefs, subscribeQuickPromptPrefs } from './quickPromptPrefs'
import { sendQuickPick } from './quickPromptSend'
import { closeWheel, currentWheel, hoveredSlot, pickWheel, setWheelDeliver, startPointerTracking, subscribeWheel, wheelTerminal } from './wheelBus'
import { slotOffset, wedgePath, WHEEL_INNER_RADIUS, WHEEL_OUTER_RADIUS } from './wheelGeometry'

export interface QuickPromptWheelProps {
  readonly data: StoreData | null
  readonly runtime: ReadonlyMap<Id, RuntimeState>
}

/** The SVG is a square around the ring with 2 px for the stroke. */
const PAD = 2
const SIZE = (WHEEL_OUTER_RADIUS + PAD) * 2
const MID = WHEEL_OUTER_RADIUS + PAD

export function QuickPromptWheel({ data, runtime }: QuickPromptWheelProps): ReactElement | null {
  const wheel = useSyncExternalStore(subscribeWheel, currentWheel, currentWheel)
  // The highlighted wedge is its own snapshot: a pointer move changes it without changing the wheel object.
  const hovered = useSyncExternalStore(subscribeWheel, hoveredSlot, hoveredSlot)
  const prefs = useSyncExternalStore(subscribeQuickPromptPrefs, readQuickPromptPrefs, readQuickPromptPrefs)
  const latest = useRef({ data, runtime })
  latest.current = { data, runtime }

  useEffect((): (() => void) => {
    startPointerTracking()
    setWheelDeliver((index, opened): void => {
      const current = readQuickPromptPrefs()
      const prompt = current.prompts[index]
      if (prompt === undefined) return
      const { data: store, runtime: states } = latest.current
      void sendQuickPick(prompt, effectiveMode(prompt, current), opened, {
        sessions: store?.sessions ?? [],
        runtime: states,
        terminal: wheelTerminal,
        sendPrompt: (id, text): Promise<string> => window.api.sendPromptToSession(id, text),
        ptyWrite: (id, data): void => window.api.ptyWrite(id, data),
        readClipboard: (): Promise<string> => navigator.clipboard.readText(),
        later: (fn, ms): void => { setTimeout(fn, ms) }
      }).then((result): void => {
        showToast(result.ok ? 'ok' : 'error', result.ok ? `${prompt.label}: ${result.message}` : result.message)
      })
    })
    return (): void => setWheelDeliver(null)
  }, [])

  if (wheel === null) return null
  const slots = Array.from({ length: wheel.count }, (_, index) => prefs.prompts[index] ?? null)
  const target = wheel.multi ? undefined : data?.sessions.find((s) => s.id === wheel.targets[0])
  const targetName = wheel.multi ? `${wheel.targets.length} sessions` : (target?.name ?? '')
  const hasPrompts = slots.some((slot) => slot !== null)
  const left = wheel.center.x - MID
  const top = wheel.center.y - MID

  return (
    <div
      className="fixed inset-0 z-[70]"
      data-quick-wheel=""
      data-quick-wheel-target={wheel.targets.join(',')}
      data-quick-wheel-multi={wheel.multi ? 'true' : undefined}
      data-quick-wheel-x={Math.round(wheel.center.x)}
      data-quick-wheel-y={Math.round(wheel.center.y)}
      onPointerDown={(event): void => {
        // Keep the keyboard in the terminal (the G key-up and the inserted prompt go there).
        event.preventDefault()
        if (event.target === event.currentTarget) closeWheel()
      }}
    >
      <svg
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="absolute drop-shadow-xl"
        style={{ left, top }}
        role={hasPrompts ? 'menu' : undefined}
        aria-label={hasPrompts ? `Quick prompts for ${targetName.length > 0 ? targetName : 'this session'}` : undefined}
      >
        {slots.map((prompt, index) => {
          const active = hovered === index
          return (
            <path
              key={index}
              d={wedgePath(index, wheel.count, MID, MID)}
              role={prompt !== null ? 'menuitem' : undefined}
              aria-label={prompt !== null ? `${index + 1}. ${prompt.label}` : undefined}
              data-quick-slot={index}
              data-quick-slot-active={active ? 'true' : undefined}
              data-quick-slot-empty={prompt === null ? 'true' : undefined}
              className={cn(
                'stroke-border transition-colors',
                prompt === null
                  ? active ? 'fill-muted' : 'fill-popover/60'
                  : active ? 'fill-primary' : 'fill-popover/95'
              )}
              strokeWidth={1}
              onPointerDown={(event): void => {
                event.preventDefault()
                event.stopPropagation()
                if (prompt !== null) pickWheel(index)
                else closeWheel()
              }}
            />
          )
        })}
        <circle cx={MID} cy={MID} r={WHEEL_INNER_RADIUS - 6} className="fill-background/90 stroke-border" strokeWidth={1} />
      </svg>

      {slots.map((prompt, index) => {
        const offset = slotOffset(index, wheel.count)
        const active = hovered === index
        const mode = prompt === null ? null : effectiveMode(prompt, prefs)
        return (
          <div
            key={index}
            aria-hidden="true"
            data-quick-slot-label={index}
            title={prompt?.text}
            className={cn(
              'pointer-events-none absolute flex w-[84px] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-0.5 text-center leading-tight',
              prompt === null ? 'text-muted-foreground/50' : active ? 'text-primary-foreground' : 'text-popover-foreground'
            )}
            style={{ left: wheel.center.x + offset.x, top: wheel.center.y + offset.y }}
          >
            <span className={cn('font-mono text-[10px]', prompt !== null && !active && 'text-muted-foreground')}>{index + 1}</span>
            <span className="line-clamp-2 w-full break-words text-[12px] font-medium">{prompt?.label ?? 'Empty'}</span>
            {mode === 'run' ? <CornerDownLeft className="size-3 opacity-70" /> : mode === 'insert' ? <PencilLine className="size-3 opacity-70" /> : null}
          </div>
        )
      })}

      <div
        className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center text-center text-[10px] leading-tight text-muted-foreground"
        style={{ left: wheel.center.x, top: wheel.center.y, width: (WHEEL_INNER_RADIUS - 8) * 2 }}
      >
        <span className="font-mono text-[13px] font-semibold text-foreground">G</span>
        <span className="w-full truncate" data-quick-wheel-target-name="">{targetName}</span>
      </div>

      {!hasPrompts ? (
        <div
          role="status"
          className="absolute -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow"
          style={{ left: wheel.center.x, top: wheel.center.y + WHEEL_OUTER_RADIUS + 12 }}
        >
          No quick prompts yet. Add them in Settings, Quick prompts.
        </div>
      ) : null}
    </div>
  )
}
