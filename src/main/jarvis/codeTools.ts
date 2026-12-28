// Jarvis's Code mode tools (D54, D57, D60): repositories, worktrees and their changes, moved out of jarvisTools.ts
// (D123 Wave 5). Same paths as the Code sidebar and the Changes panel (deps.code).
import type { AgentKind } from '../../shared/types'
import { WORKTREE_NAME_MAX } from '../../shared/types'
import type { McpTool } from './mcpProtocol'
import { resolveRepo, resolveWorktree } from './targets'
import { optionalBool, optionalInt, optionalText, resolveFolder, schema, text } from './toolArgs'
import type { JarvisToolDeps } from './jarvisTools'
import type { ToolContext } from './appTools'
import { isCursorModel } from '../store/cursorValues'

const CHANGES_LIST_DEFAULT = 50

export function createCodeTools(deps: JarvisToolDeps, ctx: Pick<ToolContext, 'sendPrompt'>): McpTool[] {
  const { sendPrompt } = ctx
  return [
    {
      name: 'list_repos',
      description: 'Code mode: lists the git repositories added to SessionDeck, their worktrees (branch, folder, sessions) and the local branches of each repo.',
      inputSchema: schema({}),
      run: async () => {
        const data = deps.getData()
        const repos = data.repos ?? []
        if (repos.length === 0) return 'No repositories yet. Add one with add_repo.'
        const lines: string[] = []
        for (const repo of repos) {
          let branchText = ''
          try {
            const b = await deps.code.branches(repo.id)
            branchText = ` · current branch ${b.current ?? '(detached)'} · branches: ${b.branches.slice(0, 20).join(', ')}${b.branches.length > 20 ? ', …' : ''}`
          } catch (error) {
            branchText = ` · branches unavailable (${error instanceof Error ? error.message : String(error)})`
          }
          lines.push(`- repo "${repo.name}" (id ${repo.id}) · ${repo.path}${branchText}`)
          for (const w of (data.worktrees ?? []).filter((x) => x.repoId === repo.id)) {
            const sessions = data.sessions.filter((s) => s.worktreeId === w.id).map((s) => `"${s.name}"`)
            lines.push(`  - ${w.main === true ? 'repo folder' : 'worktree'} "${w.name}" (id ${w.id}) · branch ${w.branch}${w.main === true ? '' : ` from ${w.baseBranch}`} · ${w.path} · sessions: ${sessions.join(', ') || '(none)'}`)
          }
        }
        return lines.join('\n')
      }
    },
    {
      name: 'add_repo',
      description: 'Code mode: adds a git repository (any folder inside it) so worktrees can be created from it.',
      inputSchema: schema({ folder: { type: 'string', description: 'Full path of the repository or a folder inside it.' } }, ['folder']),
      run: async (args) => {
        const repo = await deps.code.addRepo(resolveFolder(text(args, 'folder')))
        deps.log('add_repo', repo.path)
        return `Added repository "${repo.name}" (${repo.path}).`
      }
    },
    {
      name: 'create_worktree',
      description: 'Code mode: creates a workspace in a repository and starts a session in it (optionally with a first prompt). Default: a new branch + git worktree named after "name" (a taken name gets -2, -3 ...). existing_branch: open a local branch you already have in its own worktree (refused when it is open in another worktree; git allows one). repo_folder=true: use the repository folder itself, on its checked-out branch (once per repo; nothing is created).',
      inputSchema: schema({
        repo: { type: 'string', description: 'Repository name, path or id (see list_repos).' },
        name: { type: 'string', description: `Worktree name, 1 to ${WORKTREE_NAME_MAX} characters, e.g. "login fix". Default: the branch name (existing_branch) or the repo name (repo_folder).` },
        existing_branch: { type: 'string', description: 'Open this existing local branch instead of creating one.' },
        repo_folder: { type: 'boolean', description: 'Use the repository folder itself.' },
        base_branch: { type: 'string', description: 'Local branch to start from (default: the branch checked out in the repo).' },
        agent: { type: 'string', enum: ['claude', 'opencode', 'cursor', 'shell'], description: 'Default claude.' },
        model: { type: 'string', description: 'OpenCode (provider/model) or Cursor (a plain name) only.' },
        prompt: { type: 'string', description: 'First prompt, typed in when the session is ready.' },
        open: { type: 'boolean', description: 'Show the new session (default false).' }
      }, ['repo']),
      run: async (args) => {
        const data = deps.getData()
        const repo = resolveRepo(data, text(args, 'repo'))
        const existing = optionalText(args, 'existing_branch')?.trim()
        const repoFolder = optionalBool(args, 'repo_folder') === true
        if (existing !== undefined && repoFolder) throw new Error('Give existing_branch or repo_folder, not both.')
        const name = (optionalText(args, 'name') ?? (repoFolder ? repo.name : existing) ?? '').trim()
        if (name.length === 0) throw new Error('"name" is required for a new branch.')
        const agentArg = optionalText(args, 'agent') ?? 'claude'
        if (!['claude', 'opencode', 'cursor', 'shell'].includes(agentArg)) throw new Error('"agent" must be claude, opencode, cursor or shell.')
        const branches = await deps.code.branches(repo.id)
        if (existing !== undefined && !branches.branches.includes(existing)) throw new Error(`No local branch "${existing}" in "${repo.name}". Branches: ${branches.branches.join(', ')}`)
        const busy = existing === undefined ? undefined : branches.checkedOut?.find((c) => c.branch === existing)
        if (busy !== undefined) throw new Error(`Branch "${existing}" is already open in ${busy.path}. Git allows a branch in one worktree only: use that workspace, or another branch.`)
        const defaultBase = existing !== undefined && branches.current === existing ? branches.branches.find((b) => b !== existing) ?? existing : branches.current
        const base = optionalText(args, 'base_branch')?.trim() ?? defaultBase
        if (base === null) throw new Error(`"${repo.name}" has no branch checked out (detached HEAD). Say which base_branch to use: ${branches.branches.join(', ')}`)
        if (!branches.branches.includes(base)) throw new Error(`No local branch "${base}" in "${repo.name}". Branches: ${branches.branches.join(', ')}`)
        const model = agentArg === 'opencode' || agentArg === 'cursor' ? optionalText(args, 'model') : undefined
        if (agentArg === 'cursor' && model !== undefined && !isCursorModel(model.trim())) {
          throw new Error(`"${model}" is not a Cursor model: use a plain name like gpt-5 or sonnet-4-thinking.`)
        }
        const { worktree, session } = await deps.code.createWorktree({
          repoId: repo.id, name, baseBranch: base, agent: agentArg as AgentKind,
          ...(repoFolder ? { source: 'main' as const } : existing !== undefined ? { source: 'existing' as const, branch: existing } : {}),
          ...(model !== undefined ? { model } : {})
        })
        deps.log('create_worktree', `${repo.name}: ${worktree.name} (${worktree.branch})${repoFolder ? ' repo folder' : existing !== undefined ? ' existing branch' : ''}`)
        if (optionalBool(args, 'open') === true) deps.openSession(session.id)
        const created = repoFolder
          ? `Opened the repository folder ${worktree.path} (branch ${worktree.branch}) as "${worktree.name}", with session "${session.name}" (id ${session.id}).`
          : existing !== undefined
            ? `Opened branch ${worktree.branch} in worktree "${worktree.name}" at ${worktree.path} (changes against ${base}), with session "${session.name}" (id ${session.id}).`
            : `Created worktree "${worktree.name}" on branch ${worktree.branch} (from ${base}) at ${worktree.path}, with session "${session.name}" (id ${session.id}).${worktree.name !== name ? ` ("${name}" was taken, so it is "${worktree.name}".)` : ''}`
        const prompt = optionalText(args, 'prompt')
        return prompt === undefined ? created : `${created} ${await sendPrompt(session, prompt, 'auto')}`
      }
    },
    {
      name: 'worktree_changes',
      description: 'Code mode: what changed in a worktree compared with its base branch: each file (added/modified/deleted/renamed) with lines added and removed, and the totals.',
      inputSchema: schema({ worktree: { type: 'string', description: 'Worktree name, branch or id.' }, max_files: { type: 'integer', description: `Default ${CHANGES_LIST_DEFAULT}.` } }, ['worktree']),
      run: async (args) => {
        const worktree = resolveWorktree(deps.getData(), text(args, 'worktree'))
        const result = await deps.code.changes(worktree.id)
        if (result.error !== undefined) throw new Error(`Could not read the changes of "${worktree.name}": ${result.error}`)
        const max = optionalInt(args, 'max_files', CHANGES_LIST_DEFAULT, 500)
        const count = (n: number | null): string => (n === null ? '?' : String(n))
        const lines = result.files.slice(0, max).map((f) => `- ${f.kind} ${f.oldPath !== undefined ? `${f.oldPath} -> ` : ''}${f.path} (+${count(f.additions)} -${count(f.deletions)})${f.uncommitted === true ? ' uncommitted' : ''}`)
        const more = result.files.length > max || result.truncated ? '\n(more files not shown)' : ''
        return `"${worktree.name}" (branch ${worktree.branch} vs ${worktree.baseBranch}): ${result.files.length}${result.truncated ? '+' : ''} file(s), +${result.additions} -${result.deletions}.\n${lines.join('\n') || '(no changes)'}${more}`
      }
    },
    {
      name: 'remove_worktree',
      description: 'Code mode: PERMANENTLY removes a worktree from SessionDeck with all its sessions. By default the folder and branch stay on disk; delete_from_disk also deletes the folder (git worktree remove) and its branch (D60; never the repository folder). Uncommitted files block that unless discard_changes; a branch with commits the base lacks is kept unless delete_unmerged_branch. The user is asked to confirm.',
      inputSchema: schema({
        worktree: { type: 'string', description: 'Worktree name, branch or id.' },
        delete_from_disk: { type: 'boolean' },
        discard_changes: { type: 'boolean' },
        delete_unmerged_branch: { type: 'boolean' }
      }, ['worktree']),
      run: async (args) => {
        const worktree = resolveWorktree(deps.getData(), text(args, 'worktree'))
        const count = deps.getData().sessions.filter((s) => s.worktreeId === worktree.id).length
        const fromDisk = optionalBool(args, 'delete_from_disk') === true
        const options = {
          deleteFromDisk: fromDisk,
          discardChanges: optionalBool(args, 'discard_changes') === true,
          deleteUnmergedBranch: optionalBool(args, 'delete_unmerged_branch') === true
        }
        let what = 'The folder on disk is kept.'
        if (fromDisk) {
          if (worktree.main === true) throw new Error('This worktree is the repository folder itself; it is never deleted from disk. Remove it without delete_from_disk.')
          const info = await deps.code.git.removalInfo(worktree.id)
          if (info.uncommitted > 0 && !options.discardChanges) throw new Error(`"${worktree.name}" has ${info.uncommitted} uncommitted file(s). Commit them, or pass discard_changes after the user agreed to lose them.`)
          what = `Its folder ${worktree.path} is DELETED${info.uncommitted > 0 ? ` with ${info.uncommitted} uncommitted file(s)` : ''}, and branch ${worktree.branch} ${info.branchMerged || options.deleteUnmergedBranch ? `is deleted${info.branchMerged ? '' : ' although it has commits ' + worktree.baseBranch + ' lacks'}` : 'is kept (it has commits ' + worktree.baseBranch + ' lacks)'}.`
        }
        const yes = await deps.confirm({ title: 'Jarvis: remove worktree', message: `Jarvis wants to remove worktree “${worktree.name}” and its ${count} session(s) from SessionDeck. ${what}`, confirmLabel: fromDisk ? 'Delete' : 'Remove' })
        if (!yes) return `The user did not allow removing worktree "${worktree.name}". Nothing was changed.`
        if (!fromDisk) {
          deps.code.removeWorktree(worktree.id)
          deps.log('remove_worktree', worktree.name)
          return `Worktree "${worktree.name}" was removed.`
        }
        const result = await deps.code.git.remove(worktree.id, options)
        deps.log('remove_worktree', `${worktree.name} (from disk: folder ${result.folderDeleted ? 'deleted' : 'kept'}, branch ${result.branchDeleted ? 'deleted' : 'kept'})`)
        return `Worktree "${worktree.name}" was removed. Folder ${result.folderDeleted ? 'deleted' : 'kept'}, branch ${result.branchDeleted ? 'deleted' : 'kept'}.${result.note !== undefined ? ' ' + result.note : ''}`
      }
    }
  ]
}
