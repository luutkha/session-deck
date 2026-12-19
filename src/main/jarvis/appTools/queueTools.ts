// The Jarvis tools for a session's prompt queue and its checklist (D55): the prompts that wait for the session's
// turn and the steps in its Notes panel.
import type { ChecklistItem, QueuedPrompt, Session } from '../../../shared/types'
import { QUEUE_MAX_ITEMS, QUEUE_TEXT_MAX } from '../../../shared/types'
import type { McpTool } from '../mcpProtocol'
import { resolveSession } from '../targets'
import { clip, optionalInt, schema, SESSION_PROP, text } from '../toolArgs'
import type { JarvisToolDeps } from '../jarvisTools'
import type { ToolContext } from './context'
import { pickIndex } from './shared'

export function queueTools(deps: JarvisToolDeps, ctx: ToolContext): McpTool[] {
  const app = deps.app
  const { pushUndo } = ctx

  function setQueue(session: Session, items: readonly QueuedPrompt[]): void {
    deps.store.setSessionQueue(session.id, items)
    deps.queueChanged(session.id)
  }

  return [
    // ---------- prompt queue (D47)
    {
      name: 'queue_list',
      description: "Lists a session's queued prompts (typed one by one when its turn finishes), numbered from 1.",
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const queue = session.queue ?? []
        if (queue.length === 0) return `"${session.name}" has no queued prompts.`
        return `"${session.name}" queue:\n${queue.map((q, i) => `${i + 1}. ${clip(q.text, 200)}`).join('\n')}`
      }
    },
    {
      name: 'queue_change',
      description: "Changes a session's prompt queue: add (text, optional position), remove (item), move (item, to), clear, or send_now (types that item now, if the session is idle). Items are numbers from queue_list or part of their text.",
      inputSchema: schema({
        session: SESSION_PROP,
        action: { type: 'string', enum: ['add', 'remove', 'move', 'clear', 'send_now'] },
        text: { type: 'string' },
        item: { type: ['string', 'integer'] },
        position: { type: 'integer', description: 'add: where (1 = first). Default last.' },
        to: { type: 'integer', description: 'move: new position (1 = first).' }
      }, ['session', 'action']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const queue = [...(session.queue ?? [])]
        const label = (q: QueuedPrompt): string => q.text
        const action = text(args, 'action')
        const restore = (): void => {
          const now = deps.getData().sessions.find((s) => s.id === session.id)
          if (now !== undefined) setQueue(now, session.queue ?? [])
        }
        let result: string
        switch (action) {
          case 'add': {
            const prompt = text(args, 'text').trim()
            if (prompt.length > QUEUE_TEXT_MAX) throw new Error(`A queued prompt is at most ${QUEUE_TEXT_MAX} characters.`)
            if (queue.length >= QUEUE_MAX_ITEMS) throw new Error(`The queue is full (${QUEUE_MAX_ITEMS} prompts).`)
            const at = Math.min(Math.max(optionalInt(args, 'position', queue.length + 1, QUEUE_MAX_ITEMS) - 1, 0), queue.length)
            queue.splice(at, 0, { id: deps.newId(), text: prompt, addedAt: deps.now() })
            setQueue(session, queue)
            result = `Queued as number ${at + 1} for "${session.name}".`
            break
          }
          case 'remove': {
            const i = pickIndex(queue, args.item, label, 'queued prompt')
            const [gone] = queue.splice(i, 1)
            setQueue(session, queue)
            result = `Removed "${clip(gone.text, 60)}" from the queue of "${session.name}".`
            break
          }
          case 'move': {
            const i = pickIndex(queue, args.item, label, 'queued prompt')
            const to = Math.min(optionalInt(args, 'to', 1, QUEUE_MAX_ITEMS), queue.length) - 1
            const [item] = queue.splice(i, 1)
            queue.splice(to, 0, item)
            setQueue(session, queue)
            result = `Moved "${clip(item.text, 60)}" to number ${to + 1}.`
            break
          }
          case 'clear':
            if (queue.length === 0) return `"${session.name}" has no queued prompts.`
            setQueue(session, [])
            result = `Cleared ${queue.length} queued prompt(s) of "${session.name}".`
            break
          case 'send_now': {
            const i = pickIndex(queue, args.item ?? 1, label, 'queued prompt')
            app.sendQueuedNow(session.id, queue[i].id)
            deps.log('queue_change', `${session.name}: send_now`)
            return `Typed "${clip(queue[i].text, 60)}" into "${session.name}" now.`
          }
          default:
            throw new Error('"action" must be add, remove, move, clear or send_now.')
        }
        pushUndo(`change the queue of "${session.name}" (restore it)`, restore)
        deps.log('queue_change', `${session.name}: ${action}`)
        return result
      }
    },

    // ---------- checklist (NTS-2)
    {
      name: 'checklist_get',
      description: "Shows a session's checklist (the steps in its Notes panel), numbered, with [x] for done.",
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const items = session.checklist ?? []
        if (items.length === 0) return `"${session.name}" has no checklist.`
        const done = items.filter((i) => i.done).length
        return `"${session.name}" checklist (${done}/${items.length} done):\n${items.map((c, i) => `${i + 1}. [${c.done ? 'x' : ' '}] ${c.text}`).join('\n')}`
      }
    },
    {
      name: 'checklist_change',
      description: "Changes a session's checklist: add (items: list of texts), check / uncheck / remove (item: number or text), or clear.",
      inputSchema: schema({
        session: SESSION_PROP,
        action: { type: 'string', enum: ['add', 'check', 'uncheck', 'remove', 'clear'] },
        items: { type: 'array', items: { type: 'string' } },
        item: { type: ['string', 'integer'] }
      }, ['session', 'action']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const before = session.checklist ?? []
        let next: ChecklistItem[] = [...before]
        const action = text(args, 'action')
        let result: string
        switch (action) {
          case 'add': {
            const texts = (Array.isArray(args.items) ? args.items : []).map((t) => (typeof t === 'string' ? t.trim() : '')).filter((t) => t.length > 0)
            if (texts.length === 0) throw new Error('Give "items": the steps to add.')
            const base = deps.newId().replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)
            next = [...next, ...texts.map((t, i) => ({ id: `j${base}${i}`, text: t, done: false }))]
            result = `Added ${texts.length} step(s) to "${session.name}".`
            break
          }
          case 'check': case 'uncheck': {
            const i = pickIndex(next, args.item, (c) => c.text, 'checklist item')
            next[i] = { ...next[i], done: action === 'check' }
            result = `${action === 'check' ? 'Checked' : 'Unchecked'} "${clip(next[i].text, 60)}".`
            break
          }
          case 'remove': {
            const i = pickIndex(next, args.item, (c) => c.text, 'checklist item')
            const [gone] = next.splice(i, 1)
            result = `Removed "${clip(gone.text, 60)}".`
            break
          }
          case 'clear':
            next = []
            result = `Cleared the checklist of "${session.name}".`
            break
          default:
            throw new Error('"action" must be add, check, uncheck, remove or clear.')
        }
        app.setChecklist(session.id, next)
        pushUndo(`change the checklist of "${session.name}" (restore it)`, () => app.setChecklist(session.id, before))
        deps.log('checklist_change', `${session.name}: ${action}`)
        return result
      }
    }
  ]
}
