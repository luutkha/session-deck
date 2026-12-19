// Office Setup screen: the repo commands and the Jira guide (D120): what a repo's commands are, which
// files a new worktree starts with, and the guide that blocks Save when it is too long.

import { describe, expect, it } from 'vitest'
import { OFFICE_JIRA_GUIDE_MAX } from '../../../shared/officeTypes'
import { COPY_FILES_MAX, COPY_FILE_PATH_MAX, REPO_COMMAND_MAX } from './limits'
import { editorProblems } from './problems'
import {
  EMPTY_REPO_COMMANDS,
  OFFICE_REPO_COMMAND_FIELDS,
  jiraGuide,
  parseCopyFiles,
  repoCommandsFor,
  repoCommandsProblems,
  setJiraGuide,
  setRepoCommand,
  setRepoCommands,
  setRepoCopyFiles
} from './repos'
import { recoverySwitch, setRecoverySwitch } from './workflow'
import { makeRepoCommands, makeSettings, oldSettings } from './testHelpers'

describe('D120 repo commands', () => {
  it('reads a repo with no commands as empty', () => {
    expect(repoCommandsFor(makeSettings(), 'repo-1')).toEqual({ test: '', build: '', setup: '', copyFiles: [] })
  })

  it('stores one command at a time and keeps the others', () => {
    const test = setRepoCommand(makeSettings(), 'repo-1', 'test', 'npx vitest run')
    const all = setRepoCommand(test, 'repo-1', 'build', 'npm run build')
    expect(repoCommandsFor(all, 'repo-1')).toEqual(makeRepoCommands({ test: 'npx vitest run', build: 'npm run build' }))
    expect(repoCommandsFor(all, 'repo-2')).toBe(EMPTY_REPO_COMMANDS)
  })

  it('removes an entry once every field is empty again', () => {
    const settings = setRepoCommand(makeSettings(), 'repo-1', 'setup', 'npm ci')
    const cleared = setRepoCommand(settings, 'repo-1', 'setup', '')
    expect(cleared.repoCommands).toEqual({})
    expect('repo-1' in (cleared.repoCommands ?? {})).toBe(false)
  })

  it('keeps an entry that only holds copy paths', () => {
    const settings = setRepoCopyFiles(makeSettings(), 'repo-1', '.env')
    expect(repoCommandsFor(settings, 'repo-1').copyFiles).toEqual(['.env'])
    expect(setRepoCopyFiles(settings, 'repo-1', '')).toEqual(makeSettings())
  })

  it('parses the copy paths one per line, trimmed, without blanks or duplicates', () => {
    expect(parseCopyFiles('\n .env \r\nconfig/local.json\n\n.env\n')).toEqual(['.env', 'config/local.json'])
    expect(parseCopyFiles('')).toEqual([])
  })

  it('ignores an empty repo id and replaces a whole entry', () => {
    const settings = makeSettings()
    expect(setRepoCommands(settings, '   ', makeRepoCommands({ test: 'x' }))).toBe(settings)
    const replaced = setRepoCommands(settings, 'repo-1', makeRepoCommands({ test: 'a', copyFiles: ['.env'] }))
    expect(repoCommandsFor(replaced, 'repo-1')).toEqual(makeRepoCommands({ test: 'a', copyFiles: ['.env'] }))
  })

  it('accepts a command at the cap and refuses a longer one', () => {
    const atCap = repoCommandsProblems(makeRepoCommands({ test: 'a'.repeat(REPO_COMMAND_MAX) }))
    expect(atCap.test).toBeNull()
    const over = repoCommandsProblems(makeRepoCommands({ build: 'a'.repeat(REPO_COMMAND_MAX + 1) }))
    expect(over.build).toBe(`Must be ${String(REPO_COMMAND_MAX)} characters or fewer.`)
    expect(over.test).toBeNull()
  })

  it('refuses too many copy paths and a path that leaves the worktree', () => {
    const many = Array.from({ length: COPY_FILES_MAX + 1 }, (_value, index) => `file-${String(index)}`)
    expect(repoCommandsProblems(makeRepoCommands({ copyFiles: many })).copyFiles).toBe(
      `At most ${String(COPY_FILES_MAX)} paths.`
    )
    expect(repoCommandsProblems(makeRepoCommands({ copyFiles: ['a'.repeat(COPY_FILE_PATH_MAX + 1)] })).copyFiles).toBe(
      `Each path must be ${String(COPY_FILE_PATH_MAX)} characters or fewer.`
    )
    expect(repoCommandsProblems(makeRepoCommands({ copyFiles: ['/etc/passwd'] })).copyFiles).toBe(
      'Use a path relative to the repository.'
    )
    expect(repoCommandsProblems(makeRepoCommands({ copyFiles: ['C:/secret'] })).copyFiles).toBe(
      'A drive letter is not a relative path.'
    )
    expect(repoCommandsProblems(makeRepoCommands({ copyFiles: ['web/../app'] })).copyFiles).toBe(
      'A path cannot contain "..".'
    )
  })

  it('accepts relative copy paths, including a nested one', () => {
    const problems = repoCommandsProblems(makeRepoCommands({ copyFiles: ['.env', 'web/.env.local'] }))
    expect(problems.copyFiles).toBeNull()
    expect(problems.test).toBeNull()
    expect(problems.build).toBeNull()
    expect(problems.setup).toBeNull()
  })

  it('blocks Save on a repo command or copy path main would refuse', () => {
    const problems = editorProblems(
      setRepoCommand(makeSettings(), 'repo-1', 'test', 'a'.repeat(REPO_COMMAND_MAX + 1))
    )
    expect(problems).toContain('The test command for "repo-1": Must be 1000 characters or fewer.')
    const copyProblems = editorProblems(setRepoCopyFiles(makeSettings(), 'repo-1', '../outside'))
    expect(copyProblems.some((problem) => problem.includes('A path cannot contain ".."'))).toBe(true)
  })

  it('lists the three commands in form order', () => {
    expect(OFFICE_REPO_COMMAND_FIELDS).toEqual(['test', 'build', 'setup'])
  })
})

describe('D120 Jira guide and restart', () => {
  it('reads an unset guide as off and stores the person\u2019s text', () => {
    expect(jiraGuide(oldSettings())).toBe('')
    const guide = 'Read tickets with the jira CLI, then comment the QA result.'
    const settings = setJiraGuide(makeSettings(), guide)
    expect(jiraGuide(settings)).toBe(guide)
    expect(setJiraGuide(settings, '')).toEqual(makeSettings())
  })

  it('blocks Save on a guide longer than the cap', () => {
    const atCap = setJiraGuide(makeSettings(), 'a'.repeat(OFFICE_JIRA_GUIDE_MAX))
    expect(editorProblems(atCap)).not.toContain(
      `The Jira guide must be ${String(OFFICE_JIRA_GUIDE_MAX)} characters or fewer.`
    )
    const over = setJiraGuide(makeSettings(), 'a'.repeat(OFFICE_JIRA_GUIDE_MAX + 1))
    expect(editorProblems(over)).toContain(
      `The Jira guide must be ${String(OFFICE_JIRA_GUIDE_MAX)} characters or fewer.`
    )
  })

  it('turns an Auto recovery switch off and on without touching the others (D143)', () => {
    expect(recoverySwitch(makeSettings(), 'hangCheck')).toBe(true)
    const off = setRecoverySwitch(makeSettings(), 'hangCheck', false)
    expect(off.recovery).toEqual({ hangCheck: false })
    expect(recoverySwitch(off, 'hangCheck')).toBe(false)
    expect(recoverySwitch(off, 'retryApiErrors')).toBe(true)
    expect(setRecoverySwitch(off, 'hangCheck', true).recovery).toEqual({ hangCheck: true })
  })
})
