// D142: the Code mode empty screen. With no repository a worktree cannot be made yet, so the button adds a repository
// first; with one or more it opens New worktree as before.

export type CodeEmptyAction = 'add-repository' | 'new-worktree'

export interface CodeEmptyCopy {
  readonly title: string
  readonly description: string
  readonly buttonLabel: string
  readonly action: CodeEmptyAction
}

const NO_REPOS: CodeEmptyCopy = {
  title: 'No repositories yet',
  description: 'Add a git repository to start working in worktrees.',
  buttonLabel: 'Add repository',
  action: 'add-repository'
}

const WITH_REPOS: CodeEmptyCopy = {
  title: 'No open sessions',
  description: 'Create a worktree, or pick a session in the sidebar.',
  buttonLabel: 'New worktree',
  action: 'new-worktree'
}

export function codeEmptyCopy(repoCount: number): CodeEmptyCopy {
  return repoCount > 0 ? WITH_REPOS : NO_REPOS
}
