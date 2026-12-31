// The Jarvis tools for Code mode (D55): removing a repository, the diff of a changed file and sending review
// comments to the session of a worktree.
import type { McpTool } from '../mcpProtocol'
import { formatReviewMessage, type ReviewComment } from '../../../shared/reviewComments'
import { resolveRepo, resolveSession, resolveWorktree, targetSessions } from '../targets'
import { clip, optionalInt, optionalText, schema, text } from '../toolArgs'
import type { JarvisToolDeps } from '../jarvisTools'
import type { ToolContext } from './context'

const DIFF_DEFAULT_CHARS = 20_000
const DIFF_MAX_CHARS = 100_000
const COMMENTS_MAX = 50

export function codeExtrasTools(deps: JarvisToolDeps, ctx: ToolContext): McpTool[] {
  const app = deps.app
  return [
    // ---------- Code mode extras (COD-3, COD-8, D34)
    {
      name: 'remove_repo',
      description: 'Code mode: removes a repository from SessionDeck with all its worktrees and their sessions (folders on disk are kept). The user is asked to confirm.',
      inputSchema: schema({ repo: { type: 'string', description: 'Repository name, path or id.' } }, ['repo']),
      run: async (args) => {
        const data = deps.getData()
        const repo = resolveRepo(data, text(args, 'repo'))
        const worktrees = (data.worktrees ?? []).filter((w) => w.repoId === repo.id)
        const sessions = data.sessions.filter((s) => worktrees.some((w) => w.id === s.worktreeId)).length
        const yes = await deps.confirm({ title: 'Jarvis: remove repository', message: `Jarvis wants to remove repository “${repo.name}” with ${worktrees.length} worktree(s) and ${sessions} session(s) from SessionDeck. Folders on disk are kept.`, confirmLabel: 'Remove' })
        if (!yes) return `The user did not allow removing repository "${repo.name}". Nothing was changed.`
        app.removeRepo(repo.id)
        deps.log('remove_repo', repo.name)
        return `Repository "${repo.name}" was removed.`
      }
    },
    {
      name: 'file_diff',
      description: 'Code mode: the diff of one changed file in a worktree (unified diff vs the base branch). Get file paths from worktree_changes.',
      inputSchema: schema({
        worktree: { type: 'string', description: 'Worktree name, branch or id.' },
        path: { type: 'string', description: 'File path as worktree_changes lists it.' },
        max_chars: { type: 'integer', description: `Default ${DIFF_DEFAULT_CHARS}.` }
      }, ['worktree', 'path']),
      run: async (args) => {
        const worktree = resolveWorktree(deps.getData(), text(args, 'worktree'))
        const diff = await app.fileDiff(worktree.id, text(args, 'path').trim())
        if (diff.binary) return `${diff.path} is a binary file (no text diff).`
        const max = optionalInt(args, 'max_chars', DIFF_DEFAULT_CHARS, DIFF_MAX_CHARS)
        const body = diff.diff.length > max ? `${diff.diff.slice(0, max)}\n… (cut at ${max} characters)` : diff.diff
        return body.trim().length === 0 ? `${diff.path}: no changes.` : `${body}${diff.truncated ? '\n(the diff was too large and is cut)' : ''}`
      }
    },
    {
      name: 'send_review_comments',
      description: 'Code mode: sends review comments on a worktree\'s changes to its session as one prompt (exactly like the Changes panel\'s Send button): each comment is file + line + text, and the session is asked to apply them.',
      inputSchema: schema({
        worktree: { type: 'string', description: 'Worktree name, branch or id.' },
        comments: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, line: { type: ['integer', 'null'] }, text: { type: 'string' } }, required: ['path', 'text'] } },
        session: { type: 'string', description: 'Which session of the worktree (default: its first open one).' }
      }, ['worktree', 'comments']),
      run: async (args) => {
        const data = deps.getData()
        const worktree = resolveWorktree(data, text(args, 'worktree'))
        const raw = Array.isArray(args.comments) ? args.comments : []
        if (raw.length === 0 || raw.length > COMMENTS_MAX) throw new Error(`Give 1 to ${COMMENTS_MAX} comments.`)
        const comments: ReviewComment[] = raw.map((c) => {
          const item = (typeof c === 'object' && c !== null ? c : {}) as Record<string, unknown>
          if (typeof item.path !== 'string' || typeof item.text !== 'string' || item.text.trim().length === 0) throw new Error('Each comment needs a "path" and a "text".')
          const line = typeof item.line === 'number' && Number.isInteger(item.line) && item.line > 0 ? item.line : null
          return { path: item.path.trim(), line, text: clip(item.text, 500) }
        })
        const sessionRef = optionalText(args, 'session')
        const session = sessionRef !== undefined
          ? resolveSession(data, sessionRef)
          : targetSessions(data).find((s) => s.worktreeId === worktree.id && s.closedAt === undefined && (s.agent ?? 'claude') !== 'shell')
        if (session === undefined || session.worktreeId !== worktree.id) throw new Error(`Worktree "${worktree.name}" has no open Claude, OpenCode or Cursor session to send to.`)
        const message = formatReviewMessage(comments)
        if (message === null) throw new Error('No comments to send.')
        deps.log('send_review_comments', `${worktree.name}: ${comments.length} comment(s)`)
        return ctx.sendPrompt(session, message, 'auto')
      }
    }
  ]
}
