import { describe, expect, it } from 'vitest'
import { WORKTREE_NAME_MAX } from '../../../shared/types'
import {
  checkModel,
  pickBaseBranch,
  sessionNamePlaceholder,
  validateSessionName,
  validateWorktreeName,
  worktreePathHint,
  worktreeSessionInput,
  SESSION_NAME_MAX
} from './worktreeDialogLogic'

describe('validateWorktreeName', () => {
  it('rejects an empty name with a reason', () => {
    expect(validateWorktreeName('')).toEqual({ ok: false, error: 'Name required' })
  })

  it('rejects a whitespace-only name', () => {
    expect(validateWorktreeName('   \t ')).toEqual({ ok: false, error: 'Name required' })
  })

  it('accepts a name at exactly WORKTREE_NAME_MAX characters', () => {
    const name = 'a'.repeat(WORKTREE_NAME_MAX)
    expect(validateWorktreeName(name)).toEqual({ ok: true, value: name })
  })

  it('rejects a name one character over the limit', () => {
    const result = validateWorktreeName('a'.repeat(WORKTREE_NAME_MAX + 1))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(String(WORKTREE_NAME_MAX))
  })

  it('returns the trimmed value', () => {
    expect(validateWorktreeName('  fix login  ')).toEqual({ ok: true, value: 'fix login' })
  })
})

describe('validateSessionName', () => {
  it('treats an empty name as absent so the agent names it', () => {
    expect(validateSessionName('  ')).toEqual({ ok: true, value: undefined })
  })

  it('rejects a name over the session limit', () => {
    const result = validateSessionName('x'.repeat(SESSION_NAME_MAX + 1))
    expect(result.ok).toBe(false)
  })

  it('returns the trimmed name', () => {
    expect(validateSessionName(' review ')).toEqual({ ok: true, value: 'review' })
  })
})

describe('pickBaseBranch', () => {
  it('prefers the repo current branch when it is a local branch', () => {
    expect(pickBaseBranch('develop', ['main', 'develop'])).toBe('develop')
  })

  it('falls back to main when the current branch is detached', () => {
    expect(pickBaseBranch(null, ['feature', 'main', 'master'])).toBe('main')
  })

  it('falls back to master when there is no main', () => {
    expect(pickBaseBranch(null, ['feature', 'master'])).toBe('master')
  })

  it('falls back to the first branch when neither main nor master exists', () => {
    expect(pickBaseBranch(null, ['release', 'feature'])).toBe('release')
  })

  it('ignores a current branch that is not in the list', () => {
    expect(pickBaseBranch('gone', ['main'])).toBe('main')
  })

  it('returns null when the repo has no branches', () => {
    expect(pickBaseBranch(null, [])).toBeNull()
  })
})

describe('worktreePathHint', () => {
  it('uses slashes for a macOS/Linux root and for the default root there (D123)', () => {
    expect(worktreePathHint('/Users/me/wt/', 'billing', 'fix', 'darwin')).toBe('/Users/me/wt/billing/fix')
    expect(worktreePathHint('', 'billing', 'fix', 'darwin')).toBe('~/SessionDeck/worktrees/billing/fix')
    expect(worktreePathHint('D:\\wt', 'billing', 'fix', 'darwin')).toBe('D:\\wt\\billing\\fix')
  })

  it('joins the worktrees root, repo and name with backslashes', () => {
    expect(worktreePathHint('D:\\wt', 'billing', 'fix-login')).toBe('D:\\wt\\billing\\fix-login')
  })

  it('uses the default root when none is set', () => {
    expect(worktreePathHint('', 'billing', 'fix', 'win32')).toBe('~/SessionDeck/worktrees\\billing\\fix')
  })

  it('drops a trailing separator from the root', () => {
    expect(worktreePathHint('D:\\wt\\', 'billing', 'fix')).toBe('D:\\wt\\billing\\fix')
  })

  it('shows a placeholder while the name is empty', () => {
    expect(worktreePathHint('', 'billing', '  ', 'win32')).toBe('~/SessionDeck/worktrees\\billing\\<name>')
  })
})

describe('sessionNamePlaceholder', () => {
  it('names the agent the session will run', () => {
    expect(sessionNamePlaceholder('claude')).toBe('Claude Code')
    expect(sessionNamePlaceholder('opencode')).toBe('OpenCode')
    expect(sessionNamePlaceholder('cursor')).toBe('Cursor')
    expect(sessionNamePlaceholder('shell')).toBe('Shell')
  })
})

describe('worktreeSessionInput', () => {
  const worktree = { id: 'wt-1', path: 'D:\\wt\\my-app\\fix-login' }

  it('runs the session inside the worktree and binds it to it', () => {
    expect(worktreeSessionInput(worktree, 'claude')).toEqual({
      cwd: worktree.path,
      worktreeId: 'wt-1',
      agent: 'claude'
    })
  })

  it('sends no model for Claude or Shell, even when one is kept in the state', () => {
    expect(worktreeSessionInput(worktree, 'shell', undefined)).not.toHaveProperty('model')
  })

  it('passes the OpenCode model through', () => {
    expect(worktreeSessionInput(worktree, 'opencode', 'opencode/deepseek-v4')).toEqual({
      cwd: worktree.path,
      worktreeId: 'wt-1',
      agent: 'opencode',
      model: 'opencode/deepseek-v4'
    })
  })

  it('passes the Cursor model through', () => {
    expect(worktreeSessionInput(worktree, 'cursor', 'gpt-5')).toEqual({
      cwd: worktree.path,
      worktreeId: 'wt-1',
      agent: 'cursor',
      model: 'gpt-5'
    })
  })
})

describe('checkModel', () => {
  it('sends no model for Claude, even when text is typed', () => {
    expect(checkModel('claude', 'bad model!!')).toEqual({ ok: true, model: undefined })
  })

  it('sends no model for Shell', () => {
    expect(checkModel('shell', 'anything')).toEqual({ ok: true, model: undefined })
  })

  it('leaves the model out for OpenCode when it is empty', () => {
    expect(checkModel('opencode', '   ')).toEqual({ ok: true, model: undefined })
  })

  it('passes a valid OpenCode model through trimmed', () => {
    expect(checkModel('opencode', ' opencode/deepseek-v4 ')).toEqual({ ok: true, model: 'opencode/deepseek-v4' })
  })

  it('rejects an OpenCode model with unsupported characters', () => {
    const result = checkModel('opencode', 'bad model!')
    expect(result.ok).toBe(false)
  })

  it('leaves the model out for Cursor when it is empty', () => {
    expect(checkModel('cursor', '   ')).toEqual({ ok: true, model: undefined })
  })

  it('passes a valid Cursor model through trimmed', () => {
    expect(checkModel('cursor', ' gpt-5 ')).toEqual({ ok: true, model: 'gpt-5' })
  })

  it('rejects a Cursor model with unsupported characters', () => {
    expect(checkModel('cursor', 'bad model!').ok).toBe(false)
  })

  it('keeps OpenCode accepting a model Cursor rejects', () => {
    expect(checkModel('opencode', 'a+b')).toEqual({ ok: true, model: 'a+b' })
    expect(checkModel('cursor', 'a+b').ok).toBe(false)
  })
})

describe('D57 workspace sources', () => {
  it('marks branches already open in a worktree and finds the first free one', async () => {
    const { existingBranchChoices, firstFreeBranch } = await import('./worktreeDialogLogic')
    const choices = existingBranchChoices(['dev', 'feat', 'main'], [{ branch: 'main', path: 'C:/repo' }, { branch: 'dev', path: 'C:/wt/dev' }])
    expect(choices).toEqual([
      { branch: 'dev', openIn: 'C:/wt/dev' },
      { branch: 'feat', openIn: null },
      { branch: 'main', openIn: 'C:/repo' }
    ])
    expect(firstFreeBranch(choices)).toBe('feat')
    expect(firstFreeBranch(existingBranchChoices(['main'], [{ branch: 'main', path: 'C:/repo' }]))).toBeNull()
    expect(existingBranchChoices(['x'], undefined)).toEqual([{ branch: 'x', openIn: null }])
  })

  it('finds the repo folder workspace of a repo', async () => {
    const { openRepoFolder } = await import('./worktreeDialogLogic')
    const w = (id: string, repoId: string, main?: boolean) => ({ id, repoId, main }) as unknown as import('../../../shared/types').Worktree
    expect(openRepoFolder([w('a', 'r1'), w('b', 'r1', true)], 'r1')?.id).toBe('b')
    expect(openRepoFolder([w('b', 'r1', true)], 'r2')).toBeNull()
  })

  it('compares an existing branch with the default base, never with itself', async () => {
    const { compareBaseFor } = await import('./worktreeDialogLogic')
    expect(compareBaseFor('feat', 'main', ['feat', 'main'])).toBe('main')
    expect(compareBaseFor('main', 'main', ['dev', 'main'])).toBe('dev')
    expect(compareBaseFor('main', 'main', ['main'])).toBe('main')
  })
})
