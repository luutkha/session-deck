// D156: how a picked quick prompt reaches its session.
//   run    + Claude / OpenCode / Cursor: the app's send-prompt path (session:sendPrompt, like Ask to fix): it starts
//          or wakes the session, types it when idle and queues it behind a running turn.
//   run    + Shell or Jarvis (send-prompt refuses them): pasted into the running terminal, then Enter.
//   insert: pasted into the running terminal's input, no Enter, and that terminal takes the keyboard.
// Sent to several picked sessions (sidebar / Hub multi-select): each agent session gets it the same way (insert into one
// whose pane is not open goes straight to its pty as a bracketed paste); Shell, Jarvis and, for insert, sessions that
// are not running are skipped, like the Bulk Prompt. Placeholders are filled per session (quickPromptTemplate).
import type { Id, RuntimeState, Session } from '../../shared/types'
import type { QuickPromptMode } from './quickPromptPrefs'
import type { WheelTerminal } from './wheelBus'
import { expandPrompt, usedPlaceholders, type PlaceholderValues } from './quickPromptTemplate'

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

/** Bracketed paste: the agent TUIs ask for it, so a multi-line prompt stays one paste and is not sent line by line. */
export function bracketed(text: string): string {
  return `\x1b[200~${text}\x1b[201~`
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function cleanError(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)
}

export interface PickTarget {
  readonly targets: readonly Id[]
  readonly multi: boolean
  readonly selectionText: string
}

export interface PickDeps {
  readonly sessions: readonly Pick<Session, 'id' | 'name' | 'cwd' | 'agent' | 'role'>[]
  readonly runtime: ReadonlyMap<Id, Pick<RuntimeState, 'run'>>
  readonly terminal: (id: Id) => WheelTerminal | undefined
  readonly sendPrompt: (id: Id, text: string) => Promise<string>
  readonly ptyWrite: (id: Id, data: string) => void
  readonly readClipboard: () => Promise<string>
  readonly later: (fn: () => void, ms: number) => void
}

export interface PickResult {
  readonly ok: boolean
  readonly message: string
}

/** Fills the placeholders and delivers one picked prompt to the wheel's target(s). */
export async function sendQuickPick(
  prompt: { readonly label: string; readonly text: string },
  mode: QuickPromptMode,
  wheel: PickTarget,
  deps: PickDeps
): Promise<PickResult> {
  const used = usedPlaceholders(prompt.text)
  const base: PlaceholderValues = {
    selection: wheel.selectionText,
    ...(used.includes('clipboard') ? { clipboard: await deps.readClipboard().catch((): string => '') } : {})
  }
  const label = `"${prompt.label}"`
  const valuesFor = (session: Pick<Session, 'name' | 'cwd'> | undefined): PlaceholderValues => ({
    ...base,
    ...(session !== undefined ? { session: session.name, folder: session.cwd } : {})
  })

  if (!wheel.multi) {
    const id = wheel.targets[0]
    if (id === undefined) return { ok: false, message: 'No session to send to.' }
    const session = deps.sessions.find((s) => s.id === id)
    const filled = expandPrompt(prompt.text, valuesFor(session), label)
    if (!filled.ok) return { ok: false, message: filled.reason }
    return deliverQuickPrompt(id, filled.text, mode, {
      session,
      run: deps.runtime.get(id)?.run,
      terminal: deps.terminal(id),
      sendPrompt: deps.sendPrompt,
      later: deps.later
    })
  }

  // Several sessions: a value they all share ({selection}, {clipboard}) that is missing refuses the whole pick once.
  const shared = expandPrompt(prompt.text.replace(/\{(session|folder)\}/g, 'x'), base, label)
  if (!shared.ok) return { ok: false, message: shared.reason }

  let skipped = 0
  const failures: string[] = []
  const sends: Promise<void>[] = []
  let sent = 0
  for (const id of wheel.targets) {
    const session = deps.sessions.find((s) => s.id === id)
    if (session === undefined || (session.agent ?? 'claude') === 'shell' || session.role === 'jarvis') {
      skipped++
      continue
    }
    const filled = expandPrompt(prompt.text, valuesFor(session), label)
    if (!filled.ok) {
      failures.push(filled.reason)
      continue
    }
    if (mode === 'run') {
      sends.push(deps.sendPrompt(id, filled.text).then(
        (): void => { sent++ },
        (error: unknown): void => { failures.push(`"${session.name}": ${cleanError(error)}`) }
      ))
      continue
    }
    if (deps.runtime.get(id)?.run !== 'running') {
      skipped++
      continue
    }
    const terminal = deps.terminal(id)
    if (terminal !== undefined) terminal.paste(filled.text)
    else deps.ptyWrite(id, bracketed(filled.text))
    sent++
  }
  await Promise.all(sends)

  const done = mode === 'run' ? `Sent to ${plural(sent, 'session', 'sessions')}` : `Put in the input of ${plural(sent, 'session', 'sessions')}`
  const notes = [
    ...(skipped > 0 ? [`skipped ${skipped} (${mode === 'run' ? 'Shell or Jarvis' : 'Shell, Jarvis or not running'})`] : []),
    ...(failures.length > 0 ? [`${failures.length} failed: ${failures[0]}`] : [])
  ]
  const body = `${done}${notes.length > 0 ? `; ${notes.join('; ')}` : ''}`
  return { ok: sent > 0, message: body.endsWith('.') ? body : `${body}.` }
}