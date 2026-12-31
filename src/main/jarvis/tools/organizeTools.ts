// The Jarvis tools that organise a session (D53): its name, status, group, tags, notes, next step, link chips and
// the undo of the last reversible action.
import type { NoteLink } from '../../../shared/types'
import { SESSION_TAGS_MAX, SESSION_TAG_MAX_LENGTH } from '../../../shared/types'
import { NOTE_LINK_KINDS, cleanNextStep, guessLinkKind, validateNoteLinks } from '../../../shared/noteDetails'
import { errorMessage } from '../../../shared/guards'
import type { McpTool } from '../mcpProtocol'
import { resolveGroup, resolveSession, resolveStatus } from '../targets'
import { optionalBool, optionalText, schema, SESSION_PROP, text } from '../toolArgs'
import type { JarvisToolContext } from './context'
import type { JarvisToolDeps } from './deps'
import { minutesAgo, NOTES_MAX, SESSION_NAME_MAX } from './shared'
import type { Session } from '../../../shared/types'

/** Position of a session among its group's sessions (for putting it back). */
function indexInGroup(deps: JarvisToolDeps, session: Session): number {
  return deps.getData().sessions
    .filter((s) => s.groupId === session.groupId && s.worktreeId === undefined)
    .sort((a, b) => a.order - b.order)
    .findIndex((s) => s.id === session.id)
}

export function organizeTools(ctx: JarvisToolContext): McpTool[] {
  const { deps, pushUndo, undoLast } = ctx
  return [
    {
      name: 'rename_session',
      description: 'Renames a session.',
      inputSchema: schema({ session: SESSION_PROP, name: { type: 'string' } }, ['session', 'name']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const name = text(args, 'name').trim()
        if (name.length > SESSION_NAME_MAX) throw new Error(`The name is too long (max ${SESSION_NAME_MAX}).`)
        deps.store.renameSession(session.id, name)
        pushUndo(`rename "${session.name}" to "${name}" (name it back)`, () => deps.store.renameSession(session.id, session.name))
        deps.log('rename_session', `${session.name} -> ${name}`)
        return `Renamed "${session.name}" to "${name}".`
      }
    },
    {
      name: 'set_status',
      description: 'Sets the status of a session (a status name from list_sessions), or clears it with status=null.',
      inputSchema: schema({ session: SESSION_PROP, status: { type: ['string', 'null'] } }, ['session', 'status']),
      run: async (args) => {
        const data = deps.getData()
        const session = resolveSession(data, args.session)
        const statusName = optionalText(args, 'status')
        const status = statusName === undefined ? null : resolveStatus(data, statusName)
        deps.store.setSessionStatus(session.id, status?.id ?? null)
        pushUndo(`set the status of "${session.name}" (put the old one back)`, () => {
          const old = deps.getData().statuses.some((st) => st.id === session.statusId) ? session.statusId : null
          deps.store.setSessionStatus(session.id, old)
        })
        deps.log('set_status', `${session.name}: ${status?.name ?? 'none'}`)
        return status === null ? `Cleared the status of "${session.name}".` : `"${session.name}" is now "${status.name}".`
      }
    },
    {
      name: 'move_to_group',
      description: 'Moves an Ops session into a group (by name), or out of any group with group=null.',
      inputSchema: schema({ session: SESSION_PROP, group: { type: ['string', 'null'] } }, ['session', 'group']),
      run: async (args) => {
        const data = deps.getData()
        const session = resolveSession(data, args.session)
        if (session.worktreeId !== undefined) throw new Error('Code mode sessions live under their worktree, not in groups.')
        const groupName = optionalText(args, 'group')
        const group = groupName === undefined ? null : resolveGroup(data, groupName)
        const index = data.sessions.filter((s) => s.groupId === (group?.id ?? null) && s.id !== session.id).length
        const oldIndex = Math.max(0, indexInGroup(deps, session))
        deps.store.moveSession(session.id, group?.id ?? null, index)
        pushUndo(`move "${session.name}" (move it back)`, () => {
          const oldGroup = session.groupId !== null && deps.getData().groups.some((g) => g.id === session.groupId) ? session.groupId : null
          deps.store.moveSession(session.id, oldGroup, oldIndex)
        })
        deps.log('move_to_group', `${session.name}: ${group?.name ?? 'ungrouped'}`)
        return group === null ? `"${session.name}" is ungrouped.` : `Moved "${session.name}" to "${group.name}".`
      }
    },
    {
      name: 'create_group',
      description: 'Creates a sidebar group.',
      inputSchema: schema({ name: { type: 'string' } }, ['name']),
      run: async (args) => {
        const group = deps.store.createGroup(text(args, 'name').trim())
        pushUndo(`create group "${group.name}" (delete it; its sessions become ungrouped)`, () => deps.store.removeGroup(group.id))
        deps.log('create_group', group.name)
        return `Created group "${group.name}".`
      }
    },
    {
      name: 'remove_group',
      description: 'Deletes a group (its sessions become ungrouped). Runs immediately (D145: no confirm for local cleanup).',
      inputSchema: schema({ group: { type: 'string' } }, ['group']),
      run: async (args) => {
        const group = resolveGroup(deps.getData(), text(args, 'group'))
        deps.store.removeGroup(group.id)
        deps.log('remove_group', group.name)
        return `Group "${group.name}" was deleted.`
      }
    },
    {
      name: 'set_notes',
      description: "Sets (or appends to) a session's free-text notes (the Notes box in the side panel). For the one-line Next step use set_next_step; for ticket / MR / doc link chips use set_note_links. Read them first with get_session_notes.",
      inputSchema: schema({ session: SESSION_PROP, notes: { type: 'string' }, append: { type: 'boolean', description: 'Add to the end instead of replacing.' } }, ['session', 'notes']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const given = typeof args.notes === 'string' ? args.notes : ''
        const next = optionalBool(args, 'append') === true && session.notes ? `${session.notes}\n${given}` : given
        if (next.length > NOTES_MAX) throw new Error(`Notes are limited to ${NOTES_MAX} characters.`)
        deps.store.setSessionNotes(session.id, next, 'agent')
        pushUndo(`change the notes of "${session.name}" (restore them)`, () => deps.store.setSessionNotes(session.id, session.notes ?? '', 'agent'))
        deps.log('set_notes', session.name)
        return `Updated the notes of "${session.name}".`
      }
    },
    {
      name: 'get_session_notes',
      description: "Shows a session's notes: the Next step line, the link chips (kind, label, URL), the checklist, the free-text notes and who last updated them and when. Read it when you pick up work on a session or before changing its notes.",
      inputSchema: schema({ session: SESSION_PROP }, ['session']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const lines: string[] = [`Notes of "${session.name}":`]
        lines.push(`Next step: ${session.nextStep ?? '(none)'}`)
        const links = session.noteLinks ?? []
        if (links.length === 0) lines.push('Links: (none)')
        else {
          lines.push(`Links (${links.length}):`)
          for (const link of links) lines.push(`- [${link.kind}] ${link.label}: ${link.url}`)
        }
        const checklist = session.checklist ?? []
        if (checklist.length === 0) lines.push('Checklist: (none)')
        else {
          const done = checklist.filter((item) => item.done).length
          lines.push(`Checklist (${done}/${checklist.length} done):`)
          checklist.forEach((item, index) => lines.push(`${index + 1}. [${item.done ? 'x' : ' '}] ${item.text}`))
        }
        lines.push(`Notes: ${session.notes !== undefined && session.notes.trim().length > 0 ? session.notes : '(none)'}`)
        if (session.notesUpdatedAt !== undefined) {
          const by = session.notesUpdatedBy === 'agent' ? 'agent' : session.notesUpdatedBy === 'user' ? 'user' : 'unknown'
          lines.push(`Updated by ${by} ${minutesAgo(deps.now(), session.notesUpdatedAt)}.`)
        }
        return lines.join('\n')
      }
    },
    {
      name: 'set_next_step',
      description: "Sets the one-line Next step at the top of a session's Notes panel (the user sees it there and in the session card tooltip). Use it after each turn so the user knows where the work stands; an empty text clears it. Max 300 characters. Undoable with undo_last_action.",
      inputSchema: schema({ session: SESSION_PROP, text: { type: 'string', description: 'The next step, one line; empty clears it.' } }, ['session', 'text']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        if (typeof args.text !== 'string') throw new Error('"text" must be a string.')
        const previous = session.nextStep ?? ''
        try {
          deps.store.setSessionNextStep(session.id, args.text, 'agent')
        } catch (error) {
          throw new Error(errorMessage(error))
        }
        const next = cleanNextStep(args.text)
        pushUndo(`change the next step of "${session.name}" (restore it)`, () => deps.store.setSessionNextStep(session.id, previous, 'agent'))
        deps.log('set_next_step', `${session.name}: ${next}`)
        return next === '' ? `Cleared the next step of "${session.name}".` : `Next step of "${session.name}": ${next}`
      }
    },
    {
      name: 'set_note_links',
      description: 'Replaces the link chips in a session\'s Notes panel (Jira ticket, GitLab MR / GitHub PR, doc, CI run, preview URL, log or a file path). Each link has a label (1-60 chars), a value (http/https URL, or a workspace path when kind is "file") and an optional kind: ticket, mr, doc, ci, preview, log, file, other (guessed from the value when omitted). An empty list clears them; max 20 links. Undoable with undo_last_action.',
      inputSchema: schema({
        session: SESSION_PROP,
        links: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Short label shown on the chip, e.g. "JIRA-142" or "MR !87".' },
              url: { type: 'string', description: 'http(s) URL, or a workspace path for kind "file".' },
              kind: { type: 'string', enum: [...NOTE_LINK_KINDS], description: 'Optional; guessed from the value when omitted.' }
            },
            required: ['label', 'url']
          }
        }
      }, ['session', 'links']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        if (!Array.isArray(args.links)) throw new Error('"links" must be a list of {label, url, kind?} objects.')
        const base = deps.newId().replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)
        const raw = args.links.map((item: unknown, index: number) => {
          if (typeof item !== 'object' || item === null || Array.isArray(item)) return item
          const obj = item as Record<string, unknown>
          const urlValue = typeof obj.url === 'string' ? obj.url.trim() : ''
          const kind = obj.kind === undefined ? guessLinkKind(urlValue) : obj.kind
          return { id: `l${base}${index}`, kind, label: obj.label, url: obj.url }
        })
        let links: readonly NoteLink[]
        try {
          links = validateNoteLinks(raw) as readonly NoteLink[]
        } catch (error) {
          throw new Error(errorMessage(error))
        }
        const previous = session.noteLinks ?? []
        deps.store.setSessionNoteLinks(session.id, links, 'agent')
        pushUndo(`change the links of "${session.name}" (restore them)`, () => deps.store.setSessionNoteLinks(session.id, previous, 'agent'))
        deps.log('set_note_links', `${session.name}: ${links.length}`)
        return links.length === 0 ? `Cleared the links of "${session.name}".` : `Set ${links.length} link(s) on "${session.name}": ${links.map((link) => `${link.label} (${link.kind})`).join(', ')}.`
      }
    },
    {
      name: 'set_session_tags',
      description: `Replaces a session's tags (short labels on its card) with the given list; an empty list clears them. At most ${SESSION_TAGS_MAX} tags, each up to ${SESSION_TAG_MAX_LENGTH} characters; duplicates (case-insensitively, and a leading '#') are ignored by the store. Undoable with undo_last_action.`,
      inputSchema: schema({ session: SESSION_PROP, tags: { type: 'array', items: { type: 'string' }, description: `Tags to set, max ${SESSION_TAGS_MAX}, each max ${SESSION_TAG_MAX_LENGTH} characters.` } }, ['session', 'tags']),
      run: async (args) => {
        const session = resolveSession(deps.getData(), args.session)
        const raw = args.tags
        if (!Array.isArray(raw) || raw.some((tag) => typeof tag !== 'string')) throw new Error('"tags" must be an array of strings.')
        const tags = raw.filter((tag): tag is string => typeof tag === 'string')
        if (tags.length > SESSION_TAGS_MAX) throw new Error(`At most ${SESSION_TAGS_MAX} tags are allowed.`)
        if (tags.some((tag) => tag.trim().replace(/^#/, '').length > SESSION_TAG_MAX_LENGTH)) throw new Error(`A tag cannot be longer than ${SESSION_TAG_MAX_LENGTH} characters.`)
        const previous = session.tags ?? []
        deps.store.setSessionTags(session.id, tags)
        pushUndo(`change the tags of "${session.name}" (restore them)`, () => deps.store.setSessionTags(session.id, previous))
        deps.log('set_session_tags', `${session.name}: ${tags.join(', ')}`)
        return `Set the tags of "${session.name}" to ${tags.length > 0 ? tags.map((tag) => `"${tag}"`).join(', ') : '(none)'}.`
      }
    },
    {
      name: 'undo_last_action',
      description:
        'Undoes your last reversible action (sleep, wake, close, create session, rename, status, group, notes, tags, keep awake, keep cache, model, create group, schedules), one step per call. Removals cannot be undone.',
      inputSchema: schema({}),
      run: async () => undoLast()
    }
  ]
}
