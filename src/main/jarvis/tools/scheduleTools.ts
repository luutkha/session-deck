// The Jarvis tools for the scheduler (D54): the instructions Jarvis runs at a local time.
import type { McpTool } from '../mcpProtocol'
import { clip, optionalBool, optionalText, schema, text } from '../toolArgs'
import { nextRun, scheduleWhen, timeText } from '../schedules'
import { DAY_NAMES } from '../../../shared/jarvisSchedule'
import type { JarvisToolContext } from './context'
import { minutesAgo } from './shared'

export function scheduleTools(ctx: JarvisToolContext): McpTool[] {
  const { deps, pushUndo } = ctx
  return [
    {
      name: 'schedule_add',
      description: 'Schedules an instruction for YOU (Jarvis) at a local time, every day, on some weekdays, or once. At that time SessionDeck gives you the instruction as a message and you carry it out with your tools. Example: time "09:00", days "weekdays", instruction "wake API and send it \'pull and run the tests\'". The app must be running at that time.',
      inputSchema: schema({
        instruction: { type: 'string', description: 'What to do then, in plain words, complete enough to act on alone.' },
        time: { type: 'string', description: 'HH:MM, 24-hour, local time.' },
        days: { description: 'Omit or "every day"; "weekdays"; "weekends"; or day names like ["mon","wed"].' },
        once: { type: 'boolean', description: 'Run only once (the next time it comes).' },
        label: { type: 'string', description: 'Short name for the list.' }
      }, ['instruction', 'time']),
      run: async (args) => {
        const added = deps.schedules.add({
          instruction: text(args, 'instruction'),
          time: text(args, 'time'),
          days: args.days,
          once: optionalBool(args, 'once') === true,
          ...(optionalText(args, 'label') !== undefined ? { label: optionalText(args, 'label') as string } : {})
        })
        deps.log('schedule_add', `${scheduleWhen(added)}: ${clip(added.instruction, 80)}`)
        pushUndo(`schedule ${scheduleWhen(added)} (remove it)`, () => {
          deps.schedules.remove(added.id)
        })
        const next = nextRun(added, deps.now())
        return `Scheduled (id ${added.id}) ${scheduleWhen(added)}: "${added.instruction}".${next !== null ? ` Next run ${new Date(next).toLocaleString()}.` : ''}`
      }
    },
    {
      name: 'schedule_list',
      description: 'Lists the scheduled instructions: when, what, whether paused, last and next run.',
      inputSchema: schema({}),
      run: async () => {
        const list = deps.schedules.list()
        if (list.length === 0) return 'No schedules.'
        const now = deps.now()
        return list.map((s) => {
          const next = s.enabled ? nextRun(s, now) : null
          const state = !s.enabled ? (s.once && s.lastRunAt !== null ? 'done' : 'paused') : next !== null ? `next ${new Date(next).toLocaleString()}` : 'no next run'
          const last = s.lastRunAt !== null ? ` · last ran ${minutesAgo(now, s.lastRunAt)}` : ''
          return `- (id ${s.id})${s.label ? ` "${s.label}"` : ''} ${scheduleWhen(s)} · ${state}${last} · "${clip(s.instruction, 120)}"`
        }).join('\n')
      }
    },
    {
      name: 'schedule_remove',
      description: 'Removes a scheduled instruction (by id, or by its label).',
      inputSchema: schema({ schedule: { type: 'string', description: 'Schedule id or label.' } }, ['schedule']),
      run: async (args) => {
        const ref = text(args, 'schedule').trim()
        const list = deps.schedules.list()
        const matches = list.filter((s) => s.id === ref || (s.label.length > 0 && s.label.toLowerCase() === ref.toLowerCase()))
        if (matches.length === 0) throw new Error(`No schedule matches "${ref}". Use schedule_list to see the ids.`)
        if (matches.length > 1) throw new Error(`"${ref}" matches ${matches.length} schedules; pass the id.`)
        const removed = deps.schedules.remove(matches[0].id)
        deps.log('schedule_remove', `${scheduleWhen(removed)}: ${clip(removed.instruction, 80)}`)
        pushUndo(`remove the schedule ${scheduleWhen(removed)} (add it back)`, () => {
          const back = deps.schedules.add({ instruction: removed.instruction, time: timeText(removed.minutes), days: removed.days.map((d) => DAY_NAMES[d]), once: removed.once, label: removed.label })
          if (!removed.enabled) deps.schedules.setEnabled(back.id, false)
        })
        return `Removed the schedule ${scheduleWhen(removed)}: "${removed.instruction}".`
      }
    }
  ]
}
