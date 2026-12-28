import { describe, expect, it } from 'vitest'
import { QUEUE_TEXT_MAX, type ChangedFile, type WorktreeChanges } from '../../../shared/types'
import { comparedWith, fixPrompt, hunkAt, reviewPrompt } from './reviewPrompts'

const file = (path: string, extra: Partial<ChangedFile> = {}): ChangedFile => ({ path, kind: 'modified', additions: 2, deletions: 1, ...extra })
const changes = (files: ChangedFile[], extra: Partial<WorktreeChanges> = {}): WorktreeChanges => ({ worktreeId: 'w', files, truncated: false, additions: 0, deletions: 0, computedAt: 1, baseBranch: 'main', ...extra })
const DIFF = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,2 +1,2 @@', ' a', '-b', '+B', '@@ -9 +9 @@', '-y', '+Y', ''].join('\n')

describe('review and fix prompts (D123 #3)', () => {
  it('says what the changes are compared with', () => {
    expect(comparedWith(changes([]))).toBe('compared with main (git diff $(git merge-base main HEAD))')
    expect(comparedWith(changes([], { compareRef: 'v1' }))).toBe('compared with v1 (git diff v1)')
  })

  it('a review lists the files and asks for findings without edits', () => {
    const text = reviewPrompt(changes([file('a.ts'), file('b.png', { kind: 'added', additions: null, deletions: null })]), null)
    expect(text).toContain('Changed files (2):\n- a.ts (modified, +2 -1)\n- b.png (added)')
    expect(text).toContain('Do not change any files yet.')
    const one = reviewPrompt(changes([file('a.ts')]), 'a.ts')
    expect(one.startsWith('Review my changes to a.ts (modified, +2 -1) in this worktree')).toBe(true)
  })

  it('a long file list is cut at 40 and the prompt stays under the cap', () => {
    const many = Array.from({ length: 300 }, (_, i) => file(`src/very/long/folder/name/file-${String(i)}.ts`))
    const text = reviewPrompt(changes(many), null)
    expect(text).toContain('… and 260 more')
    expect(text.length).toBeLessThanOrEqual(QUEUE_TEXT_MAX)
  })

  it('picks the i-th hunk and builds a fix prompt with or without an instruction', () => {
    expect(hunkAt(DIFF, 0)).toBe('@@ -1,2 +1,2 @@\n a\n-b\n+B')
    expect(hunkAt(DIFF, 1)).toBe('@@ -9 +9 @@\n-y\n+Y')
    expect(hunkAt(DIFF, 2)).toBeNull()
    const plain = fixPrompt('x', '@@ -9 +9 @@\n-y\n+Y', '  ')
    expect(plain).toContain('```diff\n@@ -9 +9 @@\n-y\n+Y\n```')
    expect(plain).toContain('Fix any bug or problem in it.')
    expect(fixPrompt('x', '@@', 'use a const')).toContain('Change it: use a const')
    expect(fixPrompt('x', 'x'.repeat(9000), 'y'.repeat(5000)).length).toBeLessThanOrEqual(QUEUE_TEXT_MAX)
  })
})
