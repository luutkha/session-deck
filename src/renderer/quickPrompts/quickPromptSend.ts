// D156: how a picked quick prompt reaches its session.
//   run    + Claude / OpenCode / Cursor: the app's send-prompt path (session:sendPrompt, like Ask to fix): it starts
//          or wakes the session, types it when idle and queues it behind a running turn.
//   run    + Shell or Jarvis (send-prompt refuses them): pasted into the running terminal, then Enter.
//   insert: pasted into the running terminal's input, no Enter, and that terminal takes the keyboard.
import type { Id, RuntimeState, Session } from '../../shared/types'
import type { QuickPromptMode } from './quickPromptPrefs'
import type { WheelTerminal } from './wheelBus'

export type DeliveryRoute =
  | { readonly kind: 'send-prompt' }
  | { readonly kind: 'paste'; readonly enter: boolean }
  | { readonly kind: 'refused'; readonly reason: string }

/** Enter waits a moment after the paste, so a TUI that reads the paste as one chunk sees the Enter on its own. */
export const ENTER_AFTER_PASTE_MS = 80

export function deliveryRoute(
  session: Pick<Session, 'name' | 'agent' | 'role'> | undefined,
  run: RuntimeState['run'] | undefined,
  hasTerminal: boolean,
  mode: QuickPromptMode
): DeliveryRoute {
  if (session === undefined) return { kind: 'refused', reason: 'That session no longer exists.' }
  const typed = (session.agent ?? 'claude') === 'shell' || session.role === 'jarvis'
  if (mode === 'run' && !typed) return { kind: 'send-prompt' }
  if (run !== 'running' || !hasTerminal) {
    return {
      kind: 'refused',
      reason: mode === 'insert'
        ? `"${session.name}" is not running, so there is no input to put the prompt in. Wake it first.`
        : `"${session.name}" is not running. Start it first.`
    }
  }
  return { kind: 'paste', enter: mode === 'run' }
}

export interface DeliverDeps {
  readonly session: Pick<Session, 'name' | 'agent' | 'role'> | undefined
  readonly run: RuntimeState['run'] | undefined
  readonly terminal: WheelTerminal | undefined
  readonly sendPrompt: (id: Id, text: string) => Promise<string>
  readonly later: (fn: () => void, ms: number) => void
}

/** Delivers one prompt; resolves to a line for the person (what happened) and whether it was an error. */
export async function deliverQuickPrompt(
  targetId: Id,
  text: string,
  mode: QuickPromptMode,
  deps: DeliverDeps
): Promise<{ readonly ok: boolean; readonly message: string }> {
  const route = deliveryRoute(deps.session, deps.run, deps.terminal !== undefined, mode)
  const name = deps.session?.name ?? 'the session'
  switch (route.kind) {
    case 'refused':
      return { ok: false, message: route.reason }
    case 'send-prompt':
      try {
        return { ok: true, message: await deps.sendPrompt(targetId, text) }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error) }
      }
    case 'paste': {
      const terminal = deps.terminal
      if (terminal === undefined) return { ok: false, message: `"${name}" has no terminal open.` }
      terminal.paste(text)
      if (route.enter) {
        deps.later((): void => terminal.input('\r', true), ENTER_AFTER_PASTE_MS)
        return { ok: true, message: `Sent to "${name}".` }
      }
      terminal.focus()
      return { ok: true, message: `Put in "${name}"'s input. Edit it, then press Enter.` }
    }
  }
}
